"""Unpublished composer identities. Private authority ledgers are accessed through SQL ports."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Boolean, BigInteger, DateTime, Text, text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class IssueUploadStage(Base):
    __tablename__ = "issue_upload_stages"
    id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    actor_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    project_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    composer_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    release_node_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    target: Mapped[dict[str, Any]] = mapped_column(JSONB)
    state: Mapped[str] = mapped_column(Text, default="open")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    publish_operation_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    thread_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))


class IssueUploadFile(Base):
    __tablename__ = "issue_upload_stage_files"
    id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    actor_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    project_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    stage_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    file_name: Mapped[str] = mapped_column(Text)
    content_type: Mapped[str] = mapped_column(Text)
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    checksum_sha256: Mapped[str] = mapped_column(Text)
    allocation_generation_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    allocation_gateway_origin: Mapped[str] = mapped_column(Text)
    ingress_key: Mapped[str] = mapped_column(Text)
    verified_key: Mapped[str | None] = mapped_column(Text)
    verified_attempt_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    state: Mapped[str] = mapped_column(Text, default="reserved")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("clock_timestamp()")
    )
    ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    verified_sha256: Mapped[str | None] = mapped_column(Text)
    attachment_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    adoption_operation_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))


class IssueUploadOperation(Base):
    __tablename__ = "issue_upload_operations"
    id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    actor_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    operation_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    command_kind: Mapped[str] = mapped_column(Text)
    completed: Mapped[bool] = mapped_column(Boolean, default=True)
    request_hash: Mapped[str] = mapped_column(Text)
    stage_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    file_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("clock_timestamp()")
    )
