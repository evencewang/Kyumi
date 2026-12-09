from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query

from app.api.dependencies import get_activity_service, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.schemas.activity import ActivityPageV1, RevisionActivityPageV1
from app.services.activity_catalog import RepositoryActivityService as ActivityService


router = APIRouter()


@router.get("/projects/{project_id}/activity", response_model=ActivityPageV1)
async def get_project_activity(
    project_id: UUID,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ActivityService = Depends(get_activity_service),
) -> ActivityPageV1:
    return await service.get_project_activity(user, project_id=project_id)


@router.get("/activity", response_model=ActivityPageV1)
async def get_all_activity(
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ActivityService = Depends(get_activity_service),
) -> ActivityPageV1:
    return await service.get_all_activity(user)


@router.get(
    "/parts/{part_id}/revisions/{revision_number}/activity",
    response_model=RevisionActivityPageV1,
)
async def get_revision_activity(
    part_id: UUID,
    revision_number: Annotated[int, Path(ge=1)],
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ActivityService = Depends(get_activity_service),
    activity_filter: Literal["all", "threads", "files"] = Query(
        default="all", alias="filter"
    ),
    cursor: str | None = Query(default=None, max_length=256),
    limit: int = Query(default=50, ge=1, le=100),
) -> RevisionActivityPageV1:
    """One revision's Activity behind the side card, newest first: its file
    lines, its creation or release with the note, its Issue lines and the
    up-rev lines withdrawn from it (21-issues-tasks B12). On a draft the app
    shows the from-revision's lines with the draft's file changes (R176).

    One set-based read per (revision, filter); the response carries no
    badges, unread marks, or counts — `next_cursor` is internal paging
    contract data that must never render as a feed counter.
    """
    return await service.get_revision_activity(
        user,
        part_id=part_id,
        revision_number=revision_number,
        activity_filter=activity_filter,
        cursor=cursor,
        limit=limit,
    )
