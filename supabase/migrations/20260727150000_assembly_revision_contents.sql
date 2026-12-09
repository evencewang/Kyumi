-- An assembly revision is a pinned child list: the frozen answer to "what was
-- in this assembly at that moment". A leaf revision is its fileset; an assembly
-- has no files, so its content is which child, at which revision.
--
-- Everything here is a constraint. Deciding *what* to pin is the freeze, and
-- the freeze is Python — this file only makes a wrong answer impossible to
-- store.

-- ---------------------------------------------------------------------------
-- Why a revision advanced.
-- ---------------------------------------------------------------------------
--
-- Without it an assembly revision cannot explain itself: "Revision 4" with no
-- fileset and no cause is unreadable in a version graph.
--
-- Three values, and every one of them is written by a code path that exists:
-- `baseline` by `part_membership.baseline_release`, `checkin` by the two
-- check-in promotion paths, `freeze` by the squash. The draft carried
-- `change_release` and `structural` as well; neither was ever written, and an
-- allowed value nothing produces is a state a reader has to account for and
-- can never see. A governed release is a `checkin` because the axis is how the
-- content was produced, not whether an approval gated it. If change 05 or 06
-- needs a fourth, it adds it alongside the code that writes it.

alter table public.nodes add column release_reason text;

alter table public.nodes
  add constraint nodes_release_reason_valid check (
    release_reason is null
    or release_reason in ('baseline', 'checkin', 'freeze')
  );

-- `nodes_kind_fields_disjoint` is the single statement of which columns belong
-- to which node kind, so the new column joins it rather than adding a second,
-- overlapping CHECK that a reader would have to cross-reference.
alter table public.nodes drop constraint nodes_kind_fields_disjoint;

alter table public.nodes
  add constraint nodes_kind_fields_disjoint check (
    (
      kind = 'release'
      and revision_number is not null
      and released_at is not null
      and release_reason is not null
      and change_state is null
      and path is null
      and based_on_release_id is null
      and archived_at is null
      and archive_reason is null
    )
    or (
      kind = 'change'
      and revision_number is null
      and released_at is null
      and released_by is null
      and promoted_checkin_id is null
      and incorporates_node_id is null
      and release_reason is null
      and change_state is not null
      and path is not null
    )
  );

-- ---------------------------------------------------------------------------
-- Parts are soft deleted, because history pins them.
-- ---------------------------------------------------------------------------

alter table public.parts
  add column deleted_at timestamptz,
  add column deleted_by uuid references auth.users (id) on delete set null;

comment on column public.parts.deleted_at is
  'Soft deletion. A Part pinned by an assembly revision can never be removed: the pin is history and must keep resolving.';

-- A deleted root must not block its replacement, or deleting one would leave
-- the project permanently unable to have a root at all.
drop index parts_one_root_per_project_idx;

create unique index parts_one_root_per_project_idx
  on public.parts (org_id, project_id)
  where parent_part_id is null and deleted_at is null;

create index parts_live_project_idx
  on public.parts (org_id, project_id)
  where deleted_at is null;

-- ---------------------------------------------------------------------------
-- The pinned child list.
-- ---------------------------------------------------------------------------
--
-- The three constant generated columns turn ordinary composite foreign keys
-- into proofs of shape rather than mere identity: the parent is an assembly,
-- the row hangs off a release of that parent, and the pin names a release of
-- that child. A freeze that resolved the wrong node cannot store the result.

create table public.revision_children (
  org_id uuid not null,
  release_node_id uuid not null,
  parent_part_id uuid not null,
  child_part_id uuid not null,
  child_release_node_id uuid not null,
  created_at timestamptz not null default now(),
  release_node_kind text generated always as ('release'::text) stored,
  parent_kind text generated always as ('assembly'::text) stored,
  child_release_kind text generated always as ('release'::text) stored,

  constraint revision_children_pkey primary key (release_node_id, child_part_id),

  constraint revision_children_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,

  -- Cascade, unlike the child below. These pins belong to the parent's own
  -- history, so they go when it does — and without this the FK defaults to NO
  -- ACTION and blocks `private.delete_projects_atomic`, leaving any project
  -- that has ever been frozen permanently undeletable.
  constraint revision_children_parent_is_assembly_fkey
    foreign key (org_id, parent_part_id, parent_kind)
    references public.parts (org_id, id, kind) on delete cascade,

  constraint revision_children_release_node_fkey
    foreign key (release_node_id, parent_part_id, release_node_kind)
    references public.nodes (id, part_id, kind) on delete cascade,

  constraint revision_children_child_release_fkey
    foreign key (child_release_node_id, child_part_id, child_release_kind)
    references public.nodes (id, part_id, kind),

  -- Restrict, not cascade: a hard delete of a pinned Part would rewrite an
  -- assembly's history retroactively. Soft delete is the only way out.
  constraint revision_children_child_part_fkey
    foreign key (org_id, child_part_id)
    references public.parts (org_id, id) on delete restrict,

  constraint revision_children_child_is_not_parent
    check (child_part_id <> parent_part_id)
);

