"""Per-definition work units (per-definition-work-units; plan S3.2, A.1; design Decisions 1-9, 12, 13 and 16), run in
two passes (convert-cad-view-before-index; plan §15, AUTHORING C2).

A unit is one part definition: the occurrences that share the first occurrence's TShape and orientation. The parent
(convert.py) writes every occurrence's retained BREP, then runs every unit twice, each pass on its own fresh reads:
  - the view pass (run_view_unit) makes what the picture needs and nothing else. Per unit, the cheap face-order
    invariant, on the first occurrence's retained BREP read afresh with its top location removed (the definition
    frame), never meshed. Per occurrence, on its own read: entity counts, degenerate-edge flags, exact vertices, the
    placement M and its edge polylines. Then the drawing, as the shipped converter draws it, with the user's steer
    that the viewer looks the same (D63): the unit's head (its first occurrence) is meshed as its own located read,
    exactly as the per-occurrence path did, so its display mesh is unchanged; every later occurrence is an instance of
    the head, {of: head, matrix: M_copy · M_head⁻¹}, when the view guards hold: both placements are rotations with a
    positive determinant over the full 3x3, and the copy's exact vertices and every one of its own edge polylines lie
    within 1e-6 mm of the head's moved by that matrix. A copy that fails one is drawn from its own read, as shipped.
    A read whose mesh still has an empty face after the mesher's two passes is retried before it is refused
    (repair-untessellated-cad-faces, tessellate()): never a read that meshes today, so no file that converts today
    changes by a byte.
    With a deviation sidecar asked for (restapi deliver-cad-deviation-sidecar), every occurrence drawn from its own
    read is measured on its tessellated read right after it is drawn (deviation.part_deviation, read-only on the
    mesh) into the record's optional `faceDeviationMm`, in canonical face order; an instance carries its head's;
  - the index pass (run_index_unit) makes everything measuring needs, on reads that are never meshed. The definition
    analysis, once: the definition frame's key from its bytes, the topology signature, the exact vertices and the pin
    directions. The occurrence step, per occurrence: sha256, fingerprints, the exact half of part_geometry (digest,
    snap points and circles), the topology signature and the fields the view pass also makes (counts, degenerate
    flags, exact vertices, placement). Its pin directions are the definition's turned by M when M is a rotation, the
    topology signature equals the definition's and the moved definition vertices fit its own (1e-6 mm); otherwise its
    own, as shipped. The classification (geometryClass and capEligible, from the validity check), once per unit
    (classify-cad-parts-once-per-definition): the head is classified on its own read, after its exact data; a copy
    takes the head's class when index_guard() answers None (both placements are rotations with a positive
    determinant, the topology signatures are equal and the copy's exact vertices fit the head's moved ones); any other
    copy is classified on its own read.
The copy guard an occurrence is recorded with is the first it fails in GUARDS order, as before: merged_guard() of the
two passes' answers, since only the topology-signature guard needs what the index pass makes. A copy the view pass
held as an instance whose topology signature then differs is drawn from its own read by redraw(), in the parent
(convert.py, design Decision 4).
Results are unit records (unit_record.py): numpy arrays and JSON values only. Assembly (convert.py) makes no kernel call.
Every value that reaches output is computed with element-wise IEEE arithmetic in a fixed order (plan §3, the
golden gate's lint): moving x is m00*x + m01*y + m02*z + m03, separate operations in that order, float32 last.
"""

import hashlib
import json
import os
from pathlib import Path

import numpy as np
from OCC.Core.BRep import BRep_Builder, BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Copy, BRepBuilderAPI_NurbsConvert
from OCC.Core.BRepLib import BRepLib_ToolTriangulatedShape
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh
from OCC.Core.BRepTools import breptools
from OCC.Core.Geom2d import Geom2d_Line
from OCC.Core.GeomAbs import GeomAbs_Cone, GeomAbs_Line
from OCC.Core.GeomAPI import GeomAPI_ProjectPointOnSurf
from OCC.Core.GeomLProp import GeomLProp_SLProps
from OCC.Core.gp import gp_Dir2d, gp_Identity, gp_Pnt, gp_Pnt2d, gp_PntMirror, gp_Scale, gp_Translation
from OCC.Core.Poly import Poly_Triangle, Poly_Triangulation
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_FORWARD, TopAbs_REVERSED, TopAbs_VERTEX
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import topods

from .deviation import part_deviation
from .geometry import OCCT_FAILURES, classify_geometry, edge_polyline, entities, file_digest, read_shape, rigid, topology
from .part_geometry import part_directions, part_exact, part_maps, topology_signature
from .unit_record import FACE_DEVIATION
from .xcaf_import import face_order_invariant

