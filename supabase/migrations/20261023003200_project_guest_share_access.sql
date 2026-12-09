-- Shape: distinguish the retained public snapshot contract from authenticated
-- project invitations. Restricted v1 links follow the corrected guest flow.
alter table public.node_snapshot_share_links
  add column if not exists access_mode text
    check (access_mode in ('snapshot', 'project_guest'));
update public.node_snapshot_share_links
set access_mode = case
  when snapshot_payload is not null and audience = 'restricted' then 'project_guest'
  else 'snapshot'
end
where access_mode is null;
-- Shape: guest affiliation must always have a finite source lifetime. FastAPI
-- validates user-selected dates; existing restricted links get seven days only
-- when they previously had no expiry.
update public.node_snapshot_share_links
set expires_at = now() + interval '7 days'
where access_mode = 'project_guest'
  and (expires_at is null or not isfinite(expires_at));
-- Converted invitations use the same fixed project View contract as new
-- invitations, including ordinary workspace file reads.
update public.node_snapshot_share_links as link
set role = 'view', allow_download = true,
    recipient_grants = coalesce((
      select jsonb_agg(grant_row || '{"role":"view"}'::jsonb)
      from jsonb_array_elements(link.recipient_grants) as grant_row
    ), '[]'::jsonb)
where access_mode = 'project_guest';
alter table public.node_snapshot_share_links
  alter column access_mode set not null,
  -- Existing raw-SQL snapshot writers retain their previous semantics; the
  -- new authenticated invitation API explicitly inserts project_guest.
  alter column access_mode set default 'snapshot';
alter table public.node_snapshot_share_links
  drop constraint if exists share_guest_expiry_required,
  add constraint share_guest_expiry_required
    check (access_mode = 'snapshot' or (expires_at is not null and isfinite(expires_at)));
create unique index if not exists share_links_project_identity_idx
  on public.node_snapshot_share_links(org_id, id, project_id);
grant update(access_mode) on public.node_snapshot_share_links to app_request_executor;

-- Shape/integrity: accepted project invitations are separate from full
-- organization membership. FastAPI owns recipient verification, permissions,
-- expiry/revocation and current project eligibility. The source link remains
-- the grant's provenance; do not copy its mutable lifetime into this table.
create table if not exists public.project_guest_access (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  share_link_id uuid not null,
  accepted_email text not null check (char_length(accepted_email) between 3 and 320),
  created_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, share_link_id, user_id),
  foreign key (org_id, project_id)
    references public.projects(org_id, id) on delete cascade,
  foreign key (org_id, share_link_id, project_id)
    references public.node_snapshot_share_links(org_id, id, project_id) on delete cascade
);
create index if not exists project_guest_access_account_idx
  on public.project_guest_access(user_id, org_id, project_id);
create index if not exists project_guest_access_project_idx
  on public.project_guest_access(org_id, project_id);

-- Tenant containment only: guest affiliation binds a backend transaction to
-- one organization. FastAPI still checks the live grant for every project
-- read and rejects guest writes. Preserve all existing access modes.
create or replace function private.tenant_context_allows(p_org_id uuid)
returns boolean language plpgsql stable security definer
set search_path to 'pg_catalog', 'public', 'private' as $$
declare
  v_user_id uuid := private.current_tenant_user_id();
  v_org_id uuid := private.current_tenant_org_id();
  v_access_kind text := private.current_tenant_access_kind();
begin
  if v_org_id is null or p_org_id is distinct from v_org_id then
    return false;
  end if;
  if v_access_kind = 'share_link' then
    return session_user = 'app_runtime' and exists (
      select 1 from public.node_snapshot_share_links as link
      where link.org_id = v_org_id
        and link.id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
    );
  end if;
  if v_user_id is null then
    return false;
  end if;
  if v_access_kind = 'member' then
    return exists (
      select 1 from public.org_members as member
      where member.user_id = v_user_id and member.org_id = v_org_id
    );
  end if;
  if v_access_kind = 'project_guest' then
    return exists (
      select 1 from public.project_guest_access as guest
      where guest.user_id = v_user_id and guest.org_id = v_org_id
    );
  end if;
  if v_access_kind = 'external_collaborator' then
    return exists (
      select 1 from public.external_collaborator_grants as grant_row
      where grant_row.account_id = v_user_id
        and grant_row.org_id = v_org_id
        and grant_row.status = 'accepted'
        and grant_row.revoked_at is null
        and (grant_row.expires_at is null or grant_row.expires_at > now())
    );
  end if;
  return false;
end;
$$;

-- Tenant integrity uses the existing generic guards; no feature-policy RPC,
-- trigger function or database role is introduced.
drop trigger if exists "00_tenant_org_guard" on public.project_guest_access;
create trigger "00_tenant_org_guard"
before insert or update on public.project_guest_access
for each row execute function private.enforce_tenant_identity(
  'projects', 'project_id', 'id', 'node_snapshot_share_links', 'share_link_id', 'id');
drop trigger if exists "01_current_tenant_write_guard" on public.project_guest_access;
create trigger "01_current_tenant_write_guard"
before insert or update on public.project_guest_access
for each row execute function private.enforce_current_tenant_write();

