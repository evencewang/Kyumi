"""The coarse `product-structure.changed.v1` event (change 3; R157; 12-structure B6).

One project-scoped event per committed logical Product Structure change, on
which every tree, rail, card and where-used read refetches. It says what kind
of change it was (placed, pinned, moved, removed; created and edited for the
node commands that change no place; files_changed for a write on an open
Revision 1's files, 10-drafts B6) and the place it touched, if one: every
reader is an org member who reads the whole structure, so naming a usage
leaks nothing. `part-tree.changed` stays in the catalog as history; nothing
emits it (the orchestrator's 00-ground-api review row).

The dedupe identity derives from the durable receipt identity — the operation
row — so a lost-response replay reproduces the same logical event instead of
appending a second one. `append_domain_event` fingerprints the payload and
raises on a dedupe-key reuse with different content; a replay rebuilds the
same payload from the same stored command, so it never trips that.
"""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


StructureChangeKind = Literal[
    "placed", "pinned", "moved", "removed", "created", "edited", "files_changed"
]

_APPEND_PRODUCT_STRUCTURE_CHANGED = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'product-structure.changed.v1',
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_subject_user_id => null,
      p_aggregate_type => 'project',
      p_aggregate_id => cast(:project_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => jsonb_build_object(
        'invalidation_scope', 'product_structure',
        'kind', cast(:kind as text),
        'usage_id', cast(:usage_id as uuid)
      ),
      p_tenant_org_id => cast(:org_id as uuid)
    )
    """
)


async def emit_product_structure_changed(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID,
    actor_user_id: UUID,
    operation_id: UUID,
    receipt_identity: str,
    kind: StructureChangeKind,
    usage_id: UUID | None = None,
) -> None:
    """Append the one structure-changed event for a committed change.

    `receipt_identity` must come from the durable receipt the caller stores —
    the Product Structure operation ID — never from live state, so a replay
    derives the identical dedupe key.
    """
    await session.execute(
        _APPEND_PRODUCT_STRUCTURE_CHANGED,
        {
            "dedupe_key": f"product-structure:v1:{receipt_identity}",
            "project_id": project_id,
            "org_id": org_id,
            "actor_user_id": actor_user_id,
            "operation_id": operation_id,
            "kind": kind,
            "usage_id": str(usage_id) if usage_id is not None else None,
        },
    )
