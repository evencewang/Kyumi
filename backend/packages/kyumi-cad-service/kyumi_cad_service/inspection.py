"""Contextual inspection of canonical, assembled-world B-rep entities.

All locations are computed from original geometry in millimetres. Analytic
circle/axis properties deliberately describe the supporting circle/infinite
axis, not a tessellation or a guessed distance between component centres.
"""
import math
from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.GProp import GProp_GProps
from OCC.Core.GCPnts import GCPnts_AbscissaPoint
from OCC.Core.GeomAbs import GeomAbs_Circle, GeomAbs_Cylinder, GeomAbs_Line, GeomAbs_Plane
from OCC.Core.TopoDS import topods


def xyz(point):
    return [point.X(), point.Y(), point.Z()]


def add(a, b):
    return [x + y for x, y in zip(a, b)]


def sub(a, b):
    return [x - y for x, y in zip(a, b)]


def scale(a, factor):
    return [x * factor for x in a]


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def midpoint(a, b):
    return scale(add(a, b), 0.5)


def describe(kind, shape):
    """Classify and anchor an original entity; no display mesh is consulted."""
    data = {"kind": kind}
    if kind in ("vertex", "point"):
        # A point is a point reference already resolved onto the original B-rep.
        data.update(type=kind, anchor=xyz(BRep_Tool.Pnt(topods.Vertex(shape))))
        return data
    props = GProp_GProps()
    if kind == "edge":
        curve = BRepAdaptor_Curve(topods.Edge(shape))
        first, last = curve.FirstParameter(), curve.LastParameter()
        data.update(type="curve", length=GCPnts_AbscissaPoint.Length(curve, first, last, 1e-9), anchor=xyz(curve.Value((first + last) / 2)))
        if curve.GetType() == GeomAbs_Line:
            data.update(type="line", direction=xyz(curve.Line().Direction()), points=[xyz(curve.Value(first)), xyz(curve.Value(last))])
        elif curve.GetType() == GeomAbs_Circle:
            circle = curve.Circle()
            centre = xyz(circle.Location())
            radial = sub(data["anchor"], centre)
            data.update(type="circle", centre=centre, radius=circle.Radius(), radial=radial)
    else:
        brepgprop.SurfaceProperties(shape, props, 1e-9)
        surface = BRepAdaptor_Surface(topods.Face(shape))
        # Surface centre of mass can be inside a hole or off a curved surface.
        # Project it onto the bounded face so its leader touches selected CAD.
        nearest = BRepExtrema_DistShapeShape(
            BRepBuilderAPI_MakeVertex(props.CentreOfMass()).Vertex(), shape
        )  # the two-shape constructor computes; no second Perform() (L37, EK4A)
        if not nearest.IsDone() or nearest.NbSolution() == 0:
            raise ValueError("Original face anchor could not be located")
        data.update(type="surface", area=props.Mass(), anchor=xyz(nearest.PointOnShape2(1)))
        if surface.GetType() == GeomAbs_Plane:
            data.update(type="plane", direction=xyz(surface.Plane().Axis().Direction()))
        elif surface.GetType() == GeomAbs_Cylinder:
            cylinder = surface.Cylinder()
            axis_point, axis_direction = xyz(cylinder.Location()), xyz(cylinder.Axis().Direction())
            centre = add(axis_point, scale(axis_direction, dot(sub(data["anchor"], axis_point), axis_direction)))
            radial = sub(data["anchor"], centre)
            data.update(type="cylinder", centre=centre, radius=cylinder.Radius(), radial=radial, axisDirection=axis_direction)
    return data


def closest_axes(a, b):
    """Closest points of two infinite cylinder axes, anchored near the faces.

    Parallel axes have infinitely many witness pairs; choose the plane through
    the first face's axial centre. Coaxial axes therefore give a zero pair.
    """
    p, q = a["centre"], b["centre"]
    u, v = a["axisDirection"], b["axisDirection"]
    between = sub(q, p)
    normal = cross(u, v)
    denominator = dot(normal, normal)
    if denominator <= 1e-28:
        return p, add(q, scale(v, dot(v, sub(p, q))))
    # Cross-product form avoids cancellation in 1 - dot(u,v)^2 for
    # near-parallel but intersecting infinite axes.
    s = dot(cross(between, v), normal) / denominator
    t = dot(cross(between, u), normal) / denominator
    return add(p, scale(u, s)), add(q, scale(v, t))


