-- Change-control ticket 03: lock reminder production.
-- Interactive lock commands live in the backend transaction kernel; this
-- migration adds the worker-only, notification-only idle reminder path.

insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values (
  'part.lock-idle-reminder.v1',
  1,
  'project',
  'files.read',
  '{part_id,project_id,change_id,lock_holder_id,recipient_user_id,idle_since}',
  2048
)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;

create or replace function private.enqueue_idle_part_lock_reminders(
  p_batch_size integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_part record;
  v_recipient record;
  v_dedupe_key text;
  v_enqueued integer := 0;
begin
  if session_user <> 'event_dispatcher' then
    raise insufficient_privilege using message = 'Event dispatcher required';
  end if;
  if p_batch_size not between 1 and 1000 then
    raise invalid_parameter_value using message = 'Invalid reminder batch size';
  end if;

  for v_part in
    select
      part.id,
      part.org_id,
      part.project_id,
      part.lock_holder_id,
      part.lock_token,
      part.lock_change_id,
      coalesce(part.lock_last_activity_at, part.locked_at) as idle_since
    from public.parts as part
    where part.lock_holder_id is not null
      and part.lock_token is not null
      and part.lock_change_id is not null
      and part.locked_at is not null
      and coalesce(part.lock_last_activity_at, part.locked_at)
        <= clock_timestamp() - interval '14 days'
      and exists (
        select 1
        from (
          select part.lock_holder_id as user_id
          union
          select project_member.user_id
          from public.project_members as project_member
          where project_member.org_id = part.org_id
            and project_member.project_id = part.project_id
            and project_member.role_key = 'project.owner'
          union
          select org_member.user_id
          from public.org_members as org_member
          where org_member.org_id = part.org_id
            and org_member.role_key in ('org.owner', 'org.admin')
        ) as pending_recipient
        where pending_recipient.user_id is not null
          and not exists (
            select 1
            from public.domain_event_outbox as existing
            where existing.dedupe_key =
              'part-lock-idle:' || part.id::text || ':' || part.lock_token::text
              || ':' || pg_catalog.md5(
                coalesce(part.lock_last_activity_at, part.locked_at)::text
              )
              || ':' || pending_recipient.user_id::text
          )
      )
    order by coalesce(part.lock_last_activity_at, part.locked_at), part.id
    for update skip locked
    limit p_batch_size
  loop
    for v_recipient in
      select distinct candidate.user_id
      from (
        select v_part.lock_holder_id as user_id
        union all
        select project_member.user_id
        from public.project_members as project_member
        where project_member.org_id = v_part.org_id
          and project_member.project_id = v_part.project_id
          and project_member.role_key = 'project.owner'
        union all
        select org_member.user_id
        from public.org_members as org_member
        where org_member.org_id = v_part.org_id
          and org_member.role_key in ('org.owner', 'org.admin')
      ) as candidate
      where candidate.user_id is not null
      order by candidate.user_id
    loop
      v_dedupe_key :=
        'part-lock-idle:' || v_part.id::text || ':' || v_part.lock_token::text
        || ':' || pg_catalog.md5(v_part.idle_since::text)
        || ':' || v_recipient.user_id::text;

      if not exists (
        select 1
        from public.domain_event_outbox as existing
        where existing.dedupe_key = v_dedupe_key
      ) then
        perform public.append_domain_event(
          p_dedupe_key => v_dedupe_key,
          p_event_type => 'part.lock-idle-reminder.v1',
          p_scope_kind => 'project',
          p_project_id => v_part.project_id,
          p_organization_id => null,
          p_subject_user_id => null,
          p_aggregate_type => 'part',
          p_aggregate_id => v_part.id,
          p_actor_user_id => null,
          p_operation_id => v_part.lock_token,
          p_occurred_at => v_part.idle_since + interval '14 days',
          p_payload => jsonb_build_object(
            'part_id', v_part.id,
            'project_id', v_part.project_id,
            'change_id', v_part.lock_change_id,
            'lock_holder_id', v_part.lock_holder_id,
            'recipient_user_id', v_recipient.user_id,
            'idle_since', v_part.idle_since
          ),
          p_tenant_org_id => v_part.org_id
        );
        v_enqueued := v_enqueued + 1;
      end if;
    end loop;
  end loop;

  return v_enqueued;
end;
$$;

comment on function private.enqueue_idle_part_lock_reminders(integer) is
  'Enqueues one 14-day idle-lock reminder per current holder/project owner and never releases the lock.';

revoke all on function private.enqueue_idle_part_lock_reminders(integer) from public;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from anon;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from authenticated;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from service_role;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from app_runtime;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from app_request_executor;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from processing_worker;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from assembly_worker;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from report_worker;
revoke all on function private.enqueue_idle_part_lock_reminders(integer) from organization_eraser;
grant execute on function private.enqueue_idle_part_lock_reminders(integer) to event_dispatcher;
