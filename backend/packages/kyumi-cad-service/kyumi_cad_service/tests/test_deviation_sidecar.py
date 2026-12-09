"""restapi deliver-cad-deviation-sidecar in the converter (tasks 2.3 to 2.5): the definition units measure each drawn
occurrence's mesh into the unit record's optional `faceDeviationMm` only when asked; `convert(..., deviation_path=)`
writes `deviation.json` outside the bundle, in part then face order, an instance carrying its head's values; the bundle
output is byte-identical with and without it, and the sidecar is the same bytes on every run.
convert-cad-view-before-index (design Decision 10): the view pass measures, on the mesh it has just drawn; the index
pass never meshes and measures nothing."""

import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder

from kyumi_cad_service import convert as converter, definition_units as units, deviation
from kyumi_cad_service.basis import ANGULAR_DEFLECTION
from kyumi_cad_service.unit_record import FACE_DEVIATION, read_unit, write_unit
from kyumi_cad_service.tests.test_point_references import write_occurrences

FIXTURES = Path(__file__).with_name("fixtures")


def nurbs_cylinder():
    return BRepBuilderAPI_NurbsConvert(BRepPrimAPI_MakeCylinder(5, 10).Shape(), True).Shape()


class Units(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        root = Path(cls.temp.name)
        cls.source = write_occurrences(root / "copies.step", nurbs_cylinder(), [((0, 0, 1), 0, (0, 0, 0)),
                                                                               ((0, 0, 1), 90, (30, 5, 2))])
        from OCC.Core.BRepTools import breptools
        from kyumi_cad_service.xcaf_import import read_step

        cls.paths = []
        for index, group in enumerate(read_step(str(cls.source))[1]):  # the occurrences' retained BREPs, as convert()
            path = root / f"part-{index + 1}.brep"
            breptools.Write(group["shape"], str(path))
            cls.paths.append([index, str(path)])

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def task(self, **extra):
        return {"paths": self.paths, "linear": 0.05, "angular": ANGULAR_DEFLECTION,
                "basis": {"settings": {}, "converterOutputVersion": "v", "kernelPackages": {}, "kernelBuilds": {},
                          "machine": "m"}, **extra}

    def test_a_unit_measures_only_when_asked_and_only_its_drawn_occurrences(self):
        _, plain = units.run_view_unit(self.task())
        self.assertTrue(all(FACE_DEVIATION not in record for record in plain))
        _, measured = units.run_view_unit(self.task(deviation=True))
        head, copy = measured
        self.assertIsNone(head["instanceOf"])
        self.assertEqual(copy["instanceOf"], 0)
        self.assertNotIn(FACE_DEVIATION, copy)  # an instance is never meshed: it carries its head's values
        values = head[FACE_DEVIATION]
        types = head["drawing"]["face_types"].tolist()
        self.assertEqual(len(values), len(types))
        for value, surface_type in zip(values.tolist(), types):
            self.assertEqual(math.isnan(value), surface_type in deviation.ANALYTIC_SURFACE_TYPES)
        self.assertTrue(any(not math.isnan(value) for value in values.tolist()))
        # Row 16's lossless record carries the field bit for bit, and nothing else in the view records moved.
        again = read_unit(write_unit(head))
        self.assertEqual(again[FACE_DEVIATION].tobytes(), values.tobytes())
        for before, after in zip(plain, measured):
            for name in ("drawing", "objVertices", "placement", "instanceMatrix"):
                self.assertEqual(write_unit({name: before[name]}), write_unit({name: after[name]}), name)
        # The index pass has no mesh: asked or not, it measures nothing and makes the same records.
        _, indexed = units.run_index_unit(self.task())
        _, asked = units.run_index_unit(self.task(deviation=True))
        self.assertTrue(all(FACE_DEVIATION not in record for record in asked))
        self.assertEqual([write_unit(record) for record in asked], [write_unit(record) for record in indexed])

    def test_a_copy_drawn_from_its_own_read_is_measured_too_also_when_it_is_redrawn(self):
        from unittest import mock

        with mock.patch.object(units, "view_guard", lambda *args: "edges"):
            _, (head, copy) = units.run_view_unit(self.task(deviation=True))
        self.assertIsNone(copy["instanceOf"])  # a copy that fails a view guard is drawn, and measured, on its own read
        self.assertEqual(len(copy[FACE_DEVIATION]), len(head[FACE_DEVIATION]))
        # The redraw of design Decision 4 draws and measures by the same function.
        index, path = self.paths[1]
        redrawn = units.redraw(index, path, 0.05, ANGULAR_DEFLECTION, True)
        self.assertEqual(redrawn[FACE_DEVIATION].tobytes(), copy[FACE_DEVIATION].tobytes())
        self.assertEqual(write_unit({"drawing": redrawn["drawing"]}), write_unit({"drawing": copy["drawing"]}))
        self.assertNotIn(FACE_DEVIATION, units.redraw(index, path, 0.05, ANGULAR_DEFLECTION))


class Sidecar(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        cls.copies = write_occurrences(cls.root / "copies.step", nurbs_cylinder(),
                                       [((0, 0, 1), 0, (0, 0, 0)), ((0, 0, 1), 90, (30, 5, 2))])

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def convert(self, name, source, deviation_path=None):
        folder = self.root / name
        folder.mkdir()
        payload = converter.convert(source, folder / "display.kcb", deviation_path=deviation_path)
        bundle = folder / "bundles" / payload["bundleId"]
        return payload, folder, {path.name: path.read_bytes() for path in sorted(bundle.iterdir())}

    def test_the_sidecar_names_the_bundle_and_lists_every_measured_face_in_part_then_face_order(self):
        path = self.root / "copies-deviation.json"
        payload, folder, members = self.convert("copies", self.copies, path)
        sidecar = json.loads(path.read_bytes())
        manifest = json.loads(members["manifest.json"])
        self.assertEqual((sidecar["bundleId"], sidecar["generation"]), (manifest["bundleId"], manifest["generation"]))
        self.assertEqual(sidecar["algorithm"], deviation.ALGORITHM)
        self.assertEqual(list(sidecar), ["bundleId", "generation", "algorithm", "faces"])
        entries = [(entry["partId"], entry["face"]) for entry in sidecar["faces"]]
        self.assertEqual(entries, sorted(entries, key=lambda item: (int(item[0].rsplit("-", 1)[1]), item[1])))
        from kyumi_cad_service.tests.test_display_format import header

        parts = header((folder / "display.kcb").read_bytes())[0]["payload"]["shapes"]["parts"]
        self.assertEqual(parts[1]["shape"]["instance"]["of"], 0)  # the copy is an instance of the head
        by_part = {}
        for entry in sidecar["faces"]:
            by_part.setdefault(entry["partId"], []).append((entry["face"], entry["deviationMm"]))
            self.assertEqual(entry["deviationMm"], math.ceil(entry["deviationMm"] * 10_000) / 10_000)
        self.assertEqual(by_part["/model/solid-2"], by_part["/model/solid-1"])  # the instance carries its head's
        types = list(payload["shapes"]["parts"][0]["shape"]["face_types"])
        self.assertEqual([face for face, _ in by_part["/model/solid-1"]],
                         [face for face, kind in enumerate(types) if kind not in deviation.ANALYTIC_SURFACE_TYPES])
        # Never inside the bundle; the reader accepts it for this bundle.
        self.assertFalse(any(name.endswith(".json") and name != "manifest.json" for name in members))
        self.assertIsNotNone(deviation.read_sidecar(path, payload["bundleId"], manifest))

    def test_the_output_is_the_same_bytes_with_and_without_the_sidecar_and_the_sidecar_repeats(self):
        first_path, second_path = self.root / "first.json", self.root / "second.json"
        with_sidecar, folder, members = self.convert("with", self.copies, first_path)
        without, plain_folder, plain = self.convert("without", self.copies)
        _, _, again = self.convert("again", self.copies, second_path)
        self.assertEqual(with_sidecar["bundleId"], without["bundleId"])
        self.assertEqual(members, plain)
        self.assertEqual(members, again)
        self.assertEqual((folder / "display.kcb").read_bytes(), (plain_folder / "display.kcb").read_bytes())
        self.assertEqual(first_path.read_bytes(), second_path.read_bytes())
        self.assertFalse(any(path.suffix == ".json" and path.name != "manifest.json"
                             for path in plain_folder.rglob("*")))  # no sidecar unless asked

    def test_an_analytic_only_model_gets_an_empty_list(self):
        path = self.root / "box.json"
        payload, _, _ = self.convert("box", FIXTURES / "box-mm.step", path)
        self.assertEqual(json.loads(path.read_bytes()), {"bundleId": payload["bundleId"],
                                                         "generation": payload["bundleId"],
                                                         "algorithm": deviation.ALGORITHM, "faces": []})

    def test_a_stale_sidecar_never_survives_a_new_conversion(self):
        path = self.root / "stale.json"
        path.write_text('{"stale": true}')
        self.convert("fresh", FIXTURES / "bspline-face-mm.step", path)
        self.assertNotIn("stale", json.loads(path.read_bytes()))
        self.assertTrue(np.isfinite([entry["deviationMm"] for entry in json.loads(path.read_bytes())["faces"]]).all())


if __name__ == "__main__":
    unittest.main()
