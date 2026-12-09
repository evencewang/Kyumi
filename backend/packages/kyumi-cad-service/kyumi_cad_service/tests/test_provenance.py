"""S1.2: the converter reports its provenance outside the identity (add-converter-golden-gate design Decision 15)."""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

PARENT = Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages

from kyumi_cad_service import basis, geometry, provenance  # noqa: E402
from kyumi_cad_service.convert import convert  # noqa: E402


def adopted_implementation_hash(package):
    """The hash exactly as the adopted converter computed it in geometry.py (row 0r, 0.1.0rc1)."""
    geometry_file = package / "geometry.py"
    return hashlib.sha256(
        geometry_file.read_bytes()
        + geometry_file.with_name("convert.py").read_bytes()
        + geometry_file.with_name("resolver.py").read_bytes()
        + geometry_file.with_name("references.py").read_bytes()
        + geometry_file.with_name("part_geometry.py").read_bytes()
        + geometry_file.with_name("display_format.py").read_bytes()
        + b"".join(path.read_bytes() for path in sorted(geometry_file.parent.glob("xcaf*.py")))
    ).hexdigest()[:16]


class Provenance(unittest.TestCase):
    def test_provenance_is_read_without_loading_the_kernel(self):
        code = ("import json, sys; from kyumi_cad_service import provenance as p; "
                "values = [p.implementation_hash(), p.environment_fingerprint(), p.native_environment()]; "
                "print(json.dumps({'kernel': sorted(m for m in sys.modules if m == 'OCC' or m.startswith('OCC.')), "
                "'values': values}))")
        out = subprocess.run([sys.executable, "-c", code], cwd=PARENT, capture_output=True, text=True, check=True)
        result = json.loads(out.stdout)
        self.assertEqual(result["kernel"], [])
        implementation, fingerprint, environment = result["values"]
        self.assertRegex(implementation, r"^[0-9a-f]{16}$")
        self.assertRegex(fingerprint, r"^[0-9a-f]{64}$")
        self.assertEqual(set(environment), {"python", "numpy", "tbb", "libc", "csf"})

    def test_the_implementation_hash_is_unchanged_by_the_move(self):
        package = Path(provenance.__file__).parent
        self.assertEqual(provenance.implementation_hash(), adopted_implementation_hash(package))
        self.assertIs(geometry.implementation_hash, provenance.implementation_hash)  # the old name stays an alias

    def test_the_fingerprint_follows_the_environment(self):
        environment = provenance.native_environment()
        self.assertEqual(provenance.environment_fingerprint(environment), provenance.environment_fingerprint())
        numpy = environment["numpy"] or {"version": "2.0.0", "build": None, "installer": "pip"}
        for changed in ({**environment, "numpy": {**numpy, "build": "other"}},
                        {**environment, "python": "3.12.99"},
                        {**environment, "libc": "glibc 9.99"},
                        {**environment, "csf": {"CSF_EXAMPLE": "1"}}):
            self.assertNotEqual(provenance.environment_fingerprint(changed), provenance.environment_fingerprint(environment))
        with mock.patch.dict(os.environ, {"CSF_GOLDEN_TEST": "x"}):
            self.assertEqual(provenance.native_environment()["csf"].get("CSF_GOLDEN_TEST"), "x")

    def test_provenance_enters_no_basis_contract_or_output_byte(self):
        implementation, fingerprint = provenance.implementation_hash(), provenance.environment_fingerprint()
        values = [basis.CONVERTER_OUTPUT_VERSION, basis.SCHEMA, basis.CONVERTER, basis.ANGULAR_DEFLECTION]
        self.assertFalse(any(implementation in str(value) or fingerprint in str(value) for value in values))
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {"KYUMI_CAD_DEV_SOURCE_HASH": "0"}):
            payload = convert("demo", Path(folder) / "demo.kcb")
            bundle = Path(folder) / "bundles" / payload["bundleId"]
            members = {path.name: path.read_bytes() for path in bundle.iterdir()}
        self.assertEqual(set(payload["contract"]), {"sourceDigest", "schemaVersion", "converterVersion", "kernelVersion",
                                                    "kernelPackages", "kernelBuilds", "settings", "units",
                                                    "importGeneration"})
        for name, data in members.items():
            self.assertNotIn(implementation.encode(), data, name)
            self.assertNotIn(fingerprint.encode(), data, name)


if __name__ == "__main__":
    unittest.main()
