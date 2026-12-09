"""How far each non-analytic face's drawn mesh lies from the face, and the deviation sidecar
(restapi deliver-cad-deviation-sidecar, plan S3.3; design Decisions 1, 3 and 8).

The sampler (`face_deviation`, `part_deviation`) reads a tessellated face and leaves it as it was. On every face whose
GeomAbs surface type is not one of the five analytic types it takes every triangle's centroid and the midpoint of every
triangle link, boundary links included, and at each a bound never below the distance from that point to the bounded
face, without any global projection (face_deviation lists the rules): |P - S(u, v)| at the sample's own interpolated
(u, v) (OCCT's BRepLib::UpdateDeflection computes these in C++), a classified bound where (u, v) may lie off the face
(near a boundary link whose pcurve bows away from its chord, and at poles), and |M - C(t)| on the boundary links.
The face's value is the largest bound (algorithm ALGORITHM). The sidecar (`write_sidecar`) lists it per part and face,
rounded up to the next 0.0001 mm; `read_sidecar` is the query's reader, which ignores a sidecar that breaks any rule.

This module sits outside the bundle identity hash (geometry.implementation_hash) and never writes output: the sidecar
is written beside the bundle, never in it.
"""

import json
import logging
import math
import os
from collections import OrderedDict
from pathlib import Path

ALGORITHM = "kyumi-deviation-v1"
FILE_NAME = "deviation.json"
# Every reader's limits (the build's check, the query service's fetch, this reader and the engine): 1 MiB, 0 to 50 mm.
MAX_BYTES = 1024 * 1024
MAX_DEVIATION_MM = 50
# Values are rounded up to the next 1 / ROUNDING mm (0.0001 mm), so a ULP of surface evaluation never moves the file.
ROUNDING = 10_000
# GeomAbs surface types 0 to 4 (plane, cylinder, cone, sphere, torus) are analytic and never measured.
ANALYTIC_SURFACE_TYPES = frozenset(range(5))
# The face classifier's parametric tolerance (as the point resolver's, points.PARAMETRIC_TOLERANCE).
PARAMETRIC_TOLERANCE = 1e-9
SIDECAR_KEYS = ("bundleId", "generation", "algorithm", "faces")
ENTRY_KEYS = ("partId", "face", "deviationMm")
# Parsed sidecars, keyed by the file (path, size, modification time) and the bundle it was read for: a query child
# reads the same request's sidecar for each of its references. The path names the organisation and the generation in
# the query service's layout; nothing is kept by bundle id alone.
READ_CACHE_ENTRIES = 16

logger = logging.getLogger(__name__)
_read_cache = OrderedDict()


# --------------------------------------------------------------------------------------------------------------------
# The sampler
# --------------------------------------------------------------------------------------------------------------------


def _located(transform, points):
    """(n,3) points moved by a face location; unchanged for the identity (a definition read)."""
    from OCC.Core.gp import gp_Identity

    if transform.Form() == gp_Identity:
        return points
    import numpy as np

    part = transform.HVectorialPart()
    m = [[part.Value(row, col) for col in range(1, 4)] for row in range(1, 4)]
    scale, shift = transform.ScaleFactor(), transform.TranslationPart()
    shift = (shift.X(), shift.Y(), shift.Z())
    out = np.empty_like(points)
    for row in range(3):
        out[:, row] = (m[row][0] * points[:, 0] + m[row][1] * points[:, 1] + m[row][2] * points[:, 2]) * scale \
            + shift[row]
    return out


