"""harden-cad-conversion: an OCCT failure costs the value it is about, never the build, and a face the mesher leaves
empty after the retries is meshed on a copy (design Decisions 2 to 5).

The failures come from real STEP files (the GrabCAD benchmark corpus, cad-port-plans/runs/2026-10-07-grabcad-
benchmarks/); these tests reproduce each on a shape OCCT makes itself, or with the OCCT call replaced where no small
shape reproduces it. A missing pcurve crashes the process when evaluated, so that test runs in a subprocess."""

import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from OCC.Core.APIHeaderSection import APIHeaderSection_MakeHeader
from OCC.Core.BRep import BRep_Builder, BRep_Tool
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.BRepTools import breptools
from OCC.Core.GCPnts import GCPnts_QuasiUniformDeflection, GCPnts_TangentialDeflection
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
from OCC.Core.GeomAPI import GeomAPI_ProjectPointOnSurf
from OCC.Core.GeomLProp import GeomLProp_SLProps
from OCC.Core.STEPCAFControl import STEPCAFControl_Reader
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_VERTEX
from OCC.Core.TopExp import topexp
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import TopoDS_Vertex, topods
from OCC.Core.gp import gp_Pnt

from kyumi_cad_service import convert as converter, definition_units as units, geometry, part_geometry
from kyumi_cad_service.geometry import OCCT_FAILURES, entities
from kyumi_cad_service.tests.test_face_repair import ANGULAR, CONE_AREA, LINEAR, cone_face, faulty_cone, mesh_area
from kyumi_cad_service.tests.test_part_geometry import write_step
from kyumi_cad_service.xcaf_import import read_step


def box():
    return BRepPrimAPI_MakeBox(10, 20, 30).Shape()


def edge_of(shape):
    return topods.Edge(entities(shape, TopAbs_EDGE)[0])


