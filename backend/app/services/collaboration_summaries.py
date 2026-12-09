"""Batched, read-only revision summaries for the master node tree.

One fixed set of set-based queries per batch answers, for up to 100 exact
targets, the all-issue count, severity counts and latest truthful edit of
each target's saved revision. Project and target authorization are shared;
severity and last-edit candidates use the exact collaboration read's
file-scoped visibility. The all-issue count uses the structure read's
release scope. No per-target reads or message/attachment payloads.

`last_edit` picks the latest meaningful candidate per target: the check-in
baseline, the durable per-thread provenance stamped by the collaboration
catalog (any thread status), and observable unmatched thread recency
(`updated_at` newer than `COALESCE(last_edited_at, created_at)`) as an
actor-unknown candidate. The latest timestamp wins even when its actor is
unknown; identity is never guessed. A release without a promoted check-in
still counts its Issues; no field falls back to another release.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import and_, case, func, or_, select, tuple_
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import principal_transaction
from app.models.collaboration import Thread
from app.models.files import Checkin, CheckinFile, FileVersion, Node, Part
from app.models.tenancy import Profile
from app.repositories.collaboration import LoadedProjectPolicy, effective_issue_severity_expression
from app.repositories.files import FileRepository
from app.repositories.node_state import NO_OPEN_ISSUES, open_issue_counts
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.collaboration import (
    RevisionSummariesRequest,
    RevisionSummariesResponse,
    RevisionSummaryEditor,
    RevisionSummaryLastEdit,
    RevisionSummaryPriorityCounts,
    RevisionSummaryProjection,
)


class RepositoryCollaborationSummaryService:
    """Backend read owner for the batched revision summary contract."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._files = files or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def _run(self, principal: InteractiveUserPrincipal, operation: Any) -> Any:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "collaboration_unavailable",
                "Collaboration is temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            message = str(getattr(error, "orig", None) or "").lower()
            sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
            if sqlstate == "42501" or "permission" in message:
                raise VersionedApiError(
                    403,
                    "thread_action_forbidden",
                    "You do not have permission for this collaboration action.",
                ) from error
            if sqlstate == "23514" or sqlstate == "22023":
                raise VersionedApiError(
                    422,
                    "validation_error",
                    "The collaboration request is invalid.",
                ) from error
            raise VersionedApiError(
                500,
                "internal_error",
                "The collaboration operation could not be completed.",
            ) from error

    async def _authorize_project(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
    ) -> LoadedProjectPolicy:
        from app.repositories.guest_node_scope import guest_scope
        scope = guest_scope(session)
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, action_key,
            **({"guest_scope": True} if scope is not None else {}),
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        return policy

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ValueError("An active organization is required for collaboration.")
        return principal.requested_org_id

    async def revision_summaries(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        request: RevisionSummariesRequest,
    ) -> RevisionSummariesResponse:
        async def operation(
            session: AsyncSession,
        ) -> RevisionSummariesResponse:
            from app.repositories.guest_node_scope import guest_scope
            scope = guest_scope(session)
            if scope is not None and any(scope.for_project(project_id).expiry(
                part_id=target.part_id, release_node_id=target.release_node_id) is None
                for target in request.targets):
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            policy = await self._authorize_project(
                session, principal, project_id, "threads.read"
            )
            # The raw bound was validated on the request; duplicates collapse
            # here and the response is ordered by the canonical target tuple.
            targets = sorted(
                {(target.part_id, target.release_node_id) for target in request.targets}
            )
            if not targets:
                return RevisionSummariesResponse(summaries=[])
            organization_id = self._active_org(principal)

            # One joined query resolves every target's release node, its part,
            # and the member File Versions of its promoted check-in — the same
            # join shape as the exact snapshot read.
            node_rows = (
                await session.execute(
                    select(
                        Node.id.label("node_id"),
                        Node.part_id.label("part_id"),
                        Node.promoted_checkin_id.label("checkin_id"),
                        CheckinFile.file_version_id.label("file_version_id"),
                        FileVersion.file_id.label("file_id"),
                    )
                    .select_from(Node)
                    .join(
                        Part,
                        and_(Part.org_id == Node.org_id, Part.id == Node.part_id),
                    )
                    .outerjoin(
                        CheckinFile,
                        and_(
                            CheckinFile.org_id == Node.org_id,
                            CheckinFile.checkin_id == Node.promoted_checkin_id,
                        ),
                    )
                    .outerjoin(
                        FileVersion,
                        and_(
                            FileVersion.org_id == CheckinFile.org_id,
                            FileVersion.id == CheckinFile.file_version_id,
                        ),
                    )
                    .where(
                        Part.org_id == organization_id,
                        Part.project_id == project_id,
                        Part.component_ref.is_(None),
                        # Only a release node is a revision target: a change
                        # node with the right part and project is not a
                        # displayed revision, so it must not resolve.
                        Node.kind == "release",
                        Node.id.in_([release_id for _, release_id in targets]),
                    )
                )
            ).all()

            nodes: dict[UUID, dict[str, UUID | None]] = {}
            members: dict[UUID, dict[UUID, UUID]] = {}
            for row in node_rows:
                target_part_id = next(
                    part_id
                    for part_id, release_id in targets
                    if release_id == row.node_id
                )
                if target_part_id != row.part_id:
                    continue
                nodes[row.node_id] = {
                    "part_id": row.part_id,
                    "checkin_id": row.checkin_id,
                }
                if row.checkin_id is not None and row.file_version_id is not None:
                    members.setdefault(row.checkin_id, {})[row.file_version_id] = (
                        row.file_id
                    )
            if len(nodes) != len(targets):
                # A missing, mismatched, or invisible target is not disclosed.
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")

            # The stage door uses the structure read's all-issue count on
            # this exact release, even without a check-in, file or pin.
            # Resolve and authorize every target before this one batch read.
            issue_counts = await open_issue_counts(
                session,
                organization_id=organization_id,
                project_id=project_id,
                release_ids=tuple(nodes),
            )

            checkins = sorted(
                {
                    node["checkin_id"]
                    for node in nodes.values()
                    if node["checkin_id"] is not None
                },
                key=str,
            )

            # Visibility before aggregation, exactly like the exact read: one
            # set-based file query for the whole batch.
            candidate_file_ids = {
                file_id
                for members_per_checkin in members.values()
                for file_id in members_per_checkin.values()
            }
            visible_file_ids = await self._files.visible_file_ids_for_action(
                session,
                principal,
                policy,
                candidate_file_ids=tuple(sorted(candidate_file_ids, key=str)),
                action_key="threads.read",
                include_deleted=True,
            ) if candidate_file_ids else set()
            visible_file_version_ids = {
                file_version_id
                for members_per_checkin in members.values()
                for file_version_id, file_id in members_per_checkin.items()
                if file_id in visible_file_ids
            }
            # The exact revision read's own rule (21-issues-tasks B12): an
            # Issue with no file, one on a visible file of the revision, and
            # a carried one whatever file it was raised on.
            visible_filter = or_(
                Thread.file_version_id.is_(None),
                Thread.file_version_id.in_(visible_file_version_ids),
                Thread.from_release_node_id.is_not(None),
            )
            # Keyed by the release node (F10's one edit): a row written
            # before is found by its backfilled release node, an empty Rev 1
            # has Issues too.
            scope_pairs = tuple((node["part_id"], release_id) for release_id, node in nodes.items())
            scope_filter = tuple_(Thread.part_id, Thread.release_node_id).in_(scope_pairs)
            common_filters = (
                Thread.org_id == organization_id,
                Thread.project_id == project_id,
                Thread.review_session_id.is_(None),
                # Revision summaries describe live collaboration: archived
                # rows keep their content but leave the ordinary counts and
                # last-edit candidates.
                Thread.archived_at.is_(None),
                scope_filter,
                visible_filter,
            )
            open_filters = (*common_filters, Thread.status.in_(("open", "in_progress")))

            # Resolve canonical and known legacy severity before grouping; every
            # open Issue contributes at most once, whether pinned or unpinned.
            assessed = select(
                Thread.part_id, Thread.release_node_id,
                effective_issue_severity_expression().label("severity"),
            ).where(*open_filters).subquery()
            count_rows = (await session.execute(select(
                assessed.c.part_id, assessed.c.release_node_id, assessed.c.severity, func.count(),
            ).where(assessed.c.severity.is_not(None)).group_by(
                assessed.c.part_id, assessed.c.release_node_id, assessed.c.severity,
            ))).all()
            severity_map = {"crit": "critical", "maj": "major", "min": "minor"}
            counts: dict[tuple[UUID, UUID], dict[str, int]] = {}
            for part_id, release_id, severity, total in count_rows:
                bucket = counts.setdefault(
                    (part_id, release_id), {"critical": 0, "major": 0, "minor": 0}
                )
                bucket[severity_map[severity]] += int(total)

            # Durable provenance winners (any thread status), one row per
            # (part, revision) via DISTINCT ON.
            known_rows = (
                await session.execute(
                    select(
                        Thread.part_id,
                        Thread.release_node_id,
                        Thread.last_edited_at,
                        Thread.last_edited_by_user_id,
                        Thread.last_editor_display_name,
                    )
                    .where(
                        *common_filters,
                        Thread.last_edited_at.is_not(None),
                    )
                    .order_by(
                        Thread.part_id, Thread.release_node_id, Thread.last_edited_at.desc()
                    )
                    .distinct(Thread.part_id, Thread.release_node_id)
                )
            ).all()
            known: dict[tuple[UUID, UUID], tuple[Any, UUID | None, str | None]] = {}
            for part_id, release_id, edited_at, user_id, display_name in known_rows:
                known[(part_id, release_id)] = (edited_at, user_id, display_name)

            # Actor-unknown recency: thread activity newer than any durable
            # stamp or the thread's own creation, grouped once per batch.
            unmatched_rows = (
                await session.execute(
                    select(
                        Thread.part_id,
                        Thread.release_node_id,
                        func.max(
                            case(
                                (
                                    Thread.updated_at
                                    > func.coalesce(
                                        Thread.last_edited_at, Thread.created_at
                                    ),
                                    Thread.updated_at,
                                ),
                            )
                        ).label("unmatched_at"),
                    )
                    .where(*common_filters)
                    .group_by(Thread.part_id, Thread.release_node_id)
                )
            ).all()
            unmatched: dict[tuple[UUID, UUID], Any] = {
                (part_id, release_id): unmatched_at
                for part_id, release_id, unmatched_at in unmatched_rows
                if unmatched_at is not None
            }

            # The genuine check-in baseline, with the canonical check-in
            # author name: the real trimmed full_name, otherwise the
            # persisted profile email — matching PartCheckinSummaryProjection
            # exactly. This fallback is check-in-author canonical only; the
            # durable change1 stamp stays full_name-only.
            baseline_rows = (
                await session.execute(
                    select(
                        Checkin.id,
                        Checkin.checked_in_at,
                        Checkin.checked_in_by,
                        Profile.full_name,
                        Profile.email,
                    )
                    .outerjoin(Profile, Profile.id == Checkin.checked_in_by)
                    .where(
                        Checkin.org_id == organization_id,
                        Checkin.id.in_(checkins),
                    )
                )
            ).all()
            baselines: dict[UUID, tuple[Any, UUID | None, str | None]] = {}
            for checkin_id, checked_in_at, checked_in_by, full_name, email in baseline_rows:
                baselines[checkin_id] = (
                    checked_in_at,
                    checked_in_by,
                    (full_name or "").strip() or (email or "").strip() or None,
                )


            summaries = []
            for part_id, release_id in targets:
                checkin_id = nodes[release_id]["checkin_id"]
                target_counts = counts.get((part_id, release_id))
                priority_counts = RevisionSummaryPriorityCounts(
                    **(target_counts or {"critical": 0, "major": 0, "minor": 0})
                )
                candidates: list[tuple[Any, int, RevisionSummaryEditor | None]] = []
                baseline = baselines.get(checkin_id) if checkin_id is not None else None
                if baseline is not None:
                    checked_in_at, checked_in_by, full_name = baseline
                    candidates.append(
                        (
                            checked_in_at,
                            1,
                            RevisionSummaryEditor(
                                user_id=checked_in_by, display_name=full_name
                            )
                            if full_name
                            else None,
                        )
                    )
                known_winner = known.get((part_id, release_id))
                if known_winner is not None:
                    edited_at, user_id, display_name = known_winner
                    candidates.append(
                        (
                            edited_at,
                            1,
                            RevisionSummaryEditor(user_id=user_id, display_name=display_name)
                            if display_name
                            else None,
                        )
                    )
                unknown_at = unmatched.get((part_id, release_id))
                if unknown_at is not None:
                    candidates.append((unknown_at, 0, None))
                last_edit = None
                if candidates:
                    at, _known, by = max(
                        candidates, key=lambda candidate: (candidate[0], candidate[1])
                    )
                    last_edit = RevisionSummaryLastEdit(at=at, by=by)
                summaries.append(
                    RevisionSummaryProjection(
                        part_id=part_id,
                        release_node_id=release_id,
                        checkin_id=checkin_id,
                        open_issue_count=issue_counts.get(release_id, NO_OPEN_ISSUES).issues,
                        priority_counts=priority_counts,
                        last_edit=last_edit,
                    )
                )
            return RevisionSummariesResponse(summaries=summaries)

        return await self._run(principal, operation)
