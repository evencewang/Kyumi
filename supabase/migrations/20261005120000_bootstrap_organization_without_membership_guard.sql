-- Contraction (create another organization from the account menu): the
-- organization bootstrap kernel no longer refuses an account that already
-- belongs to an organization.
--
-- Who may create an organization is product policy, and FastAPI owns it
-- (kyumi-restapi-main, OrganizationService.bootstrap): anyone signed in may
-- create one, their first or another. The refusal here was a second copy of
-- the old one-organization rule, and it was also the only thing that stopped a
-- retried create from making a duplicate. FastAPI now takes the slug of a
-- create from its operation id and answers a retry with the organization the
-- first attempt made, so organizations_slug_key is the integrity backstop.
--
-- Everything else in the function is as 20260718050000 wrote it: the same two
-- arguments, owner and grants, the atomic organization + owner membership +
-- audit row. No table, policy, trigger or grant changes.

create or replace function private.bootstrap_organization(
  p_name text,
  p_slug text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_org public.organizations;
  v_org_id uuid := gen_random_uuid();
  v_slug text := nullif(btrim(coalesce(p_slug, '')), '');
begin
  if nullif(btrim(coalesce(p_name, '')), '') is null then
    raise invalid_parameter_value using message = 'Organization name is required';
  end if;
  if v_slug is null then
    v_slug := 'org-' || substr(replace(v_actor_id::text, '-', ''), 1, 8)
      || '-' || encode(extensions.gen_random_bytes(4), 'hex');
  end if;

  insert into public.organizations (id, org_id, name, slug)
  values (v_org_id, v_org_id, btrim(p_name), v_slug)
  returning * into v_org;

  insert into public.org_members (org_id, user_id, role_key)
  values (v_org_id, v_actor_id, 'org.owner');

  insert into public.org_membership_audit (
    org_id, actor_user_id, target_user_id, action, after_role_key
  ) values (
    v_org_id, v_actor_id, v_actor_id, 'org_bootstrapped_owner', 'org.owner'
  );

  return to_jsonb(v_org);
end;
$$;
