from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response, status

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import require_request_credentials, require_supabase_user
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.thread_attachments import (
    ThreadAttachmentDownloadV1,
    ThreadAttachmentOperationReceiptV1,
    ThreadAttachmentOperationStatusV1,
    ThreadAttachmentProjectionV1,
    ThreadAttachmentReservationRequest,
    ThreadAttachmentReservationV1,
    ThreadAttachmentState,
    ThreadAttachmentUploadGrantRequest,
    ThreadAttachmentUploadGrantV1,
)
from app.services.thread_attachments import (
    SupabaseAttachmentStorageCapabilities,
)
from app.services.thread_attachment_catalog import (
    RepositoryThreadAttachmentService as ThreadAttachmentService,
)


router = APIRouter()


@lru_cache(maxsize=1)
def get_thread_attachment_service() -> ThreadAttachmentService:
    settings = get_settings()
    return ThreadAttachmentService(
        get_runtime_database(),
        SupabaseAttachmentStorageCapabilities(
            supabase_url=settings.supabase_url,
            gateway_api_key=settings.supabase_service_role_key,
        ),
    )


@router.post(
    "/issues/{issue_id}/attachments/reservations",
    response_model=ThreadAttachmentReservationV1,
    status_code=status.HTTP_201_CREATED,
)
async def reserve_issue_attachment(
    issue_id: UUID,
    request: ThreadAttachmentReservationRequest,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ThreadAttachmentService = Depends(get_thread_attachment_service),
) -> ThreadAttachmentReservationV1:
    reservation = await service.reserve(
        principal,
        thread_id=issue_id,
        operation_id=operation_id,
        file_name=request.file_name,
        content_type=request.content_type,
        size_bytes=request.size_bytes,
        checksum_sha256=request.checksum_sha256,
        message_id=request.message_id,
    )
    return ThreadAttachmentReservationV1(
        attachment_id=reservation.attachment_id,
        operation_id=reservation.operation_id,
        reservation_version=reservation.reservation_version,
        state=reservation.state,
        expires_at=reservation.expires_at,
        message_id=reservation.message_id,
    )


@router.post(
    "/thread-attachments/{attachment_id}/upload-grant",
    response_model=ThreadAttachmentUploadGrantV1,
)
async def create_thread_attachment_upload_grant(
    attachment_id: UUID,
    request: ThreadAttachmentUploadGrantRequest,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    reservation_version: Annotated[str, Header(alias="If-Match")],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: ThreadAttachmentService = Depends(get_thread_attachment_service),
) -> ThreadAttachmentUploadGrantV1:
    response.headers["Cache-Control"] = "private, no-store"
    grant = await service.upload_grant(
        principal,
        credentials,
        attachment_id=attachment_id,
        reservation_version=reservation_version,
        thread_id=request.thread_id,
        operation_id=operation_id,
        file_name=request.file_name,
        content_type=request.content_type,
        size_bytes=request.size_bytes,
        checksum_sha256=request.checksum_sha256,
        message_id=request.message_id,
    )
    return ThreadAttachmentUploadGrantV1(
        attachment_id=attachment_id,
        signed_upload_url=grant.url,
        expires_at=grant.expires_at,
        required_headers=dict(grant.required_headers),
    )


@router.post(
    "/thread-attachments/{attachment_id}/finalize",
    response_model=ThreadAttachmentProjectionV1,
)
async def finalize_thread_attachment(
    attachment_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ThreadAttachmentService = Depends(get_thread_attachment_service),
) -> ThreadAttachmentProjectionV1:
    attachment = await service.finalize(principal, attachment_id=attachment_id)
    return ThreadAttachmentProjectionV1(
        attachment_id=attachment.attachment_id,
        thread_id=attachment.thread_id,
        message_id=attachment.message_id,
        file_name=attachment.file_name,
        content_type=attachment.content_type,
        size_bytes=attachment.size_bytes,
        uploaded_by=attachment.uploaded_by,
        created_at=attachment.created_at,
        ready_at=attachment.ready_at,
        state=attachment.state,
    )


@router.post(
    "/thread-attachments/{attachment_id}/cancel",
    response_model=ThreadAttachmentOperationReceiptV1,
)
async def cancel_thread_attachment(
    attachment_id: UUID,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ThreadAttachmentService = Depends(get_thread_attachment_service),
) -> ThreadAttachmentOperationReceiptV1:
    deletion = await service.cancel(principal, attachment_id=attachment_id)
    return ThreadAttachmentOperationReceiptV1(
        operation_id=operation_id,
        attachment_id=deletion.attachment_id,
        deletion_id=deletion.deletion_id,
        state=ThreadAttachmentState.CANCELLED,
    )


@router.get(
    "/thread-attachments/{attachment_id}/download",
    response_model=ThreadAttachmentDownloadV1,
)
async def download_thread_attachment(
    attachment_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: ThreadAttachmentService = Depends(get_thread_attachment_service),
) -> ThreadAttachmentDownloadV1:
    response.headers["Cache-Control"] = "private, no-store"
    attachment, grant = await service.download(
        principal,
        credentials,
        attachment_id=attachment_id,
    )
    return ThreadAttachmentDownloadV1(
        attachment_id=attachment.attachment_id,
        file_name=attachment.file_name,
        content_type=attachment.content_type,
        size_bytes=attachment.size_bytes,
        signed_download_url=grant.url,
        expires_at=grant.expires_at,
    )


@router.get(
    "/attachment-operations/{operation_id}",
    response_model=ThreadAttachmentOperationStatusV1,
)
async def get_thread_attachment_operation_status(
    operation_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ThreadAttachmentService = Depends(get_thread_attachment_service),
) -> ThreadAttachmentOperationStatusV1:
    current = await service.operation_status(principal, operation_id=operation_id)
    return ThreadAttachmentOperationStatusV1(
        operation_id=current.operation_id,
        attachment_id=current.attachment_id,
        thread_id=current.thread_id,
        state=current.state,
        expires_at=current.expires_at,
        ready_at=current.ready_at,
    )
