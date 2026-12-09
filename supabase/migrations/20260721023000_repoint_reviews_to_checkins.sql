
-- A Change Review owns one immutable check-in fileset.  Historical finalized
-- reviews may become detached when their parent project is deleted, matching the
-- existing append-only audit behavior; the partial unique index therefore
-- deliberately excludes NULL tombstones.
alter table public.review_sessions
  add column checkin_id uuid;

alter table public.review_decisions
  add column checkin_id uuid;

-- Preserve deployable legacy data only when its revision-set membership is an
-- exact check-in fileset match.  Never guess across different filesets: an
-- unmappable live review aborts this destructive migration for explicit repair.
with exact_matches as (
  select
    session.id as review_session_id,
    checkin.id as checkin_id
  from public.review_sessions as session
  join public.checkins as checkin on true
  join public.nodes as change
    on change.org_id = checkin.org_id
   and change.id = checkin.node_id
   and change.kind = 'change'
  join public.parts as part
    on part.org_id = change.org_id
   and part.id = change.part_id
   and part.project_id = session.project_id
  where session.project_id is not null
    and session.revision_set_id is not null
    and checkin.checked_in_at <= coalesce(session.requested_at, session.created_at)
    and array(
      select member.file_version_id
      from public.checkin_files as member
      where member.org_id = checkin.org_id
        and member.checkin_id = checkin.id
      order by member.file_version_id
    ) = array(
      select member.file_version_id
      from public.revision_set_files as member
      where member.org_id = session.org_id
        and member.revision_set_id = session.revision_set_id
      order by member.file_version_id
    )
), selected_matches as (
  select review_session_id, (array_agg(checkin_id order by checkin_id))[1] as checkin_id
  from exact_matches
  group by review_session_id
  having count(*) = 1
)
update public.review_sessions as session
set checkin_id = selected.checkin_id
from selected_matches as selected
where session.id = selected.review_session_id;

with single_file_matches as (
  select
    session.id as review_session_id,
    checkin.id as checkin_id
  from public.review_sessions as session
  join public.checkin_files as member
    on member.org_id = session.org_id
   and member.file_version_id = session.file_version_id
  join public.checkins as checkin
    on checkin.org_id = member.org_id
   and checkin.id = member.checkin_id
  join public.nodes as change
    on change.org_id = checkin.org_id
   and change.id = checkin.node_id
   and change.kind = 'change'
  join public.parts as part
    on part.org_id = change.org_id
   and part.id = change.part_id
   and part.project_id = session.project_id
  where session.project_id is not null
    and session.checkin_id is null
    and session.revision_set_id is null
    and session.file_version_id is not null
    and checkin.checked_in_at <= coalesce(session.requested_at, session.created_at)
    and 1 = (
      select count(*)
      from public.checkin_files as candidate
      where candidate.org_id = checkin.org_id
        and candidate.checkin_id = checkin.id
    )
), selected_matches as (
  select review_session_id, (array_agg(checkin_id order by checkin_id))[1] as checkin_id
  from single_file_matches
  group by review_session_id
  having count(*) = 1
)
update public.review_sessions as session
set checkin_id = selected.checkin_id
from selected_matches as selected
where session.id = selected.review_session_id;

update public.review_decisions as decision
set checkin_id = session.checkin_id
from public.review_sessions as session
where session.org_id = decision.org_id
  and session.id = decision.review_session_id;

do $$
declare
  v_unmapped_sessions bigint;
  v_unmapped_decisions bigint;
begin
  select count(*) into v_unmapped_sessions
  from public.review_sessions
  where project_id is not null and checkin_id is null;

  select count(*) into v_unmapped_decisions
  from public.review_decisions
  where project_id is not null and checkin_id is null;

  if v_unmapped_sessions > 0 or v_unmapped_decisions > 0 then
    raise exception using
      errcode = '23514',
      message = format(
        'Review check-in migration requires data repair: %s live sessions and %s live decisions are unmappable',
        v_unmapped_sessions,
        v_unmapped_decisions
      );
  end if;
end;
$$;

drop trigger if exists review_sessions_validate_submission_membership
  on public.review_sessions;
