"""External changes stay isolated from project files until an explicit member review."""
from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import BigInteger, DateTime, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class ShareProposal(Base):
    __tablename__ = "share_proposals"

    id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    share_link_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    author_user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    baseline_release_node_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    baseline_draft_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    baseline: Mapped[dict] = mapped_column(JSONB, nullable=False)
    changes: Mapped[dict] = mapped_column(JSONB, nullable=False)
    state: Mapped[str] = mapped_column(Text, nullable=False)
    applied_draft_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    reviewed_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ShareProposalUpload(Base):
    __tablename__ = "share_proposal_uploads"

    id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    proposal_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    slot: Mapped[str] = mapped_column(Text, nullable=False)
    replace_file_version_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    file_name: Mapped[str] = mapped_column(Text, nullable=False)
    file_type: Mapped[str] = mapped_column(Text, nullable=False)
    content_type: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    checksum_sha256: Mapped[str] = mapped_column(Text, nullable=False)
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    state: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
