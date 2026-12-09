"""S1.2: the converter declares its output identity in an OCC-free module (add-converter-golden-gate)."""

import ast
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

PARENT = Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages

from kyumi_cad_service import basis, convert, geometry  # noqa: E402


class Basis(unittest.TestCase):
    def test_a_fresh_interpreter_reads_the_basis_without_loading_the_kernel(self):
        code = ("import json, sys; import kyumi_cad_service.basis as b; "
                "print(json.dumps({'kernel': sorted(m for m in sys.modules if m == 'OCC' or m.startswith('OCC.')), "
                "'values': [b.CONVERTER_OUTPUT_VERSION, b.SCHEMA, b.CONVERTER, b.ANGULAR_DEFLECTION]}))")
        out = subprocess.run([sys.executable, "-c", code], cwd=PARENT, capture_output=True, text=True, check=True)
        result = json.loads(out.stdout)
        self.assertEqual(result["kernel"], [])
        self.assertEqual(result["values"], ["canonical-xcaf-2-out2", 3, "canonical-xcaf-2", 0.12])

    def test_the_basis_module_imports_nothing(self):
        tree = ast.parse(Path(basis.__file__).read_text())
        self.assertEqual([node for node in ast.walk(tree) if isinstance(node, (ast.Import, ast.ImportFrom))], [])

    def test_geometry_re_exports_the_basis_and_the_converter_has_no_angle_of_its_own(self):
        self.assertEqual((geometry.SCHEMA, geometry.CONVERTER), (basis.SCHEMA, basis.CONVERTER))
        # One angle: the contract's settings and the mesher both name basis.ANGULAR_DEFLECTION (convert.py has no literal).
        tree = ast.parse(Path(convert.__file__).read_text())
        literals = [node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and node.value == 0.12]
        self.assertEqual(literals, [])
        names = [node.id for node in ast.walk(tree) if isinstance(node, ast.Name) and node.id == "ANGULAR_DEFLECTION"]
        self.assertEqual(len(names), 2)

    def test_a_conversion_reads_its_identity_from_the_basis(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {"KYUMI_CAD_DEV_SOURCE_HASH": "0"}):
            payload = convert.convert("demo", Path(folder) / "demo.kcb")
        contract = payload["contract"]
        self.assertEqual(contract["converterVersion"], basis.CONVERTER_OUTPUT_VERSION)
        self.assertEqual(contract["schemaVersion"], basis.SCHEMA)
        self.assertEqual(contract["settings"]["angularDeflection"], basis.ANGULAR_DEFLECTION)


if __name__ == "__main__":
    unittest.main()