UNIT = "kyumi-defunit-1"  # the definition key's tag (M1 compares only keys of the same tag)
FIT_MM = 1e-6  # guards 3 and 4: the shipped repeat check's bound; the viewer draws Float32 (1.5e-5 mm on the drone)
# BRepMesh's own threads: on in the serial flow, as shipped (one part per call); a pool worker turns them off (row 22).
# The golden gate's "meshing serial" run variant proves the output does not depend on it (design Decision 6).
MESH_IN_PARALLEL = True
GUARDS = ("definition", "placement", "topology", "vertices", "edges")
# Today's refusals, raised for the lowest occurrence index (design Decision 16).
NOT_TESSELLATED = "A face could not be tessellated"
NO_FACES = "Retained part has no displayable faces"
# The retries of a face the mesher leaves empty (repair-untessellated-cad-faces, design Decisions 2 and 3).
SEAM_TILT = 1e-9  # a seam's 2D line runs along V up to rounding: the U of its unit direction is at most this
MESH_ALGO = "CSF_MeshAlgo"  # OCCT reads it whenever a mesher with the default 2D triangulator is made
EXACT_FAILURES = OCCT_FAILURES  # harden-cad-conversion, design Decision 2: every class OCCT errors arrive as
# The ladder for a face still empty after the retries (harden-cad-conversion, design Decision 5): (the linear
# deflection's factor, a NURBS copy). The first fresh copy of the face that meshes gives it its triangulation.
RESCUE_RUNGS = ((0.1, False), (1.0, True), (5.0, False))


def definition_key(definition_bytes, basis):
    """sha256 of the canonical JSON of the placement-free definition's bytes (written from a pristine, never meshed
    read) and the basis: settings, converter output version, kernel packages and builds, machine (design Decision 2)."""
    payload = {"unit": UNIT, "defSha256": hashlib.sha256(definition_bytes).hexdigest(), **basis}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def placement(shape):
    """The read-back placement of a shape as a 3x4 row-major float64 array (Transformation().Value(r, c))."""
    transform = shape.Location().Transformation()
    return np.array([[transform.Value(row, col) for col in range(1, 5)] for row in range(1, 4)], dtype=np.float64)


def determinant(m):
    """The determinant of the full 3x3 of a 3x4 matrix (never gp_Trsf.IsNegative(), which reads the scale only)."""
    a, b, c, d, e, f, g, h, i = (float(m[r, k]) for r in range(3) for k in range(3))
    return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)


def move_points(m, points):
    """(n,3) float64 points moved by the 3x4 m: x' = m00*x + m01*y + m02*z + m03, element-wise, in that order."""
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    out = np.empty_like(points)
    for row in range(3):
        out[:, row] = m[row, 0] * x + m[row, 1] * y + m[row, 2] * z + m[row, 3]
    return out


def move_directions(m, directions):
    """(n,3) float64 directions turned by the 3x3 of m and divided by their length; a NaN triple stays NaN."""
    x, y, z = directions[:, 0], directions[:, 1], directions[:, 2]
    out = np.empty_like(directions)
    for row in range(3):
        out[:, row] = m[row, 0] * x + m[row, 1] * y + m[row, 2] * z
    length = np.sqrt(out[:, 0] * out[:, 0] + out[:, 1] * out[:, 1] + out[:, 2] * out[:, 2])
    return out / length[:, None]


def rigid_inverse(m):
    """The inverse of a rigid 3x4 [R | t]: [Rᵀ | -Rᵀ·t], element-wise in a fixed order (no linalg)."""
    out = np.empty_like(m)
    for row in range(3):
        for col in range(3):
            out[row, col] = m[col, row]
        out[row, 3] = -(m[0, row] * m[0, 3] + m[1, row] * m[1, 3] + m[2, row] * m[2, 3])
    return out


def compose(a, b):
    """a · b of two 3x4 affine matrices (the implicit last row 0 0 0 1), element-wise in a fixed order."""
    out = np.empty_like(a)
    for row in range(3):
        for col in range(4):
            out[row, col] = a[row, 0] * b[0, col] + a[row, 1] * b[1, col] + a[row, 2] * b[2, col]
        out[row, 3] = out[row, 3] + a[row, 3]
    return out


def proper(m):
    """A rotation (orthonormal rows within 1e-9, as convert.rigid) with a positive determinant of its full 3x3."""
    return rigid(m.reshape(-1).tolist()) and determinant(m) > 0


def bake(drawing, matrix):
    """An instance's drawn arrays exactly as the display decoder bakes them from its head's Float32 arrays: each point
    m0*x + m1*y + m2*z + m3 (directions without m3) in float64, then Float32; connectivity is the head's."""
    m = matrix.reshape(4, 4)
    moved = {}
    for key, point in (("vertices", True), ("normals", False), ("edges", True)):
        values = drawing[key].astype(np.float64).reshape(-1, 3)
        x, y, z = values[:, 0], values[:, 1], values[:, 2]
        out = np.empty_like(values)
        for row in range(3):
            out[:, row] = m[row, 0] * x + m[row, 1] * y + m[row, 2] * z
            if point:
                out[:, row] = out[:, row] + m[row, 3]
        moved[key] = out.astype(np.float32).reshape(-1)
    return {**drawing, **moved}


def triples(values):
    """A flat list with None triples (UNSET) as an (n,3) float64 array with NaN triples."""
    return np.array([np.nan if value is None else value for value in values], dtype=np.float64).reshape(-1, 3)


def unset(array):
    """An (n,3) float64 array back to a flat list of Python floats, NaN triples as None (G1: never 0)."""
    return [None if value != value else value for value in array.reshape(-1).tolist()]


def within(a, b):
    """Every coordinate of a within FIT_MM of b; written as 'not beyond', so a NaN never passes."""
    return a.shape == b.shape and not bool((np.abs(a - b) > FIT_MM).any() or np.isnan(a).any() or np.isnan(b).any())


