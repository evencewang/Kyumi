"""restapi fix-non-analytic-pick-window: an on-face point on a non-analytic face resolves to the nearest point of the
bounded face and is accepted within the non-analytic floor; analytic faces, exact snaps, on-edge points and points on
a cut surface keep their rule (design Decisions 2 to 5).

The oracle (design Decision 3): a drawn point whose own surface parameters lie inside the face resolves no farther from
it than the face's surface point at those parameters, plus 1e-6 mm, and onto the face. The bound comes from the mesh's
own (u, v), never from a projection. Along the boundary the face is defined only to its edges' tolerance (up to 4e-4 mm
on the drone), so a sample counts when its surface point is farther from the boundary than twice that tolerance. The
fast part runs on the committed B-spline fixtures and on faces built here; the corpus part runs where the golden corpus
is (row 1's amd64 golden job runs these tests from a folder holding golden/), over every non-analytic face of every
corpus file, and names plan §4 item 1's picks: the worst sampled centroid of each of the drone's two B-spline faces.
"""

import hashlib
import json
import math
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import kyumi_cad_service
from kyumi_cad_service import points
from kyumi_cad_service.convert import convert
from kyumi_cad_service.geometry import entities, read_shape
from kyumi_cad_service.measure import MeasurementError, measure
from kyumi_cad_service.points import (BEYOND_TOLERANCE, NON_ANALYTIC_FACE_FLOOR_MM, POINT_RESOLUTION_VERSION, FaceSearch,
                                      PointError, on_face_tolerance, resolve_point, tolerance_for_contract)
from OCC.Core.BRep import BRep_Builder, BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeVertex, BRepBuilderAPI_Transform
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeRevol
from OCC.Core.BRepTools import breptools
from OCC.Core.BRepTopAdaptor import BRepTopAdaptor_FClass2d
from OCC.Core.Geom import (Geom_BSplineSurface, Geom_OffsetSurface, Geom_SurfaceOfLinearExtrusion,
                           Geom_SurfaceOfRevolution)
from OCC.Core.GeomAdaptor import GeomAdaptor_Surface
from OCC.Core.TColgp import TColgp_Array2OfPnt
from OCC.Core.TColStd import TColStd_Array1OfInteger, TColStd_Array1OfReal
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_ON
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import TopoDS_Compound, topods
from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Pnt2d, gp_Trsf, gp_Vec

FIXTURES = Path(kyumi_cad_service.__file__).parent / "tests" / "fixtures"
# Row 1's fixture rule: committed bytes, pinned (made by verification/pick-acceptance/make_fixtures.py).
PINNED = {"bspline-face-mm.step": "0025e1c910273759edaeead8397c935329801b95e74a5954cdd5afc5231e967f",
          "bspline-miss-mm.step": "f5fa2dfbc48e80625dc31507a28cb1a07bcde2793b62088b1f4cbc17b4df6d42"}
# The largest drawn-mesh-to-face distance measured on the golden corpus with this resolver on linux/amd64, at today's and
# the planned display settings (verification/pick-acceptance/amd64-2026-10-02.md, "The floor").
MEASURED_LARGEST_MM = 0.0867
SLACK_MM = 1e-6  # the oracle's margin over the bound
ON_FACE_MM = 1e-7
CENTROID = (1 / 3, 1 / 3, 1 / 3)
LINK_MIDPOINTS = ((0.5, 0.5, 0.0), (0.0, 0.5, 0.5), (0.5, 0.0, 0.5))
GOLDEN = Path(os.environ.get("KYUMI_GOLDEN_DIR") or Path.cwd() / "golden")
WATCHED = {("drone", "/model/solid-3", 0), ("drone", "/model/solid-3", 2)}  # plan §4 item 1


def xyz(point):
    return [point.X(), point.Y(), point.Z()]


def contract_of(linear):
    return {"settings": {"linearDeflection": linear, "angularDeflection": 0.12}}


def point_ref(point, index=0, part_id="/model/solid-1"):
    return {"generation": "", "partId": part_id, "kind": "point", "entity": {"kind": "face", "index": index},
            "point": list(point), "snap": "on-face"}