comment on table public.revision_children is
  'The children pinned by an assembly release: for each child, the exact child revision current when the assembly was frozen.';

create index revision_children_org_release_idx
  on public.revision_children (org_id, release_node_id);

create index revision_children_org_child_idx
  on public.revision_children (org_id, child_part_id, child_release_node_id);

-- Insert and read only. Pins are history: nothing updates or deletes one, and
-- withholding the privilege is a cheaper guarantee than a trigger. Organization
-- erasure still works through the cascading org_id foreign key.
grant select on public.revision_children to app_runtime;
grant select, insert on public.revision_children to app_request_executor;

alter table public.revision_children enable row level security;
alter table public.revision_children force row level security;

create policy backend_tenant_access_v1 on public.revision_children
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.revision_children as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.revision_children as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(revision_children.org_id)))
  with check ((select private.organization_is_operational(revision_children.org_id)));

create trigger "00_tenant_org_guard"
before insert or update on public.revision_children
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.revision_children
for each row execute function private.enforce_current_tenant_write();

-- ---------------------------------------------------------------------------
-- Project deletion has to clear the pins it is about to orphan.
-- ---------------------------------------------------------------------------
--
-- Replacing the kernel rather than editing 20260718050000 in place: that
-- migration is on origin/develop, so it is genuinely append-only.