def fingerprint_arrays(fingerprints):
    """geometry.topology() as arrays for a unit record (cheap to write and read): per kind, bounds (n,6) float64 and
    [type, orientation] (n,2) integers. fingerprint_dicts() gives back the very same values."""
    return {kind: {"bounds": np.array([item["bounds"] for item in items], dtype=np.float64).reshape(-1, 6),
                   "kinds": np.array([[item["type"], item["orientation"]] for item in items], dtype=np.int64).reshape(-1, 2)}
            for kind, items in fingerprints.items()}


def fingerprint_dicts(arrays):
    """The manifest's `topology` value (geometry.fingerprint's key order) from fingerprint_arrays()."""
    return {kind: [{"bounds": bounds, "type": shape_type, "orientation": orientation}
                   for bounds, (shape_type, orientation) in zip(value["bounds"].tolist(), value["kinds"].tolist())]
            for kind, value in arrays.items()}


def triangulated(shape):
    return all(BRep_Tool.Triangulation(topods.Face(item), TopLoc_Location()) is not None
               for item in entities(shape, TopAbs_FACE))


def tessellate(shape, linear, angular):
    """One meshing pass (the constructor performs it) and one more only when a face has no triangulation: since OCCT
    7.6 a second pass reuses every consistent triangulation, so it only retries the failed faces (design Decision 6).
    A part that still has an empty face then is not refused yet: retry_empty_faces() (repair-untessellated-cad-faces).
    True when every face has a triangulation."""
    mesher = BRepMesh_IncrementalMesh(shape, linear, False, angular, MESH_IN_PARALLEL)
    if triangulated(shape):
        return True
    mesher.Perform()
    return triangulated(shape) or retry_empty_faces(shape, linear, angular)


def exact_seams(shape):
    """Gives the seam of every cone face without a triangulation its exact direction; True when a seam was changed.
    OCCT 7.9.3's mesher splits a cone's straight seam (BRepMesh_ModelPreProcessor) and tells the seam's two 2D lines
    apart by evaluating one at its first parameter, which for an unbounded line is -2e100: a direction one rounding
    step off the V axis, as OCCT's own STEP reader builds it for a file without pcurves, puts that point on the wrong
    side, the two are swapped and the face gets no triangles. A seam whose two lines run along V within SEAM_TILT gets
    the same lines with the direction exactly (0, +-1), each through its own point at the edge's first parameter.
    In memory only: the retained BREP is already written, and this read is the view pass's own. The 2D lines are read
    and written through the surface and its location, since the face overloads disagree on a reversed face."""
    changed, builder = False, BRep_Builder()
    for item in entities(shape, TopAbs_FACE):
        face = topods.Face(item)
        location = TopLoc_Location()
        if BRep_Tool.Triangulation(face, location) is not None or BRepAdaptor_Surface(face).GetType() != GeomAbs_Cone:
            continue
        surface = BRep_Tool.Surface(face, location)
        for edge_item in entities(face, TopAbs_EDGE):
            edge = topods.Edge(edge_item)
            if not BRep_Tool.IsClosed(edge, face) or BRepAdaptor_Curve(edge).GetType() != GeomAbs_Line:
                continue
            forward = topods.Edge(edge.Oriented(TopAbs_FORWARD))
            lines, tilted = [], False
            for oriented in (forward, topods.Edge(edge.Oriented(TopAbs_REVERSED))):
                curve, first, _ = BRep_Tool.CurveOnSurface(oriented, surface, location)
                if curve is None or curve.DynamicType().Name() != "Geom2d_Line":
                    break
                line = Geom2d_Line.DownCast(curve)
                direction = line.Direction()
                if abs(direction.X()) > SEAM_TILT:
                    break
                tilted = tilted or direction.X() != 0.0
                lines.append(Geom2d_Line(gp_Pnt2d(curve.Value(first).X(), line.Location().Y()),
                                         gp_Dir2d(0.0, 1.0 if direction.Y() > 0 else -1.0)))
            if len(lines) == 2 and tilted:
                builder.UpdateEdge(forward, lines[0], lines[1], surface, location, BRep_Tool.Tolerance(edge))
                changed = True
    return changed


def retry_empty_faces(shape, linear, angular):
    """Up to two more passes for a part that still has a face without a triangulation after the mesher's own two
    (design Decisions 1 to 4), so never for a part that meshes today. Each pass reuses every consistent triangulation,
    so it meshes only the empty faces, on the boundary points their neighbours already use:
      1. after exact_seams() changed a seam;
      2. with OCCT's other 2D triangulator (Delabella), which copes with a boundary whose chords cross in a loop
         smaller than the mesher's self-intersection check looks at. pythonocc does not wrap the mesher's parameter
         block, so the triangulator is chosen through the variable OCCT reads when a mesher is made, set for that one
         call and put back; a build is one process (a pool worker is its own), and nothing else meshes in it meanwhile.
    Then, for a face still empty, the ladder (rescue_empty_faces; harden-cad-conversion). True when every face has a
    triangulation; a part with a face that is still empty is refused as before."""
    if exact_seams(shape):
        BRepMesh_IncrementalMesh(shape, linear, False, angular, MESH_IN_PARALLEL)
        if triangulated(shape):
            return True
    before = os.environ.get(MESH_ALGO)
    os.environ[MESH_ALGO] = "delabella"
    try:
        BRepMesh_IncrementalMesh(shape, linear, False, angular, MESH_IN_PARALLEL)
    finally:
        if before is None:
            del os.environ[MESH_ALGO]
        else:
            os.environ[MESH_ALGO] = before
    if triangulated(shape):
        return True
    rescue_empty_faces(shape, linear, angular)
    return triangulated(shape)


