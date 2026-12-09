-- cad-bundle-claim-without-defer: the CAD bundle claim no longer waits for the flat
-- processing job of the same file version (cad-lab-port-v2 card 3.5; design D5 "Removed",
-- R3 C3, R3-1A, 28.8A).
--
-- Evence's hold-behind-flat clause (his 20260927200000 section 1, imported by 3.1) existed
-- because the flat STEP job and the bundle build competed for the same OCC children in one
-- task. Card 3.5 removes the flat STEP branch (a project STEP file version has no flat job
-- any more) and 3.4 runs the bundle worker as its own task, so the clause has nothing to wait
-- for. The function keeps its five-argument shape: p_max_defer_seconds is still validated
-- (0..86400) so the worker's call is unchanged, but it no longer affects which row is
-- claimed; the worker passes CAD_BUNDLE_MAX_DEFER_SECONDS, now 0 by default.
--
-- Everything else in the function is as 3.1 imported it. No table changes; the erasure
-- inventory needs no re-creation.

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
