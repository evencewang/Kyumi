"""The display encoder's array path (per-definition-work-units design Decision 10, tasks 6.2 and 6.3): numpy arrays
write the very bytes the list path writes, edge values included, and the list path's bytes never change."""
import hashlib
import itertools
import math
import struct
import sys
import tempfile
import time
import unittest
import warnings
from array import array
from pathlib import Path
from unittest import mock

import numpy

from kyumi_cad_service import display_format
from kyumi_cad_service.convert import convert
from kyumi_cad_service.display_format import SNAP_FLAT, DisplayFormatError, decode_display, encode_display

FIXTURES = Path(__file__).resolve().parent / "fixtures"
F32_MAX = struct.unpack("<f", struct.pack("<I", 0x7F7FFFFF))[0]
F32_OVERFLOW_TIE = struct.unpack("<d", struct.pack("<Q", 0x47EFFFFFF0000000))[0]  # halfway to 2**128: rounds to inf
# Doubles exactly halfway between two Float32 neighbours (ties go to even), one just past a tie, subnormal ties.
TIES = [1 + 2.0 ** -24, 1 + 3 * 2.0 ** -24, -(1 + 2.0 ** -24), 1 + 2.0 ** -24 + 2.0 ** -52, 16777217.0, -16777219.0,
        2.0 ** -150, 3 * 2.0 ** -150, -(2.0 ** -150), 2.0 ** -149 * 1.5, F32_MAX, -F32_MAX, 1e-40, 0.1, 1 / 3]
TIES_ROUNDED = [1.0, 1 + 2.0 ** -22, -1.0, 1 + 2.0 ** -23, 16777216.0, -16777220.0,
                0.0, 2.0 ** -148, -0.0, 2.0 ** -148, F32_MAX, -F32_MAX]
# NaN bit patterns an array may carry for "unavailable": quiet, sign set (x86's 0/0), payloads, signalling.
NANS = [0x7FF8000000000000, 0xFFF8000000000000, 0x7FF8000000000001, 0xFFFFFFFFFFFFFFFF, 0x7FF0000000000001]


def edge_shape(big=False):
    """One part whose arrays hold the edge values: negative zero, Float32 ties, the index widths' boundaries."""
    vertices = [-0.0, 0.0, -0.0, *TIES, 0.5, -0.0, 2.5]  # 7 points
    count = len(vertices) // 3
    top = 65536 if big else 65535
    return {
        "vertices": vertices,
        "normals": [0.0, -0.0, 1.0] * count,
        "triangles": [0, 1, 2, 2, 1, top],
        "edges": [-0.0, 1 + 2.0 ** -24, 3 * 2.0 ** -150, 0.1, -0.0, 1 / 3],
        "obj_vertices": [-0.0, 1 + 2.0 ** -24, 1e-300, 1.0 / 3.0, -1e300, 5e-324],
        "triangles_per_face": [top, 0, 2],
        "segments_per_edge": [1, 0],
        "face_types": [255, 0, 256 if big else 1],
        "edge_types": [65535 if big else 255, 65536 if big else 0],
    }


def edge_payload():
    snap = {
        "/model/solid-1": {"edgeMidpoints": [-0.0, 1 + 2.0 ** -24, 2.0, None, None, None],
                           "edgeVertices": [0, -1, 2147483647, -2147483648],
                           "edgeDirections": [None, None, None, 0.0, -0.0, 1.0, None, None, None],
                           "edgeCircles": [{"edge": 0, "centre": [0.0, -0.0, 1.5], "axis": [0, 0, 1], "radius": 2.5}],
                           "vertexDirections": []},
        "/model/solid-2": None,
        "/model/solid-3": {"edgeMidpoints": [], "edgeVertices": [], "edgeDirections": [], "edgeCircles": [],
                           "vertexDirections": [None, None, None]},
    }
    shapes = [edge_shape(), edge_shape(big=True), {key: [] for key in edge_shape()}]
    parts = [{"id": f"/model/solid-{i + 1}", "name": f"Part {i + 1}", "shape": shape, "color": "#b9c2cc"}
             for i, shape in enumerate(shapes)]
    parts.append({"id": "/model/solid-4", "name": "Copy", "color": "#b9c2cc",
                  "shape": {"obj_vertices": [1.0, -0.0, 2.0 ** -1074]}})
    return {
        "name": "edges", "stats": {"faces": 6}, "units": "mm",
        "shapes": {"version": 3, "id": "/model", "name": "edges", "loc": [[0, 0, 0], [0, 0, 0, 1]], "parts": parts},
        "bundleId": "e" * 64, "generation": "e" * 64, "snapGeometry": snap, "contract": {"schemaVersion": 3},
    }


