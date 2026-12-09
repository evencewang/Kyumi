-- One immutable-snapshot capability and its frozen fileset. FastAPI owns
-- authorization, eligibility, HMAC validation, lifecycle decisions, and
-- response projection. PostgreSQL owns durable shape and exact-link RLS.

create table public.node_snapshot_share_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  part_id uuid not null,
  node_id uuid not null,
  checkin_owner_node_id uuid not null,
  checkin_id uuid not null,
  project_name text not null,
  part_name text not null,
  node_kind text not null,
  node_label text not null,
  node_state text,
  checkin_seq integer not null,
  checkin_note text not null,
  checkin_tags text[] not null default '{}',
  checked_in_at timestamptz not null,
  generation bigint not null default 1,
  revision bigint not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid,
  constraint node_snapshot_share_links_checkin_seq_positive check (checkin_seq > 0),
  constraint node_snapshot_share_links_generation_positive check (generation > 0),
  constraint node_snapshot_share_links_revision_positive check (revision > 0),
  constraint node_snapshot_share_links_expiry_after_creation check (expires_at > created_at),
  constraint node_snapshot_share_links_revocation_shape check (
    (revoked_at is null and revoked_by is null)
    or (revoked_at is not null and revoked_by is not null)
  ),
  constraint node_snapshot_share_links_org_id_id_key unique (org_id, id),
  constraint node_snapshot_share_links_org_id_id_generation_key
    unique (org_id, id, generation),
  constraint node_snapshot_share_links_org_fk
    foreign key (org_id)
    references public.organizations (id) on delete cascade,
  constraint node_snapshot_share_links_project_fk
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint node_snapshot_share_links_part_fk
    foreign key (org_id, part_id, project_id)
    references public.parts (org_id, id, project_id) on delete cascade,
  constraint node_snapshot_share_links_node_fk
    foreign key (org_id, node_id)
    references public.nodes (org_id, id) on delete cascade,
  constraint node_snapshot_share_links_node_part_fk
    foreign key (node_id, part_id)
    references public.nodes (id, part_id) on delete cascade,
  constraint node_snapshot_share_links_checkin_fk
    foreign key (org_id, checkin_id, checkin_owner_node_id)
    references public.checkins (org_id, id, node_id) on delete cascade,
  constraint node_snapshot_share_links_creator_fk
    foreign key (created_by) references public.profiles (id) on delete restrict,
  constraint node_snapshot_share_links_revoker_fk
    foreign key (revoked_by) references public.profiles (id) on delete restrict
);

create table public.node_snapshot_share_files (
  org_id uuid not null,
  share_link_id uuid not null,
  ordinal integer not null,
  file_id uuid not null,
  file_version_id uuid not null,
  file_name text not null,
  file_type text not null,
  role text not null,
  version_number integer not null,
  mime_type text not null,
  source_storage_path text not null,
  constraint node_snapshot_share_files_ordinal_positive check (ordinal > 0),
  constraint node_snapshot_share_files_version_positive check (version_number > 0),
  constraint node_snapshot_share_files_pkey
    primary key (org_id, share_link_id, file_version_id),
  constraint node_snapshot_share_files_link_ordinal_key
    unique (org_id, share_link_id, ordinal),
  constraint node_snapshot_share_files_org_fk
    foreign key (org_id)
    references public.organizations (id) on delete cascade,
  constraint node_snapshot_share_files_link_fk
    foreign key (org_id, share_link_id)
    references public.node_snapshot_share_links (org_id, id) on delete cascade
);

create unique index node_snapshot_share_links_active_scope_idx
  on public.node_snapshot_share_links (
    org_id, project_id, part_id, node_id, checkin_id
  )
  where revoked_at is null;

create index node_snapshot_share_links_project_page_idx
  on public.node_snapshot_share_links (org_id, project_id, created_at desc, id desc);

revoke all on table public.node_snapshot_share_links,
  public.node_snapshot_share_files
from public, anon, authenticated;

grant select on table public.node_snapshot_share_links to app_runtime;
grant select on table public.node_snapshot_share_files to app_runtime;
grant select, insert on table public.node_snapshot_share_links,
  public.node_snapshot_share_files
to app_request_executor;
grant update (generation, revision, expires_at, revoked_at, revoked_by)
  on table public.node_snapshot_share_links to app_request_executor;

alter table public.node_snapshot_share_links enable row level security;
alter table public.node_snapshot_share_links force row level security;
alter table public.node_snapshot_share_files enable row level security;
alter table public.node_snapshot_share_files force row level security;

create policy backend_tenant_access_v1 on public.node_snapshot_share_links
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.node_snapshot_share_links
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.node_snapshot_share_links
  as restrictive to app_request_executor, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

create policy backend_tenant_access_v1 on public.node_snapshot_share_files
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.node_snapshot_share_files
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.node_snapshot_share_files
  as restrictive to app_request_executor, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

-- The anonymous capability role is read-only. It can see the exact active
-- link, its copied fileset, the owning organization's lifecycle state, and
-- processing rows for only those copied File Versions. It cannot read the
-- Project, Part, Node, Check-in, File, or File Version domain tables.
create role app_anonymous_share_reader nologin noinherit;
grant app_anonymous_share_reader to app_runtime;
grant usage on schema public to app_anonymous_share_reader;
grant select on table
  public.node_snapshot_share_links,
  public.node_snapshot_share_files,
  public.organizations,
  public.processing_jobs,
  public.processing_artifacts
to app_anonymous_share_reader;

create policy anonymous_snapshot_exact_link_v1
  on public.node_snapshot_share_links
  for select to app_anonymous_share_reader
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
    and revoked_at is null
    and expires_at > clock_timestamp()
  );

create policy anonymous_snapshot_exact_link_v1
  on public.node_snapshot_share_files
  for select to app_anonymous_share_reader
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
  );

create policy anonymous_snapshot_exact_link_v1
  on public.organizations
  for select to app_anonymous_share_reader
  using (
    id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_links as link
      where link.org_id = organizations.id
        and link.id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
    )
  );

create policy anonymous_snapshot_exact_link_v1
  on public.processing_jobs
  for select to app_anonymous_share_reader
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_files as member
      where member.org_id = processing_jobs.org_id
        and member.share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
        and member.file_version_id = processing_jobs.file_version_id
    )
  );

create policy anonymous_snapshot_exact_link_v1
  on public.processing_artifacts
  for select to app_anonymous_share_reader
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_files as member
      where member.org_id = processing_artifacts.org_id
        and member.share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
        and member.file_version_id = processing_artifacts.file_version_id
    )
  );
