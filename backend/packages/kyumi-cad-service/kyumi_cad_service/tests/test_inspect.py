"""Original-geometry inspection, witness locations, and immutable identity."""
import hashlib
import json
import math
import tempfile
import unittest
from pathlib import Path

from kyumi_cad_service.measure import MeasurementError, measure
from kyumi_cad_service.geometry import KINDS, entities, file_digest, read_shape, topology
from kyumi_cad_service.inspection import describe
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeVertex
from OCC.Core.BRepTools import breptools
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeWire
from OCC.Core.gp import gp_Ax2, gp_Ax3, gp_Circ, gp_Cylinder, gp_Dir, gp_Pln, gp_Pnt
from OCC.Core.Geom import Geom_BezierCurve
from OCC.Core.TColgp import TColgp_Array1OfPnt


class Inspect(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def request(self, selected):
        bundle = hashlib.sha256(str(self.root).encode()).hexdigest()
        directory = self.root / bundle
        directory.mkdir(exist_ok=True)
        manifest = {"bundleId": bundle, "parts": {}}
        refs = []
        for i, (kind, shape) in enumerate(selected):
            part_id = f"/model/part-{i}"
            filename = f"part-{i}.brep"
            path = directory / filename
            breptools.Write(shape, str(path))
            retained = read_shape(path)
            manifest["parts"][part_id] = {"file": filename, "sha256": file_digest(path), "topology": topology(retained),
                "entityMap": {k: [{"canonicalIndex": index} for index, _ in enumerate(entities(retained, enum))] for k, enum in KINDS.items()}}
            refs.append({"partId": part_id, "kind": kind, "index": 0})
        (directory / "manifest.json").write_text(json.dumps(manifest))
        return {"bundleId": bundle, "generation": bundle, "operation": "inspect", "entities": refs}

    def inspect(self, selected):
        response = measure(self.root, self.request(selected))
        json.dumps(response, allow_nan=False)
        self.assertTrue(response["ok"])
        self.assertEqual(response["operation"], "inspect")
        for row in response["results"]:
            self.assertEqual(len(row["anchor"]), 3)
            self.assertTrue(all(math.isfinite(n) for n in row["anchor"]))
        return response, {r["id"]: r for r in response["results"]}

    def assertPoint(self, point, expected):
        for x, y in zip(point, expected):
            self.assertAlmostEqual(x, y, places=7)

    def circle(self, centre=(10, 20, 30), radius=5, start=0, end=2 * math.pi):
        return BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(gp_Pnt(*centre), gp_Dir(0, 0, 1)), radius), start, end).Edge()

    def cylinder(self, origin, direction=(0, 0, 1), radius=2):
        cylinder = gp_Cylinder(gp_Ax3(gp_Pnt(*origin), gp_Dir(*direction)), radius)
        return BRepBuilderAPI_MakeFace(cylinder, 0, 2 * math.pi, 0, 10).Face()

    def test_circle_arc_distinguishes_length_circumference_and_translated_witnesses(self):
        _, rows = self.inspect([("edge", self.circle(end=math.pi / 2))])
        self.assertAlmostEqual(rows["length"]["value"], 5 * math.pi / 2)
        self.assertAlmostEqual(rows["circumference"]["value"], 10 * math.pi)
        self.assertEqual(rows["radius"]["value"], 5)
        self.assertEqual(rows["diameter"]["value"], 10)
        self.assertPoint(rows["radius"]["points"][0], [10, 20, 30])
        self.assertAlmostEqual(math.dist(*rows["radius"]["points"]), 5)
        self.assertAlmostEqual(math.dist(*rows["diameter"]["points"]), 10)

    def test_face_area_and_cylinder_anchor(self):
        _, rows = self.inspect([("face", self.cylinder((10, 20, 30)))])
        self.assertAlmostEqual(rows["area"]["value"], 40 * math.pi)
        self.assertEqual(rows["area"]["unit"], "mm²")
        self.assertEqual(rows["radius"]["value"], 2)
        self.assertPoint(rows["radius"]["points"][0], [10, 20, 35])
        self.assertAlmostEqual(math.dist(*rows["diameter"]["points"]), 4)

    def test_vertex_coordinates_pair_distance_and_signed_deltas(self):
        a = BRepBuilderAPI_MakeVertex(gp_Pnt(10, 20, 30)).Vertex()
        b = BRepBuilderAPI_MakeVertex(gp_Pnt(7, 24, 42)).Vertex()
        _, rows = self.inspect([("vertex", a)])
        self.assertEqual([rows[axis]["value"] for axis in "xyz"], [10, 20, 30])
        _, rows = self.inspect([("vertex", a), ("vertex", b)])
        self.assertEqual(rows["minimum_distance"]["value"], 13)
        self.assertEqual(rows["vertex_distance"]["value"], 13)
        self.assertEqual([rows[f"delta_{axis}"]["value"] for axis in "xyz"], [-3, 4, 12])
        self.assertEqual(rows["minimum_distance"]["points"], [[10, 20, 30], [7, 24, 42]])
        self.assertPoint(rows["minimum_distance"]["anchor"], [8.5, 22, 36])
        self.assertEqual(rows["delta_x"]["points"], [[10, 20, 30], [7, 20, 30]])

    def test_circle_centres_are_distinct_from_bounded_minimum_distance(self):
        _, rows = self.inspect([("edge", self.circle((0, 0, 0), 2)), ("edge", self.circle((10, 0, 0), 3))])
        self.assertAlmostEqual(rows["minimum_distance"]["value"], 5)
        self.assertAlmostEqual(rows["centre_distance"]["value"], 10)
        self.assertEqual(rows["centre_distance"]["points"], [[0, 0, 0], [10, 0, 0]])

    def test_parallel_skew_and_coaxial_cylinder_axis_distance(self):
        for origin, direction, expected in [((8, 0, 20), (0, 0, 1), 8), ((0, 5, 20), (1, 0, 0), 5), ((0, 0, 20), (0, 0, 1), 0), ((8, 0, 20), (1e-8, 0, 1), 0)]:
            response, rows = self.inspect([("face", self.cylinder((0, 0, 0))), ("face", self.cylinder(origin, direction))])
            self.assertAlmostEqual(rows["axis_distance"]["value"], expected)
            self.assertAlmostEqual(math.dist(*rows["axis_distance"]["points"]), expected)
            self.assertTrue(any("infinite" in note for note in response["notes"]))
            self.assertNotIn("angle", rows)

    def test_straight_edge_length_angle_and_planar_area(self):
        a = BRepBuilderAPI_MakeEdge(gp_Pnt(10, 20, 30), gp_Pnt(20, 20, 30)).Edge()
        b = BRepBuilderAPI_MakeEdge(gp_Pnt(10, 20, 30), gp_Pnt(5, 20 + math.sqrt(75), 30)).Edge()
        _, rows = self.inspect([("edge", a)])
        self.assertEqual(rows["length"]["value"], 10)
        self.assertEqual(rows["length"]["points"], [[10, 20, 30], [20, 20, 30]])
        response, rows = self.inspect([("edge", a), ("edge", b)])
        self.assertAlmostEqual(rows["angle"]["value"], 60)
        self.assertEqual(rows["angle"]["unit"], "deg")
        self.assertIn("0–90", response["angleConvention"])
        plane = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(10, 20, 30), gp_Dir(0, 0, 1)), 0, 3, 0, 4).Face()
        _, rows = self.inspect([("face", plane)])
        self.assertAlmostEqual(rows["area"]["value"], 12)

    def test_nonanalytic_curve_keeps_exact_length_omits_radius_and_angle(self):
        poles = TColgp_Array1OfPnt(1, 3)
        for i, point in enumerate([(0, 0, 0), (1, 2, 0), (2, 0, 0)], 1):
            poles.SetValue(i, gp_Pnt(*point))
        edge = BRepBuilderAPI_MakeEdge(Geom_BezierCurve(poles)).Edge()
        response, rows = self.inspect([("edge", edge)])
        expected = math.sqrt(5) + math.asinh(2) / 2
        self.assertAlmostEqual(rows["length"]["value"], expected, places=5)
        self.assertNotIn("radius", rows)
        self.assertTrue(any("Radius" in note for note in response["notes"]))
        response, rows = self.inspect([("edge", edge), ("edge", self.circle())])
        self.assertNotIn("angle", rows)
        self.assertTrue(any("not approximated" in note for note in response["notes"]))

    def test_property_anchors_touch_trimmed_original_faces(self):
        cylinder = gp_Cylinder(gp_Ax3(gp_Pnt(10, 20, 30), gp_Dir(0, 0, 1)), 5)
        trimmed = BRepBuilderAPI_MakeFace(cylinder, math.pi / 2, math.pi, 0, 10).Face()
        outer = BRepBuilderAPI_MakeWire(self.circle((10, 20, 30), 5)).Wire()
        inner = BRepBuilderAPI_MakeWire(self.circle((10, 20, 30), 2)).Wire()
        inner.Reverse()
        builder = BRepBuilderAPI_MakeFace(outer)
        builder.Add(inner)
        annulus = builder.Face()
        for face in [trimmed, annulus]:
            _, rows = self.inspect([("face", face)])
            for row in rows.values():
                point = BRepBuilderAPI_MakeVertex(gp_Pnt(*row["anchor"])).Vertex()
                distance = BRepExtrema_DistShapeShape(point, face)
                self.assertTrue(distance.IsDone())
                self.assertLess(distance.Value(), 1e-7)
        _, rows = self.inspect([("face", annulus)])
        self.assertAlmostEqual(rows["area"]["value"], 21 * math.pi)

    def test_stale_generation_invalid_index_and_modified_geometry(self):
        request = self.request([("edge", self.circle())])
        stale = dict(request, generation="previous")
        with self.assertRaises(MeasurementError) as error:
            measure(self.root, stale)
        self.assertEqual(error.exception.code, "stale")
        request["entities"][0]["index"] = 999
        with self.assertRaises(MeasurementError) as error:
            measure(self.root, request)
        self.assertEqual(error.exception.code, "invalid")
        request["entities"][0]["index"] = 0
        path = self.root / request["bundleId"] / "part-0.brep"
        path.write_bytes(path.read_bytes() + b"corruption")
        with self.assertRaises(MeasurementError) as error:
            measure(self.root, request)
        self.assertEqual(error.exception.code, "stale")

    def test_preloaded_shapes_are_verified_once_then_served_from_the_cache(self):
        """L36: a part in the caller's shape cache answers without re-reading its file; a fresh resolve still checks."""
        request = self.request([("edge", self.circle())])
        shapes = {}
        first = measure(self.root, request, shapes=shapes)
        part = json.loads((self.root / request["bundleId"] / "manifest.json").read_text())["parts"]["/model/part-0"]
        self.assertEqual(list(shapes), [(request["bundleId"], "/model/part-0", part["sha256"])])
        path = self.root / request["bundleId"] / "part-0.brep"
        path.write_bytes(path.read_bytes() + b"corruption")
        self.assertEqual(measure(self.root, request, shapes=shapes)["results"], first["results"])
        with self.assertRaises(MeasurementError) as error:
            measure(self.root, request)
        self.assertEqual(error.exception.code, "stale")
        with self.assertRaises(MeasurementError) as error:
            measure(self.root, request, shapes={})  # an empty cache verifies, as none does
        self.assertEqual(error.exception.code, "stale")


if __name__ == "__main__":
    unittest.main()
