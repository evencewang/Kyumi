"""Explicit unique-occurrence totals from original retained topology."""

import math

from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.GCPnts import GCPnts_AbscissaPoint
from OCC.Core.GProp import GProp_GProps
from OCC.Core.TopoDS import topods

from .resolver import reject


def aggregate(operation, refs, selected):
    required = "edge" if operation == "aggregate_length" else "face"
    kinds = {kind for kind, _ in selected}
    if len(kinds) > 1:
        reject("Aggregate selection must contain one entity kind", "invalid")
    if kinds != {required}:
        reject(f"{operation} requires original {required} references")
    seen = set()
    values = []
    for ref, (_, shape) in zip(refs, selected):
        identity = (ref["generation"], ref["partId"], ref["kind"], ref["index"])
        if identity in seen:
            continue
        seen.add(identity)
        if required == "edge":
            curve = BRepAdaptor_Curve(topods.Edge(shape))
            value = GCPnts_AbscissaPoint.Length(
                curve, curve.FirstParameter(), curve.LastParameter(), 1e-9
            )
        else:
            props = GProp_GProps()
            brepgprop.SurfaceProperties(topods.Face(shape), props, 1e-9)
            value = props.Mass()
        if not math.isfinite(value) or value <= 0:
            reject("Original aggregate entity is degenerate or unavailable", "unavailable")
        values.append(value)
    total = math.fsum(values)
    if not math.isfinite(total):
        reject("Original aggregate is nonfinite", "unavailable")
    return {"result": {"available": True, "value": total,
                       "unit": "mm" if required == "edge" else "mm2",
                       "method": "sum-original-unique-entities"},
            "inputCount": len(refs), "uniqueEntityCount": len(seen)}
