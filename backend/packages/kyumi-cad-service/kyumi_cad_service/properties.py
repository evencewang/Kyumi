"""Original B-rep properties and a separate, integrity-gated result cache."""

import hashlib
import json
import math
import os
import tempfile
from pathlib import Path

from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepBndLib import brepbndlib
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Copy
from OCC.Core.BRepCheck import BRepCheck_Analyzer
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.BRepLib import breplib
from OCC.Core.Bnd import Bnd_Box
from OCC.Core.GProp import GProp_GProps
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_SHELL, TopAbs_SOLID, TopAbs_VERTEX
from OCC.Core.TopExp import topexp
from OCC.Core.TopTools import TopTools_IndexedMapOfShape
from OCC.Core.TopoDS import topods

from .geometry import entities
from .kernel import kernel_identity
from .resolver import reject, resolve_parts


def calculation_version(kernel=None):
    """Property-cache key part: the algorithm sources and the exact kernel packages and builds (not OCC.VERSION)."""
    return hashlib.sha256(
        Path(__file__).read_bytes()
        + Path(__file__).with_name("geometry.py").read_bytes()
        + Path(__file__).with_name("resolver.py").read_bytes()
        + (kernel_identity() if kernel is None else kernel).encode()
    ).hexdigest()[:20]


CALCULATION_VERSION = calculation_version()


def unavailable(reason):
    return {"available": False, "reason": reason}


def available(value, unit, method):
    numbers = value if isinstance(value, list) else [value]
    if not all(math.isfinite(number) for number in numbers):
        reject("Original property calculation is nonfinite", "unavailable")
    return {"available": True, "value": value, "unit": unit, "method": method}


def density_from_request(request):
    if "density" not in request:
        return None
    density = request["density"]
    if not isinstance(density, dict) or set(density) != {"value", "unit"}:
        reject("Density needs a value and kg/m3 unit", "invalid")
    value = density["value"]
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0 or density["unit"] != "kg/m3":
        reject("Density must be positive finite kg/m3", "invalid")
    return {"value": float(value), "unit": "kg/m3"}


def source_tolerance(shapes):
    tolerances = []
    for shape in shapes:
        for kind, cast in [(TopAbs_FACE, topods.Face), (TopAbs_EDGE, topods.Edge),
                           (TopAbs_VERTEX, topods.Vertex)]:
            tolerances.extend(BRep_Tool.Tolerance(cast(item)) for item in entities(shape, kind))
    if not all(math.isfinite(value) and value >= 0 for value in tolerances):
        reject("Original CAD tolerance is nonfinite", "unavailable")
    return max(tolerances, default=0.0)


def bounds_slot(shapes):
    box = Bnd_Box()
    for shape in shapes:
        brepbndlib.AddOptimal(shape, box, False, False)
    if box.IsVoid():
        return unavailable("Original geometry has no bounded extent")
    values = list(box.Get())
    if not all(math.isfinite(value) for value in values):
        reject("Original bounds are nonfinite", "unavailable")
    minimum, maximum = values[:3], values[3:]
    size = [high - low for low, high in zip(minimum, maximum)]
    if any(value < 0 for value in size):
        reject("Original bounds are invalid", "unavailable")
    return {"available": True,
            "value": {"min": minimum, "max": maximum, "size": size},
            "unit": "mm", "method": "original-brep-no-triangulation",
            "toleranceMm": source_tolerance(shapes)}


def area_slot(shapes):
    if not any(entities(shape, TopAbs_FACE) for shape in shapes):
        return unavailable("Selected geometry has no original faces")
    values = []
    for shape in shapes:
        props = GProp_GProps()
        brepgprop.SurfaceProperties(shape, props, False, False)
        area = props.Mass()
        if not math.isfinite(area) or area < 0:
            reject("Original face area is invalid", "unavailable")
        values.append(area)
    total = math.fsum(values)
    if total <= 0:
        return unavailable("Selected original faces have no positive area")
    return available(total, "mm2", "sum-original-face-areas")


def closed_solids(shape, part_id):
    if not BRepCheck_Analyzer(shape).IsValid():
        return None, f"Part {part_id} has invalid original topology"
    solids = entities(shape, TopAbs_SOLID)
    if not solids:
        return None, f"Part {part_id} has no closed solid"
    covered = TopTools_IndexedMapOfShape()
    for solid in solids:
        shells = entities(solid, TopAbs_SHELL)
        if not shells or not all(BRep_Tool.IsClosed(shell) for shell in shells):
            return None, f"Part {part_id} has an open shell"
        topexp.MapShapes(solid, TopAbs_FACE, covered)
    if any(not covered.Contains(face) for face in entities(shape, TopAbs_FACE)):
        return None, f"Part {part_id} includes open surface geometry"
    return solids, None


