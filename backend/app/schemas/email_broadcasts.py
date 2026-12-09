"""Staff email broadcasts (OpenSpec change email-notifications)."""

from __future__ import annotations

from datetime import datetime
from email.errors import HeaderParseError
from email.headerregistry import Address
from typing import Self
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

CAMPAIGN_PATTERN = r"^[a-z0-9][a-z0-9._-]{0,79}$"  # the column's check constraint


class EmailBroadcastContent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: StrictStr = Field(min_length=1, max_length=64)
    subject: StrictStr = Field(min_length=1, max_length=200)
    # A trusted fragment the layout wraps; the CLI renders Markdown to it.
    html_body: StrictStr = Field(min_length=1, max_length=262144)
    text_body: StrictStr = Field(min_length=1, max_length=131072)


class CreateEmailBroadcastCommand(EmailBroadcastContent):
    campaign: StrictStr = Field(pattern=CAMPAIGN_PATTERN)
    dry_run: StrictBool = False
    # The omitted default preserves the original all-subscribers API. An explicit
    # null or empty selector must never accidentally fall back to that audience.
    recipient_emails: list[StrictStr] | None = Field(default=None, min_length=1, max_length=10000, strict=True)

    @field_validator("recipient_emails")
    @classmethod
    def _recipient_emails(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            raise ValueError("An explicit recipient list must contain at least one email address.")
        normalized = set()
        for value in values:
            cleaned = value.strip().lower()
            if not cleaned or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in cleaned):
                raise ValueError("Every recipient must be a single email address.")
            try:
                address = Address(addr_spec=cleaned)
            except (HeaderParseError, ValueError) as error:
                raise ValueError("Every recipient must be a single email address.") from error
            if (
                not address.username or not address.domain or "." not in address.domain
                or address.addr_spec.lower() != cleaned
            ):
                raise ValueError("Every recipient must be a single email address.")
            normalized.add(cleaned)
        return sorted(normalized)

    @model_validator(mode="after")
    def _selected_topic(self) -> Self:
        if self.recipient_emails is not None and self.topic != "product.features":
            raise ValueError("A recipient list is supported only for product.features.")
        return self


class TestEmailBroadcastCommand(EmailBroadcastContent):
    to: list[StrictStr] = Field(min_length=1, max_length=5)


class EmailBroadcastPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str
    campaign: str
    recipients: int
    excluded: dict[str, int]


class EmailBroadcastStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    topic: str
    campaign: str
    subject: str
    created_at: datetime
    created_by: UUID | None
    queued: int
    sent: int
    dropped: int
    failed: int
    # Failure codes and how often each happened; never addresses.
    failure_codes: dict[str, int]
    finished: bool


class EmailBroadcastTestResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sent: list[str]
