-- "Assembly" is about to mean exactly one thing: a versioned container of
-- Parts (change 02 of the hierarchy series). The component tree extracted from
-- inside a single 3D model file is a different concept entirely, and it owned
-- the word first. Rename that domain to **model structure** so the hierarchy
-- lands on unambiguous vocabulary.
--
-- Deliberately NOT renamed:
--   * the `assembly_worker` database role and the ASSEMBLY_* environment
--     variables that carry its DSN — deployment identity provisioned outside
--     migrations, per environment; renaming it is an ops change, not a
--     vocabulary one.
--   * the `/assemblies/` storage prefix — physical object layout; renaming it
--     orphans every object already written under it.
--   * the `assembly` / `assembly-fit` DFM tags — those mean the manufacturing
--     process, which is a correct and unrelated use of the word.

-- ---------------------------------------------------------------------------
-- Functions first, so triggers keep pointing at the same objects.
-- ---------------------------------------------------------------------------

alter function private.claim_assembly_job(text, uuid, uuid, integer)
  rename to claim_model_structure_job;

alter function private.prepare_assembly_job_scope()
  rename to prepare_model_structure_job_scope;

alter function public.assembly_extractions_advance_revision()
  rename to model_structure_extractions_advance_revision;

alter function public.assembly_extractions_emit_domain_event()
  rename to model_structure_extractions_emit_domain_event;

-- ---------------------------------------------------------------------------
-- Tables, and the column that carried the word.
-- ---------------------------------------------------------------------------

alter table public.assembly_extractions
  rename to model_structure_extractions;

alter table public.project_assembly_deletions
  rename to project_model_structure_deletions;

alter table public.model_structure_extractions
  rename column has_assembly_structure to has_model_structure;

-- ---------------------------------------------------------------------------
-- Constraints (index-backed ones carry their index name along).
-- ---------------------------------------------------------------------------

alter table public.model_structure_extractions
  rename constraint assembly_extractions_pkey to model_structure_extractions_pkey;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_attempt_count_check
  to model_structure_extractions_attempt_count_check;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_file_version_id_fkey
  to model_structure_extractions_file_version_id_fkey;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_file_version_id_key
  to model_structure_extractions_file_version_id_key;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_input_manifest_check
  to model_structure_extractions_input_manifest_check;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_lease_shape
  to model_structure_extractions_lease_shape;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_manifest_checksum_check
  to model_structure_extractions_manifest_checksum_check;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_org_id_fkey
  to model_structure_extractions_org_id_fkey;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_org_id_id_key
  to model_structure_extractions_org_id_id_key;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_org_project_fkey
  to model_structure_extractions_org_project_fkey;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_receipt_object
  to model_structure_extractions_receipt_object;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_revision_check
  to model_structure_extractions_revision_check;
alter table public.model_structure_extractions
  rename constraint assembly_extractions_status_check
  to model_structure_extractions_status_check;

alter table public.project_model_structure_deletions
  rename constraint project_assembly_deletions_pkey
  to project_model_structure_deletions_pkey;
alter table public.project_model_structure_deletions
  rename constraint project_assembly_deletions_bucket_id_check
  to project_model_structure_deletions_bucket_id_check;
alter table public.project_model_structure_deletions
  rename constraint project_assembly_deletions_bucket_id_storage_prefix_key
  to project_model_structure_deletions_bucket_id_storage_prefix_key;
alter table public.project_model_structure_deletions
  rename constraint project_assembly_deletions_org_id_fkey
  to project_model_structure_deletions_org_id_fkey;
alter table public.project_model_structure_deletions
  rename constraint project_assembly_deletions_org_id_id_key
  to project_model_structure_deletions_org_id_id_key;
alter table public.project_model_structure_deletions
  rename constraint project_assembly_deletions_storage_prefix_check
  to project_model_structure_deletions_storage_prefix_check;

-- ---------------------------------------------------------------------------
-- Standalone indexes.
-- ---------------------------------------------------------------------------

alter index public.assembly_extractions_claim_ready_idx
  rename to model_structure_extractions_claim_ready_idx;
alter index public.assembly_extractions_claimable_idx
  rename to model_structure_extractions_claimable_idx;
alter index public.assembly_extractions_lease_expiry_idx
  rename to model_structure_extractions_lease_expiry_idx;
alter index public.assembly_extractions_org_project_idx
  rename to model_structure_extractions_org_project_idx;
alter index public.assembly_extractions_request_identity_idx
  rename to model_structure_extractions_request_identity_idx;
alter index public.idx_assembly_extractions_status
  rename to idx_model_structure_extractions_status;
alter index public.project_assembly_deletions_pending_idx
  rename to project_model_structure_deletions_pending_idx;

-- ---------------------------------------------------------------------------
-- Policies and triggers.
-- ---------------------------------------------------------------------------

alter policy assembly_extractions_worker_select on public.model_structure_extractions
  rename to model_structure_extractions_worker_select;
alter policy assembly_extractions_worker_update on public.model_structure_extractions
  rename to model_structure_extractions_worker_update;

alter trigger assembly_extractions_advance_revision on public.model_structure_extractions
  rename to model_structure_extractions_advance_revision;
alter trigger assembly_extractions_emit_domain_event on public.model_structure_extractions
  rename to model_structure_extractions_emit_domain_event;
