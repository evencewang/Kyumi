"""`cad_viewer_settings.changed.v1` (cad-lab-port-v2 card 3.10, CC23, R4-5A): a self-scoped
event to the person whose CAD viewer settings changed, so their other tabs update live over the
organization stream. Two scopes: `person` (the settings row) and `file` (a file version's `cad`
key). Appended in the writer's transaction, one aggregate per person and scope."""

from __future__ import annotations

import json
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

EVENT_TYPE = "cad_viewer_settings.changed.v1"

_APPEND = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'cad_viewer_settings.changed.v1',
      p_scope_kind => 'self',
      p_project_id => null,
      p_organization_id => null,
      p_subject_user_id => cast(:user_id as uuid),
      p_aggregate_type => 'cad_viewer_settings',
      p_aggregate_id => cast(:aggregate_id as uuid),
      p_actor_user_id => cast(:user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => cast(:payload as jsonb),
      p_tenant_org_id => cast(:org_id as uuid)
    )
    """
)


async def append_cad_viewer_settings_changed(
    session: AsyncSession,
    *,
    org_id: UUID,
    user_id: UUID,
    scope: str,
    file_version_id: UUID | None,
    operation_id: UUID,
) -> None:
    subject = f"kyumi:cad-viewer-settings:{user_id}:{scope}:{file_version_id or 'person'}"
    await session.execute(
        _APPEND,
        {
            "dedupe_key": f"cad-viewer-settings:{user_id}:{scope}:{file_version_id or 'person'}:{operation_id}",
            "user_id": str(user_id),
            "aggregate_id": str(uuid5(NAMESPACE_URL, subject)),
            "operation_id": str(operation_id),
            "payload": json.dumps({"user_id": str(user_id), "scope": scope,
                                   "file_version_id": str(file_version_id) if file_version_id else None}),
            "org_id": str(org_id),
        },
    )
