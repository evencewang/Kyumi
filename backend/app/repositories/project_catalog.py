"""Set-wise reads for the additive project/part catalog.

Rows, totals, and search all come from the same authorized SQL scope:
project visibility reuses `visible_projects_statement`, and Part visibility
is the canonical leaf rule (current members non-empty, every member within
the caller's readable files) expressed in one statement — never a Python
load-all-filter page. Per-page capability facts are loaded batched and
evaluated with the pure policy engine, so no row triggers its own policy
query. Ordinary SQL predicates plus service-side policy only: no stored
policy functions, no RLS feature logic.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Select,
    and_,
    asc,
    case,
    desc,
    exists,
    func,
    literal,
    or_,
    select, cast, text, union_all, any_,
)
from sqlalchemy.types import ARRAY, Text
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement

from app.auth import InteractiveUserPrincipal
from app.authorization.engine import (
    AffiliationKind,
    PlanFacts,
    PolicyDecision,
    PolicyRequest,
    PrincipalFacts,
    ResourceFacts,
    ResourceKind,
    RoleFacts,
)
from app.authorization.engine import PolicyEvaluator
from app.authorization.registry import (
    DEFAULT_POLICY_REGISTRY,
    PolicyRegistry,
)
from app.models.activity import ProjectAuditEventRow
from app.models.collaboration import Thread
from app.models.files import (
    AssemblyUsage,
    Node,
    Part,
    PartMember,
    ProjectFile,
    ProjectProductRoot,
)
from app.models.reviews import ReviewSession
from app.models.project_groups import ProjectGroup, ProjectGroupMembership
from app.models.tenancy import OrganizationMember, Project
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.project_guests import guest_project_ids_statement, load_guest_project_expiries, load_guest_comment_project_expiries, track_guest_project_authority
from app.repositories.project_groups import ProjectGroupRepository

ACTIVE_THREAD_STATUSES = ("open", "in_progress")
ACTIVE_REVIEW_STATUSES = ("open", "in_review")
# Every live list, count and search takes a project still importing with the
# active ones: only archived projects leave them (R292).
LIVE_PROJECT_STATUSES = ("active", "creating")


_READ_CATALOG_PROCESSING_STATES = text(
    """
    with current_file as (
      select file.project_id, file.id as file_id, file.current_version_id
      from public.files file
      where file.org_id = cast(:org_id as uuid)
        and file.project_id = any(cast(:project_ids as uuid[]))
        and file.deleted_at is null
        and file.current_version_id is not null
    ), file_state as (
      select current_file.project_id, current_file.file_id,
        case
          when latest.status in ('queued', 'processing') then 'processing'
          when latest.status = 'failed' and not exists (
            select 1 from public.processing_artifacts artifact
            where artifact.file_version_id = current_file.current_version_id
          ) then 'failed'
        end as state
      from current_file
      left join lateral (
        select job.status
        from public.processing_jobs job
        where job.file_version_id = current_file.current_version_id
        order by job.created_at desc
        limit 1
      ) latest on true
    )
    select file_state.project_id, member.part_id, file_state.state
    from file_state
    left join public.part_members member
      on member.org_id = cast(:org_id as uuid) and member.file_id = file_state.file_id
    where file_state.state is not null
    """
)


@dataclass(frozen=True, slots=True)
class CatalogPolicyFacts:
    """Batched authorization facts for one catalog request."""

    org_membership: OrganizationMember | None
    plan: PlanFacts = field(default_factory=PlanFacts)
    archived_project_ids: frozenset[UUID] = frozenset()
    guest_project_ids: frozenset[UUID] = frozenset()
    guest_project_expiries: dict[UUID, datetime] = field(default_factory=dict)
    guest_comment_project_expiries: dict[UUID, datetime] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class ProjectCapability:
    allowed: bool
    effective_role_key: str | None
    capability_keys: tuple[str, ...]


class ProjectCatalogRepository:
    """Loads catalog facts set-wise; the policy engine stays the decision owner."""

    def __init__(
        self,
        registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY,
        evaluator: PolicyEvaluator | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
    ) -> None:
        self._registry = registry
        self._evaluator = evaluator or PolicyEvaluator(registry)
        self._organization_projects = organization_projects or OrganizationProjectRepository(
            registry
        )
        # Registry-derived `files.read` authority, resolved once, no hardcoded
        # role names: the org roles whose project actions include
        # `files.read` read every project of the org (R17, R88).
        self._read_org_roles = tuple(
            role.key
            for role in registry.roles.values()
            if "files.read" in role.project_action_keys
        )

    @staticmethod
    def _active_org_id(principal: InteractiveUserPrincipal) -> UUID:
        organization_id = principal.requested_org_id
        if organization_id is None:
            raise ValueError("An active organization is required for access policy.")
        return organization_id

    # ------------------------------------------------------------------ facts

    async def load_policy_facts(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_ids: list[UUID],
    ) -> CatalogPolicyFacts:
        """Set-wise membership queries plus one plan read — never per project."""

        organization_id = self._active_org_id(principal)
        membership = (
            await session.execute(
                select(OrganizationMember).where(
                    OrganizationMember.org_id == organization_id,
                    OrganizationMember.user_id == principal.user_id,
                )
            )
        ).scalar_one_or_none()
        plan = await self._organization_projects._plan_facts(
            session, organization_id, lock=False, requested_action_key="project.read"
        )
        archived_project_ids = frozenset(
            (await session.execute(select(Project.id).where(
                Project.org_id == organization_id,
                Project.id.in_(project_ids), Project.status == "archived",
            ))).scalars()
        ) if project_ids else frozenset()
        guest_expiries = await load_guest_project_expiries(session, principal) if membership is None else {}
        if membership is None:
            # Rows were selected before these facts were loaded. Retain every
            # returned scope, including one that expired during intervening I/O,
            # so page contents and counts cannot escape the transaction's check.
            track_guest_project_authority(session, project_ids)
        facts = CatalogPolicyFacts(
            org_membership=membership,
            plan=plan,
            archived_project_ids=archived_project_ids,
            guest_project_ids=frozenset(guest_expiries),
            guest_project_expiries=guest_expiries,
            guest_comment_project_expiries=await load_guest_comment_project_expiries(session, principal) if membership is None else {},
        )
        # Catalog reads authorize their SQL scope and use the pure evaluator,
        # bypassing TransactionPolicyAuthorizer. Preserve an actual allowed
        # project scope for the UOW's session audit, including guest access.
        if any(self.project_capability(facts, principal, project_id, "project.read").allowed for project_id in project_ids):
            session.info["kyumi.authorized_org_access"] = True
        return facts

    def project_capability(
        self,
        facts: CatalogPolicyFacts,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
    ) -> ProjectCapability:
        """Pure evaluation of batched facts — the engine decides, no SQL."""

        organization_id = self._active_org_id(principal)
        affiliation = (
            AffiliationKind.MEMBER
            if facts.org_membership is not None
            else AffiliationKind.GUEST if facts.guest_project_ids else AffiliationKind.NONE
        )
        decision: PolicyDecision = self._evaluator.evaluate(
            PolicyRequest(
                principal=PrincipalFacts(
                    account_id=principal.user_id,
                    active_organization_id=organization_id,
                    affiliation_kind=affiliation,
                    guest_project_ids=facts.guest_project_ids,
                    guest_access_expires_at=facts.guest_project_expiries.get(project_id),
                    guest_comment_project_ids=frozenset(facts.guest_comment_project_expiries),
                    guest_comment_expires_at=facts.guest_comment_project_expiries.get(project_id),
                ),
                resource=ResourceFacts(
                    organization_id=organization_id,
                    kind=ResourceKind.PROJECT,
                    project_id=project_id,
                    resource_id=project_id,
                    visible=True,
                ),
                action_key=action_key,
                roles=RoleFacts(
                    org_role_key=(
                        facts.org_membership.role_key
                        if facts.org_membership is not None
                        else None
                    ),
                ),
                plan=facts.plan,
                project_archived=project_id in facts.archived_project_ids,
            )
        )
        return ProjectCapability(
            allowed=decision.allowed,
            effective_role_key=decision.effective_role_key,
            capability_keys=decision.capability_keys,
        )

    # ------------------------------------------------------- project catalog

    def _project_filters(
        self,
        principal: InteractiveUserPrincipal,
        *,
        q: str | None,
        status: str | None,
        group_id: UUID | None = None,
        ungrouped: bool = False,
        group_ids: list[UUID] | None = None,
        updated_since: datetime | None = None,
        project_ids: list[UUID] | None = None,
    ) -> list[ColumnElement[bool]]:
        filters: list[ColumnElement[bool]] = []
        if q:
            pattern = f"%{q.strip().lower()}%"
            filters.append(
                or_(
                    func.lower(func.coalesce(Project.name, "")).like(pattern),
                    func.lower(func.coalesce(Project.description, "")).like(pattern),
                    func.lower(func.coalesce(Project.project_number, "")).like(pattern),
                )
            )
        if status == "active":
            # The live list shows a project still importing as "Importing"
            # (R292); only archived projects leave it.
            filters.append(Project.status.in_(LIVE_PROJECT_STATUSES))
        elif status is not None:
            filters.append(Project.status == status)
        if group_id is not None or ungrouped:
            membership = select(1).where(
                ProjectGroupMembership.org_id == Project.org_id,
                ProjectGroupMembership.project_id == Project.id,
            )
            if group_id is not None:
                membership = membership.where(ProjectGroupMembership.group_id == group_id)
            else:
                visible_groups = ProjectGroupRepository().visible_groups_statement(principal).with_only_columns(ProjectGroup.id)
                membership = membership.where(ProjectGroupMembership.group_id.in_(visible_groups))
            predicate = exists(membership)
            filters.append(~predicate if ungrouped else predicate)
        if project_ids is not None:
            filters.append(Project.id.in_(project_ids))
        if group_ids:
            visible_groups = ProjectGroupRepository().visible_groups_statement(principal).with_only_columns(ProjectGroup.id)
            filters.append(exists(select(1).where(ProjectGroupMembership.org_id == Project.org_id,
                ProjectGroupMembership.project_id == Project.id, ProjectGroupMembership.group_id.in_(group_ids),
                ProjectGroupMembership.group_id.in_(visible_groups))))
        if updated_since is not None:
            filters.append(Project.content_updated_at >= updated_since)
        return filters

    def _last_activity_expression(self) -> ColumnElement[datetime]:
        """Greatest of project, thread, audit, and review timestamps."""

        thread_activity = (
            select(func.max(Thread.updated_at))
            .where(
                Thread.org_id == Project.org_id,
                Thread.project_id == Project.id,
                Thread.status.in_(ACTIVE_THREAD_STATUSES),
            )
            .correlate(Project)
            .scalar_subquery()
        )
        audit_activity = (
            select(func.max(ProjectAuditEventRow.event_at))
            .where(ProjectAuditEventRow.project_id == Project.id)
            .correlate(Project)
            .scalar_subquery()
        )
        review_activity = (
            select(func.max(ReviewSession.updated_at))
            .where(
                ReviewSession.org_id == Project.org_id,
                ReviewSession.project_id == Project.id,
            )
            .correlate(Project)
            .scalar_subquery()
        )
        return func.greatest(
            Project.updated_at,
            func.coalesce(thread_activity, Project.updated_at),
            func.coalesce(audit_activity, Project.updated_at),
            func.coalesce(review_activity, Project.updated_at),
        )

    def _assembly_revision_expression(self) -> ColumnElement[int]:
        """Current revision number of the project's explicit product root.

        The explicit `project_product_roots` association is the sole root
        authority — an unrelated parentless (unplaced) Assembly can never
        replace it. Projects without the row sort with a truthful null.
        """

        root = aliased(Part)
        release = aliased(Node)
        return (
            select(release.revision_number)
            .select_from(ProjectProductRoot)
            .join(
                root,
                and_(
                    root.org_id == ProjectProductRoot.org_id,
                    root.id == ProjectProductRoot.root_part_id,
                ),
            )
            .outerjoin(release, release.id == root.current_release_id)
            .where(
                ProjectProductRoot.org_id == Project.org_id,
                ProjectProductRoot.project_id == Project.id,
            )
            .correlate(Project)
            .scalar_subquery()
        )

    def project_page_statement(
        self,
        principal: InteractiveUserPrincipal,
        *,
        q: str | None,
        status: str | None,
        sort: str,
        direction: str,
        group_id: UUID | None = None,
        ungrouped: bool = False,
        group_ids: list[UUID] | None = None,
        updated_since: datetime | None = None,
        project_ids: list[UUID] | None = None,
    ) -> Select[tuple[Project]]:
        statement = self._organization_projects.visible_projects_statement(
            principal
        ).where(*self._project_filters(principal, q=q, status=status, group_id=group_id, ungrouped=ungrouped, group_ids=group_ids, updated_since=updated_since, project_ids=project_ids))
        ascending = direction == "asc"
        if sort == "status":
            order = asc(Project.status) if ascending else desc(Project.status)
        elif sort in ("updated", "created"):
            expression = Project.content_updated_at if sort == "updated" else Project.created_at
            order = asc(expression) if ascending else desc(expression)
        elif sort == "last_activity":
            expression = self._last_activity_expression()
            order = asc(expression) if ascending else desc(expression)
        elif sort == "assembly_revision":
            expression = self._assembly_revision_expression()
            order = asc(expression) if ascending else desc(expression)
        else:
            order = asc(Project.name) if ascending else desc(Project.name)
        return statement.order_by(order.nulls_last(), Project.id)

    async def project_count(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        q: str | None,
        status: str | None,
        group_id: UUID | None = None,
        ungrouped: bool = False,
        group_ids: list[UUID] | None = None,
        updated_since: datetime | None = None,
        project_ids: list[UUID] | None = None,
    ) -> int:
        statement = self._organization_projects.visible_projects_statement(
            principal
        ).where(*self._project_filters(principal, q=q, status=status, group_id=group_id, ungrouped=ungrouped, group_ids=group_ids, updated_since=updated_since, project_ids=project_ids))
        return int(
            (
                await session.execute(
                    select(func.count()).select_from(statement.subquery())
                )
            ).scalar_one()
        )

    # ---------------------------------------------------------- part catalog

    def reads_every_file_in_org(
        self,
        principal: InteractiveUserPrincipal,
    ) -> ColumnElement[bool]:
        """The Rebuild's one role, in SQL: an org member whose org role
        grants `files.read` reads every file of every project of the org
        (R17, R88; contract section 3), and nobody else reads any.

        The one place that says so. `_file_readable_clause` is this for every
        file and project, and `visibility_is_constant` takes its premise from
        it; `tests/test_project_catalog_one_role.py` fails if the file clause
        stops being exactly this, so the two cannot drift apart.
        """

        organization_id = self._active_org_id(principal)
        return exists(
            select(1).where(
                OrganizationMember.org_id == organization_id,
                OrganizationMember.user_id == principal.user_id,
                OrganizationMember.role_key.in_(self._read_org_roles),
            )
        )

    def _file_readable_clause(
        self,
        principal: InteractiveUserPrincipal,
        file_column: ColumnElement[UUID],
        project_column: ColumnElement[UUID],
    ) -> ColumnElement[bool]:
        """Whole-project SQL catalogs are member-only.

        Guest catalogs use the freshly resolved subtree projection in
        services.guest_catalog, including exact authorized file versions.
        Other callers must not regain project-wide access from a link.
        """
        return self.reads_every_file_in_org(principal)

    def _part_scope(
        self,
        principal: InteractiveUserPrincipal,
    ) -> Select[tuple[Part]]:
        """The one cross-project Part visibility rule, in one statement.

        The canonical leaf test: every member file readable by the caller —
        project visibility and `files.read` eligibility both expressed in SQL
        over the same predicate the count uses. A Part born with no file
        conceals nothing and shows (R69, R163).
        """

        organization_id = self._active_org_id(principal)
        visible_ids = (
            self._organization_projects.visible_projects_statement(principal)
            .subquery()
            .c.id
        )
        hidden_member = aliased(PartMember)
        no_hidden_member = ~exists(
            select(1).where(
                hidden_member.org_id == organization_id,
                hidden_member.part_id == Part.id,
                ~self._file_readable_clause(
                    principal,
                    hidden_member.file_id,
                    Part.project_id,
                ),
            )
        )
        return select(Part).where(
            Part.org_id == organization_id,
            self.reads_every_file_in_org(principal),
            Part.kind == "part",
            Part.component_ref.is_(None),
            Part.deleted_at.is_(None),
            Part.project_id.in_(select(visible_ids)),
            no_hidden_member,
        )

    def visibility_is_constant(self, principal: InteractiveUserPrincipal) -> ColumnElement[bool]:
        """Whether the definition rule's answer is known without its tree.
        The premise is the file clause's own: the caller reads every file of
        the org (`reads_every_file_in_org`, which `_file_readable_clause` is
        for every file), so no leaf hides and every Assembly passes its file
        test; and the org holds no live component reference, the one case
        where the rule's two leaf tests differ. Then every live Part and
        Assembly of a visible project shows, and `definition_scope` never
        reads its recursive closure (limits-report.md section 3). Otherwise
        the rule decides."""

        org = self._active_org_id(principal)
        component_refs = aliased(Part)
        return and_(
            self.reads_every_file_in_org(principal),
            ~exists(select(1).where(
                component_refs.org_id == org,
                component_refs.component_ref.is_not(None),
                component_refs.deleted_at.is_(None),
            )),
        )

    def definition_scope(self, principal: InteractiveUserPrincipal, *, include_root: bool = False):
        """SQL fold of normalized_visible_definition_ids, using the same leaf scope.

        UNION (not UNION ALL) bounds reusable paths and malformed cycles. Count
        unique definitions, never placements. Empty assemblies remain legitimate.
        """
        org = self._active_org_id(principal)
        visible_projects = self._organization_projects.visible_projects_statement(principal).with_only_columns(Project.id)
        leaves = self._part_scope(principal).with_only_columns(Part.id).subquery('catalog_visible_leaves')
        descendants = select(
            AssemblyUsage.parent_assembly_part_id.label('ancestor_id'),
            AssemblyUsage.child_part_id.label('descendant_id'),
        ).where(
            AssemblyUsage.org_id == org, AssemblyUsage.retired_at.is_(None),
            AssemblyUsage.project_id.in_(visible_projects),
        ).cte('catalog_descendants', recursive=True)
        descendants = descendants.union(select(
            descendants.c.ancestor_id, AssemblyUsage.child_part_id,
        ).join(AssemblyUsage, AssemblyUsage.parent_assembly_part_id == descendants.c.descendant_id).where(
            AssemblyUsage.org_id == org, AssemblyUsage.retired_at.is_(None),
        ))
        child = aliased(Part)
        has_leaf = exists(select(1).select_from(descendants).join(child, child.id == descendants.c.descendant_id).where(
            descendants.c.ancestor_id == Part.id, child.kind == 'part', child.deleted_at.is_(None), child.org_id == org,
        ))
        visible_leaf = exists(select(1).select_from(descendants).where(
            descendants.c.ancestor_id == Part.id, descendants.c.descendant_id.in_(select(leaves.c.id)),
        ))
        files_read = or_(
            self._file_readable_clause(principal, literal(None), Part.project_id),
            exists(select(1).where(ProjectFile.project_id == Part.project_id, ProjectFile.org_id == org,
                self._file_readable_clause(principal, ProjectFile.id, ProjectFile.project_id))),
        )
        root = exists(select(1).where(ProjectProductRoot.org_id == org, ProjectProductRoot.root_part_id == Part.id))
        statement = select(Part).where(
            Part.org_id == org, Part.deleted_at.is_(None), Part.component_ref.is_(None),
            self.reads_every_file_in_org(principal),
            Part.project_id.in_(visible_projects),
            or_(
                # Its answer when nothing can hide; the recursive closure
                # above is read only when this arm is false.
                and_(self.visibility_is_constant(principal), Part.kind.in_(('part', 'assembly'))),
                Part.id.in_(select(leaves.c.id)),
                and_(Part.kind == 'assembly', files_read, or_(root, ~has_leaf, visible_leaf)),
            ),
        )
        return statement if include_root else statement.where(~root)

    async def catalog_facets(self, session: AsyncSession, principal: InteractiveUserPrincipal):
        from app.schemas.project_catalog import ProjectCatalogFacets, CatalogGroupFacet, CatalogKindFacets, CatalogProjectFacet
        org = self._active_org_id(principal)
        active = self._organization_projects.visible_projects_statement(principal).where(Project.status.in_(LIVE_PROJECT_STATUSES)).with_only_columns(Project.id)
        group_ids = ProjectGroupRepository().visible_groups_statement(principal).with_only_columns(ProjectGroup.id)
        groups = (await session.execute(select(ProjectGroupMembership.group_id, func.count(func.distinct(ProjectGroupMembership.project_id)))
            .where(ProjectGroupMembership.org_id == org, ProjectGroupMembership.group_id.in_(group_ids), ProjectGroupMembership.project_id.in_(active))
            .group_by(ProjectGroupMembership.group_id).order_by(ProjectGroupMembership.group_id))).all()
        definitions = self.definition_scope(principal).where(Part.project_id.in_(active)).with_only_columns(Part.id, Part.kind).subquery()
        kinds = dict((await session.execute(select(definitions.c.kind, func.count()).group_by(definitions.c.kind))).all())
        project_labels = (await session.execute(select(Project.id, Project.name).where(Project.id.in_(active)).order_by(func.lower(Project.name), Project.id))).all()
        part_totals = dict((await session.execute(select(Part.project_id, func.count()).where(Part.id.in_(select(definitions.c.id))).group_by(Part.project_id))).all())
        facts = await self.load_policy_facts(session, principal, [id_ for id_, _ in project_labels])
        can_create_part = any({"part.create", "part.place"}.issubset(set(self.project_capability(facts, principal, id_, "project.read").capability_keys)) for id_, _ in project_labels)
        return ProjectCatalogFacets(
            can_create_part=can_create_part,
            projects=[CatalogProjectFacet(id=id_, name=name, count=part_totals.get(id_, 0)) for id_, name in project_labels],
            groups=[CatalogGroupFacet(id=id_, count=count) for id_, count in groups],
            kinds=CatalogKindFacets(part=kinds.get('part', 0), subassembly=kinds.get('assembly', 0)),
        )

    async def visible_definition_counts(self, session: AsyncSession, principal: InteractiveUserPrincipal, project_ids: list[UUID]):
        if not project_ids:
            return {}
        definitions = self.definition_scope(principal).where(Part.project_id.in_(project_ids)).with_only_columns(Part.project_id).subquery()
        return dict((await session.execute(select(definitions.c.project_id, func.count()).group_by(definitions.c.project_id))).all())

    def _placed_expression(self) -> ColumnElement[bool]:
        return exists(
            select(AssemblyUsage.id).where(
                AssemblyUsage.org_id == Part.org_id,
                AssemblyUsage.project_id == Part.project_id,
                AssemblyUsage.child_part_id == Part.id,
                AssemblyUsage.retired_at.is_(None),
            )
        )

    def _part_filters(
        self,
        *,
        principal: InteractiveUserPrincipal,
        q: str | None,
        status: str | None,
        project_lens: UUID | None,
        kinds: list[str] | None = None,
        updated_since: datetime | None = None,
        project_status: str | None = None,
        project_ids: list[UUID] | None = None,
        group_id: UUID | None = None,
    ) -> list[ColumnElement[bool]]:
        placed = self._placed_expression()
        filters: list[ColumnElement[bool]] = []
        if q:
            pattern = f"%{q.strip().lower()}%"
            filters.append(func.lower(Part.name).like(pattern))
        if status == "placed":
            filters.append(placed)
        elif status == "unplaced":
            filters.append(~placed)
        # An empty search honors the lens; a search escapes the lens but
        # never the authorization scope, and escaping rows are flagged.
        if project_lens is not None and not q:
            filters.append(Part.project_id == project_lens)
        if project_ids is not None:
            filters.append(Part.project_id.in_(project_ids))
        if group_id is not None:
            filters.append(Part.project_id.in_(select(ProjectGroupMembership.project_id).where(ProjectGroupMembership.group_id == group_id, ProjectGroupMembership.group_id.in_(ProjectGroupRepository().visible_groups_statement(principal).with_only_columns(ProjectGroup.id)))))
        if kinds:
            filters.append(Part.kind.in_(kinds))
        if updated_since is not None:
            filters.append(Part.content_updated_at >= updated_since)
        if project_status is not None:
            statuses = LIVE_PROJECT_STATUSES if project_status == "active" else (project_status,)
            filters.append(Part.project_id.in_(select(Project.id).where(Project.status.in_(statuses))))
        return filters

    def part_page_statement(
        self,
        principal: InteractiveUserPrincipal,
        *,
        q: str | None,
        status: str | None,
        sort: str,
        direction: str,
        project_lens: UUID | None,
        kinds: list[str] | None = None,
        updated_since: datetime | None = None,
        project_status: str | None = None,
        project_ids: list[UUID] | None = None,
        group_id: UUID | None = None,
    ) -> Select[tuple[Part, str | None, int | None, str]]:
        """Parts with project name, revision number, and placed status."""

        release = aliased(Node)
        placed = self._placed_expression()
        statement = (
            (self.definition_scope(principal) if kinds else self._part_scope(principal))
            .outerjoin(release, release.id == Part.current_release_id)
            .join(
                Project,
                and_(Project.org_id == Part.org_id, Project.id == Part.project_id),
            )
            .where(*self._part_filters(principal=principal, q=q, status=status, project_lens=project_lens, kinds=kinds, updated_since=updated_since, project_status=project_status, project_ids=project_ids, group_id=group_id))
            .add_columns(
                Project.name.label("project_name"),
                release.revision_number.label("part_revision_number"),
                case((placed, "placed"), else_="unplaced").label("status"),
            )
        )
        ascending = direction == "asc"
        if sort == "updated":
            order = asc(Part.content_updated_at) if ascending else desc(Part.content_updated_at)
        elif sort == "project_name":
            order = asc(Project.name) if ascending else desc(Project.name)
        elif sort == "part_revision":
            order = (
                asc(release.revision_number)
                if ascending
                else desc(release.revision_number)
            )
        elif sort == "status":
            status_order = asc(case((placed, 1), else_=0)) if ascending else desc(
                case((placed, 1), else_=0)
            )
            return statement.order_by(status_order.nulls_last(), Part.id)
        else:
            order = asc(Part.name) if ascending else desc(Part.name)
        return statement.order_by(order.nulls_last(), Part.id)

    async def part_count(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        q: str | None,
        status: str | None,
        project_lens: UUID | None,
        kinds: list[str] | None = None,
        updated_since: datetime | None = None,
        project_status: str | None = None,
        project_ids: list[UUID] | None = None,
        group_id: UUID | None = None,
    ) -> int:
        statement = (self.definition_scope(principal) if kinds else self._part_scope(principal)).where(
            *self._part_filters(principal=principal, q=q, status=status, project_lens=project_lens, kinds=kinds, updated_since=updated_since, project_status=project_status, project_ids=project_ids, group_id=group_id)
        )
        return int(
            (
                await session.execute(
                    select(func.count()).select_from(statement.subquery())
                )
            ).scalar_one()
        )

    # ---------------------------------------------------------- row metadata

    async def project_counts(
        self, session: AsyncSession, project_ids: list[UUID], principal: InteractiveUserPrincipal | None = None,
    ) -> dict[UUID, dict[str, int | datetime | None]]:
        """One bounded, permission-scoped metadata query for the current page."""
        if not project_ids:
            return {}
        file_scope = [ProjectFile.project_id == Project.id, ProjectFile.org_id == Project.org_id, ProjectFile.deleted_at.is_(None)]
        thread_scope = [Thread.project_id == Project.id, Thread.org_id == Project.org_id,
                        Thread.status.in_(ACTIVE_THREAD_STATUSES), Thread.archived_at.is_(None)]
        if principal is not None:
            file_scope.append(self._file_readable_clause(principal, ProjectFile.id, ProjectFile.project_id))
            visible_definitions = self.definition_scope(principal, include_root=True).with_only_columns(Part.id)
            thread_scope.append(or_(
                Thread.part_id.in_(visible_definitions),
                and_(Thread.part_id.is_(None), self._file_readable_clause(principal, literal(None), Thread.project_id)),
            ))
        def aggregate(model, value, *conditions):
            return select(value).select_from(model).where(*conditions).correlate(Project).scalar_subquery()
        reviews = [ReviewSession.project_id == Project.id, ReviewSession.org_id == Project.org_id, ReviewSession.status.in_(ACTIVE_REVIEW_STATUSES)]
        rows = (await session.execute(select(
            Project.id,
            aggregate(ProjectFile, func.count(), *file_scope).label('file_count'),
            aggregate(Thread, func.count(), *thread_scope).label('open_threads'),
            aggregate(Thread, func.max(Thread.updated_at), *thread_scope).label('thread_activity'),
            aggregate(ProjectAuditEventRow, func.max(ProjectAuditEventRow.event_at), ProjectAuditEventRow.project_id == Project.id).label('audit_activity'),
            aggregate(ReviewSession, func.count(), *reviews).label('active_review_count'),
            aggregate(ReviewSession, func.max(ReviewSession.updated_at), *reviews).label('review_activity'),
        ).where(Project.id.in_(project_ids)))).mappings().all()
        return {row['id']: {key: value for key, value in row.items() if key != 'id'} for row in rows}

    async def processing_states(
        self, session: AsyncSession, organization_id: UUID, project_ids: list[UUID]
    ) -> tuple[dict[UUID, str], dict[UUID, str]]:
        """Saved content whose CAD processing is still running or has failed.

        Read from the current version of each live file: `processing` while
        its latest job is queued or running, `failed` when that job failed and
        no artifact exists. Ready and never-processed files add nothing. The
        first map is per project, the second per Part through its members.
        Processing never decides whether a project or Part exists.
        """

        if not project_ids:
            return {}, {}
        rows = (
            await session.execute(
                _READ_CATALOG_PROCESSING_STATES,
                {"org_id": organization_id, "project_ids": project_ids},
            )
        ).all()
        projects: dict[UUID, str] = {}
        parts: dict[UUID, str] = {}
        for project_id, part_id, state in rows:
            for target, key in ((projects, project_id), (parts, part_id)):
                if key is not None and target.get(key) != "processing":
                    target[key] = state
        return projects, parts

    async def project_root_assemblies(
        self, session: AsyncSession, organization_id: UUID, project_ids: list[UUID]
    ) -> dict[UUID, tuple[UUID | None, UUID | None, int | None]]:
        """Explicit product-root identity and current revision for one page.

        The explicit `project_product_roots` association is authoritative;
        projects without it report a truthful null root, and no unrelated
        parentless Assembly substitutes for it.
        """

        if not project_ids:
            return {}
        root = aliased(Part)
        release = aliased(Node)
        rows = (
            await session.execute(
                select(
                    ProjectProductRoot.project_id,
                    ProjectProductRoot.root_part_id,
                    root.current_release_id,
                    release.revision_number,
                )
                .join(
                    root,
                    and_(
                        root.org_id == ProjectProductRoot.org_id,
                        root.id == ProjectProductRoot.root_part_id,
                    ),
                )
                .outerjoin(release, release.id == root.current_release_id)
                .where(
                    ProjectProductRoot.org_id == organization_id,
                    ProjectProductRoot.project_id.in_(project_ids),
                )
            )
        ).all()
        return {
            row[0]: (row[1], row[2], row[3])
            for row in rows
        }

    def search_statement(self, principal: InteractiveUserPrincipal, q: str):
        """One set-wise authorized current-content search, including occurrence paths.

        A path only traverses permitted definitions. Cycle guards terminate corrupt
        edges without inventing a destination; reusable DAG paths remain distinct.
        Empty path denotes an unplaced definition or a project destination.
        """
        org = self._active_org_id(principal)
        active = self._organization_projects.visible_projects_statement(principal).where(Project.status.in_(LIVE_PROJECT_STATUSES)).with_only_columns(Project.id)
        visible = self.definition_scope(principal, include_root=True).where(Part.project_id.in_(active)).with_only_columns(Part.id).cte('search_visible')
        empty = cast(array([]), ARRAY(Text))
        roots = select(
            ProjectProductRoot.project_id.label('project_id'),
            Part.id.label('part_id'),
            cast(literal(None), Part.id.type).label('parent_part_id'),
            empty.label('usage_path'), empty.label('parent_path'),
            array([cast(Part.id, Text)]).label('part_path'),
            Part.name.label('name'),
        ).join(Part, Part.id == ProjectProductRoot.root_part_id).where(
            ProjectProductRoot.org_id == org, ProjectProductRoot.project_id.in_(active), Part.id.in_(select(visible.c.id)),
        ).cte('search_paths', recursive=True)
        child = aliased(Part)
        roots = roots.union_all(select(
            roots.c.project_id, child.id, roots.c.part_id,
            func.array_append(roots.c.usage_path, cast(AssemblyUsage.id, Text)),
            func.array_append(roots.c.parent_path, roots.c.name),
            func.array_append(roots.c.part_path, cast(child.id, Text)), child.name,
        ).join(AssemblyUsage, and_(AssemblyUsage.parent_assembly_part_id == roots.c.part_id,
            AssemblyUsage.project_id == roots.c.project_id, AssemblyUsage.org_id == org, AssemblyUsage.retired_at.is_(None)))
          .join(child, child.id == AssemblyUsage.child_part_id)
          .where(child.id.in_(select(visible.c.id)), ~(cast(child.id, Text) == any_(roots.c.part_path))))
        needle = '%' + q.strip().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'
        null_id = cast(literal(None), Part.id.type)
        project_hits = select(literal('project').label('kind'),
            (literal('project:') + cast(Project.id, Text)).label('key'),
            Project.id.label('project_id'), null_id.label('part_id'), null_id.label('file_id'),
            empty.label('usage_path'), empty.label('parent_path'), null_id.label('parent_part_id'),
            Project.name.label('display_name'),
        ).where(Project.id.in_(active), or_(Project.name.ilike(needle, escape='\\'), Project.project_number.ilike(needle, escape='\\')))
        nonroot = ~exists(select(1).where(ProjectProductRoot.org_id == org, ProjectProductRoot.root_part_id == Part.id))
        path = func.coalesce(roots.c.usage_path, empty)
        part_hits = select(literal('part'),
            literal('part:') + cast(Part.id, Text) + literal(':') + func.array_to_string(path, '/'),
            Part.project_id, Part.id, null_id,
            path, func.coalesce(roots.c.parent_path, empty), roots.c.parent_part_id, Part.name,
        ).outerjoin(roots, roots.c.part_id == Part.id).where(Part.id.in_(select(visible.c.id)), nonroot,
            or_(Part.name.ilike(needle, escape='\\'), Part.part_number.ilike(needle, escape='\\')))
        # Only current memberships point files at a Part. Hidden members never
        # disclose a Part/path; readable unassigned files keep a project target.
        members = select(PartMember.file_id, PartMember.part_id).where(
            PartMember.org_id == org, PartMember.part_id.in_(select(visible.c.id)),
        ).distinct().subquery('search_members')
        file_hits = select(literal('file'),
            literal('file:') + cast(ProjectFile.id, Text) + literal(':') + func.coalesce(cast(members.c.part_id, Text), '') + literal(':') + func.array_to_string(path, '/'),
            ProjectFile.project_id, members.c.part_id, ProjectFile.id,
            path, func.coalesce(roots.c.parent_path, empty), roots.c.parent_part_id, ProjectFile.name,
        ).outerjoin(members, members.c.file_id == ProjectFile.id).outerjoin(roots, roots.c.part_id == members.c.part_id).where(
            ProjectFile.org_id == org, ProjectFile.project_id.in_(active), ProjectFile.deleted_at.is_(None),
            self._file_readable_clause(principal, ProjectFile.id, ProjectFile.project_id), ProjectFile.name.ilike(needle, escape='\\'),
        )
        return union_all(project_hits, part_hits, file_hits).subquery('search_hits')
