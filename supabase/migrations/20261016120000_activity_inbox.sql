-- Activity inbox (OpenSpec change activity-inbox).
--
-- An in-app Inbox under Hub -> Activity: one row per person per Issue command
-- that concerns them (a mention, a task assignment, an opted-in raise, or a
-- comment, close or reopen on an Issue they follow), with read state; who
-- follows an Issue; and a channel on stored notification choices, so email and
-- in-app are chosen separately. FastAPI owns everything else: who receives
-- what, the kind ranking, the per-channel topic defaults and their resolution,
-- automatic following, retention, and every authorization decision.
--
-- Database-boundary checklist (PLAYBOOK), on the email_notifications
-- (20261014120000) pattern:
--   * persisted shape: inbox_items and issue_followers; a channel column on
--     notification_preferences, its scope key redefined under the same name so
--     the deployed backend's `on conflict on constraint` upsert keeps working.
--   * relational integrity: rows belong to a current membership, a project and
--     an Issue of the same organization (composite FKs, cascades); a deleted
--     comment or mention leaves its Inbox item without it (set null); one item
--     per person per command; one item per mention.
--   * tenant containment: both tables carry the standard tenant-wall RLS and
--     the operational-organization lifecycle wall. Browser roles are revoked.
--   * infrastructure: the self-scoped inbox.changed.v1 event type; the
--     notification worker's existing claim function (approved CLAUDE.md rule 5
--     exception) gains one predicate, channel = 'email', so in-app choices can
--     never change who is emailed. Nothing else about it changes.
--   * one-time data adoption: followers from existing participants, and
--     uncleared mentions copied into the Inbox (they leave the Queue). Both are
--     idempotent (`on conflict do nothing`).
-- No new role, function, trigger or RPC.

-- ---------------------------------------------------------------------------
-- 1. A channel on stored notification choices.
-- ---------------------------------------------------------------------------

alter table public.notification_preferences
  add column channel text not null default 'email';
alter table public.notification_preferences
  add constraint notification_preferences_channel_shape check (channel in ('email', 'in_app'));
alter table public.notification_preferences
  drop constraint notification_preferences_scope_key;
alter table public.notification_preferences
  add constraint notification_preferences_scope_key
    unique nulls not distinct (org_id, user_id, channel, topic, project_id);

comment on table public.notification_preferences is
  'A member''s stored choice for an organization-scope topic on one channel (email or in-app), for the whole organization (project_id null) or one project. A topic with no row is its catalog default for that channel. FastAPI owns the catalog, the defaults and the resolution order; the database owns only the shape and the tenant wall.';

-- ---------------------------------------------------------------------------
-- 2. Inbox items.
-- ---------------------------------------------------------------------------

create table public.inbox_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null,
  project_id uuid not null,
  thread_id uuid not null,
  kind text not null,
  topic text not null,
  operation_id uuid not null,
  actor_user_id uuid,
  message_id uuid,
  mention_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  read_at timestamptz,
  constraint inbox_items_org_id_id_key unique (org_id, id),
  constraint inbox_items_operation_key unique (org_id, user_id, operation_id),
  constraint inbox_items_member_fkey foreign key (org_id, user_id)
    references public.org_members (org_id, user_id) on delete cascade,
  constraint inbox_items_project_fkey foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint inbox_items_thread_fkey foreign key (org_id, thread_id)
    references public.threads (org_id, id) on delete cascade,
  constraint inbox_items_message_fkey foreign key (org_id, thread_id, message_id)
    references public.thread_messages (org_id, thread_id, id) on delete set null (message_id),
  constraint inbox_items_mention_fkey foreign key (org_id, mention_id)
    references public.thread_mentions (org_id, id) on delete set null (mention_id),
  constraint inbox_items_kind_shape check (
    kind in ('mentioned', 'task_assigned', 'raised', 'commented', 'closed', 'reopened')
  ),
  constraint inbox_items_topic_shape check (topic ~ '^[a-z]+(\.[a-z_]+)+$' and char_length(topic) <= 64)
);

comment on table public.inbox_items is
  'One Issue command that concerns one member, shown in their Inbox, with read state. FastAPI owns who receives what, the kind, preferences, retention and authorization; the database owns only the shape, the cascades and the tenant wall.';

-- One item per mention: the Queue backfill and the mention <-> item sync.
create unique index inbox_items_mention_idx
  on public.inbox_items (org_id, mention_id)
  where mention_id is not null;
-- The list, newest first.
create index inbox_items_list_idx
  on public.inbox_items (org_id, user_id, created_at desc, id desc);
-- The unread count.
create index inbox_items_unread_idx
  on public.inbox_items (org_id, user_id)
  where read_at is null;
-- Reading an Issue reads its items.
create index inbox_items_thread_unread_idx
  on public.inbox_items (org_id, thread_id, user_id)
  where read_at is null;
-- Foreign-key lookups on project and message deletes.
create index inbox_items_project_idx
  on public.inbox_items (org_id, project_id);
create index inbox_items_message_idx
  on public.inbox_items (org_id, thread_id, message_id)
  where message_id is not null;

-- ---------------------------------------------------------------------------
-- 3. Issue followers.
-- ---------------------------------------------------------------------------

