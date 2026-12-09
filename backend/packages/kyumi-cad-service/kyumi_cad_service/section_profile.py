"""Section profiles: the exact cut surface ("cap") of a closed solid on one cut plane (card G5).

A cap is the part's section on one enabled plane, trimmed by explicit half-spaces. The client sends every
trimming half-space itself, so this module never interprets a cut mode (independent or overlap).

Conventions, all in assembled-world millimetres:
- A half-space {normal, offsetMm} is the set of points p with dot(normal, p) <= offsetMm.
- A cut plane is given as the half-space it keeps: the plane is dot(normal, p) = offsetMm, material with
  dot(normal, p) <= offsetMm stays, and `normal` points out of the kept material, towards the removed side.
  An unflipped X plane at x = 5 is {normal:[1,0,0], offsetMm:5}; flipped it is {normal:[-1,0,0], offsetMm:-5}.
- A plane's `trims` are half-spaces its cap must lie inside (their intersection).

The cut signature is the canonical, rounded cut as compact JSON text. It is the whole cut, not a hash, so a
cap reference can be resolved later by any service instance: the service recomputes the section from it and
never stores a cut. Sections are always computed from the canonical (rounded) values.

Pure functions, no HTTP. This module sits outside the bundle identity hash (geometry.implementation_hash), so
adding it leaves every bundle id unchanged.
"""

import hashlib
import json
import math
import os
import tempfile
import time
from pathlib import Path

from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
from OCC.Core.BRepBndLib import brepbndlib
from OCC.Core.Bnd import Bnd_Box
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.BRepTools import breptools
from OCC.Core.GeomAbs import GeomAbs_Circle, GeomAbs_Line
from OCC.Core.GProp import GProp_GProps
from OCC.Core.BRepClass import BRepClass_FaceClassifier
from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_SOLID, TopAbs_VERTEX, TopAbs_WIRE
from OCC.Core.TopExp import topexp
from OCC.Core.TopoDS import topods
from OCC.Core.gp import gp_Ax3, gp_Dir, gp_Pln, gp_Pnt, gp_Pnt2d

from .geometry import edge_polyline, entities
from .kernel import kernel_identity
from .references import circle_axis, trimmed_midpoint
from .resolver import reject

SIGNATURE_VERSION = 1
SOURCES = ("planes", "face")
MAX_PLANES = 3
MAX_TRIMS = 3
NORMAL_DIGITS = 12   # unit normal components
OFFSET_DIGITS = 9    # offsets in mm (1 pm)
DEGENERATE_NORMAL = 1e-9
# The lab's display tolerance: polylines are sampled at the bundle's linear deflection, which the converter caps
# at this value; bundles without a recorded deflection use it directly.
DISPLAY_DEFLECTION_MM = 0.05
SORT_DIGITS = 6      # deterministic ordering keys, 1 nm
MIN_FACE_AREA_MM2 = 1e-9
# Where the bounding box of a part is compared with a plane or trim: fingerprints already pad by the vertex
# tolerance; this adds a small margin so a plane on a boundary face is still sectioned (and answers cleanly).
BOUNDS_MARGIN_MM = 1e-6

NO_CAP_REASONS = {
    "not-cap-eligible": "The part is not a validated closed solid, so it has no cut surface.",
    "plane-misses-part": "The cut plane does not meet the part.",
    "trimmed-away": "The other cut planes remove this part's cut surface.",
    "no-material-on-plane": "The cut plane touches the part but cuts no material.",
}


# --- the cut and its signature ----------------------------------------------------------------------------

