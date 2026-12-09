-- Rebuild ground, file B of two (00-ground-api item 2).
--
-- Node-owned revisions, drafts, optional approval, Issues and Tasks, the
-- Queue, pinned placements, share links with guests and a flat org
-- (kyumi/rebuild: principles 1 to 15, contract section 2, rulings in the
-- header of each step). The order is fixed by the spec (ground-api.md, "The
-- ground migration is two files applied in a fixed order"):
--   1 roles data, 2 threads, 3 thread_messages and annotations, 4 parts,
--   5 files, 6 assembly_usages, 7 share links, 8 new tables, 9 events,
--   10 guest role, 11 cutover archive step; every drop is written if exists.
-- Legacy tables with no history value are dropped later by the separate drop
-- file (~/Developer/kyumi/rebuild/pending/rebuild_drop_legacy.sql, R283), not
-- here. nodes, checkins, checkin_files, revision_children and
-- assembly_revision_usages stay as history.

-- ---------------------------------------------------------------------------
-- 1. Roles data (R161, R209): everyone in the org is an admin; the one owner
-- stays. idx_org_members_single_owner is untouched. Pending invites are moved
-- too, since accept_organization_invite copies the invite's role_key.
-- ---------------------------------------------------------------------------

update public.org_members set role_key = 'org.admin' where role_key = 'org.member';
update public.org_invites set role_key = 'org.admin' where role_key = 'org.member';

-- ---------------------------------------------------------------------------
-- 2. Threads: an Issue is keyed to the revision (release node) it was raised
-- on (R25, R120, R121, R163, R189, R211, R212, R230, R240).
-- ---------------------------------------------------------------------------

-- 2.1 New columns and keys. checkin_id stays nullable and is never written by
-- new code. The visitor key is added with share_link_visitors in step 7.
alter table public.threads
  add column release_node_id uuid,
  add column from_release_node_id uuid,
  add column outcome text,
  add column reopened boolean not null default false,
  add column carry boolean not null default false,
  add column born_as_task boolean not null default false,
  add column draft_label text,
  add column pinned_file_version_id uuid,
  add column visitor_id uuid,
  add column author_display_name text,
  add constraint threads_release_node_fkey
    foreign key (org_id, release_node_id)
    references public.nodes (org_id, id) on delete cascade,
  add constraint threads_from_release_node_fkey
    foreign key (org_id, from_release_node_id)
    references public.nodes (org_id, id) on delete set null (from_release_node_id),
  add constraint threads_pinned_file_version_fkey
    foreign key (org_id, pinned_file_version_id)
    references public.file_versions (org_id, id) on delete set null (pinned_file_version_id),
  add constraint threads_outcome_bounded
    check (outcome is null or char_length(outcome) <= 2000),
  add constraint threads_draft_label_bounded
    check (draft_label is null or (btrim(draft_label) <> '' and char_length(draft_label) <= 200)),
  add constraint threads_author_display_name_bounded
    check (author_display_name is null or (btrim(author_display_name) <> '' and char_length(author_display_name) <= 200)),
  add constraint threads_visitor_author_shape
    check (visitor_id is null or (created_by is null and author_display_name is not null));

comment on column public.threads.release_node_id is
  'The revision (release node) an Issue belongs to. Only Carry forward moves it (R189).';
comment on column public.threads.from_release_node_id is
  'The revision a carried Issue was raised on before Carry forward moved it (R38).';
comment on column public.threads.outcome is
  'The closing outcome sentence; required for every kind but a note (R121, R175).';
comment on column public.threads.carry is
  'Carry forward: the Issue moves to the next revision at release (R38, R240).';
comment on column public.threads.draft_label is
  'The draft a send-back Blocker names, as text (R36).';
comment on column public.threads.pinned_file_version_id is
  'The file version the Issue''s pin sits on; may be a draft''s file (R212).';
comment on column public.threads.visitor_id is
  'The share-link guest who wrote the Issue; created_by is null then (R230).';
comment on column public.threads.author_display_name is
  'The guest''s typed name, shown as "Name · Visitor" (R203, R230).';

create index threads_revision_scope_idx
  on public.threads (org_id, release_node_id)
  where release_node_id is not null;

-- 2.2 Identity guard without thread_type (the kind mapping below updates it).
-- The trigger keeps the columns 20260914190000 chose: project_id, part_id and
-- the revision keys stay out of the list, so Quick Review assignment can move
-- a thread onto a part (R197) and Carry forward can move release_node_id and
-- from_release_node_id.
drop trigger if exists threads_identity_immutable on public.threads;

create or replace function private.prevent_thread_identity_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_trigger_depth() > 1
    and old.review_session_id is not null
    and new.review_session_id is null
    and new.id is not distinct from old.id
    and new.project_id is not distinct from old.project_id
    and new.file_version_id is not distinct from old.file_version_id
    and new.part_id is not distinct from old.part_id
    and new.created_by is not distinct from old.created_by
    and new.client_operation_id is not distinct from old.client_operation_id
  then
    return new;
  end if;

  if new.id is distinct from old.id
    or new.project_id is distinct from old.project_id
    or new.file_version_id is distinct from old.file_version_id
    or new.review_session_id is distinct from old.review_session_id
    or new.part_id is distinct from old.part_id
    or new.created_by is distinct from old.created_by
    or new.client_operation_id is distinct from old.client_operation_id
  then
    raise exception 'Thread identity is immutable';
  end if;
  return new;
end;
$$;

create trigger threads_identity_immutable
before update of id, file_version_id, review_session_id, created_by, client_operation_id
on public.threads
for each row execute function private.prevent_thread_identity_changes();

-- 2.3 The saved check-in scope gives way to the revision scope. The file is
-- not checked: a pin may sit on a draft's file (R212).
drop trigger if exists threads_validate_snapshot_scope on public.threads;
drop function if exists private.enforce_thread_snapshot_scope();

create or replace function private.enforce_thread_revision_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  revision_project_id uuid;
begin
  if new.part_id is null and new.release_node_id is null then
    return new;
  end if;

  select part.project_id
  into revision_project_id
  from public.parts as part
  join public.nodes as revision
    on revision.org_id = part.org_id
   and revision.part_id = part.id
  where part.org_id = new.org_id
    and part.id = new.part_id
    and revision.id = new.release_node_id
    and revision.kind = 'release';

  if revision_project_id is null then
    raise foreign_key_violation using
      message = 'Thread revision scope must name a released revision of the selected Part',
      constraint = 'threads_revision_pair_identity';
  end if;
  if revision_project_id is distinct from new.project_id then
    raise foreign_key_violation using
      message = 'Thread revision scope crosses project boundaries',
      constraint = 'threads_revision_project_identity';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_thread_revision_scope()
from public, anon, authenticated;

create trigger threads_validate_revision_scope
before insert or update of org_id, project_id, part_id, release_node_id
on public.threads
for each row execute function private.enforce_thread_revision_scope();

-- 2.4 The tenant guard names the revision in place of the check-in.
drop trigger if exists "00_tenant_org_guard" on public.threads;
create trigger "00_tenant_org_guard"
before insert or update on public.threads
for each row execute function private.enforce_tenant_identity(
  'projects', 'project_id', 'id',
  'review_sessions', 'review_session_id', 'id',
  'file_versions', 'file_version_id', 'id',
  'parts', 'part_id', 'id',
  'nodes', 'release_node_id', 'id'
);

-- 2.5 Backfill release_node_id in two passes, with counts and a final
-- assertion (reviews/spec-verify-risk.md finding 3). Re-keying and the kind
-- mapping are not activity: updated_at is kept and no thread event is
-- emitted while the data steps run.
alter table public.threads
  disable trigger threads_set_updated_at,
  disable trigger threads_emit_collaboration_event;

do $$
declare
  promoted_count bigint;
  remainder_count bigint;
  missing_count bigint;
begin
  -- Pass 1: a promoted check-in maps to the release node that promoted it.
  update public.threads as thread
  set release_node_id = revision.id
  from public.nodes as revision
  where revision.org_id = thread.org_id
    and revision.part_id = thread.part_id
    and revision.kind = 'release'
    and revision.promoted_checkin_id = thread.checkin_id
    and thread.part_id is not null
    and thread.release_node_id is null;
  get diagnostics promoted_count = row_count;

  -- Pass 2: the remainder maps to the owning change node's
  -- based_on_release_id, then to the part's current release only when that
  -- is null.
  update public.threads as thread
  set release_node_id = coalesce(owner.based_on_release_id, part.current_release_id)
  from public.checkins as checkin
  join public.nodes as owner
    on owner.org_id = checkin.org_id
   and owner.id = checkin.node_id
  join public.parts as part
    on part.org_id = owner.org_id
   and part.id = owner.part_id
  where checkin.org_id = thread.org_id
    and checkin.id = thread.checkin_id
    and part.id = thread.part_id
    and thread.part_id is not null
    and thread.release_node_id is null;
  get diagnostics remainder_count = row_count;

  select count(*)
  into missing_count
  from public.threads
  where part_id is not null
    and release_node_id is null;

  raise notice 'rebuild ground: release_node_id backfill, % thread(s) by promoted check-in, % by base or current release',
    promoted_count, remainder_count;
  if missing_count > 0 then
    raise exception 'rebuild ground: % thread(s) keep part_id without release_node_id', missing_count;
  end if;
end;
$$;

-- 2.6 The revision pair replaces the check-in pair, after the backfill.
alter table public.threads
  drop constraint if exists threads_snapshot_scope_pair,
  add constraint threads_revision_scope_pair
    check (num_nonnulls(part_id, release_node_id) in (0, 2));

-- 2.7 The Issue kind on the wire is thread_type (R120, R177):
-- issue to finding, signoff_request to blocker, design_question to question;
-- question and note stay. The old values stay in the type until the table
-- rename; DFM keeps writing issue, read as finding.
update public.threads
set thread_type = case thread_type::text
    when 'issue' then 'finding'::public.thread_type
    when 'signoff_request' then 'blocker'::public.thread_type
    else 'question'::public.thread_type
  end
where thread_type::text in ('issue', 'signoff_request', 'design_question');

alter table public.threads
  enable trigger threads_set_updated_at,
  enable trigger threads_emit_collaboration_event;

-- 2.8 Quick Review adoption keeps content timestamps
-- (20260914190001_assign_quick_review_to_new_parts.sql): the adoption now also
-- writes the revision key, so release_node_id joins the adoption columns.
create or replace trigger threads_set_updated_at before update on public.threads
for each row when (
  not ((old.project_id, old.quick_review_item_id, old.part_id, old.checkin_id, old.release_node_id)
    is distinct from (new.project_id, new.quick_review_item_id, new.part_id, new.checkin_id, new.release_node_id)
    and (to_jsonb(old) - array['project_id','quick_review_item_id','part_id','checkin_id','release_node_id'])
      is not distinct from (to_jsonb(new) - array['project_id','quick_review_item_id','part_id','checkin_id','release_node_id']))
) execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Comments and pins (R168, R174, R230).
-- ---------------------------------------------------------------------------

alter table public.thread_messages
  add column edited_at timestamptz,
  add column visitor_id uuid,
  add column author_display_name text,
  add constraint thread_messages_author_display_name_bounded
    check (author_display_name is null or (btrim(author_display_name) <> '' and char_length(author_display_name) <= 200)),
  add constraint thread_messages_visitor_author_shape
    check (visitor_id is null or (author_id is null and author_display_name is not null));

comment on column public.thread_messages.edited_at is
  'Set when the author edits their own comment (R174).';

alter table public.annotations
  add column severity text,
  add column visitor_id uuid,
  add column author_display_name text,
  add constraint annotations_severity_valid
    check (severity is null or severity in ('crit', 'maj', 'min')),
  add constraint annotations_author_display_name_bounded
    check (author_display_name is null or (btrim(author_display_name) <> '' and char_length(author_display_name) <= 200)),
  add constraint annotations_visitor_author_shape
    check (visitor_id is null or (created_by is null and author_display_name is not null));

comment on column public.annotations.severity is
  'A pin''s severity, chosen at placement (R168).';

-- ---------------------------------------------------------------------------
-- 4. Parts. Part numbers: optional, unique within the project, freed on
-- removal (R200, R207; a tombstoned part's number is free again). A node may
-- hold no file: Add later gives it an empty Rev 1, and Rev 1's last file may
-- be deleted (R69, R163, R223), so the live-leaf member guard goes. A
-- component takes its model like a part (R33): the key that held a member to
-- a leaf goes; part_members_part_id_fkey still ties every member to its part,
-- and the generated part_kind column stays as a constant.
-- ---------------------------------------------------------------------------

drop index if exists public.parts_current_part_number_org_unique;
create unique index parts_current_part_number_project_unique
  on public.parts (org_id, project_id, lower(btrim(part_number)))
  where part_number is not null and deleted_at is null;

drop trigger if exists parts_live_leaf_has_member on public.parts;
drop trigger if exists part_members_live_leaf_has_member on public.part_members;
drop trigger if exists files_live_leaf_has_member on public.files;
drop function if exists private.enforce_live_leaf_part_has_member();

alter table public.part_members
  drop constraint if exists part_members_part_is_leaf_fkey;

-- ---------------------------------------------------------------------------
-- 5. File names may repeat within a project (R184). The reservation table
-- goes with the drop file.
-- ---------------------------------------------------------------------------

drop index if exists public.unique_project_file_name;

-- ---------------------------------------------------------------------------
-- 6. Placements: one node under many parents, each place showing one of its
-- revisions (R190, R207, R249, R250; reviews/spec-verify-risk.md findings 4,
-- 15). Null follows the latest revision; kind = 'release' is checked by the
-- route.
-- ---------------------------------------------------------------------------

alter table public.assembly_usages
  add column pinned_release_node_id uuid,
  add constraint assembly_usages_pinned_release_fkey
    foreign key (pinned_release_node_id, child_part_id)
    references public.nodes (id, part_id);

comment on column public.assembly_usages.pinned_release_node_id is
  'The revision this placement shows; null follows the latest (R249, R250).';

drop trigger if exists "04_pre_latch_single_placement" on public.assembly_usages;
drop function if exists private.enforce_pre_latch_single_placement();

-- ---------------------------------------------------------------------------
-- 7. Share links hold drafts, children and exact files; guests are visitors
-- of one link (R192, R201, R203, R221, R226, R233, R234, R235, R288). Keys to
-- drafts are added in step 8, once drafts exists.
-- ---------------------------------------------------------------------------

-- A draft subject or an empty Rev 1 has no check-in, so the check-in snapshot
-- columns are nullable too (contract section 2.2, orchestrator ruling 18 Sep).
alter table public.node_snapshot_share_links
  alter column checkin_id drop not null,
  alter column checkin_owner_node_id drop not null,
  alter column checkin_seq drop not null,
  alter column checkin_note drop not null,
  alter column checked_in_at drop not null,
  drop constraint if exists node_snapshot_share_links_checkin_seq_positive,
  add constraint node_snapshot_share_links_checkin_seq_positive
    check (checkin_seq is null or checkin_seq > 0),
  add column draft_id uuid,
  add column subject_kind text not null default 'revision',
  add column label text,
  add constraint node_snapshot_share_links_subject_kind_valid
    check (subject_kind in ('revision', 'draft')),
  add constraint node_snapshot_share_links_subject_shape
    check ((subject_kind = 'draft') = (draft_id is not null)),
  add constraint node_snapshot_share_links_label_bounded
    check (label is null or (btrim(label) <> '' and char_length(label) <= 200));

comment on column public.node_snapshot_share_links.subject_kind is
  'What was shared: a revision, or a draft with its files as they were (R221).';

-- One live link per subject is checked by the share command (R234, R288).
drop index if exists public.node_snapshot_share_links_active_scope_idx;

alter table public.node_snapshot_share_files
  add column part_id uuid,
  add column release_node_id uuid,
  add constraint node_snapshot_share_files_part_fkey
    foreign key (org_id, part_id)
    references public.parts (org_id, id) on delete cascade,
  add constraint node_snapshot_share_files_release_node_fkey
    foreign key (release_node_id, part_id)
    references public.nodes (id, part_id) on delete cascade;

comment on column public.node_snapshot_share_files.part_id is
  'The node (part) of the shared subtree this exact file version was shown on (R226).';

create table public.node_snapshot_share_nodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  share_link_id uuid not null,
  part_id uuid not null,
  release_node_id uuid not null,
  draft_id uuid,
  parent_part_id uuid,
  depth integer not null,
  constraint node_snapshot_share_nodes_org_id_id_key unique (org_id, id),
  constraint node_snapshot_share_nodes_depth_valid check (depth >= 0),
  constraint node_snapshot_share_nodes_link_fkey
    foreign key (org_id, share_link_id)
    references public.node_snapshot_share_links (org_id, id) on delete cascade,
  constraint node_snapshot_share_nodes_part_fkey
    foreign key (org_id, part_id)
    references public.parts (org_id, id) on delete cascade,
  constraint node_snapshot_share_nodes_release_node_fkey
    foreign key (release_node_id, part_id)
    references public.nodes (id, part_id) on delete cascade,
  constraint node_snapshot_share_nodes_parent_part_fkey
    foreign key (org_id, parent_part_id)
    references public.parts (org_id, id) on delete cascade
);

comment on table public.node_snapshot_share_nodes is
  'Every node of a shared subtree with the revision it showed at share time (R192, R201). release_node_id is always the revision whose Issues the guest sees; for a draft subject it is the draft''s from-revision, with draft_id alongside (R235).';

create index node_snapshot_share_nodes_link_idx
  on public.node_snapshot_share_nodes (org_id, share_link_id);
create index node_snapshot_share_nodes_release_idx
  on public.node_snapshot_share_nodes (org_id, release_node_id);

create table public.share_link_visitors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  share_link_id uuid not null,
  display_name text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint share_link_visitors_org_id_id_key unique (org_id, id),
  constraint share_link_visitors_display_name_bounded
    check (btrim(display_name) <> '' and char_length(display_name) <= 200),
  constraint share_link_visitors_seen_order check (last_seen_at >= first_seen_at),
  constraint share_link_visitors_link_fkey
    foreign key (org_id, share_link_id)
    references public.node_snapshot_share_links (org_id, id) on delete cascade
);

