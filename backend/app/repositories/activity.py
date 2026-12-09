from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, NamedTuple
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import Select, bindparam, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.activity import ProjectAuditEventRow
from app.models.collaboration import Thread
from app.models.tenancy import Profile, Project


class ActivityRepository:
    """Compiles tenant and project visibility into the activity page query."""

    @staticmethod
    async def page(
        session: AsyncSession,
        organization_id: UUID,
        *,
        project_id: UUID | None = None,
        visible_projects: Select[tuple[Project]] | None = None,
        limit: int = 50,
    ) -> list[Mapping[str, object]]:
        statement = (
            select(
                ProjectAuditEventRow.id,
                ProjectAuditEventRow.project_id,
                ProjectAuditEventRow.actor_user_id,
                ProjectAuditEventRow.actor_display_name,
                ProjectAuditEventRow.source_event_type,
                ProjectAuditEventRow.source_table,
                ProjectAuditEventRow.source_row_id,
                ProjectAuditEventRow.metadata_json.label("metadata"),
                ProjectAuditEventRow.event_at,
                Profile.full_name.label("profile_name"),
                Profile.avatar_url,
                Project.name.label("project_name"),
            )
            .outerjoin(Profile, Profile.id == ProjectAuditEventRow.actor_user_id)
            .outerjoin(
                Project,
                (Project.org_id == ProjectAuditEventRow.org_id)
                & (Project.id == ProjectAuditEventRow.project_id),
            )
            .where(ProjectAuditEventRow.org_id == organization_id)
        )
        if project_id is not None:
            statement = statement.where(ProjectAuditEventRow.project_id == project_id)
        elif visible_projects is not None:
            visible_ids = visible_projects.with_only_columns(Project.id)
            statement = statement.where(
                ProjectAuditEventRow.project_id.in_(visible_ids)
            )
        else:
            raise ValueError("Activity pages require a project or visibility scope.")
        rows = (
            await session.execute(
                statement.order_by(
                    ProjectAuditEventRow.event_at.desc(),
                    ProjectAuditEventRow.id.desc(),
                ).limit(limit)
            )
        ).mappings()
        return list(rows)

    @staticmethod
    async def revision_scope(
        session: AsyncSession,
        organization_id: UUID,
        *,
        part_id: UUID,
        revision_number: int,
    ) -> Mapping[str, Any] | None:
        """The node's release row with that number, and its project: the one
        revision the Activity read belongs to (21-issues-tasks B12)."""
        return (
            (await session.execute(_REVISION_SCOPE, {
                "org_id": str(organization_id),
                "part_id": str(part_id),
                "revision_number": revision_number,
            }))
            .mappings()
            .one_or_none()
        )

    @staticmethod
    async def revision_page(
        session: AsyncSession,
        organization_id: UUID,
        *,
        project_id: UUID,
        part_id: UUID,
        release_node_id: UUID,
        actions: frozenset[str] | set[str],
        cursor_event_at: datetime | None = None,
        cursor_event_id: UUID | None = None,
        limit: int = 50,
    ) -> list[Mapping[str, Any]]:
        """One set-based read of a revision's Activity, keyed by its release
        node (R156, R176).

        Each line is validated against its canonical source row, never taken
        from metadata on trust: a file line against the Check-in of this
        revision it was written on, an Issue line against the thread (by
        `metadata.release_node_id`, or for a row written before the re-key by
        the thread's backfilled release node), an up-rev line against the ask
        and its draft from this revision. Subject visibility is resolved in the
        same statement, so a row whose subject does not join projects no label
        and no link.
        """
        parameters: dict[str, Any] = {
            "org_id": str(organization_id),
            "project_id": str(project_id),
            "part_id": str(part_id),
            "release_node_id": str(release_node_id),
            "actions": sorted(actions),
            "limit": limit,
        }
        if cursor_event_at is not None and cursor_event_id is not None:
            parameters["cursor_event_at"] = cursor_event_at
            parameters["cursor_event_id"] = str(cursor_event_id)
        rows = (
            await session.execute(
                _revision_page_statement(
                    cursor_event_at=cursor_event_at,
                    cursor_event_id=cursor_event_id,
                ),
                parameters,
            )
        ).mappings()
        return list(rows)