def _finite(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _clean(value, digits):
    rounded = round(float(value), digits)
    return rounded + 0.0  # no negative zero in the text


def _canonical_normal(vector):
    """Normalise, then round to 12 decimals, repeatedly. Rounding a unit vector can leave it a digit off unit, so the
    map may settle on a fixed point or on a short cycle of neighbours; the canonical normal is the smallest member of
    that cycle. A canonical normal read back walks the same cycle, so the signature prints the same text."""
    def step(v):
        size = math.sqrt(sum(n * n for n in v))
        return tuple(_clean(n / size, NORMAL_DIGITS) for n in v)
    seen = []
    current = step(vector)
    while current not in seen and len(seen) < 32:
        seen.append(current)
        current = step(current)
    cycle = seen[seen.index(current):] if current in seen else seen
    return list(min(cycle))


def _half_space(item, what):
    if not isinstance(item, dict) or set(item) - {"normal", "offsetMm", "trims"} or not {"normal", "offsetMm"} <= set(item):
        reject(f"Each {what} needs a normal and offsetMm", "invalid")
    normal, offset = item["normal"], item["offsetMm"]
    if not isinstance(normal, list) or len(normal) != 3 or not all(_finite(n) for n in normal) or not _finite(offset):
        reject(f"A {what} normal must be three finite numbers and offsetMm a finite number", "invalid")
    length = math.sqrt(sum(float(n) * float(n) for n in normal))
    if not math.isfinite(length) or length < DEGENERATE_NORMAL:
        reject(f"A {what} normal is degenerate", "invalid")
    unit = _canonical_normal([float(n) for n in normal])
    # The offset is rescaled only by a real length change: a canonical normal is unit to 1e-12, and rescaling its
    # offset would move large offsets across the 1e-9 mm rounding step.
    scale = 1.0 if abs(length - 1.0) <= 1e-10 else length
    offset_value = float(offset) / scale
    if not math.isfinite(offset_value) or abs(offset_value) > 1e12:
        reject(f"A {what} offset is out of range", "invalid")
    return {"normal": unit, "offsetMm": _clean(offset_value, OFFSET_DIGITS)}


def _key(half_space):
    return json.dumps(half_space, sort_keys=True, separators=(",", ":"))


def canonical_cut(cut):
    """The canonical, rounded cut: {version, source, planes:[{normal, offsetMm, trims:[...]}]}.

    Planes and trims are sorted and duplicate trims dropped, so two requests for the same cut are equal.
    A From face cut has exactly one plane and no trims.
    """
    if not isinstance(cut, dict) or not {"source", "planes"} <= set(cut) or set(cut) - {"source", "planes", "version"}:
        reject("A cut needs source and planes", "invalid")
    if "version" in cut and cut["version"] != SIGNATURE_VERSION:
        reject("Unsupported cut version", "invalid")
    source, planes = cut["source"], cut["planes"]
    if source not in SOURCES:
        reject("Cut source must be planes or face", "invalid")
    if not isinstance(planes, list) or not 1 <= len(planes) <= MAX_PLANES:
        reject(f"A cut needs 1 to {MAX_PLANES} planes", "invalid")
    if source == "face" and len(planes) != 1:
        reject("A From face cut has exactly one plane", "invalid")
    result = []
    for plane in planes:
        canonical = _half_space(plane, "cut plane")
        trims = plane.get("trims", [])
        if not isinstance(trims, list) or len(trims) > MAX_TRIMS:
            reject(f"A cut plane takes 0 to {MAX_TRIMS} trims", "invalid")
        if source == "face" and trims:
            reject("A From face cut has no trims", "invalid")
        cleaned = {}
        for trim in trims:
            if isinstance(trim, dict) and "trims" in trim:
                reject("A trim is a half-space {normal, offsetMm}", "invalid")
            half = _half_space(trim, "trim")
            cleaned[_key(half)] = half
        canonical["trims"] = [cleaned[key] for key in sorted(cleaned)]
        result.append(canonical)
    keys = [_key(plane) for plane in result]
    if len({_key({"normal": plane["normal"], "offsetMm": plane["offsetMm"]}) for plane in result}) != len(result):
        reject("A cut lists the same plane twice", "invalid")
    result = [plane for _, plane in sorted(zip(keys, result), key=lambda item: item[0])]
    return {"version": SIGNATURE_VERSION, "source": source, "planes": result}


def signature_text(canonical):
    return json.dumps(canonical, sort_keys=True, separators=(",", ":"), allow_nan=False)


def cut_signature(cut):
    """The canonical, rounded cut as compact JSON text. Pins and kept results store this value."""
    return signature_text(canonical_cut(cut))


def cut_from_signature(signature):
    """The canonical cut a signature names, or MeasurementError `stale` when it cannot be reproduced.

    A signature must parse, be canonical already, and print back to exactly the same text.
    """
    try:
        if not isinstance(signature, str) or len(signature) > 8192:
            raise ValueError
        cut = json.loads(signature)
        canonical = canonical_cut(cut)
        if signature_text(canonical) != signature:
            raise ValueError
    except Exception:  # noqa: BLE001 - any failure means this signature cannot be reproduced
        reject("The cut this reference was made on cannot be reproduced; cut again and pick again", "stale")
    return canonical


# --- bounds pre-check (no kernel call) --------------------------------------------------------------------

def manifest_bounds(part):
    """The part's box from the retained topology fingerprints (already padded by vertex tolerance), or None."""
    boxes = [item.get("bounds") for kind in ("face", "edge", "vertex") for item in part.get("topology", {}).get(kind, [])
             if isinstance(item, dict)]
    boxes = [box for box in boxes if isinstance(box, list) and len(box) == 6 and all(_finite(n) for n in box)]
    if not boxes:
        return None
    return [min(box[i] for box in boxes) for i in range(3)] + [max(box[i + 3] for box in boxes) for i in range(3)]


def _box_range(box, normal):
    """(min, max) of dot(normal, p) over the box corners."""
    low = high = 0.0
    for axis in range(3):
        a, b = normal[axis] * box[axis], normal[axis] * box[axis + 3]
        low += min(a, b)
        high += max(a, b)
    return low, high


def precheck(box, plane):
    """A reason when the box alone proves there is no cap, else None."""
    if box is None:
        return None
    low, high = _box_range(box, plane["normal"])
    if plane["offsetMm"] < low - BOUNDS_MARGIN_MM or plane["offsetMm"] > high + BOUNDS_MARGIN_MM:
        return "plane-misses-part"
    for trim in plane["trims"]:
        low, _ = _box_range(box, trim["normal"])
        if low > trim["offsetMm"] + BOUNDS_MARGIN_MM:
            return "trimmed-away"
    return None


# --- the section ------------------------------------------------------------------------------------------

def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def _unit(vector):
    length = math.sqrt(_dot(vector, vector))
    return [value / length for value in vector]


def plane_frame(normal):
    """A deterministic in-plane X and Y (right-handed with the normal)."""
    axis = min(range(3), key=lambda i: (abs(normal[i]), i))
    seed = [0.0, 0.0, 0.0]
    seed[axis] = 1.0
    along = _dot(seed, normal)
    x_axis = _unit([s - along * n for s, n in zip(seed, normal)])
    return x_axis, _cross(normal, x_axis)


def clip_polygon(polygon, a, b, c):
    """Sutherland-Hodgman: keep the part of a convex (u, v) polygon with a*u + b*v <= c."""
    kept = []
    count = len(polygon)
    for index in range(count):
        current, following = polygon[index], polygon[(index + 1) % count]
        f_current = a * current[0] + b * current[1] - c
        f_following = a * following[0] + b * following[1] - c
        if f_current <= 0:
            kept.append(current)
        if (f_current < 0 < f_following) or (f_following < 0 < f_current):
            t = f_current / (f_current - f_following)
            kept.append((current[0] + t * (following[0] - current[0]), current[1] + t * (following[1] - current[1])))
    cleaned = []
    for point in kept:
        if not cleaned or math.dist(point, cleaned[-1]) > 1e-9:
            cleaned.append(point)
    if len(cleaned) > 1 and math.dist(cleaned[0], cleaned[-1]) <= 1e-9:
        cleaned.pop()
    return cleaned


def _polygon_area(polygon):
    return 0.5 * sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(polygon, polygon[1:] + polygon[:1]))


