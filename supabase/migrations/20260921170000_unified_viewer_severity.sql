-- Unified viewer G1. Additive only: unknown legacy assessments stay unknown.
-- Existing tenant RLS and role grants on both tables remain in force.
alter table public.threads add column severity text;
alter table public.threads add constraint threads_severity_valid
  check (severity is null or severity in ('crit', 'maj', 'min'));

alter table public.thread_messages add column activity jsonb;
alter table public.thread_messages add constraint thread_messages_severity_activity_valid
  check (activity is null or (
    message_type = 'system'
    and jsonb_typeof(activity) = 'object'
    and activity ?& array['type', 'from', 'to']
    and (activity - array['type', 'from', 'to']) = '{}'::jsonb
    and activity->>'type' = 'issue_severity_changed'
    and (activity->'from' = 'null'::jsonb or activity->>'from' in ('crit', 'maj', 'min'))
    and activity->>'to' in ('crit', 'maj', 'min')
    and activity->'to' <> 'null'::jsonb
  ) is true);