# --- Exact Part/Check-in activity persistence (complete-mnt-side-card-data) ---
#
# The side card's Activity region reads the same `project_audit_events` table
# the internal project feed does. No new event table, database function, or
# trigger exists: the owning FastAPI write paths append canonical actions
# through the existing `public.append_project_audit_event` helper, which
# already deduplicates on (source_table, source_row_id, source_event_type) —
# that dedupe key is what makes both the write paths and the durable-facts
# backfill idempotent.

_APPEND_RELATED_ASSOCIATED = text(
    """
    select public.append_project_audit_event(
      p_project_id => cast(:project_id as uuid),
      p_source_table => 'related_file_associations',
      p_source_row_id => cast(:association_id as uuid),
      p_source_event_type => 'related_file_associated',
      p_event_at => cast(:event_at as timestamptz),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_initiated_by_user_id => cast(:actor_user_id as uuid),
      p_correlation_id => cast(:file_version_id as uuid),
      p_request_id => cast(:operation_id as text),
      p_metadata => cast(:metadata as jsonb)
    )
    """
)


async def append_related_file_associated(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    checkin_id: UUID,
    association_id: UUID,
    file_id: UUID,
    file_version_id: UUID,
    file_name: str,
    file_type: str,
    classification: str,
    actor_user_id: UUID | None,
    operation_id: UUID,
    event_at: datetime,
) -> None:
    """The Activity line a related file's association writes, wherever it is
    written: the Related route, and a node born with related files (R336).
    One writer, so both read the same on the revision's Activity."""

    await session.execute(
        _APPEND_RELATED_ASSOCIATED,
        {
            "project_id": project_id,
            "association_id": association_id,
            "event_at": event_at,
            "actor_user_id": actor_user_id,
            "file_version_id": file_version_id,
            # The audit helper casts this to text, so bind the string form.
            "operation_id": str(operation_id),
            "metadata": json.dumps(
                {
                    "part_id": str(part_id),
                    "checkin_id": str(checkin_id),
                    "association_id": str(association_id),
                    "file_id": str(file_id),
                    "file_version_id": str(file_version_id),
                    "file_name": file_name,
                    "file_type": file_type,
                    "classification": classification,
                },
                sort_keys=True,
                separators=(",", ":"),
            ),
        },
    )


_APPEND_PROJECT_AUDIT_EVENT = text(
    """
    select public.append_project_audit_event(
      p_project_id => cast(:project_id as uuid),
      p_source_table => cast(:source_table as text),
      p_source_row_id => cast(:source_row_id as uuid),
      p_source_event_type => cast(:event_type as text),
      p_event_at => cast(:event_at as timestamptz),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_initiated_by_user_id => cast(:actor_user_id as uuid),
      p_correlation_id => cast(:correlation_id as uuid),
      p_request_id => cast(:request_id as text),
      p_metadata => cast(:metadata as jsonb)
    )
    """
)


def checkin_file_audit_source_id(checkin_id: UUID, file_version_id: UUID) -> UUID:
    """One deterministic audit identity per (Check-in, File Version) fact.

    The live write paths and the durable-facts backfill mint the same id, so
    an appended `checkin_file_recorded` event can never duplicate.
    """
    return uuid5(
        NAMESPACE_URL,
        f"kyumi:checkin_file_recorded:{checkin_id}:{file_version_id}",
    )


def revision_file_change_source_id(
    change: str, checkin_id: UUID, file_version_id: UUID
) -> UUID:
    """One deterministic audit identity per Revision 1 file change: a
    replacement is keyed to the Check-in that now holds the new version, a
    removal to the Check-in that held the removed one."""
    return uuid5(
        NAMESPACE_URL,
        f"kyumi:checkin_file_{change}:{checkin_id}:{file_version_id}",
    )


def thread_status_audit_source_id(thread_id: UUID, operation_id: UUID) -> UUID:
    """One deterministic audit identity per (thread, operation) transition.

    A thread can be closed and reopened many times, and the audit helper
    deduplicates on (source_table, source_row_id, source_event_type) — so the
    thread's own id cannot be the row id, or the second transition would
    silently disappear. Keying on the command's operation id keeps every real
    transition distinct while making a replayed command converge on one row.
    """
    return uuid5(
        NAMESPACE_URL,
        f"kyumi:thread_status_changed:{thread_id}:{operation_id}",
    )


