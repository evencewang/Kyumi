-- The per-revision Activity read (21-issues-tasks G3 fix, items 1 and 3) and
-- the Queue's I asked for tab (30-queue G1 fix, item 1). Additive and
-- re-runnable: one function body gains two metadata keys, and four indexes.
--
-- 1. A comment's audit line records its Issue's node and revision, so the
--    read scopes it by the node and keeps it on the revision it was posted
--    on ("X commented on T"). The body is the one of
--    20260914190000_add_private_quick_review_ownership.sql with `part_id`
--    and `release_node_id` added; a line written before keeps no such keys
--    (audit rows are immutable) and the read matches it through its Issue.
-- 2. The Activity read's outer filter is one expression, the line's node or,
--    for a line that carries none (a file's deletion, a comment written
--    before), its action: `coalesce(metadata ->> 'part_id',
--    source_event_type) in (<part>, 'file_deleted',
--    'thread_message_created')`. The index is on that expression, so a page
--    reads the node's lines, never the project's history. (An index on the
--    part alone, which this file first added, could not serve the three-arm
--    `or` the read then had; it is dropped.)
-- 3. The Queue's I asked for tab reads the caller's pending asks, the
--    caller's sent-back asks, and whether a later ask followed on the same
--    draft: one index each.

create or replace function public.audit_thread_message_insert() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare
  v_thread threads;
begin
  select * into v_thread from threads where id = new.thread_id;
  if v_thread.id is null or v_thread.project_id is null then
    return new;
  end if;
  perform append_project_audit_event(
    v_thread.project_id, 'thread_messages', new.id, 'thread_message_created',
    new.created_at, new.author_id, new.author_id,
    coalesce(v_thread.review_session_id, v_thread.id), null,
    jsonb_build_object(
      'thread_id', new.thread_id,
      'message_id', new.id,
      'review_session_id', v_thread.review_session_id,
      'file_version_id', v_thread.file_version_id,
      'part_id', v_thread.part_id,
      'release_node_id', v_thread.release_node_id,
      'summary', 'Thread message added',
      'message_type', new.message_type,
      'body_excerpt', left(new.body, 1000)
    ), null
  );
  return new;
end;
$$;

drop index if exists public.project_audit_events_part_time_idx;
create index if not exists project_audit_events_node_time_idx
  on public.project_audit_events
  (project_id, (coalesce(metadata ->> 'part_id', source_event_type)), event_at desc, id desc);

create index if not exists uprev_requests_sender_pending_idx
  on public.uprev_requests (org_id, sent_by)
  where state = 'pending';
create index if not exists uprev_requests_sender_sent_back_idx
  on public.uprev_requests (org_id, sent_by)
  where state = 'sent_back';
create index if not exists uprev_requests_draft_sent_idx
  on public.uprev_requests (org_id, draft_id, sent_at, id);
