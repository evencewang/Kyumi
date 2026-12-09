from __future__ import annotations

import asyncio
from collections.abc import Iterable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter

from app.core.config import Settings
from app.core.observability import OperationalLogger
from app.core.constants import (
    ArtifactFormat,
    ArtifactKind,
    CAD_INPUT_FORMATS,
    DOCUMENT_INPUT_FORMATS,
    ErrorCode,
    InputFormat,
    MESH_INPUT_FORMATS,
    SUPPORTED_INPUT_FORMATS,
)
from app.core.errors import ProcessingError
from app.services.occ_subprocess import run_in_occ_subprocess
from app.services.occ_workers import run_flat_processing


logger = OperationalLogger(__name__)


@dataclass(frozen=True, slots=True)
class ProcessingArtifact:
    content: bytes
    output_format: ArtifactFormat
    kind: ArtifactKind


class ProcessedArtifacts(list[ProcessingArtifact]):
    """One conversion's artifacts, plus the child's stage timings in whole milliseconds
    (`read_ms` and `write_ms` for a mesh input; a document has no child stages).

    Still a list, so every caller that iterates the artifacts is unchanged; the timings cross
    the child's pickle boundary with it (speed-up-upload-storage Decision 5)."""

    def __init__(
        self,
        artifacts: Iterable[ProcessingArtifact] = (),
        stages: Mapping[str, int] | None = None,
    ) -> None:
        super().__init__(artifacts)
        self.stages: dict[str, int] = dict(stages or {})


