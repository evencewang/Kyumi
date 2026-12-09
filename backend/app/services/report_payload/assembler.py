from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Mapping
from uuid import UUID

import asyncpg
from sqlalchemy import text

from app.core.runtime_database import RuntimeDatabase
from app.services.report_payload.counts import compute_counts
from app.services.report_payload.decisions import fetch_decisions
from app.services.report_payload.events import fetch_all_events
from app.services.report_payload.participants import fetch_participants
from app.services.report_payload.scope import resolve_scope
from app.services.report_payload.types import DecisionSnapshot, RawEvent, ResolvedScope


_SET_WORKER_CONTEXT = text(
  """
  select
    set_config('app.worker_kind', 'report_worker', true),
    set_config('app.worker_operation', 'snapshot', true),
    set_config('app.worker_org_id', :organization_id, true),
    set_config('app.worker_job_id', :report_run_id, true),
    set_config('app.worker_project_id', :project_id, true),
    set_config('app.worker_file_version_id', '', true),
    set_config('app.worker_lease_token', :lease_token, true),
    set_config('app.principal_kind', 'report_worker', true),
    set_config('app.report_operation', 'snapshot', true),
    set_config('app.worker_id', :worker_id, true),
    set_config('app.report_run_id', :report_run_id, true),
    set_config('app.report_project_id', :project_id, true),
    set_config('app.lease_token', :lease_token, true)
  """
)
_SNAPSHOT_METADATA = text(
  "select transaction_timestamp() as snapshot_at, pg_current_snapshot()::text as snapshot_id"
)


@dataclass(frozen=True)
class MaterializedProjectTimeline:
  scope: ResolvedScope
  project: dict[str, Any]
  events: list[RawEvent]
  decisions: list[DecisionSnapshot]
  participants: list[dict[str, Any]]
  package_files: list[dict[str, Any]]
  checkins: list[dict[str, Any]]
  reviews: list[dict[str, Any]]
  counts: dict[str, Any]
  milestone_plan: dict[str, Any]
  review_session: dict[str, Any] | None
  checkin: dict[str, Any] | None