def _boundary(face, triangulation, location, size, uv=None):
    """The boundary links of one face, as arrays: (first nodes, second nodes, each link's mean parameter on its edge
    or NaN without parameters, each link's edge index, how far an edge's end node's UV lies from its pcurve at the
    node's own parameter on the edge's first and last link, 0 elsewhere), the edges' 3D curves and pcurves, and the
    nodes of its degenerated edges (poles). Every link of every non-degenerated edge's polygon on this triangulation,
    in edge order (both sides of a seam), each once (the first edge that names it). A polygon's interior nodes lie on
    the pcurve (BRepMesh places them there); its end nodes take the vertex's UV on the face, which may not."""
    import numpy as np
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
    from OCC.Core.TopAbs import TopAbs_EDGE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods
    from OCC.Core.gp import gp_Pnt2d

    from .geometry import curve_on_face

    firsts, seconds, middles, offs, owners, curves, pcurves, poles = [], [], [], [], [], [], [], []
    surface = BRepAdaptor_Surface(face, False)
    periods = (surface.UPeriod() if surface.IsUPeriodic() else 0.0, surface.VPeriod() if surface.IsVPeriodic() else 0.0)

    def apart(d, period):  # a UV difference, the nearest across a period (a closed edge's end node sits on the seam)
        return d - period * round(d / period) if period > 0 else d

    explorer = TopExp_Explorer(face, TopAbs_EDGE)
    while explorer.More():
        edge = topods.Edge(explorer.Current())
        explorer.Next()
        polygon = BRep_Tool.PolygonOnTriangulation(edge, triangulation, location)
        if polygon is None or polygon.NbNodes() < 2:
            continue
        count = polygon.NbNodes()
        nodes = np.asarray(polygon.Nodes().BuildNumpyArray(count), dtype=np.int64) - 1
        if nodes.min() < 0 or nodes.max() >= size:
            continue  # not this triangulation's polygon: its links fall back to the node bound
        if BRep_Tool.Degenerated(edge):
            poles.append(nodes)
            continue
        pcurve = curve_on_face(edge, face)  # RuntimeError, never a crash, for an edge without a pcurve here
        off = np.zeros(count - 1)
        if polygon.HasParameters():
            parameters = np.asarray(polygon.Parameters().Array1().BuildNumpyArray(count), dtype=np.float64)
            middle = (parameters[:-1] + parameters[1:]) * 0.5
            if uv is not None:
                held = gp_Pnt2d()
                for link, end in ((0, 0), (count - 2, count - 1)):
                    pcurve.D0(float(parameters[end]), held)
                    off[link] = max(off[link], math.hypot(apart(held.X() - uv[nodes[end], 0], periods[0]),
                                                          apart(held.Y() - uv[nodes[end], 1], periods[1])))
        else:
            middle = np.full(count - 1, np.nan)
        firsts.append(nodes[:-1])
        seconds.append(nodes[1:])
        middles.append(middle)
        offs.append(off)
        owners.append(np.full(count - 1, len(curves), dtype=np.int64))
        curves.append(BRepAdaptor_Curve(edge))
        pcurves.append(pcurve)
    empty = np.empty(0, dtype=np.int64)
    a = np.concatenate(firsts) if firsts else empty
    b = np.concatenate(seconds) if seconds else empty
    middle = np.concatenate(middles) if middles else np.empty(0)
    off = np.concatenate(offs) if offs else np.empty(0)
    owner = np.concatenate(owners) if owners else empty
    keep = a != b
    a, b, middle, off, owner = a[keep], b[keep], middle[keep], off[keep], owner[keep]
    _, first = np.unique(np.minimum(a, b) * size + np.maximum(a, b), return_index=True)
    first = np.sort(first)
    pole_nodes = np.unique(np.concatenate(poles)) if poles else empty
    return a[first], b[first], middle[first], off[first], owner[first], curves, pcurves, pole_nodes


def _link_codes(triangles, size):
    """Each triangle's links (0-1, 1-2, 2-0), triangle by triangle, as low node x size + high node."""
    import numpy as np

    pairs = np.stack([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]], axis=1).reshape(-1, 2)
    return np.minimum(pairs[:, 0], pairs[:, 1]) * size + np.maximum(pairs[:, 0], pairs[:, 1])


def _norm(vectors):
    """Row lengths of (n, 2) or (n, 3) vectors, element-wise in a fixed order."""
    import numpy as np

    squares = vectors[:, 0] * vectors[:, 0] + vectors[:, 1] * vectors[:, 1]
    if vectors.shape[1] == 3:
        squares = squares + vectors[:, 2] * vectors[:, 2]
    return np.sqrt(squares)


