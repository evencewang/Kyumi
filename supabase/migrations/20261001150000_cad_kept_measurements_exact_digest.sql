-- cad-kept-measurements-exact-digest: a kept-measurement list remembers the exact digest of the
-- bundle it was made on (STEP import speed plan §6 S1.3, the app's migration group; register row 3,
-- kyumi-app carry-kept-measurements-forward).
--
-- kyumi-restapi-main decouple-cad-bundle-identity (row 2) stamps this column when it saves a kept
-- list, from the served cad_bundles row whose bundle_digest equals the list's bundle_id (that row's
-- counts.exactDigest: plain lowercase sha256 hex of the manifest's parts), and its read carries a
-- list forward to the served bundle when the two digests are equal. The database only stores what
-- FastAPI decides: nothing here compares, re-tags or clears a list. This migration ships before row 2
-- stamps; older FastAPI and app code never read the column.
--
-- Nullable with no default: every existing list reads null until row 2's backfill stamps it, and
-- adding the column rewrites no row. The CHECK is the rule bundle_id already has
-- (20261001110000_cad_kept_measurements.sql:28). No index: FastAPI reads one list by its primary key
-- and compares in Python. No grant: the table's grants are table-level
-- (20261001110000_cad_kept_measurements.sql:47-48) and cover a new column, and no policy names a
-- column.
--
-- Classification (database-boundary checklist), one label per statement:
--   [shape]                 the column and the two column comments;
--   [integrity/concurrency] the sha256-hex CHECK, dropped first so a re-run recreates it.
-- No function, trigger, RPC, role, grant or policy, and no row is written.
-- Re-runnable: `add column if not exists`, `drop constraint if exists` before `add constraint`, and
-- each comment replaces the same text.

-- [shape]
alter table public.cad_kept_measurements
  add column if not exists exact_digest text;

-- [integrity/concurrency] dropped first, so a re-run recreates the same CHECK
alter table public.cad_kept_measurements
  drop constraint if exists cad_kept_measurements_exact_digest_check;

-- [integrity/concurrency] the sha256-hex rule bundle_id has
alter table public.cad_kept_measurements
  add constraint cad_kept_measurements_exact_digest_check
  check (exact_digest is null or exact_digest ~ '^[0-9a-f]{64}$');

-- [shape]
comment on column public.cad_kept_measurements.exact_digest is
  'The exact digest (sha256 hex of the manifest''s parts, the bundle row''s counts.exactDigest) of the bundle the list was made on, or null. FastAPI stamps it on save from the cad_bundles row whose bundle_digest equals bundle_id, never from the client; when that bundle is no longer the served one, it keeps the stored stamp if the stored list has the same bundle_id, else null. FastAPI''s read carries the list forward to the served bundle when this equals the served bundle''s exact digest.';

-- [shape] replaces the comment that had the viewer clear a list made on another conversion
comment on column public.cad_kept_measurements.bundle_id is
  'The lab bundle id (the row''s bundle_digest) the list was made on. FastAPI''s read re-tags a list made on another bundle to the served bundle when exact_digest matches; otherwise the viewer shows it once as made on an earlier conversion and the engine''s next save drops those records.';
