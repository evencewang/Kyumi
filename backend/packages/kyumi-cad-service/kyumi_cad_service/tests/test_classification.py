"""Per-part cap metadata follows validated original topology."""

import json
import tempfile
import unittest
from pathlib import Path


from kyumi_cad_service.convert import convert
from kyumi_cad_service.geometry import classify_geometry
from kyumi_cad_service.measure import MeasurementError, measure
from OCC.Core.BRep import BRep_Builder
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt
from OCC.Core.STEPControl import STEPControl_Writer, STEPControl_AsIs
from OCC.Core.TopoDS import TopoDS_Compound, TopoDS_Shell


class Classification(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def face(self):
        return BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 0, 10, 0, 10).Face()

    def roundtrip(self, shape, name):
        source = self.root / f"{name}.step"
        writer = STEPControl_Writer()
        writer.Transfer(shape, STEPControl_AsIs)
        writer.Write(str(source))
        return convert(source, self.root / f"{name}.json")

    def test_closed_solid_open_shell_and_surface_set(self):
        self.assertEqual(classify_geometry(BRepPrimAPI_MakeBox(10, 10, 10).Shape()), ("closed-solid", True))
        face = self.face()
        self.assertEqual(classify_geometry(face), ("surface-set", False))
        shell = TopoDS_Shell()
        builder = BRep_Builder()
        builder.MakeShell(shell)
        builder.Add(shell, face)
        self.assertEqual(classify_geometry(shell), ("open-shell", False))
        builder.Add(shell, face)
        self.assertEqual(classify_geometry(shell), ("invalid", False))
        empty = TopoDS_Compound()
        builder.MakeCompound(empty)
        self.assertEqual(classify_geometry(empty), ("unknown", False))

    def test_display_and_retained_manifest_match(self):
        for name, shape, expected in [
            ("cube", BRepPrimAPI_MakeBox(10, 10, 10).Shape(), ("closed-solid", True)),
            ("sheet", self.face(), ("surface-set", False)),
        ]:
            payload = self.roundtrip(shape, name)
            manifest = json.loads((self.root / "bundles" / payload["bundleId"] / "manifest.json").read_text())
            for part in payload["shapes"]["parts"]:
                pair = (part["geometryClass"], part["capEligible"])
                self.assertEqual(pair, expected)
                self.assertEqual(pair, (manifest["parts"][part["id"]]["geometryClass"],
                                        manifest["parts"][part["id"]]["capEligible"]))

    def test_source_contract_digest_is_checked_before_reference_resolution(self):
        payload = self.roundtrip(BRepPrimAPI_MakeBox(10, 10, 10).Shape(), "digest")
        bundle = payload["bundleId"]
        part_id = payload["shapes"]["parts"][0]["id"]
        request = {"contractVersion": 1, "bundleId": bundle, "generation": bundle,
                   "operation": "references", "entities": [{"generation": bundle,
                   "partId": part_id, "kind": "face", "index": 0}]}
        retained_root = self.root / "bundles"
        self.assertTrue(measure(retained_root, request)["ok"])
        path = retained_root / bundle / "manifest.json"
        manifest = json.loads(path.read_text())
        manifest["contract"]["sourceDigest"] = "0" * 64
        path.write_text(json.dumps(manifest))
        with self.assertRaises(MeasurementError) as caught:
            measure(retained_root, request)
        self.assertEqual(caught.exception.code, "stale")


if __name__ == "__main__":
    unittest.main()
