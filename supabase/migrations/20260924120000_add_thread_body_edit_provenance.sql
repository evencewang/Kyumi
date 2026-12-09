-- Persisted shape only (description-edited-by): nullable description-edit
-- provenance columns on threads, beside the aggregate last_edited_* stamp.
-- Stamping happens inside FastAPI mutation transactions, only when an edit
-- changes the Issue's description text; legacy rows stay null until their
-- first post-rollout description edit — no backfill. body_edited_by_user_id
-- follows the existing created_by pattern (plain uuid, no FK) so a deleted
-- profile cannot destroy provenance; body_editor_display_name is the
-- editor's display-name snapshot at stamp time. The table-level organization
-- RLS on threads already governs the new columns; no policy, grant, index,
-- trigger, or function statement belongs here.

alter table public.threads
  add column if not exists body_edited_at timestamptz,
  add column if not exists body_edited_by_user_id uuid,
  add column if not exists body_editor_display_name text;