alter trigger assembly_extractions_prepare_scope on public.model_structure_extractions
  rename to model_structure_extractions_prepare_scope;
alter trigger set_assembly_extractions_updated_at on public.model_structure_extractions
  rename to set_model_structure_extractions_updated_at;

-- ---------------------------------------------------------------------------
-- The domain event this table emits.
-- ---------------------------------------------------------------------------

update public.domain_event_catalog
set event_type = 'model_structure.extraction.changed.v1',
    payload_keys = array[
      'model_structure_extraction_id',
      'file_version_id',
      'status',
      'revision',
      'reason_code'
    ]
where event_type = 'assembly.extraction.changed.v1';

-- ---------------------------------------------------------------------------
-- Function bodies that named the renamed objects. Identifier-only rewrites of
-- the definitions as they stood.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.claim_model_structure_job(p_worker_id text, p_lease_token uuid, p_generation uuid, p_lease_seconds integer)
 RETURNS TABLE(org_id uuid, project_id uuid, job_id uuid, file_version_id uuid, input_manifest jsonb, operation_id uuid, attempt integer, lease_token uuid, generation uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if session_user <> 'assembly_worker' then
    raise insufficient_privilege using message = 'Assembly worker required';
  end if;
  if nullif(p_worker_id, '') is null or p_lease_token is null or p_generation is null
    or p_lease_seconds not between 5 and 3600 then
    raise invalid_parameter_value using message = 'Invalid model structure claim';
  end if;
  return query
  with candidate as (
    select extraction.id
    from public.model_structure_extractions as extraction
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
    update public.model_structure_extractions as extraction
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
$function$;

CREATE OR REPLACE FUNCTION private.prepare_model_structure_job_scope()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      raise check_violation using message = 'Model structure job scope is immutable';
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
    raise foreign_key_violation using message = 'Model structure source is missing';
  end if;
  if new.org_id is distinct from v_org_id
    or (new.project_id is not null and new.project_id is distinct from v_project_id)
    or new.source_storage_path is distinct from v_storage_path then
    raise foreign_key_violation using message = 'Model structure source scope is invalid';
  end if;
  v_manifest := jsonb_build_object(
    'manifest_version', 'model_structure.input.v1',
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
$function$;

CREATE OR REPLACE FUNCTION public.model_structure_extractions_emit_domain_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    p_dedupe_key => 'model-structure:' || new.id::text || ':revision:' || new.revision::text,
    p_event_type => 'model_structure.extraction.changed.v1',
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => new.org_id,
    p_subject_user_id => null,
    p_aggregate_type => 'model_structure_extraction',
    p_aggregate_id => new.id,
    p_actor_user_id => new.requested_by_user_id,
    p_operation_id => coalesce(new.operation_id, gen_random_uuid()),
    p_occurred_at => coalesce(new.completed_at, new.started_at, new.updated_at),
    p_payload => jsonb_build_object(
      'model_structure_extraction_id', new.id,
      'file_version_id', new.file_version_id,
      'status', new.status,
      'revision', new.revision,
      'reason_code', new.error_code
    )
  );
  return new;
end
$function$;

CREATE OR REPLACE FUNCTION private.ack_project_deletion_cleanup(p_cleanup_kind text, p_deletion_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  elsif p_cleanup_kind = 'model-structure-prefix' then
    update public.project_model_structure_deletions
    set completed_at = coalesce(completed_at, clock_timestamp())
    where id = p_deletion_id and actor_user_id = v_actor_id;
  else
    raise invalid_parameter_value using message = 'Deletion cleanup kind is invalid';
  end if;
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

CREATE OR REPLACE FUNCTION private.list_project_deletion_cleanup(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      'model-structure-prefix'::text,
      deletion.bucket_id,
      deletion.storage_prefix,
      true,
      deletion.created_at
    from public.project_model_structure_deletions as deletion, actor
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
$function$;

CREATE OR REPLACE FUNCTION private.prepare_organization_erasure(p_organization_id uuid, p_operation_id uuid, p_fence_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  update public.model_structure_extractions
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
$function$;

CREATE OR REPLACE FUNCTION private.organization_erasure_storage_objects(p_organization_id uuid)
 RETURNS TABLE(bucket_id text, object_path text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
       select 1 from public.model_structure_extractions as extraction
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
       select 1 from public.project_model_structure_deletions as deletion
       where deletion.org_id = p_organization_id
         and object.bucket_id = deletion.bucket_id
         and (
           object.name = deletion.storage_prefix
           or object.name like deletion.storage_prefix || '/%'
         )
     )
  order by object.bucket_id, object.name;
end;
$function$;

CREATE OR REPLACE FUNCTION private.refresh_project_deletion_operation(p_operation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    + (select count(*) from public.project_model_structure_deletions as deletion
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
$function$;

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
$function$;


-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

comment on table public.model_structure_extractions is
  'Per-file-version STEP model-structure extraction: status, structured-vs-flattened verdict, counts, and the storage path of the versioned model-structure manifest. This is the component tree inside one 3D model file, not a versioned Assembly of Parts.';

comment on column public.model_structure_extractions.has_model_structure is
  'True when the source model carried a component tree rather than a single flattened solid.';
