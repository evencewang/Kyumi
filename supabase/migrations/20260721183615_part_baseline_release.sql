-- Every Part starts with an immutable snapshot and one intentional root Release.
-- Check-ins normally belong to Changes; the system baseline is the sole case
-- where a Release owns its promoted snapshot directly.
alter table public.checkins
  drop constraint checkins_node_is_change_fkey;

drop index public.checkins_org_node_kind_idx;

alter table public.checkins
  drop column node_kind,
  add constraint checkins_node_fkey
    foreign key (org_id, node_id)
    references public.nodes (org_id, id) on delete cascade;

create index checkins_org_node_idx on public.checkins (org_id, node_id);

create or replace function private.enforce_release_promoted_checkin_part()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind <> 'release' or new.promoted_checkin_id is null then
    return new;
  end if;

  if not exists (
    select 1
    from public.checkins as checkin
    join public.nodes as owner
      on owner.org_id = checkin.org_id
     and owner.id = checkin.node_id
    where checkin.org_id = new.org_id
      and checkin.id = new.promoted_checkin_id
      and owner.part_id = new.part_id
      and (
        owner.kind = 'change'
        or (owner.kind = 'release' and owner.id = new.id)
      )
  ) then
    raise foreign_key_violation using
      message = 'A promoted check-in must belong to a Change on the same Part or to its Initial Release',
      constraint = 'nodes_promoted_checkin_same_part';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_release_promoted_checkin_part()
from public, anon, authenticated;

do $$
begin
  if exists (
    select 1
    from public.parts as part
    join public.projects as project
      on project.org_id = part.org_id and project.id = part.project_id
    where not exists (
      select 1
      from public.nodes as release
      where release.org_id = part.org_id
        and release.part_id = part.id
        and release.kind = 'release'
    )
      and (
        (
          select count(*)
          from public.part_members as member
          where member.org_id = part.org_id and member.part_id = part.id
        ) = 0
        or (
          select count(*)
          from public.part_members as member
          where member.org_id = part.org_id
            and member.part_id = part.id
            and member.role = 'primary'
        ) <> 1
        or exists (
          select 1
          from public.part_members as member
          left join public.files as file
            on file.org_id = member.org_id and file.id = member.file_id
          left join public.file_versions as version
            on version.org_id = file.org_id
           and version.file_id = file.id
           and version.id = file.current_version_id
          where member.org_id = part.org_id
            and member.part_id = part.id
            and (
              file.id is null
              or file.deleted_at is not null
              or version.id is null
              or version.content_hash is null
              or version.content_hash !~ '^[0-9a-f]{64}$'
            )
        )
        or coalesce(
          part.created_by,
          project.created_by,
          (
            select member.added_by
            from public.part_members as member
            where member.org_id = part.org_id
              and member.part_id = part.id
              and member.added_by is not null
            order by member.added_at, member.file_id
            limit 1
          ),
          (
            select version.uploaded_by
            from public.part_members as member
            join public.files as file
              on file.org_id = member.org_id and file.id = member.file_id
            join public.file_versions as version
              on version.org_id = file.org_id
             and version.file_id = file.id
             and version.id = file.current_version_id
            where member.org_id = part.org_id
              and member.part_id = part.id
              and version.uploaded_by is not null
            order by member.file_id
            limit 1
          )
        ) is null
      )
  ) then
    raise check_violation using
      message = 'A release-less Part must have a complete current fileset and an attributable actor before baseline backfill',
      constraint = 'parts_baseline_release_backfill_ready';
  end if;
end;
$$;

create temporary table part_baseline_release_backfill (
  part_id uuid primary key,
  org_id uuid not null,
  release_id uuid not null,
  checkin_id uuid not null,
  actor_user_id uuid not null,
  formed_at timestamptz not null
) on commit drop;

insert into part_baseline_release_backfill (
  part_id,
  org_id,
  release_id,
  checkin_id,
  actor_user_id,
  formed_at
)
select
  part.id,
  part.org_id,
  gen_random_uuid(),
  gen_random_uuid(),
  coalesce(
    part.created_by,
    project.created_by,
    (
      select member.added_by
      from public.part_members as member
      where member.org_id = part.org_id
        and member.part_id = part.id
        and member.added_by is not null
      order by member.added_at, member.file_id
      limit 1
    ),
    (
      select version.uploaded_by
      from public.part_members as member
      join public.files as file
        on file.org_id = member.org_id and file.id = member.file_id
      join public.file_versions as version
        on version.org_id = file.org_id
       and version.file_id = file.id
       and version.id = file.current_version_id
      where member.org_id = part.org_id
        and member.part_id = part.id
        and version.uploaded_by is not null
      order by member.file_id
      limit 1
    )
  ),
  greatest(
    part.created_at,
    coalesce(snapshot.latest_member_added_at, part.created_at),
    coalesce(snapshot.latest_version_created_at, part.created_at)
  )
from public.parts as part
join public.projects as project
  on project.org_id = part.org_id and project.id = part.project_id
