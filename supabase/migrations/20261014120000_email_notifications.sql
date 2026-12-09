-- Email notifications (OpenSpec change email-notifications).
--
-- Topic-based email: people choose which topics reach them (product updates
-- per person; Issue activity per organization, with optional per-project
-- overrides), staff send manual broadcasts, and Issue changes queue email in
-- their own transaction. FastAPI owns everything else: the topic catalog, its
-- defaults and which topics can be unsubscribed, who is queued for what,
-- coalescing, staff identity, unsubscribe tokens, rendering, retries and
-- giving up.
--
-- Database-boundary checklist, on the org_api_keys (20261011120000),
-- mnt_child_orders (20261004120000) and report worker patterns:
--   * persisted shape: stored choices only (a topic with no row is its catalog
--     default); one broadcast per campaign and one delivery per recipient;
--     queued Issue email with its reasons and a lease.
--   * relational integrity: organization-scope rows belong to a current
--     membership (composite FK to org_members, so a member's rows go when they
--     leave), to a project and to an Issue in the same organization; one stored
--     choice per (organization, person, topic, project); one open, coalescing
--     row per (organization, person, Issue); status, lease and size shapes.
--   * tenant containment: the two organization tables carry the standard
--     tenant-wall RLS and the operational-organization lifecycle wall. The
--     three person tables have no organization, so their RLS has no tenant to
--     wall: backend roles may read and write them and FastAPI decides whose
--     rows a request touches (CLAUDE.md rule 5). Browser roles are revoked on
--     all five.
--   * the notification worker (approved CLAUDE.md rule 5 exception): a login
--     role with no table grants, only EXECUTE on the lease functions below, on
--     the event_dispatcher pattern. The functions claim due rows under a lease,
--     return what the worker needs to decide and render, and record the outcome
--     the worker chose. They decide nothing: membership, deliverability and
--     stored choices are returned as data and judged in FastAPI.
-- No trigger, no event, no backfill.

-- ---------------------------------------------------------------------------
-- 1. The worker role.
-- ---------------------------------------------------------------------------

do $$
declare
  existing_role record;
begin
  if not exists (
    select 1 from pg_catalog.pg_roles where rolname = 'notification_worker'
  ) then
    create role notification_worker login noinherit
      nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  else
    select role.rolsuper, role.rolcreatedb, role.rolcreaterole,
           role.rolreplication, role.rolbypassrls
    into existing_role
    from pg_catalog.pg_roles as role
    where role.rolname = 'notification_worker';
    if existing_role.rolsuper or existing_role.rolcreatedb
      or existing_role.rolcreaterole or existing_role.rolreplication
      or existing_role.rolbypassrls
    then
      raise exception 'Unsafe existing attributes for role notification_worker';
    end if;
    alter role notification_worker login noinherit;
  end if;
  execute format('revoke all privileges on database %I from notification_worker', current_database());
  execute format('grant connect on database %I to notification_worker', current_database());
end;
$$;

grant usage on schema private to notification_worker;

-- ---------------------------------------------------------------------------
-- 2. Person tables (no organization).
-- ---------------------------------------------------------------------------

create table public.email_subscriptions (
  user_id uuid not null references auth.users (id) on delete cascade,
  topic text not null,
  subscribed boolean not null,
  source text not null,
  updated_at timestamptz not null default clock_timestamp(),
  constraint email_subscriptions_pkey primary key (user_id, topic),
  constraint email_subscriptions_topic_shape check (topic ~ '^[a-z]+(\.[a-z_]+)+$' and char_length(topic) <= 64),
  constraint email_subscriptions_source_shape check (source in ('signup', 'settings', 'unsubscribe_link'))
);

comment on table public.email_subscriptions is
  'A person''s stored choice for a person-scope email topic (product updates). A topic with no row is its catalog default. FastAPI owns the catalog, the defaults and which topics can be unsubscribed; the database owns only the shape.';