class Header(unittest.TestCase):
    def test_a_file_name_without_authorisation_reads_no_author_system_and_converts(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = write_step(box(), root / "box.step")
            text = path.read_text()
            start = text.index("FILE_NAME(")
            end = text.index(");", start)
            name = text[start:end]
            # The last field is the authorisation; the Rocky House and the cruise ship carry $ there.
            path.write_text(text[:start] + name[:name.rindex(",") + 1] + "$" + text[end:])
            reader = STEPCAFControl_Reader()
            reader.ReadFile(str(path))
            header = APIHeaderSection_MakeHeader(reader.ChangeReader().StepModel())
            # The fixture's reason to exist: the binding gives no originating system for such a header.
            self.assertTrue(header.HasFn())
            self.assertIsNone(header.OriginatingSystem())
            self.assertIsNone(read_step(path)[4])
            payload = converter.convert(str(path), root / "out" / "display.bin")
            self.assertIsNone(payload["authorSystem"])


class VertexParameter(unittest.TestCase):
    def test_the_parameter_is_read_from_the_bindings_list(self):
        edge = edge_of(box())
        vertex = topexp.FirstVertex(edge)
        answer = BRep_Tool.Parameter(vertex, edge)
        self.assertIsInstance(answer, (list, tuple))  # [found, value], a list in pythonocc 7.9
        self.assertEqual(part_geometry.vertex_parameter(vertex, edge), answer[1])

    def test_a_vertex_not_on_the_edge_gives_no_value(self):
        shape = box()
        edges = entities(shape, TopAbs_EDGE)
        edge = topods.Edge(edges[0])
        other = next(topods.Vertex(v) for v in entities(shape, TopAbs_VERTEX)
                     if not topexp.FirstVertex(edge).IsSame(v) and not topexp.LastVertex(edge).IsSame(v))
        with self.assertRaises(ValueError):
            part_geometry.vertex_parameter(other, edge)


class FailureClasses(unittest.TestCase):
    def test_the_tuple_names_every_class_the_binding_raises_kernel_errors_as(self):
        for raised in (IndexError, KeyError, RuntimeError, TypeError, ValueError, OverflowError, ZeroDivisionError):
            self.assertTrue(issubclass(raised, OCCT_FAILURES), raised)
        self.assertIs(units.EXACT_FAILURES, OCCT_FAILURES)

    def test_a_normal_whose_kernel_call_raises_index_or_key_error_is_no_value(self):
        for raised in (IndexError, KeyError):
            def failing(*arguments, error=raised):
                raise error("OpenCASCADE Error [Standard_OutOfRange]")

            self.assertIsNone(part_geometry.safe_normal(failing))

    def test_a_midpoint_that_raises_costs_only_that_midpoint(self):
        shape = box()
        expected = part_geometry.part_directions(shape)
        for raised in (IndexError, KeyError):
            def failing(curve, error=raised):
                raise error("OpenCASCADE Error [Standard_NoSuchObject]")

            with mock.patch.object(part_geometry, "trimmed_midpoint", failing):
                edges, vertices = part_geometry.part_directions(shape)
            # A line's direction is the same at its parameter middle: every value is still there, and the same.
            self.assertEqual(edges, expected[0])
            self.assertEqual(vertices, expected[1])

    def test_the_vertex_parameter_now_gives_ring_normal_its_edge_branch(self):
        # Before the fix this branch always raised TypeError (a float added to the binding's list). On a box every
        # face is a plane, so the ring of samples around a vertex must give the face's own normal there.
        shape = box()
        maps = part_geometry.part_maps(shape)
        checked = 0
        for face, surface in zip(maps["faces"], maps["surfaces"]):
            for vertex in entities(face, TopAbs_VERTEX):
                vertex = topods.Vertex(vertex)
                ring = part_geometry.ring_normal(vertex, face, surface)
                u, v = BRep_Tool.Parameters(vertex, face).Coord()
                direct = part_geometry.oriented_normal(face, surface, u, v)
                self.assertIsNotNone(ring)
                self.assertTrue(np.allclose(ring, direct, atol=1e-9), (ring, direct))
                checked += 1
        self.assertEqual(checked, 24)


class CurveOnFace(unittest.TestCase):
    def test_an_edge_without_a_pcurve_on_a_curved_face_is_never_evaluated(self):
        # Evaluating an adaptor made without a pcurve crashes the process: a subprocess turns a crash into a failure.
        script = textwrap.dedent("""
            from OCC.Core.BRep import BRep_Builder, BRep_Tool
            from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
            from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder
            from OCC.Core.GeomAbs import GeomAbs_Cylinder
            from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE
            from OCC.Core.TopoDS import topods
            from kyumi_cad_service import part_geometry
            from kyumi_cad_service.geometry import curve_on_face, entities

            solid = BRepPrimAPI_MakeCylinder(5.0, 10.0).Shape()
            face = next(topods.Face(f) for f in entities(solid, TopAbs_FACE)
                        if BRepAdaptor_Surface(topods.Face(f)).GetType() == GeomAbs_Cylinder)
            edge = next(topods.Edge(e) for e in entities(face, TopAbs_EDGE)
                        if not BRep_Tool.IsClosed(topods.Edge(e), face))
            BRep_Builder().UpdateEdge(edge, None, face, BRep_Tool.Tolerance(edge))
            assert BRep_Tool.CurveOnSurface(edge, face)[0] is None
            try:
                curve_on_face(edge, face)
                raise SystemExit("no RuntimeError")
            except RuntimeError:
                pass
            point = BRep_Tool.Pnt(part_geometry.topexp.FirstVertex(edge))
            normal = part_geometry.edge_face_normal(edge, face, BRepAdaptor_Surface(face), 0.0,
                                                    (point.X(), point.Y(), point.Z()))
            assert normal is not None, "the projection fallback gives the face's normal"
            part_geometry.part_directions(solid)
            print("no crash")
        """)
        done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 0, done.stderr[-2000:])
        self.assertIn("no crash", done.stdout)

    def test_a_plane_face_makes_its_pcurve_so_the_check_does_not_fire(self):
        shape = box()
        face = topods.Face(entities(shape, TopAbs_FACE)[0])
        edge = topods.Edge(entities(face, TopAbs_EDGE)[0])
        BRep_Builder().UpdateEdge(edge, None, face, BRep_Tool.Tolerance(edge))
        geometry.curve_on_face(edge, face).Value(0.0)  # no RuntimeError


