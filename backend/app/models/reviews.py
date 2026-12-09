from __future__ import annotations

from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import Boolean, Date, DateTime, Integer, Text, text
from sqlalchemy.dialects.postgresql import ENUM, JSONB, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


REVIEW_SESSION_STATUS = ENUM(
    "draft",
    "open",
    "in_review",
    "closed",
    name="review_session_status",
    create_type=False,
)
REVIEW_PARTICIPANT_ROLE = ENUM(
    "reviewer",
    "watcher",
    name="review_participant_role",
    create_type=False,
)
REVIEW_DECISION_OUTCOME = ENUM(
    "accepted",
    "modifications_requested",
    "rejected",
    name="review_decision_outcome",
    create_type=False,
)
MILESTONE_CODE = ENUM(
    "EVT",
    "DVT",
    "PVT",
    "MP",
    "FVT",
    "TOOL",
    "DFM",
    name="milestone_code",
    create_type=False,
)
MILESTONE_STATUS = ENUM(
    "completed",
    "active",
    "upcoming",
    name="milestone_status",
    create_type=False,
)
SUB_MILESTONE_STATUS = ENUM(
    "completed",
    "in_progress",
    "upcoming",
    name="sub_milestone_status",
    create_type=False,
)


class ReviewSession(Base):
    __tablename__ = "review_sessions"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    checkin_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    title: Mapped[str | None] = mapped_column(Text)
    session_type: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'document_review'::text")
    )
    status: Mapped[str] = mapped_column(
        REVIEW_SESSION_STATUS,
        nullable=False,
        server_default=text("'draft'::review_session_status"),
    )
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    context_note: Mapped[str | None] = mapped_column(Text)
    engineering_context: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ReviewSessionAssignee(Base):
    __tablename__ = "review_session_assignees"

    session_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    responsibility: Mapped[str] = mapped_column(
        REVIEW_PARTICIPANT_ROLE,
        nullable=False,
        server_default=text("'reviewer'::review_participant_role"),
    )
    assigned_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ReviewDecision(Base):
    """Append-only engineering decision; never attach ORM delete cascades."""

    __tablename__ = "review_decisions"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    review_session_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    checkin_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    decided_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    decided_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    outcome: Mapped[str] = mapped_column(REVIEW_DECISION_OUTCOME, nullable=False)
    decision_note: Mapped[str] = mapped_column(Text, nullable=False)
    unresolved_issue_snapshot: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    unresolved_issue_acknowledged: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ReviewCommandReceipt(Base):
    __tablename__ = "review_command_receipts"

    actor_user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    command_kind: Mapped[str] = mapped_column(Text, primary_key=True)
    idempotency_key: Mapped[str] = mapped_column(Text, primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    operation_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    request_hash: Mapped[str] = mapped_column(Text, nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    result: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )


class Milestone(Base):
    __tablename__ = "milestones"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    code: Mapped[str] = mapped_column(MILESTONE_CODE, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        MILESTONE_STATUS,
        nullable=False,
        server_default=text("'upcoming'::milestone_status"),
    )
    sort_order: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )


class SubMilestone(Base):
    __tablename__ = "sub_milestones"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    milestone_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        SUB_MILESTONE_STATUS,
        nullable=False,
        server_default=text("'upcoming'::sub_milestone_status"),
    )
    started: Mapped[date | None] = mapped_column(Date)
    target: Mapped[date | None] = mapped_column(Date)
    owner: Mapped[str | None] = mapped_column(Text)


class MilestoneCheck(Base):
    __tablename__ = "milestone_checks"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    sub_milestone_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    label: Mapped[str] = mapped_column(Text, nullable=False)
    completed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
