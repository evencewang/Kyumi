"""World-space descriptors of retained original B-rep entities."""

import math

from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCC.Core.GCPnts import GCPnts_AbscissaPoint
from OCC.Core.GeomAbs import GeomAbs_Circle, GeomAbs_Cylinder, GeomAbs_Line, GeomAbs_Plane
from OCC.Core.TopAbs import TopAbs_REVERSED
from OCC.Core.TopExp import topexp
from OCC.Core.TopoDS import topods

from .inspection import describe, xyz


def unavailable(reason):
    return {"available": False, "reason": reason}


def point(value, method):
    coordinates = xyz(value) if hasattr(value, "X") else value
    if not all(math.isfinite(n) for n in coordinates):
        raise ValueError("Nonfinite original geometry point")
    return {"available": True, "value": coordinates, "unit": "mm", "method": method}


def vector_slot(origin, direction, method):
    origin = xyz(origin) if hasattr(origin, "X") else origin
    direction = xyz(direction) if hasattr(direction, "X") else direction
    if not all(math.isfinite(n) for n in origin + direction):
        raise ValueError("Nonfinite original geometry direction")
    return {"available": True, "originMm": origin, "direction": direction, "method": method}


def trimmed_midpoint(curve):
    """Half trimmed arc length, not the average parameter: (parameter, point, length).

    Shared with the converter so display snap points equal these descriptors.
    """
    first, last = curve.FirstParameter(), curve.LastParameter()
    length = GCPnts_AbscissaPoint.Length(curve, first, last, 1e-9)
    # (tolerance, curve, abscissa, start parameter). The (curve, abscissa, start, Ui)
    # overload reads a trailing number as an initial guess, not a tolerance.
    midpoint = GCPnts_AbscissaPoint(1e-9, curve, length / 2, first)
    if not midpoint.IsDone():
        raise ValueError("Half-length solver did not converge")
    return midpoint.Parameter(), curve.Value(midpoint.Parameter()), length


def circle_axis(edge, curve):
    """Supporting circle centre, axis (following edge orientation) and radius."""
    circle = curve.Circle()
    direction = circle.Axis().Direction()
    if edge.Orientation() == TopAbs_REVERSED:
        direction.Reverse()
    return circle.Location(), direction, circle.Radius()


def descriptor(ref, kind, shape):
    try:
        return _descriptor(ref, kind, shape)
    except (ValueError, RuntimeError, OverflowError) as error:
        return {"originalRef": ref, "available": False, "reason": str(error) or "Original descriptor unavailable"}


def _descriptor(ref, kind, shape):
    data = describe(kind, shape)
    if not all(math.isfinite(n) for n in data["anchor"]):
        raise ValueError("Nonfinite original geometry anchor")
    result = {
        "originalRef": ref,
        "geometryType": data["type"],
        "frame": "assembled-world",
        "anchorMm": data["anchor"],
        "points": {},
        "axis": unavailable("Not an axis-bearing entity"),
        "normal": unavailable("Not a planar face"),
    }
    if kind == "vertex":
        result["points"]["vertex"] = point(data["anchor"], "original-vertex")
    elif kind == "edge":
        edge = topods.Edge(shape)
        curve = BRepAdaptor_Curve(edge)
        start, end = topexp.FirstVertex(edge, True), topexp.LastVertex(edge, True)
        if start.IsNull() or end.IsNull():
            result["points"]["start"] = unavailable("Edge endpoint unavailable")
            result["points"]["end"] = unavailable("Edge endpoint unavailable")
            result["closed"] = False
        else:
            start_point, end_point = BRep_Tool.Pnt(topods.Vertex(start)), BRep_Tool.Pnt(topods.Vertex(end))
            result["points"]["start"] = point(start_point, "oriented-topology-vertex")
            result["points"]["end"] = point(end_point, "oriented-topology-vertex")
            result["closed"] = start.IsSame(end)
        try:
            _, middle, _ = trimmed_midpoint(curve)
            result["points"]["midpoint"] = point(middle, "trimmed-half-arc-length")
        except (ValueError, RuntimeError, OverflowError):
            result["points"]["midpoint"] = unavailable("Trimmed half-arc midpoint unavailable")
        if curve.GetType() == GeomAbs_Line:
            direction = curve.Line().Direction()
            if edge.Orientation() == TopAbs_REVERSED:
                direction.Reverse()
            result["axis"] = vector_slot(data["anchor"], direction, "oriented-original-line")
        elif curve.GetType() == GeomAbs_Circle:
            centre, direction, _ = circle_axis(edge, curve)
            result["points"]["centre"] = point(centre, "supporting-circle-centre")
            result["axis"] = vector_slot(centre, direction, "supporting-circle-axis")
    else:
        surface = BRepAdaptor_Surface(topods.Face(shape))
        if surface.GetType() == GeomAbs_Plane:
            direction = surface.Plane().Axis().Direction()
            if shape.Orientation() == TopAbs_REVERSED:
                direction.Reverse()
            result["normal"] = vector_slot(data["anchor"], direction, "oriented-original-plane")
        elif surface.GetType() == GeomAbs_Cylinder:
            cylinder = surface.Cylinder()
            result["axis"] = vector_slot(cylinder.Location(), cylinder.Axis().Direction(), "supporting-cylinder-axis")
    return result
