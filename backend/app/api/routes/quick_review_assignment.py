from functools import lru_cache
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response
from typing_extensions import Annotated

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER
from app.api.dependencies import get_runtime_database, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.schemas.quick_review_assignment import QuickReviewAssignCommand, QuickReviewAssignmentPreview, QuickReviewAssignmentResult
from app.services.quick_review_assignment import QuickReviewAssignmentService

router = APIRouter()


@lru_cache(maxsize=1)
def get_quick_review_assignment_service():
    return QuickReviewAssignmentService(get_runtime_database())


@router.get("/quick-reviews/{item_id}/assignment-preview", response_model=QuickReviewAssignmentPreview)
async def preview_assignment(item_id: UUID, response: Response, project_id: UUID | None = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: QuickReviewAssignmentService = Depends(get_quick_review_assignment_service)):
    response.headers["Cache-Control"] = "private, no-store"
    return await service.preview(principal, item_id, project_id=project_id)


@router.post("/quick-reviews/{item_id}/assignment", response_model=QuickReviewAssignmentResult)
async def assign_quick_review(item_id: UUID, request: QuickReviewAssignCommand, response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER, min_length=1, max_length=128)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: QuickReviewAssignmentService = Depends(get_quick_review_assignment_service)):
    response.headers["Cache-Control"] = "private, no-store"
    return await service.assign(principal, item_id, command=request, operation_id=operation_id, idempotency_key=idempotency_key)