async def build_project_timeline_payload(
  database: RuntimeDatabase,
  *,
  organization_id: UUID | None = None,
  project_id: UUID,
  report_run_id: UUID | None = None,
  worker_id: str | None = None,
  lease_token: UUID | None = None,
  input_manifest: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
  if (
    organization_id is None
    or report_run_id is None
    or worker_id is None
    or lease_token is None
    or input_manifest is None
  ):
    raise ValueError("Durable report snapshot requires one leased report run.")
  authorization = input_manifest.get("authorization")
  if not isinstance(authorization, Mapping):
    raise ValueError("Durable report input manifest is missing authorization scope.")
  if (
    authorization.get("organization_id") != str(organization_id)
    or authorization.get("project_id") != str(project_id)
  ):
    raise ValueError("Durable report input manifest does not match its lease scope.")
  async with database.session() as session:
    async with session.begin():
      # This must be the first statement in the transaction. The connection is
      # returned to READ COMMITTED when it goes back to the shared pool.
      await session.execute(text("set transaction isolation level repeatable read read only"))
      await session.execute(
        _SET_WORKER_CONTEXT,
        {
          "organization_id": str(organization_id),
          "worker_id": worker_id,
          "report_run_id": str(report_run_id),
          "project_id": str(project_id),
          "lease_token": str(lease_token),
        },
      )
      metadata = (await session.execute(_SNAPSHOT_METADATA)).mappings().one()
      connection = await session.connection()
      raw_connection = await connection.get_raw_connection()
      materialized = await _materialize_project_timeline(
        raw_connection.driver_connection,
        project_id=project_id,
      )

  # Canonical assembly, serialization, size checking, and hashing happen only
  # after the repeatable-read transaction has released its snapshot.
  return _assemble_project_timeline(
    materialized,
    snapshot_at=metadata["snapshot_at"],
  )


async def _materialize_project_timeline(
  conn: asyncpg.Connection,
  *,
  project_id: UUID,
) -> MaterializedProjectTimeline:
  scope = await resolve_scope(conn, project_id=project_id)
  project = await _fetch_project(conn, project_id=scope.project_id)
  events = await fetch_all_events(conn, scope)
  decisions = await fetch_decisions(conn, scope)
  participants = await fetch_participants(conn, scope)
  package_files = await _fetch_package_files(conn, scope=scope)
  checkins = await _fetch_checkins(conn, scope=scope)
  reviews = await _fetch_reviews(conn, scope=scope)
  counts = await compute_counts(conn, scope=scope, events=events, decisions=decisions)
  milestone_plan = await _fetch_milestone_plan(conn, project_id=scope.project_id)

  review_session_obj = None
  if scope.review_session_id:
    review_session_obj = await _fetch_review_session_obj(conn, review_session_id=scope.review_session_id)

  checkin_obj = None
  if scope.checkin_id:
    checkin_obj = await _fetch_checkin_obj(conn, checkin_id=scope.checkin_id)

  return MaterializedProjectTimeline(
    scope=scope,
    project=project,
    events=events,
    decisions=decisions,
    participants=participants,
    package_files=package_files,
    checkins=checkins,
    reviews=reviews,
    counts=counts,
    milestone_plan=milestone_plan,
    review_session=review_session_obj,
    checkin=checkin_obj,
  )


def _assemble_project_timeline(
  materialized: MaterializedProjectTimeline,
  *,
  snapshot_at: datetime,
) -> dict[str, Any]:
  scope = materialized.scope
  rename_windows = _build_rename_windows(materialized.events)
  latest_decision = (
    _serialize_decision(materialized.decisions[-1])
    if materialized.decisions
    else None
  )

  canonical = {
    "payload_version": "dfm.project_timeline.v6",
    "report_type": "project_timeline",
    "project_id": str(scope.project_id),
    "file_id": str(scope.file_id) if scope.file_id else None,
    "file_version_id": str(scope.file_version_id) if scope.file_version_id else None,
    "checkin_id": str(scope.checkin_id) if scope.checkin_id else None,
    "review_session_id": str(scope.review_session_id) if scope.review_session_id else None,
    "scope": _build_scope_object(scope),
    "project": materialized.project,
    "review_session": materialized.review_session,
    "checkin": materialized.checkin,
    "checkins": materialized.checkins,
    "reviews": materialized.reviews,
    "decisions": [_serialize_decision(d) for d in materialized.decisions],
    "package_files": materialized.package_files,
    "decision": latest_decision,
    "participants": materialized.participants,
    "events": [
      _serialize_event(
        event,
        project_id=scope.project_id,
        rename_windows=rename_windows,
      )
      for event in materialized.events
    ],
    "counts": materialized.counts,
    "milestone_plan": materialized.milestone_plan,
  }

  canonical_json = json.dumps(canonical, sort_keys=True, default=str)
  if len(canonical_json) > 2_000_000:
    raise ValueError(
      "payload_too_large: project timeline deterministic payload exceeds 2 MB guardrail; "
      "narrow by file, file version, check-in, or review scope"
    )

  payload_hash = hashlib.sha256(canonical_json.encode()).hexdigest()

  return {
    **canonical,
    "snapshot_at": snapshot_at.astimezone(UTC).isoformat(),
    "payload_hash": payload_hash,
    "payload_hash_algorithm": "sha256",
    "payload_hash_scope": "canonical_content_excludes_snapshot_at",
  }


async def _fetch_project(conn: asyncpg.Connection, *, project_id: UUID) -> dict[str, Any]:
  row = await conn.fetchrow(
    """
    select p.id, p.name, p.description, p.status, p.org_id,
           (select o.name from organizations o where o.id = p.org_id) as org_name
    from projects p where p.id = $1
    """,
    project_id,
  )
  if not row:
    raise ValueError(f"Project {project_id} not found")

  return {
    "project_id": str(row["id"]),
    "name": row["name"],
    "description": row["description"],
    "status": row["status"],
    "org_id": str(row["org_id"]) if row["org_id"] else None,
    "org_name": row["org_name"],
  }


async def _fetch_milestone_plan(conn: asyncpg.Connection, *, project_id: UUID) -> dict[str, Any]:
  rows = await conn.fetch(
    """
    select milestone.id, milestone.code, milestone.label, milestone.status,
           milestone.sort_order,
           min(coalesce(sub_milestone.started, sub_milestone.target)) as planned_start,
           max(sub_milestone.target) as planned_end,
           (array_agg(sub_milestone.owner order by sub_milestone.code)
             filter (where sub_milestone.owner is not null))[1] as owner
    from milestones as milestone
    left join sub_milestones as sub_milestone
      on sub_milestone.milestone_id = milestone.id
    where milestone.project_id = $1
    group by milestone.id, milestone.code, milestone.label, milestone.status,
             milestone.sort_order
    order by milestone.sort_order, milestone.code
    """,
    project_id,
  )
  return _milestone_plan_from_rows(rows)


def _iso_date(value: Any) -> str | None:
  if value is None:
    return None
  return value.isoformat() if hasattr(value, "isoformat") else str(value)


def _milestone_plan_from_rows(rows: list[Any]) -> dict[str, Any]:
  milestones = [
    {
      "id": str(row["id"]),
      "code": row["code"],
      "label": row["label"],
      "status": row["status"],
      "sort_order": row["sort_order"],
      "index": index,
      # Planned window and owner roll up from the sub-milestones; null when
      # the project carries no sub-milestone plan data.
      "planned_start": _iso_date(row.get("planned_start")),
      "planned_end": _iso_date(row.get("planned_end")),
      "owner": row.get("owner"),
    }
    for index, row in enumerate(rows, start=1)
  ]

  active = next(
    (milestone for milestone in milestones if milestone["status"] == "active"),
    None,
  )
  latest_completed = next(
    (
      milestone
      for milestone in reversed(milestones)
      if milestone["status"] == "completed"
    ),
    None,
  )
  current = active or latest_completed or (milestones[0] if milestones else None)

  return {
    "current": current,
    "milestones": milestones,
    "completed_count": sum(
      1 for milestone in milestones if milestone["status"] == "completed"
    ),
    "total_count": len(milestones),
  }


async def _fetch_package_files(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
) -> list[dict[str, Any]]:
  rows = await conn.fetch(
    """
    select
      f.id as file_id, f.name as file_name, f.file_type,
      f.current_version_id,
      fv.id as file_version_id, fv.version_number, fv.storage_path,
      fv.file_size_bytes, fv.mime_type, fv.uploaded_by, fv.change_summary,
      fv.created_at,
      cf.role as checkin_role, cf.checkin_id
    from file_versions fv
    join files f on f.id = fv.file_id
    left join checkin_files cf
      on cf.file_version_id = fv.id
      and cf.checkin_id = any($2::uuid[])
    where fv.id = any($1::uuid[])
    order by cf.checkin_id,
             case cf.role when 'model' then 0 when 'drawing' then 1 else 2 end,
             lower(f.name), f.id, fv.id
    """,
    scope.file_version_ids,
    scope.checkin_ids,
  )

  return [
    {
      "file_id": str(r["file_id"]),
      "file_name": r["file_name"],
      "file_type": r["file_type"],
      "file_version_id": str(r["file_version_id"]),
      "version_number": r["version_number"],
      "storage_path": r["storage_path"],
      "file_size_bytes": r["file_size_bytes"],
      "mime_type": r["mime_type"],
      "uploaded_by": str(r["uploaded_by"]) if r["uploaded_by"] else None,
      "change_summary": r["change_summary"],
      "created_at": r["created_at"].isoformat() if r["created_at"] else None,
      "checkin_id": str(r["checkin_id"]) if r["checkin_id"] else None,
      "checkin_role": r["checkin_role"],
    }
    for r in rows
  ]


async def _fetch_checkins(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
) -> list[dict[str, Any]]:
  rows = await conn.fetch(
    """
    select c.id, c.node_id, c.seq, c.checked_in_by, c.checked_in_at,
           c.note, c.proposed_part_number,
           c.composite_hash,
           n.label as change_label, n.change_state
    from checkins c
    join nodes n on n.id = c.node_id
    where c.id = any($1::uuid[])
    order by c.checked_in_at, c.id
    """,
    scope.checkin_ids,
  )
  return [
    {
      "checkin_id": str(r["id"]),
      "node_id": str(r["node_id"]),
      "seq": r["seq"],
      "checked_in_by": str(r["checked_in_by"]),
      "checked_in_at": r["checked_in_at"].isoformat(),
      "note": r["note"],
      "proposed_part_number": r["proposed_part_number"],
      "composite_hash": r["composite_hash"],
      "change_label": r["change_label"],
      "change_state": r["change_state"],
    }
    for r in rows
  ]


async def _fetch_reviews(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
) -> list[dict[str, Any]]:
  rows = await conn.fetch(
    """
    select rv.id, rv.title, rv.session_type, rv.status,
           rv.requested_at, rv.closed_at, rv.due_at, rv.context_note,
           rv.created_by, rv.checkin_id
    from review_sessions rv
    where rv.id = any($1::uuid[])
    order by rv.created_at, rv.id
    """,
    scope.review_session_ids,
  )
  return [
    {
      "review_session_id": str(r["id"]),
      "title": r["title"],
      "session_type": r["session_type"],
      "status": r["status"],
      "requested_at": r["requested_at"].isoformat() if r["requested_at"] else None,
      "closed_at": r["closed_at"].isoformat() if r["closed_at"] else None,
      "due_at": r["due_at"].isoformat() if r["due_at"] else None,
      "context_note": r["context_note"],
      "created_by": str(r["created_by"]) if r["created_by"] else None,
      "checkin_id": str(r["checkin_id"]) if r["checkin_id"] else None,
    }
    for r in rows
  ]


async def _fetch_review_session_obj(
  conn: asyncpg.Connection,
  *,
  review_session_id: UUID,
) -> dict[str, Any] | None:
  row = await conn.fetchrow(
    """
    select id, title, session_type, status, requested_at, closed_at,
           due_at, context_note, created_by, checkin_id
    from review_sessions where id = $1
    """,
    review_session_id,
  )
  if not row:
    return None
  return {
    "id": str(row["id"]),
    "title": row["title"],
    "session_type": row["session_type"],
    "status": row["status"],
    "requested_at": row["requested_at"].isoformat() if row["requested_at"] else None,
    "closed_at": row["closed_at"].isoformat() if row["closed_at"] else None,
    "due_at": row["due_at"].isoformat() if row["due_at"] else None,
    "context_note": row["context_note"],
    "created_by": str(row["created_by"]) if row["created_by"] else None,
    "checkin_id": str(row["checkin_id"]) if row["checkin_id"] else None,
  }


async def _fetch_checkin_obj(
  conn: asyncpg.Connection,
  *,
  checkin_id: UUID,
) -> dict[str, Any] | None:
  row = await conn.fetchrow(
    """
    select c.id, c.node_id, c.seq, c.checked_in_by, c.checked_in_at,
           c.note, c.proposed_part_number,
           c.composite_hash,
           n.label as change_label, n.change_state
    from checkins c
    join nodes n on n.id = c.node_id
    where c.id = $1
    """,
    checkin_id,
  )
  if not row:
    return None
  return {
    "checkin_id": str(row["id"]),
    "node_id": str(row["node_id"]),
    "seq": row["seq"],
    "checked_in_by": str(row["checked_in_by"]),
    "checked_in_at": row["checked_in_at"].isoformat(),
    "note": row["note"],
    "proposed_part_number": row["proposed_part_number"],
    "composite_hash": row["composite_hash"],
    "change_label": row["change_label"],
    "change_state": row["change_state"],
  }


def _build_scope_object(scope: ResolvedScope) -> dict[str, Any]:
  return {
    "project_id": str(scope.project_id),
    "file_id": str(scope.file_id) if scope.file_id else None,
    "file_version_id": str(scope.file_version_id) if scope.file_version_id else None,
    "checkin_id": str(scope.checkin_id) if scope.checkin_id else None,
    "review_session_id": str(scope.review_session_id) if scope.review_session_id else None,
    "scope_file_version_ids": [str(x) for x in scope.file_version_ids],
    "scope_checkin_ids": [str(x) for x in scope.checkin_ids],
    "scope_review_session_ids": [str(x) for x in scope.review_session_ids],
  }


def _serialize_decision(d: DecisionSnapshot) -> dict[str, Any]:
  return {
    "id": str(d.id),
    "review_session_id": str(d.review_session_id),
    "outcome": d.outcome,
    "decision_note": d.decision_note,
    "decided_by": str(d.decided_by),
    "decided_at": d.decided_at.isoformat() if d.decided_at else None,
    "actor_context": d.actor_context,
    "unresolved_issue_snapshot": d.unresolved_issue_snapshot,
    "unresolved_issue_acknowledged": d.unresolved_issue_acknowledged,
    "checkin_id": str(d.checkin_id) if d.checkin_id else None,
  }


def _gdt_spec_from_geometry(geometry: Any) -> dict[str, Any] | None:
  """Extract a compact GD&T (geometric dimensioning & tolerancing) spec from a
  GD&T annotation's stored geometry payload, or None for non-GD&T geometry.

  The geometry mirrors the frontend GdtPayload: symbol, tolerance, hasDiameter,
  modifier (M/L/S material condition), and up to three datum references."""
  if not isinstance(geometry, dict):
    return None
  symbol = geometry.get("symbol")
  if not symbol:
    return None
  datums = [d for d in (geometry.get("datumA"), geometry.get("datumB"), geometry.get("datumC")) if d]
  return {
    "symbol": symbol,
    "tolerance": geometry.get("tolerance"),
    "diameter": bool(geometry.get("hasDiameter")),
    "modifier": geometry.get("modifier"),
    "datums": datums,
  }


def _build_rename_windows(events: list[RawEvent]) -> dict[UUID, list[tuple[Any, str, str]]]:
  """Per-thread rename log (oldest-first) so each event can be labeled with the
  title its issue actually had at that moment, not the thread's latest name."""
  windows: dict[UUID, list[tuple[Any, str, str]]] = {}
  for e in events:
    if e.source_event_type != "thread_title_renamed" or e.thread_id is None:
      continue
    old_title = e.metadata.get("old_title")
    new_title = e.metadata.get("new_title")
    if old_title is None or new_title is None:
      continue
    windows.setdefault(e.thread_id, []).append((e.event_at, old_title, new_title))
  for items in windows.values():
    items.sort(key=lambda w: w[0])
  return windows


def _effective_thread_title(
  windows: dict[UUID, list[tuple[Any, str, str]]],
  thread_id: UUID | None,
  event_at: Any,
  fallback: Any,
) -> Any:
  """The title a thread carried at ``event_at``: the most recent rename at or
  before that moment gives the title then in effect; before the first rename the
  original title (the first rename's old title) applies; with no renames the
  current title (``fallback``) is correct."""
  renames = windows.get(thread_id) if thread_id is not None else None
  if not renames:
    return fallback
  result = None
  matched = False
  if event_at is not None:
    for at, _old, new in renames:
      if at is not None and at <= event_at:
        result = new
        matched = True
  return result if matched else renames[0][1]


def _serialize_event(
  e: RawEvent,
  *,
  project_id: UUID | None = None,
  rename_windows: dict[UUID, list[tuple[Any, str, str]]] | None = None,
) -> dict[str, Any]:
  import hashlib as _hashlib

  event_id = (
    str(e.audit_event_id) if e.audit_event_id
    else "derived:" + _hashlib.md5(
      f"{e.source_table}:{e.source_row_id}:{e.source_event_type}".encode()
    ).hexdigest()
  )

  actor_display_name = e.audit_actor_display_name
  actor_project_role_key = e.audit_actor_project_role_key
  actor_org_role_key = e.audit_actor_org_role_key
  actor_kind = e.audit_actor_kind
  actor_org_id = str(e.audit_actor_org_id) if e.audit_actor_org_id else None
  actor_org_name = e.metadata.get("actor_org_name")

  if e.fallback_actor_context and not actor_display_name:
    ctx = e.fallback_actor_context
    actor_display_name = ctx.get("actor_display_name")
    actor_project_role_key = actor_project_role_key or ctx.get("actor_project_role_key")
    actor_org_role_key = actor_org_role_key or ctx.get("actor_org_role_key")
    actor_kind = actor_kind or ctx.get("actor_kind")
    actor_org_id = actor_org_id or ctx.get("actor_org_id")
    actor_org_name = actor_org_name or ctx.get("actor_org_name")

  # Normalize the parent issue title across event kinds: thread creation stores
  # it as 'title', thread messages as 'thread_title'. Surfacing it on every event
  # lets the AI (and the report UI) attribute comments/replies to their issue.
  # When a thread was renamed, label this event with the title in effect at its
  # own time (not the thread's latest name) so the AI sees the title-per-window.
  thread_title = e.metadata.get("title") or e.metadata.get("thread_title")
  if rename_windows:
    thread_title = _effective_thread_title(rename_windows, e.thread_id, e.event_at, thread_title)
  annotation_shape = e.metadata.get("annotation_shape")
  gdt = _gdt_spec_from_geometry(e.metadata.get("annotation_geometry")) if annotation_shape == "gdt" else None

  return {
    "event_id": event_id,
    "event_at": e.event_at.isoformat() if e.event_at else None,
    "event_type": e.source_event_type,
    "project_id": str(project_id) if project_id else None,
    "file_id": str(e.file_id) if e.file_id else None,
    "file_version_id": str(e.file_version_id) if e.file_version_id else None,
    "checkin_id": str(e.checkin_id) if e.checkin_id else None,
    "review_session_id": str(e.review_session_id) if e.review_session_id else None,
    "thread_id": str(e.thread_id) if e.thread_id else None,
    "annotation_id": str(e.annotation_id) if e.annotation_id else None,
    "message_id": str(e.message_id) if e.message_id else None,
    "actor_user_id": str(e.actor_user_id) if e.actor_user_id else None,
    "initiated_by_user_id": str(e.initiated_by_user_id) if e.initiated_by_user_id else None,
    "actor_display_name": actor_display_name,
    "actor_project_role_key": actor_project_role_key,
    "actor_org_role_key": actor_org_role_key,
    "actor_kind": actor_kind,
    "actor_org_id": actor_org_id,
    "actor_org_name": actor_org_name,
    "summary": e.metadata.get("summary", e.summary),
    "body_excerpt": e.metadata.get("body_excerpt", e.body_excerpt),
    "thread_title": thread_title,
    "annotation_shape": annotation_shape,
    "gdt": gdt,
    "source_table": e.source_table,
    "source_row_id": str(e.source_row_id),
    "source_event_type": e.source_event_type,
    "metadata": e.metadata,
  }
