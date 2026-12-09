"""G1: exact snap points, edge/vertex pin directions and per-part topology digest."""

import json
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

PARENT = Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages

from kyumi_cad_service.convert import convert
from kyumi_cad_service.tests.manifest_helpers import entity_maps  # noqa: E402
from kyumi_cad_service.display_format import read_display
from kyumi_cad_service.measure import measure
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_Transform
from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder
from OCC.Core.IFSelect import IFSelect_RetDone
from OCC.Core.STEPCAFControl import STEPCAFControl_Writer
from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer
from OCC.Core.TDataStd import TDataStd_Name
from OCC.Core.TDocStd import TDocStd_Document
from OCC.Core.TopAbs import TopAbs_EDGE
from OCC.Core.TopExp import TopExp_Explorer
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import topods
from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool
from OCC.Core.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pln, gp_Pnt, gp_Trsf, gp_Vec

EXACT = 1e-9
ROTATION = math.radians(30)
OFFSET = (20, 30, 5)


def cube(x=10, y=10, z=10):
    return BRepPrimAPI_MakeBox(x, y, z).Shape()


def placed(shape, degrees=0.0, offset=(0, 0, 0)):
    transform = gp_Trsf()
    transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(degrees))
    transform.SetTranslationPart(gp_Vec(*offset))
    return BRepBuilderAPI_Transform(shape, transform, True).Shape()


def hollow_cylinder():
    return BRepAlgoAPI_Cut(BRepPrimAPI_MakeCylinder(20, 70).Shape(),
                           BRepPrimAPI_MakeCylinder(12, 70).Shape()).Shape()


def filleted_block():
    """Quarter-circle arcs and spherical corners; every edge filleted at 3 mm."""
    box = BRepPrimAPI_MakeBox(60, 40, 25).Shape()
    fillet = BRepFilletAPI_MakeFillet(box)
    edges = TopExp_Explorer(box, TopAbs_EDGE)
    while edges.More():
        fillet.Add(3, topods.Edge(edges.Current()))
        edges.Next()
    fillet.Build()
    return fillet.Shape()


def blind_hole():
    """A 5 mm drilled hole opening at z=0 with a conical bottom whose tip is (20, 20, 20)."""
    drill = BRepAlgoAPI_Fuse(
        BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20, 20, 0), gp_Dir(0, 0, 1)), 5, 15).Shape(),
        BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(20, 20, 15), gp_Dir(0, 0, 1)), 5, 0, 5).Shape()).Shape()
    return BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(40, 40, 30).Shape(), drill).Shape()


