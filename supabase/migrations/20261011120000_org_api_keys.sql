-- Organization API keys (kyumi-app#128, OpenSpec change org-api-keys).
--
-- A member issues read-only keys for themselves in one organization. Every run
-- of a key needs an API session that the key's issuer approved, signed in, in
-- the last hour. FastAPI owns everything else: token formats and hashing,
-- scopes, expiry, revocation, who may see, revoke and approve, the 10-minute
-- approval window and the 1-hour session lifetime.
--
-- Database-boundary checklist, on the node_snapshot_share_links
-- (20260816201637) and mnt_child_orders (20261004120000) pattern:
--   * persisted shape: a key's name, the sha256 of the key, its last four
--     characters, its scopes, expiry, last use and revocation; a session's
--     sha256, user code, approval window, request origin and decision. Neither
--     secret is stored.
--   * relational integrity: a key belongs to a current membership (composite
--     FK to org_members, so a member's keys go when they leave); a session
--     belongs to its key; unique hashes; one pending user code per organization;
--     revocation and decision shapes; a key's name, scopes, expiry and hash are
--     immutable (column-limited UPDATE grants), rows leave only by cascade.
--   * tenant containment: standard organization tenant-wall RLS, browser roles
--     revoked, the standard operational-organization lifecycle wall. No trigger,
--     no function, no event, no backfill.

create table public.org_api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null,
  name text not null,
  token_hash bytea not null,
  token_hint text not null,
  scopes text[] not null,
  expires_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  constraint org_api_keys_org_id_id_key unique (org_id, id),
  constraint org_api_keys_token_hash_key unique (token_hash),
  constraint org_api_keys_member_fkey foreign key (org_id, user_id)
    references public.org_members (org_id, user_id) on delete cascade,
  constraint org_api_keys_name_length check (char_length(name) between 1 and 80),
  constraint org_api_keys_token_hash_length check (octet_length(token_hash) = 32),
  constraint org_api_keys_token_hint_length check (char_length(token_hint) = 4),
  constraint org_api_keys_scopes_present check (cardinality(scopes) > 0),
  constraint org_api_keys_expiry_after_creation check (expires_at is null or expires_at > created_at),
  -- The revoker may later be erased (set null); a revoker never exists without a revocation.
  constraint org_api_keys_revocation_shape check (revoked_by is null or revoked_at is not null)
);

comment on table public.org_api_keys is
  'A member''s read-only API keys in one organization (kyumi-app#128). Only the sha256 of a key is kept. FastAPI owns scopes, expiry, revocation and who may see or revoke; the database owns only the shape and the tenant wall.';

create index org_api_keys_member_idx
  on public.org_api_keys (org_id, user_id, created_at desc);

create table public.org_api_key_sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  api_key_id uuid not null,
  token_hash bytea not null,
  user_code text not null,
  status text not null default 'pending',
  requested_at timestamptz not null default clock_timestamp(),
  approve_by timestamptz not null,
  requested_ip text,
  requested_user_agent text,
  decided_at timestamptz,
  expires_at timestamptz,
  constraint org_api_key_sessions_token_hash_key unique (token_hash),
  constraint org_api_key_sessions_api_key_id_fkey foreign key (org_id, api_key_id)
    references public.org_api_keys (org_id, id) on delete cascade,
  -- The status is pending, approved or denied, each with its own shape. Only
  -- the key's issuer decides, so the decider is the key's user_id.
  constraint org_api_key_sessions_decision_shape check (
    (status = 'pending' and decided_at is null and expires_at is null)
    or (status = 'approved' and decided_at is not null and expires_at is not null)
    or (status = 'denied' and decided_at is not null and expires_at is null)
  ),
  constraint org_api_key_sessions_token_hash_length check (octet_length(token_hash) = 32),
  constraint org_api_key_sessions_user_code_length check (char_length(user_code) = 9),
  constraint org_api_key_sessions_approve_by_after_request check (approve_by > requested_at),
  constraint org_api_key_sessions_requested_ip_length check (char_length(requested_ip) <= 64),
  constraint org_api_key_sessions_user_agent_length check (char_length(requested_user_agent) <= 200)
);

comment on table public.org_api_key_sessions is
  'One run of an API key, approved by the key''s issuer for an hour (kyumi-app#128). Only the sha256 of the session token is kept. FastAPI owns the approval window, the lifetime and who may approve; the database owns only the shape and the tenant wall.';

create unique index org_api_key_sessions_pending_code_idx
  on public.org_api_key_sessions (org_id, user_code)
  where status = 'pending';

create index org_api_key_sessions_key_idx
  on public.org_api_key_sessions (org_id, api_key_id, requested_at desc);

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads; the request executor reads, inserts and updates named columns.
-- No DELETE grant: rows leave only by cascade.
revoke all on public.org_api_keys, public.org_api_key_sessions from public, anon, authenticated;
alter table public.org_api_keys enable row level security;
alter table public.org_api_keys force row level security;
alter table public.org_api_key_sessions enable row level security;
alter table public.org_api_key_sessions force row level security;
grant select on public.org_api_keys, public.org_api_key_sessions to app_runtime;
grant select, insert on public.org_api_keys, public.org_api_key_sessions to app_request_executor;
grant update (last_used_at, revoked_at, revoked_by) on public.org_api_keys to app_request_executor;
grant update (status, decided_at, expires_at) on public.org_api_key_sessions to app_request_executor;

-- Permissive tenant access, split by operation (no end-user product policy).
create policy backend_tenant_select_v1 on public.org_api_keys
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.org_api_keys
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.org_api_keys
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy backend_tenant_select_v1 on public.org_api_key_sessions
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.org_api_key_sessions
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.org_api_key_sessions
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- Restrictive tenant walls (standard shape, shared with the other
-- tenant-contained tables).
create policy tenant_org_wall_v1 on public.org_api_keys
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.org_api_keys
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    org_api_keys.org_id)))
  with check ((select private.organization_is_operational(
    org_api_keys.org_id)));

create policy tenant_org_wall_v1 on public.org_api_key_sessions
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.org_api_key_sessions
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    org_api_key_sessions.org_id)))
  with check ((select private.organization_is_operational(
    org_api_key_sessions.org_id)));
