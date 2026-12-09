"""The Inbox (OpenSpec change activity-inbox, design D6; spec activity-inbox).

Signed-in people only: no route names an `api_key_scope`, so `require_supabase_user` answers an API
key 401 `API_KEY_NOT_ACCEPTED` before anything else. Every answer is the caller's own and is never
cached (`Cache-Control: private, no-store`).
"""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.inbox import (
    InboxFilter,
    InboxItemStateV1,
    InboxPageV1,
    InboxReadAllCommand,
    InboxReadAllV1,
)
from app.services.inbox import InboxService


def private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/me/inbox", dependencies=[Depends(private_response)])
OperationId = Annotated[UUID, Header(alias=OPERATION_ID_HEADER)]


@lru_cache(maxsize=1)
def get_inbox_service() -> InboxService:
    return InboxService(get_runtime_database())


@router.get(
    "",
    response_model=InboxPageV1,
    description=(
        "The caller's Inbox in the active organization: the unread count and their items newest "
        "first, each with its kind, who did it, the Issue and its project, an excerpt of the "
        "comment and whether it is read. Only Issues the caller can read are listed or counted; "
        "read items older than 90 days are not. `filter` unread lists unread items alone; pass "
        "`next_cursor` back as `cursor` for the next page; `limit` 0 reads the count alone."
    ),
)
async def get_inbox(
    shown: Annotated[
        InboxFilter, Query(alias="filter", description="`unread` or `all` (the default).")
    ] = "all",
    cursor: Annotated[str | None, Query(description="The page's `next_cursor`, read with the same filter.")] = None,
    limit: Annotated[int, Query(ge=0, le=100)] = 50,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: InboxService = Depends(get_inbox_service),
) -> InboxPageV1:
    return await service.read(principal, filter=shown, cursor=cursor, limit=limit)


@router.post(
    "/read-all",
    response_model=InboxReadAllV1,
    description=(
        "Mark read the caller's unread items up to `through_id`, the newest item they were "
        "shown, so an item that arrives meanwhile stays unread; mentions among them clear. One "
        "call reads those on a bounded number of Issues, the ones with the newest items, and "
        "answers `more` true when some are left: send it again, with a new operation id, until "
        "`more` is false. A `through_id` the caller cannot see is 404: read the Inbox again and "
        "retry."
    ),
)
async def read_all_inbox(
    command: InboxReadAllCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: InboxService = Depends(get_inbox_service),
) -> InboxReadAllV1:
    return await service.read_all(principal, command=command, operation_id=operation_id)


@router.post(
    "/{item_id}/read",
    response_model=InboxItemStateV1,
    description=(
        "Mark one of the caller's items read; a `mentioned` item's mention clears with it. "
        "Marking a read item again changes nothing. Anyone else's item is 404."
    ),
)
async def read_inbox_item(
    item_id: UUID,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: InboxService = Depends(get_inbox_service),
) -> InboxItemStateV1:
    return await service.mark_item(principal, item_id=item_id, read=True, operation_id=operation_id)


@router.post(
    "/{item_id}/unread",
    response_model=InboxItemStateV1,
    description=(
        "Mark one of the caller's items unread; a `mentioned` item's mention shows again. "
        "Marking an unread item again changes nothing. Anyone else's item is 404."
    ),
)
async def unread_inbox_item(
    item_id: UUID,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: InboxService = Depends(get_inbox_service),
) -> InboxItemStateV1:
    return await service.mark_item(principal, item_id=item_id, read=False, operation_id=operation_id)