EDGE_INSTANCES = {3: (0, [0.0, -1.0, 0.0, 1.5, 1.0, 0.0, -0.0, 1 / 3, 0.0, 0.0, 1.0, -2.0, 0.0, 0.0, 0.0, 1.0])}
# sha256 of encode_display(edge_payload(), EDGE_INSTANCES) by the shipped list encoder (restapi 997c8d5).
EDGE_DIGEST = "7eba919f22988e9a0734114ffa3c36347746f11a6a6ff7392ffd9ef121eccce6"


def as_lists(payload):
    """The list form of a display payload whose arrays may be lists or numpy arrays (NaN read as None in snaps)."""
    def plain(values, nullable=False):
        if not isinstance(values, numpy.ndarray):
            return list(values)
        values = values.reshape(-1).tolist()
        return [None if value != value else value for value in values] if nullable else values

    out = dict(payload, shapes=dict(payload["shapes"]))
    out["shapes"]["parts"] = [dict(part, shape={key: plain(value) for key, value in part["shape"].items()})
                              for part in payload["shapes"]["parts"]]
    if "snapGeometry" in payload:
        out["snapGeometry"] = {part_id: None if snap is None else
                               {key: plain(value, key in SNAP_FLAT) if key in (*SNAP_FLAT, "edgeVertices") else value
                                for key, value in snap.items()}
                               for part_id, snap in payload["snapGeometry"].items()}
    return out


def as_arrays(payload, style):
    """An array form of a list-form payload. "wide": f64 (n, 3) floats, int64 indices, a null as a NaN triple of one
    of several bit patterns. "narrow": drawing data cast to Float32 by the caller, uint8/uint32 indices, big-endian and
    strided f64 and i32 arrays."""
    nans = itertools.cycle(NANS)

    def floats(values, nullable=False):
        data = numpy.array([0.0 if value is None else value for value in values], dtype="<f8")
        if nullable:
            for start in range(0, len(values), 3):
                if values[start] is None:
                    data.view("<u8")[start:start + 3] = next(nans)
        if style == "wide":
            return data.reshape(-1, 3) if len(data) % 3 == 0 else data
        return numpy.repeat(data.astype(">f8"), 2)[::2]  # big-endian and strided, the same values bit for bit

    def drawing(values):
        if style == "wide":
            return floats(values)
        return numpy.array(values, dtype="<f8").astype("<f4")

    def indices(values, signed=False):
        if style == "wide":
            return numpy.array(values, dtype=numpy.int64)
        if signed:
            return numpy.array(values, dtype=">i4")
        return numpy.array(values, dtype=numpy.uint8 if values and max(values) < 256 else numpy.uint32)

    out = dict(payload, shapes=dict(payload["shapes"]))
    out["shapes"]["parts"] = [
        dict(part, shape={key: drawing(value) if key in ("vertices", "normals", "edges") else
                          floats(value) if key == "obj_vertices" else indices(value)
                          for key, value in part["shape"].items()})
        for part in payload["shapes"]["parts"]]
    if "snapGeometry" in payload:
        out["snapGeometry"] = {part_id: None if snap is None else
                               {key: floats(value, True) if key in SNAP_FLAT else
                                indices(value, signed=True) if key == "edgeVertices" else value
                                for key, value in snap.items()}
                               for part_id, snap in payload["snapGeometry"].items()}
    return out


def as_array_instances(instances):
    return {index: (head, numpy.array(matrix, dtype="<f8").reshape(4, 4)) for index, (head, matrix) in instances.items()}


def nullable_bytes(values):
    writer = display_format._Writer()
    writer.add(values, "f64", nullable=True)
    return writer.chunks, writer.buffers


