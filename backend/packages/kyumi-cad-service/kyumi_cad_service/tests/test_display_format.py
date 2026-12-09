"""Card G4: the binary display file (A1i), repeated parts sent once, one copy on disk, gzip serving."""
import gzip
import io
import json
import math
import os
import tempfile
import unittest
from array import array
from pathlib import Path
from unittest import mock

from kyumi_cad_service import app, display_format
from kyumi_cad_service.convert import convert, relative  # noqa: E402
from kyumi_cad_service.display_format import DisplayFormatError, decode_display, encode_display, read_display  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # noqa: E402
from OCC.Core.IFSelect import IFSelect_RetDone  # noqa: E402
from OCC.Core.STEPCAFControl import STEPCAFControl_Writer  # noqa: E402
from OCC.Core.TDataStd import TDataStd_Name  # noqa: E402
from OCC.Core.TDocStd import TDocStd_Document  # noqa: E402
from OCC.Core.TopLoc import TopLoc_Location  # noqa: E402
from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool  # noqa: E402
from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec  # noqa: E402

f32 = lambda values: array("f", values).tolist()  # noqa: E731


def header(blob):
    length = int.from_bytes(blob[4:8], "little")
    return json.loads(blob[8:8 + length]), 8 + length


def shape(offset=0.0, big=False):
    count = 70000 if big else 4
    vertices = [offset + 0.1, 0.2, 0.3, 1.0 / 3.0, 5.0, 6.0, 7.0, 8.0, 9.25, 10.0, 11.0, 12.0] + [0.0] * (3 * (count - 4))
    return {
        "vertices": vertices,
        "normals": [0.0, 0.0, 1.0] * count,
        "triangles": [0, 1, 2, 0, 2, 3] + ([count - 1, 0, 1] if big else []),
        "edges": [0.1, 0.2, 0.3, 1.0 / 3.0, 5.0, 6.0],
        "obj_vertices": [0.1, 0.2, 0.3, 1.0 / 3.0, 5.0, 6.0],
        "triangles_per_face": [2 + big],
        "segments_per_edge": [1],
        "face_types": [0],
        "edge_types": [1],
    }


def payload(parts, snap=None):
    return {
        "name": "fixture", "stats": {"faces": len(parts)}, "units": "mm",
        "shapes": {"version": 3, "id": "/model", "name": "fixture", "loc": [[0, 0, 0], [0, 0, 0, 1]],
                   "parts": [{"id": f"/model/solid-{i + 1}", "name": f"Part {i + 1}", "shape": s, "color": "#b9c2cc"}
                             for i, s in enumerate(parts)]},
        "bundleId": "b" * 64, "generation": "b" * 64,
        "entityMaps": {"/model/solid-1": {"face": [{"id": "x", "canonicalIndex": 0}]}},
        "snapGeometry": snap if snap is not None else {f"/model/solid-{i + 1}": None for i in range(len(parts))},
        "contract": {"schemaVersion": 3},
    }


def write_repeat_assembly(path):
    """Three occurrences of one 20x4x4 bar definition (at the origin, moved and turned 90°, turned 30°), then a second,
    separate definition of the same bar, moved and turned 180°."""
    doc = TDocStd_Document("g4-repeats")
    shapes = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    definition = shapes.AddShape(BRepPrimAPI_MakeBox(20, 4, 4).Shape(), False)
    TDataStd_Name.Set(definition, "Bar")
    root = shapes.NewShape()
    TDataStd_Name.Set(root, "Repeats")
    for name, degrees, offset in [("Original", 0, (0, 0, 0)), ("Turned 90", 90, (50, 7, 3)), ("Turned 30", 30, (0, 40, 0))]:
        transform = gp_Trsf()
        transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(degrees))
        transform.SetTranslationPart(gp_Vec(*offset))
        TDataStd_Name.Set(shapes.AddComponent(root, definition, TopLoc_Location(transform)), name)
    twin = shapes.AddShape(BRepPrimAPI_MakeBox(20, 4, 4).Shape(), False)
    TDataStd_Name.Set(twin, "Bar twin")
    transform = gp_Trsf()
    transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.pi)
    transform.SetTranslationPart(gp_Vec(80, -20, 5))
    TDataStd_Name.Set(shapes.AddComponent(root, twin, TopLoc_Location(transform)), "Twin turned 180")
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    if not writer.Transfer(doc) or writer.Write(str(path)) != IFSelect_RetDone:
        raise RuntimeError(f"Could not write {path}")
    return path


