-- cad-bundles-lab: the CAD bundle record (one per project file version), for the
-- lab converter (cad-lab-port-v2 card 3.1).
--
-- Labelled import of Evence Wang's 20260927120000_add_cad_bundles.sql (kyumi-app
-- cad-port/implementation 1ee1ac11): the table, RLS, grants, the claim and the
-- deletion ledger widening, with these changes (design.md D5, CC18, R3 C3, EK8A):
--   * no legacy_frame, legacy_display_sha256, entities_path, entities_bytes,
--     topology_path, topology_bytes: the lab bundle has one display file and one
--     retained pack;
--   * brep_pack_path is retained_path, with retained_bytes; source_units,
--     author_system, converter_version, thumbnail_path and thumbnail_bytes added;
--   * the claim is the five-argument private.claim_cad_bundle_job of his
--     20260927200000_cad_bundle_frame_after_processing.sql section 1 (a39d7cf1),
--     which holds a claim behind flat processing until 3.5 drops that rule; his
--     section 2 (private.request_cad_bundle_frame) is not imported.
--
-- A CAD bundle is the lab converter's display file (display.bin.gz), the
-- retained B-rep pack (retained.pack, never served) and the thumbnail
-- (thumbnail.png), stored as storage-only objects under
-- {org}/{fv}/cad/{bundle_digest}/{generation}/ in processing-artifacts. This
-- table is its status and lease record, in the shape of
-- public.model_structure_extractions.
--
-- Classification (database-boundary checklist), one label per statement:
--   [shape]                 persisted columns, comments, the updated_at stamp;
--   [integrity/concurrency] CHECKs, keys, FKs, claim and lease indexes;
--   [tenant containment]    RLS, the organization and lifecycle walls, the two
--                           tenant guard triggers, the lease-fenced worker
--                           policies and the grants;
--   [infrastructure]        the claim function (approved exception, DECISIONS
--                           D21) and project-deletion coverage of the cad
--                           prefix (DECISIONS D22).
-- No workflow state in RLS: status transitions, the lease fence and the
-- revision bump live in the backend's SQL. Reuses the assembly_worker role
-- (DECISIONS D11). Re-runnable: every statement is idempotent.

-- ---------------------------------------------------------------------------
-- 1. The table.
-- ---------------------------------------------------------------------------

