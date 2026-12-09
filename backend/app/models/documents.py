from __future__ import annotations

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, Text, text
from sqlalchemy.dialects.postgresql import ENUM, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


DOCUMENT_CATEGORY = ENUM(
    "Engineering",
    "Quality",
    "Commercial",
    name="document_category",
    create_type=False,
)
DOCUMENT_STATUS = ENUM(
    "Draft",
    "Shared",
    "In Review",
    "Signed",
    name="document_status",
    create_type=False,
)


class Document(Base):
    __tablename__ = "documents"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    file_version_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    file_name: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(
        DOCUMENT_CATEGORY,
        nullable=False,
        server_default=text("'Engineering'::document_category"),
    )
    revision: Mapped[str | None] = mapped_column(Text)
    uploaded_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    status: Mapped[str] = mapped_column(
        DOCUMENT_STATUS,
        nullable=False,
        server_default=text("'Draft'::document_status"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    storage_path: Mapped[str | None] = mapped_column(Text)
    upload_operation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    upload_request_hash: Mapped[str | None] = mapped_column(Text)