class Mesh:
    """One meshed face: drawn points with their own (u, v) and |P - S(uv)|, in assembled-world mm."""

    def __init__(self, face):
        location = TopLoc_Location()
        self.face = face
        self.triangulation = BRep_Tool.Triangulation(face, location)
        self.transform = location.Transformation()
        self.surface = BRepAdaptor_Surface(face)
        self.count = self.triangulation.NbTriangles()
        self.classifier = BRepTopAdaptor_FClass2d(face, 1e-9)
        edges = entities(face, TopAbs_EDGE)
        self.band = 2 * max([BRep_Tool.Tolerance(face)] + [BRep_Tool.Tolerance(topods.Edge(edge)) for edge in edges])
        self.boundary = TopoDS_Compound()
        builder = BRep_Builder()
        builder.MakeCompound(self.boundary)
        for edge in edges:
            builder.Add(self.boundary, edge)

    def sample(self, triangle, weights):
        nodes = self.triangulation.Triangle(triangle).Get()
        corners = [xyz(self.triangulation.Node(n).Transformed(self.transform)) for n in nodes]
        uvs = [self.triangulation.UVNode(n) for n in nodes]
        point = [sum(w * corner[axis] for w, corner in zip(weights, corners)) for axis in range(3)]
        u = sum(w * uv.X() for w, uv in zip(weights, uvs))
        v = sum(w * uv.Y() for w, uv in zip(weights, uvs))
        return point, (u, v), math.dist(point, xyz(self.surface.Value(u, v)))

    def inside(self, uv):
        """In the face, and its surface point farther from the face's boundary than twice the boundary's tolerance."""
        if self.classifier.Perform(gp_Pnt2d(*uv)) not in (TopAbs_IN, TopAbs_ON):
            return False
        point = BRepBuilderAPI_MakeVertex(self.surface.Value(*uv)).Vertex()
        return BRepExtrema_DistShapeShape(point, self.boundary).Value() > self.band

    def triangles(self, strided, worst=10):
        """Every k-th triangle (at most `strided`), then the `worst` whose centroid is farthest from the surface."""
        chosen = list(range(1, self.count + 1, max(1, math.ceil(self.count / strided))))
        taken = set(chosen)
        ranked = sorted(range(1, self.count + 1), key=lambda t: (-self.sample(t, CENTROID)[2], t))
        return chosen + [t for t in ranked if t not in taken][:worst]


def today(face, point):
    """BRepExtrema's projection alone: the resolver of point-resolution version 1."""
    nearest = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(*point)).Vertex(), face)
    return math.dist(xyz(nearest.PointOnShape2(1)), point)


def face_distance(face, point):
    """The distance from a point to the face: the nearer of BRepExtrema's and the resolver's own candidate projections
    (BRepExtrema alone is off by up to about 1e-6 mm on offset faces)."""
    target = gp_Pnt(*point)
    nearest = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(target).Vertex(), face).Value()
    if nearest <= ON_FACE_MM:
        return nearest
    search = FaceSearch(face)
    return min([nearest] + [search.surface.Value(u, v).Distance(target) for u, v in search.candidates(target)])


def oracle_failures(face, contract, strided, index=0, part_id="/model/solid-1", key=None):
    """Drawn points (centroids and link midpoints) clear inside the face that are refused, resolve farther than their
    bound or resolve off the face: [(triangle, weights, resolved or the refusal, bound)]. With a `key` the face's search
    objects are kept between its picks, as the query service keeps them."""
    mesh, failures = Mesh(face), []
    for triangle in mesh.triangles(strided):
        for weights in (CENTROID,) + LINK_MIDPOINTS:
            point, uv, bound = mesh.sample(triangle, weights)
            if not mesh.inside(uv):
                continue
            try:
                resolved, provenance = resolve_point(point_ref(point, index, part_id), face, 0.1, None, contract, key)
            except PointError as error:
                failures.append((triangle, weights, str(error), bound))
                continue
            if provenance["projectionDistanceMm"] > bound + SLACK_MM or face_distance(face, resolved) > ON_FACE_MM:
                failures.append((triangle, weights, provenance["projectionDistanceMm"], bound))
    return failures


def meshed(shape, contract):
    settings = contract["settings"]
    BRepMesh_IncrementalMesh(shape, settings["linearDeflection"], False, settings["angularDeflection"], True).Perform()
    return shape


