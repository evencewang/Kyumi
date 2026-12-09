from __future__ import annotations

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import BigInteger, Boolean, DateTime, Integer, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class ModelStructureExtraction(Base):
    __tablename__ = "model_structure_extractions"
    __table_args__ = (
        UniqueConstraint(
            "file_version_id",
            name="model_structure_extractions_file_version_id_key",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    file_version_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    quick_review_item_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    input_manifest: Mapped[dict[str, object]] = mapped_column(JSONB, nullable=False)
    input_manifest_hash: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'pending'::text")
    )
    has_model_structure: Mapped[bool | None] = mapped_column(Boolean)
    reason: Mapped[str | None] = mapped_column(Text)
    step_schema: Mapped[str | None] = mapped_column("schema", Text)
    counts: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    manifest_path: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    error_message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    requested_by_user_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    operation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    source_storage_path: Mapped[str | None] = mapped_column(Text)
    attempt_count: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )
    lease_owner: Mapped[str | None] = mapped_column(Text)
    lease_token: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    generation: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    manifest_checksum: Mapped[str | None] = mapped_column(Text)
    terminal_receipt: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revision: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("0")
    )
