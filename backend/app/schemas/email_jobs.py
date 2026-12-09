"""Versioned staff email jobs: explicit audience, prepare, confirm, submit."""
from __future__ import annotations

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictStr,
    field_validator,
    model_validator,
)

from app.schemas.email_broadcasts import CAMPAIGN_PATTERN, CreateEmailBroadcastCommand
from app.services.email_job_rendering import normalize_username


def normalize_recipients(values):
    addresses = CreateEmailBroadcastCommand._recipient_emails(values)
    if any(len(address) > 320 for address in addresses):
        raise ValueError("Email addresses must be at most 320 characters.")
    return addresses


class EmailJobContent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    topic: StrictStr = Field(default="product.features", min_length=1, max_length=64)
    subject: StrictStr = Field(min_length=1, max_length=200)
    html_body: StrictStr = Field(min_length=1, max_length=262144)
    text_body: StrictStr = Field(min_length=1, max_length=131072)
    content_format: Literal["fragment", "document"] = "fragment"
    recipient_usernames: dict[StrictStr, StrictStr | None] = Field(default_factory=dict, max_length=10000, strict=True)

    @field_validator("recipient_usernames")
    @classmethod
    def usernames(cls, values):
        normalized = {}
        for email, value in values.items():
            email = normalize_recipients([email])[0]
            username = normalize_username(value)
            if username is None:
                continue
            if email in normalized and normalized[email] != username:
                raise ValueError("A recipient cannot have conflicting usernames.")
            normalized[email] = username
        return dict(sorted(normalized.items()))

    @field_validator("subject")
    @classmethod
    def no_header_injection(cls, value: str) -> str:
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("Subject must contain only printable characters.")
        if any(token in value for token in ("{{", "{%", "{#")):
            raise ValueError("Subject does not support email template syntax.")
        return value


class PrepareEmailJob(EmailJobContent):
    campaign: StrictStr = Field(pattern=CAMPAIGN_PATTERN)
    audience_source: Literal["subscribers", "file"] = "subscribers"
    recipient_emails: list[StrictStr] | None = Field(default=None, min_length=1, max_length=10000, strict=True)
    dry_run: StrictBool = False

    @field_validator("recipient_emails")
    @classmethod
    def addresses(cls, values):
        return normalize_recipients(values)

    @model_validator(mode="after")
    def audience(self) -> Self:
        if (self.audience_source == "file") != (self.recipient_emails is not None):
            raise ValueError("Only file audiences require recipient_emails; an empty list never means subscribers.")
        if self.recipient_usernames and (self.audience_source != "file" or not self.recipient_usernames.keys() <= set(self.recipient_emails)):
            raise ValueError("Recipient usernames must belong to the selected file audience.")
        return self


class SubmitEmailJob(BaseModel):
    model_config = ConfigDict(extra="forbid")
    campaign: StrictStr = Field(pattern=CAMPAIGN_PATTERN)
    expected_recipients: int = Field(ge=0, strict=True)


class RetryEmailJob(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dry_run: StrictBool = False


class TestEmailJob(EmailJobContent):
    to: list[StrictStr] = Field(min_length=1, max_length=5, strict=True)

    @field_validator("to")
    @classmethod
    def addresses(cls, values):
        return normalize_recipients(values)

    @model_validator(mode="after")
    def username_audience(self) -> Self:
        if not self.recipient_usernames.keys() <= set(self.to):
            raise ValueError("Recipient usernames must belong to the selected test recipients.")
        return self


class EmailJobStatus(BaseModel):
    id: UUID
    topic: str
    campaign: str
    subject: str
    created_at: datetime
    state: str
    finished: bool
    queued: int = 0
    sending: int = 0
    accepted: int = 0
    delivered: int = 0
    bounced: int = 0
    dropped: int = 0
    failed: int = 0
    unknown: int = 0
    cancelled: int = 0
    failure_codes: dict[str, int] = Field(default_factory=dict)


class EmailJobPreview(BaseModel):
    plan_id: UUID | None = None
    topic: str
    campaign: str
    recipients: int
    excluded: dict[str, int]
    expires_at: datetime | None = None
    existing_job: EmailJobStatus | None = None
