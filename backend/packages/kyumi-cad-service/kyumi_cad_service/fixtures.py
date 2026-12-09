"""Reproducible local qualification models; no customer files or external assets."""
import json
import sys
from pathlib import Path
from OCC.Core.BRep import BRep_Builder
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
from OCC.Core.Geom import Geom_BezierSurface
from OCC.Core.gp import gp_Pnt, gp_Pln, gp_Dir
from OCC.Core.TColgp import TColgp_Array2OfPnt
from OCC.Core.TopoDS import TopoDS_Compound, topods
from OCC.Core.TopExp import TopExp_Explorer
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE
from OCC.Core.STEPControl import STEPControl_Writer, STEPControl_AsIs
from OCC.Core.IFSelect import IFSelect_RetDone

def make_fixtures(directory):
    """Write the fixture STEP files and their manifest into `directory` (the caller's folder, L34)."""
    box=BRepPrimAPI_MakeBox(60,40,25).Shape()
    fillet=BRepFilletAPI_MakeFillet(box)
    edges=TopExp_Explorer(box,TopAbs_EDGE)
    while edges.More():
        fillet.Add(3,topods.Edge(edges.Current()));edges.Next()
    fillet.Build()
    assert fillet.IsDone()
    cylinder=BRepPrimAPI_MakeCylinder(20,70).Shape()
    tube=BRepAlgoAPI_Cut(cylinder,BRepPrimAPI_MakeCylinder(12,70).Shape()).Shape()
    from OCC.Core.gp import gp_Ax2
    hole=BRepAlgoAPI_Cut(box,BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(30,20,0),gp_Dir(0,0,1)),5,25).Shape()).Shape()
    rib=BRepAlgoAPI_Fuse(BRepPrimAPI_MakeBox(60,40,5).Shape(),BRepPrimAPI_MakeBox(gp_Pnt(28,0,0),4,40,30).Shape()).Shape()
    sheet=BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0,0,50),gp_Dir(0,0,1)),0,60,0,40).Face()
    points=TColgp_Array2OfPnt(1,3,1,3)
    for i in range(1,4):
        for j in range(1,4):points.SetValue(i,j,gp_Pnt((i-1)*20,(j-1)*20,20 if i==2 and j==2 else 0))
    freeform=BRepBuilderAPI_MakeFace(Geom_BezierSurface(points),1e-7).Face()
    compound=TopoDS_Compound();builder=BRep_Builder();builder.MakeCompound(compound);builder.Add(compound,box);builder.Add(compound,sheet)
    models={'cylinder':cylinder,'tube':tube,'filleted-block':fillet.Shape(),'through-hole':hole,'rib':rib,'open-sheet':sheet,'freeform':freeform,'mixed-solid-sheet':compound}
    directory=Path(directory);directory.mkdir(parents=True,exist_ok=True)
    manifest=[]
    for name,shape in models.items():
        writer=STEPControl_Writer();writer.Transfer(shape,STEPControl_AsIs)
        target=directory/f'{name}.step';assert writer.Write(str(target))==IFSelect_RetDone
        faces=TopExp_Explorer(shape,TopAbs_FACE);count=0
        while faces.More():count+=1;faces.Next()
        manifest.append({'file':target.name,'expected_faces':count,'source':'Generated with OCCT; see kyumi_cad_service/fixtures.py'})
    (directory/'malformed.step').write_text('This is deliberately not STEP geometry.\n')
    (directory/'manifest.json').write_text(json.dumps(manifest,indent=2))
    return directory,manifest


# --- Golden-corpus fixtures (add-converter-golden-gate, design Decision 2) -------------------------------------------
# Written once and committed under packages/kyumi-cad-service/golden/corpus/files/, pinned by sha256 in its manifest.
# The STEP header carries the write time, so a rebuild differs from the committed bytes in that stamp only; the gate
# always reads the committed bytes. These builders stay for provenance.


def _write_step(shape, target):
    writer = STEPControl_Writer()
    writer.Transfer(shape, STEPControl_AsIs)
    if writer.Write(str(target)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {target}")


def _write_assembly(target, build):
    """An XCAF assembly written with names: `build(shape_tool, name)` adds definitions and components."""
    from OCC.Core.STEPCAFControl import STEPCAFControl_Writer
    from OCC.Core.TDataStd import TDataStd_Name
    from OCC.Core.TDocStd import TDocStd_Document
    from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool

    document = TDocStd_Document("golden-fixture")
    shapes = XCAFDoc_DocumentTool.ShapeTool(document.Main())
    build(shapes, TDataStd_Name.Set)
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    if not writer.Transfer(document) or writer.Write(str(target)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {target}")


def _placement(axis=(0, 0, 1), degrees=0.0, offset=(0, 0, 0)):
    import math
    from OCC.Core.TopLoc import TopLoc_Location
    from OCC.Core.gp import gp_Ax1, gp_Trsf, gp_Vec

    transform = gp_Trsf()
    if degrees:
        transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(*axis)), math.radians(degrees))
    transform.SetTranslationPart(gp_Vec(*offset))
    return TopLoc_Location(transform)


