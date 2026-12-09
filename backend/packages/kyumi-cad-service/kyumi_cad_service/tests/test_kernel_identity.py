"""G3: the exact kernel packages and builds key the bundle id and every cache; a patch bump or a same-version
rebuild moves them all. The records must belong to the imported OCC; anything else refuses."""

import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

PARENT = Path(__file__).resolve().parents[2]  # the package's parent: the checkout, or site-packages

import OCC
import kyumi_cad_service
from kyumi_cad_service import app
from kyumi_cad_service import properties
from kyumi_cad_service.convert import convert
from kyumi_cad_service import basis, geometry
from kyumi_cad_service.geometry import identity
from kyumi_cad_service.kernel import (PACKAGES, KernelIdentityError, conda_meta_directory, kernel_builds, kernel_identity,
                    kernel_packages, occ_init_file, read_kernel)


def bump_patch(version):
    """7.9.3 -> 7.9.4, 7.8.1.1 -> 7.8.1.2: the smallest release a package could move by."""
    head, _, last = version.rpartition(".")
    return f"{head}.{int(last) + 1}"


def bump_build(build):
    """all_he6d032a_203 -> all_he6d032a_204: a conda-forge rebuild of the same version."""
    head, _, number = build.rpartition("_")
    return f"{head}_{int(number) + 1}"


OCC_FILE = "lib/python3.12/site-packages/OCC/__init__.py"


def fake_prefix(folder, occ="7.9.3", occ_build="all_h4856ae7_203", files=(OCC_FILE,)):
    """A prefix with conda-meta records and the OCC file those records list."""
    prefix = Path(folder)
    (prefix / "conda-meta").mkdir(parents=True, exist_ok=True)
    (prefix / OCC_FILE).parent.mkdir(parents=True, exist_ok=True)
    (prefix / OCC_FILE).write_text("")
    record(prefix / "conda-meta", "pythonocc-core", "7.9.3", "all_he6d032a_203", list(files))
    if occ is not None:
        record(prefix / "conda-meta", "occt", occ, occ_build)
    return prefix / "conda-meta", prefix / OCC_FILE


def lookalike_only(folder):
    """No occt record, only another package whose file name starts with "occt-"."""
    meta, occ_file = fake_prefix(folder, occ=None)
    record(meta, "occt-extras", "1.0")
    return meta, occ_file


def record(directory, name, version, build="h0_0", files=()):
    (directory / f"{name}-{version}-{build}.json").write_text(
        json.dumps({"name": name, "version": version, "build": build, "files": list(files)}))