def rescue_empty_faces(shape, linear, angular):
    """Gives each face of `shape` still without a triangulation, in canonical order, the triangulation of the first
    fresh copy of it that meshes, down RESCUE_RUNGS (harden-cad-conversion, design Decision 5); a rung that raises is
    skipped. Runs only after retry_empty_faces' own passes, so never for a part that meshes today. Only this read's
    faces change: the retained B-rep was written before."""
    builder = BRep_Builder()
    for item in entities(shape, TopAbs_FACE):
        face = topods.Face(item)
        if BRep_Tool.Triangulation(face, TopLoc_Location()) is not None:
            continue
        for scale, nurbs in RESCUE_RUNGS:
            try:
                triangulation = copy_triangulation(face, linear * scale, angular, nurbs)
            except OCCT_FAILURES:
                triangulation = None
            if triangulation is not None:
                builder.UpdateFace(face, triangulation)
                break


def copy_triangulation(face, linear, angular, nurbs):
    """The triangulation of a fresh copy of `face` meshed at `linear` (the mesher's threads off), in the face's own
    frame (a copy keeps its location), or None when the copy gets no triangles. A plain copy has the face's surface
    and parametrisation, so its triangulation, UV nodes included, is the face's own. A NURBS copy has another
    parametrisation: its triangulation is rebuilt without UV nodes, its triangles turned to the face's own surface."""
    copy = BRepBuilderAPI_Copy(face).Shape()
    breptools.Clean(copy)
    if nurbs:
        copy = BRepBuilderAPI_NurbsConvert(copy, True).Shape()
        breptools.Clean(copy)
    BRepMesh_IncrementalMesh(copy, linear, False, angular, False)
    faces = entities(copy, TopAbs_FACE)
    if len(faces) != 1:
        return None
    triangulation = BRep_Tool.Triangulation(topods.Face(faces[0]), TopLoc_Location())
    if triangulation is None or triangulation.NbTriangles() == 0:
        return None
    if nurbs:
        turn = winding(face, triangulation)
        if turn == 0:  # which way it faces cannot be told: this rung gives nothing
            return None
        triangulation = without_uv(triangulation, flip=turn < 0)
    return triangulation


def winding(face, triangulation):
    """+1 when the triangulation's largest triangle faces the way of `face`'s own surface normal where its centroid
    projects, -1 when against, 0 when unknown; both in the face's own frame."""
    surface = BRep_Tool.Surface(topods.Face(face.Located(TopLoc_Location())))
    best, best_area = None, 0.0
    for index in range(1, triangulation.NbTriangles() + 1):
        a, b, c = triangulation.Triangle(index).Get()
        p, q, r = (triangulation.Node(n) for n in (a, b, c))
        u = (q.X() - p.X(), q.Y() - p.Y(), q.Z() - p.Z())
        v = (r.X() - p.X(), r.Y() - p.Y(), r.Z() - p.Z())
        normal = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
        area = normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]  # exact arithmetic (golden lint)
        if area > best_area:
            centroid = [(p.Coord(k) + q.Coord(k) + r.Coord(k)) / 3 for k in (1, 2, 3)]
            best, best_area = (normal, centroid), area
    if best is None:
        return 0
    projector = GeomAPI_ProjectPointOnSurf(gp_Pnt(*best[1]), surface)
    if not projector.IsDone() or projector.NbPoints() == 0:
        return 0
    u, v = projector.LowerDistanceParameters()
    props = GeomLProp_SLProps(surface, u, v, 1, 1e-9)
    if not props.IsNormalDefined():
        return 0
    along = props.Normal()
    dot = best[0][0] * along.X() + best[0][1] * along.Y() + best[0][2] * along.Z()
    return 1 if dot > 0 else -1


def without_uv(triangulation, flip):
    """`triangulation` rebuilt without UV nodes (normals are then averaged from its triangles), with two columns of each
    triangle swapped when `flip`."""
    out = Poly_Triangulation(triangulation.NbNodes(), triangulation.NbTriangles(), False)
    out.Deflection(triangulation.Deflection())
    for index in range(1, triangulation.NbNodes() + 1):
        out.SetNode(index, triangulation.Node(index))
    for index in range(1, triangulation.NbTriangles() + 1):
        a, b, c = triangulation.Triangle(index).Get()
        out.SetTriangle(index, Poly_Triangle(a, c, b) if flip else Poly_Triangle(a, b, c))
    return out


