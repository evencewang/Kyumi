"""The Inbox's reads and read-state writes for one person in one organization (OpenSpec change
activity-inbox, design D6; spec activity-inbox). The items are written by the Issue commands
(`services/issue_inbox`); this module reads them back and moves their read state.

What a person sees is the same set everywhere (`_VISIBLE`): their own items in the active
organization, on projects the service found they may read Issues in (`readable`), less read items
more than `READ_RETENTION_DAYS` old (the next write trims those). The list, the unread count and an
item looked up to be marked all use it, so nothing is counted that is not listed or marked that is
not seen.

Locking is the service's: these are the statements it takes its locks with, in its order (the
Issue's row, the person's `inbox:{user}:{thread}` lock, `thread_mentions`, `inbox_items`).
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Row, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import Thread
from app.schemas.inbox import InboxFilter
from app.services.issue_inbox import READ_RETENTION_DAYS

EXCERPT_LENGTH = 160

# The person's items they can see: their own, in this organization, on a project they may read
# Issues in, unread or created within the read-retention window.
_VISIBLE = """
    item.org_id = cast(:org_id as uuid)
    and item.user_id = cast(:user_id as uuid)
    and item.project_id = any(cast(:readable as uuid[]))
    and (item.read_at is null or item.created_at > now() - make_interval(days => :retention_days))
"""

_UNREAD_COUNT = text(
    f"""
    select count(*) from public.inbox_items as item
    where {_VISIBLE} and item.read_at is null
    """
)

# The page's columns. The actor of a guest's change (no user id) is the comment's guest or, for a
# change with no comment, the Issue's; only a comment's body is an excerpt (never a system or a
# decision message), and a deleted comment leaves none.
_PAGE_COLUMNS = rf"""
    item.id, item.kind, item.created_at, item.read_at is not null as read, item.mention_id,
    item.actor_user_id, profile.full_name as actor_member_name,
    case
      when item.actor_user_id is null
       and (case when item.message_id is not null then message.visitor_id else thread.visitor_id end) is not null
      then 'visitor'
      else 'member'
    end as actor_kind,
    case
      when item.actor_user_id is null
      then case when item.message_id is not null then message.author_display_name else thread.author_display_name end
    end as actor_display,
    item.project_id, project.name as project_name,
    item.thread_id, thread.title as thread_title, thread.part_id, part.name as part_name,
    revision.revision_number,
    left(regexp_replace(btrim(message.body), '\s+', ' ', 'g'), {EXCERPT_LENGTH}) as excerpt
"""

# Archived Issues and projects stay listed, and so do Issues of a removed node (decision Q1): an
# item leaves only with its Issue, its project or the person's membership (the cascades).
_PAGE_FROM = """
    from public.inbox_items as item
    join public.threads as thread on thread.org_id = item.org_id and thread.id = item.thread_id
    join public.projects as project on project.org_id = item.org_id and project.id = item.project_id
    left join public.parts as part on part.org_id = thread.org_id and part.id = thread.part_id
    left join public.nodes as revision on revision.org_id = thread.org_id and revision.id = thread.release_node_id
    left join public.thread_messages as message
      on message.org_id = item.org_id and message.thread_id = item.thread_id
     and message.id = item.message_id and message.message_type = 'comment'
    left join public.profiles as profile on profile.id = item.actor_user_id
