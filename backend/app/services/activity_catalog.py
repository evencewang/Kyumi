from __future__ import annotations

import base64
import binascii
from collections.abc import Mapping
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy.exc import DBAPIError

from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import principal_transaction
from app.repositories.activity import ActivityRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.activity import (
    ActivityItemV1,
    ActivityPageV1,
    FileAddedSemanticV1,
    FileDeletedSemanticV1,
    FileRemovedSemanticV1,
    FileReplacedSemanticV1,
    RelatedAddedSemanticV1,
    RelatedRemovedSemanticV1,
    RevisionActivityItemV1,
    RevisionActivityPageV1,
    RevisionActivitySubjectV1,
    RevisionCreatedSemanticV1,
    RevisionReleasedSemanticV1,
    ThreadCommentedSemanticV1,
    ThreadArchivedSemanticV1,
    ThreadClosedSemanticV1,
    ThreadOpenedSemanticV1,
    ThreadReopenedSemanticV1,
    ThreadRestoredSemanticV1,
    UprevWithdrawnSemanticV1,
)
from app.services.activity_metadata import (
    revision_activity_actions,
    revision_activity_kind,
    project_activity_metadata,
    safe_activity_label,
)


class RepositoryActivityService:
    """Backend-scoped owner of the internal project activity feed."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: ActivityRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._repository = repository or ActivityRepository()
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ApiError(
                404,
                ErrorCode.PERMISSION_DENIED,
                "Project activity is unavailable.",
            )
        return principal.requested_org_id

    async def _subject_action_allowed(
        self,
        session,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
    ) -> bool:
        """One bounded policy evaluation for one subject action class.

        `project.read` gates the audit read itself; `threads.read` and
        `files.read` gate whether subject identities, names, content and
        links may project. Each is one project-policy load plus one
        evaluation per page request — constant regardless of page size, and
        the same mechanism the existing collaboration and file reads use, so
        role-level permission overrides (a member who keeps project.read but
        loses a subject action) decide it.
        """
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, action_key
        )
        decision = await self._authorizer.evaluate_in_transaction(
            session, policy.request
        )
        return decision.allowed

    async def get_project_activity(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> ActivityPageV1:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
                    raise ApiError(403, ErrorCode.PERMISSION_DENIED, "Project activity is unavailable for shared-node access.")
                policy = await self._organization_projects.load_project_policy(
                    session, principal, project_id, "project.read"
                )
                decision = await self._authorizer.evaluate_in_transaction(
                    session, policy.request
                )
                if not decision.allowed:
                    raise ApiError(
                        404,
                        ErrorCode.PERMISSION_DENIED,
                        "Project activity is unavailable.",
                    )
                rows = await self._repository.page(
                    session, organization_id, project_id=project_id
                )
        except ApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "Project activity could not be loaded right now.",
            ) from error
        return ActivityPageV1(items=[_item(row) for row in rows])

    async def get_all_activity(
        self,
        principal: InteractiveUserPrincipal,
    ) -> ActivityPageV1:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
                    return ActivityPageV1()
                policy = await self._organization_projects.load_organization_policy(
                    session, principal, organization_id, "org.read"
                )
                decision = await self._authorizer.evaluate_in_transaction(
                    session, policy.request
                )
                if not decision.allowed:
                    return ActivityPageV1()
                rows = await self._repository.page(
                    session,
                    organization_id,
                    visible_projects=(
                        self._organization_projects.visible_projects_statement(
                            principal
                        )
                    ),
                )
        except ApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "Activity could not be loaded right now.",
            ) from error
        return ActivityPageV1(items=[_item(row) for row in rows])

    async def get_revision_activity(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        revision_number: int,
        activity_filter: str = "all",
        cursor: str | None = None,
        limit: int = 50,
    ) -> RevisionActivityPageV1:
        """One revision's Activity, keyed by its release node (21-issues-tasks
        B12; R156, R176), with truthful keyset paging.

        Authorization rides the same project audit-read authority as the
        internal project feed; a caller who cannot read the project's audit
        rows gets the ordinary 404 and nothing else. A revision the node does
        not hold 404s before any row is selected. The empty result is
        truthful: no fallback read and no synthesized entries.
        """
        try:
            actions = revision_activity_actions(activity_filter)
        except ValueError:
            raise ApiError(
                400,
                ErrorCode.INVALID_REQUEST,
                "The activity filter is invalid.",
            ) from None
        organization_id = self._active_org(principal)
        # Two causes, two codes (the G3 fix, nit 17): a revision the node
        # does not hold, and a project the caller may not read.
        not_held = ApiError(
            404, ErrorCode.RESOURCE_NOT_FOUND, "The node does not hold this revision."
        )
        unavailable = ApiError(404, ErrorCode.PERMISSION_DENIED, "Revision activity is unavailable.")
        try:
            async with principal_transaction(self._database, principal) as session:
                # Audit payloads may name parents, sibling subjects, or older
                # placements. They have no shared-node projection contract.
                if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
                    raise ApiError(403, ErrorCode.PERMISSION_DENIED, "Revision activity is unavailable for shared-node access.")
                scope = await self._repository.revision_scope(
                    session, organization_id, part_id=part_id, revision_number=revision_number
                )
                if scope is None:
                    raise not_held
                project_id = scope["project_id"]
                policy = await self._organization_projects.load_project_policy(
                    session, principal, project_id, "project.read"
                )
                decision = await self._authorizer.evaluate_in_transaction(
                    session, policy.request
                )
                if not decision.allowed:
                    raise unavailable
                # Subject authority: one policy evaluation per action class.
                thread_subjects_authorized = await self._subject_action_allowed(
                    session, principal, project_id, "threads.read"
                )
                file_subjects_authorized = await self._subject_action_allowed(
                    session, principal, project_id, "files.read"
                )
                keyset = decode_activity_cursor(cursor)
                rows = await self._repository.revision_page(
                    session,
                    organization_id,
                    project_id=project_id,
                    part_id=part_id,
                    release_node_id=scope["release_node_id"],
                    actions=actions,
                    cursor_event_at=keyset[0] if keyset else None,
                    cursor_event_id=keyset[1] if keyset else None,
                    limit=limit + 1,
                )
        except ApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "Revision activity could not be loaded right now.",
            ) from error
        if len(rows) > limit:
            page_rows = rows[:limit]
            last_row = page_rows[-1]
            next_cursor = encode_activity_cursor(
                last_row["event_at"], last_row["id"]
            )
        else:
            page_rows = rows
            next_cursor = None
        return RevisionActivityPageV1(
            items=[
                _revision_item(
                    row,
                    part_id=part_id,
                    release_node_id=scope["release_node_id"],
                    revision_number=scope["revision_number"],
                    thread_subjects_authorized=thread_subjects_authorized,
                    file_subjects_authorized=file_subjects_authorized,
                )
                for row in page_rows
            ],
            next_cursor=next_cursor,
        )


def _item(row: Mapping[str, object]) -> ActivityItemV1:
    source_event_type = str(row["source_event_type"])
    source_table = str(row["source_table"])
    action = safe_activity_label(source_event_type) or "unknown_activity"
    entity_type = safe_activity_label(source_table) or "unknown"
    actor_user_id = row["actor_user_id"]
    metadata = row["metadata"]
    return ActivityItemV1(
        id=row["id"],
        project_id=row["project_id"],
        user_id=actor_user_id,
        action=action,
        entity_type=entity_type,
        entity_id=row["source_row_id"],
        metadata=project_activity_metadata(
            action,
            entity_type,
            metadata if isinstance(metadata, dict) else {},
        ),
        created_at=row["event_at"],
        user_name=(
            row["actor_display_name"]
            or row["profile_name"]
            or ("Unknown" if actor_user_id else "System")
        ),
        user_avatar_url=row["avatar_url"],
        project_name=(str(row["project_name"]) if row["project_name"] else None),
    )


def encode_activity_cursor(event_at: datetime, event_id: UUID) -> str:
    """The opaque keyset token for one (event_at, event_id) paging position."""
    payload = f"{event_at.isoformat()}|{event_id}"
    return base64.urlsafe_b64encode(payload.encode("utf-8")).decode(
        "ascii"
    ).rstrip("=")


def decode_activity_cursor(token: str | None) -> tuple[datetime, UUID] | None:
    """The paging position a cursor names, or None for the first page.

    Anything that is not a cursor the encoder produced is a 400, never a
    silent first page — a corrupted token must not silently rewind the feed.
    """
    if token is None:
        return None
    try:
        padded = token + "=" * (-len(token) % 4)
        payload = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        event_at_text, event_id_text = payload.rsplit("|", 1)
        event_at = datetime.fromisoformat(event_at_text)
        if event_at.tzinfo is None:
            raise ValueError("naive cursor timestamp")
        return event_at, UUID(event_id_text)
    except (ValueError, UnicodeDecodeError, binascii.Error):
        raise ApiError(
            400,
            ErrorCode.INVALID_REQUEST,
            "The activity cursor is invalid.",
        ) from None


def _thread_transition_semantic(old_status: str | None, new_status: str) -> str:
    """Map one persisted thread transition to its semantic variant name.

    Total over the durable status space: a transition into resolved/closed
    is a closure, a transition into open out of resolved/closed is a
    reopening, and anything else ending in open is an opening — the least
    invasive truthful mapping for any unexpected durable transition, never
    an invented one and never an error page.
    """
    if new_status in ("resolved", "closed"):
        return "thread_closed"
    if old_status in ("resolved", "closed"):
        return "thread_reopened"
    return "thread_opened"


def _revision_semantic(
    *,
    action: str,
    subject: RevisionActivitySubjectV1 | None,
    projected: dict[str, Any],
    row: Mapping[str, object],
    thread_subjects_authorized: bool,
    file_subjects_authorized: bool = False,
) -> Any:
    """One authorized semantic variant per canonical action, derived set-wise.

    Display labels exist only under the corresponding subject read
    authority — the flags the page request evaluated once per action class
    and the subject the statement resolved before any label projected. The
    redacted `projected` metadata (post subject-authority stripping) feeds
    the fields that come from persisted content, so an unauthorized subject
    naturally presents null labels. Semantics never carry identity.
    """
    if action in ("checkin_created", "revision_released"):
        node_label = row["revision_node_label"]
        label_text = str(node_label).strip() if node_label else ""
        revision_number = row["revision_number"]
        label = label_text or (f"Rev {revision_number}" if revision_number is not None else None)
        # The first Check-in on the node's first revision is the node's
        # creation, whatever number it was born at (R334). A page read before
        # that column existed falls back to Rev 1.
        first_revision = row.get("revision_is_first")
        if first_revision is None:
            first_revision = revision_number is None or revision_number == 1
        if action == "checkin_created" and bool(first_revision):
            note = row.get("checkin_note")
            return RevisionCreatedSemanticV1(
                revision_label=label,
                note=str(note).strip() or None if note is not None else None,
            )
        # A release: its own line, or, written before that existed, its
        # first Check-in's; the note is its ask's, else its Check-in's.
        note = row.get("release_note") if action == "revision_released" else row.get("checkin_note")
        return RevisionReleasedSemanticV1(
            revision_label=label,
            note=str(note).strip() or None if note is not None else None,
        )
    if action == "thread_message_created":
        return ThreadCommentedSemanticV1(thread_title=subject.label if subject is not None else None)
    if action == "checkin_file_recorded":
        file_name = subject.label if subject is not None else None
        return FileAddedSemanticV1(file_name=file_name)
    if action == "checkin_file_replaced":
        # A Revision 1 write that put a file in another's slot, or a new
        # version of the same file; the previous name shows only when that
        # file is readable and still in the project.
        previous = row["replaced_file_name"]
        return FileReplacedSemanticV1(
            previous_file_name=(
                str(previous)
                if file_subjects_authorized
                and previous is not None
                and row["replaced_file_deleted_at"] is None
                else None
            ),
            file_name=subject.label if subject is not None else None,
        )
    if action == "checkin_file_removed":
        file_name = subject.label if subject is not None else None
        return FileRemovedSemanticV1(file_name=file_name)
    if action == "file_deleted":
        # The deletion announcement's own persisted name, kept only under
        # files.read — the same authority the metadata redaction applies.
        file_name = projected.get("file_name")
        return FileDeletedSemanticV1(
            file_name=str(file_name) if file_name is not None else None
        )
    if action == "thread_status_changed":
        transition = _thread_transition_semantic(
            projected.get("old_status"),
            str(projected["new_status"]),
        )
        thread_title = subject.label if subject is not None else None
        if transition == "thread_closed":
            # The persisted close outcome is subject content: it survives
            # only when the thread itself was readable.
            outcome = projected.get("status_message")
            return ThreadClosedSemanticV1(
                thread_title=thread_title,
                outcome=str(outcome) if outcome is not None else None,
            )
        if transition == "thread_reopened":
            return ThreadReopenedSemanticV1(thread_title=thread_title)
        return ThreadOpenedSemanticV1(thread_title=thread_title)
    if action == "thread_archived":
        return ThreadArchivedSemanticV1(thread_title=subject.label if subject is not None else None)
    if action == "thread_restored":
        return ThreadRestoredSemanticV1(thread_title=subject.label if subject is not None else None)
    if action == "uprev_withdrawn":
        # The draft's tag as the Drafts window reads it: its name, else
        # "Draft 2 › 3" from this revision to the number the ask was for.
        # The name is a draft's content, read under files.read as a draft's
        # rows are (the G3 fix, nit 13); the pair is not content.
        name = row.get("draft_name") if file_subjects_authorized else None
        to_revision = row.get("ask_to_revision")
        return UprevWithdrawnSemanticV1(
            draft_label=(str(name).strip() if name and str(name).strip() else None)
            or f"Draft {row['revision_number']} › {to_revision or 'next'}"
        )
    if action in ("related_file_associated", "related_file_removed"):
        file_name = subject.label if subject is not None else None
        classification = projected.get("classification")
        variant_class = (
            RelatedAddedSemanticV1
            if action == "related_file_associated"
            else RelatedRemovedSemanticV1
        )
        return variant_class(
            file_name=file_name,
            classification=(
                str(classification) if classification is not None else None
            ),
        )
    raise ValueError(f"no semantic projection for action: {action}")


def _revision_item(
    row: Mapping[str, object],
    *,
    part_id: UUID,
    release_node_id: UUID,
    revision_number: int | None,
    thread_subjects_authorized: bool,
    file_subjects_authorized: bool,
) -> RevisionActivityItemV1:
    action = str(row["source_event_type"])
    source_table = str(row["source_table"])
    kind = revision_activity_kind(action)
    metadata = row["metadata"]
    projected = project_activity_metadata(
        action,
        source_table,
        metadata if isinstance(metadata, dict) else {},
    )
    actor_user_id = row["actor_user_id"]

    if action in ("related_file_associated", "related_file_removed"):
        # The Related classification's canonical source is the persisted
        # association row this event was already validated against —
        # exact-scope, immutable, and surviving soft removal. Audit
        # metadata is a non-authoritative mirror whose case may drift, so
        # both the returned metadata and the semantic carry the association
        # row's value, never the drifted mirror.
        projected["classification"] = row["association_classification"]

    subject: RevisionActivitySubjectV1 | None = None
    if kind == "thread":
        # The statement only joins a thread that exists under the caller's
        # org, project and the exact Part/Check-in with no review-session
        # scope; anything else projects no subject — and no identifying
        # thread metadata or content either.
        thread_subject_id = row["thread_subject_id"]
        if thread_subjects_authorized and thread_subject_id is not None:
            subject = RevisionActivitySubjectV1(
                type="thread",
                id=thread_subject_id,
                label=str(row["thread_subject_title"] or ""),
            )
        else:
            # Unauthorized or unresolved thread: full redaction — no subject
            # identity, no transition content, no pinned file version.
            projected.pop("thread_id", None)
            projected.pop("message_id", None)
            projected.pop("status_message", None)
            projected.pop("file_version_id", None)
        if not file_subjects_authorized:
            # The pinned file version identifies a file the viewer may not
            # read; hide the file aspect even when the thread links.
            projected.pop("file_version_id", None)
    elif kind == "file" and action != "file_deleted":
        # Revision-created rows stay inert by contract; an added or Related
        # file links only under the viewer's files.read authority while its
        # subject row is live and visible in the exact project.
        file_subject_id = row["file_subject_id"]
        if (
            file_subjects_authorized
            and file_subject_id is not None
            and row["file_subject_deleted_at"] is None
        ):
            file_version_text = projected.get("file_version_id")
            subject = RevisionActivitySubjectV1(
                type="file",
                id=file_subject_id,
                label=str(row["file_subject_name"] or ""),
                file_version_id=(
                    UUID(str(file_version_text))
                    if file_version_text is not None
                    else None
                ),
            )
        else:
            # Subject authority failed: strip the ids that would identify the
            # unreadable subject, not merely the label and link.
            projected.pop("file_id", None)
            projected.pop("file_version_id", None)
            projected.pop("association_id", None)
            projected.pop("replaced_file_id", None)
            projected.pop("replaced_file_version_id", None)
        if action == "checkin_file_replaced" and row["replaced_file_deleted_at"] is not None:
            # The previous file left the project: its ids go with its name.
            projected.pop("replaced_file_id", None)
            projected.pop("replaced_file_version_id", None)
    elif action == "file_deleted" and not file_subjects_authorized:
        # The persisted deletion announcement keeps its approved inert
        # projection for authorized readers; without files.read its subject
        # identity, name and file facts redact fully.
        projected.pop("file_id", None)
        projected.pop("file_name", None)
        projected.pop("file_type", None)
        projected.pop("version_count", None)
        projected.pop("latest_version_number", None)

    # Derived after the redaction pass, so every semantic display field is
    # automatically gated by the same subject authority: unauthorized or
    # unresolved subjects present null labels, never stripped content.
    semantic = _revision_semantic(
        action=action,
        subject=subject,
        projected=projected,
        row=row,
        thread_subjects_authorized=thread_subjects_authorized,
        file_subjects_authorized=file_subjects_authorized,
    )

    return RevisionActivityItemV1(
        id=row["id"],
        action=action,
        kind=kind,
        part_id=part_id,
        release_node_id=release_node_id,
        revision_number=revision_number,
        user_id=actor_user_id,
        # One name rule (the orchestrator's wave 2 prep ruling): the name
        # the line was written under, else the profile's; whitespace is no
        # name. A person with no name, and a line with no actor, read null
        # ("Someone" and "Kyumi" are the app's words).
        user_name=(
            (row["actor_display_name"] or "").strip()
            or (row["profile_name"] or "").strip()
            or None
        ),
        user_avatar_url=row["avatar_url"],
        created_at=row["event_at"],
        subject=subject,
        semantic=semantic,
        metadata=projected,
    )
