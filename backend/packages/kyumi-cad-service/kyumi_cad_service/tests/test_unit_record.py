"""The unit record format "kyumi-cad-unit" v1 (per-definition-work-units design Decision 13, task 7.3): lossless, bit for
bit, with the optional per-face `faceDeviationMm`, and never pickle."""
import json
import math
import unittest
from pathlib import Path

import numpy

from kyumi_cad_service import unit_record
from kyumi_cad_service.unit_record import FACE_DEVIATION, UnitRecordError, read_unit, write_unit

# NaN bit patterns that must survive: quiet, sign set (x86's 0/0), payloads, signalling.
NAN64 = [0x7FF8000000000000, 0xFFF8000000000000, 0x7FF8000000000001, 0xFFFFFFFFFFFFFFFF, 0x7FF0000000000001]
NAN32 = [0x7FC00000, 0xFFC00000, 0x7FC00001, 0x7F800001]


def floats64(bits):
    return numpy.array(bits, dtype="<u8").view("<f8")


def definition_record():
    """A record shaped like a definition analysis: arrays of every kind, nested lists of arrays, scalars."""
    vertices = numpy.array([[-0.0, 0.0, 1 / 3], [1e-300, -5e-324, 2.5]])
    directions = floats64([0x3FF0000000000000, 0x8000000000000000, 0, *NAN64[:3], *NAN64[2:]])
    return {
        "kind": "definition",
        "key": "ab" * 32,
        "failed": False,
        "faces": 3,
        "seconds": 0.0,
        "negativeZero": -0.0,
        "tiny": 5e-324,
        "big": 2 ** 70,
        "note": "Zürich ✓ \udc80",
        "missing": None,
        "vertices": vertices,
        "normals": vertices.astype("<f4"),
        "triangles": numpy.array([[0, 1, 1]], dtype="<u4"),
        "perFace": numpy.array([1, 0, 0], dtype="<i8"),
        "faceTypes": numpy.array([0, 255, 3], dtype="u1"),
        "edgeVertices": numpy.array([0, -1], dtype="<i4"),
        "directions": directions.reshape(-1, 3),
        "nan32": numpy.array(NAN32, dtype="<u4").view("<f4"),
        "flags": numpy.array([True, False, True]),
        "scalar": numpy.array(2.5),
        "empty": numpy.zeros((0, 3)),
        "edges": [numpy.array([[0.0, 1.0, 2.0], [3.0, 4.0, -0.0]]), numpy.array([], dtype="<f8"), None],
        "occurrences": [{"partId": "/model/solid-2", "matrix": numpy.eye(4)[:3].copy(), "guard": None},
                        {"partId": "/model/solid-5", "matrix": numpy.eye(4)[:3].copy(), "guard": "vertices"}],
        "counts": {"face": 3, "edge": [1, 2, 3], "nested": {"deeper": [[1.5, -0.0], []]}},
    }


def same_bits(test, before, after, where):
    test.assertIsInstance(after, numpy.ndarray, where)
    test.assertEqual(after.shape, before.shape, where)
    test.assertEqual(after.dtype, before.dtype.newbyteorder("<") if before.dtype.byteorder == ">" else before.dtype,
                     where)
    test.assertEqual(after.tobytes(), numpy.ascontiguousarray(before).astype(after.dtype).tobytes(), where)


def same_record(test, before, after, where="record"):
    if isinstance(before, numpy.ndarray):
        return same_bits(test, before, after, where)
    test.assertIs(type(after), type(before), where)
    if isinstance(before, dict):
        test.assertEqual(list(after), list(before), where)  # key order kept
        for key in before:
            same_record(test, before[key], after[key], f"{where}.{key}")
    elif isinstance(before, list):
        test.assertEqual(len(after), len(before), where)
        for index, (one, two) in enumerate(zip(before, after)):
            same_record(test, one, two, f"{where}[{index}]")
    elif isinstance(before, float):
        test.assertEqual(numpy.float64(after).view("<u8"), numpy.float64(before).view("<u8"), where)
    else:
        test.assertEqual(after, before, where)


