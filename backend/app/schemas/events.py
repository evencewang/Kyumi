from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class DomainEventActor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["interactive_user", "system", "worker"]
    id: UUID | None


class DomainEventEnvelopeV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: UUID
    dedupe_id: str
    event_type: str
    event_version: int
    delivery_scope: Literal["project", "organization", "principal_self"]
    project_id: UUID | None
    organization_id: UUID | None
    subject_user_id: UUID | None
    aggregate_type: str
    aggregate_id: UUID
    aggregate_revision: int | str
    actor: DomainEventActor
    operation_id: UUID
    occurred_at: datetime
    committed_at: datetime
    cursor: str
    schema_version: Literal[1] = 1
    payload: dict[str, Any]


class StreamReadyV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cursor: str
    action: Literal["refetch_projection"] = "refetch_projection"


class StreamAccessRevokedV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["stop_delivery"] = "stop_delivery"
