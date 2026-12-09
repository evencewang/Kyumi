-- cad-kept-measurements: a person's kept measurements and Measure History on one file version
-- (cad-lab-port-v2 card 6.3; design D8, 28.4A, R2-8A, R3-9A, CC26).
--
-- One row per (organization, user, file version), on the pattern of cad_viewer_preferences
-- (20260930120000): the tenant wall and the shape belong to the database, the value rules to
-- FastAPI. `measurements` is the whole list the lab's measurement-history.js keeps (up to 50
-- records: the picked entities, the result, the frame, the method, notes, a kept flag), saved in
-- one PUT and read back in one GET; the lab normalises what it reads. `bundle_id` tags the list
-- with the conversion (the lab bundle id) it was made on: after a reconversion the viewer shows the
-- list once as made on an earlier conversion, then clears it (R3-9A). No event: the list is one
-- person's own working state, saved whole from the tab that holds it.
--
-- The erasure inventory (private.organization_erasure_inventory) counts every public table with
-- an org_id column through pg_catalog, so this table joins it without a re-creation, as
-- cad_viewer_preferences did (CC26's "re-creates the inventory" is met by that rule). The row
-- goes with its organization, its user and its file version (cascades).

create table public.cad_kept_measurements (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  file_version_id uuid not null,
  bundle_id text not null,
  measurements jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  constraint cad_kept_measurements_pkey primary key (org_id, user_id, file_version_id),
  constraint cad_kept_measurements_file_version_id_fkey foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade,
  constraint cad_kept_measurements_bundle_id_check check (bundle_id ~ '^[0-9a-f]{64}$'),
  constraint cad_kept_measurements_measurements_array check (jsonb_typeof(measurements) = 'array'),
  constraint cad_kept_measurements_measurements_count check (jsonb_array_length(measurements) <= 50),
  constraint cad_kept_measurements_measurements_size check (octet_length(measurements::text) <= 262144)
);

comment on table public.cad_kept_measurements is
  'A person''s kept measurements and Measure History on one file version (the lab viewer''s measurement-history list, up to 50 records, at most 256 KiB), saved whole by FastAPI and tagged with the lab bundle id it was made on; the database owns only the shape and the tenant wall.';
comment on column public.cad_kept_measurements.bundle_id is
  'The lab bundle id (the row''s bundle_digest) the list was made on; a list from another conversion is shown once as older, then cleared by the viewer (R3-9A).';

create index cad_kept_measurements_file_version_idx
  on public.cad_kept_measurements (org_id, file_version_id);

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads, and the request executor reads and writes the caller's row.
revoke all on public.cad_kept_measurements from public, anon, authenticated;
alter table public.cad_kept_measurements enable row level security;
alter table public.cad_kept_measurements force row level security;
grant select on public.cad_kept_measurements to app_runtime;
grant select, insert, update, delete on public.cad_kept_measurements to app_request_executor;

-- Permissive tenant access, split by operation (no end-user product policy).
create policy backend_tenant_select_v1 on public.cad_kept_measurements
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.cad_kept_measurements
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.cad_kept_measurements
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_delete_v1 on public.cad_kept_measurements
  as permissive for delete to app_request_executor
  using (private.tenant_context_allows(org_id));

-- Restrictive tenant walls (standard shape, shared with the other
-- tenant-contained tables).
create policy tenant_org_wall_v1 on public.cad_kept_measurements
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.cad_kept_measurements
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    cad_kept_measurements.org_id)))
  with check ((select private.organization_is_operational(
    cad_kept_measurements.org_id)));
