-- Persisted shape: a private pre-project content owner, not a hidden project.
create type public.quick_review_state as enum ('unassigned', 'assigned', 'expired', 'deleted');
create table public.quick_review_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid not null references public.profiles(id),
  state public.quick_review_state not null default 'unassigned',
  last_activity_at timestamptz not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id)
);

-- Tenant containment only. Uploader access and expiry are FastAPI decisions.
alter table public.quick_review_items enable row level security;
alter table public.quick_review_items force row level security;
revoke all on public.quick_review_items from public, anon, authenticated;
grant select on public.quick_review_items to app_runtime;
grant select, insert, update, delete on public.quick_review_items to app_request_executor;
create policy backend_tenant_access_v1 on public.quick_review_items
  to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.quick_review_items
  as restrictive to app_runtime, app_request_executor
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

-- Owner identity and tenant-composite relational integrity.
alter table public.files
  alter column project_id drop not null,
  add column quick_review_item_id uuid,
  add constraint files_exactly_one_content_owner check ((project_id is not null) <> (quick_review_item_id is not null)),
  add constraint files_quick_review_item_fkey foreign key (org_id, quick_review_item_id)
    references public.quick_review_items(org_id, id) on delete cascade;
create unique index files_one_live_quick_review_file on public.files(quick_review_item_id)
  where quick_review_item_id is not null and deleted_at is null;

alter table public.file_upload_reservations
  add column quick_review_item_id uuid,
  add constraint file_upload_reservations_quick_review_fkey foreign key (org_id, quick_review_item_id)
    references public.quick_review_items(org_id, id) on delete cascade,
  drop constraint file_upload_reservations_owner_kind_check,
  drop constraint file_upload_reservations_check,
  add constraint file_upload_reservations_owner_kind_check check (
    owner_kind in ('project_draft_file', 'initial_project_file', 'uprev', 'part_revision_file', 'quick_review_file')),
  add constraint file_upload_reservations_check check (
    (owner_kind = 'project_draft_file' and quick_review_item_id is null
      and draft_id is not null and draft_file_id is not null and project_id is null
      and file_id is null and file_version_id is null)
    or
    (owner_kind in ('initial_project_file','part_revision_file','uprev') and quick_review_item_id is null
      and project_id is not null and file_id is not null and file_version_id is not null
      and draft_id is null and draft_file_id is null and replace_draft_file_id is null
      and ((owner_kind = 'uprev' and version_number > 1)
        or (owner_kind in ('initial_project_file','part_revision_file') and version_number = 1)))
    or
    (owner_kind = 'quick_review_file' and quick_review_item_id is not null
      and project_id is null and file_id is not null and file_version_id is not null
      and draft_id is null and draft_file_id is null and replace_draft_file_id is null
      and version_number = 1)
  );

-- Cleanup persistence supports system expiry and the existing artifact bucket.
alter table public.file_upload_cleanup_work
  alter column actor_user_id drop not null,
  add column quick_review_item_id uuid,
  add constraint file_cleanup_quick_review_fkey foreign key (org_id, quick_review_item_id)
    references public.quick_review_items(org_id, id),
  add constraint file_cleanup_owner_present check (actor_user_id is not null or quick_review_item_id is not null),
  drop constraint file_upload_cleanup_work_bucket_id_check,
  add constraint file_upload_cleanup_work_bucket_id_check
    check (bucket_id in ('project-drafts','drawings','processing-artifacts'));

-- Existing project-only snapshot/event infrastructure excludes private owners.
-- Their authorization/lifecycle remains in FastAPI; no private SQL workflow.
drop trigger capture_snapshot on public.files;
create trigger capture_snapshot after update of current_version_id on public.files
  for each row when (new.project_id is not null and new.current_version_id is distinct from old.current_version_id
    and new.current_version_id is not null) execute function public.capture_version_snapshot();
