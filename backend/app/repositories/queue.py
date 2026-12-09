"""The Queue's rows, derived at read time for one person in one org
(30-queue B1, B2; contract section 4.5). Nothing is stored for the Queue.

Each tab is one fragment of SQL whose select list is a parameter, so the
page, the tab counts and the badge read one row set each (the fix card,
items 2 and 3): the page selects what it words, a count selects the row's
id alone.

- Waiting on me: one row per pending ask where the person is an unanswered
  approver (R56).
- I asked for: one row per approver still waiting on each pending ask the
  person sent, and one `sent_back` row per live draft whose last ask the
  person sent was sent back, until the draft is sent again, deleted or
  released (R241; `drafts.sent_back_ask`'s rule).

Mentions are not the Queue's: they live in the Inbox (activity-inbox D7). The
service answers the retired Mentions tab empty for one release.

Every row's node is live and its project not archived; an ask's draft is
live (a node removed at its last place, a draft deleted or released, gives
no row; R145); an ask that ended gives none.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.queue import QueueTab

# The node's live next number: its latest release plus one (the orchestrator's
# row on the 20-uprev G2 review), never the ask's stored target. Total: a node
# with no numbered release reads 1 rather than null.
_NEXT_NUMBER = """
    coalesce(
      (
        select max(release.revision_number)
        from public.nodes as release
        where release.org_id = part.org_id
          and release.part_id = part.id
          and release.kind = 'release'
      ),
      0
    ) + 1
"""

# A row's node is live and its project not archived (the fix card, item 3).
_LIVE_NODE = """
    join public.parts as part
      on part.org_id = {owner}.org_id and part.id = {owner}.part_id and part.deleted_at is null
    join public.projects as project
      on project.org_id = part.org_id and project.id = part.project_id
     and project.status <> 'archived'
"""

_ASK_COLUMNS = f"""
           part.project_id, project.name as project_name,
           request.part_id, part.name as node_name, part.part_number,
           {_NEXT_NUMBER} as revision_number,
           request.draft_id, request.id as request_id,
           'member'::text as person_kind, null::text as person_display,
