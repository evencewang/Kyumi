"""Original B-rep measurement. Executed only in a disposable native worker."""

import json
import math
import sys
from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.GCPnts import GCPnts_AbscissaPoint
from OCC.Core.GeomAbs import (
    GeomAbs_Circle,
    GeomAbs_Cylinder,
    GeomAbs_Line,
    GeomAbs_Plane,
)
from OCC.Core.TopoDS import topods
from .points import is_cap_ref, resolve_refs
from .resolver import MeasurementError, reject, resolve


def v1_fields(bundle_id, operation):
    return {"ok": True, "contractVersion": 1, "bundleId": bundle_id,
            "generation": bundle_id, "operation": operation, "status": "complete"}


def analytic_angle_v1(selected):
    from .references import descriptor

    rows = [descriptor({}, kind, shape) for kind, shape in selected]
    types = [row.get("geometryType") for row in rows]
    if types == ["line", "line"]:
        vectors = [row["axis"]["direction"] for row in rows]
        pair = "same"
    elif types == ["plane", "plane"]:
        vectors = [row["normal"]["direction"] for row in rows]
        pair = "same"
    elif all(item in ("circle", "cylinder") for item in types):
        vectors = [row["axis"]["direction"] for row in rows]
        pair = "same"
    elif set(types) == {"line", "plane"}:
        vectors = [row["axis"]["direction"] if row["geometryType"] == "line"
                   else row["normal"]["direction"] for row in rows]
        pair = "line-plane"
    else:
        reject("Angle requires two lines, two planes, two axes, or a line and plane")
    cosine = abs(sum(a * b for a, b in zip(*vectors)))
    if not math.isfinite(cosine):
        reject("Analytic angle is nonfinite", "unavailable")
    line_normal_angle = math.degrees(math.acos(min(1.0, max(0.0, cosine))))
    return 90 - line_normal_angle if pair == "line-plane" else line_normal_angle


def local_witnesses(world_results, frame, vertex_point=None):
    from .reference_frame import local_point

    rows = []
    if vertex_point is not None:
        local_vertex = local_point(vertex_point, frame)
        for index, axis in enumerate("xyz"):
            if any(result["id"] == axis for result in world_results):
                rows.append({"id": axis, "value": local_vertex[index],
                             "unit": "mm", "pointsMm": [local_vertex]})
    for result in world_results:
        if result["id"] not in ("minimum_distance", "vertex_distance"):
            continue
        points = result.get("points")
        if not isinstance(points, list) or len(points) != 2:
            continue
        local = [local_point(point, frame) for point in points]
        delta = [b - a for a, b in zip(*local)]
        if not all(math.isfinite(value) for value in delta):
            reject("Local witness delta is nonfinite", "unavailable")
        rows.append({"id": result["id"], "pointsMm": local,
                     "deltaMm": delta})
    return {"frame": "reference", "results": rows}


def analytic_radius(kind, shape):
    if kind == "edge":
        curve = BRepAdaptor_Curve(topods.Edge(shape))
        if curve.GetType() == GeomAbs_Circle:
            return curve.Circle().Radius()
    elif kind == "face":
        surface = BRepAdaptor_Surface(topods.Face(shape))
        if surface.GetType() == GeomAbs_Cylinder:
            return surface.Cylinder().Radius()
    reject("Radius requires a circular edge or cylindrical face")


def direction(kind, shape):
    if kind == "edge":
        curve = BRepAdaptor_Curve(topods.Edge(shape))
        if curve.GetType() == GeomAbs_Line:
            return curve.Line().Direction()
    elif kind == "face":
        surface = BRepAdaptor_Surface(topods.Face(shape))
        if surface.GetType() == GeomAbs_Plane:
            return surface.Plane().Axis().Direction()
    reject("Angles require straight edges or planar faces")


NO_POINTS = "Point references are accepted by inspect and as a frame origin, not by {}"
NO_POINT_ANGLE = "Angles are unavailable for points: a point has no direction"


