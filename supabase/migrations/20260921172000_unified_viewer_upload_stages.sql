-- G2 candidate only. No provider is enabled by this migration.
-- All provider operations remain the responsibility of the separately released Runtime adapter.
create table public.issue_upload_stages (
 id uuid primary key, org_id uuid not null references public.organizations(id) on delete restrict,
 actor_id uuid not null, project_id uuid not null, composer_id uuid not null,
 target jsonb not null, release_node_id uuid not null,
 state text not null default 'open' check (state in ('open','cancelled','expired','adopted')),
 created_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null,
 publish_operation_id uuid, thread_id uuid,
 unique(org_id,id), unique(org_id,actor_id,composer_id),
 check (expires_at = created_at + interval '24 hours'),
 check (jsonb_typeof(target) = 'object' and target ?& array['part_id','revision_number','file_version_id','dimension']
   and target->>'dimension' in ('2d','3d')),
 check ((state = 'adopted') = (publish_operation_id is not null and thread_id is not null))
);
create table public.issue_upload_stage_files (
 id uuid primary key, org_id uuid not null references public.organizations(id) on delete restrict,
 actor_id uuid not null, project_id uuid not null, stage_id uuid not null,
 file_name text not null, content_type text not null check (content_type in ('image/png','image/jpeg','image/webp')),
 size_bytes bigint not null check (size_bytes between 1 and 52428800),
 checksum_sha256 text not null check (checksum_sha256 ~ '^[0-9a-f]{64}$'),
 ingress_key text not null unique, verified_key text unique, verified_attempt_id uuid,
 state text not null default 'reserved' check (state in ('reserved','ready','cancelled','adopted')),
 created_at timestamptz not null default clock_timestamp(), ready_at timestamptz,
 verified_sha256 text, attachment_id uuid, adoption_operation_id uuid,
 unique(org_id,id), foreign key(org_id,stage_id) references public.issue_upload_stages(org_id,id) on delete restrict,
 check ((verified_key is null) = (verified_attempt_id is null)),
 check (state not in ('ready','adopted') or (ready_at is not null and verified_key is not null and verified_sha256 is not null and verified_sha256 = checksum_sha256) is true),
 check ((state = 'adopted') = (attachment_id is not null and adoption_operation_id is not null))
);
create table public.issue_upload_operations (
 id uuid primary key, org_id uuid not null references public.organizations(id) on delete restrict,
 actor_id uuid not null, operation_id uuid not null, command_kind text not null,
 request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
 stage_id uuid not null, file_id uuid, completed boolean not null default true, created_at timestamptz not null default clock_timestamp(),
 unique(org_id,actor_id,operation_id),
 foreign key(org_id,stage_id) references public.issue_upload_stages(org_id,id) on delete restrict
);
create index issue_upload_stages_expiry on public.issue_upload_stages(expires_at,id) where state='open';
create index issue_upload_stages_project on public.issue_upload_stages(org_id,project_id,state);
create index issue_upload_files_stage on public.issue_upload_stage_files(org_id,stage_id,id);
create index issue_upload_files_rate on public.issue_upload_stage_files(org_id,project_id,actor_id,created_at);

