"""per-definition-work-units: definition units, the definition key, the copy guards, the shipped-path fallbacks,
extraction and moving arithmetic, derived validity, the cheap face-order check, the name, the sidecar and the records.
classify-cad-parts-once-per-definition: the validity check once per unit (a copy that fits its head takes the head's
class; any other copy is checked on its own read), and the loose-geometry walk only for a model with standalone
geometry.
convert-cad-view-before-index: a unit runs in two passes (run_view_unit draws, run_index_unit makes the measuring data
and the classes on reads that are never meshed), so the cases of the one-pass unit are on the two unit functions and
on the merge in convert(); tests/test_view_pass.py holds what the two passes add."""

import json
import math
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from OCC.Core.BRep import BRep_Builder, BRep_Tool
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeVertex
from OCC.Core.BRepCheck import BRepCheck_Analyzer
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.BRepTools import breptools
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_FORWARD, TopAbs_REVERSED, TopAbs_VERTEX
from OCC.Core.TopExp import topexp
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopTools import TopTools_IndexedMapOfShape
from OCC.Core.TopoDS import TopoDS_Edge, topods
from OCC.Core.gp import gp_Ax1, gp_Ax3, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec

from kyumi_cad_service import basis, convert as converter, definition_units as units
from kyumi_cad_service.display_format import read_display
from kyumi_cad_service.fixtures import make_golden_fixtures
from kyumi_cad_service.geometry import classify_geometry, entities, read_shape, relative, topology
from kyumi_cad_service.part_geometry import part_geometry
from kyumi_cad_service.tests.test_display_format import header, write_repeat_assembly
from kyumi_cad_service.tests.test_part_geometry import filleted_block, hollow_cylinder, placed, write_angle_assembly
from kyumi_cad_service.xcaf_import import (compound, face_order_invariant, face_signatures, read_step, same_face_invariant,
                                           same_face_order)

FIXTURES = Path(__file__).with_name("fixtures")
BASIS = {"settings": {"linearDeflection": 0.05, "angularDeflection": basis.ANGULAR_DEFLECTION}, "converterOutputVersion": "v",
         "kernelPackages": {"occt": "7.9.3"}, "kernelBuilds": {"occt": "b"}, "machine": "m"}


