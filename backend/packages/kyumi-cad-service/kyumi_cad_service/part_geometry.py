"""Per-part exact snap points, pin directions and a durable topology digest.

Everything here reads the retained canonical B-rep of one part, in assembled
source-frame millimetres. The display mesh is never consulted.

Index spaces match the display bundle: edge arrays skip degenerate edges exactly
as the converter's entity map does; vertex arrays use canonical vertex order.
"""

import hashlib
import json
import math

from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.BRepLProp import BRepLProp_SLProps
from OCC.Core.GeomAbs import GeomAbs_Circle
from OCC.Core.GProp import GProp_GProps
from OCC.Core.BRepTools import breptools
from OCC.Core.BRepTopAdaptor import BRepTopAdaptor_FClass2d
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_REVERSED, TopAbs_VERTEX
from OCC.Core.TopExp import topexp
from OCC.Core.TopTools import TopTools_IndexedMapOfShape
from OCC.Core.TopoDS import topods
from OCC.Core.gp import gp_Pnt, gp_Pnt2d, gp_Vec, gp_Vec2d

from .geometry import OCCT_FAILURES, curve_on_face
from .references import circle_axis, trimmed_midpoint

# Changing the algorithm label or quantum deliberately changes every digest.
DIGEST_ALGORITHM = "kyumi-part-topology-v1"
QUANTUM_MM = 1e-4
# Unit normals summing to less than this are treated as cancelling (knife edges).
CANCELLED = 1e-6
# Relative first-derivative collapse that marks a singular surface point.
SINGULAR = 1e-8
# Samples per degenerate edge, and inward steps as fractions of the face's UV extent.
RING_SAMPLES = 8
STEPS = (1e-3, 1e-2, 5e-2)
UNSET = [None, None, None]


def index_map(shape, kind):
    items = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, kind, items)
    return items


def keys(items, cast):
    return [cast(items.FindKey(i)) for i in range(1, items.Size() + 1)]


def finite(values):
    values = [float(n) for n in values]
    return values if all(math.isfinite(n) for n in values) else None


def xyz(value):
    return finite([value.X(), value.Y(), value.Z()])


def quantum(value):
    """Integer multiples of QUANTUM_MM: no float repr or signed-zero noise."""
    if value is None or not math.isfinite(value):
        return None
    return int(round(value / QUANTUM_MM))


def quantised(values):
    return None if values is None else [quantum(n) for n in values]


def regular(surface, u, v):
    """False at singular parameters (cone apex, sphere pole, collapsed patch corner),
    where OCCT's limit normal depends on the approach direction and is meaningless."""
    point, along_u, along_v = gp_Pnt(), gp_Vec(), gp_Vec()
    surface.D1(u, v, point, along_u, along_v)
    a, b = along_u.Magnitude(), along_v.Magnitude()
    if not (math.isfinite(a) and math.isfinite(b)) or max(a, b) == 0 or min(a, b) <= SINGULAR * max(a, b):
        return False
    return along_u.Crossed(along_v).Magnitude() > SINGULAR * a * b


def oriented_normal(face, surface, u, v):
    if not regular(surface, u, v):
        return None
    props = BRepLProp_SLProps(surface, u, v, 1, 1e-9)
    if not props.IsNormalDefined():
        return None
    normal = props.Normal()
    if face.Orientation() == TopAbs_REVERSED:
        normal.Reverse()
    return xyz(normal)


def normal_at(face, surface, uv, target, tolerance):
    """Face normal at target, trusting the pcurve/vertex parameters only when they
    land on the target point; otherwise project the point onto the surface."""
    point = gp_Pnt(*target)
    if uv is not None and surface.Value(*uv).Distance(point) <= tolerance:
        return oriented_normal(face, surface, *uv)
    from OCC.Core.ShapeAnalysis import ShapeAnalysis_Surface  # rare path; keeps worker start-up lean

    analysis = ShapeAnalysis_Surface(BRep_Tool.Surface(face))
    projected = analysis.ValueOfUV(point, tolerance)
    if analysis.Gap() > max(tolerance, 1e-3):
        return None
    return oriented_normal(face, surface, projected.X(), projected.Y())


def edge_face_normal(edge, face, surface, parameter, target):
    try:
        uv = curve_on_face(edge, face).Value(parameter)
        uv = (uv.X(), uv.Y())
    except RuntimeError:
        uv = None
    return normal_at(face, surface, uv, target, max(1e-5, 2 * BRep_Tool.Tolerance(edge)))


