from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import asyncpg

from app.services.report_payload.types import DecisionSnapshot, ResolvedScope


async def fetch_decisions(
  conn: asyncpg.Connection,
  scope: ResolvedScope,
) -> list[DecisionSnapshot]:
  rows = await conn.fetch(
    """
    select
      rd.id, rd.review_session_id, rd.outcome, rd.decision_note,
      rd.decided_by, rd.decided_at, rd.unresolved_issue_snapshot,
      rd.unresolved_issue_acknowledged, rd.checkin_id
    from review_decisions rd
    where rd.review_session_id = any($1::uuid[])
    order by rd.decided_at, rd.id
    """,
    scope.review_session_ids,
  )

  decisions: list[DecisionSnapshot] = []
  for r in rows:
    actor_ctx_raw = await conn.fetchval(
      "select snapshot_project_actor_context($1, $2)",
      scope.project_id,
      r["decided_by"],
    )
    actor_ctx = _parse_json(actor_ctx_raw)

    snapshot = await _resolve_unresolved_snapshot(
      conn,
      scope=scope,
      review_session_id=r["review_session_id"],
      stored_snapshot=_parse_json(r["unresolved_issue_snapshot"]),
    )

    decisions.append(DecisionSnapshot(
      id=r["id"],
      review_session_id=r["review_session_id"],
      outcome=r["outcome"],
      decision_note=r["decision_note"],
      decided_by=r["decided_by"],
      decided_at=r["decided_at"],
      actor_context=actor_ctx,
      unresolved_issue_snapshot=snapshot,
      unresolved_issue_acknowledged=r["unresolved_issue_acknowledged"],
      checkin_id=r["checkin_id"],
    ))

  return decisions


async def _resolve_unresolved_snapshot(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
  review_session_id: UUID,
  stored_snapshot: dict[str, Any] | None,
) -> dict[str, Any] | None:
  if scope.has_file_version_bound:
    return await _compute_file_version_snapshot(
      conn,
      review_session_id=review_session_id,
      file_version_id=scope.file_version_id,
    )

  if scope.has_file_only_bound:
    return None

  return stored_snapshot


async def _compute_file_version_snapshot(
  conn: asyncpg.Connection,
  *,
  review_session_id: UUID,
  file_version_id: UUID | None,
) -> dict[str, Any]:
  rows = await conn.fetch(
    """
    select
      t.status,
      dtd.category,
      dtd.priority
    from threads t
    join dfm_thread_details dtd on dtd.thread_id = t.id
    where t.review_session_id = $1
      and ($2::uuid is null or t.file_version_id = $2)
    """,
    review_session_id,
    file_version_id,
  )

  total = 0
  by_category: dict[str, int] = {}
  by_priority: dict[str, int] = {}

  for r in rows:
    if r["status"] in ("open", "in_progress"):
      total += 1
      cat = r["category"] or "uncategorized"
      by_category[cat] = by_category.get(cat, 0) + 1
      priority = r["priority"] or "unspecified"
      by_priority[priority] = by_priority.get(priority, 0) + 1

  return {
    "total": total,
    "by_category": by_category,
    "by_priority": by_priority,
  }


def _parse_json(val: Any) -> dict[str, Any] | None:
  if val is None:
    return None
  if isinstance(val, dict):
    return val
  if isinstance(val, str):
    return json.loads(val)
  return dict(val)
