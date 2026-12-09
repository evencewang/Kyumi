from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER
from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.reviews import (
    CompleteReviewerCommand,
    FinalizeDecisionCommand,
    ReviewConfigurationProjection,
    ReviewPage,
    ReviewProjection,
    ReviewStatus,
    ReviewWorkspaceProjection,
    SetMilestoneCheckCommand,
)
from app.services.review_catalog import RepositoryReviewService as ReviewService


router = APIRouter()


@lru_cache(maxsize=1)
def get_review_service() -> ReviewService:
    """Local provider until the shared dependency registry is wired."""

    return ReviewService(get_runtime_database())


@router.get("/projects/{project_id}/reviews", response_model=ReviewPage)
async def list_project_reviews(
    project_id: UUID,
    status_filter: Annotated[
        ReviewStatus | None,
        Query(alias="status"),
    ] = None,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ReviewService = Depends(get_review_service),
) -> ReviewPage:
    return await service.list_reviews(
        principal,
        project_id=project_id,
        status=status_filter,
        cursor=cursor,
        limit=limit,
    )


@router.get("/reviews/{review_id}", response_model=ReviewProjection)
async def get_review(
    review_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ReviewService = Depends(get_review_service),
) -> ReviewProjection:
    return await service.get_review(principal, review_id=review_id)


@router.get(
    "/reviews/{review_id}/workspace",
    response_model=ReviewWorkspaceProjection,
)
async def get_review_workspace(
    review_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ReviewService = Depends(get_review_service),
) -> ReviewWorkspaceProjection:
    return await service.get_workspace(principal, review_id=review_id)


@router.post(
    "/reviews/{review_id}/reviewers/me/complete",
    response_model=ReviewProjection,
)
async def complete_review_reviewer(
    review_id: UUID,
    request: CompleteReviewerCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ReviewService = Depends(get_review_service),
) -> ReviewProjection:
    return await service.complete_reviewer(
        principal,
        review_id=review_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.post(
    "/reviews/{review_id}/decision",
    response_model=ReviewProjection,
)
async def finalize_review_decision(
    review_id: UUID,
    request: FinalizeDecisionCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ReviewService = Depends(get_review_service),
) -> ReviewProjection:
    return await service.finalize_decision(
        principal,
        review_id=review_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.get(
    "/projects/{project_id}/review-configuration",
    response_model=ReviewConfigurationProjection,
)
async def get_review_configuration(
    project_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ReviewService = Depends(get_review_service),
) -> ReviewConfigurationProjection:
    configuration = await service.get_configuration(
        principal,
        project_id=project_id,
    )
    response.headers["ETag"] = configuration.etag
    return configuration


@router.patch(
    "/projects/{project_id}/review-configuration/milestone-checks/{milestone_check_id}",
    response_model=ReviewConfigurationProjection,
)
async def set_milestone_check(
    project_id: UUID,
    milestone_check_id: UUID,
    request: SetMilestoneCheckCommand,
    response: Response,
    expected_etag: Annotated[str, Header(alias="If-Match")],
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ReviewService = Depends(get_review_service),
) -> ReviewConfigurationProjection:
    configuration = await service.set_milestone_check(
        principal,
        project_id=project_id,
        milestone_check_id=milestone_check_id,
        expected_etag=expected_etag,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    response.headers["ETag"] = configuration.etag
    return configuration
