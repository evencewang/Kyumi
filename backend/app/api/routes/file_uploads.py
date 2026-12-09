from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Response, status

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER
from app.api.dependencies import (
    get_file_upload_storage,
    require_request_credentials,
    require_supabase_user,
)
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.runtime_database import get_runtime_database
from app.schemas.file_uploads import (
    DraftFileReservationCommand,
    DraftPatchCommand,
    ProjectDraftDeletionReceipt,
    ProjectDraftProjection,
    SignedDownloadProjection,
    SignedUploadProjection,
    UploadFinalizeProjection,
    UploadOperationProjection,
    UploadReservationCommand,
    UploadReservationProjection,
    UploadReservationWithGrantProjection,
    UpRevReservationCommand,
)
from app.services.file_lifecycle import RepositoryFileUploadService as FileUploadService


router = APIRouter()


@lru_cache(maxsize=1)
def get_file_upload_service() -> FileUploadService:
    return FileUploadService(get_runtime_database(), get_file_upload_storage())


async def _with_upload_grant(
    service: FileUploadService,
    principal: InteractiveUserPrincipal,
    credentials: RequestCredentialContext,
    reservation: UploadReservationProjection,
) -> UploadReservationWithGrantProjection:
    grant = await service.upload_grant(
        principal,
        credentials,
        reservation_id=reservation.reservation_id,
        reservation_version=reservation.reservation_version,
        operation_id=reservation.operation_id,
    )
    return UploadReservationWithGrantProjection(
        **reservation.model_dump(),
        signed_upload_url=grant.signed_upload_url,
        required_headers=grant.required_headers,
    )


@router.get("/project-drafts/current", response_model=ProjectDraftProjection | None)
async def get_current_project_draft(
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FileUploadService = Depends(get_file_upload_service),
) -> ProjectDraftProjection | None:
    return await service.current_draft(principal)


@router.post("/project-drafts", response_model=ProjectDraftProjection)
async def create_or_resume_project_draft(
    request: DraftPatchCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FileUploadService = Depends(get_file_upload_service),
) -> ProjectDraftProjection:
    return await service.patch_draft(
        principal, operation_id=operation_id, command=request
    )


@router.patch("/project-drafts/{draft_id}", response_model=ProjectDraftProjection)
async def patch_project_draft(
    draft_id: UUID,
    request: DraftPatchCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FileUploadService = Depends(get_file_upload_service),
) -> ProjectDraftProjection:
    current = await service.current_draft(principal)
    if current is None or current.id != draft_id:
        from app.api.contracts import VersionedApiError

        raise VersionedApiError(
            404, "RESOURCE_NOT_FOUND", "The project draft was not found."
        )
    return await service.patch_draft(
        principal, operation_id=operation_id, command=request
    )


@router.delete("/project-drafts/{draft_id}", response_model=ProjectDraftDeletionReceipt)
async def delete_project_draft(
    draft_id: UUID,
    background_tasks: BackgroundTasks,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FileUploadService = Depends(get_file_upload_service),
) -> ProjectDraftDeletionReceipt:
    current = await service.current_draft(principal)
    if current is not None and current.id != draft_id:
        from app.api.contracts import VersionedApiError

        raise VersionedApiError(
            404, "RESOURCE_NOT_FOUND", "The project draft was not found."
        )
    await service.delete_draft(principal)
    background_tasks.add_task(service.reconcile_cleanup, principal)
    return ProjectDraftDeletionReceipt(operation_id=operation_id, state="completed")


@router.post(
    "/project-drafts/{draft_id}/files/reservations",
    response_model=UploadReservationWithGrantProjection,
    status_code=status.HTTP_201_CREATED,
)
async def reserve_project_draft_file(
    draft_id: UUID,
    request: DraftFileReservationCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: FileUploadService = Depends(get_file_upload_service),
) -> UploadReservationWithGrantProjection:
    reservation = await service.reserve_draft_file(
        principal,
        draft_id=draft_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
        command=request,
    )
    return await _with_upload_grant(service, principal, credentials, reservation)


@router.post(
    "/projects/{project_id}/files/reservations",
    response_model=UploadReservationWithGrantProjection,
    status_code=status.HTTP_201_CREATED,
)
async def reserve_initial_project_file(
    project_id: UUID,
    request: UploadReservationCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: FileUploadService = Depends(get_file_upload_service),
) -> UploadReservationWithGrantProjection:
    reservation = await service.reserve_initial_file(
        principal,
        project_id=project_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
        command=request,
    )
    return await _with_upload_grant(service, principal, credentials, reservation)


@router.post(
    "/files/{file_id}/versions/reservations",
    response_model=UploadReservationWithGrantProjection,
    status_code=status.HTTP_201_CREATED,
)
async def reserve_file_revision(
    file_id: UUID,
    request: UpRevReservationCommand,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: FileUploadService = Depends(get_file_upload_service),
) -> UploadReservationWithGrantProjection:
    reservation = await service.reserve_uprev(
        principal,
        file_id=file_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
        command=request,
    )
    return await _with_upload_grant(service, principal, credentials, reservation)


@router.post(
    "/upload-reservations/{reservation_id}/upload-grant",
    response_model=SignedUploadProjection,
)
async def create_file_upload_grant(
    reservation_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    reservation_version: Annotated[str, Header(alias="If-Match")],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: FileUploadService = Depends(get_file_upload_service),
) -> SignedUploadProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.upload_grant(
        principal,
        credentials,
        reservation_id=reservation_id,
        reservation_version=reservation_version,
        operation_id=operation_id,
    )


@router.post(
    "/upload-reservations/{reservation_id}/finalize",
    response_model=UploadFinalizeProjection,
)
async def finalize_file_upload(
    reservation_id: UUID,
    background_tasks: BackgroundTasks,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FileUploadService = Depends(get_file_upload_service),
) -> UploadFinalizeProjection:
    result = await service.finalize_upload(
        principal,
        reservation_id=reservation_id,
        operation_id=operation_id,
    )
    background_tasks.add_task(service.reconcile_cleanup, principal)
    return result


@router.delete(
    "/project-drafts/{draft_id}/files/{draft_file_id}",
    response_model=ProjectDraftProjection,
)
async def delete_project_draft_file(
    draft_id: UUID,
    draft_file_id: UUID,
    background_tasks: BackgroundTasks,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FileUploadService = Depends(get_file_upload_service),
) -> ProjectDraftProjection:
    result = await service.remove_draft_file(
        principal,
        draft_id=draft_id,
        draft_file_id=draft_file_id,
    )
    background_tasks.add_task(service.reconcile_cleanup, principal)
    return result


@router.post(
    "/project-drafts/{draft_id}/files/{draft_file_id}/download-grant",
    response_model=SignedDownloadProjection,
)
async def create_project_draft_file_download(
    draft_id: UUID,
    draft_file_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: FileUploadService = Depends(get_file_upload_service),
) -> SignedDownloadProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.draft_file_download(
        principal,
        credentials,
        draft_id=draft_id,
        draft_file_id=draft_file_id,
    )


@router.get(
    "/upload-operations/{operation_id}", response_model=UploadOperationProjection
)
async def get_file_upload_operation(
    operation_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FileUploadService = Depends(get_file_upload_service),
) -> UploadOperationProjection:
    return await service.operation_status(principal, operation_id=operation_id)
