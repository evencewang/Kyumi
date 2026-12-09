-- index-file-versions-by-content-hash: the same-organisation lookup of file versions by content
-- hash (STEP import speed plan §6 S2.5, the index half; register row 11a).
--
-- kyumi-restapi-main reuse-identical-cad-bundles (row 11) asks, on every STEP enqueue, which other
-- file versions of the same organisation hold the same verified bytes:
--   org_id = :org and content_hash = :hash and content_hash is not null and id <> :mine
-- The table's other indexes lead with file_id, storage_path or (org_id, file_id), so without this
-- one the lookup filters every file version of the organisation. A measured index: on a
-- 200,000-version scratch copy, the probe for a 20,000-version organisation reads 3 to 6 buffers
-- instead of 8,439, as literals and as a generic prepared plan (design Decision 3, task 1.2).
--
-- Partial: content_hash is null for legacy rows by design (20260720194814_rebuild_parts_schema.sql)
-- and a null never equals the lookup's value. Not unique: the same bytes are uploaded many times,
-- which is the case the lookup exists for. org_id leads: reuse never crosses an organisation.
--
-- Not `create index concurrently`: a migration file runs in one transaction, where it cannot run.
-- The plain build blocks writes to file_versions (reads go on) while it runs, about 0.15 s per
-- 200,000 versions locally. If the hosted table would hold writes past 2 s, the operator builds the
-- same index by hand with `create index concurrently` first and this statement does nothing
-- (design Decision 2).
--
-- Classification (database-boundary checklist), one label per statement:
--   [integrity/concurrency] the measured lookup index;
--   [shape]                 its comment.
-- No function, trigger, RPC, role, grant or policy, and no row is written.
-- Re-runnable: `create index if not exists`, and the comment replaces the same text.

-- [integrity/concurrency] a measured index (the reuse lookup)
create index if not exists file_versions_org_content_hash_idx
  on public.file_versions (org_id, content_hash)
  where content_hash is not null;

-- [shape]
comment on index public.file_versions_org_content_hash_idx is
  'Same-organisation lookup of file versions by verified content hash (CAD bundle reuse); legacy rows with no hash are not indexed.';
