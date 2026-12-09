-- Change control is an administrator-only project capability. Earlier policy
-- registry versions allowed the key to appear in per-member overrides, so
-- normalize any stored grants or removals before the backend stops accepting
-- that key as delegable.

do $$
declare
  v_member record;
  v_added text[];
  v_removed text[];
begin
  -- Block membership readers and writers for this short normalization. Taking
  -- the strongest table lock up front avoids mixing lock order with the
  -- backend's per-project advisory locks and prevents a legacy writer from
  -- preparing a stale override while this migration runs.
  lock table public.project_members in access exclusive mode;

  for v_member in
    select
      org_id,
      project_id,
      user_id,
      permissions_added,
      permissions_removed
    from public.project_members
    where permissions_added && array['project.set_flow_mode']
       or permissions_removed && array['project.set_flow_mode']
    order by project_id, org_id, user_id
  loop
    v_added := array_remove(v_member.permissions_added, 'project.set_flow_mode');
    v_removed := array_remove(v_member.permissions_removed, 'project.set_flow_mode');

    update public.project_members
    set permissions_added = v_added,
        permissions_removed = v_removed
    where org_id = v_member.org_id
      and project_id = v_member.project_id
      and user_id = v_member.user_id;

    insert into public.org_membership_audit (
      org_id,
      project_id,
      actor_user_id,
      target_user_id,
      action,
      metadata
    ) values (
      v_member.org_id,
      v_member.project_id,
      null,
      v_member.user_id,
      'project_member_access_set',
      jsonb_build_object(
        'migration', 'remove-flow-mode-permission-overrides',
        'removed_permission', 'project.set_flow_mode',
        'previous_permissions_added', to_jsonb(v_member.permissions_added),
        'previous_permissions_removed', to_jsonb(v_member.permissions_removed),
        'permissions_added', to_jsonb(v_added),
        'permissions_removed', to_jsonb(v_removed)
      )
    );
  end loop;

  execute $constraint$
    alter table public.project_members
      add constraint project_members_no_flow_mode_override_chk
      check (
        not ('project.set_flow_mode' = any (permissions_added))
        and not ('project.set_flow_mode' = any (permissions_removed))
      )
  $constraint$;
end;
$$;
