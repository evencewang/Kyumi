from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from fastapi.responses import StreamingResponse

from app.api.dependencies import get_domain_event_service, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.services.domain_events import DomainEventService


router = APIRouter(prefix="/events")


@router.get("/stream", response_class=StreamingResponse)
async def stream_domain_events(
    project_id: Annotated[UUID | None, Query()] = None,
    organization_id: Annotated[UUID | None, Query()] = None,
    last_event_id: Annotated[str | None, Header(alias="Last-Event-ID")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DomainEventService = Depends(get_domain_event_service),
) -> StreamingResponse:
    """One stream for a project (as before) or for the active organisation.

    The organisation scope carries every project event the caller may see,
    each still checked against the caller's current permission on its own
    project at delivery; exactly one scope must be named.
    """

    prepared = await service.prepare_stream(
        principal,
        project_id=project_id,
        organization_id=organization_id,
        last_event_id=last_event_id,
    )
    return StreamingResponse(
        service.stream(principal, prepared),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store",
            "X-Accel-Buffering": "no",
        },
    )