class ThreadActivityScope(NamedTuple):
    """Where an Issue's Activity rows belong: its node's revision, by release
    node, and by check-in for a row written before the re-key."""

    project_id: UUID
    part_id: UUID
    checkin_id: UUID | None
    release_node_id: UUID | None


def saved_revision_thread_activity_scope(
    thread: Thread,
) -> ThreadActivityScope | None:
    """The revision a thread's activity belongs to.

    An Issue on a node's revision carries it: its release node (21-issues-tasks
    B1), or the exact Check-in of a row written before. QuickReview threads,
    review-session feedback threads, and file-only threads do not, so they
    never emit revision-scoped activity — even if a Part/Check-in somehow
    reached such a row, its owning scope wins. The rows an Issue keyed by its
    release node alone writes carry `release_node_id` for the per-revision
    read (21-issues-tasks B12); the check-in read passes them by until then.
    """
    if thread.quick_review_item_id is not None:
        return None
    if thread.review_session_id is not None:
        return None
    if thread.project_id is None or thread.part_id is None:
        return None
    if thread.checkin_id is None and thread.release_node_id is None:
        return None
    return ThreadActivityScope(
        thread.project_id, thread.part_id, thread.checkin_id, thread.release_node_id
    )


async def _append_audit_event(
    session: AsyncSession,
    *,
    project_id: UUID,
    source_table: str,
    source_row_id: UUID,
    event_type: str,
    event_at: datetime,
    actor_user_id: UUID | None,
    correlation_id: UUID | None,
    request_id: str | None,
    metadata: dict[str, object],
) -> None:
    await session.execute(
        _APPEND_PROJECT_AUDIT_EVENT,
        {
            "project_id": str(project_id),
            "source_table": source_table,
            "source_row_id": str(source_row_id),
            "event_type": event_type,
            "event_at": event_at,
            "actor_user_id": str(actor_user_id) if actor_user_id else None,
            "correlation_id": str(correlation_id) if correlation_id else None,
            "request_id": request_id,
            "metadata": json.dumps(metadata, sort_keys=True, separators=(",", ":")),
        },
    )


async def append_checkin_created(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    checkin_id: UUID,
    node_id: UUID,
    seq: int,
    actor_user_id: UUID,
    event_at: datetime,
    request_id: str | None = None,
) -> None:
    """Append the canonical revision-created event for one Check-in.

    `source_row_id` is the Check-in itself, so the audit helper's dedupe key
    guarantees at most one `checkin_created` per Check-in across writes,
    backfills, and replays.
    """
    await _append_audit_event(
        session,
        project_id=project_id,
        source_table="checkins",
        source_row_id=checkin_id,
        event_type="checkin_created",
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=part_id,
        request_id=request_id,
        metadata={
            "part_id": str(part_id),
            "checkin_id": str(checkin_id),
            "node_id": str(node_id),
            "seq": seq,
        },
    )


async def append_checkin_file_recorded(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    checkin_id: UUID,
    file_id: UUID,
    file_version_id: UUID,
    role: str,
    actor_user_id: UUID,
    event_at: datetime,
    request_id: str | None = None,
) -> None:
    """Append the canonical file-added/recorded event for one Check-in file."""
    await _append_audit_event(
        session,
        project_id=project_id,
        source_table="checkin_files",
        source_row_id=checkin_file_audit_source_id(checkin_id, file_version_id),
        event_type="checkin_file_recorded",
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=part_id,
        request_id=request_id,
        metadata={
            "part_id": str(part_id),
            "checkin_id": str(checkin_id),
            "file_id": str(file_id),
            "file_version_id": str(file_version_id),
            "role": role,
        },
    )


async def append_checkin_file_replaced(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    checkin_id: UUID,
    file_id: UUID,
    file_version_id: UUID,
    role: str,
    replaced_file_id: UUID,
    replaced_file_version_id: UUID,
    actor_user_id: UUID,
    event_at: datetime,
) -> None:
    """The file-replaced line of a Revision 1 write: the slot's new file, or a
    new version of the same one, held by the new Check-in (10-drafts B6)."""
    await _append_audit_event(
        session,
        project_id=project_id,
        source_table="checkin_files",
        source_row_id=revision_file_change_source_id("replaced", checkin_id, file_version_id),
        event_type="checkin_file_replaced",
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=part_id,
        request_id=None,
        metadata={
            "part_id": str(part_id),
            "checkin_id": str(checkin_id),
            "file_id": str(file_id),
            "file_version_id": str(file_version_id),
            "role": role,
            "replaced_file_id": str(replaced_file_id),
            "replaced_file_version_id": str(replaced_file_version_id),
        },
    )


