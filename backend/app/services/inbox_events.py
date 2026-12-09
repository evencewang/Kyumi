"""`inbox.changed.v1` (OpenSpec change activity-inbox, design D5): a self-scoped event that tells
one person their Inbox changed, so the app refetches it and its unread count. The payload is
`{user_id}` alone; the Inbox read answers the rest.

Each person has two kinds of aggregate, so each reads an unbroken sequence (the stream calls a
skipped revision a gap):
- per Issue, `kyumi:inbox:{user}:issue:{thread}`: items written on one Issue, and reads or unreads
  of that Issue's items. Two writers never race for one revision: the outbox's
  `domain_event_outbox_serialize_revision` trigger counts each aggregate's revisions under a lock
  of its own. (The `inbox:{user}:{thread}` advisory lock a read takes orders one person's
  read-state changes on the Issue; see `collaboration_catalog._inbox_lock`.)
- per person and organization, `kyumi:inbox:{org}:{user}`: mark-all-read, serialized by the
  `inbox-read-all:{org}:{user}` advisory lock. Revisions are counted per aggregate across every
  organization, so the organization is part of it.

The dedupe key names the person, the aggregate, the kind and the actor's operation
(`actor_operation`), so one command gives a person one event per Issue however often it writes
their item: writes use the kind `items`, and upgrading an item's kind adds no second event. The
envelope carries the operation as sent. Appended in the transaction of the change it reports, so a
rolled-back change reports nothing.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from typing import Literal, get_args
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

EVENT_TYPE = "inbox.changed.v1"

# The namespace of `actor_operation`'s keys.
_ACTOR_OPERATION = uuid5(NAMESPACE_URL, "kyumi:inbox:actor-operation")

InboxChange = Literal["items", "read", "unread", "read_all"]
_CHANGES = frozenset(get_args(InboxChange))

_APPEND_INBOX_EVENT = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'inbox.changed.v1',
      p_scope_kind => 'self',
      p_project_id => null,
      p_organization_id => null,
      p_subject_user_id => cast(:user_id as uuid),
      p_aggregate_type => 'inbox',
      p_aggregate_id => cast(:aggregate_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => cast(:payload as jsonb),
      p_tenant_org_id => cast(:org_id as uuid)
    )
    """
)


def actor_operation(actor_user_id: UUID | None, operation_id: UUID) -> UUID:
    """One actor's command as the Inbox keys it: the `operation_id` its items are stored under
    (`inbox_items_operation_key` is per organization, person and operation) and the operation in
    its events' dedupe keys. An operation id is no secret (every project member reads it on
    `issue.changed.v1`) and the collaboration receipts key it per actor, so another member may send
    a colleague's. Keyed by the operation alone, their change would rewrite the colleague's item for
    each person both concern (its kind, its mention, never its actor or read state) and tell
    nobody; keyed per actor, two actors' commands never share an item or an event, and one command
    still gives a person one of each. A share-link guest (no user id) keys as `guest`."""

    return uuid5(_ACTOR_OPERATION, f"{'guest' if actor_user_id is None else actor_user_id}:{operation_id}")


async def append_inbox_changed(
    session: AsyncSession,
    *,
    org_id: UUID,
    user_ids: Iterable[UUID],
    thread_id: UUID | None,
    kind: InboxChange,
    actor_user_id: UUID | None,
    operation_id: UUID,
) -> None:
    """`inbox.changed.v1` for each of these people, on their aggregate for this Issue
    (`items`, `read`, `unread`) or, for `read_all` with no Issue, on their own one."""

    if kind not in _CHANGES:
        raise ValueError(f"Unknown Inbox change: {kind}")
    if (kind == "read_all") != (thread_id is None):
        raise ValueError("Only read_all is per person; every other Inbox change names its Issue.")
    keyed = actor_operation(actor_user_id, operation_id)
    for user_id in sorted(set(user_ids), key=str):
        if thread_id is None:
            subject = f"kyumi:inbox:{org_id}:{user_id}"
            dedupe_key = f"inbox:{org_id}:{user_id}:{kind}:{keyed}"
        else:
            subject = f"kyumi:inbox:{user_id}:issue:{thread_id}"
            dedupe_key = f"inbox:{user_id}:issue:{thread_id}:{kind}:{keyed}"
        await session.execute(
            _APPEND_INBOX_EVENT,
            {
                "dedupe_key": dedupe_key,
                "user_id": str(user_id),
                "aggregate_id": str(uuid5(NAMESPACE_URL, subject)),
                "actor_user_id": str(actor_user_id) if actor_user_id else None,
                "operation_id": str(operation_id),
                "payload": json.dumps({"user_id": str(user_id)}),
                "org_id": str(org_id),
            },
        )