drop trigger if exists review_sessions_prevent_structural_mutation
  on public.review_sessions;
drop trigger if exists "00_tenant_org_guard" on public.review_sessions;
drop trigger if exists "00_tenant_org_guard" on public.review_decisions;
drop trigger if exists "00_tenant_org_guard" on public.report_runs;

drop policy if exists profiles_report_worker_select on public.profiles;

alter table public.report_runs
  drop constraint if exists report_runs_revision_set_id_fkey;

alter table public.review_sessions
  drop constraint if exists review_sessions_file_version_id_fkey,
  drop constraint if exists review_sessions_revision_set_id_fkey,
  drop constraint if exists review_sessions_legacy_node_target_retired;

alter table public.review_decisions
  drop constraint if exists review_decisions_file_version_id_fkey,
  drop constraint if exists review_decisions_revision_set_id_fkey;

alter table public.review_sessions
  drop column part_version_node_id,
  drop column file_version_id,
  drop column revision_set_id;

alter table public.review_decisions
  drop column file_version_id,
  drop column revision_set_id;

alter table public.review_sessions
  add constraint review_sessions_checkin_id_fkey
    foreign key (org_id, checkin_id)
    references public.checkins (org_id, id)
    on delete set null (checkin_id),
  add constraint review_sessions_org_id_id_checkin_id_key
    unique (org_id, id, checkin_id);

create unique index review_sessions_one_per_checkin
  on public.review_sessions (checkin_id)
  where checkin_id is not null;

create index review_sessions_org_checkin_idx
  on public.review_sessions (org_id, checkin_id)
  where checkin_id is not null;

alter table public.review_decisions
  add constraint review_decisions_session_checkin_fk
    foreign key (org_id, review_session_id, checkin_id)
    references public.review_sessions (org_id, id, checkin_id)
    on update cascade
    on delete cascade;

create index review_decisions_org_checkin_idx
  on public.review_decisions (org_id, checkin_id)
  where checkin_id is not null;

comment on column public.review_sessions.checkin_id is
  'The immutable Change check-in fileset reviewed by this session; NULL only after audited parent deletion.';
comment on column public.review_decisions.checkin_id is
  'Decision provenance copied from the reviewed Change check-in; NULL only after audited parent deletion.';
comment on column public.report_runs.revision_set_id is
  'Legacy immutable report-snapshot locator. New report runs never populate it.';

-- The event catalog validates exact payload-key equality. Keep the existing
-- event types for queued-event compatibility while replacing their live target
-- fact with the reviewed check-in.
update public.domain_event_catalog
set payload_keys = array['review_id', 'checkin_id', 'state', 'change_kind']
where event_type = 'review.changed.v1';

update public.domain_event_catalog
set payload_keys = array['review_id', 'checkin_id', 'decision_id', 'outcome']
where event_type = 'review-decision.finalized.v1';

create or replace function public.validate_review_thread_scope()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_session record;
begin
  if new.review_session_id is null then
    return new;
  end if;

  select session.id, session.project_id, session.checkin_id
    into v_session
  from public.review_sessions as session
  where session.id = new.review_session_id;

  if v_session.id is null then
    raise exception 'Review session not found';
  end if;
  if new.project_id <> v_session.project_id then
    raise exception 'Review feedback project must match the review session project';
  end if;
  if new.file_version_id is null then
    raise exception 'Review feedback must reference a file version';
  end if;
  if v_session.checkin_id is null or not exists (
    select 1
    from public.checkin_files as member
    where member.checkin_id = v_session.checkin_id
      and member.file_version_id = new.file_version_id
  ) then
    raise exception 'Review feedback file version must belong to the reviewed check-in';
  end if;
  return new;
end;
$$;

create or replace function public.prevent_review_session_structural_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if nullif(current_setting('request.project_delete_audit_detach', true), '') is not null
    and (
      new.project_id is not distinct from old.project_id
      or (old.project_id is not null and new.project_id is null)
    )
    and (
      new.checkin_id is not distinct from old.checkin_id
      or (old.checkin_id is not null and new.checkin_id is null)
    )
    and new.created_by is not distinct from old.created_by
    and exists (
      select 1
      from public.review_decisions as decision
      where decision.review_session_id = old.id
    )
  then
    return new;
  end if;

  if new.project_id is distinct from old.project_id
    or new.checkin_id is distinct from old.checkin_id
    or new.created_by is distinct from old.created_by
  then
    raise exception 'Review session lineage fields are immutable';
  end if;
  return new;
