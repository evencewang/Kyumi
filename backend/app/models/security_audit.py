from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import DateTime, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class OrganizationSecurityAuditEvent(Base):
    __tablename__ = "org_security_audit_events"

    id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PgUUID(as_uuid=True))
    project_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    category: Mapped[str] = mapped_column(Text)
    event_type: Mapped[str] = mapped_column(Text)
    actor_kind: Mapped[str] = mapped_column(Text)
    actor_user_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    actor_display_name: Mapped[str | None] = mapped_column(Text)
    target_user_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    target_display_name: Mapped[str | None] = mapped_column(Text)
    target_email: Mapped[str | None] = mapped_column(Text)
    resource_type: Mapped[str] = mapped_column(Text)
    resource_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    operation_id: Mapped[UUID | None] = mapped_column(PgUUID(as_uuid=True))
    source_key: Mapped[str] = mapped_column(Text)
    before_state: Mapped[dict[str, Any]] = mapped_column(JSONB)
    after_state: Mapped[dict[str, Any]] = mapped_column(JSONB)
    metadata_json: Mapped[dict[str, Any]] = mapped_column("metadata", JSONB)
