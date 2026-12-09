from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from uuid import UUID

from app.core.constants import (
    ArtifactFormat,
    ArtifactKind,
    ModelStructureExtractionStatus,
    ErrorCode,
    JobStatus,
    ReportRunStatus,
)


class ErrorBody(BaseModel):
    code: ErrorCode
    message: str
    details: dict[str, Any] | None = None


class ErrorResponse(BaseModel):
    error: ErrorBody


class ArtifactMetadata(BaseModel):
    artifact_id: str
    file_version_id: str
    kind: ArtifactKind
    format: ArtifactFormat
    storage_path: str
    artifact_url: str | None = None
    size_bytes: int
    created_at: datetime
    produced_by_job_id: str | None = None


class JobRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_version_id: str = Field(min_length=1)
    storage_path: str | None = Field(
        default=None,
        min_length=1,
        description="Deprecated advisory field. Backend resolves the canonical source path from file_version_id.",
    )


class DraftPdfMetadataRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    draft_file_id: UUID


class ExtractedMetadataField(BaseModel):
    value: str | None = None
    status: str
    reason: str | None = None


class DraftPdfMetadataResponse(BaseModel):
    draft_file_id: str
    source_file_name: str
    part_name: ExtractedMetadataField
    # Title-block engineering fields (vision extraction). Optional + default None so
    # the frontend can presence-detect and degrade gracefully when vision is disabled.
    material: ExtractedMetadataField | None = None
    surface_finish: ExtractedMetadataField | None = None
    tolerances: ExtractedMetadataField | None = None
    revision: ExtractedMetadataField | None = None
    purpose: ExtractedMetadataField | None = None
    model_name: str | None = None
    prompt_version: str | None = None


class EngineeringContextSuggestionFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_id: str
    file_version_id: str | None = None
    file_name: str
    file_type: str
    is_included_in_review_package: bool = False
    cad_metadata_form: dict[str, Any] | None = None
    metadata: dict[str, Any] | None = None


class EngineeringContextSuggestionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_id: UUID
    project_name: str | None = None
    material_options: list[str] = Field(default_factory=list)
    manufacturing_process_options: list[str] = Field(default_factory=list)
    files: list[EngineeringContextSuggestionFile] = Field(default_factory=list)


class EngineeringContextSuggestionsResponse(BaseModel):
    material: ExtractedMetadataField
    manufacturing_process: ExtractedMetadataField
    model_name: str | None = None
    prompt_version: str | None = None


class JobAcceptedResponse(BaseModel):
    job_id: str
    file_version_id: str
    status: JobStatus
    created_at: datetime


class JobStatusResponse(BaseModel):
    job_id: str
    file_version_id: str
    status: JobStatus
    created_at: datetime
    updated_at: datetime
    started_at: datetime | None = None
    completed_at: datetime | None = None
    artifacts: list[ArtifactMetadata] = Field(default_factory=list)
    error_code: str | None = None
    error_message: str | None = None


class ModelStructureResponse(BaseModel):
    """Read model for GET /files/{file_version_id}/assembly. Exactly one of `manifest`
    (inlined when small) and `manifest_url` (signed URL for large manifests) is set once
    the extraction is ready; both stay None for flattened/running/failed states.
    An inline `manifest` is the stored manifest as a superset: each geometry's
    `display_glb`/`proxy_glb` storage path is swapped for a short-lived signed URL (null
    stays null — the render-skip signal), every other field passes through verbatim.
    `glb_unit` (set when ready) states the per-component GLB vertex unit up front so
    signed-URL consumers know it without fetching the manifest."""

    file_version_id: str
    status: ModelStructureExtractionStatus
    has_model_structure: bool | None = None
    reason: str | None = None
    step_schema: str | None = None
    counts: dict[str, Any] | None = None
    glb_unit: str | None = None
    manifest_path: str | None = None
    manifest: dict[str, Any] | None = None
    manifest_url: str | None = None
    error_code: str | None = None
    error_message: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class ProjectTimelineReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_id: UUID
    include_ai: bool = False


class AskReportTurn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class AskReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=2000)
    history: list[AskReportTurn] = Field(default_factory=list, max_length=6)


class AskReportResponse(BaseModel):
    answer: str
    cited_event_ids: list[str] = Field(default_factory=list)
    model_name: str
    prompt_version: str


class ReportRunResponse(BaseModel):
    report_run_id: str
    report_type: str
    project_id: str
    review_session_id: str | None = None
    revision_set_id: str | None = None
    file_id: str | None = None
    file_version_id: str | None = None
    requested_by_user_id: str | None = None
    status: ReportRunStatus
    snapshot_at: datetime | None = None
    payload_version: str | None = None
    payload_hash: str | None = None
    payload_json: dict[str, Any] | None = None
    prompt_version: str | None = None
    model_name: str | None = None
    result_json: dict[str, Any] | None = None
    result_markdown: str | None = None
    error_code: str | None = None
    error_message: str | None = None
    retry_count: int = 0
    created_at: datetime
    started_at: datetime | None = None
    completed_at: datetime | None = None
