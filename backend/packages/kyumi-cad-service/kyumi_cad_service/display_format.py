"""The binary display file (card G4, format "A1i"): one file per model, served instead of display JSON.

Layout, all little-endian:
  bytes 0-3   magic b"KCD1"
  bytes 4-7   uint32: length of the JSON part in bytes (padded with spaces to a multiple of 8)
  JSON part   {"format", "version", "byteOrder", "byteLength", "buffers": [...], "payload": {...}}
  arrays      each buffer at 8 + JSON length + its "offset", every offset a multiple of 8

The payload is today's display JSON, minus `entityMaps` (the retained manifest keeps them), where every big
array is replaced by {"$b": index} into the buffer table. Buffer dtypes:
  f32  drawing data: mesh vertices, normals, edge polylines (the viewer draws Float32 anyway)
  u32 / u16  triangle indices (u16 when every index fits), per-face and per-edge counts
  u8   face and edge types
  f64  exact data: `obj_vertices` and the flat `snapGeometry` arrays. `"nullable": true` marks an array where NaN
       stands for null (G1: a null triple means unavailable and must never become 0). The JS `tripleAt` already
       reads NaN as unavailable; this module's decoder turns NaN back into None.
  i32  `snapGeometry.edgeVertices` (-1 kept)

Repeated parts are sent once. A part whose drawing mesh is a rigid copy of an earlier part's carries
`shape.instance = {"of": <earlier part index>, "matrix": [16 numbers, row-major 4x4]}` instead of its own
`vertices`, `normals` and `edges`; its connectivity arrays point at the earlier part's buffers, and its exact
arrays (`obj_vertices`, snap data) stay its own. A decoder bakes the copy back into world coordinates:
point' = M · point for vertices and edge points, normal' = R · normal (the upper 3x3), each computed in double
precision and stored as Float32. The engine then sees today's parts unchanged.

Every buffer array (and an instance matrix) may be given as a plain list or as a numpy array of any shape, read in C
order; numpy is never imported here, since an array means it is loaded. Both forms write the same bytes
(per-definition-work-units design Decision 10). An array becomes the list path's values without a Python loop: float
data is cast to Float32 first and checked for finiteness after, an index array picks its width from its minimum and
maximum, and a nullable array marks a null with NaN, only as a whole triple, written as the list path's NaN whatever
its sign or payload.
"""

import json
import math
import sys
from array import array

MAGIC = b"KCD1"
FORMAT = "kyumi-cad-display"
VERSION = 1
SUFFIX = ".kcb"
CONTENT_TYPE = "application/vnd.kyumi.cad-display"
ALIGN = 8
TYPECODES = {"f32": "f", "f64": "d", "u32": "I", "u16": "H", "u8": "B", "i32": "i"}
SIZES = {"f32": 4, "f64": 8, "u32": 4, "u16": 2, "u8": 1, "i32": 4}
for _dtype, _code in TYPECODES.items():
    assert array(_code).itemsize == SIZES[_dtype], f"array typecode {_code} is not {SIZES[_dtype]} bytes here"

DRAWING = ("vertices", "normals", "edges")
CONNECTIVITY = ("triangles", "triangles_per_face", "segments_per_edge", "face_types", "edge_types")
SNAP_FLAT = ("edgeMidpoints", "edgeDirections", "vertexDirections")


class DisplayFormatError(ValueError):
    pass


# The array path's explicit little-endian dtypes, and the bits the list path writes for a null (math.nan).
LITTLE_ENDIAN = {"f32": "<f4", "f64": "<f8", "u32": "<u4", "u16": "<u2", "u8": "<u1", "i32": "<i4"}
_NAN = array("d", [math.nan])
if sys.byteorder != "little":
    _NAN.byteswap()
NAN_BITS = int.from_bytes(_NAN.tobytes(), "little")