def cutting_face(plane, box):
    """A convex planar face on the cut plane covering the part's box, already clipped by the trims.

    Returns (face or None, reason when None). Its orientation normal is the cut plane's normal.
    """
    normal, offset = plane["normal"], plane["offsetMm"]
    centre = [(box[i] + box[i + 3]) / 2 for i in range(3)]
    radius = 1.5 * math.dist(box[:3], box[3:]) / 2 + 1.0
    distance = _dot(normal, centre) - offset
    origin = [c - distance * n for c, n in zip(centre, normal)]
    x_axis, y_axis = plane_frame(normal)
    polygon = [(-radius, -radius), (radius, -radius), (radius, radius), (-radius, radius)]
    for trim in plane["trims"]:
        a, b = _dot(trim["normal"], x_axis), _dot(trim["normal"], y_axis)
        c = trim["offsetMm"] - _dot(trim["normal"], origin)
        if math.hypot(a, b) < 1e-12:
            # The trim is parallel to the cut plane: all of it or none of it.
            if c < -BOUNDS_MARGIN_MM:
                return None, "trimmed-away"
            continue
        polygon = clip_polygon(polygon, a, b, c)
        if len(polygon) < 3:
            return None, "trimmed-away"
    if _polygon_area(polygon) <= 1e-12:
        return None, "trimmed-away"
    maker = BRepBuilderAPI_MakePolygon()
    for u, v in polygon:
        maker.Add(gp_Pnt(*[o + u * x + v * y for o, x, y in zip(origin, x_axis, y_axis)]))
    maker.Close()
    if not maker.IsDone():
        raise RuntimeError("The cutting polygon could not be built")
    placement = gp_Ax3(gp_Pnt(*origin), gp_Dir(*normal), gp_Dir(*x_axis))
    face = BRepBuilderAPI_MakeFace(gp_Pln(placement), maker.Wire(), True)
    if not face.IsDone():
        raise RuntimeError("The cutting face could not be built")
    return face.Face(), None