comment on table public.share_link_visitors is
  'A guest of one share link: the name they typed before entering (R203); the browser keeps the visitor token for the life of the link (R233, R270).';

create index share_link_visitors_link_idx
  on public.share_link_visitors (org_id, share_link_id);

-- A guest's writes keep their name when the visitor row goes (R232).
alter table public.threads
  add constraint threads_visitor_fkey
    foreign key (org_id, visitor_id)
    references public.share_link_visitors (org_id, id) on delete set null (visitor_id);
alter table public.thread_messages
  add constraint thread_messages_visitor_fkey
    foreign key (org_id, visitor_id)
    references public.share_link_visitors (org_id, id) on delete set null (visitor_id);
alter table public.annotations
  add constraint annotations_visitor_fkey
    foreign key (org_id, visitor_id)
    references public.share_link_visitors (org_id, id) on delete set null (visitor_id);

alter table public.node_snapshot_share_nodes enable row level security;
alter table public.node_snapshot_share_nodes force row level security;
alter table public.share_link_visitors enable row level security;
alter table public.share_link_visitors force row level security;

revoke all on table public.node_snapshot_share_nodes, public.share_link_visitors
from public, anon, authenticated;
grant select on table public.node_snapshot_share_nodes, public.share_link_visitors
to app_runtime;
grant select, insert, update, delete on table
  public.node_snapshot_share_nodes, public.share_link_visitors