"""


def _waiting_on_me(columns: str) -> str:
    return f"""
    select {columns}
    from public.uprev_approvers as approver
    join public.uprev_requests as request
      on request.org_id = approver.org_id and request.id = approver.request_id
    join public.drafts as draft
      on draft.org_id = request.org_id and draft.id = request.draft_id and draft.deleted_at is null
    {_LIVE_NODE.format(owner="request")}
    where approver.org_id = cast(:org_id as uuid)
      and approver.user_id = cast(:user_id as uuid)
      and approver.answer is null
      and request.state = 'pending'
    """


def _i_asked_for(waiting: str, sent_back: str) -> str:
    return f"""
    select {waiting}
    from public.uprev_requests as request
    join public.uprev_approvers as approver
      on approver.org_id = request.org_id and approver.request_id = request.id
     and approver.answer is null
    join public.drafts as draft
      on draft.org_id = request.org_id and draft.id = request.draft_id and draft.deleted_at is null
    {_LIVE_NODE.format(owner="request")}
    where request.org_id = cast(:org_id as uuid)
      and request.sent_by = cast(:user_id as uuid)
      and request.state = 'pending'
    union all
    select {sent_back}
    from public.uprev_requests as request
    join public.drafts as draft
      on draft.org_id = request.org_id and draft.id = request.draft_id and draft.deleted_at is null
    {_LIVE_NODE.format(owner="request")}
    where request.org_id = cast(:org_id as uuid)
      and request.sent_by = cast(:user_id as uuid)
      and request.state = 'sent_back'
      and not exists (
        select 1
        from public.uprev_requests as later
        where later.org_id = request.org_id
          and later.draft_id = request.draft_id
          and (later.sent_at, later.id) > (request.sent_at, request.id)
      )
    """


# Every page fragment answers: kind, project_id, project_name, part_id,
# node_name, part_number, revision_number, draft_id, request_id, person_kind,
# person_display, person_id, at, and the keyset (at, k1, k2).
TAB_SQL: dict[QueueTab, str] = {
    "waiting_on_me": _waiting_on_me(
        f"""'approval_pending'::text as kind, {_ASK_COLUMNS}
           request.sent_by as person_id,
           request.sent_at as at, request.id as k1, request.id as k2"""
    ),
    "i_asked_for": _i_asked_for(
        f"""'approver_waiting'::text as kind, {_ASK_COLUMNS}
           approver.user_id as person_id,
           request.sent_at as at, request.id as k1, approver.user_id as k2""",
        f"""'sent_back'::text as kind, {_ASK_COLUMNS}
           coalesce(
             (
               select answer.user_id
               from public.uprev_approvers as answer
               where answer.org_id = request.org_id
                 and answer.request_id = request.id
                 and answer.answer = 'sent_back'
               order by answer.answered_at desc, answer.user_id
               limit 1
             ),
             request.closed_by
           ) as person_id,
           request.closed_at as at, request.id as k1, request.id as k2""",
    ),
}

# The same row sets, counted by their ids alone (the fix card, item 2).
_COUNT_SQL: dict[QueueTab, str] = {
    "waiting_on_me": _waiting_on_me("request.id"),
    "i_asked_for": _i_asked_for("request.id", "request.id"),
}

# One statement for the two tab counts, read with the tabs.
_COUNTS = text(
    f"""
    select
      (select count(*) from ({_COUNT_SQL["waiting_on_me"]}) as waiting) as waiting_on_me,
      (select count(*) from ({_COUNT_SQL["i_asked_for"]}) as asked) as i_asked_for
    """
)
# The badge's read: waiting on me, nothing else (R97).
_BADGE = text(
    f"""
    select count(*) as count from ({_COUNT_SQL["waiting_on_me"]}) as waiting
    """
)


@dataclass(frozen=True, slots=True)
class QueueKey:
    """A row's place in its tab: newest first, then the keyset's two ids."""

    at: datetime
    k1: UUID
    k2: UUID


class QueueCursorError(ValueError):
    """A cursor refused, with why: `cursor_wrong_tab` for one of the caller's
    own cursors sent for another tab, `cursor_unreadable` for anything the
    server did not write for this caller."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _unb64(token: str) -> bytes:
    return base64.urlsafe_b64decode((token + "=" * (-len(token) % 4)).encode("ascii"))


class QueueCursorCodec:
    """The Queue's paging position, signed with the deployment's root secret
    (as the event cursors are) and bound to its tab, its caller and its org,
    so a cursor the server did not write for this read is refused (the fix
    card, item 6)."""

    def __init__(self, secret: str) -> None:
        self._key = hmac.new(secret.encode("utf-8"), b"kyumi:queue-cursor:v1", hashlib.sha256).digest()

    def encode(self, *, tab: QueueTab, user_id: UUID, org_id: UUID, key: QueueKey) -> str:
        payload = f"{tab}|{user_id}|{org_id}|{key.at.isoformat()}|{key.k1}|{key.k2}".encode("utf-8")
        signature = hmac.new(self._key, payload, hashlib.sha256).digest()
        return f"{_b64(payload)}.{_b64(signature)}"

    def decode(self, token: str, *, tab: QueueTab, user_id: UUID, org_id: UUID) -> QueueKey:
        try:
            encoded, signed = token.split(".", 1)
            payload = _unb64(encoded)
            if not hmac.compare_digest(_unb64(signed), hmac.new(self._key, payload, hashlib.sha256).digest()):
                raise ValueError("signature")
            named, user_text, org_text, at_text, k1_text, k2_text = payload.decode("utf-8").split("|")
            if (UUID(user_text), UUID(org_text)) != (user_id, org_id):
                raise ValueError("another caller's cursor")
            at = datetime.fromisoformat(at_text)
            if at.tzinfo is None:
                raise ValueError("naive time")
            key = QueueKey(at, UUID(k1_text), UUID(k2_text))
        except (ValueError, UnicodeDecodeError, binascii.Error):
            raise QueueCursorError("cursor_unreadable") from None
        if named != tab:
            raise QueueCursorError("cursor_wrong_tab")
        return key


async def queue_counts(
    session: AsyncSession, *, organization_id: UUID, user_id: UUID
) -> dict[str, int]:
    row = (
        await session.execute(
            _COUNTS, {"org_id": str(organization_id), "user_id": str(user_id)}
        )
    ).one()
    return {
        "waiting_on_me": int(row.waiting_on_me),
        "i_asked_for": int(row.i_asked_for),
    }