def section_faces(shape, plane, box):
    """The planar faces of `shape` on one canonical plane inside its trims: (faces, reason when empty)."""
    tool, reason = cutting_face(plane, box)
    if tool is None:
        return [], reason, False
    common = BRepAlgoAPI_Common()
    arguments = _shape_list(tool)
    tools = _shape_list(shape)
    common.SetArguments(arguments)
    common.SetTools(tools)
    common.SetNonDestructive(True)  # never touch the retained part's tolerances
    common.SetRunParallel(False)    # one deterministic answer
    common.Build()
    if not common.IsDone() or common.HasErrors():
        raise RuntimeError("The section could not be computed")
    warned = bool(common.HasWarnings())
    solids = [topods.Solid(solid) for solid in entities(shape, TopAbs_SOLID)]
    tolerance = part_tolerance(shape)
    faces = []
    for face in entities(common.Shape(), TopAbs_FACE):
        props = GProp_GProps()
        brepgprop.SurfaceProperties(face, props)
        if not (math.isfinite(props.Mass()) and props.Mass() > MIN_FACE_AREA_MM2):
            continue
        # A cap exists only where material is actually cut: the solid must be inside on both sides of the face. A
        # plane lying on a part face (a cube cut at its top, a From face cut at offset 0, a flush mating face) gives
        # a Common face with material on one side only, and that is not a cut surface.
        if cuts_material(topods.Face(face), plane["normal"], solids, tolerance):
            faces.append(topods.Face(face))
    return faces, (None if faces else "no-material-on-plane"), warned


def part_tolerance(shape):
    """The part's largest B-rep tolerance (vertices, edges, faces), at least 1e-7 mm."""
    worst = 1e-7
    for kind, cast in ((TopAbs_VERTEX, topods.Vertex), (TopAbs_EDGE, topods.Edge), (TopAbs_FACE, topods.Face)):
        for item in entities(shape, kind):
            value = BRep_Tool.Tolerance(cast(item))
            if math.isfinite(value):
                worst = max(worst, value)
    return worst


def interior_point(face):
    """A point strictly inside a face (not on its boundary), or None."""
    umin, umax, vmin, vmax = breptools.UVBounds(face)
    surface = BRep_Tool.Surface(face)
    tolerance = BRep_Tool.Tolerance(face)
    for level in range(1, 7):
        steps = 2 ** level
        for i in range(steps):
            for j in range(steps):
                u = umin + (i + 0.5) / steps * (umax - umin)
                v = vmin + (j + 0.5) / steps * (vmax - vmin)
                if BRepClass_FaceClassifier(face, gp_Pnt2d(u, v), tolerance).State() == TopAbs_IN:
                    return surface.Value(u, v)
    return None


def cuts_material(face, normal, solids, tolerance):
    """The solid is IN on both sides of an interior point of the face, at +-10x the part tolerance."""
    point = interior_point(face)
    if point is None or not solids:
        return False
    step = 10 * tolerance
    for sign in (1, -1):
        probe = gp_Pnt(point.X() + sign * step * normal[0], point.Y() + sign * step * normal[1],
                       point.Z() + sign * step * normal[2])
        if not any(BRepClass3d_SolidClassifier(solid, probe, tolerance).State() == TopAbs_IN for solid in solids):
            return False
    return True


def _shape_list(shape):
    from OCC.Core.TopTools import TopTools_ListOfShape

    items = TopTools_ListOfShape()
    items.Append(shape)
    return items


# --- description ------------------------------------------------------------------------------------------

def _xyz(point):
    values = [point.X(), point.Y(), point.Z()]
    if not all(math.isfinite(n) for n in values):
        raise ValueError("A section point is nonfinite")
    return values


def _rounded(values):
    return tuple(round(n, SORT_DIGITS) + 0.0 for n in values)


def describe_edge(edge, deflection):
    curve = BRepAdaptor_Curve(edge)
    _, middle, length = trimmed_midpoint(curve)
    start, end = topexp.FirstVertex(edge, True), topexp.LastVertex(edge, True)
    if start.IsNull() or end.IsNull():
        raise ValueError("A section edge has no end vertices")
    row = {"geometryType": "curve", "lengthMm": length, "closed": bool(start.IsSame(end)),
           "startMm": _xyz(BRep_Tool.Pnt(topods.Vertex(start))), "endMm": _xyz(BRep_Tool.Pnt(topods.Vertex(end))),
           "midpointMm": _xyz(middle)}
    if curve.GetType() == GeomAbs_Line:
        row["geometryType"] = "line"
    elif curve.GetType() == GeomAbs_Circle:
        centre, _, radius = circle_axis(edge, curve)
        row.update(geometryType="circle", centreMm=_xyz(centre), radiusMm=radius)
    if not math.isfinite(length):
        raise ValueError("A section edge is nonfinite")
    if deflection is None:  # resolving a cap reference: no drawing data needed
        return row
    _, _, polyline = edge_polyline(edge, deflection)
    row["polylineMm"] = polyline
    if not all(math.isfinite(n) for point in polyline for n in point):
        raise ValueError("A section edge is nonfinite")
    return row


