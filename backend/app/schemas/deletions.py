from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class DeletionTargetKind(StrEnum):
    FILE = "file"
    PROJECTS = "projects"


class DeletionState(StrEnum):
    REQUESTED = "requested"
    RELATIONAL_COMMITTED = "relational_committed"
    OBJECT_CLEANUP_PENDING = "object_cleanup_pending"
    COMPLETED = "completed"
    FAILED = "failed"


class DeleteFileCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_id: UUID


class DeleteProjectsCommand(BaseModel):
    """Bounded project command shape retained while project deletion is disabled."""

    model_config = ConfigDict(extra="forbid")

    project_ids: list[UUID] = Field(min_length=1, max_length=100)


class DeletionOperation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    target_kind: DeletionTargetKind
    state: DeletionState
    project_ids: list[UUID]
    file_id: UUID | None
    participant_counts: dict[str, int] = Field(default_factory=dict)
    updated_at: datetime


class ProjectDeletionPreviewCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_ids: list[UUID] = Field(min_length=1, max_length=10000)


class ConfirmProjectDeletionCommand(ProjectDeletionPreviewCommand):
    impact_token: str = Field(pattern=r"^[0-9a-f]{64}$")


class ProjectDeletionPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_ids: list[UUID]
    project_count: int
    parts: int
    files: int
    open_threads: int
    impact_token: str
