"""Organization API keys and API sessions (kyumi-app#128).

A member issues read-only keys for themselves; the owner sees and revokes
every member's. A key reads only together with an API session that its issuer
approved, signed in, within the last hour.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


ApiKeyScope = Literal["projects:read", "files:read", "issues:read"]
ApiKeyStatus = Literal["active", "expired", "revoked"]
ApiSessionStatus = Literal["pending", "approved", "denied", "expired"]


class CreateApiKeyCommand(BaseModel):
    """`expires_at` null means the key never expires."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(max_length=200)
    scopes: list[ApiKeyScope] = Field(max_length=10)
    expires_at: datetime | None


class ApiKeyProjection(BaseModel):
    """A key as the list shows it. The key itself is never in it, only its
    last four characters (`token_hint`)."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    org_id: UUID
    name: str
    token_hint: str
    scopes: list[ApiKeyScope]
    status: ApiKeyStatus
    created_at: datetime
    expires_at: datetime | None
    last_used_at: datetime | None
    user_id: UUID
    user_name: str | None
    # The end of the key's approved session while one is running.
    session_expires_at: datetime | None
    can_revoke: bool


class CreatedApiKeyProjection(ApiKeyProjection):
    """The create answer: the only time the key itself is sent."""

    key: str


class ApiKeyList(BaseModel):
    model_config = ConfigDict(extra="forbid")

    keys: list[ApiKeyProjection]
    # True for the owner, whose list holds every member's keys.
    includes_every_member: bool


class ApiSessionStarted(BaseModel):
    """The start answer: the only time the session token is sent. The program
    shows `user_code` and `approval_url` and polls `GET /v1/api-sessions/current`."""

    model_config = ConfigDict(extra="forbid")

    session_token: str
    user_code: str
    approval_url: str
    approve_by: datetime
    poll_interval_seconds: int


class ApiSessionState(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: ApiSessionStatus
    approve_by: datetime
    expires_at: datetime | None


class ApiSessionRequestProjection(BaseModel):
    """What the approval page shows the key's issuer."""

    model_config = ConfigDict(extra="forbid")

    user_code: str
    status: ApiSessionStatus
    key_name: str
    key_hint: str
    scopes: list[ApiKeyScope]
    requested_at: datetime
    approve_by: datetime
    requested_ip: str | None
    requested_user_agent: str | None
    expires_at: datetime | None


class ApiSessionDecisionCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    approve: bool
