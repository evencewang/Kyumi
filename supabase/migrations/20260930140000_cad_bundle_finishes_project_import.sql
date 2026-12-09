-- cad-lab-port-v2 card 3.5, fix round 1 (review F2; DECISIONS CC50).
--
-- Since 3.5 a project STEP converts as a lab CAD bundle and has no flat
-- processing job. A project created by "Upload the assembly" (12-structure B1;
-- R245, R286, R292) finishes its import when its master's model is processed,
-- which the flat worker did through private.finish_project_import; the bundle
-- worker (assembly_worker) makes that call now, after a completed build.
--
-- [authorization]  assembly_worker may execute private.finish_project_import.
--                  The function is unchanged: with no processing_jobs row for
--                  the held file its lateral join yields nothing, so the
--                  "every held file ready" check passes once the bundle is done.
-- [infrastructure] private.sweep_stale_project_imports, verbatim from
--                  20260930100000 (§4) but for two things: a pending or running
--                  cad_bundles row holds the project (as a queued flat job
--                  does), and a bundle's updated_at or heartbeat_at counts as
--                  progress (a large model queued behind others, or converting
--                  for minutes, is not a stale import).
-- No table changes: the erasure inventory needs no re-creation.

grant execute on function private.finish_project_import(uuid) to assembly_worker;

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
      -- Progress is the project's own stamp, its flat jobs' and its CAD bundles'
      -- (a bundle's heartbeat counts: a long conversion is progress).
      and greatest(
        project.updated_at,
        coalesce((
          select max(job.updated_at)
          from public.processing_jobs as job
          where job.org_id = project.org_id
            and job.project_id = project.id
        ), project.updated_at),
        coalesce((
          select max(greatest(bundle.updated_at, coalesce(bundle.heartbeat_at, bundle.updated_at)))
          from public.cad_bundles as bundle
          where bundle.org_id = project.org_id
            and bundle.project_id = project.id
        ), project.updated_at)
      ) < clock_timestamp() - make_interval(mins => p_stale_minutes)
      -- A queued flat job or a bundle still pending or running holds the project.
      and (
        select job.status
        from public.processing_jobs as job
        where job.org_id = project.org_id
          and job.project_id = project.id
        order by job.created_at desc, job.id desc
        limit 1
      ) is distinct from 'queued'
      and not exists (
        select 1
        from public.cad_bundles as bundle
        where bundle.org_id = project.org_id
          and bundle.project_id = project.id
          and bundle.status in ('pending', 'running')
      )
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

revoke all on function private.sweep_stale_project_imports(integer, integer)
  from public, anon, authenticated;
grant execute on function private.sweep_stale_project_imports(integer, integer)
  to processing_worker;
