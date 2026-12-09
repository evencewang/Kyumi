"""Backend owner of the per-person CAD viewer settings (cad-lab-port-v2 card 3.10; D9, R4-5A).

On the pattern of `mnt_child_count_preferences`: two bound SQL statements against one dedicated
table, no ORM model. Both methods validate the org context and the current `org.read` authority
through the standard organization policy loader BEFORE any read or write; the row is always the
caller's own (org, user) pair. The absent row reads `{}` and inserts nothing (the lab viewer
applies its defaults); the patch is an idempotent upsert that merges the fields sent over the
saved object (a null in `lineColour` removes the key, 3.10b), then appends
`cad_viewer_settings.changed.v1` in the same transaction.
"""

from __future__ import annotations

import json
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
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.cad_viewer_preferences import CadViewerPreferences, CadViewerSettingsPatch
from app.services.cad_viewer_settings_events import append_cad_viewer_settings_changed

_SELECT_CURRENT = text(
    """
    select settings, updated_at
    from public.cad_viewer_preferences
    where org_id = :org_id and user_id = :user_id
    """
)

_PATCH_CURRENT = text(
    """
    insert into public.cad_viewer_preferences (org_id, user_id, settings)
    values (:org_id, :user_id, cast(:settings as jsonb))
    on conflict (org_id, user_id)
    do update set settings = (public.cad_viewer_preferences.settings || excluded.settings) - cast(:clear as text[]),
                  updated_at = now()
    returning settings, updated_at
    """
)


class RepositoryCadViewerPreferencesService:
    """The caller's own CAD viewer settings, per organization."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ApiError(404, ErrorCode.PERMISSION_DENIED, "Viewer settings are unavailable.")
        return principal.requested_org_id

    async def _authorize_org_read(self, session, principal: InteractiveUserPrincipal, organization_id: UUID) -> None:
        policy = await self._organization_projects.load_organization_policy(
            session, principal, organization_id, "org.read"
        )
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))

    async def get_current(self, principal: InteractiveUserPrincipal) -> CadViewerPreferences:
        """The caller's settings; the absent row answers `{}` without inserting."""
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_org_read(session, principal, organization_id)
                row = (await session.execute(
                    _SELECT_CURRENT, {"org_id": str(organization_id), "user_id": str(principal.user_id)},
                )).one_or_none()
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "Viewer settings could not be loaded right now.") from error
        if row is None:
            return CadViewerPreferences()
        return CadViewerPreferences(settings=_settings(row[0]), updated_at=row[1])

    async def patch_current(
        self, principal: InteractiveUserPrincipal, *, command: CadViewerSettingsPatch,
    ) -> CadViewerPreferences:
        """Save the fields sent over the saved ones and tell the person's other tabs."""
        organization_id = self._active_org(principal)
        fields, clear = command.split_sent()  # 3.10b: a null in a clearable field removes the key
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_org_read(session, principal, organization_id)
                await activate_app_request_executor(session)
                row = (await session.execute(
                    _PATCH_CURRENT,
                    {"org_id": str(organization_id), "user_id": str(principal.user_id),
                     "settings": json.dumps(fields, sort_keys=True, separators=(",", ":")), "clear": clear},
                )).one()
                await append_cad_viewer_settings_changed(
                    session, org_id=organization_id, user_id=principal.user_id, scope="person",
                    file_version_id=None, operation_id=uuid4(),
                )
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "Viewer settings could not be saved right now.") from error
        return CadViewerPreferences(settings=_settings(row[0]), updated_at=row[1])


def _settings(value: object) -> dict:
    if isinstance(value, str):
        value = json.loads(value)
    return dict(value) if isinstance(value, dict) else {}
