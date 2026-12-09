from __future__ import annotations

import math
from io import BytesIO
from pathlib import Path

from app.core.constants import ErrorCode
from app.core.observability import OperationalLogger
from app.core.errors import ProcessingError
from app.services.model_structure.types import DeflectionSettings

logger = OperationalLogger(__name__)


def _load_trimesh():
    try:
        import trimesh  # type: ignore[import-not-found]
    except ModuleNotFoundError as exc:
        raise ProcessingError(
            ErrorCode.CONVERTER_DEPENDENCY_UNAVAILABLE,
            "trimesh is not installed; per-component mesh optimization is unavailable.",
            details={"dependency": "trimesh"},
        ) from exc
    return trimesh


def component_bbox(
    shape: object,
) -> tuple[tuple[float, float, float, float, float, float], float] | None:
    """(bounds mm, diagonal mm) of a single component, or None when unavailable."""
    try:
        from OCC.Core.Bnd import Bnd_Box

        try:
            from OCC.Core.BRepBndLib import brepbndlib

            add_to_box = brepbndlib.Add
        except (ImportError, AttributeError):
            from OCC.Core.BRepBndLib import brepbndlib_Add as add_to_box
    except ImportError:
        return None

    try:
        box = Bnd_Box()
        add_to_box(shape, box)
        if box.IsVoid():
            return None
        xmin, ymin, zmin, xmax, ymax, zmax = box.Get()
        diagonal = math.sqrt((xmax - xmin) ** 2 + (ymax - ymin) ** 2 + (zmax - zmin) ** 2)
        if not math.isfinite(diagonal) or diagonal <= 0:
            return None
        return (xmin, ymin, zmin, xmax, ymax, zmax), diagonal
    except Exception as exc:  # noqa: BLE001 - never fail meshing over deflection tuning
        logger.warning("Component bounding box failed; using default deflection.",
                       event="integration.model_bbox_skipped", error=exc)
        return None


def component_deflection(bbox_diag: float | None, settings: DeflectionSettings) -> float:
    """Linear chord deflection (mm) adapted to THIS component's size — a 5 mm bolt gets fine
    detail, a 400 mm frame gets coarse — instead of the flat flow's one whole-assembly value."""
    if settings.mode != "adaptive" or bbox_diag is None or bbox_diag <= 0:
        return settings.absolute
    return min(max(bbox_diag * settings.ratio, settings.minimum), settings.maximum)


def tessellate_shape(shape: object, linear_deflection: float, angular_deflection: float) -> None:
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh

    mesh = BRepMesh_IncrementalMesh(shape, linear_deflection, False, angular_deflection, True)
    if hasattr(mesh, "Perform"):
        mesh.Perform()


def triangle_count(shape: object) -> int:
    """Triangles in the shape's stored triangulation. 0 means a non-renderable leaf (wire /
    point / construction geometry) — nothing to export, though the part keeps its identity
    in the manifest."""
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopLoc import TopLoc_Location
    from OCC.Core.TopoDS import topods

    count = 0
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        triangulation = BRep_Tool.Triangulation(
            topods.Face(explorer.Current()), TopLoc_Location()
        )
        if triangulation is not None:
            count += triangulation.NbTriangles()
        explorer.Next()
    return count


