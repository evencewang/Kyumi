-- Part membership is a peer fileset. File kind remains stored on membership
-- and Check-in rows so historical snapshots are self-describing, but it is
-- derived by the backend from files.file_type rather than chosen by a client.

do $$
declare
  v_part_id uuid;
begin
  select part.id
  into v_part_id
  from public.parts as part
  where part.kind = 'part'
    and part.deleted_at is null
    and not exists (
      select 1
      from public.part_members as member
      join public.files as file
        on file.org_id = member.org_id
       and file.id = member.file_id
      where member.org_id = part.org_id
        and member.part_id = part.id
        and file.deleted_at is null
    )
  order by part.id
  limit 1;

  if v_part_id is not null then
    raise check_violation using
      message = 'Cannot simplify Part filesets while a live leaf has no files',
      detail = format('Offending Part: %s', v_part_id),
      constraint = 'parts_live_leaf_has_member_preflight';
  end if;

end;
$$;

-- Historical snapshots intentionally survive later membership changes. Drop
-- the live-membership guards while normalizing those immutable rows, then
-- recreate the guards before accepting new writes.
drop trigger checkins_fileset_complete on public.checkins;
drop trigger checkin_files_fileset_complete on public.checkin_files;
drop trigger "01_checkin_file_membership_guard" on public.checkin_files;

update public.part_members as member
set role = case file.file_type
  when 'cad' then 'model'
  when 'pdf' then 'drawing'
  when 'image' then 'drawing'
end
from public.files as file
where file.org_id = member.org_id
  and file.id = member.file_id
  and file.file_type in ('cad', 'pdf', 'image')
  and member.role is distinct from case file.file_type
    when 'cad' then 'model'
    when 'pdf' then 'drawing'
    when 'image' then 'drawing'
  end;

update public.checkin_files as snapshot
set role = case file.file_type
  when 'cad' then 'model'
  when 'pdf' then 'drawing'
  when 'image' then 'drawing'
end
from public.file_versions as version
join public.files as file
  on file.org_id = version.org_id
 and file.id = version.file_id
where version.org_id = snapshot.org_id
  and version.id = snapshot.file_version_id
  and file.file_type in ('cad', 'pdf', 'image')
  and snapshot.role is distinct from case file.file_type
    when 'cad' then 'model'
    when 'pdf' then 'drawing'
    when 'image' then 'drawing'
  end;

alter table public.part_members
  drop constraint part_members_role_valid,
  add constraint part_members_role_valid check (role in ('model', 'drawing'));

alter table public.checkin_files
  drop constraint checkin_files_role_valid,
  add constraint checkin_files_role_valid check (role in ('model', 'drawing'));

-- Check-in completeness is still a deferred invariant because a Check-in and
-- its files are assembled inside one transaction. It now verifies only the
-- complete immutable peer fileset and its derived roles.
create or replace function private.enforce_checkin_fileset_complete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_checkin_id uuid;
  v_org_id uuid;
  v_part_id uuid;
  v_expected_count integer;
  v_actual_count integer;
