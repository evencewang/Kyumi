
-- Filing is submission. Preserve any local pre-cutover work by moving the
-- request and its governed Change node forward together before narrowing the
-- lifecycle. Historical submit receipts and audit events remain untouched.
update public.nodes as node
set change_state = 'request_submitted'
from public.change_requests as request
where request.change_id = node.id
  and request.state = 'draft'
  and node.change_state = 'draft';

update public.change_requests
set state = 'submitted',
    submitted_at = coalesce(submitted_at, created_at)
where state = 'draft';

alter table public.change_requests
  drop constraint change_requests_state_valid,
  drop constraint change_requests_state_timestamps_consistent;

alter table public.change_requests
  alter column state drop default,
  alter column submitted_at set not null;

alter table public.change_requests
  add constraint change_requests_state_valid check (
    state in ('submitted', 'approved', 'rejected', 'withdrawn')
  ),
  add constraint change_requests_state_timestamps_consistent check (
    (
      state = 'submitted'
      and approved_at is null
      and rejected_at is null
      and withdrawn_at is null
    )
    or (
      state = 'approved'
      and approved_at is not null
      and rejected_at is null
      and withdrawn_at is null
    )
    or (
      state = 'rejected'
      and approved_at is null
      and rejected_at is not null
      and withdrawn_at is null
    )
    or (
      state = 'withdrawn'
      and withdrawn_at is not null
      and rejected_at is null
    )
  );

drop index public.change_requests_active_change_unique;

create unique index change_requests_active_change_unique
  on public.change_requests (change_id)
  where deleted_at is null and state in ('submitted', 'approved');

create or replace function private.enforce_change_request_approval_set()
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

  if v_request.state = 'approved' and v_unsigned_count <> 0 then
    raise check_violation using
      message = 'An approved Change Request requires every approver signature',
      constraint = 'change_requests_unanimous_approval';
  end if;

  if v_request.state = 'submitted' and v_unsigned_count = 0 then
    raise check_violation using
      message = 'A unanimous Change Request must be in approved state',
      constraint = 'change_requests_unanimous_state';
  end if;

  return null;
end;
$$;

-- Generic fast-path Changes still use `draft`. Only a node that already backs
-- a Change Request is forbidden from remaining there.
create function private.enforce_change_request_node_not_draft()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_change_id uuid;
  v_request_id uuid;
  v_node_state text;
begin
  if tg_table_name = 'change_requests' then
    v_change_id := new.change_id;
  else
    v_change_id := new.id;
  end if;

  select request.id, node.change_state
    into v_request_id, v_node_state
  from public.change_requests as request
  join public.nodes as node on node.id = request.change_id
  where request.change_id = v_change_id
    and request.deleted_at is null;

  if v_request_id is not null and v_node_state = 'draft' then
    raise check_violation using
      message = 'A Change Request node must be submitted when the request is filed',
      constraint = 'change_request_nodes_not_draft';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_change_request_node_not_draft()
from public, anon, authenticated;

create constraint trigger change_requests_node_not_draft
after insert or update on public.change_requests
deferrable initially deferred
for each row execute function private.enforce_change_request_node_not_draft();

create constraint trigger change_request_nodes_not_draft
after insert or update on public.nodes
deferrable initially deferred
for each row
when (new.kind = 'change' and new.change_state = 'draft')
execute function private.enforce_change_request_node_not_draft();