def write_interleaved_assembly(path):
    """A bar, a box, then the bar again: two definitions whose occurrences interleave in source order."""
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPCAFControl import STEPCAFControl_Writer
    from OCC.Core.TDocStd import TDocStd_Document
    from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool
    doc = TDocStd_Document("interleaved")
    shapes = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    bar = shapes.AddShape(BRepPrimAPI_MakeBox(20, 4, 4).Shape(), False)
    box = shapes.AddShape(BRepPrimAPI_MakeBox(3, 3, 3).Shape(), False)
    root = shapes.NewShape()
    for definition, offset in ((bar, (0, 0, 0)), (box, (30, 0, 0)), (bar, (0, 10, 0))):
        transform = gp_Trsf()
        transform.SetTranslationPart(gp_Vec(*offset))
        shapes.AddComponent(root, definition, TopLoc_Location(transform))
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    if not writer.Transfer(doc) or writer.Write(str(path)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {path}")
    return path


def write_brep(shape, path):
    breptools.Write(shape, str(path))
    return path


def meshed(shape):
    """Whether any face of the shape carries a triangulation."""
    return any(BRep_Tool.Triangulation(topods.Face(item), TopLoc_Location()) is not None
               for item in entities(shape, TopAbs_FACE))


DEFINITION_VERTICES = np.array([[1.0, 2.0, 3.0], [-4.0, 0.5, 2.0]])
DEFINITION_EDGE = np.array([[0.0, 0.0, 0.0], [5.0, 0.0, 0.0]])
SIGNATURE = np.array([1, 1, 1, 0, 1, 1, 0], dtype=np.int64)


def turned(degrees, offset=(10.0, -4.0, 2.5)):
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return np.array([[c, -s, 0.0, offset[0]], [s, c, 0.0, offset[1]], [0.0, 0.0, 1.0, offset[2]]])


def occurrence_record(m, index=0, **changes):
    """An occurrence placed by the 3x4 m (exact vertices and one two-point edge polyline), and its polylines."""
    record = {"index": index, "placement": m, "signature": SIGNATURE.copy(),
              "objVertices": units.move_points(m, DEFINITION_VERTICES), "drawing": {}}
    record.update(changes)
    return record, {"points": units.move_points(m, DEFINITION_EDGE), "counts": np.array([2]), "types": np.array([0])}


HEAD = turned(20, (3.0, 4.0, 5.0))


class Guards(unittest.TestCase):
    """The copy guards compare a copy with its unit's head, moved by M_copy · M_head⁻¹ (design Decision 3, as built)."""

    def head(self):
        return occurrence_record(HEAD)

    def test_a_rigid_copy_passes_every_guard_and_its_matrix_is_the_relative_placement(self):
        head, head_lines = self.head()
        record, polylines = occurrence_record(turned(30), index=4)
        self.assertIsNone(units.guard(head, head_lines, record, polylines))
        matrix = units.instance_matrix(head, record)
        expected = relative(turned(30).reshape(-1).tolist(), HEAD.reshape(-1).tolist())
        self.assertTrue(all(abs(a - b) <= 1e-12 for a, b in zip(matrix.tolist(), expected)))
        identity = units.compose(units.rigid_inverse(HEAD), HEAD)
        self.assertLessEqual(float(np.abs(identity - np.eye(3, 4)).max()), 1e-15)

    def test_mirrored_and_scaled_placements_take_the_shipped_path(self):
        # A synthetic det < 0 placement, as a negative scale and as an improper matrix whose recorded scale is +1
        # (OCCT 7.9.3's STEP reader never yields either; gp_Trsf.IsNegative() would miss the second).
        negative = gp_Trsf()
        negative.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(30))
        negative.SetTranslationPart(gp_Vec(5, 0, 0))
        negative.SetScaleFactor(-1.0)
        left_handed = gp_Ax3(gp_Pnt(1, 2, 3), gp_Dir(0, 0, 1), gp_Dir(1, 0, 0))
        left_handed.YReverse()
        improper = gp_Trsf()
        improper.SetTransformation(left_handed)
        self.assertEqual((negative.IsNegative(), improper.IsNegative(), improper.ScaleFactor()), (True, False, 1.0))
        head, head_lines = self.head()
        definition = {"failed": None, "directionsFailed": False, "signature": SIGNATURE, "vertices": DEFINITION_VERTICES}
        for name, transform in (("negative scale", negative), ("improper, scale +1", improper)):
            m = np.array([[transform.Value(row, col) for col in range(1, 5)] for row in range(1, 4)])
            record, polylines = occurrence_record(m)
            self.assertLess(units.determinant(m), 0, name)
            self.assertEqual(units.guard(head, head_lines, record, polylines), "placement", name)
            self.assertEqual(units.guard(record, polylines, *self.head()), "placement", name)  # a mirrored head too
            self.assertEqual(units.definition_fit(definition, record), "placement", name)  # its own directions
        scaled = turned(30)
        scaled[:, :3] *= 1.001
        record, polylines = occurrence_record(scaled)
        self.assertEqual(units.guard(head, head_lines, record, polylines), "placement")

    def test_a_permuted_topology_signature_falls_back(self):
        head, head_lines = self.head()
        record, polylines = occurrence_record(turned(90), signature=np.array([1, 1, 1, 0, 0, 1, 0], dtype=np.int64))
        self.assertEqual(units.guard(head, head_lines, record, polylines), "topology")
        record, polylines = occurrence_record(turned(90), signature=None)
        self.assertEqual(units.guard(head, head_lines, record, polylines), "topology")

    def test_vertices_beyond_1e_6_mm_or_not_finite_fall_back(self):
        head, head_lines = self.head()
        for shift in (2e-6, math.nan):
            record, polylines = occurrence_record(turned(90))
            record["objVertices"] = record["objVertices"] + shift
            self.assertEqual(units.guard(head, head_lines, record, polylines), "vertices", shift)
        record, polylines = occurrence_record(turned(90))
        record["objVertices"] = record["objVertices"] + 0.9e-6
        self.assertIsNone(units.guard(head, head_lines, record, polylines))

    def test_copy_edges_must_be_the_heads_moved_polylines(self):
        head, head_lines = self.head()
        record, polylines = occurrence_record(turned(45))
        polylines["points"] = polylines["points"] + np.array([[0.0, 0.0, 0.0], [0.0, 2e-6, 0.0]])
        self.assertEqual(units.guard(head, head_lines, record, polylines), "edges")
        record, polylines = occurrence_record(turned(45))
        polylines["counts"] = np.array([3])
        self.assertEqual(units.guard(head, head_lines, record, polylines), "edges")
        self.assertEqual(units.guard(head, head_lines, record, None), "edges")  # its own edges could not be sampled
        self.assertEqual(units.guard({**head, "drawing": None}, head_lines, record, polylines), "definition")

    def test_directions_come_from_the_definition_only_when_it_fits(self):
        definition = {"failed": None, "directionsFailed": False, "signature": SIGNATURE, "vertices": DEFINITION_VERTICES}
        record, _ = occurrence_record(turned(30))
        self.assertIsNone(units.definition_fit(definition, record))
        self.assertEqual(units.definition_fit({**definition, "directionsFailed": True}, record), "definition")
        self.assertEqual(units.definition_fit(definition, {**record, "signature": None}), "topology")
        self.assertEqual(units.definition_fit(definition, {**record, "objVertices": record["objVertices"] + 2e-6}),
                         "vertices")

    def test_the_guard_names_edges_only_when_placement_topology_and_vertices_fit(self):
        # A copy takes its head's class when its placement, topology and vertices fit the head (classify-cad-parts-
        # once-per-definition, Decision 2): index_guard() answers None, and the recorded guard() is then None or
        # "edges". That reads "placement, topology and vertices fit" only while `edges` is checked last.
        self.assertEqual(units.GUARDS, ("definition", "placement", "topology", "vertices", "edges"))
        head, head_lines = self.head()
        unmatched = {"points": np.zeros((3, 3)), "counts": np.array([3]), "types": np.array([0])}  # fails `edges`
        record, _ = occurrence_record(turned(30))
        self.assertEqual(units.guard(head, head_lines, record, unmatched), "edges")
        mirrored = turned(30)
        mirrored[:, 0] *= -1.0
        record, _ = occurrence_record(mirrored)
        self.assertLess(units.determinant(mirrored), 0)
        self.assertEqual(units.guard(head, head_lines, record, unmatched), "placement")
        record, _ = occurrence_record(turned(30), signature=np.array([1, 1, 1, 0, 0, 1, 0], dtype=np.int64))
        self.assertEqual(units.guard(head, head_lines, record, unmatched), "topology")
        record, _ = occurrence_record(turned(30))
        record["objVertices"] = record["objVertices"] + 2e-6
        self.assertEqual(units.guard(head, head_lines, record, unmatched), "vertices")
        record, _ = occurrence_record(turned(30))
        self.assertEqual(units.guard({**head, "drawing": None}, head_lines, record, unmatched), "definition")


