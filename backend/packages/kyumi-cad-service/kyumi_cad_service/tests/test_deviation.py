"""restapi deliver-cad-deviation-sidecar: the deviation sampler (design Decision 1), the sidecar's format (Decision 3)
and its reader (Decision 8).

The sampler's bounds are checked against the true distance where it is known in closed form (B-spline copies of a
cylinder and of a sphere, whose distance to the drawn point is |R - r|), and against the resolver's own nearest-point
search on the committed B-spline fixture.
"""

import hashlib
import json
import logging
import math
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeVertex, BRepBuilderAPI_NurbsConvert
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import topods
from OCC.Core.gp import gp_Pnt

import kyumi_cad_service
from kyumi_cad_service import deviation
from kyumi_cad_service.geometry import entities, read_shape
from kyumi_cad_service.points import FaceSearch

FIXTURES = Path(kyumi_cad_service.__file__).parent / "tests" / "fixtures"
SLACK_MM = 1e-6


def meshed(shape, linear=0.05, angular=0.12):
    BRepMesh_IncrementalMesh(shape, linear, False, angular, True).Perform()
    return shape


def faces(shape):
    return [topods.Face(item) for item in entities(shape, TopAbs_FACE)]


def nurbs(shape):
    return BRepBuilderAPI_NurbsConvert(shape, True).Shape()


def surface_type(face):
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface

    return int(BRepAdaptor_Surface(face, False).GetType())


def triangulation_state(face):
    location = TopLoc_Location()
    triangulation = BRep_Tool.Triangulation(face, location)
    return (triangulation.Deflection(), triangulation.MapNodeArray().to_numpy_array().tobytes(),
            triangulation.MapTriangleArray().to_numpy_array().tobytes(),
            triangulation.MapUVNodeArray().to_numpy_array().tobytes())


def nodes_of(face):
    location = TopLoc_Location()
    triangulation = BRep_Tool.Triangulation(face, location)
    return np.array(triangulation.MapNodeArray().to_numpy_array())


def mesh_samples(face):
    """Every sample the sampler bounds, enumerated independently of it, in the face's shape frame: each triangle's
    centroid and the midpoint of every link (interior and boundary), with the sample's interpolated (u, v)."""
    location = TopLoc_Location()
    triangulation = BRep_Tool.Triangulation(face, location)
    transform = location.Transformation()
    nodes = np.array([[*triangulation.Node(i).Transformed(transform).Coord()]
                      for i in range(1, triangulation.NbNodes() + 1)])
    uv = triangulation.MapUVNodeArray().to_numpy_array()
    triangles = triangulation.MapTriangleArray().to_numpy_array() - 1
    links = {tuple(sorted((int(t[i]), int(t[(i + 1) % 3])))) for t in triangles for i in range(3)}
    links = sorted(links)
    points = np.concatenate([nodes[triangles].mean(axis=1), np.array([(nodes[p] + nodes[q]) / 2 for p, q in links])])
    params = np.concatenate([uv[triangles].mean(axis=1), np.array([(uv[p] + uv[q]) / 2 for p, q in links])])
    return points, params


def face_distance(face, point):
    """The distance from a point to the bounded face: the nearer of BRepExtrema's and the resolver's own candidate
    projections (points.FaceSearch: every extremum of a dense UV grid search inside the face)."""
    target = gp_Pnt(*point)
    nearest = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(target).Vertex(), face).Value()
    search = FaceSearch(face)
    return min([nearest] + [search.surface.Value(u, v).Distance(target) for u, v in search.candidates(target)])


