-- Additive group identity/recovery metadata. Existing IDs, names and memberships
-- are preserved, including legacy duplicate normalized names. FastAPI owns
-- namespace rules/permissions; existing forced tenant RLS and grants apply.
alter table public.project_groups
  add column version bigint not null default 1,
  add column deleted_at timestamptz,
  add column restore_project_ids uuid[],
  add column creation_operation_id uuid,
  add column creation_request_hash text;

-- Nullable legacy keys do not collide. New request identity is caller+tenant.
create unique index project_groups_creation_operation_key
  on public.project_groups(org_id, creator_user_id, creation_operation_id)
  where creation_operation_id is not null;