class Arithmetic(unittest.TestCase):
    def test_moving_points_and_directions_is_the_scalar_formula_bit_for_bit(self):
        rng = np.random.default_rng(7)
        points = rng.uniform(-300, 300, (200, 3))
        directions = rng.normal(size=(200, 3))
        directions[5] = np.nan  # an unavailable triple stays unavailable
        m = turned(37.5, (123.25, -0.1, 7.0))
        moved, turned_directions = units.move_points(m, points), units.move_directions(m, directions)
        for (x, y, z), out in zip(points.tolist(), moved.tolist()):
            self.assertEqual(out, [m[r, 0] * x + m[r, 1] * y + m[r, 2] * z + m[r, 3] for r in range(3)])
        for (x, y, z), out in zip(directions.tolist(), turned_directions.tolist()):
            rotated = [m[r, 0] * x + m[r, 1] * y + m[r, 2] * z for r in range(3)]
            length = math.sqrt(rotated[0] * rotated[0] + rotated[1] * rotated[1] + rotated[2] * rotated[2])
            expected = [value / length for value in rotated]
            self.assertTrue(all(a == b or (a != a and b != b) for a, b in zip(out, expected)))
        self.assertTrue(np.isnan(turned_directions[5]).all())
        self.assertEqual(units.unset(turned_directions)[15:18], [None, None, None])

    def test_display_segments_are_the_consecutive_polyline_pairs(self):
        points = np.arange(15, dtype=np.float64).reshape(5, 3)
        flat = units.segments(points, np.array([3, 2])).reshape(-1).tolist()
        expected = [n for a, b in [(0, 1), (1, 2), (3, 4)] for n in points[a].tolist() + points[b].tolist()]
        self.assertEqual(flat, expected)


def per_node(shape):
    """The shipped per-node extraction (convert.py before this change), in the shape's own frame."""
    from OCC.Core.BRepLib import BRepLib_ToolTriangulatedShape
    vertices, normals, triangles, offset = [], [], [], 0
    for item in entities(shape, TopAbs_FACE):
        face = topods.Face(item)
        location = TopLoc_Location()
        tri = BRep_Tool.Triangulation(face, location)
        BRepLib_ToolTriangulatedShape.ComputeNormals(face, tri)
        transform = location.Transformation()
        reversed_face = face.Orientation() == TopAbs_REVERSED
        for i in range(1, tri.NbNodes() + 1):
            point = tri.Node(i).Transformed(transform)
            normal = tri.Normal(i).Transformed(transform)
            if reversed_face:
                normal.Reverse()
            vertices += [point.X(), point.Y(), point.Z()]
            normals += [normal.X(), normal.Y(), normal.Z()]
        for i in range(1, tri.NbTriangles() + 1):
            a, b, c = tri.Triangle(i).Get()
            if reversed_face:
                b, c = c, b
            triangles += [offset + a - 1, offset + b - 1, offset + c - 1]
        offset += tri.NbNodes()
    return vertices, normals, triangles