def ends_at(edge, vertex):
    return any(not end.IsNull() and end.IsSame(vertex)
               for end in (topexp.FirstVertex(edge), topexp.LastVertex(edge)))


def vertex_parameter(vertex, edge):
    """The vertex's parameter on the edge. The binding answers [found, value], a list (harden-cad-conversion); when
    `found` is false the value means nothing, and the caller gets no value."""
    value = BRep_Tool.Parameter(vertex, edge)
    if isinstance(value, (tuple, list)):
        found, value = value[0], value[1]
        if not found:
            raise ValueError("The vertex is not on the edge")
    return value


def ring_normal(vertex, face, surface):
    """This face's normal at a singular vertex: the unit average of its normals just
    inside the face around the vertex, or None when too few samples are sound.

    With a degenerate edge of this face at the vertex (cone tip, sphere pole) the
    samples ring the whole degenerate pcurve, stepped into the face (classified in
    UV). Otherwise they sit a short step along each incident edge.
    """
    incident = [edge for edge in keys(index_map(face, TopAbs_EDGE), topods.Edge) if ends_at(edge, vertex)]
    degenerate = [edge for edge in incident if BRep_Tool.Degenerated(edge)]
    umin, umax, vmin, vmax = breptools.UVBounds(face)
    extent = (umax - umin, vmax - vmin)
    if not all(math.isfinite(n) and n > 0 for n in extent):
        return None
    samples = []
    if degenerate:
        classifier = BRepTopAdaptor_FClass2d(face, BRep_Tool.Tolerance(face))
        wanted = RING_SAMPLES * len(degenerate)
        for edge in degenerate:
            curve = curve_on_face(edge, face)
            first, last = curve.FirstParameter(), curve.LastParameter()
            for k in range(RING_SAMPLES):
                on_edge, tangent = gp_Pnt2d(), gp_Vec2d()
                curve.D1(first + (k + 0.5) * (last - first) / RING_SAMPLES, on_edge, tangent)
                # Perpendicular to the pcurve in UV normalised by the face's extent.
                du, dv = tangent.X() / extent[0], tangent.Y() / extent[1]
                length = math.hypot(du, dv)
                if not math.isfinite(length) or length == 0:
                    continue
                across = (-dv / length * extent[0], du / length * extent[1])
                normal = None
                for step in STEPS:
                    for sign in (1, -1):
                        u = on_edge.X() + sign * step * across[0]
                        v = on_edge.Y() + sign * step * across[1]
                        if classifier.Perform(gp_Pnt2d(u, v)) == TopAbs_IN:
                            normal = oriented_normal(face, surface, u, v)
                            break
                    if normal is not None:
                        break
                if normal is not None:
                    samples.append(normal)
        if len(samples) * 2 < wanted:
            return None
    else:
        for edge in incident:
            curve = curve_on_face(edge, face)
            first, last = curve.FirstParameter(), curve.LastParameter()
            at = vertex_parameter(vertex, edge)
            found = None
            for step in STEPS:
                for parameter in (at + step * (last - first), at - step * (last - first)):
                    if first <= parameter <= last:
                        uv = curve.Value(parameter)
                        found = oriented_normal(face, surface, uv.X(), uv.Y())
                        if found is not None:
                            break
                if found is not None:
                    break
            if found is None:
                return None
            samples.append(found)
    return average_direction(samples)


def vertex_face_normal(vertex, face, surface, target, tip):
    """This face's oriented normal at the vertex. A tip (the vertex ends a degenerate
    edge of this face) or a singular point uses ring_normal instead."""
    if not tip:
        try:
            uv = BRep_Tool.Parameters(vertex, face)
            uv = (uv.X(), uv.Y())
        except RuntimeError:
            uv = None
        normal = normal_at(face, surface, uv, target, max(1e-5, 2 * BRep_Tool.Tolerance(vertex)))
        if normal is not None:
            return normal
    return ring_normal(vertex, face, surface)


def average_direction(normals):
    """Normalised average of the adjacent faces' oriented unit normals."""
    normals = [normal for normal in normals if normal is not None]
    if not normals:
        return None
    total = [sum(axis) for axis in zip(*normals)]
    length = math.sqrt(sum(n * n for n in total))
    if not math.isfinite(length) or length < CANCELLED:
        return None
    return [n / length for n in total]


