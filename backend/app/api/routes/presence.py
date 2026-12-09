"""Live presence room tickets (add-live-presence D3).

`POST /v1/projects/{project_id}/presence-ticket` answers a short-lived ES256 ticket for the project's
presence room to a signed-in member who may read the project in their active organization. The route
names no `api_key_scope`, so `require_supabase_user` refuses an API key before the service; an anonymous
share viewer has no session and is refused there too. It answers 404 while presence is not configured.
"""

from __future__ import annotations

from functools import lru_cache
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.presence import PresenceTicket, PresenceTicketRequest
from app.services.presence_tickets import PresenceTicketService

router = APIRouter()


@lru_cache(maxsize=1)
def get_presence_ticket_service() -> PresenceTicketService:
    """One per process: it holds the parsed signing key and the per-user rate limit."""

    return PresenceTicketService(get_runtime_database(), get_settings())


@router.post("/projects/{project_id}/presence-ticket", response_model=PresenceTicket)
async def issue_presence_ticket(
    project_id: UUID,
    body: PresenceTicketRequest,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PresenceTicketService = Depends(get_presence_ticket_service),
) -> PresenceTicket:
    """A room ticket for the project's live presence and the relay URL to present it to; fetch a new
    one after `renewIn` seconds."""
    ticket = await service.issue(principal, project_id, body.sid)
    response.headers["Cache-Control"] = "private, no-store"
    return ticket