to app_request_executor;

create policy backend_tenant_access_v1 on public.node_snapshot_share_nodes
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.node_snapshot_share_nodes
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.node_snapshot_share_nodes
  as restrictive to app_request_executor, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

create policy backend_tenant_access_v1 on public.share_link_visitors
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.share_link_visitors
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.share_link_visitors
  as restrictive to app_request_executor, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

-- ---------------------------------------------------------------------------
-- 8. New tables: drafts, draft_files, uprev_requests, uprev_approvers, tasks,
-- thread_reads, thread_mentions (contract section 2.3), each behind the org
-- wall with the four grants.
-- ---------------------------------------------------------------------------

-- A draft of one node, started from one released revision (R39, R105).
create table public.drafts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null,
  part_id uuid not null,
  from_release_node_id uuid not null,
  name text,
  note text not null default '',
  state text not null default 'open',
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id) on delete set null,
  constraint drafts_org_id_id_key unique (org_id, id),
  constraint drafts_state_valid check (state in ('open', 'in_review')),
  constraint drafts_name_bounded
    check (name is null or (btrim(name) <> '' and char_length(name) <= 200)),
  constraint drafts_note_bounded check (char_length(note) <= 20000),
  constraint drafts_deletion_shape check (deleted_by is null or deleted_at is not null),
  constraint drafts_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint drafts_part_fkey
    foreign key (org_id, part_id, project_id)
    references public.parts (org_id, id, project_id) on delete cascade,
  constraint drafts_from_release_fkey
    foreign key (from_release_node_id, part_id)
    references public.nodes (id, part_id)
);

