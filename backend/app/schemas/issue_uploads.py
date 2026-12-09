from __future__ import annotations

from datetime import datetime
from pathlib import PurePath
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class UploadModel(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)


class IssueUploadTarget(UploadModel):
    part_id: UUID
    revision_number: int = Field(ge=1, strict=True)
    draft_id: UUID | None = None
    file_version_id: UUID
    dimension: Literal["2d", "3d"]


class CreateIssueUploadStage(UploadModel):
    composer_id: UUID
    target: IssueUploadTarget


class ReserveIssueUploadFile(UploadModel):
    file_name: str = Field(min_length=1, max_length=255)
    content_type: Literal["image/png", "image/jpeg", "image/webp"]
    size_bytes: int = Field(ge=1, le=50 * 1024 * 1024, strict=True)
    checksum_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")

    @field_validator("file_name")
    @classmethod
    def safe_name(cls, name: str) -> str:
        if (
            name != name.strip()
            or PurePath(name).name != name
            or "/" in name
            or "\\" in name
            or any(ord(c) < 32 for c in name)
        ):
            raise ValueError("Invalid attachment name.")
        return name

    @model_validator(mode="after")
    def extension_matches(self) -> ReserveIssueUploadFile:
        allowed = {
            "image/png": ("png",),
            "image/jpeg": ("jpg", "jpeg"),
            "image/webp": ("webp",),
        }
        if self.file_name.rsplit(".", 1)[-1].lower() not in allowed[self.content_type]:
            raise ValueError("Attachment extension and content type must agree.")
        return self


class IssueUploadGrant(UploadModel):
    signed_upload_url: str
    expires_at: datetime
    required_headers: dict[str, str] = Field(default_factory=dict)


class IssueUploadFileProjection(UploadModel):
    file_id: UUID
    stage_id: UUID
    state: Literal["reserved", "ready", "cancelled", "adopted"]
    file_name: str
    content_type: str
    size_bytes: int
    checksum_sha256: str
    verified_sha256: str | None
    created_at: datetime
    ready_at: datetime | None
    upload_grant: IssueUploadGrant | None = None


class IssueUploadStageProjection(UploadModel):
    stage_id: UUID
    composer_id: UUID
    target: IssueUploadTarget
    state: Literal["open", "cancelled", "expired", "adopted"]
    created_at: datetime
    expires_at: datetime
    files: list[IssueUploadFileProjection] = Field(default_factory=list)
