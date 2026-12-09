from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from app.core.constants import ErrorCode
from app.core.observability import OperationalLogger
from app.core.errors import ProcessingError
from app.services.model_structure.types import (
    ModelStructureLimitExceeded,
    ModelStructureNode,
    ExtractionLimits,
    Instance,
    UniqueGeometry,
)

logger = OperationalLogger(__name__)


@dataclass(slots=True)
class TraversalResult:
    geometries: dict[str, UniqueGeometry] = field(default_factory=dict)
    instances: list[Instance] = field(default_factory=list)
    nodes: list[ModelStructureNode] = field(default_factory=list)
    root_ids: list[str] = field(default_factory=list)
    skipped: list[dict] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=dict)


@dataclass(slots=True)
class XcafDocument:
    """The loaded document plus its tools, bound together. The tools are only valid while
    the document handle is alive — returning them separately invites the caller to drop the
    document and query tools over a garbage-collected OCAF framework (labels vanish)."""

    document: object
    shape_tool: object
    color_tool: object


def read_xcaf_document(step_path: Path) -> XcafDocument:
    """Load a STEP file into an XCAF document.

    Raises ProcessingError(CONVERTER_DEPENDENCY_UNAVAILABLE) when pythonocc is absent so the
    caller can degrade to `skipped_unavailable` without touching the flat flow.
    """
    try:
        from OCC.Core.IFSelect import IFSelect_RetDone
        from OCC.Core.STEPCAFControl import STEPCAFControl_Reader
        from OCC.Core.TDocStd import TDocStd_Document
        from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool
    except ImportError as exc:
        raise ProcessingError(
            ErrorCode.CONVERTER_DEPENDENCY_UNAVAILABLE,
            "pythonocc-core is not installed; assembly extraction is unavailable.",
            details={"dependency": "pythonocc-core"},
        ) from exc

    document = TDocStd_Document("kyumi-assembly-extraction")
    reader = STEPCAFControl_Reader()
    # No SetPropsMode here: with props mode on, transferring a single-part STEP (e.g. a
    # previously exported component) yields zero shape labels on this OCC build.
    for setter_name in ("SetColorMode", "SetNameMode", "SetLayerMode"):
        setter = getattr(reader, setter_name, None)
        if callable(setter):
            setter(True)

    read_status = reader.ReadFile(str(step_path))
    if read_status != IFSelect_RetDone:
        raise ProcessingError(
            ErrorCode.CAD_READ_FAILED,
            f"pythonocc-core could not parse '{step_path.name}' for assembly extraction.",
        )
    if reader.Transfer(document) is False:
        raise ProcessingError(
            ErrorCode.CAD_READ_FAILED,
            f"No CAD document was produced from '{step_path.name}' for assembly extraction.",
        )

    return XcafDocument(
        document=document,
        shape_tool=XCAFDoc_DocumentTool.ShapeTool(document.Main()),
        color_tool=XCAFDoc_DocumentTool.ColorTool(document.Main()),
    )


def free_shape_labels(shape_tool: object) -> list[object]:
    """Top-level (free) shape labels, each detached into Python-owned storage.

    pythonocc wraps NCollection ``Value()`` as a borrowed pointer into the sequence's own
    node storage (``thisown=False``), so a label lifted out of a local TDF_LabelSequence
    dangles the moment the sequence is destroyed and segfaults the interpreter once the
    freed node is reused (TDF_Label::FindAttribute via IsAssembly — intermittent,
    heap-state dependent). ``TDF_Label`` has no wrapped copy constructor on this build,
    so each label is re-resolved from its entry path into a fresh Python-created
    TDF_Label, which owns its storage and stays valid as long as the document does.
    Never return ``Value()`` results from a container that doesn't outlive them.
    """
    from OCC.Core.TCollection import TCollection_AsciiString
    from OCC.Core.TDF import TDF_Label, TDF_LabelSequence, TDF_Tool

    labels = TDF_LabelSequence()
    shape_tool.GetFreeShapes(labels)
    if labels.Length() == 0 and hasattr(shape_tool, "GetShapes"):
        shape_tool.GetShapes(labels)

    detached: list[object] = []
    for index in range(1, labels.Length() + 1):
        aliased = labels.Value(index)  # borrowed: valid only while `labels` is alive
        entry = TCollection_AsciiString()
        TDF_Tool.Entry(aliased, entry)
        label = TDF_Label()
        TDF_Tool.Label(aliased.Data(), entry.ToCString(), label, False)
        detached.append(label)
    return detached


