"""G2: point references resolved onto the original B-rep before measuring."""

import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

PARENT = Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages

from kyumi_cad_service.convert import convert
from kyumi_cad_service.tests.manifest_helpers import entity_maps  # noqa: E402
from kyumi_cad_service.measure import MeasurementError, measure
from kyumi_cad_service.points import resolve_point, tolerance_for_contract
from kyumi_cad_service.resolver import resolve
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.TopoDS import topods
from OCC.Core.gp import gp_Pnt
from kyumi_cad_service.tests.test_part_geometry import OFFSET, cube, filleted_block, hollow_cylinder, placed, write_angle_assembly, write_step

EXACT = 1e-9
PROJECTED = 1e-7


def triple(values, index):
    return values[3 * index:3 * index + 3]


BEZIER = [(0.0, 0.0, 0.0), (10.0, 30.0, 0.0), (50.0, 0.0, 0.0)]


def bezier(t):
    (ax, ay, _), (bx, by, _), (cx, cy, _) = BEZIER
    u = 1 - t
    return [u * u * ax + 2 * t * u * bx + t * t * cx, u * u * ay + 2 * t * u * by + t * t * cy, 0.0]


def bezier_half_length_point():
    """Independent oracle: Simpson arc length of the quadratic Bezier, then bisection."""
    (ax, ay, _), (bx, by, _), (cx, cy, _) = BEZIER

    def speed(t):
        return 2 * math.hypot((1 - t) * (bx - ax) + t * (cx - bx), (1 - t) * (by - ay) + t * (cy - by))

    def length(end, steps=20000):
        h = end / steps
        return h / 3 * (speed(0) + speed(end) + sum((4 if k % 2 else 2) * speed(k * h) for k in range(1, steps)))

    half, low, high = length(1) / 2, 0.0, 1.0
    for _ in range(60):
        middle = (low + high) / 2
        low, high = (middle, high) if length(middle) < half else (low, middle)
    return bezier((low + high) / 2)


def bezier_sheet():
    """A planar sheet bounded by an asymmetric Bezier, whose parameter middle is not its half length."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeWire
    from OCC.Core.Geom import Geom_BezierCurve
    from OCC.Core.TColgp import TColgp_Array1OfPnt

    poles = TColgp_Array1OfPnt(1, 3)
    for index, point in enumerate(BEZIER, 1):
        poles.SetValue(index, gp_Pnt(*point))
    curve = BRepBuilderAPI_MakeEdge(Geom_BezierCurve(poles)).Edge()
    back = BRepBuilderAPI_MakeEdge(gp_Pnt(*BEZIER[-1]), gp_Pnt(*BEZIER[0])).Edge()
    return BRepBuilderAPI_MakeFace(BRepBuilderAPI_MakeWire(curve, back).Wire(), True).Face()


def s_curve_sheet():
    """A sheet whose top edge is an S-shaped cubic the display sampler draws as one chord.

    y(t) = 1.5 t (1 - t) (1 - 2t), x = 3t: the chord's middle lies on the curve, so at a
    0.05 mm deflection GCPnts_QuasiUniformDeflection keeps two points and the drawn line is
    0.144 mm from the curve near x = 0.634 (as one Drone B-spline edge, reports/G2)."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeWire
    from OCC.Core.Geom import Geom_BezierCurve
    from OCC.Core.TColgp import TColgp_Array1OfPnt

    poles = TColgp_Array1OfPnt(1, 4)
    for index, point in enumerate([(0, 0, 0), (1, 0.5, 0), (2, -0.5, 0), (3, 0, 0)], 1):
        poles.SetValue(index, gp_Pnt(*point))
    corners = [(3, 0, 0), (3, -2, 0), (0, -2, 0), (0, 0, 0)]
    edges = [BRepBuilderAPI_MakeEdge(Geom_BezierCurve(poles)).Edge()] + [
        BRepBuilderAPI_MakeEdge(gp_Pnt(*a), gp_Pnt(*b)).Edge() for a, b in zip(corners, corners[1:])]
    return BRepBuilderAPI_MakeFace(BRepBuilderAPI_MakeWire(*edges).Wire(), True).Face()


def rotate_z(point, degrees, offset=(0, 0, 0)):
    angle = math.radians(degrees)
    x, y, z = point
    return [x * math.cos(angle) - y * math.sin(angle) + offset[0],
            x * math.sin(angle) + y * math.cos(angle) + offset[1], z + offset[2]]


