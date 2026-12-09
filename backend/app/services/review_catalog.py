from __future__ import annotations

import hashlib
import json
import re
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any, TypeVar
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.engine import PolicyOutcome
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.authorization.registry import (
    DEFAULT_POLICY_REGISTRY,
    PolicyRegistry,
    PolicyScope,
)
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.collaboration import DfmThreadDetail, Thread
from app.models.files import Checkin, Node, Part
from app.models.reviews import (
    MilestoneCheck,
    Milestone,
    ReviewDecision,
    ReviewSession,
    ReviewSessionAssignee,
    SubMilestone,
)
from app.models.tenancy import Profile
from app.repositories.organization_project import (
    LoadedProjectPolicy,
    OrganizationProjectRepository,
)
from app.repositories.reviews import ReviewRepository
from app.schemas.reviews import (
    CompleteReviewerCommand,
    FinalizeDecisionCommand,
    ReviewCompletionSummary,
    ReviewConfigurationProjection,
    ReviewFeedbackProjection,
    ReviewPage,
    ReviewProjection,
    ReviewStatus,
    ReviewWorkspaceCapabilities,
    ReviewWorkspaceParticipants,
    ReviewWorkspaceProjection,
    ReviewCheckinProjection,
    SetMilestoneCheckCommand,
)


logger = OperationalLogger(__name__)


_INTENT_KEY = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_Projection = TypeVar("_Projection", bound=BaseModel)

_ENQUEUE_REVISION_PROCESSING = text(
    """
    insert into public.processing_jobs (
      org_id, project_id, file_version_id, status, operation_id,
      idempotency_key, request_fingerprint, requested_by_user_id
    ) values (
      cast(:org_id as uuid), cast(:project_id as uuid),
      cast(:file_version_id as uuid), 'queued', cast(:operation_id as uuid),
      :idempotency_key, :request_fingerprint, cast(:user_id as uuid)
    )
    on conflict (file_version_id)
      where status in ('queued', 'processing')
    do nothing
    """
)


def _canonical_json(value: dict[str, Any]) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )


def _fingerprint(
    command: str,
    resource: dict[str, str],
    payload: dict[str, Any],
) -> str:
    canonical = _canonical_json(
        {"command": command, "resource": resource, "payload": payload}
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _validate_intent(value: str) -> str:
    candidate = value.strip()
    if not _INTENT_KEY.fullmatch(candidate):
        raise VersionedApiError(
            400,
            "INVALID_IDEMPOTENCY_KEY",
            "Idempotency-Key must be 1-128 letters, numbers, dots, colons, underscores, or dashes.",
        )
    return candidate


def _database_message(error: DBAPIError) -> str:
    return str(getattr(error, "orig", None) or "").lower()


def _map_failure(error: DBAPIError) -> VersionedApiError:
    message = _database_message(error)
    sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
    if "idempotency" in message or "review_command_receipts_pkey" in message:
        return VersionedApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "That command key was already used for a different request.",
        )
    if sqlstate in {"40001", "40P01", "55P03", "57014"}:
        return VersionedApiError(
            409,
            "REVIEW_STALE",
            "The review changed while this request was being processed. Refresh and retry.",
        )
    if sqlstate == "23505":
        return VersionedApiError(
            409,
            "REVIEW_ALREADY_ACTIVE",
            "This check-in already has an active or historical review.",
        )
    if sqlstate in {"23503", "P0002"} or "not found" in message:
        return VersionedApiError(
            404,
            "RESOURCE_NOT_FOUND",
            "The requested review resource was not found.",
        )
    if sqlstate in {"22023", "23514"}:
        return VersionedApiError(
            422,
            "CHECKIN_REVIEW_INVALID",
            "The selected check-in is no longer valid for review.",
        )
    return VersionedApiError(
        409,
        "REVIEW_STATE_CONFLICT",
        "The review request conflicts with its current state.",
    )


