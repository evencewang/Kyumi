
alter table public.product_structure_operations
  drop constraint product_structure_operations_flow_valid,
  add constraint product_structure_operations_flow_valid
    check (captured_flow_mode in ('fast', 'governed', 'direct'));

comment on column public.product_structure_operations.captured_flow_mode is
  'Immutable execution provenance retained for fast, governed, and direct operation records; serving workflow policy is application-owned.';
