"""POST /v1/projects/{project_id}/presence-ticket: a live presence room ticket (add-live-presence D3, D4).

Field names are camelCase on purpose: they are the realtime protocol's wire contract, shared with the
app's `packages/realtime-protocol` (tests/fixtures/presence/ticket-contract.json is its byte-identical
copy).
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

# The client tab session id: 22 base64url characters (128 random bits), the fixture's `sidPattern`.
SID_PATTERN = r"^[A-Za-z0-9_-]{22}$"


class PresenceTicketRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sid: str = Field(
        pattern=SID_PATTERN,
        description="The browser tab's session id: 22 base64url characters, kept for the tab's life.",
    )


class PresenceTicket(BaseModel):
    """A signed room ticket and where to use it. The ticket names only ids: no name or email."""

    model_config = ConfigDict(extra="forbid")

    ticket: str = Field(description="The compact ES256 JWS the realtime relay verifies.")
    url: str = Field(description="The realtime relay's WebSocket URL.")
    room: str = Field(description="The room the ticket opens: `p:<project id>`.")
    expiresIn: int = Field(description="Seconds until the ticket expires (the lease).")
    renewIn: int = Field(description="Seconds after which the client fetches a new ticket: floor(0.4 x lease).")
