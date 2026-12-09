from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Integer,
    Numeric,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import ENUM, JSONB, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


# The Issue kinds on the wire are question, finding, blocker and note (R120);
# issue, signoff_request and design_question stay in the type until the table
# rename (DFM still writes issue, read as finding).
THREAD_TYPE = ENUM(
    "issue",
    "question",
    "signoff_request",
    "design_question",
    "note",
    "finding",
    "blocker",
    name="thread_type",
    create_type=False,
)
THREAD_STATUS = ENUM(
    "open",
    "in_progress",
    "resolved",
    "closed",
    name="thread_status",
    create_type=False,
)
THREAD_MESSAGE_TYPE = ENUM(
    "comment",
    "system",
    "decision",
    name="thread_message_type",
    create_type=False,
)
ANNOTATION_SHAPE = ENUM(
    "pin",
    "arrow",
    "rect",
    "circle",
    "freehand",
    "text",
    "gdt",
    "pin_3d",
    name="annotation_shape",
    create_type=False,
)
ANNOTATION_CATEGORY = ENUM(
    "tolerance",
    "material",
    "surface",
    "geometry",
    "assembly",
    "structural",
    "electrical",
    "cost",
    "general",
    name="annotation_category",
    create_type=False,
)
ISSUE_PRIORITY = ENUM(
    "low",
    "medium",
    "high",
    "critical",
    name="issue_priority",
    create_type=False,
)


class Thread(Base):
    __tablename__ = "threads"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    quick_review_item_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    review_session_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    file_version_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    part_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    checkin_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    thread_type: Mapped[str] = mapped_column(
        THREAD_TYPE, nullable=False, server_default=text("'note'::thread_type")
    )
    title: Mapped[str] = mapped_column(Text, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''::text"))
    status: Mapped[str] = mapped_column(
        THREAD_STATUS, nullable=False, server_default=text("'open'::thread_status")
    )
    resolved_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Reversible archive marker (complete-mnt-thread-collaboration): archived
    # threads keep their status and content frozen until an authorized
    # restore. `archived_by` follows the existing `created_by` actor pattern
    # (plain uuid, no FK) so a later-deleted profile cannot destroy the
    # archiving identity.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archived_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    client_operation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    # Aggregate edit provenance (track-revision-edit-provenance): stamped only
    # inside authorized FastAPI mutation transactions, for direct
    # saved-revision threads only. Legacy rows stay null until their first
    # included post-rollout edit — no backfill. `last_edited_by_user_id`
    # follows the existing `created_by` pattern (plain uuid, no FK) so a
    # later-deleted profile cannot destroy provenance; the display name is
    # the editor's real-name snapshot at stamp time.
    last_edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_edited_by_user_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    last_editor_display_name: Mapped[str | None] = mapped_column(Text)
    # Description edit provenance (description-edited-by): who last changed
    # the Issue's description text, and when, for "Edited by Dana K · 2m".
    # Same rules as the aggregate stamp above, but only a real change to
    # `body` stamps it; creation leaves it null ("Posted by"), and legacy
    # rows stay null until their next description edit — no backfill.
    body_edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    body_edited_by_user_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    body_editor_display_name: Mapped[str | None] = mapped_column(Text)
    # Rebuild ground: an Issue belongs to the revision (release node) it was
    # raised on; only Carry forward moves it (R25, R38, R189). New code never
    # writes checkin_id.
    release_node_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    from_release_node_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    severity: Mapped[str | None] = mapped_column(Text)
    outcome: Mapped[str | None] = mapped_column(Text)
    reopened: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    carry: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    born_as_task: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    draft_label: Mapped[str | None] = mapped_column(Text)
    pinned_file_version_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    # A share-link guest's Issue: created_by is null, the typed name is kept
    # (R230).
    visitor_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    author_display_name: Mapped[str | None] = mapped_column(Text)


class ThreadMessage(Base):
    __tablename__ = "thread_messages"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    author_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    activity: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    message_type: Mapped[str] = mapped_column(
        THREAD_MESSAGE_TYPE,
        nullable=False,
        server_default=text("'comment'::thread_message_type"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    # A Comment edited by its author (R174); a guest's Comment (R230).
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    visitor_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    author_display_name: Mapped[str | None] = mapped_column(Text)


class Annotation(Base):
    __tablename__ = "annotations"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    file_version_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    page_number: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))
    shape: Mapped[str] = mapped_column(
        ANNOTATION_SHAPE,
        nullable=False,
        server_default=text("'pin'::annotation_shape"),
    )
    x_percent: Mapped[Decimal | None] = mapped_column(Numeric)
    y_percent: Mapped[Decimal | None] = mapped_column(Numeric)
    geometry: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    # A pin's severity (crit, maj, min), chosen at placement (R168); a
    # guest's pin (R230). It is also what makes a 2D `pin` the Issue's pin
    # on a drawing (R325; `issue_pin_filter`): a raise's own 2D annotation
    # never carries one.
    severity: Mapped[str | None] = mapped_column(Text)
    visitor_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    author_display_name: Mapped[str | None] = mapped_column(Text)
    # An Issue's pin, on a model or a drawing, placed on a live draft's file:
    # that draft's tag, "Draft 2 › 3" or its name (R212, R325); null on a
    # revision's own file. The database admits it on a pin row alone
    # (`annotations_draft_label_bounded`: `pin_3d`, or `pin` with a
    # severity); this model declares none of the table's checks.
    draft_label: Mapped[str | None] = mapped_column(Text)


class DfmThreadDetail(Base):
    __tablename__ = "dfm_thread_details"

    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    category: Mapped[str] = mapped_column(
        ANNOTATION_CATEGORY,
        nullable=False,
        server_default=text("'general'::annotation_category"),
    )
    location_label: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("''::text")
    )
    pin_number: Mapped[int | None] = mapped_column(Integer)
    workflow_status: Mapped[str] = mapped_column(
        THREAD_STATUS,
        nullable=False,
        server_default=text("'open'::thread_status"),
    )
    priority: Mapped[str] = mapped_column(
        ISSUE_PRIORITY,
        nullable=False,
        server_default=text("'medium'::issue_priority"),
    )
    tags: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, server_default=text("'{}'::text[]")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)


