from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class PublicSnapshotCapabilityCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    capability: str = Field(min_length=32, max_length=512, repr=False)
    visitor_token: str | None = Field(default=None, min_length=32, max_length=512, repr=False)


class PublicSnapshotFileResourceCommand(PublicSnapshotCapabilityCommand):
    file_version_id: UUID
    resource_kind: Literal["source", "display", "proxy", "thumbnail"]
    page_number: int = Field(default=0, ge=0, le=10000)


class PublicSnapshotProject(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str


class PublicSnapshotPart(PublicSnapshotProject):
    pass


class PublicSnapshotNode(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    kind: str
    label: str
    state: str | None


class PublicSnapshotCheckin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    seq: int = Field(ge=1)
    note: str
    tags: list[str] = Field(default_factory=list)
    checked_in_at: datetime


class PublicSnapshotFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_id: UUID
    file_version_id: UUID
    file_name: str
    file_type: str
    role: str
    mime_type: str
    processing_status: str
    available_resources: list[
        Literal["source", "display", "proxy", "thumbnail"]
    ] = Field(default_factory=list)


class PublicSnapshotProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project: PublicSnapshotProject
    part: PublicSnapshotPart
    node: PublicSnapshotNode
    checkin: PublicSnapshotCheckin | None
    files: list[PublicSnapshotFile] = Field(default_factory=list)
    expires_at: datetime
    subject_kind: Literal["revision", "draft"] = "revision"
    draft_id: UUID | None = None
    target_occurrence_id: UUID | None = None
    occurrences: list[dict[str, Any]] = Field(default_factory=list)
    permissions: dict[str, Any] = Field(default_factory=dict)
    issues: list[dict[str, Any]] = Field(default_factory=list)


class PublicSnapshotResourceProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_version_id: UUID
    resource_kind: Literal["source", "display", "proxy", "thumbnail"]
    url: str
    expires_at: datetime
    mime_type: str
    page_number: int | None = None
    page_count: int | None = None
