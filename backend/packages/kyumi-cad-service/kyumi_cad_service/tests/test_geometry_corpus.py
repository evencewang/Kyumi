"""Whole-input coverage guards against silently dropping open faces beside solids."""
import json, subprocess, sys, tempfile, unittest
from pathlib import Path
PARENT=Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages
from kyumi_cad_service.fixtures import make_fixtures
from kyumi_cad_service.display_format import read_display

class GeometryCorpus(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.temporary=tempfile.TemporaryDirectory();cls.directory,cls.manifest=make_fixtures(Path(cls.temporary.name))
    @classmethod
    def tearDownClass(cls):cls.temporary.cleanup()
    def test_every_input_face_is_rendered(self):
        for fixture in self.manifest:
            with self.subTest(file=fixture['file']):
                source=self.directory/fixture['file'];output=source.with_suffix('.kcb')
                result=subprocess.run([sys.executable,'-m','kyumi_cad_service.convert',str(source),str(output)],cwd=PARENT,capture_output=True,text=True,timeout=120)
                self.assertEqual(result.returncode,0,result.stderr)
                bundle=read_display(output)
                self.assertEqual(bundle['stats']['faces'],fixture['expected_faces'])
                for part in bundle['shapes']['parts']:
                    shape=part['shape']
                    self.assertEqual(len(shape['normals']),len(shape['vertices']))
                    self.assertEqual(sum(shape['triangles_per_face'])*3,len(shape['triangles']))
                    self.assertEqual(sum(shape['segments_per_edge'])*6,len(shape['edges']))
                    self.assertTrue(all(0<=i<len(shape['vertices'])//3 for i in shape['triangles']))
    def test_malformed_file_fails(self):
        result=subprocess.run([sys.executable,'-m','kyumi_cad_service.convert',str(self.directory/'malformed.step'),str(self.directory/'invalid.kcb')],cwd=PARENT,capture_output=True,text=True,timeout=30)
        self.assertNotEqual(result.returncode,0)
        self.assertFalse((self.directory/'invalid.kcb').exists())

if __name__=='__main__':unittest.main()
