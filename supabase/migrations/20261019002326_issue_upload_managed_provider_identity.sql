-- Explicitly admit managed Supabase uploads without claiming access to its
-- physical storage identity. Existing records retain all original values and
-- default to unknown/unverified: neither upload nor clearance is assumed safe.
-- Downstream deletion gates also consume existing clearance rows. Refuse an
-- automatic upgrade if old proofs exist; retaining them would silently bless
-- evidence whose provider identity is now explicitly unverified.
do $$ begin
 if exists(select 1 from private.issue_upload_clearances) then
  raise check_violation using message='Existing storage clearance proofs require explicit revalidation before this migration';
 end if;
end $$;

alter table private.issue_upload_provider_generations
 add column provider_kind text not null default 'unknown'
   check(provider_kind in ('unknown','supabase_managed','self_hosted')),
 add column identity_evidence text not null default 'unverified'
   check(identity_evidence in ('unverified','physical_verified')),
 add column provider_project_ref text,
 alter column volume_identity drop not null,
 alter column image_digest drop not null,
 add constraint issue_upload_provider_identity_contract check((
   (provider_kind='unknown' and identity_evidence='unverified' and provider_project_ref is null)
   or
   (provider_kind='supabase_managed' and identity_evidence='unverified'
     and provider_project_ref ~ '^[a-z0-9]{20}$'
     and provider_identity='supabase-managed:'||provider_project_ref
     and gateway_origin in ('https://'||provider_project_ref||'.supabase.co',
                            'https://'||provider_project_ref||'.storage.supabase.co')
     and volume_identity is null and image_digest is null)
   or
   (provider_kind='self_hosted' and identity_evidence='physical_verified'
     and provider_project_ref is null and nullif(btrim(provider_identity),'') is not null
     and nullif(btrim(volume_identity),'') is not null
     and image_digest ~ '^sha256:[0-9a-f]{64}$')
 ) is true);

comment on column private.issue_upload_provider_generations.identity_evidence is
 'Explicit operator attestation, never inferred from a URL or provider response. Managed storage remains unverified and cannot produce physical-clearance proof.';

