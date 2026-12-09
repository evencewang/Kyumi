-- KYU-134: persisted security provenance and command/provider receipts.
-- Classification: shape, tenant containment, concurrency and immutable provenance.
-- FastAPI decides all permissions, event types, mail transitions and expiry.
-- No authentication hook or automatic business-event trigger is introduced.
-- Re-run safe. Rollback disables the new API surfaces; retain audit history.

create table if not exists public.org_security_audit_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- Historical identities are snapshots, deliberately without mutable-parent FKs.
  project_id uuid,
  occurred_at timestamptz not null default clock_timestamp(),
  recorded_at timestamptz not null default clock_timestamp(),
  actor_kind text not null check (actor_kind in ('user', 'system')),
  actor_user_id uuid,
  actor_display_name text check (char_length(actor_display_name) <= 240),
  target_user_id uuid,
  target_display_name text check (char_length(target_display_name) <= 240),
  target_email text check (char_length(target_email) <= 320),
  event_type text not null check (char_length(event_type) between 1 and 120),
  category text not null check (category in ('authentication', 'invitation', 'permission')),
  resource_type text not null check (char_length(resource_type) between 1 and 80),
  resource_id uuid,
  source_key text not null check (char_length(source_key) between 1 and 240),
  before_state jsonb not null default '{}'::jsonb,
  after_state jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  operation_id uuid,
  unique (org_id, source_key),
  constraint org_security_audit_json_shape check (
    jsonb_typeof(before_state) = 'object' and octet_length(before_state::text) <= 262144
    and jsonb_typeof(after_state) = 'object' and octet_length(after_state::text) <= 262144
    and jsonb_typeof(metadata) = 'object' and octet_length(metadata::text) <= 16384
  )
);
comment on table public.org_security_audit_events is
  'Immutable organization security history. IDs and state are historical facts, not live foreign references. FastAPI validates event payload allowlists.';
create index if not exists org_security_audit_timeline_idx
  on public.org_security_audit_events (org_id, occurred_at desc, id desc);
create index if not exists org_security_audit_category_idx
  on public.org_security_audit_events (org_id, category, occurred_at desc, id desc);
create index if not exists org_security_audit_actor_idx
  on public.org_security_audit_events (org_id, actor_user_id, occurred_at desc, id desc);
create index if not exists org_security_audit_target_idx
  on public.org_security_audit_events (org_id, target_user_id, occurred_at desc, id desc);

create table if not exists public.org_invite_operation_receipts (
  org_id uuid not null references public.organizations(id) on delete cascade,
  actor_user_id uuid not null,
  operation_id uuid not null,
  command text not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  invite_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  primary key (org_id, actor_user_id, operation_id)
);
create table if not exists public.org_invite_mail_attempts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  actor_user_id uuid not null,
  invite_id uuid not null,
  operation_id uuid not null,
  kind text not null check (kind in ('created', 'resent')),
  outcome text not null default 'pending'
    check (outcome in ('pending', 'accepted', 'failed', 'unknown')),
  created_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  error_code text check (char_length(error_code) <= 120),
  unique (org_id, actor_user_id, operation_id),
  foreign key (org_id, actor_user_id, operation_id)
    references public.org_invite_operation_receipts (org_id, actor_user_id, operation_id)
);
create index if not exists org_invite_mail_attempts_invite_idx
  on public.org_invite_mail_attempts (org_id, invite_id, created_at desc);

-- Tenant-only containment. Administrative authority and payload validation live
-- in FastAPI. No ordinary role can update/delete the canonical audit ledger.
do $$
declare table_name text;
begin
  foreach table_name in array array[
    'org_security_audit_events', 'org_invite_operation_receipts', 'org_invite_mail_attempts'
  ] loop
    execute format('alter table public.%I owner to postgres', table_name);
    execute format('alter table public.%I enable row level security', table_name);
    execute format('alter table public.%I force row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role, app_runtime, app_request_executor', table_name);
    execute format('grant select on public.%I to app_runtime', table_name);
    execute format('grant select, insert on public.%I to app_request_executor', table_name);
    execute format('drop policy if exists backend_tenant_access_v1 on public.%I', table_name);
    execute format('create policy backend_tenant_access_v1 on public.%I to app_runtime, app_request_executor using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id))', table_name);
    execute format('drop policy if exists tenant_org_wall_v1 on public.%I', table_name);
    execute format('create policy tenant_org_wall_v1 on public.%I as restrictive to app_runtime, app_request_executor using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id))', table_name);
    execute format('drop policy if exists tenant_lifecycle_wall_v1 on public.%I', table_name);
    execute format('create policy tenant_lifecycle_wall_v1 on public.%I as restrictive to app_runtime, app_request_executor using ((select private.organization_is_operational(org_id))) with check ((select private.organization_is_operational(org_id)))', table_name);
  end loop;
