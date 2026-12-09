"""Queue email about Issue activity (OpenSpec change email-notifications).

Called inside the Issue change's own transaction, so a rolled-back change queues nothing and a
committed one is never lost. Who is queued: the newly mentioned (`issue.mentioned`), a task's new
owner (`issue.task_assigned`), members who turned `issue.raised` on for the project or the
organization, and the Issue's author for comments, closing and reopening (`issue.activity`). Never
the person who made the change, never share-link guests, never someone whose email choice for the
topic in that project is off (an in-app choice is the Inbox's and never changes who is emailed). A
pending row for the same person and Issue absorbs the new reason, so changes inside the window
become one email. Mentions and task assignments, addressed to one person, wait
NOTIFICATION_DIRECT_COALESCE_SECONDS (10); new Issues and activity on your Issue wait
NOTIFICATION_COALESCE_SECONDS (120). A reason joining a pending row keeps that row's send time: the
request executor may update only `reasons` on `notification_deliveries`. The work runs in a
savepoint: a problem here is logged and never fails the Issue change. Nothing is queued while the
notification worker is off.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.observability import OperationalLogger
from app.services.notification_preferences import subscribed_members
from app.services.notification_topics import (
    ISSUE_ACTIVITY,
    ISSUE_MENTIONED,
    ISSUE_RAISED,
    ISSUE_TASK_ASSIGNED,
    Channel,
)

logger = OperationalLogger(__name__)

MAX_REASONS = 20
_ACTIVITY_KINDS = {"commented": "commented", "closed": "closed", "reopened": "reopened"}
# Addressed to one person: sent after the short window (see the module docstring).
_DIRECT_TOPICS = frozenset({ISSUE_MENTIONED, ISSUE_TASK_ASSIGNED})

_SELECT_ACTOR_NAME = text("select full_name from public.profiles where id = cast(:user_id as uuid)")
_SELECT_TASK_OWNERS = text(
    """
    select distinct owner_id from public.tasks
    where org_id = cast(:org_id as uuid) and thread_id = cast(:thread_id as uuid) and state = 'open'
    """
)
_ENQUEUE = text(
    """
    insert into public.notification_deliveries (org_id, user_id, project_id, thread_id, reasons, available_at)
    select cast(:org_id as uuid), recipient, cast(:project_id as uuid), cast(:thread_id as uuid),
           cast(:reasons as jsonb), clock_timestamp() + make_interval(secs => :delay)
    from unnest(cast(:user_ids as uuid[])) as recipient
    where exists (
      select 1 from public.org_members as member
      where member.org_id = cast(:org_id as uuid) and member.user_id = recipient
    )
    on conflict (org_id, user_id, thread_id) where status = 'pending'
    do update set reasons = case
      when jsonb_array_length(public.notification_deliveries.reasons) < :max_reasons
        then public.notification_deliveries.reasons || excluded.reasons
      else public.notification_deliveries.reasons
    end
    """
)


def _ids(values: Iterable[UUID | None], actor: UUID | None) -> list[UUID]:
    return list(dict.fromkeys(value for value in values if value is not None and value != actor))


def _delay_seconds(topic: str) -> int:
    settings = get_settings()
    if topic in _DIRECT_TOPICS:
        return settings.notification_direct_coalesce_seconds
    return settings.notification_coalesce_seconds


async def _queue(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID,
    thread_id: UUID,
    actor_user_id: UUID | None,
    topic: str,
    kind: str,
    user_ids: list[UUID] | None,
) -> int:
    recipients = await subscribed_members(
        session, org_id=org_id, project_id=project_id, topic=topic, channel=Channel.EMAIL,
        user_ids=None if user_ids is None else _ids(user_ids, actor_user_id),
    )
    recipients = _ids(recipients, actor_user_id)
    if not recipients:
        return 0
    actor_name = None
    if actor_user_id is not None:
        actor_name = (await session.execute(_SELECT_ACTOR_NAME, {"user_id": str(actor_user_id)})).scalar_one_or_none()
    await session.execute(_ENQUEUE, {
        "org_id": str(org_id),
        "project_id": str(project_id),
        "thread_id": str(thread_id),
        "user_ids": [str(user) for user in recipients],
        "reasons": json.dumps([{"topic": topic, "kind": kind, "actor_name": (actor_name or "").strip() or "Someone"}]),
        "delay": _delay_seconds(topic),
        "max_reasons": MAX_REASONS,
    })
    return len(recipients)


async def _safely(session: AsyncSession, work, **context: object) -> None:
    if not get_settings().notification_email_enabled:
        return
    # The change's own pending rows go first, outside the savepoint, so a rollback of the
    # savepoint can only ever undo the notification.
    await session.flush()
    try:
        async with session.begin_nested():
            await work()
    except (DBAPIError, ValueError) as error:
        logger.error("Issue email could not be queued.", event="notification.enqueue_failed", error=error, **context)


async def enqueue_mentions(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID | None,
    thread_id: UUID,
    actor_user_id: UUID | None,
    mentioned_user_ids: list[UUID],
) -> None:
    """The newly mentioned people of an Issue or one of its comments."""
    if project_id is None or not mentioned_user_ids:
        return
    await _safely(
        session,
        lambda: _queue(session, org_id=org_id, project_id=project_id, thread_id=thread_id, actor_user_id=actor_user_id,
                       topic=ISSUE_MENTIONED, kind="mentioned", user_ids=mentioned_user_ids),
        thread_id=str(thread_id),
    )


async def enqueue_task_owner(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID | None,
    thread_id: UUID,
    actor_user_id: UUID | None,
    owner_id: UUID | None,
) -> None:
    """A task's new owner."""
    if project_id is None or owner_id is None:
        return
    await _safely(
        session,
        lambda: _queue(session, org_id=org_id, project_id=project_id, thread_id=thread_id, actor_user_id=actor_user_id,
                       topic=ISSUE_TASK_ASSIGNED, kind="task_assigned", user_ids=[owner_id]),
        thread_id=str(thread_id),
    )


async def enqueue_issue_change(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID | None,
    thread_id: UUID,
    author_user_id: UUID | None,
    actor_user_id: UUID | None,
    kind: str,
) -> None:
    """An Issue change reported as `issue.changed.v1` with this kind."""
    if project_id is None or (kind != "raised" and kind not in _ACTIVITY_KINDS):
        return

    async def work() -> None:
        if kind == "raised":
            await _queue(session, org_id=org_id, project_id=project_id, thread_id=thread_id, actor_user_id=actor_user_id,
                         topic=ISSUE_RAISED, kind="raised", user_ids=None)
            # A task raised with the Issue has its owner already.
            owners = (await session.execute(_SELECT_TASK_OWNERS, {"org_id": str(org_id), "thread_id": str(thread_id)})).scalars()
            owner_ids = [UUID(str(owner)) for owner in owners if owner is not None]
            if owner_ids:
                await _queue(session, org_id=org_id, project_id=project_id, thread_id=thread_id, actor_user_id=actor_user_id,
                             topic=ISSUE_TASK_ASSIGNED, kind="task_assigned", user_ids=owner_ids)
        elif author_user_id is not None:
            await _queue(session, org_id=org_id, project_id=project_id, thread_id=thread_id, actor_user_id=actor_user_id,
                         topic=ISSUE_ACTIVITY, kind=_ACTIVITY_KINDS[kind], user_ids=[author_user_id])

    await _safely(session, work, thread_id=str(thread_id), kind=kind)
