from __future__ import annotations

from typing import Any
from uuid import UUID

import asyncpg

from app.services.report_payload.types import RawEvent, ResolvedScope

UMBRELLA_TABLES = frozenset({
  "review_decisions",
  "review_sessions",
  "review_session_assignees",
})


async def fetch_all_events(
  conn: asyncpg.Connection,
  scope: ResolvedScope,
) -> list[RawEvent]:
  raw = await _fetch_raw_events(conn, scope=scope)
  enriched = await _enrich_with_audit(conn, events=raw, project_id=scope.project_id)
  enriched.sort(key=lambda e: (
    e.event_at,
    e.event_sort,
    e.source_table,
    str(e.source_row_id),
    e.source_event_type,
  ))
  return enriched


async def _fetch_raw_events(
  conn: asyncpg.Connection,
  *,
  scope: ResolvedScope,
) -> list[RawEvent]:
  fv_ids = scope.file_version_ids
  ci_ids = scope.checkin_ids
  rv_ids = scope.review_session_ids

  queries: list[tuple[str, list[Any]]] = []

  queries.append((
    """
    select
      'file_versions' as source_table,
      fv.id as source_row_id,
      case when fv.version_number = 1
        then 'file_initial_version_uploaded'
        else 'file_revision_uploaded'
      end as source_event_type,
      fv.created_at as event_at,
      fv.uploaded_by as actor_user_id,
      fv.uploaded_by as initiated_by_user_id,
      f.id as file_id,
      fv.id as file_version_id,
      null::uuid as checkin_id,
      null::uuid as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      case when fv.version_number = 1
        then 'Initial file version uploaded'
        else 'File revision uploaded'
      end as summary,
      null::text as body_excerpt,
      10 as event_sort,
      jsonb_build_object(
        'file_id', f.id, 'file_name', f.name, 'file_type', f.file_type,
        'file_version_id', fv.id, 'version_number', fv.version_number,
        'storage_path', fv.storage_path, 'file_size_bytes', fv.file_size_bytes,
        'mime_type', fv.mime_type, 'change_summary', fv.change_summary
      ) as metadata
    from file_versions fv
    join files f on f.id = fv.file_id
    where fv.id = any($1::uuid[])
    """,
    [fv_ids],
  ))

  # Soft-deleted files stay in the live tables so their history above keeps
  # appearing; this branch adds the deletion itself to the story. Audit
  # enrichment attaches the actor via ('files', file_id, 'file_deleted').
  queries.append((
    """
    select
      'files' as source_table,
      f.id as source_row_id,
      'file_deleted' as source_event_type,
      f.deleted_at as event_at,
      f.deleted_by as actor_user_id,
      f.deleted_by as initiated_by_user_id,
      f.id as file_id,
      null::uuid as file_version_id,
      null::uuid as checkin_id,
      null::uuid as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      'File deleted' as summary,
      null::text as body_excerpt,
      12 as event_sort,
      jsonb_build_object(
        'file_id', f.id, 'file_name', f.name, 'file_type', f.file_type,
        'version_count', (select count(*) from file_versions fv3 where fv3.file_id = f.id)
      ) as metadata
    from files f
    where f.deleted_at is not null
      and exists (
        select 1 from file_versions fv
        where fv.file_id = f.id and fv.id = any($1::uuid[])
      )
    """,
    [fv_ids],
  ))

  queries.append((
    """
    select
      'checkins' as source_table,
      c.id as source_row_id,
      'checked_in' as source_event_type,
      c.checked_in_at as event_at,
      c.checked_in_by as actor_user_id,
      c.checked_in_by as initiated_by_user_id,
      null::uuid as file_id,
      null::uuid as file_version_id,
      c.id as checkin_id,
      null::uuid as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      case
        when n.kind = 'release' then 'Baseline snapshot recorded'
        else 'Change check-in recorded'
      end as summary,
      null::text as body_excerpt,
      20 as event_sort,
      jsonb_build_object(
        'checkin_id', c.id, 'node_id', c.node_id, 'seq', c.seq,
        'note', c.note,
        'proposed_part_number', c.proposed_part_number,
        'composite_hash', c.composite_hash
      ) as metadata
    from checkins c
    join nodes n on n.id = c.node_id
    where c.id = any($1::uuid[])
    """,
    [ci_ids],
  ))

  queries.append((
    """
    select
      'checkin_files' as source_table,
      audit_deterministic_uuid('checkin_files:' || cf.checkin_id::text || ':' || cf.file_version_id::text) as source_row_id,
      'checkin_file_recorded' as source_event_type,
      c.checked_in_at as event_at,
      c.checked_in_by as actor_user_id,
      c.checked_in_by as initiated_by_user_id,
      f.id as file_id,
      cf.file_version_id as file_version_id,
      cf.checkin_id as checkin_id,
      null::uuid as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      'File version recorded in check-in' as summary,
      null::text as body_excerpt,
      21 as event_sort,
      jsonb_build_object(
        'checkin_id', cf.checkin_id,
        'file_id', f.id, 'file_name', f.name, 'file_version_id', cf.file_version_id,
        'version_number', fv.version_number, 'role', cf.role
      ) as metadata
    from checkin_files cf
    join checkins c on c.id = cf.checkin_id
    join file_versions fv on fv.id = cf.file_version_id
    join files f on f.id = fv.file_id
    where cf.checkin_id = any($1::uuid[])
      and (cardinality($2::uuid[]) = 0 or cf.file_version_id = any($2))
    """,
    [ci_ids, fv_ids],
  ))

  queries.append((
    """
    select
      'review_sessions' as source_table,
      rv.id as source_row_id,
      'review_launched' as source_event_type,
      coalesce(rv.requested_at, rv.created_at) as event_at,
      rv.created_by as actor_user_id,
      rv.created_by as initiated_by_user_id,
      null::uuid as file_id,
      null::uuid as file_version_id,
      rv.checkin_id as checkin_id,
      rv.id as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      'Review launched' as summary,
      null::text as body_excerpt,
      30 as event_sort,
      jsonb_build_object(
        'review_session_id', rv.id, 'title', rv.title,
        'session_type', rv.session_type, 'status', rv.status,
        'requested_at', rv.requested_at, 'closed_at', rv.closed_at,
        'due_at', rv.due_at, 'context_note', rv.context_note,
        'checkin_id', rv.checkin_id
      ) as metadata
    from review_sessions rv
    where rv.id = any($1::uuid[])
    """,
    [rv_ids],
  ))

  queries.append((
    """
    select
      'review_sessions' as source_table,
      rv.id as source_row_id,
      'review_closed' as source_event_type,
      coalesce(rv.closed_at, rv.updated_at, rv.created_at) as event_at,
      rv.created_by as actor_user_id,
      rv.created_by as initiated_by_user_id,
      null::uuid as file_id,
      null::uuid as file_version_id,
      rv.checkin_id as checkin_id,
      rv.id as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      'Review closed' as summary,
      null::text as body_excerpt,
      95 as event_sort,
      jsonb_build_object(
        'review_session_id', rv.id, 'title', rv.title,
        'session_type', rv.session_type, 'status', rv.status,
        'requested_at', rv.requested_at, 'closed_at', rv.closed_at,
        'due_at', rv.due_at, 'context_note', rv.context_note,
        'checkin_id', rv.checkin_id
      ) as metadata
    from review_sessions rv
    where rv.id = any($1::uuid[])
      and rv.status = 'closed'
    """,
    [rv_ids],
  ))

  queries.append((
    """
    select
      'review_session_assignees' as source_table,
      audit_deterministic_uuid('review_session_assignees:' || rsa.session_id::text || ':' || rsa.user_id::text) as source_row_id,
      case
        when rsa.completed_at is not null then 'review_assignee_completed'
        else 'review_assignee_added'
      end as source_event_type,
      case
        when rsa.completed_at is not null then rsa.completed_at
        else rsa.assigned_at
      end as event_at,
      case
        when rsa.completed_at is not null then rsa.user_id
        else rsa.assigned_by
      end as actor_user_id,
      rsa.assigned_by as initiated_by_user_id,
      null::uuid as file_id,
      null::uuid as file_version_id,
      (select rv2.checkin_id from review_sessions rv2 where rv2.id = rsa.session_id) as checkin_id,
      rsa.session_id as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      case
        when rsa.completed_at is not null then 'Reviewer completed review input'
        else 'Reviewer assigned to review'
      end as summary,
      null::text as body_excerpt,
      case when rsa.completed_at is not null then 80 else 35 end as event_sort,
      jsonb_build_object(
        'review_session_id', rsa.session_id, 'user_id', rsa.user_id,
        'responsibility', rsa.responsibility, 'assigned_at', rsa.assigned_at,
        'completed_at', rsa.completed_at, 'assigned_by', rsa.assigned_by
      ) as metadata
    from review_session_assignees rsa
    where rsa.session_id = any($1::uuid[])
    """,
    [rv_ids],
  ))

  queries.append((
    """
    select
      'review_decisions' as source_table,
      rd.id as source_row_id,
      'review_decision_recorded' as source_event_type,
      rd.decided_at as event_at,
      rd.decided_by as actor_user_id,
      rd.decided_by as initiated_by_user_id,
      null::uuid as file_id,
      null::uuid as file_version_id,
      rd.checkin_id as checkin_id,
      rd.review_session_id as review_session_id,
      null::uuid as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      case rd.outcome
        when 'accepted' then 'Accepted'
        when 'modifications_requested' then 'Modifications requested'
        when 'rejected' then 'Rejected'
        else 'Review decision recorded'
      end as summary,
      left(rd.decision_note, 2000) as body_excerpt,
      91 as event_sort,
      jsonb_build_object(
        'review_session_id', rd.review_session_id,
        'checkin_id', rd.checkin_id,
        'outcome', rd.outcome,
        'decision_note_excerpt', left(rd.decision_note, 2000),
        'unresolved_issue_snapshot', rd.unresolved_issue_snapshot,
        'unresolved_issue_acknowledged', rd.unresolved_issue_acknowledged
      ) as metadata
    from review_decisions rd
    where rd.review_session_id = any($1::uuid[])
    """,
    [rv_ids],
  ))

  queries.append((
    """
    select
      'dfm_thread_details' as source_table,
      dtd.thread_id as source_row_id,
      'dfm_pin_thread_created' as source_event_type,
      coalesce(dtd.created_at, t.created_at) as event_at,
      t.created_by as actor_user_id,
      t.created_by as initiated_by_user_id,
      f.id as file_id,
      t.file_version_id as file_version_id,
      rs.checkin_id as checkin_id,
      t.review_session_id as review_session_id,
      t.id as thread_id,
      ann.id as annotation_id,
      null::uuid as message_id,
      left(t.title, 500) as summary,
      null::text as body_excerpt,
      50 as event_sort,
      jsonb_build_object(
        'thread_id', t.id, 'title', t.title, 'status', t.status,
        'thread_type', t.thread_type,
        'category', dtd.category, 'priority', dtd.priority, 'tags', dtd.tags,
        'location_label', dtd.location_label, 'pin_number', dtd.pin_number,
        'workflow_status', dtd.workflow_status,
        'body_excerpt', left(t.body, 2000),
        'annotation_id', ann.id,
        'annotation_shape', ann.shape,
        'annotation_geometry', ann.geometry,
        'file_name', f.name,
        'file_version_id', t.file_version_id,
        'review_session_id', t.review_session_id,
        'checkin_id', rs.checkin_id,
        'file_id', f.id
      ) as metadata
    from threads t
    join dfm_thread_details dtd on dtd.thread_id = t.id
    left join review_sessions rs on rs.id = t.review_session_id
    left join file_versions fv on fv.id = t.file_version_id
    left join files f on f.id = fv.file_id
    left join lateral (
      select a.id, a.shape, a.geometry
      from annotations a
      where a.thread_id = t.id
      order by a.created_at, a.id
      limit 1
    ) ann on true
    where t.file_version_id = any($1::uuid[])
    """,
    [fv_ids],
  ))

  # A title rename is its own timeline event so the EDT shows who renamed a pin
  # (and from/to what). Read from the rename's own project audit event, which
  # carries both titles; enrichment then matches that same audit row.
  queries.append((
    """
    select
      ae.source_table as source_table,
      ae.source_row_id as source_row_id,
      ae.source_event_type as source_event_type,
      ae.event_at as event_at,
      ae.actor_user_id as actor_user_id,
      ae.initiated_by_user_id as initiated_by_user_id,
      f.id as file_id,
      t.file_version_id as file_version_id,
      rs.checkin_id as checkin_id,
      t.review_session_id as review_session_id,
      t.id as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      left('Renamed to ' || (ae.metadata ->> 'new_title'), 500) as summary,
      null::text as body_excerpt,
      52 as event_sort,
      jsonb_build_object(
        'thread_id', t.id,
        'title', ae.metadata ->> 'new_title',
        'old_title', ae.metadata ->> 'old_title',
        'new_title', ae.metadata ->> 'new_title',
        'file_name', f.name,
        'file_version_id', t.file_version_id,
        'review_session_id', t.review_session_id,
        'checkin_id', rs.checkin_id,
        'file_id', f.id
      ) as metadata
    from project_audit_events ae
    join threads t on t.id = ae.correlation_id and t.project_id = ae.project_id
    left join review_sessions rs on rs.id = t.review_session_id
    left join file_versions fv on fv.id = t.file_version_id
    left join files f on f.id = fv.file_id
    where ae.source_event_type = 'thread_title_renamed'
      and t.file_version_id = any($1::uuid[])
    """,
    [fv_ids],
  ))

  queries.append((
    """
    select
      'thread_messages' as source_table,
      tm.id as source_row_id,
      'thread_message_created' as source_event_type,
      tm.created_at as event_at,
      tm.author_id as actor_user_id,
      tm.author_id as initiated_by_user_id,
      f.id as file_id,
      t.file_version_id as file_version_id,
      rs.checkin_id as checkin_id,
      t.review_session_id as review_session_id,
      t.id as thread_id,
      null::uuid as annotation_id,
      tm.id as message_id,
      left(tm.body, 500) as summary,
      left(tm.body, 500) as body_excerpt,
      51 as event_sort,
      jsonb_build_object(
        'thread_id', t.id, 'message_id', tm.id,
        'thread_title', t.title, 'thread_status', t.status,
        'message_type', tm.message_type,
        'body_excerpt', left(tm.body, 2000),
        'file_name', f.name,
        'file_version_id', t.file_version_id,
        'review_session_id', t.review_session_id,
        'checkin_id', rs.checkin_id,
        'file_id', f.id
      ) as metadata
    from thread_messages tm
    join threads t on t.id = tm.thread_id
    left join review_sessions rs on rs.id = t.review_session_id
    left join file_versions fv on fv.id = t.file_version_id
    left join files f on f.id = fv.file_id
    where t.file_version_id = any($1::uuid[])
    """,
    [fv_ids],
  ))

  # Issue resolution as a first-class event. A DFM issue's open->resolved
  # transition has no reconstructable history in the live tables EXCEPT the
  # resolution stamp: threads.resolved_at / resolved_by, which the resolve action
  # always sets together and clears on reopen (mirrors files.deleted_at for
  # file_deleted). Without this, the AI had to infer outcomes from comment chatter
  # — the source of vague/hallucinated decision logs. INVARIANT: any path that
  # resolves an issue MUST stamp resolved_at/resolved_by, or it will not appear in
  # the decision trace. (Today only the workspace resolve action writes them.)
  queries.append((
    """
    select
      'threads' as source_table,
      t.id as source_row_id,
      'dfm_issue_resolved' as source_event_type,
      t.resolved_at as event_at,
      t.resolved_by as actor_user_id,
      t.resolved_by as initiated_by_user_id,
      f.id as file_id,
      t.file_version_id as file_version_id,
      rs.checkin_id as checkin_id,
      t.review_session_id as review_session_id,
      t.id as thread_id,
      null::uuid as annotation_id,
      null::uuid as message_id,
      'Issue resolved' as summary,
      null::text as body_excerpt,
      60 as event_sort,
      jsonb_build_object(
        'thread_id', t.id, 'title', t.title, 'status', t.status,
        'workflow_status', dtd.workflow_status,
        'category', dtd.category, 'priority', dtd.priority, 'tags', dtd.tags,
        'location_label', dtd.location_label, 'pin_number', dtd.pin_number,
        'resolved_at', t.resolved_at, 'resolved_by', t.resolved_by,
        'file_name', f.name,
        'file_version_id', t.file_version_id,
        'review_session_id', t.review_session_id,
        'checkin_id', rs.checkin_id,
        'file_id', f.id
      ) as metadata
    from threads t
    join dfm_thread_details dtd on dtd.thread_id = t.id
    left join review_sessions rs on rs.id = t.review_session_id
    left join file_versions fv on fv.id = t.file_version_id
    left join files f on f.id = fv.file_id
    where t.file_version_id = any($1::uuid[])
      and t.resolved_at is not null
    """,
    [fv_ids],
  ))

  events: list[RawEvent] = []
  for sql, params in queries:
    rows = await conn.fetch(sql, *params)
    for r in rows:
      events.append(_row_to_raw_event(r))

  if not scope.has_bounds:
    return events

  return _apply_scope_filter(events, scope=scope)


