"""Normalized Product Structure routes (change 3).

Reads return authorization-filtered, endpoint-complete projections with the
opaque `structure_version`; preview and execute share the one planner behind
`RepositoryPartService`. Every response is `private, no-store`: structure is
per-principal (the token is authorization-scoped) and never cacheable.
"""

from __future__ import annotations

from typing import Annotated, Literal

from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response

from app.api.contracts import IDEMPOTENCY_KEY_HEADER
from app.api.dependencies import require_supabase_user
from app.api.routes.parts import get_part_service
from app.auth import InteractiveUserPrincipal
from app.schemas.product_structure import (
    OperationExecuteCommand,
    OperationPreviewCommand,
    OperationPreviewProjection,
    OperationResultProjection,
    ProductStructureProjection,
    WhereUsedProjection,
)
from app.services.part_catalog import RepositoryPartService as PartService


router = APIRouter()


@router.get(
    "/projects/{project_id}/product-structure",
    response_model=ProductStructureProjection,
)
async def get_product_structure(
    project_id: UUID,
    response: Response,
    include: Annotated[
        list[Literal["revisions"]] | None,
        Query(
            description=(
                "Extra sections to fold into this read. `revisions` adds one "
                "version-graph lane per visible definition — the same fold "
                "the legacy tree read serves, deduplicated by construction."
            ),
        ),
    ] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> ProductStructureProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_product_structure(
        principal,
        project_id=project_id,
        include_revisions="revisions" in (include or ()),
    )


@router.get(
    "/projects/{project_id}/product-structure/where-used/{part_id}",
    response_model=WhereUsedProjection,
)
async def get_where_used(
    project_id: UUID,
    part_id: UUID,
    response: Response,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    cursor: Annotated[str | None, Query(min_length=8, max_length=200)] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> WhereUsedProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_product_structure_where_used(
        principal,
        project_id=project_id,
        part_id=part_id,
        limit=limit,
        cursor=cursor,
    )


@router.post(
    "/projects/{project_id}/product-structure/operations/preview",
    response_model=OperationPreviewProjection,
)
async def preview_structure_operation(
    project_id: UUID,
    request: OperationPreviewCommand,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> OperationPreviewProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.preview_structure_operation(
        principal, project_id=project_id, command=request
    )


@router.post(
    "/projects/{project_id}/product-structure/operations",
    response_model=OperationResultProjection,
)
async def execute_structure_operation(
    project_id: UUID,
    request: OperationExecuteCommand,
    response: Response,
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> OperationResultProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.execute_structure_operation(
        principal,
        project_id=project_id,
        command=request,
        idempotency_key=idempotency_key,
    )


@router.get(
    "/projects/{project_id}/product-structure/operations/{operation_id}",
    response_model=OperationResultProjection,
)
async def get_structure_operation(
    project_id: UUID,
    operation_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> OperationResultProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_structure_operation(
        principal, project_id=project_id, operation_id=operation_id
    )
