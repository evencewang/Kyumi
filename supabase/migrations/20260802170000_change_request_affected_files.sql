-- Affected files record filing intent, not the eventual Check-in contents.
-- Canonical file identities keep the history useful after fileset membership changes.

create table public.change_request_affected_files (
  org_id uuid not null,
  request_id uuid not null,
  file_id uuid not null,
  constraint change_request_affected_files_pkey
    primary key (request_id, file_id),
  constraint change_request_affected_files_org_request_key
    unique (org_id, request_id, file_id),
  constraint change_request_affected_files_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint change_request_affected_files_request_fkey
    foreign key (org_id, request_id)
    references public.change_requests (org_id, id) on delete cascade,
  constraint change_request_affected_files_file_fkey
    foreign key (org_id, file_id)
    references public.files (org_id, id)
);

comment on table public.change_request_affected_files is
  'Canonical files a filer expected a Change Request to affect. Descriptive history, not a Check-in or release gate.';

create index change_request_affected_files_org_file_idx
  on public.change_request_affected_files (org_id, file_id, request_id);

grant select on public.change_request_affected_files to app_runtime;
grant select, insert, delete on public.change_request_affected_files
  to app_request_executor;

alter table public.change_request_affected_files enable row level security;
alter table public.change_request_affected_files force row level security;

create policy backend_tenant_access_v1 on public.change_request_affected_files
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.change_request_affected_files as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.change_request_affected_files as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(change_request_affected_files.org_id)))
  with check ((select private.organization_is_operational(change_request_affected_files.org_id)));

create trigger "00_tenant_org_guard"
before insert or update on public.change_request_affected_files
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.change_request_affected_files
for each row execute function private.enforce_current_tenant_write();
