from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from app.core.config import Settings
from app.core.observability import OperationalLogger
from app.core.constants import (
    ModelStructureExtractionStatus,
    DRAWINGS_BUCKET,
    ErrorCode,
    PROCESSING_ARTIFACTS_BUCKET,
)
from app.core.errors import ProcessingError
from app.services.model_structure import (
    ModelStructureExtraction,
    ModelStructureLimitExceeded,
    DeflectionSettings,
    ExtractionLimits,
    ExtractionOptions,
    model_structure_support_available,
)
from app.services.model_structure.manifest import (
    model_structure_prefix,
    sanitize_geometry_id,
    serialize_manifest,
)
from app.services.model_structure.types import TOO_LARGE_REASON
from app.services.occ_subprocess import run_in_occ_subprocess
from app.services.occ_workers import run_model_structure_extraction
from app.services.supabase_storage import SupabaseStorageService

logger = OperationalLogger(__name__)


def extract_model_structure_isolated(
    step_path: Path,
    *,
    file_version_id: str,
    options: ExtractionOptions,
    timeout_s: float,
    work_dir: Path,
) -> ModelStructureExtraction:
    """extract_model_structure behind a disposable spawned process: a native OCC fault
    (SIGSEGV & co.) is uncatchable in-process and would kill the whole API server —
    here it becomes a non-zero child exit mapped to ProcessingError, and a hung
    extraction becomes a kill-on-timeout. Module-level on purpose: this is the seam
    the service tests monkeypatch (formerly extract_model_structure)."""
    return run_in_occ_subprocess(
        run_model_structure_extraction,
        str(step_path),
        file_version_id,
        options,
        timeout_s=timeout_s,
        work_dir=work_dir,
        crash_error_code=ErrorCode.ASSEMBLY_EXTRACTION_FAILED,
        label=f"assembly {file_version_id}",
        kind="model_structure",
    )


_GLB_CONTENT_TYPE = "model/gltf-binary"
# The processing-artifacts bucket's allowed_mime_types (kyumi-app baseline migration)
# is {model/gltf-binary, application/octet-stream, image/png, application/pdf} —
# 'model/step' and 'application/json' are REJECTED at upload by bucket policy, which
# failed every extraction against real storage. STEP + manifest therefore ship as the
# bucket's generic binary type; consumers parse by path/contract, never content type.
_STEP_CONTENT_TYPE = "application/octet-stream"
_JSON_CONTENT_TYPE = "application/octet-stream"


@dataclass(frozen=True)
class DurableModelStructureResult:
    status: ModelStructureExtractionStatus
    has_model_structure: bool | None = None
    reason: str | None = None
    schema: str | None = None
    counts: dict[str, int] | None = None
    manifest_path: str | None = None
    manifest_checksum: str | None = None
    error_code: str | None = None
    error_message: str | None = None