def entry_of(label: object) -> str:
    from OCC.Core.TCollection import TCollection_AsciiString
    from OCC.Core.TDF import TDF_Tool

    out = TCollection_AsciiString()
    TDF_Tool.Entry(label, out)
    return out.ToCString()


def label_name(label: object) -> str | None:
    try:
        name = label.GetLabelName()
    except Exception:  # noqa: BLE001 - name lookup must never break the walk
        return None
    # Auto-generated occurrence names are treated as unset so the referred label's real
    # product name is used instead: XCAF names unnamed reference labels "=>[0:1:1:3]",
    # and SolidWorks-authored STEP names each occurrence with its raw
    # NEXT_ASSEMBLY_USAGE_OCCURRENCE id ("NAUO26"). Strictly NAUO+digits — a real
    # product name that merely starts with "NAUO" survives.
    if not name or name.startswith("=>"):
        return None
    if name.startswith("NAUO") and name[4:].isdigit():
        return None
    return name


def trsf_to_column_major(trsf: object) -> tuple[float, ...]:
    """gp_Trsf -> 16 floats, column-major (three.js Matrix4.fromArray order), mm."""
    m = [[trsf.Value(row, col) for col in (1, 2, 3, 4)] for row in (1, 2, 3)]
    return (
        m[0][0], m[1][0], m[2][0], 0.0,
        m[0][1], m[1][1], m[2][1], 0.0,
        m[0][2], m[1][2], m[2][2], 0.0,
        m[0][3], m[1][3], m[2][3], 1.0,
    )


def geometry_color(label: object) -> tuple[int, int, int] | None:
    """Color set on a label. Static-call form: the instance-bound overload mis-dispatches in
    pythonocc (see DataExchange.py upstream, which does the same). Surf, then Gen, then Curv."""
    from OCC.Core.Quantity import Quantity_Color
    from OCC.Core.XCAFDoc import XCAFDoc_ColorTool

    color = Quantity_Color()
    for color_type in (1, 0, 2):
        try:
            if XCAFDoc_ColorTool.GetColor(label, color_type, color):
                return (
                    round(color.Red() * 255),
                    round(color.Green() * 255),
                    round(color.Blue() * 255),
                )
        except Exception:  # noqa: BLE001 - color lookup must never break the walk
            return None
    return None


def instance_color(shape_tool: object, color_tool: object, comp_label: object) -> tuple[int, int, int] | None:
    """Per-occurrence color override: color on the component label, then the instance color
    registered against the located component shape."""
    direct = geometry_color(comp_label)
    if direct is not None:
        return direct
    try:
        from OCC.Core.Quantity import Quantity_Color

        shape = shape_tool.GetShape(comp_label)
        if shape is None or shape.IsNull():
            return None
        color = Quantity_Color()
        for color_type in (1, 0, 2):
            if color_tool.GetInstanceColor(shape, color_type, color):
                return (
                    round(color.Red() * 255),
                    round(color.Green() * 255),
                    round(color.Blue() * 255),
                )
    except Exception:  # noqa: BLE001
        return None
    return None