create index drafts_live_part_idx
  on public.drafts (org_id, part_id)
  where deleted_at is null;
create index drafts_live_from_release_idx
  on public.drafts (org_id, from_release_node_id)
  where deleted_at is null;

create trigger set_drafts_updated_at
before update on public.drafts
for each row execute function public.set_updated_at();

-- A draft's files by reference: one model, one drawing, any related (R13,
-- R37, R50, R164, R263).
create table public.draft_files (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  draft_id uuid not null,
  slot text not null,
  file_version_id uuid not null,
  added_by uuid not null references public.profiles (id),
  added_at timestamptz not null default now(),
  replaced_line text,
  constraint draft_files_org_id_id_key unique (org_id, id),
  constraint draft_files_slot_valid check (slot in ('model', 'drawing', 'related')),
  constraint draft_files_replaced_line_bounded
    check (replaced_line is null or char_length(replaced_line) <= 2000),
  constraint draft_files_draft_fkey
    foreign key (org_id, draft_id)
    references public.drafts (org_id, id) on delete cascade,
  constraint draft_files_file_version_fkey
    foreign key (org_id, file_version_id)
    references public.file_versions (org_id, id) on delete cascade
);

create unique index draft_files_one_model_one_drawing
  on public.draft_files (draft_id, slot)
  where slot in ('model', 'drawing');
