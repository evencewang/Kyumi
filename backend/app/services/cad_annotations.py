"""Backend owner of the shared CAD annotations on one file version (cad-lab-port-v2 card 7.3;
D8, 28.3A, 29.3A, R3-10A, PK6 A).

Bound SQL against one dedicated table, no ORM model. Every method resolves the file version and
validates the file action through the standard file policy loader BEFORE any read or write:
`files.read` to list, `files.write` to save or remove (29.3A). A save is create-or-replace under
the caller's id; every write takes a fresh `version`; a write that names `expectedVersion` is
refused with 409 `cad_annotation_conflict` when the item's version differs (the undo path, 39 M5A),
a save without it is the last save and wins (R3-10A). Every write appends
`cad_annotations.changed.v1` on the project stream in the same transaction, so the other person's
viewer refreshes the item with its notice.
"""
from __future__ import annotations

import json
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.cad_annotations import (
    AnnotationAddedBy,
    CadAnnotationRemove,
    CadAnnotationSave,
    CadAnnotationsV1,
    CadAnnotationView,
)
from app.services.processing_runtime import _RESOLVE_SOURCE
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy

_COLUMNS = """
    a.id, a.version, a.kind, a.record, a.added_by, p.full_name, a.created_at, a.updated_at
"""
_LIST = text(f"""
    select {_COLUMNS}
    from public.cad_annotations as a
    left join public.profiles as p on p.id = a.added_by
    where a.org_id = :org_id and a.file_version_id = :file_version_id
    order by a.created_at, a.id
""")
_CURRENT = text("""
    select version from public.cad_annotations
    where org_id = :org_id and file_version_id = :file_version_id and id = :id
    for update
""")
_SAVE = text("""
    insert into public.cad_annotations (org_id, file_version_id, id, kind, part_id, topology_digest, entity, standard,
                                        semantic, record, added_by)
    values (:org_id, :file_version_id, :id, :kind, :part_id, :topology_digest, cast(:entity as jsonb), :standard,
            null, cast(:record as jsonb), :added_by)
    on conflict (org_id, file_version_id, id)
    do update set kind = excluded.kind,
                  part_id = excluded.part_id,
                  topology_digest = excluded.topology_digest,
                  entity = excluded.entity,
                  standard = excluded.standard,
                  record = excluded.record,
                  version = gen_random_uuid(),
                  updated_at = now()
    returning (select 1)
""")
_READ_ONE = text(f"""
    select {_COLUMNS}
    from public.cad_annotations as a
    left join public.profiles as p on p.id = a.added_by
    where a.org_id = :org_id and a.file_version_id = :file_version_id and a.id = :id
""")
_DELETE = text("""
    delete from public.cad_annotations
    where org_id = :org_id and file_version_id = :file_version_id and id = :id
    returning kind
""")
_APPEND_EVENT = text("""
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'cad_annotations.changed.v1',
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_subject_user_id => null,
      p_aggregate_type => 'cad_annotation',
      p_aggregate_id => cast(:annotation_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => cast(:payload as jsonb),
      p_tenant_org_id => cast(:org_id as uuid)
    )
""")


def _conflict(current: UUID | None) -> VersionedApiError:
    return VersionedApiError(409, "cad_annotation_conflict", "Someone else changed this annotation. Refresh before saving.",
                             {"currentVersion": str(current) if current else None})


