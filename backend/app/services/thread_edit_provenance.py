"""One shared stamp for durable thread edit provenance.

`threads.last_edited_at` / `last_edited_by_user_id` / `last_editor_display_name`
answer "who last made a meaningful edit on this revision thread, and when" with
the actual actor — never the creator paired with `updated_at`. The fields are
written only here, inside the caller's existing mutation transaction:

- every included mutation of an *existing* thread calls this after the
  thread row lock is held and after replay/no-op detection, so a waiting
  writer cannot regress the clock;
- thread creation calls this inside the insert transaction — no row lock
  exists or is needed, because the row is not externally visible before
  commit, and no post-insert lock is added;
- only direct saved-revision threads stamp: review-session threads and
  project-global threads are excluded by the eligibility gate.

The clock comes from the database `clock_timestamp()` evaluated here, after
those checks: `now()` is transaction-start time and can regress when a
transaction waits on a lock held by an earlier-committed writer. The display
name is the editor's real `profiles.full_name` snapshot — trimmed, and null
when no real name exists; never an email or an invented fallback.

`threads.body_edited_at` / `body_edited_by_user_id` / `body_editor_display_name`
answer the narrower "who last changed the Issue's description text, and when"
(description-edited-by). `stamp_thread_body_edit` writes them with the same
clock, name snapshot and eligibility gate, and only here. Its one caller is the
Issue update, which calls it only when the command's `body` differs from the
saved text; creation never calls it, so a new Issue reads "Posted by".
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import Thread
from app.models.tenancy import Profile


def thread_is_edit_provenance_eligible(thread: Thread) -> bool:
    """Only direct revision Issues carry revision-edit provenance: keyed by
    their release node, or by the check-in a row written before carries."""
    return (
        thread.review_session_id is None
        and thread.part_id is not None
        and (thread.release_node_id is not None or thread.checkin_id is not None)
    )


async def stamp_thread_edit(
    session: AsyncSession,
    thread: Thread,
    *,
    editor_user_id: UUID,
) -> None:
    """Stamp the thread's aggregate edit provenance with the actual actor.

    Callers must have authorized the principal, detected replay/no-op, and —
    for an existing thread — acquired the thread row lock. Both clock
    queries run in the caller's transaction, so the stamp commits or rolls
    back with the mutation it describes.
    """
    if not thread_is_edit_provenance_eligible(thread):
        return
    edited_at, display_name = await _edit_stamp(session, editor_user_id)
    thread.last_edited_at = edited_at
    thread.last_edited_by_user_id = editor_user_id
    thread.last_editor_display_name = display_name


async def stamp_thread_body_edit(
    session: AsyncSession,
    thread: Thread,
    *,
    editor_user_id: UUID,
) -> None:
    """Stamp who last changed the thread's description text, and when.

    The caller has already found that the command's `body` differs from the
    saved text, under the same preconditions as `stamp_thread_edit`: the
    principal authorized, replay detected, and the thread row lock held. The
    same gate, clock and name snapshot apply, in the caller's transaction.
    """
    if not thread_is_edit_provenance_eligible(thread):
        return
    edited_at, display_name = await _edit_stamp(session, editor_user_id)
    thread.body_edited_at = edited_at
    thread.body_edited_by_user_id = editor_user_id
    thread.body_editor_display_name = display_name


async def _edit_stamp(
    session: AsyncSession, editor_user_id: UUID
) -> tuple[datetime, str | None]:
    """The editor's trimmed real-name snapshot (null when blank or absent),
    then the database `clock_timestamp()`, read in that order after the
    caller's lock and replay checks."""
    full_name = (
        await session.execute(
            select(Profile.full_name).where(Profile.id == editor_user_id)
        )
    ).scalar_one_or_none()
    edited_at = (
        await session.execute(select(func.clock_timestamp()))
    ).scalar_one()
    return edited_at, (
        full_name.strip() if full_name and full_name.strip() else None
    )