def bspline_surface():
    """The corpus's surface-bspline surface: a 5 x 5 bump, one span."""
    from kyumi_cad_service.fixtures import _bspline_surface

    return _bspline_surface()


def many_span_bspline(spans):
    """A wavy degree-3 B-spline surface of spans x spans uniform knot spans over a 1 mm pole grid."""
    knots, multiplicities = TColStd_Array1OfReal(1, spans + 1), TColStd_Array1OfInteger(1, spans + 1)
    for i in range(spans + 1):
        knots.SetValue(i + 1, float(i))
        multiplicities.SetValue(i + 1, 4 if i in (0, spans) else 1)
    poles = TColgp_Array2OfPnt(1, spans + 3, 1, spans + 3)
    for i in range(spans + 3):
        for j in range(spans + 3):
            poles.SetValue(i + 1, j + 1, gp_Pnt(i, j, 0.3 * math.sin(0.7 * i) * math.cos(0.5 * j)))
    return Geom_BSplineSurface(poles, knots, knots, multiplicities, multiplicities, 3, 3)


def non_analytic(shape):
    return [(index, topods.Face(item)) for index, item in enumerate(entities(shape, TopAbs_FACE))
            if int(BRepAdaptor_Surface(topods.Face(item)).GetType()) not in points.ANALYTIC_SURFACE_TYPES]


class FaceTypeRule(unittest.TestCase):
    def test_the_fixtures_are_the_pinned_bytes_shipped_with_the_package(self):
        for name, digest in PINNED.items():
            self.assertEqual(hashlib.sha256((FIXTURES / name).read_bytes()).hexdigest(), digest, name)

    def test_on_face_tolerance_splits_by_surface_type(self):
        for contract in (contract_of(0.05), contract_of(0.001), None):
            base = tolerance_for_contract(contract)
            for surface_type in range(5):  # plane, cylinder, cone, sphere, torus
                self.assertEqual(on_face_tolerance(contract, surface_type), base)
            for surface_type in range(5, 11):  # Bezier, B-spline, revolution, extrusion, offset, other
                self.assertEqual(on_face_tolerance(contract, surface_type), max(base, NON_ANALYTIC_FACE_FLOOR_MM))
        # A coarse display widens every face's window past the floor, as before.
        self.assertEqual(on_face_tolerance(contract_of(0.6), 6), 1.2)

    def test_the_floor_is_the_measured_one_and_never_above_1_mm(self):
        self.assertGreaterEqual(NON_ANALYTIC_FACE_FLOOR_MM, max(0.1, 2 * MEASURED_LARGEST_MM))
        self.assertLess(NON_ANALYTIC_FACE_FLOOR_MM - max(0.1, 2 * MEASURED_LARGEST_MM), 0.05)  # rounded up to 0.05 mm
        self.assertAlmostEqual(NON_ANALYTIC_FACE_FLOOR_MM / 0.05, round(NON_ANALYTIC_FACE_FLOOR_MM / 0.05), delta=1e-9)
        self.assertLessEqual(NON_ANALYTIC_FACE_FLOOR_MM, 1.0)
        code = "\n".join(line.split("#", 1)[0] for line in Path(points.__file__).read_text().splitlines())
        self.assertNotIn(".Deflection(", code)  # never the mesher's recorded deflection (decision 4)

    def test_point_resolution_is_at_least_version_2(self):
        # 2 is this change's; restapi deliver-cad-deviation-sidecar raised it to 3 (test_measured_window.py).
        self.assertGreaterEqual(POINT_RESOLUTION_VERSION, 2)

    def test_the_search_grid_scales_with_the_spans_within_its_bounds(self):
        self.assertEqual(points.grid_size(94, 11), (188, 44))  # the drone's large B-spline faces
        self.assertEqual(points.grid_size(1, 306), (44, 612))  # the socket screw's thread faces
        self.assertEqual(points.grid_size(1, 1), (44, 44))
        for spans in ((1000, 1000), (400, 300), (1, 5000), (5000, 1), (60000, 60000)):  # each over the cap
            u_count, v_count = points.grid_size(*spans)
            self.assertLessEqual(u_count * v_count, points.GRID_MAXIMUM, spans)
            self.assertGreaterEqual(min(u_count, v_count), points.GRID_MINIMUM, spans)
            self.assertGreater(u_count * v_count, 0.95 * points.GRID_MAXIMUM, spans)  # shrunk no further than needed
        self.assertEqual(points.grid_size(1, 5000), (44, 2272))  # held at the minimum, the other direction gives way

    def test_the_keep_estimate_counts_what_occt_samples_at_the_knots(self):
        surface = many_span_bspline(80)  # OCCT samples 3 x 80 + 1 = 241 per direction, at the knots
        curve = surface.VIso(0.0)  # 80 spans
        extrusion = Geom_SurfaceOfLinearExtrusion(curve, gp_Dir(0, 0, 1))
        revolution = Geom_SurfaceOfRevolution(curve, gp_Ax1(gp_Pnt(0, -5, 0), gp_Dir(0, 0, 1)))
        for sampled, asked, expected in ((surface, (160, 160), 241 * 241),  # more than asked
                                         (surface, (300, 50), 300 * 241),  # the denser of the two in each direction
                                         (Geom_OffsetSurface(surface, 0.5), (44, 44), 241 * 241),  # as its basis
                                         (extrusion, (44, 44), 241 * 44),
                                         (revolution, (44, 44), 44 * 241),
                                         (bspline_surface(), (44, 44), 44 * 44)):  # few knots: as asked
            self.assertEqual(points.sampled_grid(GeomAdaptor_Surface(sampled), asked), expected, asked)