class EdgeSampling(unittest.TestCase):
    def setUp(self):
        self.edge = edge_of(box())

    def test_a_finished_sample_is_kept(self):
        curve = BRepAdaptor_Curve(self.edge)
        samples = GCPnts_QuasiUniformDeflection(curve, LINEAR)
        _, parameters, points = geometry.edge_polyline(self.edge, LINEAR)
        self.assertEqual(parameters, [samples.Parameter(i) for i in range(1, samples.NbPoints() + 1)])
        self.assertEqual(len(points), samples.NbPoints())

    def test_a_sampler_that_raises_falls_back_to_the_tangential_sampler(self):
        def raising(curve, deflection):
            raise IndexError("OpenCASCADE Error [Standard_OutOfRange]")

        curve = BRepAdaptor_Curve(self.edge)
        tangential = GCPnts_TangentialDeflection(curve, geometry.FALLBACK_ANGLE, LINEAR)
        with mock.patch.object(geometry, "GCPnts_QuasiUniformDeflection", raising):
            _, parameters, points = geometry.edge_polyline(self.edge, LINEAR)
        self.assertEqual(parameters, [tangential.Parameter(i) for i in range(1, tangential.NbPoints() + 1)])
        self.assertEqual(len(points), tangential.NbPoints())

    def test_then_evenly_spaced_points_then_the_end_vertices(self):
        class NotDone:
            def __init__(self, *arguments):
                pass

            def IsDone(self):
                return False

        def raising(*arguments):
            raise IndexError("OpenCASCADE Error [Standard_OutOfRange]")

        with mock.patch.object(geometry, "GCPnts_QuasiUniformDeflection", NotDone), \
                mock.patch.object(geometry, "GCPnts_TangentialDeflection", raising):
            _, parameters, points = geometry.edge_polyline(self.edge, LINEAR)
            again = geometry.edge_polyline(self.edge, LINEAR)
        self.assertEqual(len(parameters), geometry.FALLBACK_POINTS)
        self.assertEqual((parameters, points), (again[1], again[2]))  # deterministic

        class Breaking:
            def __init__(self, edge):
                self.real = BRepAdaptor_Curve(edge)

            def FirstParameter(self):
                return self.real.FirstParameter()

            def LastParameter(self):
                return self.real.LastParameter()

            def Value(self, parameter):
                raise IndexError("OpenCASCADE Error [Standard_OutOfRange]")

        first = BRep_Tool.Pnt(topexp.FirstVertex(self.edge))
        with mock.patch.object(geometry, "GCPnts_QuasiUniformDeflection", NotDone), \
                mock.patch.object(geometry, "GCPnts_TangentialDeflection", raising), \
                mock.patch.object(geometry, "BRepAdaptor_Curve", Breaking):
            _, parameters, points = geometry.edge_polyline(self.edge, LINEAR)
        self.assertEqual(len(points), 2)
        self.assertEqual(points[0], [first.X(), first.Y(), first.Z()])

        class NullEnds:
            @staticmethod
            def FirstVertex(edge):
                return TopoDS_Vertex()

            LastVertex = FirstVertex

        with mock.patch.object(geometry, "GCPnts_QuasiUniformDeflection", NotDone), \
                mock.patch.object(geometry, "GCPnts_TangentialDeflection", raising), \
                mock.patch.object(geometry, "BRepAdaptor_Curve", Breaking), \
                mock.patch.object(geometry, "topexp", NullEnds):
            with self.assertRaisesRegex(ValueError, "^A CAD edge could not be sampled$"):
                geometry.edge_polyline(self.edge, LINEAR)


def stripped_box():
    shape = box()
    breptools.Clean(shape)
    return shape


def surface_alignment(face):
    """The share of the face's triangles whose normal points along the face's own surface normal at their centroid."""
    triangulation = BRep_Tool.Triangulation(face, TopLoc_Location())
    surface = BRep_Tool.Surface(topods.Face(face.Located(TopLoc_Location())))
    along = 0
    for index in range(1, triangulation.NbTriangles() + 1):
        p, q, r = (np.array(triangulation.Node(n).Coord()) for n in triangulation.Triangle(index).Get())
        normal = np.cross(q - p, r - p)
        projector = GeomAPI_ProjectPointOnSurf(gp_Pnt(*((p + q + r) / 3)), surface)
        u, v = projector.LowerDistanceParameters()
        props = GeomLProp_SLProps(surface, u, v, 1, 1e-9)
        if props.IsNormalDefined():
            along += float(np.dot(normal, np.array(props.Normal().Coord()))) > 0
    return along / triangulation.NbTriangles()