def measure(root, request, *, cache_root=None, shapes=None, deviation_path=None):
    """One operation over the retained bundles under `root`.

    `cache_root` (L35): the folder that holds the Properties and cut-face caches (`property-cache`, `section-cache`);
    None keeps them beside `root`, as the lab does. `shapes` (L36): a preloaded shape cache keyed (bundleId, partId,
    sha256) that the warm pool keeps between requests; None loads and verifies every part per request, as the lab
    does. Neither changes any answer. `deviation_path` (restapi deliver-cad-deviation-sidecar): this request's
    deviation sidecar, whose measured face deviations set the on-face windows of point references for this request
    only (points.on_face_tolerance); a sidecar that breaks a rule is ignored and None keeps the non-analytic floor.
    """
    if not isinstance(request, dict):
        reject("Request must be an object", "invalid")
    operation = request.get("operation")
    if operation == "references":
        bundle_id, selected, _ = resolve_refs(root, request, minimum=1, maximum=64, points=False,
                                              refusal=NO_POINTS.format(operation), shapes=shapes)
        from .references import descriptor
        rows = [descriptor(ref, kind, shape) for ref, (kind, shape) in zip(request["entities"], selected)]
        return {"ok": True, "contractVersion": 1, "bundleId": bundle_id,
                "generation": bundle_id, "operation": operation,
                "status": "partial" if any(row.get("available") is False for row in rows) else "complete",
                "references": rows}
    if operation == "reference_frame":
        from .reference_frame import frame_for_request
        frame = frame_for_request(root, request, shapes=shapes, deviation_path=deviation_path)
        return {**v1_fields(request["bundleId"], operation), "frame": frame}
    if operation == "properties":
        from .properties import properties
        return properties(root, request, cache_root=cache_root, shapes=shapes)
    if operation == "section_profile_v1":
        from .section_profile import profile
        return profile(root, request, cache_root=cache_root, shapes=shapes)
    if operation in ("aggregate_length", "aggregate_area"):
        from .aggregate import aggregate
        bundle_id, selected, _ = resolve_refs(root, request, minimum=1, maximum=64, points=False,
                                              refusal=NO_POINTS.format(operation), shapes=shapes)
        return {**v1_fields(bundle_id, operation),
                **aggregate(operation, request["entities"], selected)}
    versioned = operation in ("inspect", "angle") and ("contractVersion" in request or "frameRefs" in request)
    if versioned:
        # Cap references (card G5) resolve to their exact section face, edge or vertex, recomputed from the cut.
        bundle_id, selected, resolutions = resolve_refs(
            root, request, minimum=1, maximum=2, points=operation == "inspect", refusal=NO_POINT_ANGLE, caps=True,
            shapes=shapes, deviation_path=deviation_path)
        if operation == "inspect":
            from .inspection import inspect
            result = {**v1_fields(bundle_id, operation), **inspect(selected)}
            # Name the resolved B-rep point and how it was found; the sent point is never echoed.
            for entity, resolution, ref in zip(result["entities"], resolutions, request["entities"]):
                if resolution is not None:
                    entity["resolution"] = resolution
                elif is_cap_ref(ref):
                    entity["cap"] = {"partId": ref["partId"], "kind": ref["kind"], "index": ref["index"]}
            if not result["results"]:
                reject("Original inspection has no available result", "unavailable")
            if "frameRefs" in request:
                from .reference_frame import frame_for_request
                frame = frame_for_request(root, request, shapes=shapes, deviation_path=deviation_path)
                if len(selected) == 2 and not any(
                    row["id"] == "minimum_distance" for row in result["results"]
                ):
                    reject("Original minimum-distance witness is unavailable", "unavailable")
                result["frame"] = frame
                vertex_point = None
                if len(selected) == 1 and selected[0][0] in ("vertex", "point"):
                    point = BRep_Tool.Pnt(topods.Vertex(selected[0][1]))
                    vertex_point = [point.X(), point.Y(), point.Z()]
                result["local"] = local_witnesses(result["results"], frame, vertex_point)
            return result
        if len(selected) != 2:
            reject("angle needs 2 selected entities", "invalid")
        value = analytic_angle_v1(selected)
        tolerances = []
        for kind, shape in selected:
            cast = {"face": topods.Face, "edge": topods.Edge, "vertex": topods.Vertex}[kind]
            tolerances.append(BRep_Tool.Tolerance(cast(shape)))
        return {**v1_fields(bundle_id, operation), "value": value, "unit": "deg",
                "method": "acute-analytic",
                "tolerance": {"cadLinearMm": max(tolerances), "numericDisplayDigits": 6},
                "angleConvention": "Smaller unoriented angle (0–90°)"}
    bundle_id, selected = resolve(root, request, shapes=shapes)
    if operation == "inspect":
        from .inspection import inspect
        return {"ok": True, "bundleId": bundle_id, "operation": operation, **inspect(selected)}
    arity = {
        "radius": 1,
        "diameter": 1,
        "edge_length": 1,
        "vertex_distance": 2,
        "min_distance": 2,
        "angle": 2,
    }
    if operation not in arity:
        reject("Unknown measurement operation", "invalid")
    if len(selected) != arity[operation]:
        reject(f"{operation} needs {arity[operation]} selected entities", "invalid")
    kind, shape = selected[0]
    unit = "mm"
    if operation in ("radius", "diameter"):
        value = analytic_radius(kind, shape) * (2 if operation == "diameter" else 1)
    elif operation == "edge_length":
        if kind != "edge":
            reject("Edge length requires an original edge")
        curve = BRepAdaptor_Curve(topods.Edge(shape))
        value = GCPnts_AbscissaPoint.Length(
            curve, curve.FirstParameter(), curve.LastParameter(), 1e-9
        )
    elif operation == "vertex_distance":
        if any(k != "vertex" for k, _ in selected):
            reject("Vertex distance requires two original vertices")
        value = BRep_Tool.Pnt(topods.Vertex(shape)).Distance(
            BRep_Tool.Pnt(topods.Vertex(selected[1][1]))
        )
    elif operation == "min_distance":
        calculation = BRepExtrema_DistShapeShape(shape, selected[1][1])  # computes in the constructor (L37)
        if not calculation.IsDone() or calculation.NbSolution() == 0:
            reject(
                "Original geometry distance calculation did not converge", "unavailable"
            )
        value = calculation.Value()
    else:
        if selected[0][0] != selected[1][0]:
            reject("Select two straight edges or two planar faces")
        a, b = (direction(k, item) for k, item in selected)
        value = math.degrees(math.acos(min(1.0, max(0.0, abs(a.Dot(b))))))
        unit = "°"
    tolerances = []
    for k, item in selected:
        cast = {"face": topods.Face, "edge": topods.Edge, "vertex": topods.Vertex}[k]
        tolerances.append(BRep_Tool.Tolerance(cast(item)))
    result = {
        "ok": True,
        "bundleId": bundle_id,
        "operation": operation,
        "value": value,
        "unit": unit,
        "tolerance": {"cadLinearMm": max(tolerances), "numericDisplayDigits": 6},
    }
    if operation == "angle":
        result["angleConvention"] = "Smaller unoriented angle (0–90°)"
    return result


def main():
    try:
        result = measure(sys.argv[1], json.loads(sys.stdin.read()))
    except MeasurementError as error:
        result = {"ok": False, "code": error.code, "error": str(error)}
        # Point-reference refusals add a machine reason and the entity they concern.
        for field in ("reason", "entity"):
            if getattr(error, field, None) is not None:
                result[field] = getattr(error, field)
    except Exception:
        result = {
            "ok": False,
            "code": "unavailable",
            "error": "Original geometry could not be measured",
        }
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
