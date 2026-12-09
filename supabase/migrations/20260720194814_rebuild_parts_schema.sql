-- Change-control Rev B foundation.
--
-- The legacy part_version_* family modeled mutable graph nodes and two-parent
-- merges.  Parts now own a single-parent release/change tree; immutable
-- check-ins own the versioned fileset.

alter table public.file_versions
  add column content_hash text;

alter table public.file_versions
  add constraint file_versions_content_hash_sha256
  check (content_hash is null or content_hash ~ '^[0-9a-f]{64}$');

comment on column public.file_versions.content_hash is
  'Lowercase SHA-256 copied from the finalized upload reservation; legacy rows are backfillable.';

create function private.prevent_file_version_content_hash_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.content_hash is not null
    and new.content_hash is distinct from old.content_hash
  then
    raise check_violation using
      message = 'A finalized file-version content hash is immutable',
      constraint = 'file_versions_content_hash_immutable';
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_file_version_content_hash_mutation()
from public, anon, authenticated;

create trigger file_versions_content_hash_immutable
before update of content_hash on public.file_versions
for each row execute function private.prevent_file_version_content_hash_mutation();

create table public.file_version_viewer_preferences (
  org_id uuid not null,
  user_id uuid not null,
  file_version_id uuid not null,
  viewer_prefs jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint file_version_viewer_preferences_pkey
    primary key (user_id, file_version_id),
  constraint file_version_viewer_preferences_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint file_version_viewer_preferences_user_id_fkey
    foreign key (user_id) references auth.users (id) on delete cascade,
  constraint file_version_viewer_preferences_file_version_id_fkey
    foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade
);

comment on table public.file_version_viewer_preferences is
  'Per-user presentation preferences; the file-version route reads and writes only the caller row.';

insert into public.file_version_viewer_preferences (
  org_id,
  user_id,
  file_version_id,
  viewer_prefs,
  created_at,
  updated_at
)
select
  version.org_id,
  version.uploaded_by,
  version.id,
  version.viewer_prefs,
  version.created_at,
  now()
from public.file_versions as version
where version.uploaded_by is not null
  and version.viewer_prefs is not null;

-- Preserve the pre-check-in review surface until change-control ticket 11,
-- but sever its deleted legacy-node relationship now.  New tree nodes are not
-- review targets through this compatibility column.
update public.review_sessions
set part_version_node_id = null
where part_version_node_id is not null;

drop trigger if exists review_sessions_release_node_on_delete on public.review_sessions;
drop trigger if exists part_version_nodes_purge_open_reviews on public.part_version_nodes;
drop trigger if exists part_version_edges_emit_domain_event on public.part_version_edges;
drop trigger if exists part_version_graphs_emit_domain_event on public.part_version_graphs;
drop trigger if exists part_version_nodes_emit_domain_event on public.part_version_nodes;

alter table public.review_sessions
  drop constraint if exists review_sessions_part_version_node_id_fkey;

alter table public.review_sessions
  add constraint review_sessions_legacy_node_target_retired
  check (part_version_node_id is null);

drop index if exists public.idx_review_sessions_part_version_node;
drop index if exists public.review_sessions_one_open_per_node;
drop index if exists public.tenant_fk_a4fbf2798116daebd9b5;

drop trigger if exists "00_tenant_org_guard" on public.review_sessions;
create trigger "00_tenant_org_guard"
before insert or update on public.review_sessions
for each row execute function private.enforce_tenant_identity();

drop function if exists public.part_version_nodes_purge_open_reviews();
drop function if exists public.review_sessions_release_node_on_delete();
drop function if exists public.review_apply_node_transition(uuid, public.part_version_node_status);
drop function if exists public.version_graph_rows_emit_domain_event();

drop table public.part_version_edges;
drop table public.part_version_nodes;
drop table public.part_version_graphs;

drop type public.part_version_edge_type;
drop type public.part_version_node_status;
drop type public.part_version_node_type;

