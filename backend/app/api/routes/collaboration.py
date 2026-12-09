from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Path, Query

from app.api.contracts import OPERATION_ID_HEADER, api_key_scope
from app.api.dependencies import (
    require_request_credentials,
    require_supabase_user,
)
from app.api.routes.thread_attachments import get_thread_attachment_service
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.runtime_database import get_runtime_database
from app.schemas.collaboration import (
    IssuePinScope, IssueSort, PinDimension, PinSeverity, ThreadType,
    ISSUE_PAGE_DEFAULT,
    ISSUE_PAGE_MAX,
    AnnotationProjection,
    CarryIssueCommand,
    CloseIssueCommand,
    CollaborationProjection,
    CompleteTaskCommand,
    FollowIssueCommand,
    MarkReadCommand,
    NewTask,
    ReadProjection,
    ReopenTaskCommand,
    TaskProjection,
    UpdateTaskCommand,
    CreateMessageCommand,
    DeleteMarkupCommand,
    DeleteThreadPinCommand,
    EditCommentCommand,
    MarkupCommand,
    MessageProjection,
    OperationReceipt,
    PlacePinCommand,
    ProjectIssueCommand,
    PutThreadPinCommand,
    RaiseIssueCommand,
    RevisionSummariesRequest,
    RevisionSummariesResponse,
    ThreadBucket,
    ThreadLifecycleCommand,
    ThreadMessagePage,
    ThreadProjection,
    UpdateThreadCommand,
)
from app.services.collaboration_catalog import (
    RepositoryCollaborationService as CollaborationService,
)
from app.services.collaboration_summaries import (
    RepositoryCollaborationSummaryService as CollaborationSummaryService,
)
from app.services.thread_attachment_catalog import (
    RepositoryThreadAttachmentService as ThreadAttachmentService,
)


router = APIRouter()
OperationId = Annotated[UUID, Header(alias=OPERATION_ID_HEADER)]


@lru_cache(maxsize=1)
def get_collaboration_service() -> CollaborationService:
    return CollaborationService(get_runtime_database())


@lru_cache(maxsize=1)
def get_collaboration_summary_service() -> CollaborationSummaryService:
    return CollaborationSummaryService(get_runtime_database())


