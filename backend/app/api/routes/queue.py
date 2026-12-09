"""The Queue (30-queue; contract section 4.5)."""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import require_supabase_user
from app.api.routes.collaboration import get_collaboration_service
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.queue import QueueMentionClearedV1, QueueProjectionV1, QueueTabName
from app.services.collaboration_catalog import RepositoryCollaborationService as CollaborationService
from app.services.queue import QueueService

router = APIRouter()


@lru_cache(maxsize=1)
def get_queue_service() -> QueueService:
    return QueueService(get_runtime_database())


@router.get(
    "/me/queue",
    response_model=QueueProjectionV1,
    description=(
        "The caller's Queue in the active org: `count` for the badge (waiting on "
        "me), each tab's count, and each tab's rows newest first. Name a `tab` "
        "with its `cursor` for its next page; `limit` 0 reads the count alone. "
        "Mentions are the Inbox's (`GET /me/inbox`): the `mentions` tab and "
        "count are deprecated, always empty, and removed in the next release."
    ),
)
async def get_queue(
    tab: Annotated[
        QueueTabName | None,
        Query(
            description=(
                "Read this tab alone. `mentions` is deprecated: it answers an "
                "empty page, whatever the cursor, until the next release."
            )
        ),
    ] = None,
    cursor: Annotated[str | None, Query(description="The tab's `next_cursor`.")] = None,
    limit: Annotated[int, Query(ge=0, le=100)] = 50,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: QueueService = Depends(get_queue_service),
) -> QueueProjectionV1:
    return await service.read(principal, tab=tab, cursor=cursor, limit=limit)


@router.post(
    "/me/queue/mentions/{mention_id}/clear",
    response_model=QueueMentionClearedV1,
    description=(
        "Clear one of the caller's mentions and read the Inbox item it gave; "
        "anyone else's is 404. Opening the Issue anywhere clears it too "
        "(`POST /me/reads`). `count` is the Queue badge's after it: waiting on me."
    ),
)
async def clear_queue_mention(
    mention_id: UUID,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> QueueMentionClearedV1:
    return await service.clear_mention(
        principal, mention_id=mention_id, operation_id=operation_id
    )
