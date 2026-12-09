
-- Serialize the final preflight with all writers that could affect a blocker
-- or an authorization override.  ACCESS EXCLUSIVE on Parts also waits for any
-- legacy checkout/check-in transaction that began before the stop-new guard.
lock table public.projects in access exclusive mode;
lock table public.parts in access exclusive mode;
lock table public.file_upload_reservations in share row exclusive mode;
lock table public.part_members in share row exclusive mode;
lock table public.project_members in access exclusive mode;
lock table private.part_lock_contraction_readiness in access exclusive mode;

do $$
begin
  -- A pristine database has no deployed clients or historical data to drain,
  -- so its migration chain may contract without an operator ceremony.  Every
  -- populated database requires the durable acknowledgement created by the
  -- preceding stop-new migration.
  if exists (
    select 1 from public.projects
  ) and not exists (
    select 1
    from private.part_lock_contraction_readiness
    where singleton = true and approved_at is not null
  ) then
    raise exception using
      errcode = '55000',
      message = 'Part-lock contraction blocked: coordinated deployment is not approved';
  end if;

  if exists (
    select 1
    from public.parts as part
    where num_nonnulls(
      part.lock_holder_id,
      part.lock_token,
      part.lock_change_id,
      part.locked_at,
      part.lock_last_activity_at
    ) > 0
  ) then
    raise exception using
      errcode = '55000',
      message = 'Part-lock contraction blocked: persistent locks remain';
  end if;

  if exists (
    select 1
    from public.file_upload_reservations as reservation
    join public.part_members as member
      on member.org_id = reservation.org_id
     and member.file_id = reservation.file_id
    where reservation.owner_kind = 'uprev'
      and reservation.revision_plan_id is null
      and reservation.consumed_by_checkin_id is null
      and reservation.state in ('pending', 'sealed', 'finalized')
  ) then
    raise exception using
      errcode = '55000',
      message = 'Part-lock contraction blocked: unfinished legacy Part uploads remain';
  end if;
end;
$$;

-- Collapse legacy checkout/check-in overrides into revision submission.  The
-- known project roles are deliberately encoded here so the translation
-- is a stable snapshot of the old registry.  An explicit denial of either
-- required old action denies submission.  Otherwise only a principal who
-- could effectively perform both actions gains an explicit submission grant;
-- unchanged preset behavior remains inherited.
do $$
declare
  v_member record;
  v_added text[];
  v_removed text[];
  v_baseline_can_submit boolean;
  v_old_can_checkout boolean;
  v_old_can_checkin boolean;
begin
  if exists (
    select 1
    from public.project_members as member
    where member.permissions_added && member.permissions_removed
  ) then
    raise exception using
      errcode = '23514',
      message = 'Part-lock permission contraction blocked: overlapping overrides';
  end if;

  if exists (
    select 1
    from public.project_members as member
    where member.role_key not in (
      'project.owner', 'project.reviewer', 'project.commenter', 'project.viewer',
      'project.none'
    )
  ) then
    raise exception using
      errcode = '23514',
      message = 'Part-lock permission contraction blocked: unknown project role';
  end if;

  for v_member in
    select org_id, project_id, user_id, role_key,
           permissions_added, permissions_removed
    from public.project_members
    where permissions_added && array[
            'part.checkout', 'part.checkin', 'part.abandon',
            'part.force_release', 'part.revision.submit'
          ]
       or permissions_removed && array[
            'part.checkout', 'part.checkin', 'part.abandon',
            'part.force_release', 'part.revision.submit'
          ]
    order by org_id, project_id, user_id
  loop
    v_baseline_can_submit := v_member.role_key in (
      'project.owner', 'project.reviewer', 'project.commenter'
    );
    v_old_can_checkout := (
      v_baseline_can_submit or 'part.checkout' = any(v_member.permissions_added)
    ) and not ('part.checkout' = any(v_member.permissions_removed));
    v_old_can_checkin := (
      v_baseline_can_submit or 'part.checkin' = any(v_member.permissions_added)
    ) and not ('part.checkin' = any(v_member.permissions_removed));

    v_added := array_remove(array_remove(array_remove(array_remove(array_remove(
      v_member.permissions_added,
      'part.checkout'), 'part.checkin'), 'part.abandon'), 'part.force_release'),
      'part.revision.submit');
    v_removed := array_remove(array_remove(array_remove(array_remove(array_remove(
      v_member.permissions_removed,
      'part.checkout'), 'part.checkin'), 'part.abandon'), 'part.force_release'),
      'part.revision.submit');

    if v_old_can_checkout and v_old_can_checkin and not v_baseline_can_submit then
      if not ('part.revision.submit' = any(v_added)) then
        v_added := array_append(v_added, 'part.revision.submit');
      end if;
    elsif not (v_old_can_checkout and v_old_can_checkin)
          and v_baseline_can_submit then
      if not ('part.revision.submit' = any(v_removed)) then
        v_removed := array_append(v_removed, 'part.revision.submit');
      end if;
    end if;

    update public.project_members
    set permissions_added = v_added,
        permissions_removed = v_removed
    where org_id = v_member.org_id
      and project_id = v_member.project_id
      and user_id = v_member.user_id;

    insert into public.org_membership_audit (
      org_id, project_id, actor_user_id, target_user_id, action, metadata
    ) values (
      v_member.org_id,
      v_member.project_id,
      null,
      v_member.user_id,
      'project_member_access_set',
      jsonb_build_object(
        'migration', 'contract-persistent-part-locks',
        'previous_permissions_added', to_jsonb(v_member.permissions_added),
        'previous_permissions_removed', to_jsonb(v_member.permissions_removed),
        'permissions_added', to_jsonb(v_added),
        'permissions_removed', to_jsonb(v_removed)
      )
    );
  end loop;

  alter table public.project_members
    add constraint project_members_no_part_lock_override_chk
    check (
      not (permissions_added && array[
        'part.checkout', 'part.checkin', 'part.abandon', 'part.force_release'
      ])
      and not (permissions_removed && array[
        'part.checkout', 'part.checkin', 'part.abandon', 'part.force_release'
      ])
    );
end;
$$;

drop trigger stop_new_persistent_part_lock on public.parts;
drop function private.reject_new_persistent_part_lock();
drop function private.part_lock_contraction_blockers(uuid);
drop function private.enqueue_idle_part_lock_reminders(integer);
drop view if exists private.governed_cutover_blockers;

alter table public.parts
  drop constraint parts_lock_columns_leaf_only,
  drop constraint parts_lock_change_same_part_fkey,
  drop constraint parts_lock_holder_id_fkey,
  drop constraint parts_lock_all_or_none,
  drop constraint parts_lock_activity_requires_lock;

drop index public.parts_lock_holder_idx;
drop index public.parts_lock_change_idx;

alter table public.parts
  drop column lock_holder_id,
  drop column lock_token,
  drop column lock_change_id,
  drop column locked_at,
  drop column lock_last_activity_at,
  drop column lock_change_kind;
