"""`thumbnail.png` for a CAD bundle (cad-lab-port-v2 card 3.8; R3-4A, 29.8A, 28.8A, CC21).

A numpy z-buffer rasteriser over the lab's binary display file (`display_format`, layout "KCD1":
magic, JSON length, JSON header with a buffer table, little-endian arrays): an angled orthographic
view of every part's drawing mesh in the parts' colours (per face where the source gives them,
the part's colour otherwise, the lab's fallback grey for the rest), on a transparent background
(3.8c, 49 11A: the node card hover and the side card preview draw it on their own ground), 512 px
square. No native dependency: numpy for the arrays, the standard library's zlib to write the PNG
(straight alpha). Rendered after the bundle is ready, in its own process (`render_thumbnail_file`;
move-cad-bundle-tail-off-critical-path, plan S2.2), and never fatal: a thumbnail failure leaves the
bundle ready without one. The render is bounded (3.8 review): triangles are drawn in chunks of at
most CHUNK_TRIANGLES into the one shared image and depth buffer (a Drone-size model peaks well under
200 MB rather than 2.9 GB); a model over MAX_TRIANGLES draws only its MAX_TRIANGLES largest
triangles by projected area; the larger triangles are filled in bounded runs of pixel samples;
and a deadline (`KYUMI_CAD_THUMBNAIL_TIMEOUT_SECONDS`, default 60) is checked between chunks and
runs, raising ThumbnailTimeout into the non-fatal stage.

The reader here mirrors `display_format.decode_display()` for the arrays the picture needs
(vertices, triangles, per-face triangle counts, the colours), read with `numpy.frombuffer`
instead of Python lists, and bakes a repeated part (`shape.instance`) through its matrix as the
decoder does.
"""
from __future__ import annotations

import json
import math
import struct
import sys
import zlib
from dataclasses import dataclass
from time import monotonic
from typing import Any

import numpy as np

SIZE = 512
SUPERSAMPLE = 2  # rendered at 1024 and averaged down: soft edges without a native renderer
MARGIN = 0.06  # of the picture, around the model's projected extent
BACKGROUND = (0, 0, 0, 0)  # RGBA: fully transparent, nothing painted where no part is (3.8c)
OPAQUE = 255
FALLBACK_COLOUR = "#b9c2cc"  # the lab's own fallback part colour (convert.py)
# The angled view (CC21, CC55): the lab's Default view, `setView('iso')` with Z up, camera at
# (1, -1, 1) from the centre of the bounding box: azimuth -45 degrees (front-right, the front being
# -y) and elevation 35.26 degrees; so the thumbnail is the view the viewer opens on. The light comes
# from over the camera's left shoulder so the top and the lit side read as two tones.
AZIMUTH_DEGREES = -45.0
ELEVATION_DEGREES = math.degrees(math.atan(1.0 / math.sqrt(2.0)))  # 35.264: (1, -1, 1)
AMBIENT = 0.38
SPLAT_PIXELS = 3  # a triangle whose pixel box is this small is drawn as points, not filled
CHUNK_TRIANGLES = 65_536  # at most this many triangles expanded at once (3.8 review must-fix 1)
# A model with more triangles draws only this many, the largest by projected area (plan S2.2; round 1 bench E6:
# a mean difference of 1.66 on covered pixels and 0.69% of pixels off by more than 8, against drawing them all).
MAX_TRIANGLES = 300_000
FILL_SAMPLES = 1 << 16  # at most this many pixel samples (a 256 px square) expanded at once by the fill
DEFAULT_TIMEOUT_SECONDS = 60.0
MAGIC = b"KCD1"
_TYPECODES = {"f32": "<f4", "f64": "<f8", "u32": "<u4", "u16": "<u2", "u8": "u1", "i32": "<i4"}


class DisplayFormatError(ValueError):
    """The blob is not a display file the rasteriser can read."""


class ThumbnailTimeout(RuntimeError):
    """The render passed its deadline; the bundle is served without a thumbnail."""


class _Deadline:
    def __init__(self, seconds: float | None) -> None:
        self._at = None if seconds is None else monotonic() + seconds
        self.seconds = seconds

    def check(self) -> None:
        if self._at is not None and monotonic() > self._at:
            raise ThumbnailTimeout(f"The thumbnail render passed its {self.seconds:g} s deadline.")