create index draft_files_draft_idx on public.draft_files (org_id, draft_id);

-- One send of a draft for up-rev, with optional approvers (R42, R45, R47, R144).
create table public.uprev_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null,
  part_id uuid not null,
  draft_id uuid not null,
  sent_by uuid not null references public.profiles (id),
  sent_at timestamptz not null default now(),
  note text not null,
  state text not null default 'pending',
  closed_at timestamptz,
  closed_by uuid references public.profiles (id) on delete set null,
  released_node_id uuid,
  target_revision_number integer not null,
  constraint uprev_requests_org_id_id_key unique (org_id, id),
  constraint uprev_requests_state_valid
    check (state in ('pending', 'approved', 'sent_back', 'withdrawn')),
  constraint uprev_requests_note_bounded
    check (btrim(note) <> '' and char_length(note) <= 20000),
  constraint uprev_requests_target_revision_valid check (target_revision_number >= 2),
  constraint uprev_requests_closure_shape
    check ((state = 'pending') = (closed_at is null)),
  constraint uprev_requests_release_shape
    check ((state = 'approved') = (released_node_id is not null)),
  constraint uprev_requests_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete cascade,
  constraint uprev_requests_part_fkey
    foreign key (org_id, part_id, project_id)
    references public.parts (org_id, id, project_id) on delete cascade,
  constraint uprev_requests_draft_fkey
    foreign key (org_id, draft_id)
    references public.drafts (org_id, id) on delete cascade,
  constraint uprev_requests_released_node_fkey
    foreign key (released_node_id, part_id)
    references public.nodes (id, part_id)
);

-- One pending ask per draft (409 already_pending, R29).
create unique index uprev_requests_one_pending_per_draft
  on public.uprev_requests (draft_id)
  where state = 'pending';
create index uprev_requests_part_idx on public.uprev_requests (org_id, part_id);

-- The approvers picked at Send; all must approve (R43, R47).
create table public.uprev_approvers (
  org_id uuid not null references public.organizations (id) on delete cascade,
  request_id uuid not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  added_at timestamptz not null default now(),
  answer text,
  answered_at timestamptz,
  answer_note text,
  constraint uprev_approvers_pkey primary key (org_id, request_id, user_id),
  constraint uprev_approvers_answer_valid
    check (answer is null or answer in ('approved', 'sent_back')),
  constraint uprev_approvers_answer_shape check ((answer is null) = (answered_at is null)),
  constraint uprev_approvers_answer_note_bounded
    check (answer_note is null or char_length(answer_note) <= 20000),
  constraint uprev_approvers_request_fkey
    foreign key (org_id, request_id)
    references public.uprev_requests (org_id, id) on delete cascade
);

