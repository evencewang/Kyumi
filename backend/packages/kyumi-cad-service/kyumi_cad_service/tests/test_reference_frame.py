"""Analytic original-reference frames and local minimum-distance witnesses."""

import hashlib
import json
import math
import tempfile
import unittest
from pathlib import Path

import OCC


from kyumi_cad_service.geometry import KINDS, entities, file_digest, identity, read_shape, topology
from kyumi_cad_service.measure import MeasurementError, measure
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeVertex
from OCC.Core.BRepTools import breptools
from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt


class Retained:
    def __init__(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        digest = hashlib.sha256(str(self.root).encode()).hexdigest()
        self.bundle, self.contract = identity(digest, {"fixture": "g-measure"}, OCC.VERSION)
        self.directory = self.root / self.bundle
        self.directory.mkdir()
        self.parts = {}
        self.next_file = 0

    def close(self):
        self.temporary.cleanup()

    def add(self, shape, part_id):
        path = self.directory / f"part-{self.next_file}.brep"
        self.next_file += 1
        breptools.Write(shape, str(path))
        retained = read_shape(path)
        self.parts[part_id] = {
            "file": path.name, "sha256": file_digest(path), "topology": topology(retained),
            "entityMap": {kind: [{"canonicalIndex": i} for i, _ in enumerate(entities(retained, enum))]
                          for kind, enum in KINDS.items()},
        }
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle,
            "contract": self.contract, "parts": self.parts,
        }))
        return retained

    def ref(self, part_id, kind, index=0):
        return {"generation": self.bundle, "partId": part_id, "kind": kind, "index": index}

    def request(self, operation, **scope):
        return {"contractVersion": 1, "bundleId": self.bundle,
                "generation": self.bundle, "operation": operation, **scope}


