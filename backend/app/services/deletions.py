from __future__ import annotations

import hashlib
import json
import re
from asyncio import to_thread
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import (
    activate_app_request_executor,
    principal_transaction,
)
from app.models.files import (
    DeletionOperationRow,
    FileVersion,
    Part,
    PartMember,
    ProjectFile,
)
from app.repositories.drafts import draft_holder_part_ids
from app.repositories.files import FileRepository
from app.repositories.part_membership import (
    revision_holder_part_ids,
    revision_holding_file,
)
from app.repositories.project_deletion_impact import project_deletion_impact
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.deletions import (
    ProjectDeletionPreviewCommand,
    ConfirmProjectDeletionCommand,
    ProjectDeletionPreview,
    DeleteFileCommand,
    DeleteProjectsCommand,
    DeletionOperation,
    DeletionTargetKind,
)
from app.services.supabase_storage import SupabaseStorageService


_INTENT_KEY = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_DELETE_PROJECTS = text(
    """
    select private.delete_projects(
      cast(:operation_id as uuid), cast(:idempotency_key as text),
      cast(:request_hash as text), cast(:project_ids as uuid[])
    ) as payload
    """
)
_LIST_PROJECT_CLEANUP = text(
    "select private.list_project_deletion_cleanup(100) as payload"
)
_ACK_PROJECT_CLEANUP = text(
    """
    select private.ack_project_deletion_cleanup(
      cast(:cleanup_kind as text), cast(:deletion_id as uuid)
    ) as payload
    """
)
_REFRESH_PROJECT_OPERATION = text(
    "select private.refresh_project_deletion_operation(cast(:operation_id as uuid)) as payload"
)
_APPEND_FILE_DELETION_AUDIT = text(
    """
    select public.append_project_audit_event(
      p_project_id => cast(:project_id as uuid),
      p_source_table => 'files',
      p_source_row_id => cast(:file_id as uuid),
      p_source_event_type => 'file_deleted',
      p_event_at => cast(:event_at as timestamptz),
      p_correlation_id => cast(:file_id as uuid),
      p_metadata => cast(:metadata as jsonb)
    )
    """
)
_APPEND_FILE_DELETION_EVENT = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'file-deletion.changed.v1',
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_tenant_org_id => cast(:org_id as uuid),
      p_subject_user_id => null,
      p_aggregate_type => 'file-deletion',
      p_aggregate_id => cast(:operation_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => cast(:occurred_at as timestamptz),
      p_payload => jsonb_build_object(
        'operation_id', cast(:operation_id as uuid),
        'file_id', cast(:file_id as uuid),
        'state', 'completed'
      )
    )
    """
)


logger = OperationalLogger(__name__)


def _validate_intent(idempotency_key: str) -> str:
    candidate = idempotency_key.strip()
    if not _INTENT_KEY.fullmatch(candidate):
        raise VersionedApiError(
            400,
            "INVALID_IDEMPOTENCY_KEY",
            "Idempotency-Key must be 1-128 letters, numbers, dots, colons, underscores, or dashes.",
        )
    return candidate


def _file_request_hash(file_id: UUID) -> str:
    canonical = json.dumps(
        {"command": "delete_file", "file_id": str(file_id)},
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _projects_request_hash(
    project_ids: list[UUID], impact_token: str | None = None
) -> str:
    normalized = sorted({str(project_id) for project_id in project_ids})
    payload = {"command": "delete_projects", "project_ids": normalized}
    if impact_token is not None:
        payload["impact_token"] = impact_token
    canonical = json.dumps(
        payload,
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _database_message(error: DBAPIError) -> str:
    return str(getattr(error, "orig", None) or "").lower()


def _map_deletion_failure(error: DBAPIError) -> VersionedApiError:
    message = _database_message(error)
    sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)

    if "idempotency" in message:
        return VersionedApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "That command key was already used for a different deletion request.",
        )
    if sqlstate == "P0002" or "not found" in message:
        return VersionedApiError(
            404,
            "RESOURCE_NOT_FOUND",
            "The requested deletion target was not found.",
        )
    if "permission" in message or sqlstate == "42501":
        return VersionedApiError(
            403,
            "DELETE_ACTION_FORBIDDEN",
            "You do not have permission to delete this resource.",
        )
    # A lost race is the delete's own conflict: a lock wait past its timeout,
    # a deadlock or a serialization failure against a removal or a draft write.
    if "already deleted" in message or sqlstate in {"55P03", "40P01", "40001"}:
        return VersionedApiError(
            409,
            "DELETE_STATE_CONFLICT",
            "The resource cannot be deleted from its current state.",
        )
    if sqlstate == "22023":
        return VersionedApiError(
            400,
            "INVALID_DELETION_REQUEST",
            "The deletion request is invalid.",
        )
    return VersionedApiError(
        503,
        "DELETION_RUNTIME_UNAVAILABLE",
        "Deletion services are temporarily unavailable.",
    )


def _decode_operation(raw: Any) -> DeletionOperation:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError as error:
            raise VersionedApiError(
                502,
                "DELETION_RESPONSE_INVALID",
                "The deletion response could not be reconciled.",
            ) from error
    try:
        return DeletionOperation.model_validate(raw)
    except ValidationError as error:
        raise VersionedApiError(
            502,
            "DELETION_RESPONSE_INVALID",
            "The deletion response could not be reconciled.",
        ) from error


class DeletionService:
    def __init__(
        self,
        database: RuntimeDatabase,
        storage: SupabaseStorageService | None = None,
        *,
        repository: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._storage = storage
        self._repository = repository or OrganizationProjectRepository()
        self._files = files or FileRepository(self._repository)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def delete_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        command: DeleteFileCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> DeletionOperation:
        intent = _validate_intent(idempotency_key)
        request_hash = _file_request_hash(command.file_id)
        try:
            async with principal_transaction(self._database, principal) as session:
                await FileRepository.advisory_lock(
                    session, f"file-delete:{principal.user_id}:{operation_id}"
                )
                existing = (
                    await session.execute(
                        select(DeletionOperationRow).where(
                            DeletionOperationRow.org_id == principal.requested_org_id,
                            DeletionOperationRow.actor_user_id == principal.user_id,
                            DeletionOperationRow.operation_id == operation_id,
                        )
                    )
                ).scalar_one_or_none()
                if existing is not None:
                    if (
                        existing.request_hash != request_hash
                        or existing.idempotency_key != intent
                        or existing.target_kind != "file"
                    ):
                        raise VersionedApiError(
                            409,
                            "IDEMPOTENCY_CONFLICT",
                            "That command key was already used for a different deletion request.",
                        )
                    result = _decode_operation(existing.result)

                else:
                    policy = await self._files.load_file_policy(
                        session,
                        principal,
                        command.file_id,
                        "files.delete",
                        include_deleted=True,
                    )
                    require_allowed(
                        await self._authorizer.evaluate_in_transaction(
                            session, policy.request
                        )
                    )
                    await activate_app_request_executor(session)

                    # Membership writers lock Part -> file. Match that order here
                    # so deleting a grouped file cannot deadlock a concurrent
                    # fileset edit. Every node whose revision shows the file is
                    # taken too, as a draft's start takes it, so no revision can
                    # freeze between the check below and the delete, and every
                    # node whose live draft holds it, as a draft's file write
                    # takes it, so no draft lets it go meanwhile.
                    member_part_id = (
                        await session.execute(
                            select(PartMember.part_id).where(
                                PartMember.org_id == principal.requested_org_id,
                                PartMember.file_id == command.file_id,
                            )
                        )
                    ).scalar_one_or_none()
                    holder_ids = await revision_holder_part_ids(
                        session,
                        organization_id=principal.requested_org_id,
                        file_id=command.file_id,
                    )
                    draft_holder_ids = await draft_holder_part_ids(
                        session,
                        organization_id=principal.requested_org_id,
                        file_id=command.file_id,
                    )
                    lock_ids = sorted(
                        {
                            *holder_ids,
                            *draft_holder_ids,
                            *([member_part_id] if member_part_id else []),
                        },
                        key=str,
                    )
                    locked_parts = (
                        {
                            part.id: part
                            for part in (
                                await session.execute(
                                    select(Part)
                                    .where(
                                        Part.org_id == principal.requested_org_id,
                                        Part.id.in_(lock_ids),
                                    )
                                    .order_by(Part.id)
                                    .with_for_update()
                                )
                            ).scalars()
                        }
                        if lock_ids
                        else {}
                    )
                    locked_part = (
                        locked_parts.get(member_part_id) if member_part_id is not None else None
                    )

                    policy = await self._files.load_file_policy(
                        session,
                        principal,
                        command.file_id,
                        "files.delete",
                        lock=True,
                        include_deleted=True,
                    )
                    require_allowed(
                        await self._authorizer.evaluate_in_transaction(
                            session, policy.request
                        )
                    )
                    file = policy.file
                    if file is None:
                        raise VersionedApiError(
                            404,
                            "RESOURCE_NOT_FOUND",
                            "The requested deletion target was not found.",
                        )
                    if file.deleted_at is not None:
                        raise VersionedApiError(
                            409,
                            "DELETE_STATE_CONFLICT",
                            "The resource cannot be deleted from its current state.",
                        )
                    # A revision keeps the files it shows (R28, R74). An
                    # open first revision lets them go through its own routes,
                    # which keep its membership and Check-in whole (R223).
                    holder = await revision_holding_file(
                        session, organization_id=file.org_id, file_id=file.id
                    )
                    if holder == "frozen":
                        raise VersionedApiError(
                            409,
                            "revision_read_only",
                            "Only the node's open first revision takes file changes.",
                        )
                    if holder == "open":
                        raise VersionedApiError(
                            409,
                            "file_on_revision",
                            "This file is on the node's first revision. Take it off that revision"
                            " first.",
                        )
                    # A live draft keeps the files it holds, so neither its
                    # send nor its waiting ask meets a file that left (the
                    # orchestrator's row on the 20-uprev G1 review). Read under
                    # the file's row, which a draft's file write shares.
                    if await draft_holder_part_ids(
                        session, organization_id=file.org_id, file_id=file.id
                    ):
                        raise VersionedApiError(
                            409,
                            "file_on_draft",
                            "This file is on a draft. Take it off the draft first.",
                        )

                    membership = (
                        await session.execute(
                            select(PartMember)
                            .where(
                                PartMember.org_id == file.org_id,
                                PartMember.file_id == file.id,
                            )
                            .with_for_update()
                        )
                    ).scalar_one_or_none()
                    if membership is not None:
                        if locked_part is None or locked_part.id != membership.part_id:
                            raise VersionedApiError(
                                409,
                                "DELETE_STATE_CONFLICT",
                                "The file's Part membership changed during deletion. "
                                "Try again.",
                            )
                        live_member_count = (
                            await session.execute(
                                select(func.count(PartMember.file_id))
                                .select_from(PartMember)
                                .join(
                                    ProjectFile,
                                    (ProjectFile.org_id == PartMember.org_id)
                                    & (ProjectFile.id == PartMember.file_id),
                                )
                                .where(
                                    PartMember.org_id == file.org_id,
                                    PartMember.part_id == membership.part_id,
                                    ProjectFile.deleted_at.is_(None),
                                )
                            )
                        ).scalar_one()
                        if locked_part.deleted_at is None and live_member_count <= 1:
                            raise VersionedApiError(
                                409,
                                "PART_FILESET_REQUIRED",
                                "A Part must keep at least one file. Remove the Part "
                                "or add another file first.",
                            )

                    version_count, latest_version = (
                        await session.execute(
                            select(
                                func.count(FileVersion.id),
                                func.coalesce(func.max(FileVersion.version_number), 0),
                            ).where(
                                FileVersion.org_id == file.org_id,
                                FileVersion.file_id == file.id,
                            )
                        )
                    ).one()
                    now = datetime.now(UTC)
                    await session.execute(
                        text("select set_config('request.operation_id', :value, true)"),
                        {"value": str(operation_id)},
                    )
                    file.deleted_at = now
                    file.deleted_by = principal.user_id
                    await session.flush()
                    await session.execute(
                        _APPEND_FILE_DELETION_AUDIT,
                        {
                            "project_id": file.project_id,
                            "file_id": file.id,
                            "event_at": now,
                            "metadata": json.dumps(
                                {
                                    "file_id": str(file.id),
                                    "file_name": file.name,
                                    "file_type": file.file_type,
                                    "version_count": int(version_count),
                                    "latest_version_number": int(latest_version),
                                },
                                separators=(",", ":"),
                                sort_keys=True,
                            ),
                        },
                    )
                    result = {
                        "operation_id": operation_id,
                        "target_kind": "file",
                        "state": "completed",
                        "project_ids": [file.project_id],
                        "file_id": file.id,
                        "participant_counts": {},
                        "updated_at": now,
                    }
                    operation = DeletionOperation.model_validate(result)
                    session.add(
                        DeletionOperationRow(
                            actor_user_id=principal.user_id,
                            operation_id=operation_id,
                            org_id=file.org_id,
                            idempotency_key=intent,
                            request_hash=request_hash,
                            target_kind="file",
                            project_ids=[file.project_id],
                            file_id=file.id,
                            state="completed",
                            result=operation.model_dump(mode="json"),
                        )
                    )
                    await session.flush()
                    await session.execute(
                        _APPEND_FILE_DELETION_EVENT,
                        {
                            "dedupe_key": (
                                f"file-deletion:{principal.user_id}:{operation_id}"
                            ),
                            "project_id": file.project_id,
                            "org_id": file.org_id,
                            "operation_id": operation_id,
                            "actor_user_id": principal.user_id,
                            "file_id": file.id,
                            "occurred_at": now,
                        },
                    )
                    result = operation
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "DELETION_RUNTIME_UNAVAILABLE",
                "Deletion services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_deletion_failure(error) from error

        logger.info(
            "Logical file deletion accepted.",
            event="domain.file_deleted",
            organization_id=str(principal.requested_org_id),
            file_id=str(command.file_id),
            operation_id=str(result.operation_id),
            storage_cleanup="not_requested",
            outcome="replayed" if existing is not None else "accepted",
        )
        return result

    async def get_operation(
        self,
        principal: InteractiveUserPrincipal,
        *,
        operation_id: UUID,
    ) -> DeletionOperation:
        try:
            async with principal_transaction(self._database, principal) as session:
                operation = (
                    await session.execute(
                        select(DeletionOperationRow).where(
                            DeletionOperationRow.org_id == principal.requested_org_id,
                            DeletionOperationRow.actor_user_id == principal.user_id,
                            DeletionOperationRow.operation_id == operation_id,
                        )
                    )
                ).scalar_one_or_none()
                if operation is None:
                    raise VersionedApiError(
                        404,
                        "RESOURCE_NOT_FOUND",
                        "The requested deletion target was not found.",
                    )
                return _decode_operation(operation.result)
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "DELETION_RUNTIME_UNAVAILABLE",
                "Deletion services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_deletion_failure(error) from error

    async def preview_projects(
        self,
        principal: InteractiveUserPrincipal,
        command: ProjectDeletionPreviewCommand,
    ) -> ProjectDeletionPreview:
        try:
            async with principal_transaction(self._database, principal) as session:
                ids = sorted(set(command.project_ids))
                for pid in ids:
                    await self._authorize_project_delete(session, principal, pid)
                await activate_app_request_executor(session)
                return ProjectDeletionPreview.model_validate(
                    await project_deletion_impact(session, ids)
                )
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "DELETION_RUNTIME_UNAVAILABLE",
                "Deletion preview is temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_deletion_failure(error) from error

    async def _authorize_project_delete(
        self, session: Any, principal: InteractiveUserPrincipal, project_id: UUID
    ) -> None:
        """Deleting a project is the owner's (R209). Cancelling an import is
        not: a project still creating is deleted by anyone who may create one
        (R245, R292; orchestrator ruling, 12-structure G1)."""
        policy = await self._repository.load_project_policy(
            session, principal, project_id, "project.delete", lock=True
        )
        request = policy.request
        if policy.project is not None and policy.project.status == "creating":
            request = (
                await self._repository.load_organization_policy(
                    session, principal, policy.project.org_id, "project.create", lock=True
                )
            ).request
        require_allowed(await self._authorizer.evaluate_in_transaction(session, request))

    async def list_operations(
        self, principal: InteractiveUserPrincipal
    ) -> list[DeletionOperation]:
        async with principal_transaction(self._database, principal) as session:
            rows = (
                await session.execute(
                    select(DeletionOperationRow)
                    .where(
                        DeletionOperationRow.org_id == principal.requested_org_id,
                        DeletionOperationRow.actor_user_id == principal.user_id,
                        DeletionOperationRow.target_kind == "projects",
                    )
                    .order_by(
                        DeletionOperationRow.updated_at.desc(),
                        DeletionOperationRow.operation_id,
                    )
                    .limit(20)
                )
            ).scalars()
            return [_decode_operation(row.result) for row in rows]

    async def delete_projects(
        self,
        principal: InteractiveUserPrincipal,
        *,
        command: DeleteProjectsCommand | ConfirmProjectDeletionCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> DeletionOperation:
        intent = _validate_intent(idempotency_key)
        try:
            async with principal_transaction(self._database, principal) as session:
                impact_token = (
                    command.impact_token
                    if isinstance(command, ConfirmProjectDeletionCommand)
                    else None
                )
                request_hash = _projects_request_hash(command.project_ids, impact_token)
                # Receipt lookup precedes target policy: a committed target is
                # gone. principal_transaction still checks current org access.
                await FileRepository.advisory_lock(
                    session,
                    f"runtime-project-delete:{principal.user_id}:{operation_id}",
                )
                existing = (
                    await session.execute(
                        select(DeletionOperationRow).where(
                            DeletionOperationRow.org_id == principal.requested_org_id,
                            DeletionOperationRow.actor_user_id == principal.user_id,
                            DeletionOperationRow.operation_id == operation_id,
                        )
                    )
                ).scalar_one_or_none()
                if existing is not None:
                    if (
                        existing.request_hash != request_hash
                        or existing.idempotency_key != intent
                        or existing.target_kind != "projects"
                    ):
                        raise VersionedApiError(
                            409,
                            "IDEMPOTENCY_CONFLICT",
                            "That command key was already used for a different deletion request.",
                        )
                    return _decode_operation(existing.result)
                for project_id in sorted(set(command.project_ids)):
                    await self._authorize_project_delete(session, principal, project_id)
                if impact_token is not None:
                    await activate_app_request_executor(session)
                    current = await project_deletion_impact(
                        session, sorted(set(command.project_ids))
                    )
                    if current["impact_token"] != impact_token:
                        raise VersionedApiError(
                            409,
                            "PROJECT_DELETE_IMPACT_CHANGED",
                            "The selected projects changed. Review a new preview and confirm again.",
                        )
                raw = (
                    await session.execute(
                        _DELETE_PROJECTS,
                        {
                            "operation_id": str(operation_id),
                            "idempotency_key": intent,
                            "request_hash": request_hash,
                            "project_ids": [
                                str(value) for value in command.project_ids
                            ],
                        },
                    )
                ).scalar_one_or_none()
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "DELETION_RUNTIME_UNAVAILABLE",
                "Deletion services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_deletion_failure(error) from error

        operation = _decode_operation(raw)
        expected_ids = sorted(set(command.project_ids))
        if (
            operation.operation_id != operation_id
            or operation.target_kind is not DeletionTargetKind.PROJECTS
            or sorted(operation.project_ids) != expected_ids
        ):
            raise VersionedApiError(
                502,
                "DELETION_RESPONSE_INVALID",
                "The deletion response could not be reconciled.",
            )
        logger.info(
            "Logical project deletion accepted.",
            event="domain.projects_deleted",
            organization_id=str(principal.requested_org_id),
            operation_id=str(operation.operation_id),
            project_count=len(operation.project_ids),
            state=operation.state.value,
            cleanup_status="unverified",
            outcome="accepted",
        )
        return operation

    async def reconcile_project_cleanup(
        self,
        principal: InteractiveUserPrincipal,
        *,
        operation_id: UUID,
    ) -> None:
        if self._storage is None:
            return
        try:
            async with principal_transaction(self._database, principal) as session:
                raw = (
                    await session.execute(_LIST_PROJECT_CLEANUP)
                ).scalar_one_or_none()
            if isinstance(raw, str):
                raw = json.loads(raw)
            work = raw if isinstance(raw, list) else []
            for item in work:
                if not isinstance(item, Mapping):
                    continue
                bucket = str(item.get("bucket_id") or "")
                path = str(item.get("storage_path") or "")
                if not bucket or not path:
                    continue
                paths = (
                    await to_thread(self._storage.list_prefix_objects, bucket, path)
                    if item.get("is_prefix") is True
                    else [path]
                )
                # Storage can be referenced independently of the deleted
                # project. Retain the pending item if any surviving resource
                # owns the object; never acknowledge an unperformed removal.
                async with principal_transaction(self._database, principal) as session:
                    await activate_app_request_executor(session)
                    referenced = await session.scalar(
                        text("""
                      select exists(
                        select 1 from public.file_versions where storage_path=any(cast(:paths as text[]))
                        union all select 1 from public.documents where storage_path=any(cast(:paths as text[]))
                        union all select 1 from public.processing_artifacts where storage_path=any(cast(:paths as text[]))
                        union all select 1 from public.thread_attachments where storage_path=any(cast(:paths as text[]))
                      )
                    """),
                        {"paths": paths},
                    )
                    if referenced:
                        continue
                await to_thread(self._storage.remove_from_bucket, bucket, paths)
                async with principal_transaction(self._database, principal) as session:
                    await session.execute(
                        _ACK_PROJECT_CLEANUP,
                        {
                            "cleanup_kind": str(item.get("cleanup_kind") or ""),
                            "deletion_id": str(item.get("id") or ""),
                        },
                    )
            async with principal_transaction(self._database, principal) as session:
                await session.execute(
                    _REFRESH_PROJECT_OPERATION,
                    {"operation_id": str(operation_id)},
                )
            if work:
                logger.warning(
                    "Project cleanup bookkeeping observed; storage removal is unverified.",
                    event="domain.project_cleanup_observed",
                    organization_id=str(principal.requested_org_id),
                    operation_id=str(operation_id),
                    item_count=len(work),
                    outcome="unverified",
                )
        except Exception as error:
            logger.warning(
                "Project cleanup remains incomplete.",
                event="domain.project_cleanup_observed",
                organization_id=str(principal.requested_org_id),
                operation_id=str(operation_id),
                outcome="incomplete",
                error=error,
            )
