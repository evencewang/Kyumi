-- Personal persistence is backend-only and doubly scoped by organization/user.
create table public.project_personal_states (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  preferences_initialized boolean not null default false,
  recents_initialized boolean not null default false,
  preferences jsonb not null default '{}'::jsonb check (jsonb_typeof(preferences) = 'object'),
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  recents jsonb not null default '[]'::jsonb
    check (jsonb_typeof(recents) = 'array' and jsonb_array_length(recents) <= 3),
  primary key (org_id, user_id)
);
alter table public.project_personal_states enable row level security;
alter table public.project_personal_states force row level security;
revoke all on public.project_personal_states from public, anon, authenticated;
grant select on public.project_personal_states to app_runtime;
grant select, insert, update on public.project_personal_states to app_request_executor;
create policy personal_state_access on public.project_personal_states
  to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id) and user_id = auth.uid())
  with check (private.tenant_context_allows(org_id) and user_id = auth.uid());
create policy personal_state_identity_wall on public.project_personal_states
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id) and user_id = auth.uid())
  with check (private.tenant_context_allows(org_id) and user_id = auth.uid());

-- Retain an archive boundary even when archive+restore happens while all
-- browsers are closed. Existing app versions ignore this additive column.
alter table public.projects add column recents_epoch bigint not null default 0;
create function private.bump_project_recents_epoch() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    new.recents_epoch := old.recents_epoch + 1;
  end if;
  return new;
end;
$$;
revoke all on function private.bump_project_recents_epoch() from public, anon, authenticated;
create trigger projects_recents_archive_boundary
  before update of status on public.projects
  for each row execute function private.bump_project_recents_epoch();
