"""convert-cad-view-before-index: the converter's two passes (design "Verification"; AUTHORING C2). The guard split and
the merge; what each pass makes; the view display and its hand-over; indexing progress; the same output bytes with any
callbacks, in either flow, at any budget; a forced topology disagreement; failures across the two passes; the sidecar's
seconds by pass. tests/view_checks.py holds the view and progress checks these tests share with the golden suite."""

import contextlib
import functools
import itertools
import json
import math
import multiprocessing
import os
import signal
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeSphere
from OCC.Core.BRepTools import breptools

from kyumi_cad_service import basis, convert as converter, definition_units as units, progress, unit_pool
from kyumi_cad_service.display_format import decode_display
from kyumi_cad_service.fixtures import make_golden_fixtures
from kyumi_cad_service.tests import view_checks
from kyumi_cad_service.tests.test_definition_units import BASIS, HEAD, meshed, occurrence_record, turned
from kyumi_cad_service.tests.test_deviation_sidecar import nurbs_cylinder
from kyumi_cad_service.tests.test_display_format import header
from kyumi_cad_service.tests.test_part_geometry import write_step
from kyumi_cad_service.unit_record import FACE_DEVIATION
from kyumi_cad_service.xcaf_import import read_step

FIXTURES = Path(__file__).with_name("fixtures")
# Read only by this module's worker functions, in the pool's workers, which inherit the environment at their start.
HOLD = "KYUMI_CAD_TEST_HOLD"  # a file a held task waits for
FORCED = "KYUMI_CAD_TEST_FORCED_PART"  # the part index whose copy guard is forced
FAIL = "KYUMI_CAD_TEST_FAIL"  # the passes that raise, as "<view|index>:<their unit's head part>", comma separated
VIEW_KEYS = {"kind", "index", "faces", "edges", "degenerate", "objVertices", "placement", "guard", "drawing", "refusal",
             "instanceOf", "instanceMatrix"}
INDEX_KEYS = {"kind", "index", "sha256", "topology", "digest", "snap", "signature", "faces", "edges", "degenerate",
              "objVertices", "placement", "directions", "indexGuard", "geometryClass", "capEligible"}
# What the one-pass unit returned for an occurrence: the merge gives exactly these fields.
ONE_PASS_KEYS = (INDEX_KEYS - {"indexGuard"}) | {"guard", "drawing", "refusal", "instanceOf", "instanceMatrix"}


# -- worker functions (module level: the pool's spawned workers import this module) ----------------------------------


def _wait_for(path, seconds=60.0):
    deadline = time.monotonic() + seconds
    while not os.path.exists(path):
        if time.monotonic() > deadline:
            raise TimeoutError(f"{path} never appeared: the task it waits for was itself waiting")
        time.sleep(0.01)


def held_index(task):
    """The real index task, held until the file HOLD names exists."""
    _wait_for(os.environ[HOLD])
    return unit_pool.run_index_record(task)


def held_view(task):
    """The real view task; the one of the unit that holds part 0 is held until the file HOLD names exists."""
    if task["paths"][0][0] == 0:
        _wait_for(os.environ[HOLD])
    return unit_pool.run_view_record(task)


def slow_index(task):
    """The real index task, after 0.4 s, so that indexing lasts long enough to be reported while it runs."""
    time.sleep(0.4)
    return unit_pool.run_index_record(task)


def dying_view(task):
    os.kill(os.getpid(), signal.SIGKILL)


def dying_index(task):
    """An index task that kills its worker once the file HOLD names exists (the view was handed over)."""
    _wait_for(os.environ[HOLD])
    os.kill(os.getpid(), signal.SIGKILL)


def forced_guard(name, answer, part):
    """A stand-in for definition_units.<name> that answers `answer` for the copy `part`, else what the guard says."""
    real = getattr(units, name)
    position = 1 if name == "index_guard" else 2  # where the occurrence's record is among the guard's arguments

    def guard(*args):
        return answer if args[position]["index"] == part else real(*args)
    return guard


def index_forced_to_topology(task):
    """The real index task with the topology guard forced to fail for the part FORCED names."""
    with mock.patch.object(units, "index_guard", forced_guard("index_guard", "topology", int(os.environ[FORCED]))):
        return unit_pool.run_index_record(task)


def view_forced_to_edges(task):
    """The real view task with the edge guard forced to fail for the part FORCED names: the view draws that copy."""
    with mock.patch.object(units, "view_guard", forced_guard("view_guard", "edges", int(os.environ[FORCED]))):
        return unit_pool.run_view_record(task)


def _fails(kind, task):
    return f"{kind}:{task['paths'][0][0]}" in os.environ.get(FAIL, "").split(",")


def _failure(kind, task):
    return RuntimeError(f"the {kind} pass of the unit of part {task['paths'][0][0]} failed")


def failing_view(task):
    if _fails("view", task):
        raise _failure("view", task)
    return unit_pool.run_view_record(task)


def failing_index(task):
    if _fails("index", task):
        raise _failure("index", task)
    return unit_pool.run_index_record(task)


def failing_unit(kind, run):
    """The serial flow's unit function `run`, failing as failing_view and failing_index do in the pool."""
    def unit(task, **kwargs):
        if _fails(kind, task):
            raise _failure(kind, task)
        return run(task, **kwargs)
    return unit


# -- helpers ---------------------------------------------------------------------------------------------------------