-- [shape] + [integrity/concurrency]
create table if not exists public.cad_bundles (
  id uuid not null default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  file_version_id uuid not null,
  status text not null default 'pending',
  work_kind text not null default 'build',
  bundle_digest text,
  digest_inputs jsonb,
  generation uuid,
  display_path text,
  display_bytes bigint,
  retained_path text,
  retained_bytes bigint,
  thumbnail_path text,
  thumbnail_bytes bigint,
  source_units text,
  author_system text,
  converter_version text,
  counts jsonb,
  kernel jsonb,
  error_code text,
  error_message text,
  requested_by_user_id uuid,
  operation_id uuid not null,
  source_storage_path text not null,
  input_manifest jsonb not null,
  input_manifest_hash text not null,
  attempt_count integer not null default 0,
  available_at timestamptz not null default clock_timestamp(),
  lease_owner text,
  lease_token uuid,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  terminal_receipt jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  revision bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cad_bundles_pkey primary key (id),
  constraint cad_bundles_file_version_id_key unique (file_version_id),
  constraint cad_bundles_org_id_fkey foreign key (org_id)
    references public.organizations (id) on delete cascade,
  constraint cad_bundles_org_project_fkey foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint cad_bundles_file_version_id_fkey foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade,
  constraint cad_bundles_status_check check (
    status in ('pending', 'running', 'ready', 'failed', 'skipped_unsupported')
  ),
  constraint cad_bundles_work_kind_check check (work_kind in ('build', 'frame')),
  constraint cad_bundles_attempt_count_check check (attempt_count >= 0),
  constraint cad_bundles_revision_check check (revision >= 0),
  constraint cad_bundles_lease_shape check (
    (lease_owner is null and lease_token is null and lease_expires_at is null)
    or (lease_owner is not null and lease_token is not null and lease_expires_at is not null)
  ),
  constraint cad_bundles_bundle_digest_check check (
    bundle_digest is null or bundle_digest ~ '^[0-9a-f]{64}$'
  ),
  constraint cad_bundles_digest_inputs_object check (
    digest_inputs is null or jsonb_typeof(digest_inputs) = 'object'
  ),
  constraint cad_bundles_input_manifest_check check (
    jsonb_typeof(input_manifest) = 'object' and input_manifest_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint cad_bundles_receipt_object check (
    terminal_receipt is null
    or (jsonb_typeof(terminal_receipt) = 'object'
      and octet_length(terminal_receipt::text) <= 8192)
  )
);

-- [integrity/concurrency] the claim scan and the lease-expiry sweep.
create index if not exists cad_bundles_claimable_idx
  on public.cad_bundles (available_at, created_at, id)
  where status in ('pending', 'running');
create index if not exists cad_bundles_lease_expiry_idx
  on public.cad_bundles (lease_expires_at, id)
  where status = 'running' and lease_owner is not null;

-- [integrity/concurrency] tenant FK and project lookups.
create index if not exists cad_bundles_org_project_idx
  on public.cad_bundles (org_id, project_id);
create index if not exists cad_bundles_org_file_version_idx
  on public.cad_bundles (org_id, file_version_id);

-- [integrity/concurrency] one row per requesting user's operation id. Operator
-- rows (requested_by_user_id is null) are already unique per file version.
create unique index if not exists cad_bundles_request_identity_idx
  on public.cad_bundles (requested_by_user_id, operation_id)
  where requested_by_user_id is not null;

-- [shape] the generic updated_at stamp; no revision trigger, the backend bumps
-- revision in its SQL.
drop trigger if exists set_cad_bundles_updated_at on public.cad_bundles;
create trigger set_cad_bundles_updated_at
  before update on public.cad_bundles
  for each row execute function public.set_updated_at();

-- [shape]
comment on table public.cad_bundles is
  'Per-file-version CAD bundle record: build status, work kind, the lab bundle id and contract, object paths and sizes (display, retained pack, thumbnail), the file''s units and author system, the converter version, counts, kernel identity, and the lease of the conversion worker. Bundle objects are storage-only under {org}/{fv}/cad/{bundle_digest}/{generation}/ in processing-artifacts.';
comment on column public.cad_bundles.status is
  'pending, running, ready, failed or skipped_unsupported. stale and unsupported-for-non-STEP are derived by the backend and never stored.';
comment on column public.cad_bundles.work_kind is
  'build: convert the file with the lab converter. frame: the imported worker''s frame refit, no longer queued (EK8A); kept in the check for the imported vocabulary.';
comment on column public.cad_bundles.bundle_digest is
  'The lab bundle id: sha256 (hex) of the lab contract (kyumi_cad_service geometry.identity(): sourceDigest, schemaVersion, converterVersion, kernelVersion, kernelPackages, kernelBuilds, settings, units, importGeneration).';
comment on column public.cad_bundles.digest_inputs is
  'jsonb object: the lab contract hashed into bundle_digest; the backend compares its converterVersion, schemaVersion, kernelPackages, kernelBuilds and settings with the current basis to detect a stale bundle (CC19).';
comment on column public.cad_bundles.generation is
  'Per-claim UUID of the attempt that wrote the current objects; part of the object prefix, so a retry never overwrites a previous attempt.';
comment on column public.cad_bundles.display_path is
  'Storage path of display.bin.gz, the lab''s binary display, gzip; served by signed link and decoded by the viewer module.';
comment on column public.cad_bundles.retained_path is
  'Storage path of retained.pack: the lab bundle''s manifest and every retained .brep with an index; unpacked by the measuring service, never served.';
comment on column public.cad_bundles.thumbnail_path is
  'Storage path of thumbnail.png, rendered right after conversion (CC21); served by signed link in the bundle read.';
comment on column public.cad_bundles.source_units is
  'The STEP file''s length unit as the converter read it (sourceUnits[0], e.g. millimetre, INCH); null when unknown (R3-6A).';
comment on column public.cad_bundles.author_system is
  'The STEP header''s originating system (FILE_NAME.originating_system); null when the header has none (R3-6A).';
comment on column public.cad_bundles.converter_version is
  'The lab contract''s converterVersion that built the objects (the kyumi_cad_service package version; R4-6A, CC19).';
comment on column public.cad_bundles.counts is
  'jsonb: body, face, edge and vertex counts, including bounds_mm of the assembled model.';
comment on column public.cad_bundles.kernel is
  'jsonb: CAD kernel identity (pythonocc-core and OCCT versions and builds) used for the build.';
comment on column public.cad_bundles.requested_by_user_id is
  'User whose request enqueued the row; null for an operator backfill.';
comment on column public.cad_bundles.input_manifest is
  'Immutable backend-authorized source object and tenant/resource scope for every retry.';
comment on column public.cad_bundles.terminal_receipt is
  'jsonb object of at most 8 KiB recorded by the worker when the attempt ends.';

-- ---------------------------------------------------------------------------
-- 2. Tenant containment: the organization boundary only.
-- ---------------------------------------------------------------------------

-- [tenant containment]
alter table public.cad_bundles enable row level security;
alter table public.cad_bundles force row level security;

-- [tenant containment] grants mirror model_structure_extractions.
revoke all on public.cad_bundles from public, anon, authenticated;
grant select on public.cad_bundles to app_runtime;
grant select, insert, update, delete on public.cad_bundles to app_request_executor;
grant select on public.cad_bundles to assembly_worker;
grant update (
  status, bundle_digest, digest_inputs, generation,
  display_path, display_bytes, retained_path, retained_bytes,
  thumbnail_path, thumbnail_bytes,
  source_units, author_system, converter_version,
  counts, kernel,
  error_code, error_message,
  attempt_count, available_at,
  lease_owner, lease_token, lease_expires_at, heartbeat_at,
  terminal_receipt, started_at, completed_at, revision
) on public.cad_bundles to assembly_worker;

-- [tenant containment]
drop policy if exists backend_tenant_access_v1 on public.cad_bundles;
create policy backend_tenant_access_v1 on public.cad_bundles
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- [tenant containment]
drop policy if exists tenant_org_wall_v1 on public.cad_bundles;
create policy tenant_org_wall_v1 on public.cad_bundles as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- [tenant containment]
drop policy if exists tenant_lifecycle_wall_v1 on public.cad_bundles;
create policy tenant_lifecycle_wall_v1 on public.cad_bundles as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(cad_bundles.org_id)))
  with check ((select private.organization_is_operational(cad_bundles.org_id)));