def _loop(wire, deflection):
    edges = [topods.Edge(item) for item in entities(wire, TopAbs_EDGE)]
    rows = [(describe_edge(edge, deflection), edge) for edge in edges]
    rows.sort(key=lambda item: (_rounded(item[0]["midpointMm"]), round(item[0]["lengthMm"], SORT_DIGITS)))
    length = sum(row["lengthMm"] for row, _ in rows)
    centre = [sum(row["midpointMm"][i] for row, _ in rows) / max(1, len(rows)) for i in range(3)]
    return {"rows": rows, "key": (_rounded(centre), round(length, SORT_DIGITS))}


def section_part(shape, canonical, box, deflection):
    """Every cap face of one part on every plane of a canonical cut, in deterministic order.

    Returns (faces JSON, shapes, reason, warned): shapes = {"face": [...], "edge": [...], "vertex": [...]} lists the
    TopoDS entities in index order; faces JSON is [] with a reason string when there is no cap; warned is true when
    the Boolean reported warnings (such answers are never cached). With deflection None, edges carry no polylines.
    """
    found, reasons, warned = [], [], False
    if box is None:  # no usable fingerprint bounds in the manifest: measure the shape itself
        bounds = Bnd_Box()
        brepbndlib.Add(shape, bounds)
        if bounds.IsVoid():
            return [], {"face": [], "edge": [], "vertex": []}, "plane-misses-part", False
        box = list(bounds.Get())
    for plane_index, plane in enumerate(canonical["planes"]):
        reason = precheck(box, plane)
        if reason:
            reasons.append(reason)
            continue
        faces, reason, plane_warned = section_faces(shape, plane, box)
        warned = warned or plane_warned
        if reason:
            reasons.append(reason)
        for face in faces:
            props = GProp_GProps()
            brepgprop.SurfaceProperties(face, props)
            centroid = _xyz(props.CentreOfMass())
            found.append({"face": face, "planeIndex": plane_index, "plane": plane,
                          "areaMm2": props.Mass(), "centroidMm": centroid})
    found.sort(key=lambda item: (item["planeIndex"], _rounded(item["centroidMm"]), round(item["areaMm2"], SORT_DIGITS)))
    shapes = {"face": [], "edge": [], "vertex": []}
    rows = []
    for item in found:
        face = item["face"]
        outer = breptools.OuterWire(face)
        wires = [topods.Wire(wire) for wire in entities(face, TopAbs_WIRE)]
        loops = [(True, _loop(outer, deflection))] if not outer.IsNull() else []
        holes = [_loop(wire, deflection) for wire in wires if outer.IsNull() or not wire.IsSame(outer)]
        loops += [(False, loop) for loop in sorted(holes, key=lambda loop: loop["key"])]
        loop_rows = []
        for outer_flag, loop in loops:
            edge_rows = []
            for row, edge in loop["rows"]:
                edge_rows.append({"index": len(shapes["edge"]), **row})
                shapes["edge"].append(edge)
            loop_rows.append({"outer": outer_flag, "edges": edge_rows})
        vertices = sorted(((_xyz(BRep_Tool.Pnt(topods.Vertex(v))), topods.Vertex(v)) for v in entities(face, TopAbs_VERTEX)),
                          key=lambda pair: _rounded(pair[0]))
        vertex_rows = []
        for point, vertex in vertices:
            vertex_rows.append({"index": len(shapes["vertex"]), "pointMm": point})
            shapes["vertex"].append(vertex)
        if not math.isfinite(item["areaMm2"]):
            raise ValueError("A section area is nonfinite")
        rows.append({"index": len(shapes["face"]), "planeIndex": item["planeIndex"], "areaMm2": item["areaMm2"],
                     "centroidMm": item["centroidMm"], "normal": list(item["plane"]["normal"]),
                     "loops": loop_rows, "vertices": vertex_rows})
        shapes["face"].append(face)
    if rows:
        return rows, shapes, None, warned
    # The most telling reason: material was reached but trimmed or empty before "misses".
    for reason in ("no-material-on-plane", "trimmed-away", "plane-misses-part"):
        if reason in reasons:
            return [], shapes, reason, warned
    return [], shapes, "plane-misses-part", warned