async def queue_badge(session: AsyncSession, *, organization_id: UUID, user_id: UUID) -> int:
    """Waiting on me, the sidebar badge (R97)."""

    return int(
        (
            await session.execute(
                _BADGE, {"org_id": str(organization_id), "user_id": str(user_id)}
            )
        ).scalar_one()
    )


async def queue_page(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    tab: QueueTab,
    after: QueueKey | None,
    limit: int,
) -> tuple[list[dict[str, Any]], QueueKey | None]:
    """One tab's rows after `after`, newest first (R19), and the key of the
    last row when more follow."""

    keyset = (
        "where (queue_row.at, queue_row.k1, queue_row.k2)"
        " < (cast(:after_at as timestamptz), cast(:after_k1 as uuid), cast(:after_k2 as uuid))"
        if after is not None
        else ""
    )
    statement = text(
        f"""
        select queue_row.*
        from ({TAB_SQL[tab]}) as queue_row
        {keyset}
        order by queue_row.at desc, queue_row.k1 desc, queue_row.k2 desc
        limit :limit
        """
    )
    params: dict[str, Any] = {
        "org_id": str(organization_id),
        "user_id": str(user_id),
        "limit": limit + 1,
    }
    if after is not None:
        params.update(after_at=after.at, after_k1=str(after.k1), after_k2=str(after.k2))
    rows = [dict(row) for row in (await session.execute(statement, params)).mappings()]
    more = len(rows) > limit
    rows = rows[:limit]
    last = rows[-1] if more and rows else None
    names = await _names(
        session,
        organization_id=organization_id,
        user_ids={row["person_id"] for row in rows if row["person_id"]},
    )
    return (
        [_row(row, names) for row in rows],
        QueueKey(last["at"], last["k1"], last["k2"]) if last is not None else None,
    )


def _row(row: Mapping[str, Any], names: Mapping[UUID, str]) -> dict[str, Any]:
    kind = row["kind"]
    ids = {
        "approval_pending": f"approval:{row['request_id']}",
        "approver_waiting": f"waiting:{row['request_id']}:{row['person_id']}",
        "sent_back": f"sent_back:{row['request_id']}",
    }
    person_id = row["person_id"]
    return {
        "id": ids[kind],
        "kind": kind,
        "project_id": row["project_id"],
        "project_name": row["project_name"],
        "part_id": row["part_id"],
        "node_name": row["node_name"],
        "part_number": row["part_number"],
        "revision_number": row["revision_number"],
        "draft_id": row["draft_id"],
        "request_id": row["request_id"],
        # The retired mention row's fields, null for one release (schemas/queue.py).
        "thread_id": None,
        "thread_title": None,
        "mention_id": None,
        "person": {
            "kind": row["person_kind"],
            "user_id": person_id,
            "name": names.get(person_id) if person_id is not None else row["person_display"],
        },
        "at": row["at"],
    }


_NAMES = text(
    """
    select profile.id, profile.full_name
    from public.profiles as profile
    where profile.id = any(cast(:user_ids as uuid[]))
      and (
        exists (
          select 1 from public.org_members as member
          where member.org_id = cast(:org_id as uuid) and member.user_id = profile.id
        )
        -- Someone removed from the org keeps their name on the rows they
        -- left behind, as an approver of this org's asks (the removal's Sent
        -- back row, R266).
        or exists (
          select 1 from public.uprev_approvers as approver
          where approver.org_id = cast(:org_id as uuid) and approver.user_id = profile.id
        )
      )
    """
)


async def _names(
    session: AsyncSession, *, organization_id: UUID, user_ids: set[UUID]
) -> dict[UUID, str]:
    """Each person's profile name, for people of this org: its members, or
    people its asks name (the fix card, item 8); a blank one is no name, so it
    reads null."""

    if not user_ids:
        return {}
    return {
        user_id: name.strip()
        for user_id, name in (
            await session.execute(
                _NAMES,
                {
                    "org_id": str(organization_id),
                    "user_ids": [str(value) for value in sorted(user_ids, key=str)],
                },
            )
        ).all()
        if name and name.strip()
    }