-- [tenant containment] the worker reads its job row in its exact org/job
-- context, including after completion cleared the lease.
drop policy if exists cad_bundles_worker_select on public.cad_bundles;
create policy cad_bundles_worker_select on public.cad_bundles
  for select to assembly_worker
  using (private.worker_row_context('assembly_worker', org_id, id::text));

-- [tenant containment] the worker updates only under its live lease; the new
-- row stays in the same org/job context. No status or operation logic here.
drop policy if exists cad_bundles_worker_update on public.cad_bundles;
create policy cad_bundles_worker_update on public.cad_bundles
  for update to assembly_worker
  using (private.worker_live_lease(
    'assembly_worker', org_id, id::text, lease_owner, lease_token, lease_expires_at
  ))
  with check (private.worker_row_context('assembly_worker', org_id, id::text));

-- [tenant containment]
drop trigger if exists "00_tenant_org_guard" on public.cad_bundles;
create trigger "00_tenant_org_guard"
  before insert or update on public.cad_bundles
  for each row execute function private.enforce_tenant_identity('file_versions', 'file_version_id', 'id');

-- [tenant containment]
drop trigger if exists "01_current_tenant_write_guard" on public.cad_bundles;
create trigger "01_current_tenant_write_guard"
  before insert or update on public.cad_bundles
  for each row execute function private.enforce_current_tenant_write();

