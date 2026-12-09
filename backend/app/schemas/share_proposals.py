"""Wire contract for isolated external node proposals; no assembly commands."""
from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.schemas.file_uploads import UploadReservationCommand


class ProposalCapabilityCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    capability: str = Field(min_length=1, max_length=2048)


class CreateShareProposalCommand(ProposalCapabilityCommand):
    client_id: UUID
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=10000)

    @field_validator("name")
    @classmethod
    def trimmed_name(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Name cannot be blank.")
        return value.strip() if value is not None else None


class ProposalUploadCommand(UploadReservationCommand):
    capability: str = Field(min_length=1, max_length=2048)
    client_id: UUID
    slot: Literal["model", "drawing", "related"]
    replace_file_version_id: UUID | None = None


class ProposalReviewCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["accept", "reject"]
    approve_metadata: bool = False


class ProposalFileProjection(BaseModel):
    upload_id: UUID
    slot: Literal["model", "drawing", "related"]
    replace_file_version_id: UUID | None
    file_name: str
    file_type: Literal["cad", "pdf", "image", "other"]
    size_bytes: int
    state: Literal["pending", "finalized"]


class ShareProposalProjection(BaseModel):
    id: UUID
    share_link_id: UUID
    part_id: UUID
    author_user_id: UUID
    state: Literal["draft", "submitted", "accepted", "rejected"]
    name: str | None
    description: str | None
    # Distinguishes an explicit clear from an unchanged description.
    changed_fields: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    files: list[ProposalFileProjection]
    applied_draft_id: UUID | None


class ShareProposalsProjection(BaseModel):
    proposals: list[ShareProposalProjection]


class ProposalUploadProjection(BaseModel):
    upload_id: UUID
    signed_upload_url: str
    required_headers: dict[str, str]
    expires_at: datetime


class ProposalDownloadProjection(BaseModel):
    upload_id: UUID
    file_name: str
    url: str
    expires_at: datetime
