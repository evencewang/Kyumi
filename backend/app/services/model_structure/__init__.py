"""STEP assembly extraction — a fully separate, parallel flow from the flat display/proxy
pipeline in processing.py (which this package must never import or modify).

`extract_model_structure` is the pure entrypoint: STEP file in, structure report + deduped unique
geometries (each meshed exactly once) + instances (world transforms) + tree + versioned
manifest out. No Supabase or HTTP I/O happens here, so a future cross-version component
diff can run it (or read two stored manifests) without dragging in storage concerns.
"""
from __future__ import annotations

import shutil
import tempfile
from pathlib import Path
from app.core.observability import OperationalLogger

from app.services.model_structure.component_export import export_component_step
from app.services.model_structure.fingerprint import compute_fingerprint
from app.services.model_structure.manifest import (
    build_manifest,
    sanitize_geometry_id,
    serialize_manifest,
)
from app.services.model_structure.mesh_optimize import (
    component_bbox,
    component_deflection,
    decimate_component_glb,
    export_component_glb,
    tessellate_shape,
    triangle_count,
)
from app.services.model_structure.structure_detection import (
    confirm_structure,
    detect_structure,
    flattened_report,
    scan_step_text,
    structured_report,
)
from app.services.model_structure.types import (
    ModelStructureExtraction,
    ModelStructureLimitExceeded,
    ModelStructureNode,
    DeflectionSettings,
    ExtractionLimits,
    ExtractionOptions,
    GeoFingerprint,
    Instance,
    StructureReport,
    UniqueGeometry,
)
from app.services.model_structure.xcaf_traversal import (
    free_shape_labels,
    read_xcaf_document,
    traverse_model_structure,
)

__all__ = [
    "ModelStructureExtraction",
    "ModelStructureLimitExceeded",
    "ModelStructureNode",
    "DeflectionSettings",
    "ExtractionLimits",
    "ExtractionOptions",
    "GeoFingerprint",
    "Instance",
    "StructureReport",
    "UniqueGeometry",
    "model_structure_support_available",
    "detect_structure",
    "extract_model_structure",
]

logger = OperationalLogger(__name__)


def model_structure_support_available() -> bool:
    """True when the optional CAD/mesh dependencies this pipeline needs are installed.

    Probed with find_spec, never a real import: the API process calls this, and an
    actual `from OCC.Core...` import would map OCC's native libraries into the server —
    the exact process the OCC subprocess isolation exists to keep them out of. The
    submodules themselves are located, not executed (only their parent packages'
    __init__ run, which load no native code)."""
    from importlib.util import find_spec

    try:
        return all(
            find_spec(name) is not None
            for name in ("trimesh", "OCC.Core.RWGltf", "OCC.Core.STEPCAFControl")
        )
    except (ImportError, ValueError):
        # find_spec raises when a PARENT package (OCC, OCC.Core) is missing or broken.
        return False


