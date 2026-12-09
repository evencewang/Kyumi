"""Point references: a picked point resolved onto the original B-rep before measuring.

A point reference names one original entity plus the point the viewer showed:
{generation, partId, kind:"point", entity:{kind, index}, point:[x,y,z], snap}.
The service never measures from the sent point. Exact snaps (vertex, endpoint,
centre, midpoint) are recomputed from topology and use the sent point only as a
sanity check; on-edge and on-face snaps are projected onto the bounded original
edge or face. Points are millimetres in the assembled source frame.

This module sits outside the bundle identity hash (geometry.implementation_hash),
so adding it leaves every bundle id and generation unchanged.
"""

import hashlib
import json
import math
import re
from collections import OrderedDict
from pathlib import Path

from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCC.Core.BRepBndLib import brepbndlib
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.BRepTools import breptools
from OCC.Core.BRepTopAdaptor import BRepTopAdaptor_FClass2d
from OCC.Core.Bnd import Bnd_Box
from OCC.Core.ElCLib import elclib
from OCC.Core.Extrema import Extrema_GenExtPS, Extrema_GenLocateExtPS
from OCC.Core.Geom import Geom_OffsetSurface
from OCC.Core.GeomAbs import (GeomAbs_BSplineCurve, GeomAbs_BSplineSurface, GeomAbs_CN, GeomAbs_Circle,
                              GeomAbs_OffsetSurface, GeomAbs_SurfaceOfExtrusion, GeomAbs_SurfaceOfRevolution)
from OCC.Core.GeomAdaptor import GeomAdaptor_Surface
from OCC.Core.ShapeAnalysis import ShapeAnalysis_Surface
from OCC.Core.TopAbs import TopAbs_IN, TopAbs_ON
from OCC.Core.TopExp import topexp
from OCC.Core.TopoDS import topods
from OCC.Core.gp import gp_Pnt, gp_Pnt2d

from .geometry import edge_polyline
from .references import circle_axis, trimmed_midpoint
from .resolver import MeasurementError, read_bundle, reject, resolve

# The version of the answers point resolution gives, which the converter golden gate reads: answers change only under
# a raised version with its corpus fixture (golden/expected/exceptions/point-resolution-v<N>.json). 1 was BRepExtrema's
# projection alone with the base tolerance on every face; 2 adds the face-type split and nearer_on_face; 3 takes a
# measured face deviation from the request's sidecar (restapi deliver-cad-deviation-sidecar), which moves only the
# on-face window of a measured face (its toleranceMm and whether a pick is accepted), never a resolved point.
POINT_RESOLUTION_VERSION = 3

POINT_KEYS = {"generation", "partId", "kind", "entity", "point", "snap"}
# Snap kind -> the entity kind it must name.
SNAPS = {"vertex": "vertex", "endpoint": "edge", "centre": "edge", "midpoint": "edge",
         "on-edge": "edge", "on-face": "face"}
# Floor of the acceptance distance. The converter caps linear deflection at 0.05 mm,
# so for converter output the base tolerance is always this value.
TOLERANCE_FLOOR_MM = 0.1
DEFLECTION_FACTOR = 2
# GeomAbs surface types 0 to 4: plane, cylinder, cone, sphere and torus. Every other type (Bezier, B-spline, surface of
# revolution or extrusion, offset, other) is non-analytic: OCCT projects onto it from a fixed sample grid and can settle
# on a point that is not the nearest one.
ANALYTIC_SURFACE_TYPES = frozenset(range(5))
# The on-face acceptance floor of non-analytic faces: max(0.1, 2 x the largest distance between the drawn mesh and those
# faces measured on the golden corpus at today's and the planned display settings), rounded up to 0.05 mm: 2 x 0.0867
# on linux/amd64 (verification/pick-acceptance/amd64-2026-10-02.md). Never the mesher's recorded Deflection().
NON_ANALYTIC_FACE_FLOOR_MM = 0.2
# Another projection replaces BRepExtrema's only when nearer by more than this, so an answer that already is the nearest
# point stays byte for byte.
NEARER_BY_MM = 1e-6
# The sample grid asked for on a non-analytic face: this many samples per polynomial span in each direction, at least
# OCCT's own 44 (Extrema_ExtPS on a B-spline surface) in each, and at most GRID_MAXIMUM in all. OCCT samples a B-spline
# direction at its knots instead whenever that is denser (sampled_grid): the cap bounds only what it samples evenly.
GRID_PER_SPAN = 2
GRID_MINIMUM = 44
GRID_MAXIMUM = 100_000
# The faces whose search objects a worker keeps between picks (people pick several points on one face). A face is kept
# only when the grids OCCT really samples for it hold at most GRID_MAXIMUM samples in all (about 26 MB); a denser face's
# search is built for each pick and freed after it.
FACE_SEARCHES = 8
# ShapeAnalysis_Surface's 3D precision and the parametric tolerances of the Extrema searches and the face classifier.
LOCAL_PRECISION_MM = 1e-7
PARAMETRIC_TOLERANCE = 1e-9
# The drawn edge can stray further than the deflection: the converter's edge sampler
# (geometry.edge_polyline) draws some S-shaped B-splines as one chord.
# On-edge picks lie on that polyline, so their tolerance also covers this edge's own
# measured polyline deviation, with margin for sampling it at three points per segment.
EDGE_DEVIATION_FACTOR = 1.5
# Points this many tolerances outside the entity's bounding box are refused without
# projecting (cheap, and safe for huge coordinates); nearer misses get an exact distance.
BOUNDS_PRECHECK_FACTOR = 10
METHODS = {"vertex": "original-vertex", "endpoint": "oriented-topology-vertex",
           "centre": "supporting-circle-centre", "midpoint": "trimmed-half-arc-length",
           "on-edge": "nearest-point-on-trimmed-edge", "on-face": "nearest-point-on-bounded-face"}