class Sampler(unittest.TestCase):
    def test_analytic_faces_are_skipped(self):
        box = meshed(BRepPrimAPI_MakeBox(10, 20, 30).Shape())
        cylinder = meshed(BRepPrimAPI_MakeCylinder(5, 10).Shape())
        for shape in (box, cylinder):
            values = deviation.part_deviation(shape)
            self.assertEqual(len(values), len(faces(shape)))
            self.assertTrue(np.isnan(values).all())

    def test_a_b_spline_cylinder_is_bounded_by_its_known_deviation(self):
        """A B-spline copy of a cylinder of radius 5: the true distance of a drawn point is |5 - r|. The face's value
        is at least that distance at every sample, and stays near the largest one."""
        radius = 5.0
        shape = meshed(nurbs(BRepPrimAPI_MakeCylinder(radius, 10).Shape()), linear=0.05, angular=0.5)
        values = deviation.part_deviation(shape)
        # NurbsConvert makes every face a B-spline: the lateral face is the one spanning the height (z 0 to 10).
        lateral = [index for index, face in enumerate(faces(shape))
                   if surface_type(face) == 6 and np.ptp(nodes_of(face)[:, 2]) > 9]
        self.assertEqual(len(lateral), 1)
        for index in lateral:
            points, _ = mesh_samples(faces(shape)[index])
            truth = np.abs(radius - np.sqrt(points[:, 0] * points[:, 0] + points[:, 1] * points[:, 1]))
            self.assertGreaterEqual(values[index], truth.max() - SLACK_MM)
            self.assertLess(values[index], 4 * truth.max() + 0.01)  # parametric distortion widens it, a little

    def test_a_face_touching_degenerate_edges_is_bounded(self):
        """A B-spline copy of a sphere has degenerated edges at its poles: |R - |P|| is the true distance."""
        radius = 8.0
        shape = meshed(nurbs(BRepPrimAPI_MakeSphere(radius).Shape()), linear=0.05, angular=0.4)
        face = faces(shape)[0]
        self.assertTrue(any(BRep_Tool.Degenerated(topods.Edge(edge)) for edge in entities(face, TopAbs_EDGE)))
        value, samples = deviation.face_deviation(face)
        points, _ = mesh_samples(face)
        truth = np.abs(radius - np.sqrt((points * points).sum(axis=1)))
        self.assertTrue(math.isfinite(value) and samples > 0)
        self.assertGreaterEqual(value, truth.max() - SLACK_MM)

    def test_the_value_holds_at_every_sample_of_the_committed_b_spline_fixture(self):
        shape = meshed(read_shape(self._fixture_part()))  # a located read, as the retained part is stored
        face = next(face for face in faces(shape) if surface_type(face) not in deviation.ANALYTIC_SURFACE_TYPES)
        value, _ = deviation.face_deviation(face)
        points, _ = mesh_samples(face)
        for row in range(0, len(points), max(1, len(points) // 400)):  # a fixed stride of the samples
            self.assertGreaterEqual(value, face_distance(face, points[row].tolist()) - SLACK_MM, row)

    def test_the_interior_samples_are_occts_estimator_exactly(self):
        """|P - S(u, v)| at every centroid and interior link midpoint (BRepLib::UpdateDeflection) is the face's value
        on a face whose boundary links bound less: the numpy reference over the same samples gives the same value."""
        shape = meshed(nurbs(BRepPrimAPI_MakeCylinder(5, 10).Shape()), linear=0.05, angular=0.5)
        face = next(face for face in faces(shape) if surface_type(face) == 6 and np.ptp(nodes_of(face)[:, 2]) > 9)
        points, params = mesh_samples(face)
        surface = BRep_Tool.Surface(face)
        reference = max(surface.Value(*uv).Distance(gp_Pnt(*point)) for point, uv in zip(points.tolist(),
                                                                                           params.tolist()))
        value, _ = deviation.face_deviation(face)
        self.assertAlmostEqual(value, reference, delta=1e-9)

    def _fixture_part(self):
        from kyumi_cad_service.convert import convert

        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        payload = convert(FIXTURES / "bspline-face-mm.step", Path(self.temp.name) / "display.kcb")
        bundle = Path(self.temp.name) / "bundles" / payload["bundleId"]
        manifest = json.loads((bundle / "manifest.json").read_text())
        return bundle / manifest["parts"][payload["shapes"]["parts"][0]["id"]]["file"]

    def test_a_face_without_triangles_has_no_value(self):
        shape = nurbs(BRepPrimAPI_MakeCylinder(5, 10).Shape())  # never meshed
        face = faces(shape)[0]
        self.assertEqual(surface_type(face), 6)
        self.assertEqual(deviation.face_deviation(face), (None, 0))
        self.assertTrue(np.isnan(deviation.part_deviation(shape)).all())

    def test_the_sampler_leaves_the_mesh_as_it_was(self):
        """OCCT's estimator records its value on the triangulation; the sampler puts the recorded deflection back."""
        shape = meshed(nurbs(BRepPrimAPI_MakeSphere(8).Shape()), angular=0.4)
        face = faces(shape)[0]
        before = triangulation_state(face)
        first = deviation.part_deviation(shape)
        self.assertEqual(triangulation_state(face), before)
        self.assertEqual(first.tobytes(), deviation.part_deviation(shape).tobytes())  # and again, bit for bit

    def test_the_pre_filter_flags_the_samples_beside_a_bowed_link_or_an_end_node_off_its_pcurve(self):
        """One triangle: boundary link 0-1 along v = 0, node 2 at v = 0.012; flagged within 2 x 0.004 of the chord."""

        class Pcurve:
            def __init__(self, at):
                self.at = at

            def D0(self, t, point):
                point.SetCoord(*self.at(t))

        triangles = np.array([[0, 1, 2]], dtype=np.int64)
        uv = np.array([[0.0, 0.0], [1.0, 0.0], [0.5, 0.012]])
        a, b, owner, middle = np.array([0]), np.array([1]), np.array([0]), np.array([0.5])

        def flagged(at, end_off=0.0):
            return deviation._off_face_candidates(triangles, uv, 3, a, b, middle, np.array([end_off]), owner,
                                                  [Pcurve(at)], np.empty(0, dtype=np.int64), np.array([0 * 3 + 1]))

        # The centroid (v 0.004) and the midpoints of links 0-2 and 1-2 (v 0.006); never the boundary link itself.
        beside = [("c", 0, 0), ("l", 0 * 3 + 2, 0), ("l", 1 * 3 + 2, 0)]
        straight = lambda t: (t, 0.0)  # noqa: E731
        self.assertEqual(flagged(straight), [])
        self.assertEqual(flagged(lambda t: (t, 0.016 * t * (1 - t))), beside)  # bows 0.004 at its middle
        self.assertEqual(flagged(straight, end_off=0.004), beside)  # an end node's UV 0.004 off the pcurve
        self.assertEqual(flagged(straight, end_off=0.002), [("c", 0, 0)])  # within 0.004: only the centroid

    def test_an_edge_end_node_off_its_pcurve_is_measured_and_interior_nodes_are_on_it(self):
        shape = meshed(nurbs(BRepPrimAPI_MakeCylinder(5, 10).Shape()), angular=0.3)
        face = next(face for face in faces(shape) if surface_type(face) == 6)
        location = TopLoc_Location()
        triangulation = BRep_Tool.Triangulation(face, location)
        uv = triangulation.MapUVNodeArray().to_numpy_array()
        exact = deviation._boundary(face, triangulation, location, triangulation.NbNodes(), uv)[3]
        self.assertLess(float(exact.max()), 1e-9)
        nudged = uv.copy()
        nudged[:] += 0.001  # every node off its pcurve: only each edge's first and last link reads it
        off = deviation._boundary(face, triangulation, location, triangulation.NbNodes(), nudged)[3]
        self.assertTrue(np.all((off > 0.0013) | (off == 0.0)))
        self.assertGreater(int((off > 0).sum()), 0)
        self.assertLess(int((off > 0).sum()), len(off))

    def test_a_face_whose_measurement_fails_keeps_no_value_and_never_fails(self):
        shape = meshed(nurbs(BRepPrimAPI_MakeCylinder(5, 10).Shape()), angular=0.5)
        with mock.patch.object(deviation, "face_deviation", side_effect=RuntimeError("Standard_Failure")):
            values = deviation.part_deviation(shape)
        self.assertTrue(np.isnan(values).all())


class Sidecar(unittest.TestCase):
    BUNDLE = "a" * 64
    MANIFEST = {"bundleId": BUNDLE, "generation": BUNDLE,
                "parts": {"/model/solid-1": {"entityMap": {"face": [{}] * 6}},
                          "/model/solid-2": {"entityMap": {"face": [{}] * 3}}}}

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        deviation._read_cache.clear()
        self.addCleanup(deviation._read_cache.clear)

    def write(self, value, name="deviation.json"):
        path = self.root / name
        path.write_bytes(value if isinstance(value, bytes) else json.dumps(value).encode())
        return path

    def valid(self, **changes):
        value = {"bundleId": self.BUNDLE, "generation": self.BUNDLE, "algorithm": deviation.ALGORITHM,
                 "faces": [{"partId": "/model/solid-1", "face": 2, "deviationMm": 0.07},
                           {"partId": "/model/solid-2", "face": 0, "deviationMm": 0.0123}]}
        value.update(changes)
        return value

    def test_values_round_up_to_the_next_ten_thousandth_of_a_millimetre(self):
        self.assertEqual(deviation.round_up(0.01234), 0.0124)
        self.assertEqual(deviation.round_up(0.0123), 0.0123)
        self.assertEqual(deviation.round_up(0.0), 0.0)
        self.assertEqual(deviation.round_up(0.07000000000000001), 0.0701)
        for value in (1e-9, 0.11167615827893891, 1.428492930842163, 49.99991):
            self.assertGreaterEqual(deviation.round_up(value), value)
            self.assertLess(deviation.round_up(value) - value, 1e-4 + 1e-12)

    def test_the_sidecar_is_the_plans_object_in_part_then_face_order(self):
        entries = deviation.sidecar_entries([("/model/solid-1", np.array([np.nan, 0.02, np.nan, 0.11167615827893891])),
                                             ("/model/solid-2", np.array([np.nan])),
                                             ("/model/solid-3", np.array([0.0, 1.428492930842163]))])
        path = self.root / "deviation.json"
        deviation.write_sidecar(path, self.BUNDLE, self.BUNDLE, entries)
        self.assertEqual(path.read_bytes(), (
            '{"bundleId":"' + self.BUNDLE + '","generation":"' + self.BUNDLE + '","algorithm":"kyumi-deviation-v1",'
            '"faces":[{"partId":"/model/solid-1","face":1,"deviationMm":0.02},'
            '{"partId":"/model/solid-1","face":3,"deviationMm":0.1117},'
            '{"partId":"/model/solid-3","face":0,"deviationMm":0.0},'
            '{"partId":"/model/solid-3","face":1,"deviationMm":1.4285}]}').encode())
        self.assertEqual(sorted(item.name for item in self.root.iterdir()), ["deviation.json"])  # no temporary left
        empty = self.root / "empty.json"
        deviation.write_sidecar(empty, self.BUNDLE, self.BUNDLE, deviation.sidecar_entries([("/model/solid-1", [])]))
        self.assertEqual(json.loads(empty.read_bytes())["faces"], [])

    def test_a_valid_sidecar_reads_as_its_table_and_unknown_top_level_keys_are_ignored(self):
        table = deviation.read_sidecar(self.write(self.valid(note="kept for later")), self.BUNDLE, self.MANIFEST)
        self.assertEqual(table, {("/model/solid-1", 2): 0.07, ("/model/solid-2", 0): 0.0123})

    def test_every_broken_rule_ignores_the_whole_sidecar_and_logs_once(self):
        entry = {"partId": "/model/solid-1", "face": 1, "deviationMm": 0.05}
        cases = {
            "another bundle": self.valid(bundleId="b" * 64),
            "another generation": self.valid(generation="c" * 64),
            "unknown algorithm": self.valid(algorithm="kyumi-deviation-v2"),
            "not finite": b'{"bundleId":"' + self.BUNDLE.encode() + b'","generation":"' + self.BUNDLE.encode()
                          + b'","algorithm":"kyumi-deviation-v1","faces":[{"partId":"/model/solid-1","face":1,'
                          b'"deviationMm":NaN}]}',
            "negative": self.valid(faces=[{**entry, "deviationMm": -0.01}]),
            "above 50 mm": self.valid(faces=[{**entry, "deviationMm": 50.5}]),
            "a boolean value": self.valid(faces=[{**entry, "deviationMm": True}]),
            "unknown part": self.valid(faces=[{**entry, "partId": "/model/solid-9"}]),
            "face out of range": self.valid(faces=[{**entry, "face": 6}]),
            "a face that is not an integer": self.valid(faces=[{**entry, "face": 1.0}]),
            "duplicate face": self.valid(faces=[entry, {**entry, "deviationMm": 0.06}]),
            "missing key": {key: value for key, value in self.valid().items() if key != "algorithm"},
            "entry missing a key": self.valid(faces=[{"partId": "/model/solid-1", "face": 1}]),
            "faces not a list": self.valid(faces={"0": entry}),
            "not an object": [self.valid()],
            "not JSON": b'{"bundleId": ',
            "over 1 MiB": self.valid(padding="x" * deviation.MAX_BYTES),
        }
        for name, value in cases.items():
            with self.subTest(name), self.assertLogs("kyumi_cad_service.deviation", logging.WARNING) as logged:
                path = self.write(value, f"{name}.json")
                self.assertIsNone(deviation.read_sidecar(path, self.BUNDLE, self.MANIFEST))
                self.assertIsNone(deviation.read_sidecar(path, self.BUNDLE, self.MANIFEST))  # read again: no new line
            self.assertEqual(len(logged.records), 1, name)
            self.assertIn("cad_query.deviation_ignored", logged.output[0])
        missing = self.root / "absent.json"
        self.assertIsNone(deviation.read_sidecar(missing, self.BUNDLE, self.MANIFEST))

    def test_a_table_is_kept_by_file_and_bundle_and_the_manifest_is_read_once(self):
        path = self.write(self.valid())
        loads = []

        def manifest():
            loads.append(1)
            return self.MANIFEST

        first = deviation.read_sidecar(path, self.BUNDLE, manifest)
        self.assertEqual(deviation.read_sidecar(path, self.BUNDLE, manifest), first)
        self.assertEqual(len(loads), 1)
        # Another bundle id never reads the cached table: its manifest does not name this sidecar's bundle.
        other = {**self.MANIFEST, "bundleId": "d" * 64, "generation": "d" * 64}
        with self.assertLogs("kyumi_cad_service.deviation", logging.WARNING):
            self.assertIsNone(deviation.read_sidecar(path, "d" * 64, other))
        # A rewritten file is read afresh.
        self.write(self.valid(faces=[]))
        self.assertEqual(deviation.read_sidecar(path, self.BUNDLE, manifest), {})


if __name__ == "__main__":
    unittest.main()