def volume_and_centroid(part_ids, loaded):
    volumes, weighted = [], [0.0, 0.0, 0.0]
    for part_id in part_ids:
        solids, reason = closed_solids(loaded[part_id], part_id)
        if reason:
            return None, None, reason
        for original in solids:
            solid = topods.Solid(BRepBuilderAPI_Copy(original).Shape())
            if not breplib.OrientClosedSolid(solid):
                return None, None, f"Part {part_id} is not a coherently oriented closed solid"
            props = GProp_GProps()
            brepgprop.VolumeProperties(solid, props, True, False, False)
            volume = props.Mass()
            centre = props.CentreOfMass()
            coordinates = [centre.X(), centre.Y(), centre.Z()]
            if not math.isfinite(volume) or volume <= 0 or not all(math.isfinite(n) for n in coordinates):
                return None, None, f"Part {part_id} has no valid positive physical volume"
            volumes.append(volume)
            weighted = [current + volume * coordinate for current, coordinate in zip(weighted, coordinates)]
    total = math.fsum(volumes)
    if not math.isfinite(total) or total <= 0 or not all(math.isfinite(n) for n in weighted):
        reject("Original aggregate volume is nonfinite", "unavailable")
    centroid = [value / total for value in weighted]
    if not all(math.isfinite(n) for n in centroid):
        reject("Original aggregate centroid is nonfinite", "unavailable")
    return total, centroid, None


def cache_path(root, bundle_id, scope, part_ids, density, settings, cache_root=None):
    """The cache file for one answer, under `cache_root` (L35) or, without one, beside the bundles as the lab keeps it."""
    key = {"generation": bundle_id, "operation": "properties", "scope": scope,
           "partIds": part_ids,
           "density": density, "settings": settings, "calculationVersion": CALCULATION_VERSION}
    digest = hashlib.sha256(json.dumps(key, sort_keys=True, allow_nan=False).encode()).hexdigest()
    base = Path(root).parent if cache_root is None else Path(cache_root)
    return base / "property-cache" / bundle_id / f"{digest}.json", digest


def response_digest(response):
    serialized = json.dumps(response, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(serialized.encode()).hexdigest()


def atomic_cache_write(path, digest, response):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("w", dir=path.parent, prefix=".pending-", delete=False) as output:
            temporary = Path(output.name)
            json.dump({"key": digest, "responseDigest": response_digest(response),
                       "response": response}, output, allow_nan=False)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()


def properties(root, request, *, cache_root=None, shapes=None):
    density = density_from_request(request)
    bundle_id, scope, part_ids, loaded, contract = resolve_parts(root, request, shapes=shapes)
    path, digest = cache_path(root, bundle_id, scope, part_ids, density, contract.get("settings"), cache_root)
    try:
        cached = json.loads(path.read_text())
        response = cached["response"]
        if (cached["key"] == digest
                and cached["responseDigest"] == response_digest(response)
                and response["bundleId"] == bundle_id
                and response["operation"] == "properties" and response["scope"] == scope):
            return {**response, "cache": {"status": "hit", "calculationVersion": CALCULATION_VERSION}}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    shapes = [loaded[part_id] for part_id in part_ids]
    bounds = bounds_slot(shapes)
    area = area_slot(shapes)
    volume, centroid, reason = volume_and_centroid(part_ids, loaded)
    volume_slot = unavailable(reason) if reason else available(volume, "mm3", "sum-validated-closed-solids")
    centroid_slot = unavailable(reason) if reason else available(centroid, "mm", "volume-weighted-original-centroid")
    if density is None:
        mass_slot = unavailable("Explicit density was not supplied")
    elif reason:
        mass_slot = unavailable(f"Volume unavailable: {reason}")
    else:
        mass_value = volume * 1e-9 * density["value"]
        if mass_value <= 0:
            reject("Computed mass is below supported numeric precision", "unavailable")
        mass_slot = available(mass_value, "kg", "volume-times-explicit-density")
    slots = {"bounds": bounds, "area": area, "volume": volume_slot,
             "centroid": centroid_slot, "mass": mass_slot}
    if not any(slot["available"] for slot in slots.values()):
        reject("No original properties are available", "unavailable")
    response = {"ok": True, "contractVersion": 1, "bundleId": bundle_id,
                "generation": bundle_id, "operation": "properties",
                "status": "partial" if any(not slot["available"] for slot in slots.values()) else "complete",
                "scope": scope, "partIds": part_ids, "bodyCount": len(part_ids),
                "aggregation": "sum_without_union", "frame": "assembled-world",
                "properties": slots,
                "cache": {"status": "computed", "calculationVersion": CALCULATION_VERSION}}
    atomic_cache_write(path, digest, response)
    return response