create table public.email_broadcasts (
  id uuid primary key default gen_random_uuid(),
  topic text not null,
  campaign text not null,
  subject text not null,
  html_body text not null,
  text_body text not null,
  content_sha256 bytea not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  constraint email_broadcasts_campaign_key unique (campaign),
  constraint email_broadcasts_topic_shape check (topic ~ '^[a-z]+(\.[a-z_]+)+$' and char_length(topic) <= 64),
  constraint email_broadcasts_campaign_shape check (campaign ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  constraint email_broadcasts_subject_length check (char_length(subject) between 1 and 200),
  constraint email_broadcasts_html_size check (octet_length(html_body) between 1 and 262144),
  constraint email_broadcasts_text_size check (octet_length(text_body) between 1 and 131072),
  constraint email_broadcasts_content_sha256_length check (octet_length(content_sha256) = 32)
);

comment on table public.email_broadcasts is
  'One staff broadcast per campaign: its topic, subject and content. FastAPI owns staff identity, recipient selection and rendering; the database owns only the shape and one row per campaign.';

create table public.email_broadcast_deliveries (
  broadcast_id uuid not null references public.email_broadcasts (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'queued',
  available_at timestamptz not null default clock_timestamp(),
  attempt_count integer not null default 0,
  lease_owner text,
  lease_token uuid,
  lease_expires_at timestamptz,
  last_error_code text,
  finished_at timestamptz,
  constraint email_broadcast_deliveries_pkey primary key (broadcast_id, user_id),
  constraint email_broadcast_deliveries_status_shape check (
    (status = 'queued' and finished_at is null)
    or (status in ('sent', 'dropped', 'failed') and finished_at is not null
        and lease_owner is null and lease_token is null and lease_expires_at is null)
  ),
  constraint email_broadcast_deliveries_lease_shape check (
    (lease_owner is null) = (lease_token is null)
    and (lease_token is null) = (lease_expires_at is null)
  ),
  constraint email_broadcast_deliveries_attempts check (attempt_count >= 0),
  constraint email_broadcast_deliveries_error_length check (char_length(last_error_code) <= 64)
);

comment on table public.email_broadcast_deliveries is
  'One delivery of a broadcast to one person, sent once (primary key) by the notification worker under a lease. FastAPI owns who is a recipient, retries and giving up; the database owns only the shape and the lease.';

create index email_broadcast_deliveries_due_idx
  on public.email_broadcast_deliveries (available_at)
  where status = 'queued';
create index email_broadcast_deliveries_finished_idx
  on public.email_broadcast_deliveries (finished_at)
  where finished_at is not null;

revoke all on public.email_subscriptions, public.email_broadcasts, public.email_broadcast_deliveries
  from public, anon, authenticated, service_role;
alter table public.email_subscriptions enable row level security;
alter table public.email_subscriptions force row level security;
alter table public.email_broadcasts enable row level security;
alter table public.email_broadcasts force row level security;
alter table public.email_broadcast_deliveries enable row level security;
alter table public.email_broadcast_deliveries force row level security;
grant select on public.email_subscriptions, public.email_broadcasts, public.email_broadcast_deliveries
  to app_runtime;
grant select, insert, update (subscribed, source, updated_at) on public.email_subscriptions
  to app_request_executor;
grant select, insert on public.email_broadcasts, public.email_broadcast_deliveries
  to app_request_executor;

-- Backend access without a tenant: these rows have no organization, so there
-- is no tenant wall to enforce, and FastAPI decides whose rows a request may
-- read or write (no end-user product policy here).
create policy backend_person_select_v1 on public.email_subscriptions
  as permissive for select to app_runtime, app_request_executor
  using (true);
create policy backend_person_insert_v1 on public.email_subscriptions
  as permissive for insert to app_request_executor
  with check (true);
create policy backend_person_update_v1 on public.email_subscriptions
  as permissive for update to app_request_executor
  using (true)
  with check (true);
create policy backend_person_select_v1 on public.email_broadcasts
  as permissive for select to app_runtime, app_request_executor
  using (true);
create policy backend_person_insert_v1 on public.email_broadcasts
  as permissive for insert to app_request_executor
  with check (true);
create policy backend_person_select_v1 on public.email_broadcast_deliveries
  as permissive for select to app_runtime, app_request_executor
  using (true);
create policy backend_person_insert_v1 on public.email_broadcast_deliveries
  as permissive for insert to app_request_executor
  with check (true);

-- ---------------------------------------------------------------------------
-- 3. Organization tables.
-- ---------------------------------------------------------------------------

create table public.notification_preferences (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null,
  project_id uuid,
  topic text not null,
  subscribed boolean not null,
  source text not null,
  updated_at timestamptz not null default clock_timestamp(),
  constraint notification_preferences_org_id_id_key unique (org_id, id),
  constraint notification_preferences_scope_key unique nulls not distinct (org_id, user_id, topic, project_id),
  constraint notification_preferences_member_fkey foreign key (org_id, user_id)
    references public.org_members (org_id, user_id) on delete cascade,
  constraint notification_preferences_project_fkey foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint notification_preferences_topic_shape check (topic ~ '^[a-z]+(\.[a-z_]+)+$' and char_length(topic) <= 64),
  constraint notification_preferences_source_shape check (source in ('settings', 'unsubscribe_link'))
);

comment on table public.notification_preferences is
  'A member''s stored choice for an organization-scope email topic (Issue activity), for the whole organization (project_id null) or one project. A topic with no row is its catalog default. FastAPI owns the catalog, the defaults and the resolution order; the database owns only the shape and the tenant wall.';

create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null,
  project_id uuid not null,
  thread_id uuid not null,
  reasons jsonb not null default '[]'::jsonb,
  status text not null default 'pending',
  available_at timestamptz not null,
  attempt_count integer not null default 0,
  lease_owner text,
  lease_token uuid,
  lease_expires_at timestamptz,
  last_error_code text,
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  constraint notification_deliveries_org_id_id_key unique (org_id, id),
  constraint notification_deliveries_member_fkey foreign key (org_id, user_id)
    references public.org_members (org_id, user_id) on delete cascade,
  constraint notification_deliveries_project_fkey foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint notification_deliveries_thread_fkey foreign key (org_id, thread_id)
    references public.threads (org_id, id) on delete cascade,
  constraint notification_deliveries_reasons_shape check (
    jsonb_typeof(reasons) = 'array' and octet_length(reasons::text) <= 8192
  ),
  constraint notification_deliveries_status_shape check (
    (status in ('pending', 'queued') and finished_at is null)
    or (status in ('sent', 'dropped', 'failed') and finished_at is not null
        and lease_owner is null and lease_token is null and lease_expires_at is null)
  ),
  constraint notification_deliveries_lease_shape check (
    (lease_owner is null) = (lease_token is null)
    and (lease_token is null) = (lease_expires_at is null)
  ),
  constraint notification_deliveries_attempts check (attempt_count >= 0),
  constraint notification_deliveries_error_length check (char_length(last_error_code) <= 64)
);

comment on table public.notification_deliveries is
  'Queued email about Issue activity for one member: pending while it still absorbs further reasons for the same Issue, queued once the worker has claimed it, then sent, dropped or failed. FastAPI owns who is queued, coalescing, rendering, retries and giving up; the database owns only the shape, the lease and the tenant wall.';

-- One open row per (organization, member, Issue): further reasons are merged into it.
create unique index notification_deliveries_pending_idx
  on public.notification_deliveries (org_id, user_id, thread_id)
  where status = 'pending';
create index notification_deliveries_due_idx
  on public.notification_deliveries (available_at)
  where status in ('pending', 'queued');
create index notification_deliveries_finished_idx
  on public.notification_deliveries (finished_at)
  where finished_at is not null;
create index notification_preferences_member_idx
  on public.notification_preferences (org_id, user_id);

-- Tenant containment only: browser/public roles have no access; the runtime
-- role reads; the request executor reads and writes.
revoke all on public.notification_preferences, public.notification_deliveries
  from public, anon, authenticated, service_role;
alter table public.notification_preferences enable row level security;
alter table public.notification_preferences force row level security;
alter table public.notification_deliveries enable row level security;
alter table public.notification_deliveries force row level security;
grant select on public.notification_preferences, public.notification_deliveries to app_runtime;
grant select, insert, update (subscribed, source, updated_at), delete
  on public.notification_preferences to app_request_executor;
grant select, insert, update (reasons) on public.notification_deliveries to app_request_executor;

-- Permissive tenant access, split by operation (no end-user product policy).
create policy backend_tenant_select_v1 on public.notification_preferences
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.notification_preferences
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.notification_preferences
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_delete_v1 on public.notification_preferences
  as permissive for delete to app_request_executor
  using (private.tenant_context_allows(org_id));

create policy backend_tenant_select_v1 on public.notification_deliveries
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.notification_deliveries
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.notification_deliveries
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- Restrictive tenant walls (standard shape, shared with the other
-- tenant-contained tables).
create policy tenant_org_wall_v1 on public.notification_preferences
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.notification_preferences
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    notification_preferences.org_id)))
  with check ((select private.organization_is_operational(
    notification_preferences.org_id)));