class Extraction(unittest.TestCase):
    def test_bulk_extraction_equals_the_per_node_path(self):
        transform = gp_Trsf()
        transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 2, 3)), 0.7)
        transform.SetTranslationPart(gp_Vec(120.5, -33.25, 7.0))
        # Unplaced, transformed in its geometry, and located (the face locations then carry the placement).
        shapes = [hollow_cylinder(), placed(filleted_block(), 30, (5, 6, 7)),
                  filleted_block().Moved(TopLoc_Location(transform))]
        with tempfile.TemporaryDirectory() as folder:
            for index, shape in enumerate(shapes):
                solid = read_shape(write_brep(shape, Path(folder) / f"{index}.brep"))
                self.assertTrue(units.tessellate(solid, 0.05, basis.ANGULAR_DEFLECTION))
                mesh = units.extract_mesh(solid)
                vertices, normals, triangles = per_node(solid)
                ours, theirs = mesh["vertices"].reshape(-1), np.array(vertices)
                if index < 2:
                    self.assertEqual(ours.tolist(), vertices)  # nodes exact
                else:  # located faces: OCCT's own transform may contract to FMA (arm64 clang builds), so the last
                    # bits of a cancelling sum can differ: within 1e-12 mm, and one Float32 ULP once drawn.
                    self.assertLessEqual(float(np.abs(ours - theirs).max()), 1e-12)
                    drawn, shipped = ours.astype(np.float32), theirs.astype(np.float32)
                    self.assertTrue((np.abs(drawn.astype(np.float64) - shipped) <= np.spacing(np.abs(shipped))).all())
                self.assertEqual(mesh["triangles"].reshape(-1).tolist(), triangles)  # indices exact
                ours = mesh["normals"].reshape(-1).astype(np.float32).astype(np.float64)
                theirs = np.array(normals, dtype=np.float32).astype(np.float64)
                ulp = np.spacing(np.float32(1.0)).astype(np.float64)
                self.assertLessEqual(float(np.abs(ours - theirs).max()), ulp)  # one Float32 ULP of a unit vector

    def test_a_face_left_untriangulated_gets_exactly_one_more_pass(self):
        solid = BRepPrimAPI_MakeBox(3, 4, 5).Shape()
        performed = []
        real = units.BRepMesh_IncrementalMesh

        class Mesher:
            def __init__(self, *args):
                self.mesher = real(*args)

            def Perform(self):
                performed.append(True)
                self.mesher.Perform()

        answers = iter([False, True])
        with mock.patch.object(units, "BRepMesh_IncrementalMesh", Mesher), \
                mock.patch.object(units, "triangulated", lambda shape: next(answers)):
            self.assertTrue(units.tessellate(solid, 0.1, 0.5))
        self.assertEqual(len(performed), 1)
        performed.clear()
        with mock.patch.object(units, "BRepMesh_IncrementalMesh", Mesher):
            self.assertTrue(units.tessellate(BRepPrimAPI_MakeBox(3, 4, 5).Shape(), 0.1, 0.5))
        self.assertEqual(performed, [])  # every face meshed: no second pass


