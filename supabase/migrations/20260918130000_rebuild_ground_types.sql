-- Rebuild ground, file A of two (00-ground-api item 2; R120, R177).
--
-- The Issue kinds finding and blocker widen the existing thread_type enum; no
-- new column (principle 14). A value added by ALTER TYPE ... ADD VALUE cannot
-- be used before its transaction commits, and the CLI applies each migration
-- file as one transaction, so these two statements live alone in this file and
-- the row mapping that uses them runs in 20260918130001_rebuild_ground.sql.

alter type public.thread_type add value if not exists 'finding';
alter type public.thread_type add value if not exists 'blocker';
