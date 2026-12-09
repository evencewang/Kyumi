-- Placement pins, file C (12-structure B3 and B6; R157, R249 to R253;
-- orchestrator ruling 18 Sep on the G2 finding).
--
-- A place shows one released revision of its node, set by the operations
-- route's `pin` item. The operation envelope and its items record the kinds
-- they carry, so both checks gain `pin`. Every existing value stays: stored
-- operations still name the retired kinds as history (contract section 4.1).
--
-- `product-structure.changed.v1` names the kind of change (placed, pinned,
-- moved, removed; created and edited for the node commands) and the place it
-- touched, or null. Its readers are org members who read the whole structure,
-- and the app's one consumer refetches without reading the payload, so the
-- v1 row takes the two keys in place (card 12-structure G2, B6).

alter table public.product_structure_operations
  drop constraint product_structure_operations_kind_valid,
  add constraint product_structure_operations_kind_valid check (
    command_kind in (
      'create_definition',
      'place',
      'pin',
      'duplicate',
      'move',
      'replace',
      'edit_usage',
      'reorder',
      'remove',
      'archive',
      'batch',
      'legacy_create_place',
      'legacy_delete',
      'make_independent'
    )
  );

alter table public.product_structure_operation_items
  drop constraint product_structure_operation_items_kind_valid,
  add constraint product_structure_operation_items_kind_valid check (
    item_kind in (
      'create_definition',
      'place',
      'pin',
      'duplicate',
      'move',
      'replace',
      'edit_usage',
      'reorder',
      'remove',
      'archive'
    )
  );

update public.domain_event_catalog
set payload_keys = '{invalidation_scope,kind,usage_id}',
    max_payload_bytes = 256
where event_type = 'product-structure.changed.v1';