@dataclass
class MeshPart:
    """One part's drawing mesh: world-space vertices, its triangles and one colour per triangle."""

    vertices: np.ndarray  # (n, 3): a float32 view into the display blob, or float64 for a baked copy
    triangles: np.ndarray  # (m, 3) integer indices into vertices, a view into the blob
    colours: np.ndarray  # (m, 3) uint8


def read_display_meshes(blob: bytes) -> list[MeshPart]:
    """Every part's mesh from a display file, copies baked into place; a part without triangles
    contributes nothing. Raises DisplayFormatError for anything that is not a display file."""
    blob = bytes(blob)
    if len(blob) < 8 or blob[:4] != MAGIC:
        raise DisplayFormatError("Not a Kyumi CAD display file")
    length = int.from_bytes(blob[4:8], "little")
    try:
        header = json.loads(blob[8:8 + length])
    except ValueError as error:
        raise DisplayFormatError("Display header is not JSON") from error
    if not isinstance(header, dict) or not isinstance(header.get("buffers"), list):
        raise DisplayFormatError("Display header has no buffer table")
    base = 8 + length
    buffers = header["buffers"]

    def array(ref: Any) -> np.ndarray | None:
        if not isinstance(ref, dict) or "$b" not in ref:
            return None
        index = ref["$b"]
        if not isinstance(index, int) or index < 0 or index >= len(buffers):
            raise DisplayFormatError("A display buffer is missing")
        entry = buffers[index]
        dtype = _TYPECODES.get(str(entry.get("dtype")))
        if dtype is None:
            raise DisplayFormatError("Display buffer out of range")
        start = base + int(entry["offset"])
        count = int(entry["count"])
        end = start + count * np.dtype(dtype).itemsize
        if end > len(blob):
            raise DisplayFormatError("Display file is truncated")
        values = np.frombuffer(blob, dtype=dtype, count=count, offset=start)
        return values.byteswap().view(values.dtype.newbyteorder()) if sys.byteorder != "little" and count else values

    parts = header.get("payload", {}).get("shapes", {}).get("parts", [])
    meshes: list[MeshPart] = []
    heads: dict[int, tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
    for position, part in enumerate(parts):
        shape = part.get("shape") or {}
        instance = shape.get("instance")
        if instance is not None:
            head = heads.get(int(instance.get("of", -1)))
            matrix = instance.get("matrix")
            if head is None or not isinstance(matrix, list) or len(matrix) != 16:
                raise DisplayFormatError("A repeated part has no original before it")
            vertices, triangles, _ = head
            m = np.asarray(matrix, dtype=np.float64).reshape(4, 4)
            baked = vertices @ m[:3, :3].T + m[:3, 3]
            # A copy carries its original's connectivity refs (triangles_per_face included) and
            # its own faceColors: its faces keep their own colours (3.8 review must-fix 2).
            colours = _triangle_colours(part, shape, len(triangles), array(shape.get("triangles_per_face")))
            meshes.append(MeshPart(baked, triangles, colours))
            continue
        vertex_values = array(shape.get("vertices"))
        triangle_values = array(shape.get("triangles"))
        if vertex_values is None or triangle_values is None:
            continue
        # Views into the blob, not copies: a part costs nothing until its chunk is drawn.
        vertices = vertex_values.reshape(-1, 3)
        triangles = triangle_values.reshape(-1, 3)
        if len(triangles) and int(triangles.max()) >= len(vertices):
            raise DisplayFormatError("A triangle points outside its part's vertices")
        per_face = array(shape.get("triangles_per_face"))
        colours = _triangle_colours(part, shape, len(triangles), per_face)
        heads[position] = (vertices, triangles, colours)
        if len(triangles):
            meshes.append(MeshPart(vertices, triangles, colours))
    return meshes


def _triangle_colours(part: dict[str, Any], shape: dict[str, Any], count: int,
                      per_face: np.ndarray | None = None) -> np.ndarray:
    """One RGB per triangle: the face's source colour where the converter kept one
    (`faceColors` by `triangles_per_face`), else the part's colour, else the lab's fallback."""
    base = _rgb(part.get("color")) or _rgb(FALLBACK_COLOUR)
    colours = np.tile(np.asarray(base, dtype=np.uint8), (count, 1))
    face_colours = part.get("faceColors")
    if per_face is None or not isinstance(face_colours, list) or not len(per_face):
        return colours
    counts = per_face.astype(np.int64)
    if len(counts) != len(face_colours) or int(counts.sum()) != count:
        return colours
    at = 0
    for face_count, colour in zip(counts.tolist(), face_colours, strict=True):
        rgb = _rgb(colour)
        if rgb is not None and face_count:
            colours[at:at + face_count] = rgb
        at += face_count
    return colours


def _rgb(value: Any) -> tuple[int, int, int] | None:
    if not isinstance(value, str) or len(value) != 7 or value[0] != "#":
        return None
    try:
        return int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16)
    except ValueError:
        return None


