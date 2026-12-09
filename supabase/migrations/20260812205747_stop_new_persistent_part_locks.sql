-- Expansion-side cutover for persistent Part locks.
--
-- Existing locks remain readable and may be cleared by the legacy audited
-- finish/abandon paths.  The trigger rejects creation, reassignment, token
-- rotation, and heartbeats so deploying this migration cannot create more
-- drain work.  The later contraction is intentionally a separate migration:
-- if its preflight aborts, this guard must remain installed.

-- Forward repair for databases that already applied the governed-only
-- expansion. PL/pgSQL resolves NEW fields when a branch executes, so the
-- original pair of independent IF statements tried to resolve `new.state` on
-- a Parts insert. Branch on the trigger table first to keep each row shape
-- isolated.
create or replace function private.reject_legacy_immediate_structure_write()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if tg_table_name = 'parts' then
    if new.parent_part_id is not null then
      raise exception 'Legacy create-with-parent is retired'
        using errcode = '23514';
    end if;
  elsif tg_table_name = 'structural_operations' then
    if new.state <> 'pending' then
      raise exception 'Legacy immediate restructure is retired'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.reject_legacy_immediate_structure_write()
from public, anon, authenticated;

-- Forward repair for an expansion already applied with an ambiguous local
-- variable named like file_upload_reservations.revision_plan_id.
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

revoke all on function private.enforce_checkin_file_membership()
from public, anon, authenticated;

-- Forward repair for already-expanded databases: rework carries from the
-- latest immutable snapshot for the Change, while a first attempt still
-- carries from the current Release snapshot.
create or replace function private.enforce_part_revision_plan_member_identity()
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

create function private.reject_new_persistent_part_lock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The only supported mutation of a held lock is the all-null drain.
  if new.lock_holder_id is null
     and new.lock_token is null
     and new.lock_change_id is null
     and new.locked_at is null
     and new.lock_last_activity_at is null then
    return new;
  end if;

  -- Unrelated Part updates may preserve an already-held lock byte-for-byte.
  -- This avoids freezing metadata while operators finish the drain, without
  -- permitting refreshes or ownership/token changes.
  if tg_op = 'UPDATE'
     and old.lock_holder_id is not null
     and new.lock_holder_id is not distinct from old.lock_holder_id
     and new.lock_token is not distinct from old.lock_token
     and new.lock_change_id is not distinct from old.lock_change_id
     and new.locked_at is not distinct from old.locked_at
     and new.lock_last_activity_at is not distinct from old.lock_last_activity_at then
    return new;
  end if;

  raise exception using
    errcode = '23514',
    message = 'Persistent Part locks are retired; submit a revision for review instead',
    constraint = 'stop_new_persistent_part_lock';
end;
$$;

revoke all on function private.reject_new_persistent_part_lock() from public;
revoke all on function private.reject_new_persistent_part_lock() from anon;
revoke all on function private.reject_new_persistent_part_lock() from authenticated;
revoke all on function private.reject_new_persistent_part_lock() from service_role;
revoke all on function private.reject_new_persistent_part_lock() from app_runtime;
revoke all on function private.reject_new_persistent_part_lock() from app_request_executor;

create trigger stop_new_persistent_part_lock
before insert or update of
  lock_holder_id,
  lock_token,
  lock_change_id,
  locked_at,
  lock_last_activity_at
on public.parts
for each row execute function private.reject_new_persistent_part_lock();