create table private.issue_upload_provider_generations (
 id uuid primary key, gateway_origin text not null unique, bucket text not null check(bucket='thread-attachments'),
 provider_identity text not null, volume_identity text not null, image_digest text not null,
 max_grant_seconds integer not null check(max_grant_seconds between 1 and 86400),
 state text not null default 'active' check(state in ('active','sealed')),
 created_at timestamptz not null default clock_timestamp(), sealed_at timestamptz,
 check ((state='sealed') = (sealed_at is not null))
);
create table private.issue_upload_cleanup_keys (
 id uuid primary key, org_id uuid not null references public.organizations(id) on delete restrict,
 project_id uuid not null, actor_id uuid not null, stage_id uuid not null, file_id uuid not null,
 bucket text not null check(bucket='thread-attachments'), object_key text not null unique,
 key_kind text not null check(key_kind in ('ingress','verified')),
 size_bytes bigint not null check(size_bytes between 1 and 52428800),
 adopted boolean not null default false, terminal_reason text,
 next_attempt_at timestamptz not null default clock_timestamp(), lease_token uuid, lease_until timestamptz,
 created_at timestamptz not null default clock_timestamp(), unique(org_id,id)
);
create index issue_upload_keys_project on private.issue_upload_cleanup_keys(org_id,project_id,actor_id);
create index issue_upload_keys_due on private.issue_upload_cleanup_keys(next_attempt_at,id);
create index issue_upload_keys_file on private.issue_upload_cleanup_keys(org_id,file_id);
create table private.issue_upload_authority_attempts (
 id uuid primary key, org_id uuid not null references public.organizations(id) on delete restrict,
 key_id uuid not null references private.issue_upload_cleanup_keys(id) on delete restrict,
 generation_id uuid not null references private.issue_upload_provider_generations(id) on delete restrict,
 attempt_kind text not null check(attempt_kind in ('sign','write')),
 started_at timestamptz not null default clock_timestamp(),
 result text not null default 'pending' check(result in ('pending','issued','succeeded','failed_unknown')),
 capability_expires_at timestamptz,
 check ((result='issued') = (capability_expires_at is not null))
);
create index issue_upload_attempts_key on private.issue_upload_authority_attempts(key_id,id);
create table private.issue_upload_erasure_manifest (
 org_id uuid not null references public.organizations(id) on delete restrict,
 operation_id uuid not null, fence_token uuid not null,
 key_id uuid not null references private.issue_upload_cleanup_keys(id) on delete restrict,
 prepared_at timestamptz not null default clock_timestamp(),
 primary key(org_id,operation_id,fence_token,key_id)
);
create table private.issue_upload_clearances (
 id uuid primary key, org_id uuid not null references public.organizations(id) on delete restrict,
 key_id uuid not null unique references private.issue_upload_cleanup_keys(id) on delete restrict,
 attempt_ids uuid[] not null, clearance_class text not null check(clearance_class in ('ordinary','org_erasure')),
 operation_id uuid, fence_token uuid, closed_at timestamptz not null, absence_at timestamptz not null,
 manifest_sha256 text not null check(manifest_sha256 ~ '^[0-9a-f]{64}$'), evidence jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 check(absence_at > closed_at),
 check((clearance_class='org_erasure') = (operation_id is not null and fence_token is not null))
);

-- No Data API or ordinary request role can read/write the recovery ledger.
do $$ declare n text; begin
 foreach n in array array['issue_upload_provider_generations','issue_upload_cleanup_keys',
  'issue_upload_authority_attempts','issue_upload_erasure_manifest','issue_upload_clearances'] loop
  execute format('alter table private.%I enable row level security', n);
  execute format('alter table private.%I force row level security', n);
  execute format('revoke all on private.%I from public,anon,authenticated,service_role,app_runtime,app_request_executor,organization_eraser',n);
 end loop;
 foreach n in array array['issue_upload_stages','issue_upload_stage_files','issue_upload_operations'] loop
  execute format('alter table public.%I enable row level security',n);
  execute format('alter table public.%I force row level security',n);
  execute format('revoke all on public.%I from public,anon,authenticated,service_role,app_runtime,app_request_executor',n);
  execute format('grant select on public.%I to app_runtime',n);
  execute format('grant select,insert,update on public.%I to app_request_executor',n);
  execute format('create policy issue_upload_owner on public.%I to app_runtime,app_request_executor using (session_user = ''app_runtime'' and actor_id=(select auth.uid())) with check (session_user = ''app_runtime'' and actor_id=(select auth.uid()))',n);
  execute format('create policy issue_upload_tenant on public.%I as restrictive to app_runtime,app_request_executor using (private.tenant_context_allows(org_id)) with check(private.tenant_context_allows(org_id))',n);
  execute format('create policy issue_upload_lifecycle on public.%I as restrictive to app_runtime,app_request_executor using (private.organization_is_operational(org_id)) with check(private.organization_is_operational(org_id))',n);
 end loop;
end $$;

