from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


MAX_FILE_UPLOAD_BYTES = 200 * 1024 * 1024


class FileType(StrEnum):
    PDF = "pdf"
    IMAGE = "image"
    CAD = "cad"
    # Any other file, kept as a related file alone (R336).
    OTHER = "other"


class UploadOwnerKind(StrEnum):
    PROJECT_DRAFT_FILE = "project_draft_file"
    INITIAL_PROJECT_FILE = "initial_project_file"
    UPREV = "uprev"
    QUICK_REVIEW_FILE = "quick_review_file"


class UploadState(StrEnum):
    PENDING = "pending"
    SEALED = "sealed"
    FINALIZED = "finalized"
    CANCELLED = "cancelled"


class DraftFileProjection(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: UUID
    org_id: UUID
    draft_id: UUID
    user_id: UUID
    storage_path: str
    file_name: str
    file_size_bytes: int
    mime_type: str
    file_type: FileType
    upload_order: int
    prepared_file_id: UUID | None = None
    prepared_file_version_id: UUID | None = None
    prepared_storage_path: str | None = None
    created_at: datetime
    updated_at: datetime


class ProjectDraftProjection(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: UUID
    org_id: UUID
    user_id: UUID
    template_id: str | None = None
    extracted: dict[str, Any] = Field(default_factory=dict)
    form_fields: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime
    files: list[DraftFileProjection] = Field(default_factory=list)


class DraftPatchCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    organization_id: UUID | None = None
    template_id: str | None = Field(default=None, max_length=255)
    extracted: dict[str, Any] | None = None
    form_fields: dict[str, Any] | None = None
    expected_representative_file_id: UUID | None = None


class UploadReservationCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_name: str = Field(min_length=1, max_length=255)
    file_type: FileType
    content_type: str = Field(min_length=1, max_length=255)
    size_bytes: int = Field(ge=1, le=MAX_FILE_UPLOAD_BYTES)
    checksum_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class DraftFileReservationCommand(UploadReservationCommand):
    replace_draft_file_id: UUID | None = None


class UpRevReservationCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_name: str = Field(min_length=1, max_length=255)
    content_type: str = Field(min_length=1, max_length=255)
    size_bytes: int = Field(ge=1, le=MAX_FILE_UPLOAD_BYTES)
    checksum_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    change_summary: str | None = None
    cad_metadata_form: dict[str, Any] = Field(default_factory=dict)


class UploadReservationProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reservation_id: UUID
    operation_id: UUID
    owner_kind: UploadOwnerKind
    reservation_version: str
    state: UploadState
    expires_at: datetime
    draft_id: UUID | None = None
    project_id: UUID | None = None
    quick_review_item_id: UUID | None = None
    file_id: UUID | None = None
    file_version_id: UUID | None = None


class UploadReservationWithGrantProjection(UploadReservationProjection):
    signed_upload_url: str
    required_headers: dict[str, str] = Field(default_factory=dict)


class SignedUploadProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reservation_id: UUID
    signed_upload_url: str
    expires_at: datetime
    required_headers: dict[str, str] = Field(default_factory=dict)


class SignedDownloadProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    draft_file_id: UUID
    file_name: str
    signed_download_url: str
    expires_at: datetime


class FileProjection(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: UUID
    project_id: UUID | None
    quick_review_item_id: UUID | None = None
    name: str
    file_type: FileType
    current_version_id: UUID | None = None


class FileVersionProjection(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: UUID
    file_id: UUID
    version_number: int
    storage_path: str
    file_size_bytes: int
    mime_type: str


class UploadFinalizeProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    owner_kind: UploadOwnerKind
    draft_id: UUID | None = None
    project_id: UUID | None = None
    quick_review_item_id: UUID | None = None
    draft_file: DraftFileProjection | None = None
    draft: ProjectDraftProjection | None = None
    file: FileProjection | None = None
    file_version: FileVersionProjection | None = None


class UploadOperationProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reservation_id: UUID
    operation_id: UUID
    owner_kind: UploadOwnerKind
    reservation_version: str
    state: UploadState
    expires_at: datetime
    draft_id: UUID | None = None
    project_id: UUID | None = None
    quick_review_item_id: UUID | None = None
    file_id: UUID | None = None
    file_version_id: UUID | None = None


class ProjectDraftDeletionReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    state: str
