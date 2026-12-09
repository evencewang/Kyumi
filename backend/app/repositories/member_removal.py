"""A person removed from the org (20-uprev B6; contract section 4.7; R102,
R160, R172, R237, R238).

Their drafts go, in review too, each ask on one withdrawn first; the asks
they sent on other people's drafts are withdrawn; each ask still waiting on
their answer is sent back with Kyumi's Blocker; their open tasks are scrapped;
their mention rows go. Their issues, comments, answers already given and
History lines keep their name. The owner's confirm names the counts the
preview reads first.

Everything runs in the removal's transaction, before the membership row goes,
after the nodes touched are locked in sorted order (reviews/spec-verify-risk.md
finding 28). The drafts and up-rev internals report their own events; nobody
tells the removed person's Queue (ruled at the swap).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Select, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import Task, Thread, ThreadMention
from app.models.drafts import Draft, UprevApprover, UprevRequest
from app.models.files import Part
from app.repositories.drafts import _names, delete_draft, withdraw_request
from app.repositories.uprev import send_back_for_removal
from app.services.issue_events import append_issue_changed


# The reason every withdrawal of the removal writes on its Activity line.
REASON = "member_removed"


def _live_drafts(organization_id: UUID, user_id: UUID) -> Select[tuple[UUID]]:
    return select(Draft.id).where(
        Draft.org_id == organization_id,
        Draft.created_by == user_id,
        Draft.deleted_at.is_(None),
    )


def _asks_sent(organization_id: UUID, user_id: UUID) -> Select[tuple[UUID]]:
    """Pending asks they sent on someone else's draft: their own drafts'
    asks go with the drafts."""

    return select(UprevRequest.id).where(
        UprevRequest.org_id == organization_id,
        UprevRequest.state == "pending",
        UprevRequest.sent_by == user_id,
        UprevRequest.draft_id.not_in(_live_drafts(organization_id, user_id)),
    )


def _asks_waiting_on(organization_id: UUID, user_id: UUID) -> Select[tuple[UUID]]:
    """Pending asks on someone else's draft that still wait on their answer."""

    return (
        select(UprevRequest.id)
        .join(
            UprevApprover,
            (UprevApprover.org_id == UprevRequest.org_id)
            & (UprevApprover.request_id == UprevRequest.id),
        )
        .where(
            UprevRequest.org_id == organization_id,
            UprevRequest.state == "pending",
            UprevApprover.user_id == user_id,
            UprevApprover.answer.is_(None),
            UprevRequest.draft_id.not_in(_live_drafts(organization_id, user_id)),
        )
    )


def _open_tasks(organization_id: UUID, user_id: UUID) -> Select[tuple[UUID]]:
    return select(Task.id).where(
        Task.org_id == organization_id,
        Task.owner_id == user_id,
        Task.state == "open",
    )


async def _count(session: AsyncSession, statement: Select[Any]) -> int:
    return int(
        (await session.execute(select(func.count()).select_from(statement.subquery()))).scalar_one()
    )


async def removal_preview(
    session: AsyncSession, *, organization_id: UUID, user_id: UUID
) -> dict[str, int]:
    """What removing this person would take, read under no lock, for the
    owner's confirm: "2 drafts go, 1 ask is withdrawn, 1 ask is sent back, 3
    tasks are scrapped." An ask on one of their drafts is withdrawn with it,
    never sent back, and counted once (R237)."""

    live = _live_drafts(organization_id, user_id)
    withdrawn = select(UprevRequest.id).where(
        UprevRequest.org_id == organization_id,
        UprevRequest.state == "pending",
        or_(UprevRequest.draft_id.in_(live), UprevRequest.sent_by == user_id),
    )
    return {
        "drafts": await _count(session, live),
        "asks_withdrawn": await _count(session, withdrawn),
        "asks_sent_back": await _count(session, _asks_waiting_on(organization_id, user_id)),
        "tasks_scrapped": await _count(session, _open_tasks(organization_id, user_id)),
    }


async def _ids(session: AsyncSession, statement: Select[Any]) -> list[UUID]:
    return sorted(set((await session.execute(statement)).scalars()), key=str)