def _compound(*shapes):
    result = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(result)
    for shape in shapes:
        builder.Add(result, shape)
    return result


def _grid(rows, columns, height):
    points = TColgp_Array2OfPnt(1, rows, 1, columns)
    for i in range(1, rows + 1):
        for j in range(1, columns + 1):
            points.SetValue(i, j, gp_Pnt((i - 1) * 10, (j - 1) * 10, height(i, j)))
    return points


def _profile():
    """An open Bezier curve in the XZ plane: revolving or extruding it gives a non-analytic swept surface."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge
    from OCC.Core.Geom import Geom_BezierCurve
    from OCC.Core.TColgp import TColgp_Array1OfPnt

    poles = TColgp_Array1OfPnt(1, 4)
    for index, point in enumerate([(10, 0, 0), (14, 0, 8), (8, 0, 16), (12, 0, 24)], start=1):
        poles.SetValue(index, gp_Pnt(*point))
    return BRepBuilderAPI_MakeEdge(Geom_BezierCurve(poles)).Edge()


def _bspline_surface():
    from OCC.Core.GeomAPI import GeomAPI_PointsToBSplineSurface

    return GeomAPI_PointsToBSplineSurface(_grid(5, 5, lambda i, j: 3 if (i + j) % 2 else 0)).Surface()


def _surface_fixtures():
    """One model per GeomAbs surface type a STEP file read by OCCT 7.9.3 can carry: 0 plane to 9 offset, less 5.
    Bezier (5) cannot: OCCT writes a Bezier surface as B_SPLINE_SURFACE_WITH_KNOTS and reads a BEZIER_SURFACE
    entity as a B-spline (the existing `freeform` fixture shows it); OtherSurface (10) has no STEP entity."""
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCone, BRepPrimAPI_MakePrism, BRepPrimAPI_MakeRevol, \
        BRepPrimAPI_MakeSphere, BRepPrimAPI_MakeTorus
    from OCC.Core.Geom import Geom_OffsetSurface
    from OCC.Core.gp import gp_Ax1, gp_Vec

    bspline = _bspline_surface()
    return {
        "surface-plane": BRepPrimAPI_MakeBox(10, 8, 6).Shape(),
        "surface-cylinder": BRepPrimAPI_MakeCylinder(5, 12).Shape(),
        "surface-cone": BRepPrimAPI_MakeCone(6, 2, 10).Shape(),
        "surface-sphere": BRepPrimAPI_MakeSphere(7).Shape(),
        "surface-torus": BRepPrimAPI_MakeTorus(12, 3).Shape(),
        "surface-bspline": BRepBuilderAPI_MakeFace(bspline, 1e-7).Face(),
        "surface-revolution": BRepPrimAPI_MakeRevol(_profile(), gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1))).Shape(),
        "surface-extrusion": BRepPrimAPI_MakePrism(_profile(), gp_Vec(0, 15, 0)).Shape(),
        "surface-offset": BRepBuilderAPI_MakeFace(Geom_OffsetSurface(bspline, 2.0), 1e-7).Face(),
    }


def _free_wire_edge():
    """A solid beside a standalone open wire and a free edge (both reported in skippedGeometry, never drawn)."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakePolygon

    wire = BRepBuilderAPI_MakePolygon(gp_Pnt(0, 40, 0), gp_Pnt(10, 40, 0), gp_Pnt(10, 50, 0)).Wire()
    edge = BRepBuilderAPI_MakeEdge(gp_Pnt(20, 0, 0), gp_Pnt(30, 5, 0)).Edge()
    return _compound(BRepPrimAPI_MakeBox(10, 10, 10).Shape(), wire, edge)


def _sliver_face():
    """A solid beside a 1e-6 mm wide planar face that the mesher cannot triangulate (a zero-triangle face)."""
    return _compound(BRepPrimAPI_MakeBox(10, 10, 10).Shape(),
                     BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 20), gp_Dir(0, 0, 1)), 0, 10, 0, 1e-6).Face())


