from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, status

from app.api.contracts import VersionedApiError
from app.api.dependencies import (
    get_durable_processing_service,
    require_supabase_user,
)
from app.auth import InteractiveUserPrincipal
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.schemas.api import JobAcceptedResponse, JobRequest, JobStatusResponse
from app.services.processing_runtime import DurableProcessingService


router = APIRouter(prefix="/jobs")


@router.post(
    "", response_model=JobAcceptedResponse, status_code=status.HTTP_202_ACCEPTED
)
async def trigger_processing(
    request: JobRequest,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    durable_service: DurableProcessingService = Depends(get_durable_processing_service),
) -> JobAcceptedResponse:
    try:
        accepted = await durable_service.enqueue(
            user,
            file_version_id=UUID(request.file_version_id),
            idempotency_key=f"compat:{uuid4()}",
            operation_id=uuid4(),
        )
    except (ValueError, VersionedApiError) as error:
        raise _legacy_processing_error(error) from error
    return JobAcceptedResponse(
        job_id=str(accepted.job_id),
        file_version_id=str(accepted.file_version_id),
        status=accepted.status,
        created_at=accepted.created_at,
    )


@router.get("/{job_id}", response_model=JobStatusResponse)
async def get_job_status(
    job_id: str,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    durable_service: DurableProcessingService = Depends(get_durable_processing_service),
) -> JobStatusResponse:
    try:
        return await durable_service.get_job_compatibility(
            user,
            job_id=UUID(job_id),
        )
    except (ValueError, VersionedApiError) as error:
        raise _legacy_processing_error(error) from error


def _legacy_processing_error(error: ValueError | VersionedApiError) -> ApiError:
    if isinstance(error, ValueError):
        return ApiError(400, ErrorCode.INVALID_REQUEST, "A valid UUID is required.")
    codes = {
        "file_version_not_found": ErrorCode.FILE_NOT_FOUND,
        "processing_job_not_found": ErrorCode.JOB_NOT_FOUND,
        "processing_forbidden": ErrorCode.PERMISSION_DENIED,
        "invalid_idempotency_key": ErrorCode.INVALID_REQUEST,
        "idempotency_conflict": ErrorCode.PRECONDITION_FAILED,
    }
    return ApiError(
        error.status_code,
        codes.get(error.code, ErrorCode.PROCESSING_FAILED),
        error.message,
    )
