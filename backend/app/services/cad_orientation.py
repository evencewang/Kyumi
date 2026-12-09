"""Backend owner of the shared Up and Front of one file revision (OpenSpec change view-cube-axes,
design 1; KYU-302; Jimmy 20 Oct "Anyone, any revision", "3A" live with a notice).

Every method resolves the file version in the active organization (a missing version, a deleted
file or another organization's version is 404) and validates `files.read` through the standard file
policy loader BEFORE any read or write; a change also needs `files.write` (403 otherwise), on any
revision. The read answers `canEdit` from the same `files.write` check. A save is last-write-wins:
the default (+Z up, -Y front) deletes the row, another value replaces it with the caller as
`set_by`; a save of the value already stored changes nothing and tells nobody. Every change appends
`cad_orientation.changed.v1` on the project stream in the same transaction (the domain event
dispatcher fans it out), so everyone viewing the revision turns with it; a file without a project
(a Quick Review item) tells nobody. Names come from `profiles.full_name`; empty or missing reads
"Someone".
"""
from __future__ import annotations

from uuid import UUID, uuid4

from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.cad_orientation import CadOrientationRepository, StoredOrientation
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.services.guest_content_scope import scope_file_version_policy
from app.schemas.cad_orientation import (
    DEFAULT_FRONT,
    DEFAULT_UP,
    SOMEONE,
    CadOrientationSetBy,
    CadOrientationV1,
    SaveCadOrientation,
)

# The event payload is at most 2 KiB (its catalogue row); a profile name never needs more.
_MAX_EVENT_NAME = 200


def display_name(full_name: str | None) -> str:
    """The profile name, or "Someone" when it is empty or missing (C 4.5)."""
    name = (full_name or "").strip()
    return name or SOMEONE


class RepositoryCadOrientationService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        orientations: CadOrientationRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._files = files or FileRepository(self._organization_projects)
        self._orientations = orientations or CadOrientationRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(403, "ORG_CONTEXT_NOT_AVAILABLE", "That organization is not available to this account.")
        return principal.requested_org_id

    async def _target(self, session, principal: InteractiveUserPrincipal, organization_id: UUID,
                      file_version_id: UUID):
        """The version and its live file in the active organization, readable by the caller; 404
        otherwise (as the viewer preferences' `_version_target`)."""
        target = await self._files.file_version_target(session, organization_id, file_version_id)
        if target is None:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The file version was not found.")
        policy = await self._files.load_file_policy(session, principal, target.file.id, "files.read")
        policy = scope_file_version_policy(session, policy, file_version_id)
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        return target

    async def _may_write(self, session, principal: InteractiveUserPrincipal, file_id: UUID) -> bool:
        policy = await self._files.load_file_policy(session, principal, file_id, "files.write")
        return (await self._authorizer.evaluate_in_transaction(session, policy.request)).allowed

    async def get(self, principal: InteractiveUserPrincipal, file_version_id: UUID) -> CadOrientationV1:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                target = await self._target(session, principal, organization_id, file_version_id)
                can_edit = await self._may_write(session, principal, target.file.id)
                stored = await self._orientations.read(session, organization_id, file_version_id)
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "The orientation could not be loaded right now.") from error
        return self._view(stored, can_edit=can_edit)

    async def put(self, principal: InteractiveUserPrincipal, file_version_id: UUID, *,
                  command: SaveCadOrientation) -> CadOrientationV1:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                target = await self._target(session, principal, organization_id, file_version_id)
                policy = await self._files.load_file_policy(session, principal, target.file.id, "files.write")
                require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
                await activate_app_request_executor(session)
                current = await self._orientations.lock(session, organization_id, file_version_id)
                wanted = None if command.is_default else (command.up, command.front)
                if current != wanted:
                    if wanted is None:
                        await self._orientations.delete(session, organization_id, file_version_id)
                    else:
                        await self._orientations.save(session, organization_id, file_version_id, up=command.up,
                                                      front=command.front, set_by=principal.user_id)
                    project_id = getattr(target.file, "project_id", None)
                    # A file with no project (a Quick Review item) tells nobody.
                    if project_id is not None:
                        name = display_name(await self._orientations.profile_name(session, principal.user_id))
                        await self._orientations.append_changed(
                            session, organization_id=organization_id, project_id=project_id,
                            file_version_id=file_version_id, up=command.up, front=command.front,
                            actor_user_id=principal.user_id, actor_name=name[:_MAX_EVENT_NAME], operation_id=uuid4(),
                        )
                stored = await self._orientations.read(session, organization_id, file_version_id)
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "The orientation could not be saved right now.") from error
        return self._view(stored, can_edit=True)

    @staticmethod
    def _view(stored: StoredOrientation | None, *, can_edit: bool) -> CadOrientationV1:
        if stored is None:
            return CadOrientationV1(up=DEFAULT_UP, front=DEFAULT_FRONT, setBy=None, setAt=None, canEdit=can_edit)
        return CadOrientationV1(
            up=stored.up, front=stored.front,  # type: ignore[arg-type]
            setBy=CadOrientationSetBy(id=stored.set_by, name=display_name(stored.set_by_name)),
            setAt=stored.set_at, canEdit=can_edit,
        )