def _nested_assembly(shapes, name):
    """Assemblies of assemblies, with a non-identity placement at every level."""
    box = shapes.AddShape(BRepPrimAPI_MakeBox(8, 4, 2).Shape(), False)
    name(box, "Block")
    pin = shapes.AddShape(BRepPrimAPI_MakeCylinder(1.5, 9).Shape(), False)
    name(pin, "Pin")
    inner = shapes.NewShape()
    name(inner, "Inner assembly")
    name(shapes.AddComponent(inner, box, _placement((0, 0, 1), 15, (1, 2, 0))), "Block A")
    name(shapes.AddComponent(inner, box, _placement((1, 0, 0), 90, (0, 9, 3))), "Block B")
    middle = shapes.NewShape()
    name(middle, "Middle assembly")
    name(shapes.AddComponent(middle, inner, _placement((0, 1, 0), 30, (5, 0, 4))), "Inner")
    name(shapes.AddComponent(middle, pin, _placement((1, 1, 0), 45, (-3, 2, 1))), "Pin")
    root = shapes.NewShape()
    name(root, "Nested")
    name(shapes.AddComponent(root, middle, _placement((0, 0, 1), 60, (0, 0, 0))), "Middle 1")
    name(shapes.AddComponent(root, middle, _placement((1, 2, 3), 135, (40, -10, 7))), "Middle 2")


def _chiral_bracket():
    """A plate with an off-centre boss and an off-centre hole: no mirror symmetry, so its mirror image is another part."""
    from OCC.Core.gp import gp_Ax2

    plate = BRepPrimAPI_MakeBox(20, 10, 5).Shape()
    boss = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(5, 2.5, 5), gp_Dir(0, 0, 1)), 2, 4).Shape()
    hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(14, 6.5, 0), gp_Dir(0, 0, 1)), 1.5, 5).Shape()
    return BRepAlgoAPI_Cut(BRepAlgoAPI_Fuse(plate, boss).Shape(), hole).Shape()


def _mirror_pair(shapes, name):
    """Left and right mirror-image definitions (the mirror is in the geometry), each placed with a proper placement."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform
    from OCC.Core.gp import gp_Ax2, gp_Trsf

    left = _chiral_bracket()
    mirror = gp_Trsf()
    mirror.SetMirror(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)))
    right = BRepBuilderAPI_Transform(left, mirror, True).Shape()
    left_label = shapes.AddShape(left, False)
    name(left_label, "Bracket left")
    right_label = shapes.AddShape(right, False)
    name(right_label, "Bracket right")
    root = shapes.NewShape()
    name(root, "Mirror pair")
    name(shapes.AddComponent(root, left_label, _placement((0, 0, 1), 20, (-30, 0, 0))), "Left")
    name(shapes.AddComponent(root, right_label, _placement((0, 0, 1), -20, (30, 0, 0))), "Right")


def _round_area_repeats(shapes, name):
    """Four occurrences of one plate whose largest faces have an area of exactly 0.92355 mm² (9235.5 digest quanta, a
    rounding tie) and whose short edges are 0.30785 mm long (3078.5 quanta), each placed by an oblique rotation."""
    plate = shapes.AddShape(BRepPrimAPI_MakeBox(3.0, 0.30785, 0.5).Shape(), False)
    name(plate, "Round-area plate")
    root = shapes.NewShape()
    name(root, "Round-area repeats")
    for index, (axis, degrees, offset) in enumerate([((1, 1, 1), 37, (0, 0, 0)), ((1, 2, 3), 61, (10, 0, 0)),
                                                     ((-2, 1, 1), 113, (0, 10, 0)), ((0, 1, 3), 149, (10, 10, 0))]):
        name(shapes.AddComponent(root, plate, _placement(axis, degrees, offset)), f"Plate {index + 1}")


def make_golden_fixtures(directory):
    """Write the golden corpus's generated STEP fixtures into `directory`; returns {file name: builder}."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    written = {}
    singles = {**_surface_fixtures(), "free-wire-edge": _free_wire_edge(), "sliver-face": _sliver_face()}
    for fixture, shape in singles.items():
        _write_step(shape, directory / f"{fixture}.step")
        written[f"{fixture}.step"] = fixture
    for fixture, build in {"nested-assembly": _nested_assembly, "mirror-pair": _mirror_pair,
                           "round-area-repeats": _round_area_repeats}.items():
        _write_assembly(directory / f"{fixture}.step", build)
        written[f"{fixture}.step"] = fixture
    return written


if __name__=='__main__':
    directory,manifest=make_fixtures(sys.argv[1] if len(sys.argv)>1 else Path.cwd()/'data/fixtures')
    print(f'Created {len(manifest)} geometry fixtures plus malformed.step in {directory}')
