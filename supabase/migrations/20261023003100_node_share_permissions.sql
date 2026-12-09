-- Persisted shape and integrity only. FastAPI owns audience/role interpretation,
-- verified identity, snapshot scope, expiry/revocation, and proposal acceptance.
-- No new database roles, policy RPCs, or product-workflow triggers.

-- Tenant containment: only the trusted backend login can bind a capability
-- transaction to its link's organization. FastAPI verifies the signed token
-- before setting this context and owns all audience, identity and role checks.
-- Anonymous visitors have no user UUID; do not manufacture an account/member.
create or replace function private.tenant_context_allows(p_org_id uuid)
returns boolean language plpgsql stable security definer
set search_path to 'pg_catalog', 'public', 'private' as $$
declare
  v_user_id uuid := private.current_tenant_user_id();
  v_org_id uuid := private.current_tenant_org_id();
  v_access_kind text := private.current_tenant_access_kind();
begin
  if v_org_id is null or p_org_id is distinct from v_org_id then
    return false;
  end if;
  if v_access_kind = 'share_link' then
    return session_user = 'app_runtime' and exists (
      select 1 from public.node_snapshot_share_links as link
      where link.org_id = v_org_id
        and link.id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
    );
  end if;
  if v_user_id is null then
    return false;
  end if;
  if v_access_kind = 'member' then
    return exists (
      select 1 from public.org_members as member
      where member.user_id = v_user_id and member.org_id = v_org_id
    );
  end if;
  if v_access_kind = 'external_collaborator' then
    return exists (
      select 1 from public.external_collaborator_grants as grant_row
      where grant_row.account_id = v_user_id
        and grant_row.org_id = v_org_id
        and grant_row.status = 'accepted'
        and grant_row.revoked_at is null
        and (grant_row.expires_at is null or grant_row.expires_at > now())
    );
  end if;
  return false;
end;
$$;

-- Shape: retained legacy links keep their old behavior; new links are private
-- and view-only until the owner deliberately expands their permissions.
alter table public.node_snapshot_share_links
  add column if not exists audience text check (audience in ('anyone', 'restricted')),
  add column if not exists role text check (role in ('view', 'comment', 'edit')),
  add column if not exists allow_download boolean,
  add column if not exists recipient_grants jsonb not null default '[]'::jsonb
    check (jsonb_typeof(recipient_grants) = 'array'),
  add column if not exists snapshot_payload jsonb
    check (snapshot_payload is null or jsonb_typeof(snapshot_payload) = 'object'),
  add column if not exists origin_occurrence_path uuid[] not null default '{}';
update public.node_snapshot_share_links
set audience = 'anyone', role = 'view', allow_download = true
where audience is null;
alter table public.node_snapshot_share_links
  alter column audience set not null,
  alter column audience set default 'restricted',
  alter column role set not null,
  alter column role set default 'view',
  alter column allow_download set not null,
  alter column allow_download set default false;

-- Shape/integrity: distinguish repeated placements in the frozen subtree.
alter table public.node_snapshot_share_nodes
  add column if not exists occurrence_path uuid[] not null default '{}',
  add column if not exists occurrence_id uuid not null default gen_random_uuid(),
  add column if not exists parent_occurrence_id uuid;
create unique index if not exists share_nodes_occurrence_identity_idx
  on public.node_snapshot_share_nodes (org_id, share_link_id, occurrence_id);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'share_nodes_parent_occurrence_fkey'
      and conrelid = 'public.node_snapshot_share_nodes'::regclass) then
    alter table public.node_snapshot_share_nodes
      add constraint share_nodes_parent_occurrence_fkey
      foreign key (org_id, share_link_id, parent_occurrence_id)
      references public.node_snapshot_share_nodes (org_id, share_link_id, occurrence_id)
      deferrable initially deferred;
  end if;
end $$;

-- Shape: verified, link-scoped visitor sessions. Neither a display name nor
-- a client-supplied email is authority; the backend verifies a single-use code.
alter table public.share_link_visitors
  add column if not exists email text,
  add column if not exists email_verified_at timestamptz,
  add column if not exists user_id uuid references public.profiles(id) on delete set null,
  add column if not exists session_digest text,
  add column if not exists session_expires_at timestamptz;
create unique index if not exists share_visitors_session_digest_idx
  on public.share_link_visitors (session_digest) where session_digest is not null;
create index if not exists share_visitors_email_idx
  on public.share_link_visitors (org_id, share_link_id, email);

