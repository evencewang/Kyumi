from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.core.constants import ArtifactFormat, ArtifactKind, JobStatus


class ProcessingJobEnqueueRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_version_id: UUID


class ProcessingJobAcceptedV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    job_id: UUID
    file_version_id: UUID
    status: JobStatus
    created_at: datetime
    operation_id: UUID


class ProcessingArtifactMetadataV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    file_version_id: UUID
    kind: ArtifactKind
    format: ArtifactFormat
    size_bytes: int
    created_at: datetime
    produced_by_job_id: UUID | None


class ProcessingJobV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    job_id: UUID
    file_version_id: UUID
    status: JobStatus
    attempt_count: int
    created_at: datetime
    updated_at: datetime
    started_at: datetime | None
    completed_at: datetime | None
    error_code: str | None
    error_message: str | None
    artifacts: list[ProcessingArtifactMetadataV1] = Field(default_factory=list)


class ProcessingFileVersionStatusV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_version_id: UUID
    job_id: UUID | None
    status: JobStatus | None
    updated_at: datetime | None


class ProcessingFileVersionStatusesV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_id: UUID
    statuses: list[ProcessingFileVersionStatusV1]


class ProcessingJobSummaryV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    job_id: UUID
    file_version_id: UUID
    status: JobStatus
    updated_at: datetime


class ProcessingProjectSummaryV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_id: UUID
    in_flight_count: int
    recent_failed_count: int
    jobs: list[ProcessingJobSummaryV1]


class ProcessingAllProjectsSummaryV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projects: list[ProcessingProjectSummaryV1]


class ProcessingArtifactAccessV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    signed_url: str
    expires_at: datetime