def safe_normal(compute, *args):
    try:
        return compute(*args)
    except OCCT_FAILURES:
        return None


def part_maps(solid):
    """The canonical maps of one part that both halves read: entities in MapShapes order, surfaces, and incidence."""
    face_map = index_map(solid, TopAbs_FACE)
    edge_map = index_map(solid, TopAbs_EDGE)
    vertex_map = index_map(solid, TopAbs_VERTEX)
    faces = keys(face_map, topods.Face)
    edges = keys(edge_map, topods.Edge)
    vertices = keys(vertex_map, topods.Vertex)
    surfaces = [BRepAdaptor_Surface(face) for face in faces]

    def indices(shape, kind, items):
        found = [items.FindIndex(item) - 1 for item in keys(index_map(shape, kind), lambda s: s)]
        if any(index < 0 for index in found):
            raise ValueError("Face topology is outside its part map")
        return found

    face_edges = [indices(face, TopAbs_EDGE, edge_map) for face in faces]
    face_vertices = [indices(face, TopAbs_VERTEX, vertex_map) for face in faces]
    edge_faces = [[] for _ in edges]
    vertex_faces = [[] for _ in vertices]
    # Per face, the vertices ending one of its degenerate edges (cone tips, poles).
    face_tips = [{vertex_map.FindIndex(end) - 1
                  for e in edge_list if BRep_Tool.Degenerated(edges[e])
                  for end in (topexp.FirstVertex(edges[e]), topexp.LastVertex(edges[e])) if not end.IsNull()}
                 for edge_list in face_edges]
    for face_index, (edge_list, vertex_list) in enumerate(zip(face_edges, face_vertices)):
        for edge_index in edge_list:
            edge_faces[edge_index].append(face_index)
        for vertex_index in vertex_list:
            vertex_faces[vertex_index].append(face_index)
    return dict(faces=faces, edges=edges, vertices=vertices, surfaces=surfaces, vertex_map=vertex_map,
                face_edges=face_edges, edge_faces=edge_faces, vertex_faces=vertex_faces, face_tips=face_tips)


def edge_ends(edge, vertex_map):
    """Oriented first/last vertex indices of an edge (-1 for none), as the reference service's start/end points."""
    return [-1 if end.IsNull() else vertex_map.FindIndex(end) - 1
            for end in (topexp.FirstVertex(edge, True), topexp.LastVertex(edge, True))]


def topology_signature(maps):
    """The digest signature's non-numeric half as flat integers: the counts; per face its surface type, orientation and
    edge indices; per edge its curve type (-1 when degenerate), degenerate flag, orientation and end vertices. Equal
    signatures pin the face, edge and vertex index incidence of two parts (per-definition-work-units guard 2)."""
    faces, edges, vertex_map = maps["faces"], maps["edges"], maps["vertex_map"]
    out = [len(faces), len(edges), len(maps["vertices"])]
    for face, surface, edge_list in zip(faces, maps["surfaces"], maps["face_edges"]):
        out += [int(surface.GetType()), int(face.Orientation()), len(edge_list), *edge_list]
    for edge in edges:
        degenerate = BRep_Tool.Degenerated(edge)
        out += [-1 if degenerate else int(BRepAdaptor_Curve(edge).GetType()), int(degenerate), int(edge.Orientation()),
                *edge_ends(edge, vertex_map)]
    return out