class RepositoryReviewService:
    """Backend-policy owner for check-in reviews and their decision lifecycle."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: ReviewRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY,
    ) -> None:
        self._database = database
        self._repository = repository or ReviewRepository()
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository(registry)
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._registry = registry

    async def _run(self, principal: InteractiveUserPrincipal, operation: Any) -> Any:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "REVIEW_UNAVAILABLE",
                "Review services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_failure(error) from error

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        organization_id = principal.requested_org_id
        if organization_id is None:
            raise VersionedApiError(
                403,
                "ORG_CONTEXT_NOT_AVAILABLE",
                "Select an organization before accessing reviews.",
            )
        return organization_id

    async def _allowed(
        self,
        session: AsyncSession,
        policy: LoadedProjectPolicy,
        action_key: str,
    ) -> bool:
        decision = await self._authorizer.evaluate_in_transaction(
            session,
            replace(policy.request, action_key=action_key),
        )
        return decision.outcome is PolicyOutcome.ALLOW

    async def _project_policy(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        *action_keys: str,
        lock: bool = False,
        allow_empty: bool = False,
    ) -> LoadedProjectPolicy | None:
        # Review packages, assignees, and configuration are project-wide and
        # may combine files outside the shared subtree.
        if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
            if allow_empty:
                return None
            raise VersionedApiError(403, "review_scope_forbidden", "Reviews are unavailable for shared-node access.")
        primary_action = action_keys[0]
        policy = await self._organization_projects.load_project_policy(
            session,
            principal,
            project_id,
            primary_action,
            lock=lock,
        )
        # Commands remain member-only, including completing an old reviewer
        # assignment.
        if lock and policy.membership is None:
            if allow_empty:
                return None
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "The requested review resource was not found."
            )
        for action_key in action_keys:
            if await self._allowed(session, policy, action_key):
                return policy
        if allow_empty:
            return None
        require_allowed(
            await self._authorizer.evaluate_in_transaction(
                session,
                replace(policy.request, action_key=primary_action),
            )
        )
        raise AssertionError("unreachable")

    async def part_checkin_summaries(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        checkin_ids: list[UUID],
    ) -> dict[UUID, dict[str, Any]] | None:
        """Optional internal review enrichment; ordinary Part reads stay available."""
        if not checkin_ids:
            return {}
        policy = await self._project_policy(
            session, principal, project_id, "reviews.read", allow_empty=True,
        )
        if policy is None:
            return None
        return await self._repository.checkin_summaries(
            session,
            organization_id=self._active_org(principal),
            project_id=project_id,
            checkin_ids=checkin_ids,
        )

    async def _review_policy(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        review_id: UUID,
        action_key: str = "reviews.read",
        *,
        lock: bool = False,
    ) -> tuple[ReviewSession, LoadedProjectPolicy]:
        review = await self._repository.review(
            session, self._active_org(principal), review_id
        )
        if review is None or review.project_id is None:
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "The requested review resource was not found."
            )
        policy = await self._project_policy(
            session,
            principal,
            review.project_id,
            action_key,
            lock=lock,
        )
        assert policy is not None
        return review, policy

    @staticmethod
    def _configuration_etag(
        configuration: ReviewConfigurationProjection,
    ) -> ReviewConfigurationProjection:
        payload = configuration.model_dump(mode="json")
        payload.pop("etag", None)
        digest = hashlib.sha256(_canonical_json(payload).encode("utf-8")).hexdigest()
        return configuration.model_copy(update={"etag": f'"{digest}"'})

    async def _replay(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        command_kind: str,
        idempotency_key: str,
        request_hash: str,
        projection: type[_Projection],
    ) -> _Projection | None:
        await self._repository.lock_command(
            session,
            principal.user_id,
            command_kind,
            idempotency_key,
        )
        receipt = await self._repository.receipt(
            session,
            principal.user_id,
            command_kind,
            idempotency_key,
        )
        if receipt is None:
            return None
        if receipt.request_hash != request_hash:
            raise VersionedApiError(
                409,
                "IDEMPOTENCY_CONFLICT",
                "That command key was already used for a different request.",
            )
        return projection.model_validate(receipt.result)

    async def list_reviews(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        status: ReviewStatus | None,
        cursor: str | None,
        limit: int,
    ) -> ReviewPage:
        try:
            cursor_id = UUID(cursor) if cursor else None
        except ValueError as error:
            raise VersionedApiError(
                422, "INVALID_CURSOR", "The review cursor is invalid."
            ) from error

        async def operation(session: AsyncSession) -> ReviewPage:
            await self._project_policy(
                session, principal, project_id, "reviews.read"
            )
            reviews, next_cursor = await self._repository.project_reviews(
                session,
                self._active_org(principal),
                project_id,
                status=status,
                cursor=cursor_id,
                limit=limit,
            )
            return ReviewPage(
                items=await self._repository.review_projections(session, reviews),
                next_cursor=next_cursor,
            )

        return await self._run(principal, operation)

    async def get_review(
        self,
        principal: InteractiveUserPrincipal,
        *,
        review_id: UUID,
    ) -> ReviewProjection:
        async def operation(session: AsyncSession) -> ReviewProjection:
            review, _ = await self._review_policy(session, principal, review_id)
            return await self._repository.review_projection(session, review)

        return await self._run(principal, operation)

    async def get_configuration(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> ReviewConfigurationProjection:
        async def operation(session: AsyncSession) -> ReviewConfigurationProjection:
            await self._project_policy(
                session,
                principal,
                project_id,
                "project.read",
                "reviews.read",
            )
            configuration = await self._repository.configuration(
                session, self._active_org(principal), project_id
            )
            return self._configuration_etag(configuration)

        return await self._run(principal, operation)

    async def complete_reviewer(
        self,
        principal: InteractiveUserPrincipal,
        *,
        review_id: UUID,
        command: CompleteReviewerCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> ReviewProjection:
        intent = _validate_intent(idempotency_key)
        payload = command.model_dump(mode="json", exclude_none=False)
        request_hash = _fingerprint(
            "complete_reviewer", {"review_id": str(review_id)}, payload
        )

        async def operation(session: AsyncSession) -> ReviewProjection:
            initial, policy = await self._review_policy(
                session, principal, review_id, lock=True
            )
            await activate_app_request_executor(session)
            replay = await self._replay(
                session,
                principal,
                command_kind="review.complete",
                idempotency_key=intent,
                request_hash=request_hash,
                projection=ReviewProjection,
            )
            if replay is not None:
                return replay
            review = await self._repository.review(
                session, initial.org_id, review_id, lock=True
            )
            if review is None or review.project_id != initial.project_id:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The review was not found."
                )
            if review.status == "closed" or await self._decision_exists(session, review.id):
                raise VersionedApiError(
                    409,
                    "REVIEW_ALREADY_TERMINAL",
                    "This review is already complete.",
                )
            assignment = (
                await session.execute(
                    select(ReviewSessionAssignee)
                    .where(
                        ReviewSessionAssignee.session_id == review.id,
                        ReviewSessionAssignee.user_id == principal.user_id,
                        ReviewSessionAssignee.responsibility == "reviewer",
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if assignment is None:
                raise VersionedApiError(
                    403,
                    "REVIEWER_NOT_ASSIGNED",
                    "Only an assigned reviewer can complete this review.",
                )
            if assignment.completed_at is not None:
                raise VersionedApiError(
                    409,
                    "REVIEWER_ALREADY_COMPLETED",
                    "Your review input is already complete.",
                )
            await self._repository.set_operation_id(session, operation_id)
            completed_at = datetime.now(UTC)
            assignment.completed_at = completed_at
            await session.flush()
            incomplete = int(
                (
                    await session.execute(
                        select(func.count(ReviewSessionAssignee.user_id)).where(
                            ReviewSessionAssignee.session_id == review.id,
                            ReviewSessionAssignee.responsibility == "reviewer",
                            ReviewSessionAssignee.completed_at.is_(None),
                        )
                    )
                ).scalar_one()
            )
            review.status = "closed" if incomplete == 0 else "in_review"
            if incomplete == 0 and review.closed_at is None:
                review.closed_at = completed_at
            review.updated_at = completed_at
            await session.flush()
            result = await self._repository.review_projection(session, review)
            assert policy.project is not None
            self._repository.add_receipt(
                session,
                actor_id=principal.user_id,
                command_kind="review.complete",
                idempotency_key=intent,
                org_id=review.org_id,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=policy.project.id,
                result=result.model_dump(mode="json"),
            )
            return result

        result = await self._run(principal, operation)
        logger.info(
            "Reviewer completion accepted.",
            event="domain.reviewer_completed",
            organization_id=str(principal.requested_org_id),
            project_id=str(result.project_id),
            review_id=str(result.id),
            operation_id=str(operation_id),
            outcome="accepted",
        )
        return result

    @staticmethod
    async def _decision_exists(session: AsyncSession, review_id: UUID) -> bool:
        return bool(
            (
                await session.execute(
                    select(ReviewDecision.id)
                    .where(ReviewDecision.review_session_id == review_id)
                    .limit(1)
                )
            ).scalar_one_or_none()
        )

    async def finalize_decision(
        self,
        principal: InteractiveUserPrincipal,
        *,
        review_id: UUID,
        command: FinalizeDecisionCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> ReviewProjection:
        intent = _validate_intent(idempotency_key)
        payload = command.model_dump(mode="json", exclude_none=False)
        request_hash = _fingerprint(
            "finalize_review_decision", {"review_id": str(review_id)}, payload
        )

        async def operation(session: AsyncSession) -> ReviewProjection:
            initial, policy = await self._review_policy(
                session, principal, review_id, lock=True
            )
            await activate_app_request_executor(session)
            replay = await self._replay(
                session,
                principal,
                command_kind="review.finalize",
                idempotency_key=intent,
                request_hash=request_hash,
                projection=ReviewProjection,
            )
            if replay is not None:
                return replay
            review = await self._repository.review(
                session, initial.org_id, review_id, lock=True
            )
            if review is None or review.project_id != initial.project_id:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The review was not found."
                )
            decision_owner = await self._allowed(
                session, policy, "project.members.manage"
            ) or (
                review.created_by == principal.user_id
                and await self._allowed(session, policy, "reviews.manage")
            )
            if not decision_owner:
                raise VersionedApiError(
                    403,
                    "REVIEW_ACTION_FORBIDDEN",
                    "You do not have permission to finalize this review.",
                )
            if await self._decision_exists(session, review.id):
                raise VersionedApiError(
                    409,
                    "REVIEW_ALREADY_TERMINAL",
                    "This review already has a final decision.",
                )
            incomplete = int(
                (
                    await session.execute(
                        select(func.count(ReviewSessionAssignee.user_id)).where(
                            ReviewSessionAssignee.session_id == review.id,
                            ReviewSessionAssignee.responsibility == "reviewer",
                            ReviewSessionAssignee.completed_at.is_(None),
                        )
                    )
                ).scalar_one()
            )
            if incomplete > 0:
                raise VersionedApiError(
                    409,
                    "REVIEW_GATE_UNSATISFIED",
                    "All assigned reviewers must complete their input first.",
                )
            note = command.decision_note.strip()
            if not note:
                raise VersionedApiError(
                    422,
                    "REVIEW_DECISION_NOTE_REQUIRED",
                    "A decision note is required.",
                )
            snapshot = await self._repository.unresolved_snapshot(session, review)
            if snapshot.total > 0 and not command.unresolved_issue_acknowledged:
                raise VersionedApiError(
                    409,
                    "REVIEW_GATE_UNSATISFIED",
                    "Acknowledge unresolved review issues before finalizing.",
                )
            await self._repository.set_operation_id(session, operation_id)
            now = datetime.now(UTC)
            session.add(
                ReviewDecision(
                    org_id=review.org_id,
                    review_session_id=review.id,
                    project_id=review.project_id,
                    checkin_id=review.checkin_id,
                    decided_by=principal.user_id,
                    decided_at=now,
                    outcome=command.outcome,
                    decision_note=note,
                    unresolved_issue_snapshot=snapshot.model_dump(mode="json"),
                    unresolved_issue_acknowledged=command.unresolved_issue_acknowledged,
                )
            )
            review.status = "closed"
            review.closed_at = review.closed_at or now
            review.updated_at = now
            await session.flush()
            result = await self._repository.review_projection(session, review)
            assert policy.project is not None
            self._repository.add_receipt(
                session,
                actor_id=principal.user_id,
                command_kind="review.finalize",
                idempotency_key=intent,
                org_id=review.org_id,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=policy.project.id,
                result=result.model_dump(mode="json"),
            )
            return result

        result = await self._run(principal, operation)
        logger.info(
            "Review decision accepted.",
            event="domain.review_decided",
            organization_id=str(principal.requested_org_id),
            project_id=str(result.project_id),
            review_id=str(result.id),
            operation_id=str(operation_id),
            outcome="accepted",
        )
        return result

    async def set_milestone_check(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        milestone_check_id: UUID,
        expected_etag: str,
        command: SetMilestoneCheckCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> ReviewConfigurationProjection:
        intent = _validate_intent(idempotency_key)
        etag = expected_etag.strip()
        if not etag or len(etag) > 256:
            raise VersionedApiError(400, "REVIEW_STALE", "A valid If-Match is required.")
        payload = command.model_dump(mode="json", exclude_none=False)
        request_hash = _fingerprint(
            "set_milestone_check",
            {
                "project_id": str(project_id),
                "milestone_check_id": str(milestone_check_id),
                "expected_etag": etag,
            },
            payload,
        )

        async def operation(session: AsyncSession) -> ReviewConfigurationProjection:
            policy = await self._project_policy(
                session,
                principal,
                project_id,
                "reviews.manage",
                lock=True,
            )
            assert policy is not None and policy.project is not None
            await activate_app_request_executor(session)
            replay = await self._replay(
                session,
                principal,
                command_kind="review.milestone_check",
                idempotency_key=intent,
                request_hash=request_hash,
                projection=ReviewConfigurationProjection,
            )
            if replay is not None:
                return replay
            milestone_check = (
                await session.execute(
                    select(MilestoneCheck)
                    .join(
                        SubMilestone,
                        SubMilestone.id == MilestoneCheck.sub_milestone_id,
                    )
                    .join(Milestone, Milestone.id == SubMilestone.milestone_id)
                    .where(
                        MilestoneCheck.org_id == policy.project.org_id,
                        MilestoneCheck.id == milestone_check_id,
                        Milestone.project_id == project_id,
                    )
                    .with_for_update(of=MilestoneCheck)
                )
            ).scalar_one_or_none()
            if milestone_check is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The milestone check was not found."
                )
            current = self._configuration_etag(
                await self._repository.configuration(
                    session, policy.project.org_id, project_id
                )
            )
            if current.etag != etag:
                raise VersionedApiError(
                    412,
                    "REVIEW_STALE",
                    "The review configuration changed. Refresh and retry.",
                )
            await self._repository.set_operation_id(session, operation_id)
            milestone_check.completed = command.completed
            await session.flush()
            result = self._configuration_etag(
                await self._repository.configuration(
                    session, policy.project.org_id, project_id
                )
            )
            self._repository.add_receipt(
                session,
                actor_id=principal.user_id,
                command_kind="review.milestone_check",
                idempotency_key=intent,
                org_id=policy.project.org_id,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=project_id,
                result=result.model_dump(mode="json"),
            )
            return result

        return await self._run(principal, operation)

    async def get_workspace(
        self,
        principal: InteractiveUserPrincipal,
        *,
        review_id: UUID,
    ) -> ReviewWorkspaceProjection:
        async def operation(session: AsyncSession) -> ReviewWorkspaceProjection:
            review, policy = await self._review_policy(session, principal, review_id)
            assert policy.project is not None
            session_projection = await self._repository.review_projection(
                session, review
            )
            checkin_projection = None
            checkin: Checkin | None = None
            if review.checkin_id is not None:
                checkin_row = (
                    await session.execute(
                        select(Checkin, Node.part_id)
                        .join(
                            Node,
                            (Node.org_id == Checkin.org_id)
                            & (Node.id == Checkin.node_id),
                        )
                        .where(
                            Checkin.org_id == review.org_id,
                            Checkin.id == review.checkin_id,
                        )
                    )
                ).one_or_none()
                checkin = checkin_row[0] if checkin_row is not None else None
                if checkin is not None:
                    checkin_projection = ReviewCheckinProjection(
                        id=checkin.id,
                        node_id=checkin.node_id,
                        part_id=checkin_row[1],
                        seq=checkin.seq,
                        checked_in_by=checkin.checked_in_by,
                        checked_in_at=checkin.checked_in_at,
                        note=checkin.note,
                        proposed_part_number=checkin.proposed_part_number,
                        composite_hash=checkin.composite_hash,
                    )
            package_rows = await self._repository.package_files(session, review)
            package_files = [
                {
                    "checkin_id": row.member.checkin_id,
                    "role": row.member.role,
                    "metadata": {},
                    "file_id": row.file.id,
                    "file_name": row.file.name,
                    "file_type": row.file.file_type,
                    "file_version_id": row.version.id,
                    "version_label": row.version_label,
                    "version_node_kind": row.version_node_kind,
                    "version_node_state": row.version_node_state,
                    "storage_path": row.version.storage_path,
                    "file_size_bytes": row.version.file_size_bytes,
                    "mime_type": row.version.mime_type,
                    "uploaded_by": row.version.uploaded_by,
                    "change_summary": row.version.change_summary,
                    "created_at": row.version.created_at,
                }
                for row in package_rows
            ]
            reviewers, watchers = await self._repository.assignee_entries(
                session, review
            )
            requester = None
            if review.created_by is not None:
                profile = (
                    await session.execute(
                        select(Profile).where(Profile.id == review.created_by)
                    )
                ).scalar_one_or_none()
                if profile is not None:
                    requester = self._repository.user_projection(profile)
            can_manage = await self._allowed(session, policy, "reviews.manage")
            assignment = next(
                (
                    item
                    for item in reviewers
                    if item.user_id == principal.user_id
                ),
                None,
            )
            watcher = any(item.user_id == principal.user_id for item in watchers)
            decision = session_projection.decision
            incomplete_count = sum(
                1 for item in reviewers if item.completed_at is None
            )
            all_complete = incomplete_count == 0
            review_role = (
                "assigned_reviewer"
                if assignment is not None
                else "observer"
                if watcher
                else "requester"
                if review.created_by == principal.user_id
                else "project_observer"
            )
            can_add_feedback = (
                assignment is not None
                and assignment.completed_at is None
                and review.status != "closed"
                and decision is None
                and await self._allowed(session, policy, "threads.write")
            )
            decision_owner = await self._allowed(
                session, policy, "project.members.manage"
            ) or (
                review.created_by == principal.user_id and can_manage
            )
            can_finalize = (
                decision is None
                and review.status == "closed"
                and all_complete
                and decision_owner
            )
            permissions = [
                action.key
                for action in self._registry.actions.values()
                if action.scope is PolicyScope.PROJECT
                and await self._allowed(session, policy, action.key)
            ]
            snapshot = (
                decision.unresolved_issue_snapshot
                if decision is not None
                else await self._repository.unresolved_snapshot(session, review)
            )
            feedback = await self._feedback(session, review.id)
            actor_role = (
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            ).effective_role_key
            return ReviewWorkspaceProjection(
                session=session_projection,
                project={
                    "id": policy.project.id,
                    "org_id": policy.project.org_id,
                    "name": policy.project.name,
                    "description": policy.project.description,
                    "status": policy.project.status,
                    "created_by": policy.project.created_by,
                    "created_at": policy.project.created_at,
                    "updated_at": policy.project.updated_at,
                },
                checkin=checkin_projection,
                package_files=package_files,
                participants=ReviewWorkspaceParticipants(
                    requester=requester,
                    reviewers=reviewers,
                    watchers=watchers,
                ),
                capabilities=ReviewWorkspaceCapabilities(
                    review_role=review_role,
                    project_role_key=actor_role,
                    project_kind="internal",
                    # Flat org (R17): every role comes from the org.
                    project_role_source="org_derived",
                    project_permissions=permissions,
                    can_add_feedback=can_add_feedback,
                    can_complete_review=can_add_feedback,
                    can_manage_review=can_manage,
                    can_finalize_decision=can_finalize,
                    read_only_reason=self._read_only_reason(
                        review,
                        decision is not None,
                        assignment,
                        review_role,
                        actor_role,
                        can_add_feedback,
                    ),
                    decision_owner_reason=self._decision_owner_reason(
                        review,
                        decision is not None,
                        decision_owner,
                        incomplete_count,
                    ),
                ),
                decision=decision,
                unresolved_issue_snapshot=snapshot,
                completion_summary=ReviewCompletionSummary(
                    incomplete_reviewer_count=incomplete_count,
                    all_reviewers_complete=all_complete,
                ),
                feedback=ReviewFeedbackProjection(threads=feedback),
            )

        return await self._run(principal, operation)

    @staticmethod
    async def _feedback(
        session: AsyncSession, review_id: UUID
    ) -> list[dict[str, Any]]:
        rows = (
            await session.execute(
                select(Thread, DfmThreadDetail)
                .outerjoin(DfmThreadDetail, DfmThreadDetail.thread_id == Thread.id)
                .where(Thread.review_session_id == review_id)
                .order_by(Thread.created_at, Thread.id)
            )
        ).all()
        return [
            {
                "id": thread.id,
                "file_version_id": thread.file_version_id,
                "thread_type": thread.thread_type,
                "title": thread.title,
                "status": thread.status,
                "created_by": thread.created_by,
                "created_at": thread.created_at,
                "updated_at": thread.updated_at,
                "dfm": (
                    {
                        "thread_id": detail.thread_id,
                        "category": detail.category,
                        "location_label": detail.location_label,
                        "pin_number": detail.pin_number,
                        "workflow_status": detail.workflow_status,
                        "priority": detail.priority,
                        "tags": detail.tags,
                        "created_at": detail.created_at,
                        "updated_at": detail.updated_at,
                    }
                    if detail is not None
                    else None
                ),
            }
            for thread, detail in rows
        ]

    @staticmethod
    def _read_only_reason(
        review: ReviewSession,
        has_decision: bool,
        assignment: Any,
        review_role: str,
        actor_role: str | None,
        can_add_feedback: bool,
    ) -> str | None:
        if has_decision:
            return (
                "This review has a final decision and is read-only. "
                "Create a new check-in for follow-up work."
            )
        if review.status == "closed":
            return (
                "All assigned review input is complete. This review is read-only "
                "while the decision owner finalizes the outcome."
            )
        if assignment is not None and assignment.completed_at is not None:
            return "You marked your review input complete. The session is read-only for you."
        if can_add_feedback:
            return None
        if review_role == "observer":
            return "Observers can view this review but cannot add feedback."
        if review_role == "requester":
            return "Only assigned reviewers can add feedback in this workspace."
        return "Only assigned reviewers can add feedback in this workspace."

    @staticmethod
    def _decision_owner_reason(
        review: ReviewSession,
        has_decision: bool,
        decision_owner: bool,
        incomplete_count: int,
    ) -> str | None:
        if has_decision:
            return "This review already has a final decision."
        if not decision_owner:
            return "Only the project owner or authorized requester can finalize this review."
        if incomplete_count > 0:
            return "Waiting for all assigned reviewers to complete their input."
        if review.status != "closed":
            return "Review input must be completed before finalization."
        return None