CREATE OR REPLACE FUNCTION "private"."delete_projects_atomic"("p_project_ids" "uuid"[], "p_operation_id" "uuid") RETURNS "uuid"[]
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor_id uuid := (select auth.uid());
  v_org_id uuid;
  v_org_count bigint;
  v_project_count bigint;
  v_project_ids uuid[];
  v_project_id uuid;
  v_deletion_items jsonb;
  v_deleted_count integer;
  v_payload_hash text;
  v_operation_receipt public.project_delete_operation_receipts;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;
  if p_operation_id is null then
    raise exception 'Operation ID is required';
  end if;
  if p_project_ids is null or cardinality(p_project_ids) = 0 then
    raise exception 'At least one project is required';
  end if;
  if cardinality(p_project_ids) > 100 then
    raise exception 'At most 100 projects can be deleted at once';
  end if;

  select array_agg(selected.project_id order by selected.project_id)
  into v_project_ids
  from (
    select distinct requested.project_id
    from unnest(p_project_ids) as requested(project_id)
    where requested.project_id is not null
  ) as selected;

  if v_project_ids is null or cardinality(v_project_ids) = 0 then
    raise exception 'At least one project is required';
  end if;

  v_payload_hash := private.payload_sha256(jsonb_build_object(
    'project_ids', v_project_ids
  ));

  perform pg_advisory_xact_lock(hashtextextended(
    'project-delete-operation:'
      || v_actor_id::text
      || ':'
      || p_operation_id::text,
    0
  ));

  select receipt.*
  into v_operation_receipt
  from public.project_delete_operation_receipts as receipt
  where receipt.requested_by = v_actor_id
    and receipt.operation_id = p_operation_id;

  if v_operation_receipt.operation_id is not null then
    if v_operation_receipt.payload_hash <> v_payload_hash then
      raise exception using
        errcode = '22023',
        message = 'Project deletion operation ID was already used with another payload';
    end if;
    return v_operation_receipt.project_ids;
  end if;

  select (array_agg(distinct project.org_id))[1],
         count(distinct project.org_id),
         count(distinct project.id)
    into v_org_id, v_org_count, v_project_count
  from public.projects as project
  where project.id = any(v_project_ids);
  if v_project_count <> cardinality(v_project_ids) or v_org_count <> 1 then
    raise exception 'Projects must exist in one organization';
  end if;

  -- Lock in UUID order so overlapping bulk deletions cannot deadlock.
  foreach v_project_id in array v_project_ids loop
    perform pg_advisory_xact_lock(
      hashtextextended('project-delete:' || v_project_id::text, 0)
    );
  end loop;

  -- Authorize the complete batch before deleting any project.
  foreach v_project_id in array v_project_ids loop
    if not exists (
      select 1
      from public.project_deletion_receipts as receipt
      where receipt.requested_by = v_actor_id
        and receipt.project_id = v_project_id
    ) then
      if not exists (
        select 1
        from public.projects as project
        where project.id = v_project_id
      ) then
        raise exception 'Project not found';
      end if;
      if not private.tenant_context_allows(v_org_id) then
        raise exception 'You do not have permission to delete every selected project';
      end if;
    end if;
  end loop;

  foreach v_project_id in array v_project_ids loop
    if not exists (
      select 1
      from public.project_deletion_receipts as receipt
      where receipt.requested_by = v_actor_id
        and receipt.project_id = v_project_id
    ) then
      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'drawings',
        version.storage_path,
        v_actor_id
      from public.file_versions as version
      join public.files as file on file.id = version.file_id
      where file.project_id = v_project_id
        and length(btrim(version.storage_path)) > 0
        and split_part(version.storage_path, '/', 1) = v_org_id::text
        and split_part(version.storage_path, '/', 2) = v_project_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'drawings',
        document.storage_path,
        v_actor_id
      from public.documents as document
      where document.project_id = v_project_id
        and document.storage_path is not null
        and length(btrim(document.storage_path)) > 0
        and split_part(document.storage_path, '/', 1) = v_org_id::text
        and split_part(document.storage_path, '/', 2) = v_project_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'processing-artifacts',
        artifact.storage_path,
        v_actor_id
      from public.processing_artifacts as artifact
      join public.file_versions as version
        on version.id = artifact.file_version_id
      join public.files as file on file.id = version.file_id
      where file.project_id = v_project_id
        and length(btrim(artifact.storage_path)) > 0
        and split_part(artifact.storage_path, '/', 1) = v_org_id::text
        and split_part(artifact.storage_path, '/', 2)
          = artifact.file_version_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'deletion_id', deletion.id,
            'bucket_id', deletion.bucket_id,
            'storage_path', deletion.storage_path
          )
          order by deletion.created_at, deletion.id
        ),
        '[]'::jsonb
      )
      into v_deletion_items
      from public.project_drawing_deletions as deletion
      where deletion.project_id = v_project_id
        and deletion.requested_by = v_actor_id
        and deletion.completed_at is null;

      insert into public.project_deletion_receipts (
        org_id,
        requested_by,
        project_id,
        drawing_deletion_items
      )
      values (
        v_org_id,
        v_actor_id,
        v_project_id,
        v_deletion_items
      );

      -- Delete review sessions before the project cascade can reach their
      -- version nodes. Every path that mutates an existing session row locks
      -- session -> node (finalize explicitly, the release-node trigger by
      -- construction); letting the cascade hard-delete nodes first would take
      -- node -> session locks through the FK's ON DELETE action and could
      -- deadlock against a concurrent finalization. Deleting the sessions
      -- up front keeps this path on the same session -> node order, and the
      -- release-node trigger no-ops for nodes this transaction removes later.
      -- `revision_children.child_part_id` is ON DELETE RESTRICT so that a Part
      -- an Assembly revision pins can never be hard-deleted — soft delete is the
      -- only way out, and history keeps resolving. Deleting the project is the
      -- one operation that legitimately removes that history too, so it clears
      -- the pins up front rather than being refused by its own guard. Without
      -- this, freezing any Assembly once left the project undeletable forever.
      delete from public.revision_children as pin
      using public.parts as part
      where part.id = pin.parent_part_id
        and part.project_id = v_project_id;

      delete from public.review_sessions
      where project_id = v_project_id;

      delete from public.fai_reports
      where project_id = v_project_id;

      delete from public.projects
      where id = v_project_id;
      get diagnostics v_deleted_count = row_count;
      if v_deleted_count <> 1 then
        raise exception 'Project deletion did not affect exactly one row';
      end if;
    end if;
  end loop;

  insert into public.project_delete_operation_receipts (
    org_id,
    requested_by,
    operation_id,
    payload_hash,
    project_ids
  )
  values (
    v_org_id,
    v_actor_id,
    p_operation_id,
    v_payload_hash,
    v_project_ids
  );

  return v_project_ids;
end;
$$;
