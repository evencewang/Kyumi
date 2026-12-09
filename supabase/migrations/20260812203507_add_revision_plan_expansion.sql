-- Expansion-only foundation for lockless Part revision submissions.
--
-- This migration deliberately leaves persistent Part locks, legacy commands,
-- historical Checkins, and null-bound ordinary uploads untouched. Serving
-- code can move to Change-scoped plans before a separately coordinated drain
-- and contraction removes the legacy lifecycle.

create table public.part_revision_plans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  part_id uuid not null,
  change_id uuid not null,
  change_kind text generated always as ('change'::text) stored,
  base_release_id uuid not null,
  base_release_kind text generated always as ('release'::text) stored,
  expected_latest_snapshot_id uuid,
  state text not null default 'draft',
  plan_version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  constraint part_revision_plans_org_id_id_key unique (org_id, id),
  constraint part_revision_plans_org_id_id_change_id_key
    unique (org_id, id, change_id),
  constraint part_revision_plans_exact_binding_key
    unique (org_id, id, project_id, part_id, change_id),
  constraint part_revision_plans_state_valid
    check (state in ('draft', 'submitted')),
  constraint part_revision_plans_version_positive check (plan_version >= 1),
  constraint part_revision_plans_state_timestamps_consistent check (
    (state = 'draft' and submitted_at is null)
    or (state = 'submitted' and submitted_at is not null)
  ),
  constraint part_revision_plans_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint part_revision_plans_project_id_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint part_revision_plans_part_project_fkey
    foreign key (org_id, part_id, project_id)
    references public.parts (org_id, id, project_id) on delete cascade,
  constraint part_revision_plans_change_same_part_fkey
    foreign key (change_id, part_id, change_kind)
    references public.nodes (id, part_id, kind) on delete cascade,
  constraint part_revision_plans_change_org_fkey
    foreign key (org_id, change_id, change_kind)
    references public.nodes (org_id, id, kind) on delete cascade,
  constraint part_revision_plans_base_same_part_fkey
    foreign key (base_release_id, part_id, base_release_kind)
    references public.nodes (id, part_id, kind),
  constraint part_revision_plans_base_org_fkey
    foreign key (org_id, base_release_id, base_release_kind)
    references public.nodes (org_id, id, kind),
  constraint part_revision_plans_latest_snapshot_same_change_fkey
    foreign key (org_id, expected_latest_snapshot_id, change_id)
    references public.checkins (org_id, id, node_id),
  constraint part_revision_plans_created_by_fkey
    foreign key (created_by) references auth.users (id)
);

create unique index part_revision_plans_one_draft_per_change
  on public.part_revision_plans (org_id, change_id)
  where state = 'draft';
create index part_revision_plans_org_part_state_idx
  on public.part_revision_plans (org_id, part_id, state, updated_at desc);
create index part_revision_plans_org_project_state_idx
  on public.part_revision_plans (org_id, project_id, state);

-- Reservations stay the single upload-intent primitive. The three nullable
-- columns are all-or-none so every Part revision upload names one exact plan;
-- existing ordinary and legacy up-revision rows remain null-bound.
alter table public.file_upload_reservations
  add column part_id uuid,
  add column change_id uuid,
  add column revision_plan_id uuid;

alter table public.file_upload_reservations
  drop constraint file_upload_reservations_check,
  drop constraint file_upload_reservations_owner_kind_check,
  add constraint file_upload_reservations_owner_kind_check check (
    owner_kind in (
      'project_draft_file', 'initial_project_file', 'uprev', 'part_revision_file'
    )
  ),
  add constraint file_upload_reservations_check check (
    (
      owner_kind = 'project_draft_file'
      and draft_id is not null
      and draft_file_id is not null
      and project_id is null
      and file_id is null
      and file_version_id is null
    )
    or (
      owner_kind = 'initial_project_file'
      and project_id is not null
      and file_id is not null
      and file_version_id is not null
      and draft_id is null
      and draft_file_id is null
      and replace_draft_file_id is null
      and version_number = 1
    )
    or (
      owner_kind = 'uprev'
      and project_id is not null
      and file_id is not null
      and file_version_id is not null
      and draft_id is null
      and draft_file_id is null
      and replace_draft_file_id is null
      and version_number > 1
    )
    or (
      owner_kind = 'part_revision_file'
      and project_id is not null
      and file_id is not null
      and file_version_id is not null
      and draft_id is null
      and draft_file_id is null
      and replace_draft_file_id is null
      and version_number = 1
    )
  ),
  add constraint file_upload_reservations_revision_plan_binding_consistent check (
    num_nonnulls(part_id, change_id, revision_plan_id) in (0, 3)
    and (
      revision_plan_id is null
      or owner_kind in ('uprev', 'part_revision_file')
    )
    and (owner_kind <> 'part_revision_file' or revision_plan_id is not null)
  ),
  add constraint file_upload_reservations_revision_plan_fkey
    foreign key (org_id, revision_plan_id, project_id, part_id, change_id)
    references public.part_revision_plans (
      org_id, id, project_id, part_id, change_id
    );

