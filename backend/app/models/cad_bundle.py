from __future__ import annotations

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import BigInteger, DateTime, Integer, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class CadBundle(Base):
    """One CAD bundle record per project file version (kyumi-app 20260930100000_cad_bundles_lab.sql).

    The bundle objects are storage-only under {org}/{fv}/cad/{bundle_digest}/{generation}/;
    this row holds status, lease, the lab bundle id and contract, the object paths and sizes, the
    file's units and author system, the converter version, counts and the kernel identity.
    """

    __tablename__ = "cad_bundles"
    __table_args__ = (
        UniqueConstraint("file_version_id", name="cad_bundles_file_version_id_key"),
    )

    id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True, default=uuid4)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    file_version_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'pending'::text"))
    work_kind: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'build'::text"))
    bundle_digest: Mapped[str | None] = mapped_column(Text)
    digest_inputs: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    generation: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    display_path: Mapped[str | None] = mapped_column(Text)
    display_bytes: Mapped[int | None] = mapped_column(BigInteger)
    retained_path: Mapped[str | None] = mapped_column(Text)
    retained_bytes: Mapped[int | None] = mapped_column(BigInteger)
    thumbnail_path: Mapped[str | None] = mapped_column(Text)
    thumbnail_bytes: Mapped[int | None] = mapped_column(BigInteger)
    source_units: Mapped[str | None] = mapped_column(Text)
    author_system: Mapped[str | None] = mapped_column(Text)
    converter_version: Mapped[str | None] = mapped_column(Text)
    counts: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    kernel: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    error_code: Mapped[str | None] = mapped_column(Text)
    error_message: Mapped[str | None] = mapped_column(Text)
    requested_by_user_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    operation_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    source_storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    input_manifest: Mapped[dict[str, object]] = mapped_column(JSONB, nullable=False)
    input_manifest_hash: Mapped[str] = mapped_column(Text, nullable=False)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )
    lease_owner: Mapped[str | None] = mapped_column(Text)
    lease_token: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    terminal_receipt: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revision: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
