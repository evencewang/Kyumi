-- Project import, file A of two (12-structure B1; R286, R292).
--
-- A project created from an upload exists at once and reads "Importing" in
-- every list until its file is processed: the existing project_status column
-- gains the state, and no new column is added (principle 14). A value added by
-- ALTER TYPE ... ADD VALUE cannot be used before its transaction commits, and
-- the CLI applies each migration file as one transaction, so this statement
-- lives alone here and the functions that use it are in
-- 20260918140001_project_import.sql.

alter type public.project_status add value if not exists 'creating';
