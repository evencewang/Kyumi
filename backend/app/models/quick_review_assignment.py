"""Immutable assignment history; current file ownership remains authoritative."""
from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, text
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class QuickReviewAssignment(Base):
    __tablename__ = "quick_review_assignments"

    quick_review_item_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    file_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    file_version_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_release_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    created_root_release_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    assigned_by: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    operation_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    assigned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("now()"))
