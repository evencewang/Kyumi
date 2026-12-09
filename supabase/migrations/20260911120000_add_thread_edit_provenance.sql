-- Persisted shape only (track-revision-edit-provenance): nullable aggregate
-- edit-provenance columns on threads. Stamping happens inside FastAPI
-- mutation transactions; legacy rows stay null until their first included
-- post-rollout edit — no backfill. last_edited_by_user_id follows the
-- existing created_by pattern (plain uuid, no FK) so a deleted profile
-- cannot destroy provenance; last_editor_display_name is the editor's
-- display-name snapshot at stamp time. The table-level organization RLS on
-- threads already governs the new columns; no policy, grant, index,
-- trigger, or function statement belongs here.

alter table public.threads
  add column if not exists last_edited_at timestamptz,
  add column if not exists last_edited_by_user_id uuid,
  add column if not exists last_editor_display_name text;
