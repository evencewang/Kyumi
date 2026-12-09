from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from dataclasses import fields
from pathlib import Path
from typing import Any, Protocol
from uuid import UUID

from sqlalchemy import and_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.api.contracts import VersionedApiError
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.config import Settings
from app.core.constants import (
    ASSEMBLY_STEP_SUFFIXES,
    ModelStructureExtractionStatus,
    ErrorCode,
    PROCESSING_ARTIFACTS_BUCKET,
)
from app.core.errors import ApiError
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import principal_transaction
from app.models.model_structure import ModelStructureExtraction
from app.models.files import FileVersion, ProjectFile
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.api import ModelStructureResponse
from app.services.model_structure.types import GLB_UNIT
from app.services.supabase_storage import SupabaseStorageService
from app.services.processing_runtime import ProcessingSource, _RESOLVE_SOURCE, source_manifest
from app.services.content_urls import content_url_ttl, verify_content_url_lifetime
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy


_SIGNED_MESH_KEYS = ("display_glb", "proxy_glb")


class ModelStructureScheduler(Protocol):
    async def enqueue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
        storage_path: str,
        operation_id: UUID,
        session: AsyncSession | None = None,
    ) -> None: ...


class DurableModelStructureScheduler:
    def __init__(
        self,
        database: RuntimeDatabase,
        notify_worker: Callable[[], None] | None = None,
    ) -> None:
        self._database = database
        self._notify_worker = notify_worker

    async def enqueue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
        storage_path: str,
        operation_id: UUID,
        session: AsyncSession | None = None,
    ) -> None:
        if not _is_step_source(storage_path):
            return
        if session is not None:
            await self._enqueue_in_transaction(
                session,
                user_id=principal.user_id,
                file_version_id=file_version_id,
                storage_path=storage_path,
                operation_id=operation_id,
            )
        else:
            async with principal_transaction(self._database, principal) as own_session:
                await self._enqueue_in_transaction(
                    own_session,
                    user_id=principal.user_id,
                    file_version_id=file_version_id,
                    storage_path=storage_path,
                    operation_id=operation_id,
                )
        if self._notify_worker is not None:
            self._notify_worker()

    async def _enqueue_in_transaction(
        self,
        session: AsyncSession,
        *,
        user_id: UUID,
        file_version_id: UUID,
        storage_path: str,
        operation_id: UUID,
    ) -> None:
        source_row = (
            await session.execute(
                _RESOLVE_SOURCE, {"file_version_id": str(file_version_id)}
            )
        ).mappings().one_or_none()
        if source_row is None:
            raise ApiError(404, ErrorCode.FILE_NOT_FOUND, "File version not found.")
        stored_path = source_row["storage_path"]
        if stored_path != storage_path:
            raise ApiError(
                409,
                ErrorCode.PRECONDITION_FAILED,
                "Assembly source path does not match the file version.",
            )

        # The resolver also returns file_type (R336), which the source does not carry.
        source = ProcessingSource(
            **{field.name: source_row[field.name] for field in fields(ProcessingSource) if field.name in source_row}
        )
        manifest = source_manifest(source, "model_structure.input.v1")
        current = ModelStructureExtraction.__table__.c
        statement = insert(ModelStructureExtraction).values(
            org_id=source.org_id,
            project_id=source.project_id,
            quick_review_item_id=source.quick_review_item_id,
            input_manifest=json.loads(manifest["input_manifest"]),
            input_manifest_hash=manifest["input_manifest_hash"],
            file_version_id=file_version_id,
            status=ModelStructureExtractionStatus.PENDING,
            requested_by_user_id=user_id,
            operation_id=operation_id,
            source_storage_path=stored_path,
        )
        statement = statement.on_conflict_do_update(
            index_elements=[ModelStructureExtraction.file_version_id],
            set_={
                "status": ModelStructureExtractionStatus.PENDING,
                "requested_by_user_id": user_id,
                "operation_id": operation_id,
                "source_storage_path": stored_path,
                "attempt_count": 0,
                "available_at": text("clock_timestamp()"),
                "lease_owner": None,
                "lease_token": None,
                "lease_expires_at": None,
                "heartbeat_at": None,
                "generation": None,
                "manifest_checksum": None,
                "terminal_receipt": None,
                "started_at": None,
                "completed_at": None,
                "has_model_structure": None,
                "reason": None,
                "schema": None,
                "counts": None,
                "manifest_path": None,
                "error_code": None,
                "error_message": None,
                "revision": current.revision + 1,
            },
            where=and_(
                current.operation_id.is_distinct_from(operation_id),
                current.status.not_in(
                    (
                        ModelStructureExtractionStatus.PENDING,
                        ModelStructureExtractionStatus.RUNNING,
                    )
                ),
            ),
        )
        await session.execute(statement)


