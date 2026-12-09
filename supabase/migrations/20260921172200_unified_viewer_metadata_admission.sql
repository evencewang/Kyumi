-- G2 correction proposal. Aggregate only; no provider or cleanup authority.
create index issue_upload_operations_stage on public.issue_upload_operations(org_id,stage_id);
create function private.issue_upload_metadata_counts(p_org uuid,p_project uuid)
returns table(project_stages bigint,actor_stages bigint,project_operations bigint,actor_operations bigint)
language plpgsql security definer set search_path='' as $$
declare actor uuid := private.require_backend_runtime_principal();
begin
 if not private.tenant_context_allows(p_org) or not private.organization_is_operational(p_org)
  or not exists(select 1 from public.org_members where org_id=p_org and user_id=actor)
  or not exists(select 1 from public.projects where org_id=p_org and id=p_project and status<>'archived') then
  raise insufficient_privilege using message='Upload metadata scope unavailable';
 end if;
 return query select
  (select count(*) from public.issue_upload_stages s where s.org_id=p_org and s.project_id=p_project),
  (select count(*) from public.issue_upload_stages s where s.org_id=p_org and s.project_id=p_project and s.actor_id=actor),
  (select count(*) from public.issue_upload_operations o join public.issue_upload_stages s on s.org_id=o.org_id and s.id=o.stage_id where s.org_id=p_org and s.project_id=p_project and o.command_kind<>'stage.cancel'),
  (select count(*) from public.issue_upload_operations o join public.issue_upload_stages s on s.org_id=o.org_id and s.id=o.stage_id where s.org_id=p_org and s.project_id=p_project and o.actor_id=actor and o.command_kind<>'stage.cancel');
end $$;
revoke all on function private.issue_upload_metadata_counts(uuid,uuid) from public,anon,authenticated;
grant execute on function private.issue_upload_metadata_counts(uuid,uuid) to app_request_executor;
