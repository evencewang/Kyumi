-- Forward-only persisted-shape removal for the retired Design Brief domain.
-- Historical review provenance, audit/outbox data, and the
-- domain_event_catalog entry for design_brief.changed.v1 are retained so the
-- generic project stream can continue to expose historical events. Deleted
-- Design Brief rows cannot be recovered without a backup.

-- Persisted-shape removal: Design Brief operation-receipt table and dependents.
drop table if exists public.design_brief_operation_receipts;

-- Persisted-shape removal: Design Brief aggregate table and its indexes, policies, grants, checks, and triggers.
drop table if exists public.design_briefs;

-- Persisted-shape removal: Design Brief domain-event trigger function after its table trigger is gone.
drop function if exists public.design_briefs_emit_domain_event();
