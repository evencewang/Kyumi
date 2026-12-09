from functools import lru_cache
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.project_personal_state import (
    InitializeProjectPersonalState, PatchProjectViewPreferences,
    ProjectPersonalState, RememberRecentProject,
)
from app.services.project_personal_state import ProjectPersonalStateService


def private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/me", tags=["project-personal-state"], dependencies=[Depends(private_response)])


@lru_cache(maxsize=1)
def get_project_personal_state_service() -> ProjectPersonalStateService:
    return ProjectPersonalStateService(get_runtime_database())


@router.get("/project-view-state", response_model=ProjectPersonalState)
async def get_project_view_state(
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectPersonalStateService = Depends(get_project_personal_state_service),
) -> ProjectPersonalState:
    return await service.get(principal)


@router.post("/project-view-state/initialize", response_model=ProjectPersonalState)
async def initialize_project_view_state(
    body: InitializeProjectPersonalState,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectPersonalStateService = Depends(get_project_personal_state_service),
) -> ProjectPersonalState:
    return await service.initialize(principal, body)


@router.patch("/project-view-preferences", response_model=ProjectPersonalState)
async def patch_project_view_preferences(
    body: PatchProjectViewPreferences,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectPersonalStateService = Depends(get_project_personal_state_service),
) -> ProjectPersonalState:
    return await service.patch_preferences(principal, body)


@router.post("/recent-projects", response_model=ProjectPersonalState)
async def remember_recent_project(
    body: RememberRecentProject,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectPersonalStateService = Depends(get_project_personal_state_service),
) -> ProjectPersonalState:
    return await service.remember(principal, body.project_id)


@router.delete("/recent-projects", response_model=ProjectPersonalState)
async def clear_recent_projects(
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectPersonalStateService = Depends(get_project_personal_state_service),
) -> ProjectPersonalState:
    return await service.remove(principal)


@router.delete("/recent-projects/{project_id}", response_model=ProjectPersonalState)
async def remove_recent_project(
    project_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectPersonalStateService = Depends(get_project_personal_state_service),
) -> ProjectPersonalState:
    return await service.remove(principal, project_id)