create index uprev_approvers_user_idx on public.uprev_approvers (org_id, user_id);

-- Tasks live under an Issue: Investigate, Change, Verify (R60, R124, R172, R173).
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  thread_id uuid not null,
  type text not null,
  title text not null,
  owner_id uuid not null references public.profiles (id),
  due date,
  state text not null default 'open',
  fields jsonb not null default '{}'::jsonb,
  made_by uuid not null references public.profiles (id),
  made_at timestamptz not null default now(),
  done_by uuid references public.profiles (id) on delete set null,
  done_at timestamptz,
  reopened_by uuid references public.profiles (id) on delete set null,
  reopened_at timestamptz,
  constraint tasks_org_id_id_key unique (org_id, id),
  constraint tasks_type_valid check (type in ('investigate', 'change', 'verify')),
  constraint tasks_state_valid check (state in ('open', 'completed', 'scrapped')),
  constraint tasks_title_bounded
    check (btrim(title) <> '' and char_length(title) <= 200),
  constraint tasks_fields_object check (jsonb_typeof(fields) = 'object'),
  constraint tasks_done_shape
    check ((state = 'open') = (done_at is null) and (done_by is null or done_at is not null)),
  constraint tasks_reopened_shape check (reopened_by is null or reopened_at is not null),
  constraint tasks_thread_fkey
    foreign key (org_id, thread_id)
    references public.threads (org_id, id) on delete cascade
);

create index tasks_thread_idx on public.tasks (org_id, thread_id);
create index tasks_open_owner_idx on public.tasks (org_id, owner_id) where state = 'open';

-- Unread marks: when each person last read each Issue (R123, R290).
create table public.thread_reads (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  thread_id uuid not null,
  last_read_at timestamptz not null default now(),
  constraint thread_reads_pkey primary key (org_id, user_id, thread_id),
  constraint thread_reads_thread_fkey
    foreign key (org_id, thread_id)
    references public.threads (org_id, id) on delete cascade
);

create index thread_reads_thread_idx on public.thread_reads (org_id, thread_id);

-- Mentions become Queue rows until opened (R122, R171, R236, R242).
create table public.thread_mentions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  thread_id uuid not null,
  message_id uuid,
  mentioned_user_id uuid not null references public.profiles (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  cleared_at timestamptz,
  constraint thread_mentions_org_id_id_key unique (org_id, id),
  constraint thread_mentions_thread_fkey
    foreign key (org_id, thread_id)
    references public.threads (org_id, id) on delete cascade,
  constraint thread_mentions_message_fkey
    foreign key (org_id, thread_id, message_id)
    references public.thread_messages (org_id, thread_id, id) on delete cascade
);

comment on column public.thread_mentions.created_by is
  'Who wrote the mention; null when a guest wrote it (R236).';

create index thread_mentions_open_idx
  on public.thread_mentions (org_id, mentioned_user_id)
  where cleared_at is null;
create index thread_mentions_thread_idx on public.thread_mentions (org_id, thread_id);

-- The share tables' keys to drafts (step 7 added the columns). A deleted
-- draft ends its link (R227); the guest's Issues stay on the from-revision.
alter table public.node_snapshot_share_links
  add constraint node_snapshot_share_links_draft_fkey
    foreign key (org_id, draft_id)
    references public.drafts (org_id, id) on delete cascade;
alter table public.node_snapshot_share_nodes
  add constraint node_snapshot_share_nodes_draft_fkey
    foreign key (org_id, draft_id)
    references public.drafts (org_id, id) on delete cascade;

