from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any, Iterable
from uuid import UUID

from sqlalchemy import case, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import DfmThreadDetail, Thread
from app.models.files import Checkin, CheckinFile, FileVersion, Node, Part, ProjectFile
from app.models.reviews import (
    MilestoneCheck,
    Milestone,
    ReviewCommandReceipt,
    ReviewDecision,
    ReviewSession,
    ReviewSessionAssignee,
    SubMilestone,
)
from app.models.tenancy import (
    OrganizationMember,
    Profile,
)
from app.repositories.versions import VersionRepository, release_display_label
from app.schemas.reviews import (
    MilestoneCheckProjection,
    MilestoneProjection,
    ReviewConfigurationProjection,
    ReviewDecisionProjection,
    ReviewParticipantEntry,
    ReviewProjection,
    ReviewUnresolvedIssueSnapshot,
    SubMilestoneProjection,
    UserProjection,
)


@dataclass(frozen=True, slots=True)
class VersionLabel:
    label: str | None
    kind: str
    state: str | None


@dataclass(frozen=True, slots=True)
class PackageFile:
    member: CheckinFile
    version: FileVersion
    file: ProjectFile
    version_label: str | None
    version_node_kind: str | None = None
    version_node_state: str | None = None


@dataclass(frozen=True, slots=True)
class ReviewFeedbackAccess:
    review: ReviewSession | None
    assignment: ReviewSessionAssignee | None
    is_org_member: bool
    file_in_package: bool
    decision_exists: bool