class Format(unittest.TestCase):
    def test_arrays_types_alignment_and_round_trip(self):
        snap = {"/model/solid-1": {"edgeMidpoints": [1.0 / 3.0, None, 2.0], "edgeDirections": [0.0, 0.0, 1.0],
                                   "vertexDirections": [None, None, None, 1.0, 0.0, 0.0], "edgeVertices": [0, -1],
                                   "edgeCircles": [{"edge": 0, "centre": [0, 0, 0], "axis": [0, 0, 1], "radius": 2}]},
                "/model/solid-2": None}
        source = payload([shape(), shape(big=True)], snap)
        blob = encode_display(source)
        self.assertEqual(blob[:4], b"KCD1")
        head, base = header(blob)
        self.assertEqual((head["format"], head["version"], head["byteOrder"]), ("kyumi-cad-display", 1, "little"))
        self.assertEqual(base % 8, 0)
        self.assertEqual(len(blob), base + head["byteLength"])
        self.assertTrue(all(entry["offset"] % 8 == 0 for entry in head["buffers"]))
        dtype = lambda ref: head["buffers"][ref["$b"]]["dtype"]  # noqa: E731
        small, big = (part["shape"] for part in head["payload"]["shapes"]["parts"])
        self.assertEqual({key: dtype(ref) for key, ref in small.items()},
                         {"vertices": "f32", "normals": "f32", "edges": "f32", "triangles": "u16", "obj_vertices": "f64",
                          "triangles_per_face": "u16", "segments_per_edge": "u16", "face_types": "u8", "edge_types": "u8"})
        self.assertEqual(dtype(big["triangles"]), "u32")  # an index above 65535 keeps Uint32
        snap_refs = head["payload"]["snapGeometry"]["/model/solid-1"]
        self.assertEqual(dtype(snap_refs["edgeMidpoints"]), "f64")
        self.assertTrue(head["buffers"][snap_refs["edgeMidpoints"]["$b"]]["nullable"])
        self.assertEqual(dtype(snap_refs["edgeVertices"]), "i32")
        self.assertEqual(snap_refs["edgeCircles"], snap["/model/solid-1"]["edgeCircles"])  # stays JSON
        self.assertNotIn("entityMaps", head["payload"])
        decoded = decode_display(blob)
        self.assertNotIn("entityMaps", decoded)
        self.assertEqual(decoded["snapGeometry"], snap)  # exact Float64, NaN back to None, -1 kept
        for before, after in zip(source["shapes"]["parts"], decoded["shapes"]["parts"]):
            for key in ("vertices", "normals", "edges"):
                self.assertEqual(after["shape"][key], f32(before["shape"][key]), key)
            for key in ("triangles", "obj_vertices", "triangles_per_face", "segments_per_edge", "face_types", "edge_types"):
                self.assertEqual(after["shape"][key], before["shape"][key], key)
        self.assertEqual({k: v for k, v in decoded.items() if k not in ("shapes", "snapGeometry")},
                         {k: v for k, v in source.items() if k not in ("shapes", "snapGeometry", "entityMaps")})

    def test_null_stays_null_and_nothing_else_may_be_non_finite(self):
        blob = encode_display(payload([shape()], {"/model/solid-1": {"edgeMidpoints": [None, None, None]}}))
        head, base = header(blob)
        ref = head["payload"]["snapGeometry"]["/model/solid-1"]["edgeMidpoints"]["$b"]
        raw = array("d")
        raw.frombytes(blob[base + head["buffers"][ref]["offset"]:][:24])
        self.assertTrue(all(math.isnan(value) for value in raw))  # NaN on the wire, never 0
        self.assertEqual(decode_display(blob)["snapGeometry"]["/model/solid-1"]["edgeMidpoints"], [None] * 3)
        for bad in (math.nan, math.inf, 1e39):  # 1e39 overflows Float32
            broken = shape()
            broken["vertices"][0] = bad
            with self.assertRaises(DisplayFormatError):
                encode_display(payload([broken]))
        exact = shape()
        exact["obj_vertices"][0] = math.nan
        with self.assertRaises(DisplayFormatError):
            encode_display(payload([exact]))

    def test_truncated_or_foreign_files_are_refused(self):
        blob = encode_display(payload([shape()]))
        for broken in (blob[:-8], blob[:6], b"{}" + blob[2:], b'{"name": 1}'):
            with self.assertRaises(DisplayFormatError):
                decode_display(broken)

    def test_the_buffer_table_is_checked(self):
        def file(buffers, byte_length=16, body=None, pad=True):
            head = json.dumps({"format": "kyumi-cad-display", "version": 1, "byteOrder": "little", "byteLength": byte_length,
                               "buffers": buffers, "payload": body or {"shapes": {"parts": []}}}).encode()
            if pad:
                head += b" " * (-len(head) % 8)
            return b"KCD1" + len(head).to_bytes(4, "little") + head + b"\0" * max(0, byte_length if isinstance(byte_length, int) else 0)
        for entry in ({"dtype": "f64", "count": 1, "offset": -8}, {"dtype": "f64", "count": 1, "offset": 0.5},
                      {"dtype": "f64", "count": -1, "offset": 0}, {"dtype": "f64", "count": 1, "offset": "0"},
                      {"dtype": "f64", "count": True, "offset": 0}, {"dtype": "f64", "count": 3, "offset": 0},
                      {"dtype": "f64", "count": 1, "offset": 16}, {"dtype": "f16", "count": 1, "offset": 0}, None):
            with self.subTest(entry=entry), self.assertRaisesRegex(DisplayFormatError, "out of range"):
                decode_display(file([entry]))
        for table, length in (({}, 16), ([], -8), ([], "16")):
            with self.subTest(table=table, length=length), self.assertRaisesRegex(DisplayFormatError, "buffer table"):
                decode_display(file(table, length))
        for ref in (3, -1, "0"):
            with self.subTest(ref=ref), self.assertRaisesRegex(DisplayFormatError, "missing"):
                decode_display(file([{"dtype": "f64", "count": 1, "offset": 0}], body={"shapes": {"parts": []}, "x": {"$b": ref}}))
        self.assertEqual(decode_display(file([{"dtype": "f64", "count": 2, "offset": 0}], body={"shapes": {"parts": []}, "x": {"$b": 0}}))["x"], [0.0, 0.0])
        with self.assertRaisesRegex(DisplayFormatError, "padded"):
            decode_display(b"KCD1" + (3).to_bytes(4, "little") + b"{} ")
        with self.assertRaisesRegex(DisplayFormatError, "not JSON"):
            decode_display(b"KCD1" + (8).to_bytes(4, "little") + b"{not jso")
        # A copy must follow its original.
        original = shape()
        blob = bytearray(encode_display(payload([original, dict(original)]), {1: (0, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])}))
        head, _ = header(bytes(blob))
        text = json.dumps(head, separators=(",", ":")).replace('"instance":{"of":0', '"instance":{"of":1')
        text = text.encode() + b" " * (int.from_bytes(blob[4:8], "little") - len(text.encode()))
        with self.assertRaisesRegex(DisplayFormatError, "no original"):
            decode_display(bytes(blob[:8]) + text + bytes(blob[8 + len(text):]))

    def test_a_repeated_part_is_sent_once_and_baked_back(self):
        c, s = math.cos(math.radians(90)), math.sin(math.radians(90))
        matrix = [c, -s, 0, 5.5, s, c, 0, -2.0, 0, 0, 1, 0.25, 0, 0, 0, 1]
        original = shape()
        move = lambda values, t: [v for i in range(0, len(values), 3) for v in display_format.bake_point(matrix, *values[i:i + 3])] if t \
            else [v for i in range(0, len(values), 3) for v in display_format.bake_direction(matrix, *values[i:i + 3])]  # noqa: E731
        copy = dict(original, vertices=move(original["vertices"], True), normals=move(original["normals"], False),
                    edges=move(original["edges"], True), obj_vertices=[1.0, 2.0, 3.0, 4.0, 5.0, 6.0])
        blob = encode_display(payload([original, copy]), {1: (0, matrix)})
        single = encode_display(payload([original]))
        head, _ = header(blob)
        first, second = (part["shape"] for part in head["payload"]["shapes"]["parts"])
        self.assertEqual(second["instance"], {"of": 0, "matrix": [float(v) for v in matrix]})
        self.assertNotIn("vertices", second)
        for key in display_format.CONNECTIVITY:
            self.assertEqual(second[key], first[key])  # the same buffer, sent once
        self.assertNotEqual(second["obj_vertices"], first["obj_vertices"])  # exact data stays per part
        # The copy's only array bytes are its own exact vertices (6 Float64 = 48 bytes).
        self.assertEqual(head["byteLength"] - header(single)[0]["byteLength"], 48)
        decoded = decode_display(blob)["shapes"]["parts"][1]["shape"]
        head_f32 = decode_display(blob)["shapes"]["parts"][0]["shape"]
        expected = lambda values, t: f32(move(values, t))  # noqa: E731
        self.assertEqual(decoded["vertices"], expected(head_f32["vertices"], True))
        self.assertEqual(decoded["normals"], expected(head_f32["normals"], False))
        self.assertEqual(decoded["edges"], expected(head_f32["edges"], True))
        self.assertEqual(decoded["obj_vertices"], copy["obj_vertices"])
        self.assertLess(max(abs(a - b) for a, b in zip(decoded["vertices"], copy["vertices"])), 1e-5)
        with self.assertRaises(DisplayFormatError):
            encode_display(payload([original, copy]), {0: (1, matrix)})  # the original must come first

    def test_relative_is_the_copy_placement_times_the_inverse_of_the_first(self):
        matrix = relative([0, -1, 0, 50, 1, 0, 0, 7, 0, 0, 1, 3], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
        self.assertEqual(matrix, [0, -1, 0, 50, 1, 0, 0, 7, 0, 0, 1, 3, 0, 0, 0, 1])
        back = relative([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], [0, -1, 0, 50, 1, 0, 0, 7, 0, 0, 1, 3])
        self.assertEqual(back, [0, 1, 0, -7, -1, 0, 0, 50, 0, 0, 1, -3, 0, 0, 0, 1])
        # The copy guards that replace the shipped mesh-fit check are tested in test_definition_units.py.


class Converter(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        cls.source = write_repeat_assembly(cls.root / "repeats.step")
        cls.target = cls.root / "out" / "repeats.kcb"
        cls.target.parent.mkdir()
        cls.payload = convert(cls.source, cls.target)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_the_file_is_the_bundle_display_under_a_second_name(self):
        bundle = self.root / "out" / "bundles" / self.payload["bundleId"]
        self.assertEqual(sorted(p.name for p in bundle.iterdir()), ["display.kcb", "manifest.json", *[f"part-{n}.brep" for n in range(1, 5)]])
        self.assertTrue(os.path.samefile(self.target, bundle / "display.kcb"))  # one copy on disk
        self.assertEqual(self.target.read_bytes()[:4], b"KCD1")
        self.assertEqual(self.payload["contract"]["schemaVersion"], 3)
        self.assertNotIn("entityMaps", self.payload)
        manifest = json.loads((bundle / "manifest.json").read_text())
        for part in self.payload["shapes"]["parts"]:
            maps = manifest["parts"][part["id"]]["entityMap"]
            self.assertEqual((len(maps["face"]), len(maps["edge"]), len(maps["vertex"])), (6, 12, 8))
        stale = self.target.with_name(self.target.name + ".gz")
        stale.write_bytes(b"stale")
        again = convert(self.source, self.target)  # converting again keeps the one file and drops any gzip copy
        self.assertFalse(stale.exists())
        self.assertEqual(again["bundleId"], self.payload["bundleId"])
        self.assertTrue(os.path.samefile(self.target, bundle / "display.kcb"))
        self.assertFalse(self.target.with_suffix(".pending").exists())

    def test_copies_of_a_definition_are_sent_once(self):
        head, _ = header(self.target.read_bytes())
        instances = [part["shape"].get("instance") for part in head["payload"]["shapes"]["parts"]]
        # per-definition-work-units: the bar's first occurrence is meshed as today; its occurrences at 90° and 30° pass
        # every copy guard and are instances of it with the placements' relative matrix. The twin is another XCAF
        # definition, so it is drawn whole, from its own read (instances never cross a definition unit).
        self.assertEqual([None if instance is None else instance["of"] for instance in instances], [None, 0, 0, None])
        for instance, (degrees, offset) in zip(instances[1:3], [(90, (50, 7, 3)), (30, (0, 40, 0))]):
            c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
            expected = [c, -s, 0, offset[0], s, c, 0, offset[1], 0, 0, 1, offset[2], 0, 0, 0, 1]
            self.assertTrue(all(abs(a - b) < 1e-9 for a, b in zip(instance["matrix"], expected)), degrees)
        decoded = read_display(self.target)
        for before, after in zip(self.payload["shapes"]["parts"], decoded["shapes"]["parts"]):
            for key in ("vertices", "normals", "edges"):
                self.assertLessEqual(max(abs(a - b) for a, b in zip(before["shape"][key], after["shape"][key])), 1e-5, key)
            for key in ("triangles", "obj_vertices", "triangles_per_face", "segments_per_edge", "face_types", "edge_types"):
                self.assertEqual(after["shape"][key], list(before["shape"][key]), key)
            self.assertEqual(after["topologyDigest"], before["topologyDigest"])
        self.assertEqual(decoded["snapGeometry"], self.payload["snapGeometry"])


class Serving(unittest.TestCase):
    def test_gzip_negotiation(self):
        for header_value, expected in [("gzip, deflate, br, zstd", True), ("br", False), (None, False), ("", False),
                                       ("gzip;q=0", False), ("*", True), ("*;q=0.5, gzip;q=0", False), ("identity", False),
                                       ("GZIP;q=0.8", True)]:
            self.assertEqual(app.accepts_gzip(header_value), expected, header_value)

    def test_the_cache_key_names_the_display_format(self):
        today = app.cache_version("kernel")
        self.assertRegex(today, r"^[0-9a-f]{20}$")
        with mock.patch.object(display_format, "VERSION", 2):
            self.assertNotEqual(app.cache_version("kernel"), today)

    def handler(self, data, accept):
        handler = app.Handler.__new__(app.Handler)
        sent = {"headers": {}}
        handler.send_response = lambda code: sent.update(code=code)
        handler.send_header = lambda key, value: sent["headers"].__setitem__(key, value)
        handler.end_headers = lambda: None
        handler.headers = {"Accept-Encoding": accept} if accept is not None else {}
        handler.wfile = io.BytesIO()
        handler.worker = lambda *args, **kwargs: self.fail("the cached display must not be converted again")
        return handler, sent

    def test_the_display_is_served_with_its_content_type_gzip_when_accepted(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(app, "DATA", Path(folder)):
            blob = encode_display(payload([shape()]))
            (Path(folder) / f"{app.CACHE_VERSION}-demo-v1.kcb").write_bytes(blob)
            handler, sent = self.handler(folder, "gzip, deflate, br")
            handler.convert("demo", "demo-v1")
            self.assertEqual(sent["code"], 200)
            self.assertEqual(sent["headers"]["Content-Type"], "application/vnd.kyumi.cad-display")
            self.assertEqual(sent["headers"]["Content-Encoding"], "gzip")
            self.assertEqual(sent["headers"]["Vary"], "Accept-Encoding")
            body = handler.wfile.getvalue()
            self.assertEqual(int(sent["headers"]["Content-Length"]), len(body))
            self.assertEqual(gzip.decompress(body), blob)
            packed = Path(folder) / f"{app.CACHE_VERSION}-demo-v1.kcb.gz"
            self.assertTrue(packed.exists())  # compressed once, kept
            self.assertEqual(packed.stat().st_mode & 0o777, 0o644)
            handler, sent = self.handler(folder, None)
            handler.convert("demo", "demo-v1")
            self.assertNotIn("Content-Encoding", sent["headers"])
            self.assertEqual(handler.wfile.getvalue(), blob)

    def test_errors_stay_json(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(app, "DATA", Path(folder)):
            handler, sent = self.handler(folder, "gzip")
            replies = []
            handler.reply = lambda code, body: replies.append((code, body))
            handler.worker = lambda *args, **kwargs: (_ for _ in ()).throw(ValueError("Original geometry processing failed"))
            (Path(folder) / f"{app.CACHE_VERSION}-bad.kcb.gz").write_bytes(b"stale")
            handler.convert(Path(folder) / "bad.step", "bad")
            self.assertEqual(replies, [(422, {"error": "Original geometry processing failed"})])
            self.assertFalse((Path(folder) / f"{app.CACHE_VERSION}-bad.kcb.gz").exists())  # a stale sibling goes first


if __name__ == "__main__":
    unittest.main()