-- No browser Data API access. Bootstrap discovery reveals only the signed-in
-- account's affiliation records; all project content stays behind FastAPI.
revoke all on public.project_guest_access from public, anon, authenticated;
grant select on public.project_guest_access to app_runtime;
grant select, insert, update, delete on public.project_guest_access to app_request_executor;
alter table public.project_guest_access enable row level security;
alter table public.project_guest_access force row level security;
drop policy if exists backend_tenant_access_v1 on public.project_guest_access;
create policy backend_tenant_access_v1 on public.project_guest_access
to app_runtime, app_request_executor
using (private.tenant_context_allows(org_id))
with check (private.tenant_context_allows(org_id));

-- Bootstrap may read only the exact project/link metadata referenced by a
-- self affiliation, so FastAPI can evaluate its current lifecycle and recipient
-- grant before projecting usable guest membership. This grants no content
-- reads to browser roles and does not decide project permission in PostgreSQL.
drop policy if exists tenant_context_guest_discovery_v1 on public.projects;
create policy tenant_context_guest_discovery_v1 on public.projects
for select to app_runtime, app_request_executor
using (private.current_tenant_access_kind() = 'context_bootstrap' and exists (
  select 1 from public.project_guest_access guest
  where guest.org_id = projects.org_id and guest.project_id = projects.id
    and guest.user_id = private.current_tenant_user_id()
));
drop policy if exists tenant_org_wall_v1 on public.projects;
create policy tenant_org_wall_v1 on public.projects
as restrictive to app_runtime, app_request_executor
using (private.tenant_context_allows(org_id)
  or (private.current_tenant_access_kind() = 'context_bootstrap' and exists (
    select 1 from public.project_guest_access guest
    where guest.org_id = projects.org_id and guest.project_id = projects.id
      and guest.user_id = private.current_tenant_user_id()
  )))
with check (private.tenant_context_allows(org_id));

drop policy if exists tenant_context_guest_discovery_v1 on public.node_snapshot_share_links;
create policy tenant_context_guest_discovery_v1 on public.node_snapshot_share_links
for select to app_runtime, app_request_executor
using (private.current_tenant_access_kind() = 'context_bootstrap' and exists (
  select 1 from public.project_guest_access guest
  where guest.org_id = node_snapshot_share_links.org_id
    and guest.share_link_id = node_snapshot_share_links.id
    and guest.user_id = private.current_tenant_user_id()
));
drop policy if exists tenant_org_wall_v1 on public.node_snapshot_share_links;
create policy tenant_org_wall_v1 on public.node_snapshot_share_links
as restrictive to app_runtime, app_request_executor
using (private.tenant_context_allows(org_id)
  or (private.current_tenant_access_kind() = 'context_bootstrap' and exists (
    select 1 from public.project_guest_access guest
    where guest.org_id = node_snapshot_share_links.org_id
      and guest.share_link_id = node_snapshot_share_links.id
      and guest.user_id = private.current_tenant_user_id()
  )))
with check (private.tenant_context_allows(org_id));
drop policy if exists tenant_context_self_discovery_v1 on public.project_guest_access;
create policy tenant_context_self_discovery_v1 on public.project_guest_access
for select to app_runtime, app_request_executor
using (private.current_tenant_access_kind() = 'context_bootstrap'
  and user_id = private.current_tenant_user_id());
drop policy if exists tenant_org_wall_v1 on public.project_guest_access;
create policy tenant_org_wall_v1 on public.project_guest_access
as restrictive to app_runtime, app_request_executor
using (private.tenant_context_allows(org_id)
  or (private.current_tenant_access_kind() = 'context_bootstrap'
    and user_id = private.current_tenant_user_id()))
with check (private.tenant_context_allows(org_id));
drop policy if exists tenant_lifecycle_wall_v1 on public.project_guest_access;
create policy tenant_lifecycle_wall_v1 on public.project_guest_access
as restrictive to app_runtime, app_request_executor
using ((select private.organization_is_operational(org_id)))
with check ((select private.organization_is_operational(org_id)));

-- Organization names may be discovered for a persisted self affiliation.
-- Guest invitation validity and usable membership are projected by FastAPI.
drop policy if exists tenant_context_affiliation_discovery_v1 on public.organizations;
create policy tenant_context_affiliation_discovery_v1 on public.organizations
for select to app_runtime, app_request_executor
using (private.current_tenant_access_kind() = 'context_bootstrap' and (
  private.account_has_tenant_affiliation(id, private.current_tenant_user_id())
  or exists (select 1 from public.project_guest_access guest
    where guest.org_id = organizations.id and guest.user_id = private.current_tenant_user_id())
));
drop policy if exists tenant_org_wall_v1 on public.organizations;
create policy tenant_org_wall_v1 on public.organizations
as restrictive to app_runtime, app_request_executor
using (private.tenant_context_allows(org_id)
  or (private.current_tenant_access_kind() = 'context_bootstrap' and (
    private.account_has_tenant_affiliation(id, private.current_tenant_user_id())
    or exists (select 1 from public.project_guest_access guest
      where guest.org_id = organizations.id and guest.user_id = private.current_tenant_user_id())
  )))
with check (private.tenant_context_allows(org_id));
