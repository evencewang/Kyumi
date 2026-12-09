


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

-- Cluster roles are not emitted by `supabase migration squash`. Keep their
-- creation in the authoritative baseline so a brand-new stack does not rely
-- on roles left behind by an earlier local reset.
DO $bootstrap_roles$
DECLARE
    role_spec record;
    existing_role record;
BEGIN
    FOR role_spec IN
        SELECT *
        FROM (VALUES
            ('app_invitation_claim_executor', false, false),
            ('app_request_executor', false, true),
            ('app_runtime', true, false),
            ('assembly_worker', true, false),
            ('event_dispatcher', true, false),
            ('organization_eraser', true, false),
            ('processing_worker', true, false),
            ('report_worker', true, false)
        ) AS roles(role_name, can_login, inherits)
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_spec.role_name
        ) THEN
            EXECUTE format(
                'CREATE ROLE %I %s %s NOSUPERUSER NOCREATEDB NOCREATEROLE '
                || 'NOREPLICATION NOBYPASSRLS',
                role_spec.role_name,
                CASE WHEN role_spec.can_login THEN 'LOGIN' ELSE 'NOLOGIN' END,
                CASE WHEN role_spec.inherits THEN 'INHERIT' ELSE 'NOINHERIT' END
            );
        ELSE
            SELECT role.rolsuper, role.rolcreatedb, role.rolcreaterole,
                   role.rolreplication, role.rolbypassrls
            INTO existing_role
            FROM pg_catalog.pg_roles AS role
            WHERE role.rolname = role_spec.role_name;
            IF existing_role.rolsuper OR existing_role.rolcreatedb
                OR existing_role.rolcreaterole OR existing_role.rolreplication
                OR existing_role.rolbypassrls
            THEN
                RAISE EXCEPTION 'Unsafe existing attributes for role %',
                    role_spec.role_name;
            END IF;
            EXECUTE format(
                'ALTER ROLE %I %s %s',
                role_spec.role_name,
                CASE WHEN role_spec.can_login THEN 'LOGIN' ELSE 'NOLOGIN' END,
                CASE WHEN role_spec.inherits THEN 'INHERIT' ELSE 'NOINHERIT' END
            );
        END IF;
        EXECUTE format(
            'REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I',
            current_database(), role_spec.role_name
        );
        IF role_spec.can_login THEN
            EXECUTE format(
                'GRANT CONNECT ON DATABASE %I TO %I',
                current_database(), role_spec.role_name
            );
        END IF;
    END LOOP;
END
$bootstrap_roles$;

GRANT "app_invitation_claim_executor" TO "app_runtime";
GRANT "app_request_executor" TO "app_runtime";
GRANT "authenticated" TO "app_request_executor";
GRANT "app_request_executor" TO "postgres";

COMMENT ON ROLE "app_runtime" IS
    'Kyumi ordinary API runtime login. Credentials are managed outside migrations.';
COMMENT ON ROLE "assembly_worker" IS
    'Kyumi durable assembly-processing worker. Credentials are managed outside migrations.';
COMMENT ON ROLE "event_dispatcher" IS
    'Kyumi domain-event dispatcher. Credentials are managed outside migrations.';
COMMENT ON ROLE "organization_eraser" IS
    'Kyumi organization-erasure worker. Credentials are managed outside migrations.';
COMMENT ON ROLE "processing_worker" IS
    'Kyumi durable model-processing worker. Credentials are managed outside migrations.';
COMMENT ON ROLE "report_worker" IS
    'Kyumi durable report worker. Credentials are managed outside migrations.';

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
    REVOKE ALL ON TABLES FROM PUBLIC, "anon", "authenticated", "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
    REVOKE ALL ON SEQUENCES FROM PUBLIC, "anon", "authenticated", "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
    REVOKE ALL ON FUNCTIONS FROM PUBLIC, "anon", "authenticated", "service_role";


CREATE SCHEMA IF NOT EXISTS "private";


ALTER SCHEMA "private" OWNER TO "postgres";

-- Required only while pg_dump replays ownership of the bounded request
-- executor's security-definer closure. Revoked at the end of this baseline.
GRANT USAGE, CREATE ON SCHEMA "public", "private" TO "app_request_executor";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "private"
    REVOKE ALL ON TABLES FROM PUBLIC, "anon", "authenticated", "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "private"
    REVOKE ALL ON SEQUENCES FROM PUBLIC, "anon", "authenticated", "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "private"
    REVOKE ALL ON FUNCTIONS FROM PUBLIC, "anon", "authenticated", "service_role";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE TYPE "public"."annotation_category" AS ENUM (
    'tolerance',
    'material',
    'surface',
    'geometry',
    'assembly',
    'structural',
    'electrical',
    'cost',
    'general'
);


ALTER TYPE "public"."annotation_category" OWNER TO "postgres";


CREATE TYPE "public"."annotation_shape" AS ENUM (
    'pin',
    'arrow',
    'rect',
    'circle',
    'freehand',
    'text',
    'gdt',
    'pin_3d'
);


ALTER TYPE "public"."annotation_shape" OWNER TO "postgres";


CREATE TYPE "public"."document_category" AS ENUM (
    'Engineering',
    'Quality',
    'Commercial'
);


ALTER TYPE "public"."document_category" OWNER TO "postgres";


CREATE TYPE "public"."document_status" AS ENUM (
    'Draft',
    'Shared',
    'In Review',
    'Signed'
);


ALTER TYPE "public"."document_status" OWNER TO "postgres";


CREATE TYPE "public"."fai_decision" AS ENUM (
    'pass',
    'fail',
    'pass_with_deviation',
    'pass_with_waiver'
);


ALTER TYPE "public"."fai_decision" OWNER TO "postgres";


CREATE TYPE "public"."fai_status" AS ENUM (
    'draft',
    'submitted',
    'approved',
    'rejected',
    'superseded'
);


ALTER TYPE "public"."fai_status" OWNER TO "postgres";


CREATE TYPE "public"."file_type" AS ENUM (
    'pdf',
    'image',
    'cad'
);


ALTER TYPE "public"."file_type" OWNER TO "postgres";


CREATE TYPE "public"."finalized_draft" AS (
	"project_id" "uuid",
	"file_id" "uuid",
	"storage_path" "text"
);


ALTER TYPE "public"."finalized_draft" OWNER TO "postgres";


CREATE TYPE "public"."invite_status" AS ENUM (
    'pending',
    'accepted',
    'expired',
    'revoked'
);


ALTER TYPE "public"."invite_status" OWNER TO "postgres";


CREATE TYPE "public"."issue_priority" AS ENUM (
    'low',
    'medium',
    'high',
    'critical'
);


ALTER TYPE "public"."issue_priority" OWNER TO "postgres";


CREATE TYPE "public"."part_version_edge_type" AS ENUM (
    'successor',
    'branch',
    'iteration',
    'merge-baseline',
    'merge-source'
);


ALTER TYPE "public"."part_version_edge_type" OWNER TO "postgres";


CREATE TYPE "public"."part_version_node_status" AS ENUM (
    'in_work',
    'in_review',
    'released',
    'merged',
    'abandoned',
    'obsolete',
    'deleted'
);


ALTER TYPE "public"."part_version_node_status" OWNER TO "postgres";


CREATE TYPE "public"."part_version_node_type" AS ENUM (
    'revision',
    'branch',
    'iteration'
);


ALTER TYPE "public"."part_version_node_type" OWNER TO "postgres";


CREATE TYPE "public"."participant_kind" AS ENUM (
    'internal',
    'external'
);


ALTER TYPE "public"."participant_kind" OWNER TO "postgres";


CREATE TYPE "public"."phase_code" AS ENUM (
    'EVT',
    'DFM',
    'PT',
    'GS',
    'TL',
    'HVM',
    'DVT',
    'TOOL',
    'PVT',
    'MP',
    'FVT'
);


ALTER TYPE "public"."phase_code" OWNER TO "postgres";


CREATE TYPE "public"."phase_status" AS ENUM (
    'completed',
    'active',
    'upcoming'
);


ALTER TYPE "public"."phase_status" OWNER TO "postgres";


CREATE TYPE "public"."processing_job_status" AS ENUM (
    'queued',
    'processing',
    'ready',
    'failed'
);


ALTER TYPE "public"."processing_job_status" OWNER TO "postgres";


CREATE TYPE "public"."project_status" AS ENUM (
    'active',
    'archived'
);


ALTER TYPE "public"."project_status" OWNER TO "postgres";


CREATE TYPE "public"."report_run_status" AS ENUM (
    'queued',
    'building_payload',
    'generating_ai',
    'validating_ai',
    'persisting',
    'succeeded',
    'failed'
);


ALTER TYPE "public"."report_run_status" OWNER TO "postgres";


CREATE TYPE "public"."report_type" AS ENUM (
    'review_cycle',
    'project_timeline'
);


ALTER TYPE "public"."report_type" OWNER TO "postgres";


CREATE TYPE "public"."review_decision_outcome" AS ENUM (
    'accepted',
    'modifications_requested',
    'rejected'
);


ALTER TYPE "public"."review_decision_outcome" OWNER TO "postgres";


CREATE TYPE "public"."review_participant_role" AS ENUM (
    'reviewer',
    'watcher'
);


ALTER TYPE "public"."review_participant_role" OWNER TO "postgres";


CREATE TYPE "public"."review_session_status" AS ENUM (
    'draft',
    'open',
    'in_review',
    'closed'
);


ALTER TYPE "public"."review_session_status" OWNER TO "postgres";


CREATE TYPE "public"."revision_set_status" AS ENUM (
    'active',
    'archived'
);


ALTER TYPE "public"."revision_set_status" OWNER TO "postgres";


CREATE TYPE "public"."sub_phase_status" AS ENUM (
    'completed',
    'in_progress',
    'upcoming'
);


ALTER TYPE "public"."sub_phase_status" OWNER TO "postgres";


CREATE TYPE "public"."thread_message_type" AS ENUM (
    'comment',
    'system',
    'decision'
);


ALTER TYPE "public"."thread_message_type" OWNER TO "postgres";


CREATE TYPE "public"."thread_status" AS ENUM (
    'open',
    'in_progress',
    'resolved',
    'closed'
);


ALTER TYPE "public"."thread_status" OWNER TO "postgres";


CREATE TYPE "public"."thread_type" AS ENUM (
    'issue',
    'question',
    'approval',
    'change_request',
    'note'
);


ALTER TYPE "public"."thread_type" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."accept_organization_invite"("p_token" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_invite public.org_invites;
  v_email text;
  v_email_confirmed_at timestamptz;
  v_existing_role text;
  v_result_role text;
begin
  select nullif(lower(btrim(coalesce(account.email, ''))), ''), account.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users as account
  where account.id = v_actor_id;

  if v_email is null then
    raise invalid_parameter_value using message = 'Authenticated email required';
  end if;
  if v_email_confirmed_at is null then
    raise invalid_parameter_value using message = 'Email verification required to accept organization invites';
  end if;

  select invite.* into v_invite
  from public.org_invites as invite
  where invite.token = p_token
  for update;

  if v_invite.id is null or lower(btrim(v_invite.email)) <> v_email then
    raise invalid_parameter_value using message = 'Organization invite is invalid';
  end if;

  select member.role_key into v_existing_role
  from public.org_members as member
  where member.org_id = v_invite.org_id and member.user_id = v_actor_id
  for update;

  if v_invite.status = 'accepted' then
    if v_existing_role is null then
      raise invalid_parameter_value using message = 'Organization invite has already been accepted';
    end if;
    return jsonb_build_object(
      'invite_id', v_invite.id,
      'org_id', v_invite.org_id,
      'role_key', v_existing_role
    );
  end if;
  if v_invite.status <> 'pending' or v_invite.expires_at <= now() then
    raise invalid_parameter_value using message = 'Organization invite is invalid or expired';
  end if;

  insert into public.org_members (org_id, user_id, role_key)
  values (v_invite.org_id, v_actor_id, v_invite.role_key)
  on conflict on constraint org_members_org_id_user_id_key do nothing;

  select member.role_key into v_result_role
  from public.org_members as member
  where member.org_id = v_invite.org_id and member.user_id = v_actor_id;
  if v_result_role is null then
    raise check_violation using message = 'Organization invite could not be accepted';
  end if;

  update public.org_invites
  set status = 'accepted', accepted_at = now()
  where id = v_invite.id;

  insert into public.org_membership_audit (
    org_id, invite_id, actor_user_id, target_user_id, target_email,
    action, before_role_key, after_role_key
  ) values (
    v_invite.org_id, v_invite.id, v_actor_id, v_actor_id, v_invite.email,
    'org_invite_accepted', v_existing_role, v_result_role
  );

  return jsonb_build_object(
    'invite_id', v_invite.id,
    'org_id', v_invite.org_id,
    'role_key', v_result_role
  );
end;
$$;


ALTER FUNCTION "private"."accept_organization_invite"("p_token" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."account_has_tenant_affiliation"("p_org_id" "uuid", "p_account_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select p_org_id is not null
    and p_account_id is not null
    and (
      exists (
        select 1 from public.org_members as member
        where member.org_id = p_org_id and member.user_id = p_account_id
      )
      or exists (
        select 1 from public.external_collaborator_grants as grant_row
        where grant_row.org_id = p_org_id
          and grant_row.account_id = p_account_id
          and grant_row.status = 'accepted'
          and grant_row.revoked_at is null
          and (grant_row.expires_at is null or grant_row.expires_at > now())
      )
    )
$$;


ALTER FUNCTION "private"."account_has_tenant_affiliation"("p_org_id" "uuid", "p_account_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."ack_project_deletion_cleanup"("p_cleanup_kind" "text", "p_deletion_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_count integer;
begin
  if p_cleanup_kind = 'project-object' then
    update public.project_drawing_deletions
    set completed_at = coalesce(completed_at, clock_timestamp())
    where id = p_deletion_id and requested_by = v_actor_id;
  elsif p_cleanup_kind = 'thread-attachment' then
    update public.thread_attachment_deletions
    set completed_at = coalesce(completed_at, clock_timestamp())
    where id = p_deletion_id and requested_by = v_actor_id;
  elsif p_cleanup_kind = 'assembly-prefix' then
    update public.project_assembly_deletions
    set completed_at = coalesce(completed_at, clock_timestamp())
    where id = p_deletion_id and actor_user_id = v_actor_id;
  else
    raise invalid_parameter_value using message = 'Deletion cleanup kind is invalid';
  end if;
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$$;


ALTER FUNCTION "private"."ack_project_deletion_cleanup"("p_cleanup_kind" "text", "p_deletion_id" "uuid") OWNER TO "app_request_executor";


CREATE OR REPLACE FUNCTION "private"."acknowledge_organization_erasure_backup"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid", "p_clearance_reference" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.require_organization_eraser();
  if nullif(pg_catalog.btrim(p_clearance_reference), '') is null then
    raise invalid_parameter_value using message = 'Backup clearance is required';
  end if;

  update private.organization_erasure_operations
  set phase = 'ready_to_finalize',
      phase_revision = phase_revision + 1,
      backup_clearance_hash = pg_catalog.encode(
        sha256(pg_catalog.convert_to(p_clearance_reference, 'UTF8')),
        'hex'
      ),
      updated_at = clock_timestamp()
  where organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token
    and phase in ('backup_pending', 'ready_to_finalize');
  if not found then
    raise serialization_failure using
      message = 'Erasure is not ready for backup clearance';
  end if;
end;
$$;


ALTER FUNCTION "private"."acknowledge_organization_erasure_backup"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid", "p_clearance_reference" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."acknowledge_organization_erasure_storage"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.require_organization_eraser();
  perform 1
  from private.organization_erasure_operations
  where organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token
  for update;
  if not found then
    raise serialization_failure using message = 'Erasure fence mismatch';
  end if;
  if exists (
    select 1 from private.organization_erasure_storage_objects(p_organization_id)
  ) then
    raise check_violation using message = 'Organization Storage objects remain';
  end if;

  update private.organization_erasure_operations
  set phase = 'backup_pending', phase_revision = phase_revision + 1,
      updated_at = clock_timestamp()
  where organization_id = p_organization_id
    and phase in ('storage_pending', 'backup_pending');
  return private.organization_erasure_inventory(p_organization_id);
end;
$$;


ALTER FUNCTION "private"."acknowledge_organization_erasure_storage"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."are_valid_dfm_tags"("p_tags" "text"[]) RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
declare
  v_distinct_count integer;
begin
  -- Check the raw cardinality before any unnest. Boolean expressions are not a
  -- reliable short-circuit boundary in SQL, so the earlier SQL helper could
  -- still walk an attacker-sized array while proving it was over the limit.
  if cardinality(p_tags) > 40 then
    return false;
  end if;

  select count(distinct requested.tag)::integer
  into v_distinct_count
  from unnest(p_tags) as requested(tag);

  return v_distinct_count = cardinality(p_tags)
    and not exists (
      select 1
      from unnest(p_tags) as requested(tag)
      where requested.tag is null
        or not private.is_valid_dfm_tag(requested.tag)
    );
end;
$$;


ALTER FUNCTION "private"."are_valid_dfm_tags"("p_tags" "text"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."begin_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_existing private.organization_erasure_operations%rowtype;
begin
  perform private.require_organization_eraser();
  if p_operation_id is null or p_fence_token is null then
    raise invalid_parameter_value using message = 'Erasure operation and fence are required';
  end if;

  perform 1 from public.organizations
  where id = p_organization_id
  for update;
  if not found then
    raise no_data_found using message = 'Organization not found';
  end if;

  select * into v_existing
  from private.organization_erasure_operations
  where organization_id = p_organization_id
  for update;
  if found and (
    v_existing.operation_id <> p_operation_id
    or v_existing.fence_token <> p_fence_token
  ) then
    raise serialization_failure using
      message = 'A different erasure operation already owns this organization';
  end if;

  insert into private.organization_erasure_operations (
    organization_id, operation_id, fence_token
  ) values (p_organization_id, p_operation_id, p_fence_token)
  on conflict (organization_id) do nothing;

  update public.organizations
  set lifecycle_state = 'erasure_pending',
      lifecycle_revision = lifecycle_revision + 1
  where id = p_organization_id
    and lifecycle_state in ('active', 'quiescing', 'erasure_pending');

  update private.organization_erasure_operations
  set phase = 'quiesced', phase_revision = phase_revision + 1,
      updated_at = clock_timestamp()
  where organization_id = p_organization_id and phase = 'requested';

  return private.organization_erasure_inventory(p_organization_id);
end;
$$;


ALTER FUNCTION "private"."begin_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."bootstrap_organization"("p_name" "text", "p_slug" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_org public.organizations;
  v_org_id uuid := gen_random_uuid();
  v_slug text := nullif(btrim(coalesce(p_slug, '')), '');
begin
  if exists (
    select 1 from public.org_members as member where member.user_id = v_actor_id
  ) then
    raise invalid_parameter_value using message = 'User already belongs to an organization';
  end if;
  if nullif(btrim(coalesce(p_name, '')), '') is null then
    raise invalid_parameter_value using message = 'Organization name is required';
  end if;
  if v_slug is null then
    v_slug := 'org-' || substr(replace(v_actor_id::text, '-', ''), 1, 8)
      || '-' || encode(extensions.gen_random_bytes(4), 'hex');
  end if;

  insert into public.organizations (id, org_id, name, slug)
  values (v_org_id, v_org_id, btrim(p_name), v_slug)
  returning * into v_org;

  insert into public.org_members (org_id, user_id, role_key)
  values (v_org_id, v_actor_id, 'org.owner');

  insert into public.org_membership_audit (
    org_id, actor_user_id, target_user_id, action, after_role_key
  ) values (
    v_org_id, v_actor_id, v_actor_id, 'org_bootstrapped_owner', 'org.owner'
  );

  return to_jsonb(v_org);
end;
$$;


ALTER FUNCTION "private"."bootstrap_organization"("p_name" "text", "p_slug" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."claim_assembly_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_generation" "uuid", "p_lease_seconds" integer) RETURNS TABLE("org_id" "uuid", "project_id" "uuid", "job_id" "uuid", "file_version_id" "uuid", "input_manifest" "jsonb", "operation_id" "uuid", "attempt" integer, "lease_token" "uuid", "generation" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'assembly_worker' then
    raise insufficient_privilege using message = 'Assembly worker required';
  end if;
  if nullif(p_worker_id, '') is null or p_lease_token is null or p_generation is null
    or p_lease_seconds not between 5 and 3600 then
    raise invalid_parameter_value using message = 'Invalid assembly claim';
  end if;
  return query
  with candidate as (
    select extraction.id
    from public.assembly_extractions as extraction
    join public.organizations as organization on organization.id = extraction.org_id
    where organization.lifecycle_state = 'active'
      and extraction.status in ('pending', 'running')
      and extraction.source_storage_path is not null
      and extraction.operation_id is not null
      and extraction.available_at <= clock_timestamp()
      and (extraction.lease_expires_at is null or extraction.lease_expires_at <= clock_timestamp())
    order by extraction.available_at, extraction.created_at, extraction.id
    for update of extraction skip locked
    limit 1
  ), claimed as (
    update public.assembly_extractions as extraction
    set status = 'running', attempt_count = extraction.attempt_count + 1,
        lease_owner = p_worker_id, lease_token = p_lease_token,
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
        heartbeat_at = clock_timestamp(), generation = p_generation,
        started_at = coalesce(extraction.started_at, clock_timestamp()),
        completed_at = null, error_code = null, error_message = null,
        revision = extraction.revision + 1
    from candidate where extraction.id = candidate.id
    returning extraction.*
  )
  select claimed.org_id, claimed.project_id, claimed.id,
         claimed.file_version_id, claimed.input_manifest,
         claimed.operation_id, claimed.attempt_count,
         claimed.lease_token, claimed.generation
  from claimed;
end;
$$;


ALTER FUNCTION "private"."claim_assembly_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_generation" "uuid", "p_lease_seconds" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."claim_domain_events"("p_worker_id" "text", "p_lease_seconds" integer, "p_batch_size" integer) RETURNS TABLE("org_id" "uuid", "event_sequence" bigint, "event_id" "uuid", "attempt" integer, "lease_token" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'event_dispatcher' then
    raise insufficient_privilege using message = 'Event dispatcher required';
  end if;
  if nullif(p_worker_id, '') is null or p_lease_seconds not between 5 and 3600
    or p_batch_size not between 1 and 1000 then
    raise invalid_parameter_value using message = 'Invalid event claim';
  end if;
  return query
  with candidates as (
    select event.sequence
    from public.domain_event_outbox as event
    join public.organizations as organization on organization.id = event.org_id
    where organization.lifecycle_state = 'active'
      and event.dispatched_at is null and event.abandoned_at is null
      and event.available_at <= clock_timestamp()
      and (event.claim_owner is null or event.lease_expires_at <= clock_timestamp())
    order by event.available_at, event.sequence
    for update of event skip locked
    limit p_batch_size
  ), claimed as (
    update public.domain_event_outbox as event
    set claim_owner = p_worker_id,
        claim_token = gen_random_uuid(),
        claimed_at = clock_timestamp(),
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
        attempt_count = event.attempt_count + 1,
        last_error_code = null
    from candidates where event.sequence = candidates.sequence
    returning event.*
  )
  select claimed.org_id, claimed.sequence, claimed.event_id,
         claimed.attempt_count, claimed.claim_token
  from claimed order by claimed.sequence;
end;
$$;


ALTER FUNCTION "private"."claim_domain_events"("p_worker_id" "text", "p_lease_seconds" integer, "p_batch_size" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."claim_processing_job"("p_worker_id" "text", "p_claim_token" "uuid", "p_lease_seconds" integer, "p_max_attempts" integer) RETURNS TABLE("org_id" "uuid", "project_id" "uuid", "job_id" "uuid", "file_version_id" "uuid", "input_manifest" "jsonb", "attempt" integer, "lease_token" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'processing_worker' then
    raise insufficient_privilege using message = 'Processing worker required';
  end if;
  if nullif(p_worker_id, '') is null or p_claim_token is null
    or p_lease_seconds not between 5 and 3600 or p_max_attempts < 1 then
    raise invalid_parameter_value using message = 'Invalid processing claim';
  end if;
  return query
  with candidate as (
    select queued.id
    from public.processing_jobs as queued
    join public.organizations as organization on organization.id = queued.org_id
    where organization.lifecycle_state = 'active'
      and queued.attempt_count < p_max_attempts
      and queued.available_at <= clock_timestamp()
      and (
        (queued.status = 'queued' and queued.claim_owner is null)
        or (queued.status = 'processing' and queued.lease_expires_at <= clock_timestamp())
      )
    order by queued.available_at, queued.created_at, queued.id
    for update of queued skip locked
    limit 1
  ), claimed as (
    update public.processing_jobs as queued
    set status = 'processing',
        claim_owner = p_worker_id,
        claim_token = p_claim_token,
        claimed_at = clock_timestamp(),
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
        heartbeat_at = clock_timestamp(),
        attempt_count = queued.attempt_count + 1,
        started_at = coalesce(queued.started_at, clock_timestamp()),
        completed_at = null,
        error_code = null,
        error_message = null,
        terminal_reason = null
    from candidate
    where queued.id = candidate.id
    returning queued.*
  )
  select claimed.org_id, claimed.project_id, claimed.id,
         claimed.file_version_id, claimed.input_manifest,
         claimed.attempt_count, claimed.claim_token
  from claimed;
end;
$$;


ALTER FUNCTION "private"."claim_processing_job"("p_worker_id" "text", "p_claim_token" "uuid", "p_lease_seconds" integer, "p_max_attempts" integer) OWNER TO "postgres";


COMMENT ON FUNCTION "private"."claim_processing_job"("p_worker_id" "text", "p_claim_token" "uuid", "p_lease_seconds" integer, "p_max_attempts" integer) IS 'Narrow processing queue arbitration kernel; contains no user authorization policy.';



CREATE OR REPLACE FUNCTION "private"."claim_report_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_lease_seconds" integer) RETURNS TABLE("org_id" "uuid", "project_id" "uuid", "job_id" "uuid", "report_type" "public"."report_type", "include_ai" boolean, "input_manifest" "jsonb", "attempt" integer, "lease_token" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'report_worker' then
    raise insufficient_privilege using message = 'Report worker required';
  end if;
  if nullif(p_worker_id, '') is null or p_lease_token is null
    or p_lease_seconds not between 5 and 3600 then
    raise invalid_parameter_value using message = 'Invalid report claim';
  end if;
  return query
  with candidate as (
    select run.id
    from public.report_runs as run
    join public.organizations as organization on organization.id = run.org_id
    where organization.lifecycle_state = 'active'
      and run.status not in ('succeeded', 'failed')
      and run.available_at <= clock_timestamp()
      and (run.lease_expires_at is null or run.lease_expires_at <= clock_timestamp())
    order by run.available_at, run.created_at, run.id
    for update of run skip locked
    limit 1
  ), claimed as (
    update public.report_runs as run
    set status = 'building_payload',
        started_at = coalesce(run.started_at, clock_timestamp()),
        completed_at = null, error_code = null, error_message = null,
        attempt_count = run.attempt_count + 1,
        lease_owner = p_worker_id, lease_token = p_lease_token,
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
        heartbeat_at = clock_timestamp(), revision = run.revision + 1
    from candidate where run.id = candidate.id
    returning run.*
  )
  select claimed.org_id, claimed.project_id, claimed.id,
         claimed.report_type, claimed.include_ai, claimed.input_manifest,
         claimed.attempt_count, claimed.lease_token
  from claimed;
end;
$$;


ALTER FUNCTION "private"."claim_report_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_lease_seconds" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."complete_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'event_dispatcher' then
    raise insufficient_privilege using message = 'Event dispatcher required';
  end if;
  if p_sequence is null or nullif(p_worker_id, '') is null
    or p_claim_token is null or p_attempt < 1
  then
    raise invalid_parameter_value using message = 'Invalid event completion';
  end if;

  update public.domain_event_outbox
  set dispatched_at = clock_timestamp(),
      claim_owner = null,
      claim_token = null,
      claimed_at = null,
      lease_expires_at = null,
      last_error_code = null
  where sequence = p_sequence
    and claim_owner = p_worker_id
    and claim_token = p_claim_token
    and attempt_count = p_attempt
    and lease_expires_at > clock_timestamp();
  return found;
end;
$$;


ALTER FUNCTION "private"."complete_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."complete_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'processing_worker'
    or p_job_id is null
    or nullif(p_worker_id, '') is null
    or p_claim_token is null
    or current_setting('app.worker_operation', true) <> 'complete'
    or current_setting('app.worker_id', true) <> p_worker_id
    or nullif(current_setting('app.worker_lease_token', true), '')::uuid
      is distinct from p_claim_token
  then
    raise insufficient_privilege using message = 'Current processing lease required';
  end if;

  update public.processing_jobs as job
  set status = 'ready',
      completed_at = clock_timestamp(),
      error_code = null,
      error_message = null,
      terminal_reason = 'completed',
      claim_owner = null,
      claim_token = null,
      claimed_at = null,
      lease_expires_at = null,
      heartbeat_at = null,
      reconciled_at = clock_timestamp()
  where job.id = p_job_id
    and job.status = 'processing'
    and private.worker_live_lease(
      'processing_worker', job.org_id, job.id::text,
      job.claim_owner, job.claim_token, job.lease_expires_at
    );
  return found;
end;
$$;


ALTER FUNCTION "private"."complete_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."create_default_organization_plan_fact"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  insert into public.organization_plan_facts (org_id)
  values (new.id)
  on conflict (org_id) do nothing;
  return new;
end;
$$;


ALTER FUNCTION "private"."create_default_organization_plan_fact"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."current_tenant_access_kind"() RETURNS "text"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT nullif(current_setting('app.current_access_kind', true), '')
$$;


ALTER FUNCTION "private"."current_tenant_access_kind"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."current_tenant_org_id"() RETURNS "uuid"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_value text := nullif(current_setting('app.current_org_id', true), '');
BEGIN
  IF v_value IS NULL OR v_value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN v_value::uuid;
END;
$_$;


ALTER FUNCTION "private"."current_tenant_org_id"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."current_tenant_user_id"() RETURNS "uuid"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_value text := nullif(current_setting('app.current_user_id', true), '');
BEGIN
  IF v_value IS NULL OR v_value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN v_value::uuid;
END;
$_$;


ALTER FUNCTION "private"."current_tenant_user_id"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."delete_projects"("p_operation_id" "uuid", "p_idempotency_key" "text", "p_request_hash" "text", "p_project_ids" "uuid"[]) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_operation public.deletion_operations;
  v_org_id uuid;
  v_org_count bigint;
  v_project_count bigint;
  v_project_ids uuid[];
  v_deleted_ids uuid[];
  v_drawing_count integer;
  v_processing_count integer;
  v_attachment_count integer;
  v_assembly_count integer;
  v_pending_count integer;
  v_result jsonb;
begin
  if p_operation_id is null
    or p_idempotency_key is null
    or char_length(p_idempotency_key) not between 1 and 128
    or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_project_ids is null
    or cardinality(p_project_ids) not between 1 and 100
  then
    raise invalid_parameter_value using message = 'Project deletion command is invalid';
  end if;

  select array_agg(candidate.project_id order by candidate.project_id)
  into v_project_ids
  from (
    select distinct requested.project_id
    from unnest(p_project_ids) as requested(project_id)
    where requested.project_id is not null
  ) as candidate;

  if v_project_ids is null or cardinality(v_project_ids) = 0 then
    raise invalid_parameter_value using message = 'Project deletion command is invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'runtime-project-delete:' || v_actor_id::text || ':' || p_operation_id::text,
    0
  ));

  select operation.*
  into v_operation
  from public.deletion_operations as operation
  where operation.actor_user_id = v_actor_id
    and operation.operation_id = p_operation_id;

  if v_operation.operation_id is not null then
    if v_operation.request_hash <> p_request_hash
      or v_operation.idempotency_key <> p_idempotency_key
      or v_operation.target_kind <> 'projects'
    then
      raise invalid_parameter_value using
        message = 'Idempotency conflict: deletion operation changed';
    end if;
    return v_operation.result;
  end if;

  select (array_agg(distinct project.org_id))[1],
         count(distinct project.org_id),
         count(distinct project.id)
    into v_org_id, v_org_count, v_project_count
  from public.projects as project
  where project.id = any(v_project_ids);
  if v_project_count <> cardinality(v_project_ids) or v_org_count <> 1 then
    raise invalid_parameter_value using
      message = 'Projects must exist in one organization';
  end if;

  -- Preserve the append-only decision/sign-off ledger. Decisionless sessions
  -- continue through the existing session -> node project-deletion lock order.
  perform set_config(
    'request.project_delete_audit_detach',
    p_operation_id::text,
    true
  );
  update public.review_sessions as session
  set project_id = null
  where session.project_id = any(v_project_ids)
    and exists (
      select 1
      from public.review_decisions as decision
      where decision.review_session_id = session.id
    );

  -- Assembly generation objects are storage-only beneath this stable prefix,
  -- so persist their identity before the file-version cascade removes it.
  insert into public.project_assembly_deletions (
    org_id,
    actor_user_id,
    operation_id,
    project_id,
    file_version_id,
    storage_prefix
  )
  select
    v_org_id,
    v_actor_id,
    p_operation_id,
    file.project_id,
    version.id,
    v_org_id::text || '/assemblies/' || version.id::text
  from public.file_versions as version
  join public.files as file on file.id = version.file_id
  where file.project_id = any(v_project_ids)
    and exists (
      select 1
      from public.assembly_extractions as extraction
      where extraction.file_version_id = version.id
    )
  on conflict (bucket_id, storage_prefix) do nothing;

  perform set_config('request.operation_id', p_operation_id::text, true);
  v_deleted_ids := private.delete_projects_atomic(v_project_ids, p_operation_id);

  select
    count(*) filter (where deletion.bucket_id = 'drawings'),
    count(*) filter (where deletion.bucket_id = 'processing-artifacts')
  into v_drawing_count, v_processing_count
  from public.project_drawing_deletions as deletion
  where deletion.requested_by = v_actor_id
    and deletion.project_id = any(v_deleted_ids)
    and deletion.completed_at is null;

  select count(*)
  into v_attachment_count
  from public.thread_attachment_deletions as deletion
  where deletion.requested_by = v_actor_id
    and deletion.project_id = any(v_deleted_ids)
    and deletion.completed_at is null;

  select count(*)
  into v_assembly_count
  from public.project_assembly_deletions as deletion
  where deletion.actor_user_id = v_actor_id
    and deletion.operation_id = p_operation_id
    and deletion.completed_at is null;

  v_pending_count := coalesce(v_drawing_count, 0)
    + coalesce(v_processing_count, 0)
    + coalesce(v_attachment_count, 0)
    + coalesce(v_assembly_count, 0);

  v_result := jsonb_build_object(
    'operation_id', p_operation_id,
    'target_kind', 'projects',
    'state', case when v_pending_count = 0 then 'completed'
      else 'object_cleanup_pending' end,
    'project_ids', to_jsonb(v_deleted_ids),
    'file_id', null,
    'participant_counts', jsonb_build_object(
      'version_drawings_and_documents', coalesce(v_drawing_count, 0),
      'processing', coalesce(v_processing_count, 0),
      'attachments', coalesce(v_attachment_count, 0),
      'drafts', 0,
      'assembly', coalesce(v_assembly_count, 0)
    ),
    'updated_at', clock_timestamp()
  );

  insert into public.deletion_operations (
    org_id,
    operation_id,
    actor_user_id,
    idempotency_key,
    request_hash,
    target_kind,
    project_ids,
    file_id,
    state,
    result
  ) values (
    v_org_id,
    p_operation_id,
    v_actor_id,
    p_idempotency_key,
    p_request_hash,
    'projects',
    v_deleted_ids,
    null,
    v_result ->> 'state',
    v_result
  );

  return v_result;
end;
$_$;


ALTER FUNCTION "private"."delete_projects"("p_operation_id" "uuid", "p_idempotency_key" "text", "p_request_hash" "text", "p_project_ids" "uuid"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."delete_projects_atomic"("p_project_ids" "uuid"[], "p_operation_id" "uuid") RETURNS "uuid"[]
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := (select auth.uid());
  v_org_id uuid;
  v_org_count bigint;
  v_project_count bigint;
  v_project_ids uuid[];
  v_project_id uuid;
  v_deletion_items jsonb;
  v_deleted_count integer;
  v_payload_hash text;
  v_operation_receipt public.project_delete_operation_receipts;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;
  if p_operation_id is null then
    raise exception 'Operation ID is required';
  end if;
  if p_project_ids is null or cardinality(p_project_ids) = 0 then
    raise exception 'At least one project is required';
  end if;
  if cardinality(p_project_ids) > 100 then
    raise exception 'At most 100 projects can be deleted at once';
  end if;

  select array_agg(selected.project_id order by selected.project_id)
  into v_project_ids
  from (
    select distinct requested.project_id
    from unnest(p_project_ids) as requested(project_id)
    where requested.project_id is not null
  ) as selected;

  if v_project_ids is null or cardinality(v_project_ids) = 0 then
    raise exception 'At least one project is required';
  end if;

  v_payload_hash := private.payload_sha256(jsonb_build_object(
    'project_ids', v_project_ids
  ));

  perform pg_advisory_xact_lock(hashtextextended(
    'project-delete-operation:'
      || v_actor_id::text
      || ':'
      || p_operation_id::text,
    0
  ));

  select receipt.*
  into v_operation_receipt
  from public.project_delete_operation_receipts as receipt
  where receipt.requested_by = v_actor_id
    and receipt.operation_id = p_operation_id;

  if v_operation_receipt.operation_id is not null then
    if v_operation_receipt.payload_hash <> v_payload_hash then
      raise exception using
        errcode = '22023',
        message = 'Project deletion operation ID was already used with another payload';
    end if;
    return v_operation_receipt.project_ids;
  end if;

  select (array_agg(distinct project.org_id))[1],
         count(distinct project.org_id),
         count(distinct project.id)
    into v_org_id, v_org_count, v_project_count
  from public.projects as project
  where project.id = any(v_project_ids);
  if v_project_count <> cardinality(v_project_ids) or v_org_count <> 1 then
    raise exception 'Projects must exist in one organization';
  end if;

  -- Lock in UUID order so overlapping bulk deletions cannot deadlock.
  foreach v_project_id in array v_project_ids loop
    perform pg_advisory_xact_lock(
      hashtextextended('project-delete:' || v_project_id::text, 0)
    );
  end loop;

  -- Authorize the complete batch before deleting any project.
  foreach v_project_id in array v_project_ids loop
    if not exists (
      select 1
      from public.project_deletion_receipts as receipt
      where receipt.requested_by = v_actor_id
        and receipt.project_id = v_project_id
    ) then
      if not exists (
        select 1
        from public.projects as project
        where project.id = v_project_id
      ) then
        raise exception 'Project not found';
      end if;
      if not private.tenant_context_allows(v_org_id) then
        raise exception 'You do not have permission to delete every selected project';
      end if;
    end if;
  end loop;

  foreach v_project_id in array v_project_ids loop
    if not exists (
      select 1
      from public.project_deletion_receipts as receipt
      where receipt.requested_by = v_actor_id
        and receipt.project_id = v_project_id
    ) then
      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'drawings',
        version.storage_path,
        v_actor_id
      from public.file_versions as version
      join public.files as file on file.id = version.file_id
      where file.project_id = v_project_id
        and length(btrim(version.storage_path)) > 0
        and split_part(version.storage_path, '/', 1) = v_org_id::text
        and split_part(version.storage_path, '/', 2) = v_project_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'drawings',
        document.storage_path,
        v_actor_id
      from public.documents as document
      where document.project_id = v_project_id
        and document.storage_path is not null
        and length(btrim(document.storage_path)) > 0
        and split_part(document.storage_path, '/', 1) = v_org_id::text
        and split_part(document.storage_path, '/', 2) = v_project_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'processing-artifacts',
        artifact.storage_path,
        v_actor_id
      from public.processing_artifacts as artifact
      join public.file_versions as version
        on version.id = artifact.file_version_id
      join public.files as file on file.id = version.file_id
      where file.project_id = v_project_id
        and length(btrim(artifact.storage_path)) > 0
        and split_part(artifact.storage_path, '/', 1) = v_org_id::text
        and split_part(artifact.storage_path, '/', 2)
          = artifact.file_version_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'deletion_id', deletion.id,
            'bucket_id', deletion.bucket_id,
            'storage_path', deletion.storage_path
          )
          order by deletion.created_at, deletion.id
        ),
        '[]'::jsonb
      )
      into v_deletion_items
      from public.project_drawing_deletions as deletion
      where deletion.project_id = v_project_id
        and deletion.requested_by = v_actor_id
        and deletion.completed_at is null;

      insert into public.project_deletion_receipts (
        org_id,
        requested_by,
        project_id,
        drawing_deletion_items
      )
      values (
        v_org_id,
        v_actor_id,
        v_project_id,
        v_deletion_items
      );

      -- Delete review sessions before the project cascade can reach their
      -- version nodes. Every path that mutates an existing session row locks
      -- session -> node (finalize explicitly, the release-node trigger by
      -- construction); letting the cascade hard-delete nodes first would take
      -- node -> session locks through the FK's ON DELETE action and could
      -- deadlock against a concurrent finalization. Deleting the sessions
      -- up front keeps this path on the same session -> node order, and the
      -- release-node trigger no-ops for nodes this transaction removes later.
      delete from public.review_sessions
      where project_id = v_project_id;

      delete from public.fai_reports
      where project_id = v_project_id;

      delete from public.projects
      where id = v_project_id;
      get diagnostics v_deleted_count = row_count;
      if v_deleted_count <> 1 then
        raise exception 'Project deletion did not affect exactly one row';
      end if;
    end if;
  end loop;

  insert into public.project_delete_operation_receipts (
    org_id,
    requested_by,
    operation_id,
    payload_hash,
    project_ids
  )
  values (
    v_org_id,
    v_actor_id,
    p_operation_id,
    v_payload_hash,
    v_project_ids
  );

  return v_project_ids;
end;
$$;


ALTER FUNCTION "private"."delete_projects_atomic"("p_project_ids" "uuid"[], "p_operation_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_annotation_identity_immutable"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if current_user = 'authenticated'
    and tg_op = 'UPDATE'
    and (
      new.id is distinct from old.id
      or new.thread_id is distinct from old.thread_id
      or new.file_version_id is distinct from old.file_version_id
      or new.created_by is distinct from old.created_by
      or new.shape is distinct from old.shape
      or new.created_at is distinct from old.created_at
    )
  then
    raise exception 'Annotation identity is immutable';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."enforce_annotation_identity_immutable"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_current_tenant_write"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_org_id uuid := private.current_tenant_org_id();
  v_access_kind text := private.current_tenant_access_kind();
begin
  if v_access_kind in ('member', 'external_collaborator')
    and (v_org_id is null or new.org_id is distinct from v_org_id)
  then
    raise insufficient_privilege using
      message = 'Tenant write context does not match the row organization';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."enforce_current_tenant_write"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_external_collaborator_scope_lineage"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    AS $$
begin
  if new.file_id is not null and not exists (
    select 1
    from public.files as file_row
    where file_row.org_id = new.org_id
      and file_row.project_id = new.project_id
      and file_row.id = new.file_id
  ) then
    raise check_violation using
      message = 'External Collaborator file scope must belong to its project',
      constraint = tg_table_name || '_file_project_lineage';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."enforce_external_collaborator_scope_lineage"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_tenant_identity"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'private'
    AS $$
declare
  v_org_id uuid := nullif(to_jsonb(new) ->> 'org_id', '')::uuid;
  v_old_org_id uuid;
begin
  if v_org_id is null
    and tg_table_schema = 'public'
    and tg_table_name = 'organizations'
  then
    v_org_id := nullif(to_jsonb(new) ->> 'id', '')::uuid;
    new := jsonb_populate_record(new, jsonb_build_object('org_id', v_org_id));
  end if;

  if v_org_id is null then
    raise not_null_violation using
      message = format('%I.org_id is required', tg_table_name),
      column = 'org_id';
  end if;

  if tg_op = 'UPDATE' then
    v_old_org_id := nullif(to_jsonb(old) ->> 'org_id', '')::uuid;
    if v_old_org_id is distinct from v_org_id then
      raise check_violation using
        message = format('%I.%I organization cannot be changed', tg_table_schema, tg_table_name),
        constraint = tg_table_name || '_org_id_immutable';
    end if;
  end if;

  return new;
end;
$$;


ALTER FUNCTION "private"."enforce_tenant_identity"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_thread_message_write_contract"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      if new.message_type <> 'comment'
        or new.author_id is distinct from (select auth.uid())
      then
        raise exception 'Direct thread message writes are limited to the current user comments';
      end if;
    elsif tg_op = 'UPDATE' then
      if old.message_type <> 'comment'
        or new.message_type <> 'comment'
        or new.id is distinct from old.id
        or new.thread_id is distinct from old.thread_id
        or new.author_id is distinct from old.author_id
        or new.created_at is distinct from old.created_at
      then
        raise exception 'Decision/system messages and thread message identity are immutable';
      end if;
    elsif old.message_type <> 'comment' then
      raise exception 'Decision/system messages are immutable';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."enforce_thread_message_write_contract"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_thread_operation_immutable"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if new.client_operation_id is distinct from old.client_operation_id then
    raise exception 'Thread client operation ID is immutable';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."enforce_thread_operation_immutable"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."fail_exhausted_processing_jobs"("p_max_attempts" integer, "p_batch_size" integer) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_count integer;
begin
  if session_user <> 'processing_worker' then
    raise insufficient_privilege using message = 'Processing worker required';
  end if;
  with exhausted as (
    select job.id
    from public.processing_jobs as job
    join public.organizations as organization on organization.id = job.org_id
    where organization.lifecycle_state = 'active'
      and job.status in ('queued', 'processing')
      and job.attempt_count >= p_max_attempts
      and (job.claim_owner is null or job.lease_expires_at <= clock_timestamp())
    order by job.available_at, job.created_at, job.id
    for update of job skip locked
    limit greatest(1, least(p_batch_size, 1000))
  )
  update public.processing_jobs as job
  set status = 'failed', completed_at = clock_timestamp(),
      error_code = 'processing_failed',
      error_message = 'Processing could not complete within the retry budget.',
      terminal_reason = 'max_attempts_exhausted',
      claim_owner = null, claim_token = null, claimed_at = null,
      lease_expires_at = null, heartbeat_at = null
  from exhausted where job.id = exhausted.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


ALTER FUNCTION "private"."fail_exhausted_processing_jobs"("p_max_attempts" integer, "p_batch_size" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."fail_or_retry_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid", "p_terminal" boolean, "p_backoff_seconds" integer, "p_error_code" "text", "p_error_message" "text", "p_terminal_reason" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'processing_worker'
    or p_job_id is null
    or nullif(p_worker_id, '') is null
    or p_claim_token is null
    or p_terminal is null
    or p_backoff_seconds is null
    or p_backoff_seconds not between 0 and 3600
    or nullif(p_error_code, '') is null
    or char_length(p_error_code) > 120
    or nullif(p_error_message, '') is null
    or char_length(p_error_message) > 2000
    or nullif(p_terminal_reason, '') is null
    or char_length(p_terminal_reason) > 120
    or current_setting('app.worker_operation', true) is distinct from
      (case when p_terminal then 'fail' else 'retry' end)
    or current_setting('app.worker_id', true) <> p_worker_id
    or nullif(current_setting('app.worker_lease_token', true), '')::uuid
      is distinct from p_claim_token
  then
    raise insufficient_privilege using message = 'Current processing lease required';
  end if;

  update public.processing_jobs as job
  set status = case when p_terminal then 'failed'::public.processing_job_status
                    else 'queued'::public.processing_job_status end,
      available_at = case when p_terminal then job.available_at
                          else clock_timestamp() + make_interval(secs => p_backoff_seconds) end,
      completed_at = case when p_terminal then clock_timestamp() else null end,
      error_code = p_error_code,
      error_message = p_error_message,
      terminal_reason = case when p_terminal then p_terminal_reason else null end,
      claim_owner = null,
      claim_token = null,
      claimed_at = null,
      lease_expires_at = null,
      heartbeat_at = null
  where job.id = p_job_id
    and job.status = 'processing'
    and private.worker_live_lease(
      'processing_worker', job.org_id, job.id::text,
      job.claim_owner, job.claim_token, job.lease_expires_at
    );
  return found;
end;
$$;


ALTER FUNCTION "private"."fail_or_retry_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid", "p_terminal" boolean, "p_backoff_seconds" integer, "p_error_code" "text", "p_error_message" "text", "p_terminal_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."file_versions_guard_unfinalized_upload_cleanup"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'UPDATE' then
    if new.storage_path is not distinct from old.storage_path then
      return new;
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('kyumi:drawings:' || new.storage_path, 0)
  );

  if exists (
    select 1
    from public.project_drawing_deletions as deletion
    where deletion.bucket_id = 'drawings'
      and deletion.storage_path = new.storage_path
      and deletion.is_unfinalized_upload_cleanup
  ) then
    raise exception 'Drawing upload path was retired by cleanup'
      using errcode = '55000';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "private"."file_versions_guard_unfinalized_upload_cleanup"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."finalize_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_table record;
  v_remaining bigint;
begin
  perform private.require_organization_eraser();
  perform 1
  from private.organization_erasure_operations
  where organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token
    and phase = 'ready_to_finalize'
    and backup_clearance_hash is not null
  for update;
  if not found then
    raise check_violation using
      message = 'Erasure is not cleared for irreversible completion';
  end if;
  if exists (
    select 1 from private.organization_erasure_storage_objects(p_organization_id)
  ) then
    raise check_violation using message = 'Organization Storage objects remain';
  end if;

  -- Do not depend on the creation order of the audit table's CASCADE and
  -- SET NULL foreign-key triggers. The fenced eraser is the only session that
  -- may remove these append-only rows, and only for the organization being
  -- irreversibly erased in this transaction.
  perform set_config(
    'app.organization_erasure_org_id', p_organization_id::text, true
  );
  perform set_config(
    'app.organization_erasure_operation_id', p_operation_id::text, true
  );
  delete from public.project_audit_events
  where org_id = p_organization_id;

  delete from public.organizations where id = p_organization_id;
  if not found then
    raise no_data_found using message = 'Organization not found';
  end if;

  for v_table in
    select namespace.nspname as schema_name, class.relname as table_name
    from pg_catalog.pg_class as class
    join pg_catalog.pg_namespace as namespace on namespace.oid = class.relnamespace
    join pg_catalog.pg_attribute as attribute
      on attribute.attrelid = class.oid
     and attribute.attname = 'org_id'
     and not attribute.attisdropped
    where namespace.nspname = 'public' and class.relkind in ('r', 'p')
  loop
    execute format(
      'select count(*) from %I.%I where org_id = $1',
      v_table.schema_name,
      v_table.table_name
    ) into v_remaining using p_organization_id;
    if v_remaining <> 0 then
      raise check_violation using
        message = format('Erasure left rows in %I.%I', v_table.schema_name, v_table.table_name);
    end if;
  end loop;

  return jsonb_build_object(
    'organization_id', p_organization_id,
    'operation_id', p_operation_id,
    'erased', true
  );
end;
$_$;


ALTER FUNCTION "private"."finalize_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."finalize_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") IS 'Irreversibly cascades the organization only after Storage and backup gates pass.';



CREATE OR REPLACE FUNCTION "private"."is_finite_json_number"("p_value" "jsonb", "p_min" numeric, "p_max" numeric) RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
declare
  v_number numeric;
begin
  if jsonb_typeof(p_value) <> 'number' then
    return false;
  end if;
  v_number := (p_value #>> '{}')::numeric;
  return v_number::text not in ('NaN', 'Infinity', '-Infinity')
    and v_number between p_min and p_max;
exception
  when others then
    return false;
end;
$$;


ALTER FUNCTION "private"."is_finite_json_number"("p_value" "jsonb", "p_min" numeric, "p_max" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."is_valid_annotation_label_offset"("p_value" "jsonb") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
  select jsonb_typeof(p_value) = 'object'
    and p_value ?& array['x', 'y']::text[]
    and (p_value - array['x', 'y']::text[]) = '{}'::jsonb
    and private.is_finite_json_number(p_value -> 'x', -10000, 10000)
    and private.is_finite_json_number(p_value -> 'y', -10000, 10000);
$$;


ALTER FUNCTION "private"."is_valid_annotation_label_offset"("p_value" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."is_valid_annotation_payload"("p_shape" "public"."annotation_shape", "p_page_number" integer, "p_x" numeric, "p_y" numeric, "p_geometry" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO 'pg_catalog'
    AS $$
declare
  v_key_count integer;
  v_key text;
  v_value jsonb;
  v_camera jsonb;
begin
  if p_shape is null
    or p_page_number is null
    or p_page_number not between 1 and 10000
    or p_geometry is null
    or jsonb_typeof(p_geometry) <> 'object'
  then
    return false;
  end if;

  -- Bound raw top-level cardinality before serializing or validating values.
  select count(*)::integer
  into v_key_count
  from (
    select 1
    from jsonb_object_keys(p_geometry)
    limit 65
  ) as bounded_keys;
  if v_key_count > 64 then
    return false;
  end if;

  if octet_length(p_geometry::text) > 1048576 then
    return false;
  end if;

  if (p_x is null) <> (p_y is null) then
    return false;
  end if;
  if p_x is not null and (
    p_x::text in ('NaN', 'Infinity', '-Infinity')
    or p_y::text in ('NaN', 'Infinity', '-Infinity')
    or p_x not between 0 and 100
    or p_y not between 0 and 100
  ) then
    return false;
  end if;

  if p_shape in ('pin', 'gdt', 'arrow', 'rect', 'circle', 'text')
    and p_x is null
  then
    return false;
  end if;
  if p_shape = 'pin_3d' and p_x is not null then
    return false;
  end if;

  if p_shape = 'freehand' then
    return private.is_valid_thread_markup_geometry(p_geometry);
  end if;

  if p_shape = 'pin' then
    return (p_geometry - array['labelOffset']::text[]) = '{}'::jsonb
      and (
        not (p_geometry ? 'labelOffset')
        or private.is_valid_annotation_label_offset(p_geometry -> 'labelOffset')
      );
  end if;

  if p_shape = 'pin_3d' then
    if not (p_geometry ?& array['position', 'normal']::text[])
      or (p_geometry - array['position', 'normal', 'cameraState', 'labelOffset']::text[]) <> '{}'::jsonb
      or not private.is_valid_annotation_vector3(p_geometry -> 'position')
      or not private.is_valid_annotation_vector3(p_geometry -> 'normal')
    then
      return false;
    end if;

    if p_geometry ? 'labelOffset'
      and not private.is_valid_annotation_label_offset(p_geometry -> 'labelOffset')
    then
      return false;
    end if;

    if p_geometry ? 'cameraState' then
      v_camera := p_geometry -> 'cameraState';
      if jsonb_typeof(v_camera) <> 'object'
        or not (v_camera ?& array['position', 'target']::text[])
        or (v_camera - array['position', 'target', 'zoom', 'up']::text[]) <> '{}'::jsonb
        or not private.is_valid_annotation_vector3(v_camera -> 'position')
        or not private.is_valid_annotation_vector3(v_camera -> 'target')
        or (
          v_camera ? 'up'
          and not private.is_valid_annotation_vector3(v_camera -> 'up')
        )
        or (
          v_camera ? 'zoom'
          and not private.is_finite_json_number(v_camera -> 'zoom', 0.000001, 1000000)
        )
      then
        return false;
      end if;
    end if;

    return true;
  end if;

  if p_shape = 'gdt' then
    if not (p_geometry ?& array[
      'symbol', 'tolerance', 'hasDiameter', 'modifier',
      'datumA', 'datumB', 'datumC'
    ]::text[])
      or (p_geometry - array[
        'symbol', 'tolerance', 'hasDiameter', 'modifier',
        'datumA', 'datumB', 'datumC', 'labelOffset',
        'frameOffsetX', 'frameOffsetY'
      ]::text[]) <> '{}'::jsonb
      or jsonb_typeof(p_geometry -> 'symbol') <> 'string'
      or (p_geometry ->> 'symbol') not in (
        'flatness', 'straightness', 'circularity', 'cylindricity',
        'parallelism', 'perpendicularity', 'angularity', 'position',
        'concentricity', 'symmetry', 'circularRunout', 'totalRunout',
        'profileLine', 'profileSurface'
      )
      or jsonb_typeof(p_geometry -> 'tolerance') <> 'string'
      or char_length(p_geometry ->> 'tolerance') not between 1 and 100
      or jsonb_typeof(p_geometry -> 'hasDiameter') <> 'boolean'
    then
      return false;
    end if;

    if (p_geometry -> 'modifier') <> 'null'::jsonb
      and (
        jsonb_typeof(p_geometry -> 'modifier') <> 'string'
        or (p_geometry ->> 'modifier') not in ('M', 'L', 'S')
      )
    then
      return false;
    end if;

    foreach v_key in array array['datumA', 'datumB', 'datumC'] loop
      v_value := p_geometry -> v_key;
      if v_value <> 'null'::jsonb and (
        jsonb_typeof(v_value) <> 'string'
        or char_length(v_value #>> '{}') > 16
      ) then
        return false;
      end if;
    end loop;

    if p_geometry ? 'labelOffset'
      and not private.is_valid_annotation_label_offset(p_geometry -> 'labelOffset')
    then
      return false;
    end if;
    if p_geometry ? 'frameOffsetX'
      and not private.is_finite_json_number(p_geometry -> 'frameOffsetX', -10000, 10000)
    then
      return false;
    end if;
    if p_geometry ? 'frameOffsetY'
      and not private.is_finite_json_number(p_geometry -> 'frameOffsetY', -10000, 10000)
    then
      return false;
    end if;
    return true;
  end if;

  -- Legacy inactive shapes remain a bounded flat scalar object. This prevents
  -- arbitrary nested payloads while retaining their existing scalar metadata.
  if v_key_count > 16 then
    return false;
  end if;
  for v_key, v_value in select key, value from jsonb_each(p_geometry) loop
    if jsonb_typeof(v_value) in ('array', 'object') then
      return false;
    end if;
    if jsonb_typeof(v_value) = 'string'
      and char_length(v_value #>> '{}') > 20000
    then
      return false;
    end if;
    if jsonb_typeof(v_value) = 'number'
      and not private.is_finite_json_number(
        v_value,
        -1000000000,
        1000000000
      )
    then
      return false;
    end if;
  end loop;
  return true;
exception
  when others then
    return false;
end;
$$;


ALTER FUNCTION "private"."is_valid_annotation_payload"("p_shape" "public"."annotation_shape", "p_page_number" integer, "p_x" numeric, "p_y" numeric, "p_geometry" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."is_valid_annotation_vector3"("p_value" "jsonb") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
  select jsonb_typeof(p_value) = 'object'
    and p_value ?& array['x', 'y', 'z']::text[]
    and (p_value - array['x', 'y', 'z']::text[]) = '{}'::jsonb
    and private.is_finite_json_number(p_value -> 'x', -1000000000, 1000000000)
    and private.is_finite_json_number(p_value -> 'y', -1000000000, 1000000000)
    and private.is_finite_json_number(p_value -> 'z', -1000000000, 1000000000);
$$;


ALTER FUNCTION "private"."is_valid_annotation_vector3"("p_value" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."is_valid_dfm_tag"("p_tag" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
  select p_tag = any (array[
    'injection-molding', 'cnc-machining', 'sheet-metal', '3d-printing',
    'casting', 'stamping', 'assembly', 'wall-thickness', 'draft-angle',
    'radius', 'fillet', 'undercut', 'tolerance', 'surface-finish',
    'threads', 'hole', 'rib', 'boss', 'parting-line', 'gate-location',
    'sink-mark', 'knit-line', 'warp', 'flash', 'weld-line',
    'stress-concentration', 'cosmetic-defect', 'tooling', 'cost',
    'cycle-time', 'material', 'function', 'cosmetic', 'assembly-fit',
    'critical-to-quality', 'needs-supplier-input',
    'needs-designer-revision', 'clarification', 'deferred'
  ]::text[]);
$$;


ALTER FUNCTION "private"."is_valid_dfm_tag"("p_tag" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."is_valid_thread_attachment_type"("p_file_name" "text", "p_mime_type" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $_$
  with candidate as (
    select
      lower(substring(p_file_name from '\.([^.]+)$')) as extension,
      lower(p_mime_type) as mime_type
  )
  select case extension
    when 'pdf' then mime_type = 'application/pdf'
    when 'png' then mime_type = 'image/png'
    when 'jpg' then mime_type = 'image/jpeg'
    when 'jpeg' then mime_type = 'image/jpeg'
    when 'webp' then mime_type = 'image/webp'
    when 'txt' then mime_type = 'text/plain'
    when 'csv' then mime_type = 'text/csv'
    when 'doc' then mime_type = 'application/msword'
    when 'docx' then mime_type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    when 'xls' then mime_type = 'application/vnd.ms-excel'
    when 'xlsx' then mime_type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    when 'ppt' then mime_type = 'application/vnd.ms-powerpoint'
    when 'pptx' then mime_type = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    when 'zip' then mime_type = 'application/zip'
    when 'step' then mime_type in ('model/step', 'application/octet-stream')
    when 'stp' then mime_type in ('model/step', 'application/octet-stream')
    when 'iges' then mime_type in ('model/iges', 'application/octet-stream')
    when 'igs' then mime_type in ('model/iges', 'application/octet-stream')
    when 'dwg' then mime_type in ('image/vnd.dwg', 'application/octet-stream')
    when 'dxf' then mime_type in ('image/vnd.dxf', 'application/octet-stream')
    else false
  end
  from candidate;
$_$;


ALTER FUNCTION "private"."is_valid_thread_attachment_type"("p_file_name" "text", "p_mime_type" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."is_valid_thread_markup_geometry"("p_geometry" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
declare
  v_strokes jsonb;
  v_stroke jsonb;
  v_points jsonb;
  v_point jsonb;
  v_width numeric;
  v_x numeric;
  v_y numeric;
  v_total_points integer := 0;
begin
  if jsonb_typeof(p_geometry) <> 'object'
    or not (p_geometry ? 'strokes')
  then
    return false;
  end if;

  if p_geometry ? 'hasCaption'
    and jsonb_typeof(p_geometry -> 'hasCaption') <> 'boolean'
  then
    return false;
  end if;

  v_strokes := p_geometry -> 'strokes';
  if jsonb_typeof(v_strokes) <> 'array'
    or jsonb_array_length(v_strokes) > 100
  then
    return false;
  end if;

  -- Reject excessive nested cardinality before serializing or walking every
  -- coordinate. This keeps adversarial validation work predictably bounded.
  for v_stroke in select value from jsonb_array_elements(v_strokes)
  loop
    if jsonb_typeof(v_stroke) <> 'object'
      or not (v_stroke ? 'points')
    then
      return false;
    end if;
    v_points := v_stroke -> 'points';
    if jsonb_typeof(v_points) <> 'array'
      or jsonb_array_length(v_points) = 0
      or jsonb_array_length(v_points) > 2000
    then
      return false;
    end if;
    v_total_points := v_total_points + jsonb_array_length(v_points);
    if v_total_points > 10000 then
      return false;
    end if;
  end loop;

  if octet_length(p_geometry::text) > 1048576
    or (p_geometry - array['strokes', 'hasCaption']::text[]) <> '{}'::jsonb
  then
    return false;
  end if;

  v_total_points := 0;

  for v_stroke in select value from jsonb_array_elements(v_strokes)
  loop
    if jsonb_typeof(v_stroke) <> 'object'
      or not (v_stroke ?& array['color', 'width', 'points']::text[])
      or (v_stroke - array['color', 'width', 'points']::text[]) <> '{}'::jsonb
      or jsonb_typeof(v_stroke -> 'color') <> 'string'
      or (v_stroke ->> 'color') not in ('black', 'red')
      or jsonb_typeof(v_stroke -> 'width') <> 'number'
    then
      return false;
    end if;

    v_width := (v_stroke ->> 'width')::numeric;
    if v_width::text = 'NaN'
      or v_width < 1
      or v_width > 6
      or mod(v_width * 2, 1) <> 0
    then
      return false;
    end if;

    v_points := v_stroke -> 'points';
    if jsonb_typeof(v_points) <> 'array'
      or jsonb_array_length(v_points) = 0
      or jsonb_array_length(v_points) > 2000
    then
      return false;
    end if;

    v_total_points := v_total_points + jsonb_array_length(v_points);
    if v_total_points > 10000 then
      return false;
    end if;

    for v_point in select value from jsonb_array_elements(v_points)
    loop
      if jsonb_typeof(v_point) <> 'array'
        or jsonb_array_length(v_point) <> 2
        or jsonb_typeof(v_point -> 0) <> 'number'
        or jsonb_typeof(v_point -> 1) <> 'number'
      then
        return false;
      end if;

      v_x := (v_point ->> 0)::numeric;
      v_y := (v_point ->> 1)::numeric;
      if v_x::text = 'NaN' or v_y::text = 'NaN'
        or v_x < 0 or v_x > 100
        or v_y < 0 or v_y > 100
      then
        return false;
      end if;
    end loop;
  end loop;

  return true;
exception
  when others then
    return false;
end;
$$;


ALTER FUNCTION "private"."is_valid_thread_markup_geometry"("p_geometry" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."list_project_deletion_cleanup"("p_limit" integer DEFAULT 100) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with actor as (
    select private.require_backend_runtime_principal() as actor_id
  ), pending as (
    select
      deletion.id,
      'project-object'::text as cleanup_kind,
      deletion.bucket_id,
      deletion.storage_path,
      false as is_prefix,
      deletion.created_at
    from public.project_drawing_deletions as deletion, actor
    where deletion.requested_by = actor.actor_id
      and deletion.completed_at is null
    union all
    select
      deletion.id,
      'thread-attachment'::text,
      'thread-attachments'::text,
      deletion.storage_path,
      false,
      deletion.created_at
    from public.thread_attachment_deletions as deletion, actor
    where deletion.requested_by = actor.actor_id
      and deletion.completed_at is null
    union all
    select
      deletion.id,
      'assembly-prefix'::text,
      deletion.bucket_id,
      deletion.storage_prefix,
      true,
      deletion.created_at
    from public.project_assembly_deletions as deletion, actor
    where deletion.actor_user_id = actor.actor_id
      and deletion.completed_at is null
  )
  select coalesce(jsonb_agg(to_jsonb(selected) order by selected.created_at, selected.id), '[]'::jsonb)
  from (
    select pending.*
    from pending
    order by pending.created_at, pending.id
    limit greatest(1, least(coalesce(p_limit, 100), 500))
  ) as selected
$$;


ALTER FUNCTION "private"."list_project_deletion_cleanup"("p_limit" integer) OWNER TO "app_request_executor";


CREATE OR REPLACE FUNCTION "private"."lock_revision_set_lifecycle_scope"("p_revision_set_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if p_revision_set_id is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('review-package:' || p_revision_set_id::text, 0)
    );
  end if;
end;
$$;


ALTER FUNCTION "private"."lock_revision_set_lifecycle_scope"("p_revision_set_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."organization_erasure_inventory"("p_organization_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_table record;
  v_count bigint;
  v_counts jsonb := '{}'::jsonb;
  v_objects jsonb;
  v_operation jsonb;
begin
  perform private.require_organization_eraser();

  for v_table in
    select namespace.nspname as schema_name, class.relname as table_name
    from pg_catalog.pg_class as class
    join pg_catalog.pg_namespace as namespace on namespace.oid = class.relnamespace
    join pg_catalog.pg_attribute as attribute
      on attribute.attrelid = class.oid
     and attribute.attname = 'org_id'
     and not attribute.attisdropped
    where namespace.nspname = 'public' and class.relkind in ('r', 'p')
    order by class.relname
  loop
    execute format(
      'select count(*) from %I.%I where org_id = $1',
      v_table.schema_name,
      v_table.table_name
    ) into v_count using p_organization_id;
    v_counts := v_counts || pg_catalog.jsonb_build_object(
      v_table.schema_name || '.' || v_table.table_name,
      v_count
    );
  end loop;

  select coalesce(
    jsonb_agg(jsonb_build_object('bucket', scoped.bucket_id, 'path', scoped.object_path)
      order by scoped.bucket_id, scoped.object_path),
    '[]'::jsonb
  ) into v_objects
  from private.organization_erasure_storage_objects(p_organization_id) as scoped;

  select to_jsonb(operation) - 'fence_token' - 'backup_clearance_hash'
  into v_operation
  from private.organization_erasure_operations as operation
  where operation.organization_id = p_organization_id;

  return jsonb_build_object(
    'organization_id', p_organization_id,
    'organization_exists', exists (
      select 1
      from public.organizations as organization
      where organization.id = p_organization_id
    ),
    'database_counts', v_counts,
    'storage_objects', v_objects,
    'operation', v_operation
  );
end;
$_$;


ALTER FUNCTION "private"."organization_erasure_inventory"("p_organization_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."organization_erasure_inventory"("p_organization_id" "uuid") IS 'Read-only exhaustive tenant-row and exact Storage-object inventory for system erasure.';



CREATE OR REPLACE FUNCTION "private"."organization_erasure_storage_objects"("p_organization_id" "uuid") RETURNS TABLE("bucket_id" "text", "object_path" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.require_organization_eraser();
  return query
  select object.bucket_id, object.name
  from storage.objects as object
  where object.user_metadata #>> '{kyumi_scope,organization_id}'
          = p_organization_id::text
     or object.name like p_organization_id::text || '/%'
     or exists (
       select 1 from public.file_versions as version
       where version.org_id = p_organization_id
         and object.bucket_id = 'drawings'
         and object.name = version.storage_path
     )
     or exists (
       select 1 from public.documents as document
       where document.org_id = p_organization_id
         and document.storage_path is not null
         and object.bucket_id = 'drawings'
         and object.name = document.storage_path
     )
     or exists (
       select 1 from public.project_draft_files as draft_file
       where draft_file.org_id = p_organization_id
         and object.bucket_id = 'project-drafts'
         and object.name in (
           draft_file.storage_path,
           coalesce(draft_file.prepared_storage_path, draft_file.storage_path)
         )
     )
     or exists (
       select 1 from public.file_upload_reservations as reservation
       where reservation.org_id = p_organization_id
         and (
           (object.bucket_id = reservation.staging_bucket
             and object.name = reservation.staging_path)
           or (object.bucket_id = reservation.committed_bucket
             and object.name = reservation.committed_path)
         )
     )
     or exists (
       select 1 from public.file_upload_cleanup_work as cleanup
       where cleanup.org_id = p_organization_id
         and object.bucket_id = cleanup.bucket_id
         and object.name = cleanup.storage_path
     )
     or exists (
       select 1 from public.thread_attachments as attachment
       where attachment.org_id = p_organization_id
         and object.bucket_id = 'thread-attachments'
         and object.name = attachment.storage_path
     )
     or exists (
       select 1 from public.thread_attachment_deletions as deletion
       where deletion.org_id = p_organization_id
         and object.bucket_id = 'thread-attachments'
         and object.name = deletion.storage_path
     )
     or exists (
       select 1 from public.processing_artifacts as artifact
       where artifact.org_id = p_organization_id
         and object.bucket_id = 'processing-artifacts'
         and object.name = artifact.storage_path
     )
     or exists (
       select 1 from public.assembly_extractions as extraction
       where extraction.org_id = p_organization_id
         and extraction.manifest_path is not null
         and object.bucket_id = 'processing-artifacts'
         and object.name = extraction.manifest_path
     )
     or exists (
       select 1 from public.project_drawing_deletions as deletion
       where deletion.org_id = p_organization_id
         and object.bucket_id = deletion.bucket_id
         and object.name = deletion.storage_path
     )
     or exists (
       select 1 from public.project_assembly_deletions as deletion
       where deletion.org_id = p_organization_id
         and object.bucket_id = deletion.bucket_id
         and (
           object.name = deletion.storage_prefix
           or object.name like deletion.storage_prefix || '/%'
         )
     )
  order by object.bucket_id, object.name;
end;
$$;


ALTER FUNCTION "private"."organization_erasure_storage_objects"("p_organization_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."organization_is_operational"("p_org_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.organizations as organization
    where organization.id = p_org_id
      and organization.lifecycle_state = 'active'
  );
$$;


ALTER FUNCTION "private"."organization_is_operational"("p_org_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."payload_sha256"("p_payload" "jsonb") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO ''
    AS $$
  select pg_catalog.encode(
    extensions.digest(p_payload::text, 'sha256'),
    'hex'
  );
$$;


ALTER FUNCTION "private"."payload_sha256"("p_payload" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prepare_assembly_job_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_org_id uuid;
  v_project_id uuid;
  v_file_id uuid;
  v_storage_path text;
  v_manifest jsonb;
begin
  if tg_op = 'UPDATE' then
    if old.org_id is distinct from new.org_id
      or old.project_id is distinct from new.project_id
      or old.file_version_id is distinct from new.file_version_id
      or old.input_manifest is distinct from new.input_manifest
      or old.input_manifest_hash is distinct from new.input_manifest_hash then
      raise check_violation using message = 'Assembly job scope is immutable';
    end if;
    return new;
  end if;
  select version.org_id, file.project_id, file.id, version.storage_path
  into v_org_id, v_project_id, v_file_id, v_storage_path
  from public.file_versions as version
  join public.files as file
    on file.org_id = version.org_id and file.id = version.file_id
  where version.id = new.file_version_id;
  if v_org_id is null then
    raise foreign_key_violation using message = 'Assembly source is missing';
  end if;
  if new.org_id is distinct from v_org_id
    or (new.project_id is not null and new.project_id is distinct from v_project_id)
    or new.source_storage_path is distinct from v_storage_path then
    raise foreign_key_violation using message = 'Assembly source scope is invalid';
  end if;
  v_manifest := jsonb_build_object(
    'manifest_version', 'assembly.input.v1',
    'organization_id', v_org_id,
    'project_id', v_project_id,
    'file_id', v_file_id,
    'file_version_id', new.file_version_id,
    'source_object', jsonb_build_object('bucket', 'drawings', 'path', v_storage_path)
  );
  new.project_id := v_project_id;
  new.input_manifest := v_manifest;
  new.input_manifest_hash := encode(
    sha256(convert_to(v_manifest::text, 'UTF8')),
    'hex'
  );
  return new;
end;
$$;


ALTER FUNCTION "private"."prepare_assembly_job_scope"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prepare_domain_event_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'UPDATE' then
    if old.org_id is distinct from new.org_id
      or old.project_id is distinct from new.project_id
      or old.organization_id is distinct from new.organization_id
      or old.subject_user_id is distinct from new.subject_user_id
      or old.aggregate_type is distinct from new.aggregate_type
      or old.aggregate_id is distinct from new.aggregate_id
      or old.aggregate_revision is distinct from new.aggregate_revision
      or old.actor_user_id is distinct from new.actor_user_id
      or old.action_kind is distinct from new.action_kind
      or old.audience_kind is distinct from new.audience_kind then
      raise check_violation using message = 'Domain event scope is immutable';
    end if;
    return new;
  end if;
  new.audience_kind := new.scope_kind;
  new.actor_kind := case when new.actor_user_id is null then 'system' else 'interactive_user' end;
  new.action_kind := new.event_type;
  return new;
end;
$$;


ALTER FUNCTION "private"."prepare_domain_event_scope"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prepare_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.require_organization_eraser();
  perform 1
  from private.organization_erasure_operations
  where organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token
  for update;
  if not found then
    raise serialization_failure using message = 'Erasure fence mismatch';
  end if;

  update public.organizations
  set lifecycle_state = 'erasing', lifecycle_revision = lifecycle_revision + 1
  where id = p_organization_id
    and lifecycle_state in ('erasure_pending', 'erasing');

  update public.processing_jobs
  set status = 'failed', completed_at = coalesce(completed_at, clock_timestamp()),
      error_code = 'organization_erasure',
      error_message = 'The organization is being erased.',
      terminal_reason = 'organization_erasure',
      claim_owner = null, claim_token = null, claimed_at = null,
      lease_expires_at = null, heartbeat_at = null
  where org_id = p_organization_id and status in ('queued', 'processing');

  update public.assembly_extractions
  set status = 'failed', completed_at = coalesce(completed_at, clock_timestamp()),
      error_code = 'organization_erasure',
      error_message = 'The organization is being erased.',
      lease_owner = null, lease_token = null,
      lease_expires_at = null, heartbeat_at = null
  where org_id = p_organization_id and status in ('pending', 'running');

  update public.report_runs
  set status = 'failed', completed_at = coalesce(completed_at, clock_timestamp()),
      error_code = 'organization_erasure',
      error_message = 'The organization is being erased.',
      lease_owner = null, lease_token = null,
      lease_expires_at = null, heartbeat_at = null,
      revision = revision + 1
  where org_id = p_organization_id
    and status not in ('succeeded', 'failed');

  update public.domain_event_outbox
  set claim_owner = null, claim_token = null,
      claimed_at = null, lease_expires_at = null
  where org_id = p_organization_id and claim_owner is not null;

  update private.organization_erasure_operations
  set phase = 'storage_pending', phase_revision = phase_revision + 1,
      updated_at = clock_timestamp()
  where organization_id = p_organization_id
    and phase in ('quiesced', 'storage_pending');

  return private.organization_erasure_inventory(p_organization_id);
end;
$$;


ALTER FUNCTION "private"."prepare_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prepare_processing_child_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_project_id uuid;
begin
  if tg_op = 'UPDATE' and old.project_id is distinct from new.project_id then
    raise check_violation using message = 'Processing child scope is immutable';
  end if;
  select file.project_id
  into v_project_id
  from public.file_versions as version
  join public.files as file
    on file.org_id = version.org_id and file.id = version.file_id
  where version.org_id = new.org_id and version.id = new.file_version_id;
  if v_project_id is null then
    raise foreign_key_violation using message = 'Processing child source is missing';
  end if;
  if new.project_id is not null and new.project_id is distinct from v_project_id then
    raise foreign_key_violation using message = 'Processing child crosses projects';
  end if;
  new.project_id := v_project_id;
  return new;
end;
$$;


ALTER FUNCTION "private"."prepare_processing_child_scope"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prepare_processing_job_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_org_id uuid;
  v_project_id uuid;
  v_file_id uuid;
  v_storage_path text;
  v_manifest jsonb;
begin
  if tg_op = 'UPDATE' then
    if old.org_id is distinct from new.org_id
      or old.project_id is distinct from new.project_id
      or old.file_version_id is distinct from new.file_version_id
      or old.input_manifest is distinct from new.input_manifest
      or old.input_manifest_hash is distinct from new.input_manifest_hash then
      raise check_violation using message = 'Processing job scope is immutable';
    end if;
    return new;
  end if;

  select version.org_id, file.project_id, file.id, version.storage_path
  into v_org_id, v_project_id, v_file_id, v_storage_path
  from public.file_versions as version
  join public.files as file
    on file.org_id = version.org_id and file.id = version.file_id
  where version.id = new.file_version_id;
  if v_org_id is null then
    raise foreign_key_violation using message = 'Processing source is missing';
  end if;
  if new.org_id is distinct from v_org_id
    or (new.project_id is not null and new.project_id is distinct from v_project_id) then
    raise foreign_key_violation using message = 'Processing source crosses organizations';
  end if;
  v_manifest := jsonb_build_object(
    'manifest_version', 'processing.input.v1',
    'organization_id', v_org_id,
    'project_id', v_project_id,
    'file_id', v_file_id,
    'file_version_id', new.file_version_id,
    'source_object', jsonb_build_object('bucket', 'drawings', 'path', v_storage_path)
  );
  new.project_id := v_project_id;
  new.input_manifest := v_manifest;
  new.input_manifest_hash := encode(
    sha256(convert_to(v_manifest::text, 'UTF8')),
    'hex'
  );
  return new;
end;
$$;


ALTER FUNCTION "private"."prepare_processing_job_scope"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prevent_report_input_manifest_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if old.input_snapshot_at is distinct from new.input_snapshot_at
     or old.input_manifest is distinct from new.input_manifest
     or old.input_manifest_hash is distinct from new.input_manifest_hash then
    raise exception 'Report input manifests are immutable'
      using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."prevent_report_input_manifest_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prevent_thread_identity_changes"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if pg_trigger_depth() > 1
    and old.review_session_id is not null
    and new.review_session_id is null
    and new.id is not distinct from old.id
    and new.project_id is not distinct from old.project_id
    and new.file_version_id is not distinct from old.file_version_id
    and new.created_by is not distinct from old.created_by
    and new.thread_type is not distinct from old.thread_type
    and new.client_operation_id is not distinct from old.client_operation_id
  then
    return new;
  end if;

  if new.id is distinct from old.id
    or new.project_id is distinct from old.project_id
    or new.file_version_id is distinct from old.file_version_id
    or new.review_session_id is distinct from old.review_session_id
    or new.created_by is distinct from old.created_by
    or new.thread_type is distinct from old.thread_type
    or new.client_operation_id is distinct from old.client_operation_id
  then
    raise exception 'Thread identity is immutable';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."prevent_thread_identity_changes"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."purge_expired_domain_events"("p_batch_size" integer) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_count integer;
begin
  if session_user <> 'event_dispatcher' then
    raise insufficient_privilege using message = 'Event dispatcher required';
  end if;
  with expired as (
    select event.sequence
    from public.domain_event_outbox as event
    where event.expires_at <= clock_timestamp()
      and (event.claim_owner is null or event.lease_expires_at <= clock_timestamp())
    order by event.expires_at, event.sequence
    for update of event skip locked
    limit greatest(1, least(p_batch_size, 1000))
  )
  delete from public.domain_event_outbox as event
  using expired where event.sequence = expired.sequence;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


ALTER FUNCTION "private"."purge_expired_domain_events"("p_batch_size" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."refresh_project_deletion_operation"("p_operation_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := private.require_backend_runtime_principal();
  v_operation public.deletion_operations;
  v_pending_count integer;
  v_result jsonb;
begin
  select operation.*
  into v_operation
  from public.deletion_operations as operation
  where operation.actor_user_id = v_actor_id
    and operation.operation_id = p_operation_id
    and operation.target_kind = 'projects'
  for update;
  if v_operation.operation_id is null then
    raise no_data_found using message = 'Deletion operation not found';
  end if;

  select
    (select count(*) from public.project_drawing_deletions as deletion
      where deletion.requested_by = v_actor_id
        and deletion.project_id = any(v_operation.project_ids)
        and deletion.completed_at is null)
    + (select count(*) from public.thread_attachment_deletions as deletion
      where deletion.requested_by = v_actor_id
        and deletion.project_id = any(v_operation.project_ids)
        and deletion.completed_at is null)
    + (select count(*) from public.project_assembly_deletions as deletion
      where deletion.actor_user_id = v_actor_id
        and deletion.operation_id = p_operation_id
        and deletion.completed_at is null)
  into v_pending_count;

  v_result := jsonb_set(
    jsonb_set(
      v_operation.result,
      '{state}',
      to_jsonb(case when v_pending_count = 0 then 'completed'
        else 'object_cleanup_pending' end::text)
    ),
    '{updated_at}',
    to_jsonb(clock_timestamp())
  );

  update public.deletion_operations
  set state = v_result ->> 'state',
      result = v_result,
      updated_at = clock_timestamp()
  where actor_user_id = v_actor_id
    and operation_id = p_operation_id;
  return v_result;
end;
$$;


ALTER FUNCTION "private"."refresh_project_deletion_operation"("p_operation_id" "uuid") OWNER TO "app_request_executor";


CREATE OR REPLACE FUNCTION "private"."require_backend_runtime_principal"() RETURNS "uuid"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := (select auth.uid());
begin
  if session_user <> 'app_runtime' then
    raise insufficient_privilege using message = 'Backend runtime session required';
  end if;
  if v_actor_id is null then
    raise insufficient_privilege using message = 'Authenticated principal required';
  end if;
  return v_actor_id;
end;
$$;


ALTER FUNCTION "private"."require_backend_runtime_principal"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."require_organization_eraser"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'organization_eraser' then
    raise insufficient_privilege using message = 'Organization eraser required';
  end if;
end;
$$;


ALTER FUNCTION "private"."require_organization_eraser"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."resolve_organization_invite"("p_token" "text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select to_jsonb(resolved)
  from (
    select
      invite.id as invite_id,
      invite.status,
      invite.expires_at,
      organization.id as org_id,
      organization.name as org_name,
      organization.slug as org_slug,
      invite.role_key
    from public.org_invites as invite
    join public.organizations as organization on organization.id = invite.org_id
    where invite.token = p_token
      and invite.status = 'pending'
      and invite.expires_at > now()
    limit 1
  ) as resolved
$$;


ALTER FUNCTION "private"."resolve_organization_invite"("p_token" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."retry_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer, "p_error_code" "text", "p_backoff_seconds" integer, "p_max_attempts" integer) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if session_user <> 'event_dispatcher' then
    raise insufficient_privilege using message = 'Event dispatcher required';
  end if;
  if p_sequence is null or nullif(p_worker_id, '') is null
    or p_claim_token is null or p_attempt < 1
    or nullif(p_error_code, '') is null or char_length(p_error_code) > 120
    or p_backoff_seconds not between 0 and 3600
    or p_max_attempts not between 1 and 1000
  then
    raise invalid_parameter_value using message = 'Invalid event retry';
  end if;

  update public.domain_event_outbox
  set claim_owner = null,
      claim_token = null,
      claimed_at = null,
      lease_expires_at = null,
      last_error_code = p_error_code,
      available_at = clock_timestamp()
        + make_interval(secs => p_backoff_seconds),
      abandoned_at = case
        when attempt_count >= p_max_attempts then clock_timestamp()
        else null
      end
  where sequence = p_sequence
    and claim_owner = p_worker_id
    and claim_token = p_claim_token
    and attempt_count = p_attempt
    and lease_expires_at > clock_timestamp();
  return found;
end;
$$;


ALTER FUNCTION "private"."retry_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer, "p_error_code" "text", "p_backoff_seconds" integer, "p_max_attempts" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."stamp_kyumi_storage_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_parts text[];
  v_org_id uuid;
  v_resource_kind text;
  v_resource_id text;
begin
  if new.bucket_id not in (
    'drawings', 'processing-artifacts', 'project-drafts', 'thread-attachments'
  ) then
    return new;
  end if;

  v_parts := pg_catalog.string_to_array(new.name, '/');
  begin
    v_org_id := v_parts[1]::uuid;
  exception when invalid_text_representation or array_subscript_error then
    raise check_violation using
      message = 'Kyumi Storage objects require an organization-scoped key';
  end;

  if not private.organization_is_operational(v_org_id) then
    raise check_violation using
      message = 'The organization is not accepting new Storage objects';
  end if;

  case new.bucket_id
    when 'project-drafts' then
      v_resource_kind := 'project_draft';
      v_resource_id := v_parts[3];
    when 'thread-attachments' then
      v_resource_kind := 'thread_attachment';
      v_resource_id := v_parts[4];
    when 'processing-artifacts' then
      v_resource_kind := 'file_version';
      v_resource_id := case
        when v_parts[2] = 'assemblies' then v_parts[3]
        else v_parts[2]
      end;
    else
      v_resource_kind := 'project';
      v_resource_id := v_parts[2];
  end case;

  if nullif(v_resource_id, '') is null then
    raise check_violation using
      message = 'Kyumi Storage objects require a resource-scoped key';
  end if;

  new.user_metadata := coalesce(new.user_metadata, '{}'::jsonb)
    || pg_catalog.jsonb_build_object(
      'kyumi_scope', pg_catalog.jsonb_build_object(
        'organization_id', v_org_id,
        'resource_kind', v_resource_kind,
        'resource_id', v_resource_id,
        'schema_version', 1
      )
    );
  return new;
end;
$$;


ALTER FUNCTION "private"."stamp_kyumi_storage_scope"() OWNER TO "postgres";


COMMENT ON FUNCTION "private"."stamp_kyumi_storage_scope"() IS 'Stamps direct tenant/resource metadata on every Kyumi Storage object.';



CREATE OR REPLACE FUNCTION "private"."tenant_context_allows"("p_org_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'private'
    AS $$
declare
  v_user_id uuid := private.current_tenant_user_id();
  v_org_id uuid := private.current_tenant_org_id();
  v_access_kind text := private.current_tenant_access_kind();
begin
  if v_user_id is null or v_org_id is null or p_org_id is distinct from v_org_id then
    return false;
  end if;
  if v_access_kind = 'member' then
    return exists (
      select 1 from public.org_members as member
      where member.user_id = v_user_id and member.org_id = v_org_id
    );
  end if;
  if v_access_kind = 'external_collaborator' then
    return exists (
      select 1 from public.external_collaborator_grants as grant_row
      where grant_row.account_id = v_user_id
        and grant_row.org_id = v_org_id
        and grant_row.status = 'accepted'
        and grant_row.revoked_at is null
        and (grant_row.expires_at is null or grant_row.expires_at > now())
    );
  end if;
  return false;
end;
$$;


ALTER FUNCTION "private"."tenant_context_allows"("p_org_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."worker_live_lease"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text", "p_lease_owner" "text", "p_lease_token" "uuid", "p_lease_expires_at" timestamp with time zone) RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select private.worker_row_context(p_worker_kind, p_org_id, p_job_id)
    and p_lease_owner = current_setting('app.worker_id', true)
    and p_lease_token = nullif(current_setting('app.worker_lease_token', true), '')::uuid
    and p_lease_expires_at > clock_timestamp();
$$;


ALTER FUNCTION "private"."worker_live_lease"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text", "p_lease_owner" "text", "p_lease_token" "uuid", "p_lease_expires_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."worker_row_context"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text") RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select session_user = p_worker_kind
    and current_setting('app.worker_kind', true) = p_worker_kind
    and nullif(current_setting('app.worker_id', true), '') is not null
    and nullif(current_setting('app.worker_org_id', true), '')::uuid = p_org_id
    and current_setting('app.worker_job_id', true) = p_job_id;
$$;


ALTER FUNCTION "private"."worker_row_context"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."append_domain_event"("p_dedupe_key" "text", "p_event_type" "text", "p_scope_kind" "text", "p_project_id" "uuid", "p_organization_id" "uuid", "p_subject_user_id" "uuid", "p_aggregate_type" "text", "p_aggregate_id" "uuid", "p_actor_user_id" "uuid", "p_operation_id" "uuid", "p_occurred_at" timestamp with time zone, "p_payload" "jsonb", "p_tenant_org_id" "uuid" DEFAULT NULL::"uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'extensions'
    AS $$
declare
  v_catalog public.domain_event_catalog;
  v_event_id uuid;
  v_fingerprint text;
  v_existing_fingerprint text;
  v_revision bigint;
  v_scope_org_id uuid;
  v_tenant_org_id uuid := p_tenant_org_id;
  v_available_at timestamptz;
begin
  select * into v_catalog
  from public.domain_event_catalog
  where event_type = p_event_type;

  if v_catalog.event_type is null then
    raise exception 'Unknown domain event type';
  end if;
  if v_catalog.scope_kind <> p_scope_kind then
    raise exception 'Domain event scope does not match its catalog';
  end if;
  if jsonb_typeof(p_payload) <> 'object'
     or octet_length(p_payload::text) > v_catalog.max_payload_bytes then
    raise exception 'Domain event payload is invalid';
  end if;
  if (select array_agg(key order by key) from jsonb_object_keys(p_payload) key)
     is distinct from (select array_agg(key order by key) from unnest(v_catalog.payload_keys) key) then
    raise exception 'Domain event payload keys do not match its catalog';
  end if;

  if p_organization_id is not null then
    v_scope_org_id := p_organization_id;
  elsif p_project_id is not null then
    select project.org_id into v_scope_org_id
    from public.projects as project
    where project.id = p_project_id;
  end if;
  if v_tenant_org_id is null then
    v_tenant_org_id := v_scope_org_id;
  elsif v_scope_org_id is not null and v_tenant_org_id is distinct from v_scope_org_id then
    raise exception 'Domain event tenant does not match its live scope';
  end if;
  if v_tenant_org_id is null then
    raise exception 'Domain event tenant organization is required';
  end if;

  v_fingerprint := encode(extensions.digest(convert_to(jsonb_build_object(
    'event_type', p_event_type,
    'scope_kind', p_scope_kind,
    'project_id', p_project_id,
    'organization_id', p_organization_id,
    'subject_user_id', p_subject_user_id,
    'aggregate_type', p_aggregate_type,
    'aggregate_id', p_aggregate_id,
    'payload', p_payload
  )::text, 'utf8'), 'sha256'), 'hex');

  select coalesce(max(aggregate_revision), 0) + 1
    into v_revision
  from public.domain_event_outbox
  where aggregate_type = p_aggregate_type
    and aggregate_id = p_aggregate_id;

  -- Event timestamps can originate in the API process. Clamp availability to
  -- the later clock so harmless host/database skew cannot violate time order.
  v_available_at := greatest(clock_timestamp(), p_occurred_at);

  insert into public.domain_event_outbox (
    org_id,
    dedupe_key,
    event_fingerprint,
    event_type,
    event_version,
    scope_kind,
    project_id,
    organization_id,
    subject_user_id,
    aggregate_type,
    aggregate_id,
    aggregate_revision,
    actor_user_id,
    operation_id,
    occurred_at,
    available_at,
    expires_at,
    payload
  ) values (
    v_tenant_org_id,
    p_dedupe_key,
    v_fingerprint,
    p_event_type,
    v_catalog.event_version,
    p_scope_kind,
    p_project_id,
    p_organization_id,
    p_subject_user_id,
    p_aggregate_type,
    p_aggregate_id,
    v_revision,
    p_actor_user_id,
    p_operation_id,
    p_occurred_at,
    v_available_at,
    v_available_at + interval '7 days',
    p_payload
  )
  on conflict (dedupe_key) do nothing
  returning event_id into v_event_id;

  if v_event_id is not null then
    return v_event_id;
  end if;

  select event_id, event_fingerprint
    into v_event_id, v_existing_fingerprint
  from public.domain_event_outbox
  where dedupe_key = p_dedupe_key;

  if v_existing_fingerprint is distinct from v_fingerprint then
    raise exception 'Domain event dedupe key reused with different content';
  end if;
  return v_event_id;
end;
$$;


ALTER FUNCTION "public"."append_domain_event"("p_dedupe_key" "text", "p_event_type" "text", "p_scope_kind" "text", "p_project_id" "uuid", "p_organization_id" "uuid", "p_subject_user_id" "uuid", "p_aggregate_type" "text", "p_aggregate_id" "uuid", "p_actor_user_id" "uuid", "p_operation_id" "uuid", "p_occurred_at" timestamp with time zone, "p_payload" "jsonb", "p_tenant_org_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."append_project_audit_event"("p_project_id" "uuid", "p_source_table" "text", "p_source_row_id" "uuid", "p_source_event_type" "text", "p_event_at" timestamp with time zone DEFAULT "now"(), "p_actor_user_id" "uuid" DEFAULT "auth"."uid"(), "p_initiated_by_user_id" "uuid" DEFAULT "auth"."uid"(), "p_correlation_id" "uuid" DEFAULT NULL::"uuid", "p_request_id" "text" DEFAULT NULL::"text", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb", "p_payload_hash" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'extensions'
    AS $$
declare
  v_actor_context jsonb;
  v_event_id uuid;
  v_payload_hash text;
  v_metadata jsonb := coalesce(p_metadata, '{}'::jsonb);
  v_project_org_id uuid;
begin
  if p_project_id is null then
    raise exception 'project_id is required for audit events';
  end if;

  select project.org_id
    into v_project_org_id
  from public.projects as project
  where project.id = p_project_id;

  if v_project_org_id is null then
    raise exception 'project not found for audit event';
  end if;
  if nullif(trim(coalesce(p_source_table, '')), '') is null then
    raise exception 'source_table is required for audit events';
  end if;
  if p_source_row_id is null then
    raise exception 'source_row_id is required for audit events';
  end if;
  if nullif(trim(coalesce(p_source_event_type, '')), '') is null then
    raise exception 'source_event_type is required for audit events';
  end if;

  v_actor_context := public.snapshot_project_actor_context(
    p_project_id,
    p_actor_user_id
  );
  v_metadata := v_metadata || jsonb_build_object(
    'actor_org_name', v_actor_context ->> 'actor_org_name',
    'actor_snapshot_source', v_actor_context ->> 'snapshot_source'
  );
  v_payload_hash := coalesce(
    p_payload_hash,
    encode(extensions.digest(jsonb_build_object(
      'project_id', p_project_id,
      'event_at', coalesce(p_event_at, now()),
      'actor_user_id', p_actor_user_id,
      'initiated_by_user_id', p_initiated_by_user_id,
      'source_table', p_source_table,
      'source_row_id', p_source_row_id,
      'source_event_type', p_source_event_type,
      'correlation_id', p_correlation_id,
      'request_id', p_request_id,
      'metadata', v_metadata
    )::text, 'sha256'), 'hex')
  );

  insert into public.project_audit_events (
    org_id,
    project_id,
    event_at,
    actor_user_id,
    initiated_by_user_id,
    actor_project_role_key,
    actor_org_role_key,
    actor_kind,
    actor_org_id,
    actor_display_name,
    source_table,
    source_row_id,
    source_event_type,
    correlation_id,
    request_id,
    metadata,
    payload_hash
  ) values (
    v_project_org_id,
    p_project_id,
    coalesce(p_event_at, now()),
    p_actor_user_id,
    p_initiated_by_user_id,
    v_actor_context ->> 'actor_project_role_key',
    v_actor_context ->> 'actor_org_role_key',
    v_actor_context ->> 'actor_kind',
    nullif(v_actor_context ->> 'actor_org_id', '')::uuid,
    v_actor_context ->> 'actor_display_name',
    p_source_table,
    p_source_row_id,
    p_source_event_type,
    p_correlation_id,
    p_request_id,
    v_metadata,
    v_payload_hash
  )
  on conflict (source_table, source_row_id, source_event_type) do nothing
  returning id into v_event_id;

  if v_event_id is null then
    select event.id
      into v_event_id
    from public.project_audit_events as event
    where event.source_table = p_source_table
      and event.source_row_id = p_source_row_id
      and event.source_event_type = p_source_event_type;
  end if;

  return v_event_id;
end;
$$;


ALTER FUNCTION "public"."append_project_audit_event"("p_project_id" "uuid", "p_source_table" "text", "p_source_row_id" "uuid", "p_source_event_type" "text", "p_event_at" timestamp with time zone, "p_actor_user_id" "uuid", "p_initiated_by_user_id" "uuid", "p_correlation_id" "uuid", "p_request_id" "text", "p_metadata" "jsonb", "p_payload_hash" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."append_project_audit_event"("p_project_id" "uuid", "p_source_table" "text", "p_source_row_id" "uuid", "p_source_event_type" "text", "p_event_at" timestamp with time zone, "p_actor_user_id" "uuid", "p_initiated_by_user_id" "uuid", "p_correlation_id" "uuid", "p_request_id" "text", "p_metadata" "jsonb", "p_payload_hash" "text") IS 'Internal SECURITY DEFINER helper for canonical DFM timeline/report events. It snapshots actor/project/org context and deduplicates by source table, source row id, and source event type.';



CREATE OR REPLACE FUNCTION "public"."assembly_extractions_advance_revision"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  if old.status is distinct from new.status and new.revision = old.revision then
    new.revision := old.revision + 1;
  end if;
  return new;
end
$$;


ALTER FUNCTION "public"."assembly_extractions_advance_revision"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assembly_extractions_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_project_id uuid;
begin
  if tg_op = 'UPDATE' and old.status is not distinct from new.status then
    return new;
  end if;
  select file.project_id into v_project_id
  from public.file_versions version
  join public.files file on file.id = version.file_id
  where version.id = new.file_version_id;
  if v_project_id is null then
    return new;
  end if;
  perform public.append_domain_event(
    p_dedupe_key => 'assembly:' || new.id::text || ':revision:' || new.revision::text,
    p_event_type => 'assembly.extraction.changed.v1',
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => new.org_id,
    p_subject_user_id => null,
    p_aggregate_type => 'assembly_extraction',
    p_aggregate_id => new.id,
    p_actor_user_id => new.requested_by_user_id,
    p_operation_id => coalesce(new.operation_id, gen_random_uuid()),
    p_occurred_at => coalesce(new.completed_at, new.started_at, new.updated_at),
    p_payload => jsonb_build_object(
      'assembly_extraction_id', new.id,
      'file_version_id', new.file_version_id,
      'status', new.status,
      'revision', new.revision,
      'reason_code', new.error_code
    )
  );
  return new;
end
$$;


ALTER FUNCTION "public"."assembly_extractions_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assert_review_session_accepts_participant_mutations"("p_review_session_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if not review_session_accepts_participant_mutations(p_review_session_id) then
    raise exception 'Closed or finalized review sessions cannot change participants';
  end if;
end;
$$;


ALTER FUNCTION "public"."assert_review_session_accepts_participant_mutations"("p_review_session_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assert_revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.lock_revision_set_lifecycle_scope(p_revision_set_id);

  if not public.revision_set_accepts_member_mutations(p_revision_set_id) then
    raise exception 'This submission is in review and cannot be changed. Create a new submission instead.';
  end if;
end;
$$;


ALTER FUNCTION "public"."assert_revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_deterministic_uuid"("p_value" "text") RETURNS "uuid"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select (
    substr(v.hash, 1, 8) || '-' ||
    substr(v.hash, 9, 4) || '-' ||
    substr(v.hash, 13, 4) || '-' ||
    substr(v.hash, 17, 4) || '-' ||
    substr(v.hash, 21, 12)
  )::uuid
  from (select md5(coalesce(p_value, '')) as hash) v;
$$;


ALTER FUNCTION "public"."audit_deterministic_uuid"("p_value" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."audit_deterministic_uuid"("p_value" "text") IS 'Internal report/audit helper. Produces stable UUID-shaped ids for source tables whose primary key is composite, such as review_session_assignees.';



CREATE OR REPLACE FUNCTION "public"."audit_dfm_thread_detail_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_project_id uuid;
  v_review_session_id uuid;
  v_file_version_id uuid;
  v_thread_title text;
  v_thread_body_excerpt text;
  v_thread_type text;
  v_created_by uuid;
  v_thread_created_at timestamptz;
  v_annotation_id uuid;
begin
  select
    t.project_id,
    t.review_session_id,
    t.file_version_id,
    t.title,
    left(t.body, 1000),
    t.thread_type::text,
    t.created_by,
    t.created_at,
    a.id
  into
    v_project_id,
    v_review_session_id,
    v_file_version_id,
    v_thread_title,
    v_thread_body_excerpt,
    v_thread_type,
    v_created_by,
    v_thread_created_at,
    v_annotation_id
  from threads t
  left join lateral (
    select id
    from annotations
    where thread_id = t.id
    order by created_at, id
    limit 1
  ) a on true
  where t.id = new.thread_id;

  if v_project_id is null then
    return new;
  end if;

  perform append_project_audit_event(
    v_project_id,
    'dfm_thread_details',
    new.thread_id,
    'dfm_pin_thread_created',
    coalesce(new.created_at, v_thread_created_at),
    v_created_by,
    v_created_by,
    coalesce(v_review_session_id, v_file_version_id, new.thread_id),
    null,
    jsonb_build_object(
      'thread_id', new.thread_id,
      'review_session_id', v_review_session_id,
      'file_version_id', v_file_version_id,
      'annotation_id', v_annotation_id,
      'thread_type', v_thread_type,
      'summary', 'DFM pin/thread created',
      'title', v_thread_title,
      'body_excerpt', v_thread_body_excerpt,
      'priority', new.priority,
      'category', new.category,
      'location_label', new.location_label,
      'pin_number', new.pin_number,
      'workflow_status', new.workflow_status
    ),
    null
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_dfm_thread_detail_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_fai_report_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  perform append_project_audit_event(
    new.project_id, 'fai_reports', new.id, 'fai_report_created', new.created_at, new.created_by, new.created_by, null, null,
    jsonb_build_object('report_number', new.report_number, 'tool_version', new.tool_version, 'phase_id', new.phase_id, 'file_version_id', new.file_version_id), null
  );
  return new;
end;
$$;


ALTER FUNCTION "public"."audit_fai_report_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_fai_report_status_update"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if new.status is distinct from old.status then
    if new.status = 'submitted' then
      perform append_project_audit_event(
        new.project_id, 'fai_reports', new.id, 'fai_report_submitted', now(), auth.uid(), auth.uid(), null, null,
        jsonb_build_object('report_number', new.report_number), null
      );
    elsif new.status in ('approved', 'rejected') then
      perform append_project_audit_event(
        new.project_id, 'fai_reports', new.id,
        case when new.status = 'rejected' then 'fai_report_rejected' else 'fai_report_approved' end,
        now(), new.decided_by, new.decided_by, null, null,
        jsonb_build_object('report_number', new.report_number, 'decision', new.decision, 'phase_id', new.phase_id), null
      );
    end if;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."audit_fai_report_status_update"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_file_version_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_file files;
  v_event_type text;
begin
  select * into v_file from files where id = new.file_id;
  if v_file.id is null then
    return new;
  end if;

  v_event_type := case
    when new.version_number = 1 then 'file_initial_version_uploaded'
    else 'file_revision_uploaded'
  end;

  perform append_project_audit_event(
    v_file.project_id,
    'file_versions',
    new.id,
    v_event_type,
    new.created_at,
    new.uploaded_by,
    new.uploaded_by,
    new.file_id,
    null,
    jsonb_build_object(
      'file_id', new.file_id,
      'file_name', v_file.name,
      'file_type', v_file.file_type,
      'file_version_id', new.id,
      'version_number', new.version_number,
      'storage_path', new.storage_path,
      'file_size_bytes', new.file_size_bytes,
      'mime_type', new.mime_type,
      'change_summary', new.change_summary
    ),
    null
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_file_version_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_phase_status_update"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if new.status is distinct from old.status then
    perform append_project_audit_event(
      new.project_id, 'phases', new.id, 'phase_advanced', now(), auth.uid(), auth.uid(), null, null,
      jsonb_build_object('code', new.code, 'old_status', old.status, 'new_status', new.status), null
    );
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."audit_phase_status_update"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_project_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  perform append_project_audit_event(
    new.id, 'projects', new.id, 'project_created', new.created_at, new.created_by, new.created_by, null, null,
    jsonb_build_object('name', new.name), null
  );
  return new;
end;
$$;


ALTER FUNCTION "public"."audit_project_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_review_assignee_insert_update"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_session review_sessions;
  v_source_row_id uuid;
begin
  select * into v_session
  from review_sessions
  where id = new.session_id;

  if v_session.id is null then
    return new;
  end if;

  v_source_row_id := audit_deterministic_uuid('review_session_assignees:' || new.session_id::text || ':' || new.user_id::text);

  if tg_op = 'INSERT' then
    perform append_project_audit_event(
      v_session.project_id,
      'review_session_assignees',
      v_source_row_id,
      'review_participant_assigned',
      new.assigned_at,
      new.assigned_by,
      new.assigned_by,
      new.session_id,
      null,
      jsonb_build_object(
        'review_session_id', new.session_id,
        'participant_user_id', new.user_id,
        'review_participant_role', new.responsibility,
        'assigned_at', new.assigned_at,
        'source_natural_key', jsonb_build_object('session_id', new.session_id, 'user_id', new.user_id)
      ),
      null
    );
  elsif tg_op = 'UPDATE'
    and new.completed_at is not null
    and old.completed_at is distinct from new.completed_at then
    perform append_project_audit_event(
      v_session.project_id,
      'review_session_assignees',
      v_source_row_id,
      'review_participant_completed',
      new.completed_at,
      new.user_id,
      coalesce(auth.uid(), new.user_id),
      new.session_id,
      null,
      jsonb_build_object(
        'review_session_id', new.session_id,
        'participant_user_id', new.user_id,
        'review_participant_role', new.responsibility,
        'completed_at', new.completed_at,
        'source_natural_key', jsonb_build_object('session_id', new.session_id, 'user_id', new.user_id)
      ),
      null
    );
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_review_assignee_insert_update"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_review_decision_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  perform append_project_audit_event(
    new.project_id,
    'review_decisions',
    new.id,
    'review_finalized',
    new.decided_at,
    new.decided_by,
    new.decided_by,
    new.review_session_id,
    null,
    jsonb_build_object(
      'review_session_id', new.review_session_id,
      'file_version_id', new.file_version_id,
      'revision_set_id', new.revision_set_id,
      'outcome', new.outcome,
      'closed_at', new.decided_at
    ),
    null
  );

  perform append_project_audit_event(
    new.project_id,
    'review_decisions',
    new.id,
    'review_decision_recorded',
    new.decided_at,
    new.decided_by,
    new.decided_by,
    new.review_session_id,
    null,
    jsonb_build_object(
      'review_session_id', new.review_session_id,
      'file_version_id', new.file_version_id,
      'revision_set_id', new.revision_set_id,
      'outcome', new.outcome,
      'decision_note_excerpt', left(new.decision_note, 1000),
      'unresolved_issue_snapshot', new.unresolved_issue_snapshot,
      'unresolved_issue_acknowledged', new.unresolved_issue_acknowledged
    ),
    null
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_review_decision_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_review_session_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  perform append_project_audit_event(
    new.project_id,
    'review_sessions',
    new.id,
    'review_launched',
    coalesce(new.requested_at, new.created_at),
    new.created_by,
    new.created_by,
    new.id,
    null,
    jsonb_build_object(
      'review_session_id', new.id,
      'review_title', new.title,
      'session_type', new.session_type,
      'status', new.status,
      'file_version_id', new.file_version_id,
      'revision_set_id', new.revision_set_id,
      'due_at', new.due_at,
      'context_note', new.context_note
    ),
    null
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_review_session_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_revision_set_file_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_revision_set revision_sets;
  v_file_id uuid;
  v_file_name text;
  v_version_number int;
begin
  select * into v_revision_set
  from revision_sets
  where id = new.revision_set_id;

  if v_revision_set.id is null then
    return new;
  end if;

  select f.id, f.name, fv.version_number
    into v_file_id, v_file_name, v_version_number
  from file_versions fv
  join files f on f.id = fv.file_id
  where fv.id = new.file_version_id;

  perform append_project_audit_event(
    v_revision_set.project_id,
    'revision_set_files',
    new.id,
    'submission_file_version_added',
    new.created_at,
    v_revision_set.created_by,
    v_revision_set.created_by,
    new.revision_set_id,
    null,
    jsonb_build_object(
      'revision_set_id', new.revision_set_id,
      'revision_set_file_id', new.id,
      'file_id', v_file_id,
      'file_name', v_file_name,
      'file_version_id', new.file_version_id,
      'version_number', v_version_number,
      'role', new.role,
      'metadata', new.metadata
    ),
    null
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_revision_set_file_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_revision_set_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  perform append_project_audit_event(
    new.project_id,
    'revision_sets',
    new.id,
    'submission_created',
    new.created_at,
    new.created_by,
    new.created_by,
    new.id,
    null,
    jsonb_build_object(
      'revision_set_id', new.id,
      'label', new.label,
      'notes', new.notes,
      'primary_file_version_id', new.primary_file_version_id,
      'status', new.status
    ),
    null
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_revision_set_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_thread_message_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_thread threads;
begin
  select * into v_thread
  from threads
  where id = new.thread_id;

  if v_thread.id is null then
    return new;
  end if;

  perform append_project_audit_event(
    v_thread.project_id,
    'thread_messages',
    new.id,
    'thread_message_created',
    new.created_at,
    new.author_id,
    new.author_id,
    coalesce(v_thread.review_session_id, v_thread.id),
    null,
    jsonb_build_object(
      'thread_id', new.thread_id,
      'message_id', new.id,
      'review_session_id', v_thread.review_session_id,
      'file_version_id', v_thread.file_version_id,
      'summary', 'Thread message added',
      'message_type', new.message_type,
      'body_excerpt', left(new.body, 1000)
    ),
    null
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_thread_message_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."can_read_profile"("p_target_user" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select
    (select auth.uid()) is not null
    and p_target_user is not null
    and (
      p_target_user = (select auth.uid())
      or exists (
        select 1
        from public.org_members viewer
        join public.org_members target
          on target.org_id = viewer.org_id
        where viewer.user_id = (select auth.uid())
          and target.user_id = p_target_user
      )
      or exists (
        select 1
        from public.project_members viewer
        join public.project_members target
          on target.project_id = viewer.project_id
        where viewer.user_id = (select auth.uid())
          and target.user_id = p_target_user
      )
      or exists (
        select 1
        from public.org_members viewer_org
        join public.projects project
          on project.org_id = viewer_org.org_id
        join public.project_members target
          on target.project_id = project.id
        where viewer_org.user_id = (select auth.uid())
          and target.user_id = p_target_user
      )
      or exists (
        select 1
        from public.project_members viewer
        join public.projects project
          on project.id = viewer.project_id
        join public.org_members target_org
          on target_org.org_id = project.org_id
        where viewer.user_id = (select auth.uid())
          and target_org.user_id = p_target_user
      )
    );
$$;


ALTER FUNCTION "public"."can_read_profile"("p_target_user" "uuid") OWNER TO "app_request_executor";


CREATE OR REPLACE FUNCTION "public"."capture_version_snapshot"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
declare
  v_snapshot_id uuid := gen_random_uuid();
  v_file record;
begin
  for v_file in
    select file.id, file.current_version_id
    from public.files as file
    where file.project_id = new.project_id
      and file.current_version_id is not null
  loop
    insert into public.version_snapshots (
      org_id,
      project_id,
      snapshot_id,
      file_id,
      file_version_id,
      triggered_by_version_id
    ) values (
      new.org_id,
      new.project_id,
      v_snapshot_id,
      v_file.id,
      v_file.current_version_id,
      new.current_version_id
    );
  end loop;

  return new;
end;
$$;


ALTER FUNCTION "public"."capture_version_snapshot"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."collaboration_rows_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_row jsonb;
  v_thread_id uuid;
  v_project_id uuid;
  v_row_id text;
  v_event_type text;
  v_payload jsonb;
  v_operation_id uuid;
begin
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_thread_id := case
    when tg_table_name = 'threads' then (v_row ->> 'id')::uuid
    else (v_row ->> 'thread_id')::uuid
  end;

  if tg_table_name = 'threads' then
    v_project_id := (v_row ->> 'project_id')::uuid;
  else
    select thread.project_id into v_project_id
    from public.threads as thread
    where thread.id = v_thread_id;
  end if;

  -- Child cascades can run after their parent is no longer visible. The parent
  -- thread event already invalidates the whole aggregate in that case.
  if v_project_id is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  begin
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;
  v_operation_id := coalesce(v_operation_id, gen_random_uuid());

  if tg_table_name in ('threads', 'dfm_thread_details') then
    v_event_type := 'thread.changed.v1';
    v_row_id := coalesce(v_row ->> 'id', v_row ->> 'thread_id');
    v_payload := jsonb_build_object(
      'thread_id', v_thread_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    );
  elsif tg_table_name = 'thread_messages' then
    v_event_type := 'message.changed.v1';
    v_row_id := v_row ->> 'id';
    v_payload := jsonb_build_object(
      'thread_id', v_thread_id,
      'message_id', (v_row ->> 'id')::uuid,
      'change_kind', lower(tg_op)
    );
  elsif tg_table_name = 'annotations' then
    v_event_type := 'markup.changed.v1';
    v_row_id := v_row ->> 'id';
    v_payload := jsonb_build_object(
      'thread_id', v_thread_id,
      'annotation_id', (v_row ->> 'id')::uuid,
      'change_kind', lower(tg_op)
    );
  else
    v_event_type := 'thread-assignee.changed.v1';
    v_row_id := (v_row ->> 'thread_id') || ':' || (v_row ->> 'user_id');
    v_payload := jsonb_build_object(
      'thread_id', v_thread_id,
      'user_id', (v_row ->> 'user_id')::uuid,
      'change_kind', lower(tg_op)
    );
  end if;

  perform public.append_domain_event(
    p_dedupe_key => 'collaboration:' || tg_table_name || ':' || lower(tg_op)
      || ':' || v_row_id || ':' || txid_current()::text,
    p_event_type => v_event_type,
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => (v_row ->> 'org_id')::uuid,
    p_subject_user_id => null,
    p_aggregate_type => 'thread',
    p_aggregate_id => v_thread_id,
    p_actor_user_id => (select auth.uid()),
    p_operation_id => v_operation_id,
    p_occurred_at => coalesce(
      (v_row ->> 'updated_at')::timestamptz,
      (v_row ->> 'created_at')::timestamptz,
      clock_timestamp()
    ),
    p_payload => v_payload
  );

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;


ALTER FUNCTION "public"."collaboration_rows_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."current_report_worker_project_id"() RETURNS "uuid"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
    AS $$
  select run.project_id
  from public.report_runs as run
  where current_setting('app.principal_kind', true) = 'report_worker'
    and run.id = nullif(current_setting('app.report_run_id', true), '')::uuid
    and run.project_id = nullif(current_setting('app.report_project_id', true), '')::uuid
    and run.lease_owner = current_setting('app.worker_id', true)
    and run.lease_token = nullif(current_setting('app.lease_token', true), '')::uuid
    and run.lease_expires_at > transaction_timestamp()
  limit 1
$$;


ALTER FUNCTION "public"."current_report_worker_project_id"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."design_briefs_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_operation_id uuid;
begin
  begin
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;
  v_operation_id := coalesce(v_operation_id, gen_random_uuid());

  perform public.append_domain_event(
    p_dedupe_key => 'design-brief:' || new.project_id::text || ':' || v_operation_id::text,
    p_event_type => 'design_brief.changed.v1',
    p_scope_kind => 'project',
    p_project_id => new.project_id,
    p_organization_id => null,
    p_tenant_org_id => new.org_id,
    p_subject_user_id => null,
    p_aggregate_type => 'design-brief',
    p_aggregate_id => new.project_id,
    p_actor_user_id => auth.uid(),
    p_operation_id => v_operation_id,
    p_occurred_at => new.updated_at,
    p_payload => jsonb_build_object(
      'project_id', new.project_id,
      'updated_at', new.updated_at
    )
  );
  return new;
end;
$$;


ALTER FUNCTION "public"."design_briefs_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."domain_event_outbox_serialize_revision"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform pg_advisory_xact_lock(hashtextextended(
    'domain-event:' || new.aggregate_type || ':' || new.aggregate_id::text,
    0
  ));

  select coalesce(max(event.aggregate_revision), 0) + 1
    into new.aggregate_revision
  from public.domain_event_outbox as event
  where event.aggregate_type = new.aggregate_type
    and event.aggregate_id = new.aggregate_id;

  return new;
end;
$$;


ALTER FUNCTION "public"."domain_event_outbox_serialize_revision"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fai_children_advance_aggregate_version"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_report_id uuid;
begin
  if tg_table_name = 'fai_characteristics' then
    v_report_id := coalesce(new.report_id, old.report_id);
  else
    select characteristic.report_id into v_report_id
    from public.fai_characteristics as characteristic
    where characteristic.id = coalesce(new.characteristic_id, old.characteristic_id);
  end if;

  if v_report_id is not null then
    update public.fai_reports
    set aggregate_version = aggregate_version + 1
    where id = v_report_id;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."fai_children_advance_aggregate_version"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fai_reports_advance_aggregate_version"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  -- The aggregate clock is database-owned during coexistence too. Legacy
  -- authenticated writers may update report fields, but cannot forge, lower,
  -- or skip the version used by HTTP If-Match commands.
  new.aggregate_version := old.aggregate_version + 1;
  return new;
end;
$$;


ALTER FUNCTION "public"."fai_reports_advance_aggregate_version"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fai_reports_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_operation_id uuid;
begin
  begin
    v_operation_id :=
      nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;

  perform public.append_domain_event(
    p_dedupe_key =>
      'fai-report:' || new.id::text || ':revision:' ||
      new.aggregate_version::text,
    p_event_type => 'fai.report.changed.v1',
    p_scope_kind => 'project',
    p_project_id => new.project_id,
    p_organization_id => null,
    p_tenant_org_id => new.org_id,
    p_subject_user_id => null,
    p_aggregate_type => 'fai_report',
    p_aggregate_id => new.id,
    p_actor_user_id => coalesce(auth.uid(), new.created_by),
    p_operation_id => coalesce(v_operation_id, gen_random_uuid()),
    p_occurred_at => coalesce(new.updated_at, new.created_at, clock_timestamp()),
    p_payload => jsonb_build_object(
      'report_id', new.id,
      'aggregate_version', new.aggregate_version,
      'status', new.status,
      'change_kind', lower(tg_op)
    )
  );
  return new;
end;
$$;


ALTER FUNCTION "public"."fai_reports_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."file_upload_rows_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_actor_id uuid := coalesce((select auth.uid()), (v_row ->> 'actor_user_id')::uuid);
  v_project_id uuid;
  v_event_type text;
  v_scope_kind text;
  v_aggregate_type text;
  v_aggregate_id uuid;
  v_payload jsonb;
begin
  if tg_table_name = 'project_drafts' then
    v_event_type := 'project-draft.changed.v1';
    v_scope_kind := 'self';
    v_aggregate_type := 'project-draft';
    v_aggregate_id := (v_row ->> 'id')::uuid;
    v_payload := jsonb_build_object('draft_id', v_aggregate_id, 'change_kind', lower(tg_op));
  elsif tg_table_name = 'project_draft_files' then
    v_event_type := 'project-draft.changed.v1';
    v_scope_kind := 'self';
    v_aggregate_type := 'project-draft';
    v_aggregate_id := (v_row ->> 'draft_id')::uuid;
    v_payload := jsonb_build_object('draft_id', v_aggregate_id, 'change_kind', 'file.' || lower(tg_op));
  elsif tg_table_name = 'file_upload_reservations' then
    v_event_type := case when v_row ->> 'project_id' is null
      then 'draft-upload.changed.v1' else 'file-upload.changed.v1' end;
    v_scope_kind := case when v_row ->> 'project_id' is null then 'self' else 'project' end;
    v_project_id := nullif(v_row ->> 'project_id', '')::uuid;
    v_aggregate_type := 'file-upload';
    v_aggregate_id := (v_row ->> 'id')::uuid;
    v_payload := jsonb_build_object(
      'reservation_id', v_aggregate_id,
      'owner_kind', v_row ->> 'owner_kind',
      'state', v_row ->> 'state'
    );
  elsif tg_table_name = 'files' then
    v_event_type := 'project-file.changed.v1';
    v_scope_kind := 'project';
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_aggregate_type := 'file';
    v_aggregate_id := (v_row ->> 'id')::uuid;
    v_payload := jsonb_build_object(
      'file_id', v_aggregate_id,
      'file_version_id', nullif(v_row ->> 'current_version_id', '')::uuid,
      'change_kind', lower(tg_op)
    );
  else
    select file.project_id into v_project_id
    from public.files as file where file.id = (v_row ->> 'file_id')::uuid;
    if v_project_id is null then return case when tg_op = 'DELETE' then old else new end; end if;
    v_event_type := 'project-file.changed.v1';
    v_scope_kind := 'project';
    v_aggregate_type := 'file';
    v_aggregate_id := (v_row ->> 'file_id')::uuid;
    v_payload := jsonb_build_object(
      'file_id', v_aggregate_id,
      'file_version_id', (v_row ->> 'id')::uuid,
      'change_kind', 'version.' || lower(tg_op)
    );
  end if;

  perform public.append_domain_event(
    -- One transaction can legitimately touch the same aggregate more than
    -- once (for example insert v1, then point files.current_version_id at it).
    -- Keep identical retries deduped while allowing distinct payloads through.
    p_dedupe_key => 'file-runtime:' || tg_table_name || ':' || lower(tg_op)
      || ':' || v_aggregate_id::text || ':' || txid_current()::text
      || ':' || md5(v_payload::text),
    p_event_type => v_event_type,
    p_scope_kind => v_scope_kind,
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => (v_row ->> 'org_id')::uuid,
    p_subject_user_id => case when v_scope_kind = 'self' then v_actor_id else null end,
    p_aggregate_type => v_aggregate_type,
    p_aggregate_id => v_aggregate_id,
    p_actor_user_id => v_actor_id,
    p_operation_id => coalesce(
      nullif(current_setting('request.operation_id', true), '')::uuid,
      gen_random_uuid()
    ),
    p_occurred_at => clock_timestamp(),
    p_payload => v_payload
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;


ALTER FUNCTION "public"."file_upload_rows_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_deleted_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  delete from public.profiles where id = old.id;
  return old;
end;
$$;


ALTER FUNCTION "public"."handle_deleted_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = excluded.full_name,
        avatar_url = excluded.avatar_url,
        updated_at = now();

  return new;
end;
$$;


ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."mark_review_session_in_review_on_feedback"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if new.review_session_id is not null then
    update review_sessions rs
      set status = 'in_review',
          updated_at = now()
    where rs.id = new.review_session_id
      and rs.status = 'open'
      and not exists (
        select 1 from review_decisions rd where rd.review_session_id = rs.id
      );
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."mark_review_session_in_review_on_feedback"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."org_members_reconcile_project_member_kind"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  update public.project_members pm
  set kind = public.project_membership_kind(pm.project_id, pm.user_id)
  from public.projects project
  where project.id = pm.project_id
    and (
      (tg_op in ('INSERT', 'UPDATE') and project.org_id = new.org_id and pm.user_id = new.user_id)
      or (tg_op in ('DELETE', 'UPDATE') and project.org_id = old.org_id and pm.user_id = old.user_id)
    )
    and pm.kind is distinct from public.project_membership_kind(pm.project_id, pm.user_id);
  return null;
end;
$$;


ALTER FUNCTION "public"."org_members_reconcile_project_member_kind"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."part_version_nodes_purge_open_reviews"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_open_session_ids uuid[] := array[]::uuid[];
begin
  -- Detach first so review_sessions_release_node_on_delete sees a null link.
  -- Deleting a still-linked session from this BEFORE trigger would make that
  -- nested trigger update the very node tuple the outer DELETE is removing,
  -- which PostgreSQL rejects as a self-modified tuple.
  with detached as (
    update public.review_sessions
    set part_version_node_id = null
    where part_version_node_id = old.id
      and not exists (
        select 1
        from public.review_decisions decision
        where decision.review_session_id = review_sessions.id
      )
    returning id
  )
  select coalesce(array_agg(id), array[]::uuid[])
    into v_open_session_ids
  from detached;

  delete from public.review_sessions
  where id = any(v_open_session_ids);
  return old;
end;
$$;


ALTER FUNCTION "public"."part_version_nodes_purge_open_reviews"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_closed_review_assignee_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from review_sessions where id = old.session_id) then
    return old;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    perform assert_review_session_accepts_participant_mutations(old.session_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform assert_review_session_accepts_participant_mutations(new.session_id);
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."prevent_closed_review_assignee_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_duplicate_revision_set_file_lineage"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_file_id uuid;
  v_conflict_id uuid;
begin
  select fv.file_id into v_file_id
  from file_versions fv
  where fv.id = new.file_version_id;

  if v_file_id is null then
    return new;
  end if;

  select rsf.id into v_conflict_id
  from revision_set_files rsf
  join file_versions fv on fv.id = rsf.file_version_id
  where rsf.revision_set_id = new.revision_set_id
    and fv.file_id = v_file_id
    and rsf.id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
  limit 1;

  if v_conflict_id is not null then
    raise exception 'This submission already includes a version of this file. Replace the existing member instead.';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."prevent_duplicate_revision_set_file_lineage"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_in_review_revision_set_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if new.project_id is distinct from old.project_id
    or new.label is distinct from old.label
    or new.notes is distinct from old.notes
    or new.status is distinct from old.status
    or new.primary_file_version_id is distinct from old.primary_file_version_id
    or new.created_by is distinct from old.created_by then
    perform assert_revision_set_accepts_member_mutations(old.id);
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."prevent_in_review_revision_set_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_project_audit_event_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from projects where id = old.project_id)
      or not exists (select 1 from organizations where id = old.org_id)
    then
      return old;
    end if;
    if session_user = 'organization_eraser'
      and current_setting('app.organization_erasure_org_id', true) = old.org_id::text
      and nullif(
        current_setting('app.organization_erasure_operation_id', true), ''
      ) is not null
    then
      return old;
    end if;
  end if;
  raise exception 'Canonical project audit events are append-only';
end;
$$;


ALTER FUNCTION "public"."prevent_project_audit_event_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_review_session_structural_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if nullif(current_setting('request.project_delete_audit_detach', true), '') is not null
    and (
      new.project_id is not distinct from old.project_id
      or (old.project_id is not null and new.project_id is null)
    )
    and (
      new.revision_set_id is not distinct from old.revision_set_id
      or (old.revision_set_id is not null and new.revision_set_id is null)
    )
    and (
      new.file_version_id is not distinct from old.file_version_id
      or (old.file_version_id is not null and new.file_version_id is null)
    )
    and new.created_by is not distinct from old.created_by
    and exists (
      select 1
      from public.review_decisions as decision
      where decision.review_session_id = old.id
    )
  then
    return new;
  end if;

  if new.project_id is distinct from old.project_id
    or new.revision_set_id is distinct from old.revision_set_id
    or new.file_version_id is distinct from old.file_version_id
    or new.created_by is distinct from old.created_by
  then
    raise exception 'Review session lineage fields are immutable';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."prevent_review_session_structural_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_succeeded_report_run_payload_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from projects where id = old.project_id) then
      return old;
    end if;

    if old.status = 'succeeded' or (old.status = 'failed' and old.payload_hash is not null) then
      raise exception 'Terminal report payload snapshots are immutable';
    end if;

    return old;
  end if;

  if old.status = 'succeeded' and (
    new.status is distinct from old.status
    or new.snapshot_at is distinct from old.snapshot_at
    or new.payload_version is distinct from old.payload_version
    or new.payload_json is distinct from old.payload_json
    or new.payload_hash is distinct from old.payload_hash
    or new.prompt_version is distinct from old.prompt_version
    or new.model_name is distinct from old.model_name
    or new.result_json is distinct from old.result_json
    or new.result_markdown is distinct from old.result_markdown
    or new.completed_at is distinct from old.completed_at
  ) then
    raise exception 'Succeeded report payload/result snapshots are immutable';
  end if;

  if old.status = 'failed' and old.payload_hash is not null and (
    new.snapshot_at is distinct from old.snapshot_at
    or new.payload_version is distinct from old.payload_version
    or new.payload_json is distinct from old.payload_json
    or new.payload_hash is distinct from old.payload_hash
  ) then
    raise exception 'Failed report deterministic payload snapshots are immutable';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."prevent_succeeded_report_run_payload_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") RETURNS "uuid"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT file.project_id
  FROM public.file_versions AS version
  JOIN public.files AS file
    ON file.org_id = version.org_id
   AND file.id = version.file_id
  WHERE version.id = p_file_version_id
    AND (
      session_user IN ('processing_worker', 'assembly_worker', 'report_worker', 'event_dispatcher')
      OR private.tenant_context_allows(version.org_id)
    )
$$;


ALTER FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."processing_jobs_emit_domain_events"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_project_id uuid;
  v_kinds jsonb;
begin
  select file.project_id
    into v_project_id
  from public.file_versions version
  join public.files file on file.id = version.file_id
  where version.id = new.file_version_id;

  if v_project_id is null then
    raise exception 'Processing job has no project scope';
  end if;

  if tg_op = 'INSERT' and new.status = 'queued' then
    perform public.append_domain_event(
      p_dedupe_key => 'processing-job:' || new.id::text || ':queued',
      p_event_type => 'processing.job-queued.v1',
      p_scope_kind => 'project',
      p_project_id => v_project_id,
      p_organization_id => null,
      p_tenant_org_id => new.org_id,
      p_subject_user_id => null,
      p_aggregate_type => 'processing_job',
      p_aggregate_id => new.id,
      p_actor_user_id => new.requested_by_user_id,
      p_operation_id => new.operation_id,
      p_occurred_at => new.created_at,
      p_payload => jsonb_build_object(
        'job_id', new.id,
        'file_version_id', new.file_version_id,
        'status', new.status
      )
    );
  elsif tg_op = 'UPDATE' and old.status is distinct from new.status then
    perform public.append_domain_event(
      p_dedupe_key => 'processing-job:' || new.id::text || ':status:'
        || new.status::text || ':' || new.attempt_count::text,
      p_event_type => 'processing.job-status-changed.v1',
      p_scope_kind => 'project',
      p_project_id => v_project_id,
      p_organization_id => null,
      p_tenant_org_id => new.org_id,
      p_subject_user_id => null,
      p_aggregate_type => 'processing_job',
      p_aggregate_id => new.id,
      p_actor_user_id => new.requested_by_user_id,
      p_operation_id => new.operation_id,
      p_occurred_at => new.updated_at,
      p_payload => jsonb_build_object(
        'job_id', new.id,
        'file_version_id', new.file_version_id,
        'status', new.status
      )
    );

    if new.status = 'ready' then
      select coalesce(jsonb_agg(artifact.kind order by artifact.kind), '[]'::jsonb)
        into v_kinds
      from public.processing_artifacts artifact
      where artifact.file_version_id = new.file_version_id
        and artifact.produced_by_job_id = new.id;

      perform public.append_domain_event(
        p_dedupe_key => 'processing-job:' || new.id::text || ':artifacts-ready',
        p_event_type => 'processing.artifacts-ready.v1',
        p_scope_kind => 'project',
        p_project_id => v_project_id,
        p_organization_id => null,
        p_tenant_org_id => new.org_id,
        p_subject_user_id => null,
        p_aggregate_type => 'processing_job',
        p_aggregate_id => new.id,
        p_actor_user_id => new.requested_by_user_id,
        p_operation_id => new.operation_id,
        p_occurred_at => new.updated_at,
        p_payload => jsonb_build_object(
          'job_id', new.id,
          'file_version_id', new.file_version_id,
          'kinds', v_kinds
        )
      );
    end if;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."processing_jobs_emit_domain_events"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."processing_resolve_artifact_scope"("p_artifact_id" "uuid") RETURNS TABLE("artifact_id" "uuid", "file_version_id" "uuid", "project_id" "uuid", "storage_path" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if session_user <> 'app_runtime' then
    raise insufficient_privilege using message = 'Backend runtime session required';
  end if;
  return query
  select artifact.id, artifact.file_version_id, file.project_id, artifact.storage_path
  from public.processing_artifacts artifact
  join public.file_versions version on version.id = artifact.file_version_id
  join public.files file on file.id = version.file_id
  where artifact.id = p_artifact_id;
end;
$$;


ALTER FUNCTION "public"."processing_resolve_artifact_scope"("p_artifact_id" "uuid") OWNER TO "app_request_executor";


CREATE OR REPLACE FUNCTION "public"."processing_resolve_job_scope"("p_job_id" "uuid") RETURNS TABLE("job_id" "uuid", "file_version_id" "uuid", "project_id" "uuid")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if session_user <> 'app_runtime' then
    raise insufficient_privilege using message = 'Backend runtime session required';
  end if;
  return query
  select job.id, job.file_version_id, file.project_id
  from public.processing_jobs job
  join public.file_versions version on version.id = job.file_version_id
  join public.files file on file.id = version.file_id
  where job.id = p_job_id;
end;
$$;


ALTER FUNCTION "public"."processing_resolve_job_scope"("p_job_id" "uuid") OWNER TO "app_request_executor";


CREATE OR REPLACE FUNCTION "public"."processing_resolve_source"("p_file_version_id" "uuid") RETURNS TABLE("file_version_id" "uuid", "file_id" "uuid", "project_id" "uuid", "storage_path" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if session_user <> 'app_runtime' then
    raise insufficient_privilege using message = 'Backend runtime session required';
  end if;
  return query
  select version.id, file.id, file.project_id, version.storage_path
  from public.file_versions version
  join public.files file on file.id = version.file_id
  where version.id = p_file_version_id;
end;
$$;


ALTER FUNCTION "public"."processing_resolve_source"("p_file_version_id" "uuid") OWNER TO "app_request_executor";


CREATE OR REPLACE FUNCTION "public"."project_members_derive_kind"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  new.kind := public.project_membership_kind(new.project_id, new.user_id);
  return new;
end;
$$;


ALTER FUNCTION "public"."project_members_derive_kind"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."project_membership_kind"("p_project_id" "uuid", "p_user_id" "uuid") RETURNS "public"."participant_kind"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select case
    when exists (
      select 1
      from public.projects project
      join public.org_members om
        on om.org_id = project.org_id
       and om.user_id = p_user_id
      where project.id = p_project_id
    ) then 'internal'::public.participant_kind
    else 'external'::public.participant_kind
  end;
$$;


ALTER FUNCTION "public"."project_membership_kind"("p_project_id" "uuid", "p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."queue_thread_attachment_deletion"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_project_id uuid;
begin
  select thread.project_id
    into v_project_id
  from public.threads as thread
  where thread.id = old.thread_id;

  if v_project_id is null then
    v_project_id := split_part(old.storage_path, '/', 2)::uuid;
  end if;

  insert into public.thread_attachment_deletions (
    org_id,
    attachment_id,
    project_id,
    thread_id,
    storage_path,
    size_bytes,
    uploaded_by,
    requested_by
  ) values (
    old.org_id,
    old.id,
    v_project_id,
    old.thread_id,
    old.storage_path,
    old.size_bytes,
    old.uploaded_by,
    coalesce((select auth.uid()), old.uploaded_by)
  )
  on conflict on constraint thread_attachment_deletions_storage_path_key do update
  set attachment_id = excluded.attachment_id,
      project_id = excluded.project_id,
      thread_id = excluded.thread_id,
      size_bytes = excluded.size_bytes,
      uploaded_by = excluded.uploaded_by,
      requested_by = coalesce(
        public.thread_attachment_deletions.requested_by,
        excluded.requested_by
      ),
      completed_at = null;

  return old;
end;
$$;


ALTER FUNCTION "public"."queue_thread_attachment_deletion"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."report_runs_advance_revision"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  if old.status is distinct from new.status and new.revision = old.revision then
    new.revision := old.revision + 1;
  end if;
  return new;
end
$$;


ALTER FUNCTION "public"."report_runs_advance_revision"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."report_runs_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if tg_op = 'UPDATE' and old.status is not distinct from new.status then
    return new;
  end if;
  perform public.append_domain_event(
    p_dedupe_key => 'report-run:' || new.id::text || ':revision:' || new.revision::text,
    p_event_type => 'report.run.changed.v1',
    p_scope_kind => 'project',
    p_project_id => new.project_id,
    p_organization_id => null,
    p_tenant_org_id => new.org_id,
    p_subject_user_id => null,
    p_aggregate_type => 'report_run',
    p_aggregate_id => new.id,
    p_actor_user_id => new.requested_by_user_id,
    p_operation_id => new.operation_id,
    p_occurred_at => coalesce(new.completed_at, new.started_at, new.created_at),
    p_payload => jsonb_build_object(
      'report_run_id', new.id,
      'status', new.status,
      'revision', new.revision,
      'error_code', new.error_code
    )
  );
  return new;
end;
$$;


ALTER FUNCTION "public"."report_runs_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."review_apply_node_transition"("p_node_id" "uuid", "p_target" "public"."part_version_node_status") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_node part_version_nodes;
begin
  if p_node_id is null then
    return;
  end if;

  select * into v_node from part_version_nodes where id = p_node_id for update;
  if v_node.id is null or v_node.status = 'deleted' then
    return;
  end if;

  if p_target = 'in_review' then
    if v_node.status = 'in_work' then
      update part_version_nodes set status = 'in_review' where id = v_node.id;
    end if;
  elsif p_target = 'released' then
    if v_node.status = 'in_review' then
      if v_node.type = 'revision' then
        update part_version_nodes set status = 'released' where id = v_node.id;
      else
        update part_version_nodes set status = 'in_work' where id = v_node.id;
      end if;
    end if;
  elsif p_target = 'in_work' then
    if v_node.status = 'in_review' then
      update part_version_nodes set status = 'in_work' where id = v_node.id;
    end if;
  end if;
end;
$$;


ALTER FUNCTION "public"."review_apply_node_transition"("p_node_id" "uuid", "p_target" "public"."part_version_node_status") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."review_rows_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_review_id uuid;
  v_revision_set_id uuid;
  v_project_id uuid;
  v_aggregate_type text;
  v_aggregate_id uuid;
  v_event_type text;
  v_payload jsonb;
  v_row_id text;
  v_operation_id uuid;
begin
  if tg_table_name = 'review_sessions' then
    v_review_id := (v_row ->> 'id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text;
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'state', v_row ->> 'status',
      'change_kind', lower(tg_op)
    );
  elsif tg_table_name = 'review_session_assignees' then
    v_review_id := (v_row ->> 'session_id')::uuid;
    select session.project_id into v_project_id
    from public.review_sessions as session where session.id = v_review_id;
    if v_project_id is null then return case when tg_op = 'DELETE' then old else new end; end if;
    v_event_type := 'review-participant.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text || ':' || (v_row ->> 'user_id');
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'user_id', (v_row ->> 'user_id')::uuid,
      'change_kind', lower(tg_op)
    );
  elsif tg_table_name = 'review_decisions' then
    v_review_id := (v_row ->> 'review_session_id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review-decision.finalized.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_row ->> 'id';
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'decision_id', (v_row ->> 'id')::uuid,
      'outcome', v_row ->> 'outcome'
    );
  elsif tg_table_name in ('phases', 'sub_phases', 'gate_requirements') then
    if tg_table_name = 'phases' then
      v_project_id := (v_row ->> 'project_id')::uuid;
    elsif tg_table_name = 'sub_phases' then
      select phase.project_id into v_project_id
      from public.phases as phase
      where phase.id = (v_row ->> 'phase_id')::uuid;
    else
      select phase.project_id into v_project_id
      from public.sub_phases as sub_phase
      join public.phases as phase on phase.id = sub_phase.phase_id
      where sub_phase.id = (v_row ->> 'sub_phase_id')::uuid;
    end if;
    if v_project_id is null then return case when tg_op = 'DELETE' then old else new end; end if;
    v_event_type := 'review-configuration.changed.v1';
    v_aggregate_type := 'review-configuration';
    v_aggregate_id := v_project_id;
    v_row_id := tg_table_name || ':' || (v_row ->> 'id');
    v_payload := jsonb_build_object(
      'project_id', v_project_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    );
  else
    v_revision_set_id := case when tg_table_name = 'revision_sets'
      then (v_row ->> 'id')::uuid else (v_row ->> 'revision_set_id')::uuid end;
    if tg_table_name = 'revision_sets' then
      v_project_id := (v_row ->> 'project_id')::uuid;
    else
      select revision_set.project_id into v_project_id
      from public.revision_sets as revision_set where revision_set.id = v_revision_set_id;
    end if;
    if v_project_id is null then return case when tg_op = 'DELETE' then old else new end; end if;
    v_event_type := 'revision-set.changed.v1';
    v_aggregate_type := 'revision-set';
    v_aggregate_id := v_revision_set_id;
    v_row_id := coalesce(v_row ->> 'id', v_revision_set_id::text);
    v_payload := jsonb_build_object(
      'revision_set_id', v_revision_set_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    );
  end if;

  begin
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;
  v_operation_id := coalesce(v_operation_id, gen_random_uuid());

  perform public.append_domain_event(
    p_dedupe_key => 'review-runtime:' || tg_table_name || ':' || lower(tg_op)
      || ':' || v_row_id || ':' || txid_current()::text
      || ':' || encode(extensions.digest(convert_to(v_payload::text, 'utf8'), 'sha256'), 'hex'),
    p_event_type => v_event_type,
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => (v_row ->> 'org_id')::uuid,
    p_subject_user_id => null,
    p_aggregate_type => v_aggregate_type,
    p_aggregate_id => v_aggregate_id,
    p_actor_user_id => (select auth.uid()),
    p_operation_id => v_operation_id,
    p_occurred_at => coalesce(
      (v_row ->> 'updated_at')::timestamptz,
      (v_row ->> 'created_at')::timestamptz,
      (v_row ->> 'decided_at')::timestamptz,
      clock_timestamp()
    ),
    p_payload => v_payload
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;


ALTER FUNCTION "public"."review_rows_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."review_session_accepts_participant_mutations"("p_review_session_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists (
    select 1
    from review_sessions rs
    where rs.id = p_review_session_id
      and rs.status <> 'closed'
      and not exists (
        select 1
        from review_decisions rd
        where rd.review_session_id = rs.id
      )
  );
$$;


ALTER FUNCTION "public"."review_session_accepts_participant_mutations"("p_review_session_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."review_session_accepts_participant_mutations"("p_review_session_id" "uuid") IS 'Lifecycle choke point for review participants: direct assignee changes and review-linked invite acceptance must reject closed or finalized review sessions through this helper.';



CREATE OR REPLACE FUNCTION "public"."review_sessions_release_node_on_delete"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if old.part_version_node_id is not null then
    perform public.review_apply_node_transition(old.part_version_node_id, 'in_work');
  end if;
  return old;
end;
$$;


ALTER FUNCTION "public"."review_sessions_release_node_on_delete"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select not exists (
    select 1
    from public.review_sessions session
    where session.revision_set_id = p_revision_set_id
  );
$$;


ALTER FUNCTION "public"."revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  new.updated_at := now();
  return new;
end;
$$;


ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."snapshot_project_actor_context"("p_project_id" "uuid", "p_actor_user_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_project projects;
  v_context jsonb;
begin
  select * into v_project
  from projects
  where id = p_project_id;

  if p_actor_user_id is null then
    select jsonb_build_object(
      'actor_user_id', null,
      'actor_display_name', 'Kyumi system',
      'actor_project_role_key', null,
      'actor_org_role_key', null,
      'actor_kind', 'system',
      'actor_org_id', v_project.org_id,
      'actor_org_name', org.name,
      'snapshot_source', 'system'
    ) into v_context
    from organizations org
    where org.id = v_project.org_id;

    return coalesce(v_context, jsonb_build_object(
      'actor_user_id', null,
      'actor_display_name', 'Kyumi system',
      'actor_project_role_key', null,
      'actor_org_role_key', null,
      'actor_kind', 'system',
      'actor_org_id', null,
      'actor_org_name', null,
      'snapshot_source', 'system'
    ));
  end if;

  select jsonb_build_object(
    'actor_user_id', p_actor_user_id,
    'actor_display_name', coalesce(nullif(trim(p.full_name), ''), nullif(trim(p.email), ''), p_actor_user_id::text),
    'actor_project_role_key', pm.role_key,
    'actor_org_role_key', om.role_key,
    'actor_kind', pm.kind::text,
    'actor_org_id', v_project.org_id,
    'actor_org_name', org.name,
    'profile_email', p.email,
    'snapshot_source', 'current_membership'
  ) into v_context
  from profiles p
  left join project_members pm
    on pm.project_id = p_project_id
   and pm.user_id = p_actor_user_id
  left join org_members om
    on om.org_id = v_project.org_id
   and om.user_id = p_actor_user_id
  left join organizations org
    on org.id = v_project.org_id
  where p.id = p_actor_user_id;

  return coalesce(v_context, jsonb_build_object(
    'actor_user_id', p_actor_user_id,
    'actor_display_name', p_actor_user_id::text,
    'actor_project_role_key', null,
    'actor_org_role_key', null,
    'actor_kind', null,
    'actor_org_id', v_project.org_id,
    'actor_org_name', null,
    'snapshot_source', 'missing_profile'
  ));
end;
$$;


ALTER FUNCTION "public"."snapshot_project_actor_context"("p_project_id" "uuid", "p_actor_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_dfm_detail_status_from_thread"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  update public.dfm_thread_details
  set workflow_status = new.status,
      updated_at = now()
  where thread_id = new.id
    and workflow_status is distinct from new.status;

  return new;
end;
$$;


ALTER FUNCTION "public"."sync_dfm_detail_status_from_thread"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_thread_status_from_dfm_detail"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  update public.threads
  set status = new.workflow_status,
      updated_at = now()
  where id = new.thread_id
    and status is distinct from new.workflow_status;

  return new;
end;
$$;


ALTER FUNCTION "public"."sync_thread_status_from_dfm_detail"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."thread_attachment_deletions_capture_operation"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  update public.thread_attachment_deletions as deletion
  set client_operation_id = old.client_operation_id
  where deletion.attachment_id = old.id
    and deletion.client_operation_id is null;
  return old;
end;
$$;


ALTER FUNCTION "public"."thread_attachment_deletions_capture_operation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."thread_attachments_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_row public.thread_attachments;
  v_project_id uuid;
  v_state text;
  v_operation_id uuid;
begin
  if tg_op = 'UPDATE' then
    if old.status = new.status or new.status <> 'ready' then return new; end if;
    v_row := new;
    v_state := 'ready';
  elsif tg_op = 'DELETE' then
    if old.status <> 'ready' then return old; end if;
    v_row := old;
    v_state := 'deleted';
  else
    return new;
  end if;

  select thread.project_id into v_project_id
  from public.threads as thread where thread.id = v_row.thread_id;
  if v_project_id is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  begin
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;
  v_operation_id := coalesce(v_operation_id, v_row.client_operation_id, gen_random_uuid());

  perform public.append_domain_event(
    p_dedupe_key => 'thread-attachment:' || v_row.id::text || ':' || v_state || ':' || txid_current()::text,
    p_event_type => 'thread-attachment.changed.v1',
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => v_row.org_id,
    p_subject_user_id => null,
    p_aggregate_type => 'thread',
    p_aggregate_id => v_row.thread_id,
    p_actor_user_id => (select auth.uid()),
    p_operation_id => v_operation_id,
    p_occurred_at => coalesce(v_row.ready_at, v_row.created_at, clock_timestamp()),
    p_payload => jsonb_build_object(
      'thread_id', v_row.thread_id,
      'attachment_id', v_row.id,
      'state', v_state
    )
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;


ALTER FUNCTION "public"."thread_attachments_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."thread_title_changes_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_operation_id uuid;
begin
  begin
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;

  perform public.append_domain_event(
    p_dedupe_key => 'thread-title-change:' || new.id::text,
    p_event_type => 'thread.title-renamed.v1',
    p_scope_kind => 'project',
    p_project_id => new.project_id,
    p_organization_id => null,
    p_tenant_org_id => new.org_id,
    p_subject_user_id => null,
    p_aggregate_type => 'thread',
    p_aggregate_id => new.thread_id,
    p_actor_user_id => new.changed_by,
    p_operation_id => coalesce(v_operation_id, gen_random_uuid()),
    p_occurred_at => new.changed_at,
    p_payload => jsonb_build_object(
      'thread_id', new.thread_id,
      'changed', true
    )
  );
  return new;
end;
$$;


ALTER FUNCTION "public"."thread_title_changes_emit_domain_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_annotation_file_version_project"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
declare
  v_project_id uuid;
begin
  -- Resolve project_id from parent thread
  select t.project_id into v_project_id
  from threads t
  where t.id = new.thread_id;

  if v_project_id is null then
    raise exception 'Thread not found';
  end if;

  if new.file_version_id is not null then
    if not exists (
      select 1
      from file_versions fv
      join files f on f.id = fv.file_id
      where fv.id = new.file_version_id
        and f.project_id = v_project_id
    ) then
      raise exception 'File version does not belong to this project';
    end if;
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_annotation_file_version_project"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_freehand_annotation_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_thread_file_version_id uuid;
begin
  if new.shape <> 'freehand' then
    return new;
  end if;

  if not private.is_valid_thread_markup_geometry(new.geometry) then
    raise exception 'Invalid freehand markup geometry';
  end if;

  select thread.file_version_id
  into v_thread_file_version_id
  from public.threads as thread
  where thread.id = new.thread_id;

  if v_thread_file_version_id is null then
    raise exception 'Freehand markup requires a thread with a file version';
  end if;

  if new.file_version_id is distinct from v_thread_file_version_id then
    raise exception 'Freehand markup file version must match its thread';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_freehand_annotation_scope"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_review_session_submission_membership"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  if new.revision_set_id is null or new.file_version_id is null then
    return new;
  end if;

  if not exists (
    select 1
    from revision_set_files rsf
    where rsf.revision_set_id = new.revision_set_id
      and rsf.file_version_id = new.file_version_id
  ) then
    raise exception 'Review session file version must belong to the selected submission';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_review_session_submission_membership"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_review_thread_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
declare
  v_session record;
begin
  if new.review_session_id is null then
    return new;
  end if;

  select rs.id, rs.project_id, rs.file_version_id, rs.revision_set_id
    into v_session
  from review_sessions rs
  where rs.id = new.review_session_id;

  if v_session.id is null then
    raise exception 'Review session not found';
  end if;

  if new.project_id <> v_session.project_id then
    raise exception 'Review feedback project must match the review session project';
  end if;

  if new.file_version_id is null then
    raise exception 'Review feedback must reference a file version';
  end if;

  if v_session.revision_set_id is not null then
    if not exists (
      select 1
      from revision_set_files rsf
      where rsf.revision_set_id = v_session.revision_set_id
        and rsf.file_version_id = new.file_version_id
    ) then
      raise exception 'Review feedback file version must belong to the review submission package';
    end if;
  elsif new.file_version_id is distinct from v_session.file_version_id then
    raise exception 'Review feedback file version must match the review session primary file';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_review_thread_scope"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_thread_file_version_project"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
begin
  if new.file_version_id is not null then
    if not exists (
      select 1
      from file_versions fv
      join files f on f.id = fv.file_id
      where fv.id = new.file_version_id
        and f.project_id = new.project_id
    ) then
      raise exception 'File version does not belong to this project';
    end if;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_thread_file_version_project"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."version_graph_rows_emit_domain_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_graph_id uuid;
  v_file_id uuid;
  v_project_id uuid;
begin
  if tg_table_name = 'part_version_graphs' then
    v_graph_id := (v_row ->> 'id')::uuid;
    v_file_id := (v_row ->> 'file_id')::uuid;
  else
    v_graph_id := (v_row ->> 'graph_id')::uuid;
    select graph.file_id into v_file_id
    from public.part_version_graphs as graph where graph.id = v_graph_id;
  end if;
  if v_file_id is null then return case when tg_op = 'DELETE' then old else new end; end if;
  select file.project_id into v_project_id
  from public.files as file where file.id = v_file_id;
  if v_project_id is null then return case when tg_op = 'DELETE' then old else new end; end if;
  perform public.append_domain_event(
    p_dedupe_key => 'version-graph:' || tg_table_name || ':' || lower(tg_op)
      || ':' || v_graph_id::text || ':' || txid_current()::text,
    p_event_type => 'version-graph.changed.v1',
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => (v_row ->> 'org_id')::uuid,
    p_subject_user_id => null,
    p_aggregate_type => 'version-graph',
    p_aggregate_id => v_graph_id,
    p_actor_user_id => (select auth.uid()),
    p_operation_id => coalesce(
      nullif(current_setting('request.operation_id', true), '')::uuid,
      gen_random_uuid()
    ),
    p_occurred_at => clock_timestamp(),
    p_payload => jsonb_build_object(
      'graph_id', v_graph_id,
      'file_id', v_file_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    )
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;


ALTER FUNCTION "public"."version_graph_rows_emit_domain_event"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "private"."organization_erasure_operations" (
    "organization_id" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "fence_token" "uuid" NOT NULL,
    "phase" "text" DEFAULT 'requested'::"text" NOT NULL,
    "phase_revision" bigint DEFAULT 0 NOT NULL,
    "backup_clearance_hash" "text",
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    CONSTRAINT "organization_erasure_operations_backup_clearance_hash_check" CHECK ((("backup_clearance_hash" IS NULL) OR ("backup_clearance_hash" ~ '^[0-9a-f]{64}$'::"text"))),
    CONSTRAINT "organization_erasure_operations_phase_check" CHECK (("phase" = ANY (ARRAY['requested'::"text", 'quiesced'::"text", 'storage_pending'::"text", 'backup_pending'::"text", 'ready_to_finalize'::"text"]))),
    CONSTRAINT "organization_erasure_operations_phase_revision_check" CHECK (("phase_revision" >= 0))
);


ALTER TABLE "private"."organization_erasure_operations" OWNER TO "postgres";


COMMENT ON TABLE "private"."organization_erasure_operations" IS 'Ephemeral fence/checkpoint only; cascades away with the erased organization.';



CREATE TABLE IF NOT EXISTS "public"."annotations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "created_by" "uuid",
    "page_number" integer DEFAULT 1 NOT NULL,
    "shape" "public"."annotation_shape" DEFAULT 'pin'::"public"."annotation_shape" NOT NULL,
    "x_percent" numeric,
    "y_percent" numeric,
    "geometry" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."annotations" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."annotations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."assembly_extractions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "has_assembly_structure" boolean,
    "reason" "text",
    "schema" "text",
    "counts" "jsonb",
    "manifest_path" "text",
    "error_code" "text",
    "error_message" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "requested_by_user_id" "uuid",
    "operation_id" "uuid",
    "source_storage_path" "text",
    "attempt_count" integer DEFAULT 0 NOT NULL,
    "available_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "lease_owner" "text",
    "lease_token" "uuid",
    "lease_expires_at" timestamp with time zone,
    "heartbeat_at" timestamp with time zone,
    "generation" "uuid",
    "manifest_checksum" "text",
    "terminal_receipt" "jsonb",
    "started_at" timestamp with time zone,
    "completed_at" timestamp with time zone,
    "revision" bigint DEFAULT 0 NOT NULL,
    "org_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "input_manifest" "jsonb" NOT NULL,
    "input_manifest_hash" "text" NOT NULL,
    CONSTRAINT "assembly_extractions_attempt_count_check" CHECK (("attempt_count" >= 0)),
    CONSTRAINT "assembly_extractions_input_manifest_check" CHECK ((("jsonb_typeof"("input_manifest") = 'object'::"text") AND ("input_manifest_hash" ~ '^[0-9a-f]{64}$'::"text"))),
    CONSTRAINT "assembly_extractions_lease_shape" CHECK (((("lease_owner" IS NULL) AND ("lease_token" IS NULL) AND ("lease_expires_at" IS NULL)) OR (("lease_owner" IS NOT NULL) AND ("lease_token" IS NOT NULL) AND ("lease_expires_at" IS NOT NULL)))),
    CONSTRAINT "assembly_extractions_manifest_checksum_check" CHECK ((("manifest_checksum" IS NULL) OR ("manifest_checksum" ~ '^[0-9a-f]{64}$'::"text"))),
    CONSTRAINT "assembly_extractions_receipt_object" CHECK ((("terminal_receipt" IS NULL) OR (("jsonb_typeof"("terminal_receipt") = 'object'::"text") AND ("octet_length"(("terminal_receipt")::"text") <= 8192)))),
    CONSTRAINT "assembly_extractions_revision_check" CHECK (("revision" >= 0)),
    CONSTRAINT "assembly_extractions_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'running'::"text", 'ready'::"text", 'failed'::"text", 'skipped_flattened'::"text", 'skipped_unavailable'::"text"])))
);

ALTER TABLE ONLY "public"."assembly_extractions" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."assembly_extractions" OWNER TO "postgres";


COMMENT ON TABLE "public"."assembly_extractions" IS 'Per-file-version STEP assembly extraction: status, structured-vs-flattened verdict, counts, and the storage path of the versioned assembly manifest.';



COMMENT ON COLUMN "public"."assembly_extractions"."schema" IS 'Normalized STEP application protocol of the source file (AP203 / AP214 / AP242).';



COMMENT ON COLUMN "public"."assembly_extractions"."counts" IS 'jsonb: { components, instances, unique_geometries, manifest_bytes, skipped_components }.';



COMMENT ON COLUMN "public"."assembly_extractions"."input_manifest" IS 'Immutable backend-authorized source object and tenant/resource scope for every retry.';



CREATE TABLE IF NOT EXISTS "public"."collaboration_command_receipts" (
    "actor_user_id" "uuid" NOT NULL,
    "command_kind" "text" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "request_hash" "text" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "result" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "collaboration_command_receipts_command_kind_check" CHECK ((("char_length"("command_kind") >= 1) AND ("char_length"("command_kind") <= 80))),
    CONSTRAINT "collaboration_command_receipts_request_hash_check" CHECK (("request_hash" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "collaboration_command_receipts_result_check" CHECK (("jsonb_typeof"("result") = 'object'::"text"))
);

ALTER TABLE ONLY "public"."collaboration_command_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."collaboration_command_receipts" OWNER TO "postgres";


COMMENT ON TABLE "public"."collaboration_command_receipts" IS 'Private backend receipts for collaboration commands not already covered by a domain receipt table.';



CREATE TABLE IF NOT EXISTS "public"."deletion_operations" (
    "operation_id" "uuid" NOT NULL,
    "actor_user_id" "uuid" NOT NULL,
    "idempotency_key" "text" NOT NULL,
    "request_hash" "text" NOT NULL,
    "target_kind" "text" NOT NULL,
    "project_ids" "uuid"[] DEFAULT '{}'::"uuid"[] NOT NULL,
    "file_id" "uuid",
    "state" "text" NOT NULL,
    "result" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "deletion_operations_check" CHECK (((("target_kind" = 'file'::"text") AND ("file_id" IS NOT NULL) AND ("cardinality"("project_ids") = 1)) OR (("target_kind" = 'projects'::"text") AND ("file_id" IS NULL) AND (("cardinality"("project_ids") >= 1) AND ("cardinality"("project_ids") <= 100))))),
    CONSTRAINT "deletion_operations_idempotency_key_check" CHECK ((("char_length"("idempotency_key") >= 1) AND ("char_length"("idempotency_key") <= 128))),
    CONSTRAINT "deletion_operations_request_hash_check" CHECK (("request_hash" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "deletion_operations_result_check" CHECK (("jsonb_typeof"("result") = 'object'::"text")),
    CONSTRAINT "deletion_operations_state_check" CHECK (("state" = ANY (ARRAY['requested'::"text", 'relational_committed'::"text", 'object_cleanup_pending'::"text", 'completed'::"text", 'failed'::"text"]))),
    CONSTRAINT "deletion_operations_target_kind_check" CHECK (("target_kind" = ANY (ARRAY['file'::"text", 'projects'::"text"])))
);

ALTER TABLE ONLY "public"."deletion_operations" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."deletion_operations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."design_brief_operation_receipts" (
    "receipt_id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "actor_user_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "idempotency_key" "uuid" NOT NULL,
    "request_fingerprint" "text" NOT NULL,
    "response_payload" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "design_brief_receipt_fingerprint_shape" CHECK (("request_fingerprint" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "design_brief_receipt_response_object" CHECK (("jsonb_typeof"("response_payload") = 'object'::"text"))
);

ALTER TABLE ONLY "public"."design_brief_operation_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."design_brief_operation_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."design_briefs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "data" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "design_briefs_data_object_check" CHECK (("jsonb_typeof"("data") = 'object'::"text")),
    CONSTRAINT "design_briefs_data_size_check" CHECK (("octet_length"(("data")::"text") <= 65536))
);

ALTER TABLE ONLY "public"."design_briefs" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."design_briefs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dfm_thread_details" (
    "thread_id" "uuid" NOT NULL,
    "category" "public"."annotation_category" DEFAULT 'general'::"public"."annotation_category" NOT NULL,
    "location_label" "text" DEFAULT ''::"text" NOT NULL,
    "pin_number" integer,
    "workflow_status" "public"."thread_status" DEFAULT 'open'::"public"."thread_status" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "priority" "public"."issue_priority" DEFAULT 'medium'::"public"."issue_priority" NOT NULL,
    "tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "dfm_thread_details_tags_valid" CHECK ("private"."are_valid_dfm_tags"("tags"))
);

ALTER TABLE ONLY "public"."dfm_thread_details" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."dfm_thread_details" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dfm_thread_status_transition_receipts" (
    "created_by" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "status" "public"."thread_status" NOT NULL,
    "message_id" "uuid" NOT NULL,
    "message_body" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "dfm_status_transition_receipts_message_bounded" CHECK (("char_length"("message_body") <= 20000))
);

ALTER TABLE ONLY "public"."dfm_thread_status_transition_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."dfm_thread_status_transition_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."documents" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "file_version_id" "uuid",
    "file_name" "text" NOT NULL,
    "category" "public"."document_category" DEFAULT 'Engineering'::"public"."document_category" NOT NULL,
    "revision" "text",
    "uploaded_by" "uuid",
    "status" "public"."document_status" DEFAULT 'Draft'::"public"."document_status" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "storage_path" "text",
    "org_id" "uuid" NOT NULL,
    "upload_operation_id" "uuid",
    "upload_request_hash" "text",
    CONSTRAINT "documents_upload_identity_complete" CHECK (((("upload_operation_id" IS NULL) AND ("upload_request_hash" IS NULL)) OR (("upload_operation_id" IS NOT NULL) AND ("upload_request_hash" ~ '^[0-9a-f]{64}$'::"text") AND ("uploaded_by" IS NOT NULL))))
);

ALTER TABLE ONLY "public"."documents" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."documents" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."domain_event_catalog" (
    "event_type" "text" NOT NULL,
    "event_version" smallint NOT NULL,
    "scope_kind" "text" NOT NULL,
    "required_permission" "text",
    "payload_keys" "text"[] NOT NULL,
    "max_payload_bytes" integer NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "domain_event_catalog_event_version_check" CHECK (("event_version" > 0)),
    CONSTRAINT "domain_event_catalog_max_payload_bytes_check" CHECK ((("max_payload_bytes" >= 2) AND ("max_payload_bytes" <= 65536))),
    CONSTRAINT "domain_event_catalog_project_permission" CHECK ((("scope_kind" = 'project'::"text") = ("required_permission" IS NOT NULL))),
    CONSTRAINT "domain_event_catalog_scope_kind_check" CHECK (("scope_kind" = ANY (ARRAY['project'::"text", 'organization'::"text", 'self'::"text"])))
);


ALTER TABLE "public"."domain_event_catalog" OWNER TO "postgres";


COMMENT ON TABLE "public"."domain_event_catalog" IS 'Versioned, disclosure-safe event catalog. Payloads are invalidation facts rather than relation rows.';



CREATE TABLE IF NOT EXISTS "public"."domain_event_outbox" (
    "sequence" bigint NOT NULL,
    "event_id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "dedupe_key" "text" NOT NULL,
    "event_fingerprint" "text" NOT NULL,
    "event_type" "text" NOT NULL,
    "event_version" smallint NOT NULL,
    "scope_kind" "text" NOT NULL,
    "project_id" "uuid",
    "organization_id" "uuid",
    "subject_user_id" "uuid",
    "aggregate_type" "text" NOT NULL,
    "aggregate_id" "uuid" NOT NULL,
    "aggregate_revision" bigint NOT NULL,
    "actor_user_id" "uuid",
    "operation_id" "uuid" NOT NULL,
    "occurred_at" timestamp with time zone NOT NULL,
    "committed_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "payload" "jsonb" NOT NULL,
    "available_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "claim_owner" "text",
    "claimed_at" timestamp with time zone,
    "lease_expires_at" timestamp with time zone,
    "attempt_count" integer DEFAULT 0 NOT NULL,
    "last_error_code" "text",
    "dispatched_at" timestamp with time zone,
    "abandoned_at" timestamp with time zone,
    "expires_at" timestamp with time zone DEFAULT ("clock_timestamp"() + '7 days'::interval) NOT NULL,
    "org_id" "uuid" NOT NULL,
    "claim_token" "uuid",
    "audience_kind" "text" NOT NULL,
    "actor_kind" "text" NOT NULL,
    "action_kind" "text" NOT NULL,
    CONSTRAINT "domain_event_outbox_actor_kind_check" CHECK (("actor_kind" = ANY (ARRAY['interactive_user'::"text", 'system'::"text"]))),
    CONSTRAINT "domain_event_outbox_aggregate_revision_check" CHECK (("aggregate_revision" > 0)),
    CONSTRAINT "domain_event_outbox_aggregate_type_check" CHECK ((("char_length"("aggregate_type") >= 1) AND ("char_length"("aggregate_type") <= 80))),
    CONSTRAINT "domain_event_outbox_attempt_count_check" CHECK (("attempt_count" >= 0)),
    CONSTRAINT "domain_event_outbox_audience_kind_check" CHECK (("audience_kind" = ANY (ARRAY['project'::"text", 'organization'::"text", 'self'::"text"]))),
    CONSTRAINT "domain_event_outbox_claim_shape" CHECK (((("claim_owner" IS NULL) AND ("claim_token" IS NULL) AND ("claimed_at" IS NULL) AND ("lease_expires_at" IS NULL)) OR (("claim_owner" IS NOT NULL) AND ("claim_token" IS NOT NULL) AND ("claimed_at" IS NOT NULL) AND ("lease_expires_at" IS NOT NULL)))),
    CONSTRAINT "domain_event_outbox_dedupe_key_check" CHECK ((("char_length"("dedupe_key") >= 1) AND ("char_length"("dedupe_key") <= 240))),
    CONSTRAINT "domain_event_outbox_event_fingerprint_check" CHECK (("event_fingerprint" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "domain_event_outbox_event_version_check" CHECK (("event_version" > 0)),
    CONSTRAINT "domain_event_outbox_exact_scope" CHECK ((("num_nonnulls"("project_id", "organization_id", "subject_user_id") = 1) AND (("scope_kind" = 'project'::"text") = ("project_id" IS NOT NULL)) AND (("scope_kind" = 'organization'::"text") = ("organization_id" IS NOT NULL)) AND (("scope_kind" = 'self'::"text") = ("subject_user_id" IS NOT NULL)))),
    CONSTRAINT "domain_event_outbox_payload_object" CHECK ((("jsonb_typeof"("payload") = 'object'::"text") AND ("octet_length"(("payload")::"text") <= 65536))),
    CONSTRAINT "domain_event_outbox_scope_kind_check" CHECK (("scope_kind" = ANY (ARRAY['project'::"text", 'organization'::"text", 'self'::"text"]))),
    CONSTRAINT "domain_event_outbox_time_order" CHECK ((("available_at" >= "occurred_at") AND ("expires_at" > "committed_at")))
);

ALTER TABLE ONLY "public"."domain_event_outbox" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."domain_event_outbox" OWNER TO "postgres";


COMMENT ON TABLE "public"."domain_event_outbox" IS 'Retained source of truth for at-least-once domain-event backfill. sequence never crosses the API boundary.';



ALTER TABLE "public"."domain_event_outbox" ALTER COLUMN "sequence" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."domain_event_outbox_sequence_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."external_collaborator_audit_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "invitation_id" "uuid",
    "grant_id" "uuid",
    "actor_user_id" "uuid",
    "target_account_id" "uuid",
    "target_email" "text",
    "event_type" "text" NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "external_collaborator_audit_event_type_check" CHECK (("event_type" = ANY (ARRAY['invitation_created'::"text", 'invitation_updated'::"text", 'invitation_claimed'::"text", 'invitation_revoked'::"text", 'grant_revoked'::"text"]))),
    CONSTRAINT "external_collaborator_audit_metadata_object" CHECK ((("jsonb_typeof"("metadata") = 'object'::"text") AND ("octet_length"(("metadata")::"text") <= 16384)))
);

ALTER TABLE ONLY "public"."external_collaborator_audit_events" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_audit_events" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."external_collaborator_grant_scopes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "grant_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "file_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."external_collaborator_grant_scopes" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_grant_scopes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."external_collaborator_grants" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "account_id" "uuid" NOT NULL,
    "verified_email" "text" NOT NULL,
    "status" "text" DEFAULT 'accepted'::"text" NOT NULL,
    "expires_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "invitation_id" "uuid" NOT NULL,
    "preset_key" "text" NOT NULL,
    CONSTRAINT "external_collaborator_grants_email_normalized" CHECK ((("verified_email" = "lower"("btrim"("verified_email"))) AND ("verified_email" ~~ '%@%'::"text"))),
    CONSTRAINT "external_collaborator_grants_expiry_check" CHECK ((("expires_at" IS NULL) OR ("expires_at" > "created_at"))),
    CONSTRAINT "external_collaborator_grants_preset_key_check" CHECK (("preset_key" = ANY (ARRAY['external.view'::"text", 'external.comment'::"text", 'external.download'::"text"]))),
    CONSTRAINT "external_collaborator_grants_revoke_check" CHECK ((("status" = 'revoked'::"text") = ("revoked_at" IS NOT NULL))),
    CONSTRAINT "external_collaborator_grants_status_check" CHECK (("status" = ANY (ARRAY['accepted'::"text", 'revoked'::"text"])))
);

ALTER TABLE ONLY "public"."external_collaborator_grants" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_grants" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."external_collaborator_invitation_scopes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "invitation_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "file_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."external_collaborator_invitation_scopes" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_invitation_scopes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."external_collaborator_invitations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "normalized_email" "text" NOT NULL,
    "token_digest" "text" NOT NULL,
    "preset_key" "text" NOT NULL,
    "label" "text",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_by" "uuid" NOT NULL,
    "claimed_by" "uuid",
    "operation_id" "uuid" NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "claimed_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "revision" bigint DEFAULT 1 NOT NULL,
    CONSTRAINT "external_collaborator_invitations_email_normalized" CHECK ((("normalized_email" = "lower"("btrim"("normalized_email"))) AND ("normalized_email" ~~ '%@%'::"text"))),
    CONSTRAINT "external_collaborator_invitations_expiry_check" CHECK (("expires_at" > "created_at")),
    CONSTRAINT "external_collaborator_invitations_preset_key_check" CHECK (("preset_key" = ANY (ARRAY['external.view'::"text", 'external.comment'::"text", 'external.download'::"text"]))),
    CONSTRAINT "external_collaborator_invitations_revision_positive" CHECK (("revision" > 0)),
    CONSTRAINT "external_collaborator_invitations_state_shape" CHECK (((("status" = 'pending'::"text") AND ("claimed_by" IS NULL) AND ("claimed_at" IS NULL) AND ("revoked_at" IS NULL)) OR (("status" = 'claimed'::"text") AND ("claimed_by" IS NOT NULL) AND ("claimed_at" IS NOT NULL) AND ("revoked_at" IS NULL)) OR (("status" = 'revoked'::"text") AND ("revoked_at" IS NOT NULL)))),
    CONSTRAINT "external_collaborator_invitations_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'claimed'::"text", 'revoked'::"text"]))),
    CONSTRAINT "external_collaborator_invitations_token_digest_shape" CHECK (("token_digest" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."external_collaborator_invitations" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_invitations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."external_contacts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "company" "text" NOT NULL,
    "email" "text" NOT NULL,
    "role" "text" DEFAULT ''::"text" NOT NULL,
    "avatar_color" "text" DEFAULT '#6B7280'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."external_contacts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_contacts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."fai_characteristics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "report_id" "uuid" NOT NULL,
    "sequence" integer NOT NULL,
    "feature_label" "text" NOT NULL,
    "drawing_zone" "text",
    "nominal" numeric,
    "tolerance_plus" numeric,
    "tolerance_minus" numeric,
    "unit" "text" DEFAULT 'mm'::"text" NOT NULL,
    "measurement_method" "text",
    "is_critical" boolean DEFAULT false NOT NULL,
    "annotation_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."fai_characteristics" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_characteristics" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."fai_measurements" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "characteristic_id" "uuid" NOT NULL,
    "measured_value" numeric,
    "is_pass" boolean,
    "deviation_note" "text",
    "measured_by" "uuid",
    "measured_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."fai_measurements" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_measurements" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."fai_operation_receipts" (
    "receipt_id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "actor_user_id" "uuid" NOT NULL,
    "idempotency_key" "uuid" NOT NULL,
    "method" "text" NOT NULL,
    "canonical_route" "text" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "report_id" "uuid",
    "request_fingerprint" "text" NOT NULL,
    "response_payload" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "fai_receipt_fingerprint_shape" CHECK (("request_fingerprint" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "fai_receipt_method_check" CHECK (("method" = ANY (ARRAY['POST'::"text", 'PUT'::"text", 'DELETE'::"text"]))),
    CONSTRAINT "fai_receipt_response_object" CHECK (("jsonb_typeof"("response_payload") = 'object'::"text")),
    CONSTRAINT "fai_receipt_route_nonempty" CHECK (("btrim"("canonical_route") <> ''::"text"))
);

ALTER TABLE ONLY "public"."fai_operation_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_operation_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."fai_reports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "phase_id" "uuid" NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "external_contact_id" "uuid",
    "tool_version" "text" DEFAULT 'T1'::"text" NOT NULL,
    "report_number" integer NOT NULL,
    "status" "public"."fai_status" DEFAULT 'draft'::"public"."fai_status" NOT NULL,
    "decision" "public"."fai_decision",
    "decided_by" "uuid",
    "decided_at" timestamp with time zone,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "aggregate_version" bigint DEFAULT 1 NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "fai_reports_aggregate_version_positive" CHECK (("aggregate_version" >= 1))
);

ALTER TABLE ONLY "public"."fai_reports" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_reports" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."file_upload_cleanup_work" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "actor_user_id" "uuid" NOT NULL,
    "reservation_id" "uuid",
    "bucket_id" "text" NOT NULL,
    "storage_path" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "completed_at" timestamp with time zone,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "file_upload_cleanup_work_bucket_id_check" CHECK (("bucket_id" = ANY (ARRAY['project-drafts'::"text", 'drawings'::"text"]))),
    CONSTRAINT "file_upload_cleanup_work_storage_path_check" CHECK (("char_length"("btrim"("storage_path")) > 0))
);

ALTER TABLE ONLY "public"."file_upload_cleanup_work" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."file_upload_cleanup_work" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."file_upload_reservations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "actor_user_id" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "request_hash" "text" NOT NULL,
    "owner_kind" "text" NOT NULL,
    "draft_id" "uuid",
    "project_id" "uuid",
    "file_id" "uuid",
    "file_version_id" "uuid",
    "draft_file_id" "uuid",
    "replace_draft_file_id" "uuid",
    "version_number" integer,
    "file_name" "text" NOT NULL,
    "file_type" "public"."file_type" NOT NULL,
    "content_type" "text" NOT NULL,
    "size_bytes" bigint NOT NULL,
    "checksum_sha256" "text",
    "staging_bucket" "text" NOT NULL,
    "staging_path" "text" NOT NULL,
    "committed_bucket" "text" NOT NULL,
    "committed_path" "text" NOT NULL,
    "reservation_version" integer DEFAULT 1 NOT NULL,
    "state" "text" DEFAULT 'pending'::"text" NOT NULL,
    "object_metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "result" "jsonb",
    "expires_at" timestamp with time zone DEFAULT ("clock_timestamp"() + '02:00:00'::interval) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "finalized_at" timestamp with time zone,
    "change_summary" "text",
    "part_info" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "file_upload_reservations_check" CHECK (((("owner_kind" = 'project_draft_file'::"text") AND ("draft_id" IS NOT NULL) AND ("draft_file_id" IS NOT NULL) AND ("project_id" IS NULL) AND ("file_id" IS NULL) AND ("file_version_id" IS NULL)) OR (("owner_kind" = 'initial_project_file'::"text") AND ("project_id" IS NOT NULL) AND ("file_id" IS NOT NULL) AND ("file_version_id" IS NOT NULL) AND ("draft_id" IS NULL) AND ("draft_file_id" IS NULL) AND ("replace_draft_file_id" IS NULL) AND ("version_number" = 1)) OR (("owner_kind" = 'uprev'::"text") AND ("project_id" IS NOT NULL) AND ("file_id" IS NOT NULL) AND ("file_version_id" IS NOT NULL) AND ("draft_id" IS NULL) AND ("draft_file_id" IS NULL) AND ("replace_draft_file_id" IS NULL) AND ("version_number" > 1)))),
    CONSTRAINT "file_upload_reservations_checksum_sha256_check" CHECK ((("checksum_sha256" IS NULL) OR ("checksum_sha256" ~ '^[0-9a-f]{64}$'::"text"))),
    CONSTRAINT "file_upload_reservations_content_type_check" CHECK ((("char_length"("content_type") >= 1) AND ("char_length"("content_type") <= 255))),
    CONSTRAINT "file_upload_reservations_file_name_check" CHECK ((("char_length"("btrim"("file_name")) >= 1) AND ("char_length"("btrim"("file_name")) <= 255))),
    CONSTRAINT "file_upload_reservations_object_metadata_check" CHECK (("jsonb_typeof"("object_metadata") = 'object'::"text")),
    CONSTRAINT "file_upload_reservations_owner_kind_check" CHECK (("owner_kind" = ANY (ARRAY['project_draft_file'::"text", 'initial_project_file'::"text", 'uprev'::"text"]))),
    CONSTRAINT "file_upload_reservations_part_info_check" CHECK (("jsonb_typeof"("part_info") = 'object'::"text")),
    CONSTRAINT "file_upload_reservations_request_hash_check" CHECK (("request_hash" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "file_upload_reservations_reservation_version_check" CHECK (("reservation_version" > 0)),
    CONSTRAINT "file_upload_reservations_result_check" CHECK ((("result" IS NULL) OR ("jsonb_typeof"("result") = 'object'::"text"))),
    CONSTRAINT "file_upload_reservations_size_bytes_check" CHECK ((("size_bytes" >= 1) AND ("size_bytes" <= 52428800))),
    CONSTRAINT "file_upload_reservations_state_check" CHECK (("state" = ANY (ARRAY['pending'::"text", 'sealed'::"text", 'finalized'::"text", 'cancelled'::"text"])))
);

ALTER TABLE ONLY "public"."file_upload_reservations" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."file_upload_reservations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."file_versions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "file_id" "uuid" NOT NULL,
    "version_number" integer DEFAULT 1 NOT NULL,
    "storage_path" "text" NOT NULL,
    "file_size_bytes" bigint DEFAULT 0 NOT NULL,
    "mime_type" "text" DEFAULT 'application/octet-stream'::"text" NOT NULL,
    "uploaded_by" "uuid",
    "change_summary" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "part_info" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "viewer_prefs" "jsonb",
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."file_versions" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."file_versions" OWNER TO "postgres";


COMMENT ON COLUMN "public"."file_versions"."viewer_prefs" IS 'Per-file 3D viewer preferences: { upAxis: "y"|"z", homeView: { position, target, zoom }|null }. NULL = use client defaults (Z-up, no saved Home).';



CREATE TABLE IF NOT EXISTS "public"."files" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "file_type" "public"."file_type" DEFAULT 'pdf'::"public"."file_type" NOT NULL,
    "current_version_id" "uuid",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "deleted_at" timestamp with time zone,
    "deleted_by" "uuid",
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."files" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."files" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."gate_requirements" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "sub_phase_id" "uuid" NOT NULL,
    "label" "text" NOT NULL,
    "completed" boolean DEFAULT false NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."gate_requirements" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."gate_requirements" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."org_invites" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "role_key" "text" NOT NULL,
    "token" "text" DEFAULT "encode"("extensions"."gen_random_bytes"(32), 'hex'::"text") NOT NULL,
    "status" "public"."invite_status" DEFAULT 'pending'::"public"."invite_status" NOT NULL,
    "invited_by" "uuid",
    "expires_at" timestamp with time zone DEFAULT ("now"() + '14 days'::interval) NOT NULL,
    "accepted_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "org_invites_email_normalized" CHECK (("email" = "lower"(TRIM(BOTH FROM "email")))),
    CONSTRAINT "org_invites_role_scope" CHECK (("role_key" ~~ 'org.%'::"text"))
);

ALTER TABLE ONLY "public"."org_invites" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."org_invites" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."org_members" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "role_key" "text" NOT NULL
);

ALTER TABLE ONLY "public"."org_members" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."org_members" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."org_membership_audit" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "project_id" "uuid",
    "invite_id" "uuid",
    "actor_user_id" "uuid",
    "target_user_id" "uuid",
    "target_email" "text",
    "action" "text" NOT NULL,
    "before_role_key" "text",
    "after_role_key" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL
);

ALTER TABLE ONLY "public"."org_membership_audit" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."org_membership_audit" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."organization_plan_facts" (
    "org_id" "uuid" NOT NULL,
    "plan_key" "text" DEFAULT 'plan.core'::"text" NOT NULL,
    "lifecycle_state" "text" DEFAULT 'active'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "organization_plan_facts_lifecycle_state_check" CHECK (("lifecycle_state" = ANY (ARRAY['active'::"text", 'past_due'::"text", 'canceled'::"text"]))),
    CONSTRAINT "organization_plan_facts_plan_key_check" CHECK (("plan_key" = ANY (ARRAY['plan.core'::"text", 'plan.pro'::"text", 'plan.max'::"text"])))
);

ALTER TABLE ONLY "public"."organization_plan_facts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."organization_plan_facts" OWNER TO "postgres";


COMMENT ON TABLE "public"."organization_plan_facts" IS 'Billing plan facts and a per-organization lock target; authorization meaning lives in the backend registry.';



CREATE TABLE IF NOT EXISTS "public"."organizations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "slug" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "lifecycle_state" "text" DEFAULT 'active'::"text" NOT NULL,
    "lifecycle_revision" bigint DEFAULT 0 NOT NULL,
    CONSTRAINT "organizations_lifecycle_revision_check" CHECK (("lifecycle_revision" >= 0)),
    CONSTRAINT "organizations_lifecycle_state_check" CHECK (("lifecycle_state" = ANY (ARRAY['active'::"text", 'quiescing'::"text", 'erasure_pending'::"text", 'erasing'::"text"]))),
    CONSTRAINT "organizations_org_id_matches_id" CHECK (("org_id" = "id"))
);

ALTER TABLE ONLY "public"."organizations" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."organizations" OWNER TO "postgres";


COMMENT ON COLUMN "public"."organizations"."lifecycle_state" IS 'Fail-closed operational state. Only active organizations may create or claim ordinary work.';



CREATE TABLE IF NOT EXISTS "public"."part_version_edges" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "graph_id" "uuid" NOT NULL,
    "from_node_id" "uuid" NOT NULL,
    "to_node_id" "uuid" NOT NULL,
    "type" "public"."part_version_edge_type" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "part_version_edges_no_self_loop" CHECK (("from_node_id" <> "to_node_id"))
);

ALTER TABLE ONLY "public"."part_version_edges" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."part_version_edges" OWNER TO "postgres";


COMMENT ON TABLE "public"."part_version_edges" IS 'Typed lineage edges; the source of truth for rendering lineage. A merge node has two incoming edges (merge-source + merge-baseline).';



CREATE TABLE IF NOT EXISTS "public"."part_version_graphs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "file_id" "uuid" NOT NULL,
    "component_ref" "text",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."part_version_graphs" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."part_version_graphs" OWNER TO "postgres";


COMMENT ON TABLE "public"."part_version_graphs" IS 'Per-part subject a version graph hangs off. v1: exactly one graph per file (component_ref null); component_ref is reserved so components inside a STEP assembly can later own their own graphs.';



CREATE TABLE IF NOT EXISTS "public"."part_version_nodes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "graph_id" "uuid" NOT NULL,
    "type" "public"."part_version_node_type" NOT NULL,
    "label" "text" NOT NULL,
    "status" "public"."part_version_node_status" DEFAULT 'in_work'::"public"."part_version_node_status" NOT NULL,
    "x" double precision,
    "y" double precision,
    "source_node_id" "uuid",
    "baseline_version_id" "uuid",
    "branch_group_id" "uuid",
    "iteration_group_id" "uuid",
    "file_version_id" "uuid",
    "change_order_ref" "text",
    "description" "text",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "part_version_nodes_label_not_blank" CHECK (("btrim"("label") <> ''::"text"))
);

ALTER TABLE ONLY "public"."part_version_nodes" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."part_version_nodes" OWNER TO "postgres";


COMMENT ON TABLE "public"."part_version_nodes" IS 'One row per revision/branch/iteration in a part version graph. Lineage is authoritative in part_version_edges; source_node_id/baseline_version_id are convenience denormalizations written by the RPCs.';



COMMENT ON COLUMN "public"."part_version_nodes"."file_version_id" IS 'Optional bridge to low-level file-save history (file_versions).';



COMMENT ON COLUMN "public"."part_version_nodes"."change_order_ref" IS 'Optional ECO/ECR reference (free text in v1; EIA-649-style traceability chip).';



CREATE TABLE IF NOT EXISTS "public"."phases" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "code" "public"."phase_code" NOT NULL,
    "label" "text" NOT NULL,
    "status" "public"."phase_status" DEFAULT 'upcoming'::"public"."phase_status" NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."phases" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."phases" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."processing_artifacts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "kind" "text" NOT NULL,
    "format" "text" NOT NULL,
    "storage_path" "text" NOT NULL,
    "size_bytes" bigint DEFAULT 0 NOT NULL,
    "produced_by_job_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "content_sha256" "text",
    "generation_id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "storage_receipt" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "org_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    CONSTRAINT "processing_artifacts_content_sha256_check" CHECK ((("content_sha256" IS NULL) OR ("content_sha256" ~ '^[0-9a-f]{64}$'::"text"))),
    CONSTRAINT "processing_artifacts_format_check" CHECK (("format" = ANY (ARRAY['glb'::"text", 'png'::"text", 'original'::"text"]))),
    CONSTRAINT "processing_artifacts_kind_check" CHECK (("kind" = ANY (ARRAY['display'::"text", 'proxy'::"text", 'thumbnail'::"text", 'original'::"text"]))),
    CONSTRAINT "processing_artifacts_storage_receipt_object" CHECK ((("jsonb_typeof"("storage_receipt") = 'object'::"text") AND ("octet_length"(("storage_receipt")::"text") <= 8192)))
);

ALTER TABLE ONLY "public"."processing_artifacts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."processing_artifacts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."processing_job_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "requested_by_user_id" "uuid" NOT NULL,
    "idempotency_key" "text" NOT NULL,
    "request_fingerprint" "text" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "job_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    CONSTRAINT "processing_job_requests_idempotency_key_check" CHECK ((("char_length"("idempotency_key") >= 1) AND ("char_length"("idempotency_key") <= 128))),
    CONSTRAINT "processing_job_requests_request_fingerprint_check" CHECK (("request_fingerprint" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."processing_job_requests" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."processing_job_requests" OWNER TO "postgres";


COMMENT ON TABLE "public"."processing_job_requests" IS 'Persisted interactive enqueue idempotency receipts; same user/key must keep the same request fingerprint and job.';



CREATE TABLE IF NOT EXISTS "public"."processing_jobs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "status" "public"."processing_job_status" DEFAULT 'queued'::"public"."processing_job_status" NOT NULL,
    "error_code" "text",
    "error_message" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "started_at" timestamp with time zone,
    "completed_at" timestamp with time zone,
    "operation_id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "idempotency_key" "text",
    "request_fingerprint" "text",
    "requested_by_user_id" "uuid",
    "attempt_count" integer DEFAULT 0 NOT NULL,
    "available_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "claim_owner" "text",
    "claim_token" "uuid",
    "claimed_at" timestamp with time zone,
    "lease_expires_at" timestamp with time zone,
    "heartbeat_at" timestamp with time zone,
    "terminal_reason" "text",
    "reconciled_at" timestamp with time zone,
    "org_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "input_manifest" "jsonb" NOT NULL,
    "input_manifest_hash" "text" NOT NULL,
    CONSTRAINT "processing_jobs_attempt_count_check" CHECK (("attempt_count" >= 0)),
    CONSTRAINT "processing_jobs_claim_shape" CHECK (((("claim_owner" IS NULL) AND ("claim_token" IS NULL) AND ("claimed_at" IS NULL) AND ("lease_expires_at" IS NULL)) OR (("claim_owner" IS NOT NULL) AND ("claim_token" IS NOT NULL) AND ("claimed_at" IS NOT NULL) AND ("lease_expires_at" IS NOT NULL)))),
    CONSTRAINT "processing_jobs_idempotency_shape" CHECK (((("idempotency_key" IS NULL) AND ("request_fingerprint" IS NULL)) OR (("idempotency_key" IS NOT NULL) AND (("char_length"("idempotency_key") >= 1) AND ("char_length"("idempotency_key") <= 128)) AND ("request_fingerprint" ~ '^[0-9a-f]{64}$'::"text")))),
    CONSTRAINT "processing_jobs_input_manifest_check" CHECK ((("jsonb_typeof"("input_manifest") = 'object'::"text") AND ("input_manifest_hash" ~ '^[0-9a-f]{64}$'::"text")))
);

ALTER TABLE ONLY "public"."processing_jobs" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."processing_jobs" OWNER TO "postgres";


COMMENT ON COLUMN "public"."processing_jobs"."input_manifest" IS 'Immutable backend-authorized source object and tenant/resource scope for every retry.';



CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "full_name" "text" DEFAULT ''::"text" NOT NULL,
    "avatar_url" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."project_assembly_deletions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "actor_user_id" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "bucket_id" "text" DEFAULT 'processing-artifacts'::"text" NOT NULL,
    "storage_prefix" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "completed_at" timestamp with time zone,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "project_assembly_deletions_bucket_id_check" CHECK (("bucket_id" = 'processing-artifacts'::"text")),
    CONSTRAINT "project_assembly_deletions_storage_prefix_check" CHECK (("storage_prefix" = ((("org_id")::"text" || '/assemblies/'::"text") || ("file_version_id")::"text")))
);

ALTER TABLE ONLY "public"."project_assembly_deletions" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_assembly_deletions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."project_audit_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "event_at" timestamp with time zone NOT NULL,
    "recorded_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "actor_user_id" "uuid",
    "initiated_by_user_id" "uuid",
    "actor_project_role_key" "text",
    "actor_org_role_key" "text",
    "actor_kind" "text",
    "actor_org_id" "uuid",
    "actor_display_name" "text",
    "source_table" "text" NOT NULL,
    "source_row_id" "uuid" NOT NULL,
    "source_event_type" "text" NOT NULL,
    "correlation_id" "uuid",
    "request_id" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "payload_hash" "text",
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "project_audit_events_actor_kind_check" CHECK ((("actor_kind" IS NULL) OR ("actor_kind" = ANY (ARRAY['internal'::"text", 'external'::"text", 'system'::"text"]))))
);

ALTER TABLE ONLY "public"."project_audit_events" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_audit_events" OWNER TO "postgres";


COMMENT ON TABLE "public"."project_audit_events" IS 'Append-only canonical report event ledger for DFM timeline/report payloads. source_row_id is the source row primary key when one exists; for composite-key sources it is a deterministic UUID from the natural key and the natural key is also stored in metadata.';



CREATE TABLE IF NOT EXISTS "public"."project_delete_operation_receipts" (
    "requested_by" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "payload_hash" "text" NOT NULL,
    "project_ids" "uuid"[] NOT NULL,
    "deleted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "project_delete_operation_receipts_ids_bounded" CHECK ((("cardinality"("project_ids") >= 1) AND ("cardinality"("project_ids") <= 100))),
    CONSTRAINT "project_delete_operation_receipts_payload_hash_valid" CHECK (("payload_hash" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."project_delete_operation_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_delete_operation_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."project_deletion_receipts" (
    "requested_by" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "drawing_deletion_items" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "deleted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "project_deletion_receipts_items_array" CHECK (("jsonb_typeof"("drawing_deletion_items") = 'array'::"text"))
);

ALTER TABLE ONLY "public"."project_deletion_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_deletion_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."project_draft_files" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "draft_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "storage_path" "text" NOT NULL,
    "file_name" "text" NOT NULL,
    "file_size_bytes" bigint DEFAULT 0 NOT NULL,
    "mime_type" "text" DEFAULT 'application/octet-stream'::"text" NOT NULL,
    "file_type" "public"."file_type" NOT NULL,
    "upload_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "prepared_file_id" "uuid",
    "prepared_file_version_id" "uuid",
    "prepared_storage_path" "text",
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."project_draft_files" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_draft_files" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."project_draft_finalize_receipts" (
    "actor_user_id" "uuid" NOT NULL,
    "draft_id" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "request_hash" "text" NOT NULL,
    "result" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "project_draft_finalize_receipts_request_hash_check" CHECK (("request_hash" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "project_draft_finalize_receipts_result_check" CHECK (("jsonb_typeof"("result") = 'object'::"text"))
);

ALTER TABLE ONLY "public"."project_draft_finalize_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_draft_finalize_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."project_drafts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "template_id" "text",
    "extracted" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "form_fields" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "prepared_project_id" "uuid",
    "prepared_at" timestamp with time zone,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."project_drafts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_drafts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."project_drawing_deletions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "bucket_id" "text" DEFAULT 'drawings'::"text" NOT NULL,
    "storage_path" "text" NOT NULL,
    "requested_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    "is_unfinalized_upload_cleanup" boolean DEFAULT false NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "project_drawing_deletions_bucket_valid" CHECK (("bucket_id" = ANY (ARRAY['drawings'::"text", 'processing-artifacts'::"text"]))),
    CONSTRAINT "project_drawing_deletions_completion_order" CHECK ((("completed_at" IS NULL) OR ("completed_at" >= "created_at"))),
    CONSTRAINT "project_drawing_deletions_path_not_blank" CHECK (("length"("btrim"("storage_path")) > 0))
);

ALTER TABLE ONLY "public"."project_drawing_deletions" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_drawing_deletions" OWNER TO "postgres";


COMMENT ON COLUMN "public"."project_drawing_deletions"."is_unfinalized_upload_cleanup" IS 'True only for uploader-owned orphan cleanup; these rows never authorize deletion of referenced or replacement objects.';



CREATE TABLE IF NOT EXISTS "public"."project_members" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "kind" "public"."participant_kind" DEFAULT 'internal'::"public"."participant_kind" NOT NULL,
    "added_by" "uuid",
    "added_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_active" timestamp with time zone,
    "role_key" "text" NOT NULL,
    "review_participant_grant" boolean DEFAULT false NOT NULL,
    "permissions_added" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "permissions_removed" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."project_members" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_members" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."projects" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "status" "public"."project_status" DEFAULT 'active'::"public"."project_status" NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."projects" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."projects" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."report_runs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "report_type" "public"."report_type" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "review_session_id" "uuid",
    "revision_set_id" "uuid",
    "file_id" "uuid",
    "file_version_id" "uuid",
    "requested_by_user_id" "uuid",
    "status" "public"."report_run_status" DEFAULT 'queued'::"public"."report_run_status" NOT NULL,
    "snapshot_at" timestamp with time zone,
    "payload_version" "text",
    "payload_json" "jsonb",
    "payload_hash" "text",
    "prompt_version" "text",
    "model_name" "text",
    "result_json" "jsonb",
    "result_markdown" "text",
    "error_code" "text",
    "error_message" "text",
    "retry_count" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "started_at" timestamp with time zone,
    "completed_at" timestamp with time zone,
    "operation_id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "idempotency_key" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "request_fingerprint" "text" DEFAULT "encode"("sha256"((("gen_random_uuid"())::"text")::"bytea"), 'hex'::"text") NOT NULL,
    "include_ai" boolean DEFAULT false NOT NULL,
    "attempt_count" integer DEFAULT 0 NOT NULL,
    "available_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "lease_owner" "text",
    "lease_token" "uuid",
    "lease_expires_at" timestamp with time zone,
    "heartbeat_at" timestamp with time zone,
    "revision" bigint DEFAULT 0 NOT NULL,
    "terminal_receipt" "jsonb",
    "org_id" "uuid" NOT NULL,
    "input_snapshot_at" timestamp with time zone,
    "input_manifest" "jsonb",
    "input_manifest_hash" "text",
    CONSTRAINT "report_runs_attempt_count_check" CHECK (("attempt_count" >= 0)),
    CONSTRAINT "report_runs_input_manifest_shape_check" CHECK (((("input_snapshot_at" IS NULL) AND ("input_manifest" IS NULL) AND ("input_manifest_hash" IS NULL)) OR (("input_snapshot_at" IS NOT NULL) AND ("jsonb_typeof"("input_manifest") = 'object'::"text") AND ("input_manifest_hash" ~ '^[0-9a-f]{64}$'::"text")))),
    CONSTRAINT "report_runs_lease_shape_check" CHECK (((("lease_owner" IS NULL) AND ("lease_token" IS NULL) AND ("lease_expires_at" IS NULL) AND ("heartbeat_at" IS NULL)) OR (("lease_owner" IS NOT NULL) AND ("lease_token" IS NOT NULL) AND ("lease_expires_at" IS NOT NULL) AND ("heartbeat_at" IS NOT NULL)))),
    CONSTRAINT "report_runs_request_fingerprint_check" CHECK (("request_fingerprint" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "report_runs_retry_count_check" CHECK (("retry_count" >= 0)),
    CONSTRAINT "report_runs_revision_check" CHECK (("revision" >= 0)),
    CONSTRAINT "report_runs_terminal_receipt_check" CHECK ((("terminal_receipt" IS NULL) OR ("jsonb_typeof"("terminal_receipt") = 'object'::"text")))
);

ALTER TABLE ONLY "public"."report_runs" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."report_runs" OWNER TO "postgres";


COMMENT ON TABLE "public"."report_runs" IS 'Persisted DFM timeline/report generation jobs. Client inserts/updates are intentionally not granted in this slice; backend/RPC/service-role workers own state transitions and terminal payload/result writes.';



COMMENT ON COLUMN "public"."report_runs"."input_manifest" IS 'Immutable backend-authorized version/input set captured when a report run is requested.';



COMMENT ON COLUMN "public"."report_runs"."input_manifest_hash" IS 'SHA-256 of the canonical input_manifest JSON used to detect accidental substitution.';



CREATE TABLE IF NOT EXISTS "public"."review_command_receipts" (
    "actor_user_id" "uuid" NOT NULL,
    "command_kind" "text" NOT NULL,
    "idempotency_key" "text" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "request_hash" "text" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "result" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "review_command_receipts_command_kind_check" CHECK ((("char_length"("command_kind") >= 1) AND ("char_length"("command_kind") <= 80))),
    CONSTRAINT "review_command_receipts_idempotency_key_check" CHECK ((("char_length"("idempotency_key") >= 1) AND ("char_length"("idempotency_key") <= 128))),
    CONSTRAINT "review_command_receipts_request_hash_check" CHECK (("request_hash" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "review_command_receipts_result_check" CHECK (("jsonb_typeof"("result") = 'object'::"text"))
);

ALTER TABLE ONLY "public"."review_command_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."review_command_receipts" OWNER TO "postgres";


COMMENT ON TABLE "public"."review_command_receipts" IS 'Private exact-replay receipts for review and revision-set commands, including launch invite-token responses.';



CREATE TABLE IF NOT EXISTS "public"."review_decisions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "review_session_id" "uuid" NOT NULL,
    "project_id" "uuid",
    "file_version_id" "uuid",
    "revision_set_id" "uuid",
    "decided_by" "uuid",
    "decided_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "outcome" "public"."review_decision_outcome" NOT NULL,
    "decision_note" "text" NOT NULL,
    "unresolved_issue_snapshot" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "unresolved_issue_acknowledged" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "review_decisions_decision_note_check" CHECK (("length"(TRIM(BOTH FROM "decision_note")) > 0))
);

ALTER TABLE ONLY "public"."review_decisions" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."review_decisions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."review_session_assignees" (
    "session_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "responsibility" "public"."review_participant_role" DEFAULT 'reviewer'::"public"."review_participant_role" NOT NULL,
    "assigned_by" "uuid",
    "completed_at" timestamp with time zone,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."review_session_assignees" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."review_session_assignees" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."review_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid",
    "file_version_id" "uuid",
    "title" "text" NOT NULL,
    "session_type" "text" DEFAULT 'document_review'::"text" NOT NULL,
    "status" "public"."review_session_status" DEFAULT 'draft'::"public"."review_session_status" NOT NULL,
    "created_by" "uuid",
    "requested_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "due_at" timestamp with time zone,
    "closed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "revision_set_id" "uuid",
    "context_note" "text",
    "engineering_context" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "part_version_node_id" "uuid",
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "review_sessions_context_note_size_check" CHECK (("octet_length"(COALESCE("context_note", ''::"text")) <= 65536)),
    CONSTRAINT "review_sessions_engineering_context_size_check" CHECK (("octet_length"((COALESCE("engineering_context", '{}'::"jsonb"))::"text") <= 98304)),
    CONSTRAINT "review_sessions_session_type_check" CHECK (("session_type" = ANY (ARRAY['dfm'::"text", 'document_review'::"text", 'submission_review'::"text"]))),
    CONSTRAINT "review_sessions_title_length_check" CHECK (("char_length"("title") <= 500))
);

ALTER TABLE ONLY "public"."review_sessions" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."review_sessions" OWNER TO "postgres";


COMMENT ON COLUMN "public"."review_sessions"."part_version_node_id" IS 'Version-tree node under review (pins file_version_id). Launch sets it in_review; the final decision releases or returns it to work.';



CREATE TABLE IF NOT EXISTS "public"."revision_set_files" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "revision_set_id" "uuid" NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "role" "text" DEFAULT 'supporting_file'::"text" NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "revision_set_files_role_check" CHECK (("role" = ANY (ARRAY['primary_drawing'::"text", 'supporting_model'::"text", 'supporting_file'::"text"])))
);

ALTER TABLE ONLY "public"."revision_set_files" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."revision_set_files" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."revision_sets" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "label" "text",
    "notes" "text",
    "status" "public"."revision_set_status" DEFAULT 'active'::"public"."revision_set_status" NOT NULL,
    "primary_file_version_id" "uuid",
    "created_by" "uuid" DEFAULT "auth"."uid"(),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."revision_sets" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."revision_sets" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."sub_phases" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "phase_id" "uuid" NOT NULL,
    "code" "text" NOT NULL,
    "label" "text" NOT NULL,
    "status" "public"."sub_phase_status" DEFAULT 'upcoming'::"public"."sub_phase_status" NOT NULL,
    "started" "date",
    "target" "date",
    "owner" "text",
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."sub_phases" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."sub_phases" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_assignees" (
    "thread_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "assigned_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."thread_assignees" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_assignees" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_attachment_deletions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "attachment_id" "uuid",
    "project_id" "uuid" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "storage_path" "text" NOT NULL,
    "size_bytes" bigint NOT NULL,
    "uploaded_by" "uuid",
    "requested_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    "client_operation_id" "uuid",
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_attachment_deletions_completion_order" CHECK ((("completed_at" IS NULL) OR ("completed_at" >= "created_at"))),
    CONSTRAINT "thread_attachment_deletions_size_bytes_valid" CHECK ((("size_bytes" >= 1) AND ("size_bytes" <= 52428800))),
    CONSTRAINT "thread_attachment_deletions_storage_path_not_blank" CHECK (("length"("btrim"("storage_path")) > 0))
);

ALTER TABLE ONLY "public"."thread_attachment_deletions" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_attachment_deletions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_attachments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "storage_path" "text" NOT NULL,
    "file_name" "text" NOT NULL,
    "mime_type" "text" DEFAULT 'application/octet-stream'::"text" NOT NULL,
    "size_bytes" bigint DEFAULT 0 NOT NULL,
    "uploaded_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "client_operation_id" "uuid",
    "expires_at" timestamp with time zone,
    "ready_at" timestamp with time zone,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_attachments_file_name_bounded" CHECK ((("file_name" = "btrim"("file_name")) AND (("char_length"("file_name") >= 1) AND ("char_length"("file_name") <= 255)) AND ("file_name" !~ '[\\/[:cntrl:]]'::"text"))),
    CONSTRAINT "thread_attachments_file_name_not_blank" CHECK (("length"("btrim"("file_name")) > 0)),
    CONSTRAINT "thread_attachments_lifecycle_valid" CHECK (((("status" = 'pending'::"text") AND ("expires_at" IS NOT NULL) AND ("ready_at" IS NULL)) OR (("status" = 'ready'::"text") AND ("expires_at" IS NULL) AND ("ready_at" IS NOT NULL)))),
    CONSTRAINT "thread_attachments_mime_type_canonical" CHECK ((("mime_type" = "lower"("btrim"("mime_type"))) AND (("char_length"("mime_type") >= 1) AND ("char_length"("mime_type") <= 127)) AND "private"."is_valid_thread_attachment_type"("file_name", "mime_type"))),
    CONSTRAINT "thread_attachments_mime_type_not_blank" CHECK (("length"("btrim"("mime_type")) > 0)),
    CONSTRAINT "thread_attachments_size_bytes_positive" CHECK ((("size_bytes" >= 1) AND ("size_bytes" <= 52428800))),
    CONSTRAINT "thread_attachments_size_bytes_valid" CHECK ((("size_bytes" >= 0) AND ("size_bytes" <= 52428800))),
    CONSTRAINT "thread_attachments_status_valid" CHECK (("status" = ANY (ARRAY['pending'::"text", 'ready'::"text"]))),
    CONSTRAINT "thread_attachments_storage_path_not_blank" CHECK (("length"("btrim"("storage_path")) > 0))
);

ALTER TABLE ONLY "public"."thread_attachments" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_attachments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_creation_receipts" (
    "created_by" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "payload_hash" "text" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "message_id" "uuid",
    "annotation_id" "uuid",
    "dfm_pin_number" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_creation_receipts_payload_hash_valid" CHECK (("payload_hash" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."thread_creation_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_creation_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_deletion_receipts" (
    "requested_by" "uuid" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "deletion_items" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "deleted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "payload_hash" "text" NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_deletion_receipts_items_array" CHECK (("jsonb_typeof"("deletion_items") = 'array'::"text")),
    CONSTRAINT "thread_deletion_receipts_payload_hash_valid" CHECK (("payload_hash" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."thread_deletion_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_deletion_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_markup_batches" (
    "created_by" "uuid" NOT NULL,
    "batch_id" "uuid" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "annotation_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "payload_hash" "text" NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_markup_batches_payload_hash_valid" CHECK (("payload_hash" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."thread_markup_batches" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_markup_batches" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_markup_delete_receipts" (
    "created_by" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "payload_hash" "text" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "annotation_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_markup_delete_receipts_payload_hash_valid" CHECK (("payload_hash" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."thread_markup_delete_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_markup_delete_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_markup_replace_receipts" (
    "created_by" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "payload_hash" "text" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "annotation_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_markup_replace_receipts_payload_hash_valid" CHECK (("payload_hash" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."thread_markup_replace_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_markup_replace_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_message_operation_receipts" (
    "created_by" "uuid" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "payload_hash" "text" NOT NULL,
    "message_id" "uuid" NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "body" "text" NOT NULL,
    "message_type" "public"."thread_message_type" DEFAULT 'comment'::"public"."thread_message_type" NOT NULL,
    "message_created_at" timestamp with time zone NOT NULL,
    "message_updated_at" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_message_operation_receipts_body_bounded" CHECK ((("char_length"("body") >= 1) AND ("char_length"("body") <= 20000))),
    CONSTRAINT "thread_message_operation_receipts_comment_only" CHECK (("message_type" = 'comment'::"public"."thread_message_type")),
    CONSTRAINT "thread_message_operation_receipts_payload_hash_valid" CHECK (("payload_hash" ~ '^[0-9a-f]{64}$'::"text"))
);

ALTER TABLE ONLY "public"."thread_message_operation_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_message_operation_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_messages" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "author_id" "uuid",
    "body" "text" NOT NULL,
    "message_type" "public"."thread_message_type" DEFAULT 'comment'::"public"."thread_message_type" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "thread_messages_body_bounded" CHECK (("char_length"("body") <= 20000))
);

ALTER TABLE ONLY "public"."thread_messages" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_messages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."thread_title_changes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "thread_id" "uuid" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "old_title" "text" NOT NULL,
    "new_title" "text" NOT NULL,
    "changed_by" "uuid",
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."thread_title_changes" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_title_changes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."threads" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "review_session_id" "uuid",
    "file_version_id" "uuid",
    "created_by" "uuid",
    "thread_type" "public"."thread_type" DEFAULT 'note'::"public"."thread_type" NOT NULL,
    "title" "text" NOT NULL,
    "body" "text" DEFAULT ''::"text" NOT NULL,
    "status" "public"."thread_status" DEFAULT 'open'::"public"."thread_status" NOT NULL,
    "resolved_by" "uuid",
    "resolved_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "client_operation_id" "uuid",
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "threads_body_bounded" CHECK (("char_length"("body") <= 20000)),
    CONSTRAINT "threads_title_bounded" CHECK (("char_length"("title") <= 200))
);

ALTER TABLE ONLY "public"."threads" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."threads" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."version_command_receipts" (
    "actor_user_id" "uuid" NOT NULL,
    "command_kind" "text" NOT NULL,
    "idempotency_key" "text" NOT NULL,
    "operation_id" "uuid" NOT NULL,
    "request_hash" "text" NOT NULL,
    "project_id" "uuid" NOT NULL,
    "result" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    CONSTRAINT "version_command_receipts_command_kind_check" CHECK ((("char_length"("command_kind") >= 1) AND ("char_length"("command_kind") <= 80))),
    CONSTRAINT "version_command_receipts_idempotency_key_check" CHECK ((("char_length"("idempotency_key") >= 1) AND ("char_length"("idempotency_key") <= 128))),
    CONSTRAINT "version_command_receipts_request_hash_check" CHECK (("request_hash" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "version_command_receipts_result_check" CHECK (("jsonb_typeof"("result") = 'object'::"text"))
);

ALTER TABLE ONLY "public"."version_command_receipts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."version_command_receipts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."version_snapshots" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "project_id" "uuid" NOT NULL,
    "snapshot_id" "uuid" NOT NULL,
    "file_id" "uuid" NOT NULL,
    "file_version_id" "uuid" NOT NULL,
    "triggered_by_version_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "org_id" "uuid" NOT NULL
);

ALTER TABLE ONLY "public"."version_snapshots" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."version_snapshots" OWNER TO "postgres";


ALTER TABLE ONLY "private"."organization_erasure_operations"
    ADD CONSTRAINT "organization_erasure_operations_operation_id_key" UNIQUE ("operation_id");



ALTER TABLE ONLY "private"."organization_erasure_operations"
    ADD CONSTRAINT "organization_erasure_operations_pkey" PRIMARY KEY ("organization_id");



ALTER TABLE ONLY "public"."annotations"
    ADD CONSTRAINT "annotations_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE "public"."annotations"
    ADD CONSTRAINT "annotations_payload_valid" CHECK ("private"."is_valid_annotation_payload"("shape", "page_number", "x_percent", "y_percent", "geometry")) NOT VALID;



ALTER TABLE ONLY "public"."annotations"
    ADD CONSTRAINT "annotations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."assembly_extractions"
    ADD CONSTRAINT "assembly_extractions_file_version_id_key" UNIQUE ("file_version_id");



ALTER TABLE ONLY "public"."assembly_extractions"
    ADD CONSTRAINT "assembly_extractions_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."assembly_extractions"
    ADD CONSTRAINT "assembly_extractions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."collaboration_command_receipts"
    ADD CONSTRAINT "collaboration_command_receipts_pkey" PRIMARY KEY ("actor_user_id", "command_kind", "operation_id");



ALTER TABLE ONLY "public"."deletion_operations"
    ADD CONSTRAINT "deletion_operations_actor_user_id_target_kind_idempotency_k_key" UNIQUE ("actor_user_id", "target_kind", "idempotency_key");



ALTER TABLE ONLY "public"."deletion_operations"
    ADD CONSTRAINT "deletion_operations_pkey" PRIMARY KEY ("actor_user_id", "operation_id");



ALTER TABLE ONLY "public"."design_brief_operation_receipts"
    ADD CONSTRAINT "design_brief_operation_receip_actor_user_id_idempotency_key_key" UNIQUE ("actor_user_id", "idempotency_key");



ALTER TABLE ONLY "public"."design_brief_operation_receipts"
    ADD CONSTRAINT "design_brief_operation_receipts_pkey" PRIMARY KEY ("receipt_id");



ALTER TABLE ONLY "public"."design_briefs"
    ADD CONSTRAINT "design_briefs_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."design_briefs"
    ADD CONSTRAINT "design_briefs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."design_briefs"
    ADD CONSTRAINT "design_briefs_project_id_key" UNIQUE ("project_id");



ALTER TABLE ONLY "public"."dfm_thread_details"
    ADD CONSTRAINT "dfm_thread_details_pkey" PRIMARY KEY ("thread_id");



ALTER TABLE ONLY "public"."dfm_thread_status_transition_receipts"
    ADD CONSTRAINT "dfm_thread_status_transition_receipts_pkey" PRIMARY KEY ("created_by", "operation_id");



ALTER TABLE ONLY "public"."documents"
    ADD CONSTRAINT "documents_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."documents"
    ADD CONSTRAINT "documents_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."domain_event_catalog"
    ADD CONSTRAINT "domain_event_catalog_pkey" PRIMARY KEY ("event_type");



ALTER TABLE ONLY "public"."domain_event_outbox"
    ADD CONSTRAINT "domain_event_outbox_aggregate_revision_key" UNIQUE ("aggregate_type", "aggregate_id", "aggregate_revision");



ALTER TABLE ONLY "public"."domain_event_outbox"
    ADD CONSTRAINT "domain_event_outbox_dedupe_key_key" UNIQUE ("dedupe_key");



ALTER TABLE ONLY "public"."domain_event_outbox"
    ADD CONSTRAINT "domain_event_outbox_event_id_key" UNIQUE ("event_id");



ALTER TABLE ONLY "public"."domain_event_outbox"
    ADD CONSTRAINT "domain_event_outbox_pkey" PRIMARY KEY ("sequence");



ALTER TABLE ONLY "public"."external_collaborator_audit_events"
    ADD CONSTRAINT "external_collaborator_audit_events_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."external_collaborator_audit_events"
    ADD CONSTRAINT "external_collaborator_audit_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."external_collaborator_grant_scopes"
    ADD CONSTRAINT "external_collaborator_grant_scopes_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."external_collaborator_grant_scopes"
    ADD CONSTRAINT "external_collaborator_grant_scopes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."external_collaborator_grants"
    ADD CONSTRAINT "external_collaborator_grants_invitation_account_key" UNIQUE ("invitation_id", "account_id");



ALTER TABLE ONLY "public"."external_collaborator_grants"
    ADD CONSTRAINT "external_collaborator_grants_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."external_collaborator_grants"
    ADD CONSTRAINT "external_collaborator_grants_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."external_collaborator_invitation_scopes"
    ADD CONSTRAINT "external_collaborator_invitation_scopes_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."external_collaborator_invitation_scopes"
    ADD CONSTRAINT "external_collaborator_invitation_scopes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."external_collaborator_invitations"
    ADD CONSTRAINT "external_collaborator_invitations_operation_key" UNIQUE ("org_id", "created_by", "operation_id");



ALTER TABLE ONLY "public"."external_collaborator_invitations"
    ADD CONSTRAINT "external_collaborator_invitations_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."external_collaborator_invitations"
    ADD CONSTRAINT "external_collaborator_invitations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."external_collaborator_invitations"
    ADD CONSTRAINT "external_collaborator_invitations_token_digest_key" UNIQUE ("token_digest");



ALTER TABLE ONLY "public"."external_contacts"
    ADD CONSTRAINT "external_contacts_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."fai_characteristics"
    ADD CONSTRAINT "fai_characteristics_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."fai_characteristics"
    ADD CONSTRAINT "fai_characteristics_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."fai_characteristics"
    ADD CONSTRAINT "fai_characteristics_report_id_sequence_key" UNIQUE ("report_id", "sequence");



ALTER TABLE ONLY "public"."fai_measurements"
    ADD CONSTRAINT "fai_measurements_characteristic_id_key" UNIQUE ("characteristic_id");



ALTER TABLE ONLY "public"."fai_measurements"
    ADD CONSTRAINT "fai_measurements_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."fai_measurements"
    ADD CONSTRAINT "fai_measurements_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."fai_operation_receipts"
    ADD CONSTRAINT "fai_operation_receipts_actor_user_id_method_canonical_route_key" UNIQUE ("actor_user_id", "method", "canonical_route", "idempotency_key");



ALTER TABLE ONLY "public"."fai_operation_receipts"
    ADD CONSTRAINT "fai_operation_receipts_pkey" PRIMARY KEY ("receipt_id");



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_project_id_report_number_key" UNIQUE ("project_id", "report_number");



ALTER TABLE ONLY "public"."file_upload_cleanup_work"
    ADD CONSTRAINT "file_upload_cleanup_work_bucket_id_storage_path_key" UNIQUE ("bucket_id", "storage_path");



ALTER TABLE ONLY "public"."file_upload_cleanup_work"
    ADD CONSTRAINT "file_upload_cleanup_work_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."file_upload_cleanup_work"
    ADD CONSTRAINT "file_upload_cleanup_work_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."file_upload_reservations"
    ADD CONSTRAINT "file_upload_reservations_actor_user_id_operation_id_key" UNIQUE ("actor_user_id", "operation_id");



ALTER TABLE ONLY "public"."file_upload_reservations"
    ADD CONSTRAINT "file_upload_reservations_committed_bucket_committed_path_key" UNIQUE ("committed_bucket", "committed_path");



ALTER TABLE ONLY "public"."file_upload_reservations"
    ADD CONSTRAINT "file_upload_reservations_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."file_upload_reservations"
    ADD CONSTRAINT "file_upload_reservations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."file_upload_reservations"
    ADD CONSTRAINT "file_upload_reservations_staging_bucket_staging_path_key" UNIQUE ("staging_bucket", "staging_path");



ALTER TABLE ONLY "public"."file_versions"
    ADD CONSTRAINT "file_versions_file_id_version_number_key" UNIQUE ("file_id", "version_number");



ALTER TABLE ONLY "public"."file_versions"
    ADD CONSTRAINT "file_versions_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."file_versions"
    ADD CONSTRAINT "file_versions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."gate_requirements"
    ADD CONSTRAINT "gate_requirements_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."gate_requirements"
    ADD CONSTRAINT "gate_requirements_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."org_invites"
    ADD CONSTRAINT "org_invites_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."org_invites"
    ADD CONSTRAINT "org_invites_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."org_invites"
    ADD CONSTRAINT "org_invites_token_key" UNIQUE ("token");



ALTER TABLE ONLY "public"."org_members"
    ADD CONSTRAINT "org_members_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."org_members"
    ADD CONSTRAINT "org_members_org_id_user_id_key" UNIQUE ("org_id", "user_id");



ALTER TABLE ONLY "public"."org_members"
    ADD CONSTRAINT "org_members_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."org_membership_audit"
    ADD CONSTRAINT "org_membership_audit_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."org_membership_audit"
    ADD CONSTRAINT "org_membership_audit_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."organization_plan_facts"
    ADD CONSTRAINT "organization_plan_facts_pkey" PRIMARY KEY ("org_id");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_slug_key" UNIQUE ("slug");



ALTER TABLE ONLY "public"."part_version_edges"
    ADD CONSTRAINT "part_version_edges_from_to_type_key" UNIQUE ("from_node_id", "to_node_id", "type");



ALTER TABLE ONLY "public"."part_version_edges"
    ADD CONSTRAINT "part_version_edges_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."part_version_edges"
    ADD CONSTRAINT "part_version_edges_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."part_version_graphs"
    ADD CONSTRAINT "part_version_graphs_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."part_version_graphs"
    ADD CONSTRAINT "part_version_graphs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_graph_id_id_key" UNIQUE ("graph_id", "id");



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."phases"
    ADD CONSTRAINT "phases_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."phases"
    ADD CONSTRAINT "phases_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."phases"
    ADD CONSTRAINT "phases_project_id_code_key" UNIQUE ("project_id", "code");



ALTER TABLE ONLY "public"."processing_artifacts"
    ADD CONSTRAINT "processing_artifacts_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."processing_artifacts"
    ADD CONSTRAINT "processing_artifacts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."processing_job_requests"
    ADD CONSTRAINT "processing_job_requests_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."processing_job_requests"
    ADD CONSTRAINT "processing_job_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."processing_job_requests"
    ADD CONSTRAINT "processing_job_requests_user_key" UNIQUE ("requested_by_user_id", "idempotency_key");



ALTER TABLE ONLY "public"."processing_jobs"
    ADD CONSTRAINT "processing_jobs_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."processing_jobs"
    ADD CONSTRAINT "processing_jobs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."project_assembly_deletions"
    ADD CONSTRAINT "project_assembly_deletions_bucket_id_storage_prefix_key" UNIQUE ("bucket_id", "storage_prefix");



ALTER TABLE ONLY "public"."project_assembly_deletions"
    ADD CONSTRAINT "project_assembly_deletions_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."project_assembly_deletions"
    ADD CONSTRAINT "project_assembly_deletions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_source_unique" UNIQUE ("source_table", "source_row_id", "source_event_type");



ALTER TABLE ONLY "public"."project_delete_operation_receipts"
    ADD CONSTRAINT "project_delete_operation_receipts_pkey" PRIMARY KEY ("requested_by", "operation_id");



ALTER TABLE ONLY "public"."project_deletion_receipts"
    ADD CONSTRAINT "project_deletion_receipts_pkey" PRIMARY KEY ("requested_by", "project_id");



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_draft_id_storage_path_key" UNIQUE ("draft_id", "storage_path");



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."project_draft_finalize_receipts"
    ADD CONSTRAINT "project_draft_finalize_receipts_actor_user_id_operation_id_key" UNIQUE ("actor_user_id", "operation_id");



ALTER TABLE ONLY "public"."project_draft_finalize_receipts"
    ADD CONSTRAINT "project_draft_finalize_receipts_pkey" PRIMARY KEY ("actor_user_id", "draft_id");



ALTER TABLE ONLY "public"."project_drafts"
    ADD CONSTRAINT "project_drafts_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."project_drafts"
    ADD CONSTRAINT "project_drafts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."project_drafts"
    ADD CONSTRAINT "project_drafts_user_id_key" UNIQUE ("user_id");



ALTER TABLE ONLY "public"."project_drawing_deletions"
    ADD CONSTRAINT "project_drawing_deletions_bucket_path_key" UNIQUE ("bucket_id", "storage_path");



ALTER TABLE ONLY "public"."project_drawing_deletions"
    ADD CONSTRAINT "project_drawing_deletions_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."project_drawing_deletions"
    ADD CONSTRAINT "project_drawing_deletions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."project_members"
    ADD CONSTRAINT "project_members_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."project_members"
    ADD CONSTRAINT "project_members_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."project_members"
    ADD CONSTRAINT "project_members_project_id_user_id_key" UNIQUE ("project_id", "user_id");



ALTER TABLE ONLY "public"."projects"
    ADD CONSTRAINT "projects_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."projects"
    ADD CONSTRAINT "projects_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_operation_id_key" UNIQUE ("operation_id");



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_requester_idempotency_key" UNIQUE ("requested_by_user_id", "idempotency_key");



ALTER TABLE ONLY "public"."review_command_receipts"
    ADD CONSTRAINT "review_command_receipts_pkey" PRIMARY KEY ("actor_user_id", "command_kind", "idempotency_key");



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_review_session_id_key" UNIQUE ("review_session_id");



ALTER TABLE ONLY "public"."review_session_assignees"
    ADD CONSTRAINT "review_session_assignees_pkey" PRIMARY KEY ("session_id", "user_id");



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_id_project_id_key" UNIQUE ("id", "project_id");



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."revision_set_files"
    ADD CONSTRAINT "revision_set_files_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."revision_set_files"
    ADD CONSTRAINT "revision_set_files_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."revision_set_files"
    ADD CONSTRAINT "revision_set_files_revision_set_id_file_version_id_key" UNIQUE ("revision_set_id", "file_version_id");



ALTER TABLE ONLY "public"."revision_sets"
    ADD CONSTRAINT "revision_sets_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."revision_sets"
    ADD CONSTRAINT "revision_sets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."sub_phases"
    ADD CONSTRAINT "sub_phases_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."sub_phases"
    ADD CONSTRAINT "sub_phases_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."external_contacts"
    ADD CONSTRAINT "supplier_contacts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "tenant_4a98d101052b8e1c2c76_key" UNIQUE ("org_id", "graph_id", "id");



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "tenant_c8198331b1236da0abe6_key" UNIQUE ("org_id", "id", "project_id");



ALTER TABLE ONLY "public"."thread_assignees"
    ADD CONSTRAINT "thread_assignees_pkey" PRIMARY KEY ("thread_id", "user_id");



ALTER TABLE ONLY "public"."thread_attachment_deletions"
    ADD CONSTRAINT "thread_attachment_deletions_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."thread_attachment_deletions"
    ADD CONSTRAINT "thread_attachment_deletions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."thread_attachment_deletions"
    ADD CONSTRAINT "thread_attachment_deletions_storage_path_key" UNIQUE ("storage_path");



ALTER TABLE ONLY "public"."thread_attachments"
    ADD CONSTRAINT "thread_attachments_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."thread_attachments"
    ADD CONSTRAINT "thread_attachments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."thread_attachments"
    ADD CONSTRAINT "thread_attachments_storage_path_key" UNIQUE ("storage_path");



ALTER TABLE ONLY "public"."thread_creation_receipts"
    ADD CONSTRAINT "thread_creation_receipts_pkey" PRIMARY KEY ("created_by", "operation_id");



ALTER TABLE ONLY "public"."thread_deletion_receipts"
    ADD CONSTRAINT "thread_deletion_receipts_pkey" PRIMARY KEY ("requested_by", "operation_id");



ALTER TABLE ONLY "public"."thread_markup_batches"
    ADD CONSTRAINT "thread_markup_batches_pkey" PRIMARY KEY ("created_by", "batch_id");



ALTER TABLE ONLY "public"."thread_markup_delete_receipts"
    ADD CONSTRAINT "thread_markup_delete_receipts_pkey" PRIMARY KEY ("created_by", "operation_id");



ALTER TABLE ONLY "public"."thread_markup_replace_receipts"
    ADD CONSTRAINT "thread_markup_replace_receipts_pkey" PRIMARY KEY ("created_by", "operation_id");



ALTER TABLE ONLY "public"."thread_message_operation_receipts"
    ADD CONSTRAINT "thread_message_operation_receipts_pkey" PRIMARY KEY ("created_by", "operation_id");



ALTER TABLE ONLY "public"."thread_messages"
    ADD CONSTRAINT "thread_messages_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."thread_messages"
    ADD CONSTRAINT "thread_messages_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."thread_title_changes"
    ADD CONSTRAINT "thread_title_changes_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."thread_title_changes"
    ADD CONSTRAINT "thread_title_changes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."version_command_receipts"
    ADD CONSTRAINT "version_command_receipts_pkey" PRIMARY KEY ("actor_user_id", "command_kind", "idempotency_key");



ALTER TABLE ONLY "public"."version_snapshots"
    ADD CONSTRAINT "version_snapshots_org_id_id_key" UNIQUE ("org_id", "id");



ALTER TABLE ONLY "public"."version_snapshots"
    ADD CONSTRAINT "version_snapshots_pkey" PRIMARY KEY ("id");



CREATE INDEX "annotations_created_by_idx" ON "public"."annotations" USING "btree" ("created_by");



CREATE UNIQUE INDEX "annotations_one_freehand_per_thread_idx" ON "public"."annotations" USING "btree" ("thread_id") WHERE ("shape" = 'freehand'::"public"."annotation_shape");



CREATE INDEX "assembly_extractions_claim_ready_idx" ON "public"."assembly_extractions" USING "btree" ("available_at", "created_at", "id") WHERE ("status" = ANY (ARRAY['pending'::"text", 'running'::"text"]));



CREATE INDEX "assembly_extractions_claimable_idx" ON "public"."assembly_extractions" USING "btree" ("available_at", "created_at", "id") WHERE ("status" = ANY (ARRAY['pending'::"text", 'running'::"text"]));



CREATE INDEX "assembly_extractions_lease_expiry_idx" ON "public"."assembly_extractions" USING "btree" ("lease_expires_at", "id") WHERE (("status" = 'running'::"text") AND ("lease_owner" IS NOT NULL));



CREATE INDEX "assembly_extractions_org_project_idx" ON "public"."assembly_extractions" USING "btree" ("org_id", "project_id");



CREATE UNIQUE INDEX "assembly_extractions_request_identity_idx" ON "public"."assembly_extractions" USING "btree" ("requested_by_user_id", "operation_id") WHERE (("requested_by_user_id" IS NOT NULL) AND ("operation_id" IS NOT NULL));



CREATE INDEX "deletion_operations_actor_created_idx" ON "public"."deletion_operations" USING "btree" ("actor_user_id", "created_at" DESC);



CREATE INDEX "dfm_status_transition_receipts_message_id_idx" ON "public"."dfm_thread_status_transition_receipts" USING "btree" ("message_id");



CREATE INDEX "dfm_status_transition_receipts_thread_id_idx" ON "public"."dfm_thread_status_transition_receipts" USING "btree" ("thread_id", "created_at");



CREATE INDEX "dfm_thread_details_tags_idx" ON "public"."dfm_thread_details" USING "gin" ("tags");



CREATE UNIQUE INDEX "documents_actor_upload_operation_key" ON "public"."documents" USING "btree" ("org_id", "uploaded_by", "upload_operation_id") WHERE ("upload_operation_id" IS NOT NULL);



CREATE UNIQUE INDEX "documents_storage_path_key" ON "public"."documents" USING "btree" ("org_id", "storage_path") WHERE ("storage_path" IS NOT NULL);



CREATE INDEX "domain_event_outbox_claim_ready_idx" ON "public"."domain_event_outbox" USING "btree" ("available_at", "sequence") WHERE (("dispatched_at" IS NULL) AND ("abandoned_at" IS NULL));



CREATE INDEX "domain_event_outbox_claimable_idx" ON "public"."domain_event_outbox" USING "btree" ("available_at", "sequence") WHERE (("dispatched_at" IS NULL) AND ("abandoned_at" IS NULL));



CREATE INDEX "domain_event_outbox_lease_expiry_idx" ON "public"."domain_event_outbox" USING "btree" ("lease_expires_at", "sequence") WHERE (("dispatched_at" IS NULL) AND ("claim_owner" IS NOT NULL));



CREATE INDEX "domain_event_outbox_org_sequence_idx" ON "public"."domain_event_outbox" USING "btree" ("org_id", "sequence");



CREATE INDEX "domain_event_outbox_project_sequence_idx" ON "public"."domain_event_outbox" USING "btree" ("project_id", "sequence") WHERE ("project_id" IS NOT NULL);



CREATE INDEX "domain_event_outbox_retention_idx" ON "public"."domain_event_outbox" USING "btree" ("expires_at", "sequence");



CREATE UNIQUE INDEX "external_collaborator_grant_file_scope_key" ON "public"."external_collaborator_grant_scopes" USING "btree" ("grant_id", "project_id", "file_id") WHERE ("file_id" IS NOT NULL);



CREATE UNIQUE INDEX "external_collaborator_grant_project_scope_key" ON "public"."external_collaborator_grant_scopes" USING "btree" ("grant_id", "project_id") WHERE ("file_id" IS NULL);



CREATE INDEX "external_collaborator_grant_scopes_file_idx" ON "public"."external_collaborator_grant_scopes" USING "btree" ("org_id", "file_id", "grant_id") WHERE ("file_id" IS NOT NULL);



CREATE INDEX "external_collaborator_grant_scopes_project_idx" ON "public"."external_collaborator_grant_scopes" USING "btree" ("org_id", "project_id", "grant_id");



CREATE INDEX "external_collaborator_grants_account_org_context_idx" ON "public"."external_collaborator_grants" USING "btree" ("account_id", "org_id", "status", "expires_at");



CREATE INDEX "external_collaborator_grants_active_account_idx" ON "public"."external_collaborator_grants" USING "btree" ("org_id", "account_id", "expires_at") WHERE (("status" = 'accepted'::"text") AND ("revoked_at" IS NULL));



CREATE UNIQUE INDEX "external_collaborator_invitation_file_scope_key" ON "public"."external_collaborator_invitation_scopes" USING "btree" ("invitation_id", "project_id", "file_id") WHERE ("file_id" IS NOT NULL);



CREATE UNIQUE INDEX "external_collaborator_invitation_project_scope_key" ON "public"."external_collaborator_invitation_scopes" USING "btree" ("invitation_id", "project_id") WHERE ("file_id" IS NULL);



CREATE INDEX "external_collaborator_invitations_email_status_idx" ON "public"."external_collaborator_invitations" USING "btree" ("normalized_email", "status", "expires_at");



CREATE INDEX "external_collaborator_invitations_org_status_idx" ON "public"."external_collaborator_invitations" USING "btree" ("org_id", "status", "expires_at");



CREATE INDEX "file_upload_cleanup_work_pending_idx" ON "public"."file_upload_cleanup_work" USING "btree" ("actor_user_id", "created_at", "id") WHERE ("completed_at" IS NULL);



CREATE INDEX "file_upload_reservations_actor_state_idx" ON "public"."file_upload_reservations" USING "btree" ("actor_user_id", "state", "created_at");



CREATE INDEX "file_upload_reservations_draft_idx" ON "public"."file_upload_reservations" USING "btree" ("draft_id", "state") WHERE ("draft_id" IS NOT NULL);



CREATE INDEX "file_upload_reservations_project_idx" ON "public"."file_upload_reservations" USING "btree" ("project_id", "state") WHERE ("project_id" IS NOT NULL);



CREATE INDEX "idx_annotations_file_version" ON "public"."annotations" USING "btree" ("file_version_id");



CREATE INDEX "idx_annotations_thread" ON "public"."annotations" USING "btree" ("thread_id");



CREATE INDEX "idx_assembly_extractions_status" ON "public"."assembly_extractions" USING "btree" ("status");



CREATE INDEX "idx_documents_project" ON "public"."documents" USING "btree" ("project_id", "created_at" DESC);



CREATE INDEX "idx_external_contacts_org" ON "public"."external_contacts" USING "btree" ("org_id");



CREATE INDEX "idx_fai_characteristics_report" ON "public"."fai_characteristics" USING "btree" ("report_id");



CREATE INDEX "idx_fai_measurements_characteristic" ON "public"."fai_measurements" USING "btree" ("characteristic_id");



CREATE INDEX "idx_fai_reports_file_version" ON "public"."fai_reports" USING "btree" ("file_version_id");



CREATE INDEX "idx_fai_reports_phase" ON "public"."fai_reports" USING "btree" ("phase_id");



CREATE INDEX "idx_fai_reports_project" ON "public"."fai_reports" USING "btree" ("project_id", "created_at" DESC);



CREATE INDEX "idx_file_versions_file" ON "public"."file_versions" USING "btree" ("file_id");



CREATE INDEX "idx_file_versions_storage_path" ON "public"."file_versions" USING "btree" ("storage_path");



CREATE INDEX "idx_files_project" ON "public"."files" USING "btree" ("project_id");



CREATE INDEX "idx_org_invites_email_status_expires" ON "public"."org_invites" USING "btree" ("email", "status", "expires_at");



CREATE UNIQUE INDEX "idx_org_invites_one_pending_email" ON "public"."org_invites" USING "btree" ("org_id", "email") WHERE ("status" = 'pending'::"public"."invite_status");



CREATE INDEX "idx_org_invites_org_status_created" ON "public"."org_invites" USING "btree" ("org_id", "status", "created_at" DESC);



CREATE INDEX "idx_org_members_org" ON "public"."org_members" USING "btree" ("org_id");



CREATE INDEX "idx_org_members_org_user_role_key" ON "public"."org_members" USING "btree" ("org_id", "user_id", "role_key");



CREATE UNIQUE INDEX "idx_org_members_single_owner" ON "public"."org_members" USING "btree" ("org_id") WHERE ("role_key" = 'org.owner'::"text");



CREATE INDEX "idx_org_members_user" ON "public"."org_members" USING "btree" ("user_id");



CREATE INDEX "idx_org_membership_audit_org_created" ON "public"."org_membership_audit" USING "btree" ("org_id", "created_at" DESC);



CREATE INDEX "idx_part_version_edges_graph_id" ON "public"."part_version_edges" USING "btree" ("graph_id");



CREATE INDEX "idx_part_version_nodes_graph_id" ON "public"."part_version_nodes" USING "btree" ("graph_id");



CREATE INDEX "idx_phases_project" ON "public"."phases" USING "btree" ("project_id");



CREATE INDEX "idx_processing_artifacts_file_version" ON "public"."processing_artifacts" USING "btree" ("file_version_id");



CREATE UNIQUE INDEX "idx_processing_artifacts_version_kind" ON "public"."processing_artifacts" USING "btree" ("file_version_id", "kind");



CREATE INDEX "idx_processing_jobs_file_version" ON "public"."processing_jobs" USING "btree" ("file_version_id");



CREATE UNIQUE INDEX "idx_processing_jobs_inflight" ON "public"."processing_jobs" USING "btree" ("file_version_id") WHERE ("status" = ANY (ARRAY['queued'::"public"."processing_job_status", 'processing'::"public"."processing_job_status"]));



CREATE INDEX "idx_processing_jobs_status" ON "public"."processing_jobs" USING "btree" ("status");



CREATE UNIQUE INDEX "idx_profiles_email_lower" ON "public"."profiles" USING "btree" ("lower"("email"));



CREATE INDEX "idx_project_audit_events_actor" ON "public"."project_audit_events" USING "btree" ("actor_user_id", "event_at" DESC) WHERE ("actor_user_id" IS NOT NULL);



CREATE INDEX "idx_project_audit_events_correlation" ON "public"."project_audit_events" USING "btree" ("correlation_id", "event_at") WHERE ("correlation_id" IS NOT NULL);



CREATE INDEX "idx_project_audit_events_event_type" ON "public"."project_audit_events" USING "btree" ("project_id", "source_event_type", "event_at" DESC);



CREATE INDEX "idx_project_audit_events_project_time" ON "public"."project_audit_events" USING "btree" ("project_id", "event_at", "id");



CREATE INDEX "idx_project_audit_events_source" ON "public"."project_audit_events" USING "btree" ("source_table", "source_row_id", "source_event_type");



CREATE INDEX "idx_project_members_project" ON "public"."project_members" USING "btree" ("project_id");



CREATE INDEX "idx_project_members_project_user_role_key" ON "public"."project_members" USING "btree" ("project_id", "user_id", "role_key");



CREATE INDEX "idx_project_members_user" ON "public"."project_members" USING "btree" ("user_id");



CREATE INDEX "idx_projects_org" ON "public"."projects" USING "btree" ("org_id");



CREATE INDEX "idx_report_runs_file_scope" ON "public"."report_runs" USING "btree" ("project_id", "file_id", "file_version_id", "created_at" DESC);



CREATE INDEX "idx_report_runs_project_status" ON "public"."report_runs" USING "btree" ("project_id", "status", "created_at" DESC);



CREATE INDEX "idx_report_runs_review_scope" ON "public"."report_runs" USING "btree" ("project_id", "review_session_id", "created_at" DESC) WHERE ("review_session_id" IS NOT NULL);



CREATE INDEX "idx_report_runs_revision_scope" ON "public"."report_runs" USING "btree" ("project_id", "revision_set_id", "created_at" DESC) WHERE ("revision_set_id" IS NOT NULL);



CREATE INDEX "idx_review_decisions_project_decided_at" ON "public"."review_decisions" USING "btree" ("project_id", "decided_at" DESC);



CREATE INDEX "idx_review_decisions_session" ON "public"."review_decisions" USING "btree" ("review_session_id");



CREATE INDEX "idx_review_session_assignees_completion" ON "public"."review_session_assignees" USING "btree" ("session_id", "responsibility", "completed_at");



CREATE INDEX "idx_review_session_assignees_user_responsibility" ON "public"."review_session_assignees" USING "btree" ("user_id", "responsibility", "session_id");



CREATE INDEX "idx_review_sessions_part_version_node" ON "public"."review_sessions" USING "btree" ("part_version_node_id") WHERE ("part_version_node_id" IS NOT NULL);



CREATE INDEX "idx_review_sessions_project" ON "public"."review_sessions" USING "btree" ("project_id", "created_at" DESC);



CREATE INDEX "idx_revision_sets_project" ON "public"."revision_sets" USING "btree" ("project_id", "created_at" DESC);



CREATE INDEX "idx_rsf_file_version" ON "public"."revision_set_files" USING "btree" ("file_version_id");



CREATE UNIQUE INDEX "idx_rsf_one_primary_drawing" ON "public"."revision_set_files" USING "btree" ("revision_set_id") WHERE ("role" = 'primary_drawing'::"text");



CREATE UNIQUE INDEX "idx_rsf_one_supporting_model" ON "public"."revision_set_files" USING "btree" ("revision_set_id") WHERE ("role" = 'supporting_model'::"text");



CREATE INDEX "idx_rsf_revision_set" ON "public"."revision_set_files" USING "btree" ("revision_set_id");



CREATE INDEX "idx_sub_phases_phase" ON "public"."sub_phases" USING "btree" ("phase_id");



CREATE INDEX "idx_thread_messages_thread" ON "public"."thread_messages" USING "btree" ("thread_id", "created_at");



CREATE INDEX "idx_thread_title_changes_project" ON "public"."thread_title_changes" USING "btree" ("project_id");



CREATE INDEX "idx_thread_title_changes_thread" ON "public"."thread_title_changes" USING "btree" ("thread_id", "changed_at");



CREATE INDEX "idx_threads_file_version" ON "public"."threads" USING "btree" ("file_version_id");



CREATE INDEX "idx_threads_project" ON "public"."threads" USING "btree" ("project_id", "updated_at" DESC);



CREATE INDEX "idx_version_snapshots_project_created" ON "public"."version_snapshots" USING "btree" ("project_id", "created_at" DESC);



CREATE INDEX "idx_version_snapshots_project_snapshot" ON "public"."version_snapshots" USING "btree" ("project_id", "snapshot_id");



CREATE INDEX "idx_version_snapshots_triggered_by" ON "public"."version_snapshots" USING "btree" ("triggered_by_version_id");



CREATE INDEX "org_members_user_org_context_idx" ON "public"."org_members" USING "btree" ("user_id", "org_id");



CREATE UNIQUE INDEX "part_version_graphs_file_component_key" ON "public"."part_version_graphs" USING "btree" ("file_id", COALESCE("component_ref", ''::"text"));



CREATE UNIQUE INDEX "part_version_nodes_graph_label_key" ON "public"."part_version_nodes" USING "btree" ("graph_id", "lower"("label")) WHERE ("status" <> 'deleted'::"public"."part_version_node_status");



CREATE INDEX "processing_artifacts_job_idx" ON "public"."processing_artifacts" USING "btree" ("produced_by_job_id", "created_at");



CREATE INDEX "processing_artifacts_org_project_version_idx" ON "public"."processing_artifacts" USING "btree" ("org_id", "project_id", "file_version_id");



CREATE INDEX "processing_job_requests_job_idx" ON "public"."processing_job_requests" USING "btree" ("job_id");



CREATE INDEX "processing_jobs_claim_ready_idx" ON "public"."processing_jobs" USING "btree" ("available_at", "created_at", "id") WHERE ("status" = ANY (ARRAY['queued'::"public"."processing_job_status", 'processing'::"public"."processing_job_status"]));



CREATE INDEX "processing_jobs_claimable_idx" ON "public"."processing_jobs" USING "btree" ("available_at", "created_at", "id") WHERE ("status" = ANY (ARRAY['queued'::"public"."processing_job_status", 'processing'::"public"."processing_job_status"]));



CREATE INDEX "processing_jobs_lease_expiry_idx" ON "public"."processing_jobs" USING "btree" ("lease_expires_at", "id") WHERE (("status" = 'processing'::"public"."processing_job_status") AND ("claim_owner" IS NOT NULL));



CREATE INDEX "processing_jobs_org_project_idx" ON "public"."processing_jobs" USING "btree" ("org_id", "project_id");



CREATE INDEX "processing_jobs_project_projection_idx" ON "public"."processing_jobs" USING "btree" ("file_version_id", "created_at" DESC);



CREATE INDEX "project_assembly_deletions_pending_idx" ON "public"."project_assembly_deletions" USING "btree" ("actor_user_id", "created_at", "id") WHERE ("completed_at" IS NULL);



CREATE INDEX "project_deletion_receipts_project_id_idx" ON "public"."project_deletion_receipts" USING "btree" ("project_id");



CREATE INDEX "project_draft_files_draft_order_idx" ON "public"."project_draft_files" USING "btree" ("draft_id", "upload_order", "created_at", "id");



CREATE INDEX "project_draft_files_user_id_idx" ON "public"."project_draft_files" USING "btree" ("user_id");



CREATE INDEX "project_drafts_user_id_idx" ON "public"."project_drafts" USING "btree" ("user_id");



CREATE INDEX "project_drawing_deletions_project_idx" ON "public"."project_drawing_deletions" USING "btree" ("project_id", "created_at");



CREATE INDEX "project_drawing_deletions_requested_by_idx" ON "public"."project_drawing_deletions" USING "btree" ("requested_by");



CREATE INDEX "project_drawing_deletions_requester_pending_idx" ON "public"."project_drawing_deletions" USING "btree" ("requested_by", "created_at") WHERE ("completed_at" IS NULL);



CREATE INDEX "project_members_added_by_idx" ON "public"."project_members" USING "btree" ("added_by");



CREATE INDEX "project_members_role_key_idx" ON "public"."project_members" USING "btree" ("role_key");



CREATE INDEX "project_members_user_org_project_context_idx" ON "public"."project_members" USING "btree" ("user_id", "org_id", "project_id");



CREATE INDEX "report_runs_claim_ready_idx" ON "public"."report_runs" USING "btree" ("available_at", "created_at", "id") WHERE ("status" <> ALL (ARRAY['succeeded'::"public"."report_run_status", 'failed'::"public"."report_run_status"]));



CREATE INDEX "report_runs_claimable_idx" ON "public"."report_runs" USING "btree" ("available_at", "created_at", "id") WHERE ("status" <> ALL (ARRAY['succeeded'::"public"."report_run_status", 'failed'::"public"."report_run_status"]));



CREATE INDEX "report_runs_latest_project_timeline_idx" ON "public"."report_runs" USING "btree" ("project_id", "report_type", "created_at" DESC, "id" DESC);



CREATE INDEX "report_runs_lease_expiry_idx" ON "public"."report_runs" USING "btree" ("lease_expires_at", "id") WHERE (("lease_owner" IS NOT NULL) AND ("status" <> ALL (ARRAY['succeeded'::"public"."report_run_status", 'failed'::"public"."report_run_status"])));



CREATE UNIQUE INDEX "review_sessions_one_open_per_node" ON "public"."review_sessions" USING "btree" ("part_version_node_id") WHERE (("part_version_node_id" IS NOT NULL) AND ("status" <> 'closed'::"public"."review_session_status"));



CREATE INDEX "tenant_fk_00568c4cbb9952b4530c" ON "public"."thread_title_changes" USING "btree" ("org_id", "thread_id");



CREATE INDEX "tenant_fk_04c22bc769cd87c0328c" ON "public"."review_decisions" USING "btree" ("org_id", "review_session_id");



CREATE INDEX "tenant_fk_05364d5d0c7afdbecb09" ON "public"."version_snapshots" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_09ed8466996824fa7b1b" ON "public"."fai_operation_receipts" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_0d3ec2a519176ea9b9d1" ON "public"."assembly_extractions" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_0d96ee9b3e5e77c8198d" ON "public"."fai_measurements" USING "btree" ("org_id", "characteristic_id");



CREATE INDEX "tenant_fk_0da8c8d8d999cc930491" ON "public"."sub_phases" USING "btree" ("org_id", "phase_id");



CREATE INDEX "tenant_fk_1102092f63155b0b9152" ON "public"."thread_messages" USING "btree" ("org_id", "thread_id");



CREATE INDEX "tenant_fk_122d133c6f66faa76ddb" ON "public"."review_sessions" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_1423f5d403a98c4280ce" ON "public"."review_sessions" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_176c1a0268d63d9dd841" ON "public"."review_sessions" USING "btree" ("org_id", "revision_set_id");



CREATE INDEX "tenant_fk_248069124747de99f311" ON "public"."part_version_graphs" USING "btree" ("org_id", "file_id");



CREATE INDEX "tenant_fk_2584967859a496cbc18f" ON "public"."review_decisions" USING "btree" ("org_id", "review_session_id", "project_id");



CREATE INDEX "tenant_fk_2619318353d4c8206004" ON "public"."thread_attachments" USING "btree" ("org_id", "thread_id");



CREATE INDEX "tenant_fk_2746930079ccac9dd4c8" ON "public"."project_members" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_2824c7a514ff0b9d79fb" ON "public"."part_version_edges" USING "btree" ("org_id", "graph_id", "from_node_id");



CREATE INDEX "tenant_fk_329c956ebdb0afeb5908" ON "public"."project_drafts" USING "btree" ("org_id", "prepared_project_id");



CREATE INDEX "tenant_fk_32d5aaa8e7b504b33c43" ON "public"."gate_requirements" USING "btree" ("org_id", "sub_phase_id");



CREATE INDEX "tenant_fk_32dd8c3aa84ef12805f5" ON "public"."org_membership_audit" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_3b2df62bc3226696542c" ON "public"."review_decisions" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_3dca65f33d0e3f181962" ON "public"."threads" USING "btree" ("org_id", "review_session_id");



CREATE INDEX "tenant_fk_434a8212772cee39ab8e" ON "public"."review_decisions" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_43a2c05ec0edc6dfe600" ON "public"."part_version_nodes" USING "btree" ("org_id", "graph_id", "baseline_version_id");



CREATE INDEX "tenant_fk_460189100fc98fc40295" ON "public"."fai_characteristics" USING "btree" ("org_id", "annotation_id");



CREATE INDEX "tenant_fk_4f04d68eb80b867adc65" ON "public"."fai_reports" USING "btree" ("org_id", "external_contact_id");



CREATE INDEX "tenant_fk_50752c411d68b204b0a4" ON "public"."documents" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_507ad7578587e974a73e" ON "public"."fai_reports" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_546285797175958611df" ON "public"."annotations" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_551e7f466c5c92855780" ON "public"."project_draft_files" USING "btree" ("org_id", "draft_id");



CREATE INDEX "tenant_fk_6134673152a693d316d4" ON "public"."files" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_624c0a0d284f2142a95b" ON "public"."project_audit_events" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_63ad796f14525c19d224" ON "public"."file_versions" USING "btree" ("org_id", "file_id");



CREATE INDEX "tenant_fk_649493a27dc4269abeb2" ON "public"."files" USING "btree" ("org_id", "current_version_id");



CREATE INDEX "tenant_fk_64d746fb5e2e71baf266" ON "public"."revision_set_files" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_652abf5db2494e1a7af3" ON "public"."annotations" USING "btree" ("org_id", "thread_id");



CREATE INDEX "tenant_fk_6ba914ab2c6d42fd19b2" ON "public"."processing_artifacts" USING "btree" ("org_id", "produced_by_job_id");



CREATE INDEX "tenant_fk_7056503b70278c11f5d6" ON "public"."report_runs" USING "btree" ("org_id", "revision_set_id");



CREATE INDEX "tenant_fk_73b13cdacf62e5d2139b" ON "public"."fai_reports" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_769be7f20055d008ffb8" ON "public"."project_draft_files" USING "btree" ("org_id", "prepared_file_id");



CREATE INDEX "tenant_fk_7b68bd9d73ab83e08a92" ON "public"."part_version_nodes" USING "btree" ("org_id", "graph_id", "source_node_id");



CREATE INDEX "tenant_fk_7d2e5cde4e2f02621e80" ON "public"."project_audit_events" USING "btree" ("org_id", "actor_org_id");



CREATE INDEX "tenant_fk_828eb617a3ca27f7d017" ON "public"."org_membership_audit" USING "btree" ("org_id", "invite_id");



CREATE INDEX "tenant_fk_83e36d2181ddefd54c06" ON "public"."design_briefs" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_8c44786517270f356389" ON "public"."fai_characteristics" USING "btree" ("org_id", "report_id");



CREATE INDEX "tenant_fk_8da5e745f6101b7a0ceb" ON "public"."dfm_thread_details" USING "btree" ("org_id", "thread_id");



CREATE INDEX "tenant_fk_9058a0ba32563aa313de" ON "public"."revision_set_files" USING "btree" ("org_id", "revision_set_id");



CREATE INDEX "tenant_fk_915fec928fbd55764c1d" ON "public"."part_version_edges" USING "btree" ("org_id", "graph_id", "to_node_id");



CREATE INDEX "tenant_fk_995bf690b525d6067d09" ON "public"."report_runs" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_9e3e53b4d4d076f20dff" ON "public"."phases" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_a4fbf2798116daebd9b5" ON "public"."review_sessions" USING "btree" ("org_id", "part_version_node_id");



CREATE INDEX "tenant_fk_a61d92e454892b172479" ON "public"."fai_operation_receipts" USING "btree" ("org_id", "report_id");



CREATE INDEX "tenant_fk_ac1f4a7091d0ce217e58" ON "public"."processing_job_requests" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_ad941e44297f43327bb3" ON "public"."thread_assignees" USING "btree" ("org_id", "thread_id");



CREATE INDEX "tenant_fk_ae2263903668f49de671" ON "public"."design_brief_operation_receipts" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_b12acaf7ffa1f446c6c9" ON "public"."report_runs" USING "btree" ("org_id", "file_id");



CREATE INDEX "tenant_fk_bb98f7892e57962f1854" ON "public"."threads" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_bc071c0e9e1690b174f2" ON "public"."review_decisions" USING "btree" ("org_id", "revision_set_id");



CREATE INDEX "tenant_fk_bfded87316c37a44cec3" ON "public"."report_runs" USING "btree" ("org_id", "review_session_id");



CREATE INDEX "tenant_fk_c23f4a40e9fa0543cfb1" ON "public"."review_session_assignees" USING "btree" ("org_id", "session_id");



CREATE INDEX "tenant_fk_c2fc6369d3e3f85ea9b7" ON "public"."threads" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_c77757c15bcacd8192e3" ON "public"."part_version_nodes" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_c803e48dba91c09fa03c" ON "public"."processing_artifacts" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_c9669c2a26b70d119cbc" ON "public"."revision_sets" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_cb72b18e7129dcd1e45d" ON "public"."report_runs" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_cd257dfdb17a8732c716" ON "public"."documents" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_d70f2b4fb5546f27f8b2" ON "public"."fai_reports" USING "btree" ("org_id", "phase_id");



CREATE INDEX "tenant_fk_e3c9e21498091f26c483" ON "public"."project_draft_files" USING "btree" ("org_id", "prepared_file_version_id");



CREATE INDEX "tenant_fk_e6863444f6954b86c36b" ON "public"."processing_jobs" USING "btree" ("org_id", "file_version_id");



CREATE INDEX "tenant_fk_eb3a5ad714f282a5332d" ON "public"."file_upload_cleanup_work" USING "btree" ("org_id", "reservation_id");



CREATE INDEX "tenant_fk_f4615e1399ee42b850b4" ON "public"."version_snapshots" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_f765c569ee5ef415b759" ON "public"."processing_job_requests" USING "btree" ("org_id", "job_id");



CREATE INDEX "tenant_fk_f896e64774a9a0014893" ON "public"."version_snapshots" USING "btree" ("org_id", "triggered_by_version_id");



CREATE INDEX "tenant_fk_fa06ba77d2292e047b7e" ON "public"."version_snapshots" USING "btree" ("org_id", "file_id");



CREATE INDEX "tenant_fk_fb2c2eb91e43f0009bcd" ON "public"."thread_title_changes" USING "btree" ("org_id", "project_id");



CREATE INDEX "tenant_fk_fbdf2c5c5246fe1c1233" ON "public"."revision_sets" USING "btree" ("org_id", "primary_file_version_id");



CREATE INDEX "tenant_org_10c084dba77770a95acc" ON "public"."thread_markup_batches" USING "btree" ("org_id");



CREATE INDEX "tenant_org_1b386cdde14389a85f0c" ON "public"."deletion_operations" USING "btree" ("org_id");



CREATE INDEX "tenant_org_2782884a5b2924f42f27" ON "public"."domain_event_outbox" USING "btree" ("org_id");



CREATE INDEX "tenant_org_47272d54ad621567e95f" ON "public"."dfm_thread_status_transition_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_4a5ac620961a3ea1d848" ON "public"."version_command_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_71cdb33439024545dd9b" ON "public"."review_command_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_7b51d14069b5cf4f9e03" ON "public"."project_draft_finalize_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_85428db5c7257e400373" ON "public"."thread_message_operation_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_b397a4491d124163b4b2" ON "public"."thread_markup_replace_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_c32bf930bf184bfe805b" ON "public"."collaboration_command_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_dd81da03daa40d428fc6" ON "public"."thread_deletion_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_defb932fefefffd18282" ON "public"."project_delete_operation_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_ed0e5ac440839b5df91c" ON "public"."project_deletion_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_f27e980b3026ae94dcea" ON "public"."thread_markup_delete_receipts" USING "btree" ("org_id");



CREATE INDEX "tenant_org_f2bdeee822d3735cbc43" ON "public"."thread_creation_receipts" USING "btree" ("org_id");



CREATE INDEX "thread_assignees_assigned_by_idx" ON "public"."thread_assignees" USING "btree" ("assigned_by");



CREATE INDEX "thread_assignees_user_id_idx" ON "public"."thread_assignees" USING "btree" ("user_id");



CREATE INDEX "thread_attachment_deletions_attachment_requester_pending_idx" ON "public"."thread_attachment_deletions" USING "btree" ("attachment_id", "requested_by") WHERE ("completed_at" IS NULL);



CREATE INDEX "thread_attachment_deletions_operation_idx" ON "public"."thread_attachment_deletions" USING "btree" ("requested_by", "client_operation_id") WHERE ("client_operation_id" IS NOT NULL);



CREATE INDEX "thread_attachment_deletions_project_idx" ON "public"."thread_attachment_deletions" USING "btree" ("project_id", "created_at");



CREATE INDEX "thread_attachment_deletions_requested_by_idx" ON "public"."thread_attachment_deletions" USING "btree" ("requested_by");



CREATE INDEX "thread_attachment_deletions_requester_pending_idx" ON "public"."thread_attachment_deletions" USING "btree" ("requested_by", "created_at") WHERE ("completed_at" IS NULL);



CREATE INDEX "thread_attachment_deletions_thread_idx" ON "public"."thread_attachment_deletions" USING "btree" ("thread_id", "created_at");



CREATE INDEX "thread_attachment_deletions_uploader_idx" ON "public"."thread_attachment_deletions" USING "btree" ("uploaded_by", "project_id", "created_at");



CREATE INDEX "thread_attachments_thread_id_idx" ON "public"."thread_attachments" USING "btree" ("thread_id");



CREATE INDEX "thread_attachments_thread_status_idx" ON "public"."thread_attachments" USING "btree" ("thread_id", "status", "expires_at");



CREATE INDEX "thread_attachments_uploaded_by_idx" ON "public"."thread_attachments" USING "btree" ("uploaded_by");



CREATE UNIQUE INDEX "thread_attachments_uploader_operation_idx" ON "public"."thread_attachments" USING "btree" ("uploaded_by", "client_operation_id") WHERE ("client_operation_id" IS NOT NULL);



CREATE INDEX "thread_creation_receipts_thread_id_idx" ON "public"."thread_creation_receipts" USING "btree" ("thread_id");



CREATE INDEX "thread_deletion_receipts_project_id_idx" ON "public"."thread_deletion_receipts" USING "btree" ("project_id", "deleted_at");



CREATE INDEX "thread_deletion_receipts_requester_thread_idx" ON "public"."thread_deletion_receipts" USING "btree" ("requested_by", "thread_id");



CREATE INDEX "thread_deletion_receipts_thread_id_idx" ON "public"."thread_deletion_receipts" USING "btree" ("thread_id");



CREATE INDEX "thread_markup_batches_annotation_id_idx" ON "public"."thread_markup_batches" USING "btree" ("annotation_id");



CREATE INDEX "thread_markup_batches_thread_id_idx" ON "public"."thread_markup_batches" USING "btree" ("thread_id");



CREATE INDEX "thread_markup_delete_receipts_thread_id_idx" ON "public"."thread_markup_delete_receipts" USING "btree" ("thread_id");



CREATE INDEX "thread_markup_replace_receipts_thread_id_idx" ON "public"."thread_markup_replace_receipts" USING "btree" ("thread_id");



CREATE INDEX "thread_message_operation_receipts_message_id_idx" ON "public"."thread_message_operation_receipts" USING "btree" ("message_id");



CREATE INDEX "thread_message_operation_receipts_thread_id_idx" ON "public"."thread_message_operation_receipts" USING "btree" ("thread_id");



CREATE INDEX "threads_created_by_idx" ON "public"."threads" USING "btree" ("created_by");



CREATE UNIQUE INDEX "threads_creator_operation_idx" ON "public"."threads" USING "btree" ("created_by", "client_operation_id") WHERE ("client_operation_id" IS NOT NULL);



CREATE INDEX "threads_resolved_by_idx" ON "public"."threads" USING "btree" ("resolved_by");



CREATE INDEX "threads_review_session_id_idx" ON "public"."threads" USING "btree" ("review_session_id");



CREATE UNIQUE INDEX "unique_project_file_name" ON "public"."files" USING "btree" ("project_id", "lower"("btrim"("name", ' 	
'::"text"))) WHERE ("deleted_at" IS NULL);



COMMENT ON INDEX "public"."unique_project_file_name" IS 'One case-insensitive, ASCII-boundary-whitespace-normalized live filename per project; soft-deleted names may be reused.';



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."annotations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."assembly_extractions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."collaboration_command_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."deletion_operations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', '[]project_ids', 'id', 'files', 'file_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."design_brief_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."design_briefs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."dfm_thread_details" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."dfm_thread_status_transition_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'thread_messages', 'message_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."documents" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."domain_event_outbox" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_audit_events" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_grant_scopes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_grants" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_invitation_scopes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_invitations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."external_contacts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."fai_characteristics" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('fai_reports', 'report_id', 'id', 'annotations', 'annotation_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."fai_measurements" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('fai_characteristics', 'characteristic_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."fai_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'fai_reports', 'report_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."fai_reports" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'phases', 'phase_id', 'id', 'file_versions', 'file_version_id', 'id', 'external_contacts', 'external_contact_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."file_upload_cleanup_work" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('file_upload_reservations', 'reservation_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."file_upload_reservations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('project_drafts', 'draft_id', 'id', 'projects', 'project_id', 'id', 'project_draft_files', 'replace_draft_file_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."file_versions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('files', 'file_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."files" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'file_versions', 'current_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."gate_requirements" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('sub_phases', 'sub_phase_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."org_invites" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."org_members" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."org_membership_audit" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'org_invites', 'invite_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."organization_plan_facts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('@self', 'id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."part_version_edges" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('part_version_graphs', 'graph_id', 'id', 'part_version_nodes', 'from_node_id', 'id', 'part_version_nodes', 'to_node_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."part_version_graphs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('files', 'file_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."part_version_nodes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('part_version_graphs', 'graph_id', 'id', 'file_versions', 'file_version_id', 'id', 'part_version_nodes', 'source_node_id', 'id', 'part_version_nodes', 'baseline_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."phases" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."processing_artifacts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('file_versions', 'file_version_id', 'id', 'processing_jobs', 'produced_by_job_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."processing_job_requests" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('file_versions', 'file_version_id', 'id', 'processing_jobs', 'job_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."processing_jobs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_assembly_deletions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_audit_events" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'organizations', 'actor_org_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_delete_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_deletion_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_draft_files" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('project_drafts', 'draft_id', 'id', 'files', 'prepared_file_id', 'id', 'file_versions', 'prepared_file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_draft_finalize_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('project_drafts', 'draft_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_drafts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'prepared_project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_drawing_deletions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."project_members" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'project_invites', 'project_invite_id', 'id', 'share_links', 'share_link_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."projects" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"();



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."report_runs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'review_sessions', 'review_session_id', 'id', 'revision_sets', 'revision_set_id', 'id', 'files', 'file_id', 'id', 'file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."review_command_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."review_decisions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('review_sessions', 'review_session_id', 'id', 'projects', 'project_id', 'id', 'file_versions', 'file_version_id', 'id', 'revision_sets', 'revision_set_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."review_session_assignees" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('review_sessions', 'session_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."review_sessions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'file_versions', 'file_version_id', 'id', 'revision_sets', 'revision_set_id', 'id', 'part_version_nodes', 'part_version_node_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."revision_set_files" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('revision_sets', 'revision_set_id', 'id', 'file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."revision_sets" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'file_versions', 'primary_file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."sub_phases" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('phases', 'phase_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_assignees" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_attachment_deletions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'projects', 'project_id', 'id', 'thread_attachments', 'attachment_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_attachments" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_creation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'thread_messages', 'message_id', 'id', 'annotations', 'annotation_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_deletion_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_markup_batches" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'annotations', 'annotation_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_markup_delete_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'annotations', 'annotation_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_markup_replace_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'annotations', 'annotation_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_message_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'thread_messages', 'message_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_messages" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."thread_title_changes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('threads', 'thread_id', 'id', 'projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'review_sessions', 'review_session_id', 'id', 'file_versions', 'file_version_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."version_command_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id');



CREATE OR REPLACE TRIGGER "00_tenant_org_guard" BEFORE INSERT OR UPDATE ON "public"."version_snapshots" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_tenant_identity"('projects', 'project_id', 'id', 'files', 'file_id', 'id', 'file_versions', 'file_version_id', 'id', 'file_versions', 'triggered_by_version_id', 'id');



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."annotations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."assembly_extractions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."collaboration_command_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."deletion_operations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."design_brief_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."design_briefs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."dfm_thread_details" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."dfm_thread_status_transition_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."documents" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."domain_event_outbox" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_audit_events" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_grant_scopes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_grants" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_invitation_scopes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_invitations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."external_contacts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."fai_characteristics" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."fai_measurements" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."fai_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."fai_reports" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."file_upload_cleanup_work" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."file_upload_reservations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."file_versions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."files" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."gate_requirements" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."org_invites" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."org_members" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."org_membership_audit" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."organization_plan_facts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."part_version_edges" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."part_version_graphs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."part_version_nodes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."phases" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."processing_artifacts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."processing_job_requests" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."processing_jobs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_assembly_deletions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_audit_events" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_delete_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_deletion_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_draft_files" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_draft_finalize_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_drafts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_drawing_deletions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."project_members" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."projects" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."report_runs" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."review_command_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."review_decisions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."review_session_assignees" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."review_sessions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."revision_set_files" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."revision_sets" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."sub_phases" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_assignees" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_attachment_deletions" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_attachments" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_creation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_deletion_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_markup_batches" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_markup_delete_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_markup_replace_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_message_operation_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_messages" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."thread_title_changes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."version_command_receipts" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "01_current_tenant_write_guard" BEFORE INSERT OR UPDATE ON "public"."version_snapshots" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_current_tenant_write"();



CREATE OR REPLACE TRIGGER "annotations_emit_collaboration_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."annotations" FOR EACH ROW EXECUTE FUNCTION "public"."collaboration_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "annotations_identity_immutable" BEFORE UPDATE ON "public"."annotations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_annotation_identity_immutable"();



CREATE OR REPLACE TRIGGER "annotations_set_updated_at" BEFORE UPDATE ON "public"."annotations" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "annotations_validate_freehand_scope" BEFORE INSERT OR UPDATE OF "thread_id", "file_version_id", "shape", "geometry" ON "public"."annotations" FOR EACH ROW EXECUTE FUNCTION "public"."validate_freehand_annotation_scope"();



CREATE OR REPLACE TRIGGER "assembly_extractions_advance_revision" BEFORE UPDATE OF "status" ON "public"."assembly_extractions" FOR EACH ROW EXECUTE FUNCTION "public"."assembly_extractions_advance_revision"();



CREATE OR REPLACE TRIGGER "assembly_extractions_emit_domain_event" AFTER INSERT OR UPDATE OF "status" ON "public"."assembly_extractions" FOR EACH ROW EXECUTE FUNCTION "public"."assembly_extractions_emit_domain_event"();



CREATE OR REPLACE TRIGGER "assembly_extractions_prepare_scope" BEFORE INSERT OR UPDATE ON "public"."assembly_extractions" FOR EACH ROW EXECUTE FUNCTION "private"."prepare_assembly_job_scope"();



CREATE OR REPLACE TRIGGER "audit_fai_report_insert_trigger" AFTER INSERT ON "public"."fai_reports" FOR EACH ROW EXECUTE FUNCTION "public"."audit_fai_report_insert"();



CREATE OR REPLACE TRIGGER "audit_fai_report_status_update_trigger" AFTER UPDATE OF "status" ON "public"."fai_reports" FOR EACH ROW EXECUTE FUNCTION "public"."audit_fai_report_status_update"();



CREATE OR REPLACE TRIGGER "audit_phase_status_update_trigger" AFTER UPDATE OF "status" ON "public"."phases" FOR EACH ROW EXECUTE FUNCTION "public"."audit_phase_status_update"();



CREATE OR REPLACE TRIGGER "audit_project_insert_trigger" AFTER INSERT ON "public"."projects" FOR EACH ROW EXECUTE FUNCTION "public"."audit_project_insert"();



CREATE OR REPLACE TRIGGER "capture_snapshot" AFTER UPDATE OF "current_version_id" ON "public"."files" FOR EACH ROW WHEN ((("new"."current_version_id" IS DISTINCT FROM "old"."current_version_id") AND ("new"."current_version_id" IS NOT NULL))) EXECUTE FUNCTION "public"."capture_version_snapshot"();



CREATE OR REPLACE TRIGGER "check_annotation_fv_project" BEFORE INSERT ON "public"."annotations" FOR EACH ROW EXECUTE FUNCTION "public"."validate_annotation_file_version_project"();



CREATE OR REPLACE TRIGGER "check_thread_fv_project" BEFORE INSERT ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "public"."validate_thread_file_version_project"();



CREATE OR REPLACE TRIGGER "design_briefs_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."design_briefs" FOR EACH ROW EXECUTE FUNCTION "public"."design_briefs_emit_domain_event"();



CREATE OR REPLACE TRIGGER "design_briefs_set_updated_at" BEFORE UPDATE ON "public"."design_briefs" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "dfm_thread_details_audit_report_event" AFTER INSERT ON "public"."dfm_thread_details" FOR EACH ROW EXECUTE FUNCTION "public"."audit_dfm_thread_detail_insert"();



CREATE OR REPLACE TRIGGER "dfm_thread_details_emit_collaboration_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."dfm_thread_details" FOR EACH ROW EXECUTE FUNCTION "public"."collaboration_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "dfm_thread_details_set_updated_at" BEFORE UPDATE ON "public"."dfm_thread_details" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "dfm_thread_details_sync_thread_status" AFTER INSERT OR UPDATE OF "workflow_status" ON "public"."dfm_thread_details" FOR EACH ROW EXECUTE FUNCTION "public"."sync_thread_status_from_dfm_detail"();



CREATE OR REPLACE TRIGGER "domain_event_outbox_prepare_scope" BEFORE INSERT OR UPDATE ON "public"."domain_event_outbox" FOR EACH ROW EXECUTE FUNCTION "private"."prepare_domain_event_scope"();



CREATE OR REPLACE TRIGGER "domain_event_outbox_serialize_revision" BEFORE INSERT ON "public"."domain_event_outbox" FOR EACH ROW EXECUTE FUNCTION "public"."domain_event_outbox_serialize_revision"();



CREATE OR REPLACE TRIGGER "external_collaborator_grant_scope_lineage" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_grant_scopes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_external_collaborator_scope_lineage"();



CREATE OR REPLACE TRIGGER "external_collaborator_invitation_scope_lineage" BEFORE INSERT OR UPDATE ON "public"."external_collaborator_invitation_scopes" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_external_collaborator_scope_lineage"();



CREATE OR REPLACE TRIGGER "fai_characteristics_advance_aggregate_version" AFTER INSERT OR DELETE OR UPDATE ON "public"."fai_characteristics" FOR EACH ROW EXECUTE FUNCTION "public"."fai_children_advance_aggregate_version"();



CREATE OR REPLACE TRIGGER "fai_measurements_advance_aggregate_version" AFTER INSERT OR DELETE OR UPDATE ON "public"."fai_measurements" FOR EACH ROW EXECUTE FUNCTION "public"."fai_children_advance_aggregate_version"();



CREATE OR REPLACE TRIGGER "fai_measurements_set_updated_at" BEFORE UPDATE ON "public"."fai_measurements" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "fai_reports_advance_aggregate_version" BEFORE UPDATE ON "public"."fai_reports" FOR EACH ROW EXECUTE FUNCTION "public"."fai_reports_advance_aggregate_version"();



CREATE OR REPLACE TRIGGER "fai_reports_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."fai_reports" FOR EACH ROW EXECUTE FUNCTION "public"."fai_reports_emit_domain_event"();



CREATE OR REPLACE TRIGGER "fai_reports_set_updated_at" BEFORE UPDATE ON "public"."fai_reports" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "file_upload_reservations_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."file_upload_reservations" FOR EACH ROW EXECUTE FUNCTION "public"."file_upload_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "file_versions_audit_report_event" AFTER INSERT ON "public"."file_versions" FOR EACH ROW EXECUTE FUNCTION "public"."audit_file_version_insert"();



CREATE OR REPLACE TRIGGER "file_versions_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."file_versions" FOR EACH ROW EXECUTE FUNCTION "public"."file_upload_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "file_versions_guard_unfinalized_upload_cleanup" BEFORE INSERT OR UPDATE OF "storage_path" ON "public"."file_versions" FOR EACH ROW EXECUTE FUNCTION "private"."file_versions_guard_unfinalized_upload_cleanup"();



CREATE OR REPLACE TRIGGER "files_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."files" FOR EACH ROW EXECUTE FUNCTION "public"."file_upload_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "files_set_updated_at" BEFORE UPDATE ON "public"."files" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "gate_requirements_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."gate_requirements" FOR EACH ROW EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "org_members_reconcile_project_member_kind" AFTER INSERT OR DELETE OR UPDATE OF "org_id", "user_id" ON "public"."org_members" FOR EACH ROW EXECUTE FUNCTION "public"."org_members_reconcile_project_member_kind"();



CREATE OR REPLACE TRIGGER "organization_plan_facts_set_updated_at" BEFORE UPDATE ON "public"."organization_plan_facts" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "organizations_create_default_plan_fact" AFTER INSERT ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "private"."create_default_organization_plan_fact"();



CREATE OR REPLACE TRIGGER "organizations_set_updated_at" BEFORE UPDATE ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "part_version_edges_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."part_version_edges" FOR EACH ROW EXECUTE FUNCTION "public"."version_graph_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "part_version_graphs_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."part_version_graphs" FOR EACH ROW EXECUTE FUNCTION "public"."version_graph_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "part_version_nodes_emit_domain_event" AFTER INSERT OR UPDATE ON "public"."part_version_nodes" FOR EACH ROW EXECUTE FUNCTION "public"."version_graph_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "part_version_nodes_purge_open_reviews" BEFORE DELETE ON "public"."part_version_nodes" FOR EACH ROW EXECUTE FUNCTION "public"."part_version_nodes_purge_open_reviews"();



CREATE OR REPLACE TRIGGER "phases_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."phases" FOR EACH ROW EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "processing_artifacts_prepare_scope" BEFORE INSERT OR UPDATE ON "public"."processing_artifacts" FOR EACH ROW EXECUTE FUNCTION "private"."prepare_processing_child_scope"();



CREATE OR REPLACE TRIGGER "processing_job_requests_prepare_scope" BEFORE INSERT OR UPDATE ON "public"."processing_job_requests" FOR EACH ROW EXECUTE FUNCTION "private"."prepare_processing_child_scope"();



CREATE OR REPLACE TRIGGER "processing_jobs_emit_domain_events" AFTER INSERT OR UPDATE OF "status" ON "public"."processing_jobs" FOR EACH ROW EXECUTE FUNCTION "public"."processing_jobs_emit_domain_events"();



CREATE OR REPLACE TRIGGER "processing_jobs_prepare_scope" BEFORE INSERT OR UPDATE ON "public"."processing_jobs" FOR EACH ROW EXECUTE FUNCTION "private"."prepare_processing_job_scope"();



CREATE OR REPLACE TRIGGER "profiles_set_updated_at" BEFORE UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "project_audit_events_prevent_mutation" BEFORE DELETE OR UPDATE ON "public"."project_audit_events" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_project_audit_event_mutation"();



CREATE OR REPLACE TRIGGER "project_draft_files_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."project_draft_files" FOR EACH ROW EXECUTE FUNCTION "public"."file_upload_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "project_drafts_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."project_drafts" FOR EACH ROW EXECUTE FUNCTION "public"."file_upload_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "project_members_derive_kind" BEFORE INSERT OR UPDATE ON "public"."project_members" FOR EACH ROW EXECUTE FUNCTION "public"."project_members_derive_kind"();



CREATE OR REPLACE TRIGGER "projects_set_updated_at" BEFORE UPDATE ON "public"."projects" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "report_runs_advance_revision" BEFORE UPDATE OF "status" ON "public"."report_runs" FOR EACH ROW EXECUTE FUNCTION "public"."report_runs_advance_revision"();



CREATE OR REPLACE TRIGGER "report_runs_emit_domain_event" AFTER INSERT OR UPDATE OF "status" ON "public"."report_runs" FOR EACH ROW EXECUTE FUNCTION "public"."report_runs_emit_domain_event"();



CREATE OR REPLACE TRIGGER "report_runs_prevent_input_manifest_mutation" BEFORE UPDATE OF "input_snapshot_at", "input_manifest", "input_manifest_hash" ON "public"."report_runs" FOR EACH ROW EXECUTE FUNCTION "private"."prevent_report_input_manifest_mutation"();



CREATE OR REPLACE TRIGGER "report_runs_prevent_succeeded_payload_mutation" BEFORE DELETE OR UPDATE ON "public"."report_runs" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_succeeded_report_run_payload_mutation"();



CREATE OR REPLACE TRIGGER "review_decisions_audit_report_event" AFTER INSERT ON "public"."review_decisions" FOR EACH ROW EXECUTE FUNCTION "public"."audit_review_decision_insert"();



CREATE OR REPLACE TRIGGER "review_decisions_emit_domain_event" AFTER INSERT ON "public"."review_decisions" FOR EACH ROW EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "review_decisions_set_updated_at" BEFORE UPDATE ON "public"."review_decisions" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "review_session_assignees_audit_report_event" AFTER INSERT OR UPDATE OF "completed_at" ON "public"."review_session_assignees" FOR EACH ROW EXECUTE FUNCTION "public"."audit_review_assignee_insert_update"();



CREATE OR REPLACE TRIGGER "review_session_assignees_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."review_session_assignees" FOR EACH ROW EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "review_session_assignees_freeze_closed_reviews" BEFORE INSERT OR DELETE OR UPDATE ON "public"."review_session_assignees" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_closed_review_assignee_mutation"();



CREATE OR REPLACE TRIGGER "review_sessions_audit_report_event" AFTER INSERT ON "public"."review_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."audit_review_session_insert"();



CREATE OR REPLACE TRIGGER "review_sessions_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."review_sessions" FOR EACH ROW WHEN ((NULLIF("current_setting"('request.project_delete_audit_detach'::"text", true), ''::"text") IS NULL)) EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "review_sessions_prevent_structural_mutation" BEFORE UPDATE OF "project_id", "revision_set_id", "file_version_id", "created_by" ON "public"."review_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_review_session_structural_mutation"();



CREATE OR REPLACE TRIGGER "review_sessions_release_node_on_delete" BEFORE DELETE ON "public"."review_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."review_sessions_release_node_on_delete"();



CREATE OR REPLACE TRIGGER "review_sessions_set_updated_at" BEFORE UPDATE ON "public"."review_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "review_sessions_validate_submission_membership" BEFORE INSERT OR UPDATE OF "revision_set_id", "file_version_id" ON "public"."review_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."validate_review_session_submission_membership"();



CREATE OR REPLACE TRIGGER "revision_set_files_audit_report_event" AFTER INSERT ON "public"."revision_set_files" FOR EACH ROW EXECUTE FUNCTION "public"."audit_revision_set_file_insert"();



CREATE OR REPLACE TRIGGER "revision_set_files_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."revision_set_files" FOR EACH ROW EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "revision_set_files_one_version_per_file" BEFORE INSERT OR UPDATE OF "revision_set_id", "file_version_id" ON "public"."revision_set_files" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_duplicate_revision_set_file_lineage"();



CREATE OR REPLACE TRIGGER "revision_sets_audit_report_event" AFTER INSERT ON "public"."revision_sets" FOR EACH ROW EXECUTE FUNCTION "public"."audit_revision_set_insert"();



CREATE OR REPLACE TRIGGER "revision_sets_block_in_review_mutation" BEFORE UPDATE ON "public"."revision_sets" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_in_review_revision_set_mutation"();



CREATE OR REPLACE TRIGGER "revision_sets_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."revision_sets" FOR EACH ROW EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "set_assembly_extractions_updated_at" BEFORE UPDATE ON "public"."assembly_extractions" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "set_external_collaborator_grants_updated_at" BEFORE UPDATE ON "public"."external_collaborator_grants" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "set_external_collaborator_invitations_updated_at" BEFORE UPDATE ON "public"."external_collaborator_invitations" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "set_part_version_nodes_updated_at" BEFORE UPDATE ON "public"."part_version_nodes" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "set_processing_artifacts_updated_at" BEFORE UPDATE ON "public"."processing_artifacts" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "set_processing_jobs_updated_at" BEFORE UPDATE ON "public"."processing_jobs" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "set_project_draft_files_updated_at" BEFORE UPDATE ON "public"."project_draft_files" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "set_project_drafts_updated_at" BEFORE UPDATE ON "public"."project_drafts" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "sub_phases_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."sub_phases" FOR EACH ROW EXECUTE FUNCTION "public"."review_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "thread_assignees_emit_collaboration_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."thread_assignees" FOR EACH ROW EXECUTE FUNCTION "public"."collaboration_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "thread_attachment_deletions_capture_operation" AFTER DELETE ON "public"."thread_attachments" FOR EACH ROW EXECUTE FUNCTION "public"."thread_attachment_deletions_capture_operation"();



CREATE OR REPLACE TRIGGER "thread_attachments_emit_domain_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."thread_attachments" FOR EACH ROW EXECUTE FUNCTION "public"."thread_attachments_emit_domain_event"();



CREATE OR REPLACE TRIGGER "thread_attachments_queue_deletion" BEFORE DELETE ON "public"."thread_attachments" FOR EACH ROW EXECUTE FUNCTION "public"."queue_thread_attachment_deletion"();



CREATE OR REPLACE TRIGGER "thread_messages_audit_report_event" AFTER INSERT ON "public"."thread_messages" FOR EACH ROW EXECUTE FUNCTION "public"."audit_thread_message_insert"();



CREATE OR REPLACE TRIGGER "thread_messages_emit_collaboration_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."thread_messages" FOR EACH ROW EXECUTE FUNCTION "public"."collaboration_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "thread_messages_set_updated_at" BEFORE UPDATE ON "public"."thread_messages" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "thread_messages_write_contract" BEFORE INSERT OR DELETE OR UPDATE ON "public"."thread_messages" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_thread_message_write_contract"();



CREATE OR REPLACE TRIGGER "thread_title_changes_emit_domain_event" AFTER INSERT ON "public"."thread_title_changes" FOR EACH ROW EXECUTE FUNCTION "public"."thread_title_changes_emit_domain_event"();



CREATE OR REPLACE TRIGGER "threads_emit_collaboration_event" AFTER INSERT OR DELETE OR UPDATE ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "public"."collaboration_rows_emit_domain_event"();



CREATE OR REPLACE TRIGGER "threads_identity_immutable" BEFORE UPDATE OF "id", "project_id", "file_version_id", "review_session_id", "created_by", "thread_type", "client_operation_id" ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "private"."prevent_thread_identity_changes"();



CREATE OR REPLACE TRIGGER "threads_mark_review_session_in_review" AFTER INSERT ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "public"."mark_review_session_in_review_on_feedback"();



CREATE OR REPLACE TRIGGER "threads_set_updated_at" BEFORE UPDATE ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "threads_sync_dfm_detail_status" AFTER UPDATE OF "status" ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "public"."sync_dfm_detail_status_from_thread"();



CREATE OR REPLACE TRIGGER "threads_validate_review_scope" BEFORE INSERT OR UPDATE OF "review_session_id", "project_id", "file_version_id" ON "public"."threads" FOR EACH ROW EXECUTE FUNCTION "public"."validate_review_thread_scope"();



ALTER TABLE ONLY "private"."organization_erasure_operations"
    ADD CONSTRAINT "organization_erasure_operations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."annotations"
    ADD CONSTRAINT "annotations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."annotations"
    ADD CONSTRAINT "annotations_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."annotations"
    ADD CONSTRAINT "annotations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."annotations"
    ADD CONSTRAINT "annotations_thread_id_fkey" FOREIGN KEY ("org_id", "thread_id") REFERENCES "public"."threads"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."assembly_extractions"
    ADD CONSTRAINT "assembly_extractions_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."assembly_extractions"
    ADD CONSTRAINT "assembly_extractions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."assembly_extractions"
    ADD CONSTRAINT "assembly_extractions_org_project_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."collaboration_command_receipts"
    ADD CONSTRAINT "collaboration_command_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."deletion_operations"
    ADD CONSTRAINT "deletion_operations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."design_brief_operation_receipts"
    ADD CONSTRAINT "design_brief_operation_receipts_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "public"."profiles"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."design_brief_operation_receipts"
    ADD CONSTRAINT "design_brief_operation_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."design_brief_operation_receipts"
    ADD CONSTRAINT "design_brief_operation_receipts_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."design_briefs"
    ADD CONSTRAINT "design_briefs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."design_briefs"
    ADD CONSTRAINT "design_briefs_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dfm_thread_details"
    ADD CONSTRAINT "dfm_thread_details_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dfm_thread_details"
    ADD CONSTRAINT "dfm_thread_details_thread_id_fkey" FOREIGN KEY ("org_id", "thread_id") REFERENCES "public"."threads"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dfm_thread_status_transition_receipts"
    ADD CONSTRAINT "dfm_thread_status_transition_receipts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dfm_thread_status_transition_receipts"
    ADD CONSTRAINT "dfm_thread_status_transition_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."documents"
    ADD CONSTRAINT "documents_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("file_version_id");



ALTER TABLE ONLY "public"."documents"
    ADD CONSTRAINT "documents_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."documents"
    ADD CONSTRAINT "documents_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."documents"
    ADD CONSTRAINT "documents_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."domain_event_outbox"
    ADD CONSTRAINT "domain_event_outbox_event_type_fkey" FOREIGN KEY ("event_type") REFERENCES "public"."domain_event_catalog"("event_type");



ALTER TABLE ONLY "public"."domain_event_outbox"
    ADD CONSTRAINT "domain_event_outbox_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_audit_events"
    ADD CONSTRAINT "external_collaborator_audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."external_collaborator_audit_events"
    ADD CONSTRAINT "external_collaborator_audit_events_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_audit_events"
    ADD CONSTRAINT "external_collaborator_audit_events_target_account_id_fkey" FOREIGN KEY ("target_account_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."external_collaborator_audit_events"
    ADD CONSTRAINT "external_collaborator_audit_grant_fkey" FOREIGN KEY ("org_id", "grant_id") REFERENCES "public"."external_collaborator_grants"("org_id", "id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."external_collaborator_audit_events"
    ADD CONSTRAINT "external_collaborator_audit_invitation_fkey" FOREIGN KEY ("org_id", "invitation_id") REFERENCES "public"."external_collaborator_invitations"("org_id", "id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."external_collaborator_grant_scopes"
    ADD CONSTRAINT "external_collaborator_grant_scopes_file_fkey" FOREIGN KEY ("org_id", "file_id") REFERENCES "public"."files"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_grant_scopes"
    ADD CONSTRAINT "external_collaborator_grant_scopes_grant_fkey" FOREIGN KEY ("org_id", "grant_id") REFERENCES "public"."external_collaborator_grants"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_grant_scopes"
    ADD CONSTRAINT "external_collaborator_grant_scopes_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_grant_scopes"
    ADD CONSTRAINT "external_collaborator_grant_scopes_project_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_grants"
    ADD CONSTRAINT "external_collaborator_grants_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_grants"
    ADD CONSTRAINT "external_collaborator_grants_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."external_collaborator_grants"
    ADD CONSTRAINT "external_collaborator_grants_invitation_fkey" FOREIGN KEY ("org_id", "invitation_id") REFERENCES "public"."external_collaborator_invitations"("org_id", "id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."external_collaborator_grants"
    ADD CONSTRAINT "external_collaborator_grants_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_invitation_scopes"
    ADD CONSTRAINT "external_collaborator_invitation_scopes_file_fkey" FOREIGN KEY ("org_id", "file_id") REFERENCES "public"."files"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_invitation_scopes"
    ADD CONSTRAINT "external_collaborator_invitation_scopes_invitation_fkey" FOREIGN KEY ("org_id", "invitation_id") REFERENCES "public"."external_collaborator_invitations"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_invitation_scopes"
    ADD CONSTRAINT "external_collaborator_invitation_scopes_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_invitation_scopes"
    ADD CONSTRAINT "external_collaborator_invitation_scopes_project_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_collaborator_invitations"
    ADD CONSTRAINT "external_collaborator_invitations_claimed_by_fkey" FOREIGN KEY ("claimed_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."external_collaborator_invitations"
    ADD CONSTRAINT "external_collaborator_invitations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."external_collaborator_invitations"
    ADD CONSTRAINT "external_collaborator_invitations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."external_contacts"
    ADD CONSTRAINT "external_contacts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_characteristics"
    ADD CONSTRAINT "fai_characteristics_annotation_id_fkey" FOREIGN KEY ("org_id", "annotation_id") REFERENCES "public"."annotations"("org_id", "id") ON DELETE SET NULL ("annotation_id");



ALTER TABLE ONLY "public"."fai_characteristics"
    ADD CONSTRAINT "fai_characteristics_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_characteristics"
    ADD CONSTRAINT "fai_characteristics_report_id_fkey" FOREIGN KEY ("org_id", "report_id") REFERENCES "public"."fai_reports"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_measurements"
    ADD CONSTRAINT "fai_measurements_characteristic_id_fkey" FOREIGN KEY ("org_id", "characteristic_id") REFERENCES "public"."fai_characteristics"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_measurements"
    ADD CONSTRAINT "fai_measurements_measured_by_fkey" FOREIGN KEY ("measured_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."fai_measurements"
    ADD CONSTRAINT "fai_measurements_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_operation_receipts"
    ADD CONSTRAINT "fai_operation_receipts_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "public"."profiles"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."fai_operation_receipts"
    ADD CONSTRAINT "fai_operation_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_operation_receipts"
    ADD CONSTRAINT "fai_operation_receipts_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_operation_receipts"
    ADD CONSTRAINT "fai_operation_receipts_report_id_fkey" FOREIGN KEY ("org_id", "report_id") REFERENCES "public"."fai_reports"("org_id", "id") ON DELETE SET NULL ("report_id");



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_external_contact_id_fkey" FOREIGN KEY ("org_id", "external_contact_id") REFERENCES "public"."external_contacts"("org_id", "id") ON DELETE SET NULL ("external_contact_id");



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_phase_id_fkey" FOREIGN KEY ("org_id", "phase_id") REFERENCES "public"."phases"("org_id", "id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."fai_reports"
    ADD CONSTRAINT "fai_reports_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."file_upload_cleanup_work"
    ADD CONSTRAINT "file_upload_cleanup_work_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."file_upload_cleanup_work"
    ADD CONSTRAINT "file_upload_cleanup_work_reservation_id_fkey" FOREIGN KEY ("org_id", "reservation_id") REFERENCES "public"."file_upload_reservations"("org_id", "id") ON DELETE SET NULL ("reservation_id");



ALTER TABLE ONLY "public"."file_upload_reservations"
    ADD CONSTRAINT "file_upload_reservations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."file_versions"
    ADD CONSTRAINT "file_versions_file_id_fkey" FOREIGN KEY ("org_id", "file_id") REFERENCES "public"."files"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."file_versions"
    ADD CONSTRAINT "file_versions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."file_versions"
    ADD CONSTRAINT "file_versions_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_current_version_fk" FOREIGN KEY ("org_id", "current_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("current_version_id");



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_deleted_by_fkey" FOREIGN KEY ("deleted_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gate_requirements"
    ADD CONSTRAINT "gate_requirements_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gate_requirements"
    ADD CONSTRAINT "gate_requirements_sub_phase_id_fkey" FOREIGN KEY ("org_id", "sub_phase_id") REFERENCES "public"."sub_phases"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."org_invites"
    ADD CONSTRAINT "org_invites_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."org_invites"
    ADD CONSTRAINT "org_invites_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."org_members"
    ADD CONSTRAINT "org_members_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."org_members"
    ADD CONSTRAINT "org_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."org_membership_audit"
    ADD CONSTRAINT "org_membership_audit_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."org_membership_audit"
    ADD CONSTRAINT "org_membership_audit_invite_id_fkey" FOREIGN KEY ("org_id", "invite_id") REFERENCES "public"."org_invites"("org_id", "id") ON DELETE SET NULL ("invite_id");



ALTER TABLE ONLY "public"."org_membership_audit"
    ADD CONSTRAINT "org_membership_audit_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."org_membership_audit"
    ADD CONSTRAINT "org_membership_audit_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE SET NULL ("project_id");



ALTER TABLE ONLY "public"."org_membership_audit"
    ADD CONSTRAINT "org_membership_audit_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."organization_plan_facts"
    ADD CONSTRAINT "organization_plan_facts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."part_version_edges"
    ADD CONSTRAINT "part_version_edges_from_node_fkey" FOREIGN KEY ("org_id", "graph_id", "from_node_id") REFERENCES "public"."part_version_nodes"("org_id", "graph_id", "id");



ALTER TABLE ONLY "public"."part_version_edges"
    ADD CONSTRAINT "part_version_edges_graph_id_fkey" FOREIGN KEY ("org_id", "graph_id") REFERENCES "public"."part_version_graphs"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."part_version_edges"
    ADD CONSTRAINT "part_version_edges_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."part_version_edges"
    ADD CONSTRAINT "part_version_edges_to_node_fkey" FOREIGN KEY ("org_id", "graph_id", "to_node_id") REFERENCES "public"."part_version_nodes"("org_id", "graph_id", "id");



ALTER TABLE ONLY "public"."part_version_graphs"
    ADD CONSTRAINT "part_version_graphs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."part_version_graphs"
    ADD CONSTRAINT "part_version_graphs_file_id_fkey" FOREIGN KEY ("org_id", "file_id") REFERENCES "public"."files"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."part_version_graphs"
    ADD CONSTRAINT "part_version_graphs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_baseline_version_fkey" FOREIGN KEY ("org_id", "graph_id", "baseline_version_id") REFERENCES "public"."part_version_nodes"("org_id", "graph_id", "id");



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("file_version_id");



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_graph_id_fkey" FOREIGN KEY ("org_id", "graph_id") REFERENCES "public"."part_version_graphs"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."part_version_nodes"
    ADD CONSTRAINT "part_version_nodes_source_node_fkey" FOREIGN KEY ("org_id", "graph_id", "source_node_id") REFERENCES "public"."part_version_nodes"("org_id", "graph_id", "id");



ALTER TABLE ONLY "public"."phases"
    ADD CONSTRAINT "phases_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."phases"
    ADD CONSTRAINT "phases_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_artifacts"
    ADD CONSTRAINT "processing_artifacts_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_artifacts"
    ADD CONSTRAINT "processing_artifacts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_artifacts"
    ADD CONSTRAINT "processing_artifacts_org_project_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_artifacts"
    ADD CONSTRAINT "processing_artifacts_produced_by_job_id_fkey" FOREIGN KEY ("org_id", "produced_by_job_id") REFERENCES "public"."processing_jobs"("org_id", "id") ON DELETE SET NULL ("produced_by_job_id");



ALTER TABLE ONLY "public"."processing_job_requests"
    ADD CONSTRAINT "processing_job_requests_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_job_requests"
    ADD CONSTRAINT "processing_job_requests_job_id_fkey" FOREIGN KEY ("org_id", "job_id") REFERENCES "public"."processing_jobs"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_job_requests"
    ADD CONSTRAINT "processing_job_requests_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_job_requests"
    ADD CONSTRAINT "processing_job_requests_org_project_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_jobs"
    ADD CONSTRAINT "processing_jobs_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_jobs"
    ADD CONSTRAINT "processing_jobs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."processing_jobs"
    ADD CONSTRAINT "processing_jobs_org_project_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_assembly_deletions"
    ADD CONSTRAINT "project_assembly_deletions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_actor_org_id_fkey" FOREIGN KEY ("org_id", "actor_org_id") REFERENCES "public"."organizations"("org_id", "id") DEFERRABLE INITIALLY DEFERRED;



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_initiated_by_user_id_fkey" FOREIGN KEY ("initiated_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_audit_events"
    ADD CONSTRAINT "project_audit_events_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_delete_operation_receipts"
    ADD CONSTRAINT "project_delete_operation_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_delete_operation_receipts"
    ADD CONSTRAINT "project_delete_operation_receipts_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_deletion_receipts"
    ADD CONSTRAINT "project_deletion_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_deletion_receipts"
    ADD CONSTRAINT "project_deletion_receipts_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_draft_id_fkey" FOREIGN KEY ("org_id", "draft_id") REFERENCES "public"."project_drafts"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_prepared_file_id_fkey" FOREIGN KEY ("org_id", "prepared_file_id") REFERENCES "public"."files"("org_id", "id") ON DELETE SET NULL ("prepared_file_id");



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_prepared_file_version_id_fkey" FOREIGN KEY ("org_id", "prepared_file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("prepared_file_version_id");



ALTER TABLE ONLY "public"."project_draft_files"
    ADD CONSTRAINT "project_draft_files_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_draft_finalize_receipts"
    ADD CONSTRAINT "project_draft_finalize_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_drafts"
    ADD CONSTRAINT "project_drafts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_drafts"
    ADD CONSTRAINT "project_drafts_prepared_project_id_fkey" FOREIGN KEY ("org_id", "prepared_project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE SET NULL ("prepared_project_id");



ALTER TABLE ONLY "public"."project_drafts"
    ADD CONSTRAINT "project_drafts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_drawing_deletions"
    ADD CONSTRAINT "project_drawing_deletions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_drawing_deletions"
    ADD CONSTRAINT "project_drawing_deletions_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."project_members"
    ADD CONSTRAINT "project_members_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."project_members"
    ADD CONSTRAINT "project_members_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_members"
    ADD CONSTRAINT "project_members_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."project_members"
    ADD CONSTRAINT "project_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."projects"
    ADD CONSTRAINT "projects_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."projects"
    ADD CONSTRAINT "projects_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_file_id_fkey" FOREIGN KEY ("org_id", "file_id") REFERENCES "public"."files"("org_id", "id") ON DELETE SET NULL ("file_id");



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("file_version_id");



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_review_session_id_fkey" FOREIGN KEY ("org_id", "review_session_id") REFERENCES "public"."review_sessions"("org_id", "id") ON DELETE SET NULL ("review_session_id");



ALTER TABLE ONLY "public"."report_runs"
    ADD CONSTRAINT "report_runs_revision_set_id_fkey" FOREIGN KEY ("org_id", "revision_set_id") REFERENCES "public"."revision_sets"("org_id", "id") ON DELETE SET NULL ("revision_set_id");



ALTER TABLE ONLY "public"."review_command_receipts"
    ADD CONSTRAINT "review_command_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("file_version_id");



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE SET NULL ("project_id");



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_review_session_id_fkey" FOREIGN KEY ("org_id", "review_session_id") REFERENCES "public"."review_sessions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_revision_set_id_fkey" FOREIGN KEY ("org_id", "revision_set_id") REFERENCES "public"."revision_sets"("org_id", "id") ON DELETE SET NULL ("revision_set_id");



ALTER TABLE ONLY "public"."review_decisions"
    ADD CONSTRAINT "review_decisions_session_project_fk" FOREIGN KEY ("org_id", "review_session_id", "project_id") REFERENCES "public"."review_sessions"("org_id", "id", "project_id") ON UPDATE CASCADE ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_session_assignees"
    ADD CONSTRAINT "review_session_assignees_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."review_session_assignees"
    ADD CONSTRAINT "review_session_assignees_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_session_assignees"
    ADD CONSTRAINT "review_session_assignees_session_id_fkey" FOREIGN KEY ("org_id", "session_id") REFERENCES "public"."review_sessions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_session_assignees"
    ADD CONSTRAINT "review_session_assignees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("file_version_id");



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_part_version_node_id_fkey" FOREIGN KEY ("org_id", "part_version_node_id") REFERENCES "public"."part_version_nodes"("org_id", "id") ON DELETE SET NULL ("part_version_node_id");



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE SET NULL ("project_id");



ALTER TABLE ONLY "public"."review_sessions"
    ADD CONSTRAINT "review_sessions_revision_set_id_fkey" FOREIGN KEY ("org_id", "revision_set_id") REFERENCES "public"."revision_sets"("org_id", "id") ON DELETE SET NULL ("revision_set_id");



ALTER TABLE ONLY "public"."revision_set_files"
    ADD CONSTRAINT "revision_set_files_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."revision_set_files"
    ADD CONSTRAINT "revision_set_files_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."revision_set_files"
    ADD CONSTRAINT "revision_set_files_revision_set_id_fkey" FOREIGN KEY ("org_id", "revision_set_id") REFERENCES "public"."revision_sets"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."revision_sets"
    ADD CONSTRAINT "revision_sets_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."revision_sets"
    ADD CONSTRAINT "revision_sets_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."revision_sets"
    ADD CONSTRAINT "revision_sets_primary_file_version_id_fkey" FOREIGN KEY ("org_id", "primary_file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("primary_file_version_id");



ALTER TABLE ONLY "public"."revision_sets"
    ADD CONSTRAINT "revision_sets_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."sub_phases"
    ADD CONSTRAINT "sub_phases_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."sub_phases"
    ADD CONSTRAINT "sub_phases_phase_id_fkey" FOREIGN KEY ("org_id", "phase_id") REFERENCES "public"."phases"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_assignees"
    ADD CONSTRAINT "thread_assignees_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."thread_assignees"
    ADD CONSTRAINT "thread_assignees_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_assignees"
    ADD CONSTRAINT "thread_assignees_thread_id_fkey" FOREIGN KEY ("org_id", "thread_id") REFERENCES "public"."threads"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_assignees"
    ADD CONSTRAINT "thread_assignees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_attachment_deletions"
    ADD CONSTRAINT "thread_attachment_deletions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_attachment_deletions"
    ADD CONSTRAINT "thread_attachment_deletions_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."thread_attachment_deletions"
    ADD CONSTRAINT "thread_attachment_deletions_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."thread_attachments"
    ADD CONSTRAINT "thread_attachments_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_attachments"
    ADD CONSTRAINT "thread_attachments_thread_id_fkey" FOREIGN KEY ("org_id", "thread_id") REFERENCES "public"."threads"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_attachments"
    ADD CONSTRAINT "thread_attachments_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."thread_creation_receipts"
    ADD CONSTRAINT "thread_creation_receipts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_creation_receipts"
    ADD CONSTRAINT "thread_creation_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_deletion_receipts"
    ADD CONSTRAINT "thread_deletion_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_deletion_receipts"
    ADD CONSTRAINT "thread_deletion_receipts_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_markup_batches"
    ADD CONSTRAINT "thread_markup_batches_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_markup_batches"
    ADD CONSTRAINT "thread_markup_batches_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_markup_delete_receipts"
    ADD CONSTRAINT "thread_markup_delete_receipts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_markup_delete_receipts"
    ADD CONSTRAINT "thread_markup_delete_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_markup_replace_receipts"
    ADD CONSTRAINT "thread_markup_replace_receipts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_markup_replace_receipts"
    ADD CONSTRAINT "thread_markup_replace_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_message_operation_receipts"
    ADD CONSTRAINT "thread_message_operation_receipts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_message_operation_receipts"
    ADD CONSTRAINT "thread_message_operation_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_messages"
    ADD CONSTRAINT "thread_messages_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."thread_messages"
    ADD CONSTRAINT "thread_messages_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_messages"
    ADD CONSTRAINT "thread_messages_thread_id_fkey" FOREIGN KEY ("org_id", "thread_id") REFERENCES "public"."threads"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_title_changes"
    ADD CONSTRAINT "thread_title_changes_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."thread_title_changes"
    ADD CONSTRAINT "thread_title_changes_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_title_changes"
    ADD CONSTRAINT "thread_title_changes_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."thread_title_changes"
    ADD CONSTRAINT "thread_title_changes_thread_id_fkey" FOREIGN KEY ("org_id", "thread_id") REFERENCES "public"."threads"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE SET NULL ("file_version_id");



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."threads"
    ADD CONSTRAINT "threads_review_session_id_fkey" FOREIGN KEY ("org_id", "review_session_id") REFERENCES "public"."review_sessions"("org_id", "id") ON DELETE SET NULL ("review_session_id");



ALTER TABLE ONLY "public"."version_command_receipts"
    ADD CONSTRAINT "version_command_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."version_snapshots"
    ADD CONSTRAINT "version_snapshots_file_id_fkey" FOREIGN KEY ("org_id", "file_id") REFERENCES "public"."files"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."version_snapshots"
    ADD CONSTRAINT "version_snapshots_file_version_id_fkey" FOREIGN KEY ("org_id", "file_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."version_snapshots"
    ADD CONSTRAINT "version_snapshots_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."version_snapshots"
    ADD CONSTRAINT "version_snapshots_project_id_fkey" FOREIGN KEY ("org_id", "project_id") REFERENCES "public"."projects"("org_id", "id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."version_snapshots"
    ADD CONSTRAINT "version_snapshots_triggered_by_version_id_fkey" FOREIGN KEY ("org_id", "triggered_by_version_id") REFERENCES "public"."file_versions"("org_id", "id") ON DELETE CASCADE;



CREATE POLICY "Tenant co-members can read profiles" ON "public"."profiles" FOR SELECT TO "app_request_executor", "authenticated", "app_runtime" USING ("public"."can_read_profile"("id"));



CREATE POLICY "Users can update own profile" ON "public"."profiles" FOR UPDATE TO "app_request_executor", "authenticated", "app_runtime" USING (("id" = "auth"."uid"())) WITH CHECK (("id" = "auth"."uid"()));



ALTER TABLE "public"."annotations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "annotations_report_worker_select" ON "public"."annotations" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."threads" "t"
  WHERE (("t"."id" = "annotations"."thread_id") AND ("t"."project_id" = "public"."current_report_worker_project_id"())))));



ALTER TABLE "public"."assembly_extractions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "assembly_extractions_worker_select" ON "public"."assembly_extractions" FOR SELECT TO "assembly_worker" USING ("private"."worker_live_lease"('assembly_worker'::"text", "org_id", ("id")::"text", "lease_owner", "lease_token", "lease_expires_at"));



CREATE POLICY "assembly_extractions_worker_update" ON "public"."assembly_extractions" FOR UPDATE TO "assembly_worker" USING ("private"."worker_live_lease"('assembly_worker'::"text", "org_id", ("id")::"text", "lease_owner", "lease_token", "lease_expires_at")) WITH CHECK (("private"."worker_row_context"('assembly_worker'::"text", "org_id", ("id")::"text") AND ((("current_setting"('app.worker_operation'::"text", true) = 'heartbeat'::"text") AND ("status" = 'running'::"text") AND ("lease_owner" = "current_setting"('app.worker_id'::"text", true)) AND ("lease_token" = (NULLIF("current_setting"('app.worker_lease_token'::"text", true), ''::"text"))::"uuid")) OR (("current_setting"('app.worker_operation'::"text", true) = 'complete'::"text") AND ("status" = ANY (ARRAY['ready'::"text", 'failed'::"text", 'skipped_flattened'::"text", 'skipped_unavailable'::"text"]))) OR (("current_setting"('app.worker_operation'::"text", true) = 'retry'::"text") AND ("status" = 'pending'::"text") AND ("lease_owner" IS NULL) AND ("lease_token" IS NULL)))));



CREATE POLICY "backend_collaboration_profile_reference_v1" ON "public"."profiles" FOR SELECT TO "app_request_executor", "app_runtime" USING ((EXISTS ( SELECT 1
   FROM ((("public"."threads" "thread"
     JOIN "public"."file_versions" "version" ON ((("version"."org_id" = "thread"."org_id") AND ("version"."id" = "thread"."file_version_id"))))
     JOIN "public"."external_collaborator_grant_scopes" "scope" ON ((("scope"."org_id" = "thread"."org_id") AND ("scope"."project_id" = "thread"."project_id") AND (("scope"."file_id" IS NULL) OR ("scope"."file_id" = "version"."file_id")))))
     JOIN "public"."external_collaborator_grants" "grant_row" ON ((("grant_row"."org_id" = "scope"."org_id") AND ("grant_row"."id" = "scope"."grant_id"))))
  WHERE (("thread"."org_id" = "private"."current_tenant_org_id"()) AND ("grant_row"."account_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("grant_row"."status" = 'accepted'::"text") AND ("grant_row"."revoked_at" IS NULL) AND (("grant_row"."expires_at" IS NULL) OR ("grant_row"."expires_at" > "now"())) AND ("grant_row"."preset_key" = 'external.comment'::"text") AND (("thread"."created_by" = "profiles"."id") OR ("thread"."resolved_by" = "profiles"."id") OR (EXISTS ( SELECT 1
           FROM "public"."thread_messages" "message"
          WHERE (("message"."org_id" = "thread"."org_id") AND ("message"."thread_id" = "thread"."id") AND ("message"."author_id" = "profiles"."id")))) OR (EXISTS ( SELECT 1
           FROM "public"."thread_assignees" "assignee"
          WHERE (("assignee"."org_id" = "thread"."org_id") AND ("assignee"."thread_id" = "thread"."id") AND ("assignee"."user_id" = "profiles"."id")))) OR (EXISTS ( SELECT 1
           FROM "public"."annotations" "annotation"
          WHERE (("annotation"."org_id" = "thread"."org_id") AND ("annotation"."thread_id" = "thread"."id") AND ("annotation"."created_by" = "profiles"."id")))) OR (EXISTS ( SELECT 1
           FROM "public"."thread_attachments" "attachment"
          WHERE (("attachment"."org_id" = "thread"."org_id") AND ("attachment"."thread_id" = "thread"."id") AND ("attachment"."uploaded_by" = "profiles"."id")))))))));



CREATE POLICY "backend_tenant_access_v1" ON "public"."annotations" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."assembly_extractions" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."collaboration_command_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."deletion_operations" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."design_brief_operation_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."design_briefs" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."dfm_thread_details" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."dfm_thread_status_transition_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."documents" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."domain_event_outbox" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."external_collaborator_audit_events" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."external_collaborator_grant_scopes" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."external_collaborator_grants" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."external_collaborator_invitation_scopes" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."external_collaborator_invitations" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."external_contacts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."fai_characteristics" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."fai_measurements" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."fai_operation_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."fai_reports" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."file_upload_cleanup_work" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."file_upload_reservations" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."file_versions" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."files" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."gate_requirements" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."org_invites" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."org_members" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."org_membership_audit" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."organization_plan_facts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."organizations" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."part_version_edges" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."part_version_graphs" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."part_version_nodes" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."phases" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."processing_artifacts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."processing_job_requests" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."processing_jobs" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_assembly_deletions" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_audit_events" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_delete_operation_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_deletion_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_draft_files" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_draft_finalize_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_drafts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_drawing_deletions" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."project_members" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."projects" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."report_runs" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."review_command_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."review_decisions" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."review_session_assignees" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."review_sessions" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."revision_set_files" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."revision_sets" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."sub_phases" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_assignees" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_attachment_deletions" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_attachments" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_creation_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_deletion_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_markup_batches" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_markup_delete_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_markup_replace_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_message_operation_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_messages" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."thread_title_changes" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."threads" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."version_command_receipts" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "backend_tenant_access_v1" ON "public"."version_snapshots" TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



ALTER TABLE "public"."collaboration_command_receipts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "collaborator_audit_claim_insert_v1" ON "public"."external_collaborator_audit_events" FOR INSERT TO "app_invitation_claim_executor" WITH CHECK (true);



ALTER TABLE "public"."deletion_operations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."design_brief_operation_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."design_briefs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."dfm_thread_details" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "dfm_thread_details_report_worker_select" ON "public"."dfm_thread_details" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."threads" "t"
  WHERE (("t"."id" = "dfm_thread_details"."thread_id") AND ("t"."project_id" = "public"."current_report_worker_project_id"())))));



ALTER TABLE "public"."dfm_thread_status_transition_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."documents" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."domain_event_outbox" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_audit_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_grant_scopes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_grants" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_invitation_scopes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_collaborator_invitations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."external_contacts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_characteristics" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_measurements" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_operation_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."fai_reports" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."file_upload_cleanup_work" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."file_upload_reservations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."file_versions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "file_versions_report_worker_select" ON "public"."file_versions" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."files" "f"
  WHERE (("f"."id" = "file_versions"."file_id") AND ("f"."project_id" = "public"."current_report_worker_project_id"())))));



CREATE POLICY "file_versions_worker_read" ON "public"."file_versions" FOR SELECT TO "processing_worker" USING (true);



ALTER TABLE "public"."files" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "files_report_worker_select" ON "public"."files" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



CREATE POLICY "files_worker_read" ON "public"."files" FOR SELECT TO "processing_worker" USING (true);



ALTER TABLE "public"."gate_requirements" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "grant_claim_insert_v1" ON "public"."external_collaborator_grants" FOR INSERT TO "app_invitation_claim_executor" WITH CHECK (true);



CREATE POLICY "grant_claim_read_v1" ON "public"."external_collaborator_grants" FOR SELECT TO "app_invitation_claim_executor" USING (true);



CREATE POLICY "grant_scope_claim_insert_v1" ON "public"."external_collaborator_grant_scopes" FOR INSERT TO "app_invitation_claim_executor" WITH CHECK (true);



CREATE POLICY "grant_scope_claim_read_v1" ON "public"."external_collaborator_grant_scopes" FOR SELECT TO "app_invitation_claim_executor" USING (true);



CREATE POLICY "invitation_claim_read_v1" ON "public"."external_collaborator_invitations" FOR SELECT TO "app_invitation_claim_executor" USING (true);



CREATE POLICY "invitation_claim_update_v1" ON "public"."external_collaborator_invitations" FOR UPDATE TO "app_invitation_claim_executor" USING (true) WITH CHECK (true);



CREATE POLICY "invitation_scope_claim_read_v1" ON "public"."external_collaborator_invitation_scopes" FOR SELECT TO "app_invitation_claim_executor" USING (true);



ALTER TABLE "public"."org_invites" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."org_members" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."org_membership_audit" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "organization_plan_claim_read_v1" ON "public"."organization_plan_facts" FOR SELECT TO "app_invitation_claim_executor" USING (true);



ALTER TABLE "public"."organization_plan_facts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "organizations_report_worker_select" ON "public"."organizations" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."projects" "p"
  WHERE (("p"."org_id" = "organizations"."id") AND ("p"."id" = "public"."current_report_worker_project_id"())))));



ALTER TABLE "public"."part_version_edges" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."part_version_graphs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."part_version_nodes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."phases" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "phases_report_worker_select" ON "public"."phases" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."processing_artifacts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "processing_artifacts_worker_insert" ON "public"."processing_artifacts" FOR INSERT TO "processing_worker" WITH CHECK (("private"."worker_row_context"('processing_worker'::"text", "org_id", ("produced_by_job_id")::"text") AND ("project_id" = (NULLIF("current_setting"('app.worker_project_id'::"text", true), ''::"text"))::"uuid") AND ("file_version_id" = (NULLIF("current_setting"('app.worker_file_version_id'::"text", true), ''::"text"))::"uuid") AND (EXISTS ( SELECT 1
   FROM "public"."processing_jobs" "job"
  WHERE (("job"."org_id" = "processing_artifacts"."org_id") AND ("job"."id" = "processing_artifacts"."produced_by_job_id") AND "private"."worker_live_lease"('processing_worker'::"text", "job"."org_id", ("job"."id")::"text", "job"."claim_owner", "job"."claim_token", "job"."lease_expires_at"))))));



CREATE POLICY "processing_artifacts_worker_read" ON "public"."processing_artifacts" FOR SELECT TO "processing_worker" USING (("private"."worker_row_context"('processing_worker'::"text", "org_id", "current_setting"('app.worker_job_id'::"text", true)) AND ("project_id" = (NULLIF("current_setting"('app.worker_project_id'::"text", true), ''::"text"))::"uuid") AND ("file_version_id" = (NULLIF("current_setting"('app.worker_file_version_id'::"text", true), ''::"text"))::"uuid") AND (EXISTS ( SELECT 1
   FROM "public"."processing_jobs" "job"
  WHERE (("job"."org_id" = "processing_artifacts"."org_id") AND (("job"."id")::"text" = "current_setting"('app.worker_job_id'::"text", true)) AND "private"."worker_live_lease"('processing_worker'::"text", "job"."org_id", ("job"."id")::"text", "job"."claim_owner", "job"."claim_token", "job"."lease_expires_at"))))));



CREATE POLICY "processing_artifacts_worker_update" ON "public"."processing_artifacts" FOR UPDATE TO "processing_worker" USING ((("org_id" = (NULLIF("current_setting"('app.worker_org_id'::"text", true), ''::"text"))::"uuid") AND ("project_id" = (NULLIF("current_setting"('app.worker_project_id'::"text", true), ''::"text"))::"uuid") AND ("file_version_id" = (NULLIF("current_setting"('app.worker_file_version_id'::"text", true), ''::"text"))::"uuid"))) WITH CHECK (("private"."worker_row_context"('processing_worker'::"text", "org_id", ("produced_by_job_id")::"text") AND ("project_id" = (NULLIF("current_setting"('app.worker_project_id'::"text", true), ''::"text"))::"uuid") AND ("file_version_id" = (NULLIF("current_setting"('app.worker_file_version_id'::"text", true), ''::"text"))::"uuid")));



ALTER TABLE "public"."processing_job_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."processing_jobs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "processing_jobs_worker_read" ON "public"."processing_jobs" FOR SELECT TO "processing_worker" USING ("private"."worker_live_lease"('processing_worker'::"text", "org_id", ("id")::"text", "claim_owner", "claim_token", "lease_expires_at"));



CREATE POLICY "processing_jobs_worker_update" ON "public"."processing_jobs" FOR UPDATE TO "processing_worker" USING ("private"."worker_live_lease"('processing_worker'::"text", "org_id", ("id")::"text", "claim_owner", "claim_token", "lease_expires_at")) WITH CHECK (("private"."worker_row_context"('processing_worker'::"text", "org_id", ("id")::"text") AND ((("current_setting"('app.worker_operation'::"text", true) = 'heartbeat'::"text") AND ("status" = 'processing'::"public"."processing_job_status") AND ("claim_owner" = "current_setting"('app.worker_id'::"text", true)) AND ("claim_token" = (NULLIF("current_setting"('app.worker_lease_token'::"text", true), ''::"text"))::"uuid")) OR (("current_setting"('app.worker_operation'::"text", true) = ANY (ARRAY['complete'::"text", 'fail'::"text", 'retry'::"text"])) AND ("claim_owner" IS NULL) AND ("claim_token" IS NULL) AND ("claimed_at" IS NULL) AND ("lease_expires_at" IS NULL)))));



ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "profiles_report_worker_select" ON "public"."profiles" FOR SELECT TO "report_worker" USING (((EXISTS ( SELECT 1
   FROM "public"."project_members" "member"
  WHERE (("member"."project_id" = "public"."current_report_worker_project_id"()) AND ("member"."user_id" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM "public"."review_sessions" "review"
  WHERE (("review"."project_id" = "public"."current_report_worker_project_id"()) AND ("review"."created_by" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM ("public"."review_session_assignees" "assignee"
     JOIN "public"."review_sessions" "review" ON (("review"."id" = "assignee"."session_id")))
  WHERE (("review"."project_id" = "public"."current_report_worker_project_id"()) AND (("assignee"."user_id" = "profiles"."id") OR ("assignee"."assigned_by" = "profiles"."id"))))) OR (EXISTS ( SELECT 1
   FROM "public"."review_decisions" "decision"
  WHERE (("decision"."project_id" = "public"."current_report_worker_project_id"()) AND ("decision"."decided_by" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM "public"."threads" "thread"
  WHERE (("thread"."project_id" = "public"."current_report_worker_project_id"()) AND (("thread"."created_by" = "profiles"."id") OR ("thread"."resolved_by" = "profiles"."id"))))) OR (EXISTS ( SELECT 1
   FROM ("public"."thread_messages" "message"
     JOIN "public"."threads" "thread" ON (("thread"."id" = "message"."thread_id")))
  WHERE (("thread"."project_id" = "public"."current_report_worker_project_id"()) AND ("message"."author_id" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM ("public"."annotations" "annotation"
     JOIN "public"."threads" "thread" ON (("thread"."id" = "annotation"."thread_id")))
  WHERE (("thread"."project_id" = "public"."current_report_worker_project_id"()) AND ("annotation"."created_by" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM "public"."thread_title_changes" "title_change"
  WHERE (("title_change"."project_id" = "public"."current_report_worker_project_id"()) AND ("title_change"."changed_by" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM "public"."revision_sets" "revision_set"
  WHERE (("revision_set"."project_id" = "public"."current_report_worker_project_id"()) AND ("revision_set"."created_by" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM "public"."projects" "project"
  WHERE (("project"."id" = "public"."current_report_worker_project_id"()) AND ("project"."created_by" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM "public"."report_runs" "report"
  WHERE (("report"."project_id" = "public"."current_report_worker_project_id"()) AND ("report"."requested_by_user_id" = "profiles"."id")))) OR (EXISTS ( SELECT 1
   FROM "public"."project_audit_events" "audit"
  WHERE (("audit"."project_id" = "public"."current_report_worker_project_id"()) AND (("audit"."actor_user_id" = "profiles"."id") OR ("audit"."initiated_by_user_id" = "profiles"."id")))))));



ALTER TABLE "public"."project_assembly_deletions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_audit_events" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "project_audit_events_report_worker_select" ON "public"."project_audit_events" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."project_delete_operation_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_deletion_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_draft_files" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_draft_finalize_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_drafts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_drawing_deletions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."project_members" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "project_members_report_worker_select" ON "public"."project_members" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."projects" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "projects_report_worker_select" ON "public"."projects" FOR SELECT TO "report_worker" USING (("id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."report_runs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "report_runs_worker_select" ON "public"."report_runs" FOR SELECT TO "report_worker" USING ("private"."worker_live_lease"('report_worker'::"text", "org_id", ("id")::"text", "lease_owner", "lease_token", "lease_expires_at"));



CREATE POLICY "report_runs_worker_update" ON "public"."report_runs" FOR UPDATE TO "report_worker" USING ("private"."worker_live_lease"('report_worker'::"text", "org_id", ("id")::"text", "lease_owner", "lease_token", "lease_expires_at")) WITH CHECK (("private"."worker_row_context"('report_worker'::"text", "org_id", ("id")::"text") AND ((("current_setting"('app.worker_operation'::"text", true) = ANY (ARRAY['heartbeat'::"text", 'advance'::"text", 'snapshot'::"text"])) AND ("status" = ANY (ARRAY['building_payload'::"public"."report_run_status", 'generating_ai'::"public"."report_run_status", 'validating_ai'::"public"."report_run_status", 'persisting'::"public"."report_run_status"])) AND ("lease_owner" = "current_setting"('app.worker_id'::"text", true)) AND ("lease_token" = (NULLIF("current_setting"('app.worker_lease_token'::"text", true), ''::"text"))::"uuid")) OR (("current_setting"('app.worker_operation'::"text", true) = 'complete'::"text") AND ("status" = 'succeeded'::"public"."report_run_status")) OR (("current_setting"('app.worker_operation'::"text", true) = 'fail'::"text") AND ("status" = 'failed'::"public"."report_run_status")) OR (("current_setting"('app.worker_operation'::"text", true) = 'retry'::"text") AND ("status" = 'queued'::"public"."report_run_status") AND ("lease_owner" IS NULL) AND ("lease_token" IS NULL)))));



ALTER TABLE "public"."review_command_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."review_decisions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "review_decisions_report_worker_select" ON "public"."review_decisions" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."review_session_assignees" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "review_session_assignees_report_worker_select" ON "public"."review_session_assignees" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."review_sessions" "rs"
  WHERE (("rs"."id" = "review_session_assignees"."session_id") AND ("rs"."project_id" = "public"."current_report_worker_project_id"())))));



ALTER TABLE "public"."review_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "review_sessions_report_worker_select" ON "public"."review_sessions" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."revision_set_files" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "revision_set_files_report_worker_select" ON "public"."revision_set_files" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."revision_sets" "rs"
  WHERE (("rs"."id" = "revision_set_files"."revision_set_id") AND ("rs"."project_id" = "public"."current_report_worker_project_id"())))));



ALTER TABLE "public"."revision_sets" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "revision_sets_report_worker_select" ON "public"."revision_sets" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."sub_phases" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "sub_phases_report_worker_select" ON "public"."sub_phases" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."phases" "p"
  WHERE (("p"."id" = "sub_phases"."phase_id") AND ("p"."project_id" = "public"."current_report_worker_project_id"())))));



CREATE POLICY "tenant_context_affiliation_discovery_v1" ON "public"."organizations" FOR SELECT TO "app_request_executor", "app_runtime" USING ((("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND "private"."account_has_tenant_affiliation"("id", "private"."current_tenant_user_id"())));



CREATE POLICY "tenant_context_self_discovery_v1" ON "public"."external_collaborator_grants" FOR SELECT TO "app_request_executor", "app_runtime" USING ((("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("account_id" = "private"."current_tenant_user_id"())));



CREATE POLICY "tenant_context_self_discovery_v1" ON "public"."org_members" FOR SELECT TO "app_request_executor", "app_runtime" USING ((("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("user_id" = "private"."current_tenant_user_id"())));



CREATE POLICY "tenant_context_self_discovery_v1" ON "public"."project_members" FOR SELECT TO "app_request_executor", "app_runtime" USING ((("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("user_id" = "private"."current_tenant_user_id"())));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."annotations" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("annotations"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("annotations"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."assembly_extractions" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("assembly_extractions"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("assembly_extractions"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."collaboration_command_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("collaboration_command_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("collaboration_command_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."deletion_operations" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("deletion_operations"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("deletion_operations"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."design_brief_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("design_brief_operation_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("design_brief_operation_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."design_briefs" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("design_briefs"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("design_briefs"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."dfm_thread_details" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("dfm_thread_details"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("dfm_thread_details"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."dfm_thread_status_transition_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("dfm_thread_status_transition_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("dfm_thread_status_transition_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."documents" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("documents"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("documents"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."domain_event_outbox" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("domain_event_outbox"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("domain_event_outbox"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."external_collaborator_audit_events" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("external_collaborator_audit_events"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("external_collaborator_audit_events"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."external_collaborator_grant_scopes" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("external_collaborator_grant_scopes"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("external_collaborator_grant_scopes"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."external_collaborator_grants" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("external_collaborator_grants"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("external_collaborator_grants"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."external_collaborator_invitation_scopes" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("external_collaborator_invitation_scopes"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("external_collaborator_invitation_scopes"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."external_collaborator_invitations" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("external_collaborator_invitations"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("external_collaborator_invitations"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."external_contacts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("external_contacts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("external_contacts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."fai_characteristics" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("fai_characteristics"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("fai_characteristics"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."fai_measurements" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("fai_measurements"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("fai_measurements"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."fai_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("fai_operation_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("fai_operation_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."fai_reports" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("fai_reports"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("fai_reports"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."file_upload_cleanup_work" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("file_upload_cleanup_work"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("file_upload_cleanup_work"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."file_upload_reservations" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("file_upload_reservations"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("file_upload_reservations"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."file_versions" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("file_versions"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("file_versions"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."files" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("files"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("files"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."gate_requirements" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("gate_requirements"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("gate_requirements"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."org_invites" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("org_invites"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("org_invites"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."org_members" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("org_members"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("org_members"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."org_membership_audit" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("org_membership_audit"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("org_membership_audit"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."organization_plan_facts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("organization_plan_facts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("organization_plan_facts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."organizations" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("organizations"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("organizations"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."part_version_edges" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("part_version_edges"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("part_version_edges"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."part_version_graphs" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("part_version_graphs"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("part_version_graphs"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."part_version_nodes" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("part_version_nodes"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("part_version_nodes"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."phases" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("phases"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("phases"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."processing_artifacts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("processing_artifacts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("processing_artifacts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."processing_job_requests" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("processing_job_requests"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("processing_job_requests"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."processing_jobs" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("processing_jobs"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("processing_jobs"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_assembly_deletions" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_assembly_deletions"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_assembly_deletions"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_audit_events" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_audit_events"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_audit_events"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_delete_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_delete_operation_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_delete_operation_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_deletion_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_deletion_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_deletion_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_draft_files" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_draft_files"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_draft_files"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_draft_finalize_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_draft_finalize_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_draft_finalize_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_drafts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_drafts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_drafts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_drawing_deletions" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_drawing_deletions"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_drawing_deletions"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."project_members" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("project_members"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("project_members"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."projects" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("projects"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("projects"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."report_runs" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("report_runs"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("report_runs"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."review_command_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("review_command_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("review_command_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."review_decisions" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("review_decisions"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("review_decisions"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."review_session_assignees" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("review_session_assignees"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("review_session_assignees"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."review_sessions" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("review_sessions"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("review_sessions"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."revision_set_files" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("revision_set_files"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("revision_set_files"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."revision_sets" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("revision_sets"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("revision_sets"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."sub_phases" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("sub_phases"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("sub_phases"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_assignees" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_assignees"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_assignees"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_attachment_deletions" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_attachment_deletions"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_attachment_deletions"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_attachments" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_attachments"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_attachments"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_creation_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_creation_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_creation_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_deletion_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_deletion_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_deletion_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_markup_batches" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_markup_batches"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_markup_batches"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_markup_delete_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_markup_delete_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_markup_delete_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_markup_replace_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_markup_replace_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_markup_replace_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_message_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_message_operation_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_message_operation_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_messages" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_messages"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_messages"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."thread_title_changes" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("thread_title_changes"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("thread_title_changes"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."threads" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("threads"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("threads"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."version_command_receipts" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("version_command_receipts"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("version_command_receipts"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_lifecycle_wall_v1" ON "public"."version_snapshots" AS RESTRICTIVE TO "app_request_executor", "authenticated", "app_runtime" USING (( SELECT "private"."organization_is_operational"("version_snapshots"."org_id") AS "organization_is_operational")) WITH CHECK (( SELECT "private"."organization_is_operational"("version_snapshots"."org_id") AS "organization_is_operational"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."annotations" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."assembly_extractions" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."collaboration_command_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."deletion_operations" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."design_brief_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."design_briefs" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."dfm_thread_details" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."dfm_thread_status_transition_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."documents" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."domain_event_outbox" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."external_collaborator_audit_events" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."external_collaborator_grant_scopes" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."external_collaborator_grants" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING (("private"."tenant_context_allows"("org_id") OR (("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("account_id" = "private"."current_tenant_user_id"())))) WITH CHECK (("private"."tenant_context_allows"("org_id") OR (("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("account_id" = "private"."current_tenant_user_id"()))));



CREATE POLICY "tenant_org_wall_v1" ON "public"."external_collaborator_invitation_scopes" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."external_collaborator_invitations" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."external_contacts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."fai_characteristics" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."fai_measurements" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."fai_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."fai_reports" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."file_upload_cleanup_work" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."file_upload_reservations" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."file_versions" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."files" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."gate_requirements" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."org_invites" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."org_members" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING (("private"."tenant_context_allows"("org_id") OR (("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("user_id" = "private"."current_tenant_user_id"())))) WITH CHECK (("private"."tenant_context_allows"("org_id") OR (("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("user_id" = "private"."current_tenant_user_id"()))));



CREATE POLICY "tenant_org_wall_v1" ON "public"."org_membership_audit" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."organization_plan_facts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."organizations" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING (("private"."tenant_context_allows"("org_id") OR (("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND "private"."account_has_tenant_affiliation"("id", "private"."current_tenant_user_id"())))) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."part_version_edges" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."part_version_graphs" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."part_version_nodes" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."phases" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."processing_artifacts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."processing_job_requests" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."processing_jobs" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_assembly_deletions" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_audit_events" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_delete_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_deletion_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_draft_files" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_draft_finalize_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_drafts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_drawing_deletions" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."project_members" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING (("private"."tenant_context_allows"("org_id") OR (("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("user_id" = "private"."current_tenant_user_id"())))) WITH CHECK (("private"."tenant_context_allows"("org_id") OR (("private"."current_tenant_access_kind"() = 'context_bootstrap'::"text") AND ("user_id" = "private"."current_tenant_user_id"()))));



CREATE POLICY "tenant_org_wall_v1" ON "public"."projects" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."report_runs" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."review_command_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."review_decisions" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."review_session_assignees" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."review_sessions" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."revision_set_files" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."revision_sets" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."sub_phases" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_assignees" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_attachment_deletions" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_attachments" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_creation_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_deletion_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_markup_batches" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_markup_delete_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_markup_replace_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_message_operation_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_messages" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."thread_title_changes" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."threads" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."version_command_receipts" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



CREATE POLICY "tenant_org_wall_v1" ON "public"."version_snapshots" AS RESTRICTIVE TO "app_request_executor", "app_runtime" USING ("private"."tenant_context_allows"("org_id")) WITH CHECK ("private"."tenant_context_allows"("org_id"));



ALTER TABLE "public"."thread_assignees" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_attachment_deletions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_attachments" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_creation_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_deletion_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_markup_batches" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_markup_delete_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_markup_replace_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_message_operation_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."thread_messages" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "thread_messages_report_worker_select" ON "public"."thread_messages" FOR SELECT TO "report_worker" USING ((EXISTS ( SELECT 1
   FROM "public"."threads" "t"
  WHERE (("t"."id" = "thread_messages"."thread_id") AND ("t"."project_id" = "public"."current_report_worker_project_id"())))));



ALTER TABLE "public"."thread_title_changes" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "thread_title_changes_report_worker_select" ON "public"."thread_title_changes" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."threads" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "threads_report_worker_select" ON "public"."threads" FOR SELECT TO "report_worker" USING (("project_id" = "public"."current_report_worker_project_id"()));



ALTER TABLE "public"."version_command_receipts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."version_snapshots" ENABLE ROW LEVEL SECURITY;




ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";





GRANT USAGE ON SCHEMA "private" TO "authenticated";
GRANT USAGE ON SCHEMA "private" TO "service_role";
GRANT USAGE ON SCHEMA "private" TO "app_request_executor";
GRANT USAGE ON SCHEMA "private" TO "processing_worker";
GRANT USAGE ON SCHEMA "private" TO "assembly_worker";
GRANT USAGE ON SCHEMA "private" TO "report_worker";
GRANT USAGE ON SCHEMA "private" TO "event_dispatcher";
GRANT USAGE ON SCHEMA "private" TO "organization_eraser";
GRANT USAGE ON SCHEMA "private" TO "app_runtime";



REVOKE USAGE ON SCHEMA "public" FROM PUBLIC;
GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "app_runtime";
GRANT USAGE ON SCHEMA "public" TO "event_dispatcher";
GRANT USAGE ON SCHEMA "public" TO "processing_worker";
GRANT USAGE ON SCHEMA "public" TO "report_worker";
GRANT USAGE ON SCHEMA "public" TO "assembly_worker";
GRANT USAGE ON SCHEMA "public" TO "app_request_executor";
GRANT USAGE ON SCHEMA "public" TO "app_invitation_claim_executor";































































































































































REVOKE ALL ON FUNCTION "private"."accept_organization_invite"("p_token" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."accept_organization_invite"("p_token" "text") TO "app_runtime";



REVOKE ALL ON FUNCTION "private"."account_has_tenant_affiliation"("p_org_id" "uuid", "p_account_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."account_has_tenant_affiliation"("p_org_id" "uuid", "p_account_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."account_has_tenant_affiliation"("p_org_id" "uuid", "p_account_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."ack_project_deletion_cleanup"("p_cleanup_kind" "text", "p_deletion_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."ack_project_deletion_cleanup"("p_cleanup_kind" "text", "p_deletion_id" "uuid") TO "app_runtime";



REVOKE ALL ON FUNCTION "private"."acknowledge_organization_erasure_backup"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid", "p_clearance_reference" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."acknowledge_organization_erasure_backup"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid", "p_clearance_reference" "text") TO "organization_eraser";



REVOKE ALL ON FUNCTION "private"."acknowledge_organization_erasure_storage"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."acknowledge_organization_erasure_storage"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") TO "organization_eraser";



REVOKE ALL ON FUNCTION "private"."are_valid_dfm_tags"("p_tags" "text"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."are_valid_dfm_tags"("p_tags" "text"[]) TO "app_runtime";
GRANT ALL ON FUNCTION "private"."are_valid_dfm_tags"("p_tags" "text"[]) TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."begin_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."begin_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") TO "organization_eraser";



REVOKE ALL ON FUNCTION "private"."bootstrap_organization"("p_name" "text", "p_slug" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."bootstrap_organization"("p_name" "text", "p_slug" "text") TO "app_runtime";



REVOKE ALL ON FUNCTION "private"."claim_assembly_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_generation" "uuid", "p_lease_seconds" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."claim_assembly_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_generation" "uuid", "p_lease_seconds" integer) TO "assembly_worker";



REVOKE ALL ON FUNCTION "private"."claim_domain_events"("p_worker_id" "text", "p_lease_seconds" integer, "p_batch_size" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."claim_domain_events"("p_worker_id" "text", "p_lease_seconds" integer, "p_batch_size" integer) TO "event_dispatcher";



REVOKE ALL ON FUNCTION "private"."claim_processing_job"("p_worker_id" "text", "p_claim_token" "uuid", "p_lease_seconds" integer, "p_max_attempts" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."claim_processing_job"("p_worker_id" "text", "p_claim_token" "uuid", "p_lease_seconds" integer, "p_max_attempts" integer) TO "processing_worker";



REVOKE ALL ON FUNCTION "private"."claim_report_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_lease_seconds" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."claim_report_job"("p_worker_id" "text", "p_lease_token" "uuid", "p_lease_seconds" integer) TO "report_worker";



REVOKE ALL ON FUNCTION "private"."complete_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."complete_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer) TO "event_dispatcher";



REVOKE ALL ON FUNCTION "private"."complete_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."complete_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid") TO "processing_worker";



REVOKE ALL ON FUNCTION "private"."create_default_organization_plan_fact"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."current_tenant_access_kind"() FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."current_tenant_access_kind"() TO "app_runtime";
GRANT ALL ON FUNCTION "private"."current_tenant_access_kind"() TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."current_tenant_org_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."current_tenant_org_id"() TO "app_runtime";
GRANT ALL ON FUNCTION "private"."current_tenant_org_id"() TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."current_tenant_user_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."current_tenant_user_id"() TO "app_runtime";
GRANT ALL ON FUNCTION "private"."current_tenant_user_id"() TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."delete_projects"("p_operation_id" "uuid", "p_idempotency_key" "text", "p_request_hash" "text", "p_project_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."delete_projects"("p_operation_id" "uuid", "p_idempotency_key" "text", "p_request_hash" "text", "p_project_ids" "uuid"[]) TO "app_runtime";
GRANT ALL ON FUNCTION "private"."delete_projects"("p_operation_id" "uuid", "p_idempotency_key" "text", "p_request_hash" "text", "p_project_ids" "uuid"[]) TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."delete_projects_atomic"("p_project_ids" "uuid"[], "p_operation_id" "uuid") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_annotation_identity_immutable"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_current_tenant_write"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_external_collaborator_scope_lineage"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_tenant_identity"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_thread_message_write_contract"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_thread_operation_immutable"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."fail_exhausted_processing_jobs"("p_max_attempts" integer, "p_batch_size" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."fail_exhausted_processing_jobs"("p_max_attempts" integer, "p_batch_size" integer) TO "processing_worker";



REVOKE ALL ON FUNCTION "private"."fail_or_retry_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid", "p_terminal" boolean, "p_backoff_seconds" integer, "p_error_code" "text", "p_error_message" "text", "p_terminal_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."fail_or_retry_processing_job"("p_job_id" "uuid", "p_worker_id" "text", "p_claim_token" "uuid", "p_terminal" boolean, "p_backoff_seconds" integer, "p_error_code" "text", "p_error_message" "text", "p_terminal_reason" "text") TO "processing_worker";



REVOKE ALL ON FUNCTION "private"."file_versions_guard_unfinalized_upload_cleanup"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."finalize_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."finalize_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") TO "organization_eraser";



REVOKE ALL ON FUNCTION "private"."is_finite_json_number"("p_value" "jsonb", "p_min" numeric, "p_max" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_finite_json_number"("p_value" "jsonb", "p_min" numeric, "p_max" numeric) TO "app_runtime";
GRANT ALL ON FUNCTION "private"."is_finite_json_number"("p_value" "jsonb", "p_min" numeric, "p_max" numeric) TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."is_valid_annotation_label_offset"("p_value" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_valid_annotation_label_offset"("p_value" "jsonb") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."is_valid_annotation_label_offset"("p_value" "jsonb") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."is_valid_annotation_payload"("p_shape" "public"."annotation_shape", "p_page_number" integer, "p_x" numeric, "p_y" numeric, "p_geometry" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_valid_annotation_payload"("p_shape" "public"."annotation_shape", "p_page_number" integer, "p_x" numeric, "p_y" numeric, "p_geometry" "jsonb") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."is_valid_annotation_payload"("p_shape" "public"."annotation_shape", "p_page_number" integer, "p_x" numeric, "p_y" numeric, "p_geometry" "jsonb") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."is_valid_annotation_vector3"("p_value" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_valid_annotation_vector3"("p_value" "jsonb") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."is_valid_annotation_vector3"("p_value" "jsonb") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."is_valid_dfm_tag"("p_tag" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_valid_dfm_tag"("p_tag" "text") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."is_valid_dfm_tag"("p_tag" "text") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."is_valid_thread_attachment_type"("p_file_name" "text", "p_mime_type" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_valid_thread_attachment_type"("p_file_name" "text", "p_mime_type" "text") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."is_valid_thread_attachment_type"("p_file_name" "text", "p_mime_type" "text") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."is_valid_thread_markup_geometry"("p_geometry" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_valid_thread_markup_geometry"("p_geometry" "jsonb") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."is_valid_thread_markup_geometry"("p_geometry" "jsonb") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."list_project_deletion_cleanup"("p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."list_project_deletion_cleanup"("p_limit" integer) TO "app_runtime";



REVOKE ALL ON FUNCTION "private"."lock_revision_set_lifecycle_scope"("p_revision_set_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."lock_revision_set_lifecycle_scope"("p_revision_set_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."lock_revision_set_lifecycle_scope"("p_revision_set_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."organization_erasure_inventory"("p_organization_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."organization_erasure_inventory"("p_organization_id" "uuid") TO "organization_eraser";



REVOKE ALL ON FUNCTION "private"."organization_erasure_storage_objects"("p_organization_id" "uuid") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."organization_is_operational"("p_org_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."organization_is_operational"("p_org_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."organization_is_operational"("p_org_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."payload_sha256"("p_payload" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."prepare_assembly_job_scope"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."prepare_domain_event_scope"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."prepare_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."prepare_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") TO "organization_eraser";



REVOKE ALL ON FUNCTION "private"."prepare_processing_child_scope"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."prepare_processing_job_scope"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."prevent_report_input_manifest_mutation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."prevent_thread_identity_changes"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."purge_expired_domain_events"("p_batch_size" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."purge_expired_domain_events"("p_batch_size" integer) TO "event_dispatcher";



REVOKE ALL ON FUNCTION "private"."refresh_project_deletion_operation"("p_operation_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."refresh_project_deletion_operation"("p_operation_id" "uuid") TO "app_runtime";



REVOKE ALL ON FUNCTION "private"."require_backend_runtime_principal"() FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."require_backend_runtime_principal"() TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."require_organization_eraser"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."resolve_organization_invite"("p_token" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."resolve_organization_invite"("p_token" "text") TO "app_runtime";



REVOKE ALL ON FUNCTION "private"."retry_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer, "p_error_code" "text", "p_backoff_seconds" integer, "p_max_attempts" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."retry_domain_event"("p_sequence" bigint, "p_worker_id" "text", "p_claim_token" "uuid", "p_attempt" integer, "p_error_code" "text", "p_backoff_seconds" integer, "p_max_attempts" integer) TO "event_dispatcher";



REVOKE ALL ON FUNCTION "private"."stamp_kyumi_storage_scope"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."tenant_context_allows"("p_org_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."tenant_context_allows"("p_org_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "private"."tenant_context_allows"("p_org_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "private"."worker_live_lease"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text", "p_lease_owner" "text", "p_lease_token" "uuid", "p_lease_expires_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."worker_live_lease"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text", "p_lease_owner" "text", "p_lease_token" "uuid", "p_lease_expires_at" timestamp with time zone) TO "processing_worker";
GRANT ALL ON FUNCTION "private"."worker_live_lease"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text", "p_lease_owner" "text", "p_lease_token" "uuid", "p_lease_expires_at" timestamp with time zone) TO "assembly_worker";
GRANT ALL ON FUNCTION "private"."worker_live_lease"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text", "p_lease_owner" "text", "p_lease_token" "uuid", "p_lease_expires_at" timestamp with time zone) TO "report_worker";
GRANT ALL ON FUNCTION "private"."worker_live_lease"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text", "p_lease_owner" "text", "p_lease_token" "uuid", "p_lease_expires_at" timestamp with time zone) TO "event_dispatcher";



REVOKE ALL ON FUNCTION "private"."worker_row_context"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."worker_row_context"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text") TO "processing_worker";
GRANT ALL ON FUNCTION "private"."worker_row_context"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text") TO "assembly_worker";
GRANT ALL ON FUNCTION "private"."worker_row_context"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text") TO "report_worker";
GRANT ALL ON FUNCTION "private"."worker_row_context"("p_worker_kind" "text", "p_org_id" "uuid", "p_job_id" "text") TO "event_dispatcher";



REVOKE ALL ON FUNCTION "public"."append_domain_event"("p_dedupe_key" "text", "p_event_type" "text", "p_scope_kind" "text", "p_project_id" "uuid", "p_organization_id" "uuid", "p_subject_user_id" "uuid", "p_aggregate_type" "text", "p_aggregate_id" "uuid", "p_actor_user_id" "uuid", "p_operation_id" "uuid", "p_occurred_at" timestamp with time zone, "p_payload" "jsonb", "p_tenant_org_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."append_domain_event"("p_dedupe_key" "text", "p_event_type" "text", "p_scope_kind" "text", "p_project_id" "uuid", "p_organization_id" "uuid", "p_subject_user_id" "uuid", "p_aggregate_type" "text", "p_aggregate_id" "uuid", "p_actor_user_id" "uuid", "p_operation_id" "uuid", "p_occurred_at" timestamp with time zone, "p_payload" "jsonb", "p_tenant_org_id" "uuid") TO "app_invitation_claim_executor";
GRANT ALL ON FUNCTION "public"."append_domain_event"("p_dedupe_key" "text", "p_event_type" "text", "p_scope_kind" "text", "p_project_id" "uuid", "p_organization_id" "uuid", "p_subject_user_id" "uuid", "p_aggregate_type" "text", "p_aggregate_id" "uuid", "p_actor_user_id" "uuid", "p_operation_id" "uuid", "p_occurred_at" timestamp with time zone, "p_payload" "jsonb", "p_tenant_org_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."append_domain_event"("p_dedupe_key" "text", "p_event_type" "text", "p_scope_kind" "text", "p_project_id" "uuid", "p_organization_id" "uuid", "p_subject_user_id" "uuid", "p_aggregate_type" "text", "p_aggregate_id" "uuid", "p_actor_user_id" "uuid", "p_operation_id" "uuid", "p_occurred_at" timestamp with time zone, "p_payload" "jsonb", "p_tenant_org_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."append_project_audit_event"("p_project_id" "uuid", "p_source_table" "text", "p_source_row_id" "uuid", "p_source_event_type" "text", "p_event_at" timestamp with time zone, "p_actor_user_id" "uuid", "p_initiated_by_user_id" "uuid", "p_correlation_id" "uuid", "p_request_id" "text", "p_metadata" "jsonb", "p_payload_hash" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."append_project_audit_event"("p_project_id" "uuid", "p_source_table" "text", "p_source_row_id" "uuid", "p_source_event_type" "text", "p_event_at" timestamp with time zone, "p_actor_user_id" "uuid", "p_initiated_by_user_id" "uuid", "p_correlation_id" "uuid", "p_request_id" "text", "p_metadata" "jsonb", "p_payload_hash" "text") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."append_project_audit_event"("p_project_id" "uuid", "p_source_table" "text", "p_source_row_id" "uuid", "p_source_event_type" "text", "p_event_at" timestamp with time zone, "p_actor_user_id" "uuid", "p_initiated_by_user_id" "uuid", "p_correlation_id" "uuid", "p_request_id" "text", "p_metadata" "jsonb", "p_payload_hash" "text") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."assembly_extractions_advance_revision"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."assembly_extractions_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."assert_review_session_accepts_participant_mutations"("p_review_session_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_review_session_accepts_participant_mutations"("p_review_session_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."assert_review_session_accepts_participant_mutations"("p_review_session_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."assert_revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."assert_revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."audit_deterministic_uuid"("p_value" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."audit_deterministic_uuid"("p_value" "text") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."audit_deterministic_uuid"("p_value" "text") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."audit_dfm_thread_detail_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_fai_report_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_fai_report_status_update"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_file_version_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_phase_status_update"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_project_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_review_assignee_insert_update"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_review_decision_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_review_session_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_revision_set_file_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_revision_set_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."audit_thread_message_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."can_read_profile"("p_target_user" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."can_read_profile"("p_target_user" "uuid") TO "app_runtime";



REVOKE ALL ON FUNCTION "public"."capture_version_snapshot"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."collaboration_rows_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."current_report_worker_project_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_report_worker_project_id"() TO "report_worker";



REVOKE ALL ON FUNCTION "public"."design_briefs_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."domain_event_outbox_serialize_revision"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."fai_children_advance_aggregate_version"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."fai_reports_advance_aggregate_version"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."fai_reports_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."file_upload_rows_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."handle_deleted_user"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."handle_new_user"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."mark_review_session_in_review_on_feedback"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."org_members_reconcile_project_member_kind"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."part_version_nodes_purge_open_reviews"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."prevent_closed_review_assignee_mutation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."prevent_duplicate_revision_set_file_lineage"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."prevent_in_review_revision_set_mutation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."prevent_project_audit_event_mutation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."prevent_review_session_structural_mutation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."prevent_succeeded_report_run_payload_mutation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") TO "processing_worker";
GRANT ALL ON FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") TO "assembly_worker";
GRANT ALL ON FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") TO "report_worker";
GRANT ALL ON FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."processing_file_version_project_id"("p_file_version_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."processing_jobs_emit_domain_events"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."processing_resolve_artifact_scope"("p_artifact_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."processing_resolve_artifact_scope"("p_artifact_id" "uuid") TO "app_runtime";



REVOKE ALL ON FUNCTION "public"."processing_resolve_job_scope"("p_job_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."processing_resolve_job_scope"("p_job_id" "uuid") TO "app_runtime";



REVOKE ALL ON FUNCTION "public"."processing_resolve_source"("p_file_version_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."processing_resolve_source"("p_file_version_id" "uuid") TO "app_runtime";



REVOKE ALL ON FUNCTION "public"."project_members_derive_kind"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."project_membership_kind"("p_project_id" "uuid", "p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."project_membership_kind"("p_project_id" "uuid", "p_user_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."project_membership_kind"("p_project_id" "uuid", "p_user_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."queue_thread_attachment_deletion"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."report_runs_advance_revision"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."report_runs_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."review_apply_node_transition"("p_node_id" "uuid", "p_target" "public"."part_version_node_status") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."review_apply_node_transition"("p_node_id" "uuid", "p_target" "public"."part_version_node_status") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."review_apply_node_transition"("p_node_id" "uuid", "p_target" "public"."part_version_node_status") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."review_rows_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."review_session_accepts_participant_mutations"("p_review_session_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."review_session_accepts_participant_mutations"("p_review_session_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."review_session_accepts_participant_mutations"("p_review_session_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."review_sessions_release_node_on_delete"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."revision_set_accepts_member_mutations"("p_revision_set_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."set_updated_at"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."snapshot_project_actor_context"("p_project_id" "uuid", "p_actor_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."snapshot_project_actor_context"("p_project_id" "uuid", "p_actor_user_id" "uuid") TO "app_runtime";
GRANT ALL ON FUNCTION "public"."snapshot_project_actor_context"("p_project_id" "uuid", "p_actor_user_id" "uuid") TO "app_request_executor";



REVOKE ALL ON FUNCTION "public"."sync_dfm_detail_status_from_thread"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."sync_thread_status_from_dfm_detail"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."thread_attachment_deletions_capture_operation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."thread_attachments_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."thread_title_changes_emit_domain_event"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."validate_annotation_file_version_project"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."validate_freehand_annotation_scope"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."validate_review_session_submission_membership"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."validate_review_thread_scope"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."validate_thread_file_version_project"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."version_graph_rows_emit_domain_event"() FROM PUBLIC;


















GRANT SELECT ON TABLE "public"."annotations" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."annotations" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."annotations" TO "app_runtime";



GRANT SELECT ON TABLE "public"."assembly_extractions" TO "app_runtime";
GRANT SELECT ON TABLE "public"."assembly_extractions" TO "assembly_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."assembly_extractions" TO "app_request_executor";



GRANT INSERT("file_version_id") ON TABLE "public"."assembly_extractions" TO "app_runtime";



GRANT INSERT("status") ON TABLE "public"."assembly_extractions" TO "app_runtime";
GRANT UPDATE("status") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("has_assembly_structure") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("reason") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("schema") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("counts") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("manifest_path") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("error_code") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("error_message") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT INSERT("requested_by_user_id") ON TABLE "public"."assembly_extractions" TO "app_runtime";



GRANT INSERT("operation_id") ON TABLE "public"."assembly_extractions" TO "app_runtime";



GRANT INSERT("source_storage_path") ON TABLE "public"."assembly_extractions" TO "app_runtime";



GRANT UPDATE("attempt_count") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("available_at") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("lease_owner") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("lease_token") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("lease_expires_at") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("heartbeat_at") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("generation") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("manifest_checksum") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("terminal_receipt") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("started_at") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("completed_at") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT UPDATE("revision") ON TABLE "public"."assembly_extractions" TO "assembly_worker";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."collaboration_command_receipts" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."collaboration_command_receipts" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."deletion_operations" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."deletion_operations" TO "app_runtime";



GRANT SELECT,INSERT ON TABLE "public"."design_brief_operation_receipts" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."design_brief_operation_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,UPDATE ON TABLE "public"."design_briefs" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."design_briefs" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."dfm_thread_details" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."dfm_thread_details" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."dfm_thread_details" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."dfm_thread_status_transition_receipts" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."documents" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."documents" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."domain_event_catalog" TO "app_runtime";
GRANT SELECT ON TABLE "public"."domain_event_catalog" TO "event_dispatcher";
GRANT SELECT ON TABLE "public"."domain_event_catalog" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."domain_event_outbox" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."domain_event_outbox" TO "app_request_executor";



GRANT SELECT,USAGE ON SEQUENCE "public"."domain_event_outbox_sequence_seq" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."external_collaborator_audit_events" TO "app_runtime";
GRANT SELECT,INSERT ON TABLE "public"."external_collaborator_audit_events" TO "app_request_executor";
GRANT INSERT ON TABLE "public"."external_collaborator_audit_events" TO "app_invitation_claim_executor";



GRANT SELECT ON TABLE "public"."external_collaborator_grant_scopes" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."external_collaborator_grant_scopes" TO "app_request_executor";
GRANT SELECT,INSERT ON TABLE "public"."external_collaborator_grant_scopes" TO "app_invitation_claim_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."external_collaborator_grants" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."external_collaborator_grants" TO "app_runtime";
GRANT SELECT,INSERT ON TABLE "public"."external_collaborator_grants" TO "app_invitation_claim_executor";



GRANT SELECT ON TABLE "public"."external_collaborator_invitation_scopes" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."external_collaborator_invitation_scopes" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."external_collaborator_invitation_scopes" TO "app_invitation_claim_executor";



GRANT SELECT ON TABLE "public"."external_collaborator_invitations" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."external_collaborator_invitations" TO "app_request_executor";
GRANT SELECT,UPDATE ON TABLE "public"."external_collaborator_invitations" TO "app_invitation_claim_executor";



GRANT SELECT ON TABLE "public"."external_contacts" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."external_contacts" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."fai_characteristics" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."fai_characteristics" TO "app_request_executor";



GRANT SELECT,INSERT,UPDATE ON TABLE "public"."fai_measurements" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."fai_measurements" TO "app_request_executor";



GRANT SELECT,INSERT ON TABLE "public"."fai_operation_receipts" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."fai_operation_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,UPDATE ON TABLE "public"."fai_reports" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."fai_reports" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."file_upload_cleanup_work" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."file_upload_cleanup_work" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."file_upload_reservations" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."file_upload_reservations" TO "app_runtime";



GRANT SELECT ON TABLE "public"."file_versions" TO "report_worker";
GRANT SELECT ON TABLE "public"."file_versions" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."file_versions" TO "app_request_executor";



GRANT SELECT("id") ON TABLE "public"."file_versions" TO "processing_worker";



GRANT SELECT("file_id") ON TABLE "public"."file_versions" TO "processing_worker";



GRANT SELECT("storage_path") ON TABLE "public"."file_versions" TO "processing_worker";



GRANT SELECT ON TABLE "public"."files" TO "report_worker";
GRANT SELECT ON TABLE "public"."files" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."files" TO "app_request_executor";



GRANT SELECT("id") ON TABLE "public"."files" TO "processing_worker";



GRANT SELECT("project_id") ON TABLE "public"."files" TO "processing_worker";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."gate_requirements" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."gate_requirements" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."org_invites" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."org_invites" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."org_members" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."org_members" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."org_membership_audit" TO "app_request_executor";



GRANT SELECT,UPDATE ON TABLE "public"."organization_plan_facts" TO "app_runtime";
GRANT SELECT,UPDATE ON TABLE "public"."organization_plan_facts" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."organization_plan_facts" TO "app_invitation_claim_executor";



GRANT SELECT ON TABLE "public"."organizations" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."organizations" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."organizations" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."part_version_edges" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."part_version_edges" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."part_version_graphs" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."part_version_graphs" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."part_version_nodes" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."part_version_nodes" TO "app_runtime";



GRANT SELECT ON TABLE "public"."phases" TO "report_worker";
GRANT SELECT ON TABLE "public"."phases" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."phases" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."processing_artifacts" TO "app_runtime";
GRANT SELECT ON TABLE "public"."processing_artifacts" TO "processing_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."processing_artifacts" TO "app_request_executor";



GRANT INSERT("file_version_id") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("kind") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("format"),UPDATE("format") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("storage_path"),UPDATE("storage_path") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("size_bytes"),UPDATE("size_bytes") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("produced_by_job_id"),UPDATE("produced_by_job_id") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT UPDATE("updated_at") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("content_sha256"),UPDATE("content_sha256") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("generation_id"),UPDATE("generation_id") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("storage_receipt"),UPDATE("storage_receipt") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("org_id") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT INSERT("project_id") ON TABLE "public"."processing_artifacts" TO "processing_worker";



GRANT SELECT ON TABLE "public"."processing_job_requests" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."processing_job_requests" TO "app_request_executor";



GRANT INSERT("requested_by_user_id") ON TABLE "public"."processing_job_requests" TO "app_runtime";



GRANT INSERT("idempotency_key") ON TABLE "public"."processing_job_requests" TO "app_runtime";



GRANT INSERT("request_fingerprint") ON TABLE "public"."processing_job_requests" TO "app_runtime";



GRANT INSERT("operation_id") ON TABLE "public"."processing_job_requests" TO "app_runtime";



GRANT INSERT("file_version_id") ON TABLE "public"."processing_job_requests" TO "app_runtime";



GRANT INSERT("job_id") ON TABLE "public"."processing_job_requests" TO "app_runtime";



GRANT SELECT ON TABLE "public"."processing_jobs" TO "app_runtime";
GRANT SELECT ON TABLE "public"."processing_jobs" TO "processing_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."processing_jobs" TO "app_request_executor";



GRANT INSERT("file_version_id") ON TABLE "public"."processing_jobs" TO "app_runtime";



GRANT INSERT("status") ON TABLE "public"."processing_jobs" TO "app_runtime";



GRANT INSERT("operation_id") ON TABLE "public"."processing_jobs" TO "app_runtime";



GRANT INSERT("idempotency_key") ON TABLE "public"."processing_jobs" TO "app_runtime";



GRANT INSERT("request_fingerprint") ON TABLE "public"."processing_jobs" TO "app_runtime";



GRANT INSERT("requested_by_user_id") ON TABLE "public"."processing_jobs" TO "app_runtime";



GRANT UPDATE("lease_expires_at") ON TABLE "public"."processing_jobs" TO "processing_worker";



GRANT UPDATE("heartbeat_at") ON TABLE "public"."processing_jobs" TO "processing_worker";



GRANT SELECT ON TABLE "public"."profiles" TO "report_worker";
GRANT SELECT ON TABLE "public"."profiles" TO "app_runtime";
GRANT SELECT ON TABLE "public"."profiles" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_assembly_deletions" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."project_audit_events" TO "report_worker";
GRANT SELECT ON TABLE "public"."project_audit_events" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_audit_events" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_delete_operation_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_deletion_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_draft_files" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."project_draft_files" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_draft_finalize_receipts" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."project_draft_finalize_receipts" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_drafts" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."project_drafts" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_drawing_deletions" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."project_members" TO "report_worker";
GRANT SELECT ON TABLE "public"."project_members" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."project_members" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."projects" TO "report_worker";
GRANT SELECT ON TABLE "public"."projects" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."projects" TO "app_request_executor";



GRANT SELECT,INSERT ON TABLE "public"."report_runs" TO "app_runtime";
GRANT SELECT ON TABLE "public"."report_runs" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."report_runs" TO "app_request_executor";



GRANT UPDATE("status") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("snapshot_at") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("payload_version") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("payload_json") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("payload_hash") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("prompt_version") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("model_name") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("result_json") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("result_markdown") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("error_code") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("error_message") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("retry_count") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("started_at") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("completed_at") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("attempt_count") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("available_at") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("lease_owner") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("lease_token") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("lease_expires_at") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("heartbeat_at") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("revision") ON TABLE "public"."report_runs" TO "report_worker";



GRANT UPDATE("terminal_receipt") ON TABLE "public"."report_runs" TO "report_worker";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."review_command_receipts" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."review_command_receipts" TO "app_runtime";



GRANT SELECT ON TABLE "public"."review_decisions" TO "report_worker";
GRANT SELECT,INSERT ON TABLE "public"."review_decisions" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."review_decisions" TO "app_runtime";



GRANT SELECT ON TABLE "public"."review_session_assignees" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."review_session_assignees" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."review_session_assignees" TO "app_runtime";



GRANT SELECT ON TABLE "public"."review_sessions" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."review_sessions" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."review_sessions" TO "app_runtime";



GRANT SELECT ON TABLE "public"."revision_set_files" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."revision_set_files" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."revision_set_files" TO "app_runtime";



GRANT SELECT ON TABLE "public"."revision_sets" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."revision_sets" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."revision_sets" TO "app_runtime";



GRANT SELECT ON TABLE "public"."sub_phases" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."sub_phases" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."sub_phases" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_assignees" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."thread_assignees" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_attachment_deletions" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."thread_attachment_deletions" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_attachments" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."thread_attachments" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_creation_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_deletion_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_markup_batches" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_markup_delete_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_markup_replace_receipts" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_message_operation_receipts" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."thread_messages" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_messages" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."thread_messages" TO "app_runtime";



GRANT SELECT ON TABLE "public"."thread_title_changes" TO "report_worker";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."thread_title_changes" TO "app_request_executor";



GRANT SELECT ON TABLE "public"."threads" TO "report_worker";
GRANT SELECT ON TABLE "public"."threads" TO "app_runtime";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."threads" TO "app_request_executor";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."version_command_receipts" TO "app_request_executor";
GRANT SELECT ON TABLE "public"."version_command_receipts" TO "app_runtime";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."version_snapshots" TO "app_request_executor";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
































--
-- Dumped schema changes for auth and storage
--

CREATE OR REPLACE TRIGGER "on_auth_user_created" AFTER INSERT ON "auth"."users" FOR EACH ROW EXECUTE FUNCTION "public"."handle_new_user"();



CREATE OR REPLACE TRIGGER "on_auth_user_deleted" AFTER DELETE ON "auth"."users" FOR EACH ROW EXECUTE FUNCTION "public"."handle_deleted_user"();



CREATE OR REPLACE TRIGGER "stamp_kyumi_storage_scope" BEFORE INSERT OR UPDATE OF "bucket_id", "name", "user_metadata" ON "storage"."objects" FOR EACH ROW EXECUTE FUNCTION "private"."stamp_kyumi_storage_scope"();



GRANT SELECT ON TABLE "auth"."users" TO "app_request_executor";

REVOKE CREATE ON SCHEMA "public", "private" FROM "app_request_executor";
REVOKE ALL ON ALL TABLES IN SCHEMA "public", "private"
    FROM PUBLIC, "anon", "authenticated", "service_role";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public", "private"
    FROM PUBLIC, "anon", "authenticated", "service_role";
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "public", "private"
    FROM PUBLIC, "anon", "authenticated", "service_role";
REVOKE ALL ON SCHEMA "public", "private"
    FROM "anon", "authenticated", "service_role";

-- Schema squashing omits row data. These are application definitions and
-- bucket configuration, not customer data, so they belong in the baseline.
INSERT INTO "public"."domain_event_catalog" (
    "event_type", "event_version", "scope_kind", "required_permission",
    "payload_keys", "max_payload_bytes"
) VALUES
    ('thread.title-renamed.v1', 1, 'project', 'threads.read', '{thread_id,changed}', 2048),
    ('processing.job-queued.v1', 1, 'project', 'files.read', '{job_id,file_version_id,status}', 4096),
    ('processing.job-status-changed.v1', 1, 'project', 'files.read', '{job_id,file_version_id,status}', 4096),
    ('processing.artifacts-ready.v1', 1, 'project', 'files.read', '{job_id,file_version_id,kinds}', 4096),
    ('thread.changed.v1', 1, 'project', 'threads.read', '{thread_id,change_kind}', 2048),
    ('message.changed.v1', 1, 'project', 'threads.read', '{thread_id,message_id,change_kind}', 2048),
    ('markup.changed.v1', 1, 'project', 'threads.read', '{thread_id,annotation_id,change_kind}', 2048),
    ('thread-assignee.changed.v1', 1, 'project', 'threads.read', '{thread_id,user_id,change_kind}', 2048),
    ('thread-attachment.changed.v1', 1, 'project', 'threads.read', '{thread_id,attachment_id,state}', 2048),
    ('review.changed.v1', 1, 'project', 'reviews.read', '{review_id,state,change_kind}', 2048),
    ('review-participant.changed.v1', 1, 'project', 'reviews.read', '{review_id,user_id,change_kind}', 2048),
    ('review-decision.finalized.v1', 1, 'project', 'reviews.read', '{review_id,decision_id,outcome}', 2048),
    ('review-configuration.changed.v1', 1, 'project', 'project.read', '{project_id,change_kind}', 2048),
    ('revision-set.changed.v1', 1, 'project', 'reviews.read', '{revision_set_id,change_kind}', 2048),
    ('project-draft.changed.v1', 1, 'self', NULL, '{draft_id,change_kind}', 2048),
    ('draft-upload.changed.v1', 1, 'self', NULL, '{reservation_id,owner_kind,state}', 2048),
    ('file-upload.changed.v1', 1, 'project', 'files.read', '{reservation_id,owner_kind,state}', 2048),
    ('project-file.changed.v1', 1, 'project', 'files.read', '{file_id,file_version_id,change_kind}', 2048),
    ('version-graph.changed.v1', 1, 'project', 'files.read', '{graph_id,file_id,change_kind}', 2048),
    ('file-deletion.changed.v1', 1, 'project', 'files.read', '{operation_id,file_id,state}', 2048),
    ('project.updated.v1', 1, 'project', 'project.read', '{project_id,changed_fields}', 2048),
    ('design_brief.changed.v1', 1, 'project', 'project.read', '{project_id,updated_at}', 1024),
    ('report.run.changed.v1', 1, 'project', 'reviews.read', '{report_run_id,status,revision,error_code}', 4096),
    ('assembly.extraction.changed.v1', 1, 'project', 'files.read', '{assembly_extraction_id,file_version_id,status,revision,reason_code}', 2048),
    ('fai.report.changed.v1', 1, 'project', 'reviews.read', '{report_id,aggregate_version,status,change_kind}', 2048),
    ('external-collaborator.access-changed.v1', 1, 'project', 'project.read', '{grant_id,change_kind}', 2048)
ON CONFLICT ("event_type") DO UPDATE SET
    "event_version" = EXCLUDED."event_version",
    "scope_kind" = EXCLUDED."scope_kind",
    "required_permission" = EXCLUDED."required_permission",
    "payload_keys" = EXCLUDED."payload_keys",
    "max_payload_bytes" = EXCLUDED."max_payload_bytes";

INSERT INTO "storage"."buckets" (
    "id", "name", "public", "avif_autodetection", "file_size_limit",
    "allowed_mime_types", "type"
) VALUES
    ('drawings', 'drawings', false, false, 52428800,
      '{application/pdf,image/png,image/jpeg,image/svg+xml,application/octet-stream,model/step,model/iges}',
      'STANDARD'),
    ('project-drafts', 'project-drafts', false, false, 52428800,
      '{application/pdf,image/png,image/jpeg,image/svg+xml,application/octet-stream,model/step,model/iges}',
      'STANDARD'),
    ('processing-artifacts', 'processing-artifacts', false, false, 209715200,
      '{model/gltf-binary,application/octet-stream,image/png,application/pdf}',
      'STANDARD'),
    ('thread-attachments', 'thread-attachments', false, false, 52428800,
      '{application/pdf,image/png,image/jpeg,image/webp,text/plain,text/csv,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/zip,model/step,model/iges,image/vnd.dwg,image/vnd.dxf,application/octet-stream}',
      'STANDARD')
ON CONFLICT ("id") DO UPDATE SET
    "name" = EXCLUDED."name",
    "public" = EXCLUDED."public",
    "avif_autodetection" = EXCLUDED."avif_autodetection",
    "file_size_limit" = EXCLUDED."file_size_limit",
    "allowed_mime_types" = EXCLUDED."allowed_mime_types",
    "type" = EXCLUDED."type";