drop trigger files_emit_domain_event on public.files;
create trigger files_emit_domain_event after insert or update on public.files
  for each row when (new.project_id is not null) execute function public.file_upload_rows_emit_domain_event();

-- Provider infrastructure contraction: private file versions do not emit project audits.
CREATE OR REPLACE FUNCTION "public"."audit_file_version_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_file files;
  v_event_type text;
begin
  select * into v_file from files where id = new.file_id;
  if v_file.id is null or v_file.project_id is null then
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

-- Existing content-lineage integrity guards compare both real owner pointers.
CREATE OR REPLACE FUNCTION public.validate_thread_file_version_project() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
begin
  if new.file_version_id is not null then
    if not exists (
      select 1 from file_versions fv
      join files f on f.id = fv.file_id and f.org_id = fv.org_id
      where fv.id = new.file_version_id and fv.org_id = new.org_id
        and f.project_id is not distinct from new.project_id
        and f.quick_review_item_id is not distinct from new.quick_review_item_id
    ) then
      raise exception 'File version does not belong to this content owner';
    end if;
  end if;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.validate_annotation_file_version_project() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
declare
  v_thread record;
begin
  select t.project_id, t.quick_review_item_id into v_thread
    from threads t where t.id = new.thread_id and t.org_id = new.org_id;
  if not found then
    raise exception 'Thread not found';
  end if;
  if new.file_version_id is not null then
    if not exists (
      select 1 from file_versions fv
      join files f on f.id = fv.file_id and f.org_id = fv.org_id
      where fv.id = new.file_version_id and fv.org_id = new.org_id
        and f.project_id is not distinct from v_thread.project_id
        and f.quick_review_item_id is not distinct from v_thread.quick_review_item_id
    ) then
      raise exception 'File version does not belong to this content owner';
    end if;
  end if;
  return new;
end;
$$;

-- Provider event catalog metadata; private events carry no content payload.
insert into public.domain_event_catalog(event_type,event_version,scope_kind,required_permission,payload_keys,max_payload_bytes)
values ('quick-review.changed.v1',1,'self',null,'{quick_review_item_id}',2048);