end;
$$;

create or replace function private.require_review_checkin_provenance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.project_id is null or new.checkin_id is null then
    raise check_violation using
      message = 'A review and its decision must target exactly one check-in',
      constraint = 'review_checkin_provenance_required';
  end if;
  return new;
end;
$$;

revoke all on function private.require_review_checkin_provenance()
from public, anon, authenticated;

create trigger review_sessions_require_checkin_provenance
before insert on public.review_sessions
for each row execute function private.require_review_checkin_provenance();

create trigger review_decisions_require_checkin_provenance
before insert on public.review_decisions
for each row execute function private.require_review_checkin_provenance();

create trigger review_sessions_prevent_structural_mutation
before update of project_id, checkin_id, created_by on public.review_sessions
for each row execute function public.prevent_review_session_structural_mutation();

create or replace function public.audit_review_session_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.append_project_audit_event(
    new.project_id,
    'review_sessions',
    new.id,
    'review_launched',
    coalesce(new.requested_at, new.created_at),
    new.created_by,
    new.created_by,
    new.id,
    null,
    jsonb_build_object(
      'review_session_id', new.id,
      'review_title', new.title,
      'session_type', new.session_type,
      'status', new.status,
      'checkin_id', new.checkin_id,
      'due_at', new.due_at,
      'context_note', new.context_note
    ),
    null
  );
  return new;
end;
$$;

create or replace function public.audit_review_decision_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.append_project_audit_event(
    new.project_id,
    'review_decisions',
    new.id,
    'review_finalized',
    new.decided_at,
    new.decided_by,
    new.decided_by,
    new.review_session_id,
    null,
    jsonb_build_object(
      'review_session_id', new.review_session_id,
      'checkin_id', new.checkin_id,
      'outcome', new.outcome,
      'closed_at', new.decided_at
    ),
    null
  );

  perform public.append_project_audit_event(
    new.project_id,
    'review_decisions',
    new.id,
    'review_decision_recorded',
    new.decided_at,
    new.decided_by,
    new.decided_by,
    new.review_session_id,
    null,
    jsonb_build_object(
      'review_session_id', new.review_session_id,
      'checkin_id', new.checkin_id,
      'outcome', new.outcome,
      'decision_note_excerpt', left(new.decision_note, 1000),
      'unresolved_issue_snapshot', new.unresolved_issue_snapshot,
      'unresolved_issue_acknowledged', new.unresolved_issue_acknowledged
    ),
    null
  );
  return new;
end;
$$;

create or replace function public.review_rows_emit_domain_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_review_id uuid;
  v_project_id uuid;
  v_aggregate_type text;
  v_aggregate_id uuid;
  v_event_type text;
  v_payload jsonb;
  v_row_id text;
  v_operation_id uuid;
