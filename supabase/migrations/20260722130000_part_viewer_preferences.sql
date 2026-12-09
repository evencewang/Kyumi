-- Part-scoped per-user viewer preferences.
--
-- The version-tree layout (node drag offsets) is presentation state for a PART,
-- but it was stored inside file_version_viewer_preferences rows, which are keyed
-- by file version. Changing the representative member therefore swapped which
-- preferences row the tree read, and the layout appeared to jump. Tree layout
-- now lives here, keyed by (part, user). Camera/viewer state for individual
-- saved versions stays in file_version_viewer_preferences.

create table public.part_viewer_preferences (
  org_id uuid not null,
  part_id uuid not null,
  user_id uuid not null,
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint part_viewer_preferences_pkey
    primary key (part_id, user_id),
  constraint part_viewer_preferences_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint part_viewer_preferences_part_id_fkey
    foreign key (org_id, part_id)
    references public.parts (org_id, id) on delete cascade,
  constraint part_viewer_preferences_user_id_fkey
    foreign key (user_id) references auth.users (id) on delete cascade
);

comment on table public.part_viewer_preferences is
  'Per-user presentation preferences for a Part (version-tree layout offsets); the parts route reads and writes only the caller row.';

grant select on public.part_viewer_preferences to app_runtime;
grant select, insert, update on public.part_viewer_preferences to app_request_executor;

alter table public.part_viewer_preferences enable row level security;
alter table public.part_viewer_preferences force row level security;

create policy backend_tenant_access_v1 on public.part_viewer_preferences
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.part_viewer_preferences as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(part_viewer_preferences.org_id)))
  with check ((select private.organization_is_operational(part_viewer_preferences.org_id)));
