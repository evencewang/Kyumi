from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.project_groups import ProjectGroup, ProjectGroupMembership
from app.repositories.project_groups import ProjectGroupRepository
from app.repositories.project_names import normalized_name
from app.schemas.project_groups import (
    ProjectGroupCreate, ProjectGroupItem, ProjectGroupPage, ProjectGroupPatch,
    ProjectGroupRestore, ProjectGroupRestoreResult, ProjectGroupWrite,
)


def can_manage_group(group: ProjectGroup, user_id: UUID, manages_projects: bool) -> bool:
    if group.visibility == "everyone":
        return manages_projects
    return group.creator_user_id == user_id


class ProjectGroupService:
    def __init__(self, database: RuntimeDatabase, *, repository: ProjectGroupRepository | None = None) -> None:
        self._database = database
        self._repository = repository or ProjectGroupRepository()
        self._authorizer = TransactionPolicyAuthorizer()

    async def _run(self, principal: InteractiveUserPrincipal, operation: Any) -> Any:
        if principal.requested_org_id is None:
            raise VersionedApiError(400, "ORGANIZATION_CONTEXT_REQUIRED", "An active organization is required.")
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise VersionedApiError(503, "PROJECT_GROUPS_UNAVAILABLE", "Project groups are temporarily unavailable.") from error

    async def _organization_access(self, session: AsyncSession, principal: InteractiveUserPrincipal) -> tuple[bool, bool]:
        loaded = await self._repository.projects.load_organization_policy(session, principal, principal.requested_org_id, "projects.manage")
        decision = await self._authorizer.evaluate_in_transaction(session, loaded.request)
        return loaded.membership is not None, decision.allowed

    async def _group_for_write(self, session: AsyncSession, principal: InteractiveUserPrincipal, group_id: UUID, *, include_deleted: bool = False) -> ProjectGroup:
        # A per-group lock serializes metadata, membership, delete and restore.
        await self._repository.projects._lock_scope(session, f"project-group:{group_id}")
        group = await self._repository.get_visible(session, principal, group_id, include_deleted=include_deleted)
        if group is None:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested group was not found or cannot be restored.")
        _, manages_projects = await self._organization_access(session, principal)
        if not can_manage_group(group, principal.user_id, manages_projects):
            raise VersionedApiError(403, "PROJECT_GROUP_MANAGE_DENIED", "You cannot manage this group.")
        await activate_app_request_executor(session)
        await session.refresh(group, with_for_update=True)
        return group

    async def _require_project_read(self, session: AsyncSession, principal: InteractiveUserPrincipal, project_id: UUID) -> None:
        loaded = await self._repository.projects.load_project_policy(session, principal, project_id, "project.read", lock=True)
        require_allowed(await self._authorizer.evaluate_in_transaction(session, loaded.request))
        if loaded.project is None:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "A selected project is no longer available.")

    async def _available_name(self, session: AsyncSession, principal: InteractiveUserPrincipal, name: str, visibility: str, creator_user_id: UUID, *, current: ProjectGroup | None = None, restoring: bool = False) -> None:
        namespace = str(creator_user_id) if visibility == "just_me" else "everyone"
        await self._repository.projects._lock_scope(session, f"project-group-names:{principal.requested_org_id}:{namespace}")
        if current and not restoring and current.visibility == visibility and normalized_name(current.name) == normalized_name(name):
            return
        statement = select(ProjectGroup.id, ProjectGroup.name).where(
            ProjectGroup.org_id == principal.requested_org_id, ProjectGroup.deleted_at.is_(None), ProjectGroup.visibility == visibility,
        )
        if visibility == "just_me":
            statement = statement.where(ProjectGroup.creator_user_id == creator_user_id)
        rows = (await session.execute(statement)).all()
        if any(gid != (current.id if current else None) and normalized_name(existing) == normalized_name(name) for gid, existing in rows):
            raise VersionedApiError(409, "GROUP_NAME_CONFLICT", "That group name is already in use in this visibility. Choose another name.")

    @staticmethod
    def _check_version(group: ProjectGroup, expected: int | None, *, required: bool = False) -> None:
        if required and expected is None:
            raise VersionedApiError(428, "GROUP_VERSION_REQUIRED", "Reload the app before changing this group.")
        if expected is not None and group.version != expected:
            raise VersionedApiError(409, "GROUP_VERSION_CONFLICT", "This group changed. Review the latest group before trying again.")

    @staticmethod
    def _bump(group: ProjectGroup) -> None:
        group.version += 1
        group.updated_at = datetime.now(UTC)

    async def _item(self, session: AsyncSession, principal: InteractiveUserPrincipal, group: ProjectGroup, *, contains_project: bool | None = None) -> ProjectGroupItem:
        _, manages_projects = await self._organization_access(session, principal)
        ids = (await self._repository.visible_memberships(session, principal, [group.id])).get(group.id, [])
        names = await self._repository.creator_names(session, principal, [group.creator_user_id])
        return self._projection(group, principal.user_id, manages_projects, ids, names.get(group.creator_user_id), contains_project)

    @staticmethod
    def _projection(group, user_id, manages_projects, ids, creator_name, contains_project=None):
        return ProjectGroupItem(
            id=group.id, creator_user_id=group.creator_user_id, name=group.name,
            description=group.description, visibility=group.visibility,
            created_at=group.created_at, updated_at=group.updated_at, version=group.version,
            project_count=len(ids), project_ids=ids, creator_display_name=creator_name,
            can_manage=can_manage_group(group, user_id, manages_projects), contains_project=contains_project,
        )

    async def list_groups(self, principal: InteractiveUserPrincipal, *, limit: int = 50, offset: int = 0, project_id: UUID | None = None) -> ProjectGroupPage:
        async def operation(session: AsyncSession) -> ProjectGroupPage:
            is_member, manages_projects = await self._organization_access(session, principal)
            if not is_member:
                return ProjectGroupPage(items=[], total_count=0, offset=offset, can_create=False)
            if project_id is not None:
                await self._require_project_read(session, principal, project_id)
            statement = self._repository.visible_groups_statement(principal)
            total = (await session.execute(select(func.count()).select_from(statement.subquery()))).scalar_one()
            groups = list((await session.execute(statement.order_by(ProjectGroup.name, ProjectGroup.id).offset(offset).limit(limit))).scalars())
            ids = await self._repository.visible_memberships(session, principal, [g.id for g in groups])
            names = await self._repository.creator_names(session, principal, [g.creator_user_id for g in groups])
            return ProjectGroupPage(items=[self._projection(
                g, principal.user_id, manages_projects, ids.get(g.id, []), names.get(g.creator_user_id),
                project_id in ids.get(g.id, []) if project_id is not None else None,
            ) for g in groups], total_count=total, offset=offset, can_create=True)
        return await self._run(principal, operation)

    async def create_group(self, principal: InteractiveUserPrincipal, request: ProjectGroupCreate | ProjectGroupWrite) -> ProjectGroupItem:
        command = ProjectGroupCreate.model_validate(request.model_dump())
        selected = sorted(set(command.project_ids), key=str)
        fingerprint = hashlib.sha256(json.dumps({**command.model_dump(mode="json", exclude={"operation_id", "project_ids"}), "project_ids": [str(pid) for pid in selected]}, sort_keys=True).encode()).hexdigest()
        async def operation(session: AsyncSession) -> ProjectGroupItem:
            is_member, manages_projects = await self._organization_access(session, principal)
            if not is_member:
                raise VersionedApiError(403, "PROJECT_GROUP_CREATE_DENIED", "Organization membership is required to create a group.")
            if command.visibility == "everyone" and not manages_projects:
                raise VersionedApiError(403, "PROJECT_GROUP_CREATE_DENIED", "Project management permission is required to create a shared group.")
            if command.operation_id is not None:
                await self._repository.projects._lock_scope(session, f"group-create:{principal.requested_org_id}:{principal.user_id}:{command.operation_id}")
                previous = (await session.execute(select(ProjectGroup).where(
                    ProjectGroup.org_id == principal.requested_org_id, ProjectGroup.creator_user_id == principal.user_id,
                    ProjectGroup.creation_operation_id == command.operation_id,
                ))).scalar_one_or_none()
                if previous is not None:
                    if previous.creation_request_hash != fingerprint:
                        raise VersionedApiError(409, "GROUP_OPERATION_CONFLICT", "This request identity was already used for different group details.")
                    if previous.deleted_at is not None:
                        raise VersionedApiError(409, "GROUP_ALREADY_DELETED", "This group was created and later deleted. Restore it instead of repeating creation.")
                    return await self._item(session, principal, previous)
            # Validate every requested membership before publishing any new group.
            for pid in selected:
                await self._require_project_read(session, principal, pid)
            await self._available_name(session, principal, command.name, command.visibility, principal.user_id)
            await activate_app_request_executor(session)
            now = datetime.now(UTC)
            group = ProjectGroup(id=uuid4(), org_id=principal.requested_org_id, creator_user_id=principal.user_id,
                name=command.name, description=command.description, visibility=command.visibility, created_at=now, updated_at=now,
                version=1, creation_operation_id=command.operation_id, creation_request_hash=fingerprint if command.operation_id else None)
            session.add(group)
            await session.flush()
            for pid in selected:
                session.add(ProjectGroupMembership(org_id=principal.requested_org_id, group_id=group.id, project_id=pid, added_by=principal.user_id))
            await session.flush()
            return await self._item(session, principal, group)
        return await self._run(principal, operation)

    async def update_group(self, principal: InteractiveUserPrincipal, group_id: UUID, request: ProjectGroupPatch) -> ProjectGroupItem:
        async def operation(session: AsyncSession) -> ProjectGroupItem:
            group = await self._group_for_write(session, principal, group_id)
            self._check_version(group, request.expected_version, required=True)
            changes = request.model_dump(exclude_unset=True, exclude={"expected_version"})
            if changes.get("visibility") == "everyone":
                _, manages_projects = await self._organization_access(session, principal)
                if not manages_projects:
                    raise VersionedApiError(403, "PROJECT_GROUP_MANAGE_DENIED", "Project management permission is required to share a group.")
            await self._available_name(session, principal, changes.get("name", group.name), changes.get("visibility", group.visibility), group.creator_user_id, current=group)
            for field, value in changes.items():
                setattr(group, field, value)
            self._bump(group)
            await session.flush()
            return await self._item(session, principal, group)
        return await self._run(principal, operation)

    async def delete_group(self, principal: InteractiveUserPrincipal, group_id: UUID, *, expected_version: int | None = None) -> None:
        async def operation(session: AsyncSession) -> None:
            group = await self._group_for_write(session, principal, group_id, include_deleted=True)
            if group.deleted_at is not None:
                if expected_version is not None and group.version != expected_version + 1:
                    self._check_version(group, expected_version)
                return
            self._check_version(group, expected_version)
            group.restore_project_ids = list((await session.execute(select(ProjectGroupMembership.project_id).where(
                ProjectGroupMembership.org_id == principal.requested_org_id, ProjectGroupMembership.group_id == group_id,
            ))).scalars())
            await session.execute(delete(ProjectGroupMembership).where(
                ProjectGroupMembership.org_id == principal.requested_org_id, ProjectGroupMembership.group_id == group_id,
            ))
            group.deleted_at = datetime.now(UTC)
            self._bump(group)
            await session.flush()
        await self._run(principal, operation)

    async def restore_group(self, principal: InteractiveUserPrincipal, group_id: UUID, request: ProjectGroupRestore) -> ProjectGroupRestoreResult:
        async def operation(session: AsyncSession) -> ProjectGroupRestoreResult:
            group = await self._group_for_write(session, principal, group_id, include_deleted=True)
            if group.deleted_at is None:
                if request.expected_version is not None and group.version != request.expected_version + 1:
                    self._check_version(group, request.expected_version)
                item = await self._item(session, principal, group)
                return ProjectGroupRestoreResult(group=item, restored_project_ids=item.project_ids, omitted_membership_count=max(0, len(group.restore_project_ids or []) - len(item.project_ids)))
            self._check_version(group, request.expected_version, required=True)
            name = request.name if request.name is not None else group.name
            original = set(group.restore_project_ids or [])
            eligible: list[UUID] = []
            for pid in sorted(original, key=str):
                loaded = await self._repository.projects.load_project_policy(session, principal, pid, "project.read", lock=True)
                decision = await self._authorizer.evaluate_in_transaction(session, loaded.request)
                if loaded.project is not None and decision.allowed:
                    eligible.append(pid)
            await self._available_name(session, principal, name, group.visibility, group.creator_user_id, current=group, restoring=True)
            await session.execute(delete(ProjectGroupMembership).where(
                ProjectGroupMembership.org_id == principal.requested_org_id, ProjectGroupMembership.group_id == group_id,
            ))
            for pid in eligible:
                session.add(ProjectGroupMembership(org_id=principal.requested_org_id, group_id=group_id, project_id=pid, added_by=principal.user_id))
            group.name, group.deleted_at = name, None
            self._bump(group)
            await session.flush()
            item = await self._item(session, principal, group)
            return ProjectGroupRestoreResult(group=item, restored_project_ids=eligible, omitted_membership_count=len(original) - len(eligible))
        return await self._run(principal, operation)

    async def set_membership(self, principal: InteractiveUserPrincipal, group_id: UUID, project_id: UUID, *, included: bool) -> None:
        async def operation(session: AsyncSession) -> None:
            await self._group_for_write(session, principal, group_id)
            await self._require_project_read(session, principal, project_id)
            if included:
                await session.execute(insert(ProjectGroupMembership).values(
                    org_id=principal.requested_org_id, group_id=group_id, project_id=project_id, added_by=principal.user_id,
                ).on_conflict_do_nothing(index_elements=["group_id", "project_id"]))
            else:
                await session.execute(delete(ProjectGroupMembership).where(
                    ProjectGroupMembership.org_id == principal.requested_org_id,
                    ProjectGroupMembership.group_id == group_id, ProjectGroupMembership.project_id == project_id,
                ))
        await self._run(principal, operation)
