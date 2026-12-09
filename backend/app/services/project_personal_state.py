from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.project_personal_state import PersonalStateRow, ProjectPersonalStateRepository
from app.schemas.project_personal_state import (
    InitializeProjectPersonalState, PatchProjectViewPreferences,
    ProjectPersonalState, ProjectViewPreferences, RecentProject,
)
from app.services.guest_catalog import current_guest_scope, project_projection as guest_project_projection


class ProjectPersonalStateService:
    def __init__(self, database: RuntimeDatabase) -> None:
        self._database = database
        self._repository = ProjectPersonalStateRepository()
        self._projects = OrganizationProjectRepository()
        self._authorizer = TransactionPolicyAuthorizer()

    async def _visible_recent(self, session, principal, project_id: UUID) -> tuple[RecentProject, int] | None:
        scope = current_guest_scope(session)
        policy_options = {"guest_scope": True} if scope is not None else {}
        loaded = await self._projects.load_project_policy(session, principal, project_id, "project.read", **policy_options)
        decision = await self._authorizer.evaluate_in_transaction(session, loaded.request)
        if not decision.allowed or loaded.project is None or loaded.project.status != "active":
            return None
        epoch = await self._repository.recent_epoch(session, principal, str(project_id))
        if epoch is None:
            return None
        name = loaded.project.name
        if scope is not None:
            projection = await guest_project_projection(session, loaded.project, scope.for_project(project_id))
            name = projection.name
        return RecentProject(id=project_id, name=name), epoch

    async def _project(self, session, principal, state: PersonalStateRow) -> ProjectPersonalState:
        recents, kept = [], []
        for entry in state.recents:
            visible = await self._visible_recent(session, principal, UUID(entry["project_id"]))
            if visible is not None and visible[1] == entry["epoch"]:
                recents.append(visible[0])
                kept.append(entry)
        state.recents = kept
        return ProjectPersonalState(
            preferences_initialized=state.preferences_initialized,
            recents_initialized=state.recents_initialized,
            preferences=ProjectViewPreferences.model_validate(state.preferences),
            field_versions=state.field_versions,
            recents=recents,
        )

    async def _run(self, principal: InteractiveUserPrincipal, operation: Any = None) -> ProjectPersonalState:
        if principal.requested_org_id is None:
            raise VersionedApiError(400, "ORGANIZATION_CONTEXT_REQUIRED", "An active organization is required.")
        try:
            async with principal_transaction(self._database, principal) as session:
                # Tenant resolution has already proved current affiliation.
                # Personal writes target only this principal; RLS also enforces it.
                await activate_app_request_executor(session)
                state = await self._repository.lock(session, principal)
                if operation is not None:
                    await operation(session, state)
                response = await self._project(session, principal, state)
                await self._repository.save(session, principal, state)
                return response
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise VersionedApiError(503, "PROJECT_PERSONAL_STATE_UNAVAILABLE", "Your project settings could not be saved or loaded.") from error

    async def get(self, principal: InteractiveUserPrincipal) -> ProjectPersonalState:
        return await self._run(principal)

    async def initialize(self, principal: InteractiveUserPrincipal, request: InitializeProjectPersonalState) -> ProjectPersonalState:
        async def operation(session, state):
            if request.preferences is not None and not state.preferences_initialized:
                state.preferences = request.preferences.model_dump()
                state.preferences_initialized = True
            if request.recent_project_ids is not None and not state.recents_initialized:
                state.recents = []
                for project_id in dict.fromkeys(request.recent_project_ids):
                    visible = await self._visible_recent(session, principal, project_id)
                    # A previously archived project cannot be brought back by
                    # old local history, even if it has since been restored.
                    if visible is not None and visible[1] == 0:
                        state.recents.append({"project_id": str(project_id), "epoch": visible[1]})
                state.recents_initialized = True
        return await self._run(principal, operation)

    async def patch_preferences(self, principal: InteractiveUserPrincipal, request: PatchProjectViewPreferences) -> ProjectPersonalState:
        async def operation(session, state):
            if any(state.field_versions.get(path, 0) != version for path, version in request.expected_versions.items()):
                raise VersionedApiError(409, "PROJECT_PREFERENCES_CONFLICT", "These settings changed elsewhere. Reload the saved settings and try again.")
            preferences = ProjectViewPreferences.model_validate(state.preferences).model_dump()
            for path, value in request.changes.items():
                section, field = path.split(".")
                preferences[section][field] = value
                state.field_versions[path] = state.field_versions.get(path, 0) + 1
            state.preferences = preferences
            state.preferences_initialized = True
        return await self._run(principal, operation)

    async def remember(self, principal: InteractiveUserPrincipal, project_id: UUID) -> ProjectPersonalState:
        async def operation(session, state):
            # Remove obsolete entries before applying the cap so an archived
            # item cannot displace a still-valid older visit.
            await self._project(session, principal, state)
            visible = await self._visible_recent(session, principal, project_id)
            if visible is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested project was not found.")
            state.recents = [{"project_id": str(project_id), "epoch": visible[1]}, *[
                item for item in state.recents if item["project_id"] != str(project_id)
            ]][:3]
            state.recents_initialized = True
        return await self._run(principal, operation)

    async def remove(self, principal: InteractiveUserPrincipal, project_id: UUID | None = None) -> ProjectPersonalState:
        async def operation(session, state):
            state.recents = [] if project_id is None else [
                item for item in state.recents if item["project_id"] != str(project_id)
            ]
            state.recents_initialized = True
        return await self._run(principal, operation)