class Definitions(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        cls.source = write_angle_assembly(cls.root / "angles.step")  # four placements of one bar definition
        _, cls.groups, _, _, _ = read_step(cls.source)
        cls.paths = [write_brep(group["shape"], cls.root / f"part-{i + 1}.brep") for i, group in enumerate(cls.groups)]

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def key(self, path, basis_=BASIS):
        definition = read_shape(path).Located(TopLoc_Location())
        return units.definition_key(breptools.WriteToString(definition).encode(), basis_)

    def test_occurrences_form_one_unit_and_share_one_key_computed_before_meshing(self):
        self.assertEqual(converter.definition_units(self.groups), [[0, 1, 2, 3]])
        keys = {self.key(path) for path in self.paths}
        self.assertEqual(len(keys), 1)
        definition, _ = units.run_index_unit(self.unit_task())
        _, records = units.run_view_unit(self.unit_task())
        self.assertEqual(definition["key"], keys.pop())  # recomputed from any occurrence's pristine read
        self.assertEqual(self.key(self.paths[0]), definition["key"])  # unchanged after the unit meshed its head
        self.assertIsNotNone(records[0]["drawing"])
        meshed = read_shape(self.paths[0]).Located(TopLoc_Location())
        BRepMesh_IncrementalMesh(meshed, 0.05, False, 0.5, True)
        self.assertNotEqual(units.definition_key(breptools.WriteToString(meshed).encode(), BASIS), definition["key"])

    def test_the_settings_and_the_version_change_the_key(self):
        key = self.key(self.paths[0])
        for change in ({"settings": {"linearDeflection": 0.04, "angularDeflection": basis.ANGULAR_DEFLECTION}},
                       {"settings": {"linearDeflection": 0.05, "angularDeflection": 0.2}},
                       {"converterOutputVersion": "v2"}, {"machine": "x86_64"}):
            self.assertNotEqual(self.key(self.paths[0], {**BASIS, **change}), key, change)

    def test_the_definition_moved_by_the_placement_is_the_occurrence(self):
        for path in self.paths:
            occurrence = read_shape(path)
            definition = read_shape(path).Located(TopLoc_Location())
            self.assertEqual(part_geometry(definition.Moved(occurrence.Location())), part_geometry(occurrence))

    def test_fingerprints_come_from_a_read_that_is_never_tessellated(self):
        record, solid, _, _ = units.analyze_occurrence(0, self.paths[1], 0.05)
        self.assertIsNone(BRep_Tool.Triangulation(topods.Face(entities(solid, TopAbs_FACE)[0]), TopLoc_Location()))
        self.assertEqual(units.fingerprint_dicts(record["topology"]), topology(read_shape(self.paths[1])))

    # classify-cad-parts-once-per-definition: the validity check once per unit (design Decisions 1 and 2), made by
    # the index unit (convert-cad-view-before-index, design Decisions 3 and 6), on reads that are never meshed.

    def unit_task(self):
        return {"paths": [[i, str(path)] for i, path in enumerate(self.paths)], "linear": 0.05,
                "angular": basis.ANGULAR_DEFLECTION, "basis": BASIS}

    def watched_index_unit(self, forced=None, head_answer=None):
        """The index unit of the four bars run with spies. Returns the validity checks in order, each (the shape it
        was given, whether that shape was meshed at that moment), and the occurrence records. `forced` maps a part
        index to the guard that copy is made to fail; `head_answer` replaces the first check's answer (the head's), so
        a class can be traced to its check. Drawing anything fails the test."""
        checks = []
        real_check, real_guard = units.classify_geometry, units.index_guard

        def check(shape):
            checks.append((shape, meshed(shape)))
            return head_answer if head_answer is not None and len(checks) == 1 else real_check(shape)

        def guard(head, record):
            answer = real_guard(head, record)
            return (forced or {}).get(record["index"], answer)

        def never(*args, **kwargs):
            raise AssertionError("the index pass draws nothing")

        with mock.patch.object(units, "classify_geometry", check), mock.patch.object(units, "index_guard", guard), \
                mock.patch.object(units, "shipped_drawing", never), mock.patch.object(units, "tessellate", never):
            _, records = units.run_index_unit(self.unit_task())
        return checks, records

    def classes(self, records):
        return [(record["geometryClass"], record["capEligible"]) for record in records]

    def test_a_unit_whose_copies_fit_runs_the_validity_check_once(self):
        checks, records = self.watched_index_unit()
        # One check, of the head's own read, which is not meshed when it is checked, nor ever.
        self.assertEqual(len(checks), 1)
        (checked, was_meshed), = checks
        self.assertFalse(was_meshed)
        self.assertFalse(meshed(checked))
        # Every occurrence reports what a check of its own retained file gives; every copy fits the head.
        self.assertEqual(self.classes(records), [classify_geometry(read_shape(path)) for path in self.paths])
        self.assertEqual(self.classes(records), [("closed-solid", True)] * 4)
        self.assertEqual([record["indexGuard"] for record in records], [None] * 4)
        # The view unit draws the head once and sends the copies as instances of it.
        drawn = []
        real_drawing = units.shipped_drawing

        def drawing(solid, *args):
            drawn.append(solid)
            return real_drawing(solid, *args)

        with mock.patch.object(units, "shipped_drawing", drawing):
            _, views = units.run_view_unit(self.unit_task())
        self.assertEqual(len(drawn), 1)
        self.assertTrue(meshed(drawn[0]))
        self.assertEqual([record["instanceOf"] for record in views], [None, 0, 0, 0])
        self.assertEqual([record["guard"] for record in views], [None] * 4)

    def test_a_copy_failing_placement_topology_or_vertices_is_checked_on_its_own_read(self):
        traced = ("surface-set", False)  # the head's answer, so the head's class and a copy's own differ
        own = classify_geometry(read_shape(self.paths[2]))
        self.assertNotEqual(own, traced)
        # Without the `definition` guard of the one-pass unit: it means the head was not drawn, which the index pass
        # neither knows nor needs, and which refuses the conversion (convert-cad-view-before-index, Decision 3).
        for failed in ("placement", "topology", "vertices"):
            checks, records = self.watched_index_unit(forced={2: failed}, head_answer=traced)
            # The head's check, then the check of the copy that does not fit, on its own read, which is not meshed.
            self.assertEqual(len(checks), 2, failed)
            (head_read, _), (checked, was_meshed) = checks
            self.assertIsNot(checked, head_read, failed)
            self.assertFalse(was_meshed or meshed(checked), failed)
            self.assertEqual(self.classes(records)[2], own, failed)
            # The copies that fit take the head's class.
            self.assertEqual([self.classes(records)[index] for index in (0, 1, 3)], [traced] * 3, failed)
            self.assertEqual([record["indexGuard"] for record in records], [None, None, failed, None], failed)

    def test_a_copy_failing_only_the_edge_guard_takes_the_heads_class(self):
        traced = ("surface-set", False)
        real_guard, real_drawing, drawn = units.view_guard, units.shipped_drawing, []

        def edges_fail(head, head_polylines, record, polylines):
            answer = real_guard(head, head_polylines, record, polylines)
            return "edges" if record["index"] == 1 else answer

        def drawing(solid, *args):
            drawn.append(solid)
            return real_drawing(solid, *args)

        with mock.patch.object(units, "view_guard", edges_fail), mock.patch.object(units, "shipped_drawing", drawing):
            _, views = units.run_view_unit(self.unit_task())
        # The view unit draws the head and, from its own read, the copy that fails the edge guard.
        self.assertEqual(len(drawn), 2)
        self.assertIsNot(drawn[1], drawn[0])
        self.assertEqual((views[1]["guard"], views[1]["instanceOf"]), ("edges", None))
        self.assertIsNotNone(views[1]["drawing"])
        self.assertEqual([record["instanceOf"] for record in views], [None, None, 0, 0])
        # The edge guard only concerns the drawing: the index unit checks the head alone, and the copy takes its class.
        checks, records = self.watched_index_unit(head_answer=traced)
        self.assertEqual(len(checks), 1)
        self.assertEqual(self.classes(records), [traced] * 4)
        self.assertEqual([record["indexGuard"] for record in records], [None] * 4)
        self.assertEqual(units.merged_guard(views[1]["guard"], records[1]["indexGuard"]), "edges")

    def test_an_invalid_head_gives_its_class_to_its_copies(self):
        with mock.patch.object(units, "classify_geometry", lambda shape: ("invalid", False)):
            _, records = units.run_index_unit(self.unit_task())
        self.assertEqual(self.classes(records), [("invalid", False)] * 4)
        _, views = units.run_view_unit(self.unit_task())
        self.assertEqual([record["instanceOf"] for record in views], [None, 0, 0, 0])


class FaceOrder(unittest.TestCase):
    def test_the_cheap_invariant_and_todays_full_check_agree_and_a_permutation_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            source = placed(filleted_block(), 30, (5, 6, 7))
            retained = read_shape(write_brep(source, Path(folder) / "part.brep"))
            self.assertTrue(same_face_order(face_signatures(source), face_signatures(retained)))
            self.assertTrue(same_face_invariant(face_order_invariant(source.Located(TopLoc_Location())),
                                                face_order_invariant(retained.Located(TopLoc_Location()))))
            faces = entities(retained, TopAbs_FACE)
            permuted = compound([faces[1], faces[0], *faces[2:]])
            self.assertFalse(same_face_invariant(face_order_invariant(retained), face_order_invariant(permuted)))

    def test_todays_full_check_holds_where_the_cheap_one_does(self):
        with tempfile.TemporaryDirectory() as folder:
            for source in (FIXTURES / "mirror-pair.step", FIXTURES / "box-inch.step",
                           write_angle_assembly(Path(folder) / "angles.step")):
                _, groups, _, _, _ = read_step(source)
                for index, group in enumerate(groups):
                    retained = read_shape(write_brep(group["shape"], Path(folder) / f"{index}.brep"))
                    self.assertTrue(same_face_order(face_signatures(group["shape"]), face_signatures(retained)), source)
                    self.assertTrue(same_face_invariant(
                        face_order_invariant(group["shape"].Located(TopLoc_Location())),
                        face_order_invariant(retained.Located(TopLoc_Location()))), source)


class Validity(unittest.TestCase):
    def maps(self, shapes):
        edges, vertices = TopTools_IndexedMapOfShape(), TopTools_IndexedMapOfShape()
        for shape in shapes:
            topexp.MapShapes(shape, TopAbs_EDGE, edges)
            topexp.MapShapes(shape, TopAbs_VERTEX, vertices)
        return edges, vertices

    def test_the_derived_value_equals_the_whole_model_check(self):
        solid = BRepPrimAPI_MakeBox(10, 10, 10).Shape()
        wire = BRepBuilderAPI_MakePolygon(gp_Pnt(20, 0, 0), gp_Pnt(30, 0, 0), gp_Pnt(30, 10, 0), True).Wire()
        bad = TopoDS_Edge()
        builder = BRep_Builder()
        good = BRepBuilderAPI_MakeEdge(gp_Pnt(0, 50, 0), gp_Pnt(10, 50, 0)).Edge()
        curve = BRep_Tool.Curve(good)[0]
        builder.MakeEdge(bad, curve, 1e-7)
        # Vertices 1 mm away from the curve's ends: the geometry check refuses the free edge.
        for point, orientation in ((gp_Pnt(0, 51, 0), TopAbs_FORWARD), (gp_Pnt(10, 51, 0), TopAbs_REVERSED)):
            builder.Add(bad, BRepBuilderAPI_MakeVertex(point).Vertex().Oriented(orientation))
        builder.Range(bad, 0.0, 10.0)
        for extra, expected in (([], True), ([wire], True), ([wire, bad], False)):
            model = compound([solid, *extra])
            whole = bool(BRepCheck_Analyzer(model).IsValid())
            self.assertEqual(whole, expected)
            edges, vertices = self.maps([solid])
            parts = [{"geometryClass": "closed-solid"}]
            self.assertEqual(converter.derived_validity(model, edges, vertices, parts), whole)
        self.assertFalse(converter.derived_validity(compound([solid]), *self.maps([solid]), [{"geometryClass": "invalid"}]))

    def test_the_walk_is_skipped_without_standalone_geometry(self):
        # classify-cad-parts-once-per-definition (design Decision 3): the prepare step counted no standalone edge or
        # vertex, so there is nothing to search for; the answer is "no part is invalid".
        solid = BRepPrimAPI_MakeBox(10, 10, 10).Shape()
        model = compound([solid])
        valid, invalid = [{"geometryClass": "closed-solid"}], [{"geometryClass": "invalid"}]
        with mock.patch.object(converter, "uncovered") as walk:
            self.assertIs(converter.derived_validity(model, *self.maps([solid]), valid, standalone=False), True)
            self.assertIs(converter.derived_validity(model, *self.maps([solid]), invalid, standalone=False), False)
        walk.assert_not_called()
        # With nothing uncovered the walk finds nothing, so the default call, which walks, answers the same.
        self.assertEqual(converter.uncovered(model, *self.maps([solid])), [])
        self.assertIs(converter.derived_validity(model, *self.maps([solid]), valid), True)
        self.assertIs(converter.derived_validity(model, *self.maps([solid]), invalid), False)


class Conversion(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        cls.source = write_repeat_assembly(cls.root / "repeats.step")

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def run_convert(self, name, source=None, **kwargs):
        folder = self.root / name
        folder.mkdir()
        payload = converter.convert(source or self.source, folder / "display.kcb", **kwargs)
        bundle = folder / "bundles" / payload["bundleId"]
        return payload, folder, {path.name: path.read_bytes() for path in sorted(bundle.iterdir())}

    def instances(self, folder):
        head, _ = header((folder / "display.kcb").read_bytes())
        return [part["shape"].get("instance", {}).get("of") for part in head["payload"]["shapes"]["parts"]]

    def test_one_file_under_two_names_gives_identical_output_named_model(self):
        renamed = self.root / "another name.step"
        renamed.write_bytes(self.source.read_bytes())
        first, _, members = self.run_convert("name-a")
        second, _, again = self.run_convert("name-b", renamed)
        self.assertEqual(members, again)
        self.assertEqual((first["name"], first["shapes"]["name"], first["assemblyTree"]["name"]), ("Model",) * 3)
        self.assertEqual(converter.convert("demo", self.root / "demo.kcb")["name"], "Hollow cylinder")

    def test_the_sidecar_lists_keys_instances_and_totals_outside_the_output(self):
        sidecar_path = self.root / "definitions.json"
        payload, folder, members = self.run_convert("sidecar", definitions_path=sidecar_path)
        sidecar = json.loads(sidecar_path.read_text())
        self.assertEqual((sidecar["schemaVersion"], sidecar["bundleId"]), (1, payload["bundleId"]))
        self.assertEqual(sidecar["converterOutputVersion"], payload["contract"]["converterVersion"])
        first, twin = sidecar["definitions"]
        self.assertEqual(first["partIds"], ["/model/solid-1", "/model/solid-2", "/model/solid-3"])
        self.assertEqual(first["headPartId"], "/model/solid-1")
        self.assertEqual(first["instancePartIds"], ["/model/solid-2", "/model/solid-3"])
        # The twin is another XCAF definition with the same bytes (the same key): its own unit, drawn whole from its
        # own read, as today's converter draws it; instances never cross units.
        self.assertEqual((twin["key"], twin["headPartId"], twin["instancePartIds"]), (first["key"], "/model/solid-4", []))
        self.assertEqual((first["faces"], first["edges"], first["vertices"], first["triangles"]), (6, 12, 8, 12))
        self.assertEqual(sidecar["totals"]["count"], 2)
        self.assertEqual((sidecar["totals"]["instances"], sidecar["totals"]["guardFallbacks"]), (2, 0))
        self.assertEqual(list(sidecar["stagesSeconds"]), ["read", "prepare", "parts", "parts.view", "parts.index", "assemble",
                                                          "validate", "encode", "write"])
        self.assertFalse(any(path.name == "definitions.json" for path in (folder / "bundles").rglob("*")))
        _, _, plain = self.run_convert("no-sidecar")
        self.assertEqual(plain, members)  # timings and the sidecar never reach the output
        self.assertFalse((self.root / "no-sidecar" / "definitions.json").exists())
        sizes = [len(members[f"part-{n}.brep"]) for n in range(1, 4)]
        self.assertEqual(first["weight"], 3 * sizes[0] + sizes[1] + sizes[2])

    def test_mirror_image_definitions_never_instance_each_other(self):
        sidecar_path = self.root / "mirror.json"
        _, folder, _ = self.run_convert("mirror-pair", FIXTURES / "mirror-pair.step", definitions_path=sidecar_path)
        # Two XCAF definitions, so two units: an instance never crosses a unit, and their keys differ anyway.
        self.assertEqual(self.instances(folder), [None, None])
        left, right = json.loads(sidecar_path.read_text())["definitions"]
        self.assertNotEqual(left["key"], right["key"])
        self.assertEqual((left["headPartId"], right["headPartId"]), ("/model/solid-1", "/model/solid-2"))

    def test_the_head_is_drawn_as_today_and_a_copy_failing_a_guard_is_drawn_from_its_own_read(self):
        real = units.view_guard
        failed = []

        def edges_fail_first(head, head_lines, record, polylines):
            if not failed:
                failed.append(record["index"])
                return "edges"
            return real(head, head_lines, record, polylines)

        sidecar_path = self.root / "fallback.json"
        with mock.patch.object(units, "view_guard", edges_fail_first):
            payload, folder, _ = self.run_convert("fallback", definitions_path=sidecar_path)
        self.assertEqual(self.instances(folder), [None, None, 0, None])
        first = json.loads(sidecar_path.read_text())["definitions"][0]
        self.assertEqual(first["fallbacks"], [{"partId": "/model/solid-2", "guard": "edges"}])
        self.assertEqual((first["headPartId"], first["instancePartIds"]), ("/model/solid-1", ["/model/solid-3"]))
        # The head's and the fallback's arrays are their own located meshes, as the shipped converter extracted them.
        decoded = read_display(folder / "display.kcb")["shapes"]["parts"]
        bundle = folder / "bundles" / payload["bundleId"]
        for index in (0, 1):
            solid = read_shape(bundle / f"part-{index + 1}.brep")
            self.assertTrue(units.tessellate(solid, payload["contract"]["settings"]["linearDeflection"],
                                             basis.ANGULAR_DEFLECTION))
            vertices, normals, triangles = per_node(solid)
            shape = decoded[index]["shape"]
            self.assertEqual(shape["vertices"], np.array(vertices, dtype=np.float32).tolist())
            self.assertEqual(shape["normals"], np.array(normals, dtype=np.float32).tolist())
            self.assertEqual(shape["triangles"], triangles)

    def test_a_failed_definition_falls_back_and_refusals_keep_the_lowest_index(self):
        real = units.topology_signature
        calls = []

        def definition_fails(maps):
            calls.append(1)
            if len(calls) == 1:  # the first unit's definition analysis is the index pass's first step
                raise RuntimeError("Standard_Failure (forced)")
            return real(maps)

        with mock.patch.object(units, "topology_signature", definition_fails):
            payload, folder, _ = self.run_convert("definition-fails", definitions_path=self.root / "fails.json")
        # The definition analysis only gives pin directions: without it, every occurrence's directions are its own
        # (part_geometry on its own read, exactly), and the drawing (head and copy guards) is unaffected.
        self.assertEqual(self.instances(folder), [None, 0, 0, None])
        self.assertEqual(json.loads((self.root / "fails.json").read_text())["definitions"][0]["fallbacks"], [])
        bundle = folder / "bundles" / payload["bundleId"]
        for index in range(3):  # the bar's unit (the twin's own unit analysed its definition normally)
            snap, _ = part_geometry(read_shape(bundle / f"part-{index + 1}.brep"))
            self.assertEqual(payload["snapGeometry"][f"/model/solid-{index + 1}"], snap)

        # Units run definition by definition: bar, box, bar is units [0, 2] then [1], so the occurrence met second
        # (index 2) is not the lowest; the refusal raised is index 1's, as the shipped part-by-part loop raised it.
        interleaved = write_interleaved_assembly(self.root / "interleaved.step")
        real_drawing = units.shipped_drawing
        answers = iter([None, "second met (index 2)", "lowest index (index 1)"])

        def refusing(solid, *args):
            message = next(answers)
            return real_drawing(solid, *args) if message is None else (None, message)

        with mock.patch.object(units, "view_guard", lambda head, head_lines, record, polylines: "edges"), \
                mock.patch.object(units, "shipped_drawing", refusing):
            with self.assertRaisesRegex(ValueError, "^lowest index \\(index 1\\)$"):
                self.run_convert("interleaved-refusals", interleaved)
        with mock.patch.object(units, "tessellate", lambda shape, linear, angular: False):
            with self.assertRaisesRegex(ValueError, "^A face could not be tessellated$"):
                self.run_convert("tessellation-refused")

    def test_output_from_records_equals_output_from_the_results_and_assembly_calls_no_kernel(self):
        _, _, members = self.run_convert("records")
        originals = {}
        real_write = converter.write_unit

        def writing(record):
            blob = real_write(record)
            originals[blob] = record
            return blob

        with mock.patch.object(converter, "write_unit", writing), \
                mock.patch.object(converter, "read_unit", lambda blob: originals[blob]):
            _, _, direct = self.run_convert("direct")  # assembled from the in-memory results
        self.assertEqual(direct, members)
        kernel_calls = []
        real = converter.assemble

        def watched(*args):
            def profile(frame, event, argument):
                if event == "c_call" and (getattr(argument, "__module__", "") or "").startswith("OCC"):
                    kernel_calls.append(argument.__qualname__)
            sys.setprofile(profile)
            try:
                return real(*args)
            finally:
                sys.setprofile(None)

        with mock.patch.object(converter, "assemble", watched):
            self.run_convert("watched")
        self.assertEqual(kernel_calls, [])

    def test_every_part_carries_the_class_of_a_check_on_its_own_retained_file(self):
        checked = []
        real = units.classify_geometry

        def check(shape):
            checked.append(shape)
            return real(shape)

        with mock.patch.object(units, "classify_geometry", check):
            payload, folder, _ = self.run_convert("classes")
        self.assertEqual(len(checked), 2)  # the bar unit's head and the twin's own unit; never the bar's two copies
        bundle = folder / "bundles" / payload["bundleId"]
        retained = json.loads((bundle / "manifest.json").read_text())["parts"]
        displayed = read_display(folder / "display.kcb")["shapes"]["parts"]
        self.assertEqual([part["id"] for part in displayed], [f"/model/solid-{n}" for n in range(1, 5)])
        self.assertEqual(self.instances(folder), [None, 0, 0, None])
        for part in displayed:
            record = retained[part["id"]]
            own = classify_geometry(read_shape(bundle / record["file"]))
            self.assertEqual((part["geometryClass"], part["capEligible"]), own, part["id"])
            self.assertEqual((record["geometryClass"], record["capEligible"]), own, part["id"])

    def test_a_conversion_walks_loose_geometry_only_when_the_model_has_some(self):
        # free-wire-edge.step: a solid beside a standalone open wire and a free edge, as the golden corpus file of that
        # name is built.
        make_golden_fixtures(self.root / "golden-fixtures")
        real = converter.uncovered
        found = []

        def walk(*args):
            found.append(real(*args))
            return found[-1]

        with mock.patch.object(converter, "uncovered", walk):
            payload, _, _ = self.run_convert("no-standalone")
            self.assertEqual(found, [])  # every edge and vertex belongs to a displayed part: no search
            self.assertIs(payload["validation"]["isValid"], True)
            self.assertEqual([item for item in payload["skippedGeometry"] if "count" in item], [])
            payload, _, _ = self.run_convert("standalone", self.root / "golden-fixtures" / "free-wire-edge.step")
        self.assertEqual(len(found), 1)  # one search, which finds the wire and the free edge
        self.assertTrue(found[0])
        self.assertIs(payload["validation"]["isValid"], True)
        self.assertEqual([(item["kind"], item["count"]) for item in payload["skippedGeometry"] if "count" in item],
                         [("edge", 3), ("vertex", 6)])


if __name__ == "__main__":
    unittest.main()