-- The org wall and the four grants on the seven tables.
do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'drafts', 'draft_files', 'uprev_requests', 'uprev_approvers', 'tasks',
    'thread_reads', 'thread_mentions'
  ]
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('alter table public.%I force row level security', table_name);
    execute format('revoke all on table public.%I from public, anon, authenticated', table_name);
    execute format('grant select on table public.%I to app_runtime', table_name);
    execute format(
      'grant select, insert, update, delete on table public.%I to app_request_executor',
      table_name
    );
    execute format(
      'create policy backend_tenant_access_v1 on public.%I '
      'to app_request_executor, app_runtime '
      'using (private.tenant_context_allows(org_id)) '
      'with check (private.tenant_context_allows(org_id))',
      table_name
    );
    execute format(
      'create policy tenant_org_wall_v1 on public.%I '
      'as restrictive to app_request_executor, app_runtime '
      'using (private.tenant_context_allows(org_id)) '
      'with check (private.tenant_context_allows(org_id))',
      table_name
    );
    execute format(
      'create policy tenant_lifecycle_wall_v1 on public.%I '
      'as restrictive to app_request_executor, app_runtime '
      'using ((select private.organization_is_operational(org_id))) '
      'with check ((select private.organization_is_operational(org_id)))',
      table_name
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Events (R157, R236; contract section 5).
-- ---------------------------------------------------------------------------

insert into public.domain_event_catalog (
  event_type,
  event_version,
  scope_kind,
  required_permission,
  payload_keys,
  max_payload_bytes
) values
  ('draft.changed.v1', 1, 'project', 'project.read', '{part_id,draft_id,kind}', 1024),
  ('uprev.changed.v1', 1, 'project', 'project.read', '{part_id,request_id,kind}', 1024),
  ('issue.changed.v1', 1, 'project', 'project.read', '{part_id,release_node_id,thread_id,kind}', 1024),
  ('queue.changed.v1', 1, 'self', null, '{user_id}', 1024)
on conflict (event_type) do update
set event_version = excluded.event_version,
    scope_kind = excluded.scope_kind,
    required_permission = excluded.required_permission,
    payload_keys = excluded.payload_keys,
    max_payload_bytes = excluded.max_payload_bytes;

alter table public.domain_event_outbox
  drop constraint if exists domain_event_outbox_actor_kind_check,
  add constraint domain_event_outbox_actor_kind_check
    check (actor_kind in ('interactive_user', 'system', 'share_visitor'));

-- A guest's write names the visitor rather than posing as the system.
create or replace function private.prepare_domain_event_scope()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.org_id is distinct from new.org_id
      or old.project_id is distinct from new.project_id
      or old.organization_id is distinct from new.organization_id
      or old.subject_user_id is distinct from new.subject_user_id
      or old.aggregate_type is distinct from new.aggregate_type
      or old.aggregate_id is distinct from new.aggregate_id
      or old.aggregate_revision is distinct from new.aggregate_revision
      or old.actor_user_id is distinct from new.actor_user_id
      or old.action_kind is distinct from new.action_kind
      or old.audience_kind is distinct from new.audience_kind then
      raise check_violation using message = 'Domain event scope is immutable';
    end if;
    return new;
  end if;
  new.audience_kind := new.scope_kind;
  new.actor_kind := case
    when nullif(current_setting('app.current_visitor_id', true), '') is not null
      then 'share_visitor'
    when new.actor_user_id is null then 'system'
    else 'interactive_user'
  end;
  new.action_kind := new.event_type;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. The guest role (R194, R205, R206, R222, R174, R235; contract section 3;
-- reviews/spec-verify-risk.md finding 13, reviews/final-data-access.md E3).
-- NOLOGIN, entered by the backend with SET LOCAL ROLE after it validates a
-- link token, with app.current_org_id, app.current_share_link_id and
-- app.current_visitor_id set. Roles outlive a local reset, so it is created
-- the way the baseline creates its roles.
-- ---------------------------------------------------------------------------

do $$
declare
  existing_role record;
begin
  if not exists (
    select 1 from pg_catalog.pg_roles where rolname = 'app_share_visitor_executor'
  ) then
    create role app_share_visitor_executor nologin noinherit
      nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  else
    select role.rolsuper, role.rolcreatedb, role.rolcreaterole,
           role.rolreplication, role.rolbypassrls, role.rolcanlogin
    into existing_role
    from pg_catalog.pg_roles as role
    where role.rolname = 'app_share_visitor_executor';
    if existing_role.rolsuper or existing_role.rolcreatedb
      or existing_role.rolcreaterole or existing_role.rolreplication
      or existing_role.rolbypassrls or existing_role.rolcanlogin
    then
      raise exception 'Unsafe existing attributes for role app_share_visitor_executor';
    end if;
  end if;
end;
$$;

grant app_share_visitor_executor to app_runtime;
grant usage on schema public to app_share_visitor_executor;
-- The annotations payload check runs these functions as the writing role, as
-- app_request_executor does.
grant usage on schema private to app_share_visitor_executor;
grant execute on function
  private.is_valid_annotation_payload(public.annotation_shape, integer, numeric, numeric, jsonb),
  private.is_valid_annotation_label_offset(jsonb),
  private.is_valid_annotation_vector3(jsonb),
  private.is_valid_thread_markup_geometry(jsonb),
  private.is_finite_json_number(jsonb, numeric, numeric)
to app_share_visitor_executor;

-- Read: the link, its nodes and exact files, and the Issues, comments, pins
-- and tasks on the link's revisions. files and file_versions are readable
-- for the link's exact file versions only, which the pin and file checks on
-- threads and annotations need.
grant select on table
  public.node_snapshot_share_links,
  public.node_snapshot_share_nodes,
  public.node_snapshot_share_files,
  public.files,
  public.file_versions,
  public.threads,
  public.thread_messages,
  public.annotations,
  public.tasks
to app_share_visitor_executor;
-- Write: Issues, comments and pins; own comments may be edited or deleted.
grant insert on table public.threads, public.thread_messages, public.annotations
to app_share_visitor_executor;
grant update, delete on table public.thread_messages to app_share_visitor_executor;

create policy share_visitor_exact_link_v1 on public.node_snapshot_share_links
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
    and revoked_at is null
    and expires_at > clock_timestamp()
  );