def _transform_points(transform, points):
    """Points moved by a face location exactly as gp_Pnt::Transformed does: by form; otherwise the scale-free matrix
    (left to right), then the scale when it is not 1, then the translation."""
    form = transform.Form()
    if form == gp_Identity:
        return points
    shift = transform.TranslationPart()
    shift = (shift.X(), shift.Y(), shift.Z())
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    out = np.empty_like(points)
    if form == gp_Translation:
        for row in range(3):
            out[:, row] = points[:, row] + shift[row]
        return out
    scale = transform.ScaleFactor()
    if form == gp_Scale:
        for row in range(3):
            out[:, row] = points[:, row] * scale + shift[row]
        return out
    if form == gp_PntMirror:
        for row in range(3):
            out[:, row] = -points[:, row] + shift[row]
        return out
    part = transform.HVectorialPart()
    m = [[part.Value(row, col) for col in range(1, 4)] for row in range(1, 4)]
    for row in range(3):
        out[:, row] = m[row][0] * x + m[row][1] * y + m[row][2] * z
        if scale != 1.0:
            out[:, row] = out[:, row] * scale
        out[:, row] = out[:, row] + shift[row]
    return out


def _transform_normals(transform, normals):
    """Unit normals turned by a face location as gp_Dir::Transformed does: unchanged by a translation, reversed by a
    point mirror or a negative scale, otherwise turned by the scale-free matrix (and reversed for a negative scale)."""
    form = transform.Form()
    if form in (gp_Identity, gp_Translation):
        return normals
    if form == gp_PntMirror or (form == gp_Scale and transform.ScaleFactor() < 0):
        return -normals
    if form == gp_Scale:
        return normals
    part = transform.HVectorialPart()
    m = [[part.Value(row, col) for col in range(1, 4)] for row in range(1, 4)]
    x, y, z = normals[:, 0], normals[:, 1], normals[:, 2]
    out = np.empty_like(normals)
    for row in range(3):
        out[:, row] = m[row][0] * x + m[row][1] * y + m[row][2] * z
    # gp_Dir::Transform divides by the modulus again after the matrix (bit-exact with it on amd64).
    out = out / np.sqrt(out[:, 0] * out[:, 0] + out[:, 1] * out[:, 1] + out[:, 2] * out[:, 2])[:, None]
    return -out if transform.ScaleFactor() < 0 else out


def extract_mesh(shape):
    """The drawing mesh of a tessellated part in the part's own frame, by bulk extraction (design Decision 8): exact
    surface normals first, then Map{Node,Normal,Triangle}Array. Face locations are applied, reversed faces negate their
    normals and swap two triangle columns, empty faces are kept. None when a face has no triangulation."""
    vertices, normals, triangles, per_face, face_types, offset = [], [], [], [], [], 0
    for item in entities(shape, TopAbs_FACE):
        face = topods.Face(item)
        location = TopLoc_Location()
        tri = BRep_Tool.Triangulation(face, location)
        if tri is None:
            return None
        reversed_face = face.Orientation() == TopAbs_REVERSED
        count = tri.NbNodes()
        if count:
            BRepLib_ToolTriangulatedShape.ComputeNormals(face, tri)
            transform = location.Transformation()
            vertices.append(_transform_points(transform, tri.MapNodeArray().to_numpy_array().reshape(-1, 3)))
            normal = tri.MapNormalArray().to_numpy_array().reshape(-1, 3).astype(np.float64)
            # As gp_Dir(Poly_Triangulation::Normal) does: divide by the length, computed in double precision.
            normal = normal / np.sqrt(normal[:, 0] * normal[:, 0] + normal[:, 1] * normal[:, 1]
                                      + normal[:, 2] * normal[:, 2])[:, None]
            normal = _transform_normals(transform, normal)
            normals.append(-normal if reversed_face else normal)
            if tri.NbTriangles():
                faces = tri.MapTriangleArray().to_numpy_array().reshape(-1, 3) + (offset - 1)
                triangles.append(faces[:, [0, 2, 1]] if reversed_face else faces)
        per_face.append(tri.NbTriangles())
        face_types.append(int(BRepAdaptor_Surface(face).GetType()))
        offset += count
    empty3 = np.empty((0, 3), dtype=np.float64)
    return {"vertices": np.concatenate(vertices) if vertices else empty3,
            "normals": np.concatenate(normals) if normals else empty3,
            "triangles": np.concatenate(triangles).astype(np.int64) if triangles else np.empty((0, 3), dtype=np.int64),
            "trianglesPerFace": np.array(per_face, dtype=np.int64), "faceTypes": np.array(face_types, dtype=np.int64)}


def edge_polylines(shape, linear):
    """Every non-degenerate edge's polyline in canonical order (edge_polyline: what is drawn and what the point
    service re-samples for its on-edge tolerance): {points (P,3) float64, counts, types}."""
    points, counts, types = [], [], []
    for item in entities(shape, TopAbs_EDGE):
        edge = topods.Edge(item)
        if BRep_Tool.Degenerated(edge):
            continue
        curve, _, polyline = edge_polyline(edge, linear)
        points.extend(polyline)
        counts.append(len(polyline))
        types.append(int(curve.GetType()))
    return {"points": np.array(points, dtype=np.float64).reshape(-1, 3), "counts": np.array(counts, dtype=np.int64),
            "types": np.array(types, dtype=np.int64)}


def segments(points, counts):
    """The display's edge array: each polyline's consecutive point pairs, start then end, as the shipped loop wrote."""
    starts = []
    first = 0
    for count in counts.tolist():
        starts.extend(range(first, first + count - 1))
        first += count
    starts = np.array(starts, dtype=np.int64)
    out = np.empty((2 * len(starts), 3), dtype=points.dtype)
    out[0::2] = points[starts]
    out[1::2] = points[starts + 1]
    return out


