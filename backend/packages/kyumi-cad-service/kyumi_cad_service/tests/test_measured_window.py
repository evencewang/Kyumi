"""restapi deliver-cad-deviation-sidecar: per-face windows in the point rules (design Decisions 7 and 8; tasks 3.2 to 3.4).

An on-face point on a non-analytic face that the request's sidecar measures is accepted within max(0.1 mm, 2 x the
measured deviation) and reports it; a face the sidecar does not name keeps the non-analytic floor; analytic faces,
exact snaps, on-edge points and points on a cut surface keep their rules; a sidecar applies only to the request it came
with, and one that breaks a rule is ignored as a whole. The bundle is made by hand, as the section-profile tests make
theirs: a B-spline copy of a cylinder (radius 5, so the nearest face point of (r cos t, r sin t, z) is known), a cube and
a B-spline copy of a tube.
"""

import hashlib
import json
import logging
import math
import tempfile
import unittest
from pathlib import Path

import OCC
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.BRepTools import breptools
from OCC.Core.Bnd import Bnd_Box
from OCC.Core.BRepBndLib import brepbndlib
from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
from OCC.Core.TopoDS import topods

from kyumi_cad_service import deviation, points, section_profile
from kyumi_cad_service.geometry import KINDS, classify_geometry, entities, file_digest, identity, read_shape, topology
from kyumi_cad_service.measure import MeasurementError, measure
from kyumi_cad_service.points import (BEYOND_TOLERANCE, NON_ANALYTIC_FACE_FLOOR_MM, POINT_RESOLUTION_VERSION,
                                      on_face_tolerance, tolerance_for_contract)

RADIUS = 5.0
ANGLE = 1.0  # radians: away from the B-spline cylinder's seam


def nurbs(shape):
    return BRepBuilderAPI_NurbsConvert(shape, True).Shape()


def on_cylinder(distance, z=5.0):
    """A point `distance` mm outside the cylinder of radius 5 at ANGLE and height z, and its nearest face point."""
    return ([(RADIUS + distance) * math.cos(ANGLE), (RADIUS + distance) * math.sin(ANGLE), z],
            [RADIUS * math.cos(ANGLE), RADIUS * math.sin(ANGLE), z])


class OnFaceTolerance(unittest.TestCase):
    def test_a_call_without_a_measured_value_keeps_row_4s_answers(self):
        for contract in ({"settings": {"linearDeflection": 0.05}}, {"settings": {"linearDeflection": 0.6}}, None):
            base = tolerance_for_contract(contract)
            for surface_type in range(11):
                expected = base if surface_type < 5 else max(base, NON_ANALYTIC_FACE_FLOOR_MM)
                self.assertEqual(on_face_tolerance(contract, surface_type), expected)
                self.assertEqual(on_face_tolerance(contract, surface_type, measured_deviation_mm=None), expected)

    def test_a_measured_non_analytic_face_takes_twice_its_value_never_below_0_1_mm(self):
        contract = {"settings": {"linearDeflection": 0.05}}
        for surface_type in range(5, 11):
            self.assertEqual(on_face_tolerance(contract, surface_type, measured_deviation_mm=0.07), 0.14)
            self.assertEqual(on_face_tolerance(contract, surface_type, measured_deviation_mm=0.02), 0.1)
            self.assertEqual(on_face_tolerance(contract, surface_type, measured_deviation_mm=0.2), 0.4)
            self.assertEqual(on_face_tolerance(contract, surface_type, measured_deviation_mm=0.0), 0.1)

    def test_an_analytic_face_ignores_a_measured_value(self):
        contract = {"settings": {"linearDeflection": 0.05}}
        for surface_type in range(5):
            self.assertEqual(on_face_tolerance(contract, surface_type, measured_deviation_mm=0.3), 0.1)

    def test_point_resolution_is_version_3(self):
        self.assertEqual(POINT_RESOLUTION_VERSION, 3)

    def test_nothing_reads_the_floor_constant_beside_the_one_rule(self):
        """Every read of NON_ANALYTIC_FACE_FLOOR_MM in the point rules and the sampler is inside on_face_tolerance."""
        import ast

        for module in (points, deviation):
            tree = ast.parse(Path(module.__file__).read_text())
            inside = {id(node) for function in ast.walk(tree)
                      if isinstance(function, ast.FunctionDef) and function.name == "on_face_tolerance"
                      for node in ast.walk(function)}
            reads = [node for node in ast.walk(tree) if isinstance(node, ast.Name)
                     and node.id == "NON_ANALYTIC_FACE_FLOOR_MM" and isinstance(node.ctx, ast.Load)]
            self.assertTrue(all(id(node) in inside for node in reads), module.__name__)