create policy tenant_org_wall_v1 on public.notification_deliveries
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.notification_deliveries
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    notification_deliveries.org_id)))
  with check ((select private.organization_is_operational(
    notification_deliveries.org_id)));

-- ---------------------------------------------------------------------------
-- 4. Worker lease functions (concurrency only; every decision is FastAPI's).
-- ---------------------------------------------------------------------------

create function private.claim_notification_deliveries(
  p_worker_id text,
  p_lease_token uuid,
  p_lease_seconds integer,
  p_batch_size integer
)
returns table (
  org_id uuid,
  delivery_id uuid,
  user_id uuid,
  email text,
  full_name text,
  deliverable boolean,
  is_member boolean,
  project_id uuid,
  project_name text,
  thread_id uuid,
  issue_title text,
  issue_archived boolean,
  issue_part_id uuid,
  reasons jsonb,
  preferences jsonb,
  attempt integer
)
language plpgsql
security definer
set search_path to ''
as $$
#variable_conflict use_column
begin
  if session_user <> 'notification_worker' then
    raise insufficient_privilege using message = 'Notification worker required';
  end if;
  if nullif(p_worker_id, '') is null or char_length(p_worker_id) > 200 or p_lease_token is null
    or p_lease_seconds not between 5 and 3600 or p_batch_size not between 1 and 100 then
    raise invalid_parameter_value using message = 'Invalid notification claim';
  end if;
  return query
  with candidate as (
    select delivery.id
    from public.notification_deliveries as delivery
    join public.organizations as organization on organization.id = delivery.org_id
    where organization.lifecycle_state = 'active'
      and delivery.status in ('pending', 'queued')
      and delivery.available_at <= clock_timestamp()
      and (delivery.lease_expires_at is null or delivery.lease_expires_at <= clock_timestamp())
    order by delivery.available_at, delivery.id
    for update of delivery skip locked
    limit p_batch_size
  ), claimed as (
    update public.notification_deliveries as delivery
    set status = 'queued',
        attempt_count = delivery.attempt_count + 1,
        lease_owner = p_worker_id,
        lease_token = p_lease_token,
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds)
    from candidate
    where delivery.id = candidate.id
    returning delivery.*
  )
  select
    claimed.org_id,
    claimed.id,
    claimed.user_id,
    account.email::text,
    coalesce(profile.full_name, ''),
    (account.id is not null
      and account.email is not null
      and account.email_confirmed_at is not null
      and account.deleted_at is null
      and not coalesce(account.is_anonymous, false)
      and (account.banned_until is null or account.banned_until <= clock_timestamp())),
    exists (
      select 1 from public.org_members as member
      where member.org_id = claimed.org_id and member.user_id = claimed.user_id
    ),
    claimed.project_id,
    project.name,
    claimed.thread_id,
    thread.title,
    thread.archived_at is not null,
    thread.part_id,
    claimed.reasons,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'topic', preference.topic,
        'project_id', preference.project_id,
        'subscribed', preference.subscribed
      ))
      from public.notification_preferences as preference
      where preference.org_id = claimed.org_id
        and preference.user_id = claimed.user_id
        and (preference.project_id is null or preference.project_id = claimed.project_id)
    ), '[]'::jsonb),
    claimed.attempt_count
  from claimed
  join public.projects as project
    on project.org_id = claimed.org_id and project.id = claimed.project_id
  join public.threads as thread
    on thread.org_id = claimed.org_id and thread.id = claimed.thread_id
  left join auth.users as account on account.id = claimed.user_id
  left join public.profiles as profile on profile.id = claimed.user_id;
