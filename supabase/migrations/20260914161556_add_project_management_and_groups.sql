-- Persisted shape: project numbers are optional labels, never identities.
alter table public.projects add column project_number text;

-- Persisted shape and tenant-composite identity constraints only.
create table public.project_groups (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  creator_user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  description text,
  visibility text not null default 'just_me'
    constraint project_groups_visibility_check check (visibility in ('just_me', 'everyone')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_groups_org_id_id_key unique (org_id, id)
);

create table public.project_group_memberships (
  org_id uuid not null,
  group_id uuid not null,
  project_id uuid not null,
  added_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (group_id, project_id),
  constraint project_group_memberships_group_fkey foreign key (org_id, group_id)
    references public.project_groups(org_id, id) on delete cascade,
  constraint project_group_memberships_project_fkey foreign key (org_id, project_id)
    references public.projects(org_id, id) on delete cascade
);

-- Tenant containment and coarse service access. Privacy, capabilities and
-- archive behavior belong exclusively to FastAPI, not these policies.
alter table public.project_groups enable row level security;
alter table public.project_groups force row level security;
alter table public.project_group_memberships enable row level security;
alter table public.project_group_memberships force row level security;
revoke all on public.project_groups, public.project_group_memberships from public, anon, authenticated;
grant select on public.project_groups, public.project_group_memberships to app_runtime;
grant select, insert, update, delete on public.project_groups, public.project_group_memberships to app_request_executor;
create policy backend_tenant_access_v1 on public.project_groups
  to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.project_groups
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.project_group_memberships
  to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.project_group_memberships
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
