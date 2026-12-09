"""Frozen v1 original-reference wire and topology witnesses."""

import hashlib
import json
import math
import tempfile
import unittest
from pathlib import Path
import OCC


from kyumi_cad_service.geometry import KINDS, entities, file_digest, identity, read_shape, topology
from kyumi_cad_service.measure import MeasurementError, measure
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace
from OCC.Core.BRepTools import breptools
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.Geom import Geom_BSplineCurve
from OCC.Core.TColgp import TColgp_Array1OfPnt
from OCC.Core.TColStd import TColStd_Array1OfInteger, TColStd_Array1OfReal
from OCC.Core.gp import gp_Ax2, gp_Ax3, gp_Circ, gp_Cylinder, gp_Dir, gp_Pln, gp_Pnt, gp_Vec


class References(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bundle, self.contract = identity(
            hashlib.sha256(str(self.root).encode()).hexdigest(),
            {"fixture": "references-v1"}, OCC.VERSION,
        )
        self.directory = self.root / self.bundle
        self.directory.mkdir()
        self.parts = {}

    def retain(self, shape, part_id):
        path = self.directory / f"part-{len(self.parts)}.brep"
        breptools.Write(shape, str(path))
        retained = read_shape(path)
        self.parts[part_id] = {"file": path.name, "sha256": file_digest(path),
            "topology": topology(retained), "entityMap": {
                kind: [{"canonicalIndex": i} for i, _ in enumerate(entities(retained, enum))]
                for kind, enum in KINDS.items()}}
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle,
            "contract": self.contract, "parts": self.parts,
        }))
        return retained

    def ref(self, part_id, kind, index=0):
        return {"generation": self.bundle, "partId": part_id, "kind": kind, "index": index}

    def request(self, refs):
        return {"contractVersion": 1, "bundleId": self.bundle, "generation": self.bundle,
                "operation": "references", "entities": refs}

    def test_oriented_edge_endpoints_and_trimmed_arc_midpoint(self):
        edge = BRepBuilderAPI_MakeEdge(gp_Pnt(0, 0, 0), gp_Pnt(10, 0, 0)).Edge()
        edge.Reverse()
        self.retain(edge, "/0/a")
        row = measure(self.root, self.request([self.ref("/0/a", "edge")]))["references"][0]
        self.assertEqual(row["points"]["start"]["value"], [10, 0, 0])
        self.assertEqual(row["points"]["end"]["value"], [0, 0, 0])
        self.assertEqual(row["axis"]["direction"], [-1, 0, 0])
        self.assertEqual(row["points"]["midpoint"]["value"], [5, 0, 0])
        self.assertFalse(row["closed"])

        arc = BRepBuilderAPI_MakeEdge(
            gp_Circ(gp_Ax2(gp_Pnt(10, 20, 30), gp_Dir(0, 0, 1)), 5), 0, math.pi
        ).Edge()
        self.retain(arc, "/0/b")
        row = measure(self.root, self.request([self.ref("/0/b", "edge")]))["references"][0]
        for actual, expected in zip(row["points"]["midpoint"]["value"], [10, 25, 30]):
            self.assertAlmostEqual(actual, expected, delta=1e-6)
        self.assertEqual(row["points"]["centre"]["value"], [10, 20, 30])
        self.assertEqual(row["axis"]["direction"], [0, 0, 1])

        closed = BRepBuilderAPI_MakeEdge(
            gp_Circ(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 3)
        ).Edge()
        self.retain(closed, "/0/closed")
        row = measure(self.root, self.request([self.ref("/0/closed", "edge")]))["references"][0]
        self.assertTrue(row["closed"])
        self.assertEqual(row["points"]["start"]["value"], row["points"]["end"]["value"])

    def test_midpoint_is_half_length_on_an_offset_parameter_bspline(self):
        """Reviewer's case: a cubic B-spline on [100, 200] with an interior knot. The solver
        once read its 1e-9 as an initial guess (7e-4 mm off here; 8.2 um on the reviewer's)."""
        poles = TColgp_Array1OfPnt(1, 5)
        for i, xyz in enumerate([(0, 0, 0), (5, 20, 0), (20, -5, 3), (35, 15, 0), (50, 0, 0)], 1):
            poles.SetValue(i, gp_Pnt(*xyz))
        knots, mults = TColStd_Array1OfReal(1, 3), TColStd_Array1OfInteger(1, 3)
        for i, (knot, mult) in enumerate([(100.0, 4), (140.0, 1), (200.0, 4)], 1):
            knots.SetValue(i, knot)
            mults.SetValue(i, mult)
        self.retain(BRepBuilderAPI_MakeEdge(Geom_BSplineCurve(poles, knots, mults, 3)).Edge(), "/0/spline")
        row = measure(self.root, self.request([self.ref("/0/spline", "edge")]))["references"][0]
        self.assertEqual(row["points"]["midpoint"]["method"], "trimmed-half-arc-length")
        # Independent oracle: Simpson arc length of |C'(u)| and Newton on the half length.
        curve = Geom_BSplineCurve(poles, knots, mults, 3)

        def speed(u):
            point, tangent = gp_Pnt(), gp_Vec()
            curve.D1(u, point, tangent)
            return tangent.Magnitude()

        def length(a, b, steps=4000):
            h = (b - a) / steps
            return h / 3 * (speed(a) + speed(b) + sum((4 if k % 2 else 2) * speed(a + k * h) for k in range(1, steps)))

        half, u = length(100, 200) / 2, 150.0
        for _ in range(8):
            u -= (length(100, u) - half) / speed(u)
        expected = curve.Value(u)
        self.assertLess(math.dist(row["points"]["midpoint"]["value"], [expected.X(), expected.Y(), expected.Z()]), 1e-8)

    def test_reversed_planar_normal_and_bounded_face_witness(self):
        face = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 7), gp_Dir(0, 0, 1)), 0, 10, 0, 10).Face()
        face.Reverse()
        self.retain(face, "/0/face")
        row = measure(self.root, self.request([self.ref("/0/face", "face")]))["references"][0]
        self.assertEqual(row["geometryType"], "plane")
        self.assertEqual(row["normal"]["direction"], [0, 0, -1])
        x, y, z = row["normal"]["originMm"]
        self.assertTrue(0 <= x <= 10 and 0 <= y <= 10)
        self.assertAlmostEqual(z, 7, delta=1e-6)
        self.assertEqual(row["anchorMm"], row["normal"]["originMm"])

    def test_cylinder_supporting_axis_is_distinct_from_bounded_anchor(self):
        cylinder = gp_Cylinder(gp_Ax3(gp_Pnt(10, 20, 30), gp_Dir(0, 0, 1)), 5)
        face = BRepBuilderAPI_MakeFace(cylinder, 0, math.pi, 0, 10).Face()
        self.retain(face, "/0/cylinder")
        row = measure(self.root, self.request([self.ref("/0/cylinder", "face")]))["references"][0]
        self.assertEqual(row["geometryType"], "cylinder")
        self.assertEqual(row["axis"]["originMm"], [10, 20, 30])
        self.assertEqual(row["axis"]["direction"], [0, 0, 1])
        self.assertAlmostEqual(math.dist(row["anchorMm"], [10, 20, row["anchorMm"][2]]), 5, delta=1e-6)

    def test_duplicate_occurrences_echo_distinct_original_ids_and_order(self):
        cube = BRepPrimAPI_MakeBox(10, 10, 10).Shape()
        self.retain(cube, "/assembly/1")
        self.retain(cube, "/assembly/2")
        refs = [self.ref("/assembly/2", "vertex"), self.ref("/assembly/1", "vertex"),
                self.ref("/assembly/2", "vertex")]
        result = measure(self.root, self.request(refs))
        self.assertEqual(result["status"], "complete")
        self.assertEqual([row["originalRef"] for row in result["references"]], refs)

    def test_v1_requires_valid_source_contract_while_legacy_allows_omission(self):
        edge = BRepBuilderAPI_MakeEdge(gp_Pnt(0, 0, 0), gp_Pnt(10, 0, 0)).Edge()
        self.retain(edge, "/0/a")
        path = self.directory / "manifest.json"
        original = json.loads(path.read_text())
        ref = self.ref("/0/a", "edge")
        for contract in [None, {**self.contract, "sourceDigest": "not-a-digest"},
                         {**self.contract, "sourceDigest": "0" * 64}]:
            with self.subTest(contract=contract):
                manifest = dict(original)
                if contract is None:
                    del manifest["contract"]
                else:
                    manifest["contract"] = contract
                path.write_text(json.dumps(manifest))
                with self.assertRaises(MeasurementError) as caught:
                    measure(self.root, self.request([ref]))
                self.assertEqual(caught.exception.code, "stale")
                if contract is None:
                    legacy = {"bundleId": self.bundle, "operation": "edge_length",
                              "entities": [{"partId": "/0/a", "kind": "edge", "index": 0}]}
                    self.assertEqual(measure(self.root, legacy)["value"], 10)
        path.write_text(json.dumps(original))

    def test_v1_validation_and_legacy_numeric(self):
        edge = BRepBuilderAPI_MakeEdge(gp_Pnt(0, 0, 0), gp_Pnt(10, 0, 0)).Edge()
        self.retain(edge, "/0/a")
        ref = self.ref("/0/a", "edge")
        valid = self.request([ref])
        for patch, code in [({"generation": None}, "stale"), ({"generation": "old"}, "stale"),
                            ({"contractVersion": True}, "invalid"), ({"contractVersion": 2}, "invalid")]:
            with self.subTest(patch=patch), self.assertRaises(MeasurementError) as caught:
                measure(self.root, dict(valid, **patch))
            self.assertEqual(caught.exception.code, code)
        missing = dict(valid)
        del missing["generation"]
        with self.assertRaises(MeasurementError) as caught:
            measure(self.root, missing)
        self.assertEqual(caught.exception.code, "invalid")
        for bad, code in [(dict(ref, generation="old"), "stale"),
                          (dict(ref, index=True), "invalid"),
                          (dict(ref, index=1.0), "invalid"),
                          (dict(ref, index=-1), "invalid"),
                          (dict(ref, index=999), "invalid"),
                          (dict(ref, extra="unexpected"), "invalid")]:
            with self.subTest(ref=bad), self.assertRaises(MeasurementError) as caught:
                measure(self.root, self.request([bad]))
            self.assertEqual(caught.exception.code, code)
        self.assertEqual(len(measure(self.root, self.request([ref] * 64))["references"]), 64)
        with self.assertRaises(MeasurementError) as caught:
            measure(self.root, self.request([ref] * 65))
        self.assertEqual(caught.exception.code, "invalid")
        with self.assertRaises(MeasurementError):
            measure(self.root, self.request([]))
        legacy = {"bundleId": self.bundle, "operation": "edge_length",
                  "entities": [{"partId": "/0/a", "kind": "edge", "index": 0}]}
        self.assertEqual(measure(self.root, legacy)["value"], 10)
        path = self.directory / self.parts["/0/a"]["file"]
        path.write_bytes(path.read_bytes() + b"corrupt")
        with self.assertRaises(MeasurementError) as caught:
            measure(self.root, self.request([ref]))
        self.assertEqual(caught.exception.code, "stale")


if __name__ == "__main__":
    unittest.main()
