from __future__ import annotations

from typing import Any

import asyncpg

from app.services.report_payload.types import DecisionSnapshot, RawEvent, ResolvedScope


async def compute_counts(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
  events: list[RawEvent],
  decisions: list[DecisionSnapshot],
) -> dict[str, Any]:
  file_count = await _count_distinct_files(conn, file_version_ids=scope.file_version_ids)
  file_version_count = len(scope.file_version_ids)

  total_events = len(events)
  primary_event_count = sum(1 for e in events if not e.metadata.get("derived"))
  derived_event_count = sum(1 for e in events if e.metadata.get("derived"))
  checkin_count = len(set(
    e.checkin_id for e in events if e.checkin_id
  ))
  review_session_count = len(set(
    e.review_session_id for e in events if e.review_session_id
  ))
  closed_review_count = sum(
    1 for e in events
    if e.source_event_type in ("review_closed", "review_finalized") and e.review_session_id
  )
  decision_count = sum(1 for e in events if e.source_event_type == "review_decision_recorded")
  dfm_pin_thread_count = sum(1 for e in events if e.source_event_type == "dfm_pin_thread_created")
  thread_message_count = sum(1 for e in events if e.source_event_type == "thread_message_created")

  unresolved_latest = sum(
    (d.unresolved_issue_snapshot or {}).get("total", 0)
    for d in decisions
    if d.unresolved_issue_snapshot is not None
  )

  return {
    "total_events": total_events,
    "primary_event_count": primary_event_count,
    "derived_event_count": derived_event_count,
    "file_count": file_count,
    "file_version_count": file_version_count,
    "checkin_count": checkin_count,
    "review_session_count": review_session_count,
    "closed_review_session_count": closed_review_count,
    "decision_count": decision_count,
    "dfm_pin_thread_count": dfm_pin_thread_count,
    "thread_message_count": thread_message_count,
    "unresolved_issue_count_latest_decisions": unresolved_latest,
  }


async def _count_distinct_files(
  conn: asyncpg.Connection,
  *,
  file_version_ids: list[Any],
) -> int:
  if not file_version_ids:
    return 0

  row = await conn.fetchval(
    """
    select count(distinct f.id)::int
    from file_versions fv
    join files f on f.id = fv.file_id
    where fv.id = any($1::uuid[])
    """,
    file_version_ids,
  )
  return row or 0
