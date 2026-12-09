from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.issue_uploads import (
    CreateIssueUploadStage,
    ReserveIssueUploadFile,
    IssueUploadFileProjection,
    IssueUploadStageProjection,
)
from app.services.issue_upload_stages import IssueUploadStageService
from app.services.issue_upload_storage import SupabaseIssueUploadStorage

router = APIRouter()
OperationId = Annotated[UUID, Header(alias=OPERATION_ID_HEADER)]


@lru_cache(maxsize=1)
def get_issue_upload_service():
    settings = get_settings()
    return IssueUploadStageService(
        get_runtime_database(),
        SupabaseIssueUploadStorage(
            supabase_url=settings.supabase_url,
            gateway_api_key=settings.supabase_service_role_key,
        ),
        generation_id=settings.issue_upload_generation,
        gateway_origin=settings.supabase_url,
    )


Principal = Annotated[InteractiveUserPrincipal, Depends(require_supabase_user)]
Service = Annotated[IssueUploadStageService, Depends(get_issue_upload_service)]


@router.post(
    "/projects/{project_id}/issue-upload-stages",
    response_model=IssueUploadStageProjection,
    status_code=201,
)
async def create_stage(
    project_id: UUID,
    command: CreateIssueUploadStage,
    operation_id: OperationId,
    principal: Principal,
    service: Service,
):
    return await service.create(
        principal, project_id=project_id, operation_id=operation_id, command=command
    )


@router.get(
    "/issue-upload-stages/{stage_id}", response_model=IssueUploadStageProjection
)
async def get_stage(stage_id: UUID, principal: Principal, service: Service):
    return await service.get(principal, stage_id=stage_id)


@router.post(
    "/issue-upload-stages/{stage_id}/files",
    response_model=IssueUploadFileProjection,
    status_code=201,
)
async def reserve_file(
    stage_id: UUID,
    command: ReserveIssueUploadFile,
    response: Response,
    operation_id: OperationId,
    principal: Principal,
    service: Service,
):
    response.headers["Cache-Control"] = "private, no-store"
    return await service.reserve(
        principal, stage_id=stage_id, operation_id=operation_id, command=command
    )


@router.post(
    "/issue-upload-stages/{stage_id}/files/{file_id}/upload-grant",
    response_model=IssueUploadFileProjection,
)
async def renew_grant(
    stage_id: UUID,
    file_id: UUID,
    response: Response,
    operation_id: OperationId,
    principal: Principal,
    service: Service,
):
    response.headers["Cache-Control"] = "private, no-store"
    return await service.renew(
        principal, stage_id=stage_id, file_id=file_id, operation_id=operation_id
    )


@router.post(
    "/issue-upload-stages/{stage_id}/files/{file_id}/finalize",
    response_model=IssueUploadFileProjection,
)
async def finalize_file(
    stage_id: UUID,
    file_id: UUID,
    operation_id: OperationId,
    principal: Principal,
    service: Service,
):
    return await service.finalize(
        principal, stage_id=stage_id, file_id=file_id, operation_id=operation_id
    )


@router.delete(
    "/issue-upload-stages/{stage_id}", response_model=IssueUploadStageProjection
)
async def cancel_stage(
    stage_id: UUID, operation_id: OperationId, principal: Principal, service: Service
):
    return await service.cancel(principal, stage_id=stage_id, operation_id=operation_id)