end;
$$;
grant update (invite_id) on public.org_invite_operation_receipts to app_request_executor;
grant update (outcome, completed_at, error_code) on public.org_invite_mail_attempts to app_request_executor;

-- A completed provider action can arrive after membership removal. Provenance
-- has the bound organization wall, not a second membership decision in SQL.
alter policy backend_tenant_access_v1 on public.org_security_audit_events
  using (org_id = (select private.current_tenant_org_id())
    and (select private.current_tenant_user_id()) is not null)
  with check (org_id = (select private.current_tenant_org_id())
    and (select private.current_tenant_user_id()) is not null);
alter policy tenant_org_wall_v1 on public.org_security_audit_events
  using (org_id = (select private.current_tenant_org_id())
    and (select private.current_tenant_user_id()) is not null)
  with check (org_id = (select private.current_tenant_org_id())
    and (select private.current_tenant_user_id()) is not null);

-- Provider infrastructure, private and bound to the authenticated account.
-- These are observations, never credentials or authorization grants. The API
-- validates organization access before inserting the first session binding.
create table if not exists private.auth_session_org_access (
  org_id uuid not null references public.organizations(id) on delete cascade,
  provider_session_id uuid not null,
  user_id uuid not null,
  first_accessed_at timestamptz not null default clock_timestamp(),
  authentication_method text not null,
  authenticated_at timestamptz,
  primary key (org_id, provider_session_id),
  unique (org_id, provider_session_id, user_id)
);
create index if not exists auth_session_org_access_user_idx
  on private.auth_session_org_access (user_id, provider_session_id, org_id);
create table if not exists private.auth_logout_operations (
  operation_id uuid primary key,
  user_id uuid not null,
  provider_session_id uuid not null,
  scope text not null default 'global' check (scope = 'global'),
  status text not null default 'pending' check (status in ('pending', 'completed', 'unknown', 'failed', 'ended')),
  created_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  unique (operation_id, user_id)
);
create index if not exists auth_logout_operations_user_idx
  on private.auth_logout_operations (user_id, created_at desc);
create table if not exists private.auth_logout_targets (
  operation_id uuid not null,
  org_id uuid not null,
  provider_session_id uuid not null,
  user_id uuid not null,
  is_initiating boolean not null,
  primary key (operation_id, org_id, provider_session_id),
  foreign key (operation_id, user_id)
    references private.auth_logout_operations (operation_id, user_id),
  foreign key (org_id, provider_session_id, user_id)
    references private.auth_session_org_access (org_id, provider_session_id, user_id)
    on delete cascade
);
create index if not exists auth_logout_targets_binding_idx
  on private.auth_logout_targets (org_id, provider_session_id, user_id);
create index if not exists auth_logout_targets_user_idx
  on private.auth_logout_targets (user_id, operation_id);
do $$
declare table_name text;
begin
  foreach table_name in array array['auth_session_org_access', 'auth_logout_operations', 'auth_logout_targets'] loop
    execute format('alter table private.%I owner to postgres', table_name);
    execute format('alter table private.%I enable row level security', table_name);
    execute format('alter table private.%I force row level security', table_name);
    execute format('revoke all on private.%I from public, anon, authenticated, service_role, app_runtime, app_request_executor', table_name);
    execute format('grant select on private.%I to app_runtime', table_name);
    execute format('grant select, insert on private.%I to app_request_executor', table_name);
    execute format('drop policy if exists backend_account_provenance on private.%I', table_name);
    execute format('create policy backend_account_provenance on private.%I to app_runtime, app_request_executor using (user_id = (select private.current_tenant_user_id())) with check (user_id = (select private.current_tenant_user_id()))', table_name);
  end loop;
end;
$$;
grant update (status, completed_at) on private.auth_logout_operations to app_request_executor;
-- Only session identity facts; never refresh-token material or provider secrets.
grant usage on schema auth to app_request_executor;
grant select (id, user_id) on auth.sessions to app_request_executor;
-- Supabase enables RLS on sessions. Keep provider ownership and privileges;
-- this account containment rule exposes only the caller's session identities.
drop policy if exists backend_security_audit_session_identity on auth.sessions;
create policy backend_security_audit_session_identity on auth.sessions
  for select to app_request_executor
  using (user_id = (select private.current_tenant_user_id()));