async def append_checkin_file_removed(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    checkin_id: UUID,
    file_id: UUID,
    file_version_id: UUID,
    role: str,
    actor_user_id: UUID,
    event_at: datetime,
) -> None:
    """The file-removed line of a Revision 1 write, keyed to the Check-in that
    held the file; the file itself stays in the project (10-drafts B6)."""
    await _append_audit_event(
        session,
        project_id=project_id,
        source_table="checkin_files",
        source_row_id=revision_file_change_source_id("removed", checkin_id, file_version_id),
        event_type="checkin_file_removed",
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=part_id,
        request_id=None,
        metadata={
            "part_id": str(part_id),
            "checkin_id": str(checkin_id),
            "file_id": str(file_id),
            "file_version_id": str(file_version_id),
            "role": role,
        },
    )


async def append_revision_released(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    release_node_id: UUID,
    revision_number: int,
    actor_user_id: UUID,
    event_at: datetime,
) -> None:
    """The Activity line of a release (21-issues-tasks G3 fix): every
    release, one with no files too (R48), "X released Rev 3 · note". The
    note is the ask's, read with the line. `source_row_id` is the release
    node, released once."""

    await _append_audit_event(
        session,
        project_id=project_id,
        source_table="nodes",
        source_row_id=release_node_id,
        event_type="revision_released",
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=part_id,
        request_id=None,
        metadata={
            "part_id": str(part_id),
            "release_node_id": str(release_node_id),
            "revision_number": revision_number,
        },
    )


async def append_uprev_withdrawn(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    draft_id: UUID,
    request_id: UUID,
    actor_user_id: UUID | None,
    reason: str,
    event_at: datetime,
) -> None:
    """The Activity line of an ask withdrawn (contract section 4.4).

    `source_row_id` is the ask, which is withdrawn at most once.
    """
    await _append_audit_event(
        session,
        project_id=project_id,
        source_table="uprev_requests",
        source_row_id=request_id,
        event_type="uprev_withdrawn",
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=part_id,
        request_id=None,
        metadata={
            "part_id": str(part_id),
            "draft_id": str(draft_id),
            "request_id": str(request_id),
            "reason": reason,
        },
    )


async def append_thread_status_changed(
    session: AsyncSession,
    *,
    project_id: UUID,
    thread_id: UUID,
    part_id: UUID,
    checkin_id: UUID | None,
    file_version_id: UUID | None,
    old_status: str | None,
    new_status: str,
    status_message: str | None,
    actor_user_id: UUID,
    event_at: datetime,
    request_id: str,
    release_node_id: UUID | None = None,
) -> None:
    """Append the canonical thread opened/closed/reopened transition event.

    Only saved-revision threads carry the exact Part/Check-in scope, so only
    those appends; the subject's title never rides in metadata — the filtered
    read projects a label only after it confirms the thread row is visible.
    """
    await _append_audit_event(
        session,
        project_id=project_id,
        source_table="threads",
        source_row_id=thread_status_audit_source_id(
            thread_id, UUID(request_id)
        ),
        event_type="thread_status_changed",
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=thread_id,
        request_id=request_id,
        metadata={
            "part_id": str(part_id),
            "checkin_id": str(checkin_id) if checkin_id else None,
            "release_node_id": str(release_node_id) if release_node_id else None,
            "thread_id": str(thread_id),
            "old_status": old_status,
            "new_status": new_status,
            "file_version_id": str(file_version_id) if file_version_id else None,
            "status_message": status_message,
        },
    )