def _apply_scope_filter(
  events: list[RawEvent],
  *,
  scope: ResolvedScope,
) -> list[RawEvent]:
  fv_set = set(scope.file_version_ids)
  ci_set = set(scope.checkin_ids)
  rv_set = set(scope.review_session_ids)

  result: list[RawEvent] = []
  for e in events:
    if e.source_table in UMBRELLA_TABLES:
      if e.review_session_id not in rv_set:
        continue
    elif e.source_table == "checkins":
      if e.checkin_id not in ci_set:
        continue
    elif e.source_table == "checkin_files":
      if e.checkin_id not in ci_set:
        continue
      if fv_set and e.file_version_id and e.file_version_id not in fv_set:
        continue
    else:
      if scope.file_version_id and e.file_version_id != scope.file_version_id:
        continue
      if scope.file_id and e.file_id != scope.file_id:
        if e.file_version_id and e.file_version_id in fv_set:
          pass
        else:
          continue

    result.append(e)

  return result


async def _enrich_with_audit(
  conn: asyncpg.Connection,
  *,
  events: list[RawEvent],
  project_id: UUID,
) -> list[RawEvent]:
  if not events:
    return events

  audit_rows = await conn.fetch(
    """
    select
      ae.id, ae.source_table, ae.source_row_id, ae.source_event_type,
      ae.event_at, ae.actor_user_id, ae.initiated_by_user_id,
      ae.actor_display_name, ae.actor_project_role_key,
      ae.actor_org_role_key, ae.actor_kind, ae.actor_org_id,
      ae.metadata
    from project_audit_events ae
    where ae.project_id = $1
    """,
    project_id,
  )

  audit_map: dict[tuple[str, str, str], asyncpg.Record] = {}
  for ar in audit_rows:
    key = (ar["source_table"], str(ar["source_row_id"]), ar["source_event_type"])
    audit_map[key] = ar

  actor_cache: dict[str, dict[str, Any]] = {}

  for e in events:
    key = (e.source_table, str(e.source_row_id), e.source_event_type)
    ae = audit_map.get(key)
    if ae:
      e.audit_event_id = ae["id"]
      e.audit_actor_display_name = ae["actor_display_name"]
      e.audit_actor_project_role_key = ae["actor_project_role_key"]
      e.audit_actor_org_role_key = ae["actor_org_role_key"]
      e.audit_actor_kind = ae["actor_kind"]
      e.audit_actor_org_id = ae["actor_org_id"]
      if ae["metadata"]:
        import json
        ae_meta = json.loads(ae["metadata"]) if isinstance(ae["metadata"], str) else ae["metadata"]
        e.metadata = {**ae_meta, **e.metadata}
    else:
      actor_id = str(e.actor_user_id) if e.actor_user_id else None
      if actor_id and actor_id not in actor_cache:
        ctx_row = await conn.fetchval(
          "select snapshot_project_actor_context($1, $2)",
          project_id,
          e.actor_user_id,
        )
        if ctx_row:
          import json
          actor_cache[actor_id] = json.loads(ctx_row) if isinstance(ctx_row, str) else ctx_row
        else:
          actor_cache[actor_id] = {}

      if actor_id:
        e.fallback_actor_context = actor_cache.get(actor_id)

  return events


def _row_to_raw_event(r: asyncpg.Record) -> RawEvent:
  import json

  metadata = r["metadata"]
  if isinstance(metadata, str):
    metadata = json.loads(metadata)
  elif metadata is None:
    metadata = {}

  return RawEvent(
    source_table=r["source_table"],
    source_row_id=r["source_row_id"],
    source_event_type=r["source_event_type"],
    event_at=r["event_at"],
    actor_user_id=r["actor_user_id"],
    initiated_by_user_id=r["initiated_by_user_id"],
    file_id=r["file_id"],
    file_version_id=r["file_version_id"],
    checkin_id=r["checkin_id"],
    review_session_id=r["review_session_id"],
    thread_id=r["thread_id"],
    annotation_id=r["annotation_id"],
    message_id=r["message_id"],
    summary=r["summary"],
    body_excerpt=r["body_excerpt"],
    event_sort=r["event_sort"],
    metadata=metadata,
  )
