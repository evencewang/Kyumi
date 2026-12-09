#!/bin/sh
set -eu

export LC_ALL=C
umask 077
driver=$(mktemp)
trap 'rm -f "$driver"' EXIT

cat > "$driver" <<'SQL'
SELECT pg_advisory_lock(hashtext('kyumi_schema_migrations')::bigint);
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY,
  statements text[],
  name text
);
SQL

for migration in supabase/migrations/*.sql; do
  filename=${migration##*/}
  version=${filename%%_*}
  name=${filename#*_}
  name=${name%.sql}
  case "$version" in ''|*[!0-9]*) echo "Invalid migration version: $filename" >&2; exit 1 ;; esac
  case "$name" in ''|*[!a-zA-Z0-9_]*) echo "Invalid migration name: $filename" >&2; exit 1 ;; esac
  test -f "$migration"
  cat >> "$driver" <<SQL
SELECT NOT EXISTS (SELECT FROM supabase_migrations.schema_migrations WHERE version = '$version') AS pending \gset
\if :pending
\echo Applying $filename
BEGIN;
SAVEPOINT kyumi_migration;
\i $migration
RELEASE SAVEPOINT kyumi_migration;
INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('$version', '$name');
COMMIT;
RESET ALL;
\endif
SQL
done

cat >> "$driver" <<'SQL'
\getenv runtime_password APP_RUNTIME_PASSWORD
\getenv processing_password PROCESSING_WORKER_PASSWORD
\getenv assembly_password ASSEMBLY_WORKER_PASSWORD
\getenv report_password REPORT_WORKER_PASSWORD
\getenv events_password EVENT_DISPATCHER_PASSWORD
BEGIN;
ALTER ROLE app_runtime PASSWORD :'runtime_password';
ALTER ROLE processing_worker PASSWORD :'processing_password';
ALTER ROLE assembly_worker PASSWORD :'assembly_password';
ALTER ROLE report_worker PASSWORD :'report_password';
ALTER ROLE event_dispatcher PASSWORD :'events_password';
DO $$
BEGIN
  IF (SELECT count(*) FROM storage.buckets
      WHERE id IN ('drawings', 'project-drafts', 'processing-artifacts', 'thread-attachments')
        AND NOT public) <> 4 THEN
    RAISE EXCEPTION 'Kyumi requires four private storage buckets';
  END IF;
END;
$$;
COMMIT;
SQL

psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 --file "$driver"
