import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SELF_HOST = Path(__file__).resolve().parents[1]
CONFIG_FILES = ("compose.yaml", "provider-roles.sql", "blob-schema.sql", "auth-schema.sql")
IMAGE = "kyumi-api:v1.1.0"
IMAGE_ID = "sha256:" + "a" * 64
SECRET = "test-secret-that-should-never-be-printed"

MOCK_DOCKER = r'''
import hashlib
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as log:
    print(json.dumps(args), file=log)
fail = os.environ.get("FAKE_FAIL", "")
image = "kyumi-api:v1.1.0"
image_id = "sha256:" + "a" * 64
services = ("db", "auth", "storage", "web", "migrate", "api", "geometry", "conversion")
namespace_workers = {"api", "geometry", "conversion"}

def config_hash(service, settings):
    return hashlib.sha256((service + settings).encode()).hexdigest()

if args[:2] == ["volume", "ls"]:
    if "label=com.docker.compose.volume=kyumi-db-data" in args and fail != "missing-volume":
        print("kyumi_kyumi-db-data")
    if "label=com.docker.compose.volume=blob-data" in args:
        print("kyumi_blob-data")
    if fail == "occupied" and "label=com.docker.compose.project=new-kyumi" in args:
        print("new-kyumi_blob-data")
    if fail == "name-collision" and "--filter" not in args:
        print("new-kyumi_kyumi-db-data")
    sys.exit(0)
if args[:1] == ["ps"]:
    if fail == "still-mounted" and "volume=kyumi_blob-data" in args:
        print("other-container")
    if fail == "container-exists" and "label=com.docker.compose.project=new-kyumi" in args:
        print("old-container")
    if "label=com.docker.compose.project=kyumi" in args:
        print("\n".join(service for service in services if fail != "missing-record" or service != "auth"))
    sys.exit(0)
if args[:2] == ["network", "ls"]:
    if fail == "network-collision":
        print("new-kyumi_default")
    sys.exit(0)
if args[:2] == ["image", "inspect"]:
    assert args[-1] == image, args
    print("sha256:" + "b" * 64 if fail == "different-image" else image_id)
    sys.exit(0)
if args[:2] == ["container", "inspect"]:
    path = Path(os.environ["FAKE_INSTALL_DIR"])
    settings = os.environ["FAKE_DEPLOYED_ENV"]
    for service in args[4:]:
        assert service in services, args
        labels = {
            "com.docker.compose.project": "kyumi",
            "com.docker.compose.project.working_dir": str(path),
            "com.docker.compose.project.config_files": str(path / "compose.yaml"),
            "com.docker.compose.service": service,
            "com.docker.compose.config-hash": config_hash(service, settings + ("container:web" if service in namespace_workers else "")),
            "com.docker.compose.oneoff": "False",
        }
        if fail == "wrong-config-file" and service == "geometry":
            labels["com.docker.compose.project.config_files"] += ",override.yaml"
        print(json.dumps([labels, image, "sha256:" + "b" * 64 if fail == "changed-tag" else image_id]))
    sys.exit(0)

assert args[0] == "compose", args
assert args[1:8:2] == ["--project-name", "--project-directory", "--file", "--env-file"], args
project, directory, config, envfile = args[2:9:2]
assert Path(config) == Path(directory) / "compose.yaml", args
assert Path(envfile) == Path(directory) / ".env" and Path(envfile).is_file(), args
command = args[9:]
if command == ["config", "--format", "json"]:
    def service(key, path):
        return {"volumes": [{"type": "volume", "source": key, "target": path}]}
    config = {
        "services": {
            "db": service("kyumi-db-data", "/var/lib/postgresql/data"),
            "storage": service("blob-data", "/var/lib/storage"),
        },
        "volumes": {key: {"name": f"{project}_{key}"} for key in ("kyumi-db-data", "blob-data")},
    }
    config["services"]["storage"]["environment"] = {"KYUMI_BLOB_BACKEND": "s3" if fail == "s3" else "file"}
    if fail == "external-volume":
        config["volumes"]["blob-data"]["external"] = True
    print(json.dumps(config))
elif command == ["config", "--images"]:
    print(image)
elif command == ["config", "--hash=*"]:
    settings = Path(envfile).read_text()
    for service in services:
        print(service, config_hash(service, settings))
elif command == ["ps", "--status", "running", "--services", "--orphans=false"]:
    if fail != "already-stopped":
        print("web\nauth")
elif command[0] == "stop":
    sys.exit(1 if fail == "stop" else 0)
elif command[0] == "start":
    assert command == ["start", "--", "web", "auth"], args
    sys.exit(1 if fail == "start" else 0)
elif command[0] == "run":
    assert command[command.index("--pull") + 1] == "never", args
    service = command[command.index("tar") + 1]
    if "-cpf" in command:
        print(service + " archive")
        if service == "storage" and fail == "archive":
            sys.exit(1)
    else:
        assert "--numeric-owner" in command, args
        assert sys.stdin.read().strip() == service + " archive", args
        if service == "storage" and fail == "extract":
            sys.exit(1)
elif command == ["up", "-d", "--wait", "--no-build", "--pull", "never"]:
    sys.exit(1 if fail == "up" else 0)
else:
    raise AssertionError(args)
'''


class OperationsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.install = self.root / "running install"
        self.install.mkdir()
        for name in CONFIG_FILES:
            shutil.copyfile(SELF_HOST / name, self.install / name)
        self.original_env = f"SMTP_PASSWORD={SECRET}\n"
        (self.install / ".env").write_text(self.original_env)
        self.backup = self.root / "cold backup"
        self.destination = self.root / "restored install"
        self.log = self.root / "docker.jsonl"
        docker = self.root / "docker"
        docker.write_text(f"#!{sys.executable}\n{MOCK_DOCKER}")
        docker.chmod(0o700)

    def run_script(self, script, arguments, failure="", **overrides):
        self.log.unlink(missing_ok=True)
        result = subprocess.run(
            ["sh", SELF_HOST / script, *arguments],
            cwd=self.root,
            env={
                "PATH": f"{self.root}:{os.environ['PATH']}",
                "FAKE_LOG": str(self.log),
                "FAKE_FAIL": failure,
                "FAKE_INSTALL_DIR": str(self.install),
                "FAKE_DEPLOYED_ENV": self.original_env,
                **overrides,
            },
            text=True,
            capture_output=True,
        )
        self.assertNotIn(SECRET, result.stdout + result.stderr)
        self.commands = [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []
        self.compose = [args[9:] for args in self.commands if args[0] == "compose"]
        return result

    def run_backup(self, failure="", **overrides):
        return self.run_script("backup.sh", ("kyumi", self.install, self.backup), failure, **overrides)

    def run_restore(self, failure=""):
        return self.run_script("restore.sh", ("new-kyumi", self.backup, self.destination), failure)

    def assert_success(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_backup_and_restore(self):
        self.assert_success(self.run_backup())
        self.assertEqual([command[0] for command in self.compose[-4:]], ["stop", "run", "run", "start"])
        self.assertEqual(self.backup.stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.backup / "deployment.env").stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.backup / "images.txt").read_text(), f"{IMAGE} {IMAGE_ID}\n")
        self.assert_success(self.run_restore())
        self.assertEqual([command[0] for command in self.compose[-3:]], ["run", "run", "up"])
        self.assertEqual((self.destination / ".env").read_text(), f"SMTP_PASSWORD={SECRET}\n")
        self.assertTrue(all(args[2] == "new-kyumi" for args in self.commands if args[0] == "compose"))

    def test_bad_backup_inputs_do_not_stop_services(self):
        for failure in ("missing-volume", "s3", "external-volume", "changed-tag"):
            with self.subTest(failure=failure):
                self.assertNotEqual(self.run_backup(failure).returncode, 0)
                self.assertFalse(self.backup.exists())
                self.assertFalse(any(command[0] in ("stop", "run", "start") for command in self.compose))
        self.assertNotEqual(self.run_backup(SMTP_PASSWORD="ambient-override").returncode, 0)
        self.assertEqual(self.commands, [])

    def test_stop_or_archive_failure_restarts_prior_services_and_cleans_up(self):
        for failure in ("stop", "archive", "still-mounted"):
            with self.subTest(failure=failure):
                self.assertNotEqual(self.run_backup(failure).returncode, 0)
                self.assertEqual(self.compose[-1][0], "start")
                self.assertFalse(self.backup.exists())

    def test_mismatched_install_or_environment_never_stops_services(self):
        wrong_install = self.root / "another install"
        shutil.copytree(self.install, wrong_install)
        result = self.run_script("backup.sh", ("kyumi", wrong_install, self.backup))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("do not match this installation", result.stderr)
        self.assertFalse(any(command[0] in ("stop", "run", "start") for command in self.compose))
        self.assertFalse(self.backup.exists())

        (self.install / ".env").write_text(self.original_env + "KYUMI_PUBLIC_URL=https://somewhere.example.test\n")
        result = self.run_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not match this installation configuration", result.stderr)
        self.assertFalse(any(command[0] in ("stop", "run", "start") for command in self.compose))
        self.assertFalse(self.backup.exists())

    def test_requires_critical_containers_and_checks_all_container_labels(self):
        for failure in ("missing-record", "wrong-config-file"):
            with self.subTest(failure=failure):
                self.assertNotEqual(self.run_backup(failure).returncode, 0)
                self.assertFalse(any(command[0] in ("stop", "run", "start") for command in self.compose))
                self.assertFalse(self.backup.exists())

    def test_compares_canonical_paths_and_accepts_worker_namespace_hashes(self):
        alias = self.root / "alias directory"
        alias.symlink_to(self.install)
        self.assert_success(self.run_backup(FAKE_INSTALL_DIR=str(alias)))

    def test_failed_archive_and_cleanup_still_restarts_prior_services(self):
        rm = self.root / "rm"
        rm.write_text("#!/bin/sh\nexit 1\n")
        rm.chmod(0o700)
        result = self.run_backup("archive")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Could not remove the incomplete backup", result.stderr)
        self.assertEqual(self.compose[-1][0], "start")
        self.assertFalse((self.backup / "SHA256SUMS").exists())

    def test_restart_failure_keeps_completed_backup(self):
        self.assertNotEqual(self.run_backup("start").returncode, 0)
        self.assertIn("deployment.env", (self.backup / "SHA256SUMS").read_text())

    def test_backup_leaves_already_stopped_services_stopped(self):
        self.assert_success(self.run_backup("already-stopped"))
        self.assertFalse(any(command[0] == "start" for command in self.compose))

    def test_restore_rejects_changed_env_and_unrelated_manifest_paths(self):
        self.assert_success(self.run_backup())
        env = self.backup / "deployment.env"
        original = env.read_text()
        env.write_text("SMTP_PASSWORD=changed\n")
        self.assertNotEqual(self.run_restore().returncode, 0)
        self.assertEqual(self.commands, [])
        env.write_text(original)
        with (self.backup / "SHA256SUMS").open("a") as manifest:
            manifest.write(f"{'0' * 64}  ../outside\n")
        self.assertNotEqual(self.run_restore().returncode, 0)
        self.assertEqual(self.commands, [])
        self.assertFalse(self.destination.exists())

    def test_restore_refuses_symlink_even_if_contents_match(self):
        self.assert_success(self.run_backup())
        env = self.backup / "deployment.env"
        env.unlink()
        env.symlink_to(self.install / ".env")
        self.assertNotEqual(self.run_restore().returncode, 0)
        self.assertEqual(self.commands, [])

    def test_restore_refuses_existing_docker_resources_or_mismatched_images(self):
        self.assert_success(self.run_backup())
        for failure in ("occupied", "name-collision", "network-collision", "container-exists", "different-image"):
            with self.subTest(failure=failure):
                self.assertNotEqual(self.run_restore(failure).returncode, 0)
                self.assertFalse(any(command[0] in ("run", "up") for command in self.compose))
                self.assertFalse(self.destination.exists())

    def test_restore_keeps_diagnostics_and_volumes_on_partial_failure(self):
        self.assert_success(self.run_backup())
        for failure, last_command in (("extract", "run"), ("up", "up")):
            with self.subTest(failure=failure):
                self.destination = self.root / failure
                result = self.run_restore(failure)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Restore stopped", result.stderr)
                self.assertEqual(self.compose[-1][0], last_command)
                self.assertTrue(self.destination.is_dir())
                self.assertFalse(any(args[:2] == ["volume", "rm"] or "down" in args for args in self.commands))

    def test_existing_destination_paths_are_never_changed(self):
        self.backup.mkdir()
        self.assertNotEqual(self.run_backup().returncode, 0)
        self.assertEqual(self.commands, [])
        self.backup.rmdir()
        self.assert_success(self.run_backup())
        self.destination.mkdir()
        self.assertNotEqual(self.run_restore().returncode, 0)
        self.assertEqual(self.commands, [])


if __name__ == "__main__":
    unittest.main()
