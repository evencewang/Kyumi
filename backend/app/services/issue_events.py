"""The live event of an Issue (contract section 5; R157).

Project-scoped: everyone in the org sees every Issue live (principle 15).
Appended in the transaction of the change it reports. The up-rev's send back
raises its Blocker through it (20-uprev B3); the Issue routes (21-issues-tasks
B10) report the rest of the catalog's kinds.
"""

from __future__ import annotations

import json
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


_APPEND_ISSUE_EVENT = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'issue.changed.v1',
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_subject_user_id => null,
      p_aggregate_type => 'issue',
      p_aggregate_id => cast(:thread_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => cast(:payload as jsonb),
      p_tenant_org_id => cast(:org_id as uuid)
    )
    """
)


async def append_issue_changed(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID,
    part_id: UUID | None,
    release_node_id: UUID | None,
    thread_id: UUID,
    kind: str,
    actor_user_id: UUID | None,
    operation_id: UUID,
) -> None:
    """`issue.changed.v1`: raised, commented, closed, carried and the rest of
    the catalog's kinds, on the revision the Issue belongs to; null keys for
    a legacy thread on no revision."""

    await session.execute(
        _APPEND_ISSUE_EVENT,
        {
            "dedupe_key": f"issue:{thread_id}:{kind}:{operation_id}",
            "project_id": str(project_id),
            "thread_id": str(thread_id),
            "actor_user_id": str(actor_user_id) if actor_user_id else None,
            "operation_id": str(operation_id),
            "payload": json.dumps(
                {
                    "part_id": str(part_id) if part_id else None,
                    "release_node_id": str(release_node_id) if release_node_id else None,
                    "thread_id": str(thread_id),
                    "kind": kind,
                }
            ),
            "org_id": str(org_id),
        },
    )
