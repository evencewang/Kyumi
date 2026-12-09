from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Response

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER
from app.api.dependencies import get_supabase_storage_service, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.deletions import (
    ProjectDeletionPreviewCommand,
    ConfirmProjectDeletionCommand,
    ProjectDeletionPreview,
    DeleteFileCommand,
    DeleteProjectsCommand,
    DeletionOperation,
)
from app.services.deletions import DeletionService


router = APIRouter()


@lru_cache(maxsize=1)
def get_deletion_service() -> DeletionService:
    return DeletionService(get_runtime_database(), get_supabase_storage_service())


@router.post("/file-deletions", response_model=DeletionOperation)
async def delete_file(
    command: DeleteFileCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DeletionService = Depends(get_deletion_service),
) -> DeletionOperation:
    operation = await service.delete_file(
        principal,
        command=command,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return operation


@router.post("/project-deletions", response_model=DeletionOperation)
async def delete_projects(
    command: DeleteProjectsCommand,
    background_tasks: BackgroundTasks,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DeletionService = Depends(get_deletion_service),
) -> DeletionOperation:
    operation = await service.delete_projects(
        principal,
        command=command,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    background_tasks.add_task(
        service.reconcile_project_cleanup,
        principal,
        operation_id=operation_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return operation


@router.post("/project-deletions/preview", response_model=ProjectDeletionPreview)
async def preview_project_deletion(
    command: ProjectDeletionPreviewCommand,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DeletionService = Depends(get_deletion_service),
) -> ProjectDeletionPreview:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.preview_projects(principal, command)


@router.post("/project-deletions/confirmed", response_model=DeletionOperation)
async def confirm_project_deletion(
    command: ConfirmProjectDeletionCommand,
    background_tasks: BackgroundTasks,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DeletionService = Depends(get_deletion_service),
) -> DeletionOperation:
    operation = await service.delete_projects(
        principal,
        command=command,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    background_tasks.add_task(
        service.reconcile_project_cleanup, principal, operation_id=operation_id
    )
    response.headers["Cache-Control"] = "private, no-store"
    return operation


@router.get("/deletion-operations", response_model=list[DeletionOperation])
async def list_deletion_operations(
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DeletionService = Depends(get_deletion_service),
) -> list[DeletionOperation]:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.list_operations(principal)


@router.get(
    "/deletion-operations/{operation_id}",
    response_model=DeletionOperation,
)
async def get_deletion_operation(
    operation_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DeletionService = Depends(get_deletion_service),
) -> DeletionOperation:
    operation = await service.get_operation(
        principal,
        operation_id=operation_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return operation
