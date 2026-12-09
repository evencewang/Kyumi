-- The invite page reads "Invited by <name>" (R303): the resolve names the
-- person who sent the invite (30-queue, after G1). Additive and re-runnable:
-- the function of 20260718050000_contract_legacy_database_authorization.sql
-- with one key added, `invited_by_name`, the inviter's full name, null when
-- blank or unknown. A token holder reads a name, never an email.
-- `create or replace` keeps the function's owner and grants.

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
      nullif(btrim(inviter.full_name), '') as invited_by_name
    from public.org_invites as invite
    join public.organizations as organization on organization.id = invite.org_id
    left join public.profiles as inviter on inviter.id = invite.invited_by
    where invite.token = p_token
      and invite.status = 'pending'
      and invite.expires_at > now()
    limit 1
  ) as resolved
$$;