-- Mandatory organization input prevents an operator from accidentally
-- dumping another tenant while investigating one customer's drain.  This is
-- deliberately private and PostgreSQL-owner-only; application roles receive
-- no execute grant.
create function private.part_lock_contraction_blockers(p_org_id uuid)
returns table (
  blocker_kind text,
  org_id uuid,
  project_id uuid,
  part_id uuid,
  blocker_id uuid,
  blocker_state text,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_org_id is null then
    raise invalid_parameter_value using message = 'An organization ID is required';
  end if;

  return query
  select
    'persistent_part_lock'::text,
    part.org_id,
    part.project_id,
    part.id,
    part.lock_change_id,
    'held'::text,
    part.locked_at
  from public.parts as part
  where part.org_id = p_org_id
    and num_nonnulls(
      part.lock_holder_id,
      part.lock_token,
      part.lock_change_id,
      part.locked_at,
      part.lock_last_activity_at
    ) > 0

  union all

  select
    'legacy_part_upload'::text,
    reservation.org_id,
    reservation.project_id,
    member.part_id,
    reservation.id,
    reservation.state,
    reservation.created_at
  from public.file_upload_reservations as reservation
  join public.part_members as member
    on member.org_id = reservation.org_id
   and member.file_id = reservation.file_id
  where reservation.org_id = p_org_id
    and reservation.owner_kind = 'uprev'
    and reservation.revision_plan_id is null
    and reservation.consumed_by_checkin_id is null
    and reservation.state in ('pending', 'sealed', 'finalized')
  order by created_at, blocker_kind, blocker_id;
end;
$$;

comment on function private.part_lock_contraction_blockers(uuid) is
  'Privileged, mandatory-tenant drain report for persistent Part locks and unfinished legacy Part uploads.';

revoke all on function private.part_lock_contraction_blockers(uuid) from public;
revoke all on function private.part_lock_contraction_blockers(uuid) from anon;
revoke all on function private.part_lock_contraction_blockers(uuid) from authenticated;
revoke all on function private.part_lock_contraction_blockers(uuid) from service_role;
revoke all on function private.part_lock_contraction_blockers(uuid) from app_runtime;
revoke all on function private.part_lock_contraction_blockers(uuid) from app_request_executor;
revoke all on function private.part_lock_contraction_blockers(uuid) from processing_worker;
revoke all on function private.part_lock_contraction_blockers(uuid) from assembly_worker;
revoke all on function private.part_lock_contraction_blockers(uuid) from report_worker;
revoke all on function private.part_lock_contraction_blockers(uuid) from event_dispatcher;
revoke all on function private.part_lock_contraction_blockers(uuid) from organization_eraser;

-- Durable, operator-controlled acknowledgement for the non-rolling cutover.
-- The contraction migration requires this singleton on every populated
-- database, so merely draining all legacy locks cannot accidentally authorize
-- an irreversible schema contraction.  Database owners retain access; no
-- application or worker role may arm the gate.
create table private.part_lock_contraction_readiness (
  singleton boolean primary key default true check (singleton = true),
  approved_at timestamptz not null default clock_timestamp(),
  approved_by text not null default session_user,
  note text not null check (btrim(note) <> '')
);

comment on table private.part_lock_contraction_readiness is
  'Database-owner acknowledgement that the old backend and workers are stopped and the Part-lock drain is complete.';

revoke all on table private.part_lock_contraction_readiness from public;
revoke all on table private.part_lock_contraction_readiness from anon;
revoke all on table private.part_lock_contraction_readiness from authenticated;
revoke all on table private.part_lock_contraction_readiness from service_role;
revoke all on table private.part_lock_contraction_readiness from app_runtime;
revoke all on table private.part_lock_contraction_readiness from app_request_executor;
revoke all on table private.part_lock_contraction_readiness from processing_worker;
revoke all on table private.part_lock_contraction_readiness from assembly_worker;
revoke all on table private.part_lock_contraction_readiness from report_worker;
revoke all on table private.part_lock_contraction_readiness from event_dispatcher;
revoke all on table private.part_lock_contraction_readiness from organization_eraser;

-- Deployment removes the dispatcher call at the same cutover.  Revoke the
-- database capability too so a stale worker cannot enqueue new reminders.
revoke execute on function private.enqueue_idle_part_lock_reminders(integer)
from event_dispatcher;