create table if not exists private.security_audit_config (
  singleton boolean primary key default true check (singleton),
  coverage_started_at timestamptz
);
alter table private.security_audit_config owner to postgres;
insert into private.security_audit_config (singleton) values (true) on conflict do nothing;
alter table private.security_audit_config enable row level security;
alter table private.security_audit_config force row level security;
revoke all on private.security_audit_config from public, anon, authenticated, service_role, app_runtime, app_request_executor;
grant select on private.security_audit_config to app_runtime, app_request_executor, event_dispatcher;
drop policy if exists backend_config_read on private.security_audit_config;
create policy backend_config_read on private.security_audit_config
  for select to app_runtime, app_request_executor, event_dispatcher using (true);
comment on column private.security_audit_config.coverage_started_at is
  'Set once by the approved paired-release activation, not by schema deployment. NULL means coverage is not yet declared.';

-- Existing event-dispatcher infrastructure may scan only nonsecret expiry facts.
-- FastAPI's worker code decides due/extended/revoked and constructs the event.
grant select (id, org_id, project_id, expires_at, revoked_at, revision, role,
  audience, recipient_grants, access_mode, allow_download) on public.node_snapshot_share_links to event_dispatcher;
drop policy if exists security_audit_expiry_fact_read on public.node_snapshot_share_links;
create policy security_audit_expiry_fact_read on public.node_snapshot_share_links
  for select to event_dispatcher using (true);
grant select (id, org_id, source_key, event_type, resource_id, occurred_at)
  on public.org_security_audit_events to event_dispatcher;
grant insert on public.org_security_audit_events to event_dispatcher;
drop policy if exists security_audit_worker_read on public.org_security_audit_events;
create policy security_audit_worker_read on public.org_security_audit_events
  for select to event_dispatcher using (true);
drop policy if exists security_audit_worker_insert on public.org_security_audit_events;
create policy security_audit_worker_insert on public.org_security_audit_events
  for insert to event_dispatcher with check (
    actor_kind = 'system' and actor_user_id is null
    and private.worker_row_context('event_dispatcher', org_id, resource_id::text)
  );

-- Immutable provenance, with precisely the existing fenced organization-erasure
-- exception. A caller-set GUC alone cannot unlock deletion; the grantless proof
-- must have been minted by the existing finalizer in this exact transaction.
create or replace function private.prevent_org_security_audit_mutation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' and session_user = 'organization_eraser' and exists (
    select 1 from private.organization_erasure_transaction_authorizations as proof
    where proof.transaction_id = pg_current_xact_id()
      and proof.organization_id = old.org_id
      and proof.operation_id::text = current_setting('app.organization_erasure_operation_id', true)
      and proof.fence_token::text = current_setting('app.organization_erasure_fence_token', true)
      and proof.organization_id::text = current_setting('app.organization_erasure_org_id', true)
  ) then
    return old;
  end if;
  raise exception 'Organization security audit events are append-only' using errcode = '23514';
end;
$$;
alter function private.prevent_org_security_audit_mutation() owner to postgres;
revoke all on function private.prevent_org_security_audit_mutation()
  from public, anon, authenticated, service_role, app_runtime, app_request_executor;
drop trigger if exists org_security_audit_prevent_mutation on public.org_security_audit_events;
create trigger org_security_audit_prevent_mutation
  before update or delete on public.org_security_audit_events
  for each row execute function private.prevent_org_security_audit_mutation();

-- Historical membership provenance only: do not guess whether the old
-- org_invite_created represented its initial send or a resend. Arbitrary old
-- metadata is not copied into the new ledger, so historical secrets cannot leak.
insert into public.org_security_audit_events (
  org_id, project_id, occurred_at, actor_kind, actor_user_id, target_user_id,
  target_email, event_type, category, resource_type, resource_id, source_key,
  before_state, after_state, metadata
)
select audit.org_id, audit.project_id, audit.created_at,
  case when audit.actor_user_id is null then 'system' else 'user' end,
  audit.actor_user_id, audit.target_user_id, audit.target_email,
  case when audit.action = 'org_invite_created' then 'org_invite_created_or_resent' else audit.action end,
  case when audit.action like 'org_invite_%' then 'invitation' else 'permission' end,
  case when audit.invite_id is not null then 'organization_invite' else 'organization_member' end,
  coalesce(audit.invite_id, audit.target_user_id), 'org_membership_audit:' || audit.id::text,
  jsonb_strip_nulls(jsonb_build_object('role_key', audit.before_role_key)),
  jsonb_strip_nulls(jsonb_build_object('role_key', audit.after_role_key)),
  jsonb_build_object('historical', true, 'legacy_action', audit.action)
