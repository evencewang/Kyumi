\getenv auth_password AUTH_DATABASE_PASSWORD
\getenv storage_password STORAGE_DATABASE_PASSWORD
BEGIN;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator NOLOGIN;
CREATE ROLE supabase_auth_admin LOGIN NOINHERIT PASSWORD :'auth_password';
CREATE ROLE supabase_storage_admin LOGIN NOINHERIT PASSWORD :'storage_password';

CREATE SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role, supabase_auth_admin, supabase_storage_admin;

CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
CREATE SCHEMA storage AUTHORIZATION supabase_storage_admin;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

ALTER ROLE supabase_auth_admin SET search_path = auth, extensions, public;
ALTER ROLE supabase_storage_admin SET search_path = storage, extensions, public;
CREATE PUBLICATION supabase_realtime;
COMMIT;
