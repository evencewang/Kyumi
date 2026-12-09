-- Analytics warehouse export (OpenSpec change add-analytics-warehouse-export).
--
-- PostHog's data warehouse syncs a small, privacy-safe copy of account and
-- activity facts over a Postgres connection, so product events can be joined
-- with each organization's plan, size and history. Approved CLAUDE.md rule 5
-- exception (2026-10-16): PostHog pulls over a database connection, so there
-- is no API surface FastAPI could serve it from. No app role gains anything.
--
-- Database-boundary checklist (PLAYBOOK), on the notification_worker
-- (20261014120000) role pattern:
--   * persisted shape: none. Six views in a private schema, analytics_export,
--     over existing tables. No table, function, sequence, trigger or backfill.
--   * privacy: every view has an explicit select list of IDs, enums (cast to
--     text), numbers, timestamps and booleans. The organization name is the
--     only text, and it is null while the organization is being erased.
--     role_key and error_code leave only when they match a fixed-key shape;
--     anything else leaves as 'other'. Never exported: titles, bodies,
--     outcomes, notes, answer notes, display names, visitor IDs, descriptions,
--     project names and numbers, paths, tokens, error messages, author_system.
--   * containment: the views run with their owner's rights (postgres, which
--     bypasses RLS), so each one covers every organization. The grants alone
--     contain them: the schema and the views grant only to posthog_reader, and
--     the schema holds nothing else (a function created here would get PUBLIC
--     EXECUTE by default). The schema is not in the Data API
--     (supabase/config.toml [api] schemas).
--   * the posthog_reader login: CONNECT on the database, USAGE on the schema
--     and SELECT on the six views, nothing else. Connection limit 6 (PostHog
--     syncs the views in parallel). Its role settings are hygiene, not
--     controls: a session can override them. No migration sets its password:
--     an operator sets it with psql's \password (the plain text never reaches
--     log_statement or pg_stat_statements). Kill switch:
--       alter role posthog_reader nologin;
--       select pg_terminate_backend(pid) from pg_stat_activity
--         where usename = 'posthog_reader';
--     Accepted residual risk: PUBLIC's database TEMPORARY, and catalog
--     metadata visibility (no personal data).
--   * pg_net is dropped: nothing uses it, and it lets any login make the
--     database send HTTP requests (approved by the user 2026-10-16).
--
-- Drift: a later migration that drops a viewed column or changes its type must
-- drop and recreate the affected view here, with the same select list and the
-- same revoke/grant pair. Postgres refuses the change until it does.

-- ---------------------------------------------------------------------------
-- 1. The export role.
-- ---------------------------------------------------------------------------

do $$
declare
  existing_role record;
begin
  if not exists (
    select 1 from pg_catalog.pg_roles where rolname = 'posthog_reader'
  ) then
    create role posthog_reader login noinherit
      nosuperuser nocreatedb nocreaterole noreplication nobypassrls
      connection limit 6;
  else
    select role.rolsuper, role.rolcreatedb, role.rolcreaterole,
           role.rolreplication, role.rolbypassrls
    into existing_role
    from pg_catalog.pg_roles as role
    where role.rolname = 'posthog_reader';
    if existing_role.rolsuper or existing_role.rolcreatedb
      or existing_role.rolcreaterole or existing_role.rolreplication
      or existing_role.rolbypassrls
    then
      raise exception 'Unsafe existing attributes for role posthog_reader';
    end if;
    alter role posthog_reader login noinherit connection limit 6;
  end if;
  execute format('revoke all privileges on database %I from posthog_reader', current_database());
  execute format('grant connect on database %I to posthog_reader', current_database());
end;
$$;

alter role posthog_reader set statement_timeout = '60s';
alter role posthog_reader set idle_session_timeout = '5min';
alter role posthog_reader set idle_in_transaction_session_timeout = '60s';
alter role posthog_reader set default_transaction_read_only = on;

comment on role posthog_reader is
  'PostHog warehouse export. Credentials are managed outside migrations.';

-- ---------------------------------------------------------------------------
-- 2. The export schema.
-- ---------------------------------------------------------------------------

create schema analytics_export;

comment on schema analytics_export is
  'Privacy-safe views synced by PostHog''s data warehouse as posthog_reader. Views only: IDs, enums, numbers, timestamps and the organization name. Not exposed by the Data API.';

revoke all on schema analytics_export from public;
grant usage on schema analytics_export to posthog_reader;

-- ---------------------------------------------------------------------------
-- 3. The six views.
-- ---------------------------------------------------------------------------