def _numpy_for(values):
    """The numpy module when `values` is a numpy array, else None."""
    numpy = sys.modules.get("numpy")
    return numpy if numpy is not None and isinstance(values, numpy.ndarray) else None


def _integers(values):
    if values.dtype.kind not in "iu" and values.size:  # an empty array holds no value to misread
        raise DisplayFormatError("Display index array is not of an integer type")
    return values


def _array_data(numpy, values, dtype, nullable):
    """The little-endian array whose bytes the list path writes for `values.ravel().tolist()` (NaN as None where
    nullable), computed without a per-element Python loop."""
    values = values.reshape(-1)
    target = numpy.dtype(LITTLE_ENDIAN[dtype])
    if dtype not in ("f32", "f64"):
        if nullable:
            raise DisplayFormatError("Non-finite value in display data")
        values = _integers(values)
        limits = numpy.iinfo(target)
        if values.size and (int(values.min()) < limits.min or int(values.max()) > limits.max):
            raise DisplayFormatError(f"Display array value out of the {dtype} range")
        return values.astype(target, copy=False)
    if values.dtype.kind not in "fiu":
        raise DisplayFormatError("Display array is not numeric")
    if values.dtype.kind != "f" or values.dtype.itemsize > 8:
        values = values.astype("<f8")  # as the list path, where each element is a Python float or int first
    with numpy.errstate(all="ignore"):  # a cast that overflows to infinity is refused below, not warned about
        data = numpy.array(values, dtype=target) if nullable else values.astype(target, copy=False)
    finite = numpy.isfinite(data)
    if not nullable:
        if not finite.all():
            raise DisplayFormatError("Non-finite value in display data")
        return data
    null = numpy.isnan(data)
    if dtype != "f64" or not (finite | null).all():
        raise DisplayFormatError("Non-finite value in display data")
    if null.any():
        triples = null.reshape(-1, 3) if data.size % 3 == 0 else None
        if triples is None or (triples.any(axis=1) != triples.all(axis=1)).any():
            raise DisplayFormatError("A null in a nullable display array must be a whole triple")
        data.view("<u8")[null] = NAN_BITS  # data is a copy; one NaN, whatever the sign or payload it came with
    return data


def _uint(values, allowed):
    if _numpy_for(values) is not None:
        values = (int(values.min()), int(values.max())) if _integers(values).size else ()
    top = max(values, default=0)
    if min(values, default=0) < 0:
        raise DisplayFormatError("Negative value in an unsigned display array")
    for dtype in allowed:
        if top < 1 << (8 * SIZES[dtype]):
            return dtype
    raise DisplayFormatError("Display array value exceeds 32 bits")


class _Writer:
    def __init__(self):
        self.buffers = []
        self.chunks = []
        self.offset = 0

    def add(self, values, dtype, nullable=False):
        # Mirrors json.dumps(allow_nan=False): numbers must be finite (after Float32 rounding too); only a nullable
        # array holds NaN, and only where the value was null.
        numpy = _numpy_for(values)
        if numpy is not None:
            data = _array_data(numpy, values, dtype, nullable)
            return self._append(data.tobytes(), int(data.size), dtype, nullable)
        if nullable:
            if dtype != "f64" or not all(value is None or math.isfinite(value) for value in values):
                raise DisplayFormatError("Non-finite value in display data")
            values = [math.nan if value is None else value for value in values]
        data = array(TYPECODES[dtype], values)
        if dtype in ("f32", "f64") and not nullable and not all(map(math.isfinite, data)):
            raise DisplayFormatError("Non-finite value in display data")
        if sys.byteorder != "little":
            data.byteswap()
        return self._append(data.tobytes(), len(data), dtype, nullable)

    def _append(self, raw, count, dtype, nullable):
        entry = {"dtype": dtype, "count": count, "offset": self.offset}
        if nullable:
            entry["nullable"] = True
        self.buffers.append(entry)
        self.chunks.append(raw)
        pad = -len(raw) % ALIGN
        if pad:
            self.chunks.append(b"\0" * pad)
        self.offset += len(raw) + pad
        return {"$b": len(self.buffers) - 1}

    def blob(self, payload):
        header = json.dumps({"format": FORMAT, "version": VERSION, "byteOrder": "little", "byteLength": self.offset,
                             "buffers": self.buffers, "payload": payload},
                            allow_nan=False, separators=(",", ":")).encode()
        header += b" " * (-len(header) % ALIGN)
        return MAGIC + len(header).to_bytes(4, "little") + header + b"".join(self.chunks)


