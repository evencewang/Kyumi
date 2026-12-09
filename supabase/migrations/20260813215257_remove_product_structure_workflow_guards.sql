
-- Product authorization and workflow policy belong to the REST API.  Keep
-- PostgreSQL responsible for tenant isolation, relational integrity, and
-- concurrency, but remove the rollout-era triggers/functions that attempted
-- to decide which Product Structure workflow an application command may use.

drop trigger if exists governed_only_new_part_changes on public.nodes;
drop trigger if exists governed_only_new_structure_operations
  on public.product_structure_operations;
drop trigger if exists direct_only_new_structure_operations
  on public.product_structure_operations;
drop trigger if exists governed_only_new_placed_definitions on public.parts;
drop trigger if exists governed_only_new_structural_operations
  on public.structural_operations;

drop function if exists private.reject_new_fast_change();
drop function if exists private.reject_new_fast_structure_operation();
drop function if exists private.reject_non_direct_structure_operation();
drop function if exists private.reject_legacy_immediate_structure_write();

-- These were deployment helpers, not durable data invariants.  Keeping them
-- callable would duplicate the REST API policy registry and make future
-- permission/workflow changes require coordinated SQL patches.
drop function if exists
  private.product_structure_direct_cutover_blockers(uuid);
drop function if exists private.mirror_product_structure_permissions();