def write_assembly(path, definitions):
    """An assembly of several definitions, each placed several times: `definitions` is [(shape, [(axis direction,
    degrees, offset), ...]), ...]. Its parts are the placements in the order given."""
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPCAFControl import STEPCAFControl_Writer
    from OCC.Core.TDocStd import TDocStd_Document
    from OCC.Core.TopLoc import TopLoc_Location
    from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool
    from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec

    doc = TDocStd_Document("view-pass")
    shapes = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    root = shapes.NewShape()
    for shape, placements in definitions:
        definition = shapes.AddShape(shape, False)
        for axis, degrees, offset in placements:
            transform = gp_Trsf()
            transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(*axis)), math.radians(degrees))
            transform.SetTranslationPart(gp_Vec(*offset))
            shapes.AddComponent(root, definition, TopLoc_Location(transform))
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    if not writer.Transfer(doc) or writer.Write(str(path)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {path}")
    return path


def write_model(path):
    """Four units, eight parts: a B-spline cylinder placed three times (parts 0-2: its measured deviation is not
    empty), a bar twice (3-4), a cube once (5), a block twice (6-7)."""
    return write_assembly(path, [
        (nurbs_cylinder(), [((0, 0, 1), 0, (0, 0, 0)), ((0, 0, 1), 90, (30, 5, 2)), ((1, 0, 0), 40, (-20, 8, 3))]),
        (BRepPrimAPI_MakeBox(20, 4, 4).Shape(), [((0, 0, 1), 0, (0, 30, 0)), ((0, 1, 0), 30, (5, 50, 0))]),
        (BRepPrimAPI_MakeBox(3, 3, 3).Shape(), [((0, 0, 1), 0, (60, 0, 0))]),
        (BRepPrimAPI_MakeBox(5, 6, 7).Shape(), [((0, 0, 1), 0, (0, -30, 0)), ((1, 1, 0), 75, (25, -30, 4))]),
    ])


UNITS = [[0, 1, 2], [3, 4], [5], [6, 7]]  # write_model's units, in source order
PARTS = 8


def convert_into(folder, source, budget=None, recorder=None, view_path=None, **keywords):
    """convert() into the new folder `folder`, with both sidecars and, with a recorder, the three keywords (its view
    path is `folder`/view/display.bin unless one is given)."""
    folder.mkdir(parents=True)
    if recorder is not None:
        keywords.update(recorder.keywords(view_path or folder / "view" / "display.bin"))
    elif view_path is not None:
        keywords["view_path"] = str(view_path)
    return converter.convert(str(source), folder / "display.kcb", definitions_path=str(folder / "definitions.json"),
                             deviation_path=str(folder / "deviation.json"), cpu_budget=budget, **keywords)


def output(folder):
    """Every byte a conversion wrote that must not depend on the view pass: the bundle's files and the deviation
    sidecar."""
    bundle = next((folder / "bundles").iterdir())
    files = {path.name: path.read_bytes() for path in sorted(bundle.iterdir())}
    files["deviation.json"] = (folder / "deviation.json").read_bytes()
    return files


def definitions_without_timings(folder):
    sidecar = json.loads((folder / "definitions.json").read_text())
    for definition in sidecar["definitions"]:
        for name in ("seconds", "viewSeconds", "indexSeconds"):
            del definition[name]
    del sidecar["totals"]["seconds"], sidecar["stagesSeconds"]
    return sidecar


@contextlib.contextmanager
def pooled(**hooks):
    """convert() runs its units in the pool, whatever the file, with UnitPool's test hooks `hooks`. Gives the list the
    pools it starts are added to: a pool's `order` is set once its units were run."""
    pools, real = [], unit_pool.UnitPool

    def start(*args, **kwargs):
        pools.append(real(*args, **kwargs, **hooks))
        return pools[-1]

    with contextlib.ExitStack() as stack:
        for name, value in (("MIN_SOURCE_BYTES", 0), ("MIN_ASSEMBLY_OCCURRENCES", 0), ("LARGEST_SHARE", 1.0),
                            ("affinity_cpus", lambda: 8), ("quota_cpus", lambda: None), ("UnitPool", start)):
            stack.enter_context(mock.patch.object(unit_pool, name, value))
        yield pools


def calls_of(recorder, callback):
    return [call for call in recorder.calls if call["callback"] == callback]


def states(recorder):
    """The progress calls as (done, total, fraction)."""
    return [(call["args"][1], call["args"][2], call["kwargs"]["fraction"]) for call in calls_of(recorder, "progress")]


class Flagging(view_checks.Recorder):
    """A recorder that writes the file `flag` when `on_view` is called (`when` "view") or when progress reports every
    part (`when` "indexed")."""

    def __init__(self, flag, when):
        super().__init__()
        self.flag, self.when = flag, when

    def on_view(self, *args, **kwargs):
        super().on_view(*args, **kwargs)
        if self.when == "view":
            self.flag.write_text("the view was handed over")

    def progress(self, *args, **kwargs):
        super().progress(*args, **kwargs)
        if self.when == "indexed" and args[1] == args[2]:
            self.flag.write_text("every part is indexed")


def edited(blob, edit):
    """A display file with `edit(payload)` applied to its JSON part; its arrays are untouched."""
    head, base = header(blob)
    edit(head["payload"])
    text = json.dumps(head, allow_nan=False, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 8)
    return blob[:4] + len(text).to_bytes(4, "little") + text + blob[base:]


class Model(unittest.TestCase):
    """A base: write_model's assembly, converted once without any keyword (the reference output)."""

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        cls.source = write_model(cls.root / "model.step")
        cls.plain = cls.root / "plain"
        cls.payload = convert_into(cls.plain, cls.source)
        cls.reference = output(cls.plain)
        cls.children = len(multiprocessing.active_children())

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def folder(self, name):
        return self.root / f"{self.id().rsplit('.', 1)[1]}-{name}"

    def assert_no_worker_is_left(self):
        self.assertEqual(len(multiprocessing.active_children()), self.children)


# -- the guard split and the two unit functions (tasks 2.1 to 2.3) -----------------------------------------------------


def todays_guard(head, head_polylines, occurrence, polylines):
    """The one-pass unit's guard, as it stood before the two passes (per-definition-work-units design Decision 3)."""
    if head["drawing"] is None:
        return "definition"
    if not (units.proper(head["placement"]) and units.proper(occurrence["placement"])):
        return "placement"
    if (occurrence["signature"] is None or head["signature"] is None
            or not np.array_equal(occurrence["signature"], head["signature"])):
        return "topology"
    m = units.compose(occurrence["placement"], units.rigid_inverse(head["placement"]))
    if not units.within(units.move_points(m, head["objVertices"]), occurrence["objVertices"]):
        return "vertices"
    if (polylines is None or head_polylines is None or not np.array_equal(polylines["counts"], head_polylines["counts"])
            or not units.within(units.move_points(m, head_polylines["points"]), polylines["points"])):
        return "edges"
    return None


class GuardSplit(unittest.TestCase):
    def test_the_merged_guard_is_todays_first_failing_guard(self):
        # Every pair of a view answer and an index answer: the earlier in GUARDS order, None when both are None.
        for view in (None, "definition", "placement", "vertices", "edges"):
            for index in (None, "placement", "topology", "vertices"):
                failed = [answer for answer in (view, index) if answer is not None]
                expected = min(failed, key=units.GUARDS.index) if failed else None
                self.assertEqual(units.merged_guard(view, index), expected, (view, index))
        # Every combination of failing guards, on records: the two passes' answers merge into the one-pass answer.
        mirrored = turned(30)
        mirrored[:, 0] *= -1.0
        seen = set()
        for undrawn, improper, permuted, moved, resampled in itertools.product((False, True), repeat=5):
            head, head_lines = occurrence_record(HEAD)
            if undrawn:
                head["drawing"] = None
            record, polylines = occurrence_record(mirrored if improper else turned(30), index=3)
            if permuted:
                record["signature"] = np.array([1, 1, 1, 0, 0, 1, 0], dtype=np.int64)
            if moved:
                record["objVertices"] = record["objVertices"] + 2e-6
            if resampled:
                polylines["points"] = polylines["points"] + np.array([[0.0, 0.0, 0.0], [0.0, 2e-6, 0.0]])
            expected = todays_guard(head, head_lines, record, polylines)
            case = (undrawn, improper, permuted, moved, resampled)
            view, index = units.view_guard(head, head_lines, record, polylines), units.index_guard(head, record)
            self.assertEqual(units.merged_guard(view, index), expected, case)
            self.assertEqual(units.guard(head, head_lines, record, polylines), expected, case)
            self.assertIn(view, (None, "definition", "placement", "vertices", "edges"), case)  # never the signature
            self.assertIn(index, (None, "placement", "topology", "vertices"), case)  # never the drawing
            seen.add(expected)
        self.assertEqual(seen, {None, *units.GUARDS})
        # A copy whose exact pass failed has no signature: the index guard says topology, the view guard nothing.
        head, head_lines = occurrence_record(HEAD)
        record, polylines = occurrence_record(turned(30), signature=None)
        self.assertEqual((units.view_guard(head, head_lines, record, polylines), units.index_guard(head, record)),
                         (None, "topology"))
        # A view record has no signature at all, and the view guard never asks for one.
        del head["signature"], record["signature"]
        self.assertIsNone(units.view_guard(head, head_lines, record, polylines))


class Passes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        # One unit: a head and four copies.
        source = write_assembly(cls.root / "five.step", [(BRepPrimAPI_MakeBox(20, 4, 4).Shape(), [
            ((0, 0, 1), 0, (0, 0, 0)), ((0, 0, 1), 90, (50, 7, 3)), ((0, 0, 1), 30, (0, 40, 0)),
            ((1, 0, 0), 45, (0, 0, 30)), ((0, 1, 0), 120, (9, 9, 9))])])
        cls.paths, cls.sizes = [], []
        for index, group in enumerate(read_step(str(source))[1]):
            path = cls.root / f"part-{index + 1}.brep"
            breptools.Write(group["shape"], str(path))
            cls.paths.append([index, str(path)])
            cls.sizes.append(path.stat().st_size)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def task(self, **extra):
        return {"paths": self.paths, "sizes": self.sizes, "linear": 0.05, "angular": basis.ANGULAR_DEFLECTION,
                "basis": BASIS, **extra}

    def never(self, *names):
        """Patches that make each of definition_units' `names` fail the test when called."""
        stack = contextlib.ExitStack()
        for name in names:
            stack.enter_context(mock.patch.object(units, name, side_effect=AssertionError(f"{name} was called")))
        return stack

    def test_each_pass_makes_only_its_own_data(self):
        # The view unit, with everything the index pass makes failing the test.
        with self.never("analyze_definition", "analyze_occurrence", "classify_geometry", "definition_key", "file_digest",
                        "topology", "part_maps", "part_exact", "part_directions", "topology_signature", "index_guard"):
            definition, views = units.run_view_unit(self.task(deviation=True))
        self.assertEqual(set(definition), {"kind", "faceOrder"})
        self.assertEqual(definition["kind"], "viewDefinition")
        self.assertEqual(set(views[0]), VIEW_KEYS | {FACE_DEVIATION})  # the head: drawn, and measured when asked
        self.assertTrue(all(set(record) == VIEW_KEYS for record in views[1:]))  # instances: nothing drawn or measured
        self.assertEqual([record["instanceOf"] for record in views], [None, 0, 0, 0, 0])
        # The index unit, with everything the view pass makes failing the test; none of its reads is ever meshed.
        reads, real_read = [], units.read_shape

        def read(path):
            reads.append(real_read(path))
            return reads[-1]

        with self.never("face_order_invariant", "edge_polylines", "tessellate", "extract_mesh", "shipped_drawing",
                        "draw_from_own_read", "view_occurrence", "view_guard", "part_deviation", "instance_matrix",
                        "BRepMesh_IncrementalMesh"), mock.patch.object(units, "read_shape", read):
            indexed_definition, records = units.run_index_unit(self.task(deviation=True))
        self.assertEqual(set(indexed_definition), {"kind", "key", "failed", "directionsFailed", "signature", "vertices",
                                                   "directions"})
        self.assertTrue(all(set(record) == INDEX_KEYS for record in records))
        self.assertEqual(len(reads), 1 + len(self.paths))  # the definition frame's read and one per occurrence
        self.assertFalse(any(meshed(shape) for shape in reads))
        # The merge gives the one-pass unit's record, field for field, and the definition record its invariant.
        for view, record in zip(views, records):
            merged = converter.merged_record(view, record)
            self.assertEqual(set(merged) - {FACE_DEVIATION}, ONE_PASS_KEYS)
            self.assertEqual((merged["guard"], merged["instanceOf"]), (None, view["instanceOf"]))
        self.assertIn(FACE_DEVIATION, converter.merged_record(views[0], records[0]))
        # The fields both passes read are equal bit for bit; a difference fails the conversion, naming the part.
        for name in units.BOTH_PASSES:
            self.assertTrue(converter.same_bits(views[3][name], records[3][name]), name)
        moved = dict(views[3], objVertices=views[3]["objVertices"] + 1e-9)
        with self.assertRaisesRegex(RuntimeError, r"read /model/solid-4 differently \(objVertices\)"):
            converter.merged_record(moved, records[3])
        with self.assertRaisesRegex(RuntimeError, r"read /model/solid-2 differently \(faces\)"):
            converter.merged_record(dict(views[1], faces=views[1]["faces"] + 1), records[1])

    def test_an_index_unit_ticks_three_head_items_and_one_per_copy(self):
        events = []
        real_definition, real_occurrence, real_check = units.analyze_definition, units.analyze_occurrence, \
            units.classify_geometry

        def definition(path, basis_, **kwargs):
            events.append(("definition", kwargs))
            return real_definition(path, basis_, **kwargs)

        def occurrence(index, *args, **kwargs):
            events.append(("occurrence", index, kwargs))
            return real_occurrence(index, *args, **kwargs)

        def check(shape):
            events.append(("check",))
            return real_check(shape)

        with mock.patch.object(units, "analyze_definition", definition), \
                mock.patch.object(units, "analyze_occurrence", occurrence), \
                mock.patch.object(units, "classify_geometry", check):
            units.run_index_unit(self.task(), tick=lambda weight, parts: events.append(("tick", weight, parts)))
        head, copies = self.sizes[0], self.sizes[1:]
        # In work order: the definition analysis without the invariant; the head's exact data, with no check inside
        # analyze_occurrence; the head's check; then each copy, which takes the head's class without a check.
        self.assertEqual(events, [
            ("definition", {"face_order": False}), ("tick", head, 0),
            ("occurrence", 0, {"classify": False}), ("tick", head, 0),
            ("check",), ("tick", head, 1),
            *[event for index, size in enumerate(copies, start=1)
              for event in (("occurrence", index, {"classify": False}), ("tick", size, 1))]])
        ticks = [event for event in events if event[0] == "tick"]
        self.assertEqual(len(ticks), 7)  # a head and four copies: seven steps
        self.assertEqual(sum(weight for _, weight, _ in ticks), converter.unit_weight(list(range(5)), self.sizes))
        self.assertEqual(sum(parts for _, _, parts in ticks), 5)
        # Without a tick the task needs no sizes, and the records are the same.
        task = self.task()
        del task["sizes"]
        self.assertEqual(len(units.run_index_unit(task)[1]), 5)


# -- the view display (tasks 5.1 and 5.3) ----------------------------------------------------------------------------


class ViewDisplay(Model):
    def view_and_final(self, name, source, **patches):
        """(view display bytes, final display bytes, payload, recorder) of a conversion with a view path."""
        recorder = view_checks.Recorder()
        folder = self.folder(name)
        with contextlib.ExitStack() as stack:
            for target, value in patches.items():
                stack.enter_context(mock.patch.object(units, target, value))
            payload = convert_into(folder, source, recorder=recorder)
        return ((folder / "view" / "display.bin").read_bytes(), (folder / "display.kcb").read_bytes(), payload,
                recorder, folder)

    def test_the_view_display_is_the_final_drawing_without_the_index(self):
        golden = make_golden_fixtures(self.root / "golden")
        sphere = write_step(BRepPrimAPI_MakeSphere(5).Shape(), self.root / "sphere.step")  # degenerate edges
        self.assertIn("free-wire-edge.step", golden)
        sources = {"model": self.source, "mm": FIXTURES / "box-mm.step", "inch": FIXTURES / "box-inch.step",
                   "standalone": self.root / "golden" / "free-wire-edge.step", "degenerate": sphere,
                   "mirror": FIXTURES / "mirror-pair.step"}
        kinds = set()
        for name, source in sources.items():
            view, final, payload, recorder, folder = self.view_and_final(name, source)
            self.assertEqual(view_checks.view_problems(view, final, payload["viewEqualsFinal"]), [], name)
            self.assertEqual(view_checks.conversion_problems(recorder, folder / "view" / "display.bin",
                                                             folder / "display.kcb", payload), [], name)
            # The existing decoder reads it: the same drawing, no index data, no placeholder.
            seen, shown = decode_display(view), decode_display(final)
            self.assertEqual([part["shape"] for part in seen["shapes"]["parts"]],
                             [part["shape"] for part in shown["shapes"]["parts"]], name)
            for part in seen["shapes"]["parts"]:
                self.assertEqual((part["geometryClass"], part["capEligible"], part["topologyDigest"]), (None,) * 3, name)
            self.assertEqual(seen["snapGeometry"], {part["id"]: None for part in shown["shapes"]["parts"]}, name)
            self.assertIsNone(seen["validation"], name)
            self.assertEqual(seen["skippedGeometry"], shown["skippedGeometry"], name)  # no part lost its snap data here
            kinds |= {item["kind"] for item in seen["skippedGeometry"]}
            for key in ("name", "stats", "units", "bundleId", "generation", "assemblyTree", "contract", "sourceUnits",
                        "authorSystem", "capabilities"):
                self.assertEqual(seen[key], shown[key], (name, key))
            # The JSON part alone gives the bundle id and the units of the final display.
            alone = view_checks.json_part(view)
            self.assertEqual((alone["bundleId"], alone["sourceUnits"], alone["authorSystem"]),
                             (payload["bundleId"], payload["sourceUnits"], payload["authorSystem"]), name)
            self.assertNotIn("viewEqualsFinal", alone)
            self.assertNotIn("viewEqualsFinal", view_checks.json_part(final))  # the flag never enters a display file
        self.assertEqual(view_checks.json_part((self.folder("inch") / "view" / "display.bin").read_bytes())["sourceUnits"],
                         ["INCH"])
        self.assertLessEqual({"edge", "vertex"}, kinds)  # standalone geometry and degenerate edges are known then
        # The model's copies are instances in the view as in the final display.
        parts = view_checks.json_part((self.folder("model") / "view" / "display.bin").read_bytes())["shapes"]["parts"]
        self.assertEqual([part["shape"].get("instance", {}).get("of") for part in parts],
                         [None, 0, 0, None, 3, None, None, 6])

    def test_the_view_bakes_no_instance(self):
        # The encoder writes an instance as its head's buffers, its matrix and its own obj_vertices, so the view
        # display, which is only encoded, needs no baked array of an instance: the final assembly alone bakes them,
        # once each, for the payload convert() returns. The view display is the same file either way.
        baked, real_bake, real_hand_over = {"view": 0, "final": 0}, converter.bake, converter.hand_over_view
        handing_over = []

        def bake(drawing, matrix):
            baked["view" if handing_over else "final"] += 1
            return real_bake(drawing, matrix)

        def hand_over(*args):
            handing_over.append(True)
            try:
                return real_hand_over(*args)
            finally:
                handing_over.clear()

        recorder, folder = view_checks.Recorder(), self.folder("unbaked")
        with mock.patch.object(converter, "bake", bake), mock.patch.object(converter, "hand_over_view", hand_over):
            payload = convert_into(folder, self.source, recorder=recorder)
        self.assertEqual(baked, {"view": 0, "final": 4})  # the model's four instances (parts 1, 2, 4 and 7)
        view_path = folder / "view" / "display.bin"
        self.assertEqual(view_checks.conversion_problems(recorder, view_path, folder / "display.kcb", payload), [])
        self.assertEqual(output(folder), self.reference)
        # Decoded, an instance of the view is baked from its head exactly as the final display's is.
        seen, shown = decode_display(view_path.read_bytes()), decode_display((folder / "display.kcb").read_bytes())
        for part in (1, 2, 4, 7):
            self.assertEqual(seen["shapes"]["parts"][part]["shape"], shown["shapes"]["parts"][part]["shape"], part)
        # The returned payload still holds every instance's baked arrays, as it always did.
        for part, head in ((1, 0), (2, 0), (4, 3), (7, 6)):
            shape, origin = payload["shapes"]["parts"][part]["shape"], payload["shapes"]["parts"][head]["shape"]
            self.assertEqual(len(shape["vertices"]), len(origin["vertices"]), part)
            self.assertFalse(np.array_equal(shape["vertices"], origin["vertices"]), part)
            self.assertEqual(np.asarray(shape["vertices"], dtype=np.float32).tolist(),
                             shown["shapes"]["parts"][part]["shape"]["vertices"], part)

    def test_a_part_without_snap_data_has_no_entry_about_it_in_the_view(self):
        def no_exact(solid, maps=None):
            raise RuntimeError("Standard_Failure (forced)")

        view, final, payload, _, _ = self.view_and_final("no-snap", self.source, part_exact=no_exact)
        self.assertEqual(view_checks.view_problems(view, final, payload["viewEqualsFinal"]), [])
        shown = decode_display(final)
        self.assertEqual([item["kind"] for item in shown["skippedGeometry"]], ["snapGeometry"] * PARTS)
        self.assertEqual(decode_display(view)["skippedGeometry"], [])  # nothing about unavailable snap data

    def test_every_rule_of_the_view_check_has_a_failing_case(self):
        view, final, payload, recorder, folder = self.view_and_final("rules", self.source)
        self.assertEqual(view_checks.view_problems(view, final), [])

        def problems(edit):
            return view_checks.view_problems(edited(view, edit), final)

        # A changed array: one byte of the last buffer.
        flipped = bytearray(view)
        flipped[-1] ^= 0x01
        self.assertTrue(any(problem.endswith("the array's bytes differ")
                            for problem in view_checks.view_problems(bytes(flipped), final)))
        # A changed field nobody listed, a field missing from the view, a field only in the view.
        self.assertEqual(problems(lambda p: p["contract"].update(schemaVersion=99)),
                         ["payload.contract.schemaVersion: 99 in the view display, 3 in the final one"])
        self.assertEqual(problems(lambda p: p.pop("capabilities")), ["payload.capabilities: missing from the view display"])
        self.assertEqual(problems(lambda p: p["shapes"]["parts"][2].pop("name")),
                         ["payload.shapes.parts[2].name: missing from the view display"])
        self.assertEqual(problems(lambda p: p.update(extra=1)), ["payload.extra: only in the view display"])
        self.assertEqual(problems(lambda p: p["shapes"]["parts"][1]["shape"].update(more=[1])),
                         ["payload.shapes.parts[1].shape.more: only in the view display"])
        self.assertEqual(problems(lambda p: p["stats"].update(triangles=1))[0].split(":")[0], "payload.stats.triangles")
        self.assertEqual(problems(lambda p: p["shapes"]["parts"][4]["shape"]["instance"].update(of=0)),
                         ["payload.shapes.parts[4].shape.instance.of: 0 in the view display, 3 in the final one"])
        # A non-null index field, of each kind.
        self.assertEqual(problems(lambda p: p["shapes"]["parts"][0].update(geometryClass="closed-solid")),
                         ["payload.shapes.parts[0].geometryClass: not null in the view display"])
        self.assertEqual(problems(lambda p: p["shapes"]["parts"][0].pop("topologyDigest")),
                         ["payload.shapes.parts[0].topologyDigest: missing from the view display"])
        self.assertEqual(problems(lambda p: p["snapGeometry"].update({"/model/solid-1": {"edgeCircles": []}})),
                         ["payload.snapGeometry: not null for every part in the view display"])
        self.assertEqual(problems(lambda p: p["snapGeometry"].pop("/model/solid-8")),
                         ["payload.snapGeometry: the view display does not name the final display's parts"])
        self.assertEqual(problems(lambda p: p.update(validation={"isValid": True})),
                         ["payload.validation: not null in the view display"])
        # An extra skipped entry (a placeholder about unavailable snap data, say).
        self.assertEqual(problems(lambda p: p["skippedGeometry"].append({"partId": "/model/solid-1", "kind": "snapGeometry"})),
                         ["payload.skippedGeometry: the view display's list is not the final list without its "
                          "snapGeometry entries"])
        # A JSON part without its unit keys.
        found = problems(lambda p: [p.pop("sourceUnits"), p.pop("authorSystem")])
        self.assertIn("payload.sourceUnits: not in the view display's JSON part", found)
        self.assertIn("payload.authorSystem: not in the view display's JSON part", found)
        # A conversion that reported a redraw is no view of its final display.
        self.assertEqual(view_checks.view_problems(view, final, False), ["the conversion reported viewEqualsFinal False"])
        # The callbacks: a second on_view, a backward step, a missing last call, a call too soon, another thread.
        view_path = folder / "view" / "display.bin"
        calls = recorder.calls
        self.assertEqual(view_checks.on_view_problems(calls, view_path), [])
        self.assertEqual(view_checks.progress_problems(calls, PARTS), [])
        self.assertEqual(view_checks.on_view_problems(calls + calls_of(recorder, "on_view"), view_path),
                         ["on_view was called 2 times, not once"])
        self.assertEqual(view_checks.on_view_problems(calls_of(recorder, "progress"), view_path),
                         ["on_view was called 0 times, not once"])
        self.assertEqual(view_checks.on_view_problems(calls, view_path, handed_over=False),
                         ["on_view was called 1 time(s) for a conversion that hands over no view",
                          "a view display was written for a conversion that hands over no view"])

        def call(done, total, fraction, at):
            return {"callback": "progress", "args": ["indexing", done, total], "types": ["str", "int", "int"],
                    "kwargs": {"fraction": fraction}, "time": at, "thread": recorder.thread, "process": recorder.process}

        good = [call(0, 8, 0.0, 0.0), call(2, 8, 0.25, 0.6), call(5, 8, 0.5, 1.2), call(8, 8, 1.0, 1.25)]
        self.assertEqual(view_checks.progress_problems(good, PARTS), [])
        backwards = [good[0], good[2], call(2, 8, 0.5, 1.9), good[3]]
        self.assertEqual(view_checks.progress_problems(backwards),
                         ["progress moved backwards: (5, 8, 0.5) then (2, 8, 0.5)"])
        self.assertEqual(view_checks.progress_problems(good[:3]),
                         ["the last progress call is (5, 8, 0.5), not 8 of 8 at 1.0",
                          "the complete state was not reported exactly once"])
        self.assertEqual(view_checks.progress_problems(good + [call(8, 8, 1.0, 3.0)])[0],
                         "the complete state was not reported exactly once")
        self.assertEqual(view_checks.progress_problems(good[1:])[0], "the first progress call is (2, 8, 0.25), not 0 of 8 at 0.0")
        self.assertEqual(view_checks.progress_problems([good[0], call(2, 8, 0.25, 0.2), good[2], good[3]]),
                         ["progress calls 1 and 2 are 0.200 s apart"])
        self.assertEqual(view_checks.progress_problems(good, 9), ["progress counts 8 parts, the model has 9"])
        self.assertEqual(view_checks.progress_problems([dict(good[0], args=["parts", 0, 8])] + good[1:])[0][:44],
                         "progress call 1 is not progress('indexing', ")
        self.assertEqual(view_checks.progress_problems([]), ["progress was never called"])
        elsewhere = view_checks.Recorder()
        elsewhere.calls = [dict(good[0], thread=recorder.thread + 1)]
        self.assertEqual(view_checks.thread_problems(elsewhere),
                         ["1 call(s) were made off the converting thread: ['progress']"])


# -- the hand-over (task 5.2) ------------------------------------------------------------------------------------------


class HandOver(Model):
    def test_the_view_is_handed_over_once_whole_and_without_waiting_for_index_work(self):
        # Serially: once, with a complete file, before the first progress call, and with no kernel call.
        kernel_calls, real = [], converter.hand_over_view

        def watching(function):
            def watched(*args, **kwargs):
                def profile(frame, event, argument):
                    if event == "c_call" and (getattr(argument, "__module__", "") or "").startswith("OCC"):
                        kernel_calls.append(argument.__qualname__)
                sys.setprofile(profile)
                try:
                    return function(*args, **kwargs)
                finally:
                    sys.setprofile(None)
            return watched

        watching(units.read_shape)(next((self.plain / "bundles").iterdir()) / "part-1.brep")
        self.assertNotEqual(kernel_calls, [])  # the watch does see a kernel call
        kernel_calls.clear()
        recorder, folder = view_checks.Recorder(), self.folder("serial")
        with mock.patch.object(converter, "hand_over_view", watching(real)):
            payload = convert_into(folder, self.source, recorder=recorder)
        self.assertEqual(kernel_calls, [])
        self.assertEqual([call["callback"] for call in recorder.calls[:2]], ["on_view", "progress"])
        self.assertEqual(recorder.calls[0]["args"], [str(folder / "view" / "display.bin")])
        self.assertEqual(view_checks.conversion_problems(recorder, folder / "view" / "display.bin", folder / "display.kcb",
                                                         payload), [])
        self.assertFalse((folder / "view" / "display.bin.pending").exists())
        self.assertEqual(output(folder), self.reference)
        # In the pool, with every index task held until on_view has run: a view that waited for index work would
        # leave them waiting for ever (they give up after a minute, which fails the conversion).
        folder = self.folder("pool")
        folder.mkdir()
        flag = folder / "handed-over"
        recorder = Flagging(flag, "view")
        with pooled(index_work=held_index) as pools, mock.patch.dict(os.environ, {HOLD: str(flag)}):
            payload = convert_into(folder / "out", self.source, budget=2, recorder=recorder)
        self.assertEqual([(pool.workers, len(pool.order), pool._index_work) for pool in pools], [(2, 4, held_index)])
        view_path = folder / "out" / "view" / "display.bin"
        self.assertEqual(view_checks.conversion_problems(recorder, view_path, folder / "out" / "display.kcb", payload), [])
        position = [call["callback"] for call in recorder.calls].index("on_view")
        self.assertEqual(states(recorder)[0], (0, PARTS, 0.0))
        # Index work was unfinished when the view was handed over: nothing but "0 of N" had been reported.
        self.assertTrue(all(call["args"][1] == 0 for call in recorder.calls[:position]))
        self.assertEqual(output(folder / "out"), self.reference)
        self.assert_no_worker_is_left()

    def test_index_work_that_ends_before_a_slow_view_reports_complete_first(self):
        folder = self.folder("held")
        folder.mkdir()
        flag = folder / "indexed"
        recorder = Flagging(flag, "indexed")
        with pooled(work=held_view) as pools, mock.patch.dict(os.environ, {HOLD: str(flag)}):
            payload = convert_into(folder / "out", self.source, budget=2, recorder=recorder)
        self.assertEqual([(pool.workers, len(pool.order), pool._work) for pool in pools], [(2, 4, held_view)])
        names = [call["callback"] for call in recorder.calls]
        # The last progress call, N of N at 1.0, came before on_view, and the view was still handed over once.
        self.assertEqual(names[-1], "on_view")
        self.assertEqual(names.count("on_view"), 1)
        self.assertEqual(states(recorder)[-1], (PARTS, PARTS, 1.0))
        self.assertEqual(view_checks.conversion_problems(recorder, folder / "out" / "view" / "display.bin",
                                                         folder / "out" / "display.kcb", payload), [])
        # The same bytes as when the drawing is not slow, in the pool and serially.
        with pooled():
            convert_into(folder / "unheld", self.source, budget=2, recorder=view_checks.Recorder())
        self.assertEqual(output(folder / "out"), output(folder / "unheld"))
        self.assertEqual(output(folder / "out"), self.reference)
        self.assertEqual((folder / "out" / "view" / "display.bin").read_bytes(),
                         (folder / "unheld" / "view" / "display.bin").read_bytes())
        self.assert_no_worker_is_left()

    def test_a_refused_file_hands_over_no_view(self):
        def no_faces(solid, linear, angular, polylines):
            return None, units.NO_FACES

        def no_edges(shape, linear):
            raise ValueError("A CAD edge could not be sampled")

        refusals = {
            "A face could not be tessellated": (units, "tessellate", lambda shape, linear, angular: False),
            "Retained part has no displayable faces": (units, "shipped_drawing", no_faces),
            "A CAD edge could not be sampled": (units, "edge_polylines", no_edges),
            "Source face appearance order did not survive canonicalisation":
                (converter, "same_face_invariant", lambda source, retained: False),
        }
        for number, (message, (module, name, stand_in)) in enumerate(refusals.items()):
            recorder, folder = view_checks.Recorder(), self.folder(f"refused-{number}")
            view_path = folder / "view.bin"
            folder.mkdir()
            view_path.write_bytes(b"a stale view")  # removed when the conversion starts
            with mock.patch.object(module, name, stand_in), self.assertRaises(ValueError) as raised:
                convert_into(folder / "out", self.source, recorder=recorder, view_path=view_path)
            self.assertEqual(str(raised.exception), message)
            self.assertEqual(view_checks.conversion_problems(recorder, view_path, error=raised.exception), [], message)
            self.assertFalse(view_path.exists(), message)
            self.assertEqual(calls_of(recorder, "on_view"), [], message)
            # The refusal was raised where it always was, after the index pass: indexing was reported to its end.
            self.assertEqual((states(recorder)[0], states(recorder)[-1]), ((0, PARTS, 0.0), (PARTS, PARTS, 1.0)), message)
        # An index unit's error still wins over the refusal, as it did when a unit ran whole.
        recorder, folder = view_checks.Recorder(), self.folder("index-error")
        with mock.patch.object(units, "tessellate", lambda shape, linear, angular: False), \
                mock.patch.dict(os.environ, {FAIL: "index:3"}), \
                mock.patch.object(converter, "run_index_unit", failing_unit("index", converter.run_index_unit)), \
                self.assertRaisesRegex(RuntimeError, "^the index pass of the unit of part 3 failed$"):
            convert_into(folder, self.source, recorder=recorder)
        self.assertFalse((folder / "view" / "display.bin").exists())
        self.assertEqual(calls_of(recorder, "on_view"), [])
        self.assertNotIn((PARTS, PARTS, 1.0), states(recorder))  # a conversion that fails while indexing never says so
        # A file the converter really refuses (the golden corpus's sliver face), and one it cannot read at all.
        make_golden_fixtures(self.root / "golden-refused")
        for name, source, message in (("sliver", self.root / "golden-refused" / "sliver-face.step",
                                       "A face could not be tessellated"),
                                      ("unreadable", self.root / "missing.step", "Not a readable STEP file")):
            recorder, folder = view_checks.Recorder(), self.folder(name)
            with self.assertRaises(ValueError) as raised:
                convert_into(folder, source, recorder=recorder)
            self.assertEqual(str(raised.exception), message)
            self.assertEqual(view_checks.conversion_problems(recorder, folder / "view" / "display.bin",
                                                             error=raised.exception), [], name)

    def test_an_unwritable_view_path_never_fails_the_conversion(self):
        folder = self.folder("blocked")
        folder.mkdir()
        (folder / "blocker").write_text("a file where the view's folder should be")
        recorder = view_checks.Recorder()
        with self.assertLogs("kyumi_cad_service.convert", "WARNING") as logs:
            payload = convert_into(folder / "out", self.source, recorder=recorder, view_path=folder / "blocker" / "view.bin")
        self.assertEqual(len(logs.records), 1)
        self.assertIn("The view display was not handed over", logs.output[0])
        self.assertEqual(calls_of(recorder, "on_view"), [])
        self.assertEqual(view_checks.progress_problems(recorder.calls, PARTS), [])  # indexing is still reported
        self.assertIs(payload["viewEqualsFinal"], True)
        self.assertEqual(output(folder / "out"), self.reference)
        # An unexpected error while the view is built is logged and skipped as well, wherever it is raised: here in
        # the hand-over's first step, its refusal checks (the final assembly's own checks then run as ever).
        checks, real = [], converter.refusal

        def failing_once(*args):
            checks.append(args)
            if len(checks) == 1:
                raise RuntimeError("unexpected (forced)")
            return real(*args)

        recorder, unbuilt = view_checks.Recorder(), self.folder("unbuilt")
        with mock.patch.object(converter, "refusal", failing_once), \
                self.assertLogs("kyumi_cad_service.convert", "WARNING") as logs:
            payload = convert_into(unbuilt, self.source, recorder=recorder)
        self.assertEqual(len(logs.records), 1)
        self.assertIn("The view display was not handed over: RuntimeError: unexpected (forced)", logs.output[0])
        self.assertEqual(calls_of(recorder, "on_view"), [])
        self.assertFalse((unbuilt / "view" / "display.bin").exists())
        self.assertEqual(view_checks.progress_problems(recorder.calls, PARTS), [])
        self.assertEqual(output(unbuilt), self.reference)
        # A view path without a callback: the file is written and nothing is called; a callback without a path: nothing.
        alone = self.folder("path-only")
        convert_into(alone, self.source, view_path=alone / "made" / "by" / "the" / "converter" / "view.bin")
        self.assertEqual(view_checks.view_problems((alone / "made" / "by" / "the" / "converter" / "view.bin").read_bytes(),
                                                   (alone / "display.kcb").read_bytes()), [])
        recorder, unasked = view_checks.Recorder(), self.folder("callback-only")
        convert_into(unasked, self.source, on_view=recorder.on_view)
        self.assertEqual(recorder.calls, [])
        self.assertEqual([path.name for path in unasked.iterdir() if "view" in path.name], [])
        self.assertEqual((output(alone), output(unasked)), (self.reference,) * 2)

    def test_an_interrupt_from_on_view_leaves_no_worker(self):
        for number, error in enumerate((KeyboardInterrupt(), SystemExit(3))):
            def interrupting(path, error=error):
                raise error

            with pooled(), self.assertRaises(type(error)):
                convert_into(self.folder(f"pool-{number}"), self.source, budget=2,
                             view_path=self.folder(f"pool-{number}") / "view.bin", on_view=interrupting)
            self.assert_no_worker_is_left()
            with self.assertRaises(type(error)):
                convert_into(self.folder(f"serial-{number}"), self.source,
                             view_path=self.folder(f"serial-{number}") / "view.bin", on_view=interrupting)
        # From progress too, in the pool.
        def stopping(*args, **kwargs):
            raise KeyboardInterrupt()

        with pooled(), self.assertRaises(KeyboardInterrupt):
            convert_into(self.folder("progress"), self.source, budget=2, progress=stopping)
        self.assert_no_worker_is_left()


# -- the same bytes, progress, the redraw, failures, the sidecar (group 4) ------------------------------------------


class Output(Model):
    def test_output_is_the_same_bytes_for_every_callback_flow_and_budget(self):
        for budget, forced in ((None, False), (1, False), (2, True), (4, True), (2, False)):
            for mode in ("absent", "recording", "raising"):
                name = f"b{budget}-{'pool' if forced else 'serial'}-{mode}"
                recorder = None if mode == "absent" else view_checks.Recorder(raising=mode == "raising")
                ran, run = [], unit_pool.UnitPool.run

                def spy(pool, *args, **kwargs):
                    ran.append(pool.workers)
                    return run(pool, *args, **kwargs)

                with contextlib.ExitStack() as stack:
                    stack.enter_context(mock.patch.object(unit_pool.UnitPool, "run", spy))
                    if forced:
                        stack.enter_context(pooled())
                    if mode == "raising":  # a raising callback is logged once, and every call is still made
                        logs = stack.enter_context(self.assertLogs("kyumi_cad_service.progress", "WARNING"))
                    payload = convert_into(self.folder(name), self.source, budget=budget, recorder=recorder)
                # The flow the name says: the pool ran with 2 workers, or with 3 and the largest unit on two CPUs
                # (a budget of 4), or not at all (as shipped, a file this small converts serially at any budget).
                self.assertEqual(ran, [{2: 2, 4: 3}[budget]] if forced else [], name)
                self.assertEqual(output(self.folder(name)), self.reference, name)
                self.assertEqual(payload["bundleId"], self.payload["bundleId"], name)
                self.assertIs(payload["viewEqualsFinal"], True, name)
                self.assertEqual(definitions_without_timings(self.folder(name)),
                                 definitions_without_timings(self.plain), name)
                if mode == "raising":
                    self.assertEqual(len(logs.records), 1, name)
                if recorder is not None:
                    view_path = self.folder(name) / "view" / "display.bin"
                    self.assertEqual(view_checks.conversion_problems(recorder, view_path, self.folder(name) / "display.kcb",
                                                                     payload), [], name)
        self.assert_no_worker_is_left()
        # The keywords are keyword-only, and nothing is called or written without them.
        with self.assertRaises(TypeError):
            converter.convert(str(self.source), self.root / "positional.kcb", None, None, None, None,
                              str(self.root / "view.bin"))
        self.assertEqual(sorted(path.name for path in self.plain.iterdir()),
                         ["bundles", "definitions.json", "deviation.json", "display.kcb"])

    def test_progress_through_convert_keeps_its_contract(self):
        # Serially, with a clock that lets every report through: one call per work item, in work order.
        recorder, clock = view_checks.Recorder(), itertools.count(step=1.0)
        every = functools.partial(progress.IndexingReporter, clock=lambda: next(clock))
        with mock.patch.object(converter, "IndexingReporter", every):
            payload = convert_into(self.folder("items"), self.source, recorder=recorder)
        sizes = [len(self.reference[f"part-{index + 1}.brep"]) for index in range(PARTS)]
        weights = [converter.unit_weight(unit, sizes) for unit in UNITS]
        expected, done, weight = [(0, PARTS, 0.0)], 0, 0
        for unit in UNITS:  # three head items, the head done at its third; then one item per copy
            for item, parts in ((unit[0], 0), (unit[0], 0), (unit[0], 1), *((copy, 1) for copy in unit[1:])):
                done, weight = done + parts, weight + sizes[item]
                expected.append((done, PARTS, weight / sum(weights)))
        expected[-1] = (PARTS, PARTS, 1.0)
        self.assertEqual(states(recorder), expected)
        self.assertEqual(states(recorder)[2], (0, PARTS, 2 * sizes[0] / sum(weights)))  # the fraction follows the weight
        self.assertEqual(view_checks.thread_problems(recorder), [])
        self.assertEqual(output(self.folder("items")), self.reference)
        self.assertEqual(payload["stats"], self.payload["stats"])
        # Serially, with the real clock and an index pass that lasts: at most one call in half a second.
        recorder = view_checks.Recorder()
        real = units.classify_geometry

        def slow(shape):
            time.sleep(0.3)
            return real(shape)

        with mock.patch.object(units, "classify_geometry", slow):
            payload = convert_into(self.folder("serial"), self.source, recorder=recorder)
        view_path = self.folder("serial") / "view" / "display.bin"
        self.assertEqual(view_checks.conversion_problems(recorder, view_path, self.folder("serial") / "display.kcb",
                                                         payload), [])
        self.assertGreater(len(states(recorder)), 2)  # something between the first call and the last
        self.assertEqual(recorder.calls[0]["callback"], "on_view")  # serially the view comes first
        # In the pool: the same contract, every call on the converting thread of the converting process.
        recorder = view_checks.Recorder()
        with pooled(index_work=slow_index):
            payload = convert_into(self.folder("pool"), self.source, budget=2, recorder=recorder)
        view_path = self.folder("pool") / "view" / "display.bin"
        self.assertEqual(view_checks.conversion_problems(recorder, view_path, self.folder("pool") / "display.kcb",
                                                         payload), [])
        self.assertGreater(len(states(recorder)), 2)
        self.assertEqual({(call["thread"], call["process"]) for call in recorder.calls},
                         {(recorder.thread, os.getpid())})
        self.assertEqual(output(self.folder("pool")), self.reference)
        # No callback, no call: a conversion that only asks for the view is not told about indexing.
        self.assert_no_worker_is_left()

    def test_a_forced_topology_disagreement_redraws_the_copy_and_reports_it(self):
        part = 2  # the B-spline cylinder's third occurrence, which the view pass sends as an instance of part 0
        runs = {}
        for flow in ("serial", "pool"):
            for name, forced_view in (("forced", False), ("baseline", True)):
                recorder, folder = view_checks.Recorder(), self.folder(f"{flow}-{name}")
                with contextlib.ExitStack() as stack:
                    if flow == "pool":
                        hooks = {"index_work": index_forced_to_topology}
                        if forced_view:
                            hooks["work"] = view_forced_to_edges
                        stack.enter_context(pooled(**hooks))
                        stack.enter_context(mock.patch.dict(os.environ, {FORCED: str(part)}))
                    else:
                        stack.enter_context(mock.patch.object(units, "index_guard",
                                                              forced_guard("index_guard", "topology", part)))
                        if forced_view:
                            stack.enter_context(mock.patch.object(units, "view_guard",
                                                                  forced_guard("view_guard", "edges", part)))
                    if not forced_view:
                        logs = stack.enter_context(self.assertLogs("kyumi_cad_service.convert", "WARNING"))
                    payload = convert_into(folder, self.source, budget=2 if flow == "pool" else None, recorder=recorder)
                runs[flow, name] = (payload, folder, recorder)
                view = view_checks.json_part((folder / "view" / "display.bin").read_bytes())["shapes"]["parts"]
                final = view_checks.json_part((folder / "display.kcb").read_bytes())["shapes"]["parts"]
                fallbacks = json.loads((folder / "definitions.json").read_text())["definitions"][0]["fallbacks"]
                self.assertEqual(fallbacks, [{"partId": "/model/solid-3", "guard": "topology"}], (flow, name))
                self.assertNotIn("instance", final[part]["shape"], (flow, name))  # the final bundle draws the copy itself
                self.assertEqual(final[1]["shape"]["instance"]["of"], 0, (flow, name))  # the other copy stays an instance
                self.assertEqual(view_checks.on_view_problems(recorder.calls, folder / "view" / "display.bin"), [])
                self.assertEqual(view_checks.progress_problems(recorder.calls, PARTS), [], (flow, name))
                if forced_view:
                    # The baseline: the view pass itself drew the copy, so the view is the final drawing.
                    self.assertIs(payload["viewEqualsFinal"], True, flow)
                    self.assertNotIn("instance", view[part]["shape"], flow)
                    self.assertEqual(view_checks.view_problems((folder / "view" / "display.bin").read_bytes(),
                                                               (folder / "display.kcb").read_bytes()), [], flow)
                else:
                    # The view still holds the copy as an instance; the conversion says the view is not final, once.
                    self.assertIs(payload["viewEqualsFinal"], False, flow)
                    self.assertEqual(view[part]["shape"]["instance"]["of"], 0, flow)
                    self.assertEqual(len(logs.records), 1, flow)
                    self.assertIn("/model/solid-3", logs.output[0], flow)
                    self.assertNotEqual(view_checks.view_problems((folder / "view" / "display.bin").read_bytes(),
                                                                  (folder / "display.kcb").read_bytes(), False), [], flow)
        reference = output(runs["serial", "baseline"][1])
        for key, (payload, folder, _) in runs.items():
            self.assertEqual(output(folder), reference, key)  # the bundle and the deviation sidecar, byte for byte
            self.assertEqual(definitions_without_timings(folder),
                             definitions_without_timings(runs["serial", "baseline"][1]), key)
        # The unforced build instances the copy, so it could not have been the baseline; the redrawn copy carries its
        # own measured deviation, as a copy drawn in one pass did.
        self.assertNotEqual(reference["display.kcb"], self.reference["display.kcb"])
        self.assertEqual({name for name in reference if reference[name] != self.reference[name]}, {"display.kcb"})
        measured = json.loads(reference["deviation.json"])["faces"]
        self.assertTrue(any(entry["partId"] == "/model/solid-3" for entry in measured))
        self.assert_no_worker_is_left()

    def test_the_lowest_units_error_is_raised_across_both_passes(self):
        # write_model's units are headed by parts 0, 3, 5 and 6.
        cases = {
            "index:0,view:3": "the index pass of the unit of part 0 failed",  # an earlier unit's index pass comes first
            "view:0,index:3": "the view pass of the unit of part 0 failed",
            "view:5,index:5": "the view pass of the unit of part 5 failed",  # within one unit, its view pass first
            "index:6,index:3,view:6": "the index pass of the unit of part 3 failed",
        }
        for number, (failing, message) in enumerate(cases.items()):
            for flow in ("serial", "pool"):
                recorder = view_checks.Recorder()
                with contextlib.ExitStack() as stack:
                    stack.enter_context(mock.patch.dict(os.environ, {FAIL: failing}))
                    if flow == "pool":
                        stack.enter_context(pooled(work=failing_view, index_work=failing_index))
                    else:
                        for kind, name in (("view", "run_view_unit"), ("index", "run_index_unit")):
                            stack.enter_context(mock.patch.object(converter, name,
                                                                  failing_unit(kind, getattr(converter, name))))
                    with self.assertRaises(RuntimeError) as raised:
                        convert_into(self.folder(f"{flow}-{number}"), self.source,
                                     budget=2 if flow == "pool" else None, recorder=recorder)
                self.assertEqual(str(raised.exception), message, (failing, flow))
                self.assertNotIsInstance(raised.exception, unit_pool.PoolWorkerFailure)
                self.assertNotIn((PARTS, PARTS, 1.0), states(recorder), (failing, flow))
                if "view" in failing:
                    self.assertEqual(calls_of(recorder, "on_view"), [], (failing, flow))  # a view task failed: no view
        self.assert_no_worker_is_left()

    def test_a_worker_killed_in_either_pass_is_a_worker_failure(self):
        # In the view pass: no view, a worker failure that is no refusal, nobody left.
        recorder = view_checks.Recorder()
        with pooled(work=dying_view), self.assertRaises(unit_pool.PoolWorkerFailure) as raised:
            convert_into(self.folder("view"), self.source, budget=2, recorder=recorder)
        self.assertNotIsInstance(raised.exception, ValueError)
        self.assertEqual(calls_of(recorder, "on_view"), [])
        self.assert_no_worker_is_left()
        # In the index pass, after the view was handed over: the same failure; the view file is the caller's and stays.
        folder = self.folder("index")
        folder.mkdir()
        flag = folder / "handed-over"
        recorder = Flagging(flag, "view")
        with pooled(index_work=dying_index), mock.patch.dict(os.environ, {HOLD: str(flag)}), \
                self.assertRaises(unit_pool.PoolWorkerFailure) as raised:
            convert_into(folder / "out", self.source, budget=2, recorder=recorder)
        self.assertNotIsInstance(raised.exception, ValueError)
        self.assertEqual(view_checks.on_view_problems(recorder.calls, folder / "out" / "view" / "display.bin"), [])
        self.assertNotIn((PARTS, PARTS, 1.0), states(recorder))
        self.assertFalse((folder / "out" / "display.kcb").exists())  # no bundle: the view promised a drawing only
        self.assert_no_worker_is_left()
        # The verification hook kills a worker before its first task, whichever kind that is.
        with pooled(), mock.patch.dict(os.environ, {unit_pool.TEST_SIGNAL: "SIGKILL"}), \
                self.assertRaises(unit_pool.PoolWorkerFailure):
            convert_into(self.folder("signal"), self.source, budget=2)
        self.assert_no_worker_is_left()

    def test_the_sidecar_splits_seconds_by_pass(self):
        real = converter.redraw

        def slow_redraw(*args):
            time.sleep(0.2)
            return real(*args)

        for flow in ("serial", "pool", "redraw"):
            folder = self.folder(flow)
            with contextlib.ExitStack() as stack:
                if flow == "pool":
                    stack.enter_context(pooled())
                if flow == "redraw":
                    stack.enter_context(mock.patch.object(units, "index_guard", forced_guard("index_guard", "topology", 2)))
                    stack.enter_context(mock.patch.object(converter, "redraw", slow_redraw))
                convert_into(folder, self.source, budget=2 if flow == "pool" else None)
            sidecar = json.loads((folder / "definitions.json").read_text())
            self.assertEqual(sidecar["schemaVersion"], 1, flow)
            for definition in sidecar["definitions"]:
                self.assertEqual(definition["seconds"], definition["viewSeconds"] + definition["indexSeconds"], flow)
                self.assertEqual(list(definition)[-3:], ["seconds", "viewSeconds", "indexSeconds"], flow)
                self.assertTrue(definition["viewSeconds"] > 0 and definition["indexSeconds"] > 0, flow)
            seconds = [definition["seconds"] for definition in sidecar["definitions"]]
            self.assertEqual(sidecar["totals"]["seconds"], {"p50": sorted(seconds)[1] / 2 + sorted(seconds)[2] / 2,
                                                            "max": max(seconds)}, flow)
            stages = sidecar["stagesSeconds"]
            self.assertEqual(list(stages), ["read", "prepare", "parts", "parts.view", "parts.index", "assemble",
                                            "validate", "encode", "write"], flow)
            self.assertEqual(stages["parts.view"] + stages["parts.index"], stages["parts"], flow)
            self.assertTrue(0 < stages["parts.view"] < stages["parts"], flow)
            if flow == "redraw":  # the redraw is the index pass's and the stage's
                self.assertGreaterEqual(sidecar["definitions"][0]["indexSeconds"], 0.2)
                self.assertGreaterEqual(stages["parts.index"], 0.2)
        self.assert_no_worker_is_left()


if __name__ == "__main__":
    unittest.main()
