from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import replace
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from pydantic import ValidationError
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.authorization.registry import DEFAULT_POLICY_REGISTRY
from app.core.observability import OperationalLogger
from app.core.product_analytics import (
    PlanLimitReached,
    ProjectArchived,
    ProjectCreated,
    ProjectRestored,
    defer_product_event,
    get_product_analytics,
)
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import (
    activate_app_request_executor,
    principal_transaction,
)
from app.models.tenancy import Project
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.part_membership import create_project_root_assembly
from app.repositories.reviews import ReviewRepository
from app.repositories.project_properties import duplicate_project_numbers
from app.repositories.project_names import require_available_project_name
from app.schemas.project_access import (
    CreateProjectCommand,
    ProjectProjection,
    ProjectSummaryProjection,
    UpdateProjectCommand,
)
from app.services.guest_catalog import current_guest_scope, project_projection as guest_project_projection, project_summary as guest_project_summary


logger = OperationalLogger(__name__)


_FILES = text(
    "select project_id::text, count(*)::int as count from public.files "
    "where project_id = any(cast(:project_ids as uuid[])) and deleted_at is null group by project_id"
)
_THREADS = text(
    "select project_id::text, count(*)::int as count, max(updated_at) as latest_at "
    "from public.threads where project_id = any(cast(:project_ids as uuid[])) "
    "and status in ('open', 'in_progress') group by project_id"
)
_AUDIT = text(
    "select project_id::text, max(event_at) as latest_at from public.project_audit_events "
    "where project_id = any(cast(:project_ids as uuid[])) group by project_id"
)
_PROJECT_ROOTS = text(
    "select project_id::text, root_part_id from public.project_product_roots "
    "where project_id = any(cast(:project_ids as uuid[]))"
)
# An import has failed when the model on the master's first revision has a
# failed newest processing job, or a CAD bundle that failed or was skipped as
# unsupported; until then it is importing (R286, R292). A project STEP converts
# as a CAD bundle and has no processing job, hence the left join. Only the
# model decides, as `private.finish_project_import` does (batch 03, 03h): a
# drawing created beside it whose processing fails does not fail the import.
# Derived on read: nothing is written, and the stale-import sweep is unchanged.
_FAILED_IMPORTS = text(
    """
    select distinct root.project_id::text
    from public.project_product_roots as root
    join public.parts as master
      on master.org_id = root.org_id and master.id = root.root_part_id
    join public.nodes as release
      on release.org_id = master.org_id and release.id = master.current_release_id
    join public.checkin_files as held
      on held.org_id = release.org_id and held.checkin_id = release.promoted_checkin_id
     and held.role = 'model'
    left join lateral (
      select job.status
      from public.processing_jobs as job
      where job.file_version_id = held.file_version_id
      order by job.created_at desc, job.id desc
      limit 1
    ) as newest on true
    where root.project_id = any(cast(:project_ids as uuid[]))
      and (
        newest.status = 'failed'
        or exists (
          select 1
          from public.cad_bundles as bundle
          where bundle.org_id = held.org_id
            and bundle.file_version_id = held.file_version_id
            and bundle.status in ('failed', 'skipped_unsupported')
        )
      )
    """
)
_CREATE_MILESTONES = text(
    """
    insert into public.milestones (org_id, project_id, code, label, status, sort_order)
    values
      (cast(:org_id as uuid), cast(:project_id as uuid), 'EVT', 'EVT', 'active', 1),
      (cast(:org_id as uuid), cast(:project_id as uuid), 'DVT', 'DVT', 'upcoming', 2),
      (cast(:org_id as uuid), cast(:project_id as uuid), 'PVT', 'PVT', 'upcoming', 3),
      (cast(:org_id as uuid), cast(:project_id as uuid), 'MP', 'MP', 'upcoming', 4),
      (cast(:org_id as uuid), cast(:project_id as uuid), 'FVT', 'FVT', 'upcoming', 5)
    on conflict (project_id, code) do nothing
    """
)
_APPEND_PROJECT_UPDATED_EVENT = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'project.updated.v1',
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_tenant_org_id => cast(:org_id as uuid),
      p_subject_user_id => null,
      p_aggregate_type => 'project',
      p_aggregate_id => cast(:project_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => cast(:occurred_at as timestamptz),
      p_payload => jsonb_build_object(
        'project_id', cast(:project_id as uuid),
        'changed_fields', jsonb_build_array('name')
      )
    )
    """
)


def _database_message(error: DBAPIError) -> str:
    return str(getattr(error, "orig", "") or "").lower()


def _map_failure(error: DBAPIError) -> VersionedApiError:
    message = _database_message(error)
    sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
    if sqlstate in {"40001", "40P01"} or "version conflict" in message:
        return VersionedApiError(
            409,
            "PROJECT_VERSION_CONFLICT",
            "The project changed. Refresh and try again.",
        )
    if "permission" in message or sqlstate == "42501":
        return VersionedApiError(
            403,
            "PROJECT_ACCESS_FORBIDDEN",
            "You do not have permission to perform that project action.",
        )
    if "not found" in message or "not available" in message:
        return VersionedApiError(404, "RESOURCE_NOT_FOUND", "Project resource not found.")
    if sqlstate in {"22023", "22P02", "23503", "23514"} or any(
        marker in message
        for marker in (
            "required",
            "invalid",
            "expired",
            "different email",
            "cannot grant",
            "at least one",
        )
    ):
        return VersionedApiError(422, "PROJECT_REQUEST_INVALID", "The project request is invalid.")
    return VersionedApiError(
        500,
        "PROJECT_ACCESS_FAILED",
        "The project request could not be completed.",
    )


def _instant(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value
    candidate = str(value).replace("Z", "+00:00")
    return datetime.fromisoformat(candidate)


def _latest(values: Iterable[Any]) -> str:
    present = [value for value in values if value]
    return str(max(present, key=_instant))


async def failed_project_imports(
    session: AsyncSession, project_ids: Iterable[UUID]
) -> set[str]:
    """The ids, as text, of the given projects whose import has failed.

    Every project answer asks this through `project_creation_facts`, for its
    `creating` projects only; with none it runs no query."""

    ids = list(project_ids)
    if not ids:
        return set()
    return set((await session.execute(_FAILED_IMPORTS, {"project_ids": ids})).scalars())


async def project_creation_facts(
    session: AsyncSession, projects: Iterable[Project]
) -> dict[str, dict[str, Any]]:
    """Each project's master and, while it is creating, how its import stands."""

    listed = list(projects)
    if not listed:
        return {}
    roots = {
        row["project_id"]: row["root_part_id"]
        for row in (
            await session.execute(
                _PROJECT_ROOTS, {"project_ids": [project.id for project in listed]}
            )
        ).mappings()
    }
    failed = await failed_project_imports(
        session, [project.id for project in listed if project.status == "creating"]
    )
    return {
        str(project.id): {
            "root_part_id": roots.get(str(project.id)),
            "import_state": (
                ("failed" if str(project.id) in failed else "importing")
                if project.status == "creating"
                else None
            ),
        }
        for project in listed
    }


