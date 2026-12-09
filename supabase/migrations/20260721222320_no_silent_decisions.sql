-- Roles describe what a file is. Representation is a separate, explicit
-- pointer on the live Part and on each immutable Check-in snapshot.
alter table public.parts
  add column name text,
  add column representative_file_id uuid;

alter table public.checkins
  add column representative_file_version_id uuid;

-- Capture the old role-based representative before narrowing the role domain.
update public.parts as part
set representative_file_id = member.file_id
from public.part_members as member
where member.org_id = part.org_id
  and member.part_id = part.id
  and member.role = 'primary';

update public.checkins as checkin
set representative_file_version_id = snapshot.file_version_id
from public.checkin_files as snapshot
where snapshot.org_id = checkin.org_id
  and snapshot.checkin_id = checkin.id
  and snapshot.role = 'primary';

update public.parts as part
set name = nullif(
  btrim(regexp_replace(file.name, '\.[^.]+$', '')),
  ''
)
from public.files as file
where file.org_id = part.org_id
  and file.id = part.representative_file_id;

do $$
begin
  if exists (
    select 1
    from public.parts
    where representative_file_id is null or name is null
  ) then
    raise check_violation using
      message = 'Every existing Part must have one evidenced representative and name before migration',
      constraint = 'parts_representative_backfill_complete';
  end if;

  if exists (
    select 1
    from public.checkins
    where representative_file_version_id is null
  ) then
    raise check_violation using
      message = 'Every existing Check-in must have one representative snapshot before migration',
      constraint = 'checkins_representative_backfill_complete';
  end if;
end;
$$;

-- Convert the former consequence-role using hard file-type evidence.
update public.part_members as member
set role = case file.file_type
  when 'cad' then 'model'
  when 'pdf' then 'drawing'
  when 'image' then 'drawing'
  else 'other'
end
from public.files as file
where file.org_id = member.org_id
  and file.id = member.file_id
  and member.role = 'primary';

update public.checkin_files as snapshot
set role = case file.file_type
  when 'cad' then 'model'
  when 'pdf' then 'drawing'
  when 'image' then 'drawing'
  else 'other'
end
from public.file_versions as version
join public.files as file
  on file.org_id = version.org_id and file.id = version.file_id
where version.org_id = snapshot.org_id
  and version.id = snapshot.file_version_id
  and snapshot.role = 'primary';

drop index public.part_members_one_primary_per_part;
drop index public.checkin_files_one_primary_per_checkin;

alter table public.part_members
  drop constraint part_members_role_valid,
  add constraint part_members_role_valid
    check (role in ('model', 'drawing', 'other'));

alter table public.checkin_files
  drop constraint checkin_files_role_valid,
  add constraint checkin_files_role_valid
    check (role in ('model', 'drawing', 'other'));

alter table public.parts
  alter column name set not null,
  alter column representative_file_id set not null,
  add constraint parts_name_nonempty check (btrim(name) <> ''),
  add constraint parts_representative_member_fkey
    foreign key (id, representative_file_id)
    references public.part_members (part_id, file_id)
    deferrable initially deferred;

alter table public.checkins
  alter column representative_file_version_id set not null,
  add constraint checkins_representative_fileset_fkey
    foreign key (id, representative_file_version_id)
    references public.checkin_files (checkin_id, file_version_id)
    deferrable initially deferred;

create index parts_representative_file_idx
  on public.parts (representative_file_id);

create index checkins_representative_file_version_idx
  on public.checkins (representative_file_version_id);

comment on column public.parts.name is
  'User-editable Part identity. Initially inferred from the founding file name stem.';
comment on column public.parts.representative_file_id is
  'Current member chosen to represent this Part on tree and preview surfaces; independent of member role.';
comment on column public.checkins.representative_file_version_id is
  'Immutable fileset member chosen to represent the Part at this Check-in.';

-- Stored placeholders become null. Display identities are composed at the UI
-- boundary from evidence such as Part name, note, author, and date.
update public.nodes
set label = null
where (kind = 'change' and btrim(label) in ('New change', 'Governed change'))
   or (kind = 'release' and label ~ '^Iteration [0-9]+$');

update public.review_sessions
set title = null
where btrim(title) = 'Change review';

update public.projects
set name = null
where btrim(name) = 'Untitled project';

alter table public.nodes alter column label drop not null;
alter table public.review_sessions alter column title drop not null;
alter table public.projects alter column name drop not null;

-- The complete fileset remains deferred so a Check-in and its files can be
-- assembled in either insert order inside one transaction.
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
  v_part_representative_file_id uuid;
  v_snapshot_representative_file_id uuid;
  v_expected_count integer;
  v_actual_count integer;
begin
  if tg_table_name = 'checkins' then
    if tg_op = 'UPDATE'
      and new.node_id is not distinct from old.node_id
      and new.representative_file_version_id is not distinct from old.representative_file_version_id
    then
      return null;
    end if;
    v_checkin_id := coalesce(new.id, old.id);
  else
    v_checkin_id := coalesce(new.checkin_id, old.checkin_id);
  end if;

  select
    checkin.org_id,
    node.part_id,
    part.representative_file_id,
    representative_file.file_id
  into
    v_org_id,
    v_part_id,
    v_part_representative_file_id,
    v_snapshot_representative_file_id
  from public.checkins as checkin
  join public.nodes as node
    on node.org_id = checkin.org_id and node.id = checkin.node_id
  join public.parts as part
    on part.org_id = node.org_id and part.id = node.part_id
  left join public.file_versions as representative_file
    on representative_file.org_id = checkin.org_id
   and representative_file.id = checkin.representative_file_version_id
  where checkin.id = v_checkin_id;

  -- Cascading tenant deletion may remove the owning Check-in first.
  if not found then
    return null;
  end if;

  select count(*)::integer
  into v_expected_count
  from public.part_members as member
  where member.org_id = v_org_id and member.part_id = v_part_id;

  select count(*)::integer
  into v_actual_count
  from public.checkin_files as snapshot
  where snapshot.org_id = v_org_id and snapshot.checkin_id = v_checkin_id;

  if v_part_representative_file_id is distinct from v_snapshot_representative_file_id then
    raise check_violation using
      message = 'The Check-in representative must snapshot the Part representative',
      constraint = 'checkin_representative_matches_part';
  end if;

  if v_expected_count = 0
    or v_actual_count <> v_expected_count
    or exists (
      select 1
      from public.part_members as member
      where member.org_id = v_org_id
        and member.part_id = v_part_id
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

-- Re-check every existing baseline against the new explicit pointers. The
-- historical baseline migration ran before this schema existed, so this is its
-- representative-aware successor precondition.
do $$
begin
  if exists (
    select 1
    from public.parts as part
    join public.nodes as release
      on release.org_id = part.org_id
     and release.id = part.current_release_id
    join public.checkins as checkin
      on checkin.org_id = release.org_id
     and checkin.id = release.promoted_checkin_id
    join public.file_versions as version
      on version.org_id = checkin.org_id
     and version.id = checkin.representative_file_version_id
    where release.kind = 'release'
      and release.parent_id is null
      and version.file_id <> part.representative_file_id
  ) then
    raise check_violation using
      message = 'An Initial Release must snapshot its Part representative',
      constraint = 'baseline_representative_mismatch';
  end if;
end;
$$;
