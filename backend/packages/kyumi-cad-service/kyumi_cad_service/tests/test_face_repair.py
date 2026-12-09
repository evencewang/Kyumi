"""repair-untessellated-cad-faces: a part whose read still has a face without a triangulation after the mesher's two
passes is retried before it is refused (definition_units.tessellate, exact_seams, retry_empty_faces).

The cone fault is reproduced on a cone OCCT makes itself, with its seam's two 2D lines one rounding step off the V
axis, as OCCT's own STEP reader builds them for a file without pcurves: in memory, and through a STEP file. The second
triangulator's pass is checked on a disc (the switch is read, for that one mesher) and by its control flow; the faces
that need it are in the file the change was made for, checked by
verification/repair-untessellated-cad-faces/repaired_faces.py (design Verification)."""

import math
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from OCC.Core.BRep import BRep_Builder, BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeWire
from OCC.Core.BRepCheck import BRepCheck_Analyzer
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone
from OCC.Core.BRepTools import BRepTools_ReShape, BRepTools_WireExplorer
from OCC.Core.Geom2d import Geom2d_Line
from OCC.Core.GeomAbs import GeomAbs_Cone
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_FORWARD, TopAbs_REVERSED, TopAbs_WIRE
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import TopoDS_Face, TopoDS_Wire, topods
from OCC.Core.gp import gp_Ax2, gp_Circ, gp_Dir, gp_Dir2d, gp_Pnt, gp_Pnt2d

from kyumi_cad_service import basis, convert as converter, definition_units as units
from kyumi_cad_service.display_format import read_display
from kyumi_cad_service.geometry import entities
from kyumi_cad_service.tests.test_part_geometry import write_step

LINEAR, ANGULAR = 0.05, basis.ANGULAR_DEFLECTION
ROUNDING_STEP = 2.220446049250313e-16  # of 1.0: how far OCCT's STEP reader leaves a seam's direction off the V axis
BASE_RADIUS, TOP_RADIUS, HEIGHT = 6.0, 2.0, 10.0
CONE_AREA = math.pi * (BASE_RADIUS + TOP_RADIUS) * math.hypot(HEIGHT, BASE_RADIUS - TOP_RADIUS)


def cone_face(shape):
    return next(face for face in map(topods.Face, entities(shape, TopAbs_FACE))
                if BRepAdaptor_Surface(face).GetType() == GeomAbs_Cone)


def seam(shape):
    """The cone face's seam: (the edge in its forward use, the surface, its location, its two 2D lines: the forward
    use's, then the reversed use's)."""
    face = cone_face(shape)
    location = TopLoc_Location()
    surface = BRep_Tool.Surface(face, location)
    for item in entities(face, TopAbs_EDGE):
        edge = topods.Edge(item)
        if BRep_Tool.IsClosed(edge, face):
            forward = topods.Edge(edge.Oriented(TopAbs_FORWARD))
            lines = [Geom2d_Line.DownCast(BRep_Tool.CurveOnSurface(oriented, surface, location)[0])
                     for oriented in (forward, topods.Edge(edge.Oriented(TopAbs_REVERSED)))]
            return forward, surface, location, lines
    raise AssertionError("the cone face has no seam")


def seam_directions(shape):
    return [(line.Direction().X(), line.Direction().Y()) for line in seam(shape)[3]]


def exact(directions):
    """Both of a seam's 2D lines run exactly along V."""
    return all(u == 0.0 and abs(v) == 1.0 for u, v in directions)


def tilt_seam(shape, tilt):
    """Both 2D lines of the cone's seam with the unit direction (tilt, +-1), through their own points."""
    forward, surface, location, lines = seam(shape)
    tilted = [Geom2d_Line(gp_Pnt2d(line.Location().X(), line.Location().Y()),
                          gp_Dir2d(tilt, 1.0 if line.Direction().Y() > 0 else -1.0)) for line in lines]
    BRep_Builder().UpdateEdge(forward, tilted[0], tilted[1], surface, location, BRep_Tool.Tolerance(forward))


