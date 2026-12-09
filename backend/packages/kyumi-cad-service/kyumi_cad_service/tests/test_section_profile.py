"""G5: section profiles (`section_profile_v1`) and cut surface ("cap") references."""

import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import OCC

PARENT = Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages
LAB_DATA = Path(os.environ.get("CAD_LAB_DATA_DIR", PARENT / "data"))  # the lab checkout's data/, when present

from kyumi_cad_service import section_profile as sp  # noqa: E402
from kyumi_cad_service.geometry import KINDS, classify_geometry, entities, file_digest, identity, read_shape, topology  # noqa: E402
from kyumi_cad_service.measure import MeasurementError, measure  # noqa: E402
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common  # noqa: E402
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeVertex  # noqa: E402
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape  # noqa: E402
from OCC.Core.BRepGProp import brepgprop  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # noqa: E402
from OCC.Core.BRepTools import breptools  # noqa: E402
from OCC.Core.GProp import GProp_GProps  # noqa: E402
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_VERTEX  # noqa: E402
from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt  # noqa: E402
from kyumi_cad_service.tests.test_part_geometry import cube, hollow_cylinder, placed  # noqa: E402

EXACT = 1e-6  # the card's wall-thickness and fixture tolerance (mm, mm2)


def plane(normal, offset, trims=()):
    return {"normal": list(normal), "offsetMm": offset, "trims": [{"normal": list(n), "offsetMm": d} for n, d in trims]}


def planes_cut(*items):
    return {"source": "planes", "planes": list(items)}


def edges_of(face):
    return [edge for loop in face["loops"] for edge in loop["edges"]]


