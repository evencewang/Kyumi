"""The administrator-only organization security history projection."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


AuditCategory = Literal["authentication", "invitation", "permission"]


class SecurityAuditItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    org_id: UUID
    project_id: UUID | None = None
    occurred_at: datetime
    recorded_at: datetime
    category: AuditCategory
    event_type: str
    actor_kind: Literal["user", "system", "unknown"]
    actor_user_id: UUID | None = None
    actor_display_name: str | None = None
    target_user_id: UUID | None = None
    target_display_name: str | None = None
    target_email: str | None = None
    resource_type: str
    resource_id: UUID | None = None
    before_state: dict[str, Any] = Field(default_factory=dict)
    after_state: dict[str, Any] = Field(default_factory=dict)
    metadata: dict[str, Any] = Field(default_factory=dict)


class SecurityAuditPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[SecurityAuditItem] = Field(default_factory=list)
    next_cursor: str | None = None
    coverage_started_at: datetime | None = None