create function private.issue_upload_identity_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare s public.issue_upload_stages; a private.issue_upload_authority_attempts; k private.issue_upload_cleanup_keys;
begin
 if tg_op='DELETE' then
  if not exists(select 1 from private.organization_erasure_transaction_authorizations p
    where p.transaction_id=pg_current_xact_id() and p.organization_id=old.org_id) then
   raise insufficient_privilege using message='Upload identities require fenced erasure';
  end if;
  return old;
 end if;
 if tg_op='UPDATE' then
  if tg_table_name='issue_upload_operations' then
   if (to_jsonb(new)-'completed') is distinct from (to_jsonb(old)-'completed') or (old.completed and not new.completed) then
    raise check_violation using message='Upload receipt is immutable';
   end if;
   return new;
  end if;
  if tg_table_name='issue_upload_stages' then
   if (to_jsonb(new)-array['state','publish_operation_id','thread_id']) is distinct from
      (to_jsonb(old)-array['state','publish_operation_id','thread_id']) or
      (old.state <> 'open' and to_jsonb(new) is distinct from to_jsonb(old)) then
    raise check_violation using message='Upload stage identity or terminal state is immutable';
   end if;
  else
   if (to_jsonb(new)-array['state','verified_key','verified_attempt_id','ready_at','verified_sha256','attachment_id','adoption_operation_id']) is distinct from
      (to_jsonb(old)-array['state','verified_key','verified_attempt_id','ready_at','verified_sha256','attachment_id','adoption_operation_id'])
      or (old.state in ('cancelled','adopted') and to_jsonb(new) is distinct from to_jsonb(old))
      or (old.state='ready' and new.state not in ('ready','cancelled','adopted'))
      or (old.verified_key is not null and new.verified_key is distinct from old.verified_key) then
    raise check_violation using message='Upload file identity or terminal state is immutable';
   end if;
  end if;
 end if;
 if tg_table_name='issue_upload_operations' then
  select * into strict s from public.issue_upload_stages where org_id=new.org_id and id=new.stage_id;
  if s.actor_id<>new.actor_id or (new.file_id is not null and not exists(
   select 1 from public.issue_upload_stage_files f where f.id=new.file_id and f.org_id=new.org_id and f.stage_id=new.stage_id)) then
   raise check_violation using message='Upload operation binding mismatch';
  end if;
 end if;
 if tg_table_name='issue_upload_stage_files' then
  select * into strict s from public.issue_upload_stages where org_id=new.org_id and id=new.stage_id;
  if new.actor_id<>s.actor_id or new.project_id<>s.project_id or
    new.ingress_key<>new.org_id::text||'/'||new.project_id::text||'/_unpublished/ingress/'||new.stage_id::text||'/'||new.id::text then
   raise check_violation using message='Upload file binding mismatch';
  end if;
  if new.verified_attempt_id is not null then
   select * into a from private.issue_upload_authority_attempts where id=new.verified_attempt_id;
   select * into k from private.issue_upload_cleanup_keys where id=a.key_id;
   if a.result is distinct from 'succeeded' or a.attempt_kind is distinct from 'write' or
     k.file_id is distinct from new.id or k.org_id is distinct from new.org_id or
     k.object_key is distinct from new.verified_key then
    raise check_violation using message='Verified upload attempt is required';
   end if;
  end if;
 end if;
 return new;
end $$;
revoke all on function private.issue_upload_identity_guard() from public,anon,authenticated;
create trigger issue_upload_stage_identity before update or delete on public.issue_upload_stages for each row execute function private.issue_upload_identity_guard();
create trigger issue_upload_file_identity before insert or update or delete on public.issue_upload_stage_files for each row execute function private.issue_upload_identity_guard();
create trigger issue_upload_receipt_identity before insert or update or delete on public.issue_upload_operations for each row execute function private.issue_upload_identity_guard();

create function private.issue_upload_track_file() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  insert into private.issue_upload_cleanup_keys(id,org_id,project_id,actor_id,stage_id,file_id,bucket,object_key,key_kind,size_bytes)
  values(gen_random_uuid(),new.org_id,new.project_id,new.actor_id,new.stage_id,new.id,'thread-attachments',new.ingress_key,'ingress',new.size_bytes);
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
revoke all on function private.issue_upload_track_file() from public,anon,authenticated;
create trigger issue_upload_track_file after insert or update on public.issue_upload_stage_files for each row execute function private.issue_upload_track_file();

create function private.issue_upload_terminal_stage() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.state in ('cancelled','expired') then
  update public.issue_upload_stage_files set state='cancelled' where org_id=new.org_id and stage_id=new.id and state in ('reserved','ready');
 end if;
 return new;