class RoundTrip(unittest.TestCase):
    def test_every_value_reads_back_bit_for_bit_and_writes_the_same_bytes(self):
        record = definition_record()
        blob = write_unit(record)
        back = read_unit(blob)
        same_record(self, record, back)
        self.assertEqual(write_unit(back), blob)
        self.assertEqual(write_unit(definition_record()), blob)  # deterministic
        self.assertEqual(math.copysign(1, back["negativeZero"]), -1)
        self.assertEqual(back["directions"].view("<u8").reshape(-1)[3:].tolist(), NAN64[:3] + NAN64[2:])

    def test_layout_magic_aligned_little_endian(self):
        blob = write_unit(definition_record())
        self.assertEqual(blob[:4], b"KCU1")
        length = int.from_bytes(blob[4:8], "little")
        header = json.loads(blob[8:8 + length])
        self.assertEqual((header["format"], header["version"], header["byteOrder"]), ("kyumi-cad-unit", 1, "little"))
        self.assertEqual(length % 8, 0)
        self.assertEqual(len(blob), 8 + length + header["byteLength"])
        self.assertTrue(all(entry["offset"] % 8 == 0 for entry in header["buffers"]))
        self.assertEqual(header["fields"]["vertices"], {"$b": 0})
        self.assertEqual(header["buffers"][0], {"dtype": "f64", "shape": [2, 3], "offset": 0})
        self.assertEqual(header["fields"]["key"], "ab" * 32)  # scalars stay in the header
        start = 8 + length
        self.assertEqual(blob[start:start + 8], numpy.array([-0.0], "<f8").tobytes())  # raw little-endian bytes

    def test_other_byte_orders_and_layouts_read_back_little_endian_and_c_ordered(self):
        values = numpy.arange(12, dtype="<f8").reshape(3, 4)
        values.view("<u8")[1, 1] = NAN64[4]
        record = {"big": values.astype(">f8"), "fortran": numpy.asfortranarray(values), "strided": values[:, ::2],
                  "ints": numpy.array([[1, -2]], dtype=">i2")}
        back = read_unit(write_unit(record))
        for key, before in record.items():
            same_bits(self, before, back[key], key)
            self.assertTrue(back[key].flags.c_contiguous and back[key].flags.writeable, key)
        self.assertEqual(int(back["big"].view("<u8")[1, 1]), NAN64[4])
        back["big"][0, 0] = 7.0  # writable: assembly may edit what it reads

    def test_face_deviation_is_optional_and_lossless(self):
        record = definition_record()
        self.assertNotIn(FACE_DEVIATION, read_unit(write_unit(record)))  # absent by default, absent when read
        deviation = numpy.array([0.0125, numpy.nan, -0.0, 3e-7])  # NaN: not measured
        deviation.view("<u8")[1] = NAN64[1]
        record[FACE_DEVIATION] = deviation
        blob = write_unit(record)
        back = read_unit(blob)
        same_bits(self, deviation, back[FACE_DEVIATION], FACE_DEVIATION)
        self.assertEqual(write_unit(back), blob)
        for bad in ([0.1, 0.2], numpy.array([0.1], dtype="<f4"), numpy.zeros((2, 2)), numpy.array([1, 2])):
            with self.subTest(bad=bad), self.assertRaises(UnitRecordError):
                write_unit({FACE_DEVIATION: bad})

    def test_key_order_is_kept(self):
        first = read_unit(write_unit({"b": 1, "a": numpy.zeros(1), "c": {"z": 1, "y": 2}}))
        self.assertEqual((list(first), list(first["c"])), (["b", "a", "c"], ["z", "y"]))


class Refusals(unittest.TestCase):
    def test_values_that_would_not_read_back_unchanged_are_refused(self):
        for bad in ((1, 2), numpy.float64(1.5), numpy.int32(3), {1, 2}, b"bytes", math.nan, math.inf, -math.inf,
                    numpy.array([1 + 2j]), numpy.array([1.0], dtype=numpy.float16), numpy.array(["a"]),
                    numpy.array([None]), object()):
            with self.subTest(bad=bad), self.assertRaises(UnitRecordError):
                write_unit({"value": [bad]})
        for bad in ({1: 2}, {"$b": 0}, {"$x": 1}):
            with self.subTest(bad=bad), self.assertRaises(UnitRecordError):
                write_unit({"nested": bad})
        with self.assertRaises(UnitRecordError):
            write_unit([numpy.zeros(1)])

    def test_damaged_records_are_refused(self):
        blob = write_unit({"a": numpy.arange(3, dtype="<f8"), "b": "x"})
        length = int.from_bytes(blob[4:8], "little")
        header = json.loads(blob[8:8 + length])

        def rebuilt(change):
            changed = json.loads(json.dumps(header))
            change(changed)
            text = json.dumps(changed, separators=(",", ":")).encode()
            text += b" " * (-len(text) % 8)
            return b"KCU1" + len(text).to_bytes(4, "little") + text + blob[8 + length:]

        self.assertEqual(read_unit(rebuilt(lambda h: None))["b"], "x")
        broken = [b"", blob[:6], b"KCD1" + blob[4:], blob[:-8], blob + b"\0" * 8, blob[:4] + (3).to_bytes(4, "little") + blob[8:],
                  rebuilt(lambda h: h.update(version=2)), rebuilt(lambda h: h.update(byteOrder="big")),
                  rebuilt(lambda h: h["buffers"][0].update(offset=4)), rebuilt(lambda h: h["buffers"][0].update(offset=8)),
                  rebuilt(lambda h: h["buffers"][0].update(dtype="f16")), rebuilt(lambda h: h["buffers"][0].update(shape=[-3])),
                  rebuilt(lambda h: h["buffers"][0].update(shape=[4])), rebuilt(lambda h: h["fields"].update(a={"$b": 1})),
                  rebuilt(lambda h: h["fields"].update(a={"$b": 0, "x": 1})), rebuilt(lambda h: h.update(fields={"$b": 0})),
                  rebuilt(lambda h: h["fields"].update({FACE_DEVIATION: "none"}))]
        for number, damaged in enumerate(broken):
            with self.subTest(number=number), self.assertRaises(UnitRecordError):
                read_unit(damaged)
        nan_header = blob.replace(b'"b":"x"', b'"b":NaN')
        with self.assertRaises(UnitRecordError):
            read_unit(nan_header)

    def test_never_pickle(self):
        source = Path(unit_record.__file__).read_text()
        self.assertNotIn("pickle", source.replace("Never pickle", ""))
        self.assertNotIn("marshal", source)


if __name__ == "__main__":
    unittest.main()
