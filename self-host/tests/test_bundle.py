import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SELF_HOST = Path(__file__).resolve().parents[1]
DOCKER = """
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
import tarfile

args = sys.argv[1:]
with Path("calls").open("a") as log:
    print(json.dumps(args), file=log)
if args[0] == "version":
    print("28.0.4 linux/amd64")
elif args[:2] == ["image", "inspect"]:
    if not Path("loaded").exists():
        sys.exit(1)
    image = args[-1]
    if Path("containerd").exists():
        image = "descriptor-" + image
    digest = "sha256:" + sha256(image.encode()).hexdigest()
    if Path("conflict").exists():
        digest = "sha256:" + "0" * 64
    print(digest + " linux/amd64")
elif args[:2] == ["image", "save"]:
    def add(name, content):
        member = tarfile.TarInfo(name)
        member.size = len(content)
        archive.addfile(member, BytesIO(content))

    with tarfile.open(args[3], "w") as archive:
        manifest = []
        descriptors = []
        for image in args[4:]:
            add(image, image.encode())
            manifest.append({"Config": image, "RepoTags": [image]})
            descriptors.append({
                "digest": "sha256:" + sha256(("descriptor-" + image).encode()).hexdigest(),
                "annotations": {"io.containerd.image.name": "docker.io/library/" + image},
            })
        add("manifest.json", json.dumps(manifest).encode())
        add("index.json", json.dumps({"manifests": descriptors}).encode())
elif args[:2] == ["image", "load"]:
    Path("loaded").touch()
else:
    assert args[0] == "compose" and "build" not in args
"""


class BundleTest(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name)
        docker = root / "docker"
        docker.write_text(f"#!{sys.executable}\n{DOCKER}")
        docker.chmod(0o700)
        self.env = {**os.environ, "PATH": str(root) + os.pathsep + os.environ["PATH"]}
        (root / "loaded").touch()
        self.bundle = root / "bundle"
        subprocess.run(
            ["sh", SELF_HOST / "package.sh", "v1.2.0-prebuilt", self.bundle],
            cwd=root, env=self.env, check=True,
        )

    def launch(self, *args):
        return subprocess.run(
            [sys.executable, "try.py", *args], cwd=self.bundle, env=self.env, capture_output=True, text=True,
        )

    def calls(self):
        return [json.loads(line) for line in (self.bundle / "calls").read_text().splitlines()]

    def test_trial_loads_once_and_stops_without_removing_data(self):
        compose = (self.bundle / "compose.yaml").read_text()
        self.assertNotIn("${KYUMI_API_IMAGE", compose)
        self.assertEqual(compose.count("pull_policy: never"), 5)
        self.assertIn("image: postgres:", compose)
        self.assertTrue((self.bundle / "box-mm.step").is_file())
        for args in ([], ["down"], []):
            result = self.launch(*args)
            self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        self.assertEqual(calls.count(["image", "load", "-i", "images.tar.gz"]), 1)
        self.assertEqual([c[-1] for c in calls if c[0] == "compose"], ["--wait", "down", "--wait"])
        self.assertFalse((self.bundle / ".env").exists())

    def test_corrupt_archive_and_tag_conflict_block_startup(self):
        (self.bundle / "images.tar.gz").write_bytes(b"corrupt")
        self.assertNotEqual(self.launch().returncode, 0)
        (self.bundle / "loaded").touch()
        (self.bundle / "conflict").touch()
        self.assertIn("another image", self.launch().stderr)
        self.assertFalse(any(c[0] == "compose" or "load" in c for c in self.calls()))

    def test_containerd_reports_the_descriptor_on_load_and_restart(self):
        (self.bundle / "containerd").touch()
        for _ in range(2):
            result = self.launch()
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.calls().count(["image", "load", "-i", "images.tar.gz"]), 1)