async def append_thread_archive_changed(
    session: AsyncSession,
    *,
    scope: ThreadActivityScope,
    thread_id: UUID,
    file_version_id: UUID | None,
    archived: bool,
    actor_user_id: UUID,
    event_at: datetime,
    request_id: str,
) -> None:
    """An Issue archived or restored, on its revision's Activity: written
    now, keyed by release node, and read by 21-issues-tasks B12."""

    event_type = "thread_archived" if archived else "thread_restored"
    await _append_audit_event(
        session,
        project_id=scope.project_id,
        source_table="threads",
        source_row_id=uuid5(NAMESPACE_URL, f"kyumi:{event_type}:{thread_id}:{request_id}"),
        event_type=event_type,
        event_at=event_at,
        actor_user_id=actor_user_id,
        correlation_id=thread_id,
        request_id=request_id,
        metadata={
            "part_id": str(scope.part_id),
            "checkin_id": str(scope.checkin_id) if scope.checkin_id else None,
            "release_node_id": str(scope.release_node_id) if scope.release_node_id else None,
            "thread_id": str(thread_id),
            "file_version_id": str(file_version_id) if file_version_id else None,
        },
    )


# --- The one exact Part/Check-in filtered read ---------------------------------
#
# One set-based statement per (Part, Check-in, filter). Scope is never taken
# from metadata on trust: each canonical action is validated against its
# canonical source rows — the revision event's audit row must BE the exact
# Check-in, a recorded file must be a persisted member of that Check-in's
# fileset, a thread event's thread must belong to the exact Part/Check-in, a
# Related event must resolve to the persisted association of that exact
# Check-in, and deleted-file traffic joins through the Check-in's own
# fileset. Subject visibility is resolved in the same statement by
# outer-joining the subject's source table under the caller's org/project
# scope; a subject that does not join projects no id, no label and no link,
# and the projection redacts its identifying metadata (see activity_catalog).

