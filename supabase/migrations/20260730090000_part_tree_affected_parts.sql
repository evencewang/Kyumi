-- `part-tree.changed` now names every Part it dirtied, not only the anchor.
--
-- The event carried `part_id` alone, and three of its producers rewrite other
-- Parts in the same transaction: a freeze advances every dirty Assembly in the
-- subtree, an Assembly release advances its cascade, and a supersede abandons
-- Changes on arbitrary leaves. A client holding a per-Part query for any of
-- those had nothing to key on and served stale revisions until its staleTime
-- expired.
--
-- `append_domain_event` compares a payload's key set against `payload_keys` and
-- raises on a mismatch, so both fields are mandatory on every emit. A command
-- with nothing beyond its anchor to report sends `[anchor]`, not an absent key.
--
-- `max_payload_bytes` rises with them, and the number matters more than it
-- looks: that check is a hard `raise` inside the emitting transaction, so the
-- budget does not truncate an oversized payload, it fails the command that
-- produced it. At the previous 1024 bytes roughly 22 ids fit, which a real
-- freeze can exceed — the field would have broken the operation it was added to
-- describe. 8192 holds the emitter's cap of 100 ids (~4 KiB) with headroom;
-- past that cap the emitter sends the anchor with `affected_complete => false`
-- rather than risk the ceiling.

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
  '{part_id,kind,affected_part_ids,affected_complete}',
  8192
)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;