def seam_forward_first(solid):
    """The solid with its cone face's wire rebuilt to start two edges later, so the wire meets the seam's forward use
    first, as a wire read from STEP does. The fault needs that order: the frustum as OCCT makes it meshes even with a
    tilted seam."""
    face = cone_face(solid)
    explorer, edges = BRepTools_WireExplorer(topods.Wire(next(iter(entities(face, TopAbs_WIRE)))), face), []
    while explorer.More():
        edges.append(topods.Edge(explorer.Current()))
        explorer.Next()
    builder, wire, rebuilt, location = BRep_Builder(), TopoDS_Wire(), TopoDS_Face(), TopLoc_Location()
    builder.MakeWire(wire)
    for edge in edges[2:] + edges[:2]:
        builder.Add(wire, edge)
    wire.Closed(True)
    builder.MakeFace(rebuilt, BRep_Tool.Surface(face, location), location, BRep_Tool.Tolerance(face))
    builder.Add(rebuilt, wire)
    rebuilt.Orientation(face.Orientation())
    reshape = BRepTools_ReShape()
    reshape.Replace(face, rebuilt)
    return reshape.Apply(solid)


def frustum():
    return BRepPrimAPI_MakeCone(BASE_RADIUS, TOP_RADIUS, HEIGHT).Shape()


def faulty_cone(tilt=ROUNDING_STEP):
    """A valid frustum whose cone face OCCT 7.9.3's mesher leaves without a triangulation."""
    solid = seam_forward_first(frustum())
    tilt_seam(solid, tilt)
    return solid


def disc(radius=10.0):
    circle = gp_Circ(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), radius)
    return BRepBuilderAPI_MakeFace(BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(circle).Edge()).Wire(), True).Face()


def mesh_arrays(face):
    """(nodes (n,3) float64, triangles (m,3) zero-based) of a face's triangulation; the fixtures have no location."""
    triangulation = BRep_Tool.Triangulation(face, TopLoc_Location())
    return (triangulation.MapNodeArray().to_numpy_array().reshape(-1, 3).astype(np.float64),
            triangulation.MapTriangleArray().to_numpy_array().reshape(-1, 3) - 1)


def mesh_area(face):
    nodes, triangles = mesh_arrays(face)
    a, b, c = nodes[triangles[:, 0]], nodes[triangles[:, 1]], nodes[triangles[:, 2]]
    return float(np.linalg.norm(np.cross(b - a, c - a), axis=1).sum() / 2)


def without_retries(shape, linear, angular):
    return False


class ConeSeam(unittest.TestCase):
    def test_the_mesher_alone_leaves_the_cone_face_empty(self):
        # The fixture's reason to exist. If this fails after a kernel change, OCCT meshes such a cone by itself.
        solid = faulty_cone()
        self.assertTrue(BRepCheck_Analyzer(solid).IsValid())
        with mock.patch.object(units, "retry_empty_faces", without_retries):
            self.assertFalse(units.tessellate(solid, LINEAR, ANGULAR))
        self.assertIsNone(BRep_Tool.Triangulation(cone_face(solid), TopLoc_Location()))
        # The other faces were meshed: only the cone is empty.
        self.assertEqual([BRep_Tool.Triangulation(face, TopLoc_Location()) is None
                          for face in map(topods.Face, entities(solid, TopAbs_FACE))].count(True), 1)

    def test_the_retry_meshes_the_cone_once_its_seam_is_exact(self):
        solid = faulty_cone()
        self.assertTrue(units.tessellate(solid, LINEAR, ANGULAR))
        self.assertTrue(units.triangulated(solid))
        self.assertTrue(exact(seam_directions(solid)))
        # A sound drawing of the face, not just some triangles: chords lie inside the cone, so a little under.
        area = mesh_area(cone_face(solid))
        self.assertLess(area, CONE_AREA)
        self.assertGreater(area, CONE_AREA * 0.99)

    def test_the_seam_pass_leaves_the_other_faces_as_the_first_pass_made_them(self):
        refused, repaired = faulty_cone(), faulty_cone()
        with mock.patch.object(units, "retry_empty_faces", without_retries):
            units.tessellate(refused, LINEAR, ANGULAR)
        units.tessellate(repaired, LINEAR, ANGULAR)
        compared = 0
        for before, after in zip(map(topods.Face, entities(refused, TopAbs_FACE)),
                                 map(topods.Face, entities(repaired, TopAbs_FACE))):
            if BRep_Tool.Triangulation(before, TopLoc_Location()) is None:
                continue
            for first, second in zip(mesh_arrays(before), mesh_arrays(after)):
                self.assertTrue(np.array_equal(first, second))
            compared += 1
        self.assertEqual(compared, 2)

    def test_exact_seams_changes_only_a_seam_that_is_off_by_rounding_on_an_empty_cone(self):
        # Off by one rounding step, either way: made exact, each line through its own point; then nothing to change.
        for tilt in (ROUNDING_STEP, -ROUNDING_STEP):
            solid = faulty_cone(tilt)
            before = [(line.Location().X(), line.Location().Y()) for line in seam(solid)[3]]
            self.assertEqual([direction[0] for direction in seam_directions(solid)], [tilt, tilt])
            self.assertTrue(units.exact_seams(solid))
            self.assertTrue(exact(seam_directions(solid)))
            for line, (u, v) in zip(seam(solid)[3], before):
                self.assertAlmostEqual(line.Location().X(), u, delta=1e-12)
                self.assertEqual(line.Location().Y(), v)
            self.assertFalse(units.exact_seams(solid))
        # Exact already (the frustum as made): left alone.
        made = seam_forward_first(frustum())
        self.assertTrue(exact(seam_directions(made)))
        self.assertFalse(units.exact_seams(made))
        # Off by more than rounding: not this fault, left alone.
        far = faulty_cone(1e-6)
        self.assertFalse(units.exact_seams(far))
        self.assertAlmostEqual(seam_directions(far)[0][0], 1e-6, delta=1e-12)
        # A cone that has its triangulation is never touched, tilted or not.
        meshed = seam_forward_first(frustum())
        self.assertTrue(units.tessellate(meshed, LINEAR, ANGULAR))
        tilt_seam(meshed, ROUNDING_STEP)
        self.assertFalse(units.exact_seams(meshed))
        self.assertEqual(seam_directions(meshed)[0][0], ROUNDING_STEP)


