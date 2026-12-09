-- Persisted shape + relational integrity: immutable assignment provenance.
-- History never grants access; FastAPI authorizes through the CURRENT file.
create table public.quick_review_assignments (
  quick_review_item_id uuid primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  file_id uuid not null,
  file_version_id uuid not null,
  project_id uuid not null,
  part_id uuid not null,
  part_release_id uuid not null,
  created_root_release_id uuid,
  assigned_by uuid not null,
  operation_id uuid not null,
  assigned_at timestamptz not null default now(),
  foreign key (org_id, quick_review_item_id) references public.quick_review_items(org_id,id) on delete cascade,
  foreign key (org_id, file_id) references public.files(org_id,id) on delete cascade,
  foreign key (org_id, file_version_id) references public.file_versions(org_id,id) on delete cascade,
  foreign key (org_id, project_id) references public.projects(org_id,id) on delete cascade,
  foreign key (org_id, part_id) references public.parts(org_id,id) on delete cascade,
  foreign key (org_id, part_release_id) references public.nodes(org_id,id) on delete cascade,
  foreign key (org_id, created_root_release_id) references public.nodes(org_id,id) on delete cascade
);

-- Tenant containment + coarse service identity. No end-user policy in SQL.
alter table public.quick_review_assignments enable row level security;
alter table public.quick_review_assignments force row level security;
revoke all on public.quick_review_assignments from public, anon, authenticated;
grant select on public.quick_review_assignments to app_runtime;
grant select, insert, delete on public.quick_review_assignments to app_request_executor;
revoke update on public.quick_review_assignments from app_runtime, app_request_executor;
create policy backend_tenant_access_v1 on public.quick_review_assignments
  to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.quick_review_assignments as restrictive
  to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id));

-- Integrity/provenance contraction: owner-only adoption keeps content timestamps.
-- All OTHER columns must remain identical; ordinary updates keep the same
-- existing set_updated_at function. FastAPI is the only adoption author.
create or replace trigger files_set_updated_at before update on public.files
for each row when (
  not ((old.project_id, old.quick_review_item_id) is distinct from (new.project_id, new.quick_review_item_id)
    and (to_jsonb(old) - array['project_id','quick_review_item_id'])
      is not distinct from (to_jsonb(new) - array['project_id','quick_review_item_id']))
) execute function public.set_updated_at();
create or replace trigger threads_set_updated_at before update on public.threads
for each row when (
  not ((old.project_id, old.quick_review_item_id, old.part_id, old.checkin_id)
    is distinct from (new.project_id, new.quick_review_item_id, new.part_id, new.checkin_id)
    and (to_jsonb(old) - array['project_id','quick_review_item_id','part_id','checkin_id'])
      is not distinct from (to_jsonb(new) - array['project_id','quick_review_item_id','part_id','checkin_id']))
) execute function public.set_updated_at();
