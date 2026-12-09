
-- Ticket 12: governed Change Requests authorize one exact Change before CAD
-- checkout.  The Change node is created first so request history remains part
-- of the immutable Part lineage even when a request is rejected or withdrawn.

alter table public.parts
  add constraint parts_org_id_id_project_id_key
  unique (org_id, id, project_id);

create table public.change_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  part_id uuid not null,
  change_id uuid not null,
  change_kind text generated always as ('change'::text) stored,
  based_on_release_id uuid,
  based_on_release_kind text generated always as ('release'::text) stored,
  state text not null default 'draft',
  problem text not null,
  proposal text not null,
  change_class text not null,
  part_number text,
  filed_by uuid not null,
  submitted_at timestamptz,
  approved_at timestamptz,
  rejected_at timestamptz,
  withdrawn_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint change_requests_org_id_id_key unique (org_id, id),
  constraint change_requests_org_id_id_change_id_key
    unique (org_id, id, change_id),
  constraint change_requests_state_valid check (
    state in ('draft', 'submitted', 'approved', 'rejected', 'withdrawn')
  ),
  constraint change_requests_problem_nonempty check (
    btrim(problem) <> '' and char_length(problem) <= 4000
  ),
  constraint change_requests_proposal_nonempty check (
    btrim(proposal) <> '' and char_length(proposal) <= 4000
  ),
  constraint change_requests_change_class_valid check (
    change_class in ('iteration', 'minor', 'major')
  ),
  constraint change_requests_part_number_valid check (
    (
      change_class = 'major'
      and part_number is not null
      and btrim(part_number) <> ''
      and char_length(btrim(part_number)) <= 128
    )
    or (change_class in ('iteration', 'minor') and part_number is null)
  ),
  constraint change_requests_state_timestamps_consistent check (
    (
      state = 'draft'
      and submitted_at is null
      and approved_at is null
      and rejected_at is null
      and withdrawn_at is null
    )
    or (
      state = 'submitted'
      and submitted_at is not null
      and approved_at is null
      and rejected_at is null
      and withdrawn_at is null
    )
    or (
      state = 'approved'
      and submitted_at is not null
      and approved_at is not null
      and rejected_at is null
      and withdrawn_at is null
    )
    or (
      state = 'rejected'
      and submitted_at is not null
      and approved_at is null
      and rejected_at is not null
      and withdrawn_at is null
    )
    or (
      state = 'withdrawn'
      and withdrawn_at is not null
      and rejected_at is null
    )
  ),
  constraint change_requests_deletion_consistent check (
    (deleted_at is null and deleted_by is null)
    or (
      deleted_at is not null
      and deleted_by is not null
      and state in ('rejected', 'withdrawn')
    )
  ),
  constraint change_requests_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint change_requests_project_id_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint change_requests_part_project_fkey
    foreign key (org_id, part_id, project_id)
    references public.parts (org_id, id, project_id) on delete cascade,
  constraint change_requests_change_same_part_fkey
    foreign key (change_id, part_id, change_kind)
    references public.nodes (id, part_id, kind) on delete cascade,
  constraint change_requests_change_org_fkey
    foreign key (org_id, change_id, change_kind)
    references public.nodes (org_id, id, kind) on delete cascade,
  constraint change_requests_base_same_part_fkey
    foreign key (based_on_release_id, part_id, based_on_release_kind)
    references public.nodes (id, part_id, kind),
  constraint change_requests_filed_by_fkey
    foreign key (filed_by) references auth.users (id),
  constraint change_requests_deleted_by_fkey
    foreign key (deleted_by) references auth.users (id)
);

create unique index change_requests_active_change_unique
  on public.change_requests (change_id)
  where deleted_at is null and state in ('draft', 'submitted', 'approved');

create index change_requests_org_part_created_idx
  on public.change_requests (org_id, part_id, created_at, id)
  where deleted_at is null;

create index change_requests_project_state_idx
  on public.change_requests (org_id, project_id, state)
  where deleted_at is null;

create table public.change_request_approvers (
  org_id uuid not null,
  request_id uuid not null,
  user_id uuid not null,
  added_by uuid not null,
  added_at timestamptz not null default now(),
  approved_at timestamptz,
  constraint change_request_approvers_pkey primary key (request_id, user_id),
  constraint change_request_approvers_org_request_user_key
    unique (org_id, request_id, user_id),
  constraint change_request_approvers_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint change_request_approvers_request_fkey
    foreign key (org_id, request_id)
    references public.change_requests (org_id, id) on delete cascade,
  constraint change_request_approvers_user_id_fkey
    foreign key (user_id) references auth.users (id),
  constraint change_request_approvers_added_by_fkey
    foreign key (added_by) references auth.users (id)
);

create index change_request_approvers_org_user_idx
  on public.change_request_approvers (org_id, user_id, request_id);

-- A request may be inserted before its approver rows inside one command, but
-- the transaction may never commit an empty required set or a false unanimous
-- approval.  The deferred checks also protect future writers outside the API.
create function private.enforce_change_request_approval_set()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request_id uuid;
  v_request public.change_requests%rowtype;
  v_required_count integer;
  v_unsigned_count integer;