# --- the cache --------------------------------------------------------------------------------------------

def calculation_version(kernel=None):
    """Section-cache key part: this algorithm's sources and the exact kernel packages and builds."""
    here = Path(__file__)
    return hashlib.sha256(
        here.read_bytes()
        + here.with_name("geometry.py").read_bytes()
        + here.with_name("references.py").read_bytes()
        + here.with_name("resolver.py").read_bytes()
        + (kernel_identity() if kernel is None else kernel).encode()
    ).hexdigest()[:20]


CACHE_MAX_ENTRIES = 4096          # across all bundles
CACHE_MAX_BYTES = 256 * 1024 * 1024
INDEX_NAME = "parts-index.json"  # per bundle, derived from the manifest; not a cached result
INDEX_VERSION = 1
PENDING_MAX_AGE_S = 600
_calculation = None


def current_calculation_version():
    global _calculation
    if _calculation is None:
        _calculation = calculation_version()
    return _calculation


def cache_directory(root, cache_root=None):
    """The section cache folder, under `cache_root` (L35) or, without one, beside the bundles as the lab keeps it."""
    return (Path(root).parent if cache_root is None else Path(cache_root)) / "section-cache"


def cache_entry(root, bundle_id, part_id, part_sha256, signature, deflection, cache_root=None):
    key = {"generation": bundle_id, "operation": "section_profile_v1", "partId": part_id, "partSha256": part_sha256,
           "cutSignature": signature, "deflectionMm": deflection, "calculationVersion": current_calculation_version()}
    digest = hashlib.sha256(json.dumps(key, sort_keys=True, allow_nan=False).encode()).hexdigest()
    return cache_directory(root, cache_root) / bundle_id / f"{digest}.json", digest


def _payload_digest(payload):
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def cache_read(path, digest, part_id):
    try:
        stored = json.loads(path.read_text())
        payload = stored["payload"]
        if stored["key"] == digest and stored["payloadDigest"] == _payload_digest(payload) and payload["partId"] == part_id:
            try:
                os.utime(path)  # recently used entries survive eviction longest
            except OSError:
                pass
            return payload
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def cache_write(path, digest, payload):
    """Atomic, like the property cache. Failures only cost a recomputation later."""
    temporary = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=path.parent, prefix=".pending-", delete=False) as output:
            temporary = Path(output.name)
            json.dump({"key": digest, "payloadDigest": _payload_digest(payload), "payload": payload}, output,
                      allow_nan=False, separators=(",", ":"))
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    except (OSError, ValueError, TypeError):
        pass
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()


def cache_evict(root, max_entries=CACHE_MAX_ENTRIES, max_bytes=CACHE_MAX_BYTES, cache_root=None):
    """Keep the section cache bounded: drop the least recently used entries beyond either limit."""
    try:
        files = []
        now = time.time()
        for leftover in cache_directory(root, cache_root).glob("*/.pending-*"):
            try:  # a write interrupted before its rename; a live one is seconds old
                if now - leftover.stat().st_mtime > PENDING_MAX_AGE_S:
                    leftover.unlink()
            except OSError:
                pass
        for path in cache_directory(root, cache_root).glob("*/*.json"):
            if path.name == INDEX_NAME:
                continue
            try:
                stat = path.stat()
            except OSError:
                continue
            files.append((stat.st_mtime, stat.st_size, path))
    except OSError:
        return 0
    files.sort(key=lambda item: item[0])
    total = sum(size for _, size, _ in files)
    removed = 0
    while files and (len(files) > max_entries or total > max_bytes):
        _, size, path = files.pop(0)
        try:
            path.unlink()
            removed += 1
            total -= size
        except OSError:
            pass
    return removed


# --- cap references ---------------------------------------------------------------------------------------

def polyline_deflection(deflection):
    """The polyline tolerance: the bundle's display deflection, or the lab's 0.05 mm when unrecorded."""
    return deflection if deflection is not None and 0 < deflection <= DISPLAY_DEFLECTION_MM else DISPLAY_DEFLECTION_MM


ANCHOR_KEYS = {"cap-face": "centroidMm", "cap-edge": "midpointMm", "cap-vertex": "pointMm"}
ANCHOR_TOLERANCE_MM = 1e-6


def _anchors(rows):
    """{geometry kind: {index: anchor}} from section_part rows: face centroid, edge midpoint, vertex point."""
    anchors = {"face": {}, "edge": {}, "vertex": {}}
    for face in rows:
        anchors["face"][face["index"]] = face["centroidMm"]
        for loop in face["loops"]:
            for edge in loop["edges"]:
                anchors["edge"][edge["index"]] = edge["midpointMm"]
        for vertex in face["vertices"]:
            anchors["vertex"][vertex["index"]] = vertex["pointMm"]
    return anchors