_REVISION_PAGE_SELECT = """
    with revision_checkins as (
      -- The revision's Check-ins: every one on its own node (each Revision 1
      -- write mints one), and the promoted one of a row written before.
      select checkin.id, checkin.seq, checkin.note
      from public.checkins as checkin
      where checkin.org_id = :org_id
        and (
          checkin.node_id = :release_node_id
          or checkin.id = (
            select promoted.promoted_checkin_id
            from public.nodes as promoted
            where promoted.org_id = :org_id and promoted.id = :release_node_id
          )
        )
    ),
    first_checkin as (
      select id, note from revision_checkins order by seq, id limit 1
    ),
    -- A release written since the 21-issues-tasks G3 fix reads by its own
    -- line, a release with no files too (R48); one written before reads by
    -- its first Check-in's line.
    released as (
      select 1
      from public.project_audit_events as release_line
      where release_line.org_id = :org_id
        and release_line.project_id = :project_id
        and release_line.source_event_type = 'revision_released'
        and release_line.source_table = 'nodes'
        and release_line.source_row_id = :release_node_id
    )
    select
      event.id as id,
      event.actor_user_id as actor_user_id,
      event.actor_display_name as actor_display_name,
      event.source_table as source_table,
      event.source_event_type as source_event_type,
      event.event_at as event_at,
      event.metadata as metadata,
      thread.id as thread_subject_id,
      thread.title as thread_subject_title,
      file.id as file_subject_id,
      file.name as file_subject_name,
      file.deleted_at as file_subject_deleted_at,
      revision_node.label as revision_node_label,
      revision_node.revision_number as revision_number,
      -- The node's first revision is the release with no parent, whatever
      -- number it was born at (R334): the line that made it reads "created".
      (revision_node.parent_id is null) as revision_is_first,
      created_checkin.note as checkin_note,
      association.classification as association_classification,
      replaced_file.name as replaced_file_name,
      replaced_file.deleted_at as replaced_file_deleted_at,
      draft.name as draft_name,
      ask.target_revision_number as ask_to_revision,
      coalesce(release_ask.note, (select note from first_checkin)) as release_note
    from public.project_audit_events as event
    -- The line's Issue, by its id: each line pays the Issue's row policies
    -- once, not once per Issue on the node (limits-report.md section 1; a
    -- join on the node's scope filtered by id read lines times Issues).
    left join lateral (
      select candidate.id, candidate.title, candidate.release_node_id
      from public.threads as candidate
      where candidate.id = cast(event.metadata ->> 'thread_id' as uuid)
        and candidate.org_id = :org_id
        and candidate.project_id = :project_id
        and candidate.part_id = :part_id
        and candidate.review_session_id is null
      limit 1
    ) as thread
      on (
       (
         event.source_event_type in ('thread_status_changed',
                                     'thread_archived',
                                     'thread_restored')
         and event.source_table = 'threads'
       )
       or (
         event.source_event_type = 'thread_message_created'
         and event.source_table = 'thread_messages'
       )
     )
    -- A file line belongs to the Check-in of this revision it was written on:
    -- an addition or replacement to the Check-in that holds the new version,
    -- a removal to the one that held the version it took off. So a removal
    -- that empties Revision 1, or one a later write follows, still reads.
    left join public.checkin_files as membership
      on membership.org_id = :org_id
     and event.source_event_type in ('checkin_file_recorded',
                                     'checkin_file_replaced',
                                     'checkin_file_removed')
     and membership.checkin_id = cast(event.metadata ->> 'checkin_id' as uuid)
     and membership.file_version_id = cast(event.metadata ->> 'file_version_id' as uuid)
     and membership.checkin_id in (select id from revision_checkins)
    left join public.file_versions as membership_versions
      on membership_versions.org_id = :org_id
     and membership_versions.id = membership.file_version_id
    left join public.related_file_associations as association
      on association.org_id = :org_id
     and event.source_event_type in ('related_file_associated',
                                     'related_file_removed')
     and association.id = cast(event.metadata ->> 'association_id' as uuid)
    left join public.file_versions as association_versions
      on association_versions.org_id = :org_id
     and association_versions.id = association.file_version_id
    left join public.files as file
      on file.org_id = :org_id
     and file.project_id = :project_id
     and event.source_event_type in ('checkin_file_recorded',
                                     'checkin_file_replaced',
                                     'checkin_file_removed',
                                     'related_file_associated',
                                     'related_file_removed')
     and file.id = coalesce(
           membership_versions.file_id,
           association_versions.file_id,
           cast(event.metadata ->> 'file_id' as uuid)
         )
    -- The file a replacement took the place of, named only when readable.
    left join public.files as replaced_file
      on replaced_file.org_id = :org_id
     and replaced_file.project_id = :project_id
     and event.source_event_type = 'checkin_file_replaced'
     and replaced_file.id = cast(event.metadata ->> 'replaced_file_id' as uuid)
    left join public.checkins as created_checkin
      on created_checkin.org_id = :org_id
     and event.source_event_type = 'checkin_created'
     and created_checkin.id = event.source_row_id
    left join public.nodes as revision_node
      on revision_node.org_id = :org_id
     and revision_node.id = :release_node_id
    -- An up-rev withdrawn: the ask, and its draft from this revision.
    left join public.uprev_requests as ask
      on ask.org_id = :org_id
     and event.source_event_type = 'uprev_withdrawn'
     and event.source_table = 'uprev_requests'
     and ask.id = event.source_row_id
    left join public.drafts as draft
      on draft.org_id = :org_id
     and draft.id = ask.draft_id
     and draft.part_id = :part_id
     and draft.from_release_node_id = :release_node_id
    -- The ask a release answered, for its note (a release with no files
    -- holds no Check-in to carry it).
    left join public.uprev_requests as release_ask
      on release_ask.org_id = :org_id
     and event.source_event_type = 'revision_released'
     and release_ask.part_id = :part_id
     and release_ask.state = 'approved'
     and release_ask.released_node_id = :release_node_id
    where event.org_id = :org_id
      and event.project_id = :project_id
      and event.source_event_type in :actions
      -- The node's own lines: every action but a file's deletion carries its
      -- part (so a page reads the node's rows, never the project's whole
      -- history); a comment written before the G3 fix carries none and is
      -- matched through its Issue below. One expression, which
      -- `project_audit_events_node_time_idx` indexes: the line's part, or,
      -- when it has none, its action.
      and coalesce(event.metadata ->> 'part_id', event.source_event_type)
          in (cast(:part_id as text), 'file_deleted', 'thread_message_created')
      and (
        (
          -- Revision 1's creation, or a release written before its own line
          -- existed: the first Check-in only, since a later Revision 1 write
          -- records only what changed.
          event.source_event_type = 'checkin_created'
          and event.source_table = 'checkins'
          and event.source_row_id = (select id from first_checkin)
          and (
            (select revision_number from public.nodes
             where org_id = :org_id and id = :release_node_id) = 1
            or not exists (select 1 from released)
          )
        )
        or (
          event.source_event_type = 'revision_released'
          and event.source_table = 'nodes'
          and event.source_row_id = :release_node_id
        )
        or (
          -- A comment posted: on the revision its Issue was on, or, written
          -- before that was recorded, on its Issue's revision now.
          event.source_event_type = 'thread_message_created'
          and event.source_table = 'thread_messages'
          and thread.id is not null
          and event.metadata ->> 'message_type' = 'comment'
          and (
            event.metadata ->> 'release_node_id' = cast(:release_node_id as text)
            or (
              event.metadata ->> 'release_node_id' is null
              and thread.release_node_id = :release_node_id
            )
          )
        )
        or (
          event.source_event_type in ('checkin_file_recorded',
                                      'checkin_file_replaced',
                                      'checkin_file_removed')
          and event.source_table = 'checkin_files'
          and membership.file_version_id is not null
          and membership_versions.file_id = cast(event.metadata ->> 'file_id' as uuid)
        )
        or (
          event.source_event_type in ('thread_status_changed',
                                      'thread_archived',
                                      'thread_restored')
          and event.source_table = 'threads'
          and thread.id is not null
          and (
            event.metadata ->> 'release_node_id' = cast(:release_node_id as text)
            or (
              event.metadata ->> 'release_node_id' is null
              and event.metadata ->> 'checkin_id' is not null
              and thread.release_node_id = :release_node_id
            )
          )
        )
        or (
          event.source_event_type in ('related_file_associated',
                                      'related_file_removed')
          and event.source_table = 'related_file_associations'
          and event.source_row_id = association.id
          and association.checkin_id in (select id from revision_checkins)
          and association.file_version_id
              = cast(event.metadata ->> 'file_version_id' as uuid)
          and (
            cast(event.metadata ->> 'file_id' as uuid) is null
            or association_versions.file_id
               = cast(event.metadata ->> 'file_id' as uuid)
          )
        )
        or (
          event.source_event_type = 'file_deleted'
          and event.source_table = 'files'
          and event.source_row_id = cast(event.metadata ->> 'file_id' as uuid)
          and cast(event.metadata ->> 'file_id' as uuid) in (
            select snapshot_versions.file_id
            from public.checkin_files as snapshot_files
            join public.file_versions as snapshot_versions
              on snapshot_versions.org_id = snapshot_files.org_id
             and snapshot_versions.id = snapshot_files.file_version_id
            where snapshot_files.org_id = :org_id
              and snapshot_files.checkin_id in (select id from revision_checkins)
          )
        )
        or (
          event.source_event_type = 'uprev_withdrawn'
          and event.source_table = 'uprev_requests'
          and draft.id is not null
          and cast(event.metadata ->> 'draft_id' as uuid) = draft.id
        )
      )
"""