class ModelStructureProjectionService:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        storage_service: SupabaseStorageService,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        files: FileRepository | None = None,
    ) -> None:
        self._database = database
        self._settings = settings
        self._storage = storage_service
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._files = files or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def get_model_structure(
        self,
        principal: InteractiveUserPrincipal,
        file_version_id: UUID,
    ) -> ModelStructureResponse:
        try:
            async with principal_transaction(self._database, principal) as session:
                require_guest_file_version(session, file_version_id)
                file_id = (
                    await session.execute(
                        select(ProjectFile.id)
                        .join(FileVersion, FileVersion.file_id == ProjectFile.id)
                        .where(FileVersion.id == file_version_id)
                    )
                ).scalar_one_or_none()
                if file_id is None:
                    raise VersionedApiError(
                        404,
                        "RESOURCE_NOT_FOUND",
                        "The requested resource was not found.",
                    )
                # Per file, not per project. This returns the component tree
                # and a signed URL per component GLB, so authorizing the
                # project would hand a file-scoped collaborator the geometry
                # of files the download route already refuses them.
                policy = await self._files.load_file_policy(
                    session,
                    principal,
                    file_id,
                    "files.read",
                )
                policy = scope_file_version_policy(session, policy, file_version_id)
                require_allowed(
                    await self._authorizer.evaluate_in_transaction(
                        session,
                        policy.request,
                    )
                )
                row = (
                    await session.execute(
                        select(ModelStructureExtraction).where(
                            ModelStructureExtraction.file_version_id == file_version_id
                        )
                    )
                ).scalar_one_or_none()
        except RuntimeDatabaseError as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "The assembly is temporarily unavailable.",
            ) from error

        if row is None:
            raise ApiError(
                404,
                ErrorCode.ASSEMBLY_NOT_FOUND,
                "No assembly extraction exists for this file version.",
            )

        projection = {
            "status": row.status,
            "has_model_structure": row.has_model_structure,
            "reason": row.reason,
            "schema": row.step_schema,
            "counts": row.counts,
            "manifest_path": row.manifest_path,
            "error_code": row.error_code,
            "error_message": row.error_message,
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        }
        manifest: dict[str, Any] | None = None
        manifest_url: str | None = None
        is_ready = projection["status"] == ModelStructureExtractionStatus.READY
        if is_ready and projection.get("manifest_path"):
            manifest, manifest_url = await asyncio.to_thread(
                self._load_manifest,
                projection,
                policy,
            )
            if manifest is not None:
                await asyncio.to_thread(self._sign_component_urls, manifest, policy)

        return ModelStructureResponse(
            file_version_id=str(file_version_id),
            status=projection["status"],
            has_model_structure=projection.get("has_model_structure"),
            reason=projection.get("reason"),
            step_schema=projection.get("schema"),
            counts=projection.get("counts"),
            glb_unit=GLB_UNIT if is_ready else None,
            manifest_path=projection.get("manifest_path"),
            manifest=manifest,
            manifest_url=manifest_url,
            error_code=projection.get("error_code"),
            error_message=projection.get("error_message"),
            created_at=projection.get("created_at"),
            updated_at=projection.get("updated_at"),
        )

    def _load_manifest(
        self,
        row: dict[str, Any],
        policy: Any,
    ) -> tuple[dict[str, Any] | None, str | None]:
        manifest_path = str(row["manifest_path"])
        counts = row.get("counts") or {}
        size = counts.get("manifest_bytes") if isinstance(counts, dict) else None
        if (
            isinstance(size, int)
            and size <= self._settings.assembly_manifest_inline_max_bytes
        ):
            try:
                data = self._storage.download_from_bucket(
                    PROCESSING_ARTIFACTS_BUCKET,
                    manifest_path,
                )
                return json.loads(data), None
            except Exception:
                pass
        expires_in = content_url_ttl(policy, 3600)
        try:
            url = self._storage.create_signed_url(
                PROCESSING_ARTIFACTS_BUCKET,
                manifest_path,
                expires_in=expires_in,
            )
            verify_content_url_lifetime(policy, expires_in)
            return None, url
        except Exception:
            return None, None

    def _sign_component_urls(self, manifest: dict[str, Any], policy: Any) -> None:
        geometries = manifest.get("geometries")
        if not isinstance(geometries, list):
            return
        signed: dict[str, str | None] = {}
        for geometry in geometries:
            if not isinstance(geometry, dict):
                continue
            for key in _SIGNED_MESH_KEYS:
                path = geometry.get(key)
                if not isinstance(path, str) or not path:
                    continue
                if path not in signed:
                    expires_in = content_url_ttl(policy, 3600)
                    try:
                        signed[path] = self._storage.create_signed_url(
                            PROCESSING_ARTIFACTS_BUCKET,
                            path,
                            expires_in=expires_in,
                        )
                        verify_content_url_lifetime(policy, expires_in)
                    except Exception:
                        signed[path] = None
                geometry[key] = signed[path]


def _is_step_source(storage_path: str) -> bool:
    return Path(storage_path).suffix.lower() in ASSEMBLY_STEP_SUFFIXES