create table public.issue_followers (
  org_id uuid not null references public.organizations (id) on delete cascade,
  thread_id uuid not null,
  user_id uuid not null,
  following boolean not null,
  source text not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint issue_followers_pkey primary key (org_id, thread_id, user_id),
  constraint issue_followers_member_fkey foreign key (org_id, user_id)
    references public.org_members (org_id, user_id) on delete cascade,
  constraint issue_followers_thread_fkey foreign key (org_id, thread_id)
    references public.threads (org_id, id) on delete cascade,
  constraint issue_followers_source_shape check (
    source in ('author', 'commented', 'mentioned', 'task_owner', 'manual', 'backfill')
  )
);

comment on table public.issue_followers is
  'Whether a member follows an Issue (following) or chose to stop (not following, kept so automatic following does not undo it). FastAPI owns when people follow and what following means; the database owns only the shape, the cascades and the tenant wall.';

create index issue_followers_member_idx
  on public.issue_followers (org_id, user_id);

-- ---------------------------------------------------------------------------
-- 4. Access: tenant containment only.
-- ---------------------------------------------------------------------------

revoke all on public.inbox_items, public.issue_followers
  from public, anon, authenticated, service_role;
alter table public.inbox_items enable row level security;
alter table public.inbox_items force row level security;
alter table public.issue_followers enable row level security;
alter table public.issue_followers force row level security;
grant select on public.inbox_items, public.issue_followers to app_runtime;
grant select, insert, update (kind, topic, message_id, mention_id, read_at), delete
  on public.inbox_items to app_request_executor;
grant select, insert, update (following, source, updated_at)
  on public.issue_followers to app_request_executor;

-- Permissive tenant access, split by operation (no end-user product policy).
create policy backend_tenant_select_v1 on public.inbox_items
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.inbox_items
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.inbox_items
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_delete_v1 on public.inbox_items
  as permissive for delete to app_request_executor
  using (private.tenant_context_allows(org_id));

create policy backend_tenant_select_v1 on public.issue_followers
  as permissive for select to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id));
create policy backend_tenant_insert_v1 on public.issue_followers
  as permissive for insert to app_request_executor
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_update_v1 on public.issue_followers
  as permissive for update to app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- Restrictive tenant walls (standard shape, shared with the other
-- tenant-contained tables).
create policy tenant_org_wall_v1 on public.inbox_items
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.inbox_items
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    inbox_items.org_id)))
  with check ((select private.organization_is_operational(
    inbox_items.org_id)));

create policy tenant_org_wall_v1 on public.issue_followers
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.issue_followers
  as restrictive to app_runtime, app_request_executor
  using ((select private.organization_is_operational(
    issue_followers.org_id)))
  with check ((select private.organization_is_operational(
    issue_followers.org_id)));

-- ---------------------------------------------------------------------------
-- 5. The self-scoped event that keeps the unread count live.
-- ---------------------------------------------------------------------------

insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values
  ('inbox.changed.v1', 1, 'self', null, '{user_id}', 1024)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;

-- ---------------------------------------------------------------------------
-- 6. The notification worker reads email choices only.
--    Identical to 20261014120000 except the `preference.channel = 'email'`
--    predicate. `create or replace` keeps the owner and grants.
-- ---------------------------------------------------------------------------

create or replace function private.claim_notification_deliveries(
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
        and preference.channel = 'email'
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

-- ---------------------------------------------------------------------------
-- 7. One-time adoption (idempotent).
-- ---------------------------------------------------------------------------

-- Existing participants of project Issues follow them: the author, commenters,
-- mentioned members and task owners who are still members.
insert into public.issue_followers (org_id, thread_id, user_id, following, source)
select participant.org_id, participant.thread_id, participant.user_id, true, 'backfill'
from (
  select thread.org_id, thread.id as thread_id, thread.created_by as user_id
  from public.threads as thread
  where thread.project_id is not null and thread.created_by is not null
  union
  select message.org_id, message.thread_id, message.author_id
  from public.thread_messages as message
  join public.threads as thread
    on thread.org_id = message.org_id and thread.id = message.thread_id
  where thread.project_id is not null
    and message.message_type = 'comment'
    and message.author_id is not null
  union
  select mention.org_id, mention.thread_id, mention.mentioned_user_id
  from public.thread_mentions as mention
  join public.threads as thread
    on thread.org_id = mention.org_id and thread.id = mention.thread_id
  where thread.project_id is not null
  union
  select task.org_id, task.thread_id, task.owner_id
  from public.tasks as task
  join public.threads as thread
    on thread.org_id = task.org_id and thread.id = task.thread_id
  where thread.project_id is not null
) as participant
join public.org_members as member
  on member.org_id = participant.org_id and member.user_id = participant.user_id
on conflict on constraint issue_followers_pkey do nothing;

-- Mentions still uncleared in the Queue move to the Inbox, unread. The mention
-- id doubles as the operation id, so a re-run inserts nothing.
insert into public.inbox_items (
  org_id, user_id, project_id, thread_id, kind, topic, operation_id,
  actor_user_id, message_id, mention_id, created_at
)
select
  mention.org_id,
  mention.mentioned_user_id,
  thread.project_id,
  mention.thread_id,
  'mentioned',
  'issue.mentioned',
  mention.id,
  mention.created_by,
  mention.message_id,
  mention.id,
  mention.created_at
from public.thread_mentions as mention
join public.threads as thread
  on thread.org_id = mention.org_id and thread.id = mention.thread_id
join public.org_members as member
  on member.org_id = mention.org_id and member.user_id = mention.mentioned_user_id
where mention.cleared_at is null
  and thread.project_id is not null
  and (mention.created_by is null or mention.created_by <> mention.mentioned_user_id)
on conflict do nothing;