class KernelIdentity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        cls.directory = Path(cls.temporary.name)
        cls.payload = convert("demo", cls.directory / "demo.json")

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def test_packages_come_from_the_records_of_the_imported_occ(self):
        # Read the records independently: the prefix that holds the imported OCC package.
        occ_file = Path(OCC.__file__).absolute()
        prefix = next(p for p in occ_file.parents if (p / "conda-meta").is_dir())
        versions, builds = {}, {}
        for name in PACKAGES:
            rows = [json.loads(p.read_text()) for p in (prefix / "conda-meta").glob(f"{name}-*.json")]
            rows = [row for row in rows if row["name"] == name]
            self.assertEqual(len(rows), 1, name)
            versions[name], builds[name] = rows[0]["version"], rows[0]["build"]
            if name == "pythonocc-core":
                self.assertIn(occ_file.relative_to(prefix).as_posix(), rows[0]["files"])
        self.assertEqual(occ_init_file(), occ_file)
        self.assertEqual(conda_meta_directory(), prefix / "conda-meta")
        self.assertEqual(kernel_packages(), versions)
        self.assertEqual(kernel_builds(), builds)
        self.assertEqual(kernel_identity(), ";".join(f"{n}={versions[n]}={builds[n]}" for n in PACKAGES))

    def test_the_contract_carries_the_exact_packages_and_builds_and_hashes_to_the_bundle_id(self):
        for contract in (self.payload["contract"],
                         json.loads((self.directory / "bundles" / self.payload["bundleId"] / "manifest.json").read_text())["contract"]):
            self.assertEqual(contract["kernelPackages"], kernel_packages())
            self.assertEqual(contract["kernelBuilds"], kernel_builds())
            self.assertEqual(contract["kernelVersion"], OCC.VERSION)
            self.assertEqual(hashlib.sha256(json.dumps(contract, sort_keys=True).encode()).hexdigest(), self.payload["bundleId"])

    def test_a_patch_bump_or_a_rebuild_of_either_package_moves_the_bundle_id_and_every_cache_key(self):
        versions, builds = kernel_packages(), kernel_builds()
        contract = self.payload["contract"]
        args = (contract["sourceDigest"], contract["settings"], contract["kernelVersion"])
        same, _ = identity(*args, versions, builds)
        self.assertEqual(same, self.payload["bundleId"])
        self.assertEqual(app.cache_version(kernel_identity(versions, builds)), app.CACHE_VERSION)
        self.assertEqual(properties.calculation_version(kernel_identity(versions, builds)), properties.CALCULATION_VERSION)
        for name in PACKAGES:
            for change, moved_versions, moved_builds in [
                    ("patch bump", {**versions, name: bump_patch(versions[name])}, builds),
                    ("same-version rebuild", versions, {**builds, name: bump_build(builds[name])})]:
                with self.subTest(package=name, change=change):
                    moved, moved_contract = identity(*args, moved_versions, moved_builds)
                    self.assertNotEqual(moved, self.payload["bundleId"])
                    self.assertEqual((moved_contract["kernelPackages"], moved_contract["kernelBuilds"]), (moved_versions, moved_builds))
                    text = kernel_identity(moved_versions, moved_builds)
                    self.assertNotEqual(app.cache_version(text), app.CACHE_VERSION)
                    self.assertNotEqual(properties.calculation_version(text), properties.CALCULATION_VERSION)

    def test_converter_version_is_the_declared_output_version_and_the_source_hash_only_on_a_development_machine(self):
        """S1.2 (D60 decision 2): a release's identity is basis.CONVERTER_OUTPUT_VERSION whatever the package version,
        so a new package version keeps every id and a new output version moves it; only KYUMI_CAD_DEV_SOURCE_HASH=1
        adds the source hash (L38, R4-6A, CC19)."""
        contract = self.payload["contract"]
        args = (contract["sourceDigest"], contract["settings"], contract["kernelVersion"], kernel_packages(), kernel_builds())
        with mock.patch.dict(os.environ, {"KYUMI_CAD_DEV_SOURCE_HASH": "0"}):
            release_id, release = identity(*args)
            self.assertEqual(release["converterVersion"], basis.CONVERTER_OUTPUT_VERSION)
            self.assertEqual(release["converterVersion"], "canonical-xcaf-2-out2")  # per-definition-work-units' output
            release_cache = app.cache_version("kernel")
            with mock.patch.object(geometry, "implementation_hash", return_value="0" * 16):
                self.assertEqual(identity(*args)[0], release_id)  # the source is not part of a release's identity
            with mock.patch.object(kyumi_cad_service, "__version__", "0.0.0"):
                self.assertEqual(identity(*args)[0], release_id)  # a new package version keeps the id
            with mock.patch.object(basis, "CONVERTER_OUTPUT_VERSION", "canonical-xcaf-2-out3"):
                moved_id, moved = identity(*args)
            self.assertNotEqual(moved_id, release_id)  # a new output version moves it
            self.assertEqual(moved["converterVersion"], "canonical-xcaf-2-out3")
        with mock.patch.dict(os.environ, {"KYUMI_CAD_DEV_SOURCE_HASH": "1"}):
            dev_id, dev = identity(*args)
            self.assertEqual(dev["converterVersion"], f"{basis.CONVERTER_OUTPUT_VERSION}-{geometry.implementation_hash()}")
            self.assertNotEqual(dev_id, release_id)
            self.assertNotEqual(app.cache_version("kernel"), release_cache)
            with mock.patch.object(geometry, "implementation_hash", return_value="0" * 16):
                self.assertNotEqual(identity(*args)[0], dev_id)  # on a development machine an edit moves the id
        self.assertEqual(dev["converterVersion"].startswith(release["converterVersion"] + "-"), True)

    def test_health_reports_the_kernel_packages_and_builds(self):
        handler = app.Handler.__new__(app.Handler)
        handler.path = "/api/health"
        replies = []
        handler.reply = lambda code, payload: replies.append((code, payload))
        handler.do_GET()
        code, health = replies[0]
        self.assertEqual(code, 200)
        self.assertEqual((health["kernelPackages"], health["kernelBuilds"], health["cacheVersion"]),
                         (kernel_packages(), kernel_builds(), app.CACHE_VERSION))

    def test_records_must_exist_be_single_readable_complete_and_own_the_imported_occ(self):
        with tempfile.TemporaryDirectory() as folder:
            meta, occ_file = fake_prefix(folder)
            self.assertEqual(read_kernel(meta, occ_file), ({"pythonocc-core": "7.9.3", "occt": "7.9.3"},
                                                           {"pythonocc-core": "all_he6d032a_203", "occt": "all_h4856ae7_203"}))
            self.assertEqual(conda_meta_directory(occ_file), meta)
        with tempfile.TemporaryDirectory() as folder:  # no conda-meta anywhere above the OCC file
            loose = Path(folder) / "site-packages" / "OCC" / "__init__.py"
            loose.parent.mkdir(parents=True)
            loose.write_text("")
            with self.assertRaises(KernelIdentityError):
                conda_meta_directory(loose)
        makers = {
            "missing occt record": lambda f: fake_prefix(f, occ=None),
            "look-alike name only": lookalike_only,
            "two occt records": lambda f: (fake_prefix(f), record(Path(f) / "conda-meta", "occt", "7.9.4", "h1_0"))[0],
            "unreadable record": lambda f: (fake_prefix(f), (Path(f) / "conda-meta" / "occt-7.9.9-broken.json").write_text("{not json"))[0],
            "empty version": lambda f: fake_prefix(f, occ=""),
            "empty build": lambda f: fake_prefix(f, occ_build=""),
            "record does not list the imported OCC": lambda f: fake_prefix(f, files=("lib/python3.12/site-packages/other/__init__.py",)),
        }
        for label, make in makers.items():
            with self.subTest(case=label), tempfile.TemporaryDirectory() as folder:
                meta, occ_file = make(folder)
                with self.assertRaises(KernelIdentityError):
                    read_kernel(meta, occ_file)
        with self.subTest(case="OCC outside the records' prefix"), tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as other:
            meta, _ = fake_prefix(folder)
            _, elsewhere = fake_prefix(other)
            with self.assertRaises(KernelIdentityError):
                read_kernel(meta, elsewhere)


