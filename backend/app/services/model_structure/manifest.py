from __future__ import annotations

import json
import re

from app.core.constants import ASSEMBLIES_STORAGE_PREFIX
from app.services.model_structure.types import (
    MANIFEST_VERSION,
    ModelStructureNode,
    FINGERPRINT_SPEC,
    GeoFingerprint,
    Instance,
    StructureReport,
    UniqueGeometry,
)

_SANITIZE_RE = re.compile(r"[:/]")


def sanitize_geometry_id(geometry_id: str) -> str:
    return _SANITIZE_RE.sub("_", geometry_id)


def model_structure_prefix(file_version_id: str) -> str:
    return f"{ASSEMBLIES_STORAGE_PREFIX}/{file_version_id}"


def manifest_storage_path(file_version_id: str) -> str:
    return f"{model_structure_prefix(file_version_id)}/manifest.json"


def component_step_storage_path(file_version_id: str, geometry_id: str) -> str:
    return f"{model_structure_prefix(file_version_id)}/components/{sanitize_geometry_id(geometry_id)}.step"


def geometry_glb_storage_path(file_version_id: str, geometry_id: str) -> str:
    return f"{model_structure_prefix(file_version_id)}/geometry/{sanitize_geometry_id(geometry_id)}.glb"


def proxy_glb_storage_path(file_version_id: str, geometry_id: str) -> str:
    return f"{model_structure_prefix(file_version_id)}/geometry/{sanitize_geometry_id(geometry_id)}.proxy.glb"


def _extractor_provenance() -> dict:
    pythonocc_version: str | None = None
    occt_version: str | None = None
    try:
        import OCC  # type: ignore[import-not-found]

        pythonocc_version = getattr(OCC, "VERSION", None)
    except ImportError:
        pass
    try:
        from OCC.Core.Standard import Standard_Version  # type: ignore[import-not-found]

        occt_version = Standard_Version.String()
    except Exception:  # noqa: BLE001 - provenance is best-effort
        # Standard_Version is not wrapped by pythonocc; pythonocc-core's version mirrors
        # the OCCT release it wraps, so it is the honest fallback.
        occt_version = pythonocc_version
    return {
        "occt_version": occt_version,
        "pythonocc_version": pythonocc_version,
        "fingerprint_spec": FINGERPRINT_SPEC,
    }


def _fingerprint_payload(fingerprint: GeoFingerprint | None) -> dict | None:
    if fingerprint is None:
        return None
    return {
        "hash": fingerprint.hash,
        "volume": fingerprint.volume,
        "area": fingerprint.area,
        "principal_moments": list(fingerprint.principal_moments),
        "handedness": fingerprint.handedness,
        "bbox_diag": fingerprint.bbox_diag,
    }


def _node_payload(node: ModelStructureNode) -> dict:
    payload: dict = {
        "id": node.node_id,
        "name": node.name,
        "type": node.node_type,
        "parent": node.parent_id,
    }
    if node.node_type == "assembly":
        payload["children"] = list(node.children)
    else:
        payload["geometry_id"] = node.geometry_id
    return payload


def _instance_payload(instance: Instance) -> dict:
    return {
        "instance_id": instance.instance_id,
        "geometry_id": instance.geometry_id,
        "parent": instance.parent_id,
        "name": instance.name,
        "transform": list(instance.transform),
        "color": list(instance.color) if instance.color is not None else None,
    }


def _geometry_payload(geometry: UniqueGeometry, file_version_id: str) -> dict:
    # Render-skip contract: `display_glb == null` is the SOLE render-skip signal, covering
    # both cases distinguished by `renderable`: renderable=false means the leaf has no
    # faces by nature (wire/point/construction geometry — no artifacts attempted);
    # renderable=true with a null display_glb means the export FAILED. Instances and tree
    # nodes referencing either are intentionally kept for identity/diffing.
    # `skipped_components` is diagnostic-only, never a render signal — an entry there can
    # belong to a perfectly renderable geometry (e.g. stage "fingerprint").
    # A null proxy_glb on its own just means a light component with no LOD.
    return {
        "id": geometry.geometry_id,
        "name": geometry.name,
        "product_id": geometry.product_id,
        "product_name": geometry.product_name,
        "geo_fingerprint": _fingerprint_payload(geometry.fingerprint),
        "color": list(geometry.color) if geometry.color is not None else None,
        "bbox_mm": list(geometry.bbox_mm) if geometry.bbox_mm is not None else None,
        "source_step": (
            component_step_storage_path(file_version_id, geometry.geometry_id)
            if geometry.step_bytes is not None
            else None
        ),
        "display_glb": (
            geometry_glb_storage_path(file_version_id, geometry.geometry_id)
            if geometry.display_glb is not None
            else None
        ),
        # Explicit null when no LOD exists (a light component) — distinct from "failed",
        # which lands in skipped_components.
        "proxy_glb": (
            proxy_glb_storage_path(file_version_id, geometry.geometry_id)
            if geometry.proxy_glb is not None
            else None
        ),
        "instance_count": geometry.instance_count,
        "renderable": geometry.renderable,
        "display_face_count": geometry.display_face_count,
    }


def build_manifest(
    *,
    file_version_id: str,
    report: StructureReport,
    geometries: list[UniqueGeometry],
    instances: list[Instance],
    nodes: list[ModelStructureNode],
    root_ids: list[str],
    skipped_components: list[dict],
) -> dict:
    """The versioned downstream contract (design §4): tree + instances + geometry refs +
    cross-version keys. Consumers branch on manifest_version.

    Units: ONE unit everywhere. Transforms (16 floats, column-major, right-handed,
    world-space), bbox_mm, fingerprint scalars, AND the per-component GLB vertex data are
    all millimeters (`glb_unit` states it explicitly), so an instanced renderer applies
    transforms to geometry directly.

    Rendering: `display_glb == null` on a geometry is the SOLE render-skip signal
    (`renderable` says why: false = faceless by nature, true = export failed). Instances
    and tree nodes referencing such geometries are intentionally kept for identity and the
    future cross-version diff. `skipped_components` (keyed by geometry_id + stage) is
    diagnostic-only and must never drive rendering — a fingerprint-stage entry belongs to a
    geometry that renders fine.
    """
    return {
        "manifest_version": MANIFEST_VERSION,
        "source_file_version_id": file_version_id,
        "has_model_structure": report.has_model_structure,
        "schema": report.schema,
        "unit": "mm",
        # Explicit because glTF nominally means meters: these GLBs are deliberately mm so
        # geometry and instance transforms share one unit.
        "glb_unit": "mm",
        "extractor": _extractor_provenance(),
        "counts": dict(report.counts),
        "root_ids": list(root_ids),
        "nodes": [_node_payload(node) for node in nodes],
        "instances": [_instance_payload(instance) for instance in instances],
        "geometries": [_geometry_payload(geometry, file_version_id) for geometry in geometries],
        "skipped_components": list(skipped_components),
    }


def serialize_manifest(manifest: dict) -> bytes:
    return json.dumps(manifest, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