class ModelStructureExtractionService:
    """Execute Assembly's storage and CAD effects for a durable worker attempt.

    The worker owns all relational state and leasing. This service only downloads
    the source, runs extraction, and publishes an immutable artifact generation.
    """

    def __init__(
        self,
        settings: Settings,
        storage_service: SupabaseStorageService,
    ) -> None:
        self._settings = settings
        self._storage_service = storage_service

    def _extraction_options(self, work_dir: Path) -> ExtractionOptions:
        settings = self._settings
        return ExtractionOptions(
            limits=ExtractionLimits(
                max_instances=settings.assembly_max_instances,
                max_unique_geometries=settings.assembly_max_unique_geometries,
                max_tree_depth=settings.assembly_max_tree_depth,
                max_manifest_bytes=settings.assembly_max_manifest_bytes,
            ),
            deflection=DeflectionSettings(
                mode=settings.cad_deflection_mode,
                ratio=settings.cad_deflection_ratio,
                minimum=settings.cad_linear_deflection_min,
                maximum=settings.cad_linear_deflection_max,
                absolute=settings.cad_linear_deflection,
                angular=settings.cad_angular_deflection,
            ),
            proxy_face_threshold=settings.assembly_proxy_face_threshold,
            work_dir=work_dir,
        )

    async def execute_durable_extraction(
        self,
        file_version_id: str,
        storage_path: str,
        *,
        generation: UUID,
        object_prefix: str | None = None,
    ) -> DurableModelStructureResult:
        """Run only Assembly's external effects for one durable leased attempt.

        The durable worker owns every database transition. This method performs no
        relational reads or writes, and each attempt publishes beneath an immutable
        generation prefix so a stale worker cannot overwrite the selected manifest.
        """
        observation = logger.bind(generation=str(generation))
        if not model_structure_support_available():
            observation.warning("Model extraction skipped because dependencies are unavailable.",
                                event="integration.model_skipped", reason="dependency_unavailable")
            return DurableModelStructureResult(
                status=ModelStructureExtractionStatus.SKIPPED_UNAVAILABLE,
                reason="pythonocc-core/trimesh unavailable — extraction not attempted",
            )

        temp_dir = Path(
            tempfile.mkdtemp(
                dir=self._settings.temp_dir,
                prefix=f"assembly-{file_version_id[:8]}-",
            )
        )
        try:
            input_path = await asyncio.to_thread(
                self._download_source,
                storage_path,
                temp_dir,
            )
            extraction = await asyncio.to_thread(
                extract_model_structure_isolated,
                input_path,
                file_version_id=file_version_id,
                options=self._extraction_options(temp_dir),
                timeout_s=self._settings.assembly_timeout_seconds,
                work_dir=temp_dir,
            )
            report = extraction.report
            if not report.has_model_structure:
                observation.info("Model extraction returned a flattened model.",
                                 event="integration.model_skipped", reason="flattened")
                return DurableModelStructureResult(
                    status=ModelStructureExtractionStatus.SKIPPED_FLATTENED,
                    has_model_structure=False,
                    reason=report.reason,
                    schema=report.schema,
                    counts=dict(report.counts),
                )

            manifest_path, counts, checksum = await asyncio.to_thread(
                self._persist_generation,
                extraction,
                generation,
                object_prefix,
            )
            return DurableModelStructureResult(
                status=ModelStructureExtractionStatus.READY,
                has_model_structure=True,
                reason=report.reason,
                schema=report.schema,
                counts=counts,
                manifest_path=manifest_path,
                manifest_checksum=checksum,
            )
        except ModelStructureLimitExceeded as error:
            observation.warning("Model extraction exceeded its limits.",
                                event="integration.model_limit_exceeded", error=error)
            return DurableModelStructureResult(
                status=ModelStructureExtractionStatus.FAILED,
                reason=TOO_LARGE_REASON,
                error_code=str(error.code),
                error_message=error.message,
            )
        except ProcessingError as error:
            status = (
                ModelStructureExtractionStatus.SKIPPED_UNAVAILABLE
                if error.code == ErrorCode.CONVERTER_DEPENDENCY_UNAVAILABLE
                else ModelStructureExtractionStatus.FAILED
            )
            observation.warning("Model extraction effects did not complete.",
                                event="integration.model_effects_failed", status=str(status),
                                error_code=str(error.code), error=error)
            return DurableModelStructureResult(
                status=status,
                reason=error.message
                if status == ModelStructureExtractionStatus.SKIPPED_UNAVAILABLE
                else None,
                error_code=(
                    None
                    if status == ModelStructureExtractionStatus.SKIPPED_UNAVAILABLE
                    else str(error.code)
                ),
                error_message=(
                    None
                    if status == ModelStructureExtractionStatus.SKIPPED_UNAVAILABLE
                    else error.message
                ),
            )
        except Exception as error:  # noqa: BLE001 - worker persists a safe terminal result.
            observation.error("Model extraction effects failed unexpectedly.",
                              event="integration.model_effects_failed", error=error)
            return DurableModelStructureResult(
                status=ModelStructureExtractionStatus.FAILED,
                error_code=str(ErrorCode.ASSEMBLY_EXTRACTION_FAILED),
                error_message=f"Unexpected assembly extraction failure: {error}",
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def _download_source(self, storage_path: str, temp_dir: Path) -> Path:
        data = self._storage_service.download_from_bucket(DRAWINGS_BUCKET, storage_path)
        local_path = temp_dir / Path(storage_path).name
        local_path.write_bytes(data)
        return local_path

    def _persist_generation(
        self,
        extraction: ModelStructureExtraction,
        generation: UUID,
        object_prefix: str | None = None,
    ) -> tuple[str, dict[str, int], str]:
        file_version_id = extraction.file_version_id
        prefix = f"{object_prefix or model_structure_prefix(file_version_id)}/{generation}"
        manifest = json.loads(json.dumps(extraction.manifest or {}))
        geometry_rows = {
            str(row.get("id")): row
            for row in manifest.get("geometries", [])
            if isinstance(row, dict) and row.get("id") is not None
        }

        for geometry in extraction.geometries:
            stem = sanitize_geometry_id(geometry.geometry_id)
            row = geometry_rows.get(str(geometry.geometry_id))
            paths = {
                "source_step": f"{prefix}/components/{stem}.step",
                "display_glb": f"{prefix}/geometry/{stem}.glb",
                "proxy_glb": f"{prefix}/geometry/{stem}.proxy.glb",
            }
            objects = (
                ("source_step", geometry.step_bytes, _STEP_CONTENT_TYPE),
                ("display_glb", geometry.display_glb, _GLB_CONTENT_TYPE),
                ("proxy_glb", geometry.proxy_glb, _GLB_CONTENT_TYPE),
            )
            for key, content, content_type in objects:
                if row is not None:
                    row[key] = paths[key] if content is not None else None
                if content is not None:
                    self._storage_service.upload_to_bucket(
                        PROCESSING_ARTIFACTS_BUCKET,
                        paths[key],
                        content,
                        content_type=content_type,
                    )

        manifest_bytes = serialize_manifest(manifest)
        manifest_path = f"{prefix}/manifest.json"
        self._storage_service.upload_to_bucket(
            PROCESSING_ARTIFACTS_BUCKET,
            manifest_path,
            manifest_bytes,
            content_type=_JSON_CONTENT_TYPE,
        )
        counts = dict(extraction.report.counts)
        counts["manifest_bytes"] = len(manifest_bytes)
        counts["skipped_components"] = len(extraction.skipped_components)
        return manifest_path, counts, hashlib.sha256(manifest_bytes).hexdigest()
