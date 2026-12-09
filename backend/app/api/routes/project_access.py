from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Response

from app.api.contracts import (
    IDEMPOTENCY_KEY_HEADER,
    OPERATION_ID_HEADER,
    VersionedApiError,
    api_key_scope,
)
from app.api.dependencies import (
    get_durable_processing_service,
    get_file_upload_storage,
    require_supabase_user,
)
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.project_access import (
    CreateProjectCommand,
    ProjectImportCommand,
    ProjectProjection,
    ProjectSummaryProjection,
    UpdateProjectCommand,
)
from app.services.project_access import ProjectAccessService
from app.services.project_bootstrap import ProjectCreationService


router = APIRouter()


@lru_cache(maxsize=1)
def get_project_access_service() -> ProjectAccessService:
    return ProjectAccessService(get_runtime_database())


@lru_cache(maxsize=1)
def get_project_creation_service() -> ProjectCreationService:
    return ProjectCreationService(
        get_runtime_database(),
        get_file_upload_storage(),
        get_durable_processing_service(),  # type: ignore[arg-type]
    )


def _quoted_etag(value: str | None) -> str:
    if not value or len(value) < 3 or value[0] != '"' or value[-1] != '"':
        raise VersionedApiError(
            428,
            "PROJECT_VERSION_REQUIRED",
            "A quoted project version is required.",
        )
    return value[1:-1]


@router.get(
    "/projects",
    response_model=list[ProjectSummaryProjection],
    openapi_extra=api_key_scope("projects:read"),
)
async def list_projects(
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectAccessService = Depends(get_project_access_service),
) -> list[ProjectSummaryProjection]:
    projects = await service.list_projects(principal)
    response.headers["Cache-Control"] = "private, no-store"
    return projects


@router.post(
    "/organizations/{organization_id}/projects",
    response_model=ProjectProjection,
)
async def create_project(
    organization_id: UUID,
    command: CreateProjectCommand,
    background_tasks: BackgroundTasks,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectCreationService = Depends(get_project_creation_service),
) -> ProjectProjection:
    """Create a project, Add later or with the uploaded assembly.

    With `initial_file` the project answers at once with `status: creating`
    and `import_state: importing`; it becomes `active` when the file is
    processed. Cancel is the project deletion route. A repeated
    Idempotency-Key replays the first answer.
    """
    project = await service.create_project(
        principal,
        organization_id,
        command,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    if command.initial_file is not None:
        background_tasks.add_task(service.reconcile_cleanup, principal)
    return project


@router.post("/projects/{project_id}/import", response_model=ProjectProjection)
async def import_project_file(
    project_id: UUID,
    command: ProjectImportCommand,
    background_tasks: BackgroundTasks,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectCreationService = Depends(get_project_creation_service),
) -> ProjectProjection:
    """Replace file (a new STEP) or Add later (null) on a project still importing.

    A repeated Idempotency-Key replays the first answer. Add later deletes the
    import's file and cancels its job; both doors drain the stored objects they
    leave behind.
    """
    project = await service.import_initial_file(
        principal,
        project_id,
        command,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    background_tasks.add_task(service.reconcile_cleanup, principal)
    return project


@router.get(
    "/projects/{project_id}",
    response_model=ProjectProjection,
    openapi_extra=api_key_scope("projects:read"),
)
async def get_project(
    project_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectAccessService = Depends(get_project_access_service),
) -> ProjectProjection:
    project = await service.get_project(principal, project_id)
    response.headers["ETag"] = f'"{project.updated_at}"'
    response.headers["Cache-Control"] = "private, no-store"
    return project


@router.patch("/projects/{project_id}", response_model=ProjectProjection)
async def update_project(
    project_id: UUID,
    command: UpdateProjectCommand,
    response: Response,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    operation_id: Annotated[UUID | None, Header(alias=OPERATION_ID_HEADER)] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectAccessService = Depends(get_project_access_service),
) -> ProjectProjection:
    project = await service.update_project(
        principal,
        project_id,
        _quoted_etag(if_match),
        command,
        operation_id,
    )
    response.headers["ETag"] = f'"{project.updated_at}"'
    return project


@router.post("/projects/{project_id}/archive", response_model=ProjectProjection)
async def archive_project(
    project_id: UUID,
    response: Response,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectAccessService = Depends(get_project_access_service),
) -> ProjectProjection:
    project = await service.set_archived(principal, project_id, _quoted_etag(if_match), True)
    response.headers["ETag"] = f'"{project.updated_at}"'
    return project


@router.post("/projects/{project_id}/restore", response_model=ProjectProjection)
async def restore_project(
    project_id: UUID,
    response: Response,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ProjectAccessService = Depends(get_project_access_service),
) -> ProjectProjection:
    project = await service.set_archived(principal, project_id, _quoted_etag(if_match), False)
    response.headers["ETag"] = f'"{project.updated_at}"'
    return project