class ThreadAttachment(Base):
    __tablename__ = "thread_attachments"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    # Optional owning reply: null is a thread-root attachment, a value is a
    # message-owned one. Composite (org_id, thread_id, message_id) FK keeps
    # the parent bound to its exact tenant/thread/message identity.
    message_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    file_name: Mapped[str] = mapped_column(Text, nullable=False)
    mime_type: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    uploaded_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    status: Mapped[str] = mapped_column(Text, nullable=False)
    client_operation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)


class ThreadAttachmentDeletion(Base):
    __tablename__ = "thread_attachment_deletions"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    attachment_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    uploaded_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    requested_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    client_operation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)


class CollaborationCommandReceipt(Base):
    __tablename__ = "collaboration_command_receipts"

    actor_user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    command_kind: Mapped[str] = mapped_column(Text, primary_key=True)
    operation_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    request_hash: Mapped[str] = mapped_column(Text, nullable=False)
    project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    quick_review_item_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    result: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)


class Task(Base):
    """A Task under an Issue: Investigate, Change or Verify (R60, R124)."""

    __tablename__ = "tasks"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    type: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    owner_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    due: Mapped[date | None] = mapped_column(Date)
    state: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'open'::text")
    )
    fields: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    made_by: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    made_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    done_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reopened_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    reopened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ThreadRead(Base):
    """When one person last read one Issue; drives the unread mark (R123)."""

    __tablename__ = "thread_reads"

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    last_read_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ThreadMention(Base):
    """A mention in an Issue or Comment, cleared once opened (R122, R171); its
    person's `mentioned` Inbox item points at it (activity-inbox).

    `created_by` is null when a guest wrote the mention (R236).
    """

    __tablename__ = "thread_mentions"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    thread_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    message_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    mentioned_user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    cleared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