def cap_entity(shape, part, kind, index, signature, anchor, memo=None, memo_key=None):
    """(geometry kind, TopoDS entity) for one cap reference, recomputed from its cut signature.

    `anchor` is the entity's anchor exactly as section_profile_v1 returned it (a face's centroidMm, an edge's
    midpointMm, a vertex's pointMm). Indices are not covered by any bundle identity, so the anchor is what proves the
    recomputed index still names the same entity. `stale` when the signature cannot be reproduced, the part has no
    cap on that cut, the index is not on it, or the anchor moved by more than 1e-6 mm; `unavailable` when the kernel
    cannot compute the section.
    """
    canonical = cut_from_signature(signature)
    if part.get("capEligible") is not True:
        reject("This part has no cut surface on that cut", "stale")
    key = (memo_key, signature)
    if memo is not None and key in memo:
        shapes, anchors = memo[key]
    else:
        try:
            rows, shapes, _, _ = section_part(shape, canonical, manifest_bounds(part), None)
        except (RuntimeError, ValueError, ArithmeticError):
            reject("The cut surface could not be computed (geometry kernel error)", "unavailable")
        anchors = _anchors(rows)
        if memo is not None:
            memo[key] = shapes, anchors
    geometry_kind = {"cap-face": "face", "cap-edge": "edge", "cap-vertex": "vertex"}[kind]
    items = shapes[geometry_kind]
    if index >= len(items):
        reject("The cut surface no longer has this entity; cut again and pick again", "stale")
    if math.dist(anchors[geometry_kind][index], anchor) > ANCHOR_TOLERANCE_MM:
        reject("The cut surface has changed since this pick; cut again and pick again", "stale")
    return geometry_kind, items[index]


# --- operation section_profile_v1 -------------------------------------------------------------------------

MAX_PARTS = 64


def _no_cap(part_id, reason):
    return {"partId": part_id, "available": False, "reason": reason}


def _box_reason(box, canonical):
    """A no-cap reason when the box rules out every plane, else None (the kernel must decide)."""
    reasons = [precheck(box, plane) for plane in canonical["planes"]]
    if box is None or not all(reasons):
        return None
    return "trimmed-away" if "trimmed-away" in reasons else "plane-misses-part"


def _file_matches(directory, part):
    """The retained file's bytes still hash to the manifest digest (the property-cache hit rule)."""
    try:
        path = directory / part["file"]
        if path.parent != directory:
            return False
        return hashlib.sha256(path.read_bytes()).hexdigest() == part["sha256"]
    except (OSError, KeyError, TypeError):
        return False


def _bundle_index(root, request, cache_root=None):
    """(bundle id, directory, part index, deflection, manifest or None) for a validated v1 request.

    Parsing a large manifest dominates a cached answer (about 50 ms for the Drone's 6.8 MB), so the few fields this
    operation needs (file, sha256, capEligible, box per part, and the display deflection) are kept beside the
    section cache, keyed by the SHA-256 of the manifest bytes. Identical bytes passed read_bundle() when the index
    was written, so an index hit is as valid as a fresh parse. Any other case parses and validates the manifest.
    """
    import re

    from .points import deflection_for_contract
    from .resolver import manifest_sha256, read_bundle

    bundle_id = request.get("bundleId")
    # The checks read_bundle() makes before it reads the manifest, with the same codes and messages.
    if not isinstance(bundle_id, str) or not re.fullmatch(r"[0-9a-f]{64}", bundle_id):
        reject("Invalid bundle identity", "invalid")
    if type(request.get("contractVersion")) is not int or request["contractVersion"] != 1:
        reject("Unsupported contract version", "invalid")
    if "generation" not in request:
        reject("Missing geometry generation", "invalid")
    if request["generation"] != bundle_id:
        reject("Geometry generation no longer matches", "stale")
    directory = Path(root) / bundle_id
    index_path = cache_directory(root, cache_root) / bundle_id / INDEX_NAME
    try:
        digest = manifest_sha256(directory)
        index = json.loads(index_path.read_text())
        parts, deflection = index["parts"], index["deflectionMm"]
        if (index["version"] == INDEX_VERSION and index["calculationVersion"] == current_calculation_version()
                and index["manifestSha256"] == digest and index["bundleId"] == bundle_id and isinstance(parts, dict)
                and type(deflection) is float and 0 < deflection <= DISPLAY_DEFLECTION_MM
                and all(isinstance(part, dict) and isinstance(part["file"], str) and isinstance(part["sha256"], str)
                        and type(part["capEligible"]) is bool and _valid_box(part["box"]) for part in parts.values())):
            return bundle_id, directory, parts, deflection, None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    bundle_id, directory, manifest = read_bundle(root, request, versioned=True)
    deflection = polyline_deflection(deflection_for_contract(manifest.get("contract")))
    parts = {part_id: {"file": part.get("file"), "sha256": part.get("sha256"), "capEligible": part.get("capEligible") is True,
                       "box": manifest_bounds(part)}
             for part_id, part in manifest["parts"].items() if isinstance(part, dict)}
    try:  # the bytes just validated; a failed write only costs a parse next time
        digest = manifest_sha256(directory)
        _atomic_json(index_path, {"version": INDEX_VERSION, "calculationVersion": current_calculation_version(),
                                  "manifestSha256": digest, "bundleId": bundle_id, "deflectionMm": deflection,
                                  "parts": parts})
    except (OSError, ValueError, TypeError):
        pass
    return bundle_id, directory, parts, deflection, manifest