def _encode_shape(writer, shape):
    out = {
        "vertices": writer.add(shape["vertices"], "f32"),
        "normals": writer.add(shape["normals"], "f32"),
        "triangles": writer.add(shape["triangles"], _uint(shape["triangles"], ("u16", "u32"))),
        "edges": writer.add(shape["edges"], "f32"),
        "obj_vertices": writer.add(shape["obj_vertices"], "f64"),
        "triangles_per_face": writer.add(shape["triangles_per_face"], _uint(shape["triangles_per_face"], ("u16", "u32"))),
        "segments_per_edge": writer.add(shape["segments_per_edge"], _uint(shape["segments_per_edge"], ("u16", "u32"))),
        "face_types": writer.add(shape["face_types"], _uint(shape["face_types"], ("u8", "u16", "u32"))),
        "edge_types": writer.add(shape["edge_types"], _uint(shape["edge_types"], ("u8", "u16", "u32"))),
    }
    extra = set(shape) - set(out)
    if extra:
        raise DisplayFormatError(f"Unknown shape arrays {sorted(extra)}")
    return out


def _encode_snap(writer, snap):
    if snap is None:
        return None
    out = {}
    for key, value in snap.items():
        if key in SNAP_FLAT:
            out[key] = writer.add(value, "f64", nullable=True)
        elif key == "edgeVertices":
            out[key] = writer.add(value, "i32")
        else:
            out[key] = value  # edgeCircles: a short list of objects, kept as JSON
    return out


def encode_display(result, instances=None):
    """The binary display file for a display payload (the converter's in-memory dict: its buffer arrays as plain lists
    or numpy arrays, everything else JSON values). `instances` maps a part index to (head part index, row-major 4x4
    matrix as 16 numbers or a numpy array) for verified rigid copies."""
    instances = instances or {}
    writer = _Writer()
    parts = result["shapes"]["parts"]
    encoded = []
    for index, part in enumerate(parts):
        meta = {key: value for key, value in part.items() if key != "shape"}
        if index in instances:
            head, matrix = instances[index]
            if head >= index or head in instances:
                raise DisplayFormatError("A repeated part must follow its original, which is not itself a copy")
            source = encoded[head]["shape"]
            shape = {key: source[key] for key in CONNECTIVITY}
            shape["obj_vertices"] = writer.add(part["shape"]["obj_vertices"], "f64")
            if _numpy_for(matrix) is not None:
                matrix = matrix.reshape(-1).tolist()
            shape["instance"] = {"of": head, "matrix": [float(value) for value in matrix]}
        else:
            shape = _encode_shape(writer, part["shape"])
        meta["shape"] = shape
        encoded.append(meta)
    payload = {key: value for key, value in result.items() if key not in ("shapes", "snapGeometry", "entityMaps")}
    payload["shapes"] = {**{key: value for key, value in result["shapes"].items() if key != "parts"}, "parts": encoded}
    if "snapGeometry" in result:
        payload["snapGeometry"] = {part_id: _encode_snap(writer, snap) for part_id, snap in result["snapGeometry"].items()}
    return writer.blob(payload)


def is_display(blob):
    return blob[:4] == MAGIC


def _f32(values):
    return array("f", values).tolist()


def bake_point(matrix, x, y, z):
    m = matrix
    return (m[0] * x + m[1] * y + m[2] * z + m[3],
            m[4] * x + m[5] * y + m[6] * z + m[7],
            m[8] * x + m[9] * y + m[10] * z + m[11])