class MeasuredWindow(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        deviation._read_cache.clear()
        self.addCleanup(deviation._read_cache.clear)
        self.root = Path(self.temp.name) / "bundles"
        self.root.mkdir()
        digest = hashlib.sha256(str(self.root).encode()).hexdigest()
        self.bundle, self.contract = identity(digest, {"linearDeflection": 0.05, "angularDeflection": 0.12},
                                              OCC.VERSION)
        self.directory = self.root / self.bundle
        self.directory.mkdir()
        self.parts = {}
        surface = self.add("/surface", nurbs(BRepPrimAPI_MakeCylinder(RADIUS, 10).Shape()))
        self.lateral = next(index for index, item in enumerate(entities(surface, KINDS["face"]))
                            if self.height(item) > 9)
        self.add("/cube", BRepPrimAPI_MakeBox(10, 10, 10).Shape())
        self.add("/tube", nurbs(BRepAlgoAPI_Cut(BRepPrimAPI_MakeCylinder(20, 70).Shape(),
                                                BRepPrimAPI_MakeCylinder(12, 70).Shape()).Shape()))

    @staticmethod
    def height(face):
        box = Bnd_Box()
        brepbndlib.Add(face, box)
        return box.Get()[5] - box.Get()[2]

    def add(self, part_id, shape):
        filename = f"part-{len(self.parts)}.brep"
        path = self.directory / filename
        breptools.Write(shape, str(path))
        retained = read_shape(path)
        geometry_class, cap = classify_geometry(retained)
        self.parts[part_id] = {
            "file": filename, "sha256": file_digest(path), "topology": topology(retained),
            "geometryClass": geometry_class, "capEligible": cap,
            "entityMap": {kind: [{"canonicalIndex": i} for i, _ in enumerate(entities(retained, enum))]
                          for kind, enum in KINDS.items()},
        }
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle, "contract": self.contract, "parts": self.parts}))
        return retained

    def sidecar(self, measured, name="deviation.json", **changes):
        """A sidecar beside the bundles (as the query service keeps it): measured {(part id, face): mm}."""
        value = {"bundleId": self.bundle, "generation": self.bundle, "algorithm": deviation.ALGORITHM,
                 "faces": [{"partId": part, "face": face, "deviationMm": mm} for (part, face), mm in measured.items()]}
        value.update(changes)
        path = Path(self.temp.name) / name
        path.write_text(json.dumps(value))
        return path

    def point(self, part_id, kind, index, point, snap):
        return {"generation": self.bundle, "partId": part_id, "kind": "point", "entity": {"kind": kind, "index": index},
                "point": point, "snap": snap}

    def inspect(self, ref, sidecar=None):
        request = {"contractVersion": 1, "bundleId": self.bundle, "generation": self.bundle, "operation": "inspect",
                   "entities": [ref]}
        return measure(self.root, request, deviation_path=sidecar)

    def resolution(self, distance, sidecar=None):
        sent, _ = on_cylinder(distance)
        return self.inspect(self.point("/surface", "face", self.lateral, sent, "on-face"), sidecar)["entities"][0][
            "resolution"]

    def refused(self, distance, sidecar=None):
        sent, _ = on_cylinder(distance)
        with self.assertRaises(MeasurementError) as caught:
            self.inspect(self.point("/surface", "face", self.lateral, sent, "on-face"), sidecar)
        self.assertEqual((caught.exception.code, caught.exception.reason), ("invalid", BEYOND_TOLERANCE))
        self.assertEqual(caught.exception.entity, {"partId": "/surface", "kind": "face", "index": self.lateral})
        return str(caught.exception)

    # -- 3.2 ------------------------------------------------------------------------------------------------------

    def test_a_measured_face_accepts_within_twice_its_deviation(self):
        self.assertEqual(surface_type := int(BRepAdaptor_Surface(topods.Face(entities(
            read_shape(self.directory / "part-0.brep"), KINDS["face"])[self.lateral])).GetType()), 6, surface_type)
        sidecar = self.sidecar({("/surface", self.lateral): 0.07})
        resolution = self.resolution(0.12, sidecar)
        self.assertEqual(resolution["toleranceMm"], 0.14)
        self.assertAlmostEqual(resolution["projectionDistanceMm"], 0.12, delta=1e-6)
        self.assertIn("beyond the 0.14 mm tolerance", self.refused(0.2, sidecar))

    def test_a_small_measured_deviation_keeps_0_1_mm(self):
        sidecar = self.sidecar({("/surface", self.lateral): 0.02})
        self.assertEqual(self.resolution(0.09, sidecar)["toleranceMm"], 0.1)
        self.assertIn("beyond the 0.1 mm tolerance", self.refused(0.11, sidecar))

    def test_a_large_measured_deviation_widens_the_window(self):
        sidecar = self.sidecar({("/surface", self.lateral): 0.2})
        self.assertEqual(self.resolution(0.35, sidecar)["toleranceMm"], 0.4)

    def test_the_resolved_point_is_the_same_with_and_without_the_sidecar(self):
        measured = self.resolution(0.12, self.sidecar({("/surface", self.lateral): 0.07}))
        floor = self.resolution(0.12)
        self.assertEqual(measured["pointMm"], floor["pointMm"])
        self.assertEqual(measured["projectionDistanceMm"], floor["projectionDistanceMm"])
        self.assertLess(math.dist(measured["pointMm"], on_cylinder(0.12)[1]), 1e-6)
        self.assertEqual((measured["toleranceMm"], floor["toleranceMm"]), (0.14, NON_ANALYTIC_FACE_FLOOR_MM))

    # -- 3.3 ------------------------------------------------------------------------------------------------------

    def test_without_a_sidecar_or_without_the_face_the_floor_applies(self):
        self.assertEqual(self.resolution(0.12)["toleranceMm"], NON_ANALYTIC_FACE_FLOOR_MM)
        other_face = self.sidecar({("/surface", (self.lateral + 1) % 3): 0.01, ("/tube", 0): 0.01})
        self.assertEqual(self.resolution(0.12, other_face)["toleranceMm"], NON_ANALYTIC_FACE_FLOOR_MM)
        self.assertEqual(self.resolution(0.12, self.sidecar({}, "empty.json"))["toleranceMm"],
                         NON_ANALYTIC_FACE_FLOOR_MM)

    def test_a_sidecar_applies_only_to_its_own_request(self):
        self.assertEqual(self.resolution(0.12, self.sidecar({("/surface", self.lateral): 0.07}))["toleranceMm"], 0.14)
        self.assertEqual(self.resolution(0.12)["toleranceMm"], NON_ANALYTIC_FACE_FLOOR_MM)
        self.assertIn(f"beyond the {NON_ANALYTIC_FACE_FLOOR_MM:.3g} mm tolerance", self.refused(0.3))

    def test_a_planar_face_in_a_measured_bundle_keeps_0_1_mm(self):
        sidecar = self.sidecar({("/surface", self.lateral): 0.07, ("/cube", 4): 0.3, ("/cube", 5): 0.3,
                                ("/cube", 0): 0.3, ("/cube", 1): 0.3, ("/cube", 2): 0.3, ("/cube", 3): 0.3})
        cube = read_shape(self.directory / "part-1.brep")
        top = next(index for index, item in enumerate(entities(cube, KINDS["face"]))
                   if BRepAdaptor_Surface(topods.Face(item)).Plane().Location().Z() == 10)
        accepted = self.inspect(self.point("/cube", "face", top, [5, 5, 10.05], "on-face"), sidecar)
        self.assertEqual(accepted["entities"][0]["resolution"]["toleranceMm"], 0.1)
        with self.assertRaises(MeasurementError) as caught:
            self.inspect(self.point("/cube", "face", top, [5, 5, 10.15], "on-face"), sidecar)
        self.assertEqual(caught.exception.reason, BEYOND_TOLERANCE)
        self.assertIn("beyond the 0.1 mm tolerance", str(caught.exception))

    def test_exact_and_on_edge_snaps_answer_as_without_the_sidecar(self):
        sidecar = self.sidecar({("/surface", face): 0.3 for face in range(3)})
        cube_vertex = self.point("/cube", "vertex", 0, [0.0, 0.0, 0.0], "vertex")
        edge_middle = self.point("/surface", "edge", 0, [0.0, 0.0, 0.0], "midpoint")
        for ref in (cube_vertex, edge_middle):
            try:
                expected = self.inspect(ref)
            except MeasurementError as error:
                with self.assertRaises(MeasurementError) as caught:
                    self.inspect(ref, sidecar)
                self.assertEqual((caught.exception.code, str(caught.exception)), (error.code, str(error)))
                continue
            self.assertEqual(self.inspect(ref, sidecar), expected)

    def test_a_point_on_a_cut_surface_never_takes_a_measured_value(self):
        """Cap face 0 of the tube's cut and the tube's face 0, measured at 0.3 mm (a 0.6 mm window if it applied)."""
        sidecar = self.sidecar({("/tube", face): 0.3 for face in range(len(self.parts["/tube"]["entityMap"]["face"]))})
        request = {"contractVersion": 1, "bundleId": self.bundle, "generation": self.bundle,
                   "operation": "section_profile_v1", "partIds": ["/tube"],
                   "cut": {"source": "planes", "planes": [{"normal": [0, 0, 1], "offsetMm": 35, "trims": []}]}}
        signature = measure(self.root, request)["cutSignature"]
        canonical = section_profile.cut_from_signature(signature)
        rows, _, _, _ = section_profile.section_part(read_shape(self.directory / "part-2.brep"), canonical,
                                                     section_profile.manifest_bounds(self.parts["/tube"]), None)
        anchor = section_profile._anchors(rows)["face"][0]
        cap = {"kind": "cap-face", "index": 0, "cutSignature": signature, "centroidMm": anchor}
        near = {**self.point("/tube", "face", 0, [16, 0.01, 35.05], "on-face"), "entity": cap}
        self.assertEqual(self.inspect(near, sidecar)["entities"][0]["resolution"]["toleranceMm"], 0.1)
        with self.assertRaises(MeasurementError) as caught:
            self.inspect({**near, "point": [16, 0.01, 35.15]}, sidecar)
        self.assertEqual(caught.exception.reason, BEYOND_TOLERANCE)
        self.assertEqual(caught.exception.entity, {"partId": "/tube", "kind": "cap-face", "index": 0})

    def test_a_frame_origin_point_takes_the_measured_window(self):
        sidecar = self.sidecar({("/surface", self.lateral): 0.07})
        cube = read_shape(self.directory / "part-1.brep")
        top = next(index for index, item in enumerate(entities(cube, KINDS["face"]))
                   if BRepAdaptor_Surface(topods.Face(item)).Plane().Location().Z() == 10)
        from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
        from OCC.Core.GeomAbs import GeomAbs_Line
        edge = next(index for index, item in enumerate(entities(cube, KINDS["edge"]))
                    if BRepAdaptor_Curve(topods.Edge(item)).GetType() == GeomAbs_Line
                    and abs(BRepAdaptor_Curve(topods.Edge(item)).Line().Direction().Z()) < 1e-9)
        sent, _ = on_cylinder(0.12)
        request = {"contractVersion": 1, "bundleId": self.bundle, "generation": self.bundle,
                   "operation": "reference_frame",
                   "frameRefs": {"origin": self.point("/surface", "face", self.lateral, sent, "on-face"),
                                 "normal": {"generation": self.bundle, "partId": "/cube", "kind": "face", "index": top},
                                 "xDirection": {"generation": self.bundle, "partId": "/cube", "kind": "edge",
                                                "index": edge}}}
        frame = measure(self.root, request, deviation_path=sidecar)["frame"]
        self.assertEqual(frame["originResolution"]["toleranceMm"], 0.14)
        self.assertEqual(measure(self.root, request)["frame"]["originResolution"]["toleranceMm"],
                         NON_ANALYTIC_FACE_FLOOR_MM)

    # -- 3.4 ------------------------------------------------------------------------------------------------------

    def test_a_sidecar_that_breaks_a_rule_is_ignored_with_one_log_line(self):
        face = ("/surface", self.lateral)
        entry = {"partId": "/surface", "face": self.lateral, "deviationMm": 0.07}
        cases = {
            "another bundle": dict(bundleId="b" * 64),
            "another generation": dict(generation="c" * 64),
            "unknown algorithm": dict(algorithm="kyumi-deviation-v9"),
            "above 50 mm": dict(faces=[{**entry, "deviationMm": 51}]),
            "negative": dict(faces=[{**entry, "deviationMm": -1}]),
            "unknown part": dict(faces=[entry, {**entry, "partId": "/missing"}]),
            "face out of range": dict(faces=[entry, {**entry, "face": 99}]),
            "duplicate face": dict(faces=[entry, entry]),
        }
        for name, changes in cases.items():
            sidecar = self.sidecar({face: 0.07}, f"{name}.json", **changes)
            with self.subTest(name), self.assertLogs("kyumi_cad_service.deviation", logging.WARNING) as logged:
                self.assertEqual(self.resolution(0.12, sidecar)["toleranceMm"], NON_ANALYTIC_FACE_FLOOR_MM)
                self.assertEqual(self.resolution(0.15, sidecar)["toleranceMm"], NON_ANALYTIC_FACE_FLOOR_MM)
            self.assertEqual(len(logged.records), 1, name)
        missing_key = Path(self.temp.name) / "missing-key.json"
        missing_key.write_text(json.dumps({"bundleId": self.bundle, "generation": self.bundle, "faces": [entry]}))
        not_finite = Path(self.temp.name) / "not-finite.json"
        not_finite.write_text(json.dumps({"bundleId": self.bundle, "generation": self.bundle,
                                          "algorithm": deviation.ALGORITHM, "faces": [{**entry, "deviationMm": 1}]})
                              .replace('"deviationMm": 1', '"deviationMm": Infinity'))
        too_large = self.sidecar({face: 0.07}, "too-large.json", padding="x" * deviation.MAX_BYTES)
        for sidecar in (missing_key, not_finite, too_large):
            with self.assertLogs("kyumi_cad_service.deviation", logging.WARNING) as logged:
                self.assertEqual(self.resolution(0.12, sidecar)["toleranceMm"], NON_ANALYTIC_FACE_FLOOR_MM)
            self.assertEqual(len(logged.records), 1, sidecar.name)


if __name__ == "__main__":
    unittest.main()