class Ladder(unittest.TestCase):
    def test_a_part_that_meshes_today_never_reaches_the_ladder(self):
        with mock.patch.object(units, "rescue_empty_faces") as ladder:
            self.assertTrue(units.tessellate(box(), LINEAR, ANGULAR))
        ladder.assert_not_called()

    def test_the_rungs_are_tried_in_order_and_the_first_copy_that_meshes_wins(self):
        # A stand-in for the copy's meshing (no small shape fails rung 1 alone): empty at a tenth, triangles from a
        # NURBS copy at the deflection; a rung that raises is skipped.
        calls = []
        real = units.copy_triangulation

        def stand_in(face, linear, angular, nurbs):
            calls.append((round(linear / LINEAR, 3), nurbs))
            if (round(linear / LINEAR, 3), nurbs) == (0.1, False):
                raise IndexError("OpenCASCADE Error [Standard_OutOfRange]")
            return real(face, linear, angular, nurbs)

        shape = stripped_box()
        with mock.patch.object(units, "copy_triangulation", stand_in):
            units.rescue_empty_faces(shape, LINEAR, ANGULAR)
        self.assertEqual(calls, [(0.1, False), (1.0, True)] * 6)
        for face in entities(shape, TopAbs_FACE):
            triangulation = BRep_Tool.Triangulation(topods.Face(face), TopLoc_Location())
            self.assertGreater(triangulation.NbTriangles(), 0)
            self.assertFalse(triangulation.HasUVNodes())  # a NURBS copy's, rebuilt without UV nodes
            self.assertEqual(surface_alignment(topods.Face(face)), 1.0)

    def test_a_plain_copy_that_meshes_at_a_tenth_is_the_faces_own_with_its_uv_nodes(self):
        # The rung most rescued faces take (25 of 46 on the benchmark files): exact normals need its UV nodes kept.
        calls = []
        real = units.copy_triangulation

        def recording(face, linear, angular, nurbs):
            calls.append((round(linear / LINEAR, 3), nurbs))
            return real(face, linear, angular, nurbs)

        shape = stripped_box()
        with mock.patch.object(units, "copy_triangulation", recording):
            units.rescue_empty_faces(shape, LINEAR, ANGULAR)
        self.assertEqual(calls, [(0.1, False)] * 6)
        for face in entities(shape, TopAbs_FACE):
            triangulation = BRep_Tool.Triangulation(topods.Face(face), TopLoc_Location())
            self.assertTrue(triangulation.HasUVNodes())
            self.assertEqual(surface_alignment(topods.Face(face)), 1.0)

    def test_a_nurbs_copy_whose_facing_cannot_be_told_gives_nothing(self):
        with mock.patch.object(units, "winding", return_value=0):
            self.assertIsNone(units.copy_triangulation(topods.Face(entities(box(), TopAbs_FACE)[0]), LINEAR, ANGULAR,
                                                       True))

    def test_the_faulty_cone_is_meshed_from_a_nurbs_copy_facing_the_cones_own_normal(self):
        solid = faulty_cone()
        with mock.patch.object(units, "exact_seams", return_value=False):
            self.assertTrue(units.tessellate(solid, LINEAR, ANGULAR))
        face = cone_face(solid)
        triangulation = BRep_Tool.Triangulation(face, TopLoc_Location())
        self.assertFalse(triangulation.HasUVNodes())
        self.assertEqual(surface_alignment(face), 1.0)
        self.assertAlmostEqual(mesh_area(face), CONE_AREA, delta=CONE_AREA * 0.01)

    def test_a_reversed_copy_is_turned_to_the_faces_own_normal(self):
        shape = box()
        units.tessellate(shape, LINEAR, ANGULAR)
        face = topods.Face(entities(shape, TopAbs_FACE)[0])
        triangulation = BRep_Tool.Triangulation(face, TopLoc_Location())
        self.assertEqual(units.winding(face, triangulation), 1)
        flipped = units.without_uv(triangulation, flip=True)
        self.assertEqual(units.winding(face, flipped), -1)
        self.assertEqual(units.winding(face, units.without_uv(flipped, flip=True)), 1)


if __name__ == "__main__":
    unittest.main()