alter table public.file_upload_reservations
  add constraint file_upload_reservations_plan_member_key
  unique (org_id, id, revision_plan_id, file_id);

create index file_upload_reservations_revision_plan_state_idx
  on public.file_upload_reservations (org_id, revision_plan_id, state)
  where revision_plan_id is not null;

create table public.part_revision_plan_members (
  org_id uuid not null,
  plan_id uuid not null,
  file_id uuid not null,
  source_kind text not null,
  selected_file_version_id uuid,
  upload_reservation_id uuid,
  role text not null,
  replaces_file_id uuid,
  created_at timestamptz not null default now(),
  constraint part_revision_plan_members_pkey primary key (plan_id, file_id),
  constraint part_revision_plan_members_org_plan_file_key
    unique (org_id, plan_id, file_id),
  constraint part_revision_plan_members_source_valid
    check (source_kind in ('carried', 'selected', 'upload')),
  constraint part_revision_plan_members_role_valid
    check (role in ('model', 'drawing')),
  constraint part_revision_plan_members_source_consistent check (
    (
      source_kind in ('carried', 'selected')
      and selected_file_version_id is not null
      and upload_reservation_id is null
    )
    or (
      source_kind = 'upload'
      and selected_file_version_id is null
      and upload_reservation_id is not null
    )
  ),
  constraint part_revision_plan_members_replacement_distinct
    check (replaces_file_id is null or replaces_file_id <> file_id),
  constraint part_revision_plan_members_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint part_revision_plan_members_plan_id_fkey
    foreign key (org_id, plan_id)
    references public.part_revision_plans (org_id, id) on delete cascade,
  constraint part_revision_plan_members_selected_version_fkey
    foreign key (org_id, selected_file_version_id)
    references public.file_versions (org_id, id),
  constraint part_revision_plan_members_upload_fkey
    foreign key (org_id, upload_reservation_id, plan_id, file_id)
    references public.file_upload_reservations (
      org_id, id, revision_plan_id, file_id
    ),
  constraint part_revision_plan_members_replaces_file_fkey
    foreign key (org_id, replaces_file_id)
    references public.files (org_id, id)
);

create index part_revision_plan_members_org_file_idx
  on public.part_revision_plan_members (org_id, file_id);
create index part_revision_plan_members_selected_version_idx
  on public.part_revision_plan_members (org_id, selected_file_version_id)
  where selected_file_version_id is not null;
create index part_revision_plan_members_upload_idx
  on public.part_revision_plan_members (org_id, upload_reservation_id)
  where upload_reservation_id is not null;

create function private.enforce_part_revision_plan_member_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id uuid;
  v_file_type public.file_type;
  v_version_file_id uuid;
  v_base_checkin_id uuid;