begin
  if tg_table_name = 'checkins' then
    if tg_op = 'UPDATE' and new.node_id is not distinct from old.node_id then
      return null;
    end if;
    v_checkin_id := coalesce(new.id, old.id);
  else
    v_checkin_id := coalesce(new.checkin_id, old.checkin_id);
  end if;

  select checkin.org_id, node.part_id
  into v_org_id, v_part_id
  from public.checkins as checkin
  join public.nodes as node
    on node.org_id = checkin.org_id
   and node.id = checkin.node_id
  where checkin.id = v_checkin_id;

  -- Cascading tenant deletion may remove the owning Check-in first.
  if not found then
    return null;
  end if;

  select count(*)::integer
  into v_expected_count
  from public.part_members as member
  join public.files as file
    on file.org_id = member.org_id
   and file.id = member.file_id
  where member.org_id = v_org_id
    and member.part_id = v_part_id
    and file.deleted_at is null;

  select count(*)::integer
  into v_actual_count
  from public.checkin_files as snapshot
  where snapshot.org_id = v_org_id
    and snapshot.checkin_id = v_checkin_id;

  if v_expected_count = 0
    or v_actual_count <> v_expected_count
    or exists (
      select 1
      from public.part_members as member
      join public.files as file
        on file.org_id = member.org_id
       and file.id = member.file_id
      where member.org_id = v_org_id
        and member.part_id = v_part_id
        and file.deleted_at is null
        and not exists (
          select 1
          from public.checkin_files as snapshot
          join public.file_versions as version
            on version.org_id = snapshot.org_id
           and version.id = snapshot.file_version_id
          where snapshot.org_id = v_org_id
            and snapshot.checkin_id = v_checkin_id
            and version.file_id = member.file_id
            and snapshot.role = member.role
        )
    )
  then
    raise check_violation using
      message = 'A Check-in must snapshot every current Part member with matching file-kind roles',
      constraint = 'checkin_files_fileset_complete';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_checkin_fileset_complete()
from public, anon, authenticated;

create trigger "01_checkin_file_membership_guard"
before insert or update of org_id, checkin_id, file_version_id, role
on public.checkin_files
for each row execute function private.enforce_checkin_file_membership();

create constraint trigger checkins_fileset_complete
after insert or update on public.checkins
deferrable initially deferred
for each row execute function private.enforce_checkin_fileset_complete();

create constraint trigger checkin_files_fileset_complete
after insert or update or delete on public.checkin_files
deferrable initially deferred
for each row execute function private.enforce_checkin_fileset_complete();

alter table public.parts
  drop constraint parts_representative_file_leaf_only,
  drop constraint parts_representative_member_fkey;

alter table public.checkins
  drop constraint checkins_representative_fileset_fkey;

drop index public.parts_representative_file_idx;
drop index public.checkins_representative_file_version_idx;

alter table public.parts
  drop column representative_file_id;

alter table public.checkins
  drop column representative_file_version_id;

-- The representative membership FK used to imply that every live leaf Part
-- had a member. Preserve that real invariant directly, without inventing a
-- primary file. The deferred triggers allow Part creation and membership
-- replacement to remain atomic in either statement order.
create function private.enforce_live_leaf_part_has_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_part_id uuid;
  v_org_id uuid;
  v_old_part_id uuid;
  v_old_org_id uuid;
begin
  if tg_table_name = 'parts' then
    v_part_id := coalesce(new.id, old.id);
    v_org_id := coalesce(new.org_id, old.org_id);
  elsif tg_table_name = 'files' then
    v_org_id := coalesce(new.org_id, old.org_id);
    select member.part_id
    into v_part_id
    from public.part_members as member
    where member.org_id = v_org_id
      and member.file_id = coalesce(new.id, old.id);
    if not found then
      return null;
    end if;
  else
    v_part_id := coalesce(new.part_id, old.part_id);
    v_org_id := coalesce(new.org_id, old.org_id);
    if tg_op = 'UPDATE' and new.part_id is distinct from old.part_id then
      v_old_part_id := old.part_id;
      v_old_org_id := old.org_id;
    end if;
  end if;

  if exists (
    select 1
    from public.parts as part
    where part.org_id = v_org_id
      and part.id = v_part_id
      and part.kind = 'part'
      and part.deleted_at is null
  ) and not exists (
    select 1
    from public.part_members as member
    join public.files as file
      on file.org_id = member.org_id
     and file.id = member.file_id
    where member.org_id = v_org_id
      and member.part_id = v_part_id
      and file.deleted_at is null
  ) then
    raise check_violation using
      message = 'A live leaf Part must contain at least one file',
      constraint = 'parts_live_leaf_has_member';
  end if;

  if v_old_part_id is not null
    and exists (
      select 1
      from public.parts as part
      where part.org_id = v_old_org_id
        and part.id = v_old_part_id
        and part.kind = 'part'
        and part.deleted_at is null
    )
    and not exists (
      select 1
      from public.part_members as member
      join public.files as file
        on file.org_id = member.org_id
       and file.id = member.file_id
      where member.org_id = v_old_org_id
        and member.part_id = v_old_part_id
        and file.deleted_at is null
    )
  then
    raise check_violation using
      message = 'A live leaf Part must contain at least one file',
      constraint = 'parts_live_leaf_has_member';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_live_leaf_part_has_member()
