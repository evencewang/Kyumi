from functools import lru_cache
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import require_request_credentials, require_supabase_user
from app.api.routes.file_uploads import _with_upload_grant, get_file_upload_service
from app.api.routes.collaboration import get_collaboration_service
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.runtime_database import get_runtime_database
from app.schemas.quick_review import QuickReviewCreate, QuickReviewCreated, QuickReviewPage, QuickReviewProjection
from app.services.file_lifecycle import RepositoryFileUploadService
from app.services.quick_review import QuickReviewService
from app.schemas.collaboration import CollaborationProjection, CreateThreadCommand, ThreadProjection
from app.services.collaboration_catalog import RepositoryCollaborationService


router = APIRouter(prefix="/quick-reviews", tags=["quick-review"])


@lru_cache(maxsize=1)
def get_quick_review_service() -> QuickReviewService:
    return QuickReviewService(get_runtime_database())


@router.get("", response_model=QuickReviewPage)
async def list_quick_reviews(
    response: Response,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    state: Literal["unassigned", "assigned"] = "unassigned",
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: QuickReviewService = Depends(get_quick_review_service),
) -> QuickReviewPage:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.list_items(principal, limit=limit, offset=offset, state=state)


@router.post("", response_model=QuickReviewCreated, status_code=201)
async def create_quick_review(
    body: QuickReviewCreate,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: QuickReviewService = Depends(get_quick_review_service),
    uploads: RepositoryFileUploadService = Depends(get_file_upload_service),
) -> QuickReviewCreated:
    item, reservation = await service.create(principal, operation_id=operation_id, command=body)
    upload = await _with_upload_grant(uploads, principal, credentials, reservation)
    return QuickReviewCreated(item=item, upload=upload)


@router.get("/{item_id}", response_model=QuickReviewProjection)
async def get_quick_review(
    item_id: UUID, response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: QuickReviewService = Depends(get_quick_review_service),
) -> QuickReviewProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get(principal, item_id)


@router.post("/{item_id}/open", response_model=QuickReviewProjection)
async def open_quick_review(
    item_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: QuickReviewService = Depends(get_quick_review_service),
) -> QuickReviewProjection:
    return await service.get(principal, item_id, opened=True)


@router.delete("/{item_id}", status_code=204)
async def delete_quick_review(
    item_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: QuickReviewService = Depends(get_quick_review_service),
) -> Response:
    await service.delete(principal, item_id)
    return Response(status_code=204)


@router.get("/{item_id}/collaboration", response_model=CollaborationProjection)
async def get_quick_review_collaboration(
    item_id: UUID, response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryCollaborationService = Depends(get_collaboration_service),
) -> CollaborationProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.quick_review_collaboration(principal, quick_review_item_id=item_id)


@router.post("/{item_id}/threads", response_model=ThreadProjection, status_code=201)
async def create_quick_review_thread(
    item_id: UUID, body: CreateThreadCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryCollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.create_quick_review_thread(
        principal, quick_review_item_id=item_id, command=body, operation_id=operation_id,
    )
