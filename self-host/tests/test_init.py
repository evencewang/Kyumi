import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


INIT = Path(__file__).resolve().parents[1] / "init.py"


class InitTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name)
        source = root / "checkout"
        source.mkdir()
        self.script = source / "init.py"
        shutil.copyfile(INIT, self.script)
        self.cwd = root / "operator"
        self.cwd.mkdir()

    def init(self, *args):
        return subprocess.run(
            [sys.executable, str(self.script), *args],
            cwd=self.cwd, capture_output=True, text=True, check=False,
        )

    def test_origin_matches_the_browser(self):
        cases = (
            ("HTTPS://Kyumi.Example.com:443/", "https://kyumi.example.com", "kyumi.example.com"),
            ("https://kyumi.example.com:8443", "https://kyumi.example.com:8443", "kyumi.example.com"),
            ("https://XN--FA-HIA.DE", "https://xn--fa-hia.de", "xn--fa-hia.de"),
            ("https://192.0.2.1:443", "https://192.0.2.1", "192.0.2.1"),
            ("http://LOCALHOST:80/", "http://localhost", "localhost"),
            ("http://localhost:18095", "http://localhost:18095", "localhost"),
        )
        for index, (provided, origin, host) in enumerate(cases):
            with self.subTest(provided=provided):
                output = self.cwd / f"test-{index}.env"
                result = self.init(provided, "--env-file", output.name)
                self.assertEqual(result.returncode, 0, result.stderr)
                settings = dict(line.split("=", 1) for line in output.read_text().splitlines())
                self.assertEqual(settings["KYUMI_PUBLIC_URL"], origin)
                self.assertEqual(settings["KYUMI_PUBLIC_HOST"], host)
                self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o600)
        self.assertFalse(self.script.with_name(".env").exists())

    def test_rejects_invalid_origins_before_creating_a_file(self):
        output = self.cwd / ".env.try"
        cases = {
            "https://faß.de": "Punycode",
            "https://kyumi.example.com:abc": "port from",
            "https://kyumi.example.com:": "port from",
            "https://kyumi.example.com:0": "port from",
            "https://kyumi.example.com:65536": "port from",
            "https://kyumi.example.com?": "queries",
            "https://kyumi.example.com#": "fragments",
            "https://kyumi.example.com/subpath": "path",
            "https://@kyumi.example.com": "credentials",
            "https://kyumi.exam\nple.com": "whitespace",
            "https://kyumi.example.com\\other": "backslashes",
            "http://kyumi.example.com": "HTTPS origin",
            "https://%65xample.com": "DNS hostname",
            "https://127.1": "canonical dotted IPv4",
            "https://010.0.0.1": "canonical dotted IPv4",
        }
        for origin, error in cases.items():
            with self.subTest(origin=origin):
                result = self.init(origin, "--env-file", output.name)
                self.assertEqual(result.returncode, 2)
                self.assertIn(error, result.stderr)
                self.assertNotIn("Traceback", result.stderr)
                self.assertFalse(output.exists())

    def test_default_path_and_permissions(self):
        result = self.init("https://kyumi.example.com")
        self.assertEqual(result.returncode, 0, result.stderr)
        output = self.script.with_name(".env")
        self.assertTrue(output.is_file())
        self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o600)
        self.assertNotIn("_IMAGE=", output.read_text())
        self.assertFalse((self.cwd / ".env").exists())

    def test_pins_local_images_when_requested(self):
        result = self.init("https://kyumi.example.com", "--image-tag", "v1.1.0")
        self.assertEqual(result.returncode, 0, result.stderr)
        output = self.script.with_name(".env")
        self.assertIn("KYUMI_API_IMAGE=kyumi-api:v1.1.0", output.read_text())
        self.assertIn("KYUMI_WEB_IMAGE=kyumi-web:v1.1.0", output.read_text())
        self.assertIn("KYUMI_MIGRATE_IMAGE=kyumi-migrate:v1.1.0", output.read_text())

    def test_rejects_invalid_image_tags_before_creating_a_file(self):
        output = self.script.with_name(".env")
        for tag in ("", ".v1.1.0", "registry/image", "v" * 129):
            with self.subTest(tag=tag):
                result = self.init("https://kyumi.example.com", "--image-tag", tag)
                self.assertEqual(result.returncode, 2)
                self.assertIn("valid Docker image tag", result.stderr)
                self.assertFalse(output.exists())

    def test_refuses_to_overwrite_existing_files_and_symlinks(self):
        default = self.script.with_name(".env")
        default.write_text("existing deployment\n")
        result = self.init("https://kyumi.example.com")
        self.assertEqual(result.returncode, 2)
        self.assertIn("already exists", result.stderr)
        self.assertEqual(default.read_text(), "existing deployment\n")

        link = self.cwd / ".env.try"
        link.symlink_to(default)
        result = self.init("--env-file", link.name, "http://localhost:18095")
        self.assertEqual(result.returncode, 2)
        self.assertIn("already exists", result.stderr)
        self.assertEqual(default.read_text(), "existing deployment\n")