create table if not exists public.share_email_challenges (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  share_link_id uuid not null,
  email text not null check (char_length(email) between 3 and 320),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 200),
  code_digest text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0),
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, share_link_id)
    references public.node_snapshot_share_links(org_id, id) on delete cascade,
  check (expires_at > created_at)
);
create index if not exists share_email_challenges_rate_idx
  on public.share_email_challenges(org_id, share_link_id, email, created_at desc);

-- Shape: node descriptions and isolated proposals. Ordinary organization
-- drafts are the apply destination, never an external user's editing surface.
alter table public.parts add column if not exists description text;
create table if not exists public.share_proposals (
  id uuid primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null,
  share_link_id uuid not null,
  part_id uuid not null,
  author_user_id uuid not null references public.profiles(id),
  baseline_release_node_id uuid not null,
  baseline_draft_id uuid,
  baseline jsonb not null check (jsonb_typeof(baseline) = 'object'),
  changes jsonb not null default '{}'::jsonb check (jsonb_typeof(changes) = 'object'),
  state text not null default 'draft' check (state in ('draft', 'submitted', 'accepted', 'rejected')),
  applied_draft_id uuid,
  reviewed_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  unique(org_id, id),
  foreign key (org_id, project_id) references public.projects(org_id, id) on delete cascade,
  foreign key (org_id, share_link_id) references public.node_snapshot_share_links(org_id, id) on delete cascade,
  foreign key (org_id, part_id) references public.parts(org_id, id) on delete cascade,
  foreign key (baseline_release_node_id, part_id) references public.nodes(id, part_id),
  foreign key (org_id, baseline_draft_id) references public.drafts(org_id, id),
  foreign key (org_id, applied_draft_id) references public.drafts(org_id, id),
  check (updated_at >= created_at)
);
create index if not exists share_proposals_link_idx
  on public.share_proposals(org_id, share_link_id, created_at desc);
create index if not exists share_proposals_author_idx
  on public.share_proposals(org_id, author_user_id, share_link_id);
create index if not exists share_proposals_project_idx
  on public.share_proposals(org_id, project_id, state, created_at desc);

create table if not exists public.share_proposal_uploads (
  id uuid primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  proposal_id uuid not null,
  slot text not null check (slot in ('model', 'drawing', 'related')),
  replace_file_version_id uuid,
  file_name text not null,
  file_type text not null,
  content_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  checksum_sha256 text not null check (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text not null,
  state text not null default 'pending' check (state in ('pending', 'finalized')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique(org_id, id),
  unique(storage_path),
  foreign key (org_id, proposal_id) references public.share_proposals(org_id, id) on delete cascade,
  foreign key (org_id, replace_file_version_id) references public.file_versions(org_id, id),
  check (expires_at > created_at)
);
create index if not exists share_proposal_uploads_proposal_idx
  on public.share_proposal_uploads(org_id, proposal_id);

-- Tenant containment: existing request roles, existing tenant/lifecycle wall.
-- No direct Data API grants; all access is through backend-validated commands.
revoke all on public.share_email_challenges, public.share_proposals,
  public.share_proposal_uploads from public, anon, authenticated;
grant select on public.share_email_challenges, public.share_proposals,
  public.share_proposal_uploads to app_runtime;
grant select, insert, update, delete on public.share_email_challenges,
  public.share_proposals, public.share_proposal_uploads to app_request_executor;
grant update (audience, role, allow_download, recipient_grants, snapshot_payload,
  origin_occurrence_path, label, expires_at, revision, revoked_at, revoked_by)
  on public.node_snapshot_share_links to app_request_executor;

alter table public.share_email_challenges enable row level security;
alter table public.share_email_challenges force row level security;
alter table public.share_proposals enable row level security;
alter table public.share_proposals force row level security;
alter table public.share_proposal_uploads enable row level security;
alter table public.share_proposal_uploads force row level security;

do $$ declare target text; begin
  foreach target in array array['share_email_challenges', 'share_proposals', 'share_proposal_uploads'] loop
    execute format('drop policy if exists backend_tenant_access_v1 on public.%I', target);
    execute format('create policy backend_tenant_access_v1 on public.%I to app_runtime, app_request_executor using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id))', target);
    execute format('drop policy if exists tenant_org_wall_v1 on public.%I', target);
    execute format('create policy tenant_org_wall_v1 on public.%I as restrictive to app_runtime, app_request_executor using (private.tenant_context_allows(org_id)) with check (private.tenant_context_allows(org_id))', target);
    execute format('drop policy if exists tenant_lifecycle_wall_v1 on public.%I', target);
    execute format('create policy tenant_lifecycle_wall_v1 on public.%I as restrictive to app_runtime, app_request_executor using ((select private.organization_is_operational(org_id))) with check ((select private.organization_is_operational(org_id)))', target);
  end loop;
end $$;
