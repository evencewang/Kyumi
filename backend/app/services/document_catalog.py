from __future__ import annotations

import hashlib
import json
from asyncio import to_thread
from contextlib import suppress
from typing import Any
from uuid import UUID

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.documents import Document
from app.repositories.documents import DocumentRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.documents import (
    DocumentCategory,
    DocumentDownloadGrant,
    DocumentPage,
    DocumentProjection,
)
from app.services.documents import (
    DOCUMENT_BUCKET,
    MAX_DOCUMENT_BYTES,
    DocumentStorageSigner,
)
from app.services.supabase_storage import SupabaseStorageService


class RepositoryDocumentService:
    """Backend-policy owner for controlled-document catalog and file access."""

    def __init__(
        self,
        database: RuntimeDatabase,
        signer: DocumentStorageSigner,
        storage: SupabaseStorageService | None = None,
        *,
        repository: DocumentRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._signer = signer
        self._storage = storage
        self._repository = repository or DocumentRepository()
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(
                403,
                "org_context_not_available",
                "Select an organization before accessing Controlled Documents.",
            )
        return principal.requested_org_id

    async def _authorize(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
    ):
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, action_key
        )
        decision = await self._authorizer.evaluate_in_transaction(
            session, policy.request
        )
        if not decision.allowed:
            raise self._not_found("Project not found.")
        return policy

    async def upload(
        self,
        principal: InteractiveUserPrincipal,
        *,
        operation_id: UUID,
        project_id: UUID,
        file_name: str,
        content_type: str,
        data: bytes,
        category: DocumentCategory,
        revision: str | None,
    ) -> DocumentProjection:
        if self._storage is None:
            raise self._unavailable()
        normalized_name = file_name.strip()
        if not normalized_name:
            raise VersionedApiError(
                422,
                "invalid_document_metadata",
                "Controlled document file name is required.",
            )
        if not data:
            raise VersionedApiError(
                422,
                "invalid_document_metadata",
                "The selected controlled document is empty.",
            )
        if len(data) > MAX_DOCUMENT_BYTES:
            raise VersionedApiError(
                413,
                "document_too_large",
                "Controlled documents must be 50 MiB or smaller.",
            )

        organization_id = self._active_org(principal)
        normalized_content_type = (
            content_type.strip() or "application/octet-stream"
        )[:255]
        normalized_revision = revision.strip() if revision else None
        normalized_revision = normalized_revision or None
        request_hash = self._request_hash(
            project_id=project_id,
            file_name=normalized_name,
            content_type=normalized_content_type,
            data=data,
            category=category,
            revision=normalized_revision,
        )
        storage_path = (
            f"{organization_id}/{project_id}/documents/"
            f"{principal.user_id}/{operation_id}/"
            f"{self._storage_safe_file_name(normalized_name)}"
        )

        replay = await self._authorized_replay(
            principal,
            project_id=project_id,
            operation_id=operation_id,
            request_hash=request_hash,
        )
        if replay is not None:
            return replay

        try:
            await to_thread(
                self._storage.upload_new_to_bucket,
                DOCUMENT_BUCKET,
                storage_path,
                data,
                content_type=normalized_content_type,
            )
        except Exception as error:
            replay = await self._authorized_replay(
                principal,
                project_id=project_id,
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return replay
            raise VersionedApiError(
                503,
                "object_store_temporarily_unavailable",
                "Controlled document upload is temporarily unavailable.",
            ) from error

        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(session, principal, project_id, "files.write")
                await activate_app_request_executor(session)
                await self._repository.advisory_lock(
                    session, principal.user_id, operation_id
                )
                existing = await self._repository.by_operation(
                    session,
                    organization_id,
                    principal.user_id,
                    operation_id,
                    lock=True,
                )
                if existing is not None:
                    self._require_matching_request(existing, request_hash)
                    return await self._projection(
                        session, organization_id, existing.id
                    )
                await session.execute(
                    text("select set_config('request.operation_id', :value, true)"),
                    {"value": str(operation_id)},
                )
                document = Document(
                    org_id=organization_id,
                    project_id=project_id,
                    file_name=normalized_name,
                    category=category,
                    revision=normalized_revision,
                    uploaded_by=principal.user_id,
                    storage_path=storage_path,
                    upload_operation_id=operation_id,
                    upload_request_hash=request_hash,
                )
                self._repository.add(session, document)
                await session.flush()
                return await self._projection(session, organization_id, document.id)
        except VersionedApiError:
            with suppress(Exception):
                await to_thread(
                    self._storage.remove_from_bucket,
                    DOCUMENT_BUCKET,
                    [storage_path],
                )
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            with suppress(Exception):
                await to_thread(
                    self._storage.remove_from_bucket,
                    DOCUMENT_BUCKET,
                    [storage_path],
                )
            raise self._unavailable() from error

    async def list_project(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        cursor: str | None,
        limit: int,
    ) -> DocumentPage:
        offset = self._offset(cursor)
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                policy = await self._authorize(
                    session, principal, project_id, "files.read"
                )
                rows = await self._repository.page(
                    session,
                    organization_id,
                    (project_id,),
                    offset=offset,
                    limit=limit + 1,
                )
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise self._unavailable() from error
        return self._page(rows, offset, limit)

    async def list_all(
        self,
        principal: InteractiveUserPrincipal,
        cursor: str | None,
        limit: int,
    ) -> DocumentPage:
        offset = self._offset(cursor)
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                projects = list(
                    (
                        await session.execute(
                            self._organization_projects.visible_projects_statement(
                                principal
                            )
                        )
                    ).scalars()
                )
                allowed_ids: list[UUID] = []
                for project in projects:
                    policy = await self._organization_projects.load_project_policy(
                        session, principal, project.id, "files.read"
                    )
                    decision = await self._authorizer.evaluate_in_transaction(
                        session, policy.request
                    )
                    if decision.allowed:
                        allowed_ids.append(project.id)
                project_ids = tuple(allowed_ids)
                rows = await self._repository.page(
                    session,
                    organization_id,
                    project_ids,
                    offset=offset,
                    limit=limit + 1,
                )
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise self._unavailable() from error
        return self._page(rows, offset, limit)

    async def download_grant(
        self,
        principal: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
        document_id: UUID,
    ) -> DocumentDownloadGrant:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                row = await self._repository.source(
                    session, organization_id, document_id
                )
                if row is None or not row["storage_path"]:
                    raise self._not_found("Controlled document not found.")
                policy = await self._authorize(
                    session,
                    principal,
                    UUID(str(row["project_id"])),
                    "files.read",
                )
                storage_path = str(row["storage_path"])
                file_name = str(row["file_name"])
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise self._unavailable() from error
        return await self._signer.sign(
            credentials,
            document_id=document_id,
            storage_path=storage_path,
            file_name=file_name,
        )

    async def _authorized_replay(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        operation_id: UUID,
        request_hash: str,
    ) -> DocumentProjection | None:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(session, principal, project_id, "files.write")
                existing = await self._repository.by_operation(
                    session,
                    organization_id,
                    principal.user_id,
                    operation_id,
                )
                if existing is None:
                    return None
                self._require_matching_request(existing, request_hash)
                return await self._projection(session, organization_id, existing.id)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise self._unavailable() from error

    async def _projection(
        self,
        session: AsyncSession,
        organization_id: UUID,
        document_id: UUID,
    ) -> DocumentProjection:
        row = await self._repository.projection_by_id(
            session, organization_id, document_id
        )
        if row is None:
            raise VersionedApiError(
                500,
                "document_projection_invalid",
                "The controlled document could not be reconciled.",
            )
        try:
            return DocumentProjection.model_validate(dict(row))
        except ValidationError as error:
            raise VersionedApiError(
                500,
                "document_projection_invalid",
                "The controlled document could not be reconciled.",
            ) from error

    @staticmethod
    def _require_matching_request(document: Document, request_hash: str) -> None:
        if document.upload_request_hash != request_hash:
            raise VersionedApiError(
                409,
                "idempotency_conflict",
                "That upload identity was already used for a different controlled document.",
            )

    @staticmethod
    def _request_hash(
        *,
        project_id: UUID,
        file_name: str,
        content_type: str,
        data: bytes,
        category: DocumentCategory,
        revision: str | None,
    ) -> str:
        payload = json.dumps(
            {
                "project_id": str(project_id),
                "file_name": file_name,
                "content_type": content_type,
                "size_bytes": len(data),
                "content_sha256": hashlib.sha256(data).hexdigest(),
                "category": category,
                "revision": revision,
            },
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    @staticmethod
    def _storage_safe_file_name(file_name: str) -> str:
        leaf = file_name.replace("\\", "/").rsplit("/", 1)[-1].strip()
        safe = "".join(
            "_" if char in '<>:"|?*#%' else char
            for char in leaf
            if ord(char) >= 32 and ord(char) != 127
        )
        safe = " ".join(safe.split()).strip()
        return (safe or "document")[:180]

    @staticmethod
    def _offset(cursor: str | None) -> int:
        try:
            offset = int(cursor or "0")
            if offset < 0:
                raise ValueError
            return offset
        except ValueError as error:
            raise VersionedApiError(
                422, "invalid_document_metadata", "Invalid cursor."
            ) from error

    @staticmethod
    def _page(rows: list[Any], offset: int, limit: int) -> DocumentPage:
        try:
            items = TypeAdapter(list[DocumentProjection]).validate_python(
                [dict(row) for row in rows[:limit]]
            )
        except ValidationError as error:
            raise VersionedApiError(
                500,
                "document_projection_invalid",
                "The controlled document list could not be reconciled.",
            ) from error
        return DocumentPage(
            items=items,
            next_cursor=str(offset + limit) if len(rows) > limit else None,
        )

    @staticmethod
    def _not_found(message: str) -> VersionedApiError:
        return VersionedApiError(
            404, "document_not_found_or_not_visible", message
        )

    @staticmethod
    def _unavailable() -> VersionedApiError:
        return VersionedApiError(
            503,
            "operation_temporarily_unavailable",
            "Controlled documents are temporarily unavailable.",
        )
