"""Backend owner of the per-user MNT children-shown-per-parent default (#72).

Two bound SQL statements against one dedicated scalar table — no ORM model,
no repository layer for one value. Both methods validate the org context and
the current `org.read` authority through the standard organization policy
loader BEFORE any read/default/write; the row is always the caller's own
(org, user) pair. The absent row reads the default 5 and inserts nothing;
the write is a normal idempotent upsert (no operation receipt framework).
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.mnt_child_count_preferences import (
    MntChildCountPreference,
    SaveMntChildCountPreferenceCommand,
)


DEFAULT_CHILDREN_PER_PARENT = 5

_SELECT_CURRENT = text(
    """
    select children_per_parent
    from public.mnt_child_count_preferences
    where org_id = :org_id and user_id = :user_id
    """
)

_UPSERT_CURRENT = text(
    """
    insert into public.mnt_child_count_preferences
      (org_id, user_id, children_per_parent)
    values (:org_id, :user_id, :children_per_parent)
    on conflict (org_id, user_id)
    do update set children_per_parent = excluded.children_per_parent
    returning children_per_parent
    """
)


class RepositoryMntChildCountPreferencesService:
    """The caller's own MNT child-count default, per organization."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ApiError(
                404,
                ErrorCode.PERMISSION_DENIED,
                "Child-count preferences are unavailable.",
            )
        return principal.requested_org_id

    async def _authorize_org_read(
        self,
        session,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
    ) -> None:
        policy = await self._organization_projects.load_organization_policy(
            session, principal, organization_id, "org.read"
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )

    async def get_current(
        self,
        principal: InteractiveUserPrincipal,
    ) -> MntChildCountPreference:
        """The caller's default; the absent row answers 5 without inserting."""
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_org_read(session, principal, organization_id)
                value = (
                    await session.execute(
                        _SELECT_CURRENT,
                        {"org_id": str(organization_id), "user_id": str(principal.user_id)},
                    )
                ).scalar_one_or_none()
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "Child-count preferences could not be loaded right now.",
            ) from error
        return MntChildCountPreference(
            children_per_parent=(
                value if value is not None else DEFAULT_CHILDREN_PER_PARENT
            )
        )

    async def put_current(
        self,
        principal: InteractiveUserPrincipal,
        *,
        command: SaveMntChildCountPreferenceCommand,
    ) -> MntChildCountPreference:
        """A normal idempotent upsert of the caller's own default."""
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_org_read(session, principal, organization_id)
                await activate_app_request_executor(session)
                value = (
                    await session.execute(
                        _UPSERT_CURRENT,
                        {
                            "org_id": str(organization_id),
                            "user_id": str(principal.user_id),
                            "children_per_parent": command.children_per_parent,
                        },
                    )
                ).scalar_one()
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "Child-count preferences could not be saved right now.",
            ) from error
        return MntChildCountPreference(children_per_parent=value)
