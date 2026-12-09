-- cad-annotations: GD&T frames, datums, texts, surface finishes and welds on one file version, shared
-- with everyone who can see the file (cad-lab-port-v2 card 7.3; design D8, 28.3A, 29.3A, R3-10A,
-- PK6 A, CC26).
--
-- One row per item, keyed by organisation, file version and the item's id; indexed by the part's
-- topology digest and its entity so a later conversion of the same part finds them (D8). The row
-- holds the lab's own normalised record (annotation-model.js: type, anchor, position, normal,
-- boxOffset3d, leader, standard, the type's content, raisedBy, timestamps; `semantic` reserved
-- and null for AP242) as JSON, at most 32 KiB; the database owns the shape and the tenant wall,
-- FastAPI the value rules, the lab the content (R4-1A). Anyone with files.write edits (29.3A);
-- the last save wins and the other person's view refreshes with a short notice (R3-10A), so every
-- write bumps `version` (a fresh uuid) and appends cad_annotations.changed.v1 on the project
-- stream. Items do not carry to a new revision: a new file version has none (R3-10A).
--
-- The erasure inventory counts every public table with an org_id column through pg_catalog, so
-- this table joins it without a re-creation (as cad_viewer_preferences and cad_kept_measurements).

create table public.cad_annotations (
  org_id uuid not null references public.organizations (id) on delete cascade,
  file_version_id uuid not null,
  id uuid not null,
  kind text not null,
  part_id text not null,
  topology_digest text,
  entity jsonb,
  standard text not null default 'asme',
  semantic jsonb,
  record jsonb not null,
  added_by uuid references auth.users (id) on delete set null,
  version uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cad_annotations_pkey primary key (org_id, file_version_id, id),
  constraint cad_annotations_file_version_id_fkey foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade,
  constraint cad_annotations_kind_check check (kind in ('gdt', 'datum', 'text', 'finish', 'weld')),
  constraint cad_annotations_standard_check check (standard in ('asme', 'iso')),
  constraint cad_annotations_entity_shape check (entity is null or jsonb_typeof(entity) = 'object'),
  constraint cad_annotations_semantic_shape check (semantic is null or jsonb_typeof(semantic) = 'object'),
  constraint cad_annotations_record_object check (jsonb_typeof(record) = 'object'),
  constraint cad_annotations_record_size check (octet_length(record::text) <= 32768)
);

comment on table public.cad_annotations is
  'GD&T frames, datums, texts, surface finishes and welds on one file version, shared with everyone who can see the file: the lab viewer''s normalised annotation record as JSON (at most 32 KiB), keyed by the part''s topology digest and entity, versioned per item (last save wins); the database owns the shape and the tenant wall.';
comment on column public.cad_annotations.semantic is
  'Reserved for AP242 semantic PMI; null until then (the lab''s annotation-model.js keeps it null).';

create index cad_annotations_part_idx
  on public.cad_annotations (org_id, file_version_id, part_id, topology_digest);

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads, and the request executor reads and writes.
revoke all on public.cad_annotations from public, anon, authenticated;
alter table public.cad_annotations enable row level security;
alter table public.cad_annotations force row level security;
grant select on public.cad_annotations to app_runtime;
grant select, insert, update, delete on public.cad_annotations to app_request_executor;

create policy backend_tenant_select_v1 on public.cad_annotations
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.cad_annotations
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.cad_annotations
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_delete_v1 on public.cad_annotations
  as permissive for delete to app_request_executor
  using (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.cad_annotations
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.cad_annotations
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(cad_annotations.org_id)))
  with check ((select private.organization_is_operational(cad_annotations.org_id)));

-- The change event: project-scoped, everyone who may read the project; the other person's
-- viewer refreshes the item with a short notice (R3-10A; the pattern of issue.changed.v1).
insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values
  ('cad_annotations.changed.v1', 1, 'project', 'project.read', '{file_version_id,annotation_id,kind,actor_user_id}', 1024)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;