def view_basis(azimuth_degrees: float = AZIMUTH_DEGREES,
               elevation_degrees: float = ELEVATION_DEGREES) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The camera's right, up and towards-the-camera unit vectors for the angled view, z up."""
    azimuth, elevation = math.radians(azimuth_degrees), math.radians(elevation_degrees)
    towards = np.array([math.cos(elevation) * math.cos(azimuth), math.cos(elevation) * math.sin(azimuth),
                        math.sin(elevation)])
    right = np.cross([0.0, 0.0, 1.0], towards)
    right /= np.linalg.norm(right)
    up = np.cross(towards, right)
    return right, up, towards


def render_thumbnail_image(meshes: list[MeshPart], size: int = SIZE, supersample: int = SUPERSAMPLE,
                           timeout_seconds: float | None = DEFAULT_TIMEOUT_SECONDS) -> np.ndarray:
    """The picture as an (size, size, 4) RGBA uint8 array: an orthographic angled view,
    Lambert-shaded per triangle, depth-tested per pixel, on a transparent background (alpha 255
    where a part is drawn, 0 elsewhere). An empty model is a fully transparent square. The
    triangles are drawn part by part in chunks of at most CHUNK_TRIANGLES into one shared image
    and depth buffer, so the peak memory is a chunk's, not the model's; a model over MAX_TRIANGLES
    draws its MAX_TRIANGLES largest (by projected area), in the same order; the deadline is checked
    between chunks and fill runs (ThumbnailTimeout)."""
    deadline = _Deadline(timeout_seconds)
    canvas = size * supersample
    image = np.full((canvas, canvas, 4), BACKGROUND, dtype=np.uint8)
    drawn = [mesh for mesh in meshes if len(mesh.triangles)]
    if not drawn:
        return _downsample(image, supersample) if supersample > 1 else image
    right, up, towards = view_basis()
    basis = np.stack([right, up, towards], axis=1)
    # The fit: the projected extent of every part's vertices (no triangle expansion). The same pass
    # measures each triangle's projected area when the model must be decimated.
    low = np.full(3, np.inf)
    high = np.full(3, -np.inf)
    for mesh in drawn:
        low = np.minimum(low, mesh.vertices.min(axis=0))
        high = np.maximum(high, mesh.vertices.max(axis=0))
    centre = (low + high) / 2.0
    extent = 1e-9
    decimate = sum(len(mesh.triangles) for mesh in drawn) > MAX_TRIANGLES
    areas: list[np.ndarray] = []
    for mesh in drawn:
        deadline.check()
        projected = (mesh.vertices.astype(np.float64) - centre) @ basis[:, :2]
        extent = max(extent, float(np.abs(projected).max()))
        if decimate:
            areas.append(_projected_areas(projected, mesh.triangles))
    keep = _largest(areas, MAX_TRIANGLES) if decimate else None
    scale = canvas * (1.0 - 2.0 * MARGIN) / (2.0 * extent)
    light = towards * 0.7 + up * 0.55 - right * 0.45
    light /= np.linalg.norm(light)
    depth_buffer = np.full((canvas, canvas), -np.inf, dtype=np.float64)
    for index, mesh in enumerate(drawn):
        for start in range(0, len(mesh.triangles), CHUNK_TRIANGLES):
            deadline.check()
            triangles = mesh.triangles[start:start + CHUNK_TRIANGLES]
            colours = mesh.colours[start:start + CHUNK_TRIANGLES]
            if keep is not None:
                kept = keep[index][start:start + CHUNK_TRIANGLES]
                if not kept.any():
                    continue
                triangles, colours = triangles[kept], colours[kept]
            corners = mesh.vertices[triangles].astype(np.float64)  # (t, 3, 3), this chunk only
            _draw_chunk(image, depth_buffer, corners, colours.astype(np.float64), centre=centre, basis=basis,
                        scale=scale, canvas=canvas, towards=towards, light=light, deadline=deadline)
    return _downsample(image, supersample) if supersample > 1 else image


