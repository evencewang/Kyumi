-- Project import, file B of two (12-structure B1; R245, R286, R292).
--
-- A project created from an upload is `creating` until its file is processed.
-- The processing worker finishes the import and sweeps the ones nobody
-- finished. Its role holds no right on projects, so both steps are
-- security-definer functions granted to processing_worker alone (orchestrator
-- ruling, 12-structure G1). The creating state itself is added by
-- 20260918140000_project_import_types.sql.

-- ---------------------------------------------------------------------------
-- 1. Finish. Called in the worker's completion transaction once a job is
-- ready: a project still creating whose master's Revision 1 holds that file
-- version becomes a normal project when every file version on that revision
-- that has a processing job has its newest job ready (a drawing gets no job
-- and holds nothing back), and every list refetches on project.updated.v1.
-- ---------------------------------------------------------------------------

create or replace function private.finish_project_import(p_file_version_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_project_id uuid;
  v_org_id uuid;
  v_checkin_id uuid;
begin
  if p_file_version_id is null then
    return false;
  end if;

  select project.id, project.org_id, release.promoted_checkin_id
  into v_project_id, v_org_id, v_checkin_id
  from public.checkin_files as held
  join public.nodes as release
    on release.org_id = held.org_id
   and release.promoted_checkin_id = held.checkin_id
  join public.parts as master
    on master.org_id = release.org_id
   and master.current_release_id = release.id
  join public.project_product_roots as root
    on root.org_id = master.org_id
   and root.root_part_id = master.id
  join public.projects as project
    on project.org_id = root.org_id
   and project.id = root.project_id
  where held.file_version_id = p_file_version_id
    and project.status = 'creating'
  for update of project;

  if v_project_id is null then
    return false;
  end if;

  if exists (
    select 1
    from public.checkin_files as held
    join lateral (
      select job.status
      from public.processing_jobs as job
      where job.org_id = held.org_id
        and job.project_id = v_project_id
        and job.file_version_id = held.file_version_id
      order by job.created_at desc, job.id desc
      limit 1
    ) as newest on true
    where held.org_id = v_org_id
      and held.checkin_id = v_checkin_id
      and newest.status <> 'ready'
  ) then
    return false;
  end if;

  update public.projects
  set status = 'active'
  where org_id = v_org_id and id = v_project_id;

  perform public.append_domain_event(
    p_dedupe_key => 'project:import-finished:' || v_project_id::text,
    p_event_type => 'project.updated.v1',
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_subject_user_id => null,
    p_aggregate_type => 'project',
    p_aggregate_id => v_project_id,
    p_actor_user_id => null,
    p_operation_id => md5('project-import-finished:' || v_project_id::text)::uuid,
    p_occurred_at => clock_timestamp(),
    p_payload => jsonb_build_object(
      'project_id', v_project_id,
      'changed_fields', jsonb_build_array('status')
    ),
    p_tenant_org_id => v_org_id
  );
  return true;
end;
$function$;

revoke all on function private.finish_project_import(uuid) from public, anon, authenticated;
grant execute on function private.finish_project_import(uuid) to processing_worker;

-- ---------------------------------------------------------------------------
-- 2. Sweep. Called beside fail_exhausted_processing_jobs in the worker's
-- maintenance step: a project still creating whose import has not progressed
-- for p_stale_minutes (the later of the project's own update and its newest
-- job update) is deleted, so an import nobody finished leaves nothing (R245,
-- R292). A project whose newest job is still queued is skipped: no worker has
-- claimed that job yet, so the import is waiting, not stale. The deletion runs
-- through the one project-deletion routine, private.delete_projects_atomic, as
-- the person who started the import, or the org owner once that person has
-- left, with the two steps the backend's private.delete_projects takes before
-- it; the storage cleanup is queued under that person. A project that cannot
-- be deleted is reported and skipped.
-- ---------------------------------------------------------------------------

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