end;
$$;

create function private.finish_notification_delivery(
  p_delivery_id uuid,
  p_worker_id text,
  p_lease_token uuid,
  p_outcome text,
  p_error_code text,
  p_retry_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
begin
  if session_user <> 'notification_worker' then
    raise insufficient_privilege using message = 'Notification worker required';
  end if;
  if p_delivery_id is null or p_lease_token is null
    or p_outcome not in ('sent', 'dropped', 'failed', 'retry')
    or (p_outcome = 'retry' and (p_retry_seconds is null or p_retry_seconds not between 1 and 86400))
    or char_length(p_error_code) > 64 then
    raise invalid_parameter_value using message = 'Invalid notification outcome';
  end if;
  update public.notification_deliveries as delivery
  set status = case when p_outcome = 'retry' then 'queued' else p_outcome end,
      available_at = case
        when p_outcome = 'retry' then clock_timestamp() + make_interval(secs => p_retry_seconds)
        else delivery.available_at
      end,
      finished_at = case when p_outcome = 'retry' then null else clock_timestamp() end,
      last_error_code = p_error_code,
      lease_owner = null,
      lease_token = null,
      lease_expires_at = null
  where delivery.id = p_delivery_id
    and delivery.status = 'queued'
    and delivery.lease_owner = p_worker_id
    and delivery.lease_token = p_lease_token
    and delivery.lease_expires_at > clock_timestamp();
  return found;
end;
$$;

create function private.claim_email_broadcast_deliveries(
  p_worker_id text,
  p_lease_token uuid,
  p_lease_seconds integer,
  p_batch_size integer
)
returns table (
  broadcast_id uuid,
  user_id uuid,
  email text,
  deliverable boolean,
  topic text,
  subject text,
  html_body text,
  text_body text,
  subscribed boolean,
  attempt integer
)
language plpgsql
security definer
set search_path to ''
as $$
#variable_conflict use_column
begin
  if session_user <> 'notification_worker' then
    raise insufficient_privilege using message = 'Notification worker required';
  end if;
  if nullif(p_worker_id, '') is null or char_length(p_worker_id) > 200 or p_lease_token is null
    or p_lease_seconds not between 5 and 3600 or p_batch_size not between 1 and 100 then
    raise invalid_parameter_value using message = 'Invalid broadcast claim';
  end if;
  return query
  with candidate as (
    select delivery.broadcast_id, delivery.user_id
    from public.email_broadcast_deliveries as delivery
    where delivery.status = 'queued'
      and delivery.available_at <= clock_timestamp()
      and (delivery.lease_expires_at is null or delivery.lease_expires_at <= clock_timestamp())
    order by delivery.available_at, delivery.broadcast_id, delivery.user_id
    for update of delivery skip locked
    limit p_batch_size
  ), claimed as (
    update public.email_broadcast_deliveries as delivery
    set attempt_count = delivery.attempt_count + 1,
        lease_owner = p_worker_id,
        lease_token = p_lease_token,
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds)
    from candidate
    where delivery.broadcast_id = candidate.broadcast_id
      and delivery.user_id = candidate.user_id
    returning delivery.*
  )
  select
    claimed.broadcast_id,
    claimed.user_id,
    account.email::text,
    (account.id is not null
      and account.email is not null
      and account.email_confirmed_at is not null
      and account.deleted_at is null
      and not coalesce(account.is_anonymous, false)
      and (account.banned_until is null or account.banned_until <= clock_timestamp())),
    broadcast.topic,
    broadcast.subject,
    broadcast.html_body,
    broadcast.text_body,
    subscription.subscribed,
    claimed.attempt_count
  from claimed
  join public.email_broadcasts as broadcast on broadcast.id = claimed.broadcast_id
  left join auth.users as account on account.id = claimed.user_id
  left join public.email_subscriptions as subscription
    on subscription.user_id = claimed.user_id and subscription.topic = broadcast.topic;
