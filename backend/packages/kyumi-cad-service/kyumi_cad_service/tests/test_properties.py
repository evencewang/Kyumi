"""Original assembled-world properties, partial validity, and cache integrity."""

import hashlib
import json
import math
import tempfile
import unittest
from pathlib import Path

import OCC


from kyumi_cad_service.geometry import KINDS, entities, file_digest, identity, read_shape, topology
from kyumi_cad_service.measure import MeasurementError, measure
from OCC.Core.BRep import BRep_Builder
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.BRepTools import breptools
from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Pln, gp_Pnt, gp_Trsf, gp_Vec
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import TopoDS_Compound, TopoDS_Shell


class Properties(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "bundles"
        self.root.mkdir()
        source_digest = hashlib.sha256(str(self.root).encode()).hexdigest()
        self.bundle, self.contract = identity(source_digest, {"fixture": "properties-v1"}, OCC.VERSION)
        self.directory = self.root / self.bundle
        self.directory.mkdir()
        self.parts = {}

    def add(self, part_id, shape):
        filename = f"part-{len(self.parts)}.brep"
        path = self.directory / filename
        breptools.Write(shape, str(path))
        retained = read_shape(path)
        self.parts[part_id] = {
            "file": filename, "sha256": file_digest(path), "topology": topology(retained),
            "entityMap": {kind: [{"canonicalIndex": i} for i, _ in enumerate(entities(retained, enum))]
                          for kind, enum in KINDS.items()},
        }
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle,
            "contract": self.contract, "parts": self.parts,
        }))
        return path

    def request(self, scope=None, density=None):
        result = {"contractVersion": 1, "bundleId": self.bundle,
                  "generation": self.bundle, "operation": "properties",
                  "scope": scope if scope is not None else {"type": "model"}}
        if density is not None:
            result["density"] = density
        return result

    def call(self, scope=None, density=None):
        return measure(self.root, self.request(scope, density))

    def box(self):
        return BRepPrimAPI_MakeBox(10, 10, 10).Shape()

    def open_shell(self):
        shell = TopoDS_Shell()
        builder = BRep_Builder()
        builder.MakeShell(shell)
        builder.Add(shell, BRepBuilderAPI_MakeFace(
            gp_Pln(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 0, 10, 0, 10
        ).Face())
        return shell

    def assertVector(self, actual, expected):
        for a, b in zip(actual, expected):
            self.assertAlmostEqual(a, b, delta=1e-6)

    def test_cube_area_volume_centroid_mass_and_complete_slots(self):
        self.add("/cube", self.box())
        response = self.call(density={"value": 7850, "unit": "kg/m3"})
        slots = response["properties"]
        self.assertEqual(response["status"], "complete")
        self.assertEqual(response["bodyCount"], 1)
        self.assertEqual(response["aggregation"], "sum_without_union")
        self.assertEqual(response["frame"], "assembled-world")
        self.assertEqual(slots["bounds"]["method"], "original-brep-no-triangulation")
        self.assertVector(slots["bounds"]["value"]["min"], [0, 0, 0])
        self.assertVector(slots["bounds"]["value"]["max"], [10, 10, 10])
        self.assertAlmostEqual(slots["area"]["value"], 600, delta=1e-6)
        self.assertAlmostEqual(slots["volume"]["value"], 1000, delta=1e-6)
        self.assertVector(slots["centroid"]["value"], [5, 5, 5])
        self.assertAlmostEqual(slots["mass"]["value"], 0.00785, delta=1e-9)
        self.assertEqual(slots["mass"]["unit"], "kg")
        self.assertTrue(all(slot["available"] for slot in slots.values()))

    def test_rotated_translated_bounds_ignore_triangulation(self):
        rotation = gp_Trsf()
        rotation.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.pi / 6)
        translation = gp_Trsf()
        translation.SetTranslation(gp_Vec(20, 30, 5))
        shape = self.box().Moved(TopLoc_Location(translation.Multiplied(rotation)))
        self.add("/rotated", shape)
        first = self.call({"type": "parts", "partIds": ["/rotated"]})["properties"]
        self.assertVector(first["bounds"]["value"]["min"], [15, 30, 5])
        self.assertVector(first["bounds"]["value"]["max"],
                          [20 + 10 * math.sqrt(3) / 2, 30 + 5 + 10 * math.sqrt(3) / 2, 15])
        self.assertVector(first["centroid"]["value"],
                          [20 + 5 * math.sqrt(3) / 2 - 2.5, 30 + 2.5 + 5 * math.sqrt(3) / 2, 10])
        BRepMesh_IncrementalMesh(shape, 5, False, 0.5, True).Perform()
        self.add("/meshed", shape)
        second = self.call({"type": "parts", "partIds": ["/meshed"]})["properties"]
        for field in ("min", "max", "size"):
            self.assertVector(first["bounds"]["value"][field], second["bounds"]["value"][field])

    def test_reversed_valid_solid_and_overlapping_sum_without_union(self):
        self.add("/a", self.box().Reversed())
        self.add("/b", self.box())
        response = self.call({"type": "parts", "partIds": ["/b", "/a", "/a"]},
                             {"value": 7850, "unit": "kg/m3"})
        self.assertEqual(response["scope"], {"type": "parts", "partIds": ["/a", "/b"]})
        self.assertEqual(response["partIds"], ["/a", "/b"])
        self.assertEqual(response["bodyCount"], 2)
        self.assertAlmostEqual(response["properties"]["volume"]["value"], 2000, delta=1e-6)
        self.assertAlmostEqual(response["properties"]["area"]["value"], 1200, delta=1e-6)
        self.assertVector(response["properties"]["centroid"]["value"], [5, 5, 5])
        self.assertVector(response["properties"]["bounds"]["value"]["size"], [10, 10, 10])
        self.assertEqual(response["aggregation"], "sum_without_union")

    def test_distinct_translated_occurrences_count_and_weight_centroid(self):
        self.add("/assembly/a", self.box())
        movement = gp_Trsf()
        movement.SetTranslation(gp_Vec(30, 0, 0))
        self.add("/assembly/b", self.box().Moved(TopLoc_Location(movement)))
        response = self.call()
        self.assertEqual(response["bodyCount"], 2)
        self.assertEqual(response["partIds"], ["/assembly/a", "/assembly/b"])
        self.assertAlmostEqual(response["properties"]["volume"]["value"], 2000, delta=1e-6)
        self.assertVector(response["properties"]["centroid"]["value"], [20, 5, 5])
        self.assertVector(response["properties"]["bounds"]["value"]["max"], [40, 10, 10])

    def test_open_shell_and_mixed_scope_partial_with_nonzero_body_count(self):
        self.add("/open", self.open_shell())
        open_only = self.call({"type": "parts", "partIds": ["/open"]})
        self.assertEqual(open_only["bodyCount"], 1)
        self.assertEqual(open_only["status"], "partial")
        self.assertTrue(open_only["properties"]["bounds"]["available"])
        self.assertAlmostEqual(open_only["properties"]["area"]["value"], 100, delta=1e-6)
        for name in ("volume", "centroid", "mass"):
            self.assertFalse(open_only["properties"][name]["available"])
            self.assertIn("reason", open_only["properties"][name])
        self.add("/closed", self.box())
        mixed = self.call({"type": "parts", "partIds": ["/open", "/closed"]},
                          {"value": 7850, "unit": "kg/m3"})
        self.assertEqual(mixed["bodyCount"], 2)
        self.assertEqual(mixed["status"], "partial")
        self.assertAlmostEqual(mixed["properties"]["area"]["value"], 700, delta=1e-6)
        self.assertFalse(mixed["properties"]["volume"]["available"])
        self.assertIn("/open", mixed["properties"]["volume"]["reason"])
        self.assertFalse(mixed["properties"]["mass"]["available"])

    def test_invalid_original_topology_never_gets_volume(self):
        shell = self.open_shell()
        face = entities(shell, KINDS["face"])[0]
        BRep_Builder().Add(shell, face)
        self.add("/invalid", shell)
        response = self.call()
        self.assertEqual(response["status"], "partial")
        self.assertEqual(response["bodyCount"], 1)
        self.assertFalse(response["properties"]["volume"]["available"])
        self.assertIn("invalid original topology", response["properties"]["volume"]["reason"])

    def test_density_scope_and_generation_validation(self):
        self.add("/cube", self.box())
        for density in [{"value": 0, "unit": "kg/m3"}, {"value": -1, "unit": "kg/m3"},
                        {"value": float("nan"), "unit": "kg/m3"},
                        {"value": float("inf"), "unit": "kg/m3"},
                        {"value": True, "unit": "kg/m3"},
                        {"value": 7850, "unit": "g/cm3"}]:
            with self.subTest(density=density), self.assertRaises(MeasurementError) as caught:
                self.call(density=density)
            self.assertEqual(caught.exception.code, "invalid")
        for scope in [{"type": "parts", "partIds": []},
                      {"type": "parts", "partIds": ["/missing"]},
                      {"type": "parts", "partIds": ["/cube"] * 65},
                      {"type": "model", "partIds": ["/cube"]}]:
            with self.subTest(scope=scope), self.assertRaises(MeasurementError) as caught:
                self.call(scope)
            self.assertEqual(caught.exception.code, "invalid")
        for patch, code in [({"generation": "old"}, "stale"),
                            ({"contractVersion": True}, "invalid")]:
            with self.subTest(patch=patch), self.assertRaises(MeasurementError) as caught:
                measure(self.root, {**self.request(), **patch})
            self.assertEqual(caught.exception.code, code)
        missing = self.request()
        del missing["generation"]
        with self.assertRaises(MeasurementError) as caught:
            measure(self.root, missing)
        self.assertEqual(caught.exception.code, "invalid")
        with self.assertRaises(MeasurementError) as caught:
            self.call(density={"value": 1e-320, "unit": "kg/m3"})
        self.assertEqual(caught.exception.code, "unavailable")

    def test_cache_hit_density_miss_and_corruption_blocks_hit(self):
        path = self.add("/cube", self.box())
        density = {"value": 7850, "unit": "kg/m3"}
        first = self.call(density=density)
        self.assertEqual(first["cache"]["status"], "computed")
        second = self.call(density=density)
        self.assertEqual(second["cache"]["status"], "hit")
        self.assertEqual(first["properties"], second["properties"])
        explicit = self.call({"type": "parts", "partIds": ["/cube"]}, density)
        self.assertEqual(explicit["cache"]["status"], "computed")
        self.assertEqual(explicit["scope"], {"type": "parts", "partIds": ["/cube"]})
        changed = self.call(density={"value": 7800, "unit": "kg/m3"})
        self.assertEqual(changed["cache"]["status"], "computed")
        self.assertNotEqual(first["properties"]["mass"]["value"],
                            changed["properties"]["mass"]["value"])
        path.write_bytes(path.read_bytes() + b"corrupted")
        with self.assertRaises(MeasurementError) as caught:
            self.call(density=density)
        self.assertEqual(caught.exception.code, "stale")

    def test_parseable_cache_numeric_corruption_recomputes(self):
        self.add("/cube", self.box())
        density = {"value": 7850, "unit": "kg/m3"}
        first = self.call(density=density)
        self.assertEqual(first["cache"]["status"], "computed")
        cache_directory = self.root.parent / "property-cache" / self.bundle
        cache_file = next(cache_directory.glob("*.json"))
        cached = json.loads(cache_file.read_text())
        cached["response"]["properties"]["volume"]["value"] = 9999
        cache_file.write_text(json.dumps(cached))
        repaired = self.call(density=density)
        self.assertEqual(repaired["cache"]["status"], "computed")
        self.assertAlmostEqual(repaired["properties"]["volume"]["value"], 1000, delta=1e-6)
        self.assertEqual(self.call(density=density)["cache"]["status"], "hit")

    def test_cache_root_parameter_places_the_property_cache_under_it(self):
        """L35: the warm pool hands the cache a root of its own; without one the lab's sibling folder stays."""
        self.add("/cube", self.box())
        density = {"value": 7850, "unit": "kg/m3"}
        with tempfile.TemporaryDirectory() as folder:
            cache_root = Path(folder) / "org"
            shapes = {}
            first = measure(self.root, self.request(density=density), cache_root=cache_root, shapes=shapes)
            self.assertEqual(first["cache"]["status"], "computed")
            self.assertEqual(len(list((cache_root / "property-cache" / self.bundle).glob("*.json"))), 1)
            self.assertFalse((self.root.parent / "property-cache").exists())
            self.assertEqual(list(shapes), [(self.bundle, "/cube", self.parts["/cube"]["sha256"])])  # L36
            second = measure(self.root, self.request(density=density), cache_root=cache_root, shapes=shapes)
            self.assertEqual(second["cache"]["status"], "hit")
            self.assertEqual(first["properties"], second["properties"])
        self.assertEqual(self.call(density=density)["cache"]["status"], "computed")
        self.assertTrue((self.root.parent / "property-cache" / self.bundle).is_dir())

    def test_all_unavailable_is_not_success(self):
        empty = TopoDS_Compound()
        BRep_Builder().MakeCompound(empty)
        self.add("/empty", empty)
        with self.assertRaises(MeasurementError) as caught:
            self.call()
        self.assertEqual(caught.exception.code, "unavailable")


if __name__ == "__main__":
    unittest.main()
