"""Share-link snapshot nodes and guests (rebuild ground; contract section 2.3).

The link table and its exact-file rows are read and written by
`app/repositories/snapshot_sharing.py` in SQL; these two tables are new.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import ARRAY, DateTime, Integer, Text, text
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class NodeSnapshotShareNode(Base):
    """One node of a shared subtree with the revision it showed (R192, R201).

    `release_node_id` is always the revision whose Issues the guest sees; for
    a shared draft it is the draft's from-revision, with `draft_id` alongside
    (R235).
    """

    __tablename__ = "node_snapshot_share_nodes"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    share_link_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    draft_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    parent_part_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    depth: Mapped[int] = mapped_column(Integer, nullable=False)
    # Repeated placements in the frozen subtree (app migration 20261023003100_node_share_permissions).
    occurrence_path: Mapped[list[UUID]] = mapped_column(
        ARRAY(PostgresUUID(as_uuid=True)), nullable=False, server_default=text("'{}'")
    )
    occurrence_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False, server_default=text("gen_random_uuid()")
    )
    parent_occurrence_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))


class ShareLinkVisitor(Base):
    """A guest of one share link, by the name they typed (R203, R233)."""

    __tablename__ = "share_link_visitors"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    share_link_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    # Verified, link-scoped visitor sessions (app migration 20261023003100_node_share_permissions).
    email: Mapped[str | None] = mapped_column(Text)
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    user_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    session_digest: Mapped[str | None] = mapped_column(Text)
    session_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