cross join lateral (
  select
    max(member.added_at) as latest_member_added_at,
    max(version.created_at) as latest_version_created_at
  from public.part_members as member
  join public.files as file
    on file.org_id = member.org_id and file.id = member.file_id
  join public.file_versions as version
    on version.org_id = file.org_id
   and version.file_id = file.id
   and version.id = file.current_version_id
  where member.org_id = part.org_id
    and member.part_id = part.id
) as snapshot
where not exists (
  select 1
  from public.nodes as release
  where release.org_id = part.org_id
    and release.part_id = part.id
    and release.kind = 'release'
);

insert into public.nodes (
  id,
  org_id,
  part_id,
  kind,
  parent_id,
  label,
  revision_label,
  released_at,
  released_by,
  release_state,
  created_by,
  created_at,
  updated_at
)
select
  baseline.release_id,
  baseline.org_id,
  baseline.part_id,
  'release',
  null,
  'Initial release',
  'Rev A',
  baseline.formed_at,
  baseline.actor_user_id,
  'current',
  baseline.actor_user_id,
  baseline.formed_at,
  baseline.formed_at
from part_baseline_release_backfill as baseline;

insert into public.checkins (
  id,
  org_id,
  node_id,
  seq,
  checked_in_by,
  checked_in_at,
  note,
  change_class,
  proposed_part_number,
  mode_stamp,
  composite_hash
)
select
  baseline.checkin_id,
  baseline.org_id,
  baseline.release_id,
  1,
  baseline.actor_user_id,
  baseline.formed_at,
  'Part created from current files.',
  null,
  null,
  part.mode,
  (
    select encode(
      extensions.digest(
        convert_to(
          jsonb_agg(
            jsonb_build_object(
              'file_id', member.file_id::text,
              'file_version_id', version.id::text,
              'role', member.role,
              'content_hash', version.content_hash
            ) order by member.file_id
          )::text,
          'UTF8'
        ),
        'sha256'
      ),
      'hex'
    )
    from public.part_members as member
    join public.files as file
      on file.org_id = member.org_id and file.id = member.file_id
    join public.file_versions as version
      on version.org_id = file.org_id
     and version.file_id = file.id
     and version.id = file.current_version_id
    where member.org_id = baseline.org_id
      and member.part_id = baseline.part_id
  )
from part_baseline_release_backfill as baseline
join public.parts as part
  on part.org_id = baseline.org_id and part.id = baseline.part_id;

insert into public.checkin_files (
  org_id,
  checkin_id,
  file_version_id,
  role
)
select
  baseline.org_id,
  baseline.checkin_id,
  version.id,
  member.role
from part_baseline_release_backfill as baseline
join public.part_members as member
  on member.org_id = baseline.org_id and member.part_id = baseline.part_id
join public.files as file
  on file.org_id = member.org_id and file.id = member.file_id
join public.file_versions as version
  on version.org_id = file.org_id
 and version.file_id = file.id
 and version.id = file.current_version_id;

update public.nodes as release
set promoted_checkin_id = baseline.checkin_id,
    updated_at = greatest(release.updated_at, baseline.formed_at)
from part_baseline_release_backfill as baseline
where release.org_id = baseline.org_id
  and release.id = baseline.release_id;

update public.parts as part
set current_release_id = baseline.release_id,
    updated_at = greatest(part.updated_at, baseline.formed_at)
from part_baseline_release_backfill as baseline
where part.org_id = baseline.org_id
  and part.id = baseline.part_id;

update public.nodes as change
set parent_id = baseline.release_id,
    based_on_release_id = coalesce(change.based_on_release_id, baseline.release_id),
    updated_at = greatest(change.updated_at, baseline.formed_at)
from part_baseline_release_backfill as baseline
where change.org_id = baseline.org_id
  and change.part_id = baseline.part_id
  and change.kind = 'change'
  and change.parent_id is null;

-- Repair any orphan on a Part that already had a current Release as well.
update public.nodes as change
set parent_id = coalesce(change.based_on_release_id, part.current_release_id),
    based_on_release_id = coalesce(
      change.based_on_release_id,
      part.current_release_id
    )
from public.parts as part
where change.org_id = part.org_id
  and change.part_id = part.id
  and change.kind = 'change'
  and change.parent_id is null;

-- Preserve the earliest intentional root and attach any legacy duplicate roots.
with ranked_roots as (
  select
    root.org_id,
    root.part_id,
    root.id,
    first_value(root.id) over (
      partition by root.org_id, root.part_id
      order by
        case when root.label = 'Initial release' then 0 else 1 end,
        root.created_at,
        root.id
    ) as canonical_root_id,
    row_number() over (
      partition by root.org_id, root.part_id
      order by
        case when root.label = 'Initial release' then 0 else 1 end,
        root.created_at,
        root.id
    ) as root_rank
  from public.nodes as root
  where root.kind = 'release'
    and root.parent_id is null
)
update public.nodes as duplicate_root
set parent_id = ranked.canonical_root_id,
    updated_at = greatest(duplicate_root.updated_at, now())
from ranked_roots as ranked
where ranked.root_rank > 1
  and duplicate_root.org_id = ranked.org_id
  and duplicate_root.part_id = ranked.part_id
  and duplicate_root.id = ranked.id;

alter table public.nodes
  add constraint nodes_change_requires_parent
  check (kind <> 'change' or parent_id is not null) not valid;

alter table public.nodes
  validate constraint nodes_change_requires_parent;

create unique index nodes_one_root_per_part_idx
on public.nodes (org_id, part_id)
where parent_id is null;
