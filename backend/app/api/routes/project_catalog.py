"""Routes for the additive project/part catalog read model.

Two top-level, collision-free sibling endpoints beside the frozen legacy
`GET /v1/projects` array. This router is included by the shared API
registry in a separate integration step (owned by the lifecycle writer);
until then the route tests mount it on a bounded FastAPI app.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.project_catalog import (
    CatalogDirection, CatalogUpdatedWindow, CatalogSearchPage,
    ProjectCatalogFacets, ProjectCatalogDetailsCommand, ProjectCatalogDetailsPage,
    PartCatalogPage,
    PartCatalogSort,
    PartCatalogStatus,
    ProjectCatalogPage,
    ProjectCatalogSort,
    ProjectCatalogStatus,
)
from app.services.project_catalog import RepositoryProjectCatalogService


router = APIRouter()


@lru_cache(maxsize=1)
def get_project_catalog_service() -> RepositoryProjectCatalogService:
    return RepositoryProjectCatalogService(get_runtime_database())


@router.get(
    "/project-catalog",
    response_model=ProjectCatalogPage,
    tags=["project-access"],
)
async def get_project_catalog(
    response: Response,
    q: Annotated[str | None, Query(max_length=200)] = None,
    status: ProjectCatalogStatus | None = None,
    sort: ProjectCatalogSort = "name",
    direction: CatalogDirection = "asc",
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    cursor: str | None = None,
    group_id: UUID | None = None,
    ungrouped: bool = False,
    group_ids: Annotated[list[UUID] | None, Query(max_length=100)] = None,
    updated_within_days: CatalogUpdatedWindow | None = None,
    page: Annotated[int | None, Query(ge=1, le=1000000)] = None,
    project_ids: Annotated[list[UUID] | None, Query(max_length=1000)] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryProjectCatalogService = Depends(
        get_project_catalog_service
    ),
) -> ProjectCatalogPage:
    page = await service.project_catalog(
        principal,
        q=q,
        status=status,
        sort=sort,
        direction=direction,
        limit=limit,
        cursor=cursor,
        group_id=group_id,
        ungrouped=ungrouped,
        group_ids=group_ids, updated_within_days=updated_within_days, page=page, project_ids=project_ids,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return page


@router.get(
    "/part-catalog",
    response_model=PartCatalogPage,
    tags=["parts"],
)
async def get_part_catalog(
    response: Response,
    q: Annotated[str | None, Query(max_length=200)] = None,
    status: PartCatalogStatus | None = None,
    sort: PartCatalogSort = "name",
    direction: CatalogDirection = "asc",
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    cursor: str | None = None,
    project_lens: UUID | None = None,
    kinds: Annotated[list[Literal["part", "assembly"]] | None, Query(max_length=2)] = None,
    updated_within_days: CatalogUpdatedWindow | None = None,
    page: Annotated[int | None, Query(ge=1, le=1000000)] = None,
    project_ids: Annotated[list[UUID] | None, Query(max_length=1000)] = None,
    project_status: ProjectCatalogStatus | None = None,
    group_id: UUID | None = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryProjectCatalogService = Depends(
        get_project_catalog_service
    ),
) -> PartCatalogPage:
    page = await service.part_catalog(
        principal,
        q=q,
        status=status,
        sort=sort,
        direction=direction,
        limit=limit,
        cursor=cursor,
        project_lens=project_lens,
        kinds=kinds, updated_within_days=updated_within_days, project_status=project_status, page=page, project_ids=project_ids, group_id=group_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return page


@router.get("/project-catalog/facets", response_model=ProjectCatalogFacets, tags=["project-access"])
async def get_project_catalog_facets(
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryProjectCatalogService = Depends(get_project_catalog_service),
) -> ProjectCatalogFacets:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.catalog_facets(principal)


@router.post("/project-catalog/details", response_model=ProjectCatalogDetailsPage, tags=["project-access"])
async def get_project_catalog_details(
    command: ProjectCatalogDetailsCommand, response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryProjectCatalogService = Depends(get_project_catalog_service),
) -> ProjectCatalogDetailsPage:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.project_details(principal, project_ids=command.project_ids)


@router.get("/project-catalog/selection", response_model=ProjectCatalogPage, tags=["project-access"])
async def get_project_catalog_selection(
    response: Response,
    q: Annotated[str | None, Query(max_length=200)] = None,
    status: ProjectCatalogStatus | None = None,
    sort: ProjectCatalogSort = "name", direction: CatalogDirection = "asc",
    group_id: UUID | None = None, ungrouped: bool = False,
    group_ids: Annotated[list[UUID] | None, Query(max_length=100)] = None,
    project_ids: Annotated[list[UUID] | None, Query(max_length=1000)] = None,
    updated_within_days: CatalogUpdatedWindow | None = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryProjectCatalogService = Depends(get_project_catalog_service),
) -> ProjectCatalogPage:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.project_catalog(principal, q=q, status=status, sort=sort, direction=direction,
        group_id=group_id, ungrouped=ungrouped, group_ids=group_ids,
        project_ids=project_ids, updated_within_days=updated_within_days, selection=True)


@router.get("/project-catalog/search", response_model=CatalogSearchPage, tags=["project-access"])
async def search_project_catalog(
    response: Response,
    q: Annotated[str, Query(min_length=1, max_length=200)],
    page: Annotated[int, Query(ge=1, le=1000000)] = 1,
    limit: Annotated[int, Query(ge=1, le=18)] = 18,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryProjectCatalogService = Depends(get_project_catalog_service),
) -> CatalogSearchPage:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.search(principal, q=q, page=page, limit=limit)