def _evaluated(adaptors, owners, parameters, dimension):
    """Each (adaptor index, parameter) evaluated on its curve: (n, dimension) coordinates, edge by edge (`owners` runs
    in edge order), one reused point per edge."""
    import numpy as np
    from OCC.Core.gp import gp_Pnt, gp_Pnt2d

    rows = []
    changes = np.flatnonzero(np.diff(owners)) + 1
    for start, end in zip(np.concatenate([[0], changes]).tolist(), np.concatenate([changes, [len(owners)]]).tolist()):
        if start == end:
            continue
        held = gp_Pnt() if dimension == 3 else gp_Pnt2d()
        evaluate, coordinates = adaptors[int(owners[start])].D0, held.Coord
        rows += [(evaluate(parameter, held), coordinates())[1] for parameter in parameters[start:end].tolist()]
    return np.array(rows, dtype=np.float64).reshape(len(rows), dimension)


def face_deviation(face):
    """(largest bound in mm, samples considered) for one tessellated face; (None, 0) when it has no triangles.

    The samples are every triangle's centroid, the midpoint of every interior link and of every boundary link. Each
    contributes a bound never below its distance to the bounded face, without a global projection:
      - centroids and interior links: |P - S(u, v)| at the sample's interpolated (u, v), all at once by OCCT's own
        estimator (BRepLib::UpdateDeflection, C++, on this one face; the face's recorded deflection is put back after,
        so the triangulation is left as it was). That bounds every sample whose (u, v) lies on the bounded face;
      - the samples whose (u, v) may lie off it: where a boundary link's pcurve bows away from its chord (by its mean
        parameter's distance to the chord, in UV, or, on an edge's first and last link, by how far the end node's UV
        lies from the pcurve, whichever is larger), the samples of the link's own triangle lying within twice the bow
        of the chord; and every sample of a triangle with a node on a degenerated edge (a pole), which the estimator
        skips. Each takes the smallest of the distance to its triangle's nearest node, |P - S(u, v)|
        when (u, v) classifies IN or ON (BRepTopAdaptor_FClass2d), and, when OUT, the distance to the nearest point
        of the edges of its triangle's boundary links (Extrema_ExtPC, a search on the edge);
      - boundary links: |M - C(t)|, C the edge's 3D curve and t the mean of the two nodes' parameters, never more than
        half the link's length; without parameters, half its length.
    A face without UV nodes takes the node bound for its centroids and interior links."""
    import numpy as np
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.BRepLib import breplib
    from OCC.Core.TopLoc import TopLoc_Location

    location = TopLoc_Location()
    triangulation = BRep_Tool.Triangulation(face, location)
    if triangulation is None or triangulation.NbTriangles() == 0:
        return None, 0
    nodes = _located(location.Transformation(),
                     np.array(triangulation.MapNodeArray().to_numpy_array(), dtype=np.float64).reshape(-1, 3))
    triangles = np.array(triangulation.MapTriangleArray().to_numpy_array(), dtype=np.int64).reshape(-1, 3) - 1
    uv = (np.array(triangulation.MapUVNodeArray().to_numpy_array(), dtype=np.float64).reshape(-1, 2)
          if triangulation.HasUVNodes() else None)
    size = len(nodes)
    a, b, middle, off, owner, curves, pcurves, poles = _boundary(face, triangulation, location, size, uv)
    boundary_codes = np.sort(np.minimum(a, b) * size + np.maximum(a, b))
    # Centroids, interior links (each in two triangles) and boundary links: exact for a manifold triangulation.
    samples = len(triangles) + (3 * len(triangles) - len(a)) // 2 + len(a)
    worst = 0.0
    measured = np.isfinite(middle)
    if len(a):  # boundary links
        bounds = _norm(nodes[a] - nodes[b]) * 0.5
        if measured.any():
            on_curve = _evaluated(curves, owner[measured], middle[measured], 3)
            bounds[measured] = np.minimum(bounds[measured],
                                          _norm((nodes[a[measured]] + nodes[b[measured]]) * 0.5 - on_curve))
        worst = max(worst, float(bounds.max()))
    if uv is None:  # no UV nodes: the node bound for every centroid and interior link
        centroids = (nodes[triangles[:, 0]] + nodes[triangles[:, 1]] + nodes[triangles[:, 2]]) / 3.0
        nearest = np.minimum(np.minimum(_norm(centroids - nodes[triangles[:, 0]]),
                                        _norm(centroids - nodes[triangles[:, 1]])),
                             _norm(centroids - nodes[triangles[:, 2]]))
        interior = np.unique(_link_codes(triangles, size))
        interior = interior[~np.isin(interior, boundary_codes)]
        halves = _norm(nodes[interior // size] - nodes[interior % size]) * 0.5
        worst = max(worst, float(nearest.max()), float(halves.max(initial=0.0)))
        return (worst, samples) if math.isfinite(worst) else (None, samples)
    recorded = triangulation.Deflection()
    try:  # every centroid and interior link of the triangles away from the poles
        breplib.UpdateDeflection(face)
        worst = max(worst, float(triangulation.Deflection()))
    finally:
        triangulation.Deflection(recorded)
    flagged = _off_face_candidates(triangles, uv, size, a, b, middle, off, owner, pcurves, poles, boundary_codes)
    if flagged:
        worst = max(worst, _candidate_bound(face, flagged, triangles, nodes, uv, size, a, b, owner, curves))
    return (worst, samples) if math.isfinite(worst) else (None, samples)


def _off_face_candidates(triangles, uv, size, a, b, middle, off, owner, pcurves, poles, boundary_codes):
    """The samples whose (u, v) may lie off the bounded face, as sorted (kind, id, triangle): "c" a triangle's centroid
    (id = the triangle), "l" an interior link's midpoint (id = its code). See face_deviation: the samples of a boundary
    link's own triangle within twice the link's bow of its chord, and every sample of a pole triangle."""
    import numpy as np

    keys = set()
    measured = np.flatnonzero(np.isfinite(middle))
    if len(measured):
        on_pcurve = _evaluated(pcurves, owner[measured], middle[measured], 2)
        along = uv[b[measured]] - uv[a[measured]]
        offset = on_pcurve - uv[a[measured]]
        length = _norm(along)
        bow = off.copy()  # an end node off its pcurve
        bow[measured] = np.maximum(bow[measured], np.abs(along[:, 0] * offset[:, 1] - along[:, 1] * offset[:, 0])
                                   / np.where(length > 0, length, 1.0))
        # Each boundary link's own triangle (the one that has it as an edge).
        codes = _link_codes(triangles, size)
        order = np.argsort(np.minimum(a, b) * size + np.maximum(a, b), kind="stable")
        sorted_codes = (np.minimum(a, b) * size + np.maximum(a, b))[order]
        hit = np.flatnonzero(np.isin(codes, sorted_codes))
        link = order[np.searchsorted(sorted_codes, codes[hit])]
        keep = bow[link] > 0
        tri, link = hit[keep] // 3, link[keep]
        if len(tri):
            corners = triangles[tri]
            p0, d = uv[a[link]], uv[b[link]] - uv[a[link]]
            span = d[:, 0] * d[:, 0] + d[:, 1] * d[:, 1]
            limit = 2.0 * bow[link]
            positions = [(None, (uv[corners[:, 0]] + uv[corners[:, 1]] + uv[corners[:, 2]]) / 3.0)]
            for i in range(3):
                p, q = corners[:, i], corners[:, (i + 1) % 3]
                positions.append((np.minimum(p, q) * size + np.maximum(p, q), (uv[p] + uv[q]) * 0.5))
            for link_codes, point in positions:
                candidate = (np.ones(len(tri), dtype=bool) if link_codes is None
                             else ~np.isin(link_codes, boundary_codes))  # a boundary link is sampled on its curve
                f = np.clip(np.where(span > 0, ((point - p0) * d).sum(axis=1) / np.where(span > 0, span, 1.0), 0.0),
                            0.0, 1.0)
                near = np.flatnonzero(candidate & (_norm(point - (p0 + f[:, None] * d)) <= limit))
                for row in near.tolist():
                    t = int(tri[row])
                    keys.add(("c", t, t) if link_codes is None else ("l", int(link_codes[row]), t))
    if len(poles):
        for t in np.flatnonzero(np.isin(triangles, poles).any(axis=1)).tolist():
            keys.add(("c", t, t))
            corners = triangles[t].tolist()
            for i in range(3):
                p, q = corners[i], corners[(i + 1) % 3]
                keys.add(("l", min(p, q) * size + max(p, q), t))
    boundary = set(boundary_codes.tolist())
    found = {}
    for kind, ident, t in sorted(keys):
        if kind == "l" and ident in boundary:
            continue
        found.setdefault((kind, ident), t)
    return sorted((kind, ident, t) for (kind, ident), t in found.items())


def _candidate_bound(face, flagged, triangles, nodes, uv, size, a, b, owner, curves):
    """The largest bound over the samples whose (u, v) may lie off the bounded face (face_deviation)."""
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.BRepTopAdaptor import BRepTopAdaptor_FClass2d
    from OCC.Core.Extrema import Extrema_ExtPC
    from OCC.Core.TopAbs import TopAbs_IN, TopAbs_ON
    from OCC.Core.gp import gp_Pnt, gp_Pnt2d

    surface = BRep_Tool.Surface(face)
    classifier = BRepTopAdaptor_FClass2d(face, PARAMETRIC_TOLERANCE)
    edges_at = {}  # node -> the edges (curve indices) of its boundary links
    for p, q, edge in zip(a.tolist(), b.tolist(), owner.tolist()):
        edges_at.setdefault(p, set()).add(edge)
        edges_at.setdefault(q, set()).add(edge)
    worst = 0.0
    for kind, ident, t in flagged:
        corners = triangles[t]
        if kind == "c":
            point, at = nodes[corners].mean(axis=0), uv[corners].mean(axis=0)
        else:
            p, q = divmod(ident, size)
            point, at = (nodes[p] + nodes[q]) * 0.5, (uv[p] + uv[q]) * 0.5
        bound = float(_norm(point[None, :] - nodes[corners]).min())
        u, v = at.tolist()
        if classifier.Perform(gp_Pnt2d(u, v)) in (TopAbs_IN, TopAbs_ON):
            sx, sy, sz = surface.Value(u, v).Coord()
            dx, dy, dz = point[0] - sx, point[1] - sy, point[2] - sz
            bound = min(bound, math.sqrt(dx * dx + dy * dy + dz * dz))
        else:
            target = gp_Pnt(*point.tolist())
            for edge in sorted({edge for node in corners.tolist() for edge in edges_at.get(node, ())}):
                curve = curves[edge]
                try:
                    search = Extrema_ExtPC(target, curve, curve.FirstParameter(), curve.LastParameter())
                    if search.IsDone():
                        for index in range(1, search.NbExt() + 1):
                            bound = min(bound, math.sqrt(search.SquareDistance(index)))
                except (RuntimeError, ValueError, ArithmeticError):
                    continue
        worst = max(worst, bound)
    return worst


def part_deviation(shape):
    """One float64 value per face of a tessellated shape, in canonical face order (geometry.entities): the face's
    largest bound on non-analytic faces with triangles, NaN everywhere else (the unit record's faceDeviationMm). A face
    whose measurement raises keeps NaN (so the floor): the sampler never fails a build, and the same input fails the
    same way."""
    import numpy as np
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopoDS import topods

    from .geometry import entities

    faces = entities(shape, TopAbs_FACE)
    values = np.full(len(faces), np.nan, dtype=np.float64)
    for index, item in enumerate(faces):
        face = topods.Face(item)
        try:
            if int(BRepAdaptor_Surface(face, False).GetType()) in ANALYTIC_SURFACE_TYPES:
                continue
            value, _ = face_deviation(face)
        except Exception:  # noqa: BLE001 - an OCC failure costs this face its value, never the build
            continue
        if value is not None:
            values[index] = value
    return values


# --------------------------------------------------------------------------------------------------------------------
# The sidecar
# --------------------------------------------------------------------------------------------------------------------


def round_up(value):
    """`value` rounded up to the next 0.0001 mm (a value already on the grid stays)."""
    steps = math.ceil(value * ROUNDING)
    rounded = steps / ROUNDING
    return rounded if rounded >= value else (steps + 1) / ROUNDING


def sidecar_entries(parts):
    """[{partId, face, deviationMm}] from [(part id, per-face values)] in part order: every finite value, face by face,
    rounded up. NaN (not measured) is left out."""
    entries = []
    for part_id, values in parts:
        for face, value in enumerate(values):
            value = float(value)
            if math.isfinite(value):
                entries.append({"partId": part_id, "face": face, "deviationMm": round_up(value)})
    return entries


def sidecar_bytes(bundle_id, generation, entries):
    """The sidecar's bytes: the plan's object in this key order, compact, no NaN."""
    value = {"bundleId": bundle_id, "generation": generation, "algorithm": ALGORITHM, "faces": entries}
    return json.dumps(value, allow_nan=False, separators=(",", ":")).encode("utf-8")


def write_sidecar(path, bundle_id, generation, entries):
    """Write the sidecar at `path` through a temporary file beside it and os.replace."""
    path = Path(path)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        temporary.write_bytes(sidecar_bytes(bundle_id, generation, entries))
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _problem(value, manifest):
    """Why a parsed sidecar is not valid for the bundle of `manifest`, or None. Returns the table on success."""
    if not isinstance(value, dict) or any(key not in value for key in SIDECAR_KEYS):
        return "invalid", None
    bundle_id = manifest.get("bundleId")
    if value["bundleId"] != bundle_id or value["generation"] != manifest.get("generation", bundle_id):
        return "mismatch", None
    if value["algorithm"] != ALGORITHM:
        return "algorithm", None
    faces = value["faces"]
    parts = manifest.get("parts")
    if not isinstance(faces, list) or not isinstance(parts, dict):
        return "invalid", None
    table = {}
    for entry in faces:
        if not isinstance(entry, dict) or any(key not in entry for key in ENTRY_KEYS):
            return "invalid", None
        part_id, face, deviation = entry["partId"], entry["face"], entry["deviationMm"]
        part = parts.get(part_id) if isinstance(part_id, str) else None
        if not isinstance(part, dict):
            return "unknown_part", None
        try:
            face_count = len(part["entityMap"]["face"])
        except (KeyError, TypeError):
            return "invalid", None
        if type(face) is not int or not 0 <= face < face_count:
            return "face_range", None
        if (type(deviation) not in (int, float) or not math.isfinite(deviation)
                or not 0 <= deviation <= MAX_DEVIATION_MM):
            return "value", None
        if (part_id, face) in table:
            return "duplicate", None
        table[(part_id, face)] = float(deviation)
    return None, table


def check_sidecar(path, manifest):
    """({(part id, face index): deviation mm}, None) from the sidecar at `path` when it is valid for the bundle of
    `manifest` (design Decision 8), else (None, reason). Never raises."""
    try:
        if Path(path).stat().st_size > MAX_BYTES:
            return None, "too_large"
        value = json.loads(Path(path).read_bytes())
    except FileNotFoundError:
        return None, "missing"
    except (OSError, ValueError):
        return None, "invalid"
    reason, table = _problem(value, manifest)
    return table, reason


def read_sidecar(path, bundle_id, manifest):
    """The measured table {(part id, face index): deviation mm} of the sidecar at `path` for the bundle `bundle_id`,
    or None when it breaks a rule: the whole sidecar is then ignored, logged once per file. `manifest` is the bundle's
    manifest or a callable that reads it, called only when the file was not read before. Parsed tables are kept by
    file (path, size, modification time) and bundle id (READ_CACHE_ENTRIES), never by bundle id alone."""
    try:
        stat = os.stat(path)
        key = (str(path), stat.st_size, stat.st_mtime_ns, bundle_id)
    except OSError:
        key = None
    if key is not None and key in _read_cache:
        _read_cache.move_to_end(key)
        return _read_cache[key]
    if key is None:
        table, reason = None, "missing"
    else:
        loaded = manifest() if callable(manifest) else manifest
        table, reason = check_sidecar(path, loaded) if loaded.get("bundleId") == bundle_id else (None, "mismatch")
    if table is None:
        logger.warning("The deviation sidecar was ignored. event=cad_query.deviation_ignored reason=%s", reason)
    if key is not None:
        _read_cache[key] = table
        while len(_read_cache) > READ_CACHE_ENTRIES:
            _read_cache.popitem(last=False)
    return table
