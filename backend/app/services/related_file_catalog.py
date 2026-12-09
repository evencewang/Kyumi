"""Related supplemental association commands (#64): attach and soft-remove.

One command service, following the existing command-catalog conventions: a
`principal_transaction`, replay through the shared command receipts (so a
retry after a dropped response answers with the original outcome), exact
Part/Check-in/FileVersion resolution against the *selected* organization, and
the canonical `related_file_associated` / `related_file_removed` actions
appended through the existing SQL audit helper from this owning module (the
Activity slice owns the metadata/read mapping, not the writes).

Authorization is the acting principal's Part-files capability against the
actual selected project — never the native-membership guard, which answers
"is this file in the native fileset" rather than "may this principal attach
supplemental material". The native fileset is never touched: association
inserts one row in `related_file_associations` and removal is a
compare-and-set soft delete; the underlying project file is never deleted or
altered.
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import and_, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.files import (
    Checkin,
    FileVersion,
    Node,
    Part,
    ProjectFile,
    RelatedFileAssociation,
)
from app.repositories.command_receipts import (
    IdempotencyConflict,
    command_replay,
    store_receipt,
)
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.activity import append_related_file_associated
from app.repositories.files import FileRepository, blocked_file_extension
from app.repositories.part_membership import (
    PartMembershipRepositoryError,
    open_revision_one,
)
from app.schemas.parts import (
    AssociateRelatedFileCommand,
    RelatedFileCommand,
    RelatedFileMutationProjection,
    RemoveRelatedFileCommand,
)


_INTENT_KEY = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")

_ASSOCIATE_COMMAND_KIND = "part.related.associate"
_REMOVE_COMMAND_KIND = "part.related.remove"

# The classification domain is exactly the six canonical semantic values: a
# naming of supplemental reference material, not processing formats.
#
# The type domain is every type (R336): a related file may be a spreadsheet, a
# simulation deck, an archive, anything. What it may not be is a file that
# runs, or one a browser would run from the store, or one with no extension to
# say what it is; `blocked_file_extension` is that gate, and it stands in front
# of the upload as well. A file kept as `other` is served as an attachment and
# never processed.

_APPEND_RELATED_AUDIT = text(
    """
    select public.append_project_audit_event(
      p_project_id => cast(:project_id as uuid),
      p_source_table => 'related_file_associations',
      p_source_row_id => cast(:association_id as uuid),
      p_source_event_type => cast(:event_type as text),
      p_event_at => cast(:event_at as timestamptz),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_initiated_by_user_id => cast(:actor_user_id as uuid),
      p_correlation_id => cast(:file_version_id as uuid),
      p_request_id => cast(:operation_id as text),
      p_metadata => cast(:metadata as jsonb)
    )
    """
)


def _validate_intent(idempotency_key: str) -> str:
    candidate = idempotency_key.strip()
    if not _INTENT_KEY.fullmatch(candidate):
        raise VersionedApiError(
            400,
            "INVALID_IDEMPOTENCY_KEY",
            "Idempotency-Key must be 1-128 letters, numbers, dots, colons, underscores, or dashes.",
        )
    return candidate


def _request_hash(payload: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _associate_request_payload(
    part_id: UUID,
    checkin_id: UUID,
    command: AssociateRelatedFileCommand,
) -> dict[str, Any]:
    """The canonical associate request the receipt fingerprint is taken over."""
    return {
        "part_id": str(part_id),
        "checkin_id": str(checkin_id),
        "file_version_id": str(command.file_version_id),
        "classification": command.classification,
    }


def _remove_request_payload(
    part_id: UUID,
    checkin_id: UUID,
    command: RemoveRelatedFileCommand,
) -> dict[str, Any]:
    """The canonical remove request the receipt fingerprint is taken over.

    The association row is part of the identity, not just the file: the same
    actor/key/Part/Check-in/file naming a different association row is a
    different request, answered with an idempotency conflict rather than a
    replay of the first outcome.
    """
    return {
        "part_id": str(part_id),
        "checkin_id": str(checkin_id),
        "file_version_id": str(command.file_version_id),
        "association_id": str(command.association_id),
    }


class _RelatedScopeError(RuntimeError):
    def __init__(self, code: str, message: str, status_code: int) -> None:
        super().__init__(code)
        self.code = code
        self.message = message
        self.status_code = status_code


async def _exact_checkin_scope(
    session: AsyncSession,
    organization_id: UUID,
    *,
    part_id: UUID,
    checkin_id: UUID,
) -> tuple[Part, Checkin]:
    """Resolve the exact selected Part and its Check-in in the tenant.

    One query: Part → Node → Check-in. A Check-in of a different Part, a
    different tenant, or a deleted/component Part does not resolve, so a
    caller cannot probe scope by naming ids that are not theirs.
    """
    row = (
        await session.execute(
            select(Part, Checkin)
            .join(
                Node,
                and_(Node.org_id == Part.org_id, Node.part_id == Part.id),
            )
            .join(
                Checkin,
                and_(Checkin.org_id == Node.org_id, Checkin.node_id == Node.id),
            )
            .where(
                Part.org_id == organization_id,
                Part.id == part_id,
                Part.component_ref.is_(None),
                Checkin.id == checkin_id,
            )
        )
    ).one_or_none()
    if row is None:
        raise _RelatedScopeError(
            "RESOURCE_NOT_FOUND", "The requested part was not found.", 404
        )
    part, checkin = row
    return part, checkin


async def _require_open_revision_one(
    session: AsyncSession, organization_id: UUID, *, part: Part, checkin: Checkin
) -> None:
    """A released revision's related rows are read only (R28, R74): only the
    node's open first revision takes them, on the Check-in it promotes (R223).
    The part's row is taken first, as a draft's start takes it."""

    locked = (
        await session.execute(
            select(Part)
            .where(Part.org_id == organization_id, Part.id == part.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    try:
        release = await open_revision_one(
            session, organization_id=organization_id, part=locked
        )
    except PartMembershipRepositoryError as error:
        raise _RelatedScopeError(
            "revision_read_only", "Only the node's open first revision takes file changes.", 409
        ) from error
    if release.promoted_checkin_id != checkin.id:
        raise _RelatedScopeError(
            "revision_read_only", "Only the node's open first revision takes file changes.", 409
        )


async def _exact_file_version(
    session: AsyncSession,
    organization_id: UUID,
    *,
    project_id: UUID,
    file_version_id: UUID,
) -> tuple[ProjectFile, FileVersion]:
    """Resolve the File Version in the tenant and the selected project.

    Cross-tenant and cross-project names resolve to nothing: the association
    command is rejected with no row persisted (the tenant-wall scenario).
    """
    row = (
        await session.execute(
            select(ProjectFile, FileVersion)
            .join(
                FileVersion,
                and_(
                    FileVersion.org_id == ProjectFile.org_id,
                    FileVersion.file_id == ProjectFile.id,
                ),
            )
            .where(
                ProjectFile.org_id == organization_id,
                FileVersion.org_id == organization_id,
                FileVersion.id == file_version_id,
            )
        )
    ).one_or_none()
    if row is None or row[0].project_id != project_id:
        raise _RelatedScopeError(
            "RESOURCE_NOT_FOUND", "The file version was not found.", 404
        )
    file, version = row
    if file.deleted_at is not None:
        raise _RelatedScopeError(
            "RELATED_FILE_UNAVAILABLE",
            "This project file is deleted and cannot be associated.",
            409,
        )
    # Any type is related material (R336); what runs is not, whatever the
    # upload let through.
    if blocked_file_extension(file.name):
        raise _RelatedScopeError(
            "validation_error",
            "That file type can't be added.",
            422,
        )
    return file, version


class RepositoryRelatedFileService:
    """Command catalog for the Related supplemental association."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._files = files or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(
                403,
                "ORG_CONTEXT_NOT_AVAILABLE",
                "That organization is not available to this account.",
            )
        return principal.requested_org_id

    async def _require_part_files_authority(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        lock: bool = False,
    ) -> None:
        """The Part-files edit capability, against the selected project.

        Deliberately not a native-membership guard: that answers "is this file
        in the fileset", not "may this principal attach supplemental material".
        """
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, "part.edit_members", lock=lock
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )

    async def mutate_related_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        checkin_id: UUID,
        command: RelatedFileCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> RelatedFileMutationProjection:
        if isinstance(command, AssociateRelatedFileCommand):
            return await self._run_command(
                principal,
                part_id=part_id,
                checkin_id=checkin_id,
                command_kind=_ASSOCIATE_COMMAND_KIND,
                request_payload=_associate_request_payload(
                    part_id, checkin_id, command
                ),
                operation_id=operation_id,
                idempotency_key=_validate_intent(idempotency_key),
                execute=self._associate,
                command=command,
            )
        if isinstance(command, RemoveRelatedFileCommand):
            return await self._run_command(
                principal,
                part_id=part_id,
                checkin_id=checkin_id,
                command_kind=_REMOVE_COMMAND_KIND,
                request_payload=_remove_request_payload(
                    part_id, checkin_id, command
                ),
                operation_id=operation_id,
                idempotency_key=_validate_intent(idempotency_key),
                execute=self._remove,
                command=command,
            )
        raise VersionedApiError(
            400, "RELATED_FILE_COMMAND_INVALID", "Unsupported Related command."
        )

    async def _run_command(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        checkin_id: UUID,
        command_kind: str,
        request_payload: dict[str, Any],
        operation_id: UUID,
        idempotency_key: str,
        execute: Any,
        command: Any,
    ) -> RelatedFileMutationProjection:
        request_hash = _request_hash(request_payload)
        try:
            async with principal_transaction(self._database, principal) as session:
                # Authorization precedes every receipt lookup. A stored
                # answer is not a capability grant, and neither is a
                # conflict about one: a revoked actor with an identical OR
                # mismatched payload must receive the ordinary 403/404 and
                # must not learn — through a replay or a 409 — that a
                # receipt exists for this key.
                organization_id = self._active_org(principal)
                part, checkin = await _exact_checkin_scope(
                    session,
                    organization_id,
                    part_id=part_id,
                    checkin_id=checkin_id,
                )
                await self._require_part_files_authority(
                    session, principal, project_id=part.project_id
                )
                try:
                    replay = await command_replay(
                        session,
                        actor_user_id=principal.user_id,
                        command_kind=command_kind,
                        idempotency_key=idempotency_key,
                        request_hash=request_hash,
                    )
                except IdempotencyConflict as error:
                    raise VersionedApiError(
                        409,
                        "idempotency_conflict",
                        "The operation identifier was already used for another request.",
                    ) from error
                if replay is not None:
                    # Authorized replay: the exact selected scope resolved and
                    # the current `part.edit_members` authority was proven
                    # above, so the original outcome is returned as-is.
                    return RelatedFileMutationProjection.model_validate(replay)
                await activate_app_request_executor(session)
                await self._require_part_files_authority(
                    session, principal, project_id=part.project_id, lock=True
                )
                await _require_open_revision_one(
                    session, organization_id, part=part, checkin=checkin
                )
                await session.execute(
                    text("select set_config('request.operation_id', :value, true)"),
                    {"value": str(operation_id)},
                )
                result = await execute(
                    session,
                    principal,
                    organization_id=organization_id,
                    part=part,
                    checkin=checkin,
                    operation_id=operation_id,
                    command=command,
                )
                await store_receipt(
                    session,
                    actor_user_id=principal.user_id,
                    command_kind=command_kind,
                    idempotency_key=idempotency_key,
                    organization_id=organization_id,
                    operation_id=operation_id,
                    request_hash=request_hash,
                    project_id=part.project_id,
                    result=result.model_dump(mode="json"),
                )
                await session.flush()
                return result
        except VersionedApiError:
            raise
        except _RelatedScopeError as error:
            raise VersionedApiError(
                error.status_code, error.code, error.message
            ) from error
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "VERSION_UNAVAILABLE",
                "Version services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
            if sqlstate in {"40001", "40P01", "55P03", "57014"}:
                raise VersionedApiError(
                    409,
                    "VERSION_STALE",
                    "Version history changed while this request was processed. Refresh and retry.",
                ) from error
            raise VersionedApiError(
                500,
                "VERSION_INTERNAL_ERROR",
                "The version request could not be completed.",
            ) from error

    async def _associate(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        part: Part,
        checkin: Checkin,
        operation_id: UUID,
        command: AssociateRelatedFileCommand,
    ) -> RelatedFileMutationProjection:
        file, version = await _exact_file_version(
            session,
            organization_id,
            project_id=part.project_id,
            file_version_id=command.file_version_id,
        )
        associated_at = datetime.now(UTC)
        association = RelatedFileAssociation(
            org_id=organization_id,
            checkin_id=checkin.id,
            file_version_id=version.id,
            classification=command.classification,
            associated_by=principal.user_id,
            associated_at=associated_at,
            associated_operation_id=operation_id,
        )
        session.add(association)
        try:
            await session.flush()
        except IntegrityError as error:
            # The one-active partial unique index is the association's own
            # compare-and-set: a second active association for the same exact
            # Check-in/File Version is a truthful 409, not a label conflict.
            if "related_file_associations_one_active" in str(error):
                raise _RelatedScopeError(
                    "RELATED_FILE_ALREADY_ASSOCIATED",
                    "This file is already in the Related group for this check-in.",
                    409,
                ) from error
            raise
        await append_related_file_associated(
            session,
            project_id=part.project_id,
            part_id=part.id,
            checkin_id=checkin.id,
            association_id=association.id,
            file_id=file.id,
            file_version_id=version.id,
            file_name=file.name,
            file_type=file.file_type,
            classification=command.classification,
            actor_user_id=principal.user_id,
            operation_id=operation_id,
            event_at=associated_at,
        )
        return RelatedFileMutationProjection(
            part_id=part.id,
            checkin_id=checkin.id,
            association_id=association.id,
            file_version_id=version.id,
            classification=command.classification,
            kind="associate",
            associated_by=principal.user_id,
            associated_at=associated_at,
        )

    async def _remove(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        part: Part,
        checkin: Checkin,
        operation_id: UUID,
        command: RemoveRelatedFileCommand,
    ) -> RelatedFileMutationProjection:
        removed_at = datetime.now(UTC)
        # Compare-and-set soft removal on the exact association row the
        # command named: organization, exact Check-in, the association id,
        # the file version the command expects that row to hold, and still
        # active. A stale command targeting a removed association matches
        # nothing here — it can never remove the row a later
        # re-association created — and only the removal provenance lands.
        row = (
            await session.execute(
                update(RelatedFileAssociation)
                .where(
                    RelatedFileAssociation.org_id == organization_id,
                    RelatedFileAssociation.checkin_id == checkin.id,
                    RelatedFileAssociation.id == command.association_id,
                    RelatedFileAssociation.file_version_id
                    == command.file_version_id,
                    RelatedFileAssociation.removed_at.is_(None),
                )
                .values(
                    removed_at=removed_at,
                    removed_by=principal.user_id,
                    removed_operation_id=operation_id,
                )
                .returning(
                    RelatedFileAssociation.id,
                    RelatedFileAssociation.classification,
                    RelatedFileAssociation.associated_by,
                    RelatedFileAssociation.associated_at,
                )
            )
        ).one_or_none()
        if row is None:
            raise _RelatedScopeError(
                "RELATED_FILE_NOT_ASSOCIATED",
                "This file is not in the Related group for this check-in.",
                409,
            )
        # Immutable file identity for the removal audit: the association row
        # is about to become historical, so the event must carry the exact
        # file/version it named rather than trusting a later lookup through
        # whatever association is active.
        file_id = (
            await session.execute(
                select(ProjectFile.id)
                .join(
                    FileVersion,
                    and_(
                        FileVersion.org_id == ProjectFile.org_id,
                        FileVersion.file_id == ProjectFile.id,
                    ),
                )
                .where(
                    ProjectFile.org_id == organization_id,
                    FileVersion.id == command.file_version_id,
                )
            )
        ).scalar_one_or_none()
        removal_metadata: dict[str, object] = {
            "part_id": str(part.id),
            "checkin_id": str(checkin.id),
            "association_id": str(row.id),
            "file_version_id": str(command.file_version_id),
            "classification": row.classification,
        }
        if file_id is not None:
            removal_metadata["file_id"] = str(file_id)
        await session.execute(
            _APPEND_RELATED_AUDIT,
            {
                "project_id": part.project_id,
                "association_id": row.id,
                "event_type": "related_file_removed",
                "event_at": removed_at,
                "actor_user_id": principal.user_id,
                "file_version_id": command.file_version_id,
                # Same text-typed audit parameter as the associate path:
                # asyncpg expects a str, never the UUID object.
                "operation_id": str(operation_id),
                "metadata": json.dumps(
                    removal_metadata,
                    sort_keys=True,
                    separators=(",", ":"),
                ),
            },
        )
        return RelatedFileMutationProjection(
            part_id=part.id,
            checkin_id=checkin.id,
            association_id=row.id,
            file_version_id=command.file_version_id,
            classification=row.classification,
            kind="remove",
            associated_by=row.associated_by,
            associated_at=row.associated_at,
            removed_at=removed_at,
            removed_by=principal.user_id,
        )