@router.get(
    "/projects/{project_id}/collaboration",
    response_model=CollaborationProjection,
    openapi_extra=api_key_scope("issues:read"),
    description=(
        "Read Project collaboration. Supply part_id and release_node_id together "
        "for one revision's Issues; optionally add file_version_id for one of its "
        "files. For the viewer's list use file_version_id and dimension=2d|3d with "
        "pin_scope=pinned (Issues pinned on this file), older_revision (pinned on an older "
        "revision's model instead; each row carries pinned_on_revision), on_drawing (a 3D read "
        "of a revision only: pinned on this revision's drawing instead, the list's On 2D row) or "
        "unpinned (the rest: a pin on a draft's file or nowhere), with draft_id when entering a "
        "live draft file; every such answer carries bucket_counts, the revision's tab counts. A "
        "project file (no part_id) takes pinned, older_revision and unpinned on the file alone (it "
        "has one view, so no on_drawing): this version's Issues; older_revision then means an Issue "
        "whose pin sits on an earlier version of the file, and each row carries pinned_on_version. "
        "Existing "
        "pins retain authorized same-file access after draft retirement. matching_counts "
        "uses the same scope/search/kind/severity/pin filters before bucket filtering and paging."
    ),
)
async def get_project_collaboration(
    project_id: UUID,
    file_version_id: Annotated[
        UUID | None,
        Query(
            description=(
                "Optional File Version the revision holds, for its Issues only; "
                "requires part_id and release_node_id."
            )
        ),
    ] = None,
    part_id: Annotated[
        UUID | None,
        Query(description="The node whose revision's Issues are read."),
    ] = None,
    release_node_id: Annotated[
        UUID | None,
        Query(description="The revision, its release node; requires part_id."),
    ] = None,
    review_session_id: UUID | None = None,
    exclude_review_session_id: Annotated[list[UUID] | None, Query()] = None,
    exclude_all_review_sessions: bool = False,
    include_snapshot_threads: bool = False,
    thread_bucket: ThreadBucket | None = Query(
        default=None,
        description=(
            "Optional status bucket: `open` (open|in_progress), `closed` "
            "(resolved|closed), or `archived` (archive marker, original "
            "status retained). Omitted returns the existing non-archived "
            "behavior."
        ),
    ),
    pin_scope: IssuePinScope = "all",
    kind: Annotated[list[ThreadType] | None, Query(max_length=4)] = None,
    severity: Annotated[list[PinSeverity] | None, Query(max_length=3)] = None,
    title_query: Annotated[str, Query(max_length=200)] = "",
    sort: IssueSort = "default",
    draft_id: UUID | None = None,
    dimension: PinDimension | None = None,
    thread_limit: Annotated[
        int,
        Query(ge=1, le=ISSUE_PAGE_MAX, description="The page size."),
    ] = ISSUE_PAGE_DEFAULT,
    message_limit: Annotated[
        int,
        Query(
            ge=0,
            le=200,
            description=(
                "Messages (comments, system and decision lines) carried inside "
                "each Issue, its first ones; 0 sends the counts, `participants` "
                "and `unread` alone."
            ),
        ),
    ] = 200,
    attachment_limit: Annotated[int, Query(ge=1, le=100)] = 100,
    cursor: Annotated[
        str | None,
        Query(
            max_length=512,
            description=(
                "The page's `next_cursor`. The list is live, not a snapshot: a walk may "
                "repeat or miss an Issue whose activity changed; the caller drops repeats "
                "by id and refetches on `issue.changed.v1`."
            ),
        ),
    ] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> CollaborationProjection:
    return await service.project_collaboration(
        principal,
        project_id=project_id,
        file_version_id=file_version_id,
        part_id=part_id,
        release_node_id=release_node_id,
        review_session_id=review_session_id,
        exclude_review_session_ids=tuple(exclude_review_session_id or ()),
        exclude_all_review_sessions=exclude_all_review_sessions,
        include_snapshot_threads=include_snapshot_threads,
        thread_bucket=thread_bucket,
        pin_scope=pin_scope,
        kinds=tuple(kind or ()),
        severities=tuple(severity or ()),
        title_query=title_query,
        sort=sort,
        draft_id=draft_id,
        dimension=dimension,
        thread_limit=thread_limit,
        message_limit=message_limit,
        attachment_limit=attachment_limit,
        cursor=cursor,
    )


@router.get(
    "/issues/{issue_id}",
    response_model=ThreadProjection,
    openapi_extra=api_key_scope("issues:read"),
    description=(
        "Read one Issue with its tasks; a list row carries only their counts. "
        "`messages` are its newest `message_limit` messages (comments, system and "
        "decision lines), oldest first; "
        "`messages_truncated` says older ones read on `/issues/{id}/comments`."
    ),
)
async def get_issue(
    issue_id: UUID,
    message_limit: Annotated[int, Query(ge=0, le=200)] = 200,
    attachment_limit: Annotated[int, Query(ge=1, le=100)] = 100,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.get_issue(
        principal,
        thread_id=issue_id,
        message_limit=message_limit,
        attachment_limit=attachment_limit,
    )


@router.get(
    "/issues/{issue_id}/comments",
    response_model=ThreadMessagePage,
    openapi_extra=api_key_scope("issues:read"),
)
async def get_issue_comments(
    issue_id: UUID,
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadMessagePage:
    return await service.issue_comments(
        principal,
        thread_id=issue_id,
        after_message_id=cursor,
        limit=limit,
    )


@router.post(
    "/projects/{project_id}/issues",
    response_model=ThreadProjection,
    description=(
        "Raise an Issue on a project file alone, or add review feedback in a "
        "review session (the markup tool, the GDT tool, DFM's composer, a "
        "review's Add feedback). A body naming a node or a revision is 422: "
        "raise it on the revision."
    ),
)
async def create_project_issue(
    project_id: UUID,
    command: ProjectIssueCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.create_project_issue(
        principal, project_id=project_id, command=command, operation_id=operation_id
    )


@router.post(
    "/parts/{part_id}/revisions/{revision_number}/pins",
    response_model=ThreadProjection,
    description=(
        "Publish one Issue with kind, title, required body, severity, mentions, "
        "one exact-file pin and selected ready staged images in one transaction. "
        "The opening body is not duplicated as a comment. The file must be the "
        "revision's model/drawing or an eligible live draft's slot; a draft pin "
        "belongs to its from-revision. Matching operation replay reauthorizes "
        "the caller and returns the existing Issue before new-target checks. "
        "Use the identical operation and payload to reconcile an uncertain result; "
        "cancellation never deletes an adopted Issue."
    ),
)
async def place_pin(
    part_id: UUID,
    revision_number: Annotated[int, Path(ge=1)],
    command: PlacePinCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.place_pin(
        principal,
        part_id=part_id,
        revision_number=revision_number,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/parts/{part_id}/revisions/{revision_number}/issues",
    response_model=ThreadProjection,
    description=(
        "Raise an Issue on one revision of a node: a question, a finding, a "
        "blocker or a note. An empty Rev 1 takes Issues. A body naming a draft "
        "answers 409 raise_on_revision with the draft's from_revision; a "
        "revision the node does not hold answers 404."
    ),
)
async def raise_issue(
    part_id: UUID,
    revision_number: Annotated[int, Path(ge=1)],
    command: RaiseIssueCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.raise_issue(
        principal,
        part_id=part_id,
        revision_number=revision_number,
        command=command,
        operation_id=operation_id,
    )


@router.patch(
    "/issues/{issue_id}", response_model=ThreadProjection,
    description=(
        "Edit authorized Issue fields. Optional thread_type selects question, finding, blocker or note "
        "without changing severity or creation provenance; omission preserves the kind. Supplying "
        "thread_type requires the Issue updated_at as timezone-aware expected_version. Stale edits "
        "return 409 thread_stale; matching immutable operation replay precedes the version check."
    ),
)
async def patch_issue(
    issue_id: UUID,
    command: UpdateThreadCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.update_issue(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/issues/{issue_id}/close",
    response_model=ThreadProjection,
    description=(
        "Close an Issue with how it ended. The outcome is required unless the "
        "Issue is a note (422 outcome_required). Its open tasks are scrapped "
        "(scrap_reason issue_closed) and a reopen brings exactly those back; its "
        "Carry mark is cleared; closing a closed Issue replaces the outcome."
    ),
)
async def close_issue(
    issue_id: UUID,
    command: CloseIssueCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.close_issue(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/issues/{issue_id}/reopen",
    response_model=ThreadProjection,
    description=(
        "Reopen a closed Issue. It reads reopened and keeps its outcome, with "
        "who closed it when, for the dimmed line; an open Issue is left as it is. "
        "The tasks that close scrapped come back open, reopened by the caller; "
        "one whose owner has left the org stays scrapped and reads owner_removed. "
        "A task scrapped by a close made before 20 Sep 2026 stays scrapped. "
        "A comment on a closed Issue reopens it the same way."
    ),
)
async def reopen_issue(
    issue_id: UUID,
    command: ThreadLifecycleCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.reopen_issue(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/issues/{issue_id}/carry",
    response_model=ThreadProjection,
    description=(
        "Mark an open Issue on a released revision to move to the next "
        "revision at release, or unmark it. Anything else is 409 "
        "carry_not_allowed."
    ),
)
async def carry_issue(
    issue_id: UUID,
    command: CarryIssueCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.carry_issue(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.put(
    "/issues/{issue_id}/follow",
    response_model=ThreadProjection,
    description=(
        "Follow or unfollow an Issue. A follower gets an Inbox item when it is "
        "commented on, closed or reopened; mentions and tasks reach a person "
        "whether they follow or not, and taking part again never undoes an "
        "unfollow. Any member who can read the Issue may choose; an Issue the "
        "caller cannot read is 404 and an Issue with no project (a Quick Review "
        "comment) is 422. Answers the Issue with the caller's `following`. "
        "Following is not activity: no event, no `updated_at` change."
    ),
)
async def follow_issue(
    issue_id: UUID,
    command: FollowIssueCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.follow_issue(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/issues/{issue_id}/tasks",
    response_model=TaskProjection,
    description=(
        "Add a task to an open Issue: investigate, change or verify, a title, "
        "an owner in the org, an optional due date and the type's fields. "
        "Refused on a closed issue (409 issue_closed) or an archived one."
    ),
)
async def create_task(
    issue_id: UUID,
    command: NewTask,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> TaskProjection:
    return await service.create_task(
        principal, thread_id=issue_id, command=command, operation_id=operation_id
    )


@router.patch(
    "/tasks/{task_id}",
    response_model=TaskProjection,
    description=(
        "Change an open task's title, owner, due date or fields; a field sent "
        "null is cleared. A task that is not open is 409 task_not_open."
    ),
)
async def update_task(
    task_id: UUID,
    command: UpdateTaskCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> TaskProjection:
    return await service.update_task(
        principal, task_id=task_id, command=command, operation_id=operation_id
    )


@router.post(
    "/tasks/{task_id}/complete",
    response_model=TaskProjection,
    description=(
        "Complete an open task: a Verify with its result (pass, "
        "pass_with_conditions naming the conditions, fail) and a value; an "
        "Investigate with its finding or nothing; a Change with nothing."
    ),
)
async def complete_task(
    task_id: UUID,
    command: CompleteTaskCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> TaskProjection:
    return await service.complete_task(
        principal, task_id=task_id, command=command, operation_id=operation_id
    )


@router.post(
    "/tasks/{task_id}/scrap",
    response_model=TaskProjection,
    description="Scrap an open task; it reads scrap_reason scrapped.",
)
async def scrap_task(
    task_id: UUID,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> TaskProjection:
    return await service.scrap_task(principal, task_id=task_id, operation_id=operation_id)


@router.post(
    "/tasks/{task_id}/reopen",
    response_model=TaskProjection,
    description=(
        "Reopen a completed or scrapped task. A task whose owner has left the "
        "org needs a new owner_id."
    ),
)
async def reopen_task(
    task_id: UUID,
    command: ReopenTaskCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> TaskProjection:
    return await service.reopen_task(
        principal, task_id=task_id, command=command, operation_id=operation_id
    )


@router.post(
    "/me/reads",
    response_model=ReadProjection,
    description=(
        "The caller opened an Issue: their read moves to now, so it no longer "
        "reads unread, and their unopened mentions on it clear. Not activity: "
        "no Issue changes."
    ),
)
async def mark_read(
    command: MarkReadCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ReadProjection:
    return await service.mark_read(principal, command=command, operation_id=operation_id)


@router.delete("/issues/{issue_id}", response_model=OperationReceipt)
async def delete_issue(
    issue_id: UUID,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: CollaborationService = Depends(get_collaboration_service),
    attachment_service: ThreadAttachmentService = Depends(
        get_thread_attachment_service
    ),
) -> OperationReceipt:
    receipt = await service.delete_issue(
        principal,
        thread_id=issue_id,
        operation_id=operation_id,
    )
    # The command transaction has committed before Storage I/O starts. Durable
    # tombstones make this safe to replay if the response is lost or cleanup is
    # interrupted; the browser never needs bucket delete authority on HTTP.
    await attachment_service.reconcile_pending_deletions(principal, credentials)
    return receipt


@router.post(
    "/issues/{issue_id}/comments",
    response_model=MessageProjection,
    description=(
        "Comment on an Issue. With Issue write permission, a comment on a closed Issue "
        "reopens it and restores its scrapped tasks. Comment-only Guests leave its "
        "status and tasks unchanged."
    ),
)
async def post_issue_comment(
    issue_id: UUID,
    command: CreateMessageCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> MessageProjection:
    return await service.create_comment(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.patch(
    "/issues/{issue_id}/comments/{comment_id}",
    response_model=MessageProjection,
    description=(
        "Edit your own comment: its text and the whole list of people it "
        "names. A newly named person gets a mention; a removed name's unopened "
        "mention goes. Supply the message's updated_at as expected_version; "
        "a stale edit is refused with 409 comment_stale. Matching immutable "
        "operation replay precedes the version check. Anyone else is refused "
        "403 comment_edit_forbidden."
    ),
)
async def edit_issue_comment(
    issue_id: UUID,
    comment_id: UUID,
    command: EditCommentCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> MessageProjection:
    return await service.edit_comment(
        principal,
        thread_id=issue_id,
        comment_id=comment_id,
        command=command,
        operation_id=operation_id,
    )


@router.delete(
    "/issues/{issue_id}/comments/{comment_id}",
    response_model=OperationReceipt,
    description=(
        "Delete your own comment, with its mentions and attachments. Anyone "
        "else is refused 403 comment_delete_forbidden."
    ),
)
async def delete_issue_comment(
    issue_id: UUID,
    comment_id: UUID,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: CollaborationService = Depends(get_collaboration_service),
    attachment_service: ThreadAttachmentService = Depends(
        get_thread_attachment_service
    ),
) -> OperationReceipt:
    receipt = await service.delete_comment(
        principal,
        thread_id=issue_id,
        comment_id=comment_id,
        operation_id=operation_id,
    )
    # As a deleted Issue's: the command has committed; the tombstones make the
    # storage cleanup safe to replay.
    await attachment_service.reconcile_pending_deletions(principal, credentials)
    return receipt


@router.put(
    "/issues/{issue_id}/markup",
    response_model=AnnotationProjection,
    description=(
        "Append to or replace the Issue's freehand markup, the drawing DFM and "
        "the markup tool keep on its file. The pin, on a model or a drawing, "
        "is the pin route's."
    ),
)
async def put_issue_markup(
    issue_id: UUID,
    command: MarkupCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> AnnotationProjection:
    return await service.put_markup(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.delete("/issues/{issue_id}/markup", response_model=OperationReceipt)
async def delete_issue_markup(
    issue_id: UUID,
    command: DeleteMarkupCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> OperationReceipt:
    return await service.delete_markup(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/issues/{issue_id}/archive",
    response_model=ThreadProjection,
    description=(
        "Archive an Issue. It is frozen (every new change refused) until a "
        "restore and stays readable through the archived bucket; its open "
        "tasks are scrapped and nothing is deleted."
    ),
)
async def archive_issue(
    issue_id: UUID,
    command: ThreadLifecycleCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.archive_issue(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/issues/{issue_id}/restore",
    response_model=ThreadProjection,
    description=(
        "Restore an archived Issue. It keeps its status and returns to the "
        "ordinary lists and counts; the tasks the archive scrapped reopen, "
        "except those of someone no longer in the org."
    ),
)
async def restore_issue(
    issue_id: UUID,
    command: ThreadLifecycleCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.restore_issue(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.put(
    "/issues/{issue_id}/pin",
    response_model=ThreadProjection,
    description=(
        "Place or move the one pin of an open Issue: the file it sits on (the "
        "model or the drawing of the Issue's revision, or of a live draft from "
        "that revision, named by draft_id), its position and its severity. A "
        "pin on another file replaces the old one, on a model or a drawing "
        "alike (R325)."
    ),
)
async def put_issue_pin(
    issue_id: UUID,
    command: PutThreadPinCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.put_issue_pin(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.delete(
    "/issues/{issue_id}/pin",
    response_model=ThreadProjection,
    description=(
        "Remove the pin of an open Issue, on a model or a drawing. The markup "
        "delete does not address pins."
    ),
)
async def delete_issue_pin(
    issue_id: UUID,
    command: DeleteThreadPinCommand,
    operation_id: OperationId,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationService = Depends(get_collaboration_service),
) -> ThreadProjection:
    return await service.delete_issue_pin(
        principal,
        thread_id=issue_id,
        command=command,
        operation_id=operation_id,
    )


@router.post(
    "/projects/{project_id}/collaboration/revision-summaries",
    response_model=RevisionSummariesResponse,
    description=(
        "Read batched revision summaries for up to 100 exact saved-revision "
        "targets. Read-only: no operation id and no command receipts. The "
        "backend resolves each release node's promoted check-in; duplicates "
        "collapse and the response is sorted by (part_id, release_node_id)."
    ),
)
async def get_project_revision_summaries(
    project_id: UUID,
    request: RevisionSummariesRequest,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: CollaborationSummaryService = Depends(get_collaboration_summary_service),
) -> RevisionSummariesResponse:
    return await service.revision_summaries(
        principal,
        project_id=project_id,
        request=request,
    )