async def remove_member_work(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    by: UUID,
    now: datetime,
    operation_id: UUID,
) -> None:
    """Everything a person's removal takes before their membership row goes,
    by the owner `by`, under the removal's one Operation-ID.

    The caller holds the person's membership row `for update`, and a draft
    start or a send relying on them reads it `for share` first, so what is
    collected here cannot grow. Their live drafts, the asks they sent on
    others' drafts and the asks on others' drafts still waiting on them are
    collected once, their nodes locked sorted, then, in order: the drafts are
    deleted, each ask on one withdrawn first, so an ask someone else sent on
    their draft asking them is withdrawn with it and never sent back (R237);
    the asks they sent are withdrawn, those drafts open again; each ask
    waiting on them is sent back with Kyumi's Blocker (R238); their open
    tasks are scrapped, "Scrapped · owner removed" (R172); their mention rows
    go. The internals take the same rows again, which is harmless.
    """

    drafts = await _ids(session, _live_drafts(organization_id, user_id))
    sent = await _ids(session, _asks_sent(organization_id, user_id))
    waiting = await _ids(session, _asks_waiting_on(organization_id, user_id))
    locked = sorted(
        {
            *await _ids(session, select(Draft.part_id).where(Draft.id.in_(drafts))),
            *await _ids(
                session, select(UprevRequest.part_id).where(UprevRequest.id.in_([*sent, *waiting]))
            ),
        },
        key=str,
    )
    if locked:
        await session.execute(
            select(Part.id)
            .where(Part.org_id == organization_id, Part.id.in_(locked))
            .order_by(Part.id)
            .with_for_update()
        )
    quiet = (user_id,)
    for draft_id in drafts:
        await delete_draft(
            session,
            organization_id=organization_id,
            draft_id=draft_id,
            by=by,
            reason=REASON,
            now=now,
            operation_id=operation_id,
            quiet=quiet,
        )
    for request_id in sent:
        await withdraw_request(
            session,
            organization_id=organization_id,
            request_id=request_id,
            by=by,
            reason=REASON,
            now=now,
            operation_id=operation_id,
            quiet=quiet,
        )
    name = (await _names(session, {user_id})).get(user_id)
    for request_id in waiting:
        await send_back_for_removal(
            session,
            organization_id=organization_id,
            request_id=request_id,
            removed=user_id,
            removed_name=name,
            by=by,
            now=now,
            operation_id=operation_id,
        )
    await _scrap_tasks(
        session,
        organization_id=organization_id,
        user_id=user_id,
        by=by,
        now=now,
        operation_id=operation_id,
    )
    # The ruled deletion of contract section 4.7: their mention rows.
    await session.execute(
        delete(ThreadMention).where(
            ThreadMention.org_id == organization_id, ThreadMention.mentioned_user_id == user_id
        )
    )


async def _scrap_tasks(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    by: UUID,
    now: datetime,
    operation_id: UUID,
) -> None:
    """Their open tasks are scrapped by the owner who removed them, with
    `fields.scrap_reason` "owner_removed", the key 21-issues-tasks serves for
    "Scrapped · owner removed" (R172; the orchestrator row on the G2 card).
    Their Issues are locked in order, then exactly those Issues' open tasks of
    theirs, and the scrap writes those ids only, so every Issue whose tasks
    changed reports `issue.changed.v1` task_changed once (the G2 review)."""

    thread_ids = await _ids(
        session, select(Task.thread_id).where(Task.id.in_(_open_tasks(organization_id, user_id)))
    )
    if not thread_ids:
        return
    threads = list(
        (
            await session.execute(
                select(Thread)
                .where(Thread.org_id == organization_id, Thread.id.in_(thread_ids))
                .order_by(Thread.id)
                .with_for_update()
            )
        ).scalars()
    )
    task_ids = list(
        (
            await session.execute(
                _open_tasks(organization_id, user_id)
                .where(Task.thread_id.in_([thread.id for thread in threads]))
                .order_by(Task.id)
                .with_for_update()
            )
        ).scalars()
    )
    if not task_ids:
        return
    changed = set(
        (
            await session.execute(
                update(Task)
                .where(Task.org_id == organization_id, Task.id.in_(task_ids))
                .values(
                    state="scrapped",
                    done_at=now,
                    done_by=by,
                    fields=Task.fields.op("||")(
                        func.jsonb_build_object("scrap_reason", "owner_removed")
                    ),
                )
                .returning(Task.thread_id)
                .execution_options(synchronize_session=False)
            )
        ).scalars()
    )
    for thread in threads:
        # A thread with no project has no reader to tell; one on no revision
        # reports with null keys.
        if thread.id not in changed or thread.project_id is None:
            continue
        await append_issue_changed(
            session,
            org_id=organization_id,
            project_id=thread.project_id,
            part_id=thread.part_id,
            release_node_id=thread.release_node_id,
            thread_id=thread.id,
            kind="task_changed",
            actor_user_id=by,
            operation_id=operation_id,
        )
