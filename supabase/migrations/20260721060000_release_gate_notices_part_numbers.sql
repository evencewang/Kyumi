
-- Ticket 13: a governed Release is valid only when it preserves the exact
-- accepted Check-in review that authorized it.  The Release Notice is an
-- immutable announcement attached to that Release and delivered by a
-- disclosure-safe project event.

alter table public.review_decisions
  add constraint review_decisions_release_notice_identity_key
  unique (org_id, id, review_session_id, checkin_id);

alter table public.nodes
  add constraint nodes_release_notice_identity_key
  unique (org_id, id, promoted_checkin_id);

create table public.release_notices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  part_id uuid not null,
  release_id uuid not null,
  release_kind text generated always as ('release'::text) stored,
  change_id uuid not null,
  change_kind text generated always as ('change'::text) stored,
  promoted_checkin_id uuid not null,
  review_session_id uuid not null,
  review_decision_id uuid not null,
  review_decided_at timestamptz not null,
  cut_in_date date,
  disposition_note text not null,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint release_notices_org_id_id_key unique (org_id, id),
  constraint release_notices_release_id_key unique (release_id),
  constraint release_notices_disposition_note_nonempty check (
    btrim(disposition_note) <> ''
    and char_length(disposition_note) <= 4000
  ),
  constraint release_notices_disposition_note_trimmed check (
    disposition_note = btrim(disposition_note)
  ),
  constraint release_notices_org_id_fkey
    foreign key (org_id)
    references public.organizations (id)
    on delete cascade,
  constraint release_notices_part_project_fkey
    foreign key (org_id, part_id, project_id)
    references public.parts (org_id, id, project_id)
    on delete cascade,
  constraint release_notices_release_same_part_fkey
    foreign key (release_id, part_id, release_kind)
    references public.nodes (id, part_id, kind)
    on delete cascade,
  constraint release_notices_release_org_fkey
    foreign key (org_id, release_id, release_kind)
    references public.nodes (org_id, id, kind)
    on delete cascade,
  constraint release_notices_release_checkin_fkey
    foreign key (org_id, release_id, promoted_checkin_id)
    references public.nodes (org_id, id, promoted_checkin_id),
  constraint release_notices_change_same_part_fkey
    foreign key (change_id, part_id, change_kind)
    references public.nodes (id, part_id, kind),
  constraint release_notices_change_org_fkey
    foreign key (org_id, change_id, change_kind)
    references public.nodes (org_id, id, kind),
  constraint release_notices_checkin_fkey
    foreign key (org_id, promoted_checkin_id)
    references public.checkins (org_id, id),
  constraint release_notices_review_session_fkey
    foreign key (org_id, review_session_id, promoted_checkin_id)
    references public.review_sessions (org_id, id, checkin_id),
  constraint release_notices_review_decision_fkey
    foreign key (
      org_id,
      review_decision_id,
      review_session_id,
      promoted_checkin_id
    ) references public.review_decisions (
      org_id,
      id,
      review_session_id,
      checkin_id
    ),
  constraint release_notices_created_by_fkey
    foreign key (created_by) references auth.users (id)
);

create index release_notices_org_part_created_idx
  on public.release_notices (org_id, part_id, created_at, id);

create function private.validate_release_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_release_checkin_id uuid;
  v_change_id uuid;
  v_decision_outcome public.review_decision_outcome;
  v_decided_at timestamptz;
begin
  select promoted_checkin_id
    into v_release_checkin_id
  from public.nodes
  where org_id = new.org_id
    and id = new.release_id
    and part_id = new.part_id
    and kind = 'release';

  select node_id
    into v_change_id
  from public.checkins
  where org_id = new.org_id
    and id = new.promoted_checkin_id;

  select outcome, decided_at
    into v_decision_outcome, v_decided_at
  from public.review_decisions
  where org_id = new.org_id
    and id = new.review_decision_id
    and review_session_id = new.review_session_id
    and checkin_id = new.promoted_checkin_id;

  if v_release_checkin_id is distinct from new.promoted_checkin_id
     or v_change_id is distinct from new.change_id
     or v_decision_outcome is distinct from 'accepted'::public.review_decision_outcome
     or v_decided_at is distinct from new.review_decided_at then
    raise check_violation using
      message = 'A Release Notice requires the exact accepted promoted Check-in review',
      constraint = 'release_notices_accepted_review_required';
  end if;

  return new;
end;
$$;

revoke all on function private.validate_release_notice()
from public, anon, authenticated;

create function private.guard_release_notice_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise check_violation using
    message = 'Release Notices are immutable',
    constraint = 'release_notices_immutable';
end;
$$;

revoke all on function private.guard_release_notice_immutable()
from public, anon, authenticated;

create trigger "00_tenant_org_guard"
before insert or update on public.release_notices
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.release_notices
for each row execute function private.enforce_current_tenant_write();

create trigger "02_release_notice_valid"
before insert on public.release_notices
for each row execute function private.validate_release_notice();

create trigger "03_release_notice_immutable"
before update or delete on public.release_notices
for each row execute function private.guard_release_notice_immutable();

alter table public.release_notices enable row level security;
alter table public.release_notices force row level security;

create policy backend_tenant_access_v1 on public.release_notices
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.release_notices as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(release_notices.org_id)))
  with check ((select private.organization_is_operational(release_notices.org_id)));

create policy tenant_org_wall_v1 on public.release_notices as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

revoke all on table public.release_notices
from public, anon, authenticated, app_request_executor, app_runtime;

grant select, insert on table public.release_notices to app_request_executor;
grant select on table public.release_notices to app_runtime;

insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values (
  'release-notice.created.v1',
  1,
  'project',
  'files.read',
  '{part_id,release_id,notice_id}',
  1024
)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;

comment on table public.release_notices is
  'Immutable announcement and accepted-review provenance for one governed Release.';
comment on column public.release_notices.cut_in_date is
  'Optional date-only manufacturing cut-in; serial-number effectivity is outside this model.';