class RepositoryCadAnnotationsService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._files = files or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ApiError(404, ErrorCode.PERMISSION_DENIED, "Annotations are unavailable.")
        return principal.requested_org_id

    async def _authorize(self, session, principal: InteractiveUserPrincipal, organization_id: UUID,
                         file_version_id: UUID, action: str) -> UUID | None:
        """The version's file, with `action` allowed for the caller in the active organization;
        404 otherwise. Returns the file's project id (for the event)."""
        require_guest_file_version(session, file_version_id)
        row = (await session.execute(_RESOLVE_SOURCE, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
        if row is None or UUID(str(row["org_id"])) != organization_id:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
        policy = await self._files.load_file_policy(session, principal, UUID(str(row["file_id"])), action)
        policy = scope_file_version_policy(session, policy, file_version_id)
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        return UUID(str(row["project_id"])) if row.get("project_id") else None

    async def list(self, principal: InteractiveUserPrincipal, file_version_id: UUID) -> CadAnnotationsV1:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(session, principal, organization_id, file_version_id, "files.read")
                rows = (await session.execute(_LIST, self._key(organization_id, file_version_id))).all()
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "Annotations could not be loaded right now.") from error
        return CadAnnotationsV1(fileVersionId=file_version_id, items=[self._view(file_version_id, row) for row in rows])

    async def save(self, principal: InteractiveUserPrincipal, file_version_id: UUID, annotation_id: UUID, *,
                   command: CadAnnotationSave) -> CadAnnotationView:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                project_id = await self._authorize(session, principal, organization_id, file_version_id, "files.write")
                await activate_app_request_executor(session)
                key = {**self._key(organization_id, file_version_id), "id": str(annotation_id)}
                current = (await session.execute(_CURRENT, key)).scalar_one_or_none()
                if command.expectedVersion is not None and (current is None or UUID(str(current)) != command.expectedVersion):
                    raise _conflict(UUID(str(current)) if current else None)
                await session.execute(_SAVE, {
                    **key, "kind": command.kind, "part_id": command.part_id, "topology_digest": command.topology_digest,
                    "entity": json.dumps(command.entity) if command.entity is not None else None,
                    "standard": command.standard,
                    "record": json.dumps(command.record, separators=(",", ":"), allow_nan=False),
                    "added_by": str(principal.user_id),
                })
                row = (await session.execute(_READ_ONE, key)).one()
                await self._changed(session, organization_id, project_id, file_version_id, annotation_id,
                                    command.kind, principal.user_id)
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "The annotation could not be saved right now.") from error
        return self._view(file_version_id, row)

    async def remove(self, principal: InteractiveUserPrincipal, file_version_id: UUID, annotation_id: UUID, *,
                     command: CadAnnotationRemove) -> None:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                project_id = await self._authorize(session, principal, organization_id, file_version_id, "files.write")
                await activate_app_request_executor(session)
                key = {**self._key(organization_id, file_version_id), "id": str(annotation_id)}
                current = (await session.execute(_CURRENT, key)).scalar_one_or_none()
                if current is None:
                    raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The annotation was not found.")
                if UUID(str(current)) != command.expectedVersion:
                    raise _conflict(UUID(str(current)))
                kind = (await session.execute(_DELETE, key)).scalar_one()
                await self._changed(session, organization_id, project_id, file_version_id, annotation_id, str(kind),
                                    principal.user_id)
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "The annotation could not be removed right now.") from error

    @staticmethod
    async def _changed(session, organization_id: UUID, project_id: UUID | None, file_version_id: UUID,
                       annotation_id: UUID, kind: str, actor: UUID) -> None:
        """`cad_annotations.changed.v1` for everyone on the project (R3-10A: the other person's
        viewer refreshes the item). A file with no project (a Quick Review item) tells nobody."""
        if project_id is None:
            return
        operation_id = uuid4()
        await session.execute(_APPEND_EVENT, {
            "dedupe_key": f"cad-annotation:{annotation_id}:{operation_id}",
            "project_id": str(project_id), "annotation_id": str(annotation_id), "actor_user_id": str(actor),
            "operation_id": str(operation_id), "org_id": str(organization_id),
            "payload": json.dumps({"file_version_id": str(file_version_id), "annotation_id": str(annotation_id),
                                   "kind": kind, "actor_user_id": str(actor)}),
        })

    @staticmethod
    def _key(organization_id: UUID, file_version_id: UUID) -> dict[str, str]:
        return {"org_id": str(organization_id), "file_version_id": str(file_version_id)}

    @staticmethod
    def _view(file_version_id: UUID, row: Any) -> CadAnnotationView:
        record = row[3]
        if isinstance(record, str):
            record = json.loads(record)
        return CadAnnotationView(
            id=UUID(str(row[0])), fileVersionId=file_version_id, version=UUID(str(row[1])), kind=str(row[2]),
            record=dict(record), addedBy=AnnotationAddedBy(userId=UUID(str(row[4])) if row[4] else None, name=row[5]),
            createdAt=row[6] if isinstance(row[6], datetime) else datetime.fromisoformat(str(row[6])),
            updatedAt=row[7] if isinstance(row[7], datetime) else datetime.fromisoformat(str(row[7])),
        )
