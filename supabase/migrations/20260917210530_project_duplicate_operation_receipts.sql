-- Additive, private, actor-scoped receipt. No FK to Projects: deleting a copy
-- must never turn a lost-response retry into another creation.
create table private.project_duplicate_operations (
  org_id uuid not null references public.organizations(id) on delete cascade,
  actor_user_id uuid not null references public.profiles(id) on delete cascade,
  operation_id uuid not null,
  source_project_id uuid not null,
  copy_project_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (org_id, actor_user_id, operation_id)
);
alter table private.project_duplicate_operations enable row level security;
alter table private.project_duplicate_operations force row level security;
revoke all on private.project_duplicate_operations from public, anon, authenticated;
grant select on private.project_duplicate_operations to app_runtime;
grant select, insert on private.project_duplicate_operations to app_request_executor;
create policy project_duplicate_actor_scope on private.project_duplicate_operations
  to app_runtime, app_request_executor
  using (org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and actor_user_id = (select auth.uid()))
  with check (org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and actor_user_id = (select auth.uid()));