class ProcessingService:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        # Stage timings of the conversion in progress. One conversion at a time per instance:
        # the worker's child builds its own service for each job (occ_workers.run_flat_processing).
        self._stages: dict[str, int] = {}

    async def process_upload(self, input_path: Path, job_id: str) -> list[ProcessingArtifact]:
        return await asyncio.to_thread(self._process_upload_isolated, input_path, job_id)

    @contextmanager
    def _stage(self, name: str) -> Iterator[None]:
        """Record the block's wall time as stage `name`, in whole milliseconds."""
        started = perf_counter()
        try:
            yield
        finally:
            self._stages[name] = round((perf_counter() - started) * 1000)

    def _process_upload_isolated(self, input_path: Path, job_id: str) -> list[ProcessingArtifact]:
        """_process_upload_sync behind a disposable spawned process: the CAD, mesh, and
        document converters are all native code whose crashes are uncatchable
        in-process and would kill the whole API server. work_dir is the per-job temp
        dir so JobService's rmtree owns every intermediate, even after a crash."""
        return run_in_occ_subprocess(
            run_flat_processing,
            str(input_path),
            job_id,
            self._settings,
            timeout_s=self._settings.occ_timeout_seconds,
            work_dir=input_path.parent,
            crash_error_code=ErrorCode.PROCESSING_FAILED,
            label=f"job {job_id}",
            kind="flat",
        )

    def _process_upload_sync(self, input_path: Path, job_id: str) -> ProcessedArtifacts:
        self._stages = {}
        return ProcessedArtifacts(self._convert_upload(input_path, job_id), self._stages)

    def _convert_upload(self, input_path: Path, job_id: str) -> list[ProcessingArtifact]:
        extension = input_path.suffix.lower()
        detected_format = SUPPORTED_INPUT_FORMATS.get(extension)
        if detected_format is None:
            raise ProcessingError(
                ErrorCode.UNSUPPORTED_FILE_TYPE,
                f"No processing path exists for extension '{extension}'.",
            )

        if detected_format in CAD_INPUT_FORMATS:
            # cad-lab-port-v2 card 3.5 (D5 "Removed", 28.8A, R3-1A): the flat STEP branch (display and
            # proxy GLBs) is gone. A project STEP converts as a CAD bundle (the lab converter in the
            # conversion worker); the enqueue no longer creates a flat job for it, so a row here is
            # one queued before the switch, or an IGES the upload guard (3.6a) now refuses.
            raise ProcessingError(
                ErrorCode.UNSUPPORTED_FILE_TYPE,
                f"'{input_path.name}' is CAD: it converts as a CAD bundle, not as a flat GLB.",
            )

        if detected_format in MESH_INPUT_FORMATS:
            trimesh_module = self._load_trimesh()
            return [
                ProcessingArtifact(
                    content=self._load_and_export_glb(input_path, trimesh_module),
                    output_format=ArtifactFormat.GLB,
                    kind=ArtifactKind.DISPLAY,
                )
            ]

        if detected_format in DOCUMENT_INPUT_FORMATS:
            return self._process_document(detected_format, input_path)

        raise ProcessingError(
            ErrorCode.UNSUPPORTED_FILE_TYPE,
            f"No processing path exists for format '{detected_format}'.",
        )

    def _process_document(self, detected_format: InputFormat, input_path: Path) -> list[ProcessingArtifact]:
        try:
            original_bytes = input_path.read_bytes()
        except OSError as exc:
            raise ProcessingError(
                ErrorCode.PROCESSING_FAILED,
                f"Failed to read uploaded document '{input_path.name}'.",
                details={"exception": str(exc)},
            ) from exc

        if not original_bytes:
            raise ProcessingError(
                ErrorCode.PROCESSING_FAILED,
                f"Uploaded document '{input_path.name}' was empty.",
            )

        artifacts = [
            ProcessingArtifact(
                content=original_bytes,
                output_format=ArtifactFormat.ORIGINAL,
                kind=ArtifactKind.ORIGINAL,
            )
        ]

        # cad-lab-port-v2 3.8d (58.15 A): every document the drawing slot takes (a PDF or an image)
        # gets the drawing thumbnail, the first page fitted into the bundle thumbnail's 512 px
        # square; a render failure keeps the original alone, as before.
        try:
            thumbnail_bytes = self._generate_drawing_thumbnail(input_path)
        except Exception as exc:
            logger.warning("Drawing thumbnail failed; retaining the original document.",
                           event="integration.drawing_thumbnail_skipped", error=exc)
        else:
            artifacts.append(
                ProcessingArtifact(
                    content=thumbnail_bytes,
                    output_format=ArtifactFormat.PNG,
                    kind=ArtifactKind.THUMBNAIL,
                )
            )

        return artifacts

    def _generate_drawing_thumbnail(self, input_path: Path) -> bytes:
        from app.services.drawing_thumbnail import render_drawing_thumbnail

        return render_drawing_thumbnail(input_path)

    def _load_and_export_glb(self, source_path: Path, trimesh_module: object) -> bytes:
        with self._stage("read_ms"):
            try:
                loaded = trimesh_module.load(str(source_path), force="scene")
            except Exception as exc:
                raise ProcessingError(
                    ErrorCode.MESH_LOAD_FAILED,
                    f"trimesh could not load geometry from '{source_path.name}'.",
                    details={"exception": str(exc)},
                ) from exc

            scene = self._coerce_scene(loaded, trimesh_module, source_path.name)

        with self._stage("write_ms"):
            try:
                exported = scene.export(file_type="glb")
            except Exception as exc:
                raise ProcessingError(
                    ErrorCode.GLB_EXPORT_FAILED,
                    f"Failed to export '{source_path.name}' as GLB.",
                    details={"exception": str(exc)},
                ) from exc

            return self._coerce_exported_glb_bytes(exported, source_path.name)

    def _coerce_scene(self, loaded: object, trimesh_module: object, source_name: str):
        if isinstance(loaded, trimesh_module.Scene):
            scene = loaded
        elif isinstance(loaded, trimesh_module.Trimesh):
            scene = trimesh_module.Scene(loaded)
        else:
            raise ProcessingError(
                ErrorCode.MESH_LOAD_FAILED,
                f"Loaded geometry from '{source_name}' was not a mesh/scene.",
            )

        if not scene.geometry:
            raise ProcessingError(
                ErrorCode.MESH_LOAD_FAILED,
                f"No renderable geometry was found in '{source_name}'.",
            )

        return scene

    def _coerce_exported_glb_bytes(self, exported: object, source_name: str) -> bytes:
        if isinstance(exported, str):
            glb_bytes = exported.encode("utf-8")
        elif isinstance(exported, (bytes, bytearray)):
            glb_bytes = bytes(exported)
        else:
            raise ProcessingError(
                ErrorCode.GLB_EXPORT_FAILED,
                f"Unexpected GLB export payload for '{source_name}'.",
            )

        if not glb_bytes:
            raise ProcessingError(
                ErrorCode.GLB_EXPORT_FAILED,
                f"GLB export for '{source_name}' produced an empty payload.",
            )

        return glb_bytes

    def _load_trimesh(self):
        try:
            import trimesh  # type: ignore[import-not-found]
        except ModuleNotFoundError as exc:
            raise ProcessingError(
                ErrorCode.CONVERTER_DEPENDENCY_UNAVAILABLE,
                "trimesh is not installed; mesh normalization/export is unavailable.",
                details={"dependency": "trimesh"},
            ) from exc

        return trimesh