end $$;
revoke all on function private.issue_upload_terminal_stage() from public,anon,authenticated;
create trigger issue_upload_terminal_stage after update on public.issue_upload_stages for each row execute function private.issue_upload_terminal_stage();

create function private.issue_upload_project_deleted() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.issue_upload_stages set state='cancelled' where org_id=old.org_id and project_id=old.id and state='open';
 return old;
end $$;
revoke all on function private.issue_upload_project_deleted() from public,anon,authenticated;
create trigger issue_upload_project_deleted before delete on public.projects for each row execute function private.issue_upload_project_deleted();

create function private.issue_upload_generation_guard() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='DELETE' or old.state='sealed' or
  (to_jsonb(new)-array['state','sealed_at']) is distinct from (to_jsonb(old)-array['state','sealed_at']) or
  new.state<>'sealed' then raise check_violation using message='Provider generation cannot be reused'; end if;
 return new;
end $$;
revoke all on function private.issue_upload_generation_guard() from public,anon,authenticated;
create trigger issue_upload_generation_guard before update or delete on private.issue_upload_provider_generations for each row execute function private.issue_upload_generation_guard();

create function private.issue_upload_begin_attempt(p_file uuid,p_attempt uuid,p_generation uuid,p_origin text,p_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := private.require_backend_runtime_principal(); f public.issue_upload_stage_files;
 s public.issue_upload_stages; g private.issue_upload_provider_generations; k private.issue_upload_cleanup_keys;
begin
 select * into g from private.issue_upload_provider_generations where id=p_generation for share;
 if not found or g.state<>'active' or g.gateway_origin<>p_origin then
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
  insert into private.issue_upload_cleanup_keys(id,org_id,project_id,actor_id,stage_id,file_id,bucket,object_key,key_kind,size_bytes)
  values(gen_random_uuid(),f.org_id,f.project_id,actor,f.stage_id,f.id,g.bucket,
   f.org_id::text||'/'||f.project_id::text||'/_unpublished/verified/'||f.id::text||'/'||p_attempt::text,
   'verified',f.size_bytes) returning * into k;
 else raise check_violation using message='Invalid upload attempt kind'; end if;
 if k.terminal_reason is not null or k.adopted then raise check_violation using message='Upload key is terminal'; end if;
 insert into private.issue_upload_authority_attempts(id,org_id,key_id,generation_id,attempt_kind)
 values(p_attempt,f.org_id,k.id,g.id,p_kind);
 return jsonb_build_object('attempt_id',p_attempt,'key_id',k.id,'object_key',k.object_key,
  'bucket',k.bucket,'generation_id',g.id,'max_grant_seconds',g.max_grant_seconds);
end $$;
revoke all on function private.issue_upload_begin_attempt(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function private.issue_upload_begin_attempt(uuid,uuid,uuid,text,text) to app_request_executor;

create function private.issue_upload_finish_attempt(p_attempt uuid,p_result text,p_expiry timestamptz default null)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid := private.require_backend_runtime_principal(); a private.issue_upload_authority_attempts;
 k private.issue_upload_cleanup_keys; g private.issue_upload_provider_generations;
begin
 select * into a from private.issue_upload_authority_attempts where id=p_attempt for update;
 select * into k from private.issue_upload_cleanup_keys where id=a.key_id;
 if not found or k.actor_id<>actor or not private.tenant_context_allows(k.org_id)
   or not private.organization_is_operational(k.org_id) then
  raise insufficient_privilege using message='Upload attempt unavailable';
 end if;
 if a.result<>'pending' then
  if a.result=p_result and a.capability_expires_at is not distinct from p_expiry then return; end if;
  raise check_violation using message='Upload attempt result is immutable';
 end if;
 select * into strict g from private.issue_upload_provider_generations where id=a.generation_id;
 if p_result not in ('issued','succeeded','failed_unknown') or
  (p_result='issued' and (a.attempt_kind<>'sign' or p_expiry is null or
    p_expiry > clock_timestamp() + make_interval(secs=>g.max_grant_seconds+60))) or
  (p_result='succeeded' and a.attempt_kind<>'write') then
  raise check_violation using message='Invalid upload attempt result';
 end if;
 update private.issue_upload_authority_attempts set result=p_result,capability_expires_at=p_expiry where id=p_attempt;
end $$;
revoke all on function private.issue_upload_finish_attempt(uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function private.issue_upload_finish_attempt(uuid,text,timestamptz) to app_request_executor;

-- R17 flat-org membership is rechecked inside this otherwise private aggregate.
create function private.issue_upload_quota(p_org uuid,p_project uuid)
returns table(project_bytes bigint,actor_bytes bigint,reservations bigint)
language plpgsql security definer set search_path='' as $$
declare actor uuid := private.require_backend_runtime_principal();
begin
 if not private.tenant_context_allows(p_org) or not private.organization_is_operational(p_org)
  or not exists(select 1 from public.org_members where org_id=p_org and user_id=actor)
  or not exists(select 1 from public.projects where org_id=p_org and id=p_project and status<>'archived') then
  raise insufficient_privilege using message='Upload quota scope unavailable';
 end if;
 return query with liabilities as (
  select a.size_bytes,a.uploaded_by as actor_id from public.thread_attachments a
   join public.threads t on t.org_id=a.org_id and t.id=a.thread_id
   where a.org_id=p_org and t.project_id=p_project
    and not exists(select 1 from private.issue_upload_cleanup_keys k where k.object_key=a.storage_path)
  union all
  select d.size_bytes,d.uploaded_by from public.thread_attachment_deletions d
   where d.org_id=p_org and d.project_id=p_project and d.completed_at is null
    and not exists(select 1 from private.issue_upload_cleanup_keys k where k.object_key=d.storage_path)
  union all
  select k.size_bytes,k.actor_id from private.issue_upload_cleanup_keys k
   where k.org_id=p_org and k.project_id=p_project
    and not exists(select 1 from private.issue_upload_clearances c where c.key_id=k.id)
 ), recent as (
  select 'old:'||a.id::text as identity from public.thread_attachments a
   join public.threads t on t.org_id=a.org_id and t.id=a.thread_id
   where a.org_id=p_org and t.project_id=p_project and a.uploaded_by=actor
    and a.created_at>=clock_timestamp()-interval '1 hour'
    and not exists(select 1 from private.issue_upload_cleanup_keys k where k.object_key=a.storage_path)
  union
  select 'old:'||d.attachment_id::text from public.thread_attachment_deletions d
   where d.org_id=p_org and d.project_id=p_project and d.uploaded_by=actor
    and d.created_at>=clock_timestamp()-interval '1 hour'
    and not exists(select 1 from private.issue_upload_cleanup_keys k where k.object_key=d.storage_path)
  union
  select 'stage:'||f.id::text from public.issue_upload_stage_files f
   where f.org_id=p_org and f.project_id=p_project and f.actor_id=actor
    and f.created_at>=clock_timestamp()-interval '1 hour'
 ) select coalesce(sum(l.size_bytes),0)::bigint,
   coalesce(sum(l.size_bytes) filter(where l.actor_id=actor),0)::bigint,
   (select count(*) from recent) from liabilities l;
end $$;
revoke all on function private.issue_upload_quota(uuid,uuid) from public,anon,authenticated;
grant execute on function private.issue_upload_quota(uuid,uuid) to app_request_executor;

-- No request principal can manufacture closure by updating an existing deletion ledger.
create function private.issue_upload_deletion_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare old_key private.issue_upload_cleanup_keys; new_key private.issue_upload_cleanup_keys;
begin
 if tg_op<>'INSERT' then
  select * into old_key from private.issue_upload_cleanup_keys where object_key=old.storage_path;
  if old_key.id is not null and tg_op='UPDATE' and
    (new.org_id is distinct from old.org_id or new.storage_path is distinct from old.storage_path
     or new.attachment_id is distinct from old.attachment_id) then
   raise check_violation using message='Staged deletion identity is immutable';
  end if;
 end if;
 if tg_op<>'DELETE' then
  select * into new_key from private.issue_upload_cleanup_keys where object_key=new.storage_path;
  if new_key.id is not null and new.org_id is distinct from new_key.org_id then
   raise check_violation using message='Staged deletion organization mismatch';
  end if;
  if new_key.id is not null and new.completed_at is not null and
    not exists(select 1 from private.issue_upload_clearances c where c.key_id=new_key.id) then
   raise check_violation using message='Staged upload authority clearance is pending';
  end if;
 end if;
 if old_key.id is not null and (tg_op='DELETE' or new.completed_at is not null) and
   not exists(select 1 from private.issue_upload_clearances c where c.key_id=old_key.id) then
  raise check_violation using message='Staged upload authority clearance is pending';
 end if;
 return case when tg_op='DELETE' then old else new end;
end $$;
revoke all on function private.issue_upload_deletion_guard() from public,anon,authenticated;
create trigger issue_upload_deletion_guard before insert or update or delete on public.thread_attachment_deletions for each row execute function private.issue_upload_deletion_guard();

create function private.issue_upload_clearance_guard() returns trigger language plpgsql security definer set search_path='' as $$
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
 if new.evidence->'generations' is distinct from (
   select coalesce(jsonb_agg(to_jsonb(g) order by g.id),'[]'::jsonb)
   from private.issue_upload_provider_generations g
   where g.id in(select a.generation_id from private.issue_upload_authority_attempts a where a.key_id=k.id)) then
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
create trigger issue_upload_clearance_guard before insert or update or delete on private.issue_upload_clearances for each row execute function private.issue_upload_clearance_guard();

-- Existing erasure kernel definitions, preserving role/fence/phase/backup and Quantity guards.
CREATE OR REPLACE FUNCTION "private"."organization_erasure_inventory"("p_organization_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_table record;
  v_count bigint;
  v_counts jsonb := '{}'::jsonb;
  v_objects jsonb;
  v_operation jsonb;
begin
  perform private.require_organization_eraser();

  for v_table in
    select namespace.nspname as schema_name, class.relname as table_name
    from pg_catalog.pg_class as class
    join pg_catalog.pg_namespace as namespace on namespace.oid = class.relnamespace
    join pg_catalog.pg_attribute as attribute
      on attribute.attrelid = class.oid
     and attribute.attname = 'org_id'
     and not attribute.attisdropped
    where namespace.nspname = 'public' and class.relkind in ('r', 'p')
    order by class.relname
  loop
    execute format(
      'select count(*) from %I.%I where org_id = $1',
      v_table.schema_name,
      v_table.table_name
    ) into v_count using p_organization_id;
    v_counts := v_counts || pg_catalog.jsonb_build_object(
      v_table.schema_name || '.' || v_table.table_name,
      v_count
    );
  end loop;

  select coalesce(
    jsonb_agg(jsonb_build_object('bucket', scoped.bucket_id, 'path', scoped.object_path)
      order by scoped.bucket_id, scoped.object_path),
    '[]'::jsonb
  ) into v_objects
  from private.organization_erasure_storage_objects(p_organization_id) as scoped;

  select to_jsonb(operation) - 'fence_token' - 'backup_clearance_hash'
  into v_operation
  from private.organization_erasure_operations as operation
  where operation.organization_id = p_organization_id;

  return jsonb_build_object(
    'organization_id', p_organization_id,
    'organization_exists', exists (
      select 1
      from public.organizations as organization
      where organization.id = p_organization_id
    ),
    'database_counts', v_counts,
    'storage_objects', v_objects,
    'issue_upload_keys', (select coalesce(jsonb_agg(jsonb_build_object(
      'key_id',k.id,'bucket',k.bucket,'path',k.object_key) order by k.id),'[]'::jsonb)
      from private.issue_upload_cleanup_keys k where k.org_id=p_organization_id),
    'operation', v_operation
  );
end;
$_$;

CREATE OR REPLACE FUNCTION private.prepare_organization_erasure(p_organization_id uuid, p_operation_id uuid, p_fence_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.require_organization_eraser();
  perform 1
  from private.organization_erasure_operations
  where organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token
  for update;
  if not found then
    raise serialization_failure using message = 'Erasure fence mismatch';
  end if;

  update public.organizations
  set lifecycle_state = 'erasing', lifecycle_revision = lifecycle_revision + 1
  where id = p_organization_id
    and lifecycle_state in ('erasure_pending', 'erasing');

  update public.processing_jobs
  set status = 'failed', completed_at = coalesce(completed_at, clock_timestamp()),
      error_code = 'organization_erasure',
      error_message = 'The organization is being erased.',
      terminal_reason = 'organization_erasure',
      claim_owner = null, claim_token = null, claimed_at = null,
      lease_expires_at = null, heartbeat_at = null
  where org_id = p_organization_id and status in ('queued', 'processing');

  update public.model_structure_extractions
  set status = 'failed', completed_at = coalesce(completed_at, clock_timestamp()),
      error_code = 'organization_erasure',
      error_message = 'The organization is being erased.',
      lease_owner = null, lease_token = null,
      lease_expires_at = null, heartbeat_at = null
  where org_id = p_organization_id and status in ('pending', 'running');

  update public.report_runs
  set status = 'failed', completed_at = coalesce(completed_at, clock_timestamp()),
      error_code = 'organization_erasure',
      error_message = 'The organization is being erased.',
      lease_owner = null, lease_token = null,
      lease_expires_at = null, heartbeat_at = null,
      revision = revision + 1
  where org_id = p_organization_id
    and status not in ('succeeded', 'failed');

  update public.domain_event_outbox
  set claim_owner = null, claim_token = null,
      claimed_at = null, lease_expires_at = null
  where org_id = p_organization_id and claim_owner is not null;

  update private.organization_erasure_operations
  set phase = 'storage_pending', phase_revision = phase_revision + 1,
      updated_at = clock_timestamp()
  where organization_id = p_organization_id
    and phase in ('quiesced', 'storage_pending');

  update public.issue_upload_stages set state='cancelled'
  where org_id=p_organization_id and state='open';
  insert into private.issue_upload_erasure_manifest(org_id,operation_id,fence_token,key_id)
  select p_organization_id,p_operation_id,p_fence_token,k.id
  from private.issue_upload_cleanup_keys k where k.org_id=p_organization_id
  on conflict do nothing;
  return private.organization_erasure_inventory(p_organization_id);
end;
$function$;

CREATE OR REPLACE FUNCTION "private"."acknowledge_organization_erasure_storage"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.require_organization_eraser();
  perform 1
  from private.organization_erasure_operations
  where organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token
  for update;
  if not found then
    raise serialization_failure using message = 'Erasure fence mismatch';
  end if;
  if exists (
    select 1 from private.organization_erasure_storage_objects(p_organization_id)
  ) then
    raise check_violation using message = 'Organization Storage objects remain';
  end if;

  if exists(select 1 from private.issue_upload_cleanup_keys k
    where k.org_id=p_organization_id and not exists(
      select 1 from private.issue_upload_clearances c where c.key_id=k.id)) then
    raise check_violation using message='Staged upload authority clearance is pending';
  end if;

  update private.organization_erasure_operations
  set phase = 'backup_pending', phase_revision = phase_revision + 1,
      updated_at = clock_timestamp()
  where organization_id = p_organization_id
    and phase in ('storage_pending', 'backup_pending');
  return private.organization_erasure_inventory(p_organization_id);
end;
$$;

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

  if exists(select 1 from private.issue_upload_cleanup_keys k
    where k.org_id=p_organization_id and not exists(
      select 1 from private.issue_upload_clearances c where c.key_id=k.id)) then
    raise check_violation using message='Staged upload authority clearance is pending';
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
  perform set_config(
    'app.organization_erasure_fence_token', p_fence_token::text, true
  );
  -- Mint only after role, exact operation/fence, clearance and storage gates.
  insert into private.organization_erasure_transaction_authorizations
    (transaction_id, organization_id, operation_id, fence_token)
  values (pg_current_xact_id(), p_organization_id, p_operation_id, p_fence_token);

  -- Retain identities through clearance; delete only under the proof minted above.
  delete from public.issue_upload_operations where org_id=p_organization_id;
  delete from public.issue_upload_stage_files where org_id=p_organization_id;
  delete from public.issue_upload_stages where org_id=p_organization_id;
  delete from private.issue_upload_clearances where org_id=p_organization_id;
  delete from private.issue_upload_erasure_manifest where org_id=p_organization_id;
  delete from private.issue_upload_authority_attempts where org_id=p_organization_id;
  delete from private.issue_upload_cleanup_keys where org_id=p_organization_id;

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

  -- No authorization survives a successful call. Errors roll back the insert.
  delete from private.organization_erasure_transaction_authorizations
  where transaction_id = pg_current_xact_id()
    and organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token;

  return jsonb_build_object(
    'organization_id', p_organization_id,
    'operation_id', p_operation_id,
    'erased', true
  );
end;
$_$;