class FixturePicks(unittest.TestCase):
    """Through measure(), as the query service answers: the committed B-spline fixtures and box-mm.step."""

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        root = Path(cls.temp.name)
        cls.payloads = {name: convert(FIXTURES / f"{name}.step", root / name / "display.kcb")
                        for name in ("bspline-face-mm", "bspline-miss-mm", "box-mm")}
        cls.bundles = {name: root / name / "bundles" for name in cls.payloads}

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def inspect(self, name, point, face=0):
        payload = self.payloads[name]
        ref = {**point_ref(point, face, payload["shapes"]["parts"][0]["id"]), "generation": payload["bundleId"]}
        return measure(str(self.bundles[name]), {"contractVersion": 1, "bundleId": payload["bundleId"],
                                                 "generation": payload["bundleId"], "operation": "inspect",
                                                 "entities": [ref]})

    def retained_face(self, name, face=0):
        payload = self.payloads[name]
        bundle = self.bundles[name] / payload["bundleId"]
        manifest = json.loads((bundle / "manifest.json").read_text())
        shape = read_shape(bundle / manifest["parts"][payload["shapes"]["parts"][0]["id"]]["file"])
        return topods.Face(entities(meshed(shape, payload["contract"]), TopAbs_FACE)[face]), payload["contract"]

    def test_a_drawn_point_on_a_b_spline_face_is_accepted_and_reports_the_floor(self):
        face, _ = self.retained_face("bspline-face-mm")
        point, _, bound = Mesh(face).sample(1, CENTROID)
        resolution = self.inspect("bspline-face-mm", point)["entities"][0]["resolution"]
        self.assertEqual(resolution["toleranceMm"], NON_ANALYTIC_FACE_FLOOR_MM)
        self.assertEqual(resolution["method"], "nearest-point-on-bounded-face")
        self.assertLessEqual(resolution["projectionDistanceMm"], bound + SLACK_MM)

    def test_a_point_1_5_mm_off_a_b_spline_face_is_refused_beyond_tolerance(self):
        face, _ = self.retained_face("bspline-face-mm")
        point, (u, v), _ = Mesh(face).sample(1, CENTROID)
        origin, du, dv = gp_Pnt(), gp_Vec(), gp_Vec()
        BRepAdaptor_Surface(face).D1(u, v, origin, du, dv)
        direction = du.Crossed(dv).Normalized()
        off = [value + 1.5 * step for value, step in zip(point, (direction.X(), direction.Y(), direction.Z()))]
        with self.assertRaises(MeasurementError) as caught:
            self.inspect("bspline-face-mm", off)
        self.assertEqual((caught.exception.code, caught.exception.reason), ("invalid", BEYOND_TOLERANCE))
        self.assertEqual(caught.exception.entity["kind"], "face")
        self.assertIn(f"beyond the {NON_ANALYTIC_FACE_FLOOR_MM:.3g} mm tolerance", str(caught.exception))

    def test_a_planar_face_still_refuses_0_15_mm_at_0_1_mm(self):
        face, _ = self.retained_face("box-mm")
        point, _, _ = Mesh(face).sample(1, CENTROID)
        plane = BRepAdaptor_Surface(face).Plane().Axis().Direction()
        off = [value + 0.15 * step for value, step in zip(point, (plane.X(), plane.Y(), plane.Z()))]
        with self.assertRaises(MeasurementError) as caught:
            self.inspect("box-mm", off)
        self.assertEqual(caught.exception.reason, BEYOND_TOLERANCE)
        self.assertIn("beyond the 0.1 mm tolerance", str(caught.exception))
        resolution = self.inspect("box-mm", point)["entities"][0]["resolution"]
        self.assertEqual(resolution["toleranceMm"], 0.1)

    def test_the_oracle_holds_on_the_fixtures(self):
        for name in ("bspline-face-mm", "bspline-miss-mm"):
            face, contract = self.retained_face(name)
            key = (self.payloads[name]["bundleId"], "/model/solid-1", 0)
            self.assertEqual(oracle_failures(face, contract, strided=200, key=key), [], name)

    def test_the_miss_fixture_misses_today_and_every_miss_now_resolves_to_the_nearest_point(self):
        face, contract = self.retained_face("bspline-miss-mm")
        mesh, misses = Mesh(face), 0
        for triangle in range(1, mesh.count + 1, max(1, mesh.count // 3000)):
            point, uv, bound = mesh.sample(triangle, CENTROID)
            if not mesh.inside(uv) or today(face, point) <= bound + SLACK_MM:
                continue
            misses += 1
            resolution = self.inspect("bspline-miss-mm", point)["entities"][0]["resolution"]
            self.assertLessEqual(resolution["projectionDistanceMm"], bound + SLACK_MM, triangle)
            self.assertLessEqual(face_distance(face, resolution["pointMm"]), ON_FACE_MM, triangle)
        self.assertGreater(misses, 0, "BRepExtrema should miss on this fixture: it is the version-1 regression")


class FaceSearchCache(unittest.TestCase):
    """A worker keeps the search objects of the faces it last picked on, keyed by (bundle id, part id, face index): a
    repeated pick reuses them and answers exactly as a fresh search does."""

    def setUp(self):
        points._face_searches.clear()

    def tearDown(self):
        points._face_searches.clear()

    def test_kept_searches_answer_exactly_as_fresh_ones(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        payload = convert(FIXTURES / "bspline-miss-mm.step", Path(temp.name) / "display.kcb")
        bundle = Path(temp.name) / "bundles" / payload["bundleId"]
        manifest = json.loads((bundle / "manifest.json").read_text())
        shape = read_shape(bundle / manifest["parts"]["/model/solid-1"]["file"])
        face = topods.Face(entities(meshed(shape, payload["contract"]), TopAbs_FACE)[0])
        mesh, key = Mesh(face), (payload["bundleId"], "/model/solid-1", 0)
        for triangle in range(1, mesh.count + 1, max(1, mesh.count // 120)):
            point, _, _ = mesh.sample(triangle, CENTROID)
            kept = resolve_point(point_ref(point), face, 0.1, None, payload["contract"], key)
            fresh = resolve_point(point_ref(point), face, 0.1, None, payload["contract"])
            self.assertEqual(kept, fresh, triangle)
        self.assertEqual(list(points._face_searches), [key])

    def test_at_most_the_most_recently_used_faces_are_kept(self):
        face = BRepBuilderAPI_MakeFace(bspline_surface(), 1e-7).Face()
        for index in range(points.FACE_SEARCHES + 3):
            points.nearer_on_face(face, [5.0, 5.0, 1.0], [5.0, 5.0, 1.0], ("bundle", "/model/solid-1", index))
        points.nearer_on_face(face, [5.0, 5.0, 1.0], [5.0, 5.0, 1.0], ("bundle", "/model/solid-1", 3))
        self.assertEqual(list(points._face_searches), [("bundle", "/model/solid-1", index) for index in
                                                       (4, 5, 6, 7, 8, 9, 10, 3)])
        points.nearer_on_face(face, [5.0, 5.0, 1.0], [5.0, 5.0, 1.0])  # no key: nothing is kept
        self.assertEqual(len(points._face_searches), points.FACE_SEARCHES)

    def test_a_face_whose_grids_exceed_the_budget_is_answered_but_not_kept(self):
        surface = many_span_bspline(80)
        face = BRepBuilderAPI_MakeFace(surface, 1e-7).Face()
        self.assertEqual(FaceSearch(face).samples, 2 * 241 * 241)  # its box's grid and ValueOfUV's, at the knots
        self.assertGreater(FaceSearch(face).samples, points.GRID_MAXIMUM)
        on_face, d1u, d1v = gp_Pnt(), gp_Vec(), gp_Vec()
        surface.D1(37.3, 41.7, on_face, d1u, d1v)
        sent = xyz(on_face.Translated(d1u.Crossed(d1v).Normalized().Multiplied(0.05)))
        missed = xyz(surface.Value(40.3, 44.7))  # a farther point of the face, as a missed projection gives
        answer = points.nearer_on_face(face, sent, missed, ("bundle", "/model/solid-1", 0))
        self.assertLess(math.dist(answer, xyz(on_face)), 1e-6)
        self.assertEqual(answer, points.nearer_on_face(face, sent, missed))  # as a search built for this one pick
        self.assertEqual(list(points._face_searches), [])
        small = BRepBuilderAPI_MakeFace(bspline_surface(), 1e-7).Face()
        points.nearer_on_face(small, [5.0, 5.0, 1.0], [5.0, 5.0, 1.0], ("bundle", "/model/solid-1", 1))
        self.assertEqual(list(points._face_searches), [("bundle", "/model/solid-1", 1)])

    def test_a_kernel_error_drops_the_kept_search(self):
        face, key = BRepBuilderAPI_MakeFace(bspline_surface(), 1e-7).Face(), ("bundle", "/model/solid-1", 0)
        points.nearer_on_face(face, [5.0, 5.0, 1.0], [5.0, 5.0, 1.0], key)
        self.assertEqual(list(points._face_searches), [key])
        with mock.patch.object(FaceSearch, "candidates", side_effect=RuntimeError("kernel")):
            self.assertEqual(points.nearer_on_face(face, [5.0, 5.0, 1.0], [5.0, 5.0, 2.0], key), [5.0, 5.0, 2.0])
        self.assertEqual(list(points._face_searches), [])


class BuiltFaces(unittest.TestCase):
    """Faces built here: a trimmed face whose nearest point is on its boundary, a periodic surface of revolution and a
    placed (located) copy of a B-spline face."""

    def test_the_nearest_point_on_the_boundary_resolves_onto_it_not_onto_the_surface_beyond(self):
        surface = bspline_surface()
        u0, u1, v0, v1 = surface.Bounds()
        middle_u, middle_v = (u0 + u1) / 2, (v0 + v1) / 2
        face = BRepBuilderAPI_MakeFace(surface, u0, middle_u, v0, v1, 1e-7).Face()  # the surface runs on past u = middle
        beyond = xyz(surface.Value(middle_u + 0.1 * (u1 - u0), middle_v))  # on the surface, outside the face
        contract = contract_of(0.05)
        resolved, provenance = resolve_point(point_ref(beyond), face, 0.1, None, {"settings": {"linearDeflection": 1e6}})
        self.assertLessEqual(face_distance(face, resolved), ON_FACE_MM)
        boundary = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(*resolved)).Vertex(),
                                              breptools.OuterWire(face))
        self.assertLessEqual(boundary.Value(), 1e-6)  # onto the boundary
        self.assertGreater(provenance["projectionDistanceMm"], 1.0)  # never onto the surface beyond it
        self.assertEqual(oracle_failures(meshed(face, contract), contract, strided=100), [])

    def test_a_periodic_surface_of_revolution(self):
        from kyumi_cad_service.fixtures import _profile

        shape = BRepPrimAPI_MakeRevol(_profile(), gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1))).Shape()
        contract = contract_of(0.005)
        faces = non_analytic(meshed(shape, contract))
        self.assertTrue(faces)
        for index, face in faces:
            self.assertEqual(oracle_failures(face, contract, strided=100, index=index), [], index)

    def test_a_placed_face_resolves_in_assembled_world_coordinates(self):
        transform = gp_Trsf()
        transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 1, 1)), math.radians(37))
        transform.SetTranslationPart(gp_Vec(120, -40, 15))
        located = BRepBuilderAPI_Transform(BRepBuilderAPI_MakeFace(bspline_surface(), 1e-7).Face(), transform, False).Shape()
        self.assertFalse(located.Location().IsIdentity())
        contract = contract_of(0.05)
        (index, face), = non_analytic(meshed(located, contract))
        self.assertEqual(oracle_failures(face, contract, strided=100), [])


