-- Contract the existing pre-affiliation invite kernels. FastAPI alone decides
-- whether the inviter's current role can grant the pending invite's role.
-- The existing resolver returns current facts internally; the public API
-- strips those facts and still exposes only pending, unexpired invitations.
-- Acceptance locks and compares those exact facts before its existing atomic
-- membership write, preventing an inviter demotion/removal racing the decision.
-- This is the existing exceptional bootstrap boundary, not a new policy RPC.
-- No membership data, tenant policy, role assignments or table shape changes.
-- The old one-argument grant path is removed, so it cannot bypass FastAPI.
-- Reapplying this migration is safe.

drop function if exists private.accept_organization_invite(text);

create or replace function private.resolve_organization_invite(p_token text) returns jsonb
language sql stable security definer
set search_path to ''
as $$
  select to_jsonb(resolved)
  from (
    select
      invite.id as invite_id,
      invite.status,
      invite.expires_at,
      organization.id as org_id,
      organization.name as org_name,
      organization.slug as org_slug,
      invite.role_key,
      invite.invited_by,
      inviter_member.id as inviter_membership_id,
      inviter_member.role_key as inviter_role_key,
      nullif(btrim(inviter.full_name), '') as invited_by_name
    from public.org_invites as invite
    join public.organizations as organization on organization.id = invite.org_id
    left join public.org_members as inviter_member
      on inviter_member.org_id = invite.org_id and inviter_member.user_id = invite.invited_by
    left join public.profiles as inviter on inviter.id = invite.invited_by
    where invite.token = p_token
    limit 1
  ) as resolved
$$;

create or replace function private.accept_organization_invite(
  p_token text,
  p_expected_role_key text,
  p_expected_inviter_user_id uuid,
  p_expected_inviter_membership_id uuid,
  p_expected_inviter_role_key text
) returns jsonb
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_invite public.org_invites;
  v_email text;
  v_email_confirmed_at timestamptz;
  v_existing_role text;
  v_result_role text;
  v_inviter public.org_members;
begin
  select nullif(lower(btrim(coalesce(account.email, ''))), ''), account.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users as account
  where account.id = v_actor_id;

  if v_email is null then
    raise invalid_parameter_value using message = 'Authenticated email required';
  end if;
  if v_email_confirmed_at is null then
    raise invalid_parameter_value using message = 'Email verification required to accept organization invites';
  end if;

  select invite.* into v_invite
  from public.org_invites as invite
  where invite.token = p_token
  for update;

  if v_invite.id is null or lower(btrim(v_invite.email)) <> v_email then
    raise invalid_parameter_value using message = 'Organization invite is invalid';
  end if;

  select member.role_key into v_existing_role
  from public.org_members as member
  where member.org_id = v_invite.org_id and member.user_id = v_actor_id
  for update;

  if v_invite.status = 'accepted' then
    if v_existing_role is null then
      raise invalid_parameter_value using message = 'Organization invite has already been accepted';
    end if;
    return jsonb_build_object(
      'invite_id', v_invite.id,
      'org_id', v_invite.org_id,
      'role_key', v_existing_role
    );
  end if;
  if v_invite.status <> 'pending' or v_invite.expires_at <= now() then
    raise invalid_parameter_value using message = 'Organization invite is invalid or expired';
  end if;

  -- FastAPI has already decided whether these facts authorize the role.
  -- Lock and compare only: SQL has no role names, ranks or permission matrix.
  -- An existing member is never downgraded or re-granted by this invitation.
  if v_existing_role is null then
    select member.* into v_inviter
    from public.org_members as member
    where member.org_id = v_invite.org_id and member.user_id = v_invite.invited_by
    for share;

    if p_expected_role_key is null
       or p_expected_inviter_user_id is null
       or p_expected_inviter_membership_id is null
       or p_expected_inviter_role_key is null
       or v_invite.role_key is distinct from p_expected_role_key
       or v_invite.invited_by is distinct from p_expected_inviter_user_id
       or v_inviter.id is distinct from p_expected_inviter_membership_id
       or v_inviter.role_key is distinct from p_expected_inviter_role_key then
      raise serialization_failure using message = 'Organization invite authority changed';
    end if;
  end if;

  insert into public.org_members (org_id, user_id, role_key)
  values (v_invite.org_id, v_actor_id, v_invite.role_key)
  on conflict on constraint org_members_org_id_user_id_key do nothing;

  select member.role_key into v_result_role
  from public.org_members as member
  where member.org_id = v_invite.org_id and member.user_id = v_actor_id;
  if v_result_role is null then
    raise check_violation using message = 'Organization invite could not be accepted';
  end if;

  update public.org_invites
  set status = 'accepted', accepted_at = now()
  where id = v_invite.id;

  insert into public.org_membership_audit (
    org_id, invite_id, actor_user_id, target_user_id, target_email,
    action, before_role_key, after_role_key
  ) values (
    v_invite.org_id, v_invite.id, v_actor_id, v_actor_id, v_invite.email,
    'org_invite_accepted', v_existing_role, v_result_role
  );

  return jsonb_build_object(
    'invite_id', v_invite.id,
    'org_id', v_invite.org_id,
    'role_key', v_result_role
  );
end;
$$;


alter function private.accept_organization_invite(text, text, uuid, uuid, text) owner to postgres;
revoke all on function private.accept_organization_invite(text, text, uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.accept_organization_invite(text, text, uuid, uuid, text) to app_runtime;
