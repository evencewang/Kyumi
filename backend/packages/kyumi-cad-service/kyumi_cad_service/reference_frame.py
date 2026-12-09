"""Stateless right-handed frame built from retained original references."""

import math

from .points import resolve_refs
from .references import descriptor
from .resolver import reject


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]]


def unit(vector):
    if len(vector) != 3 or not all(math.isfinite(value) for value in vector):
        reject("Reference direction is nonfinite", "invalid")
    length = math.sqrt(dot(vector, vector))
    if not math.isfinite(length) or length <= 1e-10:
        reject("Reference direction is degenerate", "invalid")
    return [value / length for value in vector]


def frame_for_request(root, request, *, shapes=None, deviation_path=None):
    """The frame of `frameRefs`; a point origin's on-face window takes the request's deviation sidecar
    (`deviation_path`, points.resolve_refs)."""
    refs = request.get("frameRefs")
    if not isinstance(refs, dict) or set(refs) != {"origin", "normal", "xDirection"}:
        reject("Select origin vertex, normal face, and X direction edge", "invalid")
    ordered = [refs[name] for name in ("origin", "normal", "xDirection")]
    # The origin may be a point reference (any snap); normal and X stay original refs.
    _, selected, resolutions = resolve_refs(root, {**request, "entities": ordered}, minimum=3, maximum=3, shapes=shapes,
                                            deviation_path=deviation_path)
    if [kind for kind, _ in selected] not in (["vertex", "face", "edge"], ["point", "face", "edge"]):
        reject("Frame needs a vertex, planar face, and straight edge")
    rows = [None if resolution is not None else descriptor(ref, kind, shape)
            for ref, (kind, shape), resolution in zip(ordered, selected, resolutions)]
    if rows[1].get("geometryType") != "plane" or rows[2].get("geometryType") != "line":
        reject("Frame needs an original planar face and straight edge")
    if rows[1]["normal"].get("available") is not True or rows[2]["axis"].get("available") is not True:
        reject("Frame directions are unavailable", "unavailable")
    origin = (resolutions[0]["pointMm"] if resolutions[0] is not None
              else rows[0]["points"]["vertex"]["value"])
    z_axis = unit(rows[1]["normal"]["direction"])
    raw_x = unit(rows[2]["axis"]["direction"])
    projection = dot(raw_x, z_axis)
    x_projected = [x - projection * z for x, z in zip(raw_x, z_axis)]
    if math.sqrt(dot(x_projected, x_projected)) <= 1e-10:
        reject("X direction is parallel to frame normal", "invalid")
    x_axis = unit(x_projected)
    y_axis = unit(cross(z_axis, x_axis))
    x_axis = unit(cross(y_axis, z_axis))
    if not all(math.isfinite(value) for value in origin + x_axis + y_axis + z_axis):
        reject("Frame coordinates are nonfinite", "invalid")
    frame = {"originMm": origin, "xAxis": x_axis, "yAxis": y_axis, "zAxis": z_axis,
             "frameRefs": refs, "method": "original-planar-frame"}
    if resolutions[0] is not None:
        frame["originResolution"] = resolutions[0]
    return frame


def local_point(point, frame):
    if len(point) != 3 or not all(math.isfinite(value) for value in point):
        reject("Original witness is nonfinite", "unavailable")
    offset = [value - origin for value, origin in zip(point, frame["originMm"])]
    result = [dot(offset, frame[axis]) for axis in ("xAxis", "yAxis", "zAxis")]
    if not all(math.isfinite(value) for value in result):
        reject("Local witness is nonfinite", "unavailable")
    return result
