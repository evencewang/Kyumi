"""Lab-only STEP to CAD display bundle. Run as an isolated subprocess.

per-definition-work-units (plan S3.2, A.1): the parent reads the STEP and writes every occurrence's retained BREP with
the shipped writer, before anything is meshed; then each definition unit runs (definition_units.py), in source order,
and every unit result goes through the unit record format (unit_record.py) before assembly; assembly builds the
manifest, the snap data and the display in source order, with today's key orders, and makes no kernel call. Exact data
is computed per occurrence on its own read, exactly as before; pin directions once per definition. The validity check
behind `geometryClass` and `capEligible` runs once per unit (classify-cad-parts-once-per-definition): the unit's head
is classified on its own read; a copy takes the head's class when `guard()` is None or "edges" (its placement, topology
and vertices fit the head); any other copy is classified on its own read before it is meshed. Each unit's head is
meshed as its own located read, as before, and its copies are sent as instances of the head only when every copy guard
holds, so each unit is tessellated once. Keys, per-definition seconds, guard fallbacks and the stage times go to the
optional `definitions_path` sidecar, never into the bundle (design Decision 14). Likewise, restapi
deliver-cad-deviation-sidecar: with `deviation_path` each drawn occurrence's mesh is measured in its unit and the
per-face values go to the `deviation.json` sidecar (deviation.write_sidecar), never into the bundle. restapi
supervise-cad-build-process-tree: with a `cpu_budget` of 2 or more the units may run in a pool of spawned workers
(unit_pool.py), which return the same records, so the output and the sidecars are the same for any worker count.
convert-cad-view-before-index (plan §15, AUTHORING C2): every unit runs in two passes, each on its own fresh reads. The
view pass (definition_units.run_view_unit) draws: it makes only what the picture needs, and once its last unit is in,
a caller that gave `view_path` gets the view display there (the final display's payload with every index field null)
and one `on_view` call. The index pass (run_index_unit) makes everything measuring needs, on reads that are never
meshed, and reports how far it is through `progress`. The parent merges the two passes' records into the records
assembly has always read, so the bundle and the deviation sidecar are the same bytes as the one-pass conversion's,
with or without callbacks, serial or pooled, at any budget. In the pool the index tasks queue behind the view tasks, so
index work overlaps the last view tasks and never delays one; without the pool the view units run first.
"""

import json, sys, hashlib, logging, os, platform, statistics, tempfile, shutil, time
import OCC
from .basis import ANGULAR_DEFLECTION
from . import unit_pool
from .definition_units import (BOTH_PASSES, bake, fingerprint_dicts, merged_guard, redraw, run_index_unit,
                               run_view_unit, unset)
from .deviation import sidecar_entries, write_sidecar as write_deviation_sidecar
from .display_format import encode_display, SUFFIX
from .geometry import identity, entities, file_digest, relative, rigid  # noqa: F401 - relative, rigid stay here
from .progress import Callbacks, IndexingReporter
from .unit_record import FACE_DEVIATION, read_unit, write_unit
from .xcaf_import import MODEL_NAME, compound, display_groups, face_order_invariant, read_step, same_face_invariant
from pathlib import Path
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_VERTEX, TopAbs_WIRE
from OCC.Core.TopExp import topexp
from OCC.Core.TopTools import TopTools_IndexedMapOfShape
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.BRepCheck import BRepCheck_Analyzer
from OCC.Core.BRepTools import breptools
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCC.Core.Bnd import Bnd_Box
from OCC.Core.BRepBndLib import brepbndlib

logger = logging.getLogger(__name__)

DISPLAY = "display" + SUFFIX
SIDECAR_SCHEMA = 1  # definitions.json (design Decision 14); versioned apart from the output


class FloatingPointEnvironmentError(RuntimeError):
    """The process flushes subnormal numbers to zero (FTZ or DAZ on, for example after a library built with fast-math
    loaded), which can change output bytes silently. An environment fault, never a read failure of the user's file."""


def subnormals_survive():
    """True when subnormal numbers survive arithmetic, i.e. FTZ and DAZ are both off. The operand is read at run time:
    CPython folds arithmetic on literals at compile time."""
    tiny = sys.float_info.min
    return tiny / 4.0 * 4.0 == tiny


def check_float_environment():
    if not subnormals_survive():
        raise FloatingPointEnvironmentError(
            "The floating-point environment flushes subnormal numbers to zero; conversion refused")


def definition_units(groups):
    """The units: occurrences of one XCAF definition that share the first occurrence's TShape, orientation and type
    (IsPartner), as lists of part indices in source order, ordered by their first occurrence. A loose-face compound is
    a new shape per occurrence, so it is always a unit of its own."""
    units, by_definition = [], {}
    for index, group in enumerate(groups):
        definition, shape = group.get("definition"), group["shape"]
        for unit in by_definition.get(definition, []) if definition is not None else []:
            head = groups[unit[0]]["shape"]
            if shape.IsPartner(head) and shape.Orientation() == head.Orientation() and shape.ShapeType() == head.ShapeType():
                unit.append(index)
                break
        else:
            units.append([index])
            if definition is not None:
                by_definition.setdefault(definition, []).append(units[-1])
    return units