def _projected_areas(projected: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    """Twice each triangle's area in the view plane, from its part's projected (n, 2) vertices, a chunk at a time."""
    areas = np.empty(len(triangles), dtype=np.float64)
    for start in range(0, len(triangles), CHUNK_TRIANGLES):
        corners = projected[triangles[start:start + CHUNK_TRIANGLES]]  # (t, 3, 2)
        ab = corners[:, 1] - corners[:, 0]
        ac = corners[:, 2] - corners[:, 0]
        areas[start:start + len(corners)] = np.abs(ab[:, 0] * ac[:, 1] - ab[:, 1] * ac[:, 0])
    return areas


def _largest(areas: list[np.ndarray], limit: int) -> list[np.ndarray]:
    """One boolean mask per part: the `limit` triangles of the largest projected area across the model."""
    every = np.concatenate(areas)
    keep = np.zeros(len(every), dtype=bool)
    keep[np.argpartition(every, len(every) - limit)[len(every) - limit:]] = True
    return np.split(keep, np.cumsum([len(part) for part in areas])[:-1])


def _draw_chunk(image: np.ndarray, depth_buffer: np.ndarray, corners: np.ndarray, colours: np.ndarray, *,
                centre: np.ndarray, basis: np.ndarray, scale: float, canvas: int, towards: np.ndarray,
                light: np.ndarray, deadline: _Deadline) -> None:
    """One chunk of triangles: projected, shaded, split into splats and fills, drawn."""
    flat = corners.reshape(-1, 3)
    projected = (flat - centre) @ basis  # (3t, 3): x, y, depth
    px = projected[:, 0] * scale + canvas / 2.0
    py = canvas / 2.0 - projected[:, 1] * scale
    screen = np.stack([px, py, projected[:, 2]], axis=1).reshape(-1, 3, 3)  # (t, 3 corners, [x, y, depth])
    # Lambert shading with the triangle's normal turned towards the camera, lit from over the
    # camera's left shoulder.
    normals = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    lengths = np.linalg.norm(normals, axis=1)
    lengths[lengths == 0] = 1.0
    normals /= lengths[:, None]
    normals[(normals @ towards) < 0] *= -1.0
    shade = AMBIENT + (1.0 - AMBIENT) * np.clip(normals @ light, 0.0, 1.0)
    shaded = np.clip(colours * shade[:, None], 0, 255).astype(np.uint8)
    shaded = np.concatenate([shaded, np.full((len(shaded), 1), OPAQUE, dtype=np.uint8)], axis=1)  # RGBA
    xs, ys = screen[:, :, 0], screen[:, :, 1]
    small = ((xs.max(axis=1) - xs.min(axis=1)) <= SPLAT_PIXELS) & ((ys.max(axis=1) - ys.min(axis=1)) <= SPLAT_PIXELS)
    _splat(image, depth_buffer, screen[small], shaded[small], canvas)
    _fill(image, depth_buffer, screen[~small], shaded[~small], canvas, deadline)


def _splat(image: np.ndarray, depth_buffer: np.ndarray, screen: np.ndarray, colours: np.ndarray,
           canvas: int) -> None:
    """Tiny triangles as points: their three corners and their centre, the nearest per pixel."""
    if not len(screen):
        return
    centres = screen.mean(axis=1, keepdims=True)
    points = np.concatenate([screen, centres], axis=1).reshape(-1, 3)  # (4t, 3)
    colour_of = np.repeat(colours, 4, axis=0)
    x = np.clip(np.floor(points[:, 0]).astype(np.int64), 0, canvas - 1)
    y = np.clip(np.floor(points[:, 1]).astype(np.int64), 0, canvas - 1)
    keys = y * canvas + x
    order = np.lexsort((points[:, 2], keys))  # by pixel, then depth ascending: the last is nearest
    keys_sorted = keys[order]
    last = np.ones(len(order), dtype=bool)
    last[:-1] = keys_sorted[1:] != keys_sorted[:-1]
    chosen = order[last]
    cy, cx = y[chosen], x[chosen]
    nearer = points[chosen, 2] > depth_buffer[cy, cx]
    depth_buffer[cy[nearer], cx[nearer]] = points[chosen, 2][nearer]
    image[cy[nearer], cx[nearer]] = colour_of[chosen][nearer]


def _fill(image: np.ndarray, depth_buffer: np.ndarray, screen: np.ndarray, colours: np.ndarray,
          canvas: int, deadline: _Deadline | None = None) -> None:
    """Larger triangles filled by barycentric coverage over their pixel boxes, depth-tested (plan
    S2.2). Taken in order, runs of triangles whose boxes hold at most FILL_SAMPLES pixel samples in
    all are expanded and drawn at once (`_fill_run`); a triangle whose box alone is larger is drawn by
    itself (`_fill_one`), so memory stays bounded. The arithmetic is the per-triangle loop's this
    replaced, and an exact depth tie keeps the earlier triangle as before, so the picture is the same.
    The deadline is checked per run and per large triangle."""
    if not len(screen):
        return
    xs, ys = screen[:, :, 0], screen[:, :, 1]
    x0 = np.maximum(np.floor(xs.min(axis=1)), 0).astype(np.int64)
    x1 = np.minimum(np.ceil(xs.max(axis=1)), canvas - 1).astype(np.int64)
    y0 = np.maximum(np.floor(ys.min(axis=1)), 0).astype(np.int64)
    y1 = np.minimum(np.ceil(ys.max(axis=1)), canvas - 1).astype(np.int64)
    a, b, c = screen[:, 0], screen[:, 1], screen[:, 2]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
    drawn = np.flatnonzero((x1 >= x0) & (y1 >= y0) & (np.abs(area) >= 1e-12))
    if not len(drawn):
        return
    box = (x0, x1, y0, y1)
    ends = np.cumsum((x1 - x0 + 1)[drawn] * (y1 - y0 + 1)[drawn])
    start = 0
    while start < len(drawn):
        if deadline is not None:
            deadline.check()
        before = int(ends[start - 1]) if start else 0
        stop = int(np.searchsorted(ends, before + FILL_SAMPLES, side="right"))
        if stop <= start:  # this triangle's box alone holds more than a run
            _fill_one(image, depth_buffer, screen[drawn[start]], colours[drawn[start]], canvas)
            stop = start + 1
        else:
            _fill_run(image, depth_buffer, screen, colours, area, box, drawn[start:stop], canvas)
        start = stop


def _fill_run(image: np.ndarray, depth_buffer: np.ndarray, screen: np.ndarray, colours: np.ndarray,
              area: np.ndarray, box: tuple[np.ndarray, ...], run: np.ndarray, canvas: int) -> None:
    """The triangles `run` (indices, in drawing order) expanded into one array of pixel samples; each
    pixel keeps its nearest sample, as `_splat` picks it, and on an exact depth tie the earliest
    triangle, as drawing them one by one did."""
    x0, x1, y0, y1 = (part[run] for part in box)
    widths = x1 - x0 + 1
    counts = widths * (y1 - y0 + 1)
    # Each sample's triangle (its place in `run`) and its place in that triangle's pixel box.
    owner = np.repeat(np.arange(len(run)), counts)
    offset = np.arange(int(counts.sum())) - np.repeat(np.cumsum(counts) - counts, counts)
    px = x0[owner] + offset % widths[owner]
    py = y0[owner] + offset // widths[owner]
    gx, gy = px + 0.5, py + 0.5
    corners, determinant = screen[run][owner], area[run][owner]
    a, b, c = corners[:, 0], corners[:, 1], corners[:, 2]
    w0 = ((b[:, 0] - gx) * (c[:, 1] - gy) - (c[:, 0] - gx) * (b[:, 1] - gy)) / determinant
    w1 = ((c[:, 0] - gx) * (a[:, 1] - gy) - (a[:, 0] - gx) * (c[:, 1] - gy)) / determinant
    w2 = 1.0 - w0 - w1
    inside = np.flatnonzero((w0 >= -1e-9) & (w1 >= -1e-9) & (w2 >= -1e-9))
    depth = w0[inside] * a[inside, 2] + w1[inside] * b[inside, 2] + w2[inside] * c[inside, 2]
    # Reversed first, so that the stable sort leaves the earliest triangle last among equal depths.
    keys = (py[inside] * canvas + px[inside])[::-1]
    depth, owner = depth[::-1], owner[inside][::-1]
    order = np.lexsort((depth, keys))
    sorted_keys = keys[order]
    last = np.ones(len(order), dtype=bool)
    last[:-1] = sorted_keys[1:] != sorted_keys[:-1]
    chosen = order[last]
    cy, cx = np.divmod(keys[chosen], canvas)
    nearer = depth[chosen] > depth_buffer[cy, cx]
    depth_buffer[cy[nearer], cx[nearer]] = depth[chosen][nearer]
    image[cy[nearer], cx[nearer]] = colours[run[owner[chosen][nearer]]]


def _fill_one(image: np.ndarray, depth_buffer: np.ndarray, corners: np.ndarray, colour: np.ndarray,
              canvas: int) -> None:
    """One triangle with a large pixel box, filled over that box (the loop's own body)."""
    a, b, c = corners
    x0 = max(int(math.floor(min(a[0], b[0], c[0]))), 0)
    x1 = min(int(math.ceil(max(a[0], b[0], c[0]))), canvas - 1)
    y0 = max(int(math.floor(min(a[1], b[1], c[1]))), 0)
    y1 = min(int(math.ceil(max(a[1], b[1], c[1]))), canvas - 1)
    area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
    w0 = ((b[0] - gx) * (c[1] - gy) - (c[0] - gx) * (b[1] - gy)) / area
    w1 = ((c[0] - gx) * (a[1] - gy) - (a[0] - gx) * (c[1] - gy)) / area
    w2 = 1.0 - w0 - w1
    inside = (w0 >= -1e-9) & (w1 >= -1e-9) & (w2 >= -1e-9)
    depth = w0 * a[2] + w1 * b[2] + w2 * c[2]
    window = depth_buffer[y0:y1 + 1, x0:x1 + 1]
    nearer = inside & (depth > window)
    window[nearer] = depth[nearer]
    image[y0:y1 + 1, x0:x1 + 1][nearer] = colour


def _downsample(image: np.ndarray, factor: int) -> np.ndarray:
    """The supersampled RGBA canvas averaged down. The alpha is the covered share of each block;
    the colour is the mean of the painted samples only (premultiplied average), so an edge pixel
    keeps the part's colour and does not darken towards the transparent black behind it."""
    size = image.shape[0] // factor
    blocks = image.reshape(size, factor, size, factor, 4).astype(np.float64)
    mean = blocks.mean(axis=(1, 3))  # (size, size, 4); unpainted samples are (0, 0, 0, 0)
    alpha = mean[:, :, 3]
    coverage = np.where(alpha > 0, alpha / OPAQUE, 1.0)
    out = np.empty((size, size, 4), dtype=np.float64)
    out[:, :, :3] = mean[:, :, :3] / coverage[:, :, None]
    out[:, :, 3] = alpha
    return np.rint(np.clip(out, 0, 255)).astype(np.uint8)


def encode_png(image: np.ndarray) -> bytes:
    """An RGBA (or RGB) uint8 image as PNG bytes, straight (non-premultiplied) alpha, written with
    the standard library: 8-bit truecolour, filter 0 on every row, one IDAT. The PDF renderer (3.8's
    encoder) keeps its pixmap samples premultiplied and un-premultiplies on write with rounding
    (a pure red at alpha 128 comes back as 252), so the soft edges of a transparent picture would
    drift; zlib stores the samples exactly (3.8c)."""
    height, width, channels = image.shape
    colour_type = 6 if channels == 4 else 2
    rows = np.ascontiguousarray(image, dtype=np.uint8).reshape(height, width * channels)
    filtered = np.concatenate([np.zeros((height, 1), dtype=np.uint8), rows], axis=1).tobytes()

    def chunk(kind: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(kind + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", width, height, 8, colour_type, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(filtered, 6))
            + chunk(b"IEND", b""))


def render_thumbnail(display: bytes, size: int = SIZE,
                     timeout_seconds: float | None = DEFAULT_TIMEOUT_SECONDS) -> bytes:
    """`thumbnail.png` for a display file's bytes (uncompressed); ThumbnailTimeout past the deadline."""
    return encode_png(render_thumbnail_image(read_display_meshes(display), size=size, timeout_seconds=timeout_seconds))


def render_thumbnail_file(display_path: str, png_path: str, timeout_seconds: float | None) -> int:
    """Child entry (`run_in_occ_subprocess`, kind `cad_thumbnail`; plan S2.2): the thumbnail of the display file at
    `display_path`, written to `png_path`; its size. The deadline passing is a `cad_bundle_timeout` ProcessingError, so
    the parent tells a timeout from a failure. The child imports this module, numpy and the supervisor only."""
    from pathlib import Path

    from app.core.constants import ErrorCode
    from app.core.errors import ProcessingError

    try:
        png = render_thumbnail(Path(display_path).read_bytes(), timeout_seconds=timeout_seconds)
    except ThumbnailTimeout as error:
        raise ProcessingError(ErrorCode.CAD_BUNDLE_TIMEOUT, str(error)) from None
    Path(png_path).write_bytes(png)
    return len(png)
