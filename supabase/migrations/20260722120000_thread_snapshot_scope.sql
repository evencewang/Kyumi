-- A comment created while inspecting a saved Part file belongs to that exact
-- immutable Check-in, even when another Check-in reuses the same file version.

alter table public.threads
  add column part_id uuid,
  add column checkin_id uuid,
  add constraint threads_snapshot_scope_pair
    check (num_nonnulls(part_id, checkin_id) in (0, 2)),
  add constraint threads_snapshot_scope_excludes_review
    check (review_session_id is null or part_id is null),
  add constraint threads_part_id_fkey
    foreign key (org_id, part_id)
    references public.parts (org_id, id) on delete cascade,
  add constraint threads_checkin_id_fkey
    foreign key (org_id, checkin_id)
    references public.checkins (org_id, id) on delete cascade;

comment on column public.threads.part_id is
  'Immutable Part identity for comments bound to a saved Check-in snapshot; null for loose-file and review comments.';
comment on column public.threads.checkin_id is
  'Immutable Check-in identity paired with part_id; the referenced file_version_id must belong to this snapshot.';

create index threads_snapshot_scope_idx
  on public.threads (org_id, part_id, checkin_id, file_version_id)
  where part_id is not null;

create function private.enforce_thread_snapshot_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  snapshot_project_id uuid;
begin
  if new.part_id is null and new.checkin_id is null then
    return new;
  end if;

  select part.project_id
  into snapshot_project_id
  from public.parts as part
  join public.nodes as node
    on node.org_id = part.org_id
   and node.part_id = part.id
  join public.checkins as checkin
    on checkin.org_id = node.org_id
   and checkin.node_id = node.id
  join public.checkin_files as snapshot_file
    on snapshot_file.org_id = checkin.org_id
   and snapshot_file.checkin_id = checkin.id
  where part.org_id = new.org_id
    and part.id = new.part_id
    and checkin.id = new.checkin_id
    and snapshot_file.file_version_id = new.file_version_id;

  if snapshot_project_id is null then
    raise foreign_key_violation using
      message = 'Thread snapshot scope must name a Check-in file in the selected Part',
      constraint = 'threads_snapshot_file_identity';
  end if;
  if snapshot_project_id is distinct from new.project_id then
    raise foreign_key_violation using
      message = 'Thread snapshot scope crosses project boundaries',
      constraint = 'threads_snapshot_project_identity';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_thread_snapshot_scope()
from public, anon, authenticated;

create trigger threads_validate_snapshot_scope
before insert or update of org_id, project_id, file_version_id, part_id, checkin_id
on public.threads
for each row execute function private.enforce_thread_snapshot_scope();

drop trigger "00_tenant_org_guard" on public.threads;
create trigger "00_tenant_org_guard"
before insert or update on public.threads
for each row execute function private.enforce_tenant_identity(
  'projects', 'project_id', 'id',
  'review_sessions', 'review_session_id', 'id',
  'file_versions', 'file_version_id', 'id',
  'parts', 'part_id', 'id',
  'checkins', 'checkin_id', 'id'
);

create or replace function private.prevent_thread_identity_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_trigger_depth() > 1
    and old.review_session_id is not null
    and new.review_session_id is null
    and new.id is not distinct from old.id
    and new.project_id is not distinct from old.project_id
    and new.file_version_id is not distinct from old.file_version_id
    and new.part_id is not distinct from old.part_id
    and new.checkin_id is not distinct from old.checkin_id
    and new.created_by is not distinct from old.created_by
    and new.thread_type is not distinct from old.thread_type
    and new.client_operation_id is not distinct from old.client_operation_id
  then
    return new;
  end if;

  if new.id is distinct from old.id
    or new.project_id is distinct from old.project_id
    or new.file_version_id is distinct from old.file_version_id
    or new.review_session_id is distinct from old.review_session_id
    or new.part_id is distinct from old.part_id
    or new.checkin_id is distinct from old.checkin_id
    or new.created_by is distinct from old.created_by
    or new.thread_type is distinct from old.thread_type
    or new.client_operation_id is distinct from old.client_operation_id
  then
    raise exception 'Thread identity is immutable';
  end if;
  return new;
end;
$$;

drop trigger threads_identity_immutable on public.threads;
create trigger threads_identity_immutable
before update of id, project_id, file_version_id, review_session_id, part_id,
  checkin_id, created_by, thread_type, client_operation_id
on public.threads
for each row execute function private.prevent_thread_identity_changes();
