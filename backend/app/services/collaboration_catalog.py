from __future__ import annotations

import hashlib
import json
import math
from dataclasses import replace
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import PurePosixPath
from typing import Any
from uuid import UUID

from sqlalchemy import delete, func, literal, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError, NoResultFound
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.constants import ASSEMBLY_STEP_SUFFIXES
from app.core.product_analytics import (
    CommentAdded,
    IssueClosed,
    IssueRaised,
    IssueReopened,
    ProductEvent,
    defer_product_event,
    severity_label,
)
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.collaboration import (
    Annotation,
    DfmThreadDetail,
    Task,
    Thread,
    ThreadAttachment,
    ThreadAttachmentDeletion,
    ThreadMention,
    ThreadMessage,
    ThreadRead,
)
from app.models.drafts import Draft, DraftFile
from app.models.files import CheckinFile, FileVersion, Node, Part, ProjectFile, RelatedFileAssociation
from app.models.quick_review_assignment import QuickReviewAssignment
from app.repositories.collaboration import (
    CollaborationRepository,
    IssueListCursorError,
    LoadedThreadPolicy,
    decode_issue_cursor,
    encode_issue_cursor,
    issue_list_scope,
    issue_pin_filter,
    effective_issue_severity,
    pin_target,
)
from app.repositories.activity import (
    append_thread_archive_changed,
    append_thread_status_changed,
    saved_revision_thread_activity_scope,
)
from app.repositories.content_owner import load_content_owner
from app.repositories.drafts import draft_summary, share_memberships
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.reviews import ReviewFeedbackAccess, ReviewRepository
from app.repositories.versions import VersionRepository
from app.schemas.collaboration import (
    ISSUE_PAGE_DEFAULT,
    IssueListFilters, IssuePinScope, IssueSort, PinDimension, PinSeverity, ThreadType,
    AnnotationProjection,
    CarryIssueCommand,
    CloseIssueCommand,
    CollaborationProjection,
    CreateMessageCommand,
    CreateThreadCommand,
    DeleteMarkupCommand,
    DeleteThreadPinCommand,
    EditCommentCommand,
    FollowIssueCommand,
    MarkupCommand,
    MessageProjection,
    OperationReceipt,
    MarkReadCommand,
    PlacePinCommand,
    ProjectIssueCommand,
    PutThreadPinCommand,
    ReadProjection,
    RaiseIssueCommand,
    ThreadBucket,
    ThreadLifecycleCommand,
    ThreadMessagePage,
    TaskProjection,
    ThreadProjection,
    UpdateTaskCommand,
    UpdateThreadCommand,
    CompleteTaskCommand,
    NewTask,
    ReopenTaskCommand,
    issue_kind,
    sent_task_fields,
)
from app.repositories.queue import queue_badge
from app.schemas.queue import QueueMentionClearedV1
from app.services.issue_upload_adoption import prepare_issue_upload_adoption, adopt_issue_uploads
from app.services.inbox_events import append_inbox_changed
from app.services.issue_events import append_issue_changed
from app.services.issue_followers import auto_follow, set_following
from app.services.issue_inbox import (
    announce_issue_deleted,
    write_issue_change,
    write_mentions,
    write_task_owner,
)
from app.services.issue_notifications import enqueue_issue_change, enqueue_mentions, enqueue_task_owner
from app.services.snapshot_access import authorize_snapshot_file
from app.services.quick_review_state import touch_quick_review
from app.services.thread_edit_provenance import (
    stamp_thread_body_edit,
    stamp_thread_edit,
)


# The statuses an Issue reads as closed; a legacy row may hold either.
_CLOSED = ("resolved", "closed")
# The key in a task's `fields` naming the close that scrapped it (R341).
_SCRAPPED_BY_CLOSE = "scrapped_by_close"
# A pin's refusals by file and by position (R325).
_PIN_FILE_LINE = "A pin sits on a model or a drawing."
_PIN_ON_DRAWING_LINE = "A pin on a drawing sits at a page and x, y in percent."
_PIN_ON_MODEL_LINE = "A pin on a model sits at a point on the model, not on a page."
# The highest page an annotation may name (`private.is_valid_annotation_payload`).
_MAX_PIN_PAGE = 10000
# The lab's pin record on a model (cad-lab-port-v2 D7, R4-1A): the geometry `finalizePin` writes
# (kyumi-CAD-lab src/pin-model.js), in the lab's source frame. Kind, severity, author and title
# stay on the Issue. `calloutId` (3.11f, batch-1 R6 13A) is the GD&T callout the Issue was raised
# from: a uuid string, the only link between a callout and its issues; nothing is written to the
# callout, and the link may name a deleted callout (that is what brings the mark back on Undo).
_MODEL_PIN_KEYS = frozenset({"position", "normal", "labelOffset", "headOffset3d", "cameraState", "anchor", "savedCut", "drawings", "calloutId"})
# Kept over a move when the write leaves them out (the lab's `movedPin` carries them unchanged;
# the link to the callout survives a move that leaves it out).
_MODEL_PIN_CARRIED = ("labelOffset", "headOffset3d", "drawings", "calloutId")
# Replaced by a move with what is sent, never carried (a new spot sent without an anchor clears it).
_MODEL_PIN_REPLACED = ("anchor", "savedCut", "cameraState")
# The lab's PIN_TARGETS (src/pin-model.js:46).
_PIN_ANCHOR_TARGETS = frozenset({"face", "edge", "vertex", "centre", "part", "cap"})
_PIN_DRAWINGS_MAX_BYTES = 65_536  # R3-11A
# Reading an Issue reads the caller's unread Inbox items on it, and clearing a mention reads the
# item that mention gave (activity-inbox D6; spec activity-inbox "People manage read state" and
# "Mentions live in the Inbox"). Each answers the ids it read, so only a change is reported.
_READ_ISSUE_ITEMS = text(
    """
    update public.inbox_items set read_at = cast(:now as timestamptz)
    where org_id = cast(:org_id as uuid) and thread_id = cast(:thread_id as uuid)
      and user_id = cast(:user_id as uuid) and read_at is null
    returning id
    """
)
_READ_MENTION_ITEM = text(
    """
    update public.inbox_items set read_at = cast(:now as timestamptz)
    where org_id = cast(:org_id as uuid) and mention_id = cast(:mention_id as uuid)
      and user_id = cast(:user_id as uuid) and read_at is null
    returning id
    """
)


def _inbox_lock(user_id: UUID, thread_id: UUID) -> str:
    """The advisory lock on one person's read state on one Issue (activity-inbox D5). An Issue
    command holds the Issue's row `for update`, but a read and a mention clear hold it only `for
    share`, so after that row they take this lock, under the key the Inbox's own read, unread and
    read-all take too: one person's changes to their mention rows and Inbox items on an Issue then
    run one at a time, each whole. Each locks several of those rows and appends an Inbox event,
    whose aggregate the outbox keeps locked until commit, and the Inbox's own paths need not take
    those locks in a read's order; one at a time, two can never deadlock over them.

    It is not what keeps an aggregate's revisions unbroken: the outbox's
    `domain_event_outbox_serialize_revision` trigger counts each revision under a lock of its own,
    and row locks already order two changes that touch one row. Lock order: the Issue's row, this
    lock, `thread_mentions`, `inbox_items`."""

    return f"inbox:{user_id}:{thread_id}"


