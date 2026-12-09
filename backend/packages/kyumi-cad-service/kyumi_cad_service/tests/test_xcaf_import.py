"""Source colour and occurrence placement qualification through a real STEP roundtrip."""
import json
import math
from pathlib import Path
import tempfile
import unittest

from kyumi_cad_service.convert import convert
from kyumi_cad_service.tests.manifest_helpers import entity_maps  # noqa: E402
from kyumi_cad_service.xcaf_import import face_signatures, read_step, same_face_order
from kyumi_cad_service.geometry import entities, read_shape
from OCC.Core.TDocStd import TDocStd_Document
from OCC.Core.TDataStd import TDataStd_Name
from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool, XCAFDoc_ColorSurf
from OCC.Core.STEPCAFControl import STEPCAFControl_Writer
from OCC.Core.IFSelect import IFSelect_RetDone
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_VERTEX
from OCC.Core.TopoDS import topods
from OCC.Core.BRep import BRep_Tool
from OCC.Core.gp import gp_Trsf, gp_Vec, gp_Ax1, gp_Pnt, gp_Dir
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.Quantity import Quantity_Color, Quantity_TOC_sRGB


def named(label, name):
    TDataStd_Name.Set(label, name)
    return label


def translated(x, y, z):
    trsf = gp_Trsf()
    trsf.SetTranslation(gp_Vec(x, y, z))
    return TopLoc_Location(trsf)


def write_coloured_assembly(path):
    doc = TDocStd_Document('xcaf-test')
    shapes = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    colors = XCAFDoc_DocumentTool.ColorTool(doc.Main())
    box = BRepPrimAPI_MakeBox(10, 20, 30).Shape()
    definition = named(shapes.AddShape(box, False), 'Bracket definition')
    colors.SetColor(definition, Quantity_Color(0.2,0.4,0.6,Quantity_TOC_sRGB), XCAFDoc_ColorSurf)
    face_label = shapes.AddSubShape(definition, entities(box, TopAbs_FACE)[0])
    colors.SetColor(face_label, Quantity_Color(1,0,0,Quantity_TOC_sRGB), XCAFDoc_ColorSurf)
    nested = named(shapes.NewShape(), 'Nested group')
    a = named(shapes.AddComponent(nested, definition, translated(5,0,0)), 'Bracket A')
    b = named(shapes.AddComponent(nested, definition, translated(35,0,0)), 'Bracket B')
    # Explicit occurrence style must not recolour the other occurrence.
    colors.SetInstanceColor(shapes.GetShape(b), XCAFDoc_ColorSurf,
                            Quantity_Color(0,1,0,Quantity_TOC_sRGB))
    root = named(shapes.NewShape(), 'Fixture assembly')
    rotation = gp_Trsf()
    rotation.SetRotation(gp_Ax1(gp_Pnt(0,0,0),gp_Dir(0,0,1)), math.pi/2)
    placement = translated(100,200,0).Multiplied(TopLoc_Location(rotation))
    named(shapes.AddComponent(root, nested, placement), 'Rotated group')
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    writer.SetColorMode(True)
    writer.SetNameMode(True)
    if not writer.Transfer(doc) or writer.Write(str(path)) != IFSelect_RetDone:
        raise RuntimeError('Could not write XCAF fixture')