-- Persisted shape and tenant-contained owner integrity.
ALTER TABLE public.threads
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN quick_review_item_id uuid,
  ADD CONSTRAINT threads_exactly_one_content_owner
    CHECK ((project_id IS NOT NULL)::integer + (quick_review_item_id IS NOT NULL)::integer = 1),
  ADD CONSTRAINT threads_quick_review_item_fkey
    FOREIGN KEY (org_id, quick_review_item_id)
    REFERENCES public.quick_review_items (org_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT threads_quick_review_scope
    CHECK (quick_review_item_id IS NULL OR
      (review_session_id IS NULL AND part_id IS NULL AND checkin_id IS NULL));

ALTER TABLE public.collaboration_command_receipts
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN quick_review_item_id uuid,
  ADD CONSTRAINT collaboration_receipts_exactly_one_content_owner
    CHECK ((project_id IS NOT NULL)::integer + (quick_review_item_id IS NOT NULL)::integer = 1),
  ADD CONSTRAINT collaboration_receipts_quick_review_item_fkey
    FOREIGN KEY (org_id, quick_review_item_id)
    REFERENCES public.quick_review_items (org_id, id) ON DELETE CASCADE;

-- Integrity contraction: assignment can move owner/snapshot pointers; immutable
-- thread identity still uses the existing guard and review-deletion exception.
DROP TRIGGER threads_identity_immutable ON public.threads;
CREATE TRIGGER threads_identity_immutable
BEFORE UPDATE OF id, file_version_id, review_session_id, created_by, thread_type, client_operation_id
ON public.threads FOR EACH ROW EXECUTE FUNCTION private.prevent_thread_identity_changes();

-- Contract existing project-only audit infrastructure, without introducing
-- private workflow into SQL. Private changes emit their self event in FastAPI.
CREATE OR REPLACE FUNCTION public.audit_thread_message_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
declare
  v_thread threads;
begin
  select * into v_thread from threads where id = new.thread_id;
  if v_thread.id is null or v_thread.project_id is null then
    return new;
  end if;
  perform append_project_audit_event(
    v_thread.project_id, 'thread_messages', new.id, 'thread_message_created',
    new.created_at, new.author_id, new.author_id,
    coalesce(v_thread.review_session_id, v_thread.id), null,
    jsonb_build_object(
      'thread_id', new.thread_id,
      'message_id', new.id,
      'review_session_id', v_thread.review_session_id,
      'file_version_id', v_thread.file_version_id,
      'summary', 'Thread message added',
      'message_type', new.message_type,
      'body_excerpt', left(new.body, 1000)
    ), null
  );
  return new;
end;
$$;
-- Integration fragment for root-owned Quick Review migration.
-- No new functions/triggers/roles: only existing scope guard contractions.
-- Shape + integrity: nullable project and exact-one immutable enqueue owner.
alter table public.processing_jobs
  alter column project_id drop not null,
  add column if not exists quick_review_item_id uuid;
alter table public.processing_jobs drop constraint if exists processing_jobs_owner_exactly_one;
alter table public.processing_jobs add constraint processing_jobs_owner_exactly_one
  check ((project_id is not null) <> (quick_review_item_id is not null));
alter table public.processing_jobs drop constraint if exists processing_jobs_org_quick_review_fkey;
alter table public.processing_jobs add constraint processing_jobs_org_quick_review_fkey
  foreign key (org_id, quick_review_item_id) references public.quick_review_items(org_id, id) on delete cascade;

alter table public.processing_job_requests
  alter column project_id drop not null,
  add column if not exists quick_review_item_id uuid;
alter table public.processing_job_requests drop constraint if exists processing_job_requests_owner_exactly_one;
alter table public.processing_job_requests add constraint processing_job_requests_owner_exactly_one
  check ((project_id is not null) <> (quick_review_item_id is not null));
alter table public.processing_job_requests drop constraint if exists processing_job_requests_org_quick_review_fkey;
alter table public.processing_job_requests add constraint processing_job_requests_org_quick_review_fkey
  foreign key (org_id, quick_review_item_id) references public.quick_review_items(org_id, id) on delete cascade;

alter table public.processing_artifacts
  alter column project_id drop not null,
  add column if not exists quick_review_item_id uuid;
alter table public.processing_artifacts drop constraint if exists processing_artifacts_owner_exactly_one;
alter table public.processing_artifacts add constraint processing_artifacts_owner_exactly_one
  check ((project_id is not null) <> (quick_review_item_id is not null));
alter table public.processing_artifacts drop constraint if exists processing_artifacts_org_quick_review_fkey;
alter table public.processing_artifacts add constraint processing_artifacts_org_quick_review_fkey
  foreign key (org_id, quick_review_item_id) references public.quick_review_items(org_id, id) on delete cascade;

alter table public.model_structure_extractions
  alter column project_id drop not null,
  add column if not exists quick_review_item_id uuid;
alter table public.model_structure_extractions drop constraint if exists model_structure_extractions_owner_exactly_one;
alter table public.model_structure_extractions add constraint model_structure_extractions_owner_exactly_one
  check ((project_id is not null) <> (quick_review_item_id is not null));
alter table public.model_structure_extractions drop constraint if exists model_structure_extractions_org_quick_review_fkey;
alter table public.model_structure_extractions add constraint model_structure_extractions_org_quick_review_fkey
  foreign key (org_id, quick_review_item_id) references public.quick_review_items(org_id, id) on delete cascade;

-- Immutable provenance: retain project INSERT compatibility and all UPDATE fences.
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
      or old.quick_review_item_id is distinct from new.quick_review_item_id
      or old.file_version_id is distinct from new.file_version_id
      or old.input_manifest is distinct from new.input_manifest
      or old.input_manifest_hash is distinct from new.input_manifest_hash then
      raise check_violation using message = 'Processing job scope is immutable';
    end if;
    return new;
  end if;

  -- Quick Review enqueue provenance is supplied and authorized by FastAPI.
  if new.quick_review_item_id is not null then return new; end if;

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

CREATE OR REPLACE FUNCTION "private"."prepare_processing_child_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_project_id uuid;
begin
  if tg_op = 'UPDATE' then
    if old.org_id is distinct from new.org_id
      or old.project_id is distinct from new.project_id
      or old.quick_review_item_id is distinct from new.quick_review_item_id
      or old.file_version_id is distinct from new.file_version_id then
      raise check_violation using message = 'Processing child scope is immutable';
    end if;
    return new;
  end if;
  -- Private child scope comes from the authorized enqueue/worker claim.
  if new.quick_review_item_id is not null then return new; end if;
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
      or old.quick_review_item_id is distinct from new.quick_review_item_id
      or old.file_version_id is distinct from new.file_version_id
      or old.input_manifest is distinct from new.input_manifest
      or old.input_manifest_hash is distinct from new.input_manifest_hash then
      raise check_violation using message = 'Model structure job scope is immutable';
    end if;
    return new;
  end if;
  -- Quick Review provider provenance is supplied and authorized by FastAPI.
  if new.quick_review_item_id is not null then return new; end if;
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

-- Tenant containment / provider infrastructure: remove only obsolete project
-- comparisons from existing artifact worker policies; preserve org, version and lease.
alter policy processing_artifacts_worker_insert on public.processing_artifacts with check (
  private.worker_row_context('processing_worker', org_id, produced_by_job_id::text)
  and file_version_id = nullif(current_setting('app.worker_file_version_id', true), '')::uuid
  and exists (
    select 1 from public.processing_jobs job
    where job.org_id = processing_artifacts.org_id and job.id = processing_artifacts.produced_by_job_id
      and private.worker_live_lease('processing_worker', job.org_id, job.id::text,
        job.claim_owner, job.claim_token, job.lease_expires_at)
  )
);
alter policy processing_artifacts_worker_read on public.processing_artifacts using (
  private.worker_row_context('processing_worker', org_id, current_setting('app.worker_job_id', true))
  and file_version_id = nullif(current_setting('app.worker_file_version_id', true), '')::uuid
  and exists (
    select 1 from public.processing_jobs job
    where job.org_id = processing_artifacts.org_id
      and job.id::text = current_setting('app.worker_job_id', true)
      and private.worker_live_lease('processing_worker', job.org_id, job.id::text,
        job.claim_owner, job.claim_token, job.lease_expires_at)
  )
);
alter policy processing_artifacts_worker_update on public.processing_artifacts using (
  org_id = nullif(current_setting('app.worker_org_id', true), '')::uuid
  and file_version_id = nullif(current_setting('app.worker_file_version_id', true), '')::uuid
) with check (
  private.worker_row_context('processing_worker', org_id, produced_by_job_id::text)
  and file_version_id = nullif(current_setting('app.worker_file_version_id', true), '')::uuid
);

-- Provider infrastructure contraction: unchanged current-project emission,
-- no private event or additional worker privilege.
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
    -- Private progress uses the authorized poll endpoint; emit no project event.
    return new;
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

-- Provider infrastructure: retain the existing worker's explicit INSERT surface
-- for the new immutable owner column. No new role or user permission decision.
GRANT INSERT (quick_review_item_id) ON public.processing_artifacts TO processing_worker;

-- A completed extraction remains visible to its exact worker org/job context
-- after clearing its lease. UPDATE still requires the live lease and existing CAS.
ALTER POLICY model_structure_extractions_worker_select
ON public.model_structure_extractions
USING (private.worker_row_context('assembly_worker', org_id, id::text));
