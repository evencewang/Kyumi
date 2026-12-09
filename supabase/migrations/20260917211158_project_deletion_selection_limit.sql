-- Preserve the existing atomic coordinator and cleanup receipts; only widen
-- its complete-selection bound. Existing rows remain valid. No data rewrite.
alter table public.project_delete_operation_receipts drop constraint project_delete_operation_receipts_ids_bounded;
alter table public.project_delete_operation_receipts add constraint project_delete_operation_receipts_ids_bounded check(cardinality(project_ids) between 1 and 10000);
alter table public.deletion_operations drop constraint deletion_operations_check;
alter table public.deletion_operations add constraint deletion_operations_check check(
 (target_kind='file' and file_id is not null and cardinality(project_ids)=1) or
 (target_kind='projects' and file_id is null and cardinality(project_ids) between 1 and 10000));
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

CREATE OR REPLACE FUNCTION private.delete_projects_atomic(p_project_ids uuid[], p_operation_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if cardinality(p_project_ids) > 10000 then
    raise exception 'At most 10000 projects can be deleted at once';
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

      -- A prepared copy is not represented by FileVersion until atomic
      -- finalization. Preserve its destination before cascading its only
      -- durable receipt; finalized destinations harmlessly deduplicate with
      -- the live-FileVersion queue above.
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
        object_copy.destination_bucket,
        object_copy.destination_path,
        v_actor_id
      from public.make_independent_object_copies as object_copy
      where object_copy.org_id = v_org_id
        and object_copy.project_id = v_project_id
        and object_copy.state <> 'cleaned'
        and object_copy.destination_bucket = 'drawings'
        and length(btrim(object_copy.destination_path)) > 0
        and split_part(object_copy.destination_path, '/', 1) = v_org_id::text
        and split_part(object_copy.destination_path, '/', 2) = v_project_id::text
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

      -- Clear durable Make Independent ownership before the generic operation
      -- header. The detailed-operation delete cascades object-copy receipts and
      -- both immutable provenance tables; reservations are deleted explicitly
      -- first because the same namespace also belongs to ordinary uploads.
      delete from public.project_file_name_reservations
      where project_id = v_project_id;

      delete from public.make_independent_operations
      where project_id = v_project_id;

      delete from public.product_structure_operations
      where project_id = v_project_id;

      delete from public.assembly_revision_usages
      where project_id = v_project_id;

      delete from public.assembly_usages
      where project_id = v_project_id;

      delete from public.project_product_roots
      where project_id = v_project_id;

      delete from public.product_structure_backfill_receipts
      where project_id = v_project_id;

      delete from public.revision_children as pin
      using public.parts as part
      where part.id = pin.parent_part_id
        and part.project_id = v_project_id;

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
$function$

;
