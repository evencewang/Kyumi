"""The unit record: format "kyumi-cad-unit", version 1 (per-definition-work-units design Decision 13).

One lossless binary record per unit result (a definition analysis or an occurrence step). The serial flow sends every
unit result through it before assembly, so the serial flow and the pool of supervise-cad-build-process-tree (row 22)
assemble from identical inputs; G may later store the same records. Never pickle.

Layout, all little-endian:
  bytes 0-3   magic b"KCU1"
  bytes 4-7   uint32: length of the JSON header in bytes (padded with spaces to a multiple of 8)
  JSON header {"format": "kyumi-cad-unit", "version": 1, "byteOrder": "little", "byteLength": N,
               "buffers": [{"dtype", "shape", "offset"}, ...], "fields": {...}}
  buffers     each at 8 + header length + its "offset", every offset a multiple of 8, zero padded; N bytes in all

`fields` is the record: a dict with str keys whose values are JSON scalars (None, bool, int, str, finite float), lists,
str-keyed dicts, or numpy arrays at any depth. Each array is replaced by {"$b": index} into the buffer table, which
lists its dtype (DTYPES), shape and offset; its raw bytes are stored, so it reads back bit for bit (NaN payloads and
signs, negative zero) as a C-ordered, writable, little-endian array. A float scalar round-trips exactly through JSON
(repr), negative zero included; a non-finite float scalar is refused (put it in an array). Tuples, numpy scalars,
other types and keys starting with "$" are refused rather than read back changed. Dict key order is kept, so a record
read back iterates in the order it was written, and writing the read-back record gives the same bytes.

Optional fields: a record carries only the fields it has, and an absent field reads back absent. Version 1 defines:
  faceDeviationMm  top level, a 1-D f64 array with one value per face in the definition's canonical face order, NaN
                   where not measured. Absent by default; deliver-cad-deviation-sidecar (row 18b) fills it.
"""

import json
import math

import numpy

MAGIC = b"KCU1"
FORMAT = "kyumi-cad-unit"
VERSION = 1
ALIGN = 8
DTYPES = {"f64": "<f8", "f32": "<f4", "i64": "<i8", "i32": "<i4", "i16": "<i2", "i8": "<i1",
          "u64": "<u8", "u32": "<u4", "u16": "<u2", "u8": "<u1", "bool": "|b1"}
_NAMES = {numpy.dtype(code).kind + str(numpy.dtype(code).itemsize): name for name, code in DTYPES.items()}
FACE_DEVIATION = "faceDeviationMm"


class UnitRecordError(ValueError):
    pass


def _dtype_name(array):
    name = _NAMES.get(array.dtype.kind + str(array.dtype.itemsize))
    if name is None:
        raise UnitRecordError(f"Unit record arrays are {sorted(DTYPES)}, not {array.dtype}")
    return name


def _check_face_deviation(value):
    if not isinstance(value, numpy.ndarray) or _dtype_name(value) != "f64" or value.ndim != 1:
        raise UnitRecordError(f"{FACE_DEVIATION} must be a 1-D f64 array, one value per face")


def write_unit(fields):
    """The record's bytes. `fields`: a dict of JSON values and numpy arrays (module docstring)."""
    if not isinstance(fields, dict):
        raise UnitRecordError("A unit record is a dict")
    if FACE_DEVIATION in fields:
        _check_face_deviation(fields[FACE_DEVIATION])
    buffers, chunks, offset = [], [], 0

    def encode(value):
        nonlocal offset
        if isinstance(value, numpy.ndarray):
            name = _dtype_name(value)
            raw = value.astype(DTYPES[name], copy=False).tobytes(order="C")
            buffers.append({"dtype": name, "shape": [int(size) for size in value.shape], "offset": offset})
            pad = -len(raw) % ALIGN
            chunks.extend((raw, b"\0" * pad))
            offset += len(raw) + pad
            return {"$b": len(buffers) - 1}
        if value is None or type(value) in (bool, int, str):
            return value
        if type(value) is float:
            if not math.isfinite(value):
                raise UnitRecordError("A non-finite float scalar: store it in an array")
            return value
        if type(value) is list:
            return [encode(item) for item in value]
        if type(value) is dict:
            out = {}
            for key, item in value.items():
                if type(key) is not str or key.startswith("$"):
                    raise UnitRecordError(f"Unit record keys are strings not starting with '$', not {key!r}")
                out[key] = encode(item)
            return out
        raise UnitRecordError(f"A unit record holds JSON values and numpy arrays, not {type(value).__name__}")

    tree = encode(fields)
    header = json.dumps({"format": FORMAT, "version": VERSION, "byteOrder": "little", "byteLength": offset,
                         "buffers": buffers, "fields": tree}, allow_nan=False, separators=(",", ":")).encode()
    header += b" " * (-len(header) % ALIGN)
    return b"".join([MAGIC, len(header).to_bytes(4, "little"), header, *chunks])


def _natural(value):
    return type(value) is int and value >= 0


def _no_constant(name):
    raise UnitRecordError(f"Unit record header holds {name}")


def read_unit(blob):
    """The record written by write_unit, its arrays bit for bit: writable views of one private copy of `blob`."""
    store = bytearray(blob)
    if len(store) < 8 or store[:4] != MAGIC:
        raise UnitRecordError("Not a Kyumi CAD unit record")
    length = int.from_bytes(store[4:8], "little")
    if length % ALIGN or 8 + length > len(store):
        raise UnitRecordError("Unit record header is truncated or not padded to 8 bytes")
    try:
        header = json.loads(store[8:8 + length], parse_constant=_no_constant)
    except ValueError as error:
        raise UnitRecordError("Unit record header is not JSON") from error
    if not isinstance(header, dict) or header.get("format") != FORMAT or header.get("version") != VERSION \
            or header.get("byteOrder") != "little":
        raise UnitRecordError("Unsupported unit record format or version")
    base, total = 8 + length, header.get("byteLength")
    if not _natural(total) or base + total != len(store) or not isinstance(header.get("buffers"), list) \
            or not isinstance(header.get("fields"), dict):
        raise UnitRecordError("Unit record buffer table or length is wrong")
    arrays = []
    for entry in header["buffers"]:
        shape = entry.get("shape") if isinstance(entry, dict) else None
        if not isinstance(shape, list) or not all(map(_natural, shape)) or entry.get("dtype") not in DTYPES \
                or not _natural(entry.get("offset")) or entry["offset"] % ALIGN:
            raise UnitRecordError("Unit record buffer out of range")
        dtype = numpy.dtype(DTYPES[entry["dtype"]])
        count = math.prod(shape)
        if entry["offset"] + count * dtype.itemsize > total:
            raise UnitRecordError("Unit record buffer out of range")
        arrays.append(numpy.frombuffer(store, dtype, count, base + entry["offset"]).reshape(shape) if count
                      else numpy.zeros(shape, dtype))

    def decode(value):
        if isinstance(value, list):
            return [decode(item) for item in value]
        if isinstance(value, dict):
            if any(key.startswith("$") for key in value):
                index = value.get("$b")
                if set(value) != {"$b"} or not _natural(index) or index >= len(arrays):
                    raise UnitRecordError("A unit record buffer is missing")
                return arrays[index]
            return {key: decode(item) for key, item in value.items()}
        return value

    fields = decode(header["fields"])
    if not isinstance(fields, dict):
        raise UnitRecordError("A unit record is a dict")
    if FACE_DEVIATION in fields:
        _check_face_deviation(fields[FACE_DEVIATION])
    return fields