begin
  if tg_table_name = 'review_sessions' then
    v_review_id := (v_row ->> 'id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text;
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'checkin_id', (v_row ->> 'checkin_id')::uuid,
      'state', v_row ->> 'status',
      'change_kind', lower(tg_op)
    );
  elsif tg_table_name = 'review_session_assignees' then
    v_review_id := (v_row ->> 'session_id')::uuid;
    select session.project_id into v_project_id
    from public.review_sessions as session
    where session.id = v_review_id;
    if v_project_id is null then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    v_event_type := 'review-participant.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text || ':' || (v_row ->> 'user_id');
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'user_id', (v_row ->> 'user_id')::uuid,
      'change_kind', lower(tg_op)
    );
  elsif tg_table_name = 'review_decisions' then
    v_review_id := (v_row ->> 'review_session_id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review-decision.finalized.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_row ->> 'id';
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'checkin_id', (v_row ->> 'checkin_id')::uuid,
      'decision_id', (v_row ->> 'id')::uuid,
      'outcome', v_row ->> 'outcome'
    );
  elsif tg_table_name in ('milestones', 'sub_milestones', 'milestone_checks') then
    if tg_table_name = 'milestones' then
      v_project_id := (v_row ->> 'project_id')::uuid;
    elsif tg_table_name = 'sub_milestones' then
      select milestone.project_id into v_project_id
      from public.milestones as milestone
      where milestone.id = (v_row ->> 'milestone_id')::uuid;
    else
      select milestone.project_id into v_project_id
      from public.sub_milestones as sub_milestone
      join public.milestones as milestone
        on milestone.id = sub_milestone.milestone_id
      where sub_milestone.id = (v_row ->> 'sub_milestone_id')::uuid;
    end if;
    if v_project_id is null then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    v_event_type := 'review-configuration.changed.v1';
    v_aggregate_type := 'review-configuration';
    v_aggregate_id := v_project_id;
    v_row_id := tg_table_name || ':' || (v_row ->> 'id');
    v_payload := jsonb_build_object(
      'project_id', v_project_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    );
  else
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if v_project_id is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  begin
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;
  v_operation_id := coalesce(v_operation_id, gen_random_uuid());

  perform public.append_domain_event(
    p_dedupe_key => 'review-runtime:' || tg_table_name || ':' || lower(tg_op)
      || ':' || v_row_id || ':' || txid_current()::text
      || ':' || encode(
        extensions.digest(convert_to(v_payload::text, 'utf8'), 'sha256'),
        'hex'
      ),
    p_event_type => v_event_type,
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => (v_row ->> 'org_id')::uuid,
    p_subject_user_id => null,
    p_aggregate_type => v_aggregate_type,
    p_aggregate_id => v_aggregate_id,
    p_actor_user_id => (select auth.uid()),
    p_operation_id => v_operation_id,
    p_occurred_at => coalesce(
      (v_row ->> 'updated_at')::timestamptz,
      (v_row ->> 'created_at')::timestamptz,
      (v_row ->> 'decided_at')::timestamptz,
      clock_timestamp()
    ),
    p_payload => v_payload
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create or replace function private.prepare_checkin_review_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.review_sessions as session
    join public.review_decisions as decision
      on decision.org_id = session.org_id
     and decision.review_session_id = session.id
    where session.org_id = old.org_id
      and session.checkin_id = old.id
  ) and exists (
    select 1
    from public.nodes as node
    join public.parts as part
      on part.org_id = node.org_id
     and part.id = node.part_id
    join public.projects as project
      on project.org_id = part.org_id
     and project.id = part.project_id
    where node.org_id = old.org_id
      and node.id = old.node_id
  ) then
    raise foreign_key_violation using
      message = 'A reviewed check-in cannot be deleted outside parent-project deletion',
      constraint = 'checkins_review_evidence_preserved';
  end if;

  delete from public.review_sessions as session
  where session.org_id = old.org_id
    and session.checkin_id = old.id
    and not exists (
      select 1
      from public.review_decisions as decision
      where decision.org_id = session.org_id
        and decision.review_session_id = session.id
    );
  return old;
end;
$$;

create trigger checkins_prepare_review_delete
before delete on public.checkins
for each row execute function private.prepare_checkin_review_delete();

create trigger "00_tenant_org_guard"
before insert or update on public.review_sessions
for each row execute function private.enforce_tenant_identity(
  'projects', 'project_id', 'id',
  'checkins', 'checkin_id', 'id'
);

create trigger "00_tenant_org_guard"
before insert or update on public.review_decisions
for each row execute function private.enforce_tenant_identity(
  'review_sessions', 'review_session_id', 'id',
  'projects', 'project_id', 'id',
  'checkins', 'checkin_id', 'id'
);

create trigger "00_tenant_org_guard"
before insert or update on public.report_runs
for each row execute function private.enforce_tenant_identity(
  'projects', 'project_id', 'id',
  'review_sessions', 'review_session_id', 'id',
  'files', 'file_id', 'id',
  'file_versions', 'file_version_id', 'id'
);

