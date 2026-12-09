"""Drafts and up-rev asks (rebuild ground; contract section 2.3).

A node's revision changes only by its own up-rev (R1). A draft starts from one
released revision, holds its files by reference, and is sent for up-rev with
optional approvers; the last answer releases (R39, R42, R43, R45, R47).
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, Integer, Text, text
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class Draft(Base):
    """One draft of one node, started from a released revision, its base
    (R39, R105; batch 03: any released revision of the node).

    `state` is open or in_review; a draft is soft-deleted, and deleting it
    removes its file rows while the file versions stay (R30, R155).
    """

    __tablename__ = "drafts"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    from_release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    name: Mapped[str | None] = mapped_column(Text)
    note: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''::text"))
    state: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'open'::text")
    )
    # The number the draft becomes, chosen at its start (batch 03); null on
    # drafts opened before it, which read the latest plus one.
    target_revision_number: Mapped[int | None] = mapped_column(Integer)
    created_by: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))


class DraftFile(Base):
    """A draft's file by reference in one slot: model, drawing or related.

    At most one model and one drawing per draft; any number of related rows
    (R13, R37, R50, R164, R263), each carrying its classification (R336).
    """

    __tablename__ = "draft_files"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    draft_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    slot: Mapped[str] = mapped_column(Text, nullable=False)
    file_version_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    added_by: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    replaced_line: Mapped[str | None] = mapped_column(Text)
    # A related row's kind, kept through the up-rev so the release writes it
    # onto the revision's association (R336); null on a model or drawing row,
    # and on a related row written before the column existed, which releases
    # as the from-revision's kind, else "others".
    classification: Mapped[str | None] = mapped_column(Text)


class UprevRequest(Base):
    """One send of a draft for up-rev (R42, R45, R47, R144).

    `state` is pending, approved, sent_back or withdrawn; an approved ask
    names the release it made. One pending ask per draft.
    """

    __tablename__ = "uprev_requests"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    draft_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    sent_by: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    sent_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    note: Mapped[str] = mapped_column(Text, nullable=False)
    state: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'pending'::text")
    )
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    released_node_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    target_revision_number: Mapped[int] = mapped_column(Integer, nullable=False)


class UprevApprover(Base):
    """An approver picked at Send; all must approve (R43, R47)."""

    __tablename__ = "uprev_approvers"

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    request_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    answer: Mapped[str | None] = mapped_column(Text)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    answer_note: Mapped[str | None] = mapped_column(Text)