begin
  -- First submission carries from the current Release. Rework carries from
  -- the exact latest immutable snapshot named by the new plan, so every
  -- attempt remains independently immutable while a Change can append a new
  -- plan after its prior plan was submitted.
  select plan.project_id,
         coalesce(plan.expected_latest_snapshot_id, release.promoted_checkin_id)
  into v_project_id, v_base_checkin_id
  from public.part_revision_plans as plan
  join public.nodes as release
    on release.org_id = plan.org_id and release.id = plan.base_release_id
  where plan.org_id = new.org_id and plan.id = new.plan_id;

  if new.source_kind in ('carried', 'selected') then
    select file.file_type, version.file_id
    into v_file_type, v_version_file_id
    from public.file_versions as version
    join public.files as file
      on file.org_id = version.org_id and file.id = version.file_id
    where version.org_id = new.org_id
      and version.id = new.selected_file_version_id
      and file.project_id = v_project_id
      and file.deleted_at is null;

    if v_version_file_id is distinct from new.file_id then
      raise foreign_key_violation using
        message = 'A carried revision-plan version must belong to its planned file',
        constraint = 'part_revision_plan_members_carried_identity';
    end if;

    if new.source_kind = 'carried' and not exists (
      select 1
      from public.checkin_files as base_member
      where base_member.org_id = new.org_id
        and base_member.checkin_id = v_base_checkin_id
        and base_member.file_version_id = new.selected_file_version_id
        and base_member.role = new.role
    ) then
      raise foreign_key_violation using
        message = 'A carried revision-plan member must come from the plan base snapshot',
        constraint = 'part_revision_plan_members_carried_base';
    end if;

    if new.source_kind = 'selected' and (
      not exists (
        select 1
        from public.files as selected_file
        where selected_file.org_id = new.org_id
          and selected_file.id = new.file_id
          and selected_file.current_version_id = new.selected_file_version_id
      )
      or exists (
        select 1
        from public.part_members as membership
        join public.parts as owner
          on owner.org_id = membership.org_id
         and owner.id = membership.part_id
        where membership.org_id = new.org_id
          and membership.file_id = new.file_id
          and owner.deleted_at is null
      )
    ) then
      raise check_violation using
        message = 'A selected revision-plan member must be an unassigned current Project File version',
        constraint = 'part_revision_plan_members_selected_eligible';
    end if;
  else
    select reservation.file_type
    into v_file_type
    from public.file_upload_reservations as reservation
    join public.part_revision_plans as plan
      on plan.org_id = new.org_id and plan.id = new.plan_id
    where reservation.org_id = new.org_id
      and reservation.id = new.upload_reservation_id
      and reservation.revision_plan_id = new.plan_id
      and reservation.file_id = new.file_id
      and reservation.project_id = plan.project_id
      and reservation.part_id = plan.part_id
      and reservation.change_id = plan.change_id;
  end if;

  if v_file_type is null
    or new.role is distinct from (
      case v_file_type
        when 'cad' then 'model'
        when 'pdf' then 'drawing'
        when 'image' then 'drawing'
      end
    )
  then
    raise check_violation using
      message = 'A revision-plan member must use the backend-derived file role',
      constraint = 'part_revision_plan_members_derived_role';
  end if;

  if new.replaces_file_id is not null and not exists (
    select 1
    from public.files as replaced
    join public.part_revision_plans as plan
      on plan.org_id = new.org_id and plan.id = new.plan_id
    where replaced.org_id = new.org_id
      and replaced.id = new.replaces_file_id
      and replaced.project_id = plan.project_id
  ) then
    raise foreign_key_violation using
      message = 'A replaced file must belong to the revision plan project',
      constraint = 'part_revision_plan_members_replacement_identity';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_part_revision_plan_member_identity()
from public, anon, authenticated;

create trigger "02_part_revision_plan_member_identity_guard"
before insert or update of org_id, plan_id, file_id, source_kind,
  selected_file_version_id, upload_reservation_id, role, replaces_file_id
on public.part_revision_plan_members
for each row execute function private.enforce_part_revision_plan_member_identity();

create function private.guard_submitted_part_revision_plan()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan_id uuid;
  v_state text;
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;

  if tg_table_name = 'part_revision_plans' then
    if tg_op = 'DELETE' and old.state = 'submitted' then
      raise check_violation using
        message = 'A submitted revision plan is immutable',
        constraint = 'part_revision_plans_submitted_immutable';
    end if;
    if tg_op = 'UPDATE' and old.state = 'submitted' then
      raise check_violation using
        message = 'A submitted revision plan is immutable',
        constraint = 'part_revision_plans_submitted_immutable';
    end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  v_plan_id := case when tg_op = 'DELETE' then old.plan_id else new.plan_id end;
  select state into v_state
  from public.part_revision_plans
  where id = v_plan_id;
  if v_state = 'submitted' then
    raise check_violation using
      message = 'Submitted revision-plan members are immutable',
      constraint = 'part_revision_plan_members_submitted_immutable';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function private.guard_submitted_part_revision_plan()
