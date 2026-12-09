"""The kept manifest (read-cad-manifest-once): every operation answers the same from a kept manifest as from a fresh read,
a warm pass reads no manifest, nothing changes the kept object, a replaced file is read again, the checks run on a kept
manifest, and nothing is kept unless a process turns it on. Reads are counted on `manifest.json` itself, a seam every
version of the code has, and the switch is reached through `getattr`, so the counts are what fails on code without it."""

import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import OCC

from kyumi_cad_service import resolver
from kyumi_cad_service.geometry import KINDS, classify_geometry, entities, file_digest, identity, read_shape, topology
from kyumi_cad_service.measure import MeasurementError, measure
from kyumi_cad_service.tests.test_part_geometry import cube, placed
from kyumi_cad_service.tests.test_section_profile import plane, planes_cut
from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepTools import breptools
from OCC.Core.TopAbs import TopAbs_VERTEX

MANIFEST = "manifest.json"


def keep(enabled):
    switch = getattr(resolver, "keep_manifests", None)
    if switch is not None:
        switch(enabled)


class Reads:
    """Counts reads of any file named manifest.json (text and bytes) while active."""

    def __init__(self):
        self.count = 0
        real_text, real_bytes = Path.read_text, Path.read_bytes

        def read_text(path, *args, **kwargs):
            self.count += path.name == MANIFEST
            return real_text(path, *args, **kwargs)

        def read_bytes(path):
            self.count += path.name == MANIFEST
            return real_bytes(path)

        self._patches = [mock.patch.object(Path, "read_text", read_text), mock.patch.object(Path, "read_bytes", read_bytes)]

    def __enter__(self):
        for patch in self._patches:
            patch.start()
        return self

    def __exit__(self, *exc):
        for patch in reversed(self._patches):
            patch.stop()


def masked(value):
    """An answer without its cache markers, which differ between a cold and a warm call by design."""
    if isinstance(value, dict):
        return {key: masked(item) for key, item in value.items() if key != "cache"}
    if isinstance(value, list):
        return [masked(item) for item in value]
    return value


def write_bundle(root, label, shapes):
    """A complete v1 bundle under `root`, its manifest written once and moved into place (never edited after)."""
    digest = hashlib.sha256(f"{root}/{label}".encode()).hexdigest()
    bundle, contract = identity(digest, {"linearDeflection": 0.01, "angularDeflection": 0.12}, OCC.VERSION)
    directory = Path(root) / bundle
    directory.mkdir()
    parts = {}
    for number, (part_id, shape) in enumerate(shapes):
        path = directory / f"part-{number}.brep"
        breptools.Write(shape, str(path))
        retained = read_shape(path)
        geometry_class, cap = classify_geometry(retained)
        parts[part_id] = {
            "file": path.name, "sha256": file_digest(path), "topology": topology(retained),
            "geometryClass": geometry_class, "capEligible": cap,
            "entityMap": {kind: [{"canonicalIndex": i} for i, _ in enumerate(entities(retained, enum))]
                          for kind, enum in KINDS.items()},
        }
    replace_manifest(directory, {"bundleId": bundle, "generation": bundle, "contract": contract, "parts": parts})
    return bundle, directory


def replace_manifest(directory, manifest):
    pending = directory / ".manifest.pending"
    pending.write_text(json.dumps(manifest))
    os.replace(pending, directory / MANIFEST)