create table public.parts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  mode text not null default 'off',
  component_ref text,
  lock_holder_id uuid,
  lock_token uuid,
  lock_change_id uuid,
  locked_at timestamptz,
  lock_last_activity_at timestamptz,
  current_release_id uuid,
  current_release_kind text generated always as ('release'::text) stored,
  current_release_state text generated always as ('current'::text) stored,
  lock_change_kind text generated always as ('change'::text) stored,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint parts_mode_valid check (mode in ('off', 'optional', 'required')),
  constraint parts_lock_all_or_none check (
    num_nonnulls(lock_holder_id, lock_token, lock_change_id, locked_at) in (0, 4)
  ),
  constraint parts_lock_activity_requires_lock check (
    lock_last_activity_at is null or lock_holder_id is not null
  ),
  constraint parts_org_id_id_key unique (org_id, id),
  constraint parts_org_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint parts_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint parts_lock_holder_id_fkey
    foreign key (lock_holder_id) references auth.users (id),
  constraint parts_created_by_fkey
    foreign key (created_by) references auth.users (id) on delete set null
);

create table public.nodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  part_id uuid not null,
  kind text not null,
  parent_id uuid,
  label text not null,
  revision_label text,
  released_at timestamptz,
  released_by uuid,
  promoted_checkin_id uuid,
  incorporates_node_id uuid,
  release_state text,
  change_state text,
  path text,
  based_on_release_id uuid,
  based_on_release_kind text generated always as ('release'::text) stored,
  incorporates_node_kind text generated always as ('change'::text) stored,
  archived_at timestamptz,
  archive_reason text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nodes_label_nonempty check (btrim(label) <> ''),
  constraint nodes_kind_valid check (kind in ('release', 'change')),
  constraint nodes_release_state_valid check (
    release_state is null or release_state in ('current', 'superseded')
  ),
  constraint nodes_change_state_valid check (
    change_state is null or change_state in (
      'draft',
      'request_submitted',
      'request_approved',
      'request_rejected',
      'checked_out',
      'checked_in',
      'in_review',
      'approved',
      'rejected',
      'released',
      'withdrawn',
      'abandoned'
    )
  ),
  constraint nodes_path_valid check (path is null or path in ('fast', 'governed')),
  constraint nodes_parent_not_self check (parent_id is null or parent_id <> id),
  constraint nodes_kind_fields_disjoint check (
    (
      kind = 'release'
      and revision_label is not null
      and btrim(revision_label) <> ''
      and released_at is not null
      and release_state is not null
      and change_state is null
      and path is null
      and based_on_release_id is null
      and archived_at is null
      and archive_reason is null
    )
    or
    (
      kind = 'change'
      and revision_label is null
      and released_at is null
      and released_by is null
      and promoted_checkin_id is null
      and incorporates_node_id is null
      and release_state is null
      and change_state is not null
      and path is not null
    )
  ),
  constraint nodes_archive_fields_consistent check (
    (
      kind = 'change'
      and change_state in ('request_rejected', 'withdrawn', 'abandoned')
      and archived_at is not null
    )
    or
    (
      kind = 'change'
      and change_state not in ('request_rejected', 'withdrawn', 'abandoned')
      and archived_at is null
      and archive_reason is null
    )
    or kind = 'release'
  ),
  constraint nodes_promotion_fields_consistent check (
    (promoted_checkin_id is null and incorporates_node_id is null)
    or (promoted_checkin_id is not null and incorporates_node_id is not null)
  ),
  constraint nodes_org_id_id_key unique (org_id, id),
  constraint nodes_id_part_id_key unique (id, part_id),
  constraint nodes_id_part_id_kind_key unique (id, part_id, kind),
  constraint nodes_id_part_id_kind_release_state_key
    unique (id, part_id, kind, release_state),
  constraint nodes_org_id_id_kind_key unique (org_id, id, kind),
  constraint nodes_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint nodes_part_id_fkey
    foreign key (org_id, part_id)
    references public.parts (org_id, id) on delete cascade,
  constraint nodes_parent_same_part_fkey
    foreign key (parent_id, part_id)
    references public.nodes (id, part_id)
    deferrable initially immediate,
  constraint nodes_incorporates_same_part_fkey
    foreign key (incorporates_node_id, part_id, incorporates_node_kind)
    references public.nodes (id, part_id, kind),
  constraint nodes_based_on_release_same_part_fkey
    foreign key (based_on_release_id, part_id, based_on_release_kind)
    references public.nodes (id, part_id, kind),
  constraint nodes_released_by_fkey
    foreign key (released_by) references auth.users (id) on delete set null,
  constraint nodes_created_by_fkey
    foreign key (created_by) references auth.users (id) on delete set null
);

