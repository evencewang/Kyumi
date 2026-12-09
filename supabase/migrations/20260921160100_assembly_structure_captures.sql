-- Full reachable placement history, without child revision pins.
create table public.assembly_structure_captures (
 release_node_id uuid primary key,
 org_id uuid not null,
 project_id uuid not null,
 root_part_id uuid not null,
 captured_at timestamptz not null default now(),
 capture_reason text not null check (capture_reason in ('release','initial_freeze')),
 -- Internal seal: edges can only be inserted in the capture transaction.
 capture_transaction xid8 not null default pg_current_xact_id(),
 root_kind text generated always as ('assembly'::text) stored,
 release_kind text generated always as ('release'::text) stored,
 unique (org_id,project_id,release_node_id),
 foreign key (org_id,project_id) references public.projects(org_id,id) on delete restrict,
 foreign key (org_id,root_part_id,project_id,root_kind)
   references public.parts(org_id,id,project_id,kind) on delete restrict,
 foreign key (release_node_id,root_part_id,release_kind)
   references public.nodes(id,part_id,kind) on delete restrict
);
create index assembly_structure_captures_root_idx on public.assembly_structure_captures(org_id,root_part_id,project_id);
create table public.assembly_structure_capture_usages (
 release_node_id uuid not null,
 usage_id uuid not null,
 org_id uuid not null,
 project_id uuid not null,
 parent_assembly_part_id uuid not null,
 child_part_id uuid not null,
 quantity integer not null check (quantity between 1 and 2147483647),
 usage_row_version integer not null check (usage_row_version > 0),
 occurrence_name text,
 reference_designator text,
 local_transform double precision[] not null check (private.product_structure_transform_is_valid(local_transform)),
 sort_order integer not null check (sort_order >= 0),
 parent_kind text generated always as ('assembly'::text) stored,
 primary key (release_node_id,usage_id),
 check (parent_assembly_part_id <> child_part_id),
 foreign key (org_id,project_id,release_node_id)
   references public.assembly_structure_captures(org_id,project_id,release_node_id) on delete cascade,
 foreign key (org_id,usage_id,project_id)
   references public.assembly_usages(org_id,id,project_id) on delete restrict,
 foreign key (org_id,parent_assembly_part_id,project_id,parent_kind)
   references public.parts(org_id,id,project_id,kind) on delete restrict,
 foreign key (org_id,child_part_id,project_id)
   references public.parts(org_id,id,project_id) on delete restrict
);
create index assembly_structure_capture_usages_scope_idx on public.assembly_structure_capture_usages(org_id,project_id,release_node_id);
create index assembly_structure_capture_usages_usage_idx on public.assembly_structure_capture_usages(org_id,usage_id,project_id);
create index assembly_structure_capture_usages_parent_idx on public.assembly_structure_capture_usages(org_id,parent_assembly_part_id,project_id);
create index assembly_structure_capture_usages_child_idx on public.assembly_structure_capture_usages(org_id,child_part_id,project_id);

create function private.enforce_structure_capture_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
 if not exists (select 1 from public.assembly_structure_captures c
   where c.org_id=new.org_id and c.project_id=new.project_id
     and c.release_node_id=new.release_node_id
     and c.capture_transaction=pg_current_xact_id()) then
   raise check_violation using message='A captured graph cannot be extended after commit',
     constraint='assembly_structure_capture_insert_transaction';
 end if;
 return new;
end;
$$;
revoke all on function private.enforce_structure_capture_insert() from public,anon,authenticated;
create trigger structure_capture_insert_transaction before insert on public.assembly_structure_capture_usages
for each row execute function private.enforce_structure_capture_insert();

alter table public.assembly_structure_captures enable row level security;
alter table public.assembly_structure_captures force row level security;
revoke all on public.assembly_structure_captures from public,anon,authenticated;
grant select on public.assembly_structure_captures to app_runtime;
grant select,insert on public.assembly_structure_captures to app_request_executor;
create policy backend_tenant_access_v1 on public.assembly_structure_captures to app_request_executor,app_runtime
 using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.assembly_structure_captures as restrictive to app_request_executor,app_runtime
 using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.assembly_structure_captures as restrictive to app_request_executor,authenticated,app_runtime
 using ((select private.organization_is_operational(assembly_structure_captures.org_id)))
 with check ((select private.organization_is_operational(assembly_structure_captures.org_id)));
create trigger "00_tenant_org_guard" before insert or update on public.assembly_structure_captures
 for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard" before insert or update on public.assembly_structure_captures
 for each row execute function private.enforce_current_tenant_write();

alter table public.assembly_structure_capture_usages enable row level security;
alter table public.assembly_structure_capture_usages force row level security;
revoke all on public.assembly_structure_capture_usages from public,anon,authenticated;
grant select on public.assembly_structure_capture_usages to app_runtime;
grant select,insert on public.assembly_structure_capture_usages to app_request_executor;
create policy backend_tenant_access_v1 on public.assembly_structure_capture_usages to app_request_executor,app_runtime
 using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.assembly_structure_capture_usages as restrictive to app_request_executor,app_runtime
 using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.assembly_structure_capture_usages as restrictive to app_request_executor,authenticated,app_runtime
 using ((select private.organization_is_operational(assembly_structure_capture_usages.org_id)))
 with check ((select private.organization_is_operational(assembly_structure_capture_usages.org_id)));
create trigger "00_tenant_org_guard" before insert or update on public.assembly_structure_capture_usages
 for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard" before insert or update on public.assembly_structure_capture_usages
 for each row execute function private.enforce_current_tenant_write();

-- Preserve the existing authorized project erasure routine.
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

      -- Authorization/receipt checks precede this whole-project cleanup.
      delete from public.assembly_structure_captures
      where org_id = v_org_id and project_id = v_project_id;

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


-- Preserve the fenced organization finalizer and remaining-row audit.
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

  -- Preserve eraser identity, fence, clearance and storage gates above.
  delete from public.assembly_structure_captures where org_id = p_organization_id;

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
