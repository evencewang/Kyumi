"""Snapshot grants: a link's audience, capabilities and frozen occurrence target."""
from __future__ import annotations

from datetime import datetime
from email.headerregistry import Address
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ShareRole = Literal["view", "comment", "edit"]
ShareAudience = Literal["anyone", "restricted"]


def normalize_email(value: str) -> str:
    value = value.strip().lower()
    try:
        address = Address(addr_spec=value)
    except (ValueError, IndexError) as error:
        raise ValueError("Enter one email address.") from error
    if not address.username or not address.domain or address.addr_spec.lower() != value:
        raise ValueError("Enter one email address.")
    return value


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RecipientGrant(StrictModel):
    email: str = Field(max_length=320)
    role: ShareRole = "view"
    _email = field_validator("email")(normalize_email)


class ShareSettings(StrictModel):
    audience: ShareAudience = "restricted"
    role: ShareRole = "view"
    allow_download: bool = False
    recipient_grants: list[RecipientGrant] = Field(default_factory=list, max_length=100)
    expires_at: datetime
    label: str | None = Field(default=None, max_length=200)

    @field_validator("recipient_grants")
    @classmethod
    def unique_recipients(cls, grants: list[RecipientGrant]) -> list[RecipientGrant]:
        if len({grant.email for grant in grants}) != len(grants):
            raise ValueError("Each recipient may appear once.")
        return grants

    @field_validator("expires_at")
    @classmethod
    def aware_expiry(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("Expiry must include a time zone.")
        return value

    @field_validator("label")
    @classmethod
    def clean_label(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None


class CreateShareLinkCommand(ShareSettings):
    access_mode: Literal["project_guest", "snapshot"] = "project_guest"
    part_id: UUID
    release_node_id: UUID | None = None
    draft_id: UUID | None = None
    occurrence_path: list[UUID] = Field(default_factory=list, max_length=64)
    structure_mode: Literal["live", "historical"] = "live"
    context_root_part_id: UUID | None = None
    context_release_node_id: UUID | None = None

    @model_validator(mode="after")
    def one_subject(self):
        if self.release_node_id is not None and self.draft_id is not None:
            raise ValueError("Choose a revision or draft, not both.")
        if self.structure_mode == "historical" and (self.draft_id is not None or self.release_node_id is None):
            raise ValueError("Historical structure requires an exact released revision.")
        if (self.context_root_part_id is None) != (self.context_release_node_id is None):
            raise ValueError("Provide both historical context identifiers.")
        if self.structure_mode != "historical" and self.context_root_part_id is not None:
            raise ValueError("Historical context requires historical structure mode.")
        if self.structure_mode == "historical" and self.occurrence_path and self.context_root_part_id is None:
            raise ValueError("A historical placement requires its inspection context.")
        return self


class UpdateShareLinkCommand(StrictModel):
    audience: ShareAudience | None = None
    role: ShareRole | None = None
    allow_download: bool | None = None
    recipient_grants: list[RecipientGrant] | None = Field(default=None, max_length=100)
    expires_at: datetime | None = None
    label: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def validate_changes(self):
        for name in self.model_fields_set - {"label"}:
            if getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null.")
        if self.expires_at is not None:
            ShareSettings.aware_expiry(self.expires_at)
        if self.recipient_grants is not None:
            ShareSettings.unique_recipients(self.recipient_grants)
        if "label" in self.model_fields_set:
            self.label = ShareSettings.clean_label(self.label)
        return self


class AcceptedShareGuest(StrictModel):
    user_id: UUID
    email: str
    expires_at: datetime


class InvitedShareMember(StrictModel):
    """Current organization access for an invited email, not an acceptance receipt."""

    user_id: UUID
    email: str
    role_key: Literal["org.owner", "org.admin", "org.user"]


class ShareLinkProjection(ShareSettings):
    access_mode: Literal["project_guest", "snapshot"] = "snapshot"
    id: UUID
    capability: str = Field(repr=False)
    project_id: UUID
    part_id: UUID
    release_node_id: UUID
    subject_kind: Literal["revision", "draft"]
    draft_id: UUID | None
    occurrence_path: list[UUID] = Field(default_factory=list)
    structure_mode: Literal["live", "historical"] = "live"
    context_root_part_id: UUID | None = None
    context_release_node_id: UUID | None = None
    created_at: datetime
    revoked_at: datetime | None
    revision: int
    accepted_guests: list[AcceptedShareGuest] = Field(default_factory=list)
    invited_members: list[InvitedShareMember] = Field(default_factory=list)


class ShareLinkListProjection(StrictModel):
    links: list[ShareLinkProjection]


class ShareCapabilityCommand(StrictModel):
    capability: str = Field(min_length=32, max_length=512, repr=False)
    visitor_token: str | None = Field(default=None, min_length=32, max_length=512, repr=False)


class ShareEntryProjection(StrictModel):
    access_mode: Literal["project_guest", "snapshot"]
    audience: ShareAudience
    requires_sign_in: bool


class ShareAcceptanceProjection(StrictModel):
    expires_at: datetime
    org_id: UUID
    project_id: UUID
    part_id: UUID
    release_node_id: UUID
    draft_id: UUID | None
    occurrence_path: list[UUID]
    structure_mode: Literal["live", "historical"]
    context_root_part_id: UUID | None
    context_release_node_id: UUID | None
    role_key: str
    already_accepted: bool


class ShareEmailRequest(ShareCapabilityCommand):
    email: str = Field(max_length=320)
    display_name: str = Field(min_length=1, max_length=200)
    _email = field_validator("email")(normalize_email)

    @field_validator("display_name")
    @classmethod
    def name_required(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Enter your name.")
        return value.strip()


class ShareEmailConfirm(ShareCapabilityCommand):
    challenge_id: UUID
    code: str = Field(pattern=r"^[0-9]{6}$", repr=False)


class ShareEmailChallengeProjection(StrictModel):
    challenge_id: UUID
    expires_at: datetime


class ShareVisitorSessionProjection(StrictModel):
    visitor_token: str = Field(repr=False)
    expires_at: datetime


class ShareCommentCommand(ShareCapabilityCommand):
    body: str = Field(min_length=1, max_length=20000)

    @field_validator("body")
    @classmethod
    def nonempty_body(cls, value: str):
        if not value.strip():
            raise ValueError("Write a message.")
        return value


class ShareIssueCommand(ShareCommentCommand):
    occurrence_id: UUID
    title: str = Field(min_length=1, max_length=300)
    kind: Literal["question", "finding", "blocker", "note"] = "question"

    @field_validator("title")
    @classmethod
    def nonempty_title(cls, value: str):
        if not value.strip():
            raise ValueError("Enter an issue title.")
        return value.strip()


class ShareBundleCommand(ShareCapabilityCommand):
    file_version_id: UUID