-- ---------------------------------------------------------------------------
-- 3. The claim (approved database-boundary exception, DECISIONS D21). A worker
-- without a lease cannot see pending rows under RLS, so it claims here. Copied
-- from private.claim_model_structure_job, plus the row's work_kind, in the
-- five-argument form of 20260927200000 section 1: the claim defers a row while
-- a flat processing job for the same file version is queued or processing, for
-- at most p_max_defer_seconds after the row became available (the backend
-- passes CAD_BUNDLE_MAX_DEFER_SECONDS). The imported worker calls this form
-- (R3 C3); card 3.5 drops the deferral with the flat STEP job. The four-argument
-- form never existed in this chain, so nothing is dropped here.
-- ---------------------------------------------------------------------------

-- [infrastructure]
create or replace function private.claim_cad_bundle_job(
  p_worker_id text,
  p_lease_token uuid,
  p_generation uuid,
  p_lease_seconds integer,
  p_max_defer_seconds integer default 0
)
returns table(
  org_id uuid,
  project_id uuid,
  job_id uuid,
  file_version_id uuid,
  work_kind text,
  input_manifest jsonb,
  operation_id uuid,
  attempt integer,
  lease_token uuid,
  generation uuid
)
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if session_user <> 'assembly_worker' then
    raise insufficient_privilege using message = 'Assembly worker required';
  end if;
  if nullif(p_worker_id, '') is null or p_lease_token is null or p_generation is null
    or p_lease_seconds not between 5 and 3600
    or p_max_defer_seconds is null or p_max_defer_seconds not between 0 and 86400 then
    raise invalid_parameter_value using message = 'Invalid CAD bundle claim';
  end if;
  return query
  with candidate as (
    select bundle.id
    from public.cad_bundles as bundle
    join public.organizations as organization on organization.id = bundle.org_id
    where organization.lifecycle_state = 'active'
      and bundle.status in ('pending', 'running')
      and bundle.available_at <= clock_timestamp()
      and (bundle.lease_expires_at is null or bundle.lease_expires_at <= clock_timestamp())
      -- Wait for the flat display of this version, but never longer than the bound.
      and (
        bundle.available_at <= clock_timestamp() - make_interval(secs => p_max_defer_seconds)
        or not exists (
          select 1
          from public.processing_jobs as flat
          where flat.file_version_id = bundle.file_version_id
            and flat.org_id = bundle.org_id
            and flat.status in ('queued', 'processing')
        )
      )
    order by bundle.available_at, bundle.created_at, bundle.id
    for update of bundle skip locked
    limit 1
  ), claimed as (
    update public.cad_bundles as bundle
    set status = 'running', attempt_count = bundle.attempt_count + 1,
        lease_owner = p_worker_id, lease_token = p_lease_token,
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
        heartbeat_at = clock_timestamp(), generation = p_generation,
        started_at = coalesce(bundle.started_at, clock_timestamp()),
        completed_at = null, error_code = null, error_message = null,
        revision = bundle.revision + 1
    from candidate where bundle.id = candidate.id
    returning bundle.*
  )
  select claimed.org_id, claimed.project_id, claimed.id,
         claimed.file_version_id, claimed.work_kind, claimed.input_manifest,
         claimed.operation_id, claimed.attempt_count,
         claimed.lease_token, claimed.generation
  from claimed;
end;
$function$;

