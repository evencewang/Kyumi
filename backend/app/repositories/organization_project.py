from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import Select, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.authorization.engine import (
    AffiliationKind,
    PlanFacts,
    PolicyRequest,
    PrincipalFacts,
    ResourceFacts,
    ResourceKind,
    RoleFacts,
)
from app.authorization.registry import DEFAULT_POLICY_REGISTRY, PolicyRegistry
from app.repositories.project_guests import guest_project_ids_statement, load_guest_project_expiries, load_guest_comment_project_expiries, track_guest_project_authority
from app.models.tenancy import (
    Organization,
    OrganizationMember,
    OrganizationPlanFact,
    Project,
)


@dataclass(frozen=True, slots=True)
class LoadedOrganizationPolicy:
    organization: Organization | None
    membership: OrganizationMember | None
    request: PolicyRequest


@dataclass(frozen=True, slots=True)
class LoadedProjectPolicy:
    project: Project | None
    membership: OrganizationMember | None
    request: PolicyRequest


class OrganizationProjectRepository:
    """Loads tenant-scoped persistence facts without making policy decisions."""

    def __init__(self, registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY) -> None:
        self._registry = registry

    @staticmethod
    def _active_org_id(principal: InteractiveUserPrincipal) -> UUID:
        organization_id = principal.requested_org_id
        if organization_id is None:
            raise ValueError("An active organization is required for access policy.")
        return organization_id

    @staticmethod
    async def active_project_count(session: AsyncSession, organization_id: UUID) -> int:
        """The projects that count against `projects.active`: the limit check's own count, also
        read after a creation to see whether it filled the last slot
        (refine-product-analytics D10)."""
        return int(
            (
                await session.execute(
                    select(func.count(Project.id)).where(
                        Project.org_id == organization_id,
                        # An import becomes an active project by itself.
                        Project.status.in_(("active", "creating")),
                    )
                )
            ).scalar_one()
        )

    @staticmethod
    async def _lock_scope(session: AsyncSession, key: str) -> None:
        await session.execute(
            text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": key},
        )

    async def _plan_facts(
        self,
        session: AsyncSession,
        organization_id: UUID,
        *,
        lock: bool,
        requested_action_key: str,
    ) -> PlanFacts:
        statement = select(OrganizationPlanFact).where(
            OrganizationPlanFact.org_id == organization_id
        )
        if lock:
            await self._lock_scope(session, f"organization-plan:{organization_id}")
        row = (await session.execute(statement)).scalar_one_or_none()
        plan_key = row.plan_key if row is not None else "plan.core"
        plan = self._registry.plan(plan_key)

        exhausted: set[str] = set()
        action = self._registry.action(requested_action_key)
        if action.blocking_limit_key == "projects.active":
            active_projects = await self.active_project_count(session, organization_id)
            limit = next(
                item.value
                for item in plan.limits
                if item.key == "projects.active"
            )
            if limit is not None and active_projects >= limit:
                exhausted.add("projects.active")

        return PlanFacts(
            plan_key=plan_key,
            exhausted_limit_keys=frozenset(exhausted),
        )

    async def load_organization_policy(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
    ) -> LoadedOrganizationPolicy:
        organization_statement = select(Organization).where(
            Organization.id == organization_id,
            Organization.org_id == organization_id,
        )
        membership_statement = select(OrganizationMember).where(
            OrganizationMember.org_id == organization_id,
            OrganizationMember.user_id == principal.user_id,
        )
        if lock:
            await self._lock_scope(session, f"organization-policy:{organization_id}")

        organization = (
            await session.execute(organization_statement)
        ).scalar_one_or_none()
        membership = (
            await session.execute(membership_statement)
        ).scalar_one_or_none()
        active_org_id = self._active_org_id(principal)
        guest_expiries = await load_guest_project_expiries(session, principal) if membership is None else {}
        guest_projects = frozenset(guest_expiries)
        request = PolicyRequest(
            principal=PrincipalFacts(
                account_id=principal.user_id,
                active_organization_id=active_org_id,
                affiliation_kind=(
                    AffiliationKind.MEMBER
                    if membership is not None
                    else AffiliationKind.GUEST if guest_projects else AffiliationKind.NONE
                ),
                guest_project_ids=guest_projects,
                guest_access_expires_at=max(guest_expiries.values(), default=None),
            ),
            resource=ResourceFacts(
                organization_id=organization_id,
                kind=ResourceKind.ORGANIZATION,
                resource_id=organization_id,
                visible=organization is not None,
            ),
            action_key=action_key,
            roles=RoleFacts(
                org_role_key=membership.role_key if membership is not None else None
            ),
            plan=await self._plan_facts(
                session,
                organization_id,
                lock=lock,
                requested_action_key=action_key,
            ),
        )
        return LoadedOrganizationPolicy(organization, membership, request)

    async def load_project_policy(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
        guest_scope: bool | dict = False,
    ) -> LoadedProjectPolicy:
        organization_id = self._active_org_id(principal)
        project_statement = select(Project).where(
            Project.org_id == organization_id,
            Project.id == project_id,
        )
        membership_statement = select(OrganizationMember).where(
            OrganizationMember.org_id == organization_id,
            OrganizationMember.user_id == principal.user_id,
        )
        if lock:
            await self._lock_scope(session, f"project-policy:{project_id}")

        project = (await session.execute(project_statement)).scalar_one_or_none()
        membership = (
            await session.execute(membership_statement)
        ).scalar_one_or_none()

        # Full members retain org-wide rights. Accepted guests see only the
        # projects whose current invitations still authorize them.
        guest_expiries = {}
        guest_comment_expiries = {}
        if membership is None and guest_scope:
            from app.repositories.guest_node_scope import refresh_guest_grants
            scope = await refresh_guest_grants(session, principal)
            if scope is not None:
                target = guest_scope if isinstance(guest_scope, dict) else {}
                project_scope = scope.for_project(project_id)
                expiry = project_scope.expiry(**target)
                if expiry is not None:
                    guest_expiries[project_id] = expiry
                # Lock current link grants before a comment write and retain
                # only matching-node Comment authority after the lock wait.
                current_comments = await load_guest_comment_project_expiries(
                    session, principal, project_id=project_id, lock=lock and action_key == "threads.comment")
                scope = await refresh_guest_grants(session, principal)
                project_scope = scope.for_project(project_id)
                expiry = project_scope.expiry(**target)
                guest_expiries = {project_id: expiry} if expiry is not None else {}
                comment_expiry = project_scope.expiry(comment=True, **target)
                if comment_expiry is not None and project_id in current_comments:
                    guest_comment_expiries[project_id] = min(comment_expiry, current_comments[project_id])
                if expiry is not None:
                    session.info.setdefault("kyumi.guest_node_checks", []).append((project_id, target, action_key))
        guest_projects = frozenset(guest_expiries)
        affiliation = (
            AffiliationKind.MEMBER if membership is not None else
            AffiliationKind.GUEST if guest_projects else AffiliationKind.NONE
        )
        if project_id in guest_projects:
            track_guest_project_authority(session, {project_id}, comment=action_key == "threads.comment")

        request = PolicyRequest(
            principal=PrincipalFacts(
                account_id=principal.user_id,
                active_organization_id=organization_id,
                affiliation_kind=affiliation,
                guest_project_ids=guest_projects,
                guest_access_expires_at=guest_expiries.get(project_id),
                guest_comment_project_ids=frozenset(guest_comment_expiries),
                guest_comment_expires_at=guest_comment_expiries.get(project_id),
            ),
            resource=ResourceFacts(
                organization_id=organization_id,
                kind=ResourceKind.PROJECT,
                project_id=project_id,
                resource_id=project_id,
                visible=project is not None,
            ),
            action_key=action_key,
            roles=RoleFacts(
                org_role_key=membership.role_key if membership is not None else None,
            ),
            plan=await self._plan_facts(
                session,
                organization_id,
                lock=lock,
                requested_action_key=action_key,
            ),
            project_archived=project is not None and project.status == "archived",
        )
        return LoadedProjectPolicy(project, membership, request)

    def visible_projects_statement(
        self,
        principal: InteractiveUserPrincipal,
    ) -> Select[tuple[Project]]:
        """Members see the org; guests see only active accepted projects."""

        organization_id = self._active_org_id(principal)
        is_org_member = (
            select(OrganizationMember.id)
            .where(
                OrganizationMember.org_id == organization_id,
                OrganizationMember.user_id == principal.user_id,
            )
            .exists()
        )
        return select(Project).where(
            Project.org_id == organization_id,
            or_(is_org_member, Project.id.in_(guest_project_ids_statement(principal.user_id, organization_id))),
        )
