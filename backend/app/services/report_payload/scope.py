from __future__ import annotations

from uuid import UUID

import asyncpg

from app.services.report_payload.types import ResolvedScope


async def resolve_scope(
  conn: asyncpg.Connection,
  *,
  project_id: UUID,
  file_id: UUID | None = None,
  file_version_id: UUID | None = None,
  checkin_id: UUID | None = None,
  review_session_id: UUID | None = None,
) -> ResolvedScope:
  scope = ResolvedScope(
    project_id=project_id,
    file_id=file_id,
    file_version_id=file_version_id,
    checkin_id=checkin_id,
    review_session_id=review_session_id,
  )

  scope.file_version_ids = await _resolve_file_version_ids(
    conn,
    project_id=project_id,
    file_id=file_id,
    file_version_id=file_version_id,
    checkin_id=checkin_id,
    review_session_id=review_session_id,
  )

  scope.checkin_ids = await _resolve_checkin_ids(
    conn,
    project_id=project_id,
    file_version_ids=scope.file_version_ids,
    file_id=file_id,
    file_version_id=file_version_id,
    checkin_id=checkin_id,
    review_session_id=review_session_id,
  )

  has_narrowing_bound = any([file_id, file_version_id, checkin_id])
  scope.review_session_ids = await _resolve_review_session_ids(
    conn,
    project_id=project_id,
    checkin_ids=scope.checkin_ids,
    has_narrowing_bound=has_narrowing_bound,
    review_session_id=review_session_id,
  )

  return scope


async def _resolve_file_version_ids(
  conn: asyncpg.Connection,
  *,
  project_id: UUID,
  file_id: UUID | None,
  file_version_id: UUID | None,
  checkin_id: UUID | None,
  review_session_id: UUID | None,
) -> list[UUID]:
  rows = await conn.fetch(
    """
    select fv.id
    from file_versions fv
    join files f on f.id = fv.file_id
    where f.project_id = $1
      and ($2::uuid is null or f.id = $2)
      and ($3::uuid is null or fv.id = $3)
      and (
        $4::uuid is null
        or exists (
          select 1 from checkin_files cf
          where cf.checkin_id = $4 and cf.file_version_id = fv.id
        )
      )
      and (
        $5::uuid is null
        or exists (
          select 1 from review_sessions rs2
          join checkin_files cf2 on cf2.checkin_id = rs2.checkin_id
          where rs2.id = $5
            and cf2.file_version_id = fv.id
        )
      )
    order by f.name, fv.version_number, fv.created_at, fv.id
    """,
    project_id,
    file_id,
    file_version_id,
    checkin_id,
    review_session_id,
  )
  return [r["id"] for r in rows]


async def _resolve_checkin_ids(
  conn: asyncpg.Connection,
  *,
  project_id: UUID,
  file_version_ids: list[UUID],
  file_id: UUID | None,
  file_version_id: UUID | None,
  checkin_id: UUID | None,
  review_session_id: UUID | None,
) -> list[UUID]:
  has_file_bound = file_id is not None or file_version_id is not None
  if has_file_bound and not file_version_ids:
    return []

  rows = await conn.fetch(
    """
    select distinct c.id
    from checkins c
    join nodes n on n.id = c.node_id
    join parts p on p.id = n.part_id
    where p.project_id = $1
      and ($2::uuid is null or c.id = $2)
      and (
        $3::uuid is null
        or exists (
          select 1 from review_sessions rv
          where rv.id = $3 and rv.checkin_id = c.id
        )
      )
      and (
        cardinality($4::uuid[]) = 0
        or exists (
          select 1 from checkin_files cf
          where cf.checkin_id = c.id and cf.file_version_id = any($4)
        )
      )
    order by c.id
    """,
    project_id,
    checkin_id,
    review_session_id,
    file_version_ids,
  )
  return [r["id"] for r in rows]


async def _resolve_review_session_ids(
  conn: asyncpg.Connection,
  *,
  project_id: UUID,
  checkin_ids: list[UUID],
  has_narrowing_bound: bool,
  review_session_id: UUID | None,
) -> list[UUID]:
  if has_narrowing_bound and not checkin_ids:
    return []

  rows = await conn.fetch(
    """
    select distinct rv.id
    from review_sessions rv
    where rv.project_id = $1
      and ($2::uuid is null or rv.id = $2)
      and (
        cardinality($3::uuid[]) = 0
        or rv.checkin_id = any($3)
      )
    order by rv.id
    """,
    project_id,
    review_session_id,
    checkin_ids,
  )
  return [r["id"] for r in rows]
