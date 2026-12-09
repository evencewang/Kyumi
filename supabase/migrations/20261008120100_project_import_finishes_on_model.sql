-- A project import finishes on its model alone (batch 03, 03h: project create
-- takes a drawing and related files beside the STEP).
--
-- The create now queues the drawing's processing in the same transaction as
-- the import, as every drawing upload is processed. The STEP is converted as a
-- CAD bundle with no flat processing job, so under the old rule a drawing's
-- flat job finishing first would turn a project still importing `active`
-- while its model converts, and a failed import could no longer be replaced
-- or dropped (R245). Two changes, nothing else:
--
--   * only the model's version finishes the import (the CAD bundle worker
--     calls with it); a drawing's job finishing returns false;
--   * only the model's newest flat job, if it has one, can hold it back; a
--     drawing still processing does not keep the project importing.
--
-- The body is otherwise verbatim from 20260918140001_project_import.sql.
-- Its grants are kept by `create or replace`. Re-runnable.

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
    and held.role = 'model'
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
      and held.role = 'model'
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