create policy profiles_report_worker_select on public.profiles
for select to report_worker
using (
  exists (
    select 1 from public.project_members as member
    where member.project_id = public.current_report_worker_project_id()
      and member.user_id = profiles.id
  )
  or exists (
    select 1 from public.review_sessions as review
    where review.project_id = public.current_report_worker_project_id()
      and review.created_by = profiles.id
  )
  or exists (
    select 1
    from public.review_session_assignees as assignee
    join public.review_sessions as review on review.id = assignee.session_id
    where review.project_id = public.current_report_worker_project_id()
      and (assignee.user_id = profiles.id or assignee.assigned_by = profiles.id)
  )
  or exists (
    select 1 from public.review_decisions as decision
    where decision.project_id = public.current_report_worker_project_id()
      and decision.decided_by = profiles.id
  )
  or exists (
    select 1 from public.threads as thread
    where thread.project_id = public.current_report_worker_project_id()
      and (thread.created_by = profiles.id or thread.resolved_by = profiles.id)
  )
  or exists (
    select 1
    from public.thread_messages as message
    join public.threads as thread on thread.id = message.thread_id
    where thread.project_id = public.current_report_worker_project_id()
      and message.author_id = profiles.id
  )
  or exists (
    select 1
    from public.annotations as annotation
    join public.threads as thread on thread.id = annotation.thread_id
    where thread.project_id = public.current_report_worker_project_id()
      and annotation.created_by = profiles.id
  )
  or exists (
    select 1 from public.thread_title_changes as title_change
    where title_change.project_id = public.current_report_worker_project_id()
      and title_change.changed_by = profiles.id
  )
  or exists (
    select 1
    from public.checkins as checkin
    join public.checkin_files as member on member.checkin_id = checkin.id
    join public.file_versions as version on version.id = member.file_version_id
    join public.files as file on file.id = version.file_id
    where file.project_id = public.current_report_worker_project_id()
      and checkin.checked_in_by = profiles.id
  )
  or exists (
    select 1 from public.projects as project
    where project.id = public.current_report_worker_project_id()
      and project.created_by = profiles.id
  )
  or exists (
    select 1 from public.report_runs as report
    where report.project_id = public.current_report_worker_project_id()
      and report.requested_by_user_id = profiles.id
  )
  or exists (
    select 1 from public.project_audit_events as audit
    where audit.project_id = public.current_report_worker_project_id()
      and (audit.actor_user_id = profiles.id or audit.initiated_by_user_id = profiles.id)
  )
);

grant select on table public.parts, public.nodes, public.checkins, public.checkin_files
to report_worker;

create policy parts_report_worker_select on public.parts
for select to report_worker
using (project_id = public.current_report_worker_project_id());

create policy nodes_report_worker_select on public.nodes
for select to report_worker
using (
  exists (
    select 1
    from public.parts as part
    where part.org_id = nodes.org_id
      and part.id = nodes.part_id
      and part.project_id = public.current_report_worker_project_id()
  )
);

create policy checkins_report_worker_select on public.checkins
for select to report_worker
using (
  exists (
    select 1
    from public.checkin_files as member
    join public.file_versions as version on version.id = member.file_version_id
    join public.files as file on file.id = version.file_id
    where member.checkin_id = checkins.id
      and file.project_id = public.current_report_worker_project_id()
  )
);

create policy checkin_files_report_worker_select on public.checkin_files
for select to report_worker
using (
  exists (
    select 1
    from public.file_versions as version
    join public.files as file on file.id = version.file_id
    where version.id = checkin_files.file_version_id
      and file.project_id = public.current_report_worker_project_id()
  )
);

drop table public.revision_set_files;
drop table public.revision_sets;
drop type if exists public.revision_set_status;

drop function if exists private.lock_revision_set_lifecycle_scope(uuid);
drop function if exists public.assert_revision_set_accepts_member_mutations(uuid);
drop function if exists public.audit_revision_set_file_insert();
drop function if exists public.audit_revision_set_insert();
drop function if exists public.prevent_duplicate_revision_set_file_lineage();
drop function if exists public.prevent_in_review_revision_set_mutation();
drop function if exists public.revision_set_accepts_member_mutations(uuid);
drop function if exists public.validate_review_session_submission_membership();