class XCAFImport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.directory = Path(cls.temp.name)
        source = cls.directory/'coloured.step'
        write_coloured_assembly(source)
        cls.bundle = convert(source, cls.directory/'display.json')

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_original_names_hierarchy_and_unique_occurrences(self):
        root = self.bundle['assemblyTree']['children'][0]
        self.assertEqual(root['name'], 'Fixture assembly')
        group = root['children'][0]
        self.assertEqual(group['name'], 'Rotated group')
        self.assertEqual([child['name'] for child in group['children']], ['Bracket A','Bracket B'])
        parts = self.bundle['shapes']['parts']
        self.assertEqual(len(parts), 2)
        self.assertNotEqual(parts[0]['componentId'], parts[1]['componentId'])
        self.assertEqual(root['partIds'], [part['id'] for part in parts])
        self.assertEqual(group['partIds'], root['partIds'])

    def test_original_face_colours_do_not_change_picking_topology(self):
        a,b = self.bundle['shapes']['parts']
        self.assertEqual(a['faceColors'].count('#ff0000'),1)
        self.assertEqual(a['faceColors'].count('#336699'),5)
        self.assertIn('#00ff00', b['faceColors'])
        for part in (a,b):
            self.assertEqual(part['colorSource'],'source')
            self.assertEqual(len(part['faceColors']),len(part['shape']['triangles_per_face']))
            maps = entity_maps(self.directory/'bundles', self.bundle)
            self.assertEqual(len(maps[part['id']]['face']),6)
            self.assertEqual(len(maps[part['id']]['edge']),12)
            self.assertEqual(len(maps[part['id']]['vertex']),8)

    def test_appearance_order_guard_rejects_reordered_or_changed_faces(self):
        signatures = face_signatures(BRepPrimAPI_MakeBox(10,20,30).Shape())
        self.assertTrue(same_face_order(signatures, signatures))
        reordered = signatures[1:] + signatures[:1]
        self.assertFalse(same_face_order(signatures, reordered))
        changed = json.loads(json.dumps(signatures))
        changed[0]['vertices'][0][0] += 0.01
        self.assertFalse(same_face_order(signatures, changed))

    def test_world_placement_matches_retained_geometry(self):
        manifest = json.loads((self.directory/'bundles'/self.bundle['bundleId']/'manifest.json').read_text())
        for index, part in enumerate(self.bundle['shapes']['parts']):
            positions = part['shape']['vertices']
            # Rotation maps box X to world Y and box Y to negative world X.
            expected = [80,205+30*index,0,100,215+30*index,30]
            actual = [min(positions[i::3]) for i in range(3)] + [max(positions[i::3]) for i in range(3)]
            for first,second in zip(actual,expected): self.assertAlmostEqual(first,second,places=6)
            shape = read_shape(self.directory/'bundles'/self.bundle['bundleId']/manifest['parts'][part['id']]['file'])
            original_points = [BRep_Tool.Pnt(topods.Vertex(v)) for v in entities(shape,TopAbs_VERTEX)]
            self.assertAlmostEqual(min(p.Y() for p in original_points),expected[1],places=6)
            self.assertEqual(part['loc'], [[0,0,0],[0,0,0,1]])


class HeaderUnits(unittest.TestCase):
    """L39 (R3-6A): the STEP file's length unit and the header's author system come back with the import answer."""

    FIXTURES = Path(__file__).resolve().parent / 'fixtures'

    def test_length_unit_and_author_system_are_read_from_the_file(self):
        for name, unit in (('box-inch.step', 'INCH'), ('box-mm.step', 'millimetre')):
            with self.subTest(file=name):
                _, _, _, units, system = read_step(self.FIXTURES / name)
                self.assertEqual(units, [unit])
                self.assertEqual(system, 'Open CASCADE 7.8')  # FILE_NAME.originating_system, not the preprocessor

    def test_the_import_answer_carries_both_and_the_demo_has_no_author_system(self):
        with tempfile.TemporaryDirectory() as folder:
            payload = convert(self.FIXTURES / 'box-inch.step', Path(folder) / 'inch.kcb')
            self.assertEqual((payload['sourceUnits'], payload['authorSystem']), (['INCH'], 'Open CASCADE 7.8'))
            self.assertEqual(payload['units'], 'mm')  # the converted geometry is millimetres either way
            demo = convert('demo', Path(folder) / 'demo.kcb')
            self.assertEqual((demo['sourceUnits'], demo['authorSystem']), (['millimetre'], None))


if __name__ == '__main__':unittest.main()