class BundleCase(unittest.TestCase):
    """A hand-made retained bundle, as the properties tests build one (no STEP conversion)."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "bundles"
        self.root.mkdir()
        digest = hashlib.sha256(str(self.root).encode()).hexdigest()
        self.bundle, self.contract = identity(digest, {"linearDeflection": 0.01, "angularDeflection": 0.12}, OCC.VERSION)
        self.directory = self.root / self.bundle
        self.directory.mkdir()
        self.parts = {}

    def add(self, part_id, shape, eligible=None):
        filename = f"part-{len(self.parts)}.brep"
        path = self.directory / filename
        breptools.Write(shape, str(path))
        retained = read_shape(path)
        geometry_class, cap = classify_geometry(retained)
        self.parts[part_id] = {
            "file": filename, "sha256": file_digest(path), "topology": topology(retained),
            "geometryClass": geometry_class, "capEligible": cap if eligible is None else eligible,
            "entityMap": {kind: [{"canonicalIndex": i} for i, _ in enumerate(entities(retained, enum))]
                          for kind, enum in KINDS.items()},
        }
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle, "contract": self.contract, "parts": self.parts}))
        return retained

    def base(self, operation):
        return {"contractVersion": 1, "bundleId": self.bundle, "generation": self.bundle, "operation": operation}

    def profile(self, cut, part_ids):
        return measure(self.root, {**self.base("section_profile_v1"), "cut": cut, "partIds": list(part_ids)})

    def inspect(self, *refs):
        return measure(self.root, {**self.base("inspect"), "entities": list(refs)})

    def cap(self, part_id, kind, index, signature, anchor=None):
        """A cap reference with its anchor as section_profile_v1 returns it (computed here unless given)."""
        if anchor is None:
            anchor = self.anchor(part_id, kind, index, signature)
        return {"generation": self.bundle, "partId": part_id, "kind": kind, "index": index, "cutSignature": signature,
                sp.ANCHOR_KEYS[kind]: anchor}

    def anchor(self, part_id, kind, index, signature):
        try:
            canonical = sp.cut_from_signature(signature)
            part = self.parts[part_id]
        except (MeasurementError, KeyError):
            return [0.0, 0.0, 0.0]
        rows, _, _, _ = sp.section_part(read_shape(self.directory / part["file"]), canonical, sp.manifest_bounds(part), None)
        found = sp._anchors(rows)[{"cap-face": "face", "cap-edge": "edge", "cap-vertex": "vertex"}[kind]]
        return found.get(index, [0.0, 0.0, 0.0]) if type(index) is int else [0.0, 0.0, 0.0]

    def cap_entity(self, part_id, kind, index, signature):
        return {"kind": kind, "index": index, "cutSignature": signature,
                sp.ANCHOR_KEYS[kind]: self.anchor(part_id, kind, index, signature)}

    def real(self, part_id, kind, index):
        return {"generation": self.bundle, "partId": part_id, "kind": kind, "index": index}

    def refused(self, request, code):
        with self.assertRaises(MeasurementError) as caught:
            measure(self.root, request)
        self.assertEqual(caught.exception.code, code, str(caught.exception))
        return caught.exception

    def result(self, answer, identifier):
        return next(row["value"] for row in answer["results"] if row["id"] == identifier)


class Signature(unittest.TestCase):
    def test_same_cut_same_signature(self):
        a = planes_cut(plane([1, 0, 0], 5, [([0, 0, 1], 3), ([0, 1, 0], 2)]), plane([0, 0, 2], 6, [([1, 0, 0], 5)]))
        b = planes_cut(plane([0, 0, 1], 3, [([1, 0, 0], 5.0000000000001)]), plane([1, 0, 0], 5, [([0, 1, 0], 2), ([0, 0, 1], 3), ([0, 0, 1], 3)]))
        self.assertEqual(sp.cut_signature(a), sp.cut_signature(b))
        canonical = sp.canonical_cut(a)
        self.assertEqual(canonical["planes"][0]["normal"], [0.0, 0.0, 1.0])  # [0,0,2] is normalised, its offset too
        self.assertEqual(canonical["planes"][0]["offsetMm"], 3.0)

    def test_near_unit_normals_are_normalised(self):
        self.assertEqual(sp.cut_signature(planes_cut(plane([1 + 1e-11, 0, 0], 5))), sp.cut_signature(planes_cut(plane([1, 0, 0], 5))))
        self.assertEqual(sp.cut_signature(planes_cut(plane([0.6 * (1 + 3e-11), 0.8 * (1 + 3e-11), 0], 5))), sp.cut_signature(planes_cut(plane([0.6, 0.8, 0], 5))))
        import random
        generator = random.Random(5)
        for _ in range(2000):
            normal = [generator.uniform(-1, 1) for _ in range(3)]
            signature = sp.cut_signature(planes_cut(plane(normal, generator.uniform(-1e5, 1e5))))
            self.assertEqual(sp.signature_text(sp.cut_from_signature(signature)), signature)

    def test_same_plane_with_other_trims_is_a_duplicate(self):
        with self.assertRaises(MeasurementError) as caught:
            sp.canonical_cut(planes_cut(plane([1, 0, 0], 5), plane([1, 0, 0], 5, [([0, 0, 1], 3)])))
        self.assertEqual(caught.exception.code, "invalid")

    def test_signature_is_a_fixed_point(self):
        normal = [0.3, -0.4, math.sqrt(1 - 0.25)]
        signature = sp.cut_signature({"source": "face", "planes": [plane(normal, 12.3456789123)]})
        self.assertEqual(sp.signature_text(sp.cut_from_signature(signature)), signature)
        self.assertNotIn("-0.0", sp.cut_signature(planes_cut(plane([-0.0, 0, -1], -0.0))))

    def test_unreproducible_signatures_are_stale(self):
        good = sp.cut_signature(planes_cut(plane([1, 0, 0], 5)))
        for signature in [good.replace(",", ", "), good.replace("5.0", "5.00000000001"), "not json", "{}", 5,
                          good.replace('"version":1', '"version":2'), good.replace("1.0", "2.0")]:
            with self.subTest(signature=signature), self.assertRaises(MeasurementError) as caught:
                sp.cut_from_signature(signature)
            self.assertEqual(caught.exception.code, "stale")

    def test_bad_cuts_are_invalid(self):
        bad = [None, {}, {"source": "planes"}, {"source": "sideways", "planes": [plane([1, 0, 0], 0)]},
               planes_cut(), planes_cut(*[plane([1, 0, 0], i) for i in range(4)]),
               planes_cut(plane([0, 0, 0], 1)), planes_cut(plane([1e-12, 0, 0], 1)),
               planes_cut(plane([float("nan"), 0, 1], 1)), planes_cut(plane([0, 0, 1], float("inf"))),
               planes_cut(plane([0, 0, 1], 1e400)), planes_cut(plane([0, 0, True], 1)), planes_cut(plane([0, 1], 1)),
               {"source": "face", "planes": [plane([1, 0, 0], 0), plane([0, 1, 0], 0)]},
               {"source": "face", "planes": [plane([1, 0, 0], 0, [([0, 1, 0], 0)])]},
               planes_cut(plane([1, 0, 0], 0, [([0, 1, 0], 0)] * 2 + [([0, 0, 1], 0), ([0, 1, 1], 0)])),
               planes_cut(plane([1, 0, 0], 0), plane([2, 0, 0], 0)),
               planes_cut({"normal": [1, 0, 0], "offsetMm": 1, "extra": 1})]
        for cut in bad:
            with self.subTest(cut=cut), self.assertRaises(MeasurementError) as caught:
                sp.canonical_cut(cut)
            self.assertEqual(caught.exception.code, "invalid")


class HollowCylinder(BundleCase):
    """r 20 / 12, height 70, axis Z: the ring cap and the wall thickness."""

    def setUp(self):
        super().setUp()
        self.add("/tube", hollow_cylinder())

    def test_cut_across_the_axis_is_a_ring(self):
        answer = self.profile(planes_cut(plane([0, 0, 1], 35)), ["/tube"])
        self.assertEqual(answer["status"], "complete")
        self.assertEqual(answer["operation"], "section_profile_v1")
        (part,) = answer["parts"]
        (face,) = part["faces"]
        self.assertAlmostEqual(face["areaMm2"], math.pi * (20 ** 2 - 12 ** 2), delta=EXACT)
        self.assertEqual(face["normal"], [0.0, 0.0, 1.0])
        self.assertEqual([loop["outer"] for loop in face["loops"]], [True, False])
        outer, hole = (loop["edges"][0] for loop in face["loops"])
        self.assertEqual((outer["geometryType"], hole["geometryType"]), ("circle", "circle"))
        self.assertAlmostEqual(outer["radiusMm"], 20, delta=EXACT)
        self.assertAlmostEqual(hole["radiusMm"], 12, delta=EXACT)
        for edge in (outer, hole):
            self.assertLess(math.dist(edge["centreMm"], [0, 0, 35]), EXACT)
            self.assertTrue(edge["closed"])
            self.assertEqual(edge["startMm"], edge["endMm"])
        signature = answer["cutSignature"]
        pair = self.inspect(self.cap("/tube", "cap-edge", outer["index"], signature),
                            self.cap("/tube", "cap-edge", hole["index"], signature))
        self.assertAlmostEqual(self.result(pair, "minimum_distance"), 8, delta=EXACT)  # the wall thickness
        self.assertAlmostEqual(self.result(pair, "centre_distance"), 0, delta=EXACT)
        self.assertEqual(pair["entities"][0]["cap"], {"partId": "/tube", "kind": "cap-edge", "index": outer["index"]})
        for edge, radius in ((outer, 20), (hole, 12)):
            one = self.inspect(self.cap("/tube", "cap-edge", edge["index"], signature))
            self.assertAlmostEqual(self.result(one, "radius"), radius, delta=EXACT)
        area = self.inspect(self.cap("/tube", "cap-face", 0, signature))
        self.assertAlmostEqual(self.result(area, "area"), face["areaMm2"], delta=EXACT)

    def test_cut_through_the_axis_gives_two_walls(self):
        answer = self.profile(planes_cut(plane([1, 0, 0], 0)), ["/tube"])
        faces = answer["parts"][0]["faces"]
        self.assertEqual(len(faces), 2)
        for face in faces:
            self.assertAlmostEqual(face["areaMm2"], 8 * 70, delta=EXACT)
            self.assertEqual({edge["geometryType"] for edge in edges_of(face)}, {"line"})
            self.assertEqual(len(face["vertices"]), 4)
        self.assertLess(faces[0]["centroidMm"][1], faces[1]["centroidMm"][1])  # sorted by centroid
        # Wall thickness between the two long edges of one wall, and cap vertex to cap vertex.
        long_edges = [edge for edge in edges_of(faces[0]) if abs(edge["lengthMm"] - 70) < EXACT]
        signature = answer["cutSignature"]
        pair = self.inspect(*(self.cap("/tube", "cap-edge", edge["index"], signature) for edge in long_edges))
        self.assertAlmostEqual(self.result(pair, "minimum_distance"), 8, delta=EXACT)
        low, high = faces[1]["vertices"][0], faces[1]["vertices"][-1]
        pair = self.inspect(self.cap("/tube", "cap-vertex", low["index"], signature),
                            self.cap("/tube", "cap-vertex", high["index"], signature))
        self.assertAlmostEqual(self.result(pair, "vertex_distance"), math.dist(low["pointMm"], high["pointMm"]), delta=EXACT)

    def test_indices_are_deterministic(self):
        cut = planes_cut(plane([1, 0, 0], 0), plane([0, 0, 1], 35, [([1, 0, 0], 0)]))
        first = self.profile(cut, ["/tube"])
        for entry in (self.root.parent / "section-cache").rglob("*.json"):
            entry.unlink()
        second = self.profile(cut, ["/tube"])
        self.assertEqual(first["cache"]["status"], "computed")
        self.assertEqual(second["cache"]["status"], "computed")
        self.assertEqual(json.dumps(first["parts"]), json.dumps(second["parts"]))
        third = self.profile(cut, ["/tube"])
        self.assertEqual(third["cache"]["status"], "hit")
        self.assertEqual(json.dumps(first["parts"]), json.dumps(third["parts"]))

    def test_worker_process_answers_identically(self):
        """The HTTP worker runs measure.py in a fresh process: the same request gives the same bytes."""
        request = {**self.base("section_profile_v1"), "partIds": ["/tube"],
                   "cut": planes_cut(plane([0, 0, 1], 35), plane([0, 1, 0], 3, [([0, 0, 1], 35)]))}
        in_process = measure(self.root, request)  # computes and caches
        again = measure(self.root, request)  # a hit, as the worker will be
        worker = subprocess.run([sys.executable, "-m", "kyumi_cad_service.measure", str(self.root)], cwd=PARENT,
                                input=json.dumps(request), capture_output=True, text=True, timeout=60)
        self.assertEqual(worker.returncode, 0, worker.stderr)
        self.assertEqual(json.dumps(again, allow_nan=False), worker.stdout.strip())
        self.assertEqual(in_process["parts"], json.loads(worker.stdout)["parts"])

    def test_point_on_a_cap_resolves_onto_the_section(self):
        answer = self.profile(planes_cut(plane([0, 0, 1], 35)), ["/tube"])
        signature = answer["cutSignature"]
        point = {"generation": self.bundle, "partId": "/tube", "kind": "point", "snap": "on-face",
                 "entity": self.cap_entity("/tube", "cap-face", 0, signature), "point": [16, 0.01, 35.02]}
        result = self.inspect(point)
        resolution = result["entities"][0]["resolution"]
        self.assertLess(math.dist(resolution["pointMm"], [16, 0.01, 35]), 1e-9)
        self.assertEqual(resolution["entity"], {"partId": "/tube", "kind": "cap-face", "index": 0})
        centre = {**point, "snap": "centre", "entity": self.cap_entity("/tube", "cap-edge", 0, signature),
                  "point": [0, 0, 35]}
        self.assertLess(math.dist(self.inspect(centre)["entities"][0]["resolution"]["pointMm"], [0, 0, 35]), EXACT)
        far = {**point, "point": [16, 0, 36]}
        error = self.refused({**self.base("inspect"), "entities": [far]}, "invalid")
        self.assertEqual(error.reason, "beyond-tolerance")
        self.assertEqual(error.entity, {"partId": "/tube", "kind": "cap-face", "index": 0})

    def test_stale_and_refused_cap_references(self):
        signature = self.profile(planes_cut(plane([0, 0, 1], 35)), ["/tube"])["cutSignature"]
        inspect = self.base("inspect")
        # The anchor proves the index still names the same entity (review finding 2).
        good = self.cap("/tube", "cap-edge", 0, signature)
        self.assertEqual(self.inspect(good)["results"][0]["id"], "length")
        moved = {**good, "midpointMm": [good["midpointMm"][0] + 2e-6, *good["midpointMm"][1:]]}
        self.refused({**inspect, "entities": [moved]}, "stale")
        self.refused({**inspect, "entities": [self.cap("/tube", "cap-edge", 1, signature, good["midpointMm"])]}, "stale")
        nudged = {**good, "midpointMm": [good["midpointMm"][0] + 5e-7, *good["midpointMm"][1:]]}
        self.assertEqual(self.inspect(nudged)["results"][0]["id"], "length")
        missing = {key: value for key, value in good.items() if key != "midpointMm"}
        self.refused({**inspect, "entities": [missing]}, "invalid")
        self.refused({**inspect, "entities": [{**missing, "centroidMm": good["midpointMm"]}]}, "invalid")
        self.refused({**inspect, "entities": [{**good, "midpointMm": [0, 0, float("nan")]}]}, "invalid")
        self.refused({**inspect, "entities": [{**good, "midpointMm": [0, 0]}]}, "invalid")
        self.refused({**inspect, "entities": [self.cap("/tube", "cap-edge", 2, signature)]}, "stale")
        # A changed signature text that is not canonical cannot be reproduced; a valid one names another cut.
        self.refused({**inspect, "entities": [self.cap("/tube", "cap-face", 0, signature.replace("35.0", "35.50"))]}, "stale")
        self.refused({**inspect, "entities": [self.cap("/tube", "cap-face", 0, signature.replace("}", " }"))]}, "stale")
        other = self.inspect(self.cap("/tube", "cap-face", 0, signature.replace("35.0", "35.5")))
        self.assertAlmostEqual(other["entities"][0]["anchor"][2], 35.5, delta=EXACT)
        self.refused({**inspect, "entities": [self.cap("/tube", "cap-face", 0, sp.cut_signature(planes_cut(plane([0, 0, 1], 99))))]}, "stale")
        self.refused({**inspect, "entities": [{**self.cap("/tube", "cap-face", 0, signature), "generation": "0" * 64}]}, "stale")
        self.refused({**inspect, "entities": [self.cap("/nope", "cap-face", 0, signature)]}, "invalid")
        self.refused({**inspect, "entities": [{**self.cap("/tube", "cap-face", 0, signature), "extra": 1}]}, "invalid")
        self.refused({**inspect, "entities": [self.cap("/tube", "cap-face", -1, signature)]}, "invalid")
        self.refused({**inspect, "entities": [self.cap("/tube", "cap-face", True, signature)]}, "invalid")
        cap = self.cap("/tube", "cap-face", 0, signature)
        self.refused({**self.base("references"), "entities": [cap]}, "unsupported")
        self.refused({**self.base("aggregate_area"), "entities": [cap]}, "unsupported")
        self.refused({**self.base("reference_frame"), "frameRefs": {
            "origin": self.real("/tube", "vertex", 0), "normal": cap, "xDirection": self.real("/tube", "edge", 0)}}, "unsupported")
        point = {"generation": self.bundle, "partId": "/tube", "kind": "point", "snap": "on-face",
                 "entity": self.cap_entity("/tube", "cap-face", 0, signature), "point": [16, 0, 35]}
        self.refused({**self.base("angle"), "entities": [point, cap]}, "unsupported")
        self.refused({**self.base("inspect"), "entities": [{**point, "snap": "on-edge"}]}, "invalid")
        # Legacy unversioned operations know no cap kinds.
        self.refused({"bundleId": self.bundle, "operation": "min_distance", "entities": [cap, cap]}, "invalid")


class Box(BundleCase):
    """A 10 mm cube cut by two planes, From face, tangent planes and the part list rules."""

    def setUp(self):
        super().setUp()
        self.add("/cube", cube())
        self.sheet = self.add("/sheet", BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 5), gp_Dir(0, 0, 1)), 0, 10, 0, 10).Face())
        from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Fuse
        self.add("/rib", BRepAlgoAPI_Fuse(cube(60, 40, 5), placed(cube(4, 40, 30), 0, (28, 0, 0))).Shape())

    def faces(self, cut):
        return self.profile(cut, ["/cube"])["parts"][0]["faces"]

    def test_two_planes_trim_each_other(self):
        x, z = ([1, 0, 0], 4), ([0, 0, 1], 7)
        independent = self.faces(planes_cut(plane(*x, [z]), plane(*z, [x])))
        # Canonical order: the Z plane ([0,0,1]) sorts before the X plane.
        self.assertEqual([face["planeIndex"] for face in independent], [0, 1])
        top, side = independent
        self.assertAlmostEqual(top["areaMm2"], 4 * 10, delta=EXACT)   # z = 7 where x <= 4
        self.assertAlmostEqual(side["areaMm2"], 7 * 10, delta=EXACT)  # x = 4 where z <= 7
        self.assertLessEqual(max(v["pointMm"][0] for v in top["vertices"]), 4 + EXACT)
        # Overlap region: each cap lies where the other plane removes material (its half-space reversed).
        overlap = self.faces(planes_cut(plane(*x, [([0, 0, -1], -7)]), plane(*z, [([-1, 0, 0], -4)])))
        self.assertEqual([face["planeIndex"] for face in overlap], [0, 1])
        self.assertAlmostEqual(overlap[0]["areaMm2"], 6 * 10, delta=EXACT)
        self.assertAlmostEqual(overlap[1]["areaMm2"], 3 * 10, delta=EXACT)
        self.assertGreaterEqual(min(v["pointMm"][0] for v in overlap[0]["vertices"]), 4 - EXACT)

    def test_three_planes_and_a_flip(self):
        cut = planes_cut(plane([-1, 0, 0], -4, [([0, 1, 0], 5), ([0, 0, 1], 7)]),
                         plane([0, 1, 0], 5, [([-1, 0, 0], -4), ([0, 0, 1], 7)]),
                         plane([0, 0, 1], 7, [([-1, 0, 0], -4), ([0, 1, 0], 5)]))
        areas = sorted(round(face["areaMm2"], 6) for face in self.faces(cut))
        self.assertEqual(areas, [30.0, 35.0, 42.0])  # z=7: 6x5, x=4 (flipped, keeps x>=4): 5x7, y=5: 6x7

    def test_from_face_with_offset_and_flip(self):
        # The top face z = 10, normal +Z, offset -3: the plane z = 7, keeping below; flipped, keeping above.
        kept_below = self.profile({"source": "face", "planes": [plane([0, 0, 1], 10 - 3)]}, ["/cube"])
        kept_above = self.profile({"source": "face", "planes": [plane([0, 0, -1], -(10 - 3))]}, ["/cube"])
        for answer, normal in ((kept_below, [0.0, 0.0, 1.0]), (kept_above, [0.0, 0.0, -1.0])):
            (face,) = answer["parts"][0]["faces"]
            self.assertAlmostEqual(face["areaMm2"], 100, delta=EXACT)
            self.assertEqual(face["normal"], normal)
            self.assertAlmostEqual(face["centroidMm"][2], 7, delta=EXACT)
        self.assertNotEqual(kept_below["cutSignature"], kept_above["cutSignature"])
        self.assertIn('"source":"face"', kept_below["cutSignature"])

    def test_cap_face_to_real_face_and_angles(self):
        answer = self.profile(planes_cut(plane([1, 0, 0], 4)), ["/cube"])
        signature = answer["cutSignature"]
        faces = entities(read_shape(self.directory / "part-0.brep"), TopAbs_FACE)
        x_high = next(i for i, f in enumerate(faces) if self._centre(f)[0] > 9.9)  # the x = 10 face
        pair = self.inspect(self.cap("/cube", "cap-face", 0, signature), self.real("/cube", "face", x_high))
        self.assertAlmostEqual(self.result(pair, "minimum_distance"), 6, delta=EXACT)
        self.assertAlmostEqual(self.result(pair, "angle"), 0, delta=1e-6)
        # A cap vertex to a real vertex: (4, 0, 0) to (10, 0, 0).
        vertex_rows = answer["parts"][0]["faces"][0]["vertices"]
        corner = next(v for v in vertex_rows if math.dist(v["pointMm"], [4, 0, 0]) < EXACT)
        shape_vertices = entities(read_shape(self.directory / "part-0.brep"), TopAbs_VERTEX)
        from OCC.Core.BRep import BRep_Tool
        from OCC.Core.TopoDS import topods
        real = next(i for i, v in enumerate(shape_vertices)
                    if BRep_Tool.Pnt(topods.Vertex(v)).Distance(gp_Pnt(10, 0, 0)) < EXACT)
        pair = self.inspect(self.cap("/cube", "cap-vertex", corner["index"], signature), self.real("/cube", "vertex", real))
        self.assertAlmostEqual(self.result(pair, "vertex_distance"), 6, delta=EXACT)
        # The angle between a cap edge (along Y or Z) and a real edge along X is 90 degrees.
        edges = entities(read_shape(self.directory / "part-0.brep"), TopAbs_EDGE)
        from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
        along_x = next(i for i, e in enumerate(edges) if abs(BRepAdaptor_Curve(topods.Edge(e)).Line().Direction().X()) > 0.99)
        cap_edge = edges_of(answer["parts"][0]["faces"][0])[0]
        angle = measure(self.root, {**self.base("angle"), "entities": [self.cap("/cube", "cap-edge", cap_edge["index"], signature),
                                                                        self.real("/cube", "edge", along_x)]})
        self.assertAlmostEqual(angle["value"], 90, delta=1e-6)
        self.assertEqual(angle["method"], "acute-analytic")

    def _centre(self, face):
        props = GProp_GProps()
        brepgprop.SurfaceProperties(face, props)
        point = props.CentreOfMass()
        return [point.X(), point.Y(), point.Z()]

    def test_no_cap_answers(self):
        miss = self.profile(planes_cut(plane([0, 0, 1], 50)), ["/cube", "/sheet"])
        self.assertEqual(miss["status"], "partial")
        self.assertEqual({row["partId"]: row["reason"] for row in miss["parts"]},
                         {"/cube": "plane-misses-part", "/sheet": "not-cap-eligible"})
        trimmed = self.profile(planes_cut(plane([0, 0, 1], 5, [([1, 0, 0], -3)])), ["/cube"])
        self.assertEqual(trimmed["parts"][0], {"partId": "/cube", "available": False, "reason": "trimmed-away"})
        # The box allows a cap but the part has no material there (an L-shaped rib): the kernel decides.
        clipped = self.profile(planes_cut(plane([0, 0, 1], 20, [([1, 0, 0], 20)])), ["/rib"])
        self.assertEqual(clipped["parts"][0], {"partId": "/rib", "available": False, "reason": "no-material-on-plane"})
        self.assertAlmostEqual(self.profile(planes_cut(plane([0, 0, 1], 20)), ["/rib"])["parts"][0]["faces"][0]["areaMm2"],
                               4 * 40, delta=EXACT)

    def test_tangent_and_vertex_planes_answer_cleanly(self):
        cuts = [plane([0, 0, 1], 10), plane([0, 0, 1], 0), plane([0, 0, -1], 0), plane([1, 0, 0], 10),
                plane([1, 1, 1], 0), plane([-1, -1, -1], 0), plane([1, 1, 1], 30),
                plane([1, 1, 0], 20), plane([1, 1, 0], 0), plane([0, 0, 1], 10 + 1e-7), plane([0, 0, 1], 10 + 1e-3)]
        for cut in cuts:
            with self.subTest(cut=cut):
                answer = self.profile(planes_cut(cut), ["/cube"])
                row = answer["parts"][0]
                if row["available"]:
                    for face in row["faces"]:
                        self.assertGreater(face["areaMm2"], 0)
                else:
                    self.assertIn(row["reason"], sp.NO_CAP_REASONS)
        # A plane that only touches a vertex or an edge cuts no material.
        for touching in (plane([1, 1, 1], 30), plane([1, 1, 0], 20)):
            self.assertEqual(self.profile(planes_cut(touching), ["/cube"])["parts"][0]["reason"], "no-material-on-plane")

    def test_no_phantom_caps_where_no_material_is_cut(self):
        """Coordinator ruling (review finding 1): a cap exists only where material is actually cut."""
        no_cap = {"partId": "/cube", "available": False, "reason": "no-material-on-plane"}
        # The cube fully removed (the plane on its bottom face keeps z <= 0) and fully kept (on its top, keeps z <= 10).
        self.assertEqual(self.profile(planes_cut(plane([0, 0, 1], 0)), ["/cube"])["parts"][0], no_cap)
        self.assertEqual(self.profile(planes_cut(plane([0, 0, 1], 10)), ["/cube"])["parts"][0], no_cap)
        self.assertEqual(self.profile(planes_cut(plane([0, 0, -1], 0)), ["/cube"])["parts"][0], no_cap)
        # From face at offset 0: the plane lies on the picked face itself.
        self.assertEqual(self.profile({"source": "face", "planes": [plane([0, 0, 1], 10)]}, ["/cube"])["parts"][0], no_cap)
        self.assertEqual(self.profile({"source": "face", "planes": [plane([1, 0, 0], 10)]}, ["/cube"])["parts"][0], no_cap)
        # The rib's base top face (z = 5) is not cut; only the fin standing on it is (4 x 40).
        (face,) = self.profile(planes_cut(plane([0, 0, 1], 5)), ["/rib"])["parts"][0]["faces"]
        self.assertAlmostEqual(face["areaMm2"], 4 * 40, delta=EXACT)
        self.assertGreaterEqual(min(v["pointMm"][0] for v in face["vertices"]), 28 - EXACT)

    def test_flush_mating_faces_have_no_cap(self):
        self.add("/mate", placed(cube(), 0, (10, 0, 0)))  # touches /cube on x = 10
        answer = self.profile(planes_cut(plane([1, 0, 0], 10)), ["/cube", "/mate"])
        self.assertEqual([row["reason"] for row in answer["parts"]], ["no-material-on-plane", "no-material-on-plane"])
        inside = self.profile(planes_cut(plane([1, 0, 0], 12)), ["/cube", "/mate"])["parts"]
        self.assertEqual([row["available"] for row in inside], [False, True])

    def test_part_list_rules(self):
        cut = planes_cut(plane([0, 0, 1], 5))
        request = {**self.base("section_profile_v1"), "cut": cut}
        self.assertEqual(len(measure(self.root, {**request, "partIds": ["/cube"] * 64})["parts"]), 1)
        self.refused({**request, "partIds": ["/cube"] * 65}, "invalid")
        self.refused({**request, "partIds": []}, "invalid")
        self.refused({**request, "partIds": "/cube"}, "invalid")
        self.refused({**request, "partIds": ["/cube", 3]}, "invalid")
        self.refused({**request, "partIds": ["/unknown"]}, "invalid")
        self.refused({**request, "partIds": ["/cube"], "cut": planes_cut(plane([0, 0, 1], float("nan")))}, "invalid")
        self.refused({**request, "partIds": ["/cube"], "cut": planes_cut(plane([0, 0, 0], 1))}, "invalid")
        self.refused({**request, "partIds": ["/cube"], "generation": "f" * 64}, "stale")
        self.refused({**request, "partIds": ["/cube"], "contractVersion": 2}, "invalid")
        self.refused({**request, "partIds": ["/cube"], "bundleId": "e" * 64, "generation": "e" * 64}, "stale")

    def test_cache_is_integrity_gated_and_bounded(self):
        cut = planes_cut(plane([0, 0, 1], 5))
        self.assertEqual(self.profile(cut, ["/cube"])["cache"]["status"], "computed")
        self.assertEqual(self.profile(cut, ["/cube"])["cache"]["status"], "hit")
        (entry,) = [path for path in (self.root.parent / "section-cache" / self.bundle).glob("*.json") if path.name != sp.INDEX_NAME]
        stored = json.loads(entry.read_text())
        stored["payload"]["faces"][0]["areaMm2"] = 1
        entry.write_text(json.dumps(stored))
        answer = self.profile(cut, ["/cube"])
        self.assertEqual(answer["cache"]["status"], "computed")
        self.assertAlmostEqual(answer["parts"][0]["faces"][0]["areaMm2"], 100, delta=EXACT)
        # Changed retained bytes are stale, even though a cached answer exists.
        path = self.directory / "part-0.brep"
        path.write_text(path.read_text() + "\n")
        self.refused({**self.base("section_profile_v1"), "cut": cut, "partIds": ["/cube"]}, "stale")
        # The cache keeps at most its entry limit, dropping the least recently used.
        folder = self.root.parent / "section-cache" / "bounded"
        folder.mkdir(parents=True)
        for index in range(6):
            (folder / f"{index}.json").write_text("{}")
        sp.cache_evict(self.root, max_entries=4)
        results = [path for path in (self.root.parent / "section-cache").glob("*/*.json") if path.name != sp.INDEX_NAME]
        self.assertLessEqual(len(results), 4)

    def test_cache_root_parameter_places_the_section_cache_under_it(self):
        """L35: the index, the entries and the eviction all live under the root the caller gives."""
        cut = planes_cut(plane([0, 0, 1], 5))
        request = {**self.base("section_profile_v1"), "cut": cut, "partIds": ["/cube"]}
        with tempfile.TemporaryDirectory() as folder:
            cache_root = Path(folder) / "org"
            shapes = {}
            first = measure(self.root, request, cache_root=cache_root, shapes=shapes)
            self.assertEqual(first["cache"]["status"], "computed")
            self.assertEqual(list(shapes), [(self.bundle, "/cube", self.parts["/cube"]["sha256"])])  # L36
            self.assertEqual(measure(self.root, request, cache_root=cache_root, shapes=shapes)["cache"]["status"], "hit")
            names = {path.name for path in (cache_root / "section-cache" / self.bundle).glob("*.json")}
            self.assertIn(sp.INDEX_NAME, names)
            self.assertEqual(len(names), 2)
            self.assertFalse((self.root.parent / "section-cache").exists())
            self.assertAlmostEqual(first["parts"][0]["faces"][0]["areaMm2"], 100, delta=EXACT)
            bounded = cache_root / "section-cache" / "bounded"
            bounded.mkdir(parents=True)
            for index in range(6):
                (bounded / f"{index}.json").write_text("{}")
            sp.cache_evict(self.root, max_entries=4, cache_root=cache_root)
            results = [path for path in (cache_root / "section-cache").glob("*/*.json") if path.name != sp.INDEX_NAME]
            self.assertLessEqual(len(results), 4)
        self.assertEqual(self.profile(cut, ["/cube"])["cache"]["status"], "computed")
        self.assertTrue((self.root.parent / "section-cache" / self.bundle).is_dir())

    def test_part_index_follows_the_manifest(self):
        cut = planes_cut(plane([0, 0, 1], 5))
        self.assertTrue(self.profile(cut, ["/cube"])["parts"][0]["available"])
        index = self.root.parent / "section-cache" / self.bundle / sp.INDEX_NAME
        self.assertTrue(index.exists())
        self.assertEqual(self.profile(cut, ["/cube"])["cache"]["status"], "hit")
        # Any change to the manifest bytes is read again: the part is no longer cap-eligible.
        self.parts["/cube"]["capEligible"] = False
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle, "contract": self.contract, "parts": self.parts}))
        self.assertEqual(self.profile(cut, ["/cube"])["parts"][0]["reason"], "not-cap-eligible")
        # A manifest whose contract no longer hashes to the bundle id is stale, index or not.
        self.contract["units"] = "inch"
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle, "contract": self.contract, "parts": self.parts}))
        self.refused({**self.base("section_profile_v1"), "cut": cut, "partIds": ["/cube"]}, "stale")

    def test_older_manifests_answer_cleanly(self):
        """Pre-G1 records have no capEligible (unknown means no cap); records without bounds measure the shape."""
        del self.parts["/cube"]["capEligible"]
        (self.directory / "manifest.json").write_text(json.dumps({
            "bundleId": self.bundle, "generation": self.bundle, "contract": self.contract, "parts": self.parts}))
        answer = self.profile(planes_cut(plane([0, 0, 1], 2)), ["/cube", "/rib"])
        rows = {row["partId"]: row for row in answer["parts"]}
        self.assertEqual(rows["/cube"], {"partId": "/cube", "available": False, "reason": "not-cap-eligible"})
        self.assertAlmostEqual(rows["/rib"]["faces"][0]["areaMm2"], 60 * 40, delta=EXACT)
        self.assertIsNone(sp.manifest_bounds({"topology": {"face": [], "edge": [], "vertex": []}}))
        faces, _, _, _ = sp.section_part(read_shape(self.directory / "part-2.brep"),
                                      sp.canonical_cut(planes_cut(plane([0, 0, 1], 2))), None, 0.05)
        self.assertEqual(json.dumps(faces), json.dumps(rows["/rib"]["faces"]))

    def test_capability_is_advertised(self):
        source = Path(sp.__file__).with_name("app.py").read_text()
        self.assertIn('"section_profile_v1"', source)


class Occurrences(BundleCase):
    """Two overlapping occurrences of one definition: each has its own cap."""

    def test_each_occurrence_has_its_own_cap(self):
        self.add("/left", cube())
        self.add("/right", placed(cube(), 0, (5, 0, 0)))
        answer = self.profile(planes_cut(plane([0, 0, 1], 5)), ["/right", "/left"])
        self.assertEqual([row["partId"] for row in answer["parts"]], ["/left", "/right"])
        left, right = (row["faces"][0] for row in answer["parts"])
        self.assertAlmostEqual(left["centroidMm"][0], 5, delta=EXACT)
        self.assertAlmostEqual(right["centroidMm"][0], 10, delta=EXACT)
        signature = answer["cutSignature"]
        pair = self.inspect(self.cap("/left", "cap-face", 0, signature), self.cap("/right", "cap-face", 0, signature))
        self.assertAlmostEqual(self.result(pair, "minimum_distance"), 0, delta=EXACT)  # they overlap


def area_by_volume(shape, normal_axis, offset, step=1e-3):
    """Independent oracle: the section area is dV/dc of the part below the plane (central difference)."""
    def below(level):
        low, high = [-1e4] * 3, [1e4] * 3
        high[normal_axis] = level
        box = BRepPrimAPI_MakeBox(gp_Pnt(*low), gp_Pnt(*high)).Shape()
        props = GProp_GProps()
        brepgprop.VolumeProperties(BRepAlgoAPI_Common(shape, box).Shape(), props)
        return props.Mass()
    return (below(offset + step) - below(offset - step)) / (2 * step)


def lab_bundle(source_digest):
    """The newest retained lab bundle of a model in this checkout's data/, or None (then the test skips)."""
    found = []
    for manifest_path in (LAB_DATA / "bundles").glob("*/manifest.json"):
        try:
            manifest = json.loads(manifest_path.read_text())
        except (OSError, ValueError):
            continue
        contract = manifest.get("contract") or {}
        if contract.get("sourceDigest") == source_digest:
            found.append((contract.get("schemaVersion") or 0, manifest_path.stat().st_mtime, manifest))
    return max(found, key=lambda item: item[:2])[2] if found else None


