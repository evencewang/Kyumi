-- complete-mnt-side-card-data: Related supplemental file association (#64).
--
-- Classification (database-boundary checklist): persisted shape + standard
-- organization tenant-wall RLS + relational integrity/provenance only.
--   * persisted shape: one association row binding one File Version to one
--     exact Check-in with exactly one canonical classification.
--   * relational integrity: tenant-bound composite FKs to the exact Check-in
--     and File Version; at most one active association per exact
--     Check-in/File Version; removal provenance is all-null or all-set.
--   * provenance immutability: the app request executor receives UPDATE on
--     the removal columns only, so association provenance cannot be
--     rewritten and rows are never deleted (removal is soft). The
--     operation-split permissive UPDATE policy makes soft removal one-way:
--     only an active row is updatable, and only into the complete
--     all-removal-provenance-set state. The restrictive walls add the
--     standard operational-organization lifecycle gate alongside the
--     organization tenant wall.
-- No end-user product-policy RLS, no trigger, no function, no feature role;
-- eligibility, capability, and lifecycle decisions stay in FastAPI. All
-- statements are additive: no data rewrite, no renumbering.

create table public.related_file_associations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  checkin_id uuid not null,
  file_version_id uuid not null,
  classification text not null,
  associated_by uuid not null references public.profiles(id),
  associated_at timestamptz not null default now(),
  associated_operation_id uuid not null,
  removed_at timestamptz,
  removed_by uuid references public.profiles(id),
  removed_operation_id uuid,
  constraint related_file_associations_org_id_id_key unique (org_id, id),
  constraint related_file_associations_classification_check
    check (classification in ('analysis', 'test', 'datasheet', 'photo', 'document', 'others')),
  constraint related_file_associations_removal_provenance_check check (
    (removed_at is null and removed_by is null and removed_operation_id is null)
    or (removed_at is not null and removed_by is not null and removed_operation_id is not null)
  ),
  constraint related_file_associations_tenant_checkin_fkey
    foreign key (org_id, checkin_id)
    references public.checkins (org_id, id) on delete cascade,
  constraint related_file_associations_tenant_file_version_fkey
    foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade
);

comment on table public.related_file_associations is
  'Supplemental (Related) association of one File Version to one exact Check-in. Additive metadata only: it never writes native checkin_files roles, review or share package composition, or check-in immutability. Re-association after a soft removal inserts a new provenance row.';
comment on column public.related_file_associations.associated_by is
  'Actor who associated the file version; plain uuid following the created_by pattern so a later-deleted profile cannot destroy the identity.';
comment on column public.related_file_associations.associated_operation_id is
  'Source association command operation id (idempotent receipt link).';
comment on column public.related_file_associations.removed_at is
  'Soft removal: non-null marks the association removed; the underlying project file is never deleted or altered.';

-- At most one active association per exact Check-in/File Version; also the
-- covering index for exact Check-in reads and the association-aware download
-- target.
create unique index related_file_associations_one_active
  on public.related_file_associations (org_id, checkin_id, file_version_id)
  where removed_at is null;

-- Tenant containment + provenance immutability only. Association
-- eligibility and lifecycle are FastAPI decisions.
alter table public.related_file_associations enable row level security;
alter table public.related_file_associations force row level security;
revoke all on public.related_file_associations from public, anon, authenticated;
grant select on public.related_file_associations to app_runtime;
-- Association provenance is insert-only: UPDATE is granted on the removal
-- columns so soft removal (compare-and-set) works while association identity,
-- classification, and provenance stay immutable at the database boundary.
grant select, insert on public.related_file_associations to app_request_executor;
grant update (removed_at, removed_by, removed_operation_id)
  on public.related_file_associations to app_request_executor;

-- Permissive tenant access, deliberately split by operation (clause order
-- follows the PostgreSQL CREATE POLICY grammar: AS, then FOR, then TO).
-- The UPDATE policy makes soft removal one-way at the database boundary:
-- only an active row (all removal provenance null) is visible to UPDATE,
-- and the only accepted outcome is a row carrying the complete removal
-- provenance. There is no other permissive policy covering UPDATE, so a
-- removed row can never be rewritten, re-activated, or selectively
-- stripped: a second UPDATE matches nothing through USING, and clearing or
-- partially setting the removal columns fails WITH CHECK. This is
-- provenance/relational integrity, not end-user product policy.
create policy backend_tenant_select_v1 on public.related_file_associations
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.related_file_associations
  as permissive for insert to app_runtime, app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.related_file_associations
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id)
    and removed_at is null and removed_by is null and removed_operation_id is null)
  with check (private.tenant_context_allows(org_id)
    and removed_at is not null and removed_by is not null and removed_operation_id is not null);

-- Restrictive tenant walls (no end-user product policy lives here): the
-- organization boundary, and the standard operational-organization lifecycle
-- wall shared by the tenant-contained tables.
create policy tenant_org_wall_v1 on public.related_file_associations
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.related_file_associations
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    related_file_associations.org_id)))
  with check ((select private.organization_is_operational(
    related_file_associations.org_id)));
