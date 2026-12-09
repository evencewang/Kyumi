from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response, status

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER
from app.api.dependencies import get_durable_processing_service, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.schemas.processing import (
    ProcessingAllProjectsSummaryV1,
    ProcessingArtifactAccessV1,
    ProcessingArtifactMetadataV1,
    ProcessingFileVersionStatusesV1,
    ProcessingJobAcceptedV1,
    ProcessingJobEnqueueRequest,
    ProcessingJobV1,
    ProcessingProjectSummaryV1,
)
from app.services.processing_runtime import DurableProcessingService


router = APIRouter(prefix="/processing")


@router.post(
    "/jobs",
    response_model=ProcessingJobAcceptedV1,
    status_code=status.HTTP_202_ACCEPTED,
)
async def enqueue_processing_job(
    request: ProcessingJobEnqueueRequest,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> ProcessingJobAcceptedV1:
    return await service.enqueue(
        principal,
        file_version_id=request.file_version_id,
        idempotency_key=idempotency_key,
        operation_id=operation_id,
    )


@router.get("/jobs/{job_id}", response_model=ProcessingJobV1)
async def get_processing_job(
    job_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> ProcessingJobV1:
    return await service.get_job(principal, job_id=job_id)


@router.get(
    "/projects/{project_id}/status",
    response_model=ProcessingFileVersionStatusesV1,
)
async def get_processing_file_version_statuses(
    project_id: UUID,
    file_version_id: Annotated[list[UUID], Query(min_length=1, max_length=100)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> ProcessingFileVersionStatusesV1:
    return await service.file_version_statuses(
        principal,
        project_id=project_id,
        file_version_ids=file_version_id,
    )


@router.get(
    "/projects/{project_id}/summary",
    response_model=ProcessingProjectSummaryV1,
)
async def get_processing_project_summary(
    project_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> ProcessingProjectSummaryV1:
    return await service.project_summary(principal, project_id=project_id)


@router.get("/summary", response_model=ProcessingAllProjectsSummaryV1)
async def get_all_processing_summaries(
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> ProcessingAllProjectsSummaryV1:
    return await service.all_project_summaries(principal)


@router.get(
    "/file-versions/{file_version_id}/artifacts",
    response_model=list[ProcessingArtifactMetadataV1],
)
async def list_processing_artifacts(
    file_version_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> list[ProcessingArtifactMetadataV1]:
    return await service.list_artifacts(principal, file_version_id=file_version_id)


@router.post(
    "/artifacts/{artifact_id}/access",
    response_model=ProcessingArtifactAccessV1,
)
async def access_processing_artifact(
    artifact_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> ProcessingArtifactAccessV1:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.access_artifact(principal, artifact_id=artifact_id)
