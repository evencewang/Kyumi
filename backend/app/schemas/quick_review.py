from datetime import datetime
from pathlib import PurePath
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.file_uploads import MAX_FILE_UPLOAD_BYTES, UploadReservationCommand, UploadReservationWithGrantProjection
from app.schemas.versions import FileProjection


class QuickReviewCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    files: list[UploadReservationCommand] = Field(min_length=1, max_length=1)

    @field_validator("files")
    @classmethod
    def supported_file(cls, files: list[UploadReservationCommand]) -> list[UploadReservationCommand]:
        file = files[0]
        extension = PurePath(file.file_name).suffix.lower()
        if not ((extension in {".step", ".stp"} and file.file_type == "cad")
                or (extension == ".pdf" and file.file_type == "pdf")):
            raise ValueError("Choose one STEP or PDF file.")
        return files


class QuickReviewFile(FileProjection):
    project_id: UUID | None
    quick_review_item_id: UUID | None = None


class QuickReviewCapabilities(BaseModel):
    can_open: bool = False
    can_comment: bool = False
    can_delete: bool = False
    can_assign: bool = False


class QuickReviewAssignmentContext(BaseModel):
    project_id: UUID
    project_name: str | None
    part_id: UUID
    part_name: str
    part_release_id: UUID
    part_checkin_id: UUID
    file_version_id: UUID
    created_root_release_id: UUID | None
    placement: Literal["placed", "unplaced"]
    part_revision_number: Literal[1] = 1
    assigned_at: datetime


class QuickReviewProjection(BaseModel):
    id: UUID
    org_id: UUID
    state: Literal["unassigned", "assigned", "expired", "deleted"]
    readiness: Literal["pending", "uploading", "processing", "ready", "error"]
    progress: float | None = None
    last_activity_at: datetime
    expires_at: datetime
    created_at: datetime
    updated_at: datetime
    file: QuickReviewFile | None = None
    capabilities: QuickReviewCapabilities
    assignment: QuickReviewAssignmentContext | None = None


class QuickReviewListCapabilities(BaseModel):
    can_create: bool
    entry_enabled: bool = True


class QuickReviewLimits(BaseModel):
    max_file_size_bytes: int = MAX_FILE_UPLOAD_BYTES


class QuickReviewPage(BaseModel):
    items: list[QuickReviewProjection]
    total_count: int
    limit: int
    offset: int
    capabilities: QuickReviewListCapabilities
    limits: QuickReviewLimits = Field(default_factory=QuickReviewLimits)


class QuickReviewCreated(BaseModel):
    item: QuickReviewProjection
    upload: UploadReservationWithGrantProjection