def drawing_arrays(mesh, edges):
    """The shape arrays of one drawn part from its mesh and polylines: vertices, normals and edge points as Float32,
    connectivity as integers."""
    return {"vertices": mesh["vertices"].astype(np.float32).reshape(-1),
            "normals": mesh["normals"].astype(np.float32).reshape(-1),
            "triangles": mesh["triangles"].astype(np.uint32).reshape(-1),
            "edges": segments(edges["points"], edges["counts"]).astype(np.float32).reshape(-1),
            "triangles_per_face": mesh["trianglesPerFace"], "segments_per_edge": edges["counts"] - 1,
            "face_types": mesh["faceTypes"], "edge_types": edges["types"]}


def analyze_definition(path, basis, face_order=True):
    """The definition analysis of one unit (design Decision 2): a record of its key, topology signature, face-order
    invariant, exact vertices and directions, all in the definition frame, from a read that is never meshed. `failed`
    names what could not be made (its occurrences then use their own directions); `directionsFailed` sends only the
    directions there. With `face_order` false the invariant is left out: the view pass makes it, once per unit
    (convert-cad-view-before-index), and the parent puts it into the definition record."""
    definition = read_shape(path).Located(TopLoc_Location())  # its own read; never an occurrence step's object
    record = {"kind": "definition", "key": definition_key(breptools.WriteToString(definition).encode(), basis)}
    if face_order:
        record["faceOrder"] = face_order_invariant(definition)
    record["failed"], record["directionsFailed"] = None, False
    try:
        maps = part_maps(definition)
        record["signature"] = np.array(topology_signature(maps), dtype=np.int64)
    except EXACT_FAILURES:
        record["failed"] = "topology"
        return record
    record["vertices"] = np.array([[point.X(), point.Y(), point.Z()] for point in
                                   (BRep_Tool.Pnt(topods.Vertex(item)) for item in entities(definition, TopAbs_VERTEX))],
                                  dtype=np.float64).reshape(-1, 3)
    try:
        edge_directions, vertex_directions = part_directions(definition, maps)
        record["directions"] = {"edge": triples(edge_directions), "vertex": triples(vertex_directions)}
    except EXACT_FAILURES:
        record["directionsFailed"] = True
    return record


# What both passes read from an occurrence: the view pass draws and guards with these, the index pass builds the
# manifest and guards with them, and the parent checks that the two passes agree on every one, bit for bit.
BOTH_PASSES = ("faces", "edges", "degenerate", "objVertices", "placement")


def shape_fields(solid):
    """An occurrence's BOTH_PASSES fields from its read: face and edge counts, the degenerate edges' canonical
    indices, the exact vertices and the placement."""
    edges = entities(solid, TopAbs_EDGE)
    return {"faces": len(entities(solid, TopAbs_FACE)),
            "edges": len(edges),
            "degenerate": np.array([i for i, item in enumerate(edges) if BRep_Tool.Degenerated(topods.Edge(item))],
                                   dtype=np.int64),
            "objVertices": np.array([[point.X(), point.Y(), point.Z()] for point in
                                     (BRep_Tool.Pnt(topods.Vertex(item)) for item in entities(solid, TopAbs_VERTEX))],
                                    dtype=np.float64).reshape(-1, 3),
            "placement": placement(solid)}


def analyze_occurrence(index, path, linear, classify=True):
    """The occurrence step (design Decision 4): the shipped exact sequence on the occurrence's own fresh read, which is
    never tessellated here, plus what the guards need. The live read is returned beside the record; the record holds
    arrays and JSON values only. With `classify` false the validity check is left out and the record has no
    `geometryClass` and `capEligible`: run_index_unit, which calls it so for every occurrence, sets them
    (classify-cad-parts-once-per-definition, convert-cad-view-before-index)."""
    solid = read_shape(path)
    record = {"kind": "occurrence", "index": index, "sha256": file_digest(Path(path)),
              "topology": fingerprint_arrays(topology(solid))}
    if classify:
        record["geometryClass"], record["capEligible"] = classify_geometry(solid)
    maps = middles = None
    try:
        maps = part_maps(solid)
        exact, record["digest"], middles = part_exact(solid, maps)
        record["snap"] = {"edgeMidpoints": triples(exact["edgeMidpoints"]),
                          "edgeVertices": np.array(exact["edgeVertices"], dtype=np.int64),
                          "edgeCircles": exact["edgeCircles"]}
    except EXACT_FAILURES:  # costs this part its snaps and digest, never the import (as shipped)
        record["digest"], record["snap"] = None, None
    try:
        record["signature"] = np.array(topology_signature(maps), dtype=np.int64) if maps is not None else None
    except EXACT_FAILURES:
        record["signature"] = None
    record.update(shape_fields(solid))
    return record, solid, maps, middles


def definition_fit(definition, occurrence):
    """Whether the occurrence's pin directions may be the definition's turned by its placement: None, or the first check
    that fails (the definition, the placement, the topology signature, the moved definition vertices)."""
    if definition["failed"] or definition["directionsFailed"]:
        return "definition"
    m = occurrence["placement"]
    if not proper(m):
        return "placement"
    if occurrence["signature"] is None or not np.array_equal(occurrence["signature"], definition["signature"]):
        return "topology"
    if not within(move_points(m, definition["vertices"]), occurrence["objVertices"]):
        return "vertices"
    return None


