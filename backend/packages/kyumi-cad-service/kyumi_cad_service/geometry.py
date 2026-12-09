"""Canonical topology helpers shared by conversion and measurement workers."""

import hashlib
import json
import math
import os
from OCC.Core.BRep import BRep_Builder, BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Curve2d
from OCC.Core.BRepCheck import BRepCheck_Analyzer
from OCC.Core.GCPnts import GCPnts_QuasiUniformDeflection, GCPnts_TangentialDeflection
from OCC.Core.BRepTools import breptools
from OCC.Core.TopoDS import TopoDS_Shape, topods
from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX, TopAbs_SOLID, TopAbs_SHELL
from OCC.Core.TopExp import topexp
from OCC.Core.TopTools import TopTools_IndexedMapOfShape
from OCC.Core.BRepBndLib import brepbndlib
from OCC.Core.Bnd import Bnd_Box
# SCHEMA and CONVERTER are declared in the OCC-free basis module and re-exported here (geometry.SCHEMA,
# geometry.CONVERTER); implementation_hash lives in provenance and stays importable from here.
from . import basis
from .basis import CONVERTER, SCHEMA  # noqa: F401
from .kernel import kernel_builds, kernel_packages
from .provenance import implementation_hash

KINDS = {"face": TopAbs_FACE, "edge": TopAbs_EDGE, "vertex": TopAbs_VERTEX}
# The Python classes pythonocc raises OCCT's errors as (harden-cad-conversion, design Decision 2): Standard_OutOfRange
# and Standard_RangeError as IndexError, Standard_NoSuchObject as KeyError, Standard_ConstructionError as RuntimeError,
# Standard_NullObject as ValueError, Standard_TypeMismatch as TypeError.
OCCT_FAILURES = (ArithmeticError, LookupError, RuntimeError, TypeError, ValueError)
# An edge the quasi-uniform sampler cannot sample (Decision 4): the tangential sampler's angle, then this many points.
FALLBACK_ANGLE = 0.5
FALLBACK_POINTS = 33


def entities(shape, kind):
    items = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, kind, items)
    return [items.FindKey(i) for i in range(1, items.Size() + 1)]


def edge_polyline(edge, deflection):
    """The polyline the viewer draws for one original edge: (curve, parameters, points).

    The converter's display edges and the point service's on-edge tolerance both use
    this, so the service always reasons about exactly what was drawn. An edge the
    quasi-uniform sampler raises on or does not finish is sampled by fallback_polyline()
    (harden-cad-conversion, design Decision 4); a finished sample is always kept.
    """
    curve = BRepAdaptor_Curve(edge)
    try:
        samples = GCPnts_QuasiUniformDeflection(curve, deflection)
        if samples.IsDone():
            count = samples.NbPoints()
            points = [samples.Value(i) for i in range(1, count + 1)]
            return (curve, [samples.Parameter(i) for i in range(1, count + 1)],
                    [[point.X(), point.Y(), point.Z()] for point in points])
    except OCCT_FAILURES:
        pass
    return (curve, *fallback_polyline(edge, curve, deflection))


def fallback_polyline(edge, curve, deflection):
    """(parameters, points) of an edge the quasi-uniform sampler cannot sample, in order: the tangential sampler's
    points; FALLBACK_POINTS at evenly spaced parameters; the two end vertices. ValueError, the shipped refusal, only
    when all three fail. Every point must be finite."""
    def finite(points):
        return all(math.isfinite(value) for point in points for value in point)

    try:
        samples = GCPnts_TangentialDeflection(curve, FALLBACK_ANGLE, deflection)
        count = samples.NbPoints()
        if count >= 2:
            points = [[p.X(), p.Y(), p.Z()] for p in (samples.Value(i) for i in range(1, count + 1))]
            if finite(points):
                return [samples.Parameter(i) for i in range(1, count + 1)], points
    except OCCT_FAILURES:
        pass
    try:
        first, last = curve.FirstParameter(), curve.LastParameter()
    except OCCT_FAILURES:
        raise ValueError("A CAD edge could not be sampled") from None
    try:
        parameters = [first + (last - first) * i / (FALLBACK_POINTS - 1) for i in range(FALLBACK_POINTS)]
        points = [[p.X(), p.Y(), p.Z()] for p in (curve.Value(t) for t in parameters)]
        if finite(points):
            return parameters, points
    except OCCT_FAILURES:
        pass
    ends = [topexp.FirstVertex(edge), topexp.LastVertex(edge)]
    if not any(end.IsNull() for end in ends):  # a null vertex has no point
        try:
            points = [[p.X(), p.Y(), p.Z()] for p in (BRep_Tool.Pnt(end) for end in ends)]
            if finite(points):
                return [first, last], points
        except OCCT_FAILURES:
            pass
    raise ValueError("A CAD edge could not be sampled")


