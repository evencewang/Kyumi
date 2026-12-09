-- Change-control ticket 09: one project-scoped freshness event for the Part aggregate.

insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values (
  'part-tree.changed',
  1,
  'project',
  'files.read',
  '{part_id,kind}',
  1024
)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;