def view_guard(head, head_polylines, occurrence, polylines):
    """The copy guards the view pass tests (convert-cad-view-before-index, design Decision 3): every guard but the
    topology signature, which needs the index pass's topology maps. The first one an occurrence fails against its
    unit's head, or None: `head` drawn without a refusal; both placements rotations with a positive determinant over
    the full 3x3; the copy's exact vertices and each of its own edge polylines within 1e-6 mm of the head's moved by
    M_copy · M_head⁻¹ (equal point counts). The vertex and edge tests are safe without the signature test: `within`
    compares the shapes first."""
    if head["drawing"] is None:
        return "definition"
    if not (proper(head["placement"]) and proper(occurrence["placement"])):
        return "placement"
    m = compose(occurrence["placement"], rigid_inverse(head["placement"]))
    if not within(move_points(m, head["objVertices"]), occurrence["objVertices"]):
        return "vertices"
    if (polylines is None or head_polylines is None or not np.array_equal(polylines["counts"], head_polylines["counts"])
            or not within(move_points(m, head_polylines["points"]), polylines["points"])):
        return "edges"
    return None


def index_guard(head, occurrence):
    """The copy guards the index pass tests, none of which concerns the drawing (design Decision 3): both placements
    rotations with a positive determinant, equal topology signatures, the copy's exact vertices within 1e-6 mm of the
    head's moved by M_copy · M_head⁻¹. The first one an occurrence fails against its unit's head, or None: the copy is
    then the head's shape, moved, and takes its class (classify-cad-parts-once-per-definition)."""
    if not (proper(head["placement"]) and proper(occurrence["placement"])):
        return "placement"
    if (occurrence["signature"] is None or head["signature"] is None
            or not np.array_equal(occurrence["signature"], head["signature"])):
        return "topology"
    m = compose(occurrence["placement"], rigid_inverse(head["placement"]))
    if not within(move_points(m, head["objVertices"]), occurrence["objVertices"]):
        return "vertices"
    return None


def merged_guard(view, index):
    """The guard a copy is recorded with, from its two passes' answers: the earlier in GUARDS order, None when both
    are None. For every combination that is the first guard the copy fails in GUARDS order (design Decision 3)."""
    failed = [answer for answer in (view, index) if answer is not None]
    return min(failed, key=GUARDS.index) if failed else None


def guard(head, head_polylines, occurrence, polylines):
    """The first copy guard an occurrence fails against its unit's head, or None when it may be drawn as an instance
    of the head (design Decision 3, as built): `head` drawn without a refusal; both placements rotations with a
    positive determinant over the full 3x3; equal topology signatures; the copy's exact vertices and each of its own
    edge polylines within 1e-6 mm of the head's moved by M_copy · M_head⁻¹ (equal point counts). The two passes each
    test their own guards; this is their composition, for records that hold what both passes make."""
    return merged_guard(view_guard(head, head_polylines, occurrence, polylines), index_guard(head, occurrence))


def instance_matrix(head, occurrence):
    """M_copy · M_head⁻¹ as the display's row-major 4x4 (16 float64), element-wise."""
    m = compose(occurrence["placement"], rigid_inverse(head["placement"]))
    return np.concatenate([m.reshape(-1), np.array([0.0, 0.0, 0.0, 1.0])])


def shipped_drawing(solid, linear, angular, polylines):
    """An occurrence drawn from its own read as the shipped converter draws it: (drawing arrays, refusal or None)."""
    if not tessellate(solid, linear, angular):
        return None, NOT_TESSELLATED
    if polylines is None:
        polylines = edge_polylines(solid, linear)  # raises the shipped sampling refusal again
    mesh = extract_mesh(solid)
    if not len(mesh["triangles"]):
        return None, NO_FACES
    return drawing_arrays(mesh, polylines), None


def view_occurrence(index, path, linear):
    """What the picture needs of one occurrence before it is drawn, on its own fresh read: (its view record with the
    BOTH_PASSES fields, the live read, its edge polylines, or None when an edge cannot be sampled)."""
    solid = read_shape(path)
    record = {"kind": "view", "index": index, **shape_fields(solid)}
    try:
        polylines = edge_polylines(solid, linear)
    except ValueError:
        polylines = None
    return record, solid, polylines


def draw_from_own_read(record, solid, linear, angular, polylines, measure_deviation):
    """Draws an occurrence from its own read into its view record, as the shipped converter draws it: `drawing`, or a
    shipped `refusal` for assembly to raise in source order; with `measure_deviation`, the drawn mesh's
    `faceDeviationMm` (read-only on the mesh: one value per canonical face, NaN where not measured). The view pass
    uses it for a unit's head and for a copy that fails a view guard, and redraw() for a copy the index pass refuses."""
    try:
        record["drawing"], record["refusal"] = shipped_drawing(solid, linear, angular, polylines)
    except ValueError as error:
        record["refusal"] = str(error)
    if measure_deviation and record["drawing"] is not None:
        record[FACE_DEVIATION] = part_deviation(solid)