def _process_geometry(
    document: object,
    geometry: UniqueGeometry,
    options: ExtractionOptions,
    work_dir: Path,
    skipped: list[dict],
) -> None:
    stem = sanitize_geometry_id(geometry.geometry_id)

    bbox = component_bbox(geometry.shape)
    diagonal: float | None = None
    if bbox is not None:
        geometry.bbox_mm = bbox[0]
        diagonal = bbox[1]

    deflection = component_deflection(diagonal, options.deflection)
    tessellate_shape(geometry.shape, deflection, options.deflection.angular)
    logger.debug(
        "Component deflection resolved.", event="integration.model_deflection_resolved",
        diagonal_mm=diagonal, deflection_mm=deflection,
    )

    try:
        geometry.fingerprint = compute_fingerprint(geometry.shape, bbox_diag=diagonal)
    except Exception as exc:  # noqa: BLE001 - captured key is best-effort, artifacts still ship
        logger.warning("Component fingerprint failed; retaining render artifacts.",
                       event="integration.model_fingerprint_skipped", error=exc)
        skipped.append(
            {"geometry_id": geometry.geometry_id, "stage": "fingerprint", "error": str(exc)}
        )

    # Zero faces after tessellation = a non-renderable leaf (wire/point/construction
    # geometry), not a failure: keep its identity, instances, and tree node for the future
    # cross-version diff, but emit no artifacts instead of empty GLB/STEP files.
    face_count = triangle_count(geometry.shape)
    if face_count == 0:
        geometry.display_face_count = 0
        geometry.renderable = False
        logger.info(
            "Component has no renderable faces; skipping artifact export.",
            event="integration.model_nonrenderable", face_count=0,
        )
        return

    geometry.display_glb = export_component_glb(document, geometry.label, work_dir, stem)
    geometry.proxy_glb, geometry.display_face_count = decimate_component_glb(
        geometry.display_glb, geometry.color, options.proxy_face_threshold
    )
    geometry.step_bytes = export_component_step(geometry.label, work_dir, stem)


def extract_model_structure(
    step_path: Path,
    *,
    file_version_id: str,
    options: ExtractionOptions | None = None,
) -> ModelStructureExtraction:
    """Extract assembly structure from a STEP file. Deterministic and idempotent: the same
    input yields the same manifest and artifacts. Flattened files short-circuit to a report
    with no component artifacts; a single failing component is skipped and noted, never
    fatal to the run."""
    options = options or ExtractionOptions()
    step_path = Path(step_path)

    scan = scan_step_text(step_path)
    xcaf = read_xcaf_document(step_path)
    roots = free_shape_labels(xcaf.shape_tool)

    if not roots or not confirm_structure(xcaf.shape_tool, roots):
        return ModelStructureExtraction(
            file_version_id=file_version_id,
            report=flattened_report(scan),
        )

    traversal = traverse_model_structure(
        xcaf.shape_tool,
        xcaf.color_tool,
        product_ids=scan.product_ids,
        limits=options.limits,
    )
    report = structured_report(scan, traversal.counts)
    skipped = list(traversal.skipped)

    parent_dir = options.work_dir if options.work_dir is not None else None
    work_dir = Path(tempfile.mkdtemp(prefix="assembly-", dir=parent_dir))
    try:
        for geometry in traversal.geometries.values():
            try:
                _process_geometry(xcaf.document, geometry, options, work_dir, skipped)
            except Exception as exc:  # noqa: BLE001 - one bad component must not abort
                logger.warning(
                    "Component artifacts skipped after extraction failure.",
                    event="integration.model_component_skipped", error=exc,
                )
                geometry.display_glb = None
                geometry.proxy_glb = None
                geometry.step_bytes = None
                skipped.append(
                    {
                        "geometry_id": geometry.geometry_id,
                        "name": geometry.name,
                        "stage": "optimize",
                        "error": str(exc),
                    }
                )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

    geometries = list(traversal.geometries.values())
    manifest = build_manifest(
        file_version_id=file_version_id,
        report=report,
        geometries=geometries,
        instances=traversal.instances,
        nodes=traversal.nodes,
        root_ids=traversal.root_ids,
        skipped_components=skipped,
    )
    manifest_bytes = len(serialize_manifest(manifest))
    if manifest_bytes > options.limits.max_manifest_bytes:
        raise ModelStructureLimitExceeded(
            f"Manifest is {manifest_bytes} bytes, over "
            f"max_manifest_bytes={options.limits.max_manifest_bytes}.",
            details={"limit": "max_manifest_bytes", "value": options.limits.max_manifest_bytes},
        )

    return ModelStructureExtraction(
        file_version_id=file_version_id,
        report=report,
        geometries=geometries,
        instances=traversal.instances,
        nodes=traversal.nodes,
        root_ids=traversal.root_ids,
        skipped_components=skipped,
        manifest=manifest,
    )