class PointReferences(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        sources = cls.root / "sources"
        sources.mkdir()
        cls.payloads = {}
        for name, make in [("cube-10", cube), ("hollow-cylinder", hollow_cylinder),
                           ("filleted-block", filleted_block), ("bezier-sheet", bezier_sheet),
                           ("cube-10-rotated-translated", lambda: placed(cube(), 30, OFFSET))]:
            cls.payloads[name] = convert(write_step(make(), sources / f"{name}.step"), cls.root / "out" / f"{name}.json")
        angles = write_angle_assembly(sources / "analytic-angles.step")
        cls.payloads["analytic-angles"] = convert(angles, cls.root / "out" / "analytic-angles.json")
        # The same cube displayed with a coarse 0.3 mm deflection (tolerance 0.6 mm).
        cls.payloads["cube-coarse"] = convert(sources / "cube-10.step", cls.root / "out" / "cube-coarse.json",
                                              linear_deflection=0.3)
        # The Drone's 0.05 mm display deflection, on an edge the sampler under-draws.
        cls.payloads["s-curve-sheet"] = convert(write_step(s_curve_sheet(), sources / "s-curve-sheet.step"),
                                                cls.root / "out" / "s-curve-sheet.json", linear_deflection=0.05)
        cls.bundles = cls.root / "out" / "bundles"

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    # Request helpers -------------------------------------------------------------

    def part(self, name, index=0):
        payload = self.payloads[name]
        return payload, payload["shapes"]["parts"][index]

    def ref(self, name, kind, index, part=0):
        payload, part = self.part(name, part)
        return {"generation": payload["bundleId"], "partId": part["id"], "kind": kind, "index": index}

    def point(self, name, kind, index, point, snap, part=0):
        payload, part = self.part(name, part)
        return {"generation": payload["bundleId"], "partId": part["id"], "kind": "point",
                "entity": {"kind": kind, "index": index}, "point": list(point), "snap": snap}

    def request(self, name, operation, refs, **extra):
        bundle = self.payloads[name]["bundleId"]
        return {"contractVersion": 1, "bundleId": bundle, "generation": bundle, "operation": operation,
                "entities": refs, **extra}

    def inspect(self, name, refs, **extra):
        response = measure(self.bundles, self.request(name, "inspect", refs, **extra))
        json.dumps(response, allow_nan=False)
        self.assertTrue(response["ok"])
        return response, {row["id"]: row for row in response["results"]}

    def resolved(self, name, ref):
        response, rows = self.inspect(name, [ref])
        entity = response["entities"][0]
        self.assertEqual(entity["kind"], "point")
        self.assertEqual([rows[axis]["value"] for axis in "xyz"], entity["resolution"]["pointMm"])
        self.assertEqual(entity["anchor"], entity["resolution"]["pointMm"])
        return entity["resolution"]

    def refuse(self, name, operation, refs, code, text=None, **extra):
        with self.assertRaises(MeasurementError) as caught:
            measure(self.bundles, self.request(name, operation, refs, **extra))
        self.assertEqual(caught.exception.code, code, str(caught.exception))
        if text:
            self.assertIn(text, str(caught.exception))
        return caught.exception

    def assertHuman(self, error, ref):
        """Refusal wording: no internal ids, no non-finite numbers; the entity is structured."""
        text = str(error)
        self.assertNotIn(ref["partId"], text)
        self.assertNotIn("inf", text)
        self.assertNotIn("nan", text)
        self.assertEqual(error.entity, {"partId": ref["partId"], **ref["entity"]})

    def descriptors(self, name, kind, count, part=0):
        rows = []
        for start in range(0, count, 64):
            refs = [self.ref(name, kind, index, part) for index in range(start, min(count, start + 64))]
            rows.extend(measure(self.bundles, self.request(name, "references", refs))["references"])
        return rows

    def counts(self, name, part=0):
        payload, part = self.part(name, part)
        maps = entity_maps(self.bundles, payload)[part["id"]]
        return len(maps["face"]), len(maps["edge"]), len(maps["vertex"])

    def assertClose(self, actual, expected, tolerance=EXACT, message=None):
        self.assertEqual(len(actual), len(expected), message)
        self.assertLessEqual(math.dist(actual, expected), tolerance, f"{message}: {actual} != {expected}")

    def shape(self, name, kind, index, part=0):
        _, selected = resolve(self.bundles, self.request(name, "references", [self.ref(name, kind, index, part)]),
                              versioned=True)
        return selected[0][1]

    def on_shape(self, point, shape):
        distance = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(*point)).Vertex(), shape)
        distance.Perform()
        self.assertTrue(distance.IsDone())
        return distance.Value()

    # Exact snap kinds ------------------------------------------------------------

    def test_vertex_and_endpoint_snaps_resolve_to_the_exact_topology_vertex(self):
        for name in ("cube-10", "cube-10-rotated-translated"):
            payload, part = self.part(name)
            vertices = part["shape"]["obj_vertices"]
            nudge = [0.02, -0.03, 0.01]
            for index in range(8):
                exact = triple(vertices, index)
                resolution = self.resolved(name, self.point(name, "vertex", index,
                                                            [a + b for a, b in zip(exact, nudge)], "vertex"))
                self.assertEqual(resolution["pointMm"], exact)
                self.assertEqual(resolution["method"], "original-vertex")
                self.assertAlmostEqual(resolution["projectionDistanceMm"], math.hypot(*nudge), delta=1e-12)
            edges = self.descriptors(name, "edge", 12)
            snap = payload["snapGeometry"][part["id"]]
            for index, row in enumerate(edges):
                for slot in ("start", "end"):
                    exact = row["points"][slot]["value"]
                    resolution = self.resolved(name, self.point(name, "edge", index,
                                                                [n + 0.01 for n in exact], "endpoint"))
                    self.assertEqual(resolution["pointMm"], exact, f"{name} edge {index} {slot}")
                    self.assertEqual(resolution["endpoint"], slot)
                    self.assertEqual(resolution["method"], "oriented-topology-vertex")
                    vertex = snap["edgeVertices"][2 * index + (slot == "end")]
                    self.assertEqual(resolution["pointMm"], triple(vertices, vertex))

    def test_circle_centres_on_the_hollow_cylinder_are_exact(self):
        payload, part = self.part("hollow-cylinder")
        circles = payload["snapGeometry"][part["id"]]["edgeCircles"]
        self.assertEqual(len(circles), 4)
        for circle in circles:
            middle = triple(payload["snapGeometry"][part["id"]]["edgeMidpoints"], circle["edge"])
            expected = [0.0, 0.0, 70.0 if middle[2] > 35 else 0.0]  # independent: tube axis is Z
            resolution = self.resolved("hollow-cylinder",
                                       self.point("hollow-cylinder", "edge", circle["edge"], circle["centre"], "centre"))
            self.assertClose(resolution["pointMm"], expected, 1e-12, f"edge {circle['edge']}")
            self.assertEqual(resolution["pointMm"], circle["centre"])
            self.assertEqual(resolution["method"], "supporting-circle-centre")

    def test_centre_on_a_non_circle_edge_is_unavailable(self):
        payload, part = self.part("hollow-cylinder")
        circles = {row["edge"] for row in payload["snapGeometry"][part["id"]]["edgeCircles"]}
        seam = next(index for index in range(self.counts("hollow-cylinder")[1]) if index not in circles)
        middle = triple(payload["snapGeometry"][part["id"]]["edgeMidpoints"], seam)
        ref = self.point("hollow-cylinder", "edge", seam, middle, "centre")
        error = self.refuse("hollow-cylinder", "inspect", [ref], "unavailable", "the edge is not a true circle")
        self.assertHuman(error, ref)
        self.assertIsNone(error.reason)
        # The cube's straight edges have no centre either.
        self.refuse("cube-10", "inspect", [self.point("cube-10", "edge", 0, [0, 0, 5], "centre")],
                    "unavailable", "not a true circle")

    def test_midpoints_on_analytic_angles_are_half_trimmed_length(self):
        payload = self.payloads["analytic-angles"]
        for part_index, (part, degrees, row_y) in enumerate(zip(payload["shapes"]["parts"], (0, 0, 30, 90), (0, 12, 24, 36))):
            snap = payload["snapGeometry"][part["id"]]
            edges = self.descriptors("analytic-angles", "edge", len(snap["edgeMidpoints"]) // 3, part_index)
            for index, row in enumerate(edges):
                sent = triple(snap["edgeMidpoints"], index)
                resolution = self.resolved("analytic-angles",
                                           self.point("analytic-angles", "edge", index, sent, "midpoint", part_index))
                self.assertEqual(resolution["method"], "trimmed-half-arc-length")
                # Same code as the references service and G1's snap data.
                self.assertEqual(resolution["pointMm"], row["points"]["midpoint"]["value"])
                # Independent: a straight edge's half-length point is the mean of its ends.
                ends = [row["points"][slot]["value"] for slot in ("start", "end")]
                self.assertClose(resolution["pointMm"], [(a + b) / 2 for a, b in zip(*ends)], EXACT,
                                 f"{part['name']} edge {index}")
        # The 30-degree bar's long bottom edge from its placed origin: midpoint (10cos30, 24+10sin30, 0).
        bar = payload["shapes"]["parts"][2]
        expected = rotate_z([10, 0, 0], 30, (0, 24, 0))
        midpoints = payload["snapGeometry"][bar["id"]]["edgeMidpoints"]
        index = min(range(len(midpoints) // 3), key=lambda i: math.dist(triple(midpoints, i), expected))
        resolution = self.resolved("analytic-angles", self.point("analytic-angles", "edge", index,
                                                                 [n + 0.04 for n in expected], "midpoint", 2))
        self.assertClose(resolution["pointMm"], expected, EXACT, "30-degree bar midpoint")

    def test_midpoint_and_on_edge_on_a_non_uniform_bezier_edge(self):
        payload, part = self.part("bezier-sheet")
        edges = self.descriptors("bezier-sheet", "edge", self.counts("bezier-sheet")[1])
        index = next(i for i, row in enumerate(edges) if row["geometryType"] == "curve")
        expected = bezier_half_length_point()
        # The oracle discriminates: the parameter middle is far from the half-length point.
        self.assertGreater(math.dist(bezier(0.5), expected), 1)
        sent = triple(payload["snapGeometry"][part["id"]]["edgeMidpoints"], index)
        resolution = self.resolved("bezier-sheet", self.point("bezier-sheet", "edge", index, sent, "midpoint"))
        # Same code as the references service (card G2), so identical to its descriptor.
        self.assertEqual(resolution["pointMm"], edges[index]["points"]["midpoint"]["value"])
        self.assertClose(resolution["pointMm"], expected, 1e-8, "Bezier half-length midpoint")
        # On-edge: a point pushed off the curve along its normal projects back onto the curve.
        t = 0.3
        (ax, ay, _), (bx, by, _), (cx, cy, _) = BEZIER
        tangent = [(1 - t) * (bx - ax) + t * (cx - bx), (1 - t) * (by - ay) + t * (cy - by)]
        norm = math.hypot(*tangent)
        on_curve = bezier(t)
        pushed = [on_curve[0] - 0.04 * tangent[1] / norm, on_curve[1] + 0.04 * tangent[0] / norm, 0.02]
        resolution = self.resolved("bezier-sheet", self.point("bezier-sheet", "edge", index, pushed, "on-edge"))
        self.assertClose(resolution["pointMm"], on_curve, PROJECTED, "Bezier on-edge")
        self.assertAlmostEqual(resolution["projectionDistanceMm"], math.hypot(0.04, 0.02), delta=PROJECTED)

    def test_shared_midpoint_solver_is_exact_on_a_non_uniform_curve(self):
        """references.trimmed_midpoint passes its 1e-9 as a tolerance (it was once read as an
        initial guess, 8.6e-5 mm off here); the service descriptor and G1 snap data agree."""
        payload, part = self.part("bezier-sheet")
        edges = self.descriptors("bezier-sheet", "edge", self.counts("bezier-sheet")[1])
        index = next(i for i, row in enumerate(edges) if row["geometryType"] == "curve")
        self.assertClose(edges[index]["points"]["midpoint"]["value"], bezier_half_length_point(), 1e-8)
        self.assertEqual(triple(payload["snapGeometry"][part["id"]]["edgeMidpoints"], index),
                         edges[index]["points"]["midpoint"]["value"])

    def test_service_polyline_equals_the_drawn_edges(self):
        """Guard: for every fixture edge, the polyline an on-edge pick is judged against (spied on
        the real measure path) is exactly that edge's slice of shape.edges."""
        from unittest import mock
        from kyumi_cad_service import points
        real = points.edge_polyline
        used = []

        def spy(edge, deflection):
            result = real(edge, deflection)
            used.append(result[2])
            return result

        checked = 0
        with mock.patch.object(points, "edge_polyline", spy):
            for name, payload in self.payloads.items():
                for part_index, part in enumerate(payload["shapes"]["parts"]):
                    drawn, offset = part["shape"]["edges"], 0
                    for index, segments in enumerate(part["shape"]["segments_per_edge"]):
                        piece = [float(value) for value in drawn[offset:offset + 6 * segments]]
                        used.clear()
                        # The first drawn vertex lies on the curve, so the pick always resolves.
                        self.resolved(name, self.point(name, "edge", index, piece[:3], "on-edge", part_index))
                        self.assertEqual(len(used), 1)
                        polyline = used[0]
                        expected = [n for a, b in zip(polyline, polyline[1:]) for n in a + b]
                        # The drawn polyline is the service's: the same points, as Float32, moved from the definition
                        # within the copy-edge guard's 1e-6 mm (per-definition-work-units design Decision 3).
                        self.assertEqual(len(piece), len(expected), f"{name} {part['id']} edge {index}")
                        self.assertTrue(all(abs(a - b) <= 1e-6 + abs(b) * 2 ** -23 for a, b in zip(piece, expected)),
                                        f"{name} {part['id']} edge {index}")
                        offset += 6 * segments
                        checked += 1
                    self.assertEqual(offset, len(drawn))
        self.assertEqual(checked, sum(len(maps["edge"]) for payload in self.payloads.values()
                                      for maps in entity_maps(self.bundles, payload).values()))
        self.assertGreater(checked, 100)

    def test_perturbed_points_project_onto_the_true_circle_and_cylinder(self):
        payload, part = self.part("hollow-cylinder")
        faces, edges, _ = self.counts("hollow-cylinder")
        descriptors = self.descriptors("hollow-cylinder", "face", faces)
        outer = next(i for i, row in enumerate(descriptors)
                     if row["geometryType"] == "cylinder" and math.hypot(*row["anchorMm"][:2]) > 16)
        bore = next(i for i, row in enumerate(descriptors)
                    if row["geometryType"] == "cylinder" and math.hypot(*row["anchorMm"][:2]) < 16)
        top_outer = next(row["edge"] for row in payload["snapGeometry"][part["id"]]["edgeCircles"]
                         if abs(row["radius"] - 20) < EXACT and abs(row["centre"][2] - 70) < EXACT)
        for theta in (0.3, 1.7, 2.9, 4.4, 6.0):
            c, s = math.cos(theta), math.sin(theta)
            for face, radius, sent_radius in ((outer, 20, 20.04), (bore, 12, 11.95)):
                resolution = self.resolved("hollow-cylinder", self.point(
                    "hollow-cylinder", "face", face, [sent_radius * c, sent_radius * s, 33.3], "on-face"))
                self.assertClose(resolution["pointMm"], [radius * c, radius * s, 33.3], PROJECTED, f"face {face}")
                self.assertAlmostEqual(resolution["projectionDistanceMm"], abs(sent_radius - radius), delta=PROJECTED)
                self.assertEqual(resolution["method"], "nearest-point-on-bounded-face")
            resolution = self.resolved("hollow-cylinder", self.point(
                "hollow-cylinder", "edge", top_outer, [20.03 * c, 20.03 * s, 70.02], "on-edge"))
            self.assertClose(resolution["pointMm"], [20 * c, 20 * s, 70], PROJECTED, "top outer circle")
            self.assertEqual(resolution["method"], "nearest-point-on-trimmed-edge")
        # Trimmed: a point past the end of a seam line lands on its endpoint, not the infinite line.
        circles = {row["edge"] for row in payload["snapGeometry"][part["id"]]["edgeCircles"]}
        seam = next(index for index in range(edges) if index not in circles)
        seam_row = self.descriptors("hollow-cylinder", "edge", edges)[seam]
        top = max((seam_row["points"][slot]["value"] for slot in ("start", "end")), key=lambda p: p[2])
        resolution = self.resolved("hollow-cylinder", self.point(
            "hollow-cylinder", "edge", seam, [top[0], top[1], top[2] + 0.06], "on-edge"))
        self.assertClose(resolution["pointMm"], top, PROJECTED, "seam end")

    def test_display_points_project_within_tolerance_onto_the_brep(self):
        """Triangle centroids and polyline segment midpoints, as the viewer shows them."""
        for name in ("hollow-cylinder", "filleted-block", "cube-10-rotated-translated"):
            payload, part = self.part(name)
            bundle = payload["bundleId"]
            shape = part["shape"]
            faces, edges, _ = self.counts(name)
            refs = [self.ref(name, "face", i) for i in range(faces)] + [self.ref(name, "edge", i) for i in range(edges)]
            request = self.request(name, "references", refs)
            _, selected = resolve(self.bundles, request, minimum=1, maximum=len(refs), versioned=True)
            tolerance = tolerance_for_contract(payload["contract"])
            self.assertEqual(tolerance, 0.1)
            worst = 0.0
            triangle = 0
            for face, count in enumerate(shape["triangles_per_face"]):
                # Up to 4 triangles spread through each face.
                for t in sorted({triangle + k * count // 4 for k in range(4)}):
                    corners = [triple(shape["vertices"], shape["triangles"][3 * t + k]) for k in range(3)]
                    centroid = [sum(axis) / 3 for axis in zip(*corners)]
                    ref = self.point(name, "face", face, centroid, "on-face")
                    point, provenance = resolve_point(ref, selected[face][1], tolerance)
                    self.assertLess(self.on_shape(point, selected[face][1]), PROJECTED, f"{name} face {face}")
                    worst = max(worst, provenance["projectionDistanceMm"])
                triangle += count
            segment = 0
            for edge, count in enumerate(shape["segments_per_edge"]):
                for k in sorted({segment + j * count // 2 for j in range(2)}):
                    a, b = triple(shape["edges"], 2 * k), triple(shape["edges"], 2 * k + 1)
                    ref = self.point(name, "edge", edge, [(x + y) / 2 for x, y in zip(a, b)], "on-edge")
                    point, provenance = resolve_point(ref, selected[faces + edge][1], tolerance)
                    self.assertLess(self.on_shape(point, selected[faces + edge][1]), PROJECTED, f"{name} edge {edge}")
                    worst = max(worst, provenance["projectionDistanceMm"])
                segment += count
            # Display points sit within the display deflection, well inside the tolerance.
            self.assertLessEqual(worst, payload["contract"]["settings"]["linearDeflection"] * 1.01, name)
            self.assertEqual(bundle, request["bundleId"])

    def test_on_edge_tolerance_covers_an_under_drawn_edge(self):
        payload, part = self.part("s-curve-sheet")
        edges = self.descriptors("s-curve-sheet", "edge", self.counts("s-curve-sheet")[1])
        index = next(i for i, row in enumerate(edges) if row["geometryType"] == "curve")
        # The viewer draws this edge as a single chord from (0,0,0) to (3,0,0).
        self.assertEqual(part["shape"]["segments_per_edge"][index], 1)
        chord_point = [3 * (3 - math.sqrt(3)) / 6, 0.0, 0.0]
        resolution = self.resolved("s-curve-sheet", self.point("s-curve-sheet", "edge", index, chord_point, "on-edge"))
        self.assertGreater(resolution["projectionDistanceMm"], 0.1)  # the base tolerance alone would refuse it
        # Sampled at 1/4, 1/2, 3/4 of the chord: |y(1/4)| = 0.1406, just under the true 0.1443 maximum.
        self.assertAlmostEqual(resolution["displayDeviationMm"], 0.140625, delta=1e-9)
        self.assertLess(resolution["displayDeviationMm"], math.sqrt(3) / 12)
        self.assertAlmostEqual(resolution["toleranceMm"], 1.5 * resolution["displayDeviationMm"], delta=1e-12)
        self.assertLess(self.on_shape(resolution["pointMm"], self.shape("s-curve-sheet", "edge", index)), PROJECTED)
        # Still refused when clearly off the drawn line.
        self.refuse("s-curve-sheet", "inspect", [self.point("s-curve-sheet", "edge", index, [0.634, 0.4, 0], "on-edge")],
                    "invalid", "beyond the 0.211 mm tolerance")
        # Straight edges are drawn exactly: no widening. Faces keep the base tolerance.
        straight = next(i for i, row in enumerate(edges) if row["geometryType"] == "line")
        start = edges[straight]["points"]["start"]["value"]
        resolution = self.resolved("s-curve-sheet", self.point("s-curve-sheet", "edge", straight, start, "on-edge"))
        self.assertEqual((resolution["displayDeviationMm"], resolution["toleranceMm"]), (0.0, 0.1))
        resolution = self.resolved("s-curve-sheet", self.point("s-curve-sheet", "face", 0, [1, -1, 0.05], "on-face"))
        self.assertEqual(resolution["toleranceMm"], 0.1)
        self.assertNotIn("displayDeviationMm", resolution)

    def test_over_tolerance_points_are_rejected_with_a_reason(self):
        faces = self.descriptors("cube-10", "face", 6)
        top = next(i for i, row in enumerate(faces) if row["normal"]["direction"] == [0, 0, 1])
        accepted = self.resolved("cube-10", self.point("cube-10", "face", top, [5, 5, 10.09], "on-face"))
        self.assertAlmostEqual(accepted["projectionDistanceMm"], 0.09, delta=1e-9)
        self.assertEqual(accepted["toleranceMm"], 0.1)
        edges = self.descriptors("cube-10", "edge", 12)
        middle = edges[3]["points"]["midpoint"]["value"]
        cases = [
            # Just off the face: projected, so the distance is exact (no "at least").
            (self.point("cube-10", "face", top, [5, 5, 10.15], "on-face"),
             "The picked point is 0.15 mm from the face, beyond the 0.1 mm tolerance. Pick again."),
            # Far away: refused from the bounds before projecting, so a lower bound.
            (self.point("cube-10", "face", top, [5, 5, 60], "on-face"),
             "The picked point is at least 50 mm from the face, beyond the 0.1 mm tolerance. Pick again."),
            # Huge or overflowing distances never print a number.
            (self.point("cube-10", "edge", 0, [1e300, 0, 0], "on-edge"),
             "The picked point is far from the edge, beyond the 0.1 mm tolerance. Pick again."),
            (self.point("cube-10", "face", top, [1e308, 1e308, 1e308], "on-face"),
             "The picked point is far from the face, beyond the 0.1 mm tolerance. Pick again."),
            # Exact kinds use the sent point as a sanity check with the same tolerance.
            (self.point("cube-10", "edge", 3, [middle[0] + 0.2, middle[1], middle[2]], "midpoint"),
             "The picked point is 0.2 mm from the edge midpoint, beyond the 0.1 mm tolerance. Pick again."),
            (self.point("cube-10", "vertex", 0, [3, 0, 0], "vertex"),
             "The picked point is 3 mm from the vertex, beyond the 0.1 mm tolerance. Pick again."),
        ]
        for ref, message in cases:
            with self.subTest(ref=ref):
                error = self.refuse("cube-10", "inspect", [ref], "invalid")
                self.assertEqual(str(error), message)
                self.assertEqual(error.reason, "beyond-tolerance")
                self.assertHuman(error, ref)

    # Measurements ----------------------------------------------------------------

    def test_point_to_point_distance_and_signed_deltas_on_the_cube(self):
        faces = self.descriptors("cube-10", "face", 6)
        top = next(i for i, row in enumerate(faces) if row["normal"]["direction"] == [0, 0, 1])
        vertices = self.part("cube-10")[1]["shape"]["obj_vertices"]
        corner = next(i for i in range(8) if triple(vertices, i) == [0, 0, 0])
        a = self.point("cube-10", "vertex", corner, [0, 0, 0], "vertex")
        b = self.point("cube-10", "face", top, [5, 5, 10.03], "on-face")
        response, rows = self.inspect("cube-10", [a, b])
        self.assertAlmostEqual(rows["minimum_distance"]["value"], math.sqrt(150), delta=EXACT)
        self.assertEqual(rows["minimum_distance"]["points"], [[0, 0, 0], [5, 5, 10]])
        self.assertEqual([rows[f"delta_{axis}"]["value"] for axis in "xyz"], [5, 5, 10])
        self.assertNotIn("angle", rows)
        self.assertNotIn("vertex_distance", rows)
        self.assertTrue(any("a point has no direction" in note for note in response["notes"]))
        self.assertFalse(any("Centre distance" in note for note in response["notes"]))
        self.assertEqual([entity["resolution"]["snap"] for entity in response["entities"]], ["vertex", "on-face"])
        # The result names the projected point, not the sent one.
        self.assertNotIn([5, 5, 10.03], json.loads(json.dumps(response["results"]))[0]["points"])
        _, rows = self.inspect("cube-10", [b, a])
        self.assertEqual([rows[f"delta_{axis}"]["value"] for axis in "xyz"], [-5, -5, -10])

    def test_point_to_vertex_edge_and_face_use_the_minimum_distance_witness(self):
        faces = self.descriptors("cube-10", "face", 6)
        top = next(i for i, row in enumerate(faces) if row["normal"]["direction"] == [0, 0, 1])
        bottom = next(i for i, row in enumerate(faces) if row["normal"]["direction"] == [0, 0, -1])
        spot = self.point("cube-10", "face", top, [2, 3, 10.02], "on-face")
        _, rows = self.inspect("cube-10", [spot, self.ref("cube-10", "face", bottom)])
        self.assertAlmostEqual(rows["minimum_distance"]["value"], 10, delta=EXACT)
        self.assertClose(rows["minimum_distance"]["points"][0], [2, 3, 10])
        self.assertClose(rows["minimum_distance"]["points"][1], [2, 3, 0])
        vertices = self.part("cube-10")[1]["shape"]["obj_vertices"]
        far = next(i for i in range(8) if triple(vertices, i) == [10, 10, 0])
        _, rows = self.inspect("cube-10", [self.ref("cube-10", "vertex", far), spot])
        self.assertAlmostEqual(rows["minimum_distance"]["value"], math.sqrt(64 + 49 + 100), delta=EXACT)
        self.assertEqual([rows[f"delta_{axis}"]["value"] for axis in "xyz"], [-8, -7, 10])
        edges = self.descriptors("cube-10", "edge", 12)
        vertical = next(i for i, row in enumerate(edges)
                        if row["points"]["start"]["value"][:2] == row["points"]["end"]["value"][:2] == [0, 0])
        _, rows = self.inspect("cube-10", [spot, self.ref("cube-10", "edge", vertical)])
        self.assertAlmostEqual(rows["minimum_distance"]["value"], math.hypot(2, 3), delta=EXACT)
        self.assertClose(rows["minimum_distance"]["points"][1], [0, 0, 10])

    def test_circle_centre_to_edge_midpoint_on_the_tube(self):
        """V3-S10: centre to midpoint, with deltas that sum to the displacement."""
        payload, part = self.part("hollow-cylinder")
        snap = payload["snapGeometry"][part["id"]]
        top = next(row for row in snap["edgeCircles"]
                   if abs(row["centre"][2] - 70) < EXACT and abs(row["radius"] - 20) < EXACT)
        circles = {row["edge"] for row in snap["edgeCircles"]}
        seam = next(index for index in range(len(snap["edgeMidpoints"]) // 3) if index not in circles)
        middle = triple(snap["edgeMidpoints"], seam)
        _, rows = self.inspect("hollow-cylinder", [
            self.point("hollow-cylinder", "edge", top["edge"], top["centre"], "centre"),
            self.point("hollow-cylinder", "edge", seam, middle, "midpoint")])
        radius = math.hypot(*middle[:2])
        self.assertAlmostEqual(middle[2], 35, delta=EXACT)
        self.assertAlmostEqual(rows["minimum_distance"]["value"], math.hypot(radius, 35), delta=EXACT)
        deltas = [rows[f"delta_{axis}"]["value"] for axis in "xyz"]
        self.assertClose(deltas, [middle[0], middle[1], -35])
        start, end = rows["minimum_distance"]["points"]
        self.assertClose([a + d for a, d in zip(start, deltas)], end, 1e-12)
        # Centre to its own circle: the minimum distance is the radius.
        _, rows = self.inspect("hollow-cylinder", [
            self.point("hollow-cylinder", "edge", top["edge"], top["centre"], "centre"),
            self.ref("hollow-cylinder", "edge", top["edge"])])
        self.assertAlmostEqual(rows["minimum_distance"]["value"], 20, delta=PROJECTED)

    def test_rotated_translated_part_points_resolve_in_the_assembled_frame(self):
        faces = self.descriptors("cube-10-rotated-translated", "face", 6)
        top = next(i for i, row in enumerate(faces) if abs(row["normal"]["direction"][2] - 1) < 1e-12)
        expected = rotate_z([5, 5, 10], 30, OFFSET)
        resolution = self.resolved("cube-10-rotated-translated", self.point(
            "cube-10-rotated-translated", "face", top, [expected[0], expected[1], expected[2] + 0.05], "on-face"))
        self.assertClose(resolution["pointMm"], expected, PROJECTED)

    def test_single_point_with_a_frame_and_a_point_frame_origin(self):
        faces = self.descriptors("cube-10", "face", 6)
        top = next(i for i, row in enumerate(faces) if row["normal"]["direction"] == [0, 0, 1])
        edges = self.descriptors("cube-10", "edge", 12)
        x_edge = next(i for i, row in enumerate(edges)
                      if row["axis"]["available"] and abs(abs(row["axis"]["direction"][0]) - 1) < EXACT
                      and row["points"]["start"]["value"][2] == 10)
        vertices = self.part("cube-10")[1]["shape"]["obj_vertices"]
        corner = next(i for i in range(8) if triple(vertices, i) == [0, 0, 10])
        frame_refs = {"origin": self.ref("cube-10", "vertex", corner), "normal": self.ref("cube-10", "face", top),
                      "xDirection": self.ref("cube-10", "edge", x_edge)}
        spot = self.point("cube-10", "face", top, [4, 7, 10.01], "on-face")
        response, _ = self.inspect("cube-10", [spot], frameRefs=frame_refs)
        self.assertEqual(response["frame"]["originMm"], [0, 0, 10])
        local = {row["id"]: row for row in response["local"]["results"]}
        frame = response["frame"]
        # Local coordinates of the projected point [4, 7, 10], not of the sent [4, 7, 10.01].
        expected = [sum(a * b for a, b in zip([4, 7, 0], frame[axis])) for axis in ("xAxis", "yAxis", "zAxis")]
        self.assertClose([local[axis]["value"] for axis in "xyz"], expected)
        self.assertEqual([abs(n) for n in expected[:2]], [4, 7])
        self.assertEqual(local["x"]["pointsMm"], [expected])
        # The frame origin itself may be a point reference.
        centre = self.point("cube-10", "face", top, [5, 5, 10.02], "on-face")
        frame = measure(self.bundles, self.request("cube-10", "reference_frame", None,
                                                   frameRefs={**frame_refs, "origin": centre}))["frame"]
        self.assertClose(frame["originMm"], [5, 5, 10])
        self.assertEqual(frame["originResolution"]["snap"], "on-face")
        self.assertEqual(frame["zAxis"], [0, 0, 1])
        # Normal and X direction must stay original refs.
        self.refuse("cube-10", "reference_frame", None, "unsupported", "Frame needs",
                    frameRefs={**frame_refs, "normal": centre})

    # Refusals and validation -----------------------------------------------------

    def test_bundle_errors_win_over_malformed_point_refs_as_for_plain_refs(self):
        """Bundle id, contract version, generation and unknown-bundle errors are identical whether
        the entities are plain refs, a malformed point ref, or too many point refs."""
        good = self.point("cube-10", "face", 0, [0, 5, 5], "on-face")
        plain = [self.ref("cube-10", "face", 0)]
        malformed = [dict(good, snap="nearest")]
        base = self.request("cube-10", "inspect", plain)
        faults = [{"bundleId": "not-hex"}, {"bundleId": "0" * 64, "generation": "0" * 64},
                  {"contractVersion": 2}, {"contractVersion": True}, {"generation": "old"}, {"generation": None}]
        for fault in faults + [{"drop": "generation"}]:
            with self.subTest(fault=fault):
                outcomes = []
                for entities in (plain, malformed, [good] * 3):
                    request = {**base, **fault, "entities": entities}
                    request.pop("drop", None)
                    if fault.get("drop"):
                        del request[fault["drop"]]
                    with self.assertRaises(MeasurementError) as caught:
                        measure(self.bundles, request)
                    outcomes.append((caught.exception.code, str(caught.exception)))
                self.assertEqual(len(set(outcomes)), 1, outcomes)
                self.assertIn(outcomes[0][0], ("invalid", "stale"))
        # Refusing operations keep the same precedence.
        with self.assertRaises(MeasurementError) as caught:
            measure(self.bundles, {**self.request("cube-10", "angle", [good, good]), "generation": "old"})
        self.assertEqual(caught.exception.code, "stale")
        # With a sound bundle the point's own error is reported.
        self.refuse("cube-10", "inspect", malformed, "invalid", "Unknown snap kind")

    def test_kernel_failures_are_unavailable_and_name_the_entity(self):
        from unittest import mock
        from kyumi_cad_service import points
        faces = self.descriptors("cube-10", "face", 6)
        top = next(i for i, row in enumerate(faces) if row["normal"]["direction"] == [0, 0, 1])
        ref = self.point("cube-10", "face", top, [5, 5, 10.02], "on-face")
        for target in ("BRepExtrema_DistShapeShape", "box_gap"):
            with self.subTest(target=target), \
                    mock.patch.object(points, target, side_effect=RuntimeError("Standard_Failure")):
                error = self.refuse("cube-10", "inspect", [ref], "unavailable",
                                    "The point could not be resolved on the face (geometry kernel error).")
                self.assertHuman(error, ref)
        edge_ref = self.point("cube-10", "edge", 3, [0, 0, 0], "midpoint")
        with mock.patch.object(points, "trimmed_midpoint", side_effect=RuntimeError("Standard_Failure")):
            error = self.refuse("cube-10", "inspect", [edge_ref], "unavailable", "The edge midpoint could not be computed.")
            self.assertHuman(error, edge_ref)

    def test_worker_json_carries_reason_and_entity(self):
        import subprocess

        faces = self.descriptors("cube-10", "face", 6)
        top = next(i for i, row in enumerate(faces) if row["normal"]["direction"] == [0, 0, 1])
        ref = self.point("cube-10", "face", top, [5, 5, 10.15], "on-face")
        result = subprocess.run([sys.executable, "-m", "kyumi_cad_service.measure", str(self.bundles)],
                                input=json.dumps(self.request("cube-10", "inspect", [ref])),
                                capture_output=True, text=True, timeout=60, cwd=PARENT)
        payload = json.loads(result.stdout)
        self.assertEqual(payload, {"ok": False, "code": "invalid", "reason": "beyond-tolerance",
                                   "entity": {"partId": ref["partId"], "kind": "face", "index": top},
                                   "error": "The picked point is 0.15 mm from the face, beyond the 0.1 mm tolerance. "
                                            "Pick again."})
        # Other refusals keep the plain {ok, code, error} shape.
        result = subprocess.run([sys.executable, "-m", "kyumi_cad_service.measure", str(self.bundles)],
                                input=json.dumps(self.request("cube-10", "inspect", [dict(ref, snap="x")])),
                                capture_output=True, text=True, timeout=60, cwd=PARENT)
        self.assertEqual(set(json.loads(result.stdout)), {"ok", "code", "error"})


    def test_angles_and_other_operations_refuse_points_with_a_reason(self):
        spot = self.point("cube-10", "face", 0, [0, 5, 5], "on-face")
        plain = self.ref("cube-10", "face", 1)
        self.refuse("cube-10", "angle", [spot, plain], "unsupported", "Angles are unavailable for points")
        for operation in ("references", "aggregate_area"):
            self.refuse("cube-10", operation, [spot], "unsupported", f"not by {operation}")
        # Legacy (unversioned) requests keep rejecting unknown kinds as before.
        payload = self.payloads["cube-10"]
        with self.assertRaises(MeasurementError) as caught:
            measure(self.bundles, {"bundleId": payload["bundleId"], "operation": "inspect",
                                   "entities": [spot]})
        self.assertEqual(caught.exception.code, "invalid")
        # Plain refs are unaffected by the new path.
        _, rows = self.inspect("cube-10", [self.ref("cube-10", "face", 0), plain])
        self.assertIn("angle", rows)

    def test_malformed_point_references_are_rejected(self):
        good = self.point("cube-10", "face", 0, [0, 5, 5], "on-face")
        self.resolved("cube-10", good)
        cases = [
            (dict(good, extra=1), "invalid", "Invalid point reference shape"),
            ({k: v for k, v in good.items() if k != "snap"}, "invalid", "Invalid point reference shape"),
            (dict(good, snap="nearest"), "invalid", "Unknown snap kind"),
            (dict(good, snap=None), "invalid", "Unknown snap kind"),
            (dict(good, snap="on-edge"), "invalid", "requires entity kind edge"),
            (dict(good, snap="vertex"), "invalid", "requires entity kind vertex"),
            (dict(good, entity={"kind": "face"}), "invalid", "{kind, index}"),
            (dict(good, entity=[0]), "invalid", "{kind, index}"),
            (dict(good, entity={"kind": "solid", "index": 0}), "invalid", "vertex, edge or face"),
            (dict(good, entity={"kind": "face", "index": True}), "invalid", "zero-based integer"),
            (dict(good, entity={"kind": "face", "index": -1}), "invalid", "zero-based integer"),
            (dict(good, entity={"kind": "face", "index": 1.0}), "invalid", "zero-based integer"),
            (dict(good, entity={"kind": "face", "index": 99}), "invalid", "outside the retained map"),
            (dict(good, point=[0, 5]), "invalid", "three finite"),
            (dict(good, point=[0, 5, 5, 1]), "invalid", "three finite"),
            (dict(good, point=[0, 5, float("nan")]), "invalid", "three finite"),
            (dict(good, point=[0, 5, float("inf")]), "invalid", "three finite"),
            (dict(good, point=[0, 5, True]), "invalid", "three finite"),
            (dict(good, point=[0, 5, "5"]), "invalid", "three finite"),
            (dict(good, point=[0, 5, 10 ** 400]), "invalid", "three finite"),
            (dict(good, point={"x": 0}), "invalid", "three finite"),
            (dict(good, partId="/model/unknown"), "invalid", "Invalid entity reference"),
            (dict(good, generation="0" * 64), "stale", "no longer matches"),
        ]
        for bad, code, text in cases:
            with self.subTest(bad=bad):
                self.refuse("cube-10", "inspect", [bad], code, text)
        # Stale request generation and too many references behave as today.
        bundle = self.payloads["cube-10"]["bundleId"]
        with self.assertRaises(MeasurementError) as caught:
            measure(self.bundles, {**self.request("cube-10", "inspect", [good]), "generation": "old"})
        self.assertEqual(caught.exception.code, "stale")
        self.refuse("cube-10", "inspect", [good] * 3, "invalid", "Select 1 to 2")
        self.assertEqual(bundle, good["generation"])

    def test_tolerance_rule_and_request_size(self):
        self.assertEqual(tolerance_for_contract({"settings": {"linearDeflection": 0.05}}), 0.1)
        self.assertEqual(tolerance_for_contract({"settings": {"linearDeflection": 0.2}}), 0.4)
        for contract in (None, {}, {"settings": {}}, {"settings": {"linearDeflection": True}},
                         {"settings": {"linearDeflection": float("nan")}}, {"settings": {"linearDeflection": -1}}):
            self.assertEqual(tolerance_for_contract(contract), 0.1, contract)
        # A coarser display deflection widens the tolerance and the provenance states it.
        self.assertNotEqual(self.payloads["cube-coarse"]["bundleId"], self.payloads["cube-10"]["bundleId"])
        vertex = triple(self.part("cube-coarse")[1]["shape"]["obj_vertices"], 0)
        resolution = self.resolved("cube-coarse", self.point("cube-coarse", "vertex", 0,
                                                             [vertex[0] + 0.5, vertex[1], vertex[2]], "vertex"))
        self.assertEqual(resolution["toleranceMm"], 0.6)
        self.refuse("cube-coarse", "inspect", [self.point("cube-coarse", "vertex", 0,
                                                          [vertex[0] + 0.7, vertex[1], vertex[2]], "vertex")],
                    "invalid", "beyond the 0.6 mm tolerance")
        # Two point refs plus a frame stay far below the unchanged 16 KiB measure limit.
        spot = self.point("cube-10", "face", 0, [-1.2345678901234567, 5.123456789012345, 5.987654321098765], "on-face")
        request = self.request("cube-10", "inspect", [spot, dict(spot, snap="on-face")],
                               frameRefs={"origin": spot, "normal": self.ref("cube-10", "face", 0),
                                          "xDirection": self.ref("cube-10", "edge", 0)})
        self.assertLess(len(json.dumps(request).encode()), 2048)

    def test_contract_scan_is_verified_by_the_bundle_id(self):
        from kyumi_cad_service import points
        payload = self.payloads["cube-10"]
        bundle, contract = payload["bundleId"], payload["contract"]
        self.assertEqual(points.scanned_contract(self.bundles, bundle), contract)
        # A decoy "contract" object earlier in the file is skipped: only the one hashing to the id counts.
        directory = self.root / "scan" / bundle
        directory.mkdir(parents=True)
        decoy = {"linearDeflection": 9, "settings": {"linearDeflection": 9}}
        (directory / "manifest.json").write_text(json.dumps(
            {"bundleId": bundle, "note": {"contract": decoy}, "contract": contract, "parts": {}}))
        self.assertEqual(points.scanned_contract(self.root / "scan", bundle), contract)
        (directory / "manifest.json").write_text(json.dumps({"bundleId": bundle, "contract": decoy}))
        self.assertIsNone(points.scanned_contract(self.root / "scan", bundle))
        self.assertIsNone(points.scanned_contract(self.root / "missing", bundle))
        # No verifiable copy: the tolerance comes from the full validated manifest instead.
        coarse = self.payloads["cube-coarse"]["bundleId"]
        points._displays.pop(coarse, None)
        original = points.scanned_contract
        points.scanned_contract = lambda root, bundle_id: None
        try:
            self.assertEqual(points.bundle_display(self.bundles, self.request("cube-coarse", "inspect", [])),
                             (0.6, 0.3))
        finally:
            points.scanned_contract = original
            points._displays.pop(coarse, None)

    def test_health_advertises_point_references(self):
        from kyumi_cad_service import app
        handler = app.Handler.__new__(app.Handler)
        handler.path = "/api/health"
        replies = []
        handler.reply = lambda code, payload: replies.append((code, payload))
        handler.do_GET()
        operations = replies[0][1]["capabilities"]["operations"]
        self.assertIn("point_reference_v1", operations)
        self.assertIn("inspect_v1", operations)



def write_occurrences(path, shape, placements):
    """One XCAF definition placed several times: placements are (axis direction, degrees, offset)."""
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPCAFControl import STEPCAFControl_Writer
    from OCC.Core.TDocStd import TDocStd_Document
    from OCC.Core.TopLoc import TopLoc_Location
    from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool
    from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Trsf, gp_Vec

    doc = TDocStd_Document("occurrences")
    shapes = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    definition = shapes.AddShape(shape, False)
    root = shapes.NewShape()
    for axis, degrees, offset in placements:
        transform = gp_Trsf()
        transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(*axis)), math.radians(degrees))
        transform.SetTranslationPart(gp_Vec(*offset))
        shapes.AddComponent(root, definition, TopLoc_Location(transform))
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    if not writer.Transfer(doc) or writer.Write(str(path)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {path}")
    return path


class InstancedCopies(unittest.TestCase):
    """per-definition-work-units: a copy drawn as an instance of its definition's head is picked on its own B-rep."""

    @classmethod
    def setUpClass(cls):
        from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakePrism
        from OCC.Core.gp import gp_Vec
        from kyumi_cad_service.display_format import read_display

        cls.temp = tempfile.TemporaryDirectory()
        root = Path(cls.temp.name)
        prism = BRepPrimAPI_MakePrism(s_curve_sheet(), gp_Vec(0, 0, 1)).Shape()
        sources = {"s-curve": write_occurrences(root / "s-curve.step", prism, [((0, 0, 1), 0, (0, 0, 0)),
                                                                              ((0, 0, 1), 90, (20, 5, 3))]),
                   "cylinders": write_occurrences(root / "cylinders.step", hollow_cylinder(),
                                                  [((0, 0, 1), 0, (0, 0, 0)), ((1, 2, 3), 37, (150, -20, 9))])}
        cls.payloads, cls.displays = {}, {}
        for name, source in sources.items():
            target = root / "out" / f"{name}.kcb"
            cls.payloads[name] = convert(source, target, linear_deflection=0.05)
            cls.displays[name] = read_display(target)
            header = json.loads(target.read_bytes()[8:8 + int.from_bytes(target.read_bytes()[4:8], "little")])
            assert header["payload"]["shapes"]["parts"][1]["shape"]["instance"]["of"] == 0, name
        cls.bundles = root / "out" / "bundles"

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def request(self, name, operation, refs):
        bundle = self.payloads[name]["bundleId"]
        return {"contractVersion": 1, "bundleId": bundle, "generation": bundle, "operation": operation, "entities": refs}

    def point(self, name, kind, index, point):
        bundle = self.payloads[name]["bundleId"]
        return {"generation": bundle, "partId": "/model/solid-2", "kind": "point", "entity": {"kind": kind, "index": index},
                "point": [float(value) for value in point], "snap": f"on-{kind}"}

    def test_an_on_edge_pick_on_an_instanced_s_curve_edge_is_accepted(self):
        bundle = self.payloads["s-curve"]["bundleId"]
        maps = entity_maps(self.bundles, self.payloads["s-curve"])["/model/solid-2"]
        refs = [{"generation": bundle, "partId": "/model/solid-2", "kind": "edge", "index": i} for i in range(len(maps["edge"]))]
        rows = measure(self.bundles, self.request("s-curve", "references", refs))["references"]
        index = next(i for i, row in enumerate(rows) if row["geometryType"] == "curve")
        shape = self.displays["s-curve"]["shapes"]["parts"][1]["shape"]  # baked from the head, as the viewer draws it
        self.assertEqual(shape["segments_per_edge"][index], 1)  # drawn as one chord, like the head's
        start = sum(shape["segments_per_edge"][:index])
        a, b = triple(shape["edges"], 2 * start), triple(shape["edges"], 2 * start + 1)
        chord_point = [p + (3 - math.sqrt(3)) / 6 * (q - p) for p, q in zip(a, b)]
        response = measure(self.bundles, self.request("s-curve", "inspect", [self.point("s-curve", "edge", index, chord_point)]))
        self.assertTrue(response["ok"])
        resolution = response["entities"][0]["resolution"]
        self.assertGreater(resolution["projectionDistanceMm"], 0.1)  # accepted by the drawn polyline's own deviation
        self.assertAlmostEqual(resolution["displayDeviationMm"], 0.140625, delta=1e-6)

    def test_display_points_project_within_the_deflection_on_moved_meshes(self):
        payload = self.payloads["cylinders"]
        maps = entity_maps(self.bundles, payload)["/model/solid-2"]
        faces, edges = len(maps["face"]), len(maps["edge"])
        bundle = payload["bundleId"]
        refs = ([{"generation": bundle, "partId": "/model/solid-2", "kind": "face", "index": i} for i in range(faces)]
                + [{"generation": bundle, "partId": "/model/solid-2", "kind": "edge", "index": i} for i in range(edges)])
        _, selected = resolve(self.bundles, self.request("cylinders", "references", refs), minimum=1,
                              maximum=len(refs), versioned=True)
        tolerance = tolerance_for_contract(payload["contract"])
        shape = self.displays["cylinders"]["shapes"]["parts"][1]["shape"]
        worst, triangle = 0.0, 0
        for face, count in enumerate(shape["triangles_per_face"]):
            for t in sorted({triangle + k * count // 4 for k in range(4)}):
                corners = [triple(shape["vertices"], shape["triangles"][3 * t + k]) for k in range(3)]
                point, provenance = resolve_point(self.point("cylinders", "face", face, [sum(axis) / 3 for axis in zip(*corners)]),
                                                  selected[face][1], tolerance)
                worst = max(worst, provenance["projectionDistanceMm"])
            triangle += count
        segment = 0
        for edge, count in enumerate(shape["segments_per_edge"]):
            for k in sorted({segment + j * count // 2 for j in range(2)}):
                a, b = triple(shape["edges"], 2 * k), triple(shape["edges"], 2 * k + 1)
                point, provenance = resolve_point(self.point("cylinders", "edge", edge, [(x + y) / 2 for x, y in zip(a, b)]),
                                                  selected[faces + edge][1], tolerance)
                worst = max(worst, provenance["projectionDistanceMm"])
            segment += count
        # The copy's drawn points sit within the display deflection of its own B-rep (Float32 rounding included).
        self.assertLessEqual(worst, payload["contract"]["settings"]["linearDeflection"] * 1.01)


if __name__ == "__main__":
    unittest.main()