from public.org_membership_audit as audit
on conflict (org_id, source_key) do nothing;

-- Retired collaborator invitation history remains readable as historical facts.
-- No historical role grants or delivery outcomes are invented.
insert into public.org_security_audit_events (
  org_id, occurred_at, actor_kind, actor_user_id, target_user_id, target_email,
  event_type, category, resource_type, resource_id, source_key, metadata
)
select audit.org_id, audit.created_at,
  case when audit.actor_user_id is null then 'system' else 'user' end,
  audit.actor_user_id, audit.target_account_id, audit.target_email,
  'external_' || audit.event_type,
  case when audit.event_type = 'grant_revoked' then 'permission' else 'invitation' end,
  case when audit.event_type = 'grant_revoked' then 'external_collaborator_grant' else 'external_collaborator_invitation' end,
  case when audit.event_type = 'grant_revoked' then audit.grant_id else audit.invitation_id end,
  'external_collaborator_audit_events:' || audit.id::text,
  jsonb_build_object('historical', true, 'legacy_event_type', audit.event_type)
from public.external_collaborator_audit_events as audit
where audit.event_type in ('invitation_created', 'invitation_updated', 'invitation_claimed', 'invitation_revoked', 'grant_revoked')
on conflict (org_id, source_key) do nothing;


-- Existing pre-affiliation kernels: unchanged authority and return contract;
-- append the second provenance row in the same transaction as the original.
create or replace function private.accept_organization_invite(
  p_token text,
  p_expected_role_key text,
  p_expected_inviter_user_id uuid,
  p_expected_inviter_membership_id uuid,
  p_expected_inviter_role_key text
) returns jsonb
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_invite public.org_invites;
  v_email text;
  v_email_confirmed_at timestamptz;
  v_existing_role text;
  v_result_role text;
  v_inviter public.org_members;
  v_audit public.org_membership_audit;
  v_added_member_id uuid;