alter table public.parts
  add constraint parts_current_release_same_part_fkey
  foreign key (
    current_release_id,
    id,
    current_release_kind,
    current_release_state
  )
  references public.nodes (id, part_id, kind, release_state)
  deferrable initially immediate;

alter table public.parts
  add constraint parts_lock_change_same_part_fkey
  foreign key (lock_change_id, id, lock_change_kind)
  references public.nodes (id, part_id, kind)
  deferrable initially immediate;

create function private.enforce_node_parent_acyclic()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.parent_id is null then
    return new;
  end if;

  if exists (
    with recursive ancestors as (
      select candidate.id, candidate.parent_id
      from public.nodes as candidate
      where candidate.id = new.parent_id
        and candidate.part_id = new.part_id
      union
      select candidate.id, candidate.parent_id
      from public.nodes as candidate
      join ancestors on candidate.id = ancestors.parent_id
      where candidate.part_id = new.part_id
    )
    select 1 from ancestors where id = new.id
  ) then
    raise check_violation using
      message = 'A Part node cannot descend from itself',
      constraint = 'nodes_parent_acyclic';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_node_parent_acyclic()
from public, anon, authenticated;

create trigger nodes_parent_acyclic
before insert or update of id, part_id, parent_id on public.nodes
for each row execute function private.enforce_node_parent_acyclic();

create unique index nodes_one_current_release_per_part
  on public.nodes (part_id)
  where kind = 'release' and release_state = 'current';

create table public.checkins (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  node_id uuid not null,
  node_kind text generated always as ('change'::text) stored,
  seq integer not null,
  checked_in_by uuid not null,
  checked_in_at timestamptz not null default now(),
  note text not null default '',
  change_class text,
  proposed_part_number text,
  mode_stamp text not null,
  composite_hash text not null,
  constraint checkins_seq_positive check (seq > 0),
  constraint checkins_change_class_valid check (
    change_class is null or change_class in ('major', 'minor')
  ),
  constraint checkins_mode_stamp_valid check (mode_stamp in ('off', 'optional', 'required')),
  constraint checkins_composite_hash_sha256 check (composite_hash ~ '^[0-9a-f]{64}$'),
  constraint checkins_node_id_seq_key unique (node_id, seq),
  constraint checkins_org_id_id_key unique (org_id, id),
  constraint checkins_org_id_id_node_id_key unique (org_id, id, node_id),
  constraint checkins_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint checkins_node_is_change_fkey
    foreign key (org_id, node_id, node_kind)
    references public.nodes (org_id, id, kind) on delete cascade,
  constraint checkins_checked_in_by_fkey
    foreign key (checked_in_by) references auth.users (id)
);

alter table public.nodes
  add constraint nodes_promoted_checkin_same_change_fkey
  foreign key (org_id, promoted_checkin_id, incorporates_node_id)
  references public.checkins (org_id, id, node_id)
  on delete set null (promoted_checkin_id, incorporates_node_id);

