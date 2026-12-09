-- file-version-orientations: the Up and Front of one file revision, shared by everyone who can
-- read the file (OpenSpec change view-cube-axes, design 1; KYU-302; Jimmy 20 Oct "1B", "2B",
-- "3A", "Anyone, any revision").
--
-- One row per (organisation, file version), only when the revision is turned away from the
-- default: no row means Up +Z, Front -Y. Up is any of the six axes and Front one of the four
-- square to it; the database owns that shape and the tenant wall, FastAPI the permission
-- (files.read to read, files.write to change, on any revision) and the reset (saving +Z / -Y
-- deletes the row). Rows are never copied to a new revision: a new file version starts at the
-- default. The last write wins and appends cad_orientation.changed.v1 on the project stream,
-- so everyone viewing the revision turns with it.
--
-- The erasure inventory counts every public table with an org_id column through pg_catalog, so
-- this table joins it without a re-creation (as cad_annotations and cad_viewer_preferences).
--
-- Rollback: drop the table, delete the domain_event_outbox rows of event type
-- cad_orientation.changed.v1 (their foreign key to the catalogue has no cascade), then delete the
-- catalogue row.

create table public.file_version_orientations (
  org_id uuid not null references public.organizations (id) on delete cascade,
  file_version_id uuid not null,
  up text not null,
  front text not null,
  set_by uuid references auth.users (id) on delete set null,
  set_at timestamptz not null default now(),
  constraint file_version_orientations_pkey primary key (org_id, file_version_id),
  constraint file_version_orientations_file_version_id_fkey foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade,
  constraint file_version_orientations_up_check check (up in ('+X', '-X', '+Y', '-Y', '+Z', '-Z')),
  constraint file_version_orientations_front_check check (front in ('+X', '-X', '+Y', '-Y', '+Z', '-Z')),
  constraint file_version_orientations_axes_differ check (right(up, 1) <> right(front, 1))
);

comment on table public.file_version_orientations is
  'Up and Front of one file revision, shared by everyone who can read the file: a viewing choice, never file content. No row means the default (+Z up, -Y front); rows never carry to a new revision. The database owns the shape and the tenant wall; FastAPI checks files.write and the last write wins.';

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads, and the request executor reads and writes (a reset deletes).
revoke all on public.file_version_orientations from public, anon, authenticated;
alter table public.file_version_orientations enable row level security;
alter table public.file_version_orientations force row level security;
grant select on public.file_version_orientations to app_runtime;
grant select, insert, update, delete on public.file_version_orientations to app_request_executor;

create policy backend_tenant_select_v1 on public.file_version_orientations
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.file_version_orientations
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.file_version_orientations
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_delete_v1 on public.file_version_orientations
  as permissive for delete to app_request_executor
  using (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.file_version_orientations
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.file_version_orientations
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(file_version_orientations.org_id)))
  with check ((select private.organization_is_operational(file_version_orientations.org_id)));

-- The change event: project-scoped, everyone who may read the project's files; their viewers
-- turn to the new orientation with a short notice naming who changed it. A file without a
-- project (a Quick Review item) emits nothing.
insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values
  ('cad_orientation.changed.v1', 1, 'project', 'files.read', '{file_version_id,up,front,actor_user_id,actor_name}', 2048)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;

-- Backfill (Jimmy 20 Oct "2B": the most recent person's setting on each file becomes the shared
-- value). For each file version, the most recently updated person row that names a CAD Up axis
-- (updated_at desc, then user id) decides: `Y` becomes +Y up, +Z front, set by that person at
-- that time (approximate: updated_at moves with any setting); `Z` leaves the default (no row).
-- Person settings are left untouched; a re-run changes nothing.
insert into public.file_version_orientations (org_id, file_version_id, up, front, set_by, set_at)
select latest.org_id, latest.file_version_id, '+Y', '+Z', latest.user_id, latest.updated_at
from (
  select distinct on (preference.file_version_id)
         preference.org_id,
         preference.file_version_id,
         preference.user_id,
         preference.updated_at,
         preference.viewer_prefs -> 'cad' ->> 'upAxis' as up_axis
  from public.file_version_viewer_preferences as preference
  where preference.viewer_prefs -> 'cad' ->> 'upAxis' is not null
  order by preference.file_version_id, preference.updated_at desc, preference.user_id
) as latest
where latest.up_axis = 'Y'
on conflict on constraint file_version_orientations_pkey do nothing;