begin
  select nullif(lower(btrim(coalesce(account.email, ''))), ''), account.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users as account
  where account.id = v_actor_id;

  if v_email is null then
    raise invalid_parameter_value using message = 'Authenticated email required';
  end if;
  if v_email_confirmed_at is null then
    raise invalid_parameter_value using message = 'Email verification required to accept organization invites';
  end if;

  select invite.* into v_invite
  from public.org_invites as invite
  where invite.token = p_token
  for update;

  if v_invite.id is null or lower(btrim(v_invite.email)) <> v_email then
    raise invalid_parameter_value using message = 'Organization invite is invalid';
  end if;

  select member.role_key into v_existing_role
  from public.org_members as member
  where member.org_id = v_invite.org_id and member.user_id = v_actor_id
  for update;

  if v_invite.status = 'accepted' then
    if v_existing_role is null then
      raise invalid_parameter_value using message = 'Organization invite has already been accepted';
    end if;
    return jsonb_build_object(
      'invite_id', v_invite.id,
      'org_id', v_invite.org_id,
      'role_key', v_existing_role
    );
  end if;
  if v_invite.status <> 'pending' or v_invite.expires_at <= now() then
    raise invalid_parameter_value using message = 'Organization invite is invalid or expired';
  end if;

  -- FastAPI has already decided whether these facts authorize the role.
  -- Lock and compare only: SQL has no role names, ranks or permission matrix.
  -- An existing member is never downgraded or re-granted by this invitation.
  if v_existing_role is null then
    select member.* into v_inviter
    from public.org_members as member
    where member.org_id = v_invite.org_id and member.user_id = v_invite.invited_by
    for share;

    if p_expected_role_key is null
       or p_expected_inviter_user_id is null
       or p_expected_inviter_membership_id is null
       or p_expected_inviter_role_key is null
       or v_invite.role_key is distinct from p_expected_role_key
       or v_invite.invited_by is distinct from p_expected_inviter_user_id
       or v_inviter.id is distinct from p_expected_inviter_membership_id
       or v_inviter.role_key is distinct from p_expected_inviter_role_key then
      raise serialization_failure using message = 'Organization invite authority changed';
    end if;
  end if;

  insert into public.org_members (org_id, user_id, role_key)
  values (v_invite.org_id, v_actor_id, v_invite.role_key)
  on conflict on constraint org_members_org_id_user_id_key do nothing
  returning id into v_added_member_id;

  select member.role_key into v_result_role
  from public.org_members as member
  where member.org_id = v_invite.org_id and member.user_id = v_actor_id;
  if v_result_role is null then
    raise check_violation using message = 'Organization invite could not be accepted';
  end if;

  update public.org_invites
  set status = 'accepted', accepted_at = now()
  where id = v_invite.id;

  insert into public.org_membership_audit (
    org_id, invite_id, actor_user_id, target_user_id, target_email,
    action, before_role_key, after_role_key
  ) values (
    v_invite.org_id, v_invite.id, v_actor_id, v_actor_id, v_invite.email,
    'org_invite_accepted', v_existing_role, v_result_role
  ) returning * into v_audit;

  insert into public.org_security_audit_events (
    org_id, occurred_at, actor_kind, actor_user_id, target_user_id, target_email,
    event_type, category, resource_type, resource_id, source_key,
    before_state, after_state, metadata
  ) values (
    v_audit.org_id, v_audit.created_at, 'user', v_actor_id, v_actor_id, v_invite.email,
    'org_invite_accepted', 'invitation', 'organization_invite', v_invite.id,
    'org_membership_audit:' || v_audit.id::text,
    jsonb_strip_nulls(jsonb_build_object('role_key', v_existing_role)),
    jsonb_build_object('role_key', v_result_role), '{"historical":false}'::jsonb
  ) on conflict (org_id, source_key) do nothing;

  if v_added_member_id is not null then
    insert into public.org_security_audit_events (
      org_id, occurred_at, actor_kind, actor_user_id, target_user_id, target_email,
      event_type, category, resource_type, resource_id, source_key,
      before_state, after_state, metadata
    ) values (
      v_audit.org_id, v_audit.created_at, 'user', v_actor_id, v_actor_id, v_invite.email,
      'org_member_added', 'permission', 'organization_member', v_actor_id,
      'org_membership_audit:' || v_audit.id::text || ':member_added',
      '{}'::jsonb, jsonb_build_object('role_key', v_result_role), '{"historical":false}'::jsonb
    ) on conflict (org_id, source_key) do nothing;
  end if;

  return jsonb_build_object(
    'invite_id', v_invite.id,
    'org_id', v_invite.org_id,
    'role_key', v_result_role
  );
end;
$$;


alter function private.accept_organization_invite(text, text, uuid, uuid, text) owner to postgres;
revoke all on function private.accept_organization_invite(text, text, uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.accept_organization_invite(text, text, uuid, uuid, text) to app_runtime;

create or replace function private.bootstrap_organization(
  p_name text,
  p_slug text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_org public.organizations;
  v_audit public.org_membership_audit;
  v_org_id uuid := gen_random_uuid();
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := nullif(btrim(coalesce(p_slug, '')), '');
begin
  if v_name = '' then
    raise invalid_parameter_value using message = 'Organization name is required';
  end if;
  if v_slug is null then
    v_slug := 'org-' || substr(replace(v_actor_id::text, '-', ''), 1, 8)
      || '-' || encode(extensions.gen_random_bytes(4), 'hex');
  end if;

  insert into public.organizations (id, org_id, name, slug)
  values (v_org_id, v_org_id, v_name, v_slug)
  returning * into v_org;

  insert into private.organization_names (org_id, normalized_name)
  values (v_org_id, lower(normalize(regexp_replace(v_name, '\s+', ' ', 'g'), NFKC)));

  insert into public.org_members (org_id, user_id, role_key)
  values (v_org_id, v_actor_id, 'org.owner');

  insert into public.org_membership_audit (
    org_id, actor_user_id, target_user_id, action, after_role_key
  ) values (
    v_org_id, v_actor_id, v_actor_id, 'org_bootstrapped_owner', 'org.owner'
  ) returning * into v_audit;

  insert into public.org_security_audit_events (
    org_id, occurred_at, actor_kind, actor_user_id, target_user_id,
    event_type, category, resource_type, resource_id, source_key, after_state, metadata
  ) values (
    v_org_id, v_audit.created_at, 'user', v_actor_id, v_actor_id,
    'org_bootstrapped_owner', 'permission', 'organization_member', v_actor_id,
    'org_membership_audit:' || v_audit.id::text, '{"role_key":"org.owner"}'::jsonb,
    '{"historical":false}'::jsonb
  ) on conflict (org_id, source_key) do nothing;

  return to_jsonb(v_org);
end;
$$;
