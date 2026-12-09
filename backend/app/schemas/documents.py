from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


DocumentCategory = Literal["Engineering", "Quality", "Commercial"]
DocumentStatus = Literal["Draft", "Shared", "In Review", "Signed"]


class _ClosedModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DocumentProjection(_ClosedModel):
    id: UUID
    project_id: UUID
    file_version_id: UUID | None = None
    file_name: str
    category: DocumentCategory
    revision: str | None = None
    uploaded_by: UUID | None = None
    status: DocumentStatus
    created_at: datetime
    uploader_name: str
    project_name: str | None = None
    version: int = Field(default=1, ge=1)
    download_available: bool


class DocumentPage(_ClosedModel):
    items: list[DocumentProjection]
    next_cursor: str | None = None


class DocumentDownloadGrant(_ClosedModel):
    document_id: UUID
    download_url: str
    file_name: str
    expires_at: datetime
