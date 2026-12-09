"""Inbox items for Issue changes (OpenSpec change activity-inbox, design D3; spec activity-inbox).

Called by the Issue commands next to the email enqueue (`issue_notifications`), inside the change's
own transaction, so a rolled-back change writes no item. Who gets an item, and of which kind:

- `mentioned` (`issue.mentioned`): each newly mentioned member (`write_mentions`).
- `task_assigned` (`issue.task_assigned`): a task's new owner (`write_task_owner`) and, on a raise,
  the owners of the tasks raised with the Issue.
- `raised` (`issue.raised`): on a raise, the members who turned in-app `issue.raised` on.
- `commented`, `closed`, `reopened` (`issue.activity`): the Issue's followers (`issue_followers`).

Never the actor, never a share-link guest (no user id), never someone outside the organization, and
never someone whose in-app choice for the topic in that project is off; email choices are email's
(`subscribed_members(channel=IN_APP)`). A project-less Issue (Quick Review) has no Inbox.

One change gives a person one item: items are unique per organization, person and operation, stored
under the actor's operation (`inbox_events.actor_operation`, since another member may send a
colleague's operation id), and a second reason in the same command keeps the more direct kind
(`KIND_RANK`) and fills in the comment and mention the first lacked, so the order in which a command
writes does not matter. The conflict update never crosses an Issue or an actor: a person such a row
leaves without an item (one actor reusing their own operation on another Issue, which only their
own client can do) is logged as `inbox.items_skipped`, with the count. The weaker reasons also
leave out, explicitly, who has a stronger one in this change (followers mentioned in this comment;
on a raise, the mentioned people and the task owners), so a mention whose in-app choice is off
gives no item at all rather than a weaker one.

Each write runs in its own savepoint with no settings gate (email's returns early while email is
off; the Inbox does not): a problem is logged as `inbox.write_failed` and never fails the change. In
the same savepoint `inbox.changed.v1` (`inbox_events`) tells each person who got or kept an item,
with the kind `items`, so a command gives a person one event per Issue. A second savepoint then
deletes up to `TRIM_BATCH` of those people's read items created more than `READ_RETENTION_DAYS` ago,
so retention needs no worker; unread items stay until their Issue, project or membership goes. A
deleted comment or mention, an un-mention by edit among them, leaves its item as it is (the foreign
keys set `message_id` / `mention_id` null) and tells nobody. Deleting an Issue tells each person who
had an unread item on it (`announce_issue_deleted`); a deleted project or membership relies on the
app's refetch.

The request executor may update only `kind, topic, message_id, mention_id, read_at` on items, so the
conflict update sets nothing else: any other column would fail inside the savepoint and lose them.

Accepted exposure (shared with `issue_notifications` and `issue_followers`): the insert's foreign key
takes a key-share lock on each recipient's membership while the command holds the Issue's row, and
a member removal holds the membership `for update` before it takes that person's Issues' rows, so
the two can deadlock (40P01); a removal that commits in between fails the foreign key (23503).
Either way the savepoint rolls back, the whole statement's recipients get no item, it is logged, and
the change still commits.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal, cast
from uuid import UUID

from sqlalchemy import TextClause, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.observability import OperationalLogger
from app.services.inbox_events import actor_operation, append_inbox_changed
from app.services.notification_preferences import subscribed_members
from app.services.notification_topics import (
    ISSUE_ACTIVITY,
    ISSUE_MENTIONED,
    ISSUE_RAISED,
    ISSUE_TASK_ASSIGNED,
    Channel,
)

logger = OperationalLogger(__name__)

InboxKind = Literal["mentioned", "task_assigned", "commented", "closed", "reopened", "raised"]
# The most direct reason first: a person concerned by one change for several reasons gets one item,
# of the first of these kinds that applies (the database's `inbox_items_kind_shape` check).
KIND_RANK: tuple[InboxKind, ...] = ("mentioned", "task_assigned", "commented", "closed", "reopened", "raised")
TOPIC_BY_KIND: MappingProxyType[str, str] = MappingProxyType(
    {
        "mentioned": ISSUE_MENTIONED,
        "task_assigned": ISSUE_TASK_ASSIGNED,
        "commented": ISSUE_ACTIVITY,
        "closed": ISSUE_ACTIVITY,
        "reopened": ISSUE_ACTIVITY,
        "raised": ISSUE_RAISED,
    }
)
READ_RETENTION_DAYS = 90
TRIM_BATCH = 100
_ACTIVITY_KINDS = frozenset({"commented", "closed", "reopened"})

_SELECT_MENTIONED = text(
    """
    select distinct mentioned_user_id from public.thread_mentions
    where org_id = cast(:org_id as uuid) and thread_id = cast(:thread_id as uuid)
    """
)
_SELECT_TASK_OWNERS = text(
    """
    select distinct owner_id from public.tasks
    where org_id = cast(:org_id as uuid) and thread_id = cast(:thread_id as uuid) and state = 'open'
    order by owner_id
    """
)
# Followers, less anyone mentioned in this change's comment (their mention is the stronger reason).
_SELECT_FOLLOWERS = text(
    """
    select follower.user_id from public.issue_followers as follower
    where follower.org_id = cast(:org_id as uuid) and follower.thread_id = cast(:thread_id as uuid)
      and follower.following
      and (cast(:message_id as uuid) is null or not exists (
        select 1 from public.thread_mentions as mention
        where mention.org_id = follower.org_id and mention.thread_id = follower.thread_id
          and mention.message_id = cast(:message_id as uuid)
          and mention.mentioned_user_id = follower.user_id))
    order by follower.user_id
    """
)
# Who still has an unread item on the Issue (read ones change no count).
_SELECT_UNREAD_HOLDERS = text(
    """
    select distinct user_id from public.inbox_items
    where org_id = cast(:org_id as uuid) and thread_id = cast(:thread_id as uuid) and read_at is null
    order by user_id
    """
)
# Recipients are deduplicated by the caller: one statement may not update a row twice. The
# operation is the actor's (`actor_operation`), and the update is kept to the change's own Issue
# and actor whatever is stored under it.
_INSERT_ITEMS = text(
    """
    insert into public.inbox_items as item
      (org_id, user_id, project_id, thread_id, kind, topic, operation_id, actor_user_id, message_id, mention_id)
    select cast(:org_id as uuid), recipient.user_id, cast(:project_id as uuid), cast(:thread_id as uuid),
           cast(:kind as text), cast(:topic as text), cast(:operation_id as uuid), cast(:actor_user_id as uuid),
           cast(:message_id as uuid), recipient.mention_id
    from unnest(cast(:user_ids as uuid[]), cast(:mention_ids as uuid[])) as recipient (user_id, mention_id)
    where recipient.user_id is distinct from cast(:actor_user_id as uuid)
      and exists (
        select 1 from public.org_members as member
        where member.org_id = cast(:org_id as uuid) and member.user_id = recipient.user_id
      )
    on conflict on constraint inbox_items_operation_key do update
    set kind = case when array_position(cast(:ranking as text[]), excluded.kind)
                         < array_position(cast(:ranking as text[]), item.kind)
                    then excluded.kind else item.kind end,
        topic = case when array_position(cast(:ranking as text[]), excluded.kind)
                          < array_position(cast(:ranking as text[]), item.kind)
                     then excluded.topic else item.topic end,
        message_id = coalesce(item.message_id, excluded.message_id),
        mention_id = coalesce(item.mention_id, excluded.mention_id)
    where item.thread_id = excluded.thread_id
      and item.actor_user_id is not distinct from excluded.actor_user_id
    returning item.user_id
    """
)
# The batch is chosen once (`materialized`): as a plain `id in (select … limit …)` the planner may
# rescan it for every outer row, and each rescan skips the rows this statement already deleted and
# locks the next batch, so the limit would bound nothing.
_TRIM_READ_ITEMS = text(
    """
    with batch as materialized (
      select old.id from public.inbox_items as old
      where old.org_id = cast(:org_id as uuid) and old.user_id = any(cast(:user_ids as uuid[]))
        and old.read_at is not null
        and old.created_at < clock_timestamp() - make_interval(days => :retention_days)
      limit :batch
      for update skip locked
    )
    delete from public.inbox_items
    where org_id = cast(:org_id as uuid) and id in (select batch.id from batch)
    """
)


@dataclass(frozen=True)
class _Change:
    org_id: UUID
    project_id: UUID
    thread_id: UUID
    actor_user_id: UUID | None
    operation_id: UUID
    message_id: UUID | None


def _recipients(user_ids: Iterable[UUID | None], actor_user_id: UUID | None) -> list[UUID]:
    """Each person once, in order, without the actor or a missing id (a share-link guest)."""
    return list(dict.fromkeys(user for user in user_ids if user is not None and user != actor_user_id))


async def _safely(session: AsyncSession, work: Callable[[], Awaitable[None]], **context: object) -> None:
    # The change's own pending rows go first, outside the savepoint, so a rollback of the savepoint
    # can only ever undo the Inbox.
    await session.flush()
    try:
        async with session.begin_nested():
            await work()
    except (DBAPIError, ValueError) as error:
        logger.error("Inbox items could not be written.", event="inbox.write_failed", error=error, **context)


async def _people(session: AsyncSession, statement: TextClause, params: dict[str, object]) -> list[UUID]:
    return [UUID(str(user)) for user in (await session.execute(statement, params)).scalars() if user is not None]


async def _in_app(session: AsyncSession, change: _Change, topic: str, user_ids: Sequence[UUID] | None) -> list[UUID]:
    return await subscribed_members(
        session,
        org_id=change.org_id,
        project_id=change.project_id,
        topic=topic,
        channel=Channel.IN_APP,
        user_ids=user_ids,
    )


async def _insert(
    session: AsyncSession, change: _Change, kind: InboxKind, recipients: Sequence[tuple[UUID, UUID | None]]
) -> list[UUID]:
    """Write or strengthen these people's item for the change; who got or kept one. Anyone
    else was left out by the insert: they left the organization meanwhile, or a row stored under
    the actor's operation is on another Issue (logged, with the count, never the people)."""
    if not recipients:
        return []
    written = await _people(
        session,
        _INSERT_ITEMS,
        {
            "org_id": str(change.org_id),
            "project_id": str(change.project_id),
            "thread_id": str(change.thread_id),
            "kind": kind,
            "topic": TOPIC_BY_KIND[kind],
            "operation_id": str(actor_operation(change.actor_user_id, change.operation_id)),
            "actor_user_id": str(change.actor_user_id) if change.actor_user_id else None,
            "message_id": str(change.message_id) if change.message_id else None,
            "user_ids": [str(user) for user, _ in recipients],
            "mention_ids": [str(mention) if mention else None for _, mention in recipients],
            "ranking": list(KIND_RANK),
        },
    )
    skipped = len({user for user, _ in recipients} - set(written))
    if skipped:
        logger.warning(
            "Some recipients got no Inbox item.",
            event="inbox.items_skipped",
            thread_id=str(change.thread_id),
            kind=kind,
            skipped=skipped,
        )
    return written


