-- cad-viewer-preferences: the per-person settings of the CAD viewer (cad-lab-port-v2 card 3.10;
-- design D9, R4-5A, 21.1A, 21.5A, CC23, CC26).
--
-- One row per (organization, user) on the pattern of mnt_child_count_preferences
-- (20260917140000): the tenant wall and the shape belong to the database, the value rules to
-- FastAPI. The settings are the lab viewer's per-person keys (Settings menu, Measure switches,
-- snap choices, view pill, panel states, plane colours), saved field by field: `settings` is a
-- JSON object patched key by key by the `current` route, so a field the client has not set is
-- simply absent and the lab's default applies (21.8C). The per-file choices (Display, Up axis,
-- density) live in the existing file_version_viewer_preferences under a `cad` key and need no
-- schema change.
--
-- The change event: one self-scoped catalogue row, cad_viewer_settings.changed.v1 (CC23), so a
-- person's other tabs update live over the organization stream (R4-5A). Its payload names the
-- person, the scope (`person` or `file`) and the file version (null for the person's row).
--
-- The erasure inventory (private.organization_erasure_inventory) counts every public table with
-- an org_id column through pg_catalog, so this table joins it without a re-creation.

create table public.cad_viewer_preferences (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint cad_viewer_preferences_pkey primary key (org_id, user_id),
  constraint cad_viewer_preferences_settings_object check (jsonb_typeof(settings) = 'object'),
  constraint cad_viewer_preferences_settings_size check (octet_length(settings::text) <= 16384)
);

comment on table public.cad_viewer_preferences is
  'Per-person CAD viewer settings (the lab viewer''s Settings menu, Measure switches, snap choices, view pill and panel states), one JSON object patched field by field by FastAPI; the database owns only the shape (an object of at most 16 KiB) and the tenant wall.';

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads, and the request executor reads and writes the caller row.
revoke all on public.cad_viewer_preferences from public, anon, authenticated;
alter table public.cad_viewer_preferences enable row level security;
alter table public.cad_viewer_preferences force row level security;
grant select on public.cad_viewer_preferences to app_runtime;
grant select, insert, update on public.cad_viewer_preferences to app_request_executor;

-- Permissive tenant access, split by operation (no end-user product policy).
create policy backend_tenant_select_v1 on public.cad_viewer_preferences
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.cad_viewer_preferences
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.cad_viewer_preferences
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- Restrictive tenant walls (standard shape, shared with the other
-- tenant-contained tables).
create policy tenant_org_wall_v1 on public.cad_viewer_preferences
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.cad_viewer_preferences
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    cad_viewer_preferences.org_id)))
  with check ((select private.organization_is_operational(
    cad_viewer_preferences.org_id)));

-- The settings change event (CC23): self-scoped, the person's own tabs only.
insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values
  ('cad_viewer_settings.changed.v1', 1, 'self', null, '{user_id,scope,file_version_id}', 1024)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;