def write_step(shape, path):
    writer = STEPControl_Writer()
    if writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone or writer.Write(str(path)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {path}")
    return path


def write_angle_assembly(path):
    """Four named 20x4x4 bars at 0, 0, 30 and 90 degrees about Z, as the V-fixture."""
    doc = TDocStd_Document("g1-analytic-angles")
    shapes = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    definition = shapes.AddShape(cube(20, 4, 4), False)
    TDataStd_Name.Set(definition, "Straight bar 20 by 4 by 4 mm")
    root = shapes.NewShape()
    TDataStd_Name.Set(root, "Analytic angle bars assembly")
    for name, degrees, row_y in [("Reference 0 degrees", 0, 0), ("Parallel 0 degrees", 0, 12),
                                 ("Rotated 30 degrees", 30, 24), ("Perpendicular 90 degrees", 90, 36)]:
        transform = gp_Trsf()
        transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(degrees))
        transform.SetTranslationPart(gp_Vec(0, row_y, 0))
        TDataStd_Name.Set(shapes.AddComponent(root, definition, TopLoc_Location(transform)), name)
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    if not writer.Transfer(doc) or writer.Write(str(path)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {path}")
    return path


def triple(values, index):
    return values[3 * index:3 * index + 3]


def unit(vector):
    length = math.sqrt(sum(n * n for n in vector))
    return [n / length for n in vector]


class PartGeometry(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        sources = cls.root / "sources"
        sources.mkdir()
        cls.sources = {
            "cube-10": write_step(cube(), sources / "cube-10.step"),
            "cube-10-rotated-translated": write_step(placed(cube(), 30, OFFSET), sources / "cube-10-rotated-translated.step"),
            "cube-10-moved-0.01": write_step(placed(cube(), 0, (0.01, 0, 0)), sources / "cube-10-moved-0.01.step"),
            "cube-10-taller": write_step(cube(10, 10, 10.5), sources / "cube-10-taller.step"),
            "hollow-cylinder": write_step(hollow_cylinder(), sources / "hollow-cylinder.step"),
            "filleted-block": write_step(filleted_block(), sources / "filleted-block.step"),
            "cone": write_step(BRepPrimAPI_MakeCone(10, 0, 20).Shape(), sources / "cone.step"),
            "blind-hole": write_step(blind_hole(), sources / "blind-hole.step"),
            "open-sheet": write_step(BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 0, 20, 0, 30).Face(),
                                     sources / "open-sheet.step"),
            "analytic-angles": write_angle_assembly(sources / "analytic-angles.step"),
        }
        cls.payloads = {name: cls.convert(name, "main") for name in cls.sources}

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    @classmethod
    def convert(cls, name, run):
        target = cls.root / run / f"{name}.json"
        target.parent.mkdir(exist_ok=True)
        return convert(cls.sources[name], target)

    def bundles(self, run="main"):
        return self.root / run / "bundles"

    def references(self, payload, part_id, kind, count, run="main"):
        rows = []
        bundle = payload["bundleId"]
        for start in range(0, count, 64):
            refs = [{"generation": bundle, "partId": part_id, "kind": kind, "index": index}
                    for index in range(start, min(count, start + 64))]
            result = measure(self.bundles(run), {"contractVersion": 1, "bundleId": bundle, "generation": bundle,
                                                 "operation": "references", "entities": refs})
            rows.extend(result["references"])
        return rows

    def assertClose(self, actual, expected, tolerance=EXACT, message=None):
        self.assertEqual(len(actual), len(expected), message)
        for a, b in zip(actual, expected):
            self.assertLessEqual(abs(a - b), tolerance, f"{message}: {actual} != {expected}")

    def test_snap_points_equal_reference_service_descriptors(self):
        seen_circles = {}
        for name in ["cube-10", "cube-10-rotated-translated", "hollow-cylinder", "filleted-block", "cone",
                     "blind-hole", "analytic-angles"]:
            payload = self.payloads[name]
            for part in payload["shapes"]["parts"]:
                part_id = part["id"]
                snap = payload["snapGeometry"][part_id]
                edge_count = len(entity_maps(self.bundles(), payload)[part_id]["edge"])
                vertex_count = len(entity_maps(self.bundles(), payload)[part_id]["vertex"])
                self.assertEqual(len(snap["edgeMidpoints"]), 3 * edge_count)
                self.assertEqual(len(snap["edgeDirections"]), 3 * edge_count)
                self.assertEqual(len(snap["edgeVertices"]), 2 * edge_count)
                self.assertTrue(all(type(n) is int and -1 <= n < vertex_count for n in snap["edgeVertices"]))
                self.assertEqual(len(snap["vertexDirections"]), 3 * vertex_count)
                self.assertEqual(len(part["shape"]["segments_per_edge"]), edge_count)
                circles = {row["edge"]: row for row in snap["edgeCircles"]}
                descriptors = self.references(payload, part_id, "edge", edge_count)
                for index, row in enumerate(descriptors):
                    label = f"{name} {part_id} edge {index}"
                    self.assertEqual(row["points"]["midpoint"]["method"], "trimmed-half-arc-length", label)
                    self.assertClose(triple(snap["edgeMidpoints"], index), row["points"]["midpoint"]["value"], message=label)
                    # Endpoint snaps: obj_vertices at edgeVertices equal the service's oriented start/end.
                    for slot, vertex in zip(("start", "end"), snap["edgeVertices"][2 * index:2 * index + 2]):
                        if vertex < 0:
                            self.assertFalse(row["points"][slot]["available"], label)
                        else:
                            self.assertClose(triple(part["shape"]["obj_vertices"], vertex),
                                             row["points"][slot]["value"], message=f"{label} {slot}")
                    if row["closed"]:
                        self.assertEqual(snap["edgeVertices"][2 * index], snap["edgeVertices"][2 * index + 1], label)
                    if row["geometryType"] == "circle":
                        self.assertIn(index, circles, label)
                        self.assertClose(circles[index]["centre"], row["points"]["centre"]["value"], message=label)
                        self.assertClose(circles[index]["axis"], row["axis"]["direction"], message=label)
                        radius = measure(self.bundles(), {"bundleId": payload["bundleId"], "operation": "radius",
                                                          "entities": [{"partId": part_id, "kind": "edge", "index": index}]})
                        self.assertLessEqual(abs(circles[index]["radius"] - radius["value"]), EXACT, label)
                        seen_circles[name] = seen_circles.get(name, 0) + 1
                    else:
                        self.assertNotIn(index, circles, label)
                vertices = self.references(payload, part_id, "vertex", vertex_count)
                for index, row in enumerate(vertices):
                    self.assertClose(triple(part["shape"]["obj_vertices"], index), row["points"]["vertex"]["value"],
                                     message=f"{name} {part_id} vertex {index}")
        # Full circles (tube, cone base) and arcs (fillets) were both compared.
        self.assertEqual(seen_circles.get("hollow-cylinder"), 4)
        self.assertGreaterEqual(seen_circles.get("filleted-block", 0), 24)
        self.assertEqual(seen_circles.get("cone"), 1)
        self.assertNotIn("analytic-angles", seen_circles)
        # The cone's apex edge is degenerate, so display indices must skip it like the entity map.
        cone = self.payloads["cone"]
        manifest = json.loads((self.bundles() / cone["bundleId"] / "manifest.json").read_text())
        part_id = cone["shapes"]["parts"][0]["id"]
        self.assertEqual(len(manifest["parts"][part_id]["topology"]["edge"]),
                         len(entity_maps(self.bundles(), cone)[part_id]["edge"]) + 1)

    def expected_box_direction(self, point, size=10, degrees=0.0, offset=(0, 0, 0)):
        """Independent oracle: sum of outward normals of box faces through the point."""
        angle = math.radians(degrees)
        x, y, z = (p - o for p, o in zip(point, offset))
        local = [x * math.cos(angle) + y * math.sin(angle), -x * math.sin(angle) + y * math.cos(angle), z]
        total = [0.0, 0.0, 0.0]
        for axis, value in enumerate(local):
            if abs(value) < 1e-9:
                total[axis] -= 1
            elif abs(value - size) < 1e-9:
                total[axis] += 1
        self.assertIn(sum(1 for n in total if n), (2, 3))
        world = [total[0] * math.cos(angle) - total[1] * math.sin(angle),
                 total[0] * math.sin(angle) + total[1] * math.cos(angle), total[2]]
        return unit(world)

    def test_cube_edge_and_vertex_directions_are_face_normal_diagonals(self):
        for name, degrees, offset in [("cube-10", 0, (0, 0, 0)), ("cube-10-rotated-translated", 30, OFFSET)]:
            payload = self.payloads[name]
            part = payload["shapes"]["parts"][0]
            snap = payload["snapGeometry"][part["id"]]
            self.assertEqual(len(snap["edgeDirections"]), 36)
            self.assertEqual(snap["edgeCircles"], [])
            for index in range(12):
                expected = self.expected_box_direction(triple(snap["edgeMidpoints"], index), degrees=degrees, offset=offset)
                self.assertClose(triple(snap["edgeDirections"], index), expected, 1e-12, f"{name} edge {index}")
            for index in range(8):
                expected = self.expected_box_direction(triple(part["shape"]["obj_vertices"], index), degrees=degrees, offset=offset)
                self.assertClose(triple(snap["vertexDirections"], index), expected, 1e-12, f"{name} vertex {index}")
                self.assertAlmostEqual(abs(expected[2]), 1 / math.sqrt(3), delta=1e-12)

    def test_directions_respect_face_orientation_and_single_faces(self):
        payload = self.payloads["hollow-cylinder"]
        part = payload["shapes"]["parts"][0]
        snap = payload["snapGeometry"][part["id"]]
        for index in range(len(snap["edgeDirections"]) // 3):
            middle = triple(snap["edgeMidpoints"], index)
            direction = triple(snap["edgeDirections"], index)
            radial = unit([middle[0], middle[1], 0])
            radius = math.hypot(middle[0], middle[1])
            # The bore's material normal points at the axis; the outside points away.
            side = [n * (1 if radius > 16 else -1) for n in radial]
            if 1e-9 < middle[2] < 70 - 1e-9:
                expected = side  # seam line: one cylindrical face on both sides
            else:
                expected = unit([side[0], side[1], 1 if middle[2] > 35 else -1])
            self.assertClose(direction, expected, 1e-12, f"tube edge {index}")
        sheet = self.payloads["open-sheet"]
        part_id = sheet["shapes"]["parts"][0]["id"]
        face = self.references(sheet, part_id, "face", 1)[0]["normal"]["direction"]
        snap = sheet["snapGeometry"][part_id]
        for values in (snap["edgeDirections"], snap["vertexDirections"]):
            for index in range(len(values) // 3):
                self.assertClose(triple(values, index), face, 1e-12, "open sheet single face")

    def tip_direction(self, name, tip):
        payload = self.payloads[name]
        part = payload["shapes"]["parts"][0]
        points = part["shape"]["obj_vertices"]
        matches = [i for i in range(len(points) // 3) if math.dist(triple(points, i), tip) < 1e-6]
        self.assertEqual(len(matches), 1, name)
        return triple(payload["snapGeometry"][part["id"]]["vertexDirections"], matches[0])

    def test_cone_tip_and_blind_hole_bottom_point_out_of_the_material(self):
        # The apex parameters give an arbitrary limit normal; the ring average gives the axis.
        self.assertClose(self.tip_direction("cone", [0, 0, 20]), [0, 0, 1], 1e-9, "cone tip")
        # Drilled from z=0: the conical bottom's tip points into the hole, away from the material.
        self.assertClose(self.tip_direction("blind-hole", [20, 20, 20]), [0, 0, -1], 1e-9, "blind hole bottom")

    def test_failed_snap_pass_nulls_only_that_part(self):
        from kyumi_cad_service import part_geometry as module
        calls = []

        def flaky(solid, maps=None):
            calls.append(solid)
            if len(calls) == 2:
                raise RuntimeError("Standard_Failure (forced)")
            return module.part_exact(solid, maps)

        # The exact half runs once per occurrence, in the occurrence step (per-definition-work-units, A.1).
        with mock.patch("kyumi_cad_service.definition_units.part_exact", side_effect=flaky):
            payload = self.convert("analytic-angles", "flaky")
        parts = payload["shapes"]["parts"]
        failed = parts[1]["id"]
        self.assertIsNone(payload["snapGeometry"][failed])
        self.assertIsNone(parts[1]["topologyDigest"])
        manifest = json.loads((self.bundles("flaky") / payload["bundleId"] / "manifest.json").read_text())
        self.assertIsNone(manifest["parts"][failed]["topologyDigest"])
        self.assertIn({"partId": failed, "kind": "snapGeometry",
                       "reason": "exact snap points, directions and topology digest unavailable"},
                      payload["skippedGeometry"])
        healthy = self.payloads["analytic-angles"]
        for index in (0, 2, 3):
            part_id = parts[index]["id"]
            self.assertEqual(payload["snapGeometry"][part_id], healthy["snapGeometry"][part_id])
            self.assertEqual(parts[index]["topologyDigest"], healthy["shapes"]["parts"][index]["topologyDigest"])
        # The retained part still resolves for measurement.
        bundle = payload["bundleId"]
        row = measure(self.bundles("flaky"), {"contractVersion": 1, "bundleId": bundle, "generation": bundle,
                                              "operation": "references", "entities": [
                                                  {"generation": bundle, "partId": failed, "kind": "edge", "index": 0}]})
        self.assertTrue(row["ok"])

    def test_projection_fallback_when_parameters_miss_the_point(self):
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
        from OCC.Core.TopAbs import TopAbs_FACE
        from kyumi_cad_service.geometry import entities
        from kyumi_cad_service.part_geometry import normal_at

        tube = hollow_cylinder()
        for item in entities(tube, TopAbs_FACE):
            face = topods.Face(item)
            surface = BRepAdaptor_Surface(face)
            if surface.GetType() != 1 or abs(surface.Cylinder().Radius() - 12) > 1e-9:
                continue
            # Bore point at angle 90 degrees, height 10; wrong or missing parameters must project.
            for uv in (None, (0.0, 0.0)):
                self.assertClose(normal_at(face, surface, uv, [0, 12, 10], 1e-5), [0, -1, 0], 1e-9, f"bore {uv}")
            return
        self.fail("bore face not found")

    def test_topology_digest_ignores_converter_version_and_bundle_identity(self):
        first = self.payloads["cube-10"]
        again = self.convert("cube-10", "again")
        with mock.patch("kyumi_cad_service.__version__", "0.0.0"):  # a new package version keeps the id (S1.2)
            repackaged = self.convert("cube-10", "new-package-version")
        with mock.patch("kyumi_cad_service.basis.CONVERTER_OUTPUT_VERSION", "canonical-xcaf-2-out3"):  # a new output version moves it
            changed = self.convert("cube-10", "changed-converter")
        self.assertNotEqual(changed["bundleId"], first["bundleId"])
        self.assertEqual(repackaged["bundleId"], first["bundleId"])
        self.assertEqual(again["bundleId"], first["bundleId"])
        for payload, run in [(again, "again"), (repackaged, "new-package-version"), (changed, "changed-converter")]:
            for before, after in zip(first["shapes"]["parts"], payload["shapes"]["parts"]):
                self.assertRegex(after["topologyDigest"], r"^[0-9a-f]{64}$")
                self.assertEqual(after["topologyDigest"], before["topologyDigest"])
                self.assertNotEqual(after["topologyDigest"], payload["bundleId"])
            self.assertEqual(payload["snapGeometry"], first["snapGeometry"])
            self.assertEqual(entity_maps(self.bundles(run), payload), entity_maps(self.bundles(), first))
            manifest = json.loads((self.bundles(run) / payload["bundleId"] / "manifest.json").read_text())
            for part in payload["shapes"]["parts"]:
                self.assertEqual(manifest["parts"][part["id"]]["topologyDigest"], part["topologyDigest"])

    def test_topology_digest_changes_with_moved_or_changed_geometry(self):
        digest = {name: [part["topologyDigest"] for part in payload["shapes"]["parts"]]
                  for name, payload in self.payloads.items()}
        for other in ["cube-10-rotated-translated", "cube-10-moved-0.01", "cube-10-taller"]:
            self.assertNotEqual(digest["cube-10"], digest[other], other)
        # Four occurrences of one bar definition at different placements differ.
        self.assertEqual(len(set(digest["analytic-angles"])), 4)

    def test_entity_indexing_and_geometry_are_deterministic_across_processes(self):
        for name in ["analytic-angles", "filleted-block"]:
            outputs = []
            for run in ("process-a", "process-b"):
                target = self.root / run / f"{name}.json"
                target.parent.mkdir(exist_ok=True)
                result = subprocess.run([sys.executable, "-m", "kyumi_cad_service.convert", str(self.sources[name]), str(target)], cwd=PARENT,
                                        capture_output=True, text=True, timeout=120)
                self.assertEqual(result.returncode, 0, result.stderr)
                payload = read_display(target)
                manifest = json.loads((self.bundles(run) / payload["bundleId"] / "manifest.json").read_text())
                outputs.append((payload, manifest))
            (a, manifest_a), (b, manifest_b) = outputs
            in_process = self.payloads[name]
            for other, run in ((b, "process-b"), (in_process, "main")):
                self.assertEqual(a["bundleId"], other["bundleId"])
                self.assertEqual(entity_maps(self.bundles("process-a"), a), entity_maps(self.bundles(run), other))
                self.assertEqual(a["snapGeometry"], other["snapGeometry"])
                self.assertEqual([p["topologyDigest"] for p in a["shapes"]["parts"]],
                                 [p["topologyDigest"] for p in other["shapes"]["parts"]])
            self.assertEqual(manifest_a, manifest_b)

    def test_schema_bump_is_additive(self):
        payload = self.payloads["analytic-angles"]
        self.assertEqual(payload["contract"]["schemaVersion"], 3)
        self.assertNotIn("entityMaps", payload)
        self.assertEqual(payload["shapes"]["version"], 3)
        legacy_part_keys = {"id", "name", "renderback", "type", "subtype", "geometryClass", "capEligible", "shape",
                            "state", "componentId", "faceColors", "faceAlpha", "colorSource", "color", "alpha", "loc", "bb"}
        legacy_shape_keys = {"vertices", "normals", "triangles", "edges", "obj_vertices", "triangles_per_face",
                             "segments_per_edge", "face_types", "edge_types"}
        for part in payload["shapes"]["parts"]:
            self.assertEqual(set(part) - legacy_part_keys, {"topologyDigest"})
            self.assertEqual(set(part["shape"]), legacy_shape_keys)
        self.assertEqual(set(payload["snapGeometry"]), {part["id"] for part in payload["shapes"]["parts"]})
        for snap in payload["snapGeometry"].values():
            self.assertEqual(set(snap), {"edgeMidpoints", "edgeVertices", "edgeDirections", "edgeCircles",
                                         "vertexDirections"})


if __name__ == "__main__":
    unittest.main()
