"""The live events of drafts and up-rev asks (contract section 5; R157).

Project-scoped: everyone in the org sees every draft and every ask, live
(principle 15). An ask also changes the Queue of each person on it, which
`queue.changed.v1` tells that person alone. Each is appended in the
transaction of the change it reports, so a rolled-back change reports nothing.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


_APPEND_PROJECT_EVENT = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => :event_type,
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_subject_user_id => null,
      p_aggregate_type => :aggregate_type,
      p_aggregate_id => cast(:aggregate_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => cast(:payload as jsonb),
      p_tenant_org_id => cast(:org_id as uuid)
    )
    """
)


async def append_uprev_changed(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID,
    part_id: UUID,
    request_id: UUID,
    kind: str,
    actor_user_id: UUID | None,
    operation_id: UUID,
) -> None:
    """`uprev.changed.v1`: sent, answered, sent_back, withdrawn or released."""

    await session.execute(
        _APPEND_PROJECT_EVENT,
        {
            "dedupe_key": f"uprev:{request_id}:{kind}:{operation_id}",
            "event_type": "uprev.changed.v1",
            "project_id": str(project_id),
            "aggregate_type": "uprev_request",
            "aggregate_id": str(request_id),
            "actor_user_id": str(actor_user_id) if actor_user_id else None,
            "operation_id": str(operation_id),
            "payload": json.dumps(
                {"part_id": str(part_id), "request_id": str(request_id), "kind": kind}
            ),
            "org_id": str(org_id),
        },
    )


async def append_draft_changed(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID,
    part_id: UUID,
    draft_id: UUID,
    kind: str,
    actor_user_id: UUID | None,
    operation_id: UUID,
) -> None:
    """`draft.changed.v1`: started, renamed, files_changed, deleted, sent,
    withdrawn or released; the tree, drop-down, drafts window and side card
    refetch on it (R157)."""

    await session.execute(
        _APPEND_PROJECT_EVENT,
        {
            "dedupe_key": f"draft:{draft_id}:{kind}:{operation_id}",
            "event_type": "draft.changed.v1",
            "project_id": str(project_id),
            "aggregate_type": "draft",
            "aggregate_id": str(draft_id),
            "actor_user_id": str(actor_user_id) if actor_user_id else None,
            "operation_id": str(operation_id),
            "payload": json.dumps(
                {"part_id": str(part_id), "draft_id": str(draft_id), "kind": kind}
            ),
            "org_id": str(org_id),
        },
    )


_APPEND_SELF_EVENT = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'queue.changed.v1',
      p_scope_kind => 'self',
      p_project_id => null,
      p_organization_id => null,
      p_subject_user_id => cast(:user_id as uuid),
      p_aggregate_type => 'queue',
      p_aggregate_id => cast(:aggregate_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => cast(:payload as jsonb),
      p_tenant_org_id => cast(:org_id as uuid)
    )
    """
)


async def append_queue_changed(
    session: AsyncSession,
    *,
    org_id: UUID,
    user_ids: Iterable[UUID],
    request_id: UUID,
    kind: str,
    actor_user_id: UUID | None,
    operation_id: UUID,
) -> None:
    """`queue.changed.v1` for each person whose Queue the ask changed, and
    nobody else (contract section 5; 30-queue B4): the approvers whose row
    came or went and the sender. The rows themselves are derived by the Queue
    read; nothing is written for them.

    Self-scoped, so only that person receives it. Its aggregate is that
    person's rows of this one ask, so each person reads an unbroken sequence
    (the stream calls a skipped revision a gap). Every writer of one ask's
    Queue aggregates holds that ask's row (send, answer, send back, withdraw)
    or the node's `parts` row (a send again or a draft's delete, with the
    draft's row, clearing an earlier ask's "Sent back" row; a release moving
    another pending ask's number), and every ask path takes the node's row
    first, so two writers never race for one revision.
    """

    for user_id in sorted(set(user_ids), key=str):
        await session.execute(
            _APPEND_SELF_EVENT,
            {
                "dedupe_key": f"queue:{user_id}:{request_id}:{kind}:{operation_id}",
                "user_id": str(user_id),
                "aggregate_id": str(uuid5(NAMESPACE_URL, f"kyumi:queue:{user_id}:{request_id}")),
                "actor_user_id": str(actor_user_id) if actor_user_id else None,
                "operation_id": str(operation_id),
                "payload": json.dumps({"user_id": str(user_id)}),
                "org_id": str(org_id),
            },
        )