def export_component_glb(document: object, label: object, work_dir: Path, stem: str) -> bytes:
    """Write one component's GLB by passing its (referred, untransformed) label as the root.

    Geometry is emitted in MILLIMETERS — the same unit as the manifest's instance
    transforms and bbox_mm — so instancing composes with no unit reconciliation (GLB
    vertices x mm transform directly). This deliberately does NOT match the flat display
    GLB, which RWGltf writes in glTF meters by default: the two are never mixed in one
    scene, and a meters-geometry/mm-transform split would be a silent 1000x placement
    error for the instanced renderer. Axes are left unconverted, like the flat flow.
    Perform() reads the document's length unit as the conversion input, so non-mm source
    documents still normalize to mm.
    """
    from OCC.Core.Message import Message_ProgressRange
    from OCC.Core.RWGltf import RWGltf_CafWriter
    from OCC.Core.TColStd import TColStd_IndexedDataMapOfStringString
    from OCC.Core.TDF import TDF_LabelSequence

    glb_path = work_dir / f"{stem}.glb"
    try:
        writer = RWGltf_CafWriter(str(glb_path), True)
        # Mutate the writer's own converter in place rather than replacing it, so any other
        # writer defaults are preserved. Input is a fallback for documents declaring no
        # unit; Perform() overrides it from the document's length-unit attribute.
        writer.ChangeCoordinateSystemConverter().SetInputLengthUnit(0.001)
        writer.ChangeCoordinateSystemConverter().SetOutputLengthUnit(0.001)
        roots = TDF_LabelSequence()
        roots.Append(label)
        ok = writer.Perform(
            document,
            roots,
            None,
            TColStd_IndexedDataMapOfStringString(),
            Message_ProgressRange(),
        )
        if ok is False or not glb_path.exists():
            raise ProcessingError(
                ErrorCode.GLB_EXPORT_FAILED,
                f"Per-component GLB export failed for '{stem}'.",
            )
        data = glb_path.read_bytes()
    finally:
        glb_path.unlink(missing_ok=True)

    if not data:
        raise ProcessingError(
            ErrorCode.GLB_EXPORT_FAILED,
            f"Per-component GLB export for '{stem}' produced an empty payload.",
        )
    return data


def _apply_uniform_vertex_color(mesh: object, color: tuple[int, int, int], trimesh_module) -> None:
    """Uniform per-vertex color, always opaque. Vertex (not face) colors avoid trimesh's
    scipy-backed face->vertex conversion, and a sub-255 alpha would flag the GLB material
    as alphaMode=BLEND (see the flat flow's proxy notes)."""
    import numpy as np

    vertex_count = len(getattr(mesh, "vertices", []))
    if vertex_count <= 0:
        return
    rgba = [max(0, min(255, int(c))) for c in color[:3]] + [255]
    vertex_colors = np.tile(np.array(rgba, dtype=np.uint8), (vertex_count, 1))
    mesh.visual = trimesh_module.visual.ColorVisuals(mesh=mesh, vertex_colors=vertex_colors)


def decimate_component_glb(
    display_glb: bytes,
    color: tuple[int, int, int] | None,
    face_threshold: int,
) -> tuple[bytes | None, int]:
    """(proxy GLB or None, display face count). Because geometry is deduped, this runs once
    per unique part; light components (<= face_threshold faces) skip the proxy entirely."""
    trimesh_module = _load_trimesh()
    loaded = trimesh_module.load(BytesIO(display_glb), file_type="glb", force="scene")
    if isinstance(loaded, trimesh_module.Trimesh):
        parts = [loaded]
    else:
        parts = [
            geom
            for geom in loaded.geometry.values()
            if isinstance(geom, trimesh_module.Trimesh) and len(geom.faces) > 0
        ]
    face_count = sum(len(part.faces) for part in parts)
    if not parts or face_count <= face_threshold:
        return None, face_count

    target = max(1000, face_count // 10)
    if target >= face_count:
        return None, face_count

    try:
        merged = parts[0] if len(parts) == 1 else trimesh_module.util.concatenate(parts)
        proxy = merged.simplify_quadric_decimation(face_count=target)
        if proxy is None or len(proxy.faces) == 0:
            return None, face_count
        _apply_uniform_vertex_color(proxy, color or (200, 200, 200), trimesh_module)
        exported = trimesh_module.Scene(proxy).export(file_type="glb")
    except Exception as exc:  # noqa: BLE001 - a proxy is optional, never fatal
        logger.warning("Component proxy failed; retaining the display mesh.",
                       event="integration.model_proxy_skipped", face_count=face_count, error=exc)
        return None, face_count

    if isinstance(exported, str):
        exported = exported.encode("utf-8")
    if not exported:
        return None, face_count
    return bytes(exported), face_count