# The inner select's columns, forwarded by name past the cut.
_REVISION_PAGE_COLUMNS = (
    "id",
    "actor_user_id",
    "actor_display_name",
    "source_table",
    "source_event_type",
    "event_at",
    "metadata",
    "thread_subject_id",
    "thread_subject_title",
    "file_subject_id",
    "file_subject_name",
    "file_subject_deleted_at",
    "revision_node_label",
    "revision_number",
    "revision_is_first",
    "checkin_note",
    "association_classification",
    "replaced_file_name",
    "replaced_file_deleted_at",
    "draft_name",
    "ask_to_revision",
    "release_note",
)

_REVISION_PAGE_ORDER = """
    order by event.event_at desc, event.id desc
    limit :limit
"""

_REVISION_SCOPE = text(
    """
    select node.id as release_node_id, node.revision_number, part.project_id
    from public.nodes as node
    join public.parts as part
      on part.org_id = node.org_id and part.id = node.part_id
    where node.org_id = :org_id
      and node.part_id = :part_id
      and node.kind = 'release'
      and node.revision_number = :revision_number
    """
)


def _revision_page_statement(
    *, cursor_event_at: datetime | None, cursor_event_id: UUID | None
):
    keyset = ""
    if cursor_event_at is not None and cursor_event_id is not None:
        keyset = (
            " and (event.event_at, event.id) <"
            " (cast(:cursor_event_at as timestamptz),"
            " cast(:cursor_event_id as uuid))"
        )
    # The actor's profile joins the cut page only, so its row policy runs for
    # the page's lines, not every line the filter weighs (limits-report.md
    # section 1). The page's columns are named, so a name the inner select
    # gains can never shadow the profile's two.
    return text(
        "select "
        + ", ".join(f"page.{name}" for name in _REVISION_PAGE_COLUMNS)
        + ", profile.full_name as profile_name, profile.avatar_url as avatar_url from ("
        + _REVISION_PAGE_SELECT
        + keyset
        + _REVISION_PAGE_ORDER
        + ") as page left join public.profiles as profile"
        " on profile.id = page.actor_user_id"
        " order by page.event_at desc, page.id desc"
    ).bindparams(bindparam("actions", expanding=True))


