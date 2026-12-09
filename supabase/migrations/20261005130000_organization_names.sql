-- Additive (create organization): an organization's name is its own across
-- Kyumi. private.organization_names keeps one row per organization the
-- bootstrap kernel makes, with the name's normalized form under a unique
-- constraint, so a second organization of that name is refused by the
-- constraint itself.
--
-- The normalized form: trimmed, each run of whitespace one space, Unicode
-- compatibility form (NFKC), lower case. "Acme  Tooling", "ACME TOOLING" and
-- a full-width "Ａｃｍｅ Tooling" are one name. Two creates of one name at
-- once wait on the constraint; one commits and the other is refused.
-- The refusal is unique_violation on organization_names_normalized_name_key;
-- FastAPI answers it as 409 ORG_NAME_TAKEN (kyumi-restapi-main,
-- OrganizationService). Which characters a name may hold is FastAPI's rule
-- (letters, digits, spaces and - & . ' , ( ) ’).
--
-- A table apart from public.organizations, not a unique index on its name:
-- FastAPI's runtime role cannot see another tenant's names, and the rows a
-- unique index would cover include the database test fixtures, which insert
-- organizations directly under shared names ("Ops fixture"). Only the
-- kernel writes here, so only organizations made through it hold a name.
-- Organizations already stored are carried over below; where some already
-- share a name, the oldest keeps it and the others hold none. Deleting an
-- organization (erasure) frees its name through the cascade. Nothing renames
-- an organization yet; a rename must move its row here too.
--
-- No grants and no policies: the table is private, and the kernel's owner
-- reads past row security.

create table private.organization_names (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  normalized_name text not null,
  created_at timestamptz not null default now(),
  constraint organization_names_normalized_name_key unique (normalized_name)
);
alter table private.organization_names enable row level security;
alter table private.organization_names force row level security;
revoke all on private.organization_names from public, anon, authenticated, service_role;

insert into private.organization_names (org_id, normalized_name)
select distinct on (normalized_name) id, normalized_name
from (
  select
    organization.id,
    organization.created_at,
    lower(normalize(regexp_replace(btrim(organization.name), '\s+', ' ', 'g'), NFKC)) as normalized_name
  from public.organizations as organization
) as organization
order by normalized_name, created_at, id;

-- The kernel as 20261005120000 wrote it (the same two arguments, owner and
-- grants, no membership refusal), now also writing the organization's name
-- row in the same transaction.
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
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := nullif(btrim(coalesce(p_slug, '')), '');
begin
  if v_name = '' then
    raise invalid_parameter_value using message = 'Organization name is required';
  end if;
  if v_slug is null then
    v_slug := 'org-' || substr(replace(v_actor_id::text, '-', ''), 1, 8)
      || '-' || encode(extensions.gen_random_bytes(4), 'hex');
  end if;

  insert into public.organizations (id, org_id, name, slug)
  values (v_org_id, v_org_id, v_name, v_slug)
  returning * into v_org;

  insert into private.organization_names (org_id, normalized_name)
  values (v_org_id, lower(normalize(regexp_replace(v_name, '\s+', ' ', 'g'), NFKC)));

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
