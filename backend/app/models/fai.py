from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import BigInteger, Boolean, DateTime, Integer, Numeric, Text, text
from sqlalchemy.dialects.postgresql import ENUM, JSONB, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


FAI_STATUS = ENUM(
    "draft",
    "submitted",
    "approved",
    "rejected",
    "superseded",
    name="fai_status",
    create_type=False,
)
FAI_DECISION = ENUM(
    "pass",
    "fail",
    "pass_with_deviation",
    "pass_with_waiver",
    name="fai_decision",
    create_type=False,
)


class FaiReportRow(Base):
    __tablename__ = "fai_reports"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    milestone_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    file_version_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    external_contact_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    tool_version: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'T1'::text")
    )
    report_number: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        FAI_STATUS, nullable=False, server_default=text("'draft'::fai_status")
    )
    decision: Mapped[str | None] = mapped_column(FAI_DECISION)
    decided_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    aggregate_version: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("1")
    )


class FaiCharacteristicRow(Base):
    __tablename__ = "fai_characteristics"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    report_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    feature_label: Mapped[str] = mapped_column(Text, nullable=False)
    drawing_zone: Mapped[str | None] = mapped_column(Text)
    nominal: Mapped[Decimal | None] = mapped_column(Numeric)
    tolerance_plus: Mapped[Decimal | None] = mapped_column(Numeric)
    tolerance_minus: Mapped[Decimal | None] = mapped_column(Numeric)
    unit: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'mm'::text")
    )
    measurement_method: Mapped[str | None] = mapped_column(Text)
    is_critical: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    annotation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class FaiMeasurementRow(Base):
    __tablename__ = "fai_measurements"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    characteristic_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    measured_value: Mapped[Decimal | None] = mapped_column(Numeric)
    is_pass: Mapped[bool | None] = mapped_column(Boolean)
    deviation_note: Mapped[str | None] = mapped_column(Text)
    measured_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    measured_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class FaiOperationReceipt(Base):
    __tablename__ = "fai_operation_receipts"

    receipt_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    actor_user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    idempotency_key: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    method: Mapped[str] = mapped_column(Text, nullable=False)
    canonical_route: Mapped[str] = mapped_column(Text, nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    report_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    request_fingerprint: Mapped[str] = mapped_column(Text, nullable=False)
    response_payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ExternalContactRow(Base):
    __tablename__ = "external_contacts"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    company: Mapped[str] = mapped_column(Text, nullable=False)
    email: Mapped[str] = mapped_column(Text, nullable=False)
    role: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''"))
    avatar_color: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'#6B7280'")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