class ConeSeamThroughStep(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        # The STEP writer keeps no pcurve the reader uses: the reader builds the tilted seam again.
        self.source = write_step(faulty_cone(), self.root / "cone.step")

    def test_the_file_is_refused_without_the_retries_and_converts_with_them(self):
        with mock.patch.object(units, "retry_empty_faces", without_retries):
            with self.assertRaisesRegex(ValueError, "^A face could not be tessellated$"):
                converter.convert(str(self.source), self.root / "refused" / "display.bin")
        payload = converter.convert(str(self.source), self.root / "converted" / "display.bin")
        self.assertEqual(payload["skippedGeometry"], [])
        self.assertTrue(payload["validation"]["isValid"])
        [part] = read_display(self.root / "converted" / "display.bin")["shapes"]["parts"]
        shape = part["shape"]
        self.assertEqual(list(shape["face_types"]).count(int(GeomAbs_Cone)), 1)
        self.assertTrue(all(count > 0 for count in shape["triangles_per_face"]))
        self.assertEqual(sum(shape["triangles_per_face"]), payload["stats"]["triangles"])


class Passes(unittest.TestCase):
    def setUp(self):
        # The triangulator variable starts unset, and whatever a test leaves in the environment is taken out again.
        environment = mock.patch.dict(os.environ)
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop(units.MESH_ALGO, None)

    def recording_mesher(self, made, complete_after=None):
        """A stand-in for the mesher that records the triangulator variable at each making, and a `triangulated`
        that turns true once `complete_after` meshers were made (never, when None). The ladder after the retries
        (harden-cad-conversion) is a no-op here, so these tests record the retries' own passes; it has its own tests."""

        class Mesher:
            def __init__(self, shape, linear, relative, angular, parallel):
                made.append(os.environ.get(units.MESH_ALGO))

            def Perform(self):
                made.append("second pass")

        def triangulated(shape):
            return complete_after is not None and len(made) >= complete_after

        return mock.patch.multiple(units, BRepMesh_IncrementalMesh=Mesher, triangulated=triangulated,
                                   rescue_empty_faces=lambda shape, linear, angular: None)

    def test_a_part_that_meshes_at_once_takes_one_pass(self):
        made = []
        real = units.BRepMesh_IncrementalMesh

        def counting(*arguments):
            made.append(os.environ.get(units.MESH_ALGO))
            return real(*arguments)

        with mock.patch.object(units, "BRepMesh_IncrementalMesh", counting), \
                mock.patch.object(units, "retry_empty_faces") as retry, \
                mock.patch.object(units, "exact_seams") as seams:
            self.assertTrue(units.tessellate(BRepPrimAPI_MakeBox(10, 20, 30).Shape(), LINEAR, ANGULAR))
        self.assertEqual(made, [None])
        retry.assert_not_called()
        seams.assert_not_called()

    def test_a_part_the_second_pass_completes_takes_no_retry(self):
        made = []
        with self.recording_mesher(made, complete_after=2), mock.patch.object(units, "retry_empty_faces") as retry:
            self.assertTrue(units.tessellate(object(), LINEAR, ANGULAR))
        self.assertEqual(made, [None, "second pass"])
        retry.assert_not_called()

    def test_the_retries_run_in_order_and_put_the_triangulator_back(self):
        # A seam was changed and the part is still not whole: the seam pass, then the other triangulator's.
        made = []
        with self.recording_mesher(made), mock.patch.object(units, "exact_seams", return_value=True) as seams:
            self.assertFalse(units.tessellate(object(), LINEAR, ANGULAR))
        self.assertEqual(made, [None, "second pass", None, "delabella"])
        seams.assert_called_once()
        self.assertNotIn(units.MESH_ALGO, os.environ)
        # The seam pass made the part whole: the other triangulator is not asked.
        made = []
        with self.recording_mesher(made, complete_after=3), mock.patch.object(units, "exact_seams", return_value=True):
            self.assertTrue(units.tessellate(object(), LINEAR, ANGULAR))
        self.assertEqual(made, [None, "second pass", None])
        # No seam to change: straight to the other triangulator, which makes the part whole.
        made = []
        with self.recording_mesher(made, complete_after=3), \
                mock.patch.object(units, "exact_seams", return_value=False):
            self.assertTrue(units.tessellate(object(), LINEAR, ANGULAR))
        self.assertEqual(made, [None, "second pass", "delabella"])
        self.assertNotIn(units.MESH_ALGO, os.environ)

    def test_a_triangulator_the_operator_chose_is_put_back_even_when_the_pass_raises(self):
        made = []
        with mock.patch.dict(os.environ, {units.MESH_ALGO: "watson"}):
            with self.recording_mesher(made), mock.patch.object(units, "exact_seams", return_value=False):
                self.assertFalse(units.retry_empty_faces(object(), LINEAR, ANGULAR))
            self.assertEqual(made, ["delabella"])
            self.assertEqual(os.environ[units.MESH_ALGO], "watson")

            def failing(*arguments):
                raise RuntimeError("Standard_Failure (forced)")

            with mock.patch.object(units, "BRepMesh_IncrementalMesh", failing), \
                    mock.patch.object(units, "exact_seams", return_value=False):
                with self.assertRaisesRegex(RuntimeError, "forced"):
                    units.retry_empty_faces(object(), LINEAR, ANGULAR)
            self.assertEqual(os.environ[units.MESH_ALGO], "watson")

    def test_the_last_pass_really_uses_the_other_triangulator(self):
        # A disc's boundary points lie on one circle, where the two triangulators choose differently: the same
        # points, other triangles. So the variable is read for the retry's mesher, and for no mesher after it.
        default, retried, after = disc(), disc(), disc()
        BRepMesh_IncrementalMesh(default, LINEAR, False, ANGULAR, True)
        self.assertTrue(units.retry_empty_faces(retried, LINEAR, ANGULAR))
        self.assertNotIn(units.MESH_ALGO, os.environ)
        BRepMesh_IncrementalMesh(after, LINEAR, False, ANGULAR, True)
        nodes, triangles = mesh_arrays(default)
        retried_nodes, retried_triangles = mesh_arrays(retried)
        self.assertTrue(np.array_equal(nodes, retried_nodes))
        self.assertEqual(triangles.shape, retried_triangles.shape)
        self.assertFalse(np.array_equal(triangles, retried_triangles))
        self.assertAlmostEqual(mesh_area(retried), mesh_area(default), delta=1e-9)
        self.assertTrue(np.array_equal(triangles, mesh_arrays(after)[1]))

    def test_the_other_triangulator_does_not_cure_the_cone(self):
        # Why there are two retries: the seam fault is in the mesher's preparation, before any triangulator runs.
        solid = faulty_cone()
        with mock.patch.object(units, "exact_seams", return_value=False), \
                mock.patch.object(units, "rescue_empty_faces"):  # the ladder after the retries has its own tests
            self.assertFalse(units.tessellate(solid, LINEAR, ANGULAR))
        self.assertNotIn(units.MESH_ALGO, os.environ)

    def test_a_part_with_a_face_that_stays_empty_is_refused_as_before(self):
        made = []
        with self.recording_mesher(made), mock.patch.object(units, "exact_seams", return_value=False):
            self.assertEqual(units.shipped_drawing(object(), LINEAR, ANGULAR, None), (None, units.NOT_TESSELLATED))


if __name__ == "__main__":
    unittest.main()