async def _trim(session: AsyncSession, *, org_id: UUID, user_ids: Iterable[UUID]) -> None:
    await session.execute(
        _TRIM_READ_ITEMS,
        {
            "org_id": str(org_id),
            "user_ids": [str(user) for user in sorted(set(user_ids), key=str)],
            "retention_days": READ_RETENTION_DAYS,
            "batch": TRIM_BATCH,
        },
    )


async def _write(
    session: AsyncSession, change: _Change, kind: str, choose: Callable[[], Awaitable[list[UUID]]]
) -> None:
    """`choose` writes the items and answers who got or kept one: they are told in the same
    savepoint, and their old read items are trimmed in a second one."""
    context = {"thread_id": str(change.thread_id), "kind": kind}
    written: list[UUID] = []

    async def write() -> None:
        people = await choose()
        await append_inbox_changed(
            session,
            org_id=change.org_id,
            user_ids=people,
            thread_id=change.thread_id,
            kind="items",
            actor_user_id=change.actor_user_id,
            operation_id=change.operation_id,
        )
        written.extend(people)

    await _safely(session, write, step="write", **context)
    if written:
        await _safely(session, lambda: _trim(session, org_id=change.org_id, user_ids=written), step="trim", **context)


async def write_mentions(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID | None,
    thread_id: UUID,
    actor_user_id: UUID | None,
    operation_id: UUID,
    message_id: UUID | None,
    mentions: Sequence[tuple[UUID, UUID]],
) -> None:
    """A `mentioned` item for each newly mentioned person, `(user_id, mention_id)`, on the Issue
    (`message_id` None) or on one comment."""
    mention_of: dict[UUID, UUID] = {}
    for user_id, mention_id in mentions:
        mention_of.setdefault(user_id, mention_id)
    people = _recipients(mention_of, actor_user_id)
    if project_id is None or not people:
        return
    change = _Change(org_id, project_id, thread_id, actor_user_id, operation_id, message_id)

    async def choose() -> list[UUID]:
        kept = await _in_app(session, change, ISSUE_MENTIONED, people)
        return await _insert(session, change, "mentioned", [(user, mention_of[user]) for user in kept])

    await _write(session, change, "mentioned", choose)


