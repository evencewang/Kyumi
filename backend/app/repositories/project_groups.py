from __future__ import annotations

from uuid import UUID

from sqlalchemy import Select, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.models.project_groups import ProjectGroup, ProjectGroupMembership
from app.models.tenancy import OrganizationMember, Profile, Project
from app.repositories.organization_project import OrganizationProjectRepository


class ProjectGroupRepository:
    def __init__(self, projects: OrganizationProjectRepository | None = None) -> None:
        self.projects = projects or OrganizationProjectRepository()

    def visible_groups_statement(self, principal: InteractiveUserPrincipal, *, include_deleted: bool = False) -> Select:
        return select(ProjectGroup).where(
            ProjectGroup.org_id == principal.requested_org_id,
            True if include_deleted else ProjectGroup.deleted_at.is_(None),
            exists(select(1).where(
                OrganizationMember.org_id == principal.requested_org_id,
                OrganizationMember.user_id == principal.user_id,
            )),
            or_(ProjectGroup.creator_user_id == principal.user_id, ProjectGroup.visibility == "everyone"),
        )

    async def get_visible(
        self, session: AsyncSession, principal: InteractiveUserPrincipal,
        group_id: UUID, *, lock: bool = False, include_deleted: bool = False,
    ) -> ProjectGroup | None:
        statement = self.visible_groups_statement(principal, include_deleted=include_deleted).where(ProjectGroup.id == group_id)
        if lock:
            statement = statement.with_for_update(of=ProjectGroup)
        return (await session.execute(statement)).scalar_one_or_none()

    def project_counts_statement(self, principal: InteractiveUserPrincipal, group_ids: list[UUID]) -> Select:
        visible_project_ids = self.projects.visible_projects_statement(principal).with_only_columns(Project.id)
        return select(ProjectGroupMembership.group_id, func.count()).where(
            ProjectGroupMembership.org_id == principal.requested_org_id,
            ProjectGroupMembership.group_id.in_(group_ids),
            ProjectGroupMembership.project_id.in_(visible_project_ids),
        ).group_by(ProjectGroupMembership.group_id)

    async def project_counts(self, session: AsyncSession, principal: InteractiveUserPrincipal, group_ids: list[UUID]) -> dict[UUID, int]:
        if not group_ids:
            return {}
        return dict((await session.execute(self.project_counts_statement(principal, group_ids))).all())


    async def visible_memberships(self, session: AsyncSession, principal: InteractiveUserPrincipal, group_ids: list[UUID]) -> dict[UUID, list[UUID]]:
        if not group_ids:
            return {}
        visible_ids = self.projects.visible_projects_statement(principal).with_only_columns(Project.id)
        rows = (await session.execute(select(ProjectGroupMembership.group_id, ProjectGroupMembership.project_id).where(
            ProjectGroupMembership.org_id == principal.requested_org_id,
            ProjectGroupMembership.group_id.in_(group_ids), ProjectGroupMembership.project_id.in_(visible_ids),
        ).order_by(ProjectGroupMembership.project_id))).all()
        result: dict[UUID, list[UUID]] = {}
        for group_id, project_id in rows:
            result.setdefault(group_id, []).append(project_id)
        return result

    async def creator_names(self, session: AsyncSession, principal: InteractiveUserPrincipal, creator_ids: list[UUID]) -> dict[UUID, str]:
        if not creator_ids:
            return {}
        # Do not expose a global profile after the creator leaves this org.
        rows = (await session.execute(select(Profile.id, Profile.full_name).join(
            OrganizationMember, OrganizationMember.user_id == Profile.id,
        ).where(OrganizationMember.org_id == principal.requested_org_id, Profile.id.in_(creator_ids)))).all()
        return {uid: name.strip() for uid, name in rows if name and name.strip()}