begin
  if tg_table_name = 'change_requests' then
    v_request_id := case when tg_op = 'DELETE' then old.id else new.id end;
  else
    v_request_id := case
      when tg_op = 'DELETE' then old.request_id
      else new.request_id
    end;
  end if;

  select * into v_request
  from public.change_requests
  where id = v_request_id;

  if v_request.id is null or v_request.deleted_at is not null then
    return null;
  end if;

  select count(*), count(*) filter (where approved_at is null)
    into v_required_count, v_unsigned_count
  from public.change_request_approvers
  where request_id = v_request.id;

  if v_required_count = 0 then
    raise check_violation using
      message = 'A Change Request requires at least one approver',
      constraint = 'change_requests_approver_required';
  end if;

  if v_request.state = 'draft' and v_unsigned_count <> v_required_count then
    raise check_violation using
      message = 'A draft Change Request cannot contain approval signatures',
      constraint = 'change_requests_draft_unsigned';
  end if;

  if v_request.state = 'approved' and v_unsigned_count <> 0 then
    raise check_violation using
      message = 'An approved Change Request requires every approver signature',
      constraint = 'change_requests_unanimous_approval';
  end if;

  if v_request.state in ('draft', 'submitted') and v_unsigned_count = 0 then
    raise check_violation using
      message = 'A unanimous Change Request must be in approved state',
      constraint = 'change_requests_unanimous_state';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_change_request_approval_set()
from public, anon, authenticated;

create function private.guard_change_request_approver_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request_state text;
  v_request_deleted_at timestamptz;
begin
  -- Referential cascades must remain able to erase the parent tenant graph.
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;

  select state, deleted_at
    into v_request_state, v_request_deleted_at
  from public.change_requests
  where id = case when tg_op = 'DELETE' then old.request_id else new.request_id end;

  if v_request_state in ('rejected', 'withdrawn')
     or v_request_deleted_at is not null then
    raise check_violation using
      message = 'Terminal Change Request approvers are immutable',
      constraint = 'change_request_approvers_terminal_immutable';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.guard_change_request_approver_mutation()
from public, anon, authenticated;

create constraint trigger change_requests_approval_set_complete
after insert or update on public.change_requests
deferrable initially deferred
for each row execute function private.enforce_change_request_approval_set();

create constraint trigger change_request_approvers_set_complete
after insert or update or delete on public.change_request_approvers
deferrable initially deferred
for each row execute function private.enforce_change_request_approval_set();

create trigger "02_change_request_state_guard"
before insert or update or delete on public.change_request_approvers
for each row execute function private.guard_change_request_approver_mutation();

-- A Major request can reserve a typed part number before a check-in exists.
-- The same row is completed with checkin_id during check-in, preserving one
-- org-wide active uniqueness rule for fast and governed paths.
alter table public.part_number_reservations
  alter column checkin_id drop not null,
  add column change_request_id uuid,
  add constraint part_number_reservations_request_same_change_fkey
    foreign key (org_id, change_request_id, change_id)
    references public.change_requests (org_id, id, change_id),
  add constraint part_number_reservations_provenance_required check (
    checkin_id is not null or change_request_id is not null
  );

create unique index part_number_reservations_change_request_unique
  on public.part_number_reservations (change_request_id)
  where change_request_id is not null;

create index part_number_reservations_org_request_idx
  on public.part_number_reservations (org_id, change_request_id)
  where change_request_id is not null;

comment on table public.change_requests is
  'A governed proposal that must authorize one exact Change before checkout.';
comment on table public.change_request_approvers is
  'The complete required-signature set for a Change Request.';
comment on column public.part_number_reservations.change_request_id is
  'Pre-check-in provenance for a part number reserved by a Major Change Request.';

alter table public.change_requests enable row level security;
alter table public.change_requests force row level security;
alter table public.change_request_approvers enable row level security;
alter table public.change_request_approvers force row level security;

create policy backend_tenant_access_v1 on public.change_requests
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.change_request_approvers
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.change_requests as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(change_requests.org_id)))
  with check ((select private.organization_is_operational(change_requests.org_id)));
create policy tenant_lifecycle_wall_v1 on public.change_request_approvers as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(change_request_approvers.org_id)))
  with check ((select private.organization_is_operational(change_request_approvers.org_id)));

create policy tenant_org_wall_v1 on public.change_requests as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.change_request_approvers as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create trigger "00_tenant_org_guard"
before insert or update on public.change_requests
for each row execute function private.enforce_tenant_identity();
create trigger "00_tenant_org_guard"
before insert or update on public.change_request_approvers
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.change_requests
for each row execute function private.enforce_current_tenant_write();
create trigger "01_current_tenant_write_guard"
before insert or update on public.change_request_approvers
for each row execute function private.enforce_current_tenant_write();

create trigger set_change_requests_updated_at
before update on public.change_requests
for each row execute function public.set_updated_at();

revoke all on table public.change_requests
from public, anon, authenticated, app_request_executor, app_runtime;
revoke all on table public.change_request_approvers
from public, anon, authenticated, app_request_executor, app_runtime;

grant select, insert, update on table public.change_requests
to app_request_executor;
grant select, insert, update, delete on table public.change_request_approvers
to app_request_executor;
grant select on table public.change_requests to app_runtime;
grant select on table public.change_request_approvers to app_runtime;