create policy share_visitor_exact_link_v1 on public.node_snapshot_share_nodes
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
  );

create policy share_visitor_exact_link_v1 on public.node_snapshot_share_files
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
  );

create policy share_visitor_exact_link_v1 on public.file_versions
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_files as member
      where member.org_id = file_versions.org_id
        and member.share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
        and member.file_version_id = file_versions.id
    )
  );

create policy share_visitor_exact_link_v1 on public.files
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_files as member
      where member.org_id = files.org_id
        and member.share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
        and member.file_id = files.id
    )
  );

create policy share_visitor_link_revisions_v1 on public.threads
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_links as link
      join public.node_snapshot_share_nodes as share_node
        on share_node.org_id = link.org_id
       and share_node.share_link_id = link.id
      where link.org_id = threads.org_id
        and link.id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
        and link.revoked_at is null
        and link.expires_at > clock_timestamp()
        and share_node.release_node_id = threads.release_node_id
    )
  );

create policy share_visitor_link_revisions_insert_v1 on public.threads
  for insert to app_share_visitor_executor
  with check (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and quick_review_item_id is null
    and checkin_id is null
    and created_by is null
    and visitor_id = nullif(current_setting('app.current_visitor_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_links as link
      join public.node_snapshot_share_nodes as share_node
        on share_node.org_id = link.org_id
       and share_node.share_link_id = link.id
      where link.org_id = threads.org_id
        and link.id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
        and link.revoked_at is null
        and link.expires_at > clock_timestamp()
        and link.project_id = threads.project_id
        and share_node.part_id = threads.part_id
        and share_node.release_node_id = threads.release_node_id
    )
  );

create policy share_visitor_link_revisions_v1 on public.thread_messages
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = thread_messages.org_id
        and thread.id = thread_messages.thread_id
    )
  );

create policy share_visitor_link_revisions_insert_v1 on public.thread_messages
  for insert to app_share_visitor_executor
  with check (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and author_id is null
    and visitor_id = nullif(current_setting('app.current_visitor_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = thread_messages.org_id
        and thread.id = thread_messages.thread_id
    )
  );

create policy share_visitor_own_comment_update_v1 on public.thread_messages
  for update to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and visitor_id = nullif(current_setting('app.current_visitor_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = thread_messages.org_id
        and thread.id = thread_messages.thread_id
    )
  )
  with check (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and author_id is null
    and visitor_id = nullif(current_setting('app.current_visitor_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = thread_messages.org_id
        and thread.id = thread_messages.thread_id
    )
  );

create policy share_visitor_own_comment_delete_v1 on public.thread_messages
  for delete to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and visitor_id = nullif(current_setting('app.current_visitor_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = thread_messages.org_id
        and thread.id = thread_messages.thread_id
    )
  );

create policy share_visitor_link_revisions_v1 on public.annotations
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = annotations.org_id
        and thread.id = annotations.thread_id
    )
  );

create policy share_visitor_link_revisions_insert_v1 on public.annotations
  for insert to app_share_visitor_executor
  with check (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and created_by is null
    and visitor_id = nullif(current_setting('app.current_visitor_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = annotations.org_id
        and thread.id = annotations.thread_id
    )
  );

create policy share_visitor_link_revisions_v1 on public.tasks
  for select to app_share_visitor_executor
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1 from public.threads as thread
      where thread.org_id = tasks.org_id
        and thread.id = tasks.thread_id
    )
  );

-- ---------------------------------------------------------------------------
-- 11. Cutover archive step (R15, R85, R178, R256, R283): every change node
-- not in a terminal state lands where archived_state_for sends it
-- (app/services/change_states.py), with a count report.
-- ---------------------------------------------------------------------------

do $$
declare
  prior record;
  archived_count bigint;
  open_count bigint;
begin
  for prior in
    select change_state, count(*) as change_count
    from public.nodes
    where kind = 'change'
      and change_state not in ('request_rejected', 'withdrawn', 'abandoned', 'released', 'superseded')
    group by change_state
    order by change_state
  loop
    raise notice 'rebuild-cutover: % in-flight change node(s) in state %',
      prior.change_count, prior.change_state;
  end loop;

  update public.nodes
  set change_state = case
        when change_state in ('draft', 'request_submitted', 'request_approved', 'checked_out')
          then 'withdrawn'
        else 'abandoned'
      end,
      archived_at = now(),
      archive_reason = 'rebuild-cutover'
  where kind = 'change'
    and change_state in (
      'draft', 'request_submitted', 'request_approved', 'checked_out',
      'checked_in', 'in_review', 'approved', 'rejected'
    );
  get diagnostics archived_count = row_count;
  raise notice 'rebuild-cutover: archived % change node(s)', archived_count;

  select count(*)
  into open_count
  from public.nodes
  where kind = 'change'
    and change_state not in ('request_rejected', 'withdrawn', 'abandoned', 'released', 'superseded');
  if open_count > 0 then
    raise exception 'rebuild-cutover: % change node(s) remain in flight', open_count;
  end if;
end;
$$;