def _valid_box(box):
    return box is None or (isinstance(box, list) and len(box) == 6 and all(_finite(n) for n in box))


def _atomic_json(path, value):
    temporary = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=path.parent, prefix=".pending-", delete=False) as output:
            temporary = Path(output.name)
            json.dump(value, output, allow_nan=False, separators=(",", ":"))
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()


def profile(root, request, *, cache_root=None, shapes=None):
    """The section_profile_v1 answer: every requested part's cap faces on the cut, or why it has none."""
    from .resolver import load_parts, read_bundle

    bundle_id, directory, index, deflection, manifest = _bundle_index(root, request, cache_root)
    ids = request.get("partIds")
    if not isinstance(ids, list) or not 1 <= len(ids) <= MAX_PARTS or not all(isinstance(i, str) and i for i in ids):
        reject(f"Select 1 to {MAX_PARTS} occurrence part IDs", "invalid")
    part_ids = sorted(set(ids))
    if any(part_id not in index for part_id in part_ids):
        reject("The part list contains an unknown part", "invalid")
    canonical = canonical_cut(request.get("cut"))
    signature = signature_text(canonical)
    answers, pending = {}, []
    for part_id in part_ids:
        part = index[part_id]
        if not part["capEligible"]:
            answers[part_id] = _no_cap(part_id, "not-cap-eligible")
            continue
        reason = _box_reason(part["box"], canonical)
        if reason:
            answers[part_id] = _no_cap(part_id, reason)  # decided without a kernel call
        else:
            pending.append((part_id, part))
    hits = 0
    to_compute = []
    for part_id, part in pending:
        path, digest = cache_entry(root, bundle_id, part_id, part["sha256"], signature, deflection, cache_root)
        cached = cache_read(path, digest, part_id)
        if cached is not None and _file_matches(directory, part):
            answers[part_id] = cached
            hits += 1
        else:
            to_compute.append((part_id, part["box"], path, digest))
    if to_compute:
        if manifest is None:  # only a computation needs the full records (integrity: digest and topology)
            _, _, manifest = read_bundle(root, request, versioned=True)
        loaded = load_parts(directory, manifest, [item[0] for item in to_compute], shapes)
        for part_id, box, path, digest in to_compute:
            try:
                faces, _, reason, warned = section_part(loaded[part_id], canonical, box, deflection)
            except (RuntimeError, ValueError, ArithmeticError):
                answers[part_id] = _no_cap(part_id, "section-failed")  # a kernel error: never cached
                continue
            answer = {"partId": part_id, "available": True, "faces": faces} if faces else _no_cap(part_id, reason)
            if not warned:  # an answer the Boolean warned about is served but never cached
                cache_write(path, digest, answer)
            answers[part_id] = answer
        cache_evict(root, cache_root=cache_root)
    rows = [answers[part_id] for part_id in part_ids]
    computed = len(to_compute)
    # "none": every part was decided from the manifest alone (no cap-eligible part meets the cut).
    status = "none" if not pending else "hit" if not computed else "computed" if not hits else "mixed"
    return {"ok": True, "contractVersion": 1, "bundleId": bundle_id, "generation": bundle_id,
            "operation": "section_profile_v1",
            "status": "partial" if any(row["available"] is False for row in rows) else "complete",
            "cutSignature": signature, "cut": canonical, "frame": "assembled-world",
            "polylineToleranceMm": deflection, "partIds": part_ids, "parts": rows,
            "cache": {"status": status, "calculationVersion": current_calculation_version()}}