end;
$$;

create function private.finish_email_broadcast_delivery(
  p_broadcast_id uuid,
  p_user_id uuid,
  p_worker_id text,
  p_lease_token uuid,
  p_outcome text,
  p_error_code text,
  p_retry_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
begin
  if session_user <> 'notification_worker' then
    raise insufficient_privilege using message = 'Notification worker required';
  end if;
  if p_broadcast_id is null or p_user_id is null or p_lease_token is null
    or p_outcome not in ('sent', 'dropped', 'failed', 'retry')
    or (p_outcome = 'retry' and (p_retry_seconds is null or p_retry_seconds not between 1 and 86400))
    or char_length(p_error_code) > 64 then
    raise invalid_parameter_value using message = 'Invalid broadcast outcome';
  end if;
  update public.email_broadcast_deliveries as delivery
  set status = case when p_outcome = 'retry' then 'queued' else p_outcome end,
      available_at = case
        when p_outcome = 'retry' then clock_timestamp() + make_interval(secs => p_retry_seconds)
        else delivery.available_at
      end,
      finished_at = case when p_outcome = 'retry' then null else clock_timestamp() end,
      last_error_code = p_error_code,
      lease_owner = null,
      lease_token = null,
      lease_expires_at = null
  where delivery.broadcast_id = p_broadcast_id
    and delivery.user_id = p_user_id
    and delivery.status = 'queued'
    and delivery.lease_owner = p_worker_id
    and delivery.lease_token = p_lease_token
    and delivery.lease_expires_at > clock_timestamp();
  return found;
end;
$$;

-- Finished deliveries older than the retention FastAPI passes (at least a day)
-- go, at most p_batch_size of each kind per call.
create function private.purge_finished_notification_deliveries(
  p_retention_days integer,
  p_batch_size integer
)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_cutoff timestamptz;
  v_issue integer;
  v_broadcast integer;
begin
  if session_user <> 'notification_worker' then
    raise insufficient_privilege using message = 'Notification worker required';
  end if;
  if p_retention_days not between 1 and 3650 or p_batch_size not between 1 and 10000 then
    raise invalid_parameter_value using message = 'Invalid notification purge';
  end if;
  v_cutoff := clock_timestamp() - make_interval(days => p_retention_days);
  with doomed as (
    select delivery.id
    from public.notification_deliveries as delivery
    where delivery.finished_at is not null and delivery.finished_at < v_cutoff
    order by delivery.finished_at
    limit p_batch_size
  )
  delete from public.notification_deliveries as delivery
  using doomed
  where delivery.id = doomed.id;
  get diagnostics v_issue = row_count;
  with doomed as (
    select delivery.broadcast_id, delivery.user_id
    from public.email_broadcast_deliveries as delivery
    where delivery.finished_at is not null and delivery.finished_at < v_cutoff
    order by delivery.finished_at
    limit p_batch_size
  )
  delete from public.email_broadcast_deliveries as delivery
  using doomed
  where delivery.broadcast_id = doomed.broadcast_id
    and delivery.user_id = doomed.user_id;
  get diagnostics v_broadcast = row_count;
  return v_issue + v_broadcast;
end;
$$;

alter function private.claim_notification_deliveries(text, uuid, integer, integer) owner to postgres;
alter function private.finish_notification_delivery(uuid, text, uuid, text, text, integer) owner to postgres;
alter function private.claim_email_broadcast_deliveries(text, uuid, integer, integer) owner to postgres;
alter function private.finish_email_broadcast_delivery(uuid, uuid, text, uuid, text, text, integer) owner to postgres;
alter function private.purge_finished_notification_deliveries(integer, integer) owner to postgres;

revoke all on function private.claim_notification_deliveries(text, uuid, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.finish_notification_delivery(uuid, text, uuid, text, text, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.claim_email_broadcast_deliveries(text, uuid, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.finish_email_broadcast_delivery(uuid, uuid, text, uuid, text, text, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.purge_finished_notification_deliveries(integer, integer)
  from public, anon, authenticated, service_role;

grant execute on function private.claim_notification_deliveries(text, uuid, integer, integer) to notification_worker;
grant execute on function private.finish_notification_delivery(uuid, text, uuid, text, text, integer) to notification_worker;
grant execute on function private.claim_email_broadcast_deliveries(text, uuid, integer, integer) to notification_worker;
grant execute on function private.finish_email_broadcast_delivery(uuid, uuid, text, uuid, text, text, integer) to notification_worker;
grant execute on function private.purge_finished_notification_deliveries(integer, integer) to notification_worker;