async def write_task_owner(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID | None,
    thread_id: UUID,
    actor_user_id: UUID | None,
    operation_id: UUID,
    owner_id: UUID | None,
) -> None:
    """A `task_assigned` item for a task's new owner."""
    people = _recipients([owner_id], actor_user_id)
    if project_id is None or not people:
        return
    change = _Change(org_id, project_id, thread_id, actor_user_id, operation_id, None)

    async def choose() -> list[UUID]:
        kept = await _in_app(session, change, ISSUE_TASK_ASSIGNED, people)
        return await _insert(session, change, "task_assigned", [(user, None) for user in kept])

    await _write(session, change, "task_assigned", choose)


async def write_issue_change(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID | None,
    thread_id: UUID,
    actor_user_id: UUID | None,
    operation_id: UUID,
    kind: str,
    message_id: UUID | None = None,
) -> None:
    """Items for an Issue change reported as `issue.changed.v1` with this kind: a raise, or a
    comment (`message_id`), close or reopen. Every other kind writes nothing."""
    if project_id is None or (kind != "raised" and kind not in _ACTIVITY_KINDS):
        return
    change = _Change(org_id, project_id, thread_id, actor_user_id, operation_id, message_id)
    issue = {"org_id": str(org_id), "thread_id": str(thread_id)}

    async def raised() -> list[UUID]:
        # The owners of the tasks raised with the Issue, then who opted in to new Issues, each
        # less who has a stronger reason in this change, whether or not that item is wanted.
        mentioned = set(await _people(session, _SELECT_MENTIONED, issue))
        owners = _recipients(await _people(session, _SELECT_TASK_OWNERS, issue), actor_user_id)
        assigned = await _in_app(session, change, ISSUE_TASK_ASSIGNED, [user for user in owners if user not in mentioned])
        stronger = mentioned | set(owners)
        watchers = [
            user for user in _recipients(await _in_app(session, change, ISSUE_RAISED, None), actor_user_id)
            if user not in stronger
        ]
        written = await _insert(session, change, "task_assigned", [(user, None) for user in assigned])
        return written + await _insert(session, change, "raised", [(user, None) for user in watchers])

    async def activity() -> list[UUID]:
        followers = await _people(
            session, _SELECT_FOLLOWERS, {**issue, "message_id": str(message_id) if message_id else None}
        )
        kept = await _in_app(session, change, ISSUE_ACTIVITY, _recipients(followers, actor_user_id))
        return await _insert(session, change, cast(InboxKind, kind), [(user, None) for user in kept])

    await _write(session, change, kind, raised if kind == "raised" else activity)


async def announce_issue_deleted(
    session: AsyncSession,
    *,
    org_id: UUID,
    thread_id: UUID,
    actor_user_id: UUID | None,
    operation_id: UUID,
) -> None:
    """Before an Issue is deleted (its items go by cascade): `inbox.changed.v1` for each person
    who still has an unread item on it, so their count drops without a reload. The caller holds
    the Issue's row `for update`. Logged as `inbox.write_failed` and never fails the delete."""

    async def tell() -> None:
        holders = await _people(session, _SELECT_UNREAD_HOLDERS, {"org_id": str(org_id), "thread_id": str(thread_id)})
        await append_inbox_changed(
            session,
            org_id=org_id,
            user_ids=holders,
            thread_id=thread_id,
            kind="items",
            actor_user_id=actor_user_id,
            operation_id=operation_id,
        )

    await _safely(session, tell, thread_id=str(thread_id), kind="deleted", step="announce")
