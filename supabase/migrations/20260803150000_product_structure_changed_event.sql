-- `product-structure.changed.v1`: the coarse, recipient-safe invalidation
-- event for normalized Product Structure writes (change 3).
--
-- One project-scoped outbox row is delivered to every recipient with
-- `files.read`, so the payload must already be safe for the least-privileged
-- of them — a file-scoped collaborator who may not see the branch that
-- changed. It therefore carries exactly one static field and nothing else:
-- no Part or usage IDs, no occurrence paths, no names, no operation kind, no
-- counts, and no structure version (the epoch is internal; the public token
-- is authorization-scoped and per-principal, which a shared row cannot be).
-- Consumers invalidate the Product Structure and Where Used query families
-- and refetch through their own server-authorized projections.
--
-- The version rides in the event type itself: a future incompatible shape is
-- a NEW catalog row (`.v2`) deployed beside this one, never a mutation of a
-- key consumers already parse — the exact-key cutover hazard this catalog
-- exists to prevent. `part-tree.changed` is untouched: definition-local
-- lifecycle commands keep their existing contract.

insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values (
  'product-structure.changed.v1',
  1,
  'project',
  'files.read',
  '{invalidation_scope}',
  256
)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;
