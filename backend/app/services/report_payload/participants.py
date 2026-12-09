from __future__ import annotations

import json
from typing import Any

import asyncpg

from app.services.report_payload.types import ResolvedScope


def session_display_label(
  *,
  title: str | None,
  change_label: str | None,
  note: str | None,
  requested_at: Any,
) -> str:
  authored_title = (title or "").strip()
  if authored_title:
    return authored_title
  evidenced_change = (change_label or "").strip()
  if evidenced_change:
    return f"Review · {evidenced_change}"
  evidenced_note = (note or "").strip().splitlines()
  if evidenced_note:
    return f"Review · {evidenced_note[0][:160]}"
  timestamp = (
    requested_at.isoformat()
    if hasattr(requested_at, "isoformat")
    else str(requested_at or "")
  )
  return f"Review from {timestamp[:10]}"


async def fetch_participants(
  conn: asyncpg.Connection,
  scope: ResolvedScope,
) -> dict[str, Any]:
  requester = await _fetch_requester(conn, scope=scope)
  assignees = await _fetch_assignees(conn, scope=scope)
  session_labels = await _fetch_session_labels(conn, scope=scope)

  return {
    "requester": requester,
    "assignees": assignees,
    "session_labels": session_labels,
  }


async def _fetch_requester(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
) -> dict[str, Any] | None:
  if not scope.review_session_ids:
    return None

  row = await conn.fetchrow(
    """
    select p.id as user_id, p.email, p.full_name, rv.project_id
    from review_sessions rv
    join profiles p on p.id = rv.created_by
    where rv.id = any($1::uuid[])
    order by rv.created_at
    limit 1
    """,
    scope.review_session_ids,
  )
  if not row:
    return None

  actor_ctx = await _actor_context(conn, project_id=scope.project_id, user_id=row["user_id"])

  return {
    "user_id": str(row["user_id"]),
    "email": row["email"],
    "full_name": row["full_name"],
    "actor_context": actor_ctx,
  }


async def _fetch_assignees(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
) -> list[dict[str, Any]]:
  rows = await conn.fetch(
    """
    select
      rsa.user_id, p.email, p.full_name,
      rsa.responsibility, rsa.assigned_at, rsa.assigned_by,
      rsa.completed_at, rsa.session_id
    from review_session_assignees rsa
    left join profiles p on p.id = rsa.user_id
    where rsa.session_id = any($1::uuid[])
    order by rsa.session_id, rsa.responsibility, rsa.assigned_at, p.full_name, p.email, rsa.user_id
    """,
    scope.review_session_ids,
  )

  result = []
  for r in rows:
    actor_ctx = await _actor_context(conn, project_id=scope.project_id, user_id=r["user_id"])
    result.append({
      "user_id": str(r["user_id"]),
      "email": r["email"],
      "full_name": r["full_name"],
      "responsibility": r["responsibility"],
      "assigned_at": _iso(r["assigned_at"]),
      "assigned_by": str(r["assigned_by"]) if r["assigned_by"] else None,
      "completed_at": _iso(r["completed_at"]),
      "session_id": str(r["session_id"]),
      "actor_context": actor_ctx,
    })

  return result


async def _fetch_session_labels(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
) -> dict[str, str]:
  if not scope.review_session_ids:
    return {}
  rows = await conn.fetch(
    """
    select rv.id, rv.title, rv.requested_at, n.label as change_label, c.note
    from review_sessions rv
    left join checkins c on c.id = rv.checkin_id
    left join nodes n on n.id = c.node_id
    where rv.id = any($1::uuid[])
    order by rv.created_at
    """,
    scope.review_session_ids,
  )
  result: dict[str, str] = {}
  for r in rows:
    sid = str(r["id"])
    result[sid] = session_display_label(
      title=r["title"],
      change_label=r["change_label"],
      note=r["note"],
      requested_at=r["requested_at"],
    )
  return result


async def _actor_context(
  conn: asyncpg.Connection,
  *,
  project_id: Any,
  user_id: Any,
) -> dict[str, Any] | None:
  if not user_id:
    return None
  raw = await conn.fetchval(
    "select snapshot_project_actor_context($1, $2)",
    project_id,
    user_id,
  )
  if raw is None:
    return None
  if isinstance(raw, dict):
    return raw
  return json.loads(raw)


def _iso(val: Any) -> str | None:
  if val is None:
    return None
  return val.isoformat() if hasattr(val, "isoformat") else str(val)