def uncovered(shape, covered_edges, covered_vertices):
    """The top-level wires, edges and vertices no displayed part covers (what skippedGeometry counts), each wire kept
    whole, so the geometry check sees them in their wire context (design Decision 5)."""
    items, taken_edges, taken_vertices = [], TopTools_IndexedMapOfShape(), TopTools_IndexedMapOfShape()
    for wire in entities(shape, TopAbs_WIRE):
        edges = entities(wire, TopAbs_EDGE)
        if edges and not any(covered_edges.Contains(edge) for edge in edges):
            items.append(wire)
            topexp.MapShapes(wire, TopAbs_EDGE, taken_edges)
            topexp.MapShapes(wire, TopAbs_VERTEX, taken_vertices)
    for edge in entities(shape, TopAbs_EDGE):
        if not covered_edges.Contains(edge) and not taken_edges.Contains(edge):
            items.append(edge)
            topexp.MapShapes(edge, TopAbs_VERTEX, taken_vertices)
    items += [vertex for vertex in entities(shape, TopAbs_VERTEX)
              if not covered_vertices.Contains(vertex) and not taken_vertices.Contains(vertex)]
    return items


def histogram(values):
    counts = {}
    for value in values:
        counts[str(value)] = counts.get(str(value), 0) + 1
    return dict(sorted(counts.items(), key=lambda item: int(item[0])))


def write_sidecar(path, sidecar):
    """definitions.json by a temporary file and os.replace, so a reader never sees half a file."""
    path = Path(path)
    temporary = path.with_name(path.name + ".pending")
    temporary.write_text(json.dumps(sidecar, allow_nan=False, separators=(",", ":")))
    os.replace(temporary, path)


def refusal(groups, units, definitions, records, source_orders):
    """The refusal assembly raises, or None: for the lowest part index, its unit's face order that did not survive
    canonicalisation (checked at the unit's head) or the part's own shipped refusal (a face that could not be
    tessellated, no displayable faces, an edge that could not be sampled); without any part, that. It reads only what
    the view pass makes (`faceOrder`, `refusal`), so the answer is known as soon as every part is drawn: a refused
    file hands over no view, and its refusal is still raised after the index pass, where it always was
    (convert-cad-view-before-index, design Decisions 5 and 12). No kernel call."""
    unit_of = {index: number for number, unit in enumerate(units) for index in unit}
    for index in range(len(groups)):
        number = unit_of[index]
        if index == units[number][0] and not same_face_invariant(source_orders[number], definitions[number]["faceOrder"]):
            return "Source face appearance order did not survive canonicalisation"
        if records[index]["refusal"] is not None:
            return records[index]["refusal"]
    return None if groups else "No displayable faces"


