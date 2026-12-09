-- G2 follow-up: every allocation has a durable physical provider identity, even before signing.
-- Intentionally refuse a rollout with existing unbound allocations; do not invent their provenance.
do $$ begin
 if exists(select 1 from public.issue_upload_stage_files) or exists(select 1 from private.issue_upload_cleanup_keys) then
  raise check_violation using message='Unbound upload allocations require explicit reconciliation';
 end if;
end $$;
alter table public.issue_upload_stage_files
 add column allocation_generation_id uuid not null references private.issue_upload_provider_generations(id) on delete restrict,
 add column allocation_gateway_origin text not null;
alter table private.issue_upload_cleanup_keys
 add column allocation_generation_id uuid not null references private.issue_upload_provider_generations(id) on delete restrict;

create function private.issue_upload_assert_generation(p_generation uuid,p_origin text,p_file uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid := private.require_backend_runtime_principal(); g private.issue_upload_provider_generations;
 f public.issue_upload_stage_files; allocated private.issue_upload_provider_generations;
begin
 select * into g from private.issue_upload_provider_generations where id=p_generation for share;
 if not found or g.state<>'active' or g.gateway_origin is distinct from p_origin then
  raise check_violation using message='Upload provider generation unavailable';
 end if;
 if p_file is not null then
  select * into f from public.issue_upload_stage_files where id=p_file and actor_id=actor
    and private.tenant_context_allows(org_id) and private.organization_is_operational(org_id);
  if not found then raise insufficient_privilege using message='Upload file unavailable'; end if;
  select * into strict allocated from private.issue_upload_provider_generations where id=f.allocation_generation_id;
  if allocated.volume_identity<>g.volume_identity or allocated.image_digest<>g.image_digest or allocated.bucket<>g.bucket then
   raise check_violation using message='Upload provider generation unavailable';
  end if;
 end if;
end $$;
revoke all on function private.issue_upload_assert_generation(uuid,text,uuid) from public,anon,authenticated;
grant execute on function private.issue_upload_assert_generation(uuid,text,uuid) to app_request_executor;

create function private.issue_upload_allocation_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare g private.issue_upload_provider_generations;
begin
 select * into g from private.issue_upload_provider_generations where id=new.allocation_generation_id for share;
 if not found or g.state<>'active' or g.gateway_origin is distinct from new.allocation_gateway_origin then
  raise check_violation using message='Upload provider generation unavailable';
 end if;
 return new;
end $$;
revoke all on function private.issue_upload_allocation_guard() from public,anon,authenticated;
create trigger issue_upload_allocation_guard before insert on public.issue_upload_stage_files
 for each row execute function private.issue_upload_allocation_guard();

create or replace function private.issue_upload_track_file() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  insert into private.issue_upload_cleanup_keys(id,org_id,project_id,actor_id,stage_id,file_id,bucket,object_key,key_kind,size_bytes,allocation_generation_id)
  values(gen_random_uuid(),new.org_id,new.project_id,new.actor_id,new.stage_id,new.id,'thread-attachments',new.ingress_key,'ingress',new.size_bytes,new.allocation_generation_id);
 end if;
 if new.state in ('cancelled','adopted') then
  update private.issue_upload_cleanup_keys set
   adopted=adopted or (new.state='adopted' and object_key=new.verified_key),
   terminal_reason=case when new.state='adopted' and object_key=new.verified_key then terminal_reason else new.state end
  where org_id=new.org_id and file_id=new.id;
 elsif new.state='ready' then
  update private.issue_upload_cleanup_keys set terminal_reason='superseded'
  where org_id=new.org_id and file_id=new.id and object_key<>new.verified_key;
 end if;
 return new;
end $$;

create or replace function private.issue_upload_begin_attempt(p_file uuid,p_attempt uuid,p_generation uuid,p_origin text,p_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := private.require_backend_runtime_principal(); f public.issue_upload_stage_files;
 s public.issue_upload_stages; g private.issue_upload_provider_generations; k private.issue_upload_cleanup_keys;
begin
 perform private.issue_upload_assert_generation(p_generation,p_origin,p_file);
 select * into g from private.issue_upload_provider_generations where id=p_generation for share;
 if not found or g.state<>'active' or g.gateway_origin is distinct from p_origin then
  raise check_violation using message='Upload provider generation unavailable';
 end if;
 select * into f from public.issue_upload_stage_files where id=p_file and actor_id=actor
   and private.tenant_context_allows(org_id) and private.organization_is_operational(org_id);
 if not found then raise insufficient_privilege using message='Upload file unavailable'; end if;
 select * into strict s from public.issue_upload_stages where id=f.stage_id for update;
 select * into strict f from public.issue_upload_stage_files where id=p_file for update;
 if s.state<>'open' or s.expires_at<=clock_timestamp() or f.state<>'reserved' then
  raise check_violation using message='Upload stage is not open';
 end if;
 if p_kind='sign' then
  select * into strict k from private.issue_upload_cleanup_keys where object_key=f.ingress_key for update;
 elsif p_kind='write' then
  insert into private.issue_upload_cleanup_keys(id,org_id,project_id,actor_id,stage_id,file_id,bucket,object_key,key_kind,size_bytes,allocation_generation_id)
  values(gen_random_uuid(),f.org_id,f.project_id,actor,f.stage_id,f.id,g.bucket,
   f.org_id::text||'/'||f.project_id::text||'/_unpublished/verified/'||f.id::text||'/'||p_attempt::text,
   'verified',f.size_bytes,g.id) returning * into k;
 else raise check_violation using message='Invalid upload attempt kind'; end if;
 if k.terminal_reason is not null or k.adopted then raise check_violation using message='Upload key is terminal'; end if;
 insert into private.issue_upload_authority_attempts(id,org_id,key_id,generation_id,attempt_kind)
 values(p_attempt,f.org_id,k.id,g.id,p_kind);
 return jsonb_build_object('attempt_id',p_attempt,'key_id',k.id,'object_key',k.object_key,
  'bucket',k.bucket,'generation_id',g.id,'max_grant_seconds',g.max_grant_seconds);
end $$;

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