from public, anon, authenticated;

create trigger "02_part_revision_plan_immutable_guard"
before update or delete on public.part_revision_plans
for each row execute function private.guard_submitted_part_revision_plan();
create trigger "03_part_revision_plan_member_immutable_guard"
before insert or update or delete on public.part_revision_plan_members
for each row execute function private.guard_submitted_part_revision_plan();

alter table public.checkins
  add column revision_plan_id uuid;

alter table public.checkins
  add constraint checkins_revision_plan_same_change_fkey
    foreign key (org_id, revision_plan_id, node_id)
    references public.part_revision_plans (org_id, id, change_id);

create unique index checkins_one_per_revision_plan
  on public.checkins (revision_plan_id)
  where revision_plan_id is not null;

-- Legacy Checkins continue to validate against canonical current membership.
-- New plan-backed snapshots validate against their own exact desired fileset.
create or replace function private.enforce_checkin_file_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_part_id uuid;
  owner_project_id uuid;
  v_revision_plan_id uuid;
  version_project_id uuid;
  snapshot_role text;
begin
  select part.id, part.project_id, checkin.revision_plan_id
  into owner_part_id, owner_project_id, v_revision_plan_id
  from public.checkins as checkin
  join public.nodes as node
    on node.org_id = checkin.org_id and node.id = checkin.node_id
  join public.parts as part
    on part.org_id = node.org_id and part.id = node.part_id
  where checkin.org_id = new.org_id and checkin.id = new.checkin_id;

  if v_revision_plan_id is null then
    select file.project_id, member.role
    into version_project_id, snapshot_role
    from public.file_versions as version
    join public.files as file
      on file.org_id = version.org_id and file.id = version.file_id
    join public.part_members as member
      on member.org_id = file.org_id
     and member.part_id = owner_part_id
     and member.file_id = file.id
    where version.org_id = new.org_id and version.id = new.file_version_id;
  else
    select file.project_id, member.role
    into version_project_id, snapshot_role
    from public.part_revision_plan_members as member
    left join public.file_upload_reservations as reservation
      on reservation.org_id = member.org_id
     and reservation.id = member.upload_reservation_id
    join public.file_versions as version
      on version.org_id = member.org_id
     and version.id = coalesce(
       member.selected_file_version_id, reservation.file_version_id
     )
    join public.files as file
      on file.org_id = version.org_id and file.id = version.file_id
    where member.org_id = new.org_id
      and member.plan_id = v_revision_plan_id
      and version.id = new.file_version_id;
  end if;

  if owner_part_id is null
    or version_project_id is null
    or owner_project_id <> version_project_id
    or snapshot_role is distinct from new.role
  then
    raise foreign_key_violation using
      message = 'Check-in file is not a matching member of its Part revision plan',
      constraint = 'checkin_files_part_membership';
  end if;
  return new;
end;
$$;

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
  v_revision_plan_id uuid;
  v_plan_state text;
  v_expected_count integer;
  v_actual_count integer;