def assemble(groups, units, definitions, records, source_orders, paths, skipped, view=False):
    """The bundle's parts, manifest parts, snap data, instances and stats from the unit records, in source order with
    today's key orders (design Decision 1, step 4), appending each part's skippedGeometry entries in today's order.
    Reads records and the groups' metadata only: no kernel call. A refusal is raised for the lowest part index.
    With `view` (convert-cad-view-before-index, design Decision 5) the records are the view pass's, and the parts are
    the view display's: built by the same statements, so every field of a part is the final one's, except what the
    index pass makes. Every part's geometryClass, capEligible and topologyDigest is None and so is its snap data, with
    no skippedGeometry entry about it; no manifest part is made. The view's parts are for encode_display only: an
    instance's in-memory `vertices`, `normals` and `edges` are its head's, not baked, because the encoder writes an
    instance as its head's buffers, its matrix and its own `obj_vertices` and never reads them."""
    message = refusal(groups, units, definitions, records, source_orders)
    if message is not None:
        raise ValueError(message)
    unit_of = {index: number for number, unit in enumerate(units) for index in unit}
    snap_geometry, manifest_parts, parts, instances, drawings = {}, {}, [], {}, {}
    entries = [{"headPartId": None, "instancePartIds": [], "fallbacks": [], "edges": None, "edgeTypes": None,
                "triangles": 0} for _ in units]
    counts = dict(faces=0, edges=0, triangles=0)
    for index, group in enumerate(groups):
        number = unit_of[index]
        record = records[index]
        part_id = f"/model/solid-{index + 1}"
        appearances = group["appearance"]
        source_alphas = {item["alpha"] if item else 1 for item in appearances}
        if len(source_alphas) > 1:
            skipped.append({"kind": "appearance", "componentId": group["componentId"],
                            "reason": "mixed per-face opacity retained as metadata; rendered opaque"})
        if view:
            geometry_class = cap_eligible = topology_digest = snap_geometry[part_id] = None  # not known yet
        else:
            geometry_class, cap_eligible = record["geometryClass"], record["capEligible"]
            # A failing exact or directions pass costs this part its snaps and digest, never the import (as shipped).
            if record["snap"] is None or record["directions"] is None:
                snap_geometry[part_id], topology_digest = None, None
                skipped.append({"partId": part_id, "kind": "snapGeometry",
                                "reason": "exact snap points, directions and topology digest unavailable"})
            else:
                snap = record["snap"]
                snap_geometry[part_id] = {
                    "edgeMidpoints": unset(snap["edgeMidpoints"]),
                    "edgeVertices": snap["edgeVertices"].tolist(),
                    "edgeDirections": unset(record["directions"]["edge"]),
                    "edgeCircles": snap["edgeCircles"],
                    "vertexDirections": unset(record["directions"]["vertex"]),
                }
                topology_digest = record["digest"]
        degenerate = set(record["degenerate"].tolist())
        for canonical_index in sorted(degenerate):
            skipped.append({"partId": part_id, "kind": "edge", "canonicalIndex": canonical_index,
                            "reason": "degenerate; not pickable"})
        if not view:
            vertex_count = len(record["objVertices"])
            manifest_parts[part_id] = {
                "file": paths[index].name,
                "sha256": record["sha256"],
                "topology": fingerprint_dicts(record["topology"]),
                "geometryClass": geometry_class,
                "capEligible": cap_eligible,
                "topologyDigest": topology_digest,
                "placement": {"identity": True, "coordinates": "world-mm"},
                "entityMap": {
                    "face": [{"id": f"{part_id}/face/{i}", "canonicalIndex": i} for i in range(record["faces"])],
                    "edge": [{"id": f"{part_id}/edge/{i}", "canonicalIndex": i} for i in range(record["edges"])
                             if i not in degenerate],
                    "vertex": [{"id": f"{part_id}/vertex/{i}", "canonicalIndex": i} for i in range(vertex_count)],
                },
            }
        if record["instanceOf"] is not None:
            # A copy that passed every guard: sent once as an instance of its unit's head (an earlier part, drawn
            # whole); its in-memory arrays are what the display decoder bakes from the head's.
            head, matrix = record["instanceOf"], record["instanceMatrix"]
            instances[index] = (head, matrix.tolist())
            # The view is only encoded, and the encoder never reads an instance's baked arrays: the view skips them.
            drawing = drawings[head] if view else bake(drawings[head], matrix)
            entries[number]["instancePartIds"].append(part_id)
        else:
            drawing = drawings[index] = record["drawing"]  # the head, or a fallback: its own located mesh, as today
            if record["guard"] is None:
                entries[number].update(headPartId=part_id, edges=len(drawing["segments_per_edge"]),
                                       edgeTypes=histogram(drawing["edge_types"].tolist()),
                                       triangles=len(drawing["triangles"]) // 3)
            else:
                entries[number]["fallbacks"].append({"partId": part_id, "guard": record["guard"]})
        # The large drawing arrays stay numpy arrays (the encoder writes them without a Python loop); the short ones
        # are the plain lists today's callers read.
        drawing = {"vertices": drawing["vertices"], "normals": drawing["normals"], "triangles": drawing["triangles"],
                   "edges": drawing["edges"], "obj_vertices": record["objVertices"].reshape(-1).tolist(),
                   "triangles_per_face": drawing["triangles_per_face"].tolist(),
                   "segments_per_edge": drawing["segments_per_edge"].tolist(),
                   "face_types": drawing["face_types"].tolist(), "edge_types": drawing["edge_types"].tolist()}
        parts.append(
            dict(
                id=part_id,
                name=group["name"],
                renderback=group["renderback"],
                type="shapes",
                subtype="solid",
                geometryClass=geometry_class,
                capEligible=cap_eligible,
                topologyDigest=topology_digest,
                shape=drawing,
                state=[1, 1],
                componentId=group["componentId"],
                faceColors=[item["color"] if item else None for item in appearances],
                faceAlpha=[item["alpha"] if item else 1 for item in appearances],
                colorSource="source" if any(appearances) else "fallback",
                color=next((item["color"] for item in appearances if item), "#b9c2cc"),
                alpha=next(iter(source_alphas)) if len(source_alphas) == 1 else 1,
                loc=[[0, 0, 0], [0, 0, 0, 1]],
                bb=None,
            )
        )
        counts["faces"] += len(drawing["triangles_per_face"])
        counts["edges"] += len(drawing["segments_per_edge"])
        counts["triangles"] += len(drawing["triangles"]) // 3
    return parts, manifest_parts, snap_geometry, instances, counts, entries


def display_payload(envelope, counts, parts, snap_geometry, validation, skipped):
    """The display payload around its parts, for the final display and for the view display alike
    (convert-cad-view-before-index, design Decision 5): `envelope` holds what is known before any part is drawn
    (name, bounds, bundleId, assemblyTree, contract, sourceUnits, authorSystem). The view passes its own parts and
    stats, None snap data for every part, no validity answer (`validation` None) and the skippedGeometry entries known
    when the drawing is complete; every other field is the final payload's because it is made here."""
    lowx, lowy, lowz, highx, highy, highz = envelope["bounds"]
    name = envelope["name"]
    result = dict(
        name=name,
        stats=counts,
        units="mm",
        shapes=dict(
            version=3,
            id="/model",
            name=name,
            parts=parts,
            loc=[[0, 0, 0], [0, 0, 0, 1]],
            bb=dict(
                xmin=lowx, xmax=highx, ymin=lowy, ymax=highy, zmin=lowz, zmax=highz
            ),
        ),
    )
    result.update(
        bundleId=envelope["bundleId"],
        generation=envelope["bundleId"],
        snapGeometry=snap_geometry,
        assemblyTree=envelope["assemblyTree"],
        contract=envelope["contract"],
        sourceUnits=envelope["sourceUnits"],
        authorSystem=envelope["authorSystem"],
        validation=validation,
        skippedGeometry=skipped,
        capabilities={
            "originalMeasurements": True,
            "assemblyHierarchy": True,
            "sourceColors": True,
            "placements": "baked-world-coordinates",
        },
    )
    return result


def hand_over_view(view_path, callbacks, envelope, groups, units, definitions, records, source_orders, paths, skipped):
    """The view display written at `view_path` and handed to the caller, once the last view record is in
    (convert-cad-view-before-index, design Decision 5). It is the final display's payload built from the view pass's
    records, so every field is the final one's except the index fields, which are None, and `skipped`, prepare's
    standalone entries, gains only what the drawing knows (mixed opacity, degenerate edges), in the final list's
    order. The file is written beside its place and moved there, then `on_view(view_path)` is called once.
    A file the converter refuses hands over nothing: assembly raises its refusal after the index pass. A view that
    cannot be built or written is logged and skipped: it never fails or changes the conversion.
    Python and numpy only, no kernel call: in the pool flow tasks are in flight while it runs."""
    try:
        if refusal(groups, units, definitions, records, source_orders) is not None:
            return
        known = list(skipped)
        parts, _, snap_geometry, instances, counts, _ = assemble(groups, units, definitions, records, source_orders,
                                                                 paths, known, view=True)
        blob = encode_display(display_payload(envelope, counts, parts, snap_geometry, None, known), instances)
        target = Path(view_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        pending = target.with_name(target.name + ".pending")
        pending.write_bytes(blob)
        os.replace(pending, target)
    except Exception as error:  # noqa: BLE001 - an interrupt or an exit is no Exception and propagates
        logger.warning("The view display was not handed over: %s: %s", type(error).__name__, error)
        return
    callbacks.view(view_path)


def derived_validity(shape, covered_edges, covered_vertices, parts, standalone=True):
    """isValid without the whole-model check (design Decision 5): no part classified invalid, and the serial geometry
    check passes on the standalone wires, edges and vertices no part covers. Never ShapeAnalysis, never parallel BRepCheck.
    `standalone` (classify-cad-parts-once-per-definition, Decision 3) is whether the prepare step counted an edge or a
    vertex that no displayed part covers. With False the search for standalone geometry is skipped: it would find
    nothing, so the answer is "no part is invalid". True, the default for a caller that does not know, searches."""
    if any(part["geometryClass"] == "invalid" for part in parts):
        return False
    if not standalone:
        return True
    loose = uncovered(shape, covered_edges, covered_vertices)
    return not loose or bool(BRepCheck_Analyzer(compound(loose)).IsValid())


def unit_weight(unit, sizes):
    """A unit's weight (the pool's submission order and the sidecar): 3 x its first part's BREP bytes + the others'."""
    return 3 * sizes[unit[0]] + sum(sizes[index] for index in unit[1:])


def run_units(tasks, viewed, reporter):
    """The serial flow of the parts stage (convert-cad-view-before-index, design Decisions 1, 9 and 12): every view
    unit in source order, the hand-over (`viewed(view definitions, view records)`), then every index unit in source
    order, each result through the unit record format, as the pool's. Returns what unit_pool.UnitPool.run returns:
    (view results, index results), each (definition records in unit order, occurrence records by part index, seconds
    per unit). `reporter` (progress.IndexingReporter) is started before the first index unit, so after the hand-over,
    updated after each of the index units' work items, on this thread, and finished after the last.
    When a view unit raises, the index units of the units before it run first, in order, and the first error they
    meet is raised instead: the lowest unit's error comes first whichever pass it failed in, as when units ran whole."""
    clock = time.perf_counter
    view_definitions, view_records, view_seconds = [], {}, []
    for number, task in enumerate(tasks):
        started = clock()
        try:
            definition, occurrences = run_view_unit(task)
        except Exception:
            for lower in tasks[:number]:
                run_index_unit(lower)
            raise
        view_definitions.append(read_unit(write_unit(definition)))
        for record in occurrences:
            view_records[record["index"]] = read_unit(write_unit(record))
        view_seconds.append(clock() - started)
    viewed(view_definitions, view_records)
    reporter.start()
    done = [0, 0]  # the parts and the weight the index units have finished

    def tick(weight, parts):
        done[0] += parts
        done[1] += weight
        reporter.update(done[0], done[1])

    definitions, records, seconds = [], {}, []
    for task in tasks:
        started = clock()
        definition, occurrences = run_index_unit(task, tick=tick)
        definitions.append(read_unit(write_unit(definition)))
        for record in occurrences:
            records[record["index"]] = read_unit(write_unit(record))
        seconds.append(clock() - started)
    reporter.finish()
    return (view_definitions, view_records, view_seconds), (definitions, records, seconds)


def same_bits(first, second):
    """Two record values are equal bit for bit: the same integer, or arrays of one dtype and shape and the same bytes."""
    if isinstance(first, int) or isinstance(second, int):
        return type(first) is type(second) and first == second
    return first.dtype == second.dtype and first.shape == second.shape and first.tobytes() == second.tobytes()


def check_same_read(index, drawn, indexed):
    """The fields both passes read from an occurrence (definition_units.BOTH_PASSES) agree bit for bit, or the
    conversion fails: a view never differs silently from the final bundle (design Decision 2)."""
    for name in BOTH_PASSES:
        if not same_bits(drawn[name], indexed[name]):
            raise RuntimeError(f"The view pass and the index pass read /model/solid-{index + 1} differently ({name})")


def merged_record(view, index):
    """One occurrence's record as assembly has always read it, from its view record and its index record
    (convert-cad-view-before-index, design Decision 2): the index record without `indexGuard`, the merged guard (the
    first guard the occurrence fails in definition_units.GUARDS order), and the view record's `drawing`, `refusal`,
    `instanceOf`, `instanceMatrix` and, when measured, `faceDeviationMm`."""
    check_same_read(index["index"], view, index)
    record = {key: value for key, value in index.items() if key != "indexGuard"}
    record["guard"] = merged_guard(view["guard"], index["indexGuard"])
    for name in ("drawing", "refusal", "instanceOf", "instanceMatrix"):
        record[name] = view[name]
    if FACE_DEVIATION in view:
        record[FACE_DEVIATION] = view[FACE_DEVIATION]
    return record


def redraw_disagreements(records, tasks, seconds):
    """Design Decision 4: a copy the view pass held as an instance whose index pass found a guard it fails (its
    topology signature differs from its head's; placement and vertices were tested by both passes on equal fields) is
    drawn from its own read, as the shipped converter draws such a copy, with its unit's task settings: its record
    gets that drawing, no instance and keeps the guard. In part order, on this thread, once no worker is left; each
    redraw's time is added to its unit's index `seconds`. Returns the part ids redrawn: the view display then does not
    show the final drawing."""
    located = {index: (number, path) for number, task in enumerate(tasks) for index, path in task["paths"]}
    redrawn = []
    for index in sorted(records):
        record = records[index]
        if record["instanceOf"] is None or record["guard"] is None:
            continue
        started = time.perf_counter()
        number, path = located[index]
        task = tasks[number]
        drawn = read_unit(write_unit(redraw(index, path, task["linear"], task["angular"], bool(task.get("deviation")))))
        check_same_read(index, drawn, record)
        record.update(drawing=drawn["drawing"], refusal=drawn["refusal"], instanceOf=None, instanceMatrix=None)
        if FACE_DEVIATION in drawn:
            record[FACE_DEVIATION] = drawn[FACE_DEVIATION]
        seconds[number] += time.perf_counter() - started
        redrawn.append(f"/model/solid-{index + 1}")
    if redrawn:
        logger.warning("The view drew %d part(s) as instances whose topology differs from their head's; the final "
                       "bundle draws them from their own reads: %s", len(redrawn), ", ".join(redrawn))
    return redrawn


def convert(source, target, linear_deflection=None, definitions_path=None, deviation_path=None, cpu_budget=None, *,
            view_path=None, on_view=None, progress=None):
    """STEP `source` to a display bundle beside `target`. `cpu_budget` (supervise-cad-build-process-tree): the CPUs
    this conversion may use; 2 or more may run the definition units in a pool of spawned workers (unit_pool.py) with
    the same output, and absent or 1 is the serial conversion. Spawned workers re-import the caller's `__main__`, so a
    script that passes a budget must keep its work under `if __name__ == "__main__":`.

    The three keywords (convert-cad-view-before-index, AUTHORING C2) change no output byte, given or not, whatever the
    callbacks do:
      - `view_path`: once every part is drawn, and without waiting for any index work, the view display is written
        there (format kyumi-cad-display v1: the final display's payload with every field equal, except that each
        part's geometryClass, capEligible and topologyDigest, every part's snap data and `validation` are null and
        `skippedGeometry` holds only what is known then). A file already there is removed when the conversion starts;
        the file is never visible in part. A file the converter refuses hands over nothing, and its refusal is raised
        where it always was, after the index work. A view that cannot be written is logged and skipped.
      - `on_view(view_path)`: called once, right after the view display is in place, before `convert()` returns.
        Never called without `view_path`, for a refused file or when the view could not be written.
      - `progress("indexing", done, total, fraction=...)`: `done` of `total` parts (occurrences) are indexed, and
        `fraction` is the indexed weight over the whole weight (a unit weighs 3 x its head's BREP bytes + each
        copy's, split into three items of the head's bytes and one per copy). First 0 of N at 0.0 when index work
        starts; then at most once per 0.5 s and only when a value changed, no value ever decreasing; last N of N at
        1.0, once. A conversion that fails makes no call after its failure. Serially the first call comes after
        `on_view`; in the pool index work may end before the last part is drawn, so any call, the last one
        included, may come before `on_view`, or without it for a refused file.
    Both callbacks are called on the thread that called `convert()`, between kernel calls; pool workers only add to
    counters this thread reads. An `Exception` from a callback is logged once per conversion and ignored, and later
    calls still happen; `KeyboardInterrupt` and `SystemExit` propagate, and no worker is left running.
    The returned payload carries `viewEqualsFinal`, which the display file never holds: False when the index pass
    found the topology of a copy the view drew as an instance different from its head's (the final bundle then draws
    that copy from its own read, as before, so the view display is not the final drawing), otherwise True."""
    check_float_environment()  # before the source is read
    callbacks = Callbacks(on_view, progress)
    # The pool's workers start now and load the kernel while the parent reads the STEP (row 22, design Decision 3);
    # none outlives the parts stage, whatever happens before it ends.
    pool = unit_pool.start(cpu_budget, source)
    try:
        clock = time.perf_counter
        stages, started = {}, clock()
        target = Path(target)
        source = str(source)
        for sidecar_path in (definitions_path, deviation_path):
            if sidecar_path is not None:
                Path(sidecar_path).unlink(missing_ok=True)  # never a stale sidecar beside a new bundle
        if view_path is not None:
            try:
                Path(view_path).unlink(missing_ok=True)  # never a stale view display either
            except OSError:
                pass  # a view path that cannot be written never fails the conversion; the hand-over logs it
        source_units = ["millimetre"]
        author = None  # the STEP header's originating system (L39); the demo has no header
        if source == "demo":
            shape = BRepAlgoAPI_Cut(
                BRepPrimAPI_MakeCylinder(20, 70).Shape(),
                BRepPrimAPI_MakeCylinder(12, 70).Shape(),
            ).Shape()
            name = "Hollow cylinder"
        else:
            shape, groups, assembly_tree, source_units, author = read_step(source)
            name = MODEL_NAME  # never the upload's name: identical bytes give identical output (design Decision 11)
        if shape.IsNull():
            raise ValueError("STEP contains no shape")
        bounds = Bnd_Box()
        brepbndlib.Add(shape, bounds)
        if bounds.IsVoid():
            raise ValueError("Shape has no bounds")
        lowx, lowy, lowz, highx, highy, highz = bounds.Get()
        diagonal = ((highx - lowx) ** 2 + (highy - lowy) ** 2 + (highz - lowz) ** 2) ** 0.5
        tolerance = max(0.001, min(0.05, diagonal * 0.0001))
        tolerance = linear_deflection if linear_deflection is not None else tolerance
        source_digest = hashlib.sha256(
            b"demo-hollow-cylinder-v1" if source == "demo" else Path(source).read_bytes()
        ).hexdigest()
        bundle_id, contract = identity(
            source_digest,
            {"linearDeflection": tolerance, "angularDeflection": ANGULAR_DEFLECTION},
            OCC.VERSION,
        )
        bundle_root = target.parent / "bundles"
        bundle_root.mkdir(parents=True, exist_ok=True)
        destination = bundle_root / bundle_id
        temporary_bundle = tempfile.TemporaryDirectory(prefix=".pending-", dir=bundle_root)
        staging = Path(temporary_bundle.name)
        if source == "demo":
            groups = [dict(shape=item, name=f"Solid {index + 1}", renderback=back,
                           componentId=f"/assembly/{index + 1}",
                           appearance=[None] * len(entities(item, TopAbs_FACE)))
                      for index, (item, back) in enumerate(display_groups(shape))]
            assembly_tree = dict(id="/assembly", name=name,
                                 partIds=[f"/model/solid-{i+1}" for i in range(len(groups))],
                                 children=[dict(id=group["componentId"], name=group["name"],
                                                partIds=[f"/model/solid-{i+1}"], children=[])
                                           for i, group in enumerate(groups)])
        stages["read"] = clock() - started

        # Prepare (parent): the standalone-geometry counts, every retained BREP written from the unmeshed source, the units.
        mark = clock()
        skipped = []
        covered_edges = TopTools_IndexedMapOfShape()
        covered_vertices = TopTools_IndexedMapOfShape()
        for group in groups:
            topexp.MapShapes(group["shape"], TopAbs_EDGE, covered_edges)
            topexp.MapShapes(group["shape"], TopAbs_VERTEX, covered_vertices)
        standalone = False  # whether the model holds an edge or a vertex that no displayed part covers
        for kind, enum, covered_items in [
            ("edge", TopAbs_EDGE, covered_edges),
            ("vertex", TopAbs_VERTEX, covered_vertices),
        ]:
            count = sum(not covered_items.Contains(item) for item in entities(shape, enum))
            if count:
                standalone = True
                skipped.append(
                    {
                        "kind": kind,
                        "count": count,
                        "reason": "standalone wire/point display unsupported",
                    }
                )
        paths, sizes = [], []
        for index, group in enumerate(groups):
            brep_path = staging / f"part-{index + 1}.brep"
            breptools.Write(group["shape"], str(brep_path))
            paths.append(brep_path)
            sizes.append(brep_path.stat().st_size)
        units = definition_units(groups)
        # The source side of the face-order check, once per unit, on the in-memory group in its definition frame.
        source_orders = [face_order_invariant(groups[unit[0]]["shape"].Located(TopLoc_Location())) for unit in units]
        basis = {"settings": contract["settings"], "converterOutputVersion": contract["converterVersion"],
                 "kernelPackages": contract["kernelPackages"], "kernelBuilds": contract["kernelBuilds"],
                 "machine": platform.machine()}
        stages["prepare"] = clock() - mark

        # Parts: every unit's view pass and index pass, every result through the unit record format; in the pool
        # (row 22) when there is one and it pays (unit_pool.UnitPool.use_for), else in source order here, the view
        # units first. Both flows read back the same records, so assembly sees the same input.
        mark = clock()
        tasks = [{"paths": [[index, str(paths[index])] for index in unit], "sizes": [sizes[index] for index in unit],
                  "linear": tolerance, "angular": ANGULAR_DEFLECTION, "basis": basis,
                  **({"deviation": True} if deviation_path is not None else {})} for unit in units]
        weights = [unit_weight(unit, sizes) for unit in units]
        envelope = {"name": name, "bounds": (lowx, lowy, lowz, highx, highy, highz), "bundleId": bundle_id,
                    "assemblyTree": assembly_tree, "contract": contract, "sourceUnits": source_units,
                    "authorSystem": author}
        reporter = IndexingReporter(callbacks, len(groups), sum(weights))
        view_marks = []

        def viewed(view_definitions, view_records):
            # The last view record is in: the drawing is complete. Called once, by either flow, on this thread.
            view_marks.append(clock())
            if view_path is not None:
                hand_over_view(view_path, callbacks, envelope, groups, units, view_definitions, view_records,
                               source_orders, paths, skipped)

        if pool is not None and pool.use_for(weights):
            reporter.start()  # index work starts as the tasks are handed to the pool, so before the view is handed over
            view, index = pool.run(tasks, weights, [len(unit) for unit in units], viewed=viewed,
                                   progressed=reporter.update, indexed=reporter.finish)
            pool.close(kill=True)  # every record is in: killing the idle workers beats waiting for them to finalize
        else:
            if pool is not None:
                pool.close(kill=True)  # serial is faster here: each unit meshed with BRepMesh's own threads, as today
            view, index = run_units(tasks, viewed, reporter)
        # The merge (design Decision 2): the records assembly has always read, from the two passes' records.
        (view_definitions, view_records, view_seconds), (index_definitions, index_records, index_seconds) = view, index
        definitions = [dict(indexed, faceOrder=drawn["faceOrder"])
                       for indexed, drawn in zip(index_definitions, view_definitions)]
        records = {part: merged_record(view_records[part], index_records[part]) for part in sorted(index_records)}
        redrawn = redraw_disagreements(records, tasks, index_seconds)
        # The whole stage is both passes and any redraw; its view part ends when the last part is drawn (Decision 8).
        parts_view, parts_index = view_marks[0] - mark, clock() - view_marks[0]
        stages["parts"] = parts_view + parts_index
        stages["parts.view"], stages["parts.index"] = parts_view, parts_index
    finally:
        if pool is not None:
            pool.close(kill=True)

    # Assemble, in source order, with today's key orders; no kernel call from here on.
    mark = clock()
    parts, manifest_parts, snap_geometry, instances, counts, entries = assemble(
        groups, units, definitions, records, source_orders, paths, skipped)
    stages["assemble"] = clock() - mark

    mark = clock()
    is_valid = derived_validity(shape, covered_edges, covered_vertices, parts, standalone)
    stages["validate"] = clock() - mark
    result = display_payload(envelope, counts, parts, snap_geometry, {"isValid": is_valid}, skipped)
    manifest = {
        "bundleId": bundle_id,
        "generation": bundle_id,
        "contract": contract,
        "parts": manifest_parts,
    }
    # One binary display file (card G4). Entity maps stay only in the manifest; the browser never read them.
    mark = clock()
    display_bytes = encode_display(result, instances)
    stages["encode"] = clock() - mark
    mark = clock()
    (staging / "manifest.json").write_text(json.dumps(manifest, allow_nan=False))
    (staging / DISPLAY).write_bytes(display_bytes)
    try:
        check_float_environment()  # again before the bundle moves into place, so a refusal writes no bundle
    except FloatingPointEnvironmentError:
        temporary_bundle.cleanup()
        raise
    if destination.exists():
        existing = json.loads((destination / "manifest.json").read_text())
        if existing != manifest:
            raise ValueError(
                "Existing bundle manifest failed immutable identity validation"
            )
        for retained in existing["parts"].values():
            if file_digest(destination / retained["file"]) != retained["sha256"]:
                raise ValueError(
                    "Existing retained geometry failed integrity validation"
                )
        if not (destination / DISPLAY).exists():
            os.replace(staging / DISPLAY, destination / DISPLAY)
        shutil.rmtree(staging)
    else:
        staging.rename(destination)
    # The served cache file is a second name for the bundle's display file, not a second copy on disk. Any gzip
    # copy the service kept beside the target goes first, so it can never outlive the display it was made from.
    display = destination / DISPLAY
    target.with_name(target.name + ".gz").unlink(missing_ok=True)
    if not (target.exists() and os.path.samefile(target, display)):
        temporary = target.with_suffix(".pending")
        temporary.unlink(missing_ok=True)
        try:
            os.link(display, temporary)
        except OSError:
            shutil.copyfile(display, temporary)
        os.replace(temporary, target)
    temporary_bundle.cleanup()
    stages["write"] = clock() - mark
    if definitions_path is not None:
        write_sidecar(definitions_path, sidecar(bundle_id, contract, units, definitions, entries, sizes, view_seconds,
                                                index_seconds, stages))
    if deviation_path is not None:
        write_deviation_sidecar(deviation_path, bundle_id, bundle_id, sidecar_entries(face_deviations(records)))
    # The flag rides on the returned payload only: the payload that was encoded, and so the display file, never
    # holds it (design Decision 4).
    return dict(result, viewEqualsFinal=not redrawn)


def face_deviations(records):
    """[(part id, per-face values)] in part order for the deviation sidecar: a drawn part's own measured values, an
    instance's those of its head (a rigid copy keeps every distance), none for a part without values."""
    found = []
    for index in sorted(records):
        record = records[index]
        drawn = records[record["instanceOf"]] if record["instanceOf"] is not None else record
        found.append((f"/model/solid-{index + 1}", drawn.get(FACE_DEVIATION, [])))
    return found


def sidecar(bundle_id, contract, units, definitions, entries, sizes, view_seconds, index_seconds, stages):
    """definitions.json, schemaVersion 1 (design Decisions 14 and 20): per unit its key, parts, head, instances, guard
    fallbacks, counts and type histograms, weight (3 x its first part's BREP bytes + the others') and seconds; the
    totals the receipt copies; the converter's own stage seconds. Outside the output: timings vary run to run.
    convert-cad-view-before-index (design Decision 8): a unit's `seconds` is the sum of its two passes, which
    `viewSeconds` and `indexSeconds` give apart; `stages` holds `parts` for both passes and, after it, `parts.view`
    (until the last part is drawn) and `parts.index` (the rest of the stage)."""
    seconds = [view + index for view, index in zip(view_seconds, index_seconds)]
    items = []
    for unit, definition, entry, unit_seconds, view, index in zip(units, definitions, entries, seconds, view_seconds,
                                                                  index_seconds):
        order, signature = definition["faceOrder"], definition.get("signature")
        items.append({
            "key": definition["key"],
            "headPartId": entry["headPartId"],
            "partIds": [f"/model/solid-{index + 1}" for index in unit],
            "instancePartIds": entry["instancePartIds"],
            "fallbacks": entry["fallbacks"],
            "faces": len(order["faces"]),
            "edges": entry["edges"],
            "vertices": None if signature is None else int(signature[2]),
            "triangles": entry["triangles"],
            "faceTypes": histogram(order["faces"][:, 0].tolist()),
            "edgeTypes": entry["edgeTypes"],
            "weight": unit_weight(unit, sizes),
            "seconds": unit_seconds,
            "viewSeconds": view,
            "indexSeconds": index,
        })
    return {
        "schemaVersion": SIDECAR_SCHEMA,
        "bundleId": bundle_id,
        "converterOutputVersion": contract["converterVersion"],
        "definitions": items,
        "totals": {"count": len(items), "instances": sum(len(entry["instancePartIds"]) for entry in entries),
                   "guardFallbacks": sum(len(entry["fallbacks"]) for entry in entries),
                   "seconds": {"p50": statistics.median(seconds) if seconds else 0.0,
                               "max": max(seconds, default=0.0)}},
        "stagesSeconds": stages,
    }


if __name__ == "__main__":
    convert(sys.argv[1], sys.argv[2])
