-- 01f-order: one shared custom order for the child nodes under a parent on the
-- Master Node Tree (ui-fixes-2026-10-02 card 01f-order, rulings 1A, 3A, 4A).
--
-- One row per (project, parent definition): the parent's child usage ids in the
-- order a project editor arranged them in the "On the stage" menu. Every reader
-- of the project sees it (rail, canvas, menu); only `part.move` holders change
-- it. The order is a display order, kept apart from `assembly_usages.sort_order`,
-- which is revision-significant (frozen into assembly_revision_usages).
--
-- Database-boundary checklist, on the mnt_child_count_preferences (20260917140000)
-- and cad_kept_measurements (20261001110000) pattern:
--   * persisted shape: the whole list of usage ids (1..5000), who saved it last
--     and when. Whole-list replace, last write wins; no row_version.
--   * relational integrity: PK (project_id, parent_part_id); the row goes with
--     its organization, its project and its parent definition (cascades); the
--     parent must belong to the same project. FastAPI checks every id is a live
--     usage under that parent before writing (usage ids are not FK-checkable as
--     an array); a usage retired or moved later is dropped by the reader.
--   * tenant containment: standard organization tenant-wall RLS, browser roles
--     revoked, the standard operational-organization lifecycle wall. No trigger,
--     no function, no event, no backfill. The erasure inventory counts every
--     public table with an org_id column through pg_catalog (no re-creation).

create table public.mnt_child_orders (
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null,
  parent_part_id uuid not null,
  usage_ids uuid[] not null,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint mnt_child_orders_pkey primary key (project_id, parent_part_id),
  constraint mnt_child_orders_project_id_fkey foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint mnt_child_orders_parent_part_id_fkey foreign key (org_id, parent_part_id, project_id)
    references public.parts (org_id, id, project_id) on delete cascade,
  constraint mnt_child_orders_usage_ids_count check (cardinality(usage_ids) between 1 and 5000)
);

comment on table public.mnt_child_orders is
  'The shared Master Node Tree display order of a parent''s child usages (01f-order), set by project editors (part.move) and read by every project reader; whole-list replace by FastAPI, which validates the usage ids; the database owns only the shape and the tenant wall.';

create index mnt_child_orders_org_project_idx
  on public.mnt_child_orders (org_id, project_id);

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads, and the request executor reads, writes and deletes.
revoke all on public.mnt_child_orders from public, anon, authenticated;
alter table public.mnt_child_orders enable row level security;
alter table public.mnt_child_orders force row level security;
grant select on public.mnt_child_orders to app_runtime;
grant select, insert, update, delete on public.mnt_child_orders to app_request_executor;

-- Permissive tenant access, split by operation (no end-user product policy).
create policy backend_tenant_select_v1 on public.mnt_child_orders
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.mnt_child_orders
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.mnt_child_orders
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_delete_v1 on public.mnt_child_orders
  as permissive for delete to app_request_executor
  using (private.tenant_context_allows(org_id));

-- Restrictive tenant walls (standard shape, shared with the other
-- tenant-contained tables).
create policy tenant_org_wall_v1 on public.mnt_child_orders
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.mnt_child_orders
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    mnt_child_orders.org_id)))
  with check ((select private.organization_is_operational(
    mnt_child_orders.org_id)));