begin
  if tg_table_name = 'checkins' then
    if tg_op = 'UPDATE'
      and new.node_id is not distinct from old.node_id
      and new.revision_plan_id is not distinct from old.revision_plan_id
    then
      return null;
    end if;
    v_checkin_id := coalesce(new.id, old.id);
  else
    v_checkin_id := coalesce(new.checkin_id, old.checkin_id);
  end if;

  select checkin.org_id, node.part_id, checkin.revision_plan_id
  into v_org_id, v_part_id, v_revision_plan_id
  from public.checkins as checkin
  join public.nodes as node
    on node.org_id = checkin.org_id and node.id = checkin.node_id
  where checkin.id = v_checkin_id;

  if not found then
    return null;
  end if;

  if v_revision_plan_id is null then
    select count(*)::integer
    into v_expected_count
    from public.part_members as member
    join public.files as file
      on file.org_id = member.org_id and file.id = member.file_id
    where member.org_id = v_org_id
      and member.part_id = v_part_id
      and file.deleted_at is null;
  else
    select plan.state, count(member.file_id)::integer
    into v_plan_state, v_expected_count
    from public.part_revision_plans as plan
    left join public.part_revision_plan_members as member
      on member.org_id = plan.org_id and member.plan_id = plan.id
    where plan.org_id = v_org_id and plan.id = v_revision_plan_id
    group by plan.state;
  end if;

  select count(*)::integer
  into v_actual_count
  from public.checkin_files as snapshot
  where snapshot.org_id = v_org_id and snapshot.checkin_id = v_checkin_id;

  if (v_revision_plan_id is not null and v_plan_state <> 'submitted')
    or v_expected_count = 0
    or v_actual_count <> v_expected_count
    or (
      v_revision_plan_id is null
      and exists (
        select 1
        from public.part_members as member
        join public.files as file
          on file.org_id = member.org_id and file.id = member.file_id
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
    )
    or (
      v_revision_plan_id is not null
      and exists (
        select 1
        from public.part_revision_plan_members as member
        left join public.file_upload_reservations as reservation
          on reservation.org_id = member.org_id
         and reservation.id = member.upload_reservation_id
        where member.org_id = v_org_id
          and member.plan_id = v_revision_plan_id
          and not exists (
            select 1
            from public.checkin_files as snapshot
            where snapshot.org_id = v_org_id
              and snapshot.checkin_id = v_checkin_id
              and snapshot.file_version_id = coalesce(
                member.selected_file_version_id, reservation.file_version_id
              )
              and snapshot.role = member.role
          )
      )
    )
  then
    raise check_violation using
      message = 'A Check-in must snapshot its complete Part revision fileset',
      constraint = 'checkin_files_fileset_complete';
  end if;

  return null;
end;
$$;

alter table public.part_revision_plans enable row level security;
alter table public.part_revision_plans force row level security;
alter table public.part_revision_plan_members enable row level security;
alter table public.part_revision_plan_members force row level security;

create policy backend_tenant_access_v1 on public.part_revision_plans
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.part_revision_plan_members
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.part_revision_plans as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(part_revision_plans.org_id)))
  with check ((select private.organization_is_operational(part_revision_plans.org_id)));
create policy tenant_lifecycle_wall_v1 on public.part_revision_plan_members as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(part_revision_plan_members.org_id)))
  with check ((select private.organization_is_operational(part_revision_plan_members.org_id)));

create policy tenant_org_wall_v1 on public.part_revision_plans as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.part_revision_plan_members as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create trigger "00_tenant_org_guard"
before insert or update on public.part_revision_plans
for each row execute function private.enforce_tenant_identity();
create trigger "00_tenant_org_guard"
before insert or update on public.part_revision_plan_members
for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard"
before insert or update on public.part_revision_plans
for each row execute function private.enforce_current_tenant_write();
create trigger "01_current_tenant_write_guard"
before insert or update on public.part_revision_plan_members
for each row execute function private.enforce_current_tenant_write();
create trigger set_part_revision_plans_updated_at
before update on public.part_revision_plans
for each row execute function public.set_updated_at();

revoke all on table public.part_revision_plans
from public, anon, authenticated, app_request_executor, app_runtime;
revoke all on table public.part_revision_plan_members
from public, anon, authenticated, app_request_executor, app_runtime;
grant select, insert, update, delete on table public.part_revision_plans
to app_request_executor;
grant select, insert, update, delete on table public.part_revision_plan_members
to app_request_executor;
grant select on table public.part_revision_plans to app_runtime;
grant select on table public.part_revision_plan_members to app_runtime;

comment on table public.part_revision_plans is
  'Change-scoped exact desired fileset intent; canonical Part membership changes only at winning Release.';
comment on table public.part_revision_plan_members is
  'One exact desired branch member sourced from a carried immutable version or a Change-bound upload reservation.';
comment on column public.file_upload_reservations.revision_plan_id is
  'Nullable for ordinary uploads; required with exact Part and Change binding for Part revision uploads.';
comment on column public.checkins.revision_plan_id is
  'Null for historical/legacy snapshots; identifies the exact Change-scoped plan for lockless revision submissions.';