class ReferenceFrame(unittest.TestCase):
    def setUp(self):
        self.fixture = Retained()
        self.addCleanup(self.fixture.close)

    def frame_refs(self, reverse_face=False, reverse_edge=False, parallel=False):
        origin = BRepBuilderAPI_MakeVertex(gp_Pnt(10, 20, 30)).Vertex()
        face = BRepBuilderAPI_MakeFace(
            gp_Pln(gp_Pnt(10, 20, 30), gp_Dir(0, 0, 1)), 0, 10, 0, 10
        ).Face()
        if reverse_face:
            face.Reverse()
        end = (10, 20, 40) if parallel else (10 + math.sqrt(3) * 5, 25, 30)
        edge = BRepBuilderAPI_MakeEdge(gp_Pnt(10, 20, 30), gp_Pnt(*end)).Edge()
        if reverse_edge:
            edge.Reverse()
        for part_id, shape in [("/origin", origin), ("/face", face), ("/x", edge)]:
            self.fixture.add(shape, part_id)
        return {"origin": self.fixture.ref("/origin", "vertex"),
                "normal": self.fixture.ref("/face", "face"),
                "xDirection": self.fixture.ref("/x", "edge")}

    def assertVector(self, actual, expected):
        for value, target in zip(actual, expected):
            self.assertAlmostEqual(value, target, delta=1e-6)

    def test_translated_rotated_right_handed_frame_and_reversal(self):
        refs = self.frame_refs()
        result = measure(self.fixture.root, self.fixture.request("reference_frame", frameRefs=refs))
        frame = result["frame"]
        self.assertEqual(frame["method"], "original-planar-frame")
        self.assertEqual(frame["frameRefs"], refs)
        self.assertVector(frame["originMm"], [10, 20, 30])
        self.assertVector(frame["xAxis"], [math.sqrt(3) / 2, 0.5, 0])
        self.assertVector(frame["yAxis"], [-0.5, math.sqrt(3) / 2, 0])
        self.assertVector(frame["zAxis"], [0, 0, 1])
        reversed_refs = self.frame_refs(reverse_face=True, reverse_edge=True)
        reversed_frame = measure(self.fixture.root, self.fixture.request(
            "reference_frame", frameRefs=reversed_refs))["frame"]
        self.assertVector(reversed_frame["xAxis"], [-math.sqrt(3) / 2, -0.5, 0])
        self.assertVector(reversed_frame["zAxis"], [0, 0, -1])
        self.assertVector(reversed_frame["yAxis"], [-0.5, math.sqrt(3) / 2, 0])

    def test_parallel_and_malformed_frame_rejected(self):
        refs = self.frame_refs(parallel=True)
        with self.assertRaises(MeasurementError) as caught:
            measure(self.fixture.root, self.fixture.request("reference_frame", frameRefs=refs))
        self.assertEqual(caught.exception.code, "invalid")
        self.fixture.add(BRepBuilderAPI_MakeVertex(gp_Pnt(1, 2, 3)).Vertex(), "/pick")
        with self.assertRaises(MeasurementError) as caught:
            measure(self.fixture.root, self.fixture.request("inspect", frameRefs=refs,
                entities=[self.fixture.ref("/pick", "vertex")]))
        self.assertEqual(caught.exception.code, "invalid")
        for changed in [dict(refs, normal=self.fixture.ref("/x", "edge")),
                        dict(refs, xDirection=dict(refs["xDirection"], index=True)),
                        dict(refs, xDirection=dict(refs["xDirection"], generation="old"))]:
            with self.subTest(changed=changed), self.assertRaises(MeasurementError):
                measure(self.fixture.root, self.fixture.request("reference_frame", frameRefs=changed))
        missing = self.fixture.request("reference_frame", frameRefs=refs)
        del missing["generation"]
        with self.assertRaises(MeasurementError) as caught:
            measure(self.fixture.root, missing)
        self.assertEqual(caught.exception.code, "invalid")

    def test_inspect_v1_local_pair_uses_same_original_witnesses(self):
        refs = self.frame_refs()
        # Coordinates are an independent matrix calculation for X rotated 30 degrees.
        a = (10 + 2 * math.sqrt(3) / 2 - 3 * 0.5,
             20 + 2 * 0.5 + 3 * math.sqrt(3) / 2, 34)
        b = (10 + 5 * math.sqrt(3) / 2 - 7 * 0.5,
             20 + 5 * 0.5 + 7 * math.sqrt(3) / 2, 39)
        self.fixture.add(BRepBuilderAPI_MakeVertex(gp_Pnt(*a)).Vertex(), "/a")
        self.fixture.add(BRepBuilderAPI_MakeVertex(gp_Pnt(*b)).Vertex(), "/b")
        pair = [self.fixture.ref("/a", "vertex"), self.fixture.ref("/b", "vertex")]
        request = self.fixture.request("inspect", entities=pair, frameRefs=refs)
        result = measure(self.fixture.root, request)
        world = next(row for row in result["results"] if row["id"] == "minimum_distance")
        local = next(row for row in result["local"]["results"] if row["id"] == "minimum_distance")
        self.assertEqual(result["local"]["frame"], "reference")
        self.assertEqual(result["frame"]["frameRefs"], refs)
        self.assertVector(world["points"][0], a)
        self.assertVector(world["points"][1], b)
        self.assertVector(local["pointsMm"][0], [2, 3, 4])
        self.assertVector(local["pointsMm"][1], [5, 7, 9])
        self.assertVector(local["deltaMm"], [3, 4, 5])
        self.assertEqual(result["status"], "complete")
        without_frame = measure(self.fixture.root, self.fixture.request("inspect", entities=pair))
        self.assertNotIn("local", without_frame)
        self.assertEqual(without_frame["results"], result["results"])

    def test_single_vertex_has_local_coordinate_rows_and_legacy_world_values(self):
        refs = self.frame_refs()
        # Independent world construction from local (2, 3, 4) in a 30-degree frame.
        vertex_world = (10 + math.sqrt(3) - 1.5,
                        20 + 1 + 3 * math.sqrt(3) / 2, 34)
        self.fixture.add(BRepBuilderAPI_MakeVertex(gp_Pnt(*vertex_world)).Vertex(), "/pick")
        ref = self.fixture.ref("/pick", "vertex")
        result = measure(self.fixture.root, self.fixture.request(
            "inspect", entities=[ref], frameRefs=refs))
        local = result["local"]["results"]
        self.assertEqual([row["id"] for row in local], ["x", "y", "z"])
        for row, expected in zip(local, [2, 3, 4]):
            self.assertEqual(row["unit"], "mm")
            self.assertAlmostEqual(row["value"], expected, delta=1e-6)
            self.assertVector(row["pointsMm"][0], [2, 3, 4])
            self.assertNotIn("deltaMm", row)
        world = {row["id"]: row["value"] for row in result["results"]}
        self.assertVector([world[axis] for axis in "xyz"], vertex_world)
        legacy = measure(self.fixture.root, {"bundleId": self.fixture.bundle,
            "operation": "inspect", "entities": [{"partId": "/pick", "kind": "vertex", "index": 0}]})
        self.assertEqual(result["results"], legacy["results"])


if __name__ == "__main__":
    unittest.main()