def corpus_files():
    """{id: STEP path} of the golden corpus when it is here with its Git LFS objects, else {}."""
    manifest = GOLDEN / "corpus" / "manifest.json"
    if not manifest.is_file():
        return {}
    entries = json.loads(manifest.read_text())["entries"]
    found = {entry["id"]: GOLDEN / "corpus" / entry["file"] for entry in entries if entry.get("file")}
    for path in found.values():
        if not path.is_file():
            return {}
        with path.open("rb") as head:
            if head.read(40).startswith(b"version https://git-lfs"):  # a Git LFS pointer, not the file
                return {}
    return found


@unittest.skipUnless(corpus_files(), "the golden corpus is not here (row 1's amd64 golden job runs this from a folder "
                                     "holding golden/, or set KYUMI_GOLDEN_DIR)")
class CorpusOracle(unittest.TestCase):
    """Every non-analytic face of every golden corpus file, at the bundle's own display settings: at most 32 strided
    triangles plus the 10 farthest from the surface, at the centroid and the link midpoints (the full sampling at both
    display settings is verification/pick-acceptance/measure_floor.py's)."""

    def test_every_non_analytic_face_of_the_corpus(self):
        named = {}
        with tempfile.TemporaryDirectory() as temp:
            for file_id, source in sorted(corpus_files().items()):
                try:
                    payload = convert(source, Path(temp) / file_id / "display.kcb")
                except Exception:  # noqa: BLE001 - a file the converter refuses has no face to pick
                    continue
                bundle = Path(temp) / file_id / "bundles" / payload["bundleId"]
                manifest = json.loads((bundle / "manifest.json").read_text())
                for part in payload["shapes"]["parts"]:
                    if "instance" in part["shape"]:
                        continue  # a copy is drawn with its original's mesh
                    shape = meshed(read_shape(bundle / manifest["parts"][part["id"]]["file"]), payload["contract"])
                    for index, face in non_analytic(shape):
                        with self.subTest(file=file_id, part=part["id"], face=index):
                            self.assertEqual(oracle_failures(face, payload["contract"], 32, index, part["id"],
                                                             (payload["bundleId"], part["id"], index)), [])
                        if (file_id, part["id"], index) in WATCHED:
                            named[(part["id"], index)] = self.worst_centroid_pick(bundle, payload, part["id"], index,
                                                                                  face)
                shutil.rmtree(Path(temp) / file_id, ignore_errors=True)
        self.assertEqual(sorted(named), [("/model/solid-3", 0), ("/model/solid-3", 2)])

    def worst_centroid_pick(self, bundle, payload, part_id, index, face):
        """Plan §4 item 1: the sampled centroid BRepExtrema alone puts farthest from the face is accepted through
        measure() and resolves within its bound."""
        mesh = Mesh(face)
        rows = [(today(face, point), point, bound) for point, uv, bound in
                (mesh.sample(t, CENTROID) for t in mesh.triangles(200, worst=10)) if mesh.inside(uv)]
        _, point, bound = max(rows, key=lambda row: row[0])
        ref = {**point_ref(point, index, part_id), "generation": payload["bundleId"]}
        answer = measure(str(bundle.parent), {"contractVersion": 1, "bundleId": payload["bundleId"],
                                              "generation": payload["bundleId"], "operation": "inspect",
                                              "entities": [ref]})
        resolution = answer["entities"][0]["resolution"]
        self.assertLessEqual(resolution["projectionDistanceMm"], bound + SLACK_MM, (part_id, index))
        return resolution


if __name__ == "__main__":
    unittest.main()
