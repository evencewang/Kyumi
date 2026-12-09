from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.authorization import PolicyRegistryProjection


class ProfileProjection(BaseModel):
    model_config = ConfigDict(extra="allow")

    full_name: str = ""
    avatar_url: str | None = None


class UpdateProfileCommand(BaseModel):
    """The caller's own name, as account setup saves it."""

    model_config = ConfigDict(extra="forbid")

    full_name: str = Field(max_length=200)

    @field_validator("full_name")
    @classmethod
    def trimmed(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("full_name must not be blank")
        return value


class AuthContextProjection(BaseModel):
    """Stable projection returned by the existing auth-context SQL boundary."""

    model_config = ConfigDict(extra="forbid")

    profile: ProfileProjection | None = None
    org_memberships: list[dict[str, Any]] = Field(default_factory=list)
    capabilities: dict[str, Any] = Field(default_factory=dict)
    policy_registry: PolicyRegistryProjection | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
    )


class BootstrapOrganizationCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # A raw guard against huge bodies; the 200-character rule is measured on
    # the cleaned name (`organization_name`), which answers ORG_NAME_INVALID.
    name: str = Field(min_length=1, max_length=1000)
    slug: str | None = Field(default=None, max_length=120)


class InviteLifetime(BaseModel):
    """How long an invite link lasts, as the inviter chose it: a number and a
    unit. The service holds it to 1 hour to 30 days; the bound here only keeps
    the number a number a timedelta can hold."""

    model_config = ConfigDict(extra="forbid")

    value: int = Field(ge=1, le=10_000)
    unit: Literal["hours", "days", "weeks"]


class CreateOrganizationInviteCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=320)
    role_key: Literal["org.admin", "org.user"] = "org.user"
    # None is the default lifetime, 1 week.
    expires_in: InviteLifetime | None = None


class UpdateOrganizationMemberRoleCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role_key: Literal["org.admin", "org.user"]


class InviteTokenCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=1, max_length=2048, repr=False)


class InviteResolutionProjection(BaseModel):
    """A pending invite as its link resolves it, before sign-in: the org it
    joins, the role, and who sent it, "Invited by <name>" (R303). Every key is
    sent; `invited_by_name` is null when the inviter's name is blank or
    unknown, never an email."""

    model_config = ConfigDict(extra="forbid")

    invite_id: UUID
    status: str
    expires_at: datetime
    org_id: UUID
    org_name: str
    org_slug: str
    role_key: str
    invited_by_name: str | None


class TransferOrganizationOwnershipCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: UUID


class MemberRemovalPreviewProjection(BaseModel):
    """What removing a person would take, for the owner's confirm: "Remove
    Jamie T? 2 drafts go, 1 ask is withdrawn, 1 ask is sent back, 3 tasks are
    scrapped." (R102, R172, R237, R238; contract section 4.7). Open to more
    counts, as the projections these windows read are."""

    model_config = ConfigDict(extra="allow")

    # Their live drafts, in review too.
    drafts: int = Field(ge=0)
    # The asks on their drafts and the asks they sent on others' drafts.
    asks_withdrawn: int = Field(ge=0)
    # The asks on others' drafts still waiting on their answer.
    asks_sent_back: int = Field(ge=0)
    # Their open tasks.
    tasks_scrapped: int = Field(ge=0)