class Hosting(unittest.TestCase):
    """G3 correction round: the convert limit is configurable and measure requests wait longer for the one slot."""

    def test_convert_timeout_defaults_to_300_s_and_reads_the_environment(self):
        code = "from kyumi_cad_service import app; print(app.CONVERT_TIMEOUT)"
        for env, expected in [({}, "300"), ({"CAD_LAB_CONVERT_TIMEOUT": "45"}, "45")]:
            base = {k: v for k, v in os.environ.items() if k != "CAD_LAB_CONVERT_TIMEOUT"}
            out = subprocess.run([sys.executable, "-c", code], cwd=PARENT, env={**base, **env}, capture_output=True, text=True, check=True)
            self.assertEqual(out.stdout.split()[-1], expected)

    def test_the_convert_limit_and_its_message_use_the_same_setting(self):
        handler = app.Handler.__new__(app.Handler)
        replies, calls = [], []
        handler.reply = lambda code, payload: replies.append((code, payload))

        def slow(script, args, timeout, body=None, wait=app.IMPORT_WAIT):
            calls.append((script, timeout, wait))
            raise subprocess.TimeoutExpired(script, timeout)
        handler.worker = slow
        with mock.patch.object(app, "CONVERT_TIMEOUT", 7), tempfile.TemporaryDirectory() as folder, mock.patch.object(app, "DATA", Path(folder)):
            handler.convert("demo", "g3-timeout-test")
        self.assertEqual(calls, [("convert.py", 7, app.IMPORT_WAIT)])
        self.assertEqual(replies, [(422, {"error": "STEP processing exceeded 7 seconds"})])

    def test_measure_waits_up_to_10_s_for_the_slot_and_imports_1_s_work_stays_one_at_a_time(self):
        self.assertEqual((app.IMPORT_WAIT, app.MEASURE_WAIT), (1, 10))
        handler = app.Handler.__new__(app.Handler)
        # The measure route passes its longer wait.
        seen = []
        handler.worker = lambda script, args, timeout, body=None, wait=app.IMPORT_WAIT: (seen.append((script, timeout, wait)), '{"ok": true}')[1]
        handler.reply = lambda code, payload: seen.append(code)
        body = json.dumps({"operation": "references"}).encode()
        handler.path, handler.headers, handler.rfile = "/api/measure", {"Content-Length": str(len(body))}, io.BytesIO(body)
        handler.connection = mock.Mock()
        with mock.patch.object(app, "DATA", Path(tempfile.gettempdir())):  # serve() sets DATA; the handler is used bare here
            handler.do_POST()
        self.assertEqual(seen, [("measure.py", 30, 10), 200])
        # The real worker: while the slot is held, a 0.2 s wait refuses "busy" and a longer wait gets the slot
        # only after release; the slot is never shared.
        worker = app.Handler.worker.__get__(handler)
        self.assertTrue(app.NATIVE.acquire(timeout=5))
        try:
            started = time.perf_counter()
            with self.assertRaisesRegex(ValueError, "busy"):
                worker("measure.py", [], 30, None, wait=0.2)
            self.assertGreaterEqual(time.perf_counter() - started, 0.19)
            result = {}

            def waiting():
                with mock.patch.object(app.subprocess, "run", return_value=mock.Mock(returncode=0, stdout="done")):
                    result["out"] = worker("measure.py", [], 30, None, wait=5)
                result["at"] = time.perf_counter()
            thread = threading.Thread(target=waiting)
            thread.start()
            time.sleep(0.3)
            self.assertNotIn("out", result)  # still parked behind the held slot
            released = time.perf_counter()
        finally:
            app.NATIVE.release()
        thread.join(5)
        self.assertEqual(result.get("out"), "done")
        self.assertGreaterEqual(result["at"], released)
        self.assertTrue(app.NATIVE.acquire(timeout=1))  # released again after the waiting job
        app.NATIVE.release()


if __name__ == "__main__":
    unittest.main()