create table public.part_members (
  org_id uuid not null,
  part_id uuid not null,
  file_id uuid not null,
  role text not null,
  added_by uuid,
  added_at timestamptz not null default now(),
  constraint part_members_pkey primary key (part_id, file_id),
  constraint part_members_role_valid check (role in ('primary', 'drawing', 'model', 'other')),
  constraint part_members_org_id_file_id_key unique (org_id, file_id),
  constraint part_members_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint part_members_part_id_fkey
    foreign key (org_id, part_id)
    references public.parts (org_id, id) on delete cascade,
  constraint part_members_file_id_fkey
    foreign key (org_id, file_id)
    references public.files (org_id, id) on delete cascade,
  constraint part_members_added_by_fkey
    foreign key (added_by) references auth.users (id) on delete set null
);

create unique index part_members_one_primary_per_part
  on public.part_members (part_id)
  where role = 'primary';

create function private.enforce_part_member_project_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  part_project_id uuid;
  file_project_id uuid;
begin
  select project_id
  into part_project_id
  from public.parts
  where org_id = new.org_id and id = new.part_id;

  select project_id
  into file_project_id
  from public.files
  where org_id = new.org_id and id = new.file_id;

  if part_project_id is null
    or file_project_id is null
    or part_project_id <> file_project_id
  then
    raise foreign_key_violation using
      message = 'Part member crosses project boundaries',
      constraint = 'part_members_project_identity';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_part_member_project_identity()
from public, anon, authenticated;

create trigger "01_part_member_project_guard"
before insert or update of org_id, part_id, file_id on public.part_members
for each row execute function private.enforce_part_member_project_identity();

create table public.checkin_files (
  org_id uuid not null,
  checkin_id uuid not null,
  file_version_id uuid not null,
  role text not null,
  constraint checkin_files_pkey primary key (checkin_id, file_version_id),
  constraint checkin_files_role_valid check (role in ('primary', 'drawing', 'model', 'other')),
  constraint checkin_files_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint checkin_files_checkin_id_fkey
    foreign key (org_id, checkin_id)
    references public.checkins (org_id, id) on delete cascade,
  constraint checkin_files_file_version_id_fkey
    foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade
);

create unique index checkin_files_one_primary_per_checkin
  on public.checkin_files (checkin_id)
  where role = 'primary';

create function private.enforce_checkin_file_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_part_id uuid;
  owner_project_id uuid;
  version_project_id uuid;
  snapshot_role text;
begin
  select part.id, part.project_id
  into owner_part_id, owner_project_id
  from public.checkins as checkin
  join public.nodes as node
    on node.org_id = checkin.org_id and node.id = checkin.node_id
  join public.parts as part
    on part.org_id = node.org_id and part.id = node.part_id
  where checkin.org_id = new.org_id and checkin.id = new.checkin_id;

  select file.project_id, member.role
  into version_project_id, snapshot_role
  from public.file_versions as version
  join public.files as file
    on file.org_id = version.org_id and file.id = version.file_id
  join public.part_members as member
    on member.org_id = file.org_id
   and member.part_id = owner_part_id
   and member.file_id = file.id
  where version.org_id = new.org_id and version.id = new.file_version_id;

  if owner_part_id is null
    or version_project_id is null
    or owner_project_id <> version_project_id
    or snapshot_role is distinct from new.role
  then
    raise foreign_key_violation using
      message = 'Check-in file is not a matching current member of the Part project',
      constraint = 'checkin_files_part_membership';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_checkin_file_membership()
from public, anon, authenticated;

create trigger "01_checkin_file_membership_guard"
before insert or update of org_id, checkin_id, file_version_id, role
on public.checkin_files
for each row execute function private.enforce_checkin_file_membership();