def _canonical_uuid(value: Any) -> bool:
    """A uuid string in its canonical 36-character lower-case form: what
    `crypto.randomUUID` makes for a callout and what the API serves as its id.
    A pin's `calloutId` is stored as sent and compared to the callout's id as
    a string, so any other spelling (upper case, braces, a urn) would never
    match and is refused rather than rewritten."""
    if not isinstance(value, str):
        return False
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def _hash_payload(command_kind: str, **payload: Any) -> str:
    serialized = json.dumps(
        {"command": command_kind, **payload},
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def _issue_product_event(thread: Thread, kind: str, actor_user_id: UUID) -> ProductEvent | None:
    """The product event an Issue change reported by `_report` sends (add-product-analytics D3).
    A close is sent by `close_issue`, the one place that knows the Issue was open before."""

    if thread.project_id is None:
        return None
    if kind == "commented":
        return CommentAdded(
            org_id=thread.org_id,
            actor_user_id=actor_user_id,
            project_id=thread.project_id,
            issue_id=thread.id,
        )
    event_type = {"raised": IssueRaised, "reopened": IssueReopened}.get(kind)
    if event_type is None:
        return None
    return event_type(
        org_id=thread.org_id,
        actor_user_id=actor_user_id,
        project_id=thread.project_id,
        issue_id=thread.id,
        issue_type=issue_kind(thread.thread_type),
        severity=severity_label(thread.severity),
    )


def _database_message(error: DBAPIError) -> str:
    return str(getattr(error, "orig", None) or "").lower()


def _map_failure(error: DBAPIError) -> VersionedApiError:
    message = _database_message(error)
    sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
    if "operation" in message and "already" in message:
        return VersionedApiError(
            409,
            "idempotency_conflict",
            "The operation identifier was already used for another request.",
        )
    if "stale" in message or "changed since" in message:
        return VersionedApiError(
            409,
            "thread_stale",
            "The issue changed before this update could be applied.",
        )
    if sqlstate in {"55P03", "57014", "40001", "40P01"}:
        return VersionedApiError(
            409,
            "thread_conflict",
            "The issue is being updated. Please try again.",
        )
    if sqlstate == "23505":
        return VersionedApiError(
            409,
            "thread_conflict",
            "The collaboration request conflicts with a recent change.",
        )
    if sqlstate in {"23503", "P0002"} or "not found" in message:
        return VersionedApiError(404, "resource_not_found", "Resource not found.")
    if sqlstate == "42501" or "permission" in message or "cannot" in message:
        return VersionedApiError(
            403,
            "thread_action_forbidden",
            "You do not have permission for this collaboration action.",
        )
    if sqlstate in {"22023", "23514"}:
        return VersionedApiError(
            422,
            "validation_error",
            "The collaboration request is invalid.",
        )
    return VersionedApiError(
        500,
        "internal_error",
        "The collaboration operation could not be completed.",
    )


def _require_review_feedback_access(
    access: ReviewFeedbackAccess,
    *,
    require_active: bool,
) -> None:
    if access.review is None or not access.is_org_member or not access.file_in_package:
        raise VersionedApiError(404, "resource_not_found", "Resource not found.")
    if access.assignment is None:
        raise VersionedApiError(
            403,
            "review_feedback_forbidden",
            "Only an assigned reviewer can add review feedback.",
        )
    if require_active and (
        access.assignment.completed_at is not None
        or access.decision_exists
        or access.review.status not in {"open", "in_review"}
    ):
        raise VersionedApiError(
            409,
            "review_feedback_closed",
            "This review no longer accepts feedback.",
        )


class RepositoryCollaborationService:
    """Backend-policy owner for the collaboration aggregate."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: CollaborationRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        reviews: ReviewRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._files = files or FileRepository(self._organization_projects)
        self._repository = repository or CollaborationRepository(
            self._organization_projects, self._files
        )
        self._reviews = reviews or ReviewRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def _run(self, principal: InteractiveUserPrincipal, operation: Any) -> Any:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except NoResultFound as error:
            # A row read with `.scalar_one()` went meanwhile (the G3 fix,
            # item 9): the thing asked about is gone, not a fault.
            raise VersionedApiError(404, "resource_not_found", "Resource not found.") from error
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "collaboration_unavailable",
                "Collaboration is temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_failure(error) from error

    async def _authorize_project(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
        guest_scope: bool | dict = False,
    ) -> Any:
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, action_key, lock=lock,
            **({"guest_scope": guest_scope} if guest_scope else {}),
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        return policy

    async def _authorize_thread(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        thread_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
    ) -> LoadedThreadPolicy:
        policy = await self._repository.load_thread_policy(
            session, principal, thread_id, action_key, lock=lock
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        if policy.thread is None:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        return policy

    @staticmethod
    def _deny_archived(thread: Thread) -> None:
        """Central archived-thread freeze: a new user mutation on a frozen
        comment is refused until an authorized restore. Reads, message
        paging, and authorized attachment downloads stay available."""
        if thread.archived_at is not None:
            raise VersionedApiError(
                409,
                "thread_archived",
                "This issue is archived and cannot be changed until it is restored.",
            )

    @staticmethod
    def _require_ordinary_project_thread(thread: Thread) -> None:
        """Archive, restore, and pinned-pin commands target direct ordinary
        project comments only — never QuickReview content."""
        if (
            thread.project_id is None
            or thread.quick_review_item_id is not None
        ):
            raise VersionedApiError(
                422,
                "validation_error",
                "Only an issue of a project supports this action.",
            )

    async def _receipt_result(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        command_kind: str,
        operation_id: UUID,
        request_hash: str,
    ) -> dict[str, Any] | None:
        await self._repository.advisory_lock(
            session, f"collaboration:{principal.user_id}:{command_kind}:{operation_id}"
        )
        receipt = await self._repository.receipt(
            session, principal, command_kind, operation_id
        )
        if receipt is None:
            return None
        if receipt.quick_review_item_id is not None:
            owner = await load_content_owner(
                session, principal, project_id=receipt.project_id,
                quick_review_item_id=receipt.quick_review_item_id,
                action_key="threads.write",
                organization_projects=self._organization_projects,
            )
            require_allowed(await self._authorizer.evaluate_in_transaction(session, owner.request))
        if receipt.request_hash != request_hash:
            raise VersionedApiError(
                409,
                "idempotency_conflict",
                "The operation identifier was already used for another request.",
            )
        return dict(receipt.result)

    async def project_collaboration(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        file_version_id: UUID | None = None,
        part_id: UUID | None = None,
        release_node_id: UUID | None = None,
        review_session_id: UUID | None = None,
        exclude_review_session_ids: tuple[UUID, ...] = (),
        exclude_all_review_sessions: bool = False,
        include_snapshot_threads: bool = False,
        thread_bucket: ThreadBucket | None = None,
        thread_limit: int = ISSUE_PAGE_DEFAULT,
        message_limit: int = 200,
        attachment_limit: int = 100,
        cursor: str | None = None,
        pin_scope: IssuePinScope = "all",
        kinds: tuple[ThreadType, ...] = (),
        severities: tuple[PinSeverity, ...] = (),
        title_query: str = "",
        sort: IssueSort = "default",
        draft_id: UUID | None = None,
        dimension: PinDimension | None = None,
    ) -> CollaborationProjection:
        """One page of a project's Issues in the region's order, and the
        cursor to the next (the orchestrator's wave 2 prep ruling). The list
        is live, not a snapshot: a walk may repeat or miss an Issue whose
        activity changed; the caller drops repeats by id and refetches on
        `issue.changed.v1`. `message_limit` 0 sends each Issue's counts,
        `participants` and `unread` without its comments (the limits report
        ruling: the default stays, callers pass a value)."""

        if (part_id is None) != (release_node_id is None):
            raise VersionedApiError(
                422,
                "validation_error",
                "Part and revision must be provided together.",
            )
        if part_id is not None and review_session_id is not None:
            raise VersionedApiError(
                422,
                "validation_error",
                "A snapshot comment read cannot target a review session.",
            )
        if review_session_id is not None and (
            exclude_review_session_ids or exclude_all_review_sessions
        ):
            raise VersionedApiError(
                422,
                "validation_error",
                "A review session cannot be combined with exclusion filters.",
            )
        if include_snapshot_threads and (
            part_id is not None
            or release_node_id is not None
            or review_session_id is not None
        ):
            raise VersionedApiError(
                422,
                "validation_error",
                "The project comment target index cannot be combined with an exact context.",
            )
        if len(exclude_review_session_ids) > 100:
            raise VersionedApiError(
                422,
                "validation_error",
                "At most 100 review sessions may be excluded.",
            )
        # The viewer list (3.11b): one revision on one file, in three sets (pinned on this file,
        # pinned on an older revision, unpinned), each answer carrying the revision's tab counts.
        # A project file (part_id None) reads the same three sets on the file alone (3.11d). A
        # revision's 3D read has a fourth, `on_drawing` (3.11e): the Issues pinned on this
        # revision's drawing, the "On 2D" row; a project file has one view (CC32), so none.
        exact_pin_file = file_version_id is not None and pin_scope in ("pinned", "unpinned", "older_revision", "on_drawing")
        if (draft_id is not None or dimension is not None) and not exact_pin_file:
            raise VersionedApiError(422, "validation_error", "A viewer target requires an exact file and a viewer pin scope.")
        if pin_scope == "older_revision" and not exact_pin_file:
            raise VersionedApiError(422, "validation_error", "The older-revision set needs an exact file.",
                                    {"field": "pin_scope"})
        if pin_scope == "on_drawing":
            if not exact_pin_file or part_id is None:
                raise VersionedApiError(422, "validation_error", "The on-drawing set needs an exact file of a revision.",
                                        {"field": "pin_scope"})
            if dimension == "2d":
                raise VersionedApiError(422, "validation_error", "The on-drawing set belongs to the 3D viewer's list.",
                                        {"field": "pin_scope"})
        filters = IssueListFilters(
            pin_scope=pin_scope, kinds=tuple(sorted(set(kinds))), severities=tuple(sorted(set(severities))),
            title_query=title_query, sort=sort, dimension=dimension, exact_pin_file=exact_pin_file,
        )
        scope = issue_list_scope(
            org=principal.requested_org_id,
            project=project_id,
            file_version=file_version_id,
            part=part_id,
            release_node=release_node_id,
            review_session=review_session_id,
            excluded=exclude_review_session_ids,
            exclude_all=exclude_all_review_sessions,
            snapshots=include_snapshot_threads,
            bucket=thread_bucket,
            actor=principal.user_id, draft=draft_id, dimension=dimension,
            pin_scope=pin_scope, kinds=filters.kinds, severities=filters.severities,
            title_query=title_query, sort=sort,
        )
        after = None
        if cursor is not None:
            try:
                after = decode_issue_cursor(cursor, scope)
            except IssueListCursorError as error:
                raise VersionedApiError(
                    422,
                    "validation_error",
                    "The issue list cursor is invalid.",
                    details={"reason": error.reason},
                ) from None

        async def operation(session: AsyncSession) -> CollaborationProjection:
            from app.repositories.guest_node_scope import guest_scope
            node_scope = guest_scope(session)
            target = {key: value for key, value in {
                "part_id": part_id, "release_node_id": release_node_id,
                "file_version_id": file_version_id, "draft_id": draft_id,
            }.items() if value is not None}
            if node_scope is not None and review_session_id is not None:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            policy = await self._authorize_project(
                session, principal, project_id, "threads.read",
                **({"guest_scope": target or True} if node_scope is not None else {}),
            )
            snapshot_file_version_ids: tuple[UUID, ...] | None = None
            if part_id is not None and release_node_id is not None:
                # One revision's Issues (R189): its release node, and the files
                # its promoted Check-in holds, none on an empty Rev 1 (R163).
                release = await self._release(
                    session,
                    self._active_org(principal),
                    project_id=project_id,
                    part_id=part_id,
                    release_node_id=release_node_id,
                )
                if exact_pin_file:
                    await self._authorize_viewer_pin_target(
                        session, principal, project_id=project_id, part_id=part_id, release=release,
                        file_version_id=file_version_id, draft_id=draft_id, dimension=dimension,
                        pin_scope=pin_scope,
                    )
                elif file_version_id is not None:
                    await self._revision_file(
                        session,
                        principal,
                        project_id=project_id,
                        part_id=part_id,
                        release=release,
                        file_version_id=file_version_id,
                        action="threads.read",
                    )
                elif release.promoted_checkin_id is None:
                    snapshot_file_version_ids = ()
                else:
                    snapshot = await VersionRepository().exact_snapshot_target(
                        session,
                        self._active_org(principal),
                        project_id=project_id,
                        part_id=part_id,
                        checkin_id=release.promoted_checkin_id,
                    )
                    if snapshot is None or snapshot.project_id != project_id:
                        raise VersionedApiError(
                            404, "resource_not_found", "Resource not found."
                        )
                    visible_file_ids = await self._files.visible_file_ids_for_action(
                        session,
                        principal,
                        policy,
                        candidate_file_ids=tuple(
                            member.file_id for member in snapshot.members
                        ),
                        action_key="threads.read",
                        include_deleted=True,
                    )
                    snapshot_file_version_ids = tuple(
                        member.file_version_id
                        for member in snapshot.members
                        if member.file_id in visible_file_ids
                    )
            elif exact_pin_file:
                # A project file's viewer list (3.11d): the file alone, which the caller may read;
                # no draft, and the dimension must be the file's own view (CC32).
                assert file_version_id is not None
                if draft_id is not None:
                    raise VersionedApiError(422, "validation_error", "A project file has no draft.", {"field": "draft_id"})
                _, file = await self._pin_file_version(session, principal, project_id, file_version_id, "threads.read")
                if dimension is not None and self._file_version_target(file) != ("model" if dimension == "3d" else "drawing"):
                    raise VersionedApiError(422, "validation_error", "The viewer dimension does not match its exact file.", {"field": "dimension"})
            projection, next_key = await self._repository.project_collaboration_projection(
                session,
                principal,
                policy,
                file_version_id=file_version_id,
                part_id=part_id,
                release_node_id=release_node_id,
                review_session_id=review_session_id,
                exclude_review_session_ids=exclude_review_session_ids,
                exclude_all_review_sessions=exclude_all_review_sessions,
                include_snapshot_threads=include_snapshot_threads,
                snapshot_file_version_ids=snapshot_file_version_ids,
                thread_bucket=thread_bucket,
                thread_limit=thread_limit,
                message_limit=message_limit,
                attachment_limit=attachment_limit,
                after=after,
                filters=filters,
                bucket_counts_filters=IssueListFilters(exact_pin_file=True, dimension=dimension) if exact_pin_file else None,
            )
            if next_key is not None:
                projection.next_cursor = encode_issue_cursor(scope, next_key)
            return projection

        return await self._run(principal, operation)

    async def _authorize_viewer_pin_target(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, *,
        project_id: UUID, part_id: UUID, release: Node, file_version_id: UUID,
        draft_id: UUID | None, dimension: PinDimension | None, pin_scope: IssuePinScope | None = None,
    ) -> None:
        statement = select(Thread).where(
            Thread.org_id == self._active_org(principal), Thread.project_id == project_id,
            Thread.part_id == part_id, Thread.release_node_id == release.id,
            Thread.review_session_id.is_(None),
            self._repository._pin_exists(file_version_id, dimension),
        ).order_by(Thread.id).limit(1)
        existing = (await session.execute(statement)).scalar_one_or_none()
        if existing is not None:
            policy = await self._authorize_thread(session, principal, existing.id, "threads.read")
            existing = policy.thread
        _, _, target = await self._pin_file(
            session, principal, part_id=part_id, release=release, file_version_id=file_version_id,
            draft_id=draft_id, existing_thread=existing, action="threads.read",
        )
        if dimension is not None and target != ("model" if dimension == "3d" else "drawing"):
            raise VersionedApiError(422, "validation_error", "The viewer dimension does not match its exact file.", {"field": "dimension"})
        if pin_scope == "on_drawing" and target == "drawing":
            # The file's kind decides, not only a sent dimension: the app reads without one (3.11e
            # review), and a drawing's list has no "On 2D" row.
            raise VersionedApiError(422, "validation_error", "The on-drawing set belongs to the 3D viewer's list.",
                                    {"field": "pin_scope"})

    async def quick_review_collaboration(
        self,
        principal: InteractiveUserPrincipal,
        *,
        quick_review_item_id: UUID,
        thread_limit: int = 500,
        message_limit: int = 200,
        attachment_limit: int = 100,
    ) -> CollaborationProjection:
        async def operation(session: AsyncSession) -> CollaborationProjection:
            owner = await load_content_owner(
                session, principal, project_id=None,
                quick_review_item_id=quick_review_item_id, action_key="threads.read",
                organization_projects=self._organization_projects,
            )
            require_allowed(await self._authorizer.evaluate_in_transaction(session, owner.request))
            threads = list((await session.execute(
                select(Thread).where(
                    Thread.org_id == self._active_org(principal),
                    Thread.quick_review_item_id == quick_review_item_id,
                ).order_by(Thread.created_at, Thread.id).limit(thread_limit)
            )).scalars())
            projections = await self._repository.issue_projections(
                session, None, threads, message_limit=message_limit,
                attachment_limit=attachment_limit,
            )
            return CollaborationProjection(
                project_id=None, quick_review_item_id=quick_review_item_id,
                threads=projections,
                standalone_annotations=[annotation for thread in projections
                    if thread.dfm_detail is None for annotation in thread.annotations],
            )
        return await self._run(principal, operation)

    async def create_quick_review_thread(
        self,
        principal: InteractiveUserPrincipal,
        *,
        quick_review_item_id: UUID,
        command: CreateThreadCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """An Issue raised from Quick Review (R170, R197): a Finding on the
        current revision of the node the item's file is assigned to, at raise
        time. An item not assigned raises none. The Issue's file is the
        revision's version of the item's file when the revision holds it.
        Issues raised before assignment were moved onto the node's revision
        by the assignment."""

        request_hash = _hash_payload(
            "issue.quick_review",
            quick_review_item_id=quick_review_item_id,
            payload=command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            organization_id = self._active_org(principal)
            assignment = (
                await session.execute(
                    select(QuickReviewAssignment).where(
                        QuickReviewAssignment.org_id == organization_id,
                        QuickReviewAssignment.quick_review_item_id == quick_review_item_id,
                    )
                )
            ).scalar_one_or_none()
            if assignment is None:
                # Its owner is told why; anyone else learns nothing.
                owner = await load_content_owner(
                    session, principal, project_id=None,
                    quick_review_item_id=quick_review_item_id, action_key="threads.write",
                    organization_projects=self._organization_projects,
                )
                require_allowed(await self._authorizer.evaluate_in_transaction(session, owner.request))
                raise VersionedApiError(
                    422, "validation_error", "Assign this file to a node to raise issues on it."
                )
            # Assigned, the file is the node's: the Issue is the project's,
            # raised by anyone in the org (R128) under the project's authority.
            part = (
                await session.execute(
                    select(Part).where(
                        Part.org_id == organization_id,
                        Part.id == assignment.part_id,
                        Part.deleted_at.is_(None),
                    )
                )
            ).scalar_one_or_none()
            if part is None:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            sent_file = (
                await session.execute(
                    select(FileVersion.file_id).where(
                        FileVersion.org_id == organization_id,
                        FileVersion.id == command.file_version_id,
                    )
                )
            ).scalar_one_or_none()
            if sent_file != assignment.file_id:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            await self._authorize_project(session, principal, part.project_id, "threads.write")
            await activate_app_request_executor(session)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.quick_review",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._replayed_thread(session, principal, replay)
            await self._authorize_project(
                session, principal, part.project_id, "threads.write", lock=True
            )
            # The node's row `for share` before its current revision is read,
            # so a release lands wholly before or after the raise (the G3
            # fix, item 6).
            current = (
                await session.execute(
                    select(Part.current_release_id)
                    .where(
                        Part.org_id == organization_id,
                        Part.id == part.id,
                        Part.deleted_at.is_(None),
                    )
                    .with_for_update(read=True)
                )
            ).one_or_none()
            if current is None or current.current_release_id is None:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            release = await self._release(
                session,
                organization_id,
                project_id=part.project_id,
                part_id=part.id,
                release_node_id=current.current_release_id,
            )
            file_version_id = None if release.promoted_checkin_id is None else (
                await session.execute(
                    select(CheckinFile.file_version_id)
                    .join(
                        FileVersion,
                        (FileVersion.org_id == CheckinFile.org_id)
                        & (FileVersion.id == CheckinFile.file_version_id),
                    )
                    .where(
                        CheckinFile.org_id == organization_id,
                        CheckinFile.checkin_id == release.promoted_checkin_id,
                        FileVersion.file_id == assignment.file_id,
                    )
                )
            ).scalar_one_or_none()
            if file_version_id is None and command.has_annotation:
                raise VersionedApiError(
                    422,
                    "validation_error",
                    "The node's current revision does not hold this file.",
                )
            thread = await self._insert_issue(
                session,
                principal,
                command,
                operation_id=operation_id,
                project_id=part.project_id,
                quick_review_item_id=None,
                part_id=part.id,
                release_node_id=release.id,
                file_version_id=file_version_id,
            )
            await self._report(session, thread, "raised", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.quick_review",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=part.project_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        try:
            return await self._run(principal, operation)
        except VersionedApiError as error:
            if error.status_code == 404:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.") from error
            raise

    async def get_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        message_limit: int = 200,
        attachment_limit: int = 100,
    ) -> ThreadProjection:
        """One Issue with its tasks, as the side card opens it (21-issues-tasks
        G2 fix, item 13): the list rows carry only their counts."""

        async def operation(session: AsyncSession) -> ThreadProjection:
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.read"
            )
            assert policy.thread is not None
            return await self._repository.issue_projection(
                session,
                policy.thread,
                message_limit=message_limit,
                attachment_limit=attachment_limit,
            )

        return await self._run(principal, operation)

    async def issue_comments(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        after_message_id: UUID | None = None,
        limit: int = 100,
    ) -> ThreadMessagePage:
        async def operation(session: AsyncSession) -> ThreadMessagePage:
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.read"
            )
            assert policy.thread is not None
            return await self._repository.issue_comments_page(
                session,
                policy.thread,
                after_message_id=after_message_id,
                limit=limit,
            )

        return await self._run(principal, operation)

    async def raise_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        revision_number: int,
        command: RaiseIssueCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """Raise an Issue on one revision of a node (R120; contract section
        4.5). The revision is the node's release row with that number, an
        empty Rev 1 included (R163); the Issue is keyed to it and never to a
        check-in or a draft (R25, R211). Anyone in the org raises (R128)."""

        request_hash = _hash_payload(
            "issue.raise",
            part_id=part_id,
            revision_number=revision_number,
            payload=command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            organization_id = self._active_org(principal)
            part = (
                await session.execute(
                    select(Part).where(
                        Part.org_id == organization_id,
                        Part.id == part_id,
                        Part.deleted_at.is_(None),
                    )
                )
            ).scalar_one_or_none()
            if part is None:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            await self._authorize_project(session, principal, part.project_id, "threads.write")
            release = await self._release(
                session,
                organization_id,
                project_id=part.project_id,
                part_id=part.id,
                revision_number=revision_number,
            )
            if command.draft_id is not None:
                raise await self._raise_on_revision(session, organization_id, part, command.draft_id)
            if command.file_version_id is not None:
                await self._revision_file(
                    session,
                    principal,
                    project_id=part.project_id,
                    part_id=part.id,
                    release=release,
                    file_version_id=command.file_version_id,
                    action="threads.write",
                )
            await activate_app_request_executor(session)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.raise",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._replayed_thread(session, principal, replay)
            owner = [command.task.owner_id] if command.task is not None else []
            members = await self._members(session, principal, [*command.mentions, *owner])
            named = self._named(principal, command.mentions, members)
            for owner_id in owner:
                self._require_owner(owner_id, members)
            if command.file_version_id is not None:
                await self._revision_file(
                    session,
                    principal,
                    project_id=part.project_id,
                    part_id=part.id,
                    release=release,
                    file_version_id=command.file_version_id,
                    action="threads.write",
                    lock=True,
                )
            else:
                await self._authorize_project(
                    session, principal, part.project_id, "threads.write", lock=True
                )
            thread = await self._insert_issue(
                session,
                principal,
                command,
                operation_id=operation_id,
                project_id=part.project_id,
                quick_review_item_id=None,
                part_id=part.id,
                release_node_id=release.id,
                file_version_id=command.file_version_id,
            )
            await self._add_mentions(
                session, thread, principal.user_id, named, message_id=None, operation_id=operation_id
            )
            if command.task is not None:
                thread.born_as_task = True
                self._add_task(session, thread, principal.user_id, command.task)
                # A raise never runs `_task_command`: its task's owner follows here, and their
                # Inbox item comes with the raise's (`write_issue_change`).
                await auto_follow(
                    session,
                    org_id=thread.org_id,
                    thread_id=thread.id,
                    user_ids=[command.task.owner_id],
                    source="task_owner",
                )
            await self._report(session, thread, "raised", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.raise",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=part.project_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def create_project_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        command: ProjectIssueCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """An Issue on a project file alone, or review feedback (R108, R170):
        the create `POST /projects/{id}/threads` served, renamed. File-only:
        the file's own `threads.write`. Review feedback: an assigned reviewer
        of an open review whose package holds the file."""

        request_hash = _hash_payload(
            "issue.create", project_id=project_id, payload=command.model_dump(mode="json")
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            organization_id = self._active_org(principal)
            if [user_id for user_id in command.mentions if user_id != principal.user_id]:
                # A mention lands on an Issue's revision (R122, R171); an
                # Issue on a file alone names nobody (21-issues-tasks G2 review).
                raise VersionedApiError(
                    422, "validation_error", "Mentions need an issue on a revision."
                )
            target = await self._files.file_version_target(
                session, organization_id, command.file_version_id
            )
            if target is None or (target.file.project_id, target.file.quick_review_item_id) != (
                project_id,
                None,
            ):
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            if command.review_session_id is None:
                initial = await self._files.load_file_policy(
                    session, principal, target.file.id, "threads.write"
                )
                require_allowed(await self._authorizer.evaluate_in_transaction(session, initial.request))
            else:
                _require_review_feedback_access(
                    await self._reviews.feedback_access(
                        session,
                        organization_id=organization_id,
                        project_id=project_id,
                        review_id=command.review_session_id,
                        user_id=principal.user_id,
                        file_version_id=command.file_version_id,
                    ),
                    require_active=False,
                )
            await activate_app_request_executor(session)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.create",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._replayed_thread(session, principal, replay)
            if command.review_session_id is None:
                locked = await self._files.load_file_policy(
                    session, principal, target.file.id, "threads.write", lock=True
                )
                require_allowed(await self._authorizer.evaluate_in_transaction(session, locked.request))
                if (locked.file.project_id, locked.file.quick_review_item_id) != (project_id, None):
                    raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            else:
                access = await self._reviews.feedback_access(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                    review_id=command.review_session_id,
                    user_id=principal.user_id,
                    file_version_id=command.file_version_id,
                    lock=True,
                )
                _require_review_feedback_access(access, require_active=True)
                await self._reviews.lock_workspace_files(session, [command.file_version_id])
            thread = await self._insert_issue(
                session,
                principal,
                command,
                operation_id=operation_id,
                project_id=project_id,
                quick_review_item_id=None,
                part_id=None,
                release_node_id=None,
                file_version_id=command.file_version_id,
                review_session_id=command.review_session_id,
            )
            await self._report(session, thread, "raised", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.create",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=project_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def place_pin(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        revision_number: int,
        command: PlacePinCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """Publish one complete Issue, pin and ready image set; replay before target checks."""

        request_hash = _hash_payload(
            "issue.pin",
            part_id=part_id,
            revision_number=revision_number,
            payload=command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            organization_id = self._active_org(principal)
            part = (
                await session.execute(
                    select(Part).where(
                        Part.org_id == organization_id,
                        Part.id == part_id,
                        Part.deleted_at.is_(None),
                    )
                )
            ).scalar_one_or_none()
            if part is None:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            await self._authorize_project(session, principal, part.project_id, "threads.write")
            release = await self._release(
                session,
                organization_id,
                project_id=part.project_id,
                part_id=part.id,
                revision_number=revision_number,
            )
            await activate_app_request_executor(session)
            await self._repository.advisory_lock(session, f"project-delete:{part.project_id}")
            await self._authorize_project(
                session, principal, part.project_id, "threads.write", lock=True
            )
            await self._repository.advisory_lock(
                session, f"issue-upload-metadata:{organization_id}:{part.project_id}"
            )
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.pin",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._replayed_thread(session, principal, replay)
            members = await self._members(session, principal, command.mentions)
            named = self._named(principal, command.mentions, members)
            pinned, label, target = await self._pin_file(
                session,
                principal,
                part_id=part.id,
                release=release,
                file_version_id=command.file_version_id,
                draft_id=command.draft_id,
                lock=True,
            )
            placement = self._pin_placement(target, command.position)
            preparation = await prepare_issue_upload_adoption(
                session, principal, repository=self._repository,
                project_id=part.project_id, release_id=release.id,
                target={"part_id": str(part.id), "revision_number": revision_number,
                        "draft_id": str(command.draft_id) if command.draft_id else None,
                        "file_version_id": str(command.file_version_id),
                        "dimension": "2d" if target == "drawing" else "3d"},
                stage_id=command.upload_stage_id, file_ids=command.staged_attachment_ids,
            )
            thread = await self._insert_issue(
                session,
                principal,
                RaiseIssueCommand(
                    thread_type=command.thread_type, title=command.title,
                    body=command.body, severity=command.severity,
                ),
                operation_id=operation_id,
                project_id=part.project_id,
                quick_review_item_id=None,
                part_id=part.id,
                release_node_id=release.id,
                # The Issue's file is its revision's; a draft's file is its
                # pin's alone.
                file_version_id=None if pinned else command.file_version_id,
            )
            thread.pinned_file_version_id = pinned
            session.add(
                Annotation(
                    thread_id=thread.id,
                    file_version_id=command.file_version_id,
                    created_by=principal.user_id,
                    **placement,
                    severity=command.severity,
                    # The pin's own draft tag; `draft_label` on the Issue
                    # stays the send-back Blocker's (G2 fix, item 9).
                    draft_label=label,
                    org_id=thread.org_id,
                )
            )
            adopt_issue_uploads(session, preparation, thread=thread, operation_id=operation_id)
            await self._add_mentions(
                session, thread, principal.user_id, named, message_id=None, operation_id=operation_id
            )
            await self._report(session, thread, "raised", principal.user_id, operation_id)
            await self._report(session, thread, "pin_placed", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.pin",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=part.project_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def _lock_pin_draft(
        self, session: AsyncSession, organization_id: UUID, *, part_id: UUID, draft_id: UUID
    ) -> Draft | None:
        """The node's row `for share`, then the draft's `for update`, before
        any Issue's row, in the order a release and a draft delete take them
        (parts, drafts, threads): a pin on a draft's model waits for either,
        or either waits for it (21-issues-tasks G2 fix, item 7)."""

        await session.execute(
            select(Part.id)
            .where(Part.org_id == organization_id, Part.id == part_id)
            .with_for_update(read=True)
        )
        return (
            await session.execute(
                select(Draft)
                .where(
                    Draft.org_id == organization_id,
                    Draft.id == draft_id,
                    Draft.part_id == part_id,
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()

    async def _pin_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID | None,
        release: Node,
        file_version_id: UUID,
        draft_id: UUID | None,
        lock: bool = False,
        existing_thread: Thread | None = None,
        action: str = "threads.write",
    ) -> tuple[UUID | None, str | None, str]:
        """Where a pin may sit: the model or the drawing the revision holds,
        or the model or the drawing of a live draft of the node from that
        revision, named by `draft_id` (R212, R248, R325). Answers the draft's
        version and its tag ("Draft 2 › 3" or its name) for a draft's file,
        nothing for the revision's own, and which view it is (`model` or
        `drawing`). A related file is 422 "A pin sits on a model or a
        drawing."; a draft deleted or released since it was shown is 409
        `DRAFT_STATE_CONFLICT`; any other version is 422. The draft is read
        under `_lock_pin_draft`'s locks. Callers authorize the exact release
        and, when supplied, existing_thread first. That Issue's same-file pin
        can retain access after draft retirement, with fresh actual-file
        authorization, for either threads.read or threads.write."""

        if existing_thread is not None:
            # Only the same authorized Issue's stored annotation supplies this
            # exception. Retired drafts and removed slots do not erase provenance.
            if (
                existing_thread.org_id != release.org_id
                or existing_thread.part_id != part_id
                or existing_thread.release_node_id != release.id
            ):
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            pins = await self._thread_pin_annotations(session, existing_thread)
            if pins and pins[0].file_version_id == file_version_id:
                await self._authorize_pin_file_version(
                    session, principal, existing_thread.project_id, file_version_id, action
                )
                target = pin_target(pins[0])
                assert target is not None
                return existing_thread.pinned_file_version_id, pins[0].draft_label, target
        if draft_id is not None:
            if part_id is None:
                raise VersionedApiError(422, "validation_error", _PIN_FILE_LINE)
            if action == "threads.read":
                draft = (await session.execute(select(Draft).where(
                    Draft.org_id == release.org_id, Draft.id == draft_id, Draft.part_id == part_id,
                ))).scalar_one_or_none()
            else:
                draft = await self._lock_pin_draft(
                    session, release.org_id, part_id=part_id, draft_id=draft_id
                )
            if draft is not None and draft.from_release_node_id == release.id:
                if draft.deleted_at is not None:
                    # Released or deleted since the viewer showed it.
                    raise VersionedApiError(
                        409, "DRAFT_STATE_CONFLICT", "The draft changed. Refresh and try again."
                    )
                slot = (
                    await session.execute(
                        select(DraftFile.slot).where(
                            DraftFile.org_id == release.org_id,
                            DraftFile.draft_id == draft.id,
                            DraftFile.file_version_id == file_version_id,
                        )
                    )
                ).scalar_one_or_none()
                if slot in ("model", "drawing"):
                    project_id = (await session.execute(select(Part.project_id).where(
                        Part.org_id == release.org_id, Part.id == part_id,
                    ))).scalar_one()
                    await self._authorize_pin_file_version(
                        session, principal, project_id, file_version_id, action
                    )
                    pair = await draft_summary(
                        session, organization_id=release.org_id, draft_id=draft.id
                    )
                    return file_version_id, draft.name or (
                        f"Draft {pair['from_revision']} › {pair['to_revision'] or 'next'}"
                    ), slot
                if slot is not None:
                    raise VersionedApiError(422, "validation_error", _PIN_FILE_LINE)
            # Explicit draft context cannot silently become a release target,
            # even when the exact file version also belongs to that release.
            raise VersionedApiError(
                422, "validation_error",
                "Place the pin on the model or drawing of the specified draft.",
            )
        role = None if release.promoted_checkin_id is None else (
            await session.execute(
                select(CheckinFile.role).where(
                    CheckinFile.org_id == release.org_id,
                    CheckinFile.checkin_id == release.promoted_checkin_id,
                    CheckinFile.file_version_id == file_version_id,
                )
            )
        ).scalar_one_or_none()
        if role is not None:
            if role not in ("model", "drawing"):
                raise VersionedApiError(422, "validation_error", _PIN_FILE_LINE)
            project_id = (
                await session.execute(select(Part.project_id).where(Part.id == release.part_id))
            ).scalar_one()
            await self._revision_file(
                session,
                principal,
                project_id=project_id,
                part_id=release.part_id,
                release=release,
                file_version_id=file_version_id,
                action=action,
                lock=lock,
            )
            return None, None, role
        related = release.promoted_checkin_id is not None and (
            await session.execute(
                select(RelatedFileAssociation.id)
                .where(
                    RelatedFileAssociation.org_id == release.org_id,
                    RelatedFileAssociation.checkin_id == release.promoted_checkin_id,
                    RelatedFileAssociation.file_version_id == file_version_id,
                    RelatedFileAssociation.removed_at.is_(None),
                )
                .limit(1)
            )
        ).first() is not None
        if related:
            # A related file of the revision holds no pin.
            raise VersionedApiError(422, "validation_error", _PIN_FILE_LINE)
        raise VersionedApiError(
            422,
            "validation_error",
            "Place the pin on a file of this revision or on the model or drawing of one of its drafts.",
        )

    async def _authorize_pin_file_version(
        self, session: AsyncSession, principal: InteractiveUserPrincipal,
        project_id: UUID, file_version_id: UUID, action: str,
    ) -> None:
        await self._pin_file_version(session, principal, project_id, file_version_id, action)

    async def _pin_file_version(
        self, session: AsyncSession, principal: InteractiveUserPrincipal,
        project_id: UUID, file_version_id: UUID, action: str,
    ) -> tuple[FileVersion, ProjectFile]:
        """`_authorize_pin_file_version`, answering the version and its file."""
        version = (await session.execute(select(FileVersion).where(
            FileVersion.org_id == self._active_org(principal), FileVersion.id == file_version_id,
        ))).scalar_one_or_none()
        if version is None:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        policy = await self._files.load_file_policy(
            session, principal, version.file_id, action, include_deleted=True,
        )
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        if policy.file is None or policy.file.project_id != project_id:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        return version, policy.file

    @staticmethod
    def _file_version_target(file: ProjectFile) -> str:
        """Which view a project file's version is, with no revision to say (CC32, the app's own
        file typing): a STEP model is `model`, a PDF is `drawing`; anything else is 422."""
        if file.file_type == "cad" and PurePosixPath(file.name).suffix.lower() in ASSEMBLY_STEP_SUFFIXES:
            return "model"
        if file.file_type == "pdf":
            return "drawing"
        raise VersionedApiError(422, "validation_error", _PIN_FILE_LINE)

    async def _own_file_id(self, session: AsyncSession, thread: Thread) -> UUID | None:
        """The file a project Issue on a file alone was raised on."""
        if thread.file_version_id is None:
            return None
        return (await session.execute(select(FileVersion.file_id).where(
            FileVersion.org_id == thread.org_id, FileVersion.id == thread.file_version_id,
        ))).scalar_one_or_none()

    async def _file_issue_pin(
        self, session: AsyncSession, principal: InteractiveUserPrincipal,
        thread: Thread, annotation: Annotation | None, command: PutThreadPinCommand,
    ) -> tuple[UUID | None, str | None, str]:
        """`_pin_file` for a project Issue on a file alone (no revision): the
        pin moves, or is first placed, on any version of the Issue's own file
        (20.6B: a pin on an old or locked revision is saved on that version),
        after a fresh authorization of that version. With no revision to say
        which view the file is, the file's own type decides (CC32): a STEP
        model takes a new `pin_3d` (EK5A, cad-lab-port-v2 D7); a drawing
        still takes no new pin (409 `pin_invalid`); a draft or another file
        is 422."""

        if command.draft_id is not None:
            raise VersionedApiError(
                422, "validation_error", "The pin moves on the issue's own file.",
                {"field": "draft_id"},
            )
        assert thread.project_id is not None
        version, file = await self._pin_file_version(
            session, principal, thread.project_id, command.file_version_id, "threads.write"
        )
        if version.file_id != await self._own_file_id(session, thread):
            raise VersionedApiError(
                422, "validation_error", "The pin moves on the issue's own file.",
                {"field": "file_version_id"},
            )
        if annotation is None:
            if self._file_version_target(file) != "model":
                raise VersionedApiError(
                    409, "pin_invalid", "Only an issue on a revision takes a new pin."
                )
            return thread.pinned_file_version_id, None, "model"
        target = pin_target(annotation)
        assert target is not None
        return thread.pinned_file_version_id, annotation.draft_label, target

    @staticmethod
    def _pin_change_kind(existing: Annotation | None, position: dict[str, Any]) -> str:
        """The `issue.changed.v1` kind of one pin write (cad-lab-port-v2 3.11c; CC23, 31.7A):
        `pin_placed` for an Issue's first pin, `pin_drawings` for a marker-only write that
        carries `drawings` (a stroke added or removed), `pin_moved` for everything else (a new
        spot, a re-pin on another file, a dragged label or head). A removal is `pin_removed`."""
        if existing is None:
            return "pin_placed"
        keys = set(position)
        if keys and "position" not in keys and keys <= set(_MODEL_PIN_CARRIED) and "drawings" in keys:
            return "pin_drawings"
        return "pin_moved"

    @staticmethod
    def _pin_placement(target: str, position: dict[str, Any], existing: Annotation | None = None) -> dict[str, Any]:
        """The pin's row, by the view it sits on (R325): on a model a `pin_3d`
        row with the lab's pin record as sent (cad-lab-port-v2 D7: `position`
        and `normal` required; `labelOffset`, `headOffset3d`, `cameraState`,
        `anchor`, `savedCut`, `drawings` and `calloutId` optional; no other
        key); on a drawing a 2D `pin` row at `{page, x_percent, y_percent}`
        (page 1 to 10000, percents 0 to 100), in the columns DFM's 2D pins
        use, with an optional labelOffset in geometry. A model's placement on
        a drawing, or the reverse, is 422.

        On an existing model pin: a write of only `labelOffset`, `headOffset3d`,
        `drawings` or `calloutId` keeps everything else; a write with a new
        `position` keeps those four when absent and replaces `anchor`,
        `savedCut` and `cameraState` with what is sent (absent means cleared),
        as the lab's `movedPin` does. Inside `anchor`, `savedCut` and
        `drawings` only the shape is checked (R4-1A); the lab owns their
        content. `calloutId` (3.11f, batch-1 R6 13A) must be a uuid string in
        its canonical form, as the lab makes callout ids and the API serves
        them, since the link is compared as a string; whether the callout
        still exists is not checked (R4 7A: the link outlives a deleted
        callout so Undo brings the mark back)."""

        position = dict(position)
        if target == "drawing":
            if set(position) == {"labelOffset"} and existing is not None:
                saved = dict(existing.geometry)
                saved.update(page=existing.page_number, x_percent=float(existing.x_percent), y_percent=float(existing.y_percent))
                position = {**saved, **position}
            elif existing is not None and "labelOffset" not in position and "labelOffset" in existing.geometry:
                position["labelOffset"] = existing.geometry["labelOffset"]
        elif existing is not None and position and "position" not in position and set(position) <= set(_MODEL_PIN_CARRIED):
            # A marker-only write: the saved spot, anchor, cut and camera stay.
            position = {**existing.geometry, **position}
        elif existing is not None:
            for key in _MODEL_PIN_CARRIED:
                if key not in position and key in existing.geometry:
                    position[key] = existing.geometry[key]
            # `_MODEL_PIN_REPLACED` are not carried: a new spot sent without an anchor clears it.

        def number(value: Any, bound: float) -> bool:
            return isinstance(value, (int, float)) and not isinstance(value, bool) and -bound <= value <= bound and math.isfinite(value)

        def vector(value: Any, axes: set[str], bound: float) -> bool:
            return isinstance(value, dict) and set(value) == axes and all(number(item, bound) for item in value.values())

        if "labelOffset" in position and not vector(position["labelOffset"], {"x", "y"}, 10000):
            raise VersionedApiError(422, "validation_error", "The pin label offset is invalid.", {"field": "position.labelOffset"})
        drawing_keys = {"page", "x_percent", "y_percent"}
        if target == "drawing":
            page, x, y = position.get("page"), position.get("x_percent"), position.get("y_percent")

            def percent(value: Any) -> bool:
                return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 100

            if (
                set(position) - {"labelOffset"} != drawing_keys
                or not isinstance(page, int)
                or isinstance(page, bool)
                or not 1 <= page <= _MAX_PIN_PAGE
                or not percent(x)
                or not percent(y)
            ):
                raise VersionedApiError(422, "validation_error", _PIN_ON_DRAWING_LINE)
            # Coordinates stay in columns; only the optional label offset
            # belongs in 2D geometry (`private.is_valid_annotation_payload`).
            return {
                "shape": "pin",
                "page_number": page,
                "x_percent": Decimal(str(x)),
                "y_percent": Decimal(str(y)),
                "geometry": {"labelOffset": position["labelOffset"]} if "labelOffset" in position else {},
            }
        if drawing_keys & set(position):
            raise VersionedApiError(422, "validation_error", _PIN_ON_MODEL_LINE)
        unknown = sorted(set(position) - _MODEL_PIN_KEYS)
        if unknown:
            raise VersionedApiError(422, "validation_error", "The pin carries a field it cannot keep.", {"field": f"position.{unknown[0]}"})
        if not vector(position.get("position"), {"x", "y", "z"}, 1e9) or not vector(position.get("normal"), {"x", "y", "z"}, 1e9):
            raise VersionedApiError(422, "validation_error", "The model pin point or normal is invalid.", {"field": "position"})
        if "headOffset3d" in position and position["headOffset3d"] is not None and not vector(position["headOffset3d"], {"x", "y", "z"}, 1e9):
            raise VersionedApiError(422, "validation_error", "The pin head offset is invalid.", {"field": "position.headOffset3d"})
        if position.get("cameraState") is not None:
            camera = position["cameraState"]
            if (
                not isinstance(camera, dict)
                or set(camera) - {"position", "target", "up", "zoom"}
                or not vector(camera.get("position"), {"x", "y", "z"}, 1e9)
                or not vector(camera.get("target"), {"x", "y", "z"}, 1e9)
                or ("up" in camera and not vector(camera["up"], {"x", "y", "z"}, 1e9))
                or ("zoom" in camera and (not number(camera["zoom"], 1e6) or camera["zoom"] < 1e-6))
            ):
                raise VersionedApiError(422, "validation_error", "The pin camera is invalid.", {"field": "position.cameraState"})
        if position.get("anchor") is not None:
            anchor = position["anchor"]
            if (
                not isinstance(anchor, dict)
                or anchor.get("v") != 1 or isinstance(anchor.get("v"), bool)
                or anchor.get("frame") != "source-mm"
                or anchor.get("target") not in _PIN_ANCHOR_TARGETS
                or not isinstance(anchor.get("partId"), str)
            ):
                raise VersionedApiError(422, "validation_error", "The pin anchor is invalid.", {"field": "position.anchor"})
        if position.get("savedCut") is not None and not isinstance(position["savedCut"], dict):
            raise VersionedApiError(422, "validation_error", "The pin cut is invalid.", {"field": "position.savedCut"})
        if position.get("drawings") is not None:
            drawings = position["drawings"]
            try:
                serialized = json.dumps(drawings, separators=(",", ":"), allow_nan=False) if isinstance(drawings, dict) else None
            except ValueError:
                serialized = None
            if serialized is None or len(serialized.encode("utf-8")) > _PIN_DRAWINGS_MAX_BYTES:
                raise VersionedApiError(422, "validation_error", "The pin drawings are invalid or too large.", {"field": "position.drawings"})
        if "calloutId" in position and not _canonical_uuid(position["calloutId"]):
            raise VersionedApiError(422, "validation_error", "The pin callout id is invalid.", {"field": "position.calloutId"})
        return {"shape": "pin_3d", "page_number": 1, "x_percent": None, "y_percent": None, "geometry": position}

    async def _raise_on_revision(
        self, session: AsyncSession, organization_id: UUID, part: Part, draft_id: UUID
    ) -> VersionedApiError:
        """A raise that names a draft: an Issue belongs to the revision the
        draft came from, never to the draft (R25, R211)."""

        from_revision = (
            await session.execute(
                select(Node.revision_number)
                .join(Draft, (Draft.org_id == Node.org_id) & (Draft.from_release_node_id == Node.id))
                .where(Draft.org_id == organization_id, Draft.id == draft_id, Draft.part_id == part.id)
            )
        ).scalar_one_or_none()
        if from_revision is None:
            # No draft of this node by that id: nothing to name.
            return VersionedApiError(404, "resource_not_found", "Resource not found.")
        return VersionedApiError(
            409,
            "raise_on_revision",
            f"Raise it on Rev {from_revision}.",
            details={"from_revision": from_revision},
        )

    @staticmethod
    async def _release(
        session: AsyncSession,
        organization_id: UUID,
        *,
        project_id: UUID,
        part_id: UUID,
        revision_number: int | None = None,
        release_node_id: UUID | None = None,
    ) -> Node:
        """One released revision of a live node of the project, by number or
        by id; a revision the node does not hold is 404."""

        statement = (
            select(Node)
            .join(Part, (Part.org_id == Node.org_id) & (Part.id == Node.part_id))
            .where(
                Node.org_id == organization_id,
                Node.part_id == part_id,
                Node.kind == "release",
                Part.project_id == project_id,
                Part.deleted_at.is_(None),
            )
        )
        if revision_number is not None:
            statement = statement.where(Node.revision_number == revision_number)
        if release_node_id is not None:
            statement = statement.where(Node.id == release_node_id)
        release = (await session.execute(statement)).scalar_one_or_none()
        if release is None:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        return release

    async def _revision_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        part_id: UUID,
        release: Node,
        file_version_id: UUID,
        action: str,
        lock: bool = False,
    ) -> None:
        """A file the revision holds, which the caller may use: an Issue's
        file is one of its revision's (a draft's model is 21-issues-tasks
        B5's)."""

        if release.promoted_checkin_id is None:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        target = await authorize_snapshot_file(
            session,
            principal,
            part_id=part_id,
            checkin_id=release.promoted_checkin_id,
            file_version_id=file_version_id,
            action=action,
            versions=VersionRepository(),
            files=self._files,
            authorizer=self._authorizer,
            lock=lock,
        )
        if target.file.project_id != project_id:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")

    @staticmethod
    async def _operation(session: AsyncSession, operation_id: UUID) -> None:
        """The operation the collaboration triggers' events carry."""

        await session.execute(
            text("select set_config('request.operation_id', :value, true)"),
            {"value": str(operation_id)},
        )

    async def _replayed_thread(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, replay: dict[str, Any]
    ) -> ThreadProjection:
        thread = (
            await session.execute(
                select(Thread).where(
                    Thread.org_id == self._active_org(principal),
                    Thread.id == UUID(str(replay["thread_id"])),
                )
            )
        ).scalar_one_or_none()
        if thread is None:
            raise VersionedApiError(
                409,
                "thread_not_reconciled",
                "The raised issue could not be reconciled.",
            )
        return await self._repository.issue_projection(session, thread)

    async def _insert_issue(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        command: RaiseIssueCommand | CreateThreadCommand | ProjectIssueCommand,
        *,
        operation_id: UUID,
        project_id: UUID | None,
        quick_review_item_id: UUID | None,
        part_id: UUID | None,
        release_node_id: UUID | None,
        file_version_id: UUID | None,
        review_session_id: UUID | None = None,
    ) -> Thread:
        """The rows a raise writes: the thread, its first comment, its
        annotation and its DFM detail. Keyed to the revision's release node
        and never a check-in (contract section 2.2)."""

        detail_requested = any(
            (
                command.priority is not None,
                command.category is not None,
                command.location_label is not None,
                command.pin_number is not None,
            )
        )
        pin_number = command.pin_number
        if detail_requested and pin_number is None:
            # DFM numbers its items per file, or per revision for an Issue
            # with no file.
            scope = (
                f"dfm-pin-number:{project_id}:{file_version_id}"
                if file_version_id is not None
                else f"dfm-pin-number:{project_id}:{part_id}:{release_node_id}"
            )
            await self._repository.advisory_lock(session, scope)
            numbered = select(func.coalesce(func.max(DfmThreadDetail.pin_number), 0)).join(
                Thread, Thread.id == DfmThreadDetail.thread_id
            ).where(
                Thread.org_id == self._active_org(principal),
                Thread.project_id == project_id,
            )
            if file_version_id is not None:
                numbered = numbered.where(Thread.file_version_id == file_version_id)
            else:
                numbered = numbered.where(
                    Thread.part_id == part_id,
                    Thread.release_node_id == release_node_id,
                    Thread.file_version_id.is_(None),
                )
            pin_number = int((await session.execute(numbered)).scalar_one()) + 1
        thread = Thread(
            project_id=project_id,
            quick_review_item_id=quick_review_item_id,
            review_session_id=review_session_id,
            file_version_id=file_version_id,
            part_id=part_id,
            release_node_id=release_node_id,
            created_by=principal.user_id,
            thread_type=command.thread_type,
            severity=command.severity,
            title=command.title,
            body=command.body,
            status="open",
            client_operation_id=operation_id,
            org_id=self._active_org(principal),
        )
        session.add(thread)
        # Creation stamps within the insert transaction, after authorization
        # and replay detection.
        await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
        await session.flush()
        initial_message = (command.message_body or "").strip()
        if command.message_body is not None and initial_message:
            session.add(
                ThreadMessage(
                    thread_id=thread.id,
                    author_id=principal.user_id,
                    body=initial_message,
                    message_type="comment",
                    org_id=thread.org_id,
                )
            )
        if command.annotation_shape is not None:
            session.add(
                Annotation(
                    thread_id=thread.id,
                    file_version_id=file_version_id,
                    created_by=principal.user_id,
                    page_number=command.annotation_page_number,
                    shape=command.annotation_shape,
                    x_percent=Decimal(str(command.annotation_x))
                    if command.annotation_x is not None
                    else None,
                    y_percent=Decimal(str(command.annotation_y))
                    if command.annotation_y is not None
                    else None,
                    geometry=command.annotation_geometry,
                    org_id=thread.org_id,
                )
            )
        if detail_requested:
            session.add(
                DfmThreadDetail(
                    thread_id=thread.id,
                    category=command.category or "general",
                    location_label=command.location_label or "",
                    pin_number=pin_number,
                    workflow_status="open",
                    priority=command.priority or "medium",
                    tags=[],
                    org_id=thread.org_id,
                )
            )
        await session.flush()
        created_scope = saved_revision_thread_activity_scope(thread)
        if created_scope is not None:
            # An Issue on a revision opens with the revision's activity, one
            # canonical `thread_status_changed` under this operation, keyed
            # by its release node for the per-revision read (21-issues-tasks
            # B12) so nothing raised before that read is lost.
            await append_thread_status_changed(
                session,
                project_id=created_scope.project_id,
                thread_id=thread.id,
                part_id=created_scope.part_id,
                checkin_id=created_scope.checkin_id,
                release_node_id=created_scope.release_node_id,
                file_version_id=thread.file_version_id,
                old_status=None,
                new_status="open",
                status_message=None,
                actor_user_id=principal.user_id,
                event_at=thread.created_at or datetime.now(UTC),
                request_id=str(operation_id),
            )
        # A raise marks everyone but its author unread by having no row for
        # them (R123, R290); the author has read it.
        session.add(ThreadRead(org_id=thread.org_id, user_id=principal.user_id, thread_id=thread.id))
        await session.flush()
        return thread

    @staticmethod
    async def _report(
        session: AsyncSession,
        thread: Thread,
        kind: str,
        actor_user_id: UUID,
        operation_id: UUID,
        *,
        message_id: UUID | None = None,
        inbox: bool = True,
    ) -> None:
        """`issue.changed.v1` for everyone on the project, in the command's
        transaction (contract section 5; R157). A Quick Review item's comment
        has no project to tell.

        Then the email it queues, the follow it brings (a raise's author, a
        commenter) and, unless `inbox` is off, the Inbox items it writes
        (OpenSpec change activity-inbox): a comment (`message_id`), close or
        reopen reaches the Issue's followers, a raise its task owners and the
        members who opted in. The follow comes first, so a first comment's
        author follows before the followers are read (and is left out as the
        actor). Following and the Inbox each run in their own savepoint and
        never fail the change. An Issue raised outside this (the up-rev
        send-back Blocker, a member removal's) brings no follow and no item."""

        if thread.project_id is None:
            return
        await append_issue_changed(
            session,
            org_id=thread.org_id,
            project_id=thread.project_id,
            part_id=thread.part_id,
            release_node_id=thread.release_node_id,
            thread_id=thread.id,
            kind=kind,
            actor_user_id=actor_user_id,
            operation_id=operation_id,
        )
        # Email for the people this change concerns (OpenSpec change email-notifications).
        await enqueue_issue_change(
            session,
            org_id=thread.org_id,
            project_id=thread.project_id,
            thread_id=thread.id,
            author_user_id=thread.created_by,
            actor_user_id=actor_user_id,
            kind=kind,
        )
        if kind == "raised":
            await auto_follow(
                session,
                org_id=thread.org_id,
                thread_id=thread.id,
                user_ids=[thread.created_by],
                source="author",
            )
        elif kind == "commented":
            await auto_follow(
                session,
                org_id=thread.org_id,
                thread_id=thread.id,
                user_ids=[actor_user_id],
                source="commented",
            )
        if inbox:
            await write_issue_change(
                session,
                org_id=thread.org_id,
                project_id=thread.project_id,
                thread_id=thread.id,
                actor_user_id=actor_user_id,
                operation_id=operation_id,
                kind=kind,
                message_id=message_id,
            )
        event = _issue_product_event(thread, kind, actor_user_id)
        if event is not None:
            defer_product_event(session, event)

    async def _locked_issue(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, thread_id: UUID,
        *, action_key: str = "threads.write",
    ) -> Thread:
        """Authorize, switch to the request executor, then take the Issue's
        row: the runtime role may not lock."""

        await self._authorize_thread(session, principal, thread_id, action_key)
        await activate_app_request_executor(session)
        policy = await self._authorize_thread(
            session, principal, thread_id, action_key, lock=True
        )
        assert policy.thread is not None
        return policy.thread

    @staticmethod
    def _require_version(thread: Thread, expected_version: datetime | None) -> None:
        if expected_version is not None and thread.updated_at != expected_version:
            raise VersionedApiError(
                409, "thread_stale", "The issue changed before this update could be applied."
            )

    @staticmethod
    async def _detail(session: AsyncSession, thread: Thread) -> DfmThreadDetail | None:
        return (
            await session.execute(
                select(DfmThreadDetail).where(
                    DfmThreadDetail.org_id == thread.org_id,
                    DfmThreadDetail.thread_id == thread.id,
                )
            )
        ).scalar_one_or_none()

    @staticmethod
    async def _status_activity(
        session: AsyncSession,
        thread: Thread,
        *,
        old_status: str,
        outcome: str | None,
        actor_user_id: UUID,
        at: datetime,
        operation_id: UUID,
    ) -> None:
        """The Activity row of a status change, from the one scope helper
        every thread writer uses: a Quick Review, review-session or file-only
        thread appends nothing; a close of a closed Issue is no change. Keyed
        to the operation, so a replay converges on one row."""

        if (old_status in _CLOSED) == (thread.status in _CLOSED):
            return
        scope = saved_revision_thread_activity_scope(thread)
        if scope is None:
            return
        await append_thread_status_changed(
            session,
            project_id=scope.project_id,
            thread_id=thread.id,
            part_id=scope.part_id,
            checkin_id=scope.checkin_id,
            release_node_id=scope.release_node_id,
            file_version_id=thread.file_version_id,
            old_status=old_status,
            new_status=thread.status,
            status_message=outcome,
            actor_user_id=actor_user_id,
            event_at=at,
            request_id=str(operation_id),
        )

    @staticmethod
    async def _archive_activity(
        session: AsyncSession, thread: Thread, archived: bool, actor_user_id: UUID, operation_id: UUID
    ) -> None:
        scope = saved_revision_thread_activity_scope(thread)
        if scope is None:
            return
        await append_thread_archive_changed(
            session,
            scope=scope,
            thread_id=thread.id,
            file_version_id=thread.file_version_id,
            archived=archived,
            actor_user_id=actor_user_id,
            event_at=datetime.now(UTC),
            request_id=str(operation_id),
        )

    async def _reopen(
        self,
        session: AsyncSession,
        thread: Thread,
        actor_user_id: UUID,
        operation_id: UUID,
        *,
        inbox: bool = True,
    ) -> None:
        """Reopen a closed Issue from its foot or by a comment. The outcome
        and who closed it when stay, for the dimmed line (R7; prototype
        `reopenIssue`). The tasks that close scrapped come back open in the
        same transaction (R341), under the reopen's one Activity line. A
        comment's reopen writes no Inbox item (`inbox=False`): the comment's
        own `commented` item is the one its followers get."""

        # The Issue's row is held, then its close-scrapped tasks' owners'
        # memberships `for share`, as a restore takes them: a closed Issue
        # holds no open task, so a removal never waits on this row.
        members = await share_memberships(
            session,
            organization_id=thread.org_id,
            user_ids=await self._close_scrapped_task_owners(session, thread),
        )
        now = datetime.now(UTC)
        old_status = thread.status
        thread.status = "open"
        thread.reopened = True
        await self._restore_close_scrapped_tasks(session, thread, members, by=actor_user_id, at=now)
        detail = await self._detail(session, thread)
        if detail is not None:
            detail.workflow_status = "open"
        await self._status_activity(
            session,
            thread,
            old_status=old_status,
            outcome=None,
            actor_user_id=actor_user_id,
            at=now,
            operation_id=operation_id,
        )
        await self._report(session, thread, "reopened", actor_user_id, operation_id, inbox=inbox)

    @staticmethod
    def _close_scrapped(thread: Thread) -> tuple[Any, ...]:
        """The tasks the Issue's standing close scrapped. The marker
        `fields.scrapped_by_close` names the close's operation and is written
        by a close from R341 on; every reopen clears it, so a task that holds
        one was scrapped by the close being reopened. A task scrapped by an
        earlier close holds none and stays scrapped. The key alone decides;
        its value is provenance, never compared."""

        return (
            Task.org_id == thread.org_id,
            Task.thread_id == thread.id,
            Task.state == "scrapped",
            Task.fields["scrap_reason"].astext == "issue_closed",
            Task.fields.has_key(_SCRAPPED_BY_CLOSE),
        )

    async def _close_scrapped_task_owners(
        self, session: AsyncSession, thread: Thread
    ) -> list[UUID]:
        return list(
            (
                await session.execute(
                    select(Task.owner_id).where(*self._close_scrapped(thread)).distinct()
                )
            ).scalars()
        )

    async def _restore_close_scrapped_tasks(
        self, session: AsyncSession, thread: Thread, members: set[UUID], *, by: UUID, at: datetime
    ) -> None:
        """A reopen brings back exactly the tasks its close scrapped, reopened
        by whoever reopened the Issue (R341). A task whose owner has left the
        org meanwhile stays scrapped and reads "owner removed" (R172)."""

        tasks = list(
            (
                await session.execute(
                    select(Task.id, Task.owner_id)
                    .where(*self._close_scrapped(thread))
                    .order_by(Task.id)
                    .with_for_update()
                )
            ).all()
        )
        back = [task_id for task_id, owner_id in tasks if owner_id in members]
        gone = [task_id for task_id, owner_id in tasks if owner_id not in members]
        if back:
            await session.execute(
                update(Task)
                .where(Task.org_id == thread.org_id, Task.id.in_(back))
                .values(
                    state="open",
                    done_at=None,
                    done_by=None,
                    reopened_by=by,
                    reopened_at=at,
                    fields=Task.fields.op("-")(literal("scrap_reason")),
                )
                .execution_options(synchronize_session=False)
            )
        if gone:
            await session.execute(
                update(Task)
                .where(Task.org_id == thread.org_id, Task.id.in_(gone))
                .values(
                    fields=Task.fields.op("||")(
                        func.jsonb_build_object("scrap_reason", "owner_removed")
                    )
                )
                .execution_options(synchronize_session=False)
            )
        # Every marker on the Issue goes, whatever its row reads by now, so a
        # standing marker is the standing close's by construction.
        await session.execute(
            update(Task)
            .where(
                Task.org_id == thread.org_id,
                Task.thread_id == thread.id,
                Task.fields.has_key(_SCRAPPED_BY_CLOSE),
            )
            .values(fields=Task.fields.op("-")(literal(_SCRAPPED_BY_CLOSE)))
            .execution_options(synchronize_session=False)
        )

    @staticmethod
    async def _scrap_open_tasks(
        session: AsyncSession,
        thread: Thread,
        *,
        reason: str,
        by: UUID,
        at: datetime,
        close_operation_id: UUID | None = None,
    ) -> int:
        """The Issue's open tasks scrapped by whoever closed or archived it,
        with `fields.scrap_reason` (`issue_closed`, `issue_archived`); a close
        also names itself in `fields.scrapped_by_close` (R341). The Issue's
        row is held; its tasks are taken in id order, as a member removal
        takes them."""

        marks: list[str] = ["scrap_reason", reason]
        if close_operation_id is not None:
            marks += [_SCRAPPED_BY_CLOSE, str(close_operation_id)]

        task_ids = list(
            (
                await session.execute(
                    select(Task.id)
                    .where(
                        Task.org_id == thread.org_id,
                        Task.thread_id == thread.id,
                        Task.state == "open",
                    )
                    .order_by(Task.id)
                    .with_for_update()
                )
            ).scalars()
        )
        if task_ids:
            await session.execute(
                update(Task)
                .where(Task.org_id == thread.org_id, Task.id.in_(task_ids))
                .values(
                    state="scrapped",
                    done_at=at,
                    done_by=by,
                    fields=Task.fields.op("||")(
                        func.jsonb_build_object(*marks)
                    ),
                )
                .execution_options(synchronize_session=False)
            )
        return len(task_ids)

    @staticmethod
    async def _archived_task_owners(
        session: AsyncSession, organization_id: UUID, thread_id: UUID
    ) -> set[UUID]:
        return set(
            (
                await session.execute(
                    select(Task.owner_id).where(
                        Task.org_id == organization_id,
                        Task.thread_id == thread_id,
                        Task.state == "scrapped",
                        Task.fields["scrap_reason"].astext == "issue_archived",
                    )
                )
            ).scalars()
        )

    @staticmethod
    async def _restore_archived_tasks(
        session: AsyncSession, thread: Thread, members: set[UUID]
    ) -> None:
        """A restore reopens exactly the tasks the archive scrapped, so Undo
        puts everything back (R127). A task whose owner has left the org
        meanwhile stays scrapped and reads "owner removed" (R172). The caller
        holds the Issue's row first and then read the owners' memberships `for
        share`, so no task reopens for someone a removal is taking out; that
        order is safe here, and in a reopen, because an archived or closed
        Issue holds no open task and a removal never takes its row."""

        tasks = list(
            (
                await session.execute(
                    select(Task.id, Task.owner_id)
                    .where(
                        Task.org_id == thread.org_id,
                        Task.thread_id == thread.id,
                        Task.state == "scrapped",
                        Task.fields["scrap_reason"].astext == "issue_archived",
                    )
                    .order_by(Task.id)
                    .with_for_update()
                )
            ).all()
        )
        back = [task_id for task_id, owner_id in tasks if owner_id in members]
        gone = [task_id for task_id, owner_id in tasks if owner_id not in members]
        if back:
            await session.execute(
                update(Task)
                .where(Task.org_id == thread.org_id, Task.id.in_(back))
                .values(
                    state="open",
                    done_at=None,
                    done_by=None,
                    fields=Task.fields.op("-")(text("'scrap_reason'")),
                )
                .execution_options(synchronize_session=False)
            )
        if gone:
            await session.execute(
                update(Task)
                .where(Task.org_id == thread.org_id, Task.id.in_(gone))
                .values(
                    fields=Task.fields.op("||")(
                        func.jsonb_build_object("scrap_reason", "owner_removed")
                    )
                )
                .execution_options(synchronize_session=False)
            )

    async def close_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: CloseIssueCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """Close an Issue with how it ended (R121); a note closes without one
        (R175). The Issue's open tasks are scrapped and its Carry mark
        cleared; closing a closed Issue replaces its outcome (prototype
        `commitClose`). Anyone in the org closes (R128)."""

        request_hash = _hash_payload(
            "issue.close", thread_id=thread_id, payload=command.model_dump(mode="json")
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            thread = await self._locked_issue(session, principal, thread_id)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.close",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._repository.issue_projection(session, thread)
            self._deny_archived(thread)
            self._require_version(thread, command.expected_version)
            if command.outcome is None and issue_kind(thread.thread_type) != "note":
                raise VersionedApiError(
                    422, "outcome_required", "Say how this issue ended to close it."
                )
            now = datetime.now(UTC)
            old_status = thread.status
            was_reopened = bool(thread.reopened)
            thread.status = "resolved"
            thread.resolved_by = principal.user_id
            thread.resolved_at = now
            thread.outcome = command.outcome
            thread.reopened = False
            thread.carry = False
            detail = await self._detail(session, thread)
            if detail is not None:
                detail.workflow_status = "resolved"
            await self._scrap_open_tasks(
                session,
                thread,
                reason="issue_closed",
                by=principal.user_id,
                at=now,
                close_operation_id=operation_id,
            )
            await self._status_activity(
                session,
                thread,
                old_status=old_status,
                outcome=command.outcome,
                actor_user_id=principal.user_id,
                at=now,
                operation_id=operation_id,
            )
            await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
            await touch_quick_review(session, principal, thread.quick_review_item_id)
            # Replacing a closed Issue's outcome still emails its author, but
            # is no new close in anyone's Inbox (activity-inbox, decision Q3).
            await self._report(
                session,
                thread,
                "closed",
                principal.user_id,
                operation_id,
                inbox=old_status not in _CLOSED,
            )
            if old_status not in _CLOSED and thread.project_id is not None:
                # Only an open Issue's close is a close: replacing a closed Issue's outcome is
                # not (add-product-analytics D3).
                defer_product_event(
                    session,
                    IssueClosed(
                        org_id=thread.org_id,
                        actor_user_id=principal.user_id,
                        project_id=thread.project_id,
                        issue_id=thread.id,
                        issue_type=issue_kind(thread.thread_type),
                        severity=severity_label(thread.severity),
                        open_seconds=max(0, int((now - thread.created_at).total_seconds())),
                        was_reopened=was_reopened,
                    ),
                )
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.close",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def reopen_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: ThreadLifecycleCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """Reopen a closed Issue from its foot (R7). An open Issue is left as
        it is."""

        request_hash = _hash_payload(
            "issue.reopen", thread_id=thread_id, expected_version=command.expected_version
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            thread = await self._locked_issue(session, principal, thread_id)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.reopen",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._repository.issue_projection(session, thread)
            self._deny_archived(thread)
            self._require_version(thread, command.expected_version)
            if thread.status in _CLOSED:
                await self._reopen(session, thread, principal.user_id, operation_id)
                await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
                await touch_quick_review(session, principal, thread.quick_review_item_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.reopen",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def carry_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: CarryIssueCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """Carry forward or unmark (R38): an open Issue on a released revision
        only. The release that moves it is 20-uprev's."""

        request_hash = _hash_payload("issue.carry", thread_id=thread_id, on=command.on)

        async def operation(session: AsyncSession) -> ThreadProjection:
            thread = await self._locked_issue(session, principal, thread_id)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.carry",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._repository.issue_projection(session, thread)
            self._deny_archived(thread)
            if thread.status in _CLOSED:
                raise VersionedApiError(
                    409, "carry_not_allowed", "Only an open issue carries forward."
                )
            released = thread.release_node_id is not None and (
                await session.execute(
                    select(Node.released_at).where(
                        Node.org_id == thread.org_id,
                        Node.id == thread.release_node_id,
                        Node.kind == "release",
                    )
                )
            ).scalar_one_or_none() is not None
            if not released:
                raise VersionedApiError(
                    409,
                    "carry_not_allowed",
                    "Only an issue on a released revision carries forward.",
                )
            if thread.carry != command.on:
                thread.carry = command.on
                await self._report(session, thread, "carried", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.carry",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def follow_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: FollowIssueCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        """Follow or unfollow an Issue (activity-inbox D4; spec issue-following):
        the caller's own choice, stored with source `manual`, which decides
        whether its comments, closes and reopens give them Inbox items.
        Anyone who may read the Issue may choose, on an archived or closed one
        too; one they may not read is 404, never 403, so whether it exists is
        not told (decision Q10). An Issue with no project, a Quick Review
        comment, has no Inbox and is 422. Following is not activity: it moves
        no `updated_at` and reports no domain event. The receipt makes a replay
        answer the Issue as it is, and the same operation with the other
        choice 409 `idempotency_conflict`.

        Nothing locks the Issue's row before `set_following`, which reads the
        caller's membership and then the Issue `for share` in the order a
        member removal takes them."""

        request_hash = _hash_payload(
            "issue.follow", thread_id=thread_id, following=command.following
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            try:
                policy = await self._authorize_thread(
                    session, principal, thread_id, "threads.read"
                )
            except VersionedApiError as error:
                if error.status_code != 403:
                    raise
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The requested resource was not found."
                ) from None
            thread = policy.thread
            assert thread is not None
            if thread.project_id is None:
                raise VersionedApiError(
                    422, "validation_error", "Only an issue of a project can be followed."
                )
            await activate_app_request_executor(session)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="issue.follow",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._repository.issue_projection(session, thread)
            await set_following(
                session,
                org_id=thread.org_id,
                thread_id=thread.id,
                user_id=principal.user_id,
                following=command.following,
            )
            self._repository.add_receipt(
                session,
                principal,
                command_kind="issue.follow",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            # The row is held `for share` now: answer it as it stands.
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def mark_read(
        self,
        principal: InteractiveUserPrincipal,
        *,
        command: MarkReadCommand,
        operation_id: UUID,
    ) -> ReadProjection:
        """The caller opened an Issue (R123, R171, R290): their read moves to
        now, their unopened mention rows on it clear, and their unread Inbox
        items on it read, at the same instant (activity-inbox D6). A read is
        not activity: it moves no `updated_at` and reports nothing but, to the
        caller alone, `inbox.changed.v1` (kind `read`, on their aggregate for
        the Issue) when an item was read, one event however many items. A
        mention is not a Queue row (D7), so its clear tells no Queue. Like a
        mention clear, it takes the caller's `inbox:{user}:{thread}` lock
        after the Issue's row, so the person's read-state changes on the Issue
        run one at a time (`_inbox_lock`). Rewriting a read is harmless, so it
        keeps no receipt; the operation keys the events."""

        async def operation(session: AsyncSession) -> ReadProjection:
            await self._authorize_thread(session, principal, command.thread_id, "threads.read")
            await activate_app_request_executor(session)
            # The Issue's row `for share`: every writer of the caller's
            # mention rows and Inbox items on it holds the row `for update`.
            thread = (
                await session.execute(
                    select(Thread)
                    .where(
                        Thread.org_id == self._active_org(principal),
                        Thread.id == command.thread_id,
                    )
                    .with_for_update(read=True)
                )
            ).scalar_one_or_none()
            if thread is None:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            # A share lock lets the caller's other read-state changes on it in
            # too: those run one at a time under this lock (`_inbox_lock`).
            await self._repository.advisory_lock(session, _inbox_lock(principal.user_id, thread.id))
            now = (await session.execute(select(func.clock_timestamp()))).scalar_one()
            await session.execute(
                insert(ThreadRead)
                .values(
                    org_id=thread.org_id,
                    user_id=principal.user_id,
                    thread_id=thread.id,
                    last_read_at=now,
                )
                .on_conflict_do_update(
                    index_elements=["org_id", "user_id", "thread_id"],
                    set_={"last_read_at": now},
                )
            )
            cleared = list(
                (
                    await session.execute(
                        update(ThreadMention)
                        .where(
                            ThreadMention.org_id == thread.org_id,
                            ThreadMention.thread_id == thread.id,
                            ThreadMention.mentioned_user_id == principal.user_id,
                            ThreadMention.cleared_at.is_(None),
                        )
                        .values(cleared_at=now)
                        .returning(ThreadMention.id)
                        .execution_options(synchronize_session=False)
                    )
                ).scalars()
            )
            read_items = (
                await session.execute(
                    _READ_ISSUE_ITEMS,
                    {
                        "now": now,
                        "org_id": str(thread.org_id),
                        "thread_id": str(thread.id),
                        "user_id": str(principal.user_id),
                    },
                )
            ).all()
            if read_items:
                await append_inbox_changed(
                    session,
                    org_id=thread.org_id,
                    user_ids=[principal.user_id],
                    thread_id=thread.id,
                    kind="read",
                    actor_user_id=principal.user_id,
                    operation_id=operation_id,
                )
            return ReadProjection(
                thread_id=thread.id, last_read_at=now, mentions_cleared=len(cleared)
            )

        return await self._run(principal, operation)

    async def clear_mention(
        self,
        principal: InteractiveUserPrincipal,
        *,
        mention_id: UUID,
        operation_id: UUID,
    ) -> QueueMentionClearedV1:
        """Clear one of the caller's mentions (30-queue B2; R171): anyone
        else's, or none, is 404. A mention is no longer a Queue row
        (activity-inbox D7), so a clear tells no Queue; the route stays for
        the workspace's `?mention=` link, and `count` is the caller's Waiting
        on me. Its Issue's row is read `for share` first, as a read takes it,
        since every writer of the caller's mention rows on it holds the row
        `for update`; then the caller's uncleared rows on the Issue, this one
        with them, `for update` in one order, so two clears or a clear and a
        read by one person never race. A row already cleared answers as it
        stands. Replays from its receipt.

        The Inbox item the mention gave reads with it (activity-inbox D6),
        whether or not the mention was still uncleared, so a clear always
        leaves both read; reading an unread item reports `inbox.changed.v1`
        (kind `read`) to the caller alone, on their Inbox aggregate for the
        Issue. Between the Issue's row and the mention rows it takes the
        caller's `inbox:{user}:{thread}` advisory lock (`_inbox_lock`), as a
        read and the Inbox's own read and unread do. A replay changes nothing:
        one replayed after the Inbox marked that item unread, which uncleared
        the mention, answers 404 as any replay of an uncleared row does
        (accepted; the app sends a new operation)."""

        request_hash = _hash_payload("queue.mention.clear", mention_id=mention_id)

        async def operation(session: AsyncSession) -> QueueMentionClearedV1:
            organization_id = self._active_org(principal)
            seen = (
                await session.execute(
                    select(ThreadMention).where(
                        ThreadMention.org_id == organization_id,
                        ThreadMention.id == mention_id,
                        ThreadMention.mentioned_user_id == principal.user_id,
                    )
                )
            ).scalar_one_or_none()
            if seen is None:
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            await self._authorize_thread(session, principal, seen.thread_id, "threads.read")
            await activate_app_request_executor(session)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="queue.mention.clear",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            project_id = (
                await session.execute(
                    select(Thread.project_id)
                    .where(Thread.org_id == organization_id, Thread.id == seen.thread_id)
                    .with_for_update(read=True)
                )
            ).scalar_one_or_none()
            await self._repository.advisory_lock(
                session, _inbox_lock(principal.user_id, seen.thread_id)
            )
            rows = list(
                (
                    await session.execute(
                        select(ThreadMention)
                        .where(
                            ThreadMention.org_id == organization_id,
                            ThreadMention.thread_id == seen.thread_id,
                            ThreadMention.mentioned_user_id == principal.user_id,
                            (ThreadMention.cleared_at.is_(None)) | (ThreadMention.id == mention_id),
                        )
                        .order_by(ThreadMention.id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                ).scalars()
            )
            mention = next((row for row in rows if row.id == mention_id), None)
            if mention is None:
                # Its comment or its Issue went meanwhile.
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            if replay is None:
                now = (await session.execute(select(func.clock_timestamp()))).scalar_one()
                if mention.cleared_at is None:
                    mention.cleared_at = now
                read_items = (
                    await session.execute(
                        _READ_MENTION_ITEM,
                        {
                            "now": now,
                            "org_id": str(organization_id),
                            "mention_id": str(mention.id),
                            "user_id": str(principal.user_id),
                        },
                    )
                ).all()
                if read_items:
                    await append_inbox_changed(
                        session,
                        org_id=organization_id,
                        user_ids=[principal.user_id],
                        thread_id=mention.thread_id,
                        kind="read",
                        actor_user_id=principal.user_id,
                        operation_id=operation_id,
                    )
                self._repository.add_receipt(
                    session,
                    principal,
                    command_kind="queue.mention.clear",
                    operation_id=operation_id,
                    request_hash=request_hash,
                    project_id=project_id,
                    result={"mention_id": str(mention.id), "thread_id": str(mention.thread_id)},
                )
                await session.flush()
            if mention.cleared_at is None:
                # A replay of a clear whose row was never cleared cannot be.
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            return QueueMentionClearedV1(
                mention_id=mention.id,
                thread_id=mention.thread_id,
                cleared_at=mention.cleared_at,
                count=await queue_badge(
                    session, organization_id=organization_id, user_id=principal.user_id
                ),
            )

        return await self._run(principal, operation)

    # -- tasks (21-issues-tasks B4; R60, R124, R172, R173) --------------------

    @staticmethod
    def _add_task(
        session: AsyncSession, thread: Thread, made_by: UUID, task: NewTask
    ) -> Task:
        row = Task(
            org_id=thread.org_id,
            thread_id=thread.id,
            type=task.type,
            title=task.title,
            owner_id=task.owner_id,
            due=task.due,
            fields={
                key: value
                for key, value in sent_task_fields(task.type, task.fields).items()
                if value is not None
            },
            made_by=made_by,
        )
        session.add(row)
        return row

    @staticmethod
    def _require_workable(thread: Thread) -> None:
        """Tasks are worked on an open Issue of any revision, latest or not
        (principle 5); never on a closed or archived one."""

        if thread.archived_at is not None:
            raise VersionedApiError(
                409, "thread_archived", "This issue is archived. Restore it to work its tasks."
            )
        if thread.status in _CLOSED:
            raise VersionedApiError(
                409, "issue_closed", "This issue is closed. Reopen it to work its tasks."
            )
        if thread.release_node_id is None or thread.quick_review_item_id is not None:
            raise VersionedApiError(
                422, "validation_error", "Only an issue on a revision takes tasks."
            )

    async def _task_thread_id(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, task_id: UUID
    ) -> UUID:
        thread_id = (
            await session.execute(
                select(Task.thread_id).where(
                    Task.org_id == self._active_org(principal), Task.id == task_id
                )
            )
        ).scalar_one_or_none()
        if thread_id is None:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        return thread_id

    async def _locked_task(
        self, session: AsyncSession, thread: Thread, task_id: UUID
    ) -> Task:
        task = (
            await session.execute(
                select(Task)
                .where(Task.org_id == thread.org_id, Task.thread_id == thread.id, Task.id == task_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if task is None:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        return task

    async def _replayed_task(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, replay: dict[str, Any]
    ) -> TaskProjection:
        task = (
            await session.execute(
                select(Task).where(
                    Task.org_id == self._active_org(principal),
                    Task.id == UUID(str(replay["task_id"])),
                )
            )
        ).scalar_one_or_none()
        if task is None:
            raise VersionedApiError(409, "task_not_reconciled", "The task could not be reconciled.")
        return await self._repository.task_projection(session, task)

    async def _task_command(
        self,
        principal: InteractiveUserPrincipal,
        *,
        command_kind: str,
        request_hash: str,
        operation_id: UUID,
        thread_id: UUID | None = None,
        task_id: UUID | None = None,
        owners: Any = None,
        apply: Any,
    ) -> TaskProjection:
        """One task command: authorize on the Issue, replay, read the owners'
        memberships `for share`, then the Issue's row and the task's, in the
        order a member removal takes them (memberships, Issues, tasks); every
        change reports `issue.changed.v1` task_changed."""

        async def operation(session: AsyncSession) -> TaskProjection:
            issue_id = thread_id or await self._task_thread_id(session, principal, task_id)
            await self._authorize_thread(session, principal, issue_id, "threads.write")
            await activate_app_request_executor(session)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind=command_kind,
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._replayed_task(session, principal, replay)
            wanted = await owners(session) if owners is not None else []
            members = await self._members(session, principal, wanted)
            thread = await self._locked_issue(session, principal, issue_id)
            self._require_workable(thread)
            task = await self._locked_task(session, thread, task_id) if task_id else None
            owner_before = task.owner_id if task is not None else None
            task = await apply(session, thread, task, members)
            await session.flush()
            if task.owner_id != owner_before:
                await enqueue_task_owner(
                    session,
                    org_id=thread.org_id,
                    project_id=thread.project_id,
                    thread_id=thread.id,
                    actor_user_id=principal.user_id,
                    owner_id=task.owner_id,
                )
                # The new owner follows the Issue and gets a `task_assigned`
                # item (activity-inbox); only a project's Issue has either.
                if thread.project_id is not None:
                    await auto_follow(
                        session,
                        org_id=thread.org_id,
                        thread_id=thread.id,
                        user_ids=[task.owner_id],
                        source="task_owner",
                    )
                await write_task_owner(
                    session,
                    org_id=thread.org_id,
                    project_id=thread.project_id,
                    thread_id=thread.id,
                    actor_user_id=principal.user_id,
                    operation_id=operation_id,
                    owner_id=task.owner_id,
                )
            await self._report(session, thread, "task_changed", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind=command_kind,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                result={"task_id": str(task.id), "thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(task)
            return await self._repository.task_projection(session, task)

        return await self._run(principal, operation)

    @staticmethod
    def _require_open_task(task: Task, verb: str) -> None:
        if task.state != "open":
            raise VersionedApiError(
                409, "task_not_open", f"This task is {task.state}. Reopen it to {verb} it."
            )

    async def create_task(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: NewTask,
        operation_id: UUID,
    ) -> TaskProjection:
        """A task under an open Issue: its type, title, owner, due date and
        the type's fields (R124)."""

        async def owners(_session: AsyncSession) -> list[UUID]:
            return [command.owner_id]

        async def apply(session: AsyncSession, thread: Thread, _task: Any, members: set[UUID]) -> Task:
            self._require_owner(command.owner_id, members)
            return self._add_task(session, thread, principal.user_id, command)

        return await self._task_command(
            principal,
            command_kind="task.create",
            request_hash=_hash_payload(
                "task.create", thread_id=thread_id, payload=command.model_dump(mode="json")
            ),
            operation_id=operation_id,
            thread_id=thread_id,
            owners=owners,
            apply=apply,
        )

    async def update_task(
        self,
        principal: InteractiveUserPrincipal,
        *,
        task_id: UUID,
        command: UpdateTaskCommand,
        operation_id: UUID,
    ) -> TaskProjection:
        """An open task's title, owner, due date or fields (prototype: a task
        is edited while it is open)."""

        sent = command.model_fields_set

        async def owners(_session: AsyncSession) -> list[UUID]:
            return [command.owner_id] if command.owner_id is not None else []

        async def apply(session: AsyncSession, _thread: Thread, task: Task, members: set[UUID]) -> Task:
            self._require_open_task(task, "change")
            if command.fields is not None:
                try:
                    changed = sent_task_fields(task.type, command.fields)
                except ValueError as error:
                    raise VersionedApiError(422, "validation_error", str(error)) from error
                fields = dict(task.fields or {})
                for key, value in changed.items():
                    if value is None:
                        fields.pop(key, None)
                    else:
                        fields[key] = value
                task.fields = fields
            if command.owner_id is not None:
                self._require_owner(command.owner_id, members)
                task.owner_id = command.owner_id
            if "title" in sent and command.title is not None:
                task.title = command.title.strip()
            if "due" in sent:
                task.due = command.due
            return task

        return await self._task_command(
            principal,
            command_kind="task.update",
            request_hash=_hash_payload(
                "task.update",
                task_id=task_id,
                payload=command.model_dump(mode="json", exclude_unset=True),
            ),
            operation_id=operation_id,
            task_id=task_id,
            owners=owners,
            apply=apply,
        )

    async def complete_task(
        self,
        principal: InteractiveUserPrincipal,
        *,
        task_id: UUID,
        command: CompleteTaskCommand,
        operation_id: UUID,
    ) -> TaskProjection:
        """Complete an open task (R124): a Verify with its result, pass with
        conditions naming them; an Investigate with its finding or nothing; a
        Change with nothing."""

        async def apply(_session: AsyncSession, _thread: Thread, task: Task, _members: set[UUID]) -> Task:
            self._require_open_task(task, "complete")
            fields = dict(task.fields or {})
            verify = {"result": command.result, "value": command.value, "conditions": command.conditions}
            if task.type == "verify":
                if command.result is None:
                    raise VersionedApiError(
                        422, "validation_error", "A Verify task completes with its result."
                    )
                if command.result == "pass_with_conditions" and not (command.conditions or "").strip():
                    raise VersionedApiError(
                        422, "validation_error", "Name the conditions of the pass."
                    )
                if command.finding is not None:
                    raise VersionedApiError(
                        422, "validation_error", "A Verify task has no finding."
                    )
                if command.result != "pass_with_conditions":
                    verify["conditions"] = None
                for key, value in verify.items():
                    if value is None or not str(value).strip():
                        fields.pop(key, None)
                    else:
                        fields[key] = value.strip() if isinstance(value, str) else value
            else:
                if any(value is not None for value in verify.values()):
                    raise VersionedApiError(
                        422, "validation_error", "Only a Verify task completes with a result."
                    )
                if command.finding is not None:
                    if task.type != "investigate":
                        raise VersionedApiError(
                            422, "validation_error", "Only an Investigate task has a finding."
                        )
                    if command.finding.strip():
                        fields["finding"] = command.finding.strip()
            task.fields = fields
            task.state = "completed"
            task.done_by = principal.user_id
            task.done_at = datetime.now(UTC)
            return task

        return await self._task_command(
            principal,
            command_kind="task.complete",
            request_hash=_hash_payload(
                "task.complete", task_id=task_id, payload=command.model_dump(mode="json")
            ),
            operation_id=operation_id,
            task_id=task_id,
            apply=apply,
        )

    async def scrap_task(
        self,
        principal: InteractiveUserPrincipal,
        *,
        task_id: UUID,
        operation_id: UUID,
    ) -> TaskProjection:
        """Scrap an open task by hand: "the honest end of work nobody will do"
        (prototype `scrapTask`), `scrap_reason` scrapped."""

        async def apply(_session: AsyncSession, _thread: Thread, task: Task, _members: set[UUID]) -> Task:
            self._require_open_task(task, "scrap")
            task.state = "scrapped"
            task.done_by = principal.user_id
            task.done_at = datetime.now(UTC)
            task.fields = {**(task.fields or {}), "scrap_reason": "scrapped"}
            return task

        return await self._task_command(
            principal,
            command_kind="task.scrap",
            request_hash=_hash_payload("task.scrap", task_id=task_id),
            operation_id=operation_id,
            task_id=task_id,
            apply=apply,
        )

    async def reopen_task(
        self,
        principal: InteractiveUserPrincipal,
        *,
        task_id: UUID,
        command: ReopenTaskCommand,
        operation_id: UUID,
    ) -> TaskProjection:
        """Reopen a completed or scrapped task (prototype `reopenTask`): the
        scrap reason goes, an Investigate's finding moves to
        `previous_finding`. A task whose owner has left the org reopens only
        with a new owner, so no open task waits on someone gone."""

        async def owners(session: AsyncSession) -> list[UUID]:
            current = (
                await session.execute(
                    select(Task.owner_id).where(
                        Task.org_id == self._active_org(principal), Task.id == task_id
                    )
                )
            ).scalar_one_or_none()
            if current is None:
                # The Issue, and its tasks with it, went meanwhile.
                raise VersionedApiError(404, "resource_not_found", "Resource not found.")
            return [current, *([command.owner_id] if command.owner_id else [])]

        async def apply(_session: AsyncSession, _thread: Thread, task: Task, members: set[UUID]) -> Task:
            if task.state == "open":
                raise VersionedApiError(409, "task_not_open", "This task is already open.")
            if command.owner_id is not None:
                self._require_owner(command.owner_id, members)
                task.owner_id = command.owner_id
            elif task.owner_id not in members:
                raise VersionedApiError(
                    422,
                    "validation_error",
                    "This task's owner has left the org. Pick a new owner to reopen it.",
                    details={"owner_id": str(task.owner_id)},
                )
            fields = dict(task.fields or {})
            fields.pop("scrap_reason", None)
            fields.pop(_SCRAPPED_BY_CLOSE, None)
            if task.type == "investigate" and fields.get("finding"):
                fields["previous_finding"] = fields.pop("finding")
            if task.type == "verify":
                # A result stands only while the task is completed (the G3
                # fix, item 5); the next completion writes a new one.
                for key in ("result", "value", "conditions"):
                    fields.pop(key, None)
            task.fields = fields
            task.state = "open"
            task.done_by = None
            task.done_at = None
            task.reopened_by = principal.user_id
            task.reopened_at = datetime.now(UTC)
            return task

        return await self._task_command(
            principal,
            command_kind="task.reopen",
            request_hash=_hash_payload(
                "task.reopen", task_id=task_id, payload=command.model_dump(mode="json")
            ),
            operation_id=operation_id,
            task_id=task_id,
            owners=owners,
            apply=apply,
        )

    async def update_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: UpdateThreadCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        request_hash = _hash_payload(
            "thread.update",
            thread_id=thread_id,
            payload=command.model_dump(mode="json", exclude_unset=True),
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            initial = await self._authorize_thread(
                session, principal, thread_id, "threads.write"
            )
            assert initial.thread is not None
            await activate_app_request_executor(session)
            await self._operation(session, operation_id)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.update",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                # The receipt lock can wait behind a concurrent winner after
                # initial authorization loaded the old row into the identity map.
                await session.refresh(initial.thread)
                return await self._repository.issue_projection(session, initial.thread)
            named = (
                None
                if command.mentions is None
                else await self._mention_members(
                    session,
                    principal,
                    command.mentions,
                    thread=initial.thread,
                )
            )
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.write", lock=True
            )
            assert policy.thread is not None
            thread = policy.thread
            self._deny_archived(thread)
            if command.expected_version is not None and (
                thread.updated_at != command.expected_version
            ):
                raise VersionedApiError(
                    409,
                    "thread_stale",
                    "The issue changed before this update could be applied.",
                )
            provenance_changed = False
            # Only a real change to the description text is a description
            # edit; title, kind, severity and mentions leave it alone.
            body_changed = False
            if command.thread_type is not None and command.thread_type != issue_kind(thread.thread_type):
                thread.thread_type = command.thread_type
                provenance_changed = True
            if named is not None and await self._sync_mentions(
                session, thread, principal.user_id, named, message_id=None, operation_id=operation_id
            ):
                provenance_changed = True
            if command.title is not None and command.title != thread.title:
                thread.title = command.title
                provenance_changed = True
            if command.body is not None and command.body != thread.body:
                thread.body = command.body
                provenance_changed = True
                body_changed = True
            detail = (
                await session.execute(
                    select(DfmThreadDetail).where(
                        DfmThreadDetail.org_id == thread.org_id,
                        DfmThreadDetail.thread_id == thread.id,
                    )
                )
            ).scalar_one_or_none()
            if command.severity is not None:
                if await self._change_severity(session, thread, principal, command.severity):
                    provenance_changed = True
            elif command.priority is not None:
                # A legacy priority edit cannot erase the only known assessment.
                await self._materialize_severity(session, thread)
            if command.category is not None:
                if detail is None:
                    raise VersionedApiError(422, "validation_error", "The issue is not a DFM item.")
                if detail.category != command.category:
                    detail.category = command.category
                    provenance_changed = True
            if command.priority is not None:
                if detail is None:
                    raise VersionedApiError(422, "validation_error", "The issue is not a DFM item.")
                if detail.priority != command.priority:
                    detail.priority = command.priority
                    provenance_changed = True
            if {"annotation_x", "annotation_y", "annotation_geometry"} & command.model_fields_set:
                annotation = (
                    await session.execute(
                        select(Annotation)
                        .where(
                            Annotation.org_id == thread.org_id,
                            Annotation.thread_id == thread.id,
                            Annotation.shape != "freehand",
                        )
                        .order_by(Annotation.created_at, Annotation.id)
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if annotation is None:
                    raise VersionedApiError(422, "validation_error", "The issue has no editable annotation.")
                if (
                    pin_target(annotation) is not None and thread.project_id is not None
                    and thread.review_session_id is None and thread.quick_review_item_id is None
                ):
                    raise VersionedApiError(
                        409, "thread_conflict", "Use the issue pin command to change this pin.",
                        {"reason": "pin_command_required"},
                    )
                if command.annotation_x is not None:
                    next_x = Decimal(str(command.annotation_x))
                    next_y = Decimal(str(command.annotation_y))
                    if annotation.x_percent != next_x or annotation.y_percent != next_y:
                        provenance_changed = True
                    annotation.x_percent = next_x
                    annotation.y_percent = next_y
                if command.annotation_geometry is not None and annotation.geometry != command.annotation_geometry:
                    provenance_changed = True
                if command.annotation_geometry is not None:
                    annotation.geometry = command.annotation_geometry
            if provenance_changed:
                # The row lock is held and replay/no-op detection has passed;
                # only a real change stamps, and reports.
                await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
                if body_changed:
                    await stamp_thread_body_edit(
                        session, thread, editor_user_id=principal.user_id
                    )
                await touch_quick_review(session, principal, thread.quick_review_item_id)
                await self._report(session, thread, "edited", principal.user_id, operation_id)
            await session.flush()
            await session.refresh(thread)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="thread.update",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def delete_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        operation_id: UUID,
    ) -> OperationReceipt:
        request_hash = _hash_payload("thread.delete", thread_id=thread_id)

        async def operation(session: AsyncSession) -> OperationReceipt:
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.delete",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return OperationReceipt.model_validate(
                    {
                        "operation_id": operation_id,
                        "thread_id": thread_id,
                        "deletion_items": replay.get("deletion_items", []),
                    }
                )
            await self._authorize_thread(
                session, principal, thread_id, "threads.write"
            )
            await activate_app_request_executor(session)
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.write", lock=True
            )
            assert policy.thread is not None
            thread = policy.thread
            # An archived Issue is deleted as it stands: its menu keeps
            # Delete (prototype `mnt.html` issue menu); comments, tasks, the
            # pin, mentions and reads go with it by cascade.
            await session.execute(
                text("select set_config('request.operation_id', :value, true)"),
                {"value": str(operation_id)},
                )
            project_id = thread.project_id
            quick_review_item_id = thread.quick_review_item_id
            attachments = list(
                (
                    await session.execute(
                        select(ThreadAttachment)
                        .where(
                            ThreadAttachment.org_id == thread.org_id,
                            ThreadAttachment.thread_id == thread.id,
                        )
                        .with_for_update()
                    )
                ).scalars()
            )
            for attachment in attachments:
                await session.delete(attachment)
            if attachments:
                # Queue exact object cleanup while the tenant parent remains
                # visible to the guard trigger. A parent CASCADE marks the
                # thread deleted before the child trigger can resolve lineage.
                await session.flush()
            deletion_rows = list(
                (
                    await session.execute(
                        select(ThreadAttachmentDeletion).where(
                            ThreadAttachmentDeletion.org_id == self._active_org(principal),
                            ThreadAttachmentDeletion.thread_id == thread_id,
                            ThreadAttachmentDeletion.attachment_id.in_(
                                [attachment.id for attachment in attachments]
                            ),
                        )
                    )
                ).scalars()
            ) if attachments else []
            await self._report(session, thread, "deleted", principal.user_id, operation_id)
            # Its Inbox items go by cascade; whoever had one unread is told
            # their count dropped (activity-inbox, decision Q7). An Issue
            # with no project has no Inbox items.
            if project_id is not None:
                await announce_issue_deleted(
                    session,
                    org_id=thread.org_id,
                    thread_id=thread.id,
                    actor_user_id=principal.user_id,
                    operation_id=operation_id,
                )
            await session.delete(thread)
            await touch_quick_review(session, principal, quick_review_item_id)
            await session.flush()
            deletion_items = [
                {"deletion_id": str(item.id), "storage_path": item.storage_path}
                for item in deletion_rows
            ]
            self._repository.add_receipt(
                session,
                principal,
                command_kind="thread.delete",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=project_id,
                quick_review_item_id=quick_review_item_id,
                result={"thread_id": str(thread_id), "deletion_items": deletion_items},
            )
            await session.flush()
            return OperationReceipt.model_validate(
                {
                    "operation_id": operation_id,
                    "thread_id": thread_id,
                    "deletion_items": deletion_items,
                }
            )

        return await self._run(principal, operation)

    async def create_comment(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: CreateMessageCommand,
        operation_id: UUID,
    ) -> MessageProjection:
        # A comment naming nobody hashes as it did before mentions, so its
        # older receipts still replay.
        request_hash = _hash_payload(
            "thread.message.create",
            thread_id=thread_id,
            body=command.body,
            **({"mentions": command.mentions} if command.mentions else {}),
        )

        async def operation(session: AsyncSession) -> MessageProjection:
            initial = await self._authorize_thread(
                session, principal, thread_id, "threads.comment"
            )
            await activate_app_request_executor(session)
            assert initial.thread is not None
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.message.create",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                message = (
                    await session.execute(
                        select(ThreadMessage).where(
                            ThreadMessage.org_id == initial.thread.org_id,
                            ThreadMessage.id == UUID(str(replay["message_id"])),
                        )
                    )
                ).scalar_one_or_none()
                if message is None:
                    raise VersionedApiError(409, "message_not_reconciled", "The comment could not be reconciled.")
                return await self._message_projection(session, message)
            named = await self._mention_members(
                session,
                principal,
                command.mentions,
                thread=initial.thread,
            )
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.comment", lock=True
            )
            assert policy.thread is not None
            thread = policy.thread
            self._deny_archived(thread)
            can_change_issue = (await self._authorizer.evaluate_in_transaction(
                session, replace(policy.request, action_key="threads.write")
            )).allowed
            if thread.status in _CLOSED and can_change_issue:
                # A comment on a closed Issue reopens it, in the comment's
                # transaction (R7; prototype `postComment`). Its followers'
                # Inbox gets the comment alone.
                await self._reopen(session, thread, principal.user_id, operation_id, inbox=False)
            # A Comment preset can discuss a closed Issue without reopening
            # it or restoring tasks, which requires the broader write action.
            message = ThreadMessage(
                thread_id=thread.id,
                author_id=principal.user_id,
                body=command.body,
                message_type="comment",
                org_id=thread.org_id,
            )
            session.add(message)
            await session.flush()
            await self._add_mentions(
                session, thread, principal.user_id, named, message_id=message.id, operation_id=operation_id
            )
            # A new reply is always a meaningful edit of the thread aggregate.
            await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
            await self._report(
                session, thread, "commented", principal.user_id, operation_id, message_id=message.id
            )
            await touch_quick_review(session, principal, thread.quick_review_item_id)
            await session.flush()
            self._repository.add_receipt(
                session,
                principal,
                command_kind="thread.message.create",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"message_id": str(message.id), "thread_id": str(thread.id)},
            )
            await session.flush()
            # Time can advance during later statement/row waits even though
            # the source grants stay locked against role and audience changes.
            require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            return await self._message_projection(session, message)

        return await self._run(principal, operation)

    async def edit_comment(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        comment_id: UUID,
        command: EditCommentCommand,
        operation_id: UUID,
    ) -> MessageProjection:
        """Its author edits a comment (R174): `edited_at` for "· edited"; a
        newly named person gets a mention row and a removed name's unopened
        row goes (R248)."""

        request_hash = _hash_payload(
            "comment.edit",
            thread_id=thread_id,
            comment_id=comment_id,
            payload=command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> MessageProjection:
            initial = await self._authorize_thread(
                session, principal, thread_id, "threads.comment"
            )
            await activate_app_request_executor(session)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="comment.edit",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._message_projection(
                    session, await self._own_comment(session, principal, thread_id, comment_id)
                )
            assert initial.thread is not None
            await self._own_comment(session, principal, thread_id, comment_id, action="edit")
            named = await self._mention_members(
                session,
                principal,
                command.mentions,
                thread=initial.thread,
            )
            policy = await self._authorize_thread(session, principal, thread_id, "threads.comment", lock=True)
            assert policy.thread is not None
            thread = policy.thread
            self._deny_archived(thread)
            message = await self._own_comment(
                session, principal, thread_id, comment_id, action="edit", lock=True
            )
            if message.updated_at != command.expected_version:
                raise VersionedApiError(
                    409, "comment_stale", "This comment changed. Reload it and try again."
                )
            await self._operation(session, operation_id)
            mentions_changed = await self._sync_mentions(
                session, thread, principal.user_id, named, message_id=message.id, operation_id=operation_id
            )
            body_changed = message.body != command.body
            if body_changed:
                message.body = command.body
                message.edited_at = datetime.now(UTC)
            if body_changed or mentions_changed:
                # Force one message UPDATE even for a mention-only edit. The
                # message-specific DB trigger guarantees a monotonic CAS token.
                message.updated_at = func.clock_timestamp()
            await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
            await self._report(session, thread, "comment_edited", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="comment.edit",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"message_id": str(message.id), "thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(message)
            require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            return await self._message_projection(session, message)

        return await self._run(principal, operation)

    async def delete_comment(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        comment_id: UUID,
        operation_id: UUID,
    ) -> OperationReceipt:
        """Its author deletes a comment, with no confirm (R174); its mention
        rows go with it, and its attachments are tombstoned for the route's
        storage cleanup, as a deleted Issue's are. Inbox items about the
        comment stay, read or not, without their excerpt or mention (the
        foreign keys set `message_id` and `mention_id` null; activity-inbox,
        decision Q2)."""

        request_hash = _hash_payload("comment.delete", thread_id=thread_id, comment_id=comment_id)

        async def operation(session: AsyncSession) -> OperationReceipt:
            await self._authorize_thread(session, principal, thread_id, "threads.comment")
            await activate_app_request_executor(session)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="comment.delete",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return OperationReceipt.model_validate(
                    {
                        "operation_id": operation_id,
                        "thread_id": thread_id,
                        "deletion_items": replay.get("deletion_items", []),
                    }
                )
            await self._own_comment(session, principal, thread_id, comment_id, action="delete")
            policy = await self._authorize_thread(session, principal, thread_id, "threads.comment", lock=True)
            assert policy.thread is not None
            thread = policy.thread
            self._deny_archived(thread)
            message = await self._own_comment(
                session, principal, thread_id, comment_id, action="delete", lock=True
            )
            await self._operation(session, operation_id)
            attachments = list(
                (
                    await session.execute(
                        select(ThreadAttachment)
                        .where(
                            ThreadAttachment.org_id == thread.org_id,
                            ThreadAttachment.thread_id == thread.id,
                            ThreadAttachment.message_id == message.id,
                        )
                        .with_for_update()
                    )
                ).scalars()
            )
            for attachment in attachments:
                await session.delete(attachment)
            await session.flush()
            deletion_items = [
                {"deletion_id": str(item.id), "storage_path": item.storage_path}
                for item in (
                    await session.execute(
                        select(ThreadAttachmentDeletion).where(
                            ThreadAttachmentDeletion.org_id == thread.org_id,
                            ThreadAttachmentDeletion.thread_id == thread.id,
                            ThreadAttachmentDeletion.attachment_id.in_(
                                [attachment.id for attachment in attachments]
                            ),
                        )
                    )
                ).scalars()
            ] if attachments else []
            await session.delete(message)
            await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
            await touch_quick_review(session, principal, thread.quick_review_item_id)
            await self._report(session, thread, "comment_deleted", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="comment.delete",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"thread_id": str(thread.id), "deletion_items": deletion_items},
            )
            await session.flush()
            require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            return OperationReceipt.model_validate(
                {
                    "operation_id": operation_id,
                    "thread_id": thread.id,
                    "deletion_items": deletion_items,
                }
            )

        return await self._run(principal, operation)

    async def _own_comment(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        thread_id: UUID,
        comment_id: UUID,
        *,
        action: str | None = None,
        lock: bool = False,
    ) -> ThreadMessage:
        """One comment of the Issue; with an `action`, only its author's
        (R174), and only a comment, not a system line."""

        statement = select(ThreadMessage).where(
            ThreadMessage.org_id == self._active_org(principal),
            ThreadMessage.thread_id == thread_id,
            ThreadMessage.id == comment_id,
        )
        if lock:
            statement = statement.with_for_update().execution_options(populate_existing=True)
        message = (await session.execute(statement)).scalar_one_or_none()
        if message is None:
            raise VersionedApiError(404, "resource_not_found", "Resource not found.")
        if action is None:
            return message
        if message.message_type != "comment":
            raise VersionedApiError(
                422,
                "validation_error",
                "Only a comment can be edited." if action == "edit" else "Only a comment can be deleted.",
            )
        if message.author_id != principal.user_id:
            raise VersionedApiError(
                403,
                f"comment_{action}_forbidden",
                f"Only its author can {action} this comment.",
            )
        return message

    async def _message_projection(
        self, session: AsyncSession, message: ThreadMessage
    ) -> MessageProjection:
        by_message, _ = await self._repository.mention_rows(
            session, message.org_id, message_ids=[message.id]
        )
        people = by_message[message.id]
        names = await self._repository.person_names(session, set(people))
        return MessageProjection.model_validate(
            self._repository.message_payload(
                message,
                None,
                None,
                [{"user_id": person, "name": names.get(person)} for person in people],
            )
        )

    async def _members(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, user_ids: list[UUID]
    ) -> set[UUID]:
        """The org members among `user_ids`, each row read `for share` before
        any Issue's row: a removal takes its person's row `for update` first,
        so a mention or a task owner never names someone a removal is taking
        out (the 20-uprev G2 review's order)."""

        return await share_memberships(
            session, organization_id=self._active_org(principal), user_ids=user_ids
        )

    async def _mention_members(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        mentions: list[UUID],
        *,
        thread: Thread | None = None,
    ) -> list[UUID]:
        named = [user_id for user_id in mentions if user_id != principal.user_id]
        if named and thread is not None:
            self._mentions_need_a_revision(thread)
        return self._named(principal, mentions, await self._members(session, principal, named))

    @staticmethod
    def _mentions_need_a_revision(thread: Thread) -> None:
        """A mention lands on an Issue's revision (R122, R171): an Issue on a
        file alone or in a review session, and a Quick Review comment, name
        nobody."""

        if thread.quick_review_item_id is not None:
            raise VersionedApiError(
                422, "validation_error", "A Quick Review comment mentions nobody."
            )
        if thread.release_node_id is None:
            raise VersionedApiError(
                422, "validation_error", "Mentions need an issue on a revision."
            )

    @staticmethod
    def _named(
        principal: InteractiveUserPrincipal, mentions: list[UUID], members: set[UUID]
    ) -> list[UUID]:
        """The people a comment or an Issue names, in the order named, never
        its author (R122); each an org member, anyone else refused 422 with
        the ids. A guest is never an org member (R194)."""

        named = [user_id for user_id in mentions if user_id != principal.user_id]
        outside = [user_id for user_id in named if user_id not in members]
        if outside:
            raise VersionedApiError(
                422,
                "validation_error",
                "Mention people in the org.",
                details={"mentions": [str(user_id) for user_id in outside]},
            )
        return named

    @staticmethod
    def _require_owner(owner_id: UUID, members: set[UUID]) -> None:
        """A task's owner is an org member (R124); a guest or anyone else is
        refused."""

        if owner_id not in members:
            raise VersionedApiError(
                422,
                "validation_error",
                "A task's owner must be in the org.",
                details={"owner_id": str(owner_id)},
            )

    async def _sync_mentions(
        self,
        session: AsyncSession,
        thread: Thread,
        author_id: UUID,
        named: list[UUID],
        *,
        message_id: UUID | None,
        operation_id: UUID,
    ) -> bool:
        """An edit's mentions of an Issue's text or one comment (R174, R248):
        a person named with no row for it gets one; a removed name's unopened
        row goes, its opened row stays. Run under the Issue's row lock, so a
        repeat adds nothing and each person holds at most one unopened row per
        text. Answers whether any row changed.

        A removed name's Inbox item stays as it is, read or not: the foreign
        key sets its `mention_id` null, and no `inbox.changed.v1` is sent
        (activity-inbox, decision Q2)."""

        statement = (
            select(ThreadMention)
            .where(
                ThreadMention.org_id == thread.org_id,
                ThreadMention.thread_id == thread.id,
                ThreadMention.message_id.is_(None)
                if message_id is None
                else ThreadMention.message_id == message_id,
            )
            .order_by(ThreadMention.id)
            .with_for_update()
        )
        rows = list((await session.execute(statement)).scalars())
        present = {row.mentioned_user_id for row in rows}
        added = [user_id for user_id in named if user_id not in present]
        await self._add_mentions(
            session, thread, author_id, added, message_id=message_id, operation_id=operation_id
        )
        gone = [row for row in rows if row.mentioned_user_id not in named and row.cleared_at is None]
        if gone:
            await session.execute(
                delete(ThreadMention).where(
                    ThreadMention.org_id == thread.org_id,
                    ThreadMention.id.in_([row.id for row in gone]),
                )
            )
        return bool(added or gone)

    @staticmethod
    async def _add_mentions(
        session: AsyncSession,
        thread: Thread,
        author_id: UUID,
        named: list[UUID],
        *,
        message_id: UUID | None,
        operation_id: UUID,
    ) -> None:
        """One mention row for each person named (R122, R171), with their
        email queued (`enqueue_mentions`). Each named person follows the Issue
        and gets a `mentioned` Inbox item that points at their row
        (activity-inbox; a mention is not a Queue row, D7), so the rows are
        flushed for their ids."""

        rows = [
            ThreadMention(
                org_id=thread.org_id,
                thread_id=thread.id,
                message_id=message_id,
                mentioned_user_id=user_id,
                created_by=author_id,
            )
            for user_id in named
        ]
        session.add_all(rows)
        if named:
            await enqueue_mentions(
                session,
                org_id=thread.org_id,
                project_id=thread.project_id,
                thread_id=thread.id,
                actor_user_id=author_id,
                mentioned_user_ids=named,
            )
            await session.flush()
            if thread.project_id is not None:
                await auto_follow(
                    session,
                    org_id=thread.org_id,
                    thread_id=thread.id,
                    user_ids=named,
                    source="mentioned",
                )
            await write_mentions(
                session,
                org_id=thread.org_id,
                project_id=thread.project_id,
                thread_id=thread.id,
                actor_user_id=author_id,
                operation_id=operation_id,
                message_id=message_id,
                mentions=[(row.mentioned_user_id, row.id) for row in rows],
            )

    async def put_markup(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: MarkupCommand,
        operation_id: UUID,
    ) -> AnnotationProjection:
        request_hash = _hash_payload(
            "thread.markup.put",
            thread_id=thread_id,
            payload=command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> AnnotationProjection:
            await self._authorize_thread(session, principal, thread_id, "threads.write")
            await activate_app_request_executor(session)
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.write", lock=True
            )
            assert policy.thread is not None
            thread = policy.thread
            if thread.file_version_id is None:
                raise VersionedApiError(409, "markup_invalid", "The issue has no file for markup.")
            self._deny_archived(thread)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.markup.put",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            annotation = (
                await session.execute(
                    select(Annotation)
                    .where(
                        Annotation.org_id == thread.org_id,
                        Annotation.thread_id == thread.id,
                        Annotation.shape == "freehand",
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if replay is None:
                provenance_changed = False
                if command.mode == "append":
                    geometry = (
                        {"strokes": command.strokes, "hasCaption": False}
                        if annotation is None
                        else {
                            "strokes": [
                                *list(annotation.geometry.get("strokes", [])),
                                *list(command.strokes or []),
                            ],
                            "hasCaption": bool(annotation.geometry.get("hasCaption", False)),
                        }
                    )
                    if annotation is None:
                        annotation = Annotation(
                            thread_id=thread.id,
                            file_version_id=thread.file_version_id,
                            created_by=principal.user_id,
                            page_number=1,
                            shape="freehand",
                            geometry=geometry,
                            org_id=thread.org_id,
                        )
                        session.add(annotation)
                        provenance_changed = True
                    else:
                        if geometry != annotation.geometry:
                            provenance_changed = True
                        annotation.geometry = geometry
                else:
                    if annotation is None or annotation.geometry != command.expected_geometry:
                        raise VersionedApiError(409, "thread_stale", "The markup changed before this update.")
                    if annotation.geometry != (command.geometry or {}):
                        # An identical replacement (expected == current ==
                        # replacement) still stores its receipt and returns
                        # the annotation contract, but is a no-op for
                        # provenance.
                        provenance_changed = True
                    annotation.geometry = command.geometry or {}
                if provenance_changed:
                    await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
                    await touch_quick_review(session, principal, thread.quick_review_item_id)
                    await self._report(session, thread, "edited", principal.user_id, operation_id)
                await session.flush()
                assert annotation is not None
                self._repository.add_receipt(
                    session,
                    principal,
                    command_kind="thread.markup.put",
                    operation_id=operation_id,
                    request_hash=request_hash,
                    project_id=thread.project_id,
                    quick_review_item_id=thread.quick_review_item_id,
                    result={"annotation_id": str(annotation.id), "thread_id": str(thread.id)},
                )
                await session.flush()
            if annotation is None:
                raise VersionedApiError(409, "markup_not_reconciled", "The saved markup could not be reconciled.")
            await session.refresh(annotation)
            return AnnotationProjection.model_validate(
                self._repository.annotation_payload(annotation)
            )

        return await self._run(principal, operation)

    async def delete_markup(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: DeleteMarkupCommand,
        operation_id: UUID,
    ) -> OperationReceipt:
        request_hash = _hash_payload(
            "thread.markup.delete",
            thread_id=thread_id,
            payload=command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> OperationReceipt:
            await self._authorize_thread(session, principal, thread_id, "threads.write")
            await activate_app_request_executor(session)
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.write", lock=True
            )
            assert policy.thread is not None
            self._deny_archived(policy.thread)
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.markup.delete",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is None:
                annotation = (
                    await session.execute(
                        select(Annotation)
                        .where(
                            Annotation.org_id == policy.thread.org_id,
                            Annotation.thread_id == thread_id,
                            Annotation.shape == "freehand",
                        )
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                if annotation is None or annotation.geometry != command.expected_geometry:
                    raise VersionedApiError(409, "thread_stale", "The markup changed before this update.")
                await session.delete(annotation)
                # The annotation existed and matched, so the deletion is real.
                await stamp_thread_edit(
                    session, policy.thread, editor_user_id=principal.user_id
                )
                await touch_quick_review(session, principal, policy.thread.quick_review_item_id)
                await self._report(
                    session, policy.thread, "edited", principal.user_id, operation_id
                )
                self._repository.add_receipt(
                    session,
                    principal,
                    command_kind="thread.markup.delete",
                    operation_id=operation_id,
                    request_hash=request_hash,
                    project_id=policy.thread.project_id,
                    quick_review_item_id=policy.thread.quick_review_item_id,
                    result={"thread_id": str(thread_id)},
                )
                await session.flush()
            return OperationReceipt(operation_id=operation_id, thread_id=thread_id)

        return await self._run(principal, operation)

    async def archive_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: ThreadLifecycleCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        request_hash = _hash_payload(
            "thread.archive",
            thread_id=thread_id,
            expected_version=command.expected_version,
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            await self._authorize_thread(
                session, principal, thread_id, "threads.write"
            )
            await activate_app_request_executor(session)
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.write", lock=True
            )
            assert policy.thread is not None
            thread = policy.thread
            self._require_ordinary_project_thread(thread)
            if thread.review_session_id is not None:
                raise VersionedApiError(
                    422, "validation_error", "Review feedback cannot be archived."
                )
            await session.execute(
                text("select set_config('request.operation_id', :value, true)"),
                {"value": str(operation_id)},
            )
            # Replay works after the archive marker is set: the receipt
            # returns the original result without a second mutation.
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.archive",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._repository.issue_projection(session, thread)
            if command.expected_version is not None and (
                thread.updated_at != command.expected_version
            ):
                raise VersionedApiError(
                    409, "thread_stale", "The issue changed before this update could be applied."
                )
            if thread.archived_at is None:
                thread.archived_at = datetime.now(UTC)
                thread.archived_by = principal.user_id
                # Archiving scraps the open tasks; a restore brings exactly
                # these back (R127).
                await self._scrap_open_tasks(
                    session,
                    thread,
                    reason="issue_archived",
                    by=principal.user_id,
                    at=thread.archived_at,
                )
                await self._archive_activity(session, thread, True, principal.user_id, operation_id)
                # A real archive is a status edit for provenance purposes.
                await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
                await touch_quick_review(session, principal, thread.quick_review_item_id)
                await self._report(session, thread, "archived", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="thread.archive",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def restore_issue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: ThreadLifecycleCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        request_hash = _hash_payload(
            "thread.restore",
            thread_id=thread_id,
            expected_version=command.expected_version,
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            await self._authorize_thread(session, principal, thread_id, "threads.write")
            await activate_app_request_executor(session)
            policy = await self._authorize_thread(
                session, principal, thread_id, "threads.write", lock=True
            )
            assert policy.thread is not None
            thread = policy.thread
            # The Issue's row first, so the archive the owners are read from
            # cannot land in between; then the owners' memberships `for
            # share`. A removal holding one of them takes only the Issues
            # holding that person's open tasks, and an archived Issue holds
            # none, so it never waits on this row while this waits on it.
            members = await share_memberships(
                session,
                organization_id=self._active_org(principal),
                user_ids=await self._archived_task_owners(
                    session, self._active_org(principal), thread_id
                ),
            )
            self._require_ordinary_project_thread(thread)
            if thread.review_session_id is not None:
                raise VersionedApiError(
                    422, "validation_error", "Review feedback cannot be restored."
                )
            await session.execute(
                text("select set_config('request.operation_id', :value, true)"),
                {"value": str(operation_id)},
            )
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.restore",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return await self._repository.issue_projection(session, thread)
            if command.expected_version is not None and (
                thread.updated_at != command.expected_version
            ):
                raise VersionedApiError(
                    409, "thread_stale", "The issue changed before this update could be applied."
                )
            if thread.archived_at is not None:
                thread.archived_at = None
                thread.archived_by = None
                await self._restore_archived_tasks(session, thread, members)
                await self._archive_activity(session, thread, False, principal.user_id, operation_id)
                await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
                await touch_quick_review(session, principal, thread.quick_review_item_id)
                await self._report(session, thread, "restored", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="thread.restore",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def _locked_pin_thread(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        thread_id: UUID,
        *,
        draft_id: UUID | None = None,
    ) -> tuple[LoadedThreadPolicy, Thread]:
        """Authorize and lock the pin command's target thread only; a pin on a
        draft's model first takes the project's lock, then the node's and the
        draft's rows (`_lock_pin_draft`), before the Issue's.

        Every NEW-mutation guard (freeze, eligibility, CAS) runs after the
        authorized receipt lookup in the entrypoints, so a response-loss
        retry with the original expected_version replays instead of 409ing.
        """
        first = await self._authorize_thread(session, principal, thread_id, "threads.write")
        await activate_app_request_executor(session)
        seen = first.thread
        if (
            draft_id is not None
            and seen is not None
            and seen.part_id is not None
            and seen.project_id is not None
        ):
            await self._authorize_project(
                session, principal, seen.project_id, "threads.write", lock=True
            )
            await self._lock_pin_draft(
                session, seen.org_id, part_id=seen.part_id, draft_id=draft_id
            )
        policy = await self._authorize_thread(
            session, principal, thread_id, "threads.write", lock=True
        )
        assert policy.thread is not None
        return policy, policy.thread

    def _require_pin_command_target(
        self,
        policy: LoadedThreadPolicy,
        principal: InteractiveUserPrincipal,
        thread: Thread,
        command: PutThreadPinCommand | DeleteThreadPinCommand,
    ) -> None:
        """New-mutation eligibility for a pin command, after replay.

        The archived freeze precedes every other pin guard: a frozen comment
        reports the freeze, whatever its shape.
        """
        self._deny_archived(thread)
        self._require_ordinary_project_thread(thread)
        if thread.review_session_id is not None:
            raise VersionedApiError(
                422, "validation_error", "Review feedback cannot carry a placed pin."
            )
        if thread.release_node_id is None and thread.file_version_id is None:
            # An Issue on nothing takes no pin. A project Issue on a file
            # alone places, moves and removes its pin on that file
            # (`_file_issue_pin`; cad-lab-port-v2 D7, EK5A, 20.6B).
            raise VersionedApiError(
                409, "pin_invalid", "Only an issue on a file or a revision takes a pin."
            )
        if thread.status not in ("open", "in_progress"):
            # A resolved or closed comment's pin controls are dead: no new
            # anchor and no later placement, update, or replacement. The
            # bucket vocabulary keeps in_progress in the open bucket.
            raise VersionedApiError(
                409, "pin_invalid", "A closed issue cannot change its pin."
            )
        if (
            command.expected_version is not None
            and thread.updated_at != command.expected_version
        ):
            raise VersionedApiError(
                409, "thread_stale", "The issue changed before this update could be applied."
            )

    async def _thread_pin_annotations(
        self, session: AsyncSession, thread: Thread
    ) -> list[Annotation]:
        """The thread's one pin, on its model or its drawing (R325): the
        single row `issue_pin_filter` names.

        Pin commands address the pin only; rectangles, circles, a raise's own
        2D annotation and freehand markup are other annotations and survive
        untouched. A legacy duplicate is reported as a conflict, never
        cleaned up.
        """
        annotations = list(
            (
                await session.execute(
                    select(Annotation)
                    .where(
                        Annotation.org_id == thread.org_id,
                        Annotation.thread_id == thread.id,
                        issue_pin_filter(),
                    )
                    .order_by(Annotation.created_at, Annotation.id)
                )
            ).scalars()
        )
        if len(annotations) > 1:
            raise VersionedApiError(
                409,
                "thread_conflict",
                "The issue carries a legacy duplicate pin and cannot be changed safely.",
            )
        return annotations

    async def _materialize_severity(self, session: AsyncSession, thread: Thread) -> str | None:
        # Caller owns the Issue row lock. Read all pins deterministically, without
        # changing duplicate legacy records or inventing an unknown assessment.
        pin = (await session.execute(select(Annotation).where(
            Annotation.org_id == thread.org_id, Annotation.thread_id == thread.id,
            issue_pin_filter(),
        ).order_by(Annotation.created_at, Annotation.id).limit(1))).scalar_one_or_none()
        severity, _source = effective_issue_severity(thread, pin, await self._detail(session, thread))
        if severity is not None:
            thread.severity = severity
        return severity

    async def _change_severity(self, session: AsyncSession, thread: Thread, principal: InteractiveUserPrincipal, severity: str) -> bool:
        previous = await self._materialize_severity(session, thread)
        thread.severity = severity
        pins = (await session.execute(select(Annotation).where(
            Annotation.org_id == thread.org_id, Annotation.thread_id == thread.id, issue_pin_filter(),
        ))).scalars()
        for pin in pins:
            pin.severity = severity
        if previous == severity:
            return False
        names = await self._repository.person_names(session, {principal.user_id})
        actor = names.get(principal.user_id) or "Someone"
        labels = {"crit": "Critical", "maj": "Major", "min": "Minor"}
        body = (f"{actor} set severity to {labels[severity]}." if previous is None else
                f"{actor} changed {labels[previous]} to {labels[severity]}.")
        session.add(ThreadMessage(
            org_id=thread.org_id, thread_id=thread.id, author_id=principal.user_id,
            message_type="system", body=body,
            activity={"type": "issue_severity_changed", "from": previous, "to": severity},
        ))
        return True

    async def put_issue_pin(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: PutThreadPinCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        request_hash = _hash_payload(
            "thread.pin.put",
            thread_id=thread_id,
            payload=command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            policy, thread = await self._locked_pin_thread(
                session, principal, thread_id, draft_id=command.draft_id
            )
            await session.execute(
                text("select set_config('request.operation_id', :value, true)"),
                {"value": str(operation_id)},
            )
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.pin.put",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                # Response-loss replay: the Issue as it stands, with no
                # re-applied mutation. The UI's retry carries the now-stale
                # original expected_version, which must never reach the CAS
                # check.
                return await self._repository.issue_projection(session, thread)
            self._deny_archived(thread)
            self._require_pin_command_target(policy, principal, thread, command)
            annotations = await self._thread_pin_annotations(session, thread)
            annotation = annotations[0] if annotations else None
            severity = await self._materialize_severity(session, thread)
            if severity is None:
                raise VersionedApiError(422, "validation_error", "Choose the issue severity before placing a pin.", {"field": "severity"})
            if command.severity != severity:
                raise VersionedApiError(409, "thread_conflict", "The issue severity changed. Refresh before moving its pin.", {"field": "severity", "reason": "pin_severity_mismatch"})
            if annotation is not None and annotation.file_version_id != command.file_version_id:
                raise VersionedApiError(
                    409, "thread_conflict", "Remove the existing pin before choosing a different file.",
                    {"reason": "pin_target_change_requires_remove"},
                )
            if thread.release_node_id is None:
                pinned, label, target = await self._file_issue_pin(
                    session, principal, thread, annotation, command
                )
            else:
                release = await self._release(
                    session, thread.org_id, project_id=thread.project_id,
                    part_id=thread.part_id, release_node_id=thread.release_node_id,
                )
                pinned, label, target = await self._pin_file(
                    session, principal, part_id=thread.part_id, release=release,
                    file_version_id=command.file_version_id, draft_id=command.draft_id,
                    existing_thread=thread,
                )
            kind = self._pin_change_kind(annotation, command.position)
            placement = self._pin_placement(target, command.position, annotation)
            provenance_changed = False
            if annotation is not None:
                if any(getattr(annotation, key) != value for key, value in placement.items()) or (
                    annotation.severity != command.severity
                ):
                    for key, value in placement.items():
                        setattr(annotation, key, value)
                    annotation.severity = command.severity
                    provenance_changed = True
            else:
                annotation = Annotation(
                    thread_id=thread.id,
                    file_version_id=command.file_version_id,
                    created_by=principal.user_id,
                    **placement,
                    severity=command.severity,
                    draft_label=label,
                    org_id=thread.org_id,
                )
                session.add(annotation)
                provenance_changed = True
            if thread.pinned_file_version_id != pinned:
                thread.pinned_file_version_id = pinned
                provenance_changed = True
            if provenance_changed:
                await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
                await touch_quick_review(session, principal, thread.quick_review_item_id)
                await self._report(session, thread, kind, principal.user_id, operation_id)
            await session.flush()
            self._repository.add_receipt(
                session,
                principal,
                command_kind="thread.pin.put",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"annotation_id": str(annotation.id), "thread_id": str(thread.id)},
            )
            await session.flush()
            await session.refresh(thread)
            await session.refresh(annotation)
            # The Issue with its pin, as every Issue command answers: the
            # surface's next write carries the new `updated_at`.
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    async def delete_issue_pin(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        command: DeleteThreadPinCommand,
        operation_id: UUID,
    ) -> ThreadProjection:
        request_hash = _hash_payload(
            "thread.pin.delete",
            thread_id=thread_id,
            expected_version=command.expected_version,
        )

        async def operation(session: AsyncSession) -> ThreadProjection:
            policy, thread = await self._locked_pin_thread(
                session, principal, thread_id
            )
            await session.execute(
                text("select set_config('request.operation_id', :value, true)"),
                {"value": str(operation_id)},
            )
            replay = await self._receipt_result(
                session,
                principal,
                command_kind="thread.pin.delete",
                operation_id=operation_id,
                request_hash=request_hash,
            )
            if replay is not None:
                # Response-loss replay: the Issue as it stands, no second
                # removal — like PUT, before the CAS check.
                return await self._repository.issue_projection(session, thread)
            self._deny_archived(thread)
            self._require_pin_command_target(policy, principal, thread, command)
            annotations = await self._thread_pin_annotations(session, thread)
            if not annotations:
                raise VersionedApiError(
                    409, "pin_invalid", "The issue has no pin to remove."
                )
            annotation = annotations[0]
            await self._materialize_severity(session, thread)
            await session.delete(annotation)
            thread.pinned_file_version_id = None
            # A real pin removal is an annotation edit for provenance.
            await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
            await touch_quick_review(session, principal, thread.quick_review_item_id)
            await self._report(session, thread, "pin_removed", principal.user_id, operation_id)
            self._repository.add_receipt(
                session,
                principal,
                command_kind="thread.pin.delete",
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=thread.project_id,
                quick_review_item_id=thread.quick_review_item_id,
                result={"annotation_id": str(annotation.id), "thread_id": str(thread_id)},
            )
            await session.flush()
            await session.refresh(thread)
            return await self._repository.issue_projection(session, thread)

        return await self._run(principal, operation)

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ValueError("An active organization is required for collaboration.")
        return principal.requested_org_id