# A bundle id is the SHA-256 of its validated contract, so the contract can be cached
# by id for the life of the worker process.
_displays = {}
# (bundle id, part id, face index) -> that face's FaceSearch, the least recently used first. The key names the face
# across requests (a worker's shape cache can reload a part as a new OCC object); one bundle id is one geometry.
_face_searches = OrderedDict()


def is_point_ref(ref):
    return isinstance(ref, dict) and ref.get("kind") == "point"


def finite_number(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:  # an integer too large for a float
        return False


def deflection_for_contract(contract):
    """The bundle's display linear deflection in mm, or None when not recorded."""
    settings = contract.get("settings") if isinstance(contract, dict) else None
    deflection = settings.get("linearDeflection") if isinstance(settings, dict) else None
    if type(deflection) in (int, float) and math.isfinite(deflection) and deflection > 0:
        return float(deflection)
    return None


def tolerance_for_contract(contract):
    """max(0.1 mm, 2 x the bundle's display linear deflection); 0.1 mm if unrecorded."""
    deflection = deflection_for_contract(contract)
    return TOLERANCE_FLOOR_MM if deflection is None else max(TOLERANCE_FLOOR_MM, DEFLECTION_FACTOR * deflection)


def on_face_tolerance(contract, surface_type, *, measured_deviation_mm=None):
    """The acceptance window of an on-face point (mm) on a face of `surface_type`, a GeomAbs_SurfaceType value: the base
    tolerance on analytic faces; on every other type, the larger of TOLERANCE_FLOOR_MM and DEFLECTION_FACTOR x the
    face's measured drawn-mesh deviation when the request's sidecar gives one (`measured_deviation_mm`, restapi
    deliver-cad-deviation-sidecar), else the larger of the base tolerance and NON_ANALYTIC_FACE_FLOOR_MM. A measured
    value on an analytic face is ignored. The one rule: the resolver and the converter golden gate's
    deviation-against-the-window check both call it."""
    base = tolerance_for_contract(contract)
    if int(surface_type) in ANALYTIC_SURFACE_TYPES:
        return base
    if measured_deviation_mm is not None:
        return max(TOLERANCE_FLOOR_MM, DEFLECTION_FACTOR * measured_deviation_mm)
    return max(base, NON_ANALYTIC_FACE_FLOOR_MM)


def scanned_contract(root, bundle_id):
    """The bundle's contract without re-parsing every part record of a large manifest.

    A bundle id is the SHA-256 of its contract, so an object that hashes to the id is the
    contract resolve() has just validated. None when no such object is found.
    """
    try:
        text = (Path(root) / bundle_id / "manifest.json").read_text()
    except OSError:
        return None
    decoder = json.JSONDecoder()
    for match in re.finditer(r'"contract"\s*:\s*', text):
        try:
            candidate, _ = decoder.raw_decode(text, match.end())
        except ValueError:
            continue
        if (isinstance(candidate, dict)
                and hashlib.sha256(json.dumps(candidate, sort_keys=True).encode()).hexdigest() == bundle_id):
            return candidate
    return None


def bundle_contract(root, request):
    """The bundle's contract for an already validated v1 request."""
    bundle_id = request.get("bundleId")
    if bundle_id not in _displays:
        contract = scanned_contract(root, bundle_id)
        if contract is None:
            _, _, manifest = read_bundle(root, request, versioned=True)
            contract = manifest.get("contract")
        _displays[bundle_id] = contract
    return _displays[bundle_id]


def bundle_display(root, request):
    """(base tolerance, display deflection or None) for an already validated v1 request."""
    contract = bundle_contract(root, request)
    return tolerance_for_contract(contract), deflection_for_contract(contract)


def segment_distance(point, a, b):
    along = [y - x for x, y in zip(a, b)]
    offset = [p - x for p, x in zip(point, a)]
    length = sum(n * n for n in along)
    t = 0.0 if length == 0 else max(0.0, min(1.0, sum(u * v for u, v in zip(along, offset)) / length))
    return math.dist(point, [x + t * n for x, n in zip(a, along)])


def display_deviation(edge, deflection):
    """How far the viewer's polyline for this edge strays from the true curve (mm).

    Uses the converter's own sampler, then measures the curve at 1/4, 1/2 and 3/4 of
    each segment's parameter span against that segment.
    """
    curve, parameters, polyline = edge_polyline(edge, deflection)
    worst = 0.0
    for k in range(len(polyline) - 1):
        first, last = parameters[k], parameters[k + 1]
        for fraction in (0.25, 0.5, 0.75):
            worst = max(worst, segment_distance(xyz(curve.Value(first + fraction * (last - first))),
                                                polyline[k], polyline[k + 1]))
    return worst


def original_ref(ref):
    """Validate a point reference's shape and return the originalRef it names."""
    if set(ref) != POINT_KEYS:
        reject("Invalid point reference shape: expected generation, partId, kind, entity, point and snap",
               "invalid")
    snap, entity, point = ref["snap"], ref["entity"], ref["point"]
    if not isinstance(snap, str) or snap not in SNAPS:
        reject(f"Unknown snap kind; expected one of {', '.join(SNAPS)}", "invalid")
    if not isinstance(entity, dict) or set(entity) != {"kind", "index"}:
        reject("Point entity must be {kind, index}", "invalid")
    if entity["kind"] not in ("vertex", "edge", "face") or type(entity["index"]) is not int or entity["index"] < 0:
        reject("Point entity needs kind vertex, edge or face and a zero-based integer index", "invalid")
    if entity["kind"] != SNAPS[snap]:
        reject(f"Snap '{snap}' requires entity kind {SNAPS[snap]}, not {entity['kind']}", "invalid")
    if (not isinstance(point, list) or len(point) != 3
            or not all(finite_number(n) for n in point)):
        reject("Point must be three finite millimetre coordinates", "invalid")
    return {"generation": ref["generation"], "partId": ref["partId"],
            "kind": entity["kind"], "index": entity["index"]}


# Plain words for messages; ids stay in the structured `entity` field.
SNAP_NOUNS = {"vertex": "the vertex", "endpoint": "the end of the edge", "centre": "the circle centre",
              "midpoint": "the edge midpoint", "on-edge": "the edge", "on-face": "the face"}
ENTITY_NOUNS = {"vertex": "the vertex", "edge": "the edge", "face": "the face"}
BEYOND_TOLERANCE = "beyond-tolerance"


class PointError(MeasurementError):
    """A point-reference refusal. `reason` and `entity` are additive wire fields."""

    def __init__(self, code, message, reason=None, entity=None):
        super().__init__(code, message)
        self.reason = reason
        self.entity = entity


def entity_of(ref):
    return {"partId": ref["partId"], "kind": ref["entity"]["kind"], "index": ref["entity"]["index"]}


def refuse(ref, message, code, reason=None):
    raise PointError(code, message, reason, entity_of(ref))


def too_far(ref, distance, tolerance, target, lower_bound=False):
    """Refuse a point beyond tolerance. `lower_bound` marks the bounding-box pre-check."""
    if math.isfinite(distance) and distance < 1e6:
        gap = f"{'at least ' if lower_bound else ''}{distance:.3g} mm from"
    else:
        gap = "far from"
    refuse(ref, f"The picked point is {gap} {target}, beyond the {tolerance:.3g} mm tolerance. Pick again.",
           "invalid", BEYOND_TOLERANCE)


def box_gap(shape, point):
    """Distance from point to a bounding box that contains the entity (a lower bound)."""
    box = Bnd_Box()
    brepbndlib.Add(shape, box)
    if box.IsVoid():
        return 0.0
    low_high = box.Get()
    gaps = [max(low - value, 0.0, value - high)
            for value, low, high in zip(point, low_high[:3], low_high[3:])]
    return math.hypot(*gaps)


def xyz(value):
    coordinates = [value.X(), value.Y(), value.Z()]
    if not all(math.isfinite(n) for n in coordinates):
        raise ValueError("Original geometry point is nonfinite")
    return coordinates


def grid_size(u_spans, v_spans):
    """Samples per direction asked for a face's search grid: GRID_PER_SPAN per polynomial span, at least GRID_MINIMUM in
    each direction and at most GRID_MAXIMUM in all (both shrink in proportion; one held at GRID_MINIMUM leaves the other
    to shrink alone). OCCT may sample more (sampled_grid)."""
    u_count, v_count = max(GRID_MINIMUM, GRID_PER_SPAN * u_spans), max(GRID_MINIMUM, GRID_PER_SPAN * v_spans)
    if u_count * v_count > GRID_MAXIMUM:
        scale = math.sqrt(GRID_MAXIMUM / (u_count * v_count))
        u_count, v_count = max(GRID_MINIMUM, int(u_count * scale)), max(GRID_MINIMUM, int(v_count * scale))
        u_count = min(u_count, max(GRID_MINIMUM, GRID_MAXIMUM // v_count))
        v_count = min(v_count, max(GRID_MINIMUM, GRID_MAXIMUM // u_count))
    return u_count, v_count


def sampled_grid(adaptor, asked):
    """About how many samples Extrema_GenExtPS takes on `adaptor` when asked for a grid of `asked` = (u, v) samples.
    It samples a direction at the knots instead, degree points per span, whenever that gives at least as many (OCCT
    V7_9_3 src/Extrema/Extrema_GenExtPS.cxx, GetGridPoints): both directions of a B-spline surface, the curve's
    direction of a B-spline curve's extrusion (u) or revolution (v), an offset surface's as its basis's. It finds no
    knots in a periodic face's box beyond the knots' own period and samples that as asked, so this counts more."""
    basis = adaptor
    while basis.GetType() == GeomAbs_OffsetSurface:
        basis = basis.BasisSurface()
    kind, degrees = basis.GetType(), (0, 0)
    if kind == GeomAbs_BSplineSurface:
        degrees = basis.UDegree(), basis.VDegree()
    elif kind in (GeomAbs_SurfaceOfExtrusion, GeomAbs_SurfaceOfRevolution) \
            and basis.BasisCurve().GetType() == GeomAbs_BSplineCurve:
        degree = basis.BasisCurve().Degree()
        degrees = (degree, 0) if kind == GeomAbs_SurfaceOfExtrusion else (0, degree)
    spans = adaptor.NbUIntervals(GeomAbs_CN), adaptor.NbVIntervals(GeomAbs_CN)
    return math.prod(max(count, degree * span + 1) for count, degree, span in zip(asked, degrees, spans))


class SurfaceSearch:
    """The projections tried on one surface inside a face's parameter box, built once and reused for every pick:
    ShapeAnalysis_Surface's ValueOfUV refined by Extrema_GenLocateExtPS, then every extremum of Extrema_GenExtPS on a
    grid_size grid (which it samples on its first search). The adaptor lives exactly as long as the two Extrema searches
    that keep a reference to it. `samples` counts what the two grids hold once sampled (sampled_grid): that one over
    the box, and ValueOfUV's own over the whole surface, an Extrema_ExtPS that the ShapeAnalysis_Surface keeps, asked
    for at most 44 x 44 (300 along a boundary that collapses to a point, not counted)."""

    def __init__(self, surface, box):
        self.surface, self.box = surface, box
        self.adaptor = GeomAdaptor_Surface(surface, *box)
        self.analysis = ShapeAnalysis_Surface(surface)
        self.local = Extrema_GenLocateExtPS(self.adaptor, PARAMETRIC_TOLERANCE, PARAMETRIC_TOLERANCE)
        asked = grid_size(self.adaptor.NbUIntervals(GeomAbs_CN), self.adaptor.NbVIntervals(GeomAbs_CN))
        self.grid = Extrema_GenExtPS()
        self.grid.Initialize(self.adaptor, *asked, *box, PARAMETRIC_TOLERANCE, PARAMETRIC_TOLERANCE)
        self.samples = (sampled_grid(self.adaptor, asked)
                        + sampled_grid(GeomAdaptor_Surface(surface), (GRID_MINIMUM, GRID_MINIMUM)))

    def parameters(self, point):
        """The (u, v) of the projections of `point`."""
        u_first, _, v_first, _ = self.box
        guess = self.analysis.ValueOfUV(point, LOCAL_PRECISION_MM)
        u, v = guess.X(), guess.Y()
        if self.surface.IsUPeriodic():
            u = elclib.InPeriod(u, u_first, u_first + self.surface.UPeriod())
        if self.surface.IsVPeriodic():
            v = elclib.InPeriod(v, v_first, v_first + self.surface.VPeriod())
        self.local.Perform(point, u, v)
        found = [self.local.Point().Parameter() if self.local.IsDone() else (u, v)]
        self.grid.Perform(point)
        if self.grid.IsDone():
            found += [self.grid.Point(index).Parameter() for index in range(1, self.grid.NbExt() + 1)]
        return found


class FaceSearch:
    """What nearer_on_face needs for one face: its surface with the face's location applied, the SurfaceSearch on it
    (on an offset face also on its basis surface: an offset point's parameters are those of its basis point along the
    same normal), the face's boundary classifier and the samples their grids hold."""

    def __init__(self, face):
        self.face = face  # the classifier refers to it
        self.surface = BRep_Tool.Surface(face)
        box = breptools.UVBounds(face)
        self.searches = [SurfaceSearch(self.surface, box)]
        if self.surface.IsKind("Geom_OffsetSurface"):
            self.searches.append(SurfaceSearch(Geom_OffsetSurface.DownCast(self.surface).BasisSurface(), box))
        self.classifier = BRepTopAdaptor_FClass2d(face, PARAMETRIC_TOLERANCE)
        self.samples = sum(search.samples for search in self.searches)

    def candidates(self, point):
        """The points of the face where `point` may project: [(u, v)] in or on the face, on its own surface."""
        return [(u, v) for search in self.searches for u, v in search.parameters(point)
                if self.classifier.Perform(gp_Pnt2d(u, v)) in (TopAbs_IN, TopAbs_ON)]


def face_search(face, key):
    """The face's FaceSearch. Under `key` (bundle id, part id, face index) it is kept among the FACE_SEARCHES most
    recently used ones when its grids hold at most GRID_MAXIMUM samples; otherwise, or without a key, it is built for
    this one use."""
    search = _face_searches.pop(key, None) or FaceSearch(face)
    if key is not None and search.samples <= GRID_MAXIMUM:
        _face_searches[key] = search
        while len(_face_searches) > FACE_SEARCHES:
            _face_searches.popitem(last=False)
    return search


def nearer_on_face(face, sent, exact, key=None):
    """The nearest point of a non-analytic face to `sent`, given BRepExtrema's projection `exact` (on the face).

    BRepExtrema searches from a fixed sample grid and can settle on a point that is not the nearest one (on many-span
    B-spline faces, beside a periodic seam, on offset faces). The candidates of the face's FaceSearch (kept between
    picks under `key`, face_search) are tried too, and one replaces `exact` only when nearer by more than NEARER_BY_MM,
    so an answer that already is the nearest point is unchanged; a kernel failure keeps `exact` and drops the kept
    search, so the face's next pick builds a fresh one.
    """
    try:
        search = face_search(face, key)
        nearest, limit = exact, math.dist(exact, sent) - NEARER_BY_MM
        for u, v in search.candidates(gp_Pnt(*sent)):
            candidate = xyz(search.surface.Value(u, v))
            distance = math.dist(candidate, sent)
            if distance < limit:
                nearest, limit = candidate, distance
        return nearest
    except (RuntimeError, ValueError, ArithmeticError):
        _face_searches.pop(key, None)
        return exact


def resolve_point(ref, shape, tolerance, deflection=None, contract=None, face_key=None, measured_deviation_mm=None):
    """Return (resolved point, provenance) for one validated point reference.

    With the bundle's `contract`, an on-face point takes its face type's window (on_face_tolerance, with the face's
    `measured_deviation_mm` from the request's sidecar when it has one) and, on a non-analytic face, the nearest of
    several projections (nearer_on_face, whose search objects are kept between picks under `face_key`, (bundle id,
    part id, face index)). Without a contract (points on a cut surface) the base `tolerance` and BRepExtrema's
    projection apply. Kernel failures (OCCT raises RuntimeError) become `unavailable` naming the entity.
    """
    try:
        return _resolve_point(ref, shape, tolerance, deflection, contract, face_key, measured_deviation_mm)
    except MeasurementError:
        raise
    except (RuntimeError, ValueError, ArithmeticError):
        refuse(ref, f"The point could not be resolved on {ENTITY_NOUNS[ref['entity']['kind']]} "
                    "(geometry kernel error).", "unavailable")


def _resolve_point(ref, shape, tolerance, deflection, contract, face_key, measured_deviation_mm=None):
    snap, sent = ref["snap"], [float(n) for n in ref["point"]]
    extra = {}
    non_analytic = False
    if snap == "on-face" and contract is not None:
        surface_type = int(BRepAdaptor_Surface(topods.Face(shape), False).GetType())  # the type only: no UV bounds
        tolerance = on_face_tolerance(contract, surface_type, measured_deviation_mm=measured_deviation_mm)
        non_analytic = surface_type not in ANALYTIC_SURFACE_TYPES
    if snap == "on-edge" and deflection is not None:
        try:
            deviation = display_deviation(topods.Edge(shape), deflection)
        except (ValueError, RuntimeError, ArithmeticError):
            deviation = None  # no estimate: the base tolerance applies
        if deviation is not None:
            tolerance = max(tolerance, EDGE_DEVIATION_FACTOR * deviation)
            extra["displayDeviationMm"] = deviation
    if snap in ("on-edge", "on-face"):
        gap = box_gap(shape, sent)
        if not math.isfinite(gap) or gap > BOUNDS_PRECHECK_FACTOR * tolerance:
            too_far(ref, gap, tolerance, SNAP_NOUNS[snap], lower_bound=True)
        nearest = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(*sent)).Vertex(), shape)  # computes (L37)
        if not nearest.IsDone() or nearest.NbSolution() == 0:
            refuse(ref, f"The point could not be projected onto {SNAP_NOUNS[snap]}.", "unavailable")
        exact = xyz(nearest.PointOnShape2(1))
        if non_analytic:
            exact = nearer_on_face(topods.Face(shape), sent, exact, face_key)
    elif snap == "vertex":
        exact = xyz(BRep_Tool.Pnt(topods.Vertex(shape)))
    else:
        edge = topods.Edge(shape)
        curve = BRepAdaptor_Curve(edge)
        if snap == "endpoint":
            ends = [(name, vertex) for name, vertex in (("start", topexp.FirstVertex(edge, True)),
                                                        ("end", topexp.LastVertex(edge, True)))
                    if not vertex.IsNull()]
            if not ends:
                refuse(ref, "The edge has no end vertices.", "unavailable")
            candidates = [(name, xyz(BRep_Tool.Pnt(topods.Vertex(vertex)))) for name, vertex in ends]
            name, exact = min(candidates, key=lambda item: math.dist(item[1], sent))
            extra["endpoint"] = name
        elif snap == "centre":
            if curve.GetType() != GeomAbs_Circle:
                refuse(ref, "Circle centre is unavailable: the edge is not a true circle.", "unavailable")
            centre, _, _ = circle_axis(edge, curve)
            exact = xyz(centre)
        else:
            try:
                _, middle, _ = trimmed_midpoint(curve)
            except (ValueError, RuntimeError, ArithmeticError):
                refuse(ref, "The edge midpoint could not be computed.", "unavailable")
            exact = xyz(middle)
    distance = math.dist(exact, sent)
    if not math.isfinite(distance) or distance > tolerance:
        too_far(ref, distance, tolerance, SNAP_NOUNS[snap])
    provenance = {"pointMm": exact, "unit": "mm", "frame": "assembled-world", "snap": snap,
                  "method": METHODS[snap], **extra, "entity": entity_of(ref),
                  "projectionDistanceMm": distance, "toleranceMm": tolerance}
    return exact, provenance


NO_CAPS = "Cut surface references are accepted by inspect and angle only"


def measured_faces(root, request, deviation_path):
    """The request's measured face deviations {(part id, face index): mm} from the sidecar at `deviation_path`
    (deviation.read_sidecar: the whole sidecar is ignored, None, when it breaks a rule). Read for this request only;
    the manifest is read only for a sidecar file not read before."""
    from .deviation import read_sidecar

    return read_sidecar(deviation_path, request.get("bundleId"),
                        lambda: read_bundle(root, request, versioned=True)[2])


def resolve_refs(root, request, *, minimum, maximum, points=True, refusal=None, caps=False, shapes=None,
                 deviation_path=None):
    """resolve() for v1 requests whose entities may include point references and cap references.

    Returns (bundle_id, selected, resolutions). A point becomes ("point", vertex at the
    resolved point) in selected; resolutions[i] is its provenance, None for other refs.
    With points=False a point reference is refused as unsupported with `refusal`.
    With caps=True a cap reference (card G5) resolves to its section face, edge or vertex; otherwise it is
    refused as unsupported. `deviation_path`: the request's deviation sidecar, whose measured value of a point's face
    sets that on-face point's window (on_face_tolerance); cut-surface points never use it.
    """
    refs = request.get("entities")
    if isinstance(refs, list) and any(is_cap_ref(ref) for ref in refs):
        return resolve_with_caps(root, request, minimum=minimum, maximum=maximum, points=points,
                                 refusal=refusal, caps=caps, shapes=shapes, deviation_path=deviation_path)
    if not isinstance(refs, list) or not any(is_point_ref(ref) for ref in refs):
        bundle_id, selected = resolve(root, request, minimum=minimum, maximum=maximum, versioned=True, shapes=shapes)
        return bundle_id, selected, [None] * len(selected)
    if not points:
        # Bundle and list-size errors keep their usual precedence.
        read_bundle(root, request, versioned=True)
        if not minimum <= len(refs) <= maximum:
            reject(f"Select {minimum} to {maximum} original entities", "invalid")
        reject(refusal or "Point references are not accepted by this operation", "unsupported")
    try:
        if not minimum <= len(refs) <= maximum:
            reject(f"Select {minimum} to {maximum} original entities", "invalid")
        plain = [original_ref(ref) if is_point_ref(ref) else ref for ref in refs]
    except MeasurementError:
        # Bundle id, contract version, generation and missing or stale bundle errors win,
        # exactly as for plain refs. The manifest is read here only on this error path;
        # a valid list goes straight to resolve(), which checks the bundle first.
        read_bundle(root, request, versioned=True)
        raise
    bundle_id, selected = resolve(root, {**request, "entities": plain},
                                  minimum=minimum, maximum=maximum, versioned=True, shapes=shapes)
    tolerance, deflection = bundle_display(root, request)
    contract = bundle_contract(root, request)
    measured = None
    if deviation_path is not None and any(is_point_ref(ref) and ref["snap"] == "on-face" for ref in refs):
        measured = measured_faces(root, request, deviation_path)
    resolutions = []
    for index, ref in enumerate(refs):
        if not is_point_ref(ref):
            resolutions.append(None)
            continue
        face = (ref["partId"], ref["entity"]["index"])
        exact, provenance = resolve_point(ref, selected[index][1], tolerance, deflection, contract,
                                          (bundle_id, *face),
                                          measured.get(face) if measured and ref["snap"] == "on-face" else None)
        selected[index] = ("point", BRepBuilderAPI_MakeVertex(gp_Pnt(*exact)).Vertex())
        resolutions.append(provenance)
    return bundle_id, selected, resolutions


# --- cap references (card G5) ------------------------------------------------------------------------------
# A cap reference names one face, edge or vertex of a part's cut surface on a cut, by index into the
# section_profile_v1 answer for that cut signature: {generation, partId, kind:"cap-face"|"cap-edge"|"cap-vertex",
# index, cutSignature}. A point on a cap is a point reference whose entity is {kind:<cap kind>, index,
# cutSignature}. The service recomputes the section from the signature (stateless) and resolves the index.

CAP_KINDS = {"cap-face": "face", "cap-edge": "edge", "cap-vertex": "vertex"}
CAP_KEYS = {"generation", "partId", "kind", "index", "cutSignature"}
# Each cap reference carries its entity's anchor exactly as section_profile_v1 returned it; the service answers
# `stale` when the recomputed entity's anchor has moved (card G5 review, finding 2).
CAP_ANCHORS = {"cap-face": "centroidMm", "cap-edge": "midpointMm", "cap-vertex": "pointMm"}


def is_cap_ref(ref):
    if not isinstance(ref, dict):
        return False
    if ref.get("kind") in CAP_KINDS:
        return True
    entity = ref.get("entity")
    return ref.get("kind") == "point" and isinstance(entity, dict) and entity.get("kind") in CAP_KINDS


def cap_plan(ref, bundle_id, manifest):
    """Validate one cap reference: (partId, cap kind, index, signature, point ref or None)."""
    if ref.get("kind") == "point":
        if set(ref) != POINT_KEYS:
            reject("Invalid point reference shape: expected generation, partId, kind, entity, point and snap", "invalid")
        entity, snap, point = ref["entity"], ref["snap"], ref["point"]
        if set(entity) != {"kind", "index", "cutSignature", CAP_ANCHORS[entity["kind"]]}:
            reject(f"A point on a cut surface names {{kind, index, cutSignature, {CAP_ANCHORS[entity['kind']]}}}",
                   "invalid")
        if not isinstance(snap, str) or snap not in SNAPS:
            reject(f"Unknown snap kind; expected one of {', '.join(SNAPS)}", "invalid")
        if SNAPS[snap] != CAP_KINDS[entity["kind"]]:
            reject(f"Snap '{snap}' requires a cut surface {SNAPS[snap]}, not {entity['kind']}", "invalid")
        if (not isinstance(point, list) or len(point) != 3 or not all(finite_number(n) for n in point)):
            reject("Point must be three finite millimetre coordinates", "invalid")
        kind, index, signature = entity["kind"], entity["index"], entity["cutSignature"]
        anchor = entity[CAP_ANCHORS[kind]]
    else:
        if set(ref) != CAP_KEYS | {CAP_ANCHORS[ref["kind"]]}:
            reject("Invalid cut surface reference shape: expected generation, partId, kind, index, cutSignature and "
                   f"{CAP_ANCHORS[ref['kind']]}", "invalid")
        kind, index, signature = ref["kind"], ref["index"], ref["cutSignature"]
        anchor = ref[CAP_ANCHORS[kind]]
    if not isinstance(anchor, list) or len(anchor) != 3 or not all(finite_number(n) for n in anchor):
        reject("A cut surface reference anchor must be three finite millimetre coordinates", "invalid")
    if type(index) is not int or index < 0 or not isinstance(signature, str):
        reject("A cut surface reference needs a zero-based integer index and a cutSignature", "invalid")
    if ref["generation"] != bundle_id:
        reject("Original reference generation no longer matches", "stale")
    part_id = ref["partId"]
    if not isinstance(part_id, str) or not isinstance(manifest["parts"].get(part_id), dict):
        reject("Invalid entity reference", "invalid")
    return part_id, kind, index, signature, anchor, (ref if ref.get("kind") == "point" else None)


def resolve_with_caps(root, request, *, minimum, maximum, points, refusal, caps, shapes=None, deviation_path=None):
    from .resolver import load_parts
    from .section_profile import cap_entity

    bundle_id, directory, manifest = read_bundle(root, request, versioned=True)
    refs = request["entities"]
    if not minimum <= len(refs) <= maximum:
        reject(f"Select {minimum} to {maximum} original entities", "invalid")
    if not caps:
        reject(NO_CAPS, "unsupported")
    plans = {}
    for position, ref in enumerate(refs):
        if is_cap_ref(ref):
            plan = cap_plan(ref, bundle_id, manifest)
            if plan[5] is not None and not points:
                reject(refusal or "Point references are not accepted by this operation", "unsupported")
            plans[position] = plan
    selected, resolutions = [None] * len(refs), [None] * len(refs)
    others = [position for position in range(len(refs)) if position not in plans]
    if others:
        _, chosen, found = resolve_refs(root, {**request, "entities": [refs[p] for p in others]},
                                        minimum=len(others), maximum=len(others), points=points, refusal=refusal,
                                        shapes=shapes, deviation_path=deviation_path)
        for position, item, resolution in zip(others, chosen, found):
            selected[position], resolutions[position] = item, resolution
    tolerance, deflection = bundle_display(root, request)
    loaded, profiles = {}, {}
    for position, (part_id, kind, index, signature, anchor, point) in plans.items():
        if part_id not in loaded:
            loaded[part_id] = load_parts(directory, manifest, [part_id], shapes)[part_id]
        geometry_kind, shape = cap_entity(loaded[part_id], manifest["parts"][part_id], kind, index, signature,
                                          [float(n) for n in anchor], memo=profiles, memo_key=part_id)
        cap = {"partId": part_id, "kind": kind, "index": index}
        if point is None:
            selected[position] = (geometry_kind, shape)
            continue
        shadow = {**point, "entity": {"kind": geometry_kind, "index": index}}
        try:
            exact, provenance = resolve_point(shadow, shape, tolerance, deflection)
        except PointError as error:
            error.entity = cap
            raise
        provenance["entity"] = cap
        selected[position] = ("point", BRepBuilderAPI_MakeVertex(gp_Pnt(*exact)).Vertex())
        resolutions[position] = provenance
    return bundle_id, selected, resolutions
