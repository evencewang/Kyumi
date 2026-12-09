from __future__ import annotations
from enum import StrEnum


class InputFormat(StrEnum):
    STEP = "step"
    STP = "stp"
    IGES = "iges"
    IGS = "igs"
    STL = "stl"
    GLB = "glb"
    PDF = "pdf"
    PNG = "png"
    JPEG = "jpeg"


class ArtifactFormat(StrEnum):
    GLB = "glb"
    ORIGINAL = "original"
    PNG = "png"


class ArtifactKind(StrEnum):
    DISPLAY = "display"
    PROXY = "proxy"
    THUMBNAIL = "thumbnail"
    ORIGINAL = "original"


class JobStatus(StrEnum):
    QUEUED = "queued"
    PROCESSING = "processing"
    READY = "ready"
    FAILED = "failed"


class ModelStructureExtractionStatus(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    READY = "ready"
    FAILED = "failed"
    SKIPPED_FLATTENED = "skipped_flattened"
    SKIPPED_UNAVAILABLE = "skipped_unavailable"


class CadBundleStatus(StrEnum):
    """Stored `cad_bundles.status`; `stale` and `unsupported` are derived at read time."""

    PENDING = "pending"
    RUNNING = "running"
    READY = "ready"
    FAILED = "failed"
    SKIPPED_UNSUPPORTED = "skipped_unsupported"


class CadBundleWorkKind(StrEnum):
    BUILD = "build"
    FRAME = "frame"


class ReportRunStatus(StrEnum):
    QUEUED = "queued"
    BUILDING_PAYLOAD = "building_payload"
    GENERATING_AI = "generating_ai"
    VALIDATING_AI = "validating_ai"
    PERSISTING = "persisting"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class ErrorCode(StrEnum):
    INVALID_REQUEST = "invalid_request"
    INVALID_COMMAND_HEADERS = "invalid_command_headers"
    IDEMPOTENCY_CONFLICT = "idempotency_conflict"
    UNAUTHENTICATED = "unauthenticated"
    PERMISSION_DENIED = "permission_denied"
    RESOURCE_NOT_FOUND = "resource_not_found"
    PRECONDITION_FAILED = "precondition_failed"
    NOT_IMPLEMENTED = "not_implemented"
    EMPTY_UPLOAD = "empty_upload"
    UPLOAD_TOO_LARGE = "upload_too_large"
    UNSUPPORTED_FILE_TYPE = "unsupported_file_type"
    FILE_NOT_FOUND = "file_not_found"
    JOB_NOT_FOUND = "job_not_found"
    REPORT_NOT_FOUND = "report_not_found"
    SOURCE_FILE_NOT_FOUND = "source_file_not_found"
    # Storage did not answer a read (network, timeout, auth, 5xx); never a missing object.
    STORAGE_READ_FAILED = "storage_read_failed"
    # A write Storage did not take; from an upload, only a failure sending it again can change (network, timeout,
    # auth, 5xx).
    STORAGE_UPLOAD_FAILED = "storage_upload_failed"
    # Storage refused the uploaded object itself (too large, a type the bucket refuses, an invalid key).
    STORAGE_UPLOAD_REJECTED = "storage_upload_rejected"
    STORAGE_WRITE_FAILED = "storage_write_failed"
    CONVERTER_DEPENDENCY_UNAVAILABLE = "converter_dependency_unavailable"
    CAD_READ_FAILED = "cad_read_failed"
    CAD_TESSELLATION_FAILED = "cad_tessellation_failed"
    ASSEMBLY_EXTRACTION_FAILED = "model_structure_extraction_failed"
    ASSEMBLY_NOT_FOUND = "model_structure_not_found"
    MESH_LOAD_FAILED = "mesh_load_failed"
    GLB_EXPORT_FAILED = "glb_export_failed"
    PROCESSING_FAILED = "processing_failed"
    PAYLOAD_BUILD_FAILED = "payload_build_failed"
    PAYLOAD_INCOMPLETE = "payload_incomplete"
    PAYLOAD_TOO_LARGE = "payload_too_large"
    AI_TIMEOUT = "ai_timeout"
    AI_PROVIDER_ERROR = "ai_provider_error"
    AI_INVALID_OUTPUT = "ai_invalid_output"
    EXPORT_FAILED = "export_failed"
    PERSISTENCE_FAILED = "persistence_failed"
    JOB_INTERRUPTED = "job_interrupted"
    # CAD bundle builds (an unreadable source reuses CAD_READ_FAILED).
    CAD_BUNDLE_TOO_LARGE = "cad_bundle_too_large"
    CAD_BUNDLE_TIMEOUT = "cad_bundle_timeout"
    CAD_BUNDLE_BUILD_FAILED = "cad_bundle_build_failed"
    # Geometry queries (add-cad-bundle-queries): members so request records keep the code.
    CAD_QUERY_DISABLED = "cad_query_disabled"
    CAD_BUNDLE_STALE = "cad_bundle_stale"
    CAD_BUNDLE_BUSY = "cad_bundle_busy"  # Retry while a conversion is queued or running (cad-lab-port-v2 3.7, CC24)
    CAD_QUERY_RATE_LIMITED = "cad_query_rate_limited"
    CAD_QUERY_UNAVAILABLE = "cad_query_unavailable"
    CAD_QUERY_TIMEOUT = "cad_query_timeout"


SUPPORTED_INPUT_FORMATS = {
    ".step": InputFormat.STEP,
    ".stp": InputFormat.STP,
    ".iges": InputFormat.IGES,
    ".igs": InputFormat.IGS,
    ".stl": InputFormat.STL,
    ".glb": InputFormat.GLB,
    ".pdf": InputFormat.PDF,
    ".png": InputFormat.PNG,
    ".jpeg": InputFormat.JPEG,
    ".jpg": InputFormat.JPEG,
}

CAD_INPUT_FORMATS = frozenset(
    {
        InputFormat.STEP,
        InputFormat.STP,
        InputFormat.IGES,
        InputFormat.IGS,
    }
)

MESH_INPUT_FORMATS = frozenset(
    {
        InputFormat.STL,
        InputFormat.GLB,
    }
)

DOCUMENT_INPUT_FORMATS = frozenset(
    {
        InputFormat.PDF,
        InputFormat.PNG,
        InputFormat.JPEG,
    }
)

IN_FLIGHT_JOB_STATUSES = frozenset({JobStatus.QUEUED, JobStatus.PROCESSING})

IN_FLIGHT_ASSEMBLY_STATUSES = frozenset(
    {ModelStructureExtractionStatus.PENDING, ModelStructureExtractionStatus.RUNNING}
)

CANONICAL_OUTPUT_FORMAT = ArtifactFormat.GLB

ARTIFACT_FORMAT_EXTENSIONS: dict[ArtifactFormat, str] = {
    ArtifactFormat.GLB: ".glb",
    ArtifactFormat.PNG: ".png",
    ArtifactFormat.ORIGINAL: "",
}

ARTIFACT_FORMAT_CONTENT_TYPES: dict[ArtifactFormat, str] = {
    ArtifactFormat.GLB: "model/gltf-binary",
    ArtifactFormat.PNG: "image/png",
    ArtifactFormat.ORIGINAL: "application/octet-stream",
}

DRAWINGS_BUCKET = "drawings"
PROCESSING_ARTIFACTS_BUCKET = "processing-artifacts"

# Assembly extraction outputs are storage-only under this prefix (referenced by path from
# the manifest + model_structure_extractions row, never registered as processing_artifacts rows).
ASSEMBLIES_STORAGE_PREFIX = "assemblies"

# Only these sources can carry assembly structure; extraction is skipped for everything else.
ASSEMBLY_STEP_SUFFIXES = frozenset({".step", ".stp"})

# CAD bundle objects are storage-only under {org}/{fv}/cad/{bundle_digest}/{generation}/ in
# processing-artifacts (never processing_artifacts rows); flat clean-up must skip this segment.
CAD_BUNDLE_STORAGE_SEGMENT = "cad"