create or replace function private.issue_upload_assert_generation(p_generation uuid,p_origin text,p_file uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid := private.require_backend_runtime_principal(); g private.issue_upload_provider_generations;
 f public.issue_upload_stage_files; allocated private.issue_upload_provider_generations;
begin
 select * into g from private.issue_upload_provider_generations where id=p_generation for share;
 if not found or g.state<>'active' or g.gateway_origin is distinct from p_origin
    or not ((g.provider_kind='supabase_managed' and g.identity_evidence='unverified')
            or (g.provider_kind='self_hosted' and g.identity_evidence='physical_verified')) then
  raise check_violation using message='Upload provider generation unavailable';
 end if;
 if p_file is not null then
  select * into f from public.issue_upload_stage_files where id=p_file and actor_id=actor
    and private.tenant_context_allows(org_id) and private.organization_is_operational(org_id);
  if not found then raise insufficient_privilege using message='Upload file unavailable'; end if;
  select * into strict allocated from private.issue_upload_provider_generations where id=f.allocation_generation_id;
  -- Managed/unknown physical identities never establish cross-generation equality.
  if allocated.id<>g.id and not (
    allocated.provider_kind='self_hosted' and g.provider_kind='self_hosted'
    and allocated.identity_evidence='physical_verified' and g.identity_evidence='physical_verified'
    and allocated.provider_identity=g.provider_identity
    and allocated.volume_identity=g.volume_identity
    and allocated.image_digest=g.image_digest and allocated.bucket=g.bucket) then
   raise check_violation using message='Upload provider generation unavailable';
  end if;
 end if;
end $$;
revoke all on function private.issue_upload_assert_generation(uuid,text,uuid) from public,anon,authenticated;
grant execute on function private.issue_upload_assert_generation(uuid,text,uuid) to app_request_executor;

create or replace function private.issue_upload_allocation_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare g private.issue_upload_provider_generations;
begin
 select * into g from private.issue_upload_provider_generations where id=new.allocation_generation_id for share;
 if not found or g.state<>'active' or g.gateway_origin is distinct from new.allocation_gateway_origin
    or not ((g.provider_kind='supabase_managed' and g.identity_evidence='unverified')
            or (g.provider_kind='self_hosted' and g.identity_evidence='physical_verified')) then
  raise check_violation using message='Upload provider generation unavailable';
 end if;
 return new;
end $$;
revoke all on function private.issue_upload_allocation_guard() from public,anon,authenticated;

create or replace function private.issue_upload_clearance_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare k private.issue_upload_cleanup_keys; actual uuid[]; manifest private.issue_upload_erasure_manifest;
begin
 if tg_op<>'INSERT' then
  if tg_op='DELETE' and exists(select 1 from private.organization_erasure_transaction_authorizations p
    where p.transaction_id=pg_current_xact_id() and p.organization_id=old.org_id) then return old; end if;
  raise check_violation using message='Storage clearance evidence is immutable';
 end if;
 if session_user<>'postgres' then raise insufficient_privilege using message='Storage operator session required'; end if;
 select * into strict k from private.issue_upload_cleanup_keys where id=new.key_id for update;
 if exists(select 1 from private.issue_upload_provider_generations g
   where (g.id=k.allocation_generation_id or g.id in(
     select a.generation_id from private.issue_upload_authority_attempts a where a.key_id=k.id))
   and (g.provider_kind<>'self_hosted' or g.identity_evidence<>'physical_verified'
     or nullif(btrim(g.provider_identity),'') is null
     or nullif(btrim(g.volume_identity),'') is null
     or g.image_digest is null or g.image_digest !~ '^sha256:[0-9a-f]{64}$')) then
  raise check_violation using message='Physical storage identity is unverified; clearance is unavailable';
 end if;
 select coalesce(array_agg(id order by id),'{}'::uuid[]) into actual from private.issue_upload_authority_attempts where key_id=k.id;
 if new.org_id<>k.org_id or new.attempt_ids<>actual or new.absence_at>clock_timestamp() or
    new.closed_at<k.created_at or exists(
    select 1 from private.issue_upload_authority_attempts a join private.issue_upload_provider_generations g on g.id=a.generation_id
    where a.key_id=k.id and (g.state<>'sealed' or g.sealed_at>new.closed_at or a.started_at>new.closed_at)) then
  raise check_violation using message='Storage clearance manifest or generation mismatch';
 end if;
 if exists(select 1 from private.issue_upload_provider_generations g where g.id=k.allocation_generation_id
   and (g.state<>'sealed' or g.sealed_at>new.closed_at)) then
  raise check_violation using message='Allocation generation is not closed';
 end if;
 if new.evidence->'generations' is distinct from (
   select coalesce(jsonb_agg(to_jsonb(g) order by g.id),'[]'::jsonb)
   from private.issue_upload_provider_generations g
   where g.id=k.allocation_generation_id or g.id in(select a.generation_id from private.issue_upload_authority_attempts a where a.key_id=k.id)) then
  raise check_violation using message='Storage clearance provider identity mismatch';
 end if;
 if new.evidence->>'api_producers_exited' is distinct from 'true' or
    new.evidence->>'provider_writers_exited' is distinct from 'true' or
    new.evidence->>'gateway_generation_retired' is distinct from 'true' or
    new.evidence->>'capabilities_closed' is distinct from 'true' or
    new.evidence->>'raw_versions_absent' is distinct from 'true' or
    new.evidence->>'metadata_absent' is distinct from 'true' or
    new.evidence->>'database_name' is distinct from current_database() or
    new.evidence->>'object_key' is distinct from k.object_key or
    new.evidence->>'bucket' is distinct from k.bucket then
  raise check_violation using message='Storage clearance proof is incomplete';
 end if;
 if exists(select 1 from storage.objects where bucket_id=k.bucket and name=k.object_key) then
  raise check_violation using message='Storage metadata remains';
 end if;
 if new.clearance_class='ordinary' then
  if (not k.adopted and k.terminal_reason is null) or
    (k.adopted and not exists(select 1 from public.thread_attachment_deletions d
       where d.org_id=k.org_id and d.storage_path=k.object_key)) or
    exists(select 1 from public.thread_attachments a where a.org_id=k.org_id and a.storage_path=k.object_key) then
   raise check_violation using message='Live upload key cannot be cleared';
  end if;
 else
  select m.* into manifest from private.issue_upload_erasure_manifest m
   join private.organization_erasure_operations o on o.organization_id=m.org_id and o.operation_id=m.operation_id and o.fence_token=m.fence_token
   where m.org_id=k.org_id and m.key_id=k.id and m.operation_id=new.operation_id and m.fence_token=new.fence_token
    and o.phase='storage_pending';
  if not found then raise insufficient_privilege using message='Erasure clearance fence mismatch'; end if;
 end if;
 return new;
end $$;

revoke all on function private.issue_upload_clearance_guard() from public,anon,authenticated;