from public, anon, authenticated;

-- New membership can only claim a live file. A later soft deletion retains
-- the row as historical authorization scope, while live fileset operations
-- consistently filter on files.deleted_at.
create function private.enforce_part_member_file_is_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1
  from public.files as file
  where file.org_id = new.org_id
    and file.id = new.file_id
    and file.deleted_at is null
  for update;

  if not found then
    raise check_violation using
      message = 'A Part member must reference a live file',
      constraint = 'part_members_file_is_live';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_part_member_file_is_live()
from public, anon, authenticated;

-- Serialize membership writers on the owning Part so two concurrent deletes
-- cannot each observe the other member and jointly empty the fileset.
create function private.lock_part_for_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform 1
    from public.parts as part
    where part.org_id = old.org_id
      and part.id = old.part_id
    for update;
  end if;

  if tg_op in ('INSERT', 'UPDATE')
    and (tg_op = 'INSERT' or (new.org_id, new.part_id) is distinct from (old.org_id, old.part_id))
  then
    perform 1
    from public.parts as part
    where part.org_id = new.org_id
      and part.id = new.part_id
    for update;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.lock_part_for_membership_change()
from public, anon, authenticated;

-- File deletion starts with the file row lock, so the backend acquires this
-- Part lock first. Keeping the DB-side lock as a backstop also serializes
-- direct writes before the deferred live-fileset check runs.
create function private.lock_part_for_file_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    perform 1
    from public.parts as part
    join public.part_members as member
      on member.org_id = part.org_id
     and member.part_id = part.id
    where member.org_id = new.org_id
      and member.file_id = new.id
    for update of part;
  end if;
  return new;
end;
$$;

revoke all on function private.lock_part_for_file_deletion()
from public, anon, authenticated;

create trigger "01_part_membership_parent_lock"
before insert or update or delete on public.part_members
for each row execute function private.lock_part_for_membership_change();

create trigger "02_part_member_file_live_guard"
before insert or update of org_id, file_id on public.part_members
for each row execute function private.enforce_part_member_file_is_live();

create trigger files_part_membership_parent_lock
before update of deleted_at on public.files
for each row execute function private.lock_part_for_file_deletion();

create constraint trigger parts_live_leaf_has_member
after insert or update on public.parts
deferrable initially deferred
for each row execute function private.enforce_live_leaf_part_has_member();

create constraint trigger part_members_live_leaf_has_member
after insert or update or delete on public.part_members
deferrable initially deferred
for each row execute function private.enforce_live_leaf_part_has_member();

create constraint trigger files_live_leaf_has_member
after update of deleted_at on public.files
deferrable initially deferred
for each row execute function private.enforce_live_leaf_part_has_member();

comment on function private.enforce_live_leaf_part_has_member() is
  'Deferred guard: every non-deleted leaf Part owns at least one peer file; assemblies own no files.';

comment on function private.lock_part_for_membership_change() is
  'Serializes Part membership writers so the deferred non-empty fileset invariant cannot suffer write skew.';

comment on function private.enforce_part_member_file_is_live() is
  'New Part membership can only claim a live file; retained rows preserve historical authorization scope after deletion.';

comment on function private.lock_part_for_file_deletion() is
  'Serializes deletions across one Part before the deferred non-empty live fileset check.';
