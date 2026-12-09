-- A node born with related files and nothing of its own (R336; the
-- orchestrator's ruling on the code review, finding 2.12).
--
-- The Create step offers related files whether or not a model is picked, and
-- a related row hangs on a Check-in (`related_file_associations.checkin_id`),
-- so such a node's first revision takes a Check-in with no files in it. The
-- completeness rule refused that: it read an expected fileset of nothing as a
-- mistake rather than as a node with nothing to snapshot.
--
-- This file replaces `private.enforce_checkin_fileset_complete` with the same
-- body but one clause narrowed: an empty fileset is refused only for a
-- planned Check-in, whose plan names the files it must hold. Everything else
-- stands, on every Check-in:
--
--   * the snapshot must hold exactly as many files as the node has live
--     members, and one per member in its own role;
--   * a planned Check-in must have a submitted plan and every planned member
--     in it.
--
-- So the case this opens is exactly: a node with no live members, whose
-- Check-in holds no files. Nothing is written or deleted, the triggers keep
-- their names and their tables, and re-running replaces the same function.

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
    -- A planned Check-in still needs its plan's members; an unplanned one
    -- of a node with no files snapshots nothing, which is complete (R336).
    or (v_expected_count = 0 and v_revision_plan_id is not null)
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

revoke all on function private.enforce_checkin_fileset_complete()
from public, anon, authenticated;
