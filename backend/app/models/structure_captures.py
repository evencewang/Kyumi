from datetime import datetime
from uuid import UUID

from sqlalchemy import ARRAY, DateTime, Integer, Text, text
from sqlalchemy.dialects.postgresql import DOUBLE_PRECISION, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class AssemblyStructureCapture(Base):
    __tablename__ = "assembly_structure_captures"

    release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    root_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    capture_reason: Mapped[str] = mapped_column(Text, nullable=False)
    captured_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )


class AssemblyStructureCaptureUsage(Base):
    __tablename__ = "assembly_structure_capture_usages"

    release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    usage_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    parent_assembly_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    child_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    usage_row_version: Mapped[int] = mapped_column(Integer, nullable=False)
    occurrence_name: Mapped[str | None] = mapped_column(Text)
    reference_designator: Mapped[str | None] = mapped_column(Text)
    local_transform: Mapped[list[float]] = mapped_column(
        ARRAY(DOUBLE_PRECISION), nullable=False
    )
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False)