class ArraysWriteTheListBytes(unittest.TestCase):
    def test_the_list_path_bytes_are_unchanged(self):
        self.assertEqual(hashlib.sha256(encode_display(edge_payload(), EDGE_INSTANCES)).hexdigest(), EDGE_DIGEST)

    def test_edge_values_encode_the_same_from_arrays(self):
        listed = encode_display(edge_payload(), EDGE_INSTANCES)
        for style in ("wide", "narrow"):
            with self.subTest(style=style):
                arrays = as_arrays(edge_payload(), style)
                self.assertEqual(encode_display(arrays, as_array_instances(EDGE_INSTANCES)), listed)
                self.assertEqual(encode_display(as_lists(arrays), EDGE_INSTANCES), listed)

    def test_float32_ties_round_to_even_and_negative_zero_keeps_its_sign(self):
        decoded = decode_display(encode_display(as_arrays(edge_payload(), "wide"), as_array_instances(EDGE_INSTANCES)))
        vertices = decoded["shapes"]["parts"][0]["shape"]["vertices"]
        self.assertEqual(vertices[3:3 + len(TIES_ROUNDED)], TIES_ROUNDED)
        self.assertEqual([math.copysign(1, value) for value in vertices[:3]], [-1, 1, -1])
        self.assertEqual(math.copysign(1, vertices[3 + 8]), -1)  # -(2**-150) rounds to negative zero
        self.assertEqual(math.copysign(1, decoded["snapGeometry"]["/model/solid-1"]["edgeDirections"][4]), -1)

    def test_index_widths_come_from_the_minimum_and_maximum(self):
        for values, allowed, width in (([], ("u16", "u32"), "u16"), ([65535], ("u16", "u32"), "u16"),
                                       ([65536], ("u16", "u32"), "u32"), ([255], ("u8", "u16", "u32"), "u8"),
                                       ([256], ("u8", "u16", "u32"), "u16"), ([0, 2 ** 32 - 1], ("u16", "u32"), "u32")):
            for dtype in (numpy.int64, numpy.uint64, numpy.uint32):
                with self.subTest(values=values, dtype=dtype):
                    self.assertEqual(display_format._uint(values, allowed), width)
                    self.assertEqual(display_format._uint(numpy.array(values, dtype=dtype), allowed), width)
        self.assertEqual(display_format._uint(numpy.array([]), ("u16", "u32")), "u16")  # an empty float64 array
        for bad in ([2 ** 32], [-1, 3]):
            with self.assertRaises(DisplayFormatError):
                display_format._uint(bad, ("u16", "u32"))
            with self.assertRaises(DisplayFormatError):
                display_format._uint(numpy.array(bad, dtype=numpy.int64), ("u16", "u32"))

    def test_every_nan_pattern_is_written_as_the_list_paths_nan(self):
        self.assertEqual(display_format.NAN_BITS, 0x7FF8000000000000)  # what math.nan writes; row 1's canonical NaN
        listed = nullable_bytes([1.0, -0.0, 2.0, None, None, None])
        with numpy.errstate(invalid="ignore"):
            native = int((numpy.array([0.0]) / numpy.array([0.0])).view("<u8")[0])  # this CPU's default NaN
        for pattern in NANS + [native]:
            values = numpy.array([1.0, -0.0, 2.0, 0.0, 0.0, 0.0])
            values.view("<u8")[3:] = pattern
            self.assertEqual(nullable_bytes(values), listed, hex(pattern))
            self.assertEqual(int(values.view("<u8")[3]), pattern)  # the caller's array is never edited

    def test_arrays_are_refused_where_lists_are(self):
        def refused(values, dtype, nullable=False):
            with warnings.catch_warnings(), self.assertRaises(DisplayFormatError, msg=f"{values!r} {dtype}"):
                warnings.simplefilter("error")  # an overflowing cast is refused, never a RuntimeWarning
                display_format._Writer().add(values, dtype, nullable)

        for bad in (math.nan, -math.nan, math.inf, -math.inf, 1e39, F32_OVERFLOW_TIE):
            refused([1.0, bad, 2.0], "f32")
            refused(numpy.array([1.0, bad, 2.0]), "f32")
        for bad in (math.nan, math.inf):
            refused([1.0, bad, 2.0], "f64")
            refused(numpy.array([1.0, bad, 2.0]), "f64")
        refused([1.0, math.inf, 2.0], "f64", nullable=True)
        refused(numpy.array([1.0, math.inf, 2.0]), "f64", nullable=True)
        refused(numpy.array([1.0, math.nan, 2.0]), "f64", nullable=True)  # a null is a whole triple
        refused(numpy.array([math.nan, math.nan, math.nan, 1.0]), "f64", nullable=True)
        refused(numpy.array([1.0, 2.0, 3.0]), "f32", nullable=True)
        refused(numpy.array([1, 2]), "u8", nullable=True)
        refused(numpy.array([0.0, 1.5]), "u32")  # indices are integers
        refused(numpy.array([True, False]), "u32")
        refused(numpy.array([-1, 0]), "u32")
        refused(numpy.array([2 ** 31]), "i32")
        refused(numpy.array(["a"]), "f32")

    def test_a_large_mesh_takes_no_per_element_python(self):
        rng = numpy.random.default_rng(7)
        count = 500_000
        shape = {"vertices": rng.normal(size=(count, 3)), "normals": rng.normal(size=(count, 3)),
                 "triangles": rng.integers(0, count, size=(2 * count, 3)), "edges": rng.normal(size=(count // 4, 3)),
                 "obj_vertices": rng.normal(size=(1000, 3)), "triangles_per_face": numpy.full(1000, 2 * count // 1000),
                 "segments_per_edge": numpy.ones(1000, int), "face_types": numpy.zeros(1000, int),
                 "edge_types": numpy.ones(1000, int)}
        payload = {"shapes": {"parts": [{"id": "/model/solid-1", "shape": shape}]}}
        started = time.perf_counter()
        blob = encode_display(payload)
        self.assertLess(time.perf_counter() - started, 2.0)  # about 0.03 s on an M-series Mac; lists take seconds
        decoded = decode_display(blob)["shapes"]["parts"][0]["shape"]
        self.assertEqual(decoded["triangles"][:6], shape["triangles"].reshape(-1)[:6].tolist())
        self.assertEqual(decoded["vertices"][:3], array("f", shape["vertices"][0].tolist()).tolist())


def write_repeats(target):
    """One bar definition placed three times (turned 0°, 90° and 180°): today's converter sends two of them once."""
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox

    from kyumi_cad_service.fixtures import _placement, _write_assembly

    def build(shapes, name):
        bar = shapes.AddShape(BRepPrimAPI_MakeBox(20, 4, 4).Shape(), False)
        name(bar, "Bar")
        root = shapes.NewShape()
        name(root, "Repeats")
        for degrees, offset in ((0, (0, 0, 0)), (90, (50, 7, 3)), (180, (80, -20, 5))):
            name(shapes.AddComponent(root, bar, _placement((0, 0, 1), degrees, offset)), f"Bar {degrees}")

    _write_assembly(target, build)
    return target


def captured_display_input(source, folder):
    """(result, instances, display bytes): what the converter hands encode_display for `source`, and what it wrote."""
    captured, real = [], display_format.encode_display

    def spy(result, instances=None):
        captured.append((result, instances or {}))
        return real(result, instances)

    folder.mkdir(parents=True)
    users = [module for name, module in list(sys.modules.items())
             if name.startswith("kyumi_cad_service") and getattr(module, "encode_display", None) is real]
    patches = [mock.patch.object(module, "encode_display", spy) for module in users]
    for patch in patches:
        patch.start()
    try:
        payload = convert(source, folder / "out.kcb")
    finally:
        for patch in patches:
            patch.stop()
    [(result, instances)] = captured
    return result, instances, (folder / "bundles" / payload["bundleId"] / "display.kcb").read_bytes()


class ConvertedDisplaysEncodeTheSameFromArrays(unittest.TestCase):
    def test_converter_inputs_in_list_and_array_forms(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            sources = [FIXTURES / "box-mm.step", FIXTURES / "bspline-face-mm.step", write_repeats(folder / "repeats.step")]
            seen_instances = 0
            for number, source in enumerate(sources):
                with self.subTest(source=source.name):
                    result, instances, written = captured_display_input(source, folder / str(number))
                    seen_instances += len(instances)
                    listed = as_lists(result)
                    list_instances = {index: (head, numpy.asarray(matrix, dtype=float).reshape(-1).tolist())
                                      for index, (head, matrix) in instances.items()}
                    self.assertEqual(encode_display(listed, list_instances), written)
                    for style in ("wide", "narrow"):
                        self.assertEqual(encode_display(as_arrays(listed, style), as_array_instances(list_instances)),
                                         written, style)
            self.assertGreater(seen_instances, 0)  # the repeat fixture exercises the instance path


if __name__ == "__main__":
    unittest.main()
