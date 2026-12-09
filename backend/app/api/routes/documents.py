from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Header, Query, Response, UploadFile, status

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import (
    get_supabase_storage_service,
    require_request_credentials,
    require_supabase_user,
)
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.documents import (
    DocumentCategory,
    DocumentDownloadGrant,
    DocumentPage,
    DocumentProjection,
)
from app.services.document_catalog import (
    RepositoryDocumentService as DocumentService,
)
from app.services.documents import (
    MAX_DOCUMENT_BYTES,
    DocumentStorageSigner,
)


router = APIRouter()


@lru_cache(maxsize=1)
def get_document_service() -> DocumentService:
    settings = get_settings()
    return DocumentService(
        get_runtime_database(),
        DocumentStorageSigner(
            supabase_url=settings.supabase_url,
            publishable_key=settings.supabase_service_role_key,
        ),
        get_supabase_storage_service(),
    )


@router.get(
    "/projects/{project_id}/documents",
    response_model=DocumentPage,
    summary="List project controlled documents",
)
async def list_project_documents(
    project_id: UUID,
    response: Response,
    cursor: str | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DocumentService = Depends(get_document_service),
) -> DocumentPage:
    page = await service.list_project(principal, project_id, cursor, limit)
    response.headers["Cache-Control"] = "private, no-store"
    return page


@router.get(
    "/documents",
    response_model=DocumentPage,
    summary="List controlled documents",
)
async def list_documents(
    response: Response,
    cursor: str | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DocumentService = Depends(get_document_service),
) -> DocumentPage:
    page = await service.list_all(principal, cursor, limit)
    response.headers["Cache-Control"] = "private, no-store"
    return page


@router.post(
    "/projects/{project_id}/documents",
    response_model=DocumentProjection,
    status_code=status.HTTP_201_CREATED,
    summary="Upload controlled document",
)
async def upload_document(
    project_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    file: Annotated[UploadFile, File()],
    category: Annotated[DocumentCategory, Form()],
    revision: Annotated[str | None, Form()] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DocumentService = Depends(get_document_service),
) -> DocumentProjection:
    payload = await file.read(MAX_DOCUMENT_BYTES + 1)
    document = await service.upload(
        principal,
        operation_id=operation_id,
        project_id=project_id,
        file_name=file.filename or "",
        content_type=file.content_type or "application/octet-stream",
        data=payload,
        category=category,
        revision=revision,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return document


@router.post(
    "/documents/{document_id}/download-grant",
    response_model=DocumentDownloadGrant,
    summary="Create controlled document download grant",
)
async def create_document_download_grant(
    document_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: DocumentService = Depends(get_document_service),
) -> DocumentDownloadGrant:
    grant = await service.download_grant(principal, credentials, document_id)
    response.headers["Cache-Control"] = "private, no-store"
    return grant