async def _list_project_reviews(
    session: AsyncSession,
    repository: ReviewRepository,
    organization_id: UUID,
    project_id: UUID,
) -> list[dict[str, Any]]:
    reviews: list[dict[str, Any]] = []
    cursor: UUID | None = None
    while True:
        rows, next_cursor = await repository.project_reviews(
            session,
            organization_id,
            project_id,
            status=None,
            cursor=cursor,
            limit=100,
        )
        reviews.extend(
            projection.model_dump(mode="json")
            for projection in await repository.review_projections(session, rows)
        )
        if next_cursor is None:
            return reviews
        cursor = UUID(next_cursor)


class ProjectAccessService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: OrganizationProjectRepository | None = None,
        reviews: ReviewRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._repository = repository or OrganizationProjectRepository()
        self._reviews = reviews or ReviewRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._registry = DEFAULT_POLICY_REGISTRY

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Any,
    ) -> Any:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "PROJECT_ACCESS_UNAVAILABLE",
                "Project services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_failure(error) from error

    async def list_projects(
        self,
        principal: InteractiveUserPrincipal,
    ) -> list[ProjectSummaryProjection]:
        async def operation(session: AsyncSession) -> list[ProjectSummaryProjection]:
            guest_scope = current_guest_scope(session)
            if guest_scope is not None:
                project_ids = {grant.project_id for grant in guest_scope.grants}
                projects = list((await session.execute(select(Project).where(
                    Project.org_id == principal.requested_org_id, Project.id.in_(project_ids),
                ).order_by(Project.created_at.desc(), Project.id))).scalars())
                return [await guest_project_summary(session, project, guest_scope.for_project(project.id))
                    for project in projects if guest_scope.for_project(project.id).roots]
            projects = list(
                (
                    await session.execute(
                        self._repository.visible_projects_statement(principal).order_by(
                            Project.created_at.desc(), Project.id
                        )
                    )
                ).scalars()
            )
            if not projects:
                return []
            project_ids = [project.id for project in projects]
            parameters = {"project_ids": project_ids}
            files = (await session.execute(_FILES, parameters)).mappings().all()
            threads = (await session.execute(_THREADS, parameters)).mappings().all()
            permissions = []
            for project_id in project_ids:
                policy = await self._repository.load_project_policy(
                    session, principal, project_id, "project.read"
                )
                decision = await self._authorizer.evaluate_in_transaction(
                    session, policy.request
                )
                if decision.allowed:
                    permissions.append(
                        {
                            "project_id": project_id,
                            "role_key": decision.effective_role_key,
                            "permissions": list(decision.capability_keys),
                        }
                    )
            # A grant may expire after the initial visible-project query.
            # Empty capabilities do not make its name, counts or activity safe
            # to return: only project rows with a current allow are projected.
            allowed_project_ids = {permission["project_id"] for permission in permissions}
            projects = [project for project in projects if project.id in allowed_project_ids]
            if not projects:
                return []
            parameters = {"project_ids": [project.id for project in projects]}
            audit = (await session.execute(_AUDIT, parameters)).mappings().all()
            creation = await project_creation_facts(session, projects)

            file_counts = {row["project_id"]: row["count"] for row in files}
            thread_counts = {row["project_id"]: row["count"] for row in threads}
            thread_activity = {row["project_id"]: row["latest_at"] for row in threads}
            audit_activity = {row["project_id"]: row["latest_at"] for row in audit}
            permission_by_project = {str(row["project_id"]): row for row in permissions}
            reviews: list[dict[str, Any]] = []
            for project in projects:
                permission = permission_by_project.get(str(project.id), {})
                if "reviews.read" not in permission.get("permissions", []):
                    continue
                reviews.extend(
                    await _list_project_reviews(
                        session,
                        self._reviews,
                        project.org_id,
                        project.id,
                    )
                )

            reviews_by_project: dict[str, list[dict[str, Any]]] = {}
            for review in reviews:
                reviews_by_project.setdefault(str(review["project_id"]), []).append(review)

            assignments: dict[str, str] = {}
            decisions: dict[str, dict[str, Any]] = {}
            user_id = str(principal.user_id)
            for review in reviews:
                review_id = str(review["id"])
                reviewer_ids = {
                    str(item.get("id"))
                    for item in review.get("reviewers", [])
                    if isinstance(item, dict)
                }
                watcher_ids = {
                    str(item.get("id"))
                    for item in review.get("watchers", [])
                    if isinstance(item, dict)
                }
                if user_id in reviewer_ids:
                    assignments[review_id] = "assigned_reviewer"
                elif user_id in watcher_ids:
                    assignments[review_id] = "observer"
                decision = review.get("decision")
                if isinstance(decision, dict):
                    decisions[review_id] = decision

            summaries: list[ProjectSummaryProjection] = []
            for project in projects:
                project_id = str(project.id)
                permission = permission_by_project.get(project_id, {})
                project_permissions = [
                    item for item in permission.get("permissions", []) if isinstance(item, str)
                ]
                project_reviews = reviews_by_project.get(project_id, [])
                active_reviews = [
                    review for review in project_reviews
                    if review.get("status") in {"open", "in_review"}
                ]
                decided_reviews = [
                    (review, decisions[str(review["id"])])
                    for review in project_reviews
                    if str(review["id"]) in decisions
                ]
                decided_reviews.sort(
                    key=lambda entry: _instant(entry[1]["decided_at"]),
                    reverse=True,
                )
                latest_decision_review = decided_reviews[0] if decided_reviews else None
                latest_review = next(
                    (review for review in active_reviews if str(review["id"]) in assignments),
                    None,
                )
                latest_review = latest_review or next(
                    (review for review in active_reviews if review.get("created_by") == user_id),
                    None,
                )
                latest_review = (
                    latest_review
                    or (active_reviews[0] if active_reviews else None)
                    or (latest_decision_review[0] if latest_decision_review else None)
                    or (project_reviews[0] if project_reviews else None)
                )
                latest_decision = latest_decision_review[1] if latest_decision_review else None
                review_role: str | None = None
                if latest_review:
                    review_role = assignments.get(str(latest_review["id"]))
                    if review_role is None and latest_review.get("created_by") == user_id:
                        review_role = "requester"
                    elif review_role is None and "reviews.read" in project_permissions:
                        review_role = "project_observer"

                summary = {
                    **self._project_dict(project),
                    **creation[project_id],
                    "file_count": file_counts.get(project_id, 0),
                    "open_threads": thread_counts.get(project_id, 0),
                    "current_user_role_key": permission.get("role_key"),
                    "current_user_permissions": project_permissions,
                    "latest_review_id": latest_review.get("id") if latest_review else None,
                    "latest_review_title": latest_review.get("title") if latest_review else None,
                    "latest_review_status": latest_review.get("status") if latest_review else None,
                    "latest_review_due_at": latest_review.get("due_at") if latest_review else None,
                    "latest_review_decision_outcome": latest_decision.get("outcome") if latest_decision else None,
                    "latest_review_decision_note": latest_decision.get("decision_note") if latest_decision else None,
                    "latest_review_decided_at": latest_decision.get("decided_at") if latest_decision else None,
                    "latest_decision_review_id": latest_decision_review[0].get("id") if latest_decision_review else None,
                    "latest_decision_review_title": latest_decision_review[0].get("title") if latest_decision_review else None,
                    "last_activity_at": _latest((
                        project.updated_at,
                        latest_review.get("created_at") if latest_review else None,
                        latest_review.get("updated_at") if latest_review else None,
                        latest_decision.get("decided_at") if latest_decision else None,
                        thread_activity.get(project_id),
                        audit_activity.get(project_id),
                    )),
                    "current_user_review_role": review_role,
                }
                try:
                    summaries.append(ProjectSummaryProjection.model_validate(summary))
                except ValidationError as error:
                    raise VersionedApiError(
                        500,
                        "PROJECT_PROJECTION_INVALID",
                        "The project list could not be reconciled.",
                    ) from error
            return summaries

        return await self._run(principal, operation)

    async def get_project(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
    ) -> ProjectProjection:
        async def operation(session: AsyncSession) -> ProjectProjection:
            policy = await self._repository.load_project_policy(
                session, principal, project_id, "project.read", guest_scope=True
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            if policy.project is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Project not found.")
            return await self.project_projection(session, principal, policy.project)

        return await self._run(principal, operation)

    async def create_project(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        command: CreateProjectCommand,
    ) -> ProjectProjection:
        async def operation(session: AsyncSession) -> ProjectProjection:
            project = await self.create_project_in_session(
                session, principal, organization_id, command,
            )
            return await self.project_projection(session, principal, project)

        return await self._run(principal, operation)

    async def create_project_in_session(
        self, session: AsyncSession, principal: InteractiveUserPrincipal,
        organization_id: UUID, command: CreateProjectCommand,
        *, revisionless: bool = False, status: str = "active",
        project_id: UUID | None = None,
    ) -> Project:
        """Create the same project aggregate inside a composing command's transaction.

        The master takes the Assembly name, or the project name when none is
        given (R138), and is born at an empty first revision (R66, R67),
        numbered as the command's starting revision, 1 unless named (R334;
        batch 03, 03h). The revisionless path mints no revision here.
        """
        policy = await self._repository.load_organization_policy(
            session, principal, organization_id, "project.create", lock=True,
        )
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        await activate_app_request_executor(session)
        await require_available_project_name(session, organization_id, command.name)
        project = Project(id=project_id or uuid4(), org_id=organization_id, name=command.name,
            project_number=command.project_number, description=command.description,
            status=status, created_by=principal.user_id)
        session.add(project)
        await session.flush()
        await session.execute(_CREATE_MILESTONES, {"org_id": organization_id, "project_id": project.id})
        await create_project_root_assembly(session, organization_id=organization_id,
            project_id=project.id, project_name=command.assembly_name or project.name,
            actor_user_id=principal.user_id, revisionless=revisionless,
            revision_number=command.starting_revision)
        await session.flush()
        # The only place a project is constructed (add-product-analytics D3); a composing
        # command's transaction sends it at its own commit.
        defer_product_event(
            session,
            ProjectCreated(org_id=organization_id, actor_user_id=principal.user_id, project_id=project.id),
        )
        await self._defer_plan_limit_reached(
            session, principal, organization_id, policy.request.plan.plan_key
        )
        return project

    async def _defer_plan_limit_reached(
        self, session: AsyncSession, principal: InteractiveUserPrincipal,
        organization_id: UUID, plan_key: str,
    ) -> None:
        """`plan_limit_reached` when this creation left the organization at or above its plan's
        active-project limit (refine-product-analytics D10), read under the organization-plan
        lock the policy load took, with the limit check's own count. A creation the limit
        refuses never gets here, and an unlimited plan never fills. With analytics off it reads
        nothing."""
        if not get_product_analytics().enabled:
            return
        limit_key = self._registry.action("project.create").blocking_limit_key
        limit = next(
            (item.value for item in self._registry.plan(plan_key).limits if item.key == limit_key),
            None,
        )
        if limit_key is None or limit is None:
            return
        if await self._repository.active_project_count(session, organization_id) >= limit:
            defer_product_event(
                session,
                PlanLimitReached(
                    org_id=organization_id,
                    actor_user_id=principal.user_id,
                    limit_key=limit_key,
                    limit=limit,
                    plan_key=plan_key,
                ),
            )

    async def update_project(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        expected_updated_at: str,
        command: UpdateProjectCommand,
        operation_id: UUID | None,
    ) -> ProjectProjection:
        async def operation(session: AsyncSession) -> ProjectProjection:
            policy = await self._repository.load_project_policy(
                session,
                principal,
                project_id,
                "project.update",
                lock=True,
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            project = policy.project
            if project is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Project not found.")
            if project.updated_at != _instant(expected_updated_at):
                raise VersionedApiError(
                    409,
                    "PROJECT_VERSION_CONFLICT",
                    "The project changed. Refresh and try again.",
                )
            event_operation_id = operation_id or uuid4()
            await activate_app_request_executor(session)
            if "name" in command.model_fields_set:
                await require_available_project_name(session, project.org_id, command.name, current=project)
            for field, value in command.model_dump(exclude_unset=True).items():
                setattr(project, field, value)
            project.updated_at = datetime.now(project.updated_at.tzinfo)
            await session.flush()
            await session.refresh(project)
            # The master keeps its own name: it is the Assembly name the wizard
            # set and Edit node changes (R106, R138), never the project's.
            await session.execute(
                _APPEND_PROJECT_UPDATED_EVENT,
                {
                    "dedupe_key": f"project:update:{project_id}:{event_operation_id}",
                    "project_id": project_id,
                    "org_id": project.org_id,
                    "actor_user_id": principal.user_id,
                    "operation_id": event_operation_id,
                    "occurred_at": project.updated_at,
                },
            )
            return await self.project_projection(session, principal, project)

        return await self._run(principal, operation)

    async def set_archived(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        expected_updated_at: str,
        archived: bool,
    ) -> ProjectProjection:
        async def operation(session: AsyncSession) -> ProjectProjection:
            # Archive and restore use the project update capability held by
            # Owner and Admin. The archived state is what this command changes,
            # so the archived gate does not apply to it.
            policy = await self._repository.load_project_policy(
                session, principal, project_id, "project.update", lock=True
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(
                    session, replace(policy.request, project_archived=False)
                )
            )
            project = policy.project
            if project is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Project not found.")
            if project.updated_at != _instant(expected_updated_at):
                raise VersionedApiError(409, "PROJECT_VERSION_CONFLICT", "The project changed. Refresh and try again.")
            if project.status == "creating":
                # An import ends by its wizard, its processing or Cancel; an
                # archived import could never finish (R286, R292).
                raise VersionedApiError(409, "PROJECT_IMPORTING", "The project is still importing.")
            status = "archived" if archived else "active"
            if project.status != status:
                await activate_app_request_executor(session)
                project.status = status
                project.updated_at = datetime.now(project.updated_at.tzinfo)
                await session.flush()
                await session.refresh(project)
                # Only a change is an archive or a restore (refine-product-analytics D9).
                event = ProjectArchived if archived else ProjectRestored
                defer_product_event(
                    session,
                    event(org_id=project.org_id, actor_user_id=principal.user_id, project_id=project.id),
                )
            return await self.project_projection(session, principal, project)

        return await self._run(principal, operation)

    async def project_projection(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, project: Project
    ) -> ProjectProjection:
        policy = await self._repository.load_project_policy(session, principal, project.id, "project.read", guest_scope=True)
        decision = await self._authorizer.evaluate_in_transaction(session, policy.request)
        require_allowed(decision)
        scope = current_guest_scope(session)
        if scope is not None:
            return await guest_project_projection(session, project, scope.for_project(project.id))
        return ProjectProjection.model_validate({
            **self._project_dict(project),
            **(await project_creation_facts(session, [project]))[str(project.id)],
            "current_user_permissions": list(decision.capability_keys),
            "current_user_role_key": decision.effective_role_key,
            "duplicate_project_numbers": await duplicate_project_numbers(
                session, principal, project.project_number, exclude_id=project.id
            ),
        })

    @staticmethod
    def _project_dict(project: Project) -> dict[str, Any]:
        return {
            "id": project.id,
            "org_id": project.org_id,
            "name": project.name,
            "description": project.description,
            "project_number": project.project_number,
            "status": project.status,
            "created_by": project.created_by,
            "created_at": project.created_at.isoformat(),
            "updated_at": project.updated_at.isoformat(),
        }
