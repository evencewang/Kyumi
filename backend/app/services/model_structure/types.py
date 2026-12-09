from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from app.core.constants import ErrorCode
from app.core.errors import ProcessingError

# The manifest is a stable, versioned contract consumed by the (future) assembly tree and
# cross-version component diff. Bump on any breaking change so consumers can branch.
MANIFEST_VERSION = 1

# Fingerprint contract: quantization + handedness algorithm are part of the captured key.
# Changing either invalidates cross-version comparison, so bump the spec when they change.
FINGERPRINT_SPEC = 1
FINGERPRINT_SIG_FIGS = 6

# Reason recorded when an extraction is aborted because a limit tripped.
TOO_LARGE_REASON = "too_large"

# Unit of the per-component GLB vertex data — deliberately millimeters (not glTF's nominal
# meters) so geometry and the manifest's mm instance transforms compose directly.
GLB_UNIT = "mm"


class ModelStructureLimitExceeded(ProcessingError):
    """An extraction limit tripped; the run is recorded as failed with reason 'too_large'."""

    def __init__(self, message: str, details: dict | None = None) -> None:
        super().__init__(ErrorCode.ASSEMBLY_EXTRACTION_FAILED, message, details=details)
        self.reason = TOO_LARGE_REASON


@dataclass(frozen=True, slots=True)
class ExtractionLimits:
    max_instances: int = 20000
    max_unique_geometries: int = 1000
    max_tree_depth: int = 64
    max_manifest_bytes: int = 32 * 1024 * 1024


@dataclass(frozen=True, slots=True)
class DeflectionSettings:
    """Per-component adaptive tessellation, same semantics as the flat flow's settings but
    applied to each unique component's own bounding box instead of the whole assembly."""

    mode: str = "adaptive"
    ratio: float = 0.001
    minimum: float = 0.02
    maximum: float = 2.0
    absolute: float = 0.05
    angular: float = 0.5


@dataclass(frozen=True, slots=True)
class ExtractionOptions:
    limits: ExtractionLimits = field(default_factory=ExtractionLimits)
    deflection: DeflectionSettings = field(default_factory=DeflectionSettings)
    proxy_face_threshold: int = 20000
    # Scratch dir for the intermediate files OCC writers require; a private subdirectory
    # is created (and removed) inside it per run. Falls back to the system temp dir.
    work_dir: Path | None = None


@dataclass(frozen=True, slots=True)
class TextScan:
    """Cheap tier-1 scan of the STEP text, no OCC load."""

    nauo_count: int
    product_count: int
    product_definition_count: int
    schema: str | None
    # STEP PRODUCT identity keyed by name; a name mapping to None means it was seen with
    # conflicting ids (ambiguous) — distinct from a name that is absent entirely.
    product_ids: dict[str, str | None]


@dataclass(frozen=True, slots=True)
class StructureReport:
    has_model_structure: bool
    reason: str
    schema: str | None
    counts: dict[str, int]


@dataclass(frozen=True, slots=True)
class GeoFingerprint:
    """Pose- and deflection-independent shape signature (see fingerprint.py).

    Raw quantized scalars are kept alongside the convenience hash so a future diff can do
    banded/near matching; an opaque hash alone would only permit exact equality.
    """

    hash: str
    volume: float
    area: float
    principal_moments: tuple[float, float, float]
    handedness: int  # +1 / -1 chiral orientation, 0 achiral or undetermined
    bbox_diag: float


@dataclass(slots=True)
class UniqueGeometry:
    """One deduped geometry (a part used N times is exactly one of these)."""

    geometry_id: str  # XCAF entry of the referred label; stable within this file only
    name: str
    color: tuple[int, int, int] | None
    product_id: str | None
    product_name: str | None
    instance_count: int = 0
    bbox_mm: tuple[float, float, float, float, float, float] | None = None
    fingerprint: GeoFingerprint | None = None
    display_glb: bytes | None = None
    proxy_glb: bytes | None = None
    step_bytes: bytes | None = None
    display_face_count: int | None = None
    # Intrinsic nature, not artifact availability: False means the tessellated part has no
    # faces (wire/point/construction leaf) so no artifacts are even attempted. A True
    # geometry can still end up with display_glb None when its export FAILS.
    renderable: bool = True
    # OCC handles used by the pipeline stages; never serialized.
    label: object = None
    shape: object = None


@dataclass(frozen=True, slots=True)
class Instance:
    """One placement of a unique geometry. `transform` is the accumulated WORLD placement:
    16 floats, column-major (three.js Matrix4.fromArray order), right-handed, millimeters."""

    instance_id: str  # occurrence path (unique per placement)
    geometry_id: str  # referred entry (shared across placements)
    parent_id: str | None
    name: str
    transform: tuple[float, ...]
    color: tuple[int, int, int] | None


@dataclass(frozen=True, slots=True)
class ModelStructureNode:
    node_id: str
    name: str
    node_type: str  # "assembly" | "component"
    parent_id: str | None
    geometry_id: str | None = None
    children: tuple[str, ...] = ()


@dataclass(slots=True)
class ModelStructureExtraction:
    """Result of the pure extraction core: everything needed to persist, no I/O performed."""

    file_version_id: str
    report: StructureReport
    geometries: list[UniqueGeometry] = field(default_factory=list)
    instances: list[Instance] = field(default_factory=list)
    nodes: list[ModelStructureNode] = field(default_factory=list)
    root_ids: list[str] = field(default_factory=list)
    skipped_components: list[dict] = field(default_factory=list)
    manifest: dict | None = None
