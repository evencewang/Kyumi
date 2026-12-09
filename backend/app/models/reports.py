from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import BigInteger, Boolean, DateTime, Integer, Text, text
from sqlalchemy.dialects.postgresql import ENUM, JSONB, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


REPORT_TYPE = ENUM(
    "review_cycle",
    "project_timeline",
    name="report_type",
    create_type=False,
)
REPORT_RUN_STATUS = ENUM(
    "queued",
    "building_payload",
    "generating_ai",
    "validating_ai",
    "persisting",
    "succeeded",
    "failed",
    name="report_run_status",
    create_type=False,
)


class ReportRunRow(Base):
    __tablename__ = "report_runs"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    report_type: Mapped[str] = mapped_column(REPORT_TYPE, nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    review_session_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    # Historical report-snapshot reference only; never use this as live version state.
    revision_set_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    file_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    file_version_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    requested_by_user_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    status: Mapped[str] = mapped_column(
        REPORT_RUN_STATUS,
        nullable=False,
        server_default=text("'queued'::report_run_status"),
    )
    input_snapshot_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    input_manifest: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    input_manifest_hash: Mapped[str | None] = mapped_column(Text)
    snapshot_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    payload_version: Mapped[str | None] = mapped_column(Text)
    payload_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    payload_hash: Mapped[str | None] = mapped_column(Text)
    prompt_version: Mapped[str | None] = mapped_column(Text)
    model_name: Mapped[str | None] = mapped_column(Text)
    result_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    result_markdown: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    error_message: Mapped[str | None] = mapped_column(Text)
    retry_count: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    operation_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False, default=uuid4
    )
    idempotency_key: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False, default=uuid4
    )
    request_fingerprint: Mapped[str] = mapped_column(Text, nullable=False)
    include_ai: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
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
    revision: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("0")
    )
    terminal_receipt: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