-- [infrastructure]
revoke all on function private.claim_cad_bundle_job(text, uuid, uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function private.claim_cad_bundle_job(text, uuid, uuid, integer, integer)
  to assembly_worker;

-- ---------------------------------------------------------------------------
-- 4. Project deletion covers the cad prefix (DECISIONS D22): the existing
-- per-file-version prefix ledger also accepts {org}/{fv}/cad. Its unique key
-- (bucket_id, storage_prefix) already allows a second row per file version,
-- and the list/acknowledge functions and restapi's prefix deleter are
-- unchanged (the rows stay clean-up kind model-structure-prefix).
-- ---------------------------------------------------------------------------

-- [integrity/concurrency]
alter table public.project_model_structure_deletions
  drop constraint if exists project_model_structure_deletions_storage_prefix_check;
alter table public.project_model_structure_deletions
  add constraint project_model_structure_deletions_storage_prefix_check check (
    storage_prefix in (
      org_id::text || '/assemblies/' || file_version_id::text,
      org_id::text || '/' || file_version_id::text || '/cad'
    )
  );

-- [shape]
comment on column public.project_model_structure_deletions.storage_prefix is
  'Storage-only object prefix of one deleted file version in processing-artifacts: {org}/assemblies/{fv} for model structure or {org}/{fv}/cad for its CAD bundle (DECISIONS D22). The table keeps its model-structure name.';

-- [infrastructure] private.delete_projects, verbatim from
-- 20260917211158_project_deletion_selection_limit.sql plus one insert: the cad
-- prefix of each deleted file version that has a CAD bundle row.
CREATE OR REPLACE FUNCTION private.delete_projects(p_operation_id uuid, p_idempotency_key text, p_request_hash text, p_project_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_model_structure_count integer;
  v_pending_count integer;
  v_result jsonb;
begin
  if p_operation_id is null
    or p_idempotency_key is null
    or char_length(p_idempotency_key) not between 1 and 128
    or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_project_ids is null
    or cardinality(p_project_ids) not between 1 and 10000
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

  -- Model structure generation objects are storage-only beneath this stable prefix,
  -- so persist their identity before the file-version cascade removes it.
  insert into public.project_model_structure_deletions (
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
      from public.model_structure_extractions as extraction
      where extraction.file_version_id = version.id
    )
  on conflict (bucket_id, storage_prefix) do nothing;

  -- CAD bundle objects are storage-only beneath {org}/{fv}/cad; persist that
  -- prefix too before the file-version cascade removes the bundle row.
  insert into public.project_model_structure_deletions (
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
    v_org_id::text || '/' || version.id::text || '/cad'
  from public.file_versions as version
  join public.files as file on file.id = version.file_id
  where file.project_id = any(v_project_ids)
    and exists (
      select 1
      from public.cad_bundles as bundle
      where bundle.file_version_id = version.id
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
  into v_model_structure_count
  from public.project_model_structure_deletions as deletion
  where deletion.actor_user_id = v_actor_id
    and deletion.operation_id = p_operation_id
    and deletion.completed_at is null;

  v_pending_count := coalesce(v_drawing_count, 0)
    + coalesce(v_processing_count, 0)
    + coalesce(v_attachment_count, 0)
    + coalesce(v_model_structure_count, 0);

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
      'model_structure', coalesce(v_model_structure_count, 0)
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
$function$
;

-- [infrastructure] private.sweep_stale_project_imports, verbatim from
-- 20260918140001_project_import.sql plus the same cad-prefix insert.
create or replace function private.sweep_stale_project_imports(
  p_stale_minutes integer,
  p_batch_size integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row record;
  v_actor_id uuid;
  v_operation_id uuid;
  v_deleted integer := 0;
begin
  if p_stale_minutes is null
    or p_stale_minutes < 0
    or p_batch_size is null
    or p_batch_size not between 1 and 100
  then
    raise invalid_parameter_value using message = 'Import sweep parameters are invalid';
  end if;

  for v_row in
    select project.id, project.org_id, project.created_by
    from public.projects as project
    where project.status = 'creating'
      and greatest(
        project.updated_at,
        coalesce((
          select max(job.updated_at)
          from public.processing_jobs as job
          where job.org_id = project.org_id
            and job.project_id = project.id
        ), project.updated_at)
      ) < clock_timestamp() - make_interval(mins => p_stale_minutes)
      and (
        select job.status
        from public.processing_jobs as job
        where job.org_id = project.org_id
          and job.project_id = project.id
        order by job.created_at desc, job.id desc
        limit 1
      ) is distinct from 'queued'
    order by project.updated_at, project.id
    limit p_batch_size
    for update of project skip locked
  loop
    select member.user_id
    into v_actor_id
    from public.org_members as member
    where member.org_id = v_row.org_id
      and (member.user_id = v_row.created_by or member.role_key = 'org.owner')
    order by (member.user_id = v_row.created_by) desc, member.user_id
    limit 1;
    if v_actor_id is null then
      raise warning 'Stale project import % has no member to delete it as', v_row.id;
      continue;
    end if;

    v_operation_id := gen_random_uuid();
    begin
      perform set_config('request.jwt.claim.sub', v_actor_id::text, true);
      perform set_config('request.jwt.claim.role', 'authenticated', true);
      perform set_config(
        'request.jwt.claims',
        json_build_object('sub', v_actor_id, 'role', 'authenticated')::text,
        true
      );
      perform set_config('app.current_user_id', v_actor_id::text, true);
      perform set_config('app.current_org_id', v_row.org_id::text, true);
      perform set_config('app.current_access_kind', 'member', true);
      perform set_config('app.current_grant_id', '', true);

      perform set_config(
        'request.project_delete_audit_detach',
        v_operation_id::text,
        true
      );
      update public.review_sessions as session
      set project_id = null
      where session.project_id = v_row.id
        and exists (
          select 1
          from public.review_decisions as decision
          where decision.review_session_id = session.id
        );

      insert into public.project_model_structure_deletions (
        org_id,
        actor_user_id,
        operation_id,
        project_id,
        file_version_id,
        storage_prefix
      )
      select
        v_row.org_id,
        v_actor_id,
        v_operation_id,
        file.project_id,
        version.id,
        v_row.org_id::text || '/assemblies/' || version.id::text
      from public.file_versions as version
      join public.files as file on file.id = version.file_id
      where file.project_id = v_row.id
        and exists (
          select 1
          from public.model_structure_extractions as extraction
          where extraction.file_version_id = version.id
        )
      on conflict (bucket_id, storage_prefix) do nothing;

      insert into public.project_model_structure_deletions (
        org_id,
        actor_user_id,
        operation_id,
        project_id,
        file_version_id,
        storage_prefix
      )
      select
        v_row.org_id,
        v_actor_id,
        v_operation_id,
        file.project_id,
        version.id,
        v_row.org_id::text || '/' || version.id::text || '/cad'
      from public.file_versions as version
      join public.files as file on file.id = version.file_id
      where file.project_id = v_row.id
        and exists (
          select 1
          from public.cad_bundles as bundle
          where bundle.file_version_id = version.id
        )
      on conflict (bucket_id, storage_prefix) do nothing;

      perform set_config('request.operation_id', v_operation_id::text, true);
      perform private.delete_projects_atomic(array[v_row.id], v_operation_id);
      v_deleted := v_deleted + 1;
    exception when others then
      raise warning 'Stale project import % was not swept: %', v_row.id, sqlerrm;
    end;
  end loop;

  -- The borrowed identity ends with the sweep.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('app.current_user_id', '', true);
  perform set_config('app.current_org_id', '', true);
  perform set_config('app.current_access_kind', '', true);
  perform set_config('request.project_delete_audit_detach', '', true);
  perform set_config('request.operation_id', '', true);
  return v_deleted;
end;
$function$;
