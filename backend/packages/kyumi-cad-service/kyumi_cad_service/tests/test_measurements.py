"""Known analytic geometry, fresh-process identity and unit normalization checks."""

import json
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PARENT = Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages
FIXTURES = Path(__file__).resolve().parent / "fixtures"
from kyumi_cad_service.convert import convert
from kyumi_cad_service.tests.manifest_helpers import entity_maps  # noqa: E402
from kyumi_cad_service.measure import measure, MeasurementError
from OCC.Core.STEPControl import STEPControl_Writer, STEPControl_AsIs


class Measurements(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        cls.directory = Path(cls.temporary.name)
        cls.payload = convert("demo", cls.directory / "tube.json")
        cls.bundle_root = cls.directory / "bundles"
        cls.part = cls.payload["shapes"]["parts"][0]

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def request(self, operation, refs, payload=None):
        payload = payload or self.payload
        return {
            "bundleId": payload["bundleId"],
            "operation": operation,
            "entities": [
                {"partId": payload["shapes"]["parts"][0]["id"], "kind": k, "index": i}
                for k, i in refs
            ],
        }

    def test_circular_radius_diameter_and_lengths(self):
        radii = []
        lengths = []
        for i in range(len(entity_maps(self.bundle_root, self.payload)[self.part["id"]]["edge"])):
            req = self.request("edge_length", [("edge", i)])
            lengths.append(measure(self.bundle_root, req)["value"])
            try:
                radius = measure(
                    self.bundle_root, self.request("radius", [("edge", i)])
                )["value"]
                radii.append(round(radius))
                diameter = measure(
                    self.bundle_root, self.request("diameter", [("edge", i)])
                )["value"]
                self.assertAlmostEqual(diameter, radius * 2)
            except MeasurementError:
                pass
        self.assertEqual(set(radii), {12, 20})
        for expected in [70, 2 * math.pi * 20, 2 * math.pi * 12]:
            self.assertTrue(any(abs(n - expected) < 1e-6 for n in lengths))

    def test_true_vertices_and_distance(self):
        points = self.part["shape"]["obj_vertices"]
        self.assertEqual(
            len(points) // 3, len(entity_maps(self.bundle_root, self.payload)[self.part["id"]]["vertex"])
        )
        a, b = points[:3], points[3:6]
        expected = math.dist(a, b)
        for operation in ["vertex_distance", "min_distance"]:
            value = measure(
                self.bundle_root,
                self.request(operation, [("vertex", 0), ("vertex", 1)]),
            )["value"]
            self.assertAlmostEqual(value, expected)

    def test_faces_and_angles(self):
        planes, cylinders = [], []
        from OCC.Core.GeomAbs import GeomAbs_Plane, GeomAbs_Cylinder

        for i, kind in enumerate(self.part["shape"]["face_types"]):
            (planes if kind == int(GeomAbs_Plane) else cylinders).append(i)
        for i in cylinders:
            self.assertIn(
                round(
                    measure(self.bundle_root, self.request("radius", [("face", i)]))[
                        "value"
                    ]
                ),
                [12, 20],
            )
        self.assertAlmostEqual(
            measure(
                self.bundle_root, self.request("angle", [("face", i) for i in planes])
            )["value"],
            0,
        )
        self.assertAlmostEqual(
            measure(
                self.bundle_root,
                self.request("min_distance", [("face", i) for i in planes]),
            )["value"],
            70,
        )
        with self.assertRaises(MeasurementError) as error:
            measure(
                self.bundle_root,
                self.request("angle", [("face", cylinders[0]), ("face", planes[0])]),
            )
        self.assertEqual(error.exception.code, "unsupported")

    def test_invalid_stale_and_fresh_worker(self):
        request = self.request("edge_length", [("edge", 0)])
        result = subprocess.run(
            [sys.executable, "-m", "kyumi_cad_service.measure", str(self.bundle_root)], cwd=PARENT,
            input=json.dumps(request),
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertTrue(json.loads(result.stdout)["ok"])
        for mutate, code in [
            (lambda r: r.update(generation="old"), "stale"),
            (lambda r: r.update(bundleId="0" * 64), "stale"),
            (lambda r: r["entities"][0].update(index=9999), "invalid"),
        ]:
            r = json.loads(json.dumps(request))
            mutate(r)
            with self.assertRaises(MeasurementError) as error:
                measure(self.bundle_root, r)
            self.assertEqual(error.exception.code, code)

    def test_smaller_nonorthogonal_face_angle_and_integrity(self):
        from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
        from OCC.Core.BRep import BRep_Builder
        from OCC.Core.TopoDS import TopoDS_Compound
        from OCC.Core.gp import gp_Pln, gp_Pnt, gp_Dir

        compound = TopoDS_Compound()
        builder = BRep_Builder()
        builder.MakeCompound(compound)
        for normal in [(1, 0, 0), (-0.5, math.sqrt(3) / 2, 0)]:
            builder.Add(
                compound,
                BRepBuilderAPI_MakeFace(
                    gp_Pln(gp_Pnt(0, 0, 0), gp_Dir(*normal)), 0, 10, 0, 10
                ).Face(),
            )
        writer = STEPControl_Writer()
        writer.Transfer(compound, STEPControl_AsIs)
        source = self.directory / "angle.step"
        writer.Write(str(source))
        payload = convert(source, self.directory / "angle.json")
        # XCAF retains the two source surface occurrences separately. Select
        # their canonical faces across parts rather than assuming a flattened
        # synthetic "Surfaces" part containing both.
        refs = [
            {"partId": part["id"], "kind": "face", "index": index}
            for part in payload["shapes"]["parts"]
            for index in range(len(entity_maps(self.bundle_root, payload)[part["id"]]["face"]))
        ]
        self.assertEqual(len(refs), 2)
        request = {"bundleId": payload["bundleId"], "operation": "angle", "entities": refs}
        result = measure(self.bundle_root, request)
        self.assertAlmostEqual(result["value"], 60, places=6)
        self.assertIn("0–90", result["angleConvention"])
        retained = self.bundle_root / payload["bundleId"] / "part-1.brep"
        retained.write_bytes(retained.read_bytes() + b"corruption")
        with self.assertRaises(MeasurementError) as error:
            measure(self.bundle_root, request)
        self.assertEqual(error.exception.code, "stale")

    def test_units_density_and_straight_edge_angle(self):
        # Pinned source files, not written here. OCCT 7.9 changed what STEPControl_Writer does with
        # write.step.unit: 7.8 labels the session's numbers with the declared unit, 7.9 converts them, so
        # a fixture written by the running writer is a different box on each kernel. Writing also set a
        # process-global static that leaked into later tests' fixtures whenever this test failed. Both
        # files were written once by OCCT 7.8.1 and describe the same 25.4 x 50.8 x 76.2 mm box:
        # box-inch.step declares INCH with coordinates 1/2/3, box-mm.step millimetres with 25.4/50.8/76.2.
        # Both kernels read both identically, so this checks the reader's unit normalisation.
        inch = (FIXTURES / "box-inch.step").read_text()
        self.assertIn("CONVERSION_BASED_UNIT('INCH'", inch)
        self.assertIn("CARTESIAN_POINT('',(1.,2.,3.))", inch)
        millimetre = (FIXTURES / "box-mm.step").read_text()
        self.assertIn("LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.)", millimetre)
        self.assertNotIn("CONVERSION_BASED_UNIT('INCH'", millimetre)
        self.assertIn("CARTESIAN_POINT('',(25.4,50.8,76.2))", millimetre)
        values = []
        for units in ["MM", "INCH"]:
            path = FIXTURES / f"box-{units.lower()}.step"
            for density in [0.003, 0.04]:
                payload = convert(
                    path, self.directory / f"{units}-{density}.json", density
                )
                part = payload["shapes"]["parts"][0]
                lengths = [
                    measure(
                        self.bundle_root,
                        self.request("edge_length", [("edge", i)], payload),
                    )["value"]
                    for i in range(len(part["shape"]["segments_per_edge"]))
                ]
                self.assertEqual({round(n, 4) for n in lengths}, {25.4, 50.8, 76.2})
                angles = [
                    measure(
                        self.bundle_root,
                        self.request("angle", [("edge", 0), ("edge", i)], payload),
                    )["value"]
                    for i in range(len(lengths))
                ]
                self.assertEqual({round(n) for n in angles}, {0, 90})
                values.append(sorted(lengths))
                if units == "INCH":
                    self.assertTrue(
                        any("inch" in unit.lower() for unit in payload["sourceUnits"])
                    )
        for value in values[1:]:
            for a, b in zip(values[0], value):
                self.assertAlmostEqual(a, b, places=6)


if __name__ == "__main__":
    unittest.main()