-- Foreign-key lookup paths not covered by a primary/unique index prefix.
create index parts_org_project_idx on public.parts (org_id, project_id);
create index parts_current_release_idx on public.parts (current_release_id) where current_release_id is not null;
create index parts_lock_holder_idx on public.parts (lock_holder_id) where lock_holder_id is not null;
create index parts_lock_change_idx on public.parts (lock_change_id) where lock_change_id is not null;
create index nodes_org_part_idx on public.nodes (org_id, part_id);
create index nodes_parent_part_idx on public.nodes (parent_id, part_id) where parent_id is not null;
create index nodes_incorporates_part_idx on public.nodes (incorporates_node_id, part_id) where incorporates_node_id is not null;
create index nodes_based_on_release_part_idx on public.nodes (based_on_release_id, part_id) where based_on_release_id is not null;
create index nodes_promoted_checkin_idx
  on public.nodes (org_id, promoted_checkin_id, incorporates_node_id)
  where promoted_checkin_id is not null;
create index nodes_released_by_idx on public.nodes (released_by) where released_by is not null;
create index nodes_created_by_idx on public.nodes (created_by) where created_by is not null;
create index checkins_org_node_kind_idx on public.checkins (org_id, node_id, node_kind);
create index checkins_checked_in_by_idx on public.checkins (checked_in_by);
create index part_members_org_part_idx on public.part_members (org_id, part_id);
create index part_members_org_file_idx on public.part_members (org_id, file_id);
create index part_members_added_by_idx on public.part_members (added_by) where added_by is not null;
create index checkin_files_org_checkin_idx on public.checkin_files (org_id, checkin_id);
create index checkin_files_org_file_version_idx on public.checkin_files (org_id, file_version_id);

-- Every pre-existing active CAD file starts as a one-member Part.  The random
-- mapping is kept only for this transaction; using a separate identity is what
-- lets a future member replacement leave the Part/history untouched.
create temporary table change_control_part_backfill (
  part_id uuid primary key,
  org_id uuid not null,
  project_id uuid not null,
  file_id uuid not null,
  created_by uuid,
  created_at timestamptz not null
) on commit drop;

insert into change_control_part_backfill (
  part_id,
  org_id,
  project_id,
  file_id,
  created_by,
  created_at
)
select
  gen_random_uuid(),
  file.org_id,
  file.project_id,
  file.id,
  file.created_by,
  file.created_at
from public.files as file
where file.file_type = 'cad'
  and file.deleted_at is null;

insert into public.parts (
  id,
  org_id,
  project_id,
  mode,
  created_by,
  created_at,
  updated_at
)
select
  part_id,
  org_id,
  project_id,
  'off',
  created_by,
  created_at,
  created_at
from change_control_part_backfill;

insert into public.part_members (
  org_id,
  part_id,
  file_id,
  role,
  added_by,
  added_at
)
select
  org_id,
  part_id,
  file_id,
  'primary',
  created_by,
  created_at
from change_control_part_backfill;

-- Tenant isolation follows the repository-wide backend-only contract.
alter table public.parts enable row level security;
alter table public.parts force row level security;
alter table public.nodes enable row level security;
alter table public.nodes force row level security;
alter table public.checkins enable row level security;
alter table public.checkins force row level security;
alter table public.part_members enable row level security;
alter table public.part_members force row level security;
alter table public.checkin_files enable row level security;
alter table public.checkin_files force row level security;
alter table public.file_version_viewer_preferences enable row level security;
alter table public.file_version_viewer_preferences force row level security;

create policy backend_tenant_access_v1 on public.parts
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.nodes
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.checkins
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.part_members
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.checkin_files
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy backend_tenant_access_v1 on public.file_version_viewer_preferences
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.parts as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(parts.org_id)))
  with check ((select private.organization_is_operational(parts.org_id)));
create policy tenant_lifecycle_wall_v1 on public.nodes as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(nodes.org_id)))
  with check ((select private.organization_is_operational(nodes.org_id)));
create policy tenant_lifecycle_wall_v1 on public.checkins as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(checkins.org_id)))
  with check ((select private.organization_is_operational(checkins.org_id)));
create policy tenant_lifecycle_wall_v1 on public.part_members as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(part_members.org_id)))
  with check ((select private.organization_is_operational(part_members.org_id)));
