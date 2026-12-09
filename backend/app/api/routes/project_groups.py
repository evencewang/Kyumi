from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.project_groups import (
    ProjectGroupCreate, ProjectGroupItem, ProjectGroupPage, ProjectGroupPatch,
    ProjectGroupRestore, ProjectGroupRestoreResult,
)
from app.services.project_groups import ProjectGroupService


router = APIRouter(prefix="/project-groups", tags=["project-access"])


@lru_cache(maxsize=1)
def get_project_group_service() -> ProjectGroupService:
    return ProjectGroupService(get_runtime_database())


@router.get("", response_model=ProjectGroupPage)
async def list_project_groups(
    response: Response,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    project_id: UUID | None = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectGroupService = Depends(get_project_group_service),
) -> ProjectGroupPage:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.list_groups(principal, limit=limit, offset=offset, project_id=project_id)


@router.post("", response_model=ProjectGroupItem, status_code=201)
async def create_project_group(
    body: ProjectGroupCreate,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectGroupService = Depends(get_project_group_service),
) -> ProjectGroupItem:
    return await service.create_group(principal, body)


@router.patch("/{group_id}", response_model=ProjectGroupItem)
async def update_project_group(
    group_id: UUID,
    body: ProjectGroupPatch,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectGroupService = Depends(get_project_group_service),
) -> ProjectGroupItem:
    return await service.update_group(principal, group_id, body)


@router.delete("/{group_id}", status_code=204)
async def delete_project_group(
    group_id: UUID,
    expected_version: Annotated[int | None, Header(alias="X-Kyumi-Group-Version", ge=1)] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectGroupService = Depends(get_project_group_service),
) -> Response:
    await service.delete_group(principal, group_id, expected_version=expected_version)
    return Response(status_code=204)


@router.put("/{group_id}/projects/{project_id}", status_code=204)
async def add_project_to_group(
    group_id: UUID,
    project_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectGroupService = Depends(get_project_group_service),
) -> Response:
    await service.set_membership(principal, group_id, project_id, included=True)
    return Response(status_code=204)


@router.delete("/{group_id}/projects/{project_id}", status_code=204)
async def remove_project_from_group(
    group_id: UUID,
    project_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectGroupService = Depends(get_project_group_service),
) -> Response:
    await service.set_membership(principal, group_id, project_id, included=False)
    return Response(status_code=204)


@router.post("/{group_id}/restore", response_model=ProjectGroupRestoreResult)
async def restore_project_group(
    group_id: UUID,
    body: ProjectGroupRestore,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectGroupService = Depends(get_project_group_service),
) -> ProjectGroupRestoreResult:
    return await service.restore_group(principal, group_id, body)