def part_exact(solid, maps=None):
    """The exact half of part_geometry: (snap entries without directions, topologyDigest, per-edge midpoints) where
    each midpoint entry is (parameter, point) for a non-degenerate edge, the directions half's evaluation point."""
    maps = maps or part_maps(solid)
    faces, edges, vertices, vertex_map = maps["faces"], maps["edges"], maps["vertices"], maps["vertex_map"]
    face_signatures = []
    for face, surface, edge_list in zip(faces, maps["surfaces"], maps["face_edges"]):
        props = GProp_GProps()
        brepgprop.SurfaceProperties(face, props)
        face_signatures.append([int(surface.GetType()), int(face.Orientation()), edge_list,
                                quantum(props.Mass()), quantised(xyz(props.CentreOfMass()))])

    midpoints, edge_vertices, circles, edge_signatures, middles = [], [], [], [], []
    display_index = 0
    for edge in edges:
        ends = edge_ends(edge, vertex_map)
        if BRep_Tool.Degenerated(edge):
            edge_signatures.append([-1, 1, int(edge.Orientation()), ends, None, None])
            continue
        curve = BRepAdaptor_Curve(edge)
        curve_type = int(curve.GetType())
        try:
            parameter, point, length = trimmed_midpoint(curve)
            middle = xyz(point)
        except OCCT_FAILURES:
            parameter, middle, length = None, None, None
        midpoints.extend(middle or UNSET)
        middles.append((parameter, middle))
        edge_vertices.extend(ends)
        if curve_type == GeomAbs_Circle:
            try:
                centre, axis, radius = circle_axis(edge, curve)
                centre, axis = xyz(centre), xyz(axis)
            except OCCT_FAILURES:
                centre = axis = radius = None
            if centre and axis and radius is not None and math.isfinite(radius):
                circles.append({"edge": display_index, "centre": centre, "axis": axis, "radius": radius})
        edge_signatures.append([curve_type, 0, int(edge.Orientation()), ends,
                                quantum(length), quantised(middle)])
        display_index += 1

    vertex_signatures = [quantised(xyz(BRep_Tool.Pnt(vertex))) for vertex in vertices]
    signature = {
        "algorithm": DIGEST_ALGORITHM,
        "quantumMm": repr(QUANTUM_MM),
        "counts": {"face": len(faces), "edge": len(edges), "vertex": len(vertices)},
        "faces": face_signatures,
        "edges": edge_signatures,
        "vertices": vertex_signatures,
    }
    digest = hashlib.sha256(
        json.dumps(signature, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    ).hexdigest()
    return {"edgeMidpoints": midpoints, "edgeVertices": edge_vertices, "edgeCircles": circles}, digest, middles


def part_directions(solid, maps=None, middles=None):
    """The directions half of part_geometry: (edgeDirections, vertexDirections), flat, UNSET where unavailable. Each
    edge's direction is evaluated at its exact midpoint parameter (`middles`, part_exact's, else computed here)."""
    maps = maps or part_maps(solid)
    faces, surfaces, edge_faces = maps["faces"], maps["surfaces"], maps["edge_faces"]
    edge_directions = []
    middle_of = iter(middles) if middles is not None else None
    for edge_index, edge in enumerate(maps["edges"]):
        if BRep_Tool.Degenerated(edge):
            continue
        curve = BRepAdaptor_Curve(edge)
        if middle_of is not None:
            parameter, middle = next(middle_of)
        else:
            try:
                parameter, point, _ = trimmed_midpoint(curve)
                middle = xyz(point)
            except OCCT_FAILURES:
                parameter, middle = None, None
        # Directions use the exact midpoint; the parameter middle only if it is unavailable.
        if parameter is None:
            parameter = (curve.FirstParameter() + curve.LastParameter()) / 2
        try:
            target = middle or xyz(curve.Value(parameter))
        except OCCT_FAILURES:
            target = None
        direction = None
        if target is not None:
            direction = average_direction([
                safe_normal(edge_face_normal, edge, faces[f], surfaces[f], parameter, target)
                for f in edge_faces[edge_index]])
        edge_directions.extend(direction or UNSET)

    vertex_directions = []
    for vertex_index, vertex in enumerate(maps["vertices"]):
        point = xyz(BRep_Tool.Pnt(vertex))
        direction = None
        if point is not None:
            direction = average_direction([
                safe_normal(vertex_face_normal, vertex, faces[f], surfaces[f], point, vertex_index in maps["face_tips"][f])
                for f in maps["vertex_faces"][vertex_index]])
        vertex_directions.extend(direction or UNSET)
    return edge_directions, vertex_directions


def part_geometry(solid):
    """Return (snapGeometry entry, topologyDigest) for one retained part: part_exact and part_directions merged."""
    maps = part_maps(solid)
    exact, digest, middles = part_exact(solid, maps)
    edge_directions, vertex_directions = part_directions(solid, maps, middles)
    snap = {
        "edgeMidpoints": exact["edgeMidpoints"],
        "edgeVertices": exact["edgeVertices"],
        "edgeDirections": edge_directions,
        "edgeCircles": exact["edgeCircles"],
        "vertexDirections": vertex_directions,
    }
    return snap, digest