"""

_OWN_ITEM = text(
    f"""
    select item.id, item.thread_id, item.kind, item.mention_id, item.created_at, item.read_at
    from public.inbox_items as item
    where item.id = cast(:item_id as uuid) and {_VISIBLE}
    """
)

# Mark-all-read's items: the person's unread items up to the newest one they were shown, on the
# `:issues` Issues whose newest such item is newest (`place`), and those of one Issue more, which
# the caller drops and reports as more to read. Each Issue is a row lock and an advisory lock or
# two, held to commit, so the Issues are what a call is bounded by.
_READ_ALL_CANDIDATES = text(
    f"""
    with candidate as materialized (
      select item.id, item.thread_id, item.kind, item.mention_id, item.created_at
      from public.inbox_items as item
      where {_VISIBLE} and item.read_at is null
        and (item.created_at, item.id) <= (cast(:through_at as timestamptz), cast(:through_id as uuid))
    ),
    issue as (
      select candidate.thread_id,
             row_number() over (order by max(candidate.created_at) desc, candidate.thread_id desc) as place
      from candidate
      group by candidate.thread_id
    )
    select candidate.id, candidate.thread_id, candidate.kind, candidate.mention_id, issue.place
    from candidate
    join issue on issue.thread_id = candidate.thread_id
    where issue.place <= :issues + 1
    order by candidate.id
    """
)

_ADVISORY_LOCK = text("select pg_advisory_xact_lock(hashtextextended(:key, 0))")

_LOCK_MENTIONS = text(
    """
    select mention.id from public.thread_mentions as mention
    where mention.org_id = cast(:org_id as uuid) and mention.mentioned_user_id = cast(:user_id as uuid)
      and mention.id = any(cast(:mention_ids as uuid[]))
    order by mention.id
    for update
    """
)

_LOCK_ITEMS = text(
    """
    select item.id, item.thread_id, item.kind, item.mention_id, item.read_at
    from public.inbox_items as item
    where item.org_id = cast(:org_id as uuid) and item.user_id = cast(:user_id as uuid)
      and item.id = any(cast(:item_ids as uuid[]))
    order by item.id
    for update
    """
)

# Each answers the rows it changed, so only a change is reported.
_READ_ITEMS = text(
    """
    update public.inbox_items set read_at = cast(:now as timestamptz)
    where org_id = cast(:org_id as uuid) and user_id = cast(:user_id as uuid)
      and id = any(cast(:item_ids as uuid[])) and read_at is null
    returning id, thread_id
    """
)
_UNREAD_ITEMS = text(
    """
    update public.inbox_items set read_at = null
    where org_id = cast(:org_id as uuid) and user_id = cast(:user_id as uuid)
      and id = any(cast(:item_ids as uuid[])) and read_at is not null
    returning id, thread_id
    """
)
_CLEAR_MENTIONS = text(
    """
    update public.thread_mentions set cleared_at = cast(:now as timestamptz)
    where org_id = cast(:org_id as uuid) and mentioned_user_id = cast(:user_id as uuid)
      and id = any(cast(:mention_ids as uuid[])) and cleared_at is null
    returning id, thread_id
    """
)
_UNCLEAR_MENTIONS = text(
    """
    update public.thread_mentions set cleared_at = null
    where org_id = cast(:org_id as uuid) and mentioned_user_id = cast(:user_id as uuid)
      and id = any(cast(:mention_ids as uuid[])) and cleared_at is not null
    returning id, thread_id
    """
)


@dataclass(frozen=True, slots=True)
class InboxKey:
    """An item's place in the list: newest first, then its id."""

    at: datetime
    id: UUID


