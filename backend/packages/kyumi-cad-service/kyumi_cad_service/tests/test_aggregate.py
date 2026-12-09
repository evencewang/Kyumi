"""Unique original totals and acute analytic v1 angle combinations."""

import math
import unittest

from kyumi_cad_service.tests.test_reference_frame import Retained
from kyumi_cad_service.measure import MeasurementError, measure
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace
from OCC.Core.Geom import Geom_BezierCurve
from OCC.Core.TColgp import TColgp_Array1OfPnt
from OCC.Core.gp import gp_Ax2, gp_Ax3, gp_Circ, gp_Cylinder, gp_Dir, gp_Pln, gp_Pnt


class AggregateAndAngle(unittest.TestCase):
    def setUp(self):
        self.fixture = Retained()
        self.addCleanup(self.fixture.close)

    def edge(self, part_id, direction, length=10):
        edge = BRepBuilderAPI_MakeEdge(
            gp_Pnt(0, 0, 0), gp_Pnt(*(length * value for value in direction))
        ).Edge()
        self.fixture.add(edge, part_id)
        return self.fixture.ref(part_id, "edge")

    def face(self, part_id, normal=(0, 0, 1)):
        face = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 0), gp_Dir(*normal)),
                                       0, 10, 0, 10).Face()
        self.fixture.add(face, part_id)
        return self.fixture.ref(part_id, "face")

    def call(self, operation, refs):
        return measure(self.fixture.root, self.fixture.request(operation, entities=refs))

    def test_unique_identity_keeps_distinct_occurrences_and_si_units(self):
        a = self.edge("/assembly/a", (1, 0, 0))
        b = self.edge("/assembly/b", (1, 0, 0))
        result = self.call("aggregate_length", [a, a, b])
        self.assertEqual((result["inputCount"], result["uniqueEntityCount"]), (3, 2))
        self.assertAlmostEqual(result["result"]["value"], 20, delta=1e-6)
        self.assertEqual(result["result"]["unit"], "mm")
        self.assertEqual(result["result"]["method"], "sum-original-unique-entities")
        face_a = self.face("/face/a")
        face_b = self.face("/face/b")
        area = self.call("aggregate_area", [face_a, face_a, face_b])
        self.assertEqual((area["inputCount"], area["uniqueEntityCount"]), (3, 2))
        self.assertAlmostEqual(area["result"]["value"], 200, delta=1e-6)
        self.assertEqual(area["result"]["unit"], "mm2")

    def test_64_refs_limit_generation_and_kind_validation(self):
        edge = self.edge("/edge", (1, 0, 0))
        self.assertEqual(self.call("aggregate_length", [edge] * 64)["inputCount"], 64)
        with self.assertRaises(MeasurementError) as caught:
            self.call("aggregate_length", [edge] * 65)
        self.assertEqual(caught.exception.code, "invalid")
        with self.assertRaises(MeasurementError) as caught:
            self.call("aggregate_length", [])
        self.assertEqual(caught.exception.code, "invalid")
        face = self.face("/face")
        with self.assertRaises(MeasurementError) as caught:
            self.call("aggregate_length", [edge, face])
        self.assertEqual(caught.exception.code, "invalid")
        with self.assertRaises(MeasurementError) as caught:
            self.call("aggregate_length", [face])
        self.assertEqual(caught.exception.code, "unsupported")
        for bad in [dict(edge, generation="old"), dict(edge, index=True), dict(edge, index=1.0)]:
            with self.subTest(bad=bad), self.assertRaises(MeasurementError):
                self.call("aggregate_length", [bad])
        missing = self.fixture.request("aggregate_length", entities=[edge])
        del missing["generation"]
        with self.assertRaises(MeasurementError) as caught:
            measure(self.fixture.root, missing)
        self.assertEqual(caught.exception.code, "invalid")

    def test_line_and_plane_angles_0_30_90_with_legacy_unchanged(self):
        x = self.edge("/x", (1, 0, 0))
        same = self.edge("/same", (-1, 0, 0))
        thirty = self.edge("/thirty", (math.sqrt(3) / 2, 0.5, 0))
        y = self.edge("/y", (0, 1, 0))
        for other, expected in [(same, 0), (thirty, 30), (y, 90)]:
            row = self.call("angle", [x, other])
            self.assertAlmostEqual(row["value"], expected, delta=1e-6)
            self.assertEqual(row["unit"], "deg")
            self.assertEqual(row["method"], "acute-analytic")
        z_plane = self.face("/plane-z", (0, 0, 1))
        normal_line = self.edge("/normal-line", (0, 0, 1))
        self.assertAlmostEqual(self.call("angle", [x, z_plane])["value"], 0, delta=1e-6)
        self.assertAlmostEqual(self.call("angle", [normal_line, z_plane])["value"], 90, delta=1e-6)
        tilted_plane = self.face("/plane-tilted", (0, 0.5, math.sqrt(3) / 2))
        self.assertAlmostEqual(self.call("angle", [z_plane, tilted_plane])["value"], 30, delta=1e-6)
        legacy = {"bundleId": self.fixture.bundle, "operation": "angle", "entities": [
            {key: value for key, value in ref.items() if key != "generation"}
            for ref in [x, thirty]]}
        old = measure(self.fixture.root, legacy)
        self.assertEqual(old["unit"], "°")
        self.assertNotIn("contractVersion", old)

    def test_axis_angles_and_unsupported_spline(self):
        circle = BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(gp_Pnt(0, 0, 0),
                                                     gp_Dir(0, 0, 1)), 5)).Edge()
        cylinder = gp_Cylinder(gp_Ax3(gp_Pnt(0, 0, 0), gp_Dir(0, 0.5, math.sqrt(3) / 2)), 5)
        cylinder_face = BRepBuilderAPI_MakeFace(cylinder, 0, math.pi, 0, 10).Face()
        self.fixture.add(circle, "/circle")
        self.fixture.add(cylinder_face, "/cylinder")
        axis_angle = self.call("angle", [self.fixture.ref("/circle", "edge"),
                                         self.fixture.ref("/cylinder", "face")])
        self.assertAlmostEqual(axis_angle["value"], 30, delta=1e-6)
        poles = TColgp_Array1OfPnt(1, 3)
        for i, coordinates in enumerate([(0, 0, 0), (1, 2, 0), (2, 0, 0)], 1):
            poles.SetValue(i, gp_Pnt(*coordinates))
        spline = BRepBuilderAPI_MakeEdge(Geom_BezierCurve(poles)).Edge()
        self.fixture.add(spline, "/spline")
        with self.assertRaises(MeasurementError) as caught:
            self.call("angle", [self.fixture.ref("/spline", "edge"),
                                self.fixture.ref("/circle", "edge")])
        self.assertEqual(caught.exception.code, "unsupported")


if __name__ == "__main__":
    unittest.main()
