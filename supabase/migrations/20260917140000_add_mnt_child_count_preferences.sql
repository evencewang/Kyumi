-- complete-mnt-controls-and-preferences: per-user MNT children-shown-per-parent
-- default (#72).
--
-- Database-boundary checklist, statement by statement:
--   * persisted shape: one scalar row per (organization, user) with the
--     chosen children-per-parent default. No JSON blob, no extra timestamps
--     (an upserted scalar never needs created/updated provenance), no range
--     business CHECK — the 2..8 product rule lives in FastAPI where every
--     other capability decision lives.
--   * relational integrity: PK (org_id, user_id) makes the upsert and the
--     per-user isolation structural; cascading FKs to the organization and
--     the auth user delete the row with its owner.
--   * tenant containment: standard organization tenant-wall RLS, browser
--     roles revoked, and the standard operational-organization lifecycle
--     wall. No trigger, no function, no feature role, no backfill, no
--     end-user product-policy RLS.

create table public.mnt_child_count_preferences (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  children_per_parent integer not null default 5,
  constraint mnt_child_count_preferences_pkey primary key (org_id, user_id)
);

comment on table public.mnt_child_count_preferences is
  'Per-user MNT default for children shown per parent (2..8, default 5); the value rule lives in FastAPI, the database owns only shape and the tenant wall.';

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads, and the request executor reads and writes the caller row.
revoke all on public.mnt_child_count_preferences from public, anon, authenticated;
alter table public.mnt_child_count_preferences enable row level security;
alter table public.mnt_child_count_preferences force row level security;
grant select on public.mnt_child_count_preferences to app_runtime;
grant select, insert, update on public.mnt_child_count_preferences to app_request_executor;

-- Permissive tenant access, split by operation (no end-user product policy).
create policy backend_tenant_select_v1 on public.mnt_child_count_preferences
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.mnt_child_count_preferences
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.mnt_child_count_preferences
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- Restrictive tenant walls (standard shape, shared with the other
-- tenant-contained tables).
create policy tenant_org_wall_v1 on public.mnt_child_count_preferences
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.mnt_child_count_preferences
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    mnt_child_count_preferences.org_id)))
  with check ((select private.organization_is_operational(
    mnt_child_count_preferences.org_id)));
