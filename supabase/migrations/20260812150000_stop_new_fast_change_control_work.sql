-- Expansion boundary for governed-only Change control.
--
-- This intentionally does not convert or clear existing work. Operators may
-- complete a Fast checkout through the legacy deployment, or explicitly
-- abandon/withdraw it, before the coordinated contraction below.

alter table public.projects
  alter column flow_mode set default 'governed';

update public.projects
set flow_mode = 'governed',
    updated_at = now()
where flow_mode = 'fast'
  and not exists (
    select 1
    from public.nodes as change
    join public.parts as part
      on part.org_id = change.org_id
     and part.id = change.part_id
    where part.project_id = projects.id
      and change.kind = 'change'
      and change.path = 'fast'
      and change.change_state not in (
        'request_rejected', 'withdrawn', 'abandoned', 'released', 'superseded'
      )
  )
  and not exists (
    select 1
    from public.product_structure_operations as operation
    where operation.org_id = projects.org_id
      and operation.project_id = projects.id
      and operation.captured_flow_mode = 'fast'
      and operation.state = 'pending'
  );

create or replace function private.reject_new_fast_project_mode()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.flow_mode <> 'governed' then
    raise exception 'New Fast project work is retired'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.reject_new_fast_project_mode()
from public, anon, authenticated;

create trigger governed_only_project_mode
before insert or update of flow_mode on public.projects
for each row execute function private.reject_new_fast_project_mode();

create or replace function private.reject_new_fast_change()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.kind = 'change'
     and new.path = 'fast'
     and (tg_op = 'INSERT' or old.path is distinct from new.path) then
    raise exception 'New Fast Part Changes are retired'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.reject_new_fast_change()
from public, anon, authenticated;

create trigger governed_only_new_part_changes
before insert or update of path on public.nodes
for each row execute function private.reject_new_fast_change();

create or replace function private.reject_new_fast_structure_operation()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.captured_flow_mode = 'fast' then
    raise exception 'New Fast Product Structure operations are retired'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.reject_new_fast_structure_operation()
from public, anon, authenticated;

create trigger governed_only_new_structure_operations
before insert on public.product_structure_operations
for each row execute function private.reject_new_fast_structure_operation();

-- Old clients could bypass the normalized executor through the legacy
-- create-with-parent and immediate restructure adapters. New governed clients
-- create definitions unplaced and insert pending structural requests, so these
-- two shapes distinguish the retired entry points without blocking approval
-- finalization or definition-only creation.
create or replace function private.reject_legacy_immediate_structure_write()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if tg_table_name = 'parts' and new.parent_part_id is not null then
    raise exception 'Legacy create-with-parent is retired'
      using errcode = '23514';
  end if;
  if tg_table_name = 'structural_operations' and new.state <> 'pending' then
    raise exception 'Legacy immediate restructure is retired'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.reject_legacy_immediate_structure_write()
from public, anon, authenticated;

create trigger governed_only_new_placed_definitions
before insert on public.parts
for each row execute function private.reject_legacy_immediate_structure_write();

create trigger governed_only_new_structural_operations
before insert on public.structural_operations
for each row execute function private.reject_legacy_immediate_structure_write();

create or replace view private.governed_cutover_blockers as
select
  part.org_id,
  part.project_id,
  'fast_change'::text as blocker_kind,
  change.id as blocker_id,
  part.id as part_id,
  change.change_state as blocker_state
from public.nodes as change
join public.parts as part
  on part.org_id = change.org_id
 and part.id = change.part_id
where change.kind = 'change'
  and change.path = 'fast'
  and change.change_state not in (
    'request_rejected', 'withdrawn', 'abandoned', 'released', 'superseded'
  )
union all
select
  part.org_id,
  part.project_id,
  'fast_checkout'::text,
  part.lock_change_id,
  part.id,
  change.change_state
from public.parts as part
join public.nodes as change
  on change.org_id = part.org_id
 and change.id = part.lock_change_id
where part.lock_change_id is not null
  and change.path = 'fast'
union all
select
  operation.org_id,
  operation.project_id,
  'fast_product_structure_operation'::text,
  operation.id,
  null::uuid,
  operation.state
from public.product_structure_operations as operation
where operation.captured_flow_mode = 'fast'
  and operation.state = 'pending';

revoke all on private.governed_cutover_blockers from public, anon, authenticated;