class KeptManifest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temporary.name) / "bundles"
        cls.root.mkdir()
        a = cube()
        cls.bundle, cls.directory = write_bundle(cls.root, "main", [("/a", a), ("/b", placed(cube(), 30, (0, 0, 20)))])
        cls.vertex = list(BRep_Tool.Pnt(entities(a, TopAbs_VERTEX)[0]).Coord())

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def setUp(self):
        keep(False)
        self.addCleanup(keep, False)
        self.cache_root = Path(tempfile.mkdtemp(dir=self.temporary.name))

    def ref(self, part, kind, index=0):
        return {"generation": self.bundle, "partId": part, "kind": kind, "index": index}

    def base(self, operation, bundle=None, **extra):
        bundle = bundle or self.bundle
        return {"contractVersion": 1, "bundleId": bundle, "generation": bundle, "operation": operation, **extra}

    def requests(self):
        frame = {"origin": self.ref("/a", "vertex"), "normal": self.ref("/a", "face"), "xDirection": self.ref("/a", "edge")}
        point = {"generation": self.bundle, "partId": "/a", "kind": "point", "entity": {"kind": "vertex", "index": 0},
                 "point": self.vertex, "snap": "vertex"}
        return {
            "references": self.base("references", entities=[self.ref("/a", "face"), self.ref("/a", "edge")]),
            "inspect": self.base("inspect", entities=[self.ref("/a", "face")]),
            "inspect pair": self.base("inspect", entities=[self.ref("/a", "face"), self.ref("/b", "face", 1)]),
            "angle": self.base("angle", entities=[self.ref("/a", "face", 0), self.ref("/b", "face", 2)]),
            "inspect in a frame": self.base("inspect", entities=[self.ref("/a", "vertex"), self.ref("/b", "vertex")],
                                            frameRefs=frame),
            "reference frame": self.base("reference_frame", frameRefs=frame),
            "total length": self.base("aggregate_length", entities=[self.ref("/a", "edge", 0), self.ref("/a", "edge", 1)]),
            "properties": self.base("properties", scope={"type": "parts", "partIds": ["/a"]}),
            "point": self.base("inspect", entities=[point]),
            "section": self.base("section_profile_v1", cut=planes_cut(plane([0, 0, 1], 5)), partIds=["/a", "/b"]),
            "unknown part": self.base("inspect", entities=[self.ref("/c", "face")]),
        }

    def answer(self, request, shapes=None):
        try:
            return masked(measure(self.root, request, cache_root=str(self.cache_root), shapes=shapes))
        except MeasurementError as error:
            return {"refused": error.code, "message": str(error)}

    def answers(self, shapes=None):
        return {name: self.answer(request, shapes) for name, request in self.requests().items()}

    def test_every_operation_answers_the_same_kept_and_a_warm_pass_reads_no_manifest(self):
        fresh = self.answers()  # off: today's reads
        self.assertNotIn("refused", fresh["inspect"])
        self.assertEqual(fresh["unknown part"]["refused"], "invalid")
        keep(True)
        shapes = {}
        cold = self.answers(shapes)
        with Reads() as reads:
            warm = self.answers(shapes)
        self.assertEqual(cold, fresh)
        self.assertEqual(warm, fresh)
        self.assertEqual(reads.count, 0)
        kept = resolver.bundle_manifest(self.directory)
        self.assertEqual(kept, json.loads((self.directory / MANIFEST).read_text()))

    def test_a_manifest_replaced_by_a_new_file_is_read_again(self):
        keep(True)
        request = self.base("inspect", entities=[self.ref("/b", "face")])
        self.assertNotIn("refused", self.answer(request))
        original = json.loads((self.directory / MANIFEST).read_text())
        changed = {**original, "parts": {"/a": original["parts"]["/a"]}}
        replace_manifest(self.directory, changed)
        try:
            with Reads() as reads:
                refused = self.answer(request)
            self.assertEqual(reads.count, 1)
            self.assertEqual(refused["refused"], "invalid")
        finally:
            replace_manifest(self.directory, original)

    def test_a_kept_manifest_that_fails_a_check_is_refused_every_time_without_a_read(self):
        bundle, directory = write_bundle(self.root, "broken", [("/a", cube())])
        manifest = json.loads((directory / MANIFEST).read_text())
        manifest["contract"] = {**manifest["contract"], "fixture": "another"}  # no longer hashes to the bundle id
        replace_manifest(directory, manifest)
        keep(True)
        request = self.base("inspect", bundle=bundle, entities=[{"generation": bundle, "partId": "/a", "kind": "face",
                                                                 "index": 0}])
        first = self.answer(request)
        with Reads() as reads:
            second = self.answer(request)
        self.assertEqual(first, {"refused": "stale", "message": "Geometry bundle is unavailable or stale"})
        self.assertEqual(second, first)
        self.assertEqual(reads.count, 0)

    def test_off_by_default_every_call_reads_the_file(self):
        request = self.base("inspect", entities=[self.ref("/a", "face")])
        with Reads() as reads:
            self.answer(request)
            self.answer(request)
        self.assertEqual(reads.count, 2)

    def test_a_second_section_request_on_the_kept_manifest_reads_no_bytes(self):
        keep(True)
        request = self.requests()["section"]
        self.answer(self.requests()["inspect"])  # the manifest is now the kept one
        with Reads() as reads:
            first = self.answer(request)
            second = self.answer(request)
        self.assertEqual(first, second)
        self.assertEqual(reads.count, 1)  # the first request hashes the file once; the second reads nothing
        digest = getattr(resolver, "manifest_sha256", None)
        if digest is not None:
            self.assertEqual(digest(self.directory), hashlib.sha256((self.directory / MANIFEST).read_bytes()).hexdigest())
            other, other_directory = write_bundle(self.root, "other", [("/a", cube())])
            with Reads() as reads:
                digest(other_directory)
                digest(other_directory)
            self.assertEqual(reads.count, 2)


if __name__ == "__main__":
    unittest.main()
