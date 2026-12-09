from __future__ import annotations

import hashlib
import math

from app.core.constants import ErrorCode
from app.core.observability import OperationalLogger
from app.core.errors import ProcessingError
from app.services.model_structure.types import (
    FINGERPRINT_SIG_FIGS,
    FINGERPRINT_SPEC,
    GeoFingerprint,
)

logger = OperationalLogger(__name__)

# Relative signal threshold below which a chirality signal is treated as zero. Part of the
# fingerprint contract (FINGERPRINT_SPEC): parts whose normalized 3rd/4th-order signals sit
# under it get handedness 0 (achiral or undetermined) instead of a noise-driven sign.
_CHIRALITY_EPS = 1e-4
_DEGENERACY_EPS = 1e-3


def quantize(value: float, sig_figs: int = FINGERPRINT_SIG_FIGS) -> float:
    """Round to N significant figures (relative tolerance — absolute decimals would break
    across the 5 mm-bolt vs 400 mm-frame range this pipeline targets)."""
    if value == 0 or not math.isfinite(value):
        return 0.0
    return round(value, sig_figs - 1 - int(math.floor(math.log10(abs(value)))))


def shape_triangulation(shape: object) -> tuple[object, object]:
    """(vertices, faces) numpy arrays from the shape's stored triangulation, with winding
    flipped on reversed faces so normals point consistently outward."""
    import numpy as np
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_REVERSED
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopLoc import TopLoc_Location
    from OCC.Core.TopoDS import topods

    vertices: list[list[float]] = []
    triangles: list[list[int]] = []
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        face = topods.Face(explorer.Current())
        location = TopLoc_Location()
        triangulation = BRep_Tool.Triangulation(face, location)
        if triangulation is not None:
            trsf = location.Transformation()
            offset = len(vertices)
            for index in range(1, triangulation.NbNodes() + 1):
                point = triangulation.Node(index).Transformed(trsf)
                vertices.append([point.X(), point.Y(), point.Z()])
            reversed_face = face.Orientation() == TopAbs_REVERSED
            for index in range(1, triangulation.NbTriangles() + 1):
                n1, n2, n3 = triangulation.Triangle(index).Get()
                if reversed_face:
                    n1, n3 = n3, n1
                triangles.append([offset + n1 - 1, offset + n2 - 1, offset + n3 - 1])
        explorer.Next()
    return (
        np.asarray(vertices, dtype=np.float64),
        np.asarray(triangles, dtype=np.int64),
    )


# 7-point degree-5 triangle quadrature (barycentric points, weights sum to 1). Every surface
# integrand used below is a polynomial of degree <= 5, so these integrals are exact for the
# triangulated boundary.
def _quadrature() -> tuple[object, object]:
    import numpy as np

    a1, b1 = 0.059715871789770, 0.470142064105115
    a2, b2 = 0.797426985353087, 0.101286507323456
    weights = np.array([0.225] + [0.132394152788506] * 3 + [0.125939180544827] * 3)
    points = np.array(
        [
            [1 / 3, 1 / 3, 1 / 3],
            [a1, b1, b1], [b1, a1, b1], [b1, b1, a1],
            [a2, b2, b2], [b2, a2, b2], [b2, b2, a2],
        ]
    )
    return weights, points


def _volume_integrals(vertices: object, faces: object, origin: object, frame: object) -> dict:
    """Volume integrals of 3rd/4th-order monomials over the solid, via the divergence
    theorem applied to the triangulated boundary in the centered, rotated frame."""
    import numpy as np

    weights, bary = _quadrature()
    local = (vertices - origin) @ frame
    a, b, c = local[faces[:, 0]], local[faces[:, 1]], local[faces[:, 2]]
    area_vec = 0.5 * np.cross(b - a, c - a)  # length = triangle area, direction = normal
    points = (
        bary[None, :, 0, None] * a[:, None, :]
        + bary[None, :, 1, None] * b[:, None, :]
        + bary[None, :, 2, None] * c[:, None, :]
    )
    w = weights[None, :]
    x, y, z = points[..., 0], points[..., 1], points[..., 2]
    nx = area_vec[:, 0, None]
    ny = area_vec[:, 1, None]
    nz = area_vec[:, 2, None]

    out: dict[str, object] = {
        "volume": float(np.sum(w * z * nz)),
        "skew_x": float(np.sum(w * x**4 / 4 * nx)),
        "skew_y": float(np.sum(w * y**4 / 4 * ny)),
        "skew_z": float(np.sum(w * z**4 / 4 * nz)),
    }
    u = x + 1j * y
    for m in (2, 3):
        um = u**m
        out[f"A{m}_1"] = complex(np.sum(w * um * z * nz))
        out[f"A{m}_z"] = complex(np.sum(w * um * z**2 / 2 * nz))
    return out