MODELS = {
    "camera mount": "49320f98d5b5987db007718c2dbb955236b393288bca1838a265d2434985508b",
    "circlip assembly": "5f37b6abfcebf259afb34eca281e9b8892730e0c7a29272eca6a46b768c73f72",
    "two-occurrence overlap": "da53bd7245b6e57cb87e8c24e3a5ae010acb8979b01f743bb7ac83c98b7d258a",
    "Drone": "a889065490fad1ca693415fa9990a4c5d20bc9b4fbe79106f54b7987700ee132",
}


class LabModels(unittest.TestCase):
    """The lab's real models, read from data/bundles when present (a fresh checkout skips these)."""

    def run_model(self, name, axis, oracle=False):
        manifest = lab_bundle(MODELS[name])
        if manifest is None:
            self.skipTest(f"{name} bundle not in data/bundles")
        root = LAB_DATA / "bundles"
        bundle = manifest["bundleId"]
        boxes = {part_id: sp.manifest_bounds(part) for part_id, part in manifest["parts"].items()}
        low = min(box[axis] for box in boxes.values() if box)
        high = max(box[axis + 3] for box in boxes.values() if box)
        normal = [0, 0, 0]
        normal[axis] = 1
        cut = planes_cut(plane(normal, round((low + high) / 2, 3)))
        eligible = sorted(part_id for part_id, part in manifest["parts"].items() if part.get("capEligible"))
        answers = []
        for start in range(0, len(eligible), 64):
            request = {"contractVersion": 1, "bundleId": bundle, "generation": bundle, "operation": "section_profile_v1",
                       "cut": cut, "partIds": eligible[start:start + 64]}
            answers.append(measure(root, request))
            again = measure(root, request)
            self.assertEqual(json.dumps(answers[-1]["parts"]), json.dumps(again["parts"]))
        rows = [row for answer in answers for row in answer["parts"]]
        capped = [row for row in rows if row["available"]]
        self.assertTrue(capped, f"{name}: a middle plane must cut something")
        self.assertFalse([row for row in rows if not row["available"] and row["reason"] == "section-failed"])
        for row in capped:
            for face in row["faces"]:
                self.assertGreater(face["areaMm2"], 0)
                self.assertEqual(face["loops"][0]["outer"], True)
                self.assertAlmostEqual(face["centroidMm"][axis], cut["planes"][0]["offsetMm"], delta=1e-6)
                for edge in edges_of(face):
                    self.assertGreaterEqual(len(edge["polylineMm"]), 2)
                    for point in edge["startMm"], edge["endMm"], edge["midpointMm"]:
                        self.assertAlmostEqual(point[axis], cut["planes"][0]["offsetMm"], delta=1e-4)
        if oracle:
            from kyumi_cad_service.resolver import load_parts
            loaded = load_parts(root / bundle, manifest, [row["partId"] for row in capped])
            for row in capped:
                expected = area_by_volume(loaded[row["partId"]], axis, cut["planes"][0]["offsetMm"])
                got = sum(face["areaMm2"] for face in row["faces"])
                self.assertAlmostEqual(got, expected, delta=max(1e-3 * expected, 1e-4), msg=row["partId"])
        # Every cap reference of the first capped part resolves, and its area matches the profile.
        signature = answers[0]["cutSignature"]
        first = capped[0]
        area = measure(root, {"contractVersion": 1, "bundleId": bundle, "generation": bundle, "operation": "inspect",
                              "entities": [{"generation": bundle, "partId": first["partId"], "kind": "cap-face",
                                            "index": first["faces"][0]["index"], "cutSignature": signature,
                                            "centroidMm": first["faces"][0]["centroidMm"]}]})
        self.assertAlmostEqual(area["results"][0]["value"], first["faces"][0]["areaMm2"], delta=1e-9)
        return rows

    def test_camera_mount(self):
        self.run_model("camera mount", 2, oracle=True)

    def test_circlip_assembly(self):
        self.run_model("circlip assembly", 0, oracle=True)

    def test_two_occurrence_overlap(self):
        rows = self.run_model("two-occurrence overlap", 2)
        self.assertEqual(sum(1 for row in rows if row["available"]), 2)

    def test_drone(self):
        rows = self.run_model("Drone", 1)
        self.assertGreater(sum(1 for row in rows if row["available"]), 10)


if __name__ == "__main__":
    unittest.main()