def bake_direction(matrix, x, y, z):
    m = matrix
    return (m[0] * x + m[1] * y + m[2] * z,
            m[4] * x + m[5] * y + m[6] * z,
            m[8] * x + m[9] * y + m[10] * z)


def _bake(values, matrix, move):
    out = []
    for i in range(0, len(values), 3):
        out.extend(move(matrix, values[i], values[i + 1], values[i + 2]))
    return _f32(out)


def _natural(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def decode_display(blob):
    """The display payload from a binary display file, with plain lists (NaN back to None in nullable arrays) and
    repeated parts baked back into world coordinates exactly as the browser loader does (Float32 results).
    A repeated part's connectivity lists are the very list objects of its original (read them, do not edit them)."""
    blob = bytes(blob)
    if len(blob) < 8 or not is_display(blob):
        raise DisplayFormatError("Not a Kyumi CAD display file")
    length = int.from_bytes(blob[4:8], "little")
    if length % ALIGN:
        raise DisplayFormatError("Display header is not padded to 8 bytes")
    if 8 + length > len(blob):
        raise DisplayFormatError("Display file is truncated")
    try:
        header = json.loads(blob[8:8 + length])
    except ValueError as error:
        raise DisplayFormatError("Display header is not JSON") from error
    if not isinstance(header, dict) or header.get("format") != FORMAT or header.get("version") != VERSION:
        raise DisplayFormatError("Unsupported display format version")
    base = 8 + length
    if not _natural(header.get("byteLength")) or not isinstance(header.get("buffers"), list):
        raise DisplayFormatError("Display header has no buffer table")
    if base + header["byteLength"] > len(blob):
        raise DisplayFormatError("Display file is truncated")
    views = []
    for entry in header["buffers"]:
        if (not isinstance(entry, dict) or entry.get("dtype") not in SIZES or not _natural(entry.get("offset"))
                or not _natural(entry.get("count"))):
            raise DisplayFormatError("Display buffer out of range")
        start = base + entry["offset"]
        end = start + entry["count"] * SIZES[entry["dtype"]]
        if entry["offset"] % ALIGN or end > base + header["byteLength"]:
            raise DisplayFormatError("Display buffer out of range")
        data = array(TYPECODES[entry["dtype"]])
        data.frombytes(blob[start:end])
        if sys.byteorder != "little":
            data.byteswap()
        values = data.tolist()
        if entry.get("nullable"):
            values = [None if value != value else value for value in values]
        views.append(values)

    def resolve(value):
        if isinstance(value, list):
            return [resolve(item) for item in value]
        if isinstance(value, dict):
            if set(value) == {"$b"}:
                if not _natural(value["$b"]) or value["$b"] >= len(views):
                    raise DisplayFormatError("A display buffer is missing")
                return views[value["$b"]]
            return {key: resolve(item) for key, item in value.items()}
        return value

    payload = resolve(header["payload"])
    parts = payload["shapes"]["parts"]
    for position, part in enumerate(parts):
        instance = part["shape"].pop("instance", None)
        if instance is None:
            continue
        if not _natural(instance.get("of")) or instance["of"] >= position or "instance" in parts[instance["of"]]["shape"] \
                or not isinstance(instance.get("matrix"), list) or len(instance["matrix"]) != 16:
            raise DisplayFormatError("A repeated part has no original before it")
        head = parts[instance["of"]]["shape"]
        matrix = instance["matrix"]
        part["shape"]["vertices"] = _bake(head["vertices"], matrix, bake_point)
        part["shape"]["normals"] = _bake(head["normals"], matrix, bake_direction)
        part["shape"]["edges"] = _bake(head["edges"], matrix, bake_point)
    return payload


def read_display(path):
    with open(path, "rb") as handle:
        return decode_display(handle.read())