create policy tenant_lifecycle_wall_v1 on public.checkin_files as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(checkin_files.org_id)))
  with check ((select private.organization_is_operational(checkin_files.org_id)));
create policy tenant_lifecycle_wall_v1 on public.file_version_viewer_preferences as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(file_version_viewer_preferences.org_id)))
  with check ((select private.organization_is_operational(file_version_viewer_preferences.org_id)));

create policy tenant_org_wall_v1 on public.parts as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.nodes as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.checkins as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.part_members as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.checkin_files as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.file_version_viewer_preferences as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy viewer_preferences_self_v1 on public.file_version_viewer_preferences as restrictive
  to app_request_executor, app_runtime
  using (user_id = private.current_tenant_user_id())
  with check (user_id = private.current_tenant_user_id());

create trigger "00_tenant_org_guard"
before insert or update on public.parts
for each row execute function private.enforce_tenant_identity();
create trigger "00_tenant_org_guard"
before insert or update on public.nodes
for each row execute function private.enforce_tenant_identity();
create trigger "00_tenant_org_guard"
before insert or update on public.checkins
for each row execute function private.enforce_tenant_identity();
create trigger "00_tenant_org_guard"
before insert or update on public.part_members
for each row execute function private.enforce_tenant_identity();
create trigger "00_tenant_org_guard"
before insert or update on public.checkin_files
for each row execute function private.enforce_tenant_identity();
create trigger "00_tenant_org_guard"
before insert or update on public.file_version_viewer_preferences
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.parts
for each row execute function private.enforce_current_tenant_write();
create trigger "01_current_tenant_write_guard"
before insert or update on public.nodes
for each row execute function private.enforce_current_tenant_write();
create trigger "01_current_tenant_write_guard"
before insert or update on public.checkins
for each row execute function private.enforce_current_tenant_write();
create trigger "01_current_tenant_write_guard"
before insert or update on public.part_members
for each row execute function private.enforce_current_tenant_write();
create trigger "01_current_tenant_write_guard"
before insert or update on public.checkin_files
for each row execute function private.enforce_current_tenant_write();
create trigger "01_current_tenant_write_guard"
before insert or update on public.file_version_viewer_preferences
for each row execute function private.enforce_current_tenant_write();

create trigger set_parts_updated_at
before update on public.parts
for each row execute function public.set_updated_at();
create trigger set_nodes_updated_at
before update on public.nodes
for each row execute function public.set_updated_at();
create trigger set_file_version_viewer_preferences_updated_at
before update on public.file_version_viewer_preferences
for each row execute function public.set_updated_at();

revoke all on table public.parts from public, anon, authenticated, app_request_executor, app_runtime;
revoke all on table public.nodes from public, anon, authenticated, app_request_executor, app_runtime;
revoke all on table public.checkins from public, anon, authenticated, app_request_executor, app_runtime;
revoke all on table public.part_members from public, anon, authenticated, app_request_executor, app_runtime;
revoke all on table public.checkin_files from public, anon, authenticated, app_request_executor, app_runtime;
revoke all on table public.file_version_viewer_preferences from public, anon, authenticated, app_request_executor, app_runtime;

grant select, insert, update, delete on table public.parts to app_request_executor;
grant select, insert, update on table public.nodes to app_request_executor;
grant select on table public.checkins to app_request_executor;
grant select, insert, update, delete on table public.part_members to app_request_executor;
grant select on table public.checkin_files to app_request_executor;
grant select, insert, update on table public.file_version_viewer_preferences to app_request_executor;

grant select on table public.parts to app_runtime;
grant select on table public.nodes to app_runtime;
grant select on table public.checkins to app_runtime;
grant select on table public.part_members to app_runtime;
grant select on table public.checkin_files to app_runtime;
grant select on table public.file_version_viewer_preferences to app_runtime;

create index file_version_viewer_preferences_org_version_idx
  on public.file_version_viewer_preferences (org_id, file_version_id);