class ReviewRepositoryError(RuntimeError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class ReviewRepository:
    """Tenant-scoped review persistence with no authorization decisions."""

    @staticmethod
    async def checkin_summaries(
        session: AsyncSession,
        *,
        organization_id: UUID,
        project_id: UUID,
        checkin_ids: list[UUID],
    ) -> dict[UUID, dict[str, Any]]:
        if not checkin_ids:
            return {}
        rows = (
            await session.execute(
                select(ReviewSession, ReviewDecision)
                .outerjoin(
                    ReviewDecision,
                    (ReviewDecision.org_id == ReviewSession.org_id)
                    & (ReviewDecision.project_id == ReviewSession.project_id)
                    & (ReviewDecision.review_session_id == ReviewSession.id)
                    & (ReviewDecision.checkin_id == ReviewSession.checkin_id),
                )
                .where(
                    ReviewSession.org_id == organization_id,
                    ReviewSession.project_id == project_id,
                    ReviewSession.checkin_id.in_(checkin_ids),
                )
                .order_by(
                    ReviewDecision.decided_at.desc().nullslast(),
                    ReviewSession.created_at.desc(),
                    ReviewSession.id,
                )
            )
        ).all()
        summaries: dict[UUID, dict[str, Any]] = {}
        for review, decision in rows:
            summary: dict[str, Any] = {
                "id": str(review.id),
                "reviewStatus": review.status,
            }
            if decision is not None:
                summary.update(
                    decisionOutcome=decision.outcome,
                    decisionId=str(decision.id),
                    decidedAt=decision.decided_at.isoformat(),
                )
            summaries.setdefault(review.checkin_id, summary)
        return {
            checkin_id: summaries.get(checkin_id, {"status": "not_reviewed"})
            for checkin_id in checkin_ids
        }

    @staticmethod
    async def advisory_lock(session: AsyncSession, key: str) -> None:
        await session.execute(
            text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": key},
        )

    async def lock_command(
        self,
        session: AsyncSession,
        actor_id: UUID,
        command_kind: str,
        idempotency_key: str,
    ) -> None:
        await self.advisory_lock(
            session,
            f"review-command:{actor_id}:{command_kind}:{idempotency_key}",
        )

    async def lock_checkin(self, session: AsyncSession, checkin_id: UUID) -> None:
        await self.advisory_lock(session, f"review-checkin:{checkin_id}")

    async def lock_workspace_files(
        self, session: AsyncSession, file_version_ids: Iterable[UUID]
    ) -> None:
        for file_version_id in sorted(set(file_version_ids)):
            await self.advisory_lock(
                session, f"workspace-feedback:{file_version_id}"
            )

    @staticmethod
    async def set_operation_id(session: AsyncSession, operation_id: UUID) -> None:
        await session.execute(
            text("select set_config('request.operation_id', :value, true)"),
            {"value": str(operation_id)},
        )

    @staticmethod
    async def receipt(
        session: AsyncSession,
        actor_id: UUID,
        command_kind: str,
        idempotency_key: str,
    ) -> ReviewCommandReceipt | None:
        return (
            await session.execute(
                select(ReviewCommandReceipt).where(
                    ReviewCommandReceipt.actor_user_id == actor_id,
                    ReviewCommandReceipt.command_kind == command_kind,
                    ReviewCommandReceipt.idempotency_key == idempotency_key,
                )
            )
        ).scalar_one_or_none()

    @staticmethod
    def add_receipt(
        session: AsyncSession,
        *,
        actor_id: UUID,
        command_kind: str,
        idempotency_key: str,
        org_id: UUID,
        operation_id: UUID,
        request_hash: str,
        project_id: UUID,
        result: dict[str, Any],
    ) -> None:
        session.add(
            ReviewCommandReceipt(
                actor_user_id=actor_id,
                command_kind=command_kind,
                idempotency_key=idempotency_key,
                org_id=org_id,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=project_id,
                result=result,
            )
        )

    @staticmethod
    async def review(
        session: AsyncSession,
        organization_id: UUID,
        review_id: UUID,
        *,
        lock: bool = False,
    ) -> ReviewSession | None:
        statement = select(ReviewSession).where(
            ReviewSession.org_id == organization_id,
            ReviewSession.id == review_id,
        )
        if lock:
            statement = statement.with_for_update()
        return (await session.execute(statement)).scalar_one_or_none()

    @staticmethod
    async def feedback_access(
        session: AsyncSession,
        *,
        organization_id: UUID,
        project_id: UUID,
        review_id: UUID,
        user_id: UUID,
        file_version_id: UUID,
        lock: bool = False,
    ) -> ReviewFeedbackAccess:
        review_statement = select(ReviewSession).where(
            ReviewSession.org_id == organization_id,
            ReviewSession.project_id == project_id,
            ReviewSession.id == review_id,
        )
        if lock:
            review_statement = review_statement.with_for_update()
        review = (await session.execute(review_statement)).scalar_one_or_none()
        is_org_member = bool(
            (
                await session.execute(
                    select(OrganizationMember.user_id)
                    .where(
                        OrganizationMember.org_id == organization_id,
                        OrganizationMember.user_id == user_id,
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
        )
        if review is None:
            return ReviewFeedbackAccess(None, None, is_org_member, False, False)

        assignment_statement = select(ReviewSessionAssignee).where(
            ReviewSessionAssignee.org_id == organization_id,
            ReviewSessionAssignee.session_id == review_id,
            ReviewSessionAssignee.user_id == user_id,
            ReviewSessionAssignee.responsibility == "reviewer",
        )
        if lock:
            assignment_statement = assignment_statement.with_for_update()
        assignment = (
            await session.execute(assignment_statement)
        ).scalar_one_or_none()
        file_in_package = bool(
            (
                await session.execute(
                    select(CheckinFile.file_version_id)
                    .where(
                        CheckinFile.org_id == organization_id,
                        CheckinFile.checkin_id == review.checkin_id,
                        CheckinFile.file_version_id == file_version_id,
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
        )
        decision_exists = bool(
            (
                await session.execute(
                    select(ReviewDecision.id)
                    .where(
                        ReviewDecision.org_id == organization_id,
                        ReviewDecision.review_session_id == review_id,
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
        )
        return ReviewFeedbackAccess(
            review,
            assignment,
            is_org_member,
            file_in_package,
            decision_exists,
        )

    @staticmethod
    async def project_reviews(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
        *,
        status: str | None,
        cursor: UUID | None,
        limit: int,
    ) -> tuple[list[ReviewSession], str | None]:
        statement = select(ReviewSession).where(
            ReviewSession.org_id == organization_id,
            ReviewSession.project_id == project_id,
        )
        if status is not None:
            statement = statement.where(ReviewSession.status == status)
        if cursor is not None:
            boundary = (
                await session.execute(
                    select(ReviewSession.created_at, ReviewSession.id).where(
                        ReviewSession.org_id == organization_id,
                        ReviewSession.project_id == project_id,
                        ReviewSession.id == cursor,
                    )
                )
            ).one_or_none()
            if boundary is None:
                return [], None
            statement = statement.where(
                or_(
                    ReviewSession.created_at < boundary.created_at,
                    (
                        (ReviewSession.created_at == boundary.created_at)
                        & (ReviewSession.id < boundary.id)
                    ),
                )
            )
        rows = list(
            (
                await session.execute(
                    statement.order_by(
                        ReviewSession.created_at.desc(), ReviewSession.id.desc()
                    ).limit(limit + 1)
                )
            ).scalars()
        )
        has_more = len(rows) > limit
        items = rows[:limit]
        return items, str(items[-1].id) if has_more and items else None

    async def review_projection(
        self, session: AsyncSession, review: ReviewSession
    ) -> ReviewProjection:
        return (await self.review_projections(session, [review]))[0]

    async def review_projections(
        self, session: AsyncSession, reviews: list[ReviewSession]
    ) -> list[ReviewProjection]:
        if not reviews:
            return []
        review_ids = [review.id for review in reviews]
        assignee_rows = (
            await session.execute(
                select(ReviewSessionAssignee, Profile)
                .join(Profile, Profile.id == ReviewSessionAssignee.user_id)
                .where(ReviewSessionAssignee.session_id.in_(review_ids))
                .order_by(
                    ReviewSessionAssignee.session_id,
                    Profile.full_name,
                    Profile.email,
                    Profile.id,
                )
            )
        ).all()
        decisions = list(
            (
                await session.execute(
                    select(ReviewDecision).where(
                        ReviewDecision.review_session_id.in_(review_ids)
                    )
                )
            ).scalars()
        )
        decision_profiles: dict[UUID, Profile] = {}
        decided_by_ids = {
            decision.decided_by
            for decision in decisions
            if decision.decided_by is not None
        }
        if decided_by_ids:
            decision_profiles = {
                profile.id: profile
                for profile in (
                    await session.execute(
                        select(Profile).where(Profile.id.in_(decided_by_ids))
                    )
                ).scalars()
            }
        feedback_counts = {
            review_id: int(count)
            for review_id, count in (
                await session.execute(
                    select(Thread.review_session_id, func.count(Thread.id))
                    .where(Thread.review_session_id.in_(review_ids))
                    .group_by(Thread.review_session_id)
                )
            ).all()
            if review_id is not None
        }

        participants: dict[UUID, dict[str, list[UserProjection]]] = defaultdict(
            lambda: {"reviewer": [], "watcher": []}
        )
        for assignee, profile in assignee_rows:
            participants[assignee.session_id][assignee.responsibility].append(
                self.user_projection(profile)
            )
        decision_by_review = {
            decision.review_session_id: self.decision_projection(
                decision,
                decision_profiles.get(decision.decided_by)
                if decision.decided_by is not None
                else None,
            )
            for decision in decisions
        }
        return [
            ReviewProjection(
                id=review.id,
                project_id=review.project_id,
                checkin_id=review.checkin_id,
                title=review.title,
                session_type=review.session_type,
                status=review.status,
                created_by=review.created_by,
                requested_at=review.requested_at,
                due_at=review.due_at,
                context_note=review.context_note,
                engineering_context=review.engineering_context,
                closed_at=review.closed_at,
                created_at=review.created_at,
                updated_at=review.updated_at,
                assignees=participants[review.id]["reviewer"],
                reviewers=participants[review.id]["reviewer"],
                watchers=participants[review.id]["watcher"],
                decision=decision_by_review.get(review.id),
                feedback_count=feedback_counts.get(review.id, 0),
            )
            for review in reviews
        ]

    @staticmethod
    async def assignee_entries(
        session: AsyncSession,
        review: ReviewSession,
    ) -> tuple[list[ReviewParticipantEntry], list[ReviewParticipantEntry]]:
        if review.project_id is None:
            return [], []
        rows = (
            await session.execute(
                select(
                    ReviewSessionAssignee,
                    Profile,
                    OrganizationMember,
                )
                .join(Profile, Profile.id == ReviewSessionAssignee.user_id)
                .outerjoin(
                    OrganizationMember,
                    (OrganizationMember.user_id == Profile.id)
                    & (OrganizationMember.org_id == review.org_id),
                )
                .where(ReviewSessionAssignee.session_id == review.id)
                .order_by(
                    ReviewSessionAssignee.completed_at.asc().nullsfirst(),
                    Profile.full_name,
                    Profile.email,
                )
            )
        ).all()
        reviewers: list[ReviewParticipantEntry] = []
        watchers: list[ReviewParticipantEntry] = []
        for assignee, profile, org_member in rows:
            org_role = org_member.role_key if org_member is not None else None
            entry = ReviewParticipantEntry(
                user_id=profile.id,
                email=profile.email,
                full_name=profile.full_name,
                avatar_url=profile.avatar_url,
                created_at=profile.created_at,
                kind="internal" if org_member is not None else "external",
                role_key=org_role,
                effective_project_role_key=org_role,
                # Flat org (R17): no explicit project role; every role is the org's.
                explicit_project_role_key=None,
                org_role_key=org_role,
                project_role_source="org_derived",
                assigned_at=assignee.assigned_at,
                completed_at=assignee.completed_at,
            )
            (reviewers if assignee.responsibility == "reviewer" else watchers).append(
                entry
            )
        return reviewers, watchers

    @staticmethod
    async def package_files(
        session: AsyncSession, review: ReviewSession
    ) -> list[PackageFile]:
        if review.checkin_id is None:
            return []
        rows = (
            await session.execute(
                select(CheckinFile, FileVersion, ProjectFile)
                .join(Checkin, Checkin.id == CheckinFile.checkin_id)
                .join(FileVersion, FileVersion.id == CheckinFile.file_version_id)
                .join(ProjectFile, ProjectFile.id == FileVersion.file_id)
                .where(CheckinFile.checkin_id == review.checkin_id)
                .order_by(
                    case(
                        (CheckinFile.role == "model", 0),
                        (CheckinFile.role == "drawing", 1),
                        else_=2,
                    ),
                    func.lower(ProjectFile.name),
                    ProjectFile.id,
                    FileVersion.id,
                )
            )
        ).all()
        version_ids = [version.id for _member, version, _file in rows]
        labels = await ReviewRepository.version_labels(session, version_ids)
        result: list[PackageFile] = []
        for member, version, file in rows:
            identity = labels.get(version.id)
            result.append(
                PackageFile(
                    member, version, file,
                    version_label=identity.label if identity else None,
                    version_node_kind=identity.kind if identity else None,
                    version_node_state=identity.state if identity else None,
                )
            )
        return result

    @staticmethod
    async def version_labels(
        session: AsyncSession, file_version_ids: list[UUID]
    ) -> dict[UUID, VersionLabel]:
        if not file_version_ids:
            return {}
        release_rows = (
            await session.execute(
                select(
                    CheckinFile.file_version_id,
                    Node,
                )
                .join(Node, Node.promoted_checkin_id == CheckinFile.checkin_id)
                .join(Part, Part.id == Node.part_id)
                .join(FileVersion, FileVersion.id == CheckinFile.file_version_id)
                .join(ProjectFile, ProjectFile.id == FileVersion.file_id)
                .where(
                    CheckinFile.file_version_id.in_(file_version_ids),
                    Node.org_id == CheckinFile.org_id,
                    Part.org_id == CheckinFile.org_id,
                    FileVersion.org_id == CheckinFile.org_id,
                    ProjectFile.org_id == CheckinFile.org_id,
                    ProjectFile.project_id == Part.project_id,
                    Node.kind == "release",
                )
            )
        ).all()
        change_rows = (
            await session.execute(
                select(CheckinFile.file_version_id, Node)
                .join(Checkin, Checkin.id == CheckinFile.checkin_id)
                .join(Node, Node.id == Checkin.node_id)
                .join(Part, Part.id == Node.part_id)
                .join(FileVersion, FileVersion.id == CheckinFile.file_version_id)
                .join(ProjectFile, ProjectFile.id == FileVersion.file_id)
                .where(
                    CheckinFile.file_version_id.in_(file_version_ids),
                    Checkin.org_id == CheckinFile.org_id,
                    Node.org_id == CheckinFile.org_id,
                    Part.org_id == CheckinFile.org_id,
                    FileVersion.org_id == CheckinFile.org_id,
                    ProjectFile.org_id == CheckinFile.org_id,
                    ProjectFile.project_id == Part.project_id,
                    Node.kind == "change",
                )
            )
        ).all()
        candidates: dict[UUID, list[Node]] = defaultdict(list)
        for file_version_id, node in [*release_rows, *change_rows]:
            candidates[file_version_id].append(node)
        current_release_ids = await VersionRepository.current_release_ids(
            session,
            {node.part_id for nodes in candidates.values() for node in nodes},
        )
        labels: dict[UUID, VersionLabel] = {}
        for file_version_id, nodes in candidates.items():
            preferred = VersionRepository.preferred_node(nodes, current_release_ids)
            if preferred.kind == "release":
                label = release_display_label(preferred.revision_number)
                state = "current" if preferred.id in current_release_ids else "superseded"
            else:
                label = preferred.label
                state = preferred.change_state
            labels[file_version_id] = VersionLabel(
                label=label,
                kind=preferred.kind,
                state=state,
            )
        return labels

    @staticmethod
    async def unresolved_snapshot(
        session: AsyncSession, review: ReviewSession
    ) -> ReviewUnresolvedIssueSnapshot:
        package_versions = select(CheckinFile.file_version_id).where(
            CheckinFile.checkin_id == review.checkin_id
        )
        rows = (
            await session.execute(
                select(
                    DfmThreadDetail.workflow_status,
                    DfmThreadDetail.priority,
                    func.count(Thread.id),
                )
                .join(Thread, Thread.id == DfmThreadDetail.thread_id)
                .where(
                    DfmThreadDetail.workflow_status.not_in(("resolved", "closed")),
                    or_(
                        Thread.review_session_id == review.id,
                        (
                            Thread.review_session_id.is_(None)
                            & Thread.file_version_id.in_(package_versions)
                        ),
                    ),
                )
                .group_by(
                    DfmThreadDetail.workflow_status,
                    DfmThreadDetail.priority,
                )
                .order_by(
                    DfmThreadDetail.workflow_status,
                    DfmThreadDetail.priority,
                )
            )
        ).all()
        by_status: Counter[str] = Counter()
        by_priority: Counter[str] = Counter()
        combinations: list[dict[str, Any]] = []
        total = 0
        for status, priority, count in rows:
            amount = int(count)
            total += amount
            by_status[str(status)] += amount
            by_priority[str(priority)] += amount
            combinations.append(
                {
                    "workflow_status": str(status),
                    "priority": str(priority),
                    "count": amount,
                }
            )
        return ReviewUnresolvedIssueSnapshot(
            total=total,
            by_status=dict(sorted(by_status.items())),
            by_priority=dict(sorted(by_priority.items())),
            by_status_priority=combinations,
        )

    @staticmethod
    async def configuration(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
    ) -> ReviewConfigurationProjection:
        milestones = list(
            (
                await session.execute(
                    select(Milestone)
                    .where(
                        Milestone.org_id == organization_id,
                        Milestone.project_id == project_id,
                        Milestone.code.not_in(("TOOL", "DFM")),
                    )
                    .order_by(Milestone.sort_order, Milestone.id)
                )
            ).scalars()
        )
        milestone_ids = [milestone.id for milestone in milestones]
        sub_milestones = (
            list(
                (
                    await session.execute(
                        select(SubMilestone)
                        .where(SubMilestone.milestone_id.in_(milestone_ids))
                        .order_by(SubMilestone.code, SubMilestone.id)
                    )
                ).scalars()
            )
            if milestone_ids
            else []
        )
        sub_milestone_ids = [item.id for item in sub_milestones]
        checks = (
            list(
                (
                    await session.execute(
                        select(MilestoneCheck)
                        .where(
                            MilestoneCheck.sub_milestone_id.in_(sub_milestone_ids)
                        )
                        .order_by(MilestoneCheck.id)
                    )
                ).scalars()
            )
            if sub_milestone_ids
            else []
        )
        checks_by_sub_milestone: dict[
            UUID, list[MilestoneCheckProjection]
        ] = defaultdict(list)
        for check in checks:
            checks_by_sub_milestone[check.sub_milestone_id].append(
                MilestoneCheckProjection(
                    id=check.id,
                    sub_milestone_id=check.sub_milestone_id,
                    label=check.label,
                    completed=check.completed,
                )
            )
        sub_milestones_by_milestone: dict[
            UUID, list[SubMilestoneProjection]
        ] = defaultdict(list)
        for sub_milestone in sub_milestones:
            sub_milestones_by_milestone[sub_milestone.milestone_id].append(
                SubMilestoneProjection(
                    id=sub_milestone.id,
                    milestone_id=sub_milestone.milestone_id,
                    code=sub_milestone.code,
                    label=sub_milestone.label,
                    status=sub_milestone.status,
                    started=(
                        sub_milestone.started.isoformat()
                        if sub_milestone.started is not None
                        else None
                    ),
                    target=(
                        sub_milestone.target.isoformat()
                        if sub_milestone.target is not None
                        else None
                    ),
                    owner=sub_milestone.owner,
                    checks=checks_by_sub_milestone[sub_milestone.id],
                )
            )
        return ReviewConfigurationProjection(
            project_id=project_id,
            milestones=[
                MilestoneProjection(
                    id=milestone.id,
                    project_id=milestone.project_id,
                    code=milestone.code,
                    label=milestone.label,
                    status=milestone.status,
                    sort_order=milestone.sort_order,
                    sub_milestones=sub_milestones_by_milestone[milestone.id],
                )
                for milestone in milestones
            ],
            etag='"pending"',
        )

    @staticmethod
    def user_projection(profile: Profile) -> UserProjection:
        return UserProjection(
            id=profile.id,
            email=profile.email,
            full_name=profile.full_name,
            avatar_url=profile.avatar_url,
            created_at=profile.created_at,
        )

    @staticmethod
    def decision_projection(
        decision: ReviewDecision,
        profile: Profile | None = None,
    ) -> ReviewDecisionProjection:
        return ReviewDecisionProjection(
            id=decision.id,
            review_session_id=decision.review_session_id,
            project_id=decision.project_id,
            checkin_id=decision.checkin_id,
            decided_by=decision.decided_by,
            decided_at=decision.decided_at,
            outcome=decision.outcome,
            decision_note=decision.decision_note,
            unresolved_issue_snapshot=decision.unresolved_issue_snapshot,
            unresolved_issue_acknowledged=decision.unresolved_issue_acknowledged,
            created_at=decision.created_at,
            updated_at=decision.updated_at,
            decided_by_user=(
                ReviewRepository.user_projection(profile)
                if profile is not None
                else None
            ),
        )