def curve_on_face(edge, face):
    """The edge's 2D curve on the face as an adaptor, or RuntimeError when the edge has none there: evaluating an
    adaptor made without one crashes the process (harden-cad-conversion, design Decision 3). The binding answers
    BRep_Tool.CurveOnSurface as [curve, first, last], with None for the curve when the edge has no pcurve on the face;
    on a plane OCCT makes one on the fly."""
    found = BRep_Tool.CurveOnSurface(edge, face)
    curve = found[0] if isinstance(found, (tuple, list)) else found
    if curve is None:
        raise RuntimeError("The edge has no 2D curve on this face")
    return BRepAdaptor_Curve2d(edge, face)


def relative(copy, first):
    """copy · first⁻¹ as a row-major 4x4, from two 3x4 row-major placements (affine; any scale is caught later)."""
    a, b, c, tx, d, e, f, ty, g, h, i, tz = first
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    if abs(det) < 1e-12:
        return None
    inverse = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
               (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
               (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]
    shift = [-(inverse[r * 3] * tx + inverse[r * 3 + 1] * ty + inverse[r * 3 + 2] * tz) for r in range(3)]
    inv = [inverse[0], inverse[1], inverse[2], shift[0], inverse[3], inverse[4], inverse[5], shift[1],
           inverse[6], inverse[7], inverse[8], shift[2]]
    out = []
    for r in range(3):
        row = copy[r * 4:r * 4 + 4]
        for col in range(4):
            value = sum(row[k] * inv[k * 4 + col] for k in range(3))
            out.append(value + (row[3] if col == 3 else 0.0))
    return out + [0.0, 0.0, 0.0, 1.0]


def rigid(matrix):
    """The upper 3x3 is a rotation (or a mirror): orthonormal rows, so normals move by the same matrix."""
    rows = [matrix[0:3], matrix[4:7], matrix[8:11]]
    return all(abs(sum(a * b for a, b in zip(rows[i], rows[j])) - (i == j)) <= 1e-9 for i in range(3) for j in range(3))


def read_shape(path):
    shape = TopoDS_Shape()
    if not breptools.Read(shape, str(path), BRep_Builder()) or shape.IsNull():
        raise ValueError("Retained geometry could not be read")
    return shape


def fingerprint(shape):
    """A geometric check in addition to the immutable canonical-file digest."""
    box = Bnd_Box()
    brepbndlib.Add(shape, box)
    return {
        "bounds": [round(n, 8) for n in box.Get()],
        "type": int(shape.ShapeType()),
        "orientation": int(shape.Orientation()),
    }


def topology(shape):
    return {
        kind: [fingerprint(item) for item in entities(shape, enum)]
        for kind, enum in KINDS.items()
    }


def file_digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def classify_geometry(shape):
    """Classify retained original topology; only validated closed solids can cap."""
    try:
        faces = entities(shape, TopAbs_FACE)
        solids = entities(shape, TopAbs_SOLID)
        shells = entities(shape, TopAbs_SHELL)
        if not faces:
            return "unknown", False
        if not BRepCheck_Analyzer(shape).IsValid():
            return "invalid", False
        if solids:
            covered = TopTools_IndexedMapOfShape()
            for solid in solids:
                solid_shells = entities(solid, TopAbs_SHELL)
                if not solid_shells or not all(BRep_Tool.IsClosed(shell) for shell in solid_shells):
                    return "open-shell", False
                topexp.MapShapes(solid, TopAbs_FACE, covered)
            if all(covered.Contains(face) for face in faces):
                return "closed-solid", True
            return "surface-set", False
        return ("open-shell" if shells else "surface-set"), False
    except Exception:
        return "unknown", False


def dev_source_hash():
    """Whether the converter identity also carries the source hash: a development machine sets
    KYUMI_CAD_DEV_SOURCE_HASH=1 (the lab page's own server, a builder's shell); a release never does (R4-6A, CC19)."""
    return os.environ.get("KYUMI_CAD_DEV_SOURCE_HASH") == "1"


def converter_version():
    """The converter identity: the declared output version (basis.CONVERTER_OUTPUT_VERSION, never the package
    version), plus the source hash on a development machine (L38)."""
    version = basis.CONVERTER_OUTPUT_VERSION
    return f"{version}-{implementation_hash()}" if dev_source_hash() else version


def identity(source_digest, settings, kernel, packages=None, builds=None):
    """The bundle contract and its id. `kernel` is pythonocc's self-reported OCC.VERSION, kept for
    compatibility; `kernelPackages` and `kernelBuilds` hold the exact installed versions and conda builds, so a
    kernel patch bump or a same-version rebuild moves the id."""
    contract = {
        "sourceDigest": source_digest,
        "schemaVersion": SCHEMA,
        "converterVersion": converter_version(),
        "kernelVersion": kernel,
        "kernelPackages": kernel_packages() if packages is None else dict(packages),
        "kernelBuilds": kernel_builds() if builds is None else dict(builds),
        "settings": settings,
        "units": "mm",
        "importGeneration": 1,
    }
    return hashlib.sha256(
        json.dumps(contract, sort_keys=True).encode()
    ).hexdigest(), contract