def run_view_unit(task):
    """The view pass of one unit (convert-cad-view-before-index, design Decisions 2, 3 and 10): {"paths": [(index,
    path), ...] in source order, "linear", "angular"} -> (the view definition record, the view records). The
    definition record holds the face-order invariant, made on its own placement-free read. The first occurrence is the
    head, drawn from its own read; each later one is an instance of it (`instanceOf`, `instanceMatrix`) or, failing a
    view guard (`guard`), drawn from its own read. A shipped refusal is recorded (`refusal`) for assembly to raise in
    source order; other exceptions propagate with their own class (Decision 16). With `"deviation": True` in the task,
    each record drawn from its own read also holds `faceDeviationMm` (deliver-cad-deviation-sidecar). No
    classification, snap data, digest, pin direction, fingerprint or topology signature is made here: those are the
    index pass's."""
    linear, angular = task["linear"], task["angular"]
    measure_deviation = bool(task.get("deviation"))
    occurrences = task["paths"]
    definition = {"kind": "viewDefinition",
                  "faceOrder": face_order_invariant(read_shape(occurrences[0][1]).Located(TopLoc_Location()))}
    records, head, head_polylines = [], None, None
    for index, path in occurrences:
        record, solid, polylines = view_occurrence(index, path, linear)
        record["guard"] = None if head is None else view_guard(head, head_polylines, record, polylines)
        record["drawing"] = record["refusal"] = record["instanceOf"] = record["instanceMatrix"] = None
        if head is not None and record["guard"] is None:
            record["instanceOf"], record["instanceMatrix"] = head["index"], instance_matrix(head, record)
        else:
            # The head, or a copy that failed a view guard: meshed as its own located read, as shipped.
            draw_from_own_read(record, solid, linear, angular, polylines, measure_deviation)
        if head is None:
            head, head_polylines = record, polylines
        records.append(record)
    return definition, records


def redraw(index, path, linear, angular, measure_deviation=False):
    """A copy the view pass held as an instance, drawn from its own fresh read after all (design Decision 4: the
    index pass found its topology signature different from its head's): the view record of a copy that fails a guard,
    without the guard, which the parent has from the merge."""
    record, solid, polylines = view_occurrence(index, path, linear)
    record["drawing"] = record["refusal"] = record["instanceOf"] = record["instanceMatrix"] = None
    draw_from_own_read(record, solid, linear, angular, polylines, measure_deviation)
    return record


def run_index_unit(task, tick=None):
    """The index pass of one unit (convert-cad-view-before-index, design Decisions 2, 3 and 6): {"paths": [(index,
    path), ...] in source order, "linear", "basis", "sizes"} -> (the definition record without its face-order
    invariant, the occurrence records), on reads that are never meshed. Every occurrence's record is
    analyze_occurrence's (called with `classify=False`), plus its pin directions, its `indexGuard` against the unit's
    head (index_guard; None for the head) and its class. The validity check runs once per unit
    (classify-cad-parts-once-per-definition): the head is classified on its own read, after its exact data; a copy
    takes the head's `geometryClass` and `capEligible` when its `indexGuard` is None, and is otherwise classified on
    its own read. Exceptions propagate with their own class (Decision 16).
    `tick(weight, parts)`, when given, is called at each finished work item with the item's weight and the parts it
    completes: the head's size (`sizes[0]`, its retained BREP's bytes) after the definition analysis, after the head's
    exact data and directions, and after the head's classification, which completes the head; then each copy's size
    after its record, which completes that copy. The weights add up to the unit's weight (convert.unit_weight)."""
    linear = task["linear"]
    occurrences = task["paths"]
    sizes = task["sizes"] if tick is not None else None
    definition = analyze_definition(occurrences[0][1], task["basis"], face_order=False)
    if tick is not None:
        tick(sizes[0], 0)
    records, head = [], None
    for position, (index, path) in enumerate(occurrences):
        # Looked up on this module at every call, with the part index first: the golden suite's tie recorder wraps it.
        record, solid, maps, middles = analyze_occurrence(index, path, linear, classify=False)
        if definition_fit(definition, record) is None:
            directions = definition["directions"]
            record["directions"] = {"edge": move_directions(record["placement"], directions["edge"]),
                                    "vertex": move_directions(record["placement"], directions["vertex"])}
        elif record["snap"] is not None:
            try:  # the shipped evaluation, on this read with its own maps and midpoints
                edge_directions, vertex_directions = part_directions(solid, maps, middles)
                record["directions"] = {"edge": triples(edge_directions), "vertex": triples(vertex_directions)}
            except EXACT_FAILURES:
                record["directions"] = None
        else:
            record["directions"] = None
        if head is None:
            record["indexGuard"] = None
            if tick is not None:
                tick(sizes[0], 0)
            # The check only reads the shape, so its place after the exact data does not change its answer.
            record["geometryClass"], record["capEligible"] = classify_geometry(solid)
            head = record
        else:
            record["indexGuard"] = index_guard(head, record)
            if record["indexGuard"] is None:
                # Placement, topology and vertices fit the head: the copy is the head's shape, moved, and takes its
                # class. Any other copy is checked itself, on its own read.
                record["geometryClass"], record["capEligible"] = head["geometryClass"], head["capEligible"]
            else:
                record["geometryClass"], record["capEligible"] = classify_geometry(solid)
        if tick is not None:
            tick(sizes[position], 1)
        records.append(record)
    return definition, records