def compute_handedness(shape: object) -> int:
    """Chirality bit in {-1, 0, +1}: +/-1 for the two mirror orientations of a chiral part,
    0 for achiral or undetermined parts.

    Second-order mass properties are reflection-invariant and principal-axis signs are
    arbitrary, so no function of GProp alone can detect a mirrored part. The standard fix
    (moment-based PCA pose normalization with third-order sign disambiguation) is used
    instead: fix the principal frame's axis signs by positive third-order skew, then take
    the sign of the remaining skew. Parts with a degenerate principal pair (e.g. C3
    propellers, where the skews vanish by symmetry) fall back to an m-fold pseudoscalar
    Im(conj(A_m^1) * A_m^z) about the distinct axis, which is rotation-invariant, flips
    under reflection, and is non-zero for pitched (chiral) m-fold parts for m in {2, 3}.
    Higher-fold symmetric chiral parts degrade to 0 (undetermined), never to a wrong sign.
    """
    import numpy as np
    from OCC.Core.BRepGProp import brepgprop
    from OCC.Core.GProp import GProp_GProps

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    volume = props.Mass()
    if not math.isfinite(volume) or volume <= 0:
        return 0
    center = props.CentreOfMass()
    origin = np.array([center.X(), center.Y(), center.Z()])
    matrix = props.MatrixOfInertia()
    inertia = np.array([[matrix.Value(i, j) for j in (1, 2, 3)] for i in (1, 2, 3)])
    eigenvalues, eigenvectors = np.linalg.eigh(inertia)

    vertices, faces = shape_triangulation(shape)
    if len(faces) == 0:
        return 0

    spread = max(abs(float(eigenvalues[2])), 1e-30)
    low_pair_degenerate = abs(eigenvalues[1] - eigenvalues[0]) / spread <= _DEGENERACY_EPS
    high_pair_degenerate = abs(eigenvalues[2] - eigenvalues[1]) / spread <= _DEGENERACY_EPS

    def normalized_skew(value: float) -> float:
        return value / (volume**2)

    def skew_frame_sign() -> int | None:
        integrals = _volume_integrals(vertices, faces, origin, eigenvectors)
        skews = [
            normalized_skew(integrals["skew_x"]),
            normalized_skew(integrals["skew_y"]),
            normalized_skew(integrals["skew_z"]),
        ]
        if abs(skews[0]) < _CHIRALITY_EPS or abs(skews[1]) < _CHIRALITY_EPS:
            return None
        e0 = eigenvectors[:, 0] * np.sign(skews[0])
        e1 = eigenvectors[:, 1] * np.sign(skews[1])
        fixed = np.column_stack([e0, e1, np.cross(e0, e1)])
        integrals = _volume_integrals(vertices, faces, origin, fixed)
        final = normalized_skew(integrals["skew_z"])
        if abs(final) < _CHIRALITY_EPS:
            return None
        return int(np.sign(final))

    def m_fold_sign(axis_index: int) -> int | None:
        axis = eigenvectors[:, axis_index]
        seed_index = 0 if axis_index != 0 else 1
        seed = eigenvectors[:, seed_index]
        frame = np.column_stack([seed, np.cross(axis, seed), axis])
        integrals = _volume_integrals(vertices, faces, origin, frame)
        for m in (3, 2):
            pseudoscalar = (np.conj(integrals[f"A{m}_1"]) * integrals[f"A{m}_z"]).imag
            normalized = pseudoscalar / (volume ** ((2 * m + 7) / 3.0))
            if abs(normalized) > _CHIRALITY_EPS:
                return int(np.sign(normalized))
        return None

    if not low_pair_degenerate and not high_pair_degenerate:
        sign = skew_frame_sign()
        if sign is not None:
            return sign
        for axis_index in (2, 0, 1):
            sign = m_fold_sign(axis_index)
            if sign is not None:
                return sign
        return 0

    distinct_axis = 2 if low_pair_degenerate else 0
    sign = m_fold_sign(distinct_axis)
    return sign if sign is not None else 0


def compute_fingerprint(shape: object, *, bbox_diag: float | None) -> GeoFingerprint:
    """Pose/deflection-independent signature. Scalars come exactly from the B-rep (GProp),
    quantized by relative tolerance; only the handedness SIGN uses the tessellation, which
    keeps it deflection-robust. Appearance is deliberately excluded (a recolored part is
    geometrically unchanged). Identical geometry -> identical fingerprint; mirrored or
    modified -> different; merely moved -> identical (placement lives in the transform)."""
    from OCC.Core.BRepGProp import brepgprop
    from OCC.Core.GProp import GProp_GProps

    try:
        volume_props = GProp_GProps()
        brepgprop.VolumeProperties(shape, volume_props)
        surface_props = GProp_GProps()
        brepgprop.SurfaceProperties(shape, surface_props)
        moments = sorted(volume_props.PrincipalProperties().Moments())
    except Exception as exc:
        raise ProcessingError(
            ErrorCode.ASSEMBLY_EXTRACTION_FAILED,
            "Mass-property computation failed for a component.",
            details={"exception": str(exc)},
        ) from exc

    try:
        handedness = compute_handedness(shape)
    except Exception as exc:  # noqa: BLE001 - heuristic bit must not kill the fingerprint
        logger.warning("Component handedness failed; recording undetermined.",
                       event="integration.model_handedness_fallback", error=exc)
        handedness = 0

    volume = quantize(volume_props.Mass())
    area = quantize(surface_props.Mass())
    principal = tuple(quantize(m) for m in moments)
    diag = quantize(bbox_diag) if bbox_diag is not None else 0.0

    # bbox_diag is informational only and deliberately OUTSIDE the hash: an axis-aligned
    # bounding box is not rotation-invariant, so hashing it would break the moved-part /
    # re-exported-local-frame guarantee the fingerprint exists to provide.
    canonical = (
        f"fp{FINGERPRINT_SPEC}:v={volume!r};a={area!r};"
        f"m=({principal[0]!r},{principal[1]!r},{principal[2]!r});"
        f"h={handedness}"
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return GeoFingerprint(
        hash=f"fp{FINGERPRINT_SPEC}:{digest}",
        volume=volume,
        area=area,
        principal_moments=principal,  # type: ignore[arg-type]
        handedness=handedness,
        bbox_diag=diag,
    )