-- One row per organization. active_project_count follows the plan limit's
-- rule (active or creating).
create view analytics_export.organizations as
select
  o.id,
  case when o.lifecycle_state in ('erasure_pending', 'erasing') then null else o.name end as name,
  o.created_at,
  o.lifecycle_state as org_state,
  f.lifecycle_state as billing_state,
  f.plan_key,
  f.review_date,
  (select count(*) from public.org_members as m where m.org_id = o.id) as member_count,
  (select count(*) from public.projects as p
    where p.org_id = o.id and p.status in ('active', 'creating')) as active_project_count,
  (select count(*) from public.projects as p
    where p.org_id = o.id and p.status = 'archived') as archived_project_count
from public.organizations as o
left join public.organization_plan_facts as f on f.org_id = o.id;

-- One row per membership.
create view analytics_export.members as
select
  m.org_id,
  m.user_id,
  case when m.role_key ~ '^org\.[a-z_]+$' then m.role_key else 'other' end as role_key,
  m.created_at as joined_at
from public.org_members as m;

-- One row per project. Files that are not deleted; stored_mb sums every stored
-- version's bytes in MB of 1024^2 bytes, rounded down to 0.1. Issue counts
-- cover threads that are not archived, of every type: open is open or
-- in_progress, closed is resolved or closed (FastAPI's rule).
create view analytics_export.projects as
select
  p.id,
  p.org_id,
  p.status::text as status,
  p.created_at,
  p.updated_at,
  stored.file_count,
  stored.stored_mb,
  issues.open_issue_count,
  issues.closed_issue_count
from public.projects as p
cross join lateral (
  select
    count(distinct f.id) as file_count,
    round(floor(coalesce(sum(v.file_size_bytes), 0) * 10 / 1048576) / 10, 1) as stored_mb
  from public.files as f
  left join public.file_versions as v on v.file_id = f.id
  where f.project_id = p.id
    and f.deleted_at is null
) as stored
cross join lateral (
  select
    count(*) filter (where t.status in ('open', 'in_progress')) as open_issue_count,
    count(*) filter (where t.status in ('resolved', 'closed')) as closed_issue_count
  from public.threads as t
  where t.project_id = p.id
    and t.archived_at is null
) as issues;

-- One row per thread. raised_by is null for a share-link visitor; has_outcome
-- says whether a closing outcome was written, never what it says.
create view analytics_export.issues as
select
  t.id,
  t.org_id,
  t.project_id,
  t.created_by as raised_by,
  t.thread_type::text as issue_type,
  t.severity,
  t.status::text as status,
  t.outcome is not null as has_outcome,
  t.created_at,
  t.closed_at,
  t.reopened,
  t.archived_at is not null as archived
from public.threads as t;

-- One row per CAD bundle (import or frame build).
create view analytics_export.cad_imports as
select
  b.id,
  b.org_id,
  b.project_id,
  b.file_version_id,
  b.requested_by_user_id as requested_by,
  b.status,
  b.work_kind,
  case
    when b.error_code is null then null
    when b.error_code ~ '^[a-z][a-z0-9_.]{0,63}$' then b.error_code
    else 'other'
  end as error_code,
  b.attempt_count,
  b.created_at,
  b.started_at,
  b.completed_at,
  b.display_bytes
from public.cad_bundles as b;

-- One row per up-rev request.
create view analytics_export.uprev_requests as
select
  r.id,
  r.org_id,
  r.project_id,
  r.sent_by,
  r.state,
  r.sent_at,
  r.closed_at,
  r.target_revision_number,
  approvers.approver_count,
  approvers.approved_count
from public.uprev_requests as r
cross join lateral (
  select
    count(*) as approver_count,
    count(*) filter (where a.answer = 'approved') as approved_count
  from public.uprev_approvers as a
  where a.org_id = r.org_id
    and a.request_id = r.id
) as approvers;

-- ---------------------------------------------------------------------------
-- 4. Exact grants: the owner and posthog_reader, nobody else.
-- ---------------------------------------------------------------------------

revoke all on analytics_export.organizations, analytics_export.members,
  analytics_export.projects, analytics_export.issues,
  analytics_export.cad_imports, analytics_export.uprev_requests
  from public;

grant select on analytics_export.organizations, analytics_export.members,
  analytics_export.projects, analytics_export.issues,
  analytics_export.cad_imports, analytics_export.uprev_requests
  to posthog_reader;

-- ---------------------------------------------------------------------------
-- 5. No outbound HTTP from the database.
-- ---------------------------------------------------------------------------

drop extension if exists pg_net;