def inspect(selected):
    results, notes = [], []
    descriptions = [describe(kind, shape) for kind, shape in selected]

    def result(identifier, label, value, unit="mm", anchor=None, points=None, kind="property"):
        coordinates = list(anchor or []) + [coordinate for point in points or [] for coordinate in point]
        if not math.isfinite(value) or not all(math.isfinite(n) for n in coordinates):
            notes.append(f"{label} is unavailable for this geometry.")
            return
        item = {"id": identifier, "label": label, "value": value, "unit": unit, "kind": kind}
        if points is not None:
            item["points"] = points
            anchor = midpoint(*points) if anchor is None else anchor
        if anchor is not None:
            item["anchor"] = anchor
        results.append(item)

    if len(selected) == 1:
        data = descriptions[0]
        anchor = data["anchor"]
        if data["kind"] in ("vertex", "point"):
            for axis, value in zip("xyz", anchor):
                result(axis, axis.upper(), value, anchor=anchor)
        elif data["kind"] == "edge":
            result("length", "Edge length", data["length"], anchor=anchor,
                   points=data.get("points"), kind="distance" if data["type"] == "line" else "property")
        else:
            result("area", "Face area", data["area"], "mm²", anchor=anchor)
        if "radius" in data:
            centre, radial, radius = data["centre"], data["radial"], data["radius"]
            result("radius", "Radius", radius, anchor=anchor, points=[centre, add(centre, radial)], kind="radius")
            result("diameter", "Diameter", radius * 2, anchor=anchor, points=[sub(centre, radial), add(centre, radial)], kind="diameter")
            if data["type"] == "circle":
                result("circumference", "Circle circumference", 2 * math.pi * radius, anchor=anchor)
                notes.append("Circle circumference describes the full supporting circle; Edge length describes the selected trimmed edge.")
        elif data["kind"] not in ("vertex", "point"):
            notes.append("Radius and diameter are available only for circular edges or cylindrical faces.")
    else:
        a, b = descriptions
        calculation = BRepExtrema_DistShapeShape(selected[0][1], selected[1][1])  # computes in the constructor (L37)
        if calculation.IsDone() and calculation.NbSolution() > 0:
            p, q = xyz(calculation.PointOnShape1(1)), xyz(calculation.PointOnShape2(1))
            result("minimum_distance", "Minimum distance", calculation.Value(), points=[p, q], kind="distance")
            for index, axis in enumerate("xyz"):
                projected = list(p)
                projected[index] = q[index]
                result(f"delta_{axis}", f"Δ{axis.upper()}", q[index] - p[index], points=[p, projected], kind="delta")
            notes.append("XYZ deltas are signed from the first selection to the second using the displayed minimum-distance witness pair; equally close pairs can have different deltas.")
            if a["kind"] == b["kind"] == "vertex":
                result("vertex_distance", "Vertex distance", math.dist(p, q), points=[p, q], kind="distance")
        else:
            notes.append("Minimum distance is unavailable: original geometry calculation did not converge.")
        with_point = "point" in (a["kind"], b["kind"])
        if a["type"] == b["type"] == "circle":
            points = [a["centre"], b["centre"]]
            result("centre_distance", "Circle centre distance", math.dist(*points), points=points, kind="distance")
        elif a["type"] == b["type"] == "cylinder":
            points = list(closest_axes(a, b))
            result("axis_distance", "Cylinder axis distance", math.dist(*points), points=points, kind="distance")
            notes.append("Cylinder axis distance is the shortest distance between the infinite supporting axes, not the bounded cylinder faces.")
        elif not with_point:
            notes.append("Centre distance requires two circular edges; axis distance requires two cylindrical faces.")
        if with_point:
            notes.append("Angle is unavailable when A or B is a point: a point has no direction.")
        elif a["kind"] == b["kind"] and "direction" in a and "direction" in b:
            cosine = min(1.0, max(0.0, abs(dot(a["direction"], b["direction"]))))
            result("angle", "Angle", math.degrees(math.acos(cosine)), "deg", anchor=midpoint(a["anchor"], b["anchor"]), kind="angle")
        else:
            notes.append("Angle is available only between two straight edges or two planar faces; curved-entity angles are not approximated.")
    response = {"results": results, "entities": [{"kind": d["kind"], "type": d["type"], "anchor": d["anchor"]} for d in descriptions], "notes": notes}
    if any(item["id"] == "angle" for item in results):
        response["angleConvention"] = "Smaller unoriented angle (0–90°)"
    return response
