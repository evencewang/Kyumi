"""A guest can publish a new pinned Issue, never edit an existing annotation."""
from typing import Any
from uuid import UUID

from pydantic import Field, field_validator

from app.schemas.collaboration import PIN_POSITION_DESCRIPTION, PinSeverity
from app.schemas.share_links import ShareIssueCommand


class SharePinCommand(ShareIssueCommand):
    client_id: UUID
    file_version_id: UUID
    position: dict[str, Any] = Field(description=PIN_POSITION_DESCRIPTION)
    severity: PinSeverity

    @field_validator("title")
    @classmethod
    def nonblank_title(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A pin needs a title.")
        return value.strip()