class InboxCursorError(ValueError):
    """A cursor refused, with why: `cursor_wrong_filter` for one of the caller's own cursors sent
    with the other filter, `cursor_unreadable` for anything the server did not write for this
    caller in this organization."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _unb64(token: str) -> bytes:
    return base64.urlsafe_b64decode((token + "=" * (-len(token) % 4)).encode("ascii"))


class InboxCursorCodec:
    """The Inbox's paging position, signed with the deployment's root secret (as the Queue's and
    the event cursors are) and bound to its filter, its caller and its organization."""

    def __init__(self, secret: str) -> None:
        self._key = hmac.new(secret.encode("utf-8"), b"kyumi:inbox-cursor:v1", hashlib.sha256).digest()

    def encode(self, *, filter: InboxFilter, user_id: UUID, org_id: UUID, key: InboxKey) -> str:
        payload = f"{filter}|{user_id}|{org_id}|{key.at.isoformat()}|{key.id}".encode("utf-8")
        signature = hmac.new(self._key, payload, hashlib.sha256).digest()
        return f"{_b64(payload)}.{_b64(signature)}"

    def decode(self, token: str, *, filter: InboxFilter, user_id: UUID, org_id: UUID) -> InboxKey:
        try:
            encoded, signed = token.split(".", 1)
            payload = _unb64(encoded)
            if not hmac.compare_digest(_unb64(signed), hmac.new(self._key, payload, hashlib.sha256).digest()):
                raise ValueError("signature")
            named, user_text, org_text, at_text, id_text = payload.decode("utf-8").split("|")
            if (UUID(user_text), UUID(org_text)) != (user_id, org_id):
                raise ValueError("another caller's cursor")
            at = datetime.fromisoformat(at_text)
            if at.tzinfo is None:
                raise ValueError("naive time")
            key = InboxKey(at, UUID(id_text))
        except (ValueError, UnicodeDecodeError, binascii.Error):
            raise InboxCursorError("cursor_unreadable") from None
        if named != filter:
            raise InboxCursorError("cursor_wrong_filter")
        return key


def _scope(organization_id: UUID, user_id: UUID, readable: Sequence[UUID]) -> dict[str, Any]:
    return {
        "org_id": str(organization_id),
        "user_id": str(user_id),
        "readable": [str(project_id) for project_id in readable],
        "retention_days": READ_RETENTION_DAYS,
    }


def _ids(values: Sequence[UUID]) -> list[str]:
    return [str(value) for value in values]


def _name(value: str | None) -> str | None:
    """A blank name is no name."""
    return value.strip() or None if value is not None else None


def inbox_item(row: Mapping[str, Any]) -> dict[str, Any]:
    """One page row on the wire (`InboxItemV1`)."""

    member = row["actor_user_id"] is not None
    return {
        "id": row["id"],
        "kind": row["kind"],
        "created_at": row["created_at"],
        "read": row["read"],
        "actor": {
            "kind": row["actor_kind"],
            "user_id": row["actor_user_id"],
            "name": _name(row["actor_member_name"] if member else row["actor_display"]),
        },
        "project": {"id": row["project_id"], "name": row["project_name"]},
        "issue": {
            "id": row["thread_id"],
            "title": row["thread_title"],
            "part_id": row["part_id"],
            "part_name": row["part_name"],
            "revision_number": row["revision_number"],
        },
        "excerpt": _name(row["excerpt"]),
        "mention_id": row["mention_id"],
    }


async def inbox_unread_count(
    session: AsyncSession, *, organization_id: UUID, user_id: UUID, readable: Sequence[UUID]
) -> int:
    if not readable:
        return 0
    return int((await session.execute(_UNREAD_COUNT, _scope(organization_id, user_id, readable))).scalar_one())


async def inbox_page(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    unread_only: bool,
    after: InboxKey | None,
    limit: int,
    readable: Sequence[UUID],
) -> tuple[list[dict[str, Any]], InboxKey | None]:
    """The person's items after `after`, newest first, and the key of the last one when more
    follow."""

    if not readable:
        return [], None
    conditions = [_VISIBLE]
    params = {**_scope(organization_id, user_id, readable), "limit": limit + 1}
    if unread_only:
        conditions.append("item.read_at is null")
    if after is not None:
        conditions.append(
            "(item.created_at, item.id) < (cast(:after_at as timestamptz), cast(:after_id as uuid))"
        )
        params.update(after_at=after.at, after_id=str(after.id))
    statement = text(
        f"""
        select {_PAGE_COLUMNS}
        {_PAGE_FROM}
        where {" and ".join(f"({condition})" for condition in conditions)}
        order by item.created_at desc, item.id desc
        limit :limit
        """
    )
    rows = [dict(row) for row in (await session.execute(statement, params)).mappings()]
    more = len(rows) > limit
    rows = rows[:limit]
    last = rows[-1] if more and rows else None
    return [inbox_item(row) for row in rows], InboxKey(last["created_at"], last["id"]) if last is not None else None


async def own_item(
    session: AsyncSession, *, organization_id: UUID, user_id: UUID, item_id: UUID, readable: Sequence[UUID]
) -> Row[Any] | None:
    """One of the person's items they can see (`_VISIBLE`), or None: anyone else's, one on a
    project they may not read, one past retention or none at all read the same."""

    if not readable:
        return None
    return (
        await session.execute(_OWN_ITEM, {**_scope(organization_id, user_id, readable), "item_id": str(item_id)})
    ).one_or_none()


async def read_all_candidates(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    readable: Sequence[UUID],
    through: InboxKey,
    issues: int,
) -> tuple[list[Row[Any]], bool]:
    """The person's unread items they can see, up to and with `through`, on at most `issues`
    Issues (those with the newest such items), in id order; and whether any are left on another."""

    if issues < 1:
        raise ValueError("A mark-all-read reads at least one Issue.")
    if not readable:
        return [], False
    rows = (
        await session.execute(
            _READ_ALL_CANDIDATES,
            {
                **_scope(organization_id, user_id, readable),
                "through_at": through.at,
                "through_id": str(through.id),
                "issues": issues,
            },
        )
    ).all()
    chosen = [row for row in rows if row.place <= issues]
    return chosen, len(chosen) < len(rows)


async def advisory_lock(session: AsyncSession, key: str) -> None:
    await session.execute(_ADVISORY_LOCK, {"key": key})


async def lock_threads(session: AsyncSession, *, organization_id: UUID, thread_ids: Sequence[UUID]) -> list[Thread]:
    """The Issues' rows `for share`, in id order, so two lockers of several never deadlock over
    them; an Issue deleted meanwhile is left out."""

    if not thread_ids:
        return []
    return list(
        (
            await session.execute(
                select(Thread)
                .where(Thread.org_id == organization_id, Thread.id.in_(sorted(set(thread_ids))))
                .order_by(Thread.id)
                .with_for_update(read=True)
            )
        ).scalars()
    )


async def lock_mentions(
    session: AsyncSession, *, organization_id: UUID, user_id: UUID, mention_ids: Sequence[UUID]
) -> None:
    """The person's own mention rows, `for update` in id order."""

    if mention_ids:
        await session.execute(
            _LOCK_MENTIONS,
            {"org_id": str(organization_id), "user_id": str(user_id), "mention_ids": _ids(sorted(set(mention_ids)))},
        )


