"""Bound SQL for the shared Up and Front of one file revision (OpenSpec change view-cube-axes,
design 1): `public.file_version_orientations`, one row per (organisation, file version) only when
the revision is turned away from the default. No ORM model; the caller owns the transaction, the
permission check and the tenant context."""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_READ = text("""
    select o.up, o.front, o.set_by, p.full_name, o.set_at
    from public.file_version_orientations as o
    left join public.profiles as p on p.id = o.set_by
    where o.org_id = :org_id and o.file_version_id = :file_version_id
""")
_LOCK = text("""
    select up, front
    from public.file_version_orientations
    where org_id = :org_id and file_version_id = :file_version_id
    for update
""")
_SAVE = text("""
    insert into public.file_version_orientations (org_id, file_version_id, up, front, set_by, set_at)
    values (:org_id, :file_version_id, :up, :front, :set_by, now())
    on conflict (org_id, file_version_id)
    do update set up = excluded.up,
                  front = excluded.front,
                  set_by = excluded.set_by,
                  set_at = excluded.set_at
""")
_DELETE = text("""
    delete from public.file_version_orientations
    where org_id = :org_id and file_version_id = :file_version_id
""")
_PROFILE_NAME = text("""
    select full_name from public.profiles where id = :user_id
""")
_APPEND_EVENT = text("""
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'cad_orientation.changed.v1',
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_subject_user_id => null,
      p_aggregate_type => 'file_version_orientation',
      p_aggregate_id => cast(:file_version_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => cast(:payload as jsonb),
      p_tenant_org_id => cast(:org_id as uuid)
    )
""")


@dataclass(frozen=True)
class StoredOrientation:
    up: str
    front: str
    set_by: UUID | None
    set_by_name: str | None
    set_at: datetime


def _key(organization_id: UUID, file_version_id: UUID) -> dict[str, str]:
    return {"org_id": str(organization_id), "file_version_id": str(file_version_id)}


class CadOrientationRepository:
    @staticmethod
    async def read(session: AsyncSession, organization_id: UUID, file_version_id: UUID) -> StoredOrientation | None:
        row = (await session.execute(_READ, _key(organization_id, file_version_id))).one_or_none()
        if row is None:
            return None
        set_at = row[4] if isinstance(row[4], datetime) else datetime.fromisoformat(str(row[4]))
        return StoredOrientation(up=str(row[0]), front=str(row[1]), set_by=UUID(str(row[2])) if row[2] else None,
                                 set_by_name=row[3], set_at=set_at)

    @staticmethod
    async def lock(session: AsyncSession, organization_id: UUID, file_version_id: UUID) -> tuple[str, str] | None:
        row = (await session.execute(_LOCK, _key(organization_id, file_version_id))).one_or_none()
        return None if row is None else (str(row[0]), str(row[1]))

    @staticmethod
    async def save(session: AsyncSession, organization_id: UUID, file_version_id: UUID, *, up: str, front: str,
                   set_by: UUID) -> None:
        await session.execute(_SAVE, {**_key(organization_id, file_version_id), "up": up, "front": front,
                                      "set_by": str(set_by)})

    @staticmethod
    async def delete(session: AsyncSession, organization_id: UUID, file_version_id: UUID) -> None:
        await session.execute(_DELETE, _key(organization_id, file_version_id))

    @staticmethod
    async def profile_name(session: AsyncSession, user_id: UUID) -> str | None:
        return (await session.execute(_PROFILE_NAME, {"user_id": str(user_id)})).scalar_one_or_none()

    @staticmethod
    async def append_changed(session: AsyncSession, *, organization_id: UUID, project_id: UUID,
                             file_version_id: UUID, up: str, front: str, actor_user_id: UUID, actor_name: str,
                             operation_id: UUID) -> None:
        await session.execute(_APPEND_EVENT, {
            "dedupe_key": f"cad-orientation:{file_version_id}:{operation_id}",
            "project_id": str(project_id), "file_version_id": str(file_version_id),
            "actor_user_id": str(actor_user_id), "operation_id": str(operation_id), "org_id": str(organization_id),
            "payload": json.dumps({"file_version_id": str(file_version_id), "up": up, "front": front,
                                   "actor_user_id": str(actor_user_id), "actor_name": actor_name}),
        })
