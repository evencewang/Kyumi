-- Persist prepared audiences, delivery outcomes and address-level suppression.
-- Shape/integrity only: FastAPI owns eligibility, staff authority, transitions,
-- expiry, cancellation and retries. No workflow function or new role is added.
create table private.email_jobs (
  id uuid primary key default gen_random_uuid(),
  campaign text not null unique check (campaign ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  content_sha256 bytea not null check (octet_length(content_sha256) = 32),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  audience_source text not null check (audience_source in ('subscribers','file')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz
);
create table private.email_job_plans (
  id uuid primary key default gen_random_uuid(),
  campaign text not null,
  content_sha256 bytea not null check (octet_length(content_sha256) = 32),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  audience_source text not null check (audience_source in ('subscribers','file')),
  recipients jsonb not null check (jsonb_typeof(recipients) = 'array'),
  excluded jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  retry_job_id uuid references private.email_jobs(id) on delete cascade,
  submitted_job_id uuid references private.email_jobs(id) on delete cascade
);
create index email_job_plans_expiry_idx on private.email_job_plans(expires_at);
create table private.email_job_deliveries (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references private.email_jobs(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and length(email) between 3 and 320),
  -- Immutable identity snapshot: deletion must not turn a registered recipient into an external one.
  user_id uuid,
  status text not null default 'queued' check (status in ('queued','sending','accepted','delivered','bounced','dropped','failed','unknown','cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  retryable boolean not null default false,
  last_error_code text,
  provider_message_id text,
  lease_id uuid,
  lease_expires_at timestamptz,
  updated_at timestamptz not null default now(),
  unique(job_id,email)
);
create index email_job_deliveries_queue_idx on private.email_job_deliveries(updated_at,id) where status='queued';
create index email_job_deliveries_lease_idx on private.email_job_deliveries(lease_expires_at) where status='sending';
create table private.email_address_suppressions (
  email text not null check (email = lower(btrim(email)) and length(email) between 3 and 320),
  topic text not null,
  reason text not null check (reason in ('unsubscribe','complaint','bounce','blocked')),
  created_at timestamptz not null default now(),
  primary key(email,topic)
);

-- Infrastructure: private schema never exposes recipient data through Data API.
revoke all on private.email_jobs, private.email_job_plans, private.email_job_deliveries,
  private.email_address_suppressions from public,anon,authenticated,service_role;
grant usage on schema private to app_runtime,app_request_executor,notification_worker;
grant select on private.email_jobs,private.email_job_plans,private.email_job_deliveries,
  private.email_address_suppressions to app_runtime;
grant select,insert,update on private.email_jobs,private.email_job_plans,private.email_job_deliveries,
  private.email_address_suppressions to app_request_executor;
grant select on private.email_jobs,private.email_address_suppressions to notification_worker;
grant select,update on private.email_job_deliveries to notification_worker;
alter table private.email_jobs enable row level security;
alter table private.email_jobs force row level security;
alter table private.email_job_plans enable row level security;
alter table private.email_job_plans force row level security;
alter table private.email_job_deliveries enable row level security;
alter table private.email_job_deliveries force row level security;
alter table private.email_address_suppressions enable row level security;
alter table private.email_address_suppressions force row level security;
-- Global server-owned records have no organization tenant boundary. These
-- policies separate server roles from public roles; staff policy is in FastAPI.
create policy server_read on private.email_jobs for select to app_runtime,app_request_executor,notification_worker using(true);
create policy server_insert on private.email_jobs for insert to app_request_executor with check(true);
create policy server_update on private.email_jobs for update to app_request_executor using(true) with check(true);
create policy server_read on private.email_job_plans for select to app_runtime,app_request_executor using(true);
create policy server_insert on private.email_job_plans for insert to app_request_executor with check(true);
create policy server_update on private.email_job_plans for update to app_request_executor using(true) with check(true);
create policy server_read on private.email_job_deliveries for select to app_runtime,app_request_executor,notification_worker using(true);
create policy server_insert on private.email_job_deliveries for insert to app_request_executor with check(true);
create policy server_update on private.email_job_deliveries for update to app_request_executor,notification_worker using(true) with check(true);
create policy server_read on private.email_address_suppressions for select to app_runtime,app_request_executor,notification_worker using(true);
create policy server_insert on private.email_address_suppressions for insert to app_request_executor with check(true);
create policy server_update on private.email_address_suppressions for update to app_request_executor using(true) with check(true);