async def lock_items(
    session: AsyncSession, *, organization_id: UUID, user_id: UUID, item_ids: Sequence[UUID]
) -> list[Row[Any]]:
    """The person's own items, `for update` in id order, as they stand once locked."""

    if not item_ids:
        return []
    return list(
        (
            await session.execute(
                _LOCK_ITEMS,
                {"org_id": str(organization_id), "user_id": str(user_id), "item_ids": _ids(sorted(set(item_ids)))},
            )
        ).all()
    )


async def set_items_read(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    item_ids: Sequence[UUID],
    read: bool,
    now: datetime,
) -> list[Row[Any]]:
    """Read (at `now`) or unread the person's items; answers `(id, thread_id)` of each that
    changed."""

    if not item_ids:
        return []
    params: dict[str, Any] = {"org_id": str(organization_id), "user_id": str(user_id), "item_ids": _ids(item_ids)}
    if read:
        params["now"] = now
    return list((await session.execute(_READ_ITEMS if read else _UNREAD_ITEMS, params)).all())


async def set_mentions_cleared(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    mention_ids: Sequence[UUID],
    cleared: bool,
    now: datetime,
) -> list[Row[Any]]:
    """Clear (at `now`) or unclear the person's own mention rows; answers `(id, thread_id)` of each
    that changed."""

    if not mention_ids:
        return []
    params: dict[str, Any] = {
        "org_id": str(organization_id),
        "user_id": str(user_id),
        "mention_ids": _ids(mention_ids),
    }
    if cleared:
        params["now"] = now
    return list((await session.execute(_CLEAR_MENTIONS if cleared else _UNCLEAR_MENTIONS, params)).all())
