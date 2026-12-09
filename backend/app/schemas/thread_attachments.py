from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


MAX_THREAD_ATTACHMENT_BYTES = 50 * 1024 * 1024


class ThreadAttachmentState(StrEnum):
    PENDING = "pending"
    READY = "ready"
    CANCELLED = "cancelled"
    DELETED = "deleted"


class ThreadAttachmentReservationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_name: str = Field(min_length=1, max_length=255)
    content_type: str = Field(min_length=1, max_length=127)
    size_bytes: int = Field(ge=1, le=MAX_THREAD_ATTACHMENT_BYTES)
    checksum_sha256: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{64}$",
    )
    # Optional owning reply: a message-owned attachment validates the exact
    # parent before any storage operation; null means a thread-root
    # attachment.
    message_id: UUID | None = Field(default=None)


class ThreadAttachmentUploadGrantRequest(ThreadAttachmentReservationRequest):
    thread_id: UUID


class ThreadAttachmentReservationV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attachment_id: UUID
    operation_id: UUID
    reservation_version: str
    state: ThreadAttachmentState
    expires_at: datetime | None
    message_id: UUID | None = None


class ThreadAttachmentUploadGrantV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attachment_id: UUID
    signed_upload_url: str
    expires_at: datetime
    required_headers: dict[str, str] = Field(default_factory=dict)


class ThreadAttachmentProjectionV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attachment_id: UUID
    thread_id: UUID
    message_id: UUID | None = None
    file_name: str
    content_type: str
    size_bytes: int
    uploaded_by: UUID | None
    created_at: datetime
    ready_at: datetime | None
    state: ThreadAttachmentState


class ThreadAttachmentOperationReceiptV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    attachment_id: UUID
    deletion_id: UUID
    state: ThreadAttachmentState


class ThreadAttachmentDownloadV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attachment_id: UUID
    file_name: str
    content_type: str
    size_bytes: int
    signed_download_url: str
    expires_at: datetime


class ThreadAttachmentOperationStatusV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    attachment_id: UUID
    thread_id: UUID
    state: ThreadAttachmentState
    expires_at: datetime | None
    ready_at: datetime | None