def traverse_model_structure(
    shape_tool: object,
    color_tool: object,
    *,
    product_ids: dict[str, str | None],
    limits: ExtractionLimits,
) -> TraversalResult:
    """Walk the XCAF product tree into unique geometries, instances, and the node tree.

    Two identifiers are tracked and never conflated: `geometry_id` (entry of the REFERRED
    label, shared by every placement of the same part — the dedup key) and the node/instance
    id (the occurrence path of entries from the root, unique per placement). Placements live
    on component labels, so the referred shape is resolved before the assembly/leaf branch.
    """
    from OCC.Core.TDF import TDF_Label, TDF_LabelSequence
    from OCC.Core.gp import gp_Trsf

    result = TraversalResult()
    component_entries: set[str] = set()

    def check_limits() -> None:
        if len(result.instances) > limits.max_instances:
            raise ModelStructureLimitExceeded(
                f"Assembly exceeds max_instances={limits.max_instances}.",
                details={"limit": "max_instances", "value": limits.max_instances},
            )
        if len(result.geometries) > limits.max_unique_geometries:
            raise ModelStructureLimitExceeded(
                f"Assembly exceeds max_unique_geometries={limits.max_unique_geometries}.",
                details={"limit": "max_unique_geometries", "value": limits.max_unique_geometries},
            )

    def register_leaf(
        referred: object,
        occ_path: str,
        parent_id: str | None,
        world: object,
        comp_label: object,
        name: str,
    ) -> ModelStructureNode:
        geometry_id = entry_of(referred)
        geometry = result.geometries.get(geometry_id)
        if geometry is None:
            shape = shape_tool.GetShape(referred)
            if shape is None or shape.IsNull():
                raise ProcessingError(
                    ErrorCode.CAD_READ_FAILED,
                    f"Referred label {geometry_id} produced a null shape.",
                )
            geometry_name = label_name(referred) or name
            geometry = UniqueGeometry(
                geometry_id=geometry_id,
                name=geometry_name,
                color=geometry_color(referred),
                product_id=product_ids.get(geometry_name),
                product_name=geometry_name if geometry_name in product_ids else None,
                label=referred,
                shape=shape,
            )
            result.geometries[geometry_id] = geometry
            check_limits()

        geometry.instance_count += 1
        override = instance_color(shape_tool, color_tool, comp_label) if comp_label is not None else None
        result.instances.append(
            Instance(
                instance_id=occ_path,
                geometry_id=geometry_id,
                parent_id=parent_id,
                name=name,
                transform=trsf_to_column_major(world),
                color=override or geometry.color,
            )
        )
        check_limits()
        node = ModelStructureNode(
            node_id=occ_path,
            name=name,
            node_type="component",
            parent_id=parent_id,
            geometry_id=geometry_id,
        )
        result.nodes.append(node)
        return node

    def walk(
        referred: object,
        occ_path: str,
        parent_id: str | None,
        world: object,
        comp_label: object,
        depth: int,
    ) -> ModelStructureNode | None:
        if depth > limits.max_tree_depth:
            raise ModelStructureLimitExceeded(
                f"Assembly exceeds max_tree_depth={limits.max_tree_depth}.",
                details={"limit": "max_tree_depth", "value": limits.max_tree_depth},
            )
        name = label_name(comp_label) or label_name(referred) or entry_of(referred)

        if shape_tool.IsAssembly(referred):
            components = TDF_LabelSequence()
            shape_tool.GetComponents(referred, components)
            children: list[str] = []
            for index in range(1, components.Length() + 1):
                comp = components.Value(index)
                comp_entry = entry_of(comp)
                component_entries.add(comp_entry)
                child_path = f"{occ_path}/{comp_entry}"
                try:
                    referred_child = TDF_Label()
                    if not shape_tool.GetReferredShape(comp, referred_child):
                        result.skipped.append(
                            {"path": child_path, "error": "component has no referred shape"}
                        )
                        continue
                    local = shape_tool.GetLocation(comp).Transformation()
                    child = walk(
                        referred_child,
                        child_path,
                        occ_path,
                        world.Multiplied(local),
                        comp,
                        depth + 1,
                    )
                except ModelStructureLimitExceeded:
                    raise
                except Exception as exc:  # noqa: BLE001 - one bad component must not abort
                    logger.warning("Malformed component skipped during traversal.",
                                   event="integration.model_traversal_skipped", depth=depth + 1, error=exc)
                    result.skipped.append({"path": child_path, "error": str(exc)})
                    continue
                if child is not None:
                    children.append(child.node_id)
            node = ModelStructureNode(
                node_id=occ_path,
                name=name,
                node_type="assembly",
                parent_id=parent_id,
                children=tuple(children),
            )
            result.nodes.append(node)
            return node

        # IsSimpleShape (not `not IsAssembly`): IsAssembly is unreliable on malformed STEP.
        if shape_tool.IsSimpleShape(referred):
            return register_leaf(referred, occ_path, parent_id, world, comp_label, name)

        result.skipped.append(
            {"path": occ_path, "error": "label is neither an assembly nor a simple shape"}
        )
        return None

    for root in free_shape_labels(shape_tool):
        node = walk(root, entry_of(root), None, gp_Trsf(), None, 1)
        if node is not None:
            result.root_ids.append(node.node_id)

    result.counts = {
        "components": len(component_entries),
        "instances": len(result.instances),
        "unique_geometries": len(result.geometries),
    }
    return result