# --- The idempotent application-owned durable-facts backfill -------------------
#
# Cutover limitation, by contract: this backfill creates check-in and
# check-in-file events ONLY, and only from durable persisted rows — the
# Check-in's own `checked_in_by`/`checked_in_at` prove the actor and the
# moment. Historical thread transitions that were never persisted remain
# absent; nothing may infer them from current thread state. It is never run
# automatically: an operator invokes `scripts/backfill_checkin_activity.py`.

_BACKFILL_MISSING_CHECKINS = text(
    """
    select
      checkin.id as id,
      checkin.org_id as org_id,
      checkin.node_id as node_id,
      node.part_id as part_id,
      part.project_id as project_id,
      checkin.seq as seq,
      checkin.checked_in_by as checked_in_by,
      checkin.checked_in_at as checked_in_at
    from public.checkins as checkin
    join public.nodes as node
      on node.org_id = checkin.org_id and node.id = checkin.node_id
    join public.parts as part
      on part.org_id = node.org_id and part.id = node.part_id
    where not exists (
      select 1
      from public.project_audit_events as event
      where event.source_table = 'checkins'
        and event.source_row_id = checkin.id
        and event.source_event_type = 'checkin_created'
    )
    order by checkin.id
    limit :limit
    """
)

_BACKFILL_CHECKIN_FILES = text(
    """
    select
      snapshot_files.file_version_id as file_version_id,
      snapshot_files.role as role,
      snapshot_versions.file_id as file_id
    from public.checkin_files as snapshot_files
    join public.file_versions as snapshot_versions
      on snapshot_versions.org_id = snapshot_files.org_id
     and snapshot_versions.id = snapshot_files.file_version_id
    where snapshot_files.org_id = :org_id
      and snapshot_files.checkin_id = :checkin_id
    order by snapshot_files.file_version_id
    """
)


@dataclass(frozen=True, slots=True)
class CheckinActivityBackfillResult:
    checkins_processed: int
    checkin_files_processed: int


async def backfill_checkin_activity(
    session: AsyncSession, *, limit: int = 100
) -> CheckinActivityBackfillResult:
    """Append canonical events for Check-ins that predate the write paths.

    Durable facts only: the actor is `checkins.checked_in_by`, the moment is
    `checkins.checked_in_at`, and every identity is the same deterministic id
    the live write paths mint, so re-running is a no-op. A Check-in missing
    its created event is missing its file events too — they are always written
    in one transaction — so each missing Check-in is backfilled with its whole
    fileset.
    """
    missing = list(
        (
            await session.execute(
                _BACKFILL_MISSING_CHECKINS, {"limit": limit}
            )
        ).mappings()
    )
    checkins = 0
    checkin_files = 0
    for row in missing:
        await append_checkin_created(
            session,
            project_id=row["project_id"],
            part_id=row["part_id"],
            checkin_id=row["id"],
            node_id=row["node_id"],
            seq=row["seq"],
            actor_user_id=row["checked_in_by"],
            event_at=row["checked_in_at"],
        )
        checkins += 1
        files = list(
            (
                await session.execute(
                    _BACKFILL_CHECKIN_FILES,
                    {
                        "org_id": str(row["org_id"]),
                        "checkin_id": str(row["id"]),
                    },
                )
            ).mappings()
        )
        for file_row in files:
            await append_checkin_file_recorded(
                session,
                project_id=row["project_id"],
                part_id=row["part_id"],
                checkin_id=row["id"],
                file_id=file_row["file_id"],
                file_version_id=file_row["file_version_id"],
                role=file_row["role"],
                actor_user_id=row["checked_in_by"],
                event_at=row["checked_in_at"],
            )
            checkin_files += 1
    return CheckinActivityBackfillResult(
        checkins_processed=checkins,
        checkin_files_processed=checkin_files,
    )
