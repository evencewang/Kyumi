"""Who follows an Issue (OpenSpec change activity-inbox, design D4; spec issue-following).

A member follows an Issue when they raise it, comment on it, are newly mentioned on it or become
the owner of one of its tasks (`auto_follow`), or when they choose to (`set_following`). An unfollow
is kept as a row with `following = false`, and `auto_follow` inserts only people with no row, so
taking part again never undoes it. Share-link guests have no user id and never follow; people who
are not members of the organization are skipped. Following ends with the membership, the Issue or
its project (the foreign keys cascade). Which Inbox items following brings is `issue_inbox`'s.

`auto_follow` runs inside the Issue change's transaction, in its own savepoint and with no settings
gate: a problem is logged as `followers.write_failed` and never fails the change. `set_following` is
the person's own choice and is not wrapped, so the follow route fails when it cannot store it.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from typing import Literal, get_args
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.core.observability import OperationalLogger
from app.repositories.drafts import share_memberships

logger = OperationalLogger(__name__)

AutoFollowSource = Literal["author", "commented", "mentioned", "task_owner"]
_AUTO_SOURCES = frozenset(get_args(AutoFollowSource))

_AUTO_FOLLOW = text(
    """
    insert into public.issue_followers (org_id, thread_id, user_id, following, source)
    select cast(:org_id as uuid), cast(:thread_id as uuid), person, true, :source
    from unnest(cast(:user_ids as uuid[])) as person
    where exists (
      select 1 from public.org_members as member
      where member.org_id = cast(:org_id as uuid) and member.user_id = person
    )
    on conflict on constraint issue_followers_pkey do nothing
    """
)
_SHARE_ISSUE = text(
    """
    select 1 from public.threads
    where org_id = cast(:org_id as uuid) and id = cast(:thread_id as uuid)
    for share
    """
)
_SET_FOLLOWING = text(
    """
    insert into public.issue_followers (org_id, thread_id, user_id, following, source)
    values (cast(:org_id as uuid), cast(:thread_id as uuid), cast(:user_id as uuid), :following, 'manual')
    on conflict on constraint issue_followers_pkey do update
    set following = excluded.following, source = 'manual', updated_at = clock_timestamp()
    where public.issue_followers.following is distinct from excluded.following
    returning following
    """
)


async def _safely(session: AsyncSession, work: Callable[[], Awaitable[None]], **context: object) -> None:
    # The change's own pending rows (a raise's new Issue among them) go first, outside the
    # savepoint, so a rollback of the savepoint can only ever undo the follow.
    await session.flush()
    try:
        async with session.begin_nested():
            await work()
    except (DBAPIError, ValueError) as error:
        logger.error("Issue followers could not be written.", event="followers.write_failed", error=error, **context)


async def auto_follow(
    session: AsyncSession,
    *,
    org_id: UUID,
    thread_id: UUID,
    user_ids: Iterable[UUID | None],
    source: AutoFollowSource,
) -> None:
    """These people follow the Issue unless they already have a row (following or not)."""

    if source not in _AUTO_SOURCES:
        raise ValueError(f"Not an automatic follow source: {source}")
    people = list(dict.fromkeys(user for user in user_ids if user is not None))
    if not people:
        return

    async def work() -> None:
        await session.execute(
            _AUTO_FOLLOW,
            {
                "org_id": str(org_id),
                "thread_id": str(thread_id),
                "user_ids": [str(person) for person in people],
                "source": source,
            },
        )

    await _safely(session, work, thread_id=str(thread_id), source=source)


async def set_following(
    session: AsyncSession,
    *,
    org_id: UUID,
    thread_id: UUID,
    user_id: UUID,
    following: bool,
) -> bool:
    """The person's own follow or unfollow, stored with source `manual`; whether it changed
    anything. Called as the request executor, after the route has authorized the read, and before
    anything in the transaction has locked the Issue's row.

    The person's membership is read `for share` first (403 when there is none), in the house order
    of `share_memberships`: a removal takes that row `for update` and then, through the scrap of
    their open tasks, their Issues' rows, so it either waits for this choice and then takes it
    away, or runs first and the choice is refused, never failed on a foreign key or deadlocked.
    The Issue's row follows, `for share` (404 when it is gone), so the choice waits for an Issue
    command in flight, whose automatic follow could otherwise meet this row's insert the other way
    round; a command takes only `for share` or key-share on membership rows, so it never waits
    on this one."""

    if user_id not in await share_memberships(session, organization_id=org_id, user_ids=[user_id]):
        raise VersionedApiError(
            403, "ORG_CONTEXT_NOT_AVAILABLE", "That organization is not available to this account."
        )
    issue = (
        await session.execute(_SHARE_ISSUE, {"org_id": str(org_id), "thread_id": str(thread_id)})
    ).first()
    if issue is None:
        raise VersionedApiError(404, "resource_not_found", "Resource not found.")
    stored = await session.execute(
        _SET_FOLLOWING,
        {"org_id": str(org_id), "thread_id": str(thread_id), "user_id": str(user_id), "following": following},
    )
    return stored.first() is not None
