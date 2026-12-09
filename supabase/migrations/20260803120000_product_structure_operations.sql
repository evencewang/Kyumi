-- Product Structure command cutover: durable generalized operation storage.
--
-- Change 3 of the reusable-structure program replaces one-target structural
-- operation records with one immutable operation envelope: a header owning
-- identity/idempotency/lifecycle, ordered typed intent items, and exactly one
-- affected-Assembly row per distinct directly changed parent. It also gives
-- each project's explicit root a positive Product Structure epoch — the
-- internal counter behind the opaque public `structure_version` — and gives
-- Part definitions a distinct archive lifecycle (archival is not soft
-- deletion: an archived definition stays catalog-resolvable and historical,
-- it just cannot be placed).
--
-- Everything here is additive. Legacy `structural_operations` keeps serving
-- until each command family routes through the new executor; the backend owns
-- exactly-once epoch bumps for still-serving legacy writers.

-- ---------------------------------------------------------------------------
-- The Product Structure epoch lives on the explicit root association.
-- ---------------------------------------------------------------------------
--
-- One positive counter per project. Every committed structural change —
-- definition create/archive, usage mutation, structural revision, usage-aware
-- freeze — advances it exactly once in its own transaction. It is internal:
-- the public token is an opaque scope-bound encoding produced by the backend,
-- never this integer.

alter table public.project_product_roots
  add column structure_epoch bigint not null default 1
    constraint project_product_roots_epoch_positive check (structure_epoch > 0);

-- The epoch only ever moves forward by exactly one. A jump would mean two
-- logical operations tried to fold into one bump (or a bump was lost), and a
-- decrement would un-invalidate caches that already observed the newer value.
-- Root re-pointing (root_part_id update) does not require an epoch move here;
-- the application decides whether re-rooting is a structural change.
create or replace function private.enforce_structure_epoch_monotonic()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.structure_epoch is distinct from old.structure_epoch
     and new.structure_epoch <> old.structure_epoch + 1 then
    raise exception 'Product Structure epoch must advance by exactly one (% -> %)',
      old.structure_epoch, new.structure_epoch
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_structure_epoch_monotonic()
from public, anon, authenticated;

create trigger "03_structure_epoch_monotonic"
before update of structure_epoch on public.project_product_roots
for each row execute function private.enforce_structure_epoch_monotonic();

-- The backend executor is the only writer that advances the epoch.
grant update (structure_epoch) on public.project_product_roots
  to app_request_executor;

-- ---------------------------------------------------------------------------
-- Definition archive is a lifecycle state, not a deletion.
-- ---------------------------------------------------------------------------
--
-- `deleted_at` remains the legacy soft-delete used by project teardown and the
-- legacy delete adapter's compatibility projection. `archived_at` is the new
-- Product Structure lifecycle: the definition remains resolvable (history,
-- files, Where Used) but is not placeable and is reported as archived.

alter table public.parts
  add column archived_at timestamptz,
  add column archived_by uuid references auth.users (id) on delete set null;

-- Archive eligibility defense in depth. The application plans archive against
-- the atomic post-state (a remove-plus-archive intent retires the sole usage
-- in the same transaction, so this trigger sees the post-remove state); the
-- database still refuses the transitions that would corrupt structure
-- outright: archiving the explicit root, archiving a definition something
-- still places, or archiving an Assembly that still owns live placements.
create or replace function private.enforce_part_archive()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.archived_at is not null and old.archived_at is null then
    if exists (
      select 1
      from public.project_product_roots as root
      where root.org_id = new.org_id
        and root.project_id = new.project_id
        and root.root_part_id = new.id
    ) then
      raise exception 'The project root definition cannot be archived'
        using errcode = '23514';
    end if;
    if exists (
      select 1
      from public.assembly_usages as usage_row
      where usage_row.org_id = new.org_id
        and usage_row.project_id = new.project_id
        and usage_row.child_part_id = new.id
        and usage_row.retired_at is null
    ) then
      raise exception 'A definition with a live placement cannot be archived'
        using errcode = '23514';
    end if;
    if new.kind = 'assembly' and exists (
      select 1
      from public.assembly_usages as usage_row
      where usage_row.org_id = new.org_id
        and usage_row.project_id = new.project_id
        and usage_row.parent_assembly_part_id = new.id
        and usage_row.retired_at is null
    ) then
      raise exception 'An Assembly with live child placements cannot be archived'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_part_archive()
from public, anon, authenticated;

create trigger "04_part_archive_guard"
before update of archived_at on public.parts
for each row execute function private.enforce_part_archive();

-- An archived (or soft-deleted) definition cannot gain new live placements
-- and cannot serve as a live parent. The change-1 usage-graph guard is
-- replaced with a minimal diff — the only change is the archived_at test on
-- the endpoint-liveness check (append-only: the replacement happens in this
-- new migration file; the per-row AFTER trigger from change 1 is unchanged).
create or replace function private.enforce_assembly_usage_graph()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Retiring a usage only ever shrinks the live graph; nothing to validate.
  if new.retired_at is not null then
    return null;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('product-structure:' || new.project_id::text, 0)
  );

  if exists (
    select 1
    from public.parts as endpoint
    where endpoint.org_id = new.org_id
      and endpoint.id in (new.parent_assembly_part_id, new.child_part_id)
      and (endpoint.deleted_at is not null or endpoint.archived_at is not null)
  ) then
    raise check_violation using
      message = 'A live usage must connect live, unarchived definitions',
      constraint = 'assembly_usages_endpoint_live';
  end if;

  if exists (
    select 1
    from public.project_product_roots as root
    where root.org_id = new.org_id
      and root.project_id = new.project_id
      and root.root_part_id = new.child_part_id
  ) then
    raise check_violation using
      message = 'The Product Structure root cannot be placed as a child',
      constraint = 'assembly_usages_child_is_root';
  end if;

  -- The org predicate on every arm is what lets the walk use the partial
  -- live-incoming index instead of scanning the all-tenant relation at each
  -- recursion level while holding the project lock.
  if exists (
    with recursive ancestors as (
      select live.parent_assembly_part_id as part_id
      from public.assembly_usages as live
      where live.org_id = new.org_id
        and live.project_id = new.project_id
        and live.retired_at is null
        and live.child_part_id = new.parent_assembly_part_id
      union
      select live.parent_assembly_part_id
      from public.assembly_usages as live
      join ancestors on live.child_part_id = ancestors.part_id
      where live.org_id = new.org_id
        and live.project_id = new.project_id
        and live.retired_at is null
    )
    select 1 from ancestors where part_id = new.child_part_id
  ) then
    raise check_violation using
      message = 'A definition cannot be placed beneath itself',
      constraint = 'assembly_usages_acyclic';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_assembly_usage_graph()
from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Compatibility invariant: single placement per definition. The cutover
-- serves the legacy one-parent model through the normalized rows, and the
-- freeze mirror aborts on a second live incoming usage (`multi_placement_
-- ambiguous`) rather than guessing which parent a snapshot should pin. The
-- executor refuses multi-placement at plan time (MULTI_PLACEMENT_DISABLED);
-- this index is the database's own word on it, closing the door on races
-- and out-of-band writers. The reuse changes retire it deliberately when
-- multi-placement becomes a served feature.
-- ---------------------------------------------------------------------------

create unique index assembly_usages_single_placement_idx
  on public.assembly_usages (org_id, child_part_id)
  where retired_at is null;

-- ---------------------------------------------------------------------------
-- Operation header: one durable idempotent envelope per logical intent.
-- ---------------------------------------------------------------------------

create table public.product_structure_operations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null,
  actor_user_id uuid references auth.users (id) on delete set null,
  command_kind text not null
    constraint product_structure_operations_kind_valid check (
      command_kind in (
        'create_definition', 'place', 'duplicate', 'move', 'replace',
        'edit_usage', 'reorder', 'remove', 'archive', 'batch',
        'legacy_create_place', 'legacy_delete'
      )
    ),
  idempotency_key text not null
    constraint product_structure_operations_key_bounded
      check (char_length(idempotency_key) between 1 and 200),
  -- The epoch-FREE canonical intent hash: the idempotency comparator. The
  -- epoch-bound plan fingerprint is request-scoped and never stored here.
  intent_fingerprint text not null
    constraint product_structure_operations_fingerprint_shape
      check (intent_fingerprint ~ '^[0-9a-f]{64}$'),
  captured_epoch bigint not null
    constraint product_structure_operations_epoch_positive
      check (captured_epoch > 0),
  captured_flow_mode text not null
    constraint product_structure_operations_flow_valid
      check (captured_flow_mode in ('fast', 'governed')),
  state text not null
    constraint product_structure_operations_state_valid
      check (state in ('pending', 'completed', 'conflicted', 'terminated')),
  error_code text,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  -- Terminal shape: a completed operation stores its result and nothing
  -- else stores one; conflict/termination store a reason; pending stores
  -- neither. `completed_at` stamps every terminal state exactly.
  constraint product_structure_operations_result_shape check (
    (state = 'completed') = (result is not null)
  ),
  constraint product_structure_operations_error_shape check (
    (state in ('conflicted', 'terminated')) = (error_code is not null)
  ),
  constraint product_structure_operations_completed_shape check (
    (state <> 'pending') = (completed_at is not null)
  ),
  -- Lost-response replay finds the stored operation; a different intent on
  -- the same identity must conflict, never overwrite.
  constraint product_structure_operations_idempotency_key
    unique (org_id, project_id, actor_user_id, idempotency_key),
  constraint product_structure_operations_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict
);

comment on table public.product_structure_operations is
  'One immutable Product Structure intent envelope: identity, idempotency, '
  'captured preconditions, lifecycle, and stored terminal result.';

create index product_structure_operations_project_idx
  on public.product_structure_operations (org_id, project_id, created_at);
create index product_structure_operations_state_idx
  on public.product_structure_operations (org_id, project_id, state)
  where state = 'pending';

grant select on public.product_structure_operations to app_runtime;
grant select, insert on public.product_structure_operations
  to app_request_executor;
-- Lifecycle-only mutability, enforced by privilege before the trigger even
-- runs: intent and identity columns have no UPDATE grant at all.
grant update (state, error_code, result, completed_at, updated_at)
  on public.product_structure_operations to app_request_executor;

-- ---------------------------------------------------------------------------
-- Ordered typed intent items: immutable once written.
-- ---------------------------------------------------------------------------

create table public.product_structure_operation_items (
  operation_id uuid not null
    references public.product_structure_operations (id) on delete cascade,
  position integer not null
    constraint product_structure_operation_items_position_valid
      check (position >= 0),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null,
  item_kind text not null
    constraint product_structure_operation_items_kind_valid check (
      item_kind in (
        'create_definition', 'place', 'duplicate', 'move', 'replace',
        'edit_usage', 'reorder', 'remove', 'archive'
      )
    ),
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (operation_id, position),
  constraint product_structure_operation_items_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict
);

comment on table public.product_structure_operation_items is
  'Ordered typed intent of one Product Structure operation. Append-only: '
  'no UPDATE or DELETE privilege exists for any runtime role.';

grant select on public.product_structure_operation_items to app_runtime;
grant select, insert on public.product_structure_operation_items
  to app_request_executor;

-- ---------------------------------------------------------------------------
-- One affected-Assembly row per distinct directly changed parent.
-- ---------------------------------------------------------------------------

create table public.product_structure_operation_parents (
  operation_id uuid not null
    references public.product_structure_operations (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null,
  parent_part_id uuid not null,
  parent_kind text not null generated always as ('assembly') stored,
  expected_release_id uuid not null,
  expected_release_kind text not null generated always as ('release') stored,
  change_node_id uuid,
  change_node_kind text generated always as ('change') stored,
  request_state text
    constraint product_structure_operation_parents_request_state_valid check (
      request_state is null or request_state in (
        'pending', 'approved', 'rejected', 'withdrawn'
      )
    ),
  result_release_id uuid,
  result_release_kind text generated always as ('release') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (operation_id, parent_part_id),
  -- Shape proofs through composite FKs: the parent is an Assembly definition
  -- in this org/project; the expected and resulting releases belong to that
  -- parent; a governed Change node belongs to that parent too.
  constraint product_structure_operation_parents_parent_fkey
    foreign key (org_id, parent_part_id, project_id, parent_kind)
    references public.parts (org_id, id, project_id, kind),
  constraint product_structure_operation_parents_expected_fkey
    foreign key (expected_release_id, parent_part_id, expected_release_kind)
    references public.nodes (id, part_id, kind),
  constraint product_structure_operation_parents_change_fkey
    foreign key (change_node_id, parent_part_id, change_node_kind)
    references public.nodes (id, part_id, kind),
  constraint product_structure_operation_parents_result_fkey
    foreign key (result_release_id, parent_part_id, result_release_kind)
    references public.nodes (id, part_id, kind),
  constraint product_structure_operation_parents_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict
);

comment on table public.product_structure_operation_parents is
  'Exactly one row per distinct directly affected Assembly of one operation: '
  'expected release precondition, governed Change link, resulting release.';

create index product_structure_operation_parents_parent_idx
  on public.product_structure_operation_parents (org_id, project_id, parent_part_id);
create index product_structure_operation_parents_change_idx
  on public.product_structure_operation_parents (change_node_id)
  where change_node_id is not null;

grant select on public.product_structure_operation_parents to app_runtime;
grant select, insert on public.product_structure_operation_parents
  to app_request_executor;
grant update (change_node_id, request_state, result_release_id, updated_at)
  on public.product_structure_operation_parents to app_request_executor;

-- ---------------------------------------------------------------------------
-- Immutability and lifecycle guards.
-- ---------------------------------------------------------------------------
--
-- Privilege already blocks intent updates; these triggers close the gap for
-- any higher-privileged path and pin the exact legal state machine:
-- pending -> completed | conflicted | terminated, terminal states frozen,
-- fast operations inserted directly as completed.

create or replace function private.enforce_product_structure_operation_lifecycle()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if old.state <> 'pending' then
    raise exception 'A terminal Product Structure operation is immutable'
      using errcode = '23514';
  end if;
  if new.state = 'pending' then
    -- Pending rows may only refresh updated_at (lock/heartbeat style
    -- touches); every identity and intent column must hold still.
    null;
  elsif new.state not in ('completed', 'conflicted', 'terminated') then
    raise exception 'Invalid Product Structure operation state transition'
      using errcode = '23514';
  end if;
  if new.id is distinct from old.id
     or new.org_id is distinct from old.org_id
     or new.project_id is distinct from old.project_id
     or new.actor_user_id is distinct from old.actor_user_id
     or new.command_kind is distinct from old.command_kind
     or new.idempotency_key is distinct from old.idempotency_key
     or new.intent_fingerprint is distinct from old.intent_fingerprint
     or new.captured_epoch is distinct from old.captured_epoch
     or new.captured_flow_mode is distinct from old.captured_flow_mode
     or new.created_at is distinct from old.created_at then
    raise exception 'Product Structure operation intent is immutable'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_product_structure_operation_lifecycle()
from public, anon, authenticated;

create trigger "02_operation_lifecycle"
before update on public.product_structure_operations
for each row
execute function private.enforce_product_structure_operation_lifecycle();

-- UPDATE is refused outright; DELETE stays privilege-denied (no runtime role
-- holds it) but is deliberately NOT trigger-blocked, because project erasure
-- legitimately removes items through the header cascade.
create or replace function private.enforce_product_structure_item_immutable()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  raise exception 'Product Structure operation items are append-only'
    using errcode = '23514';
end;
$$;

revoke all on function private.enforce_product_structure_item_immutable()
from public, anon, authenticated;

create trigger "02_item_immutable"
before update on public.product_structure_operation_items
for each row
execute function private.enforce_product_structure_item_immutable();

create or replace function private.enforce_product_structure_parent_lifecycle()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.operation_id is distinct from old.operation_id
     or new.org_id is distinct from old.org_id
     or new.project_id is distinct from old.project_id
     or new.parent_part_id is distinct from old.parent_part_id
     or new.expected_release_id is distinct from old.expected_release_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Affected-Assembly identity and preconditions are immutable'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_product_structure_parent_lifecycle()
from public, anon, authenticated;

create trigger "02_parent_lifecycle"
before update on public.product_structure_operation_parents
for each row
execute function private.enforce_product_structure_parent_lifecycle();

create trigger set_product_structure_operations_updated_at
before update on public.product_structure_operations
for each row execute function set_updated_at();

create trigger set_product_structure_operation_parents_updated_at
before update on public.product_structure_operation_parents
for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- Tenancy: the standard trio of policies and pair of guards, on all three.
-- ---------------------------------------------------------------------------

alter table public.product_structure_operations enable row level security;
alter table public.product_structure_operations force row level security;
alter table public.product_structure_operation_items enable row level security;
alter table public.product_structure_operation_items force row level security;
alter table public.product_structure_operation_parents enable row level security;
alter table public.product_structure_operation_parents force row level security;

create policy backend_tenant_access_v1 on public.product_structure_operations
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.product_structure_operations as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.product_structure_operations as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(product_structure_operations.org_id)))
  with check ((select private.organization_is_operational(product_structure_operations.org_id)));

create policy backend_tenant_access_v1 on public.product_structure_operation_items
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.product_structure_operation_items as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.product_structure_operation_items as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(product_structure_operation_items.org_id)))
  with check ((select private.organization_is_operational(product_structure_operation_items.org_id)));

create policy backend_tenant_access_v1 on public.product_structure_operation_parents
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.product_structure_operation_parents as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.product_structure_operation_parents as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(product_structure_operation_parents.org_id)))
  with check ((select private.organization_is_operational(product_structure_operation_parents.org_id)));

create trigger "00_tenant_org_guard"
before insert or update on public.product_structure_operations
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.product_structure_operations
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.product_structure_operation_items
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.product_structure_operation_items
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.product_structure_operation_parents
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.product_structure_operation_parents
for each row execute function private.enforce_current_tenant_write();

-- ---------------------------------------------------------------------------
-- Project deletion clears operation storage in dependency order.
-- ---------------------------------------------------------------------------
--
-- The header carries an ON DELETE RESTRICT project FK for the same reason the
-- foundation tables do: audit history is never hard-deleted piecemeal, and
-- project deletion is the one operation that legitimately removes it.
-- Deleting headers cascades items and parents. Replacing the function again
-- rather than editing older migrations (append-only).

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
      -- The Product Structure usage foundation carries the same RESTRICT
      -- guards for the same reason, so its snapshots, usages, root association,
      -- backfill receipt, and — since the command cutover — the operation
      -- envelope (header cascade covers items and affected parents) are
      -- cleared in dependency order first.
      delete from public.product_structure_operations
      where project_id = v_project_id;

      delete from public.assembly_revision_usages
      where project_id = v_project_id;

      delete from public.assembly_usages
      where project_id = v_project_id;

      delete from public.project_product_roots
      where project_id = v_project_id;

      delete from public.product_structure_backfill_receipts
      where project_id = v_project_id;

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

-- ---------------------------------------------------------------------------
-- The one-root invariant moves to the explicit root association.
-- ---------------------------------------------------------------------------
--
-- `parts_one_root_per_project_idx` enforced "at most one null-parent live
-- row" back when a null compatibility parent MEANT "root". With the command
-- cutover, a completed governed definition-create leaves a legitimate
-- unplaced definition whose compatibility parent is null — the spec's
-- "several nulls" scenario — so the partial index would refuse valid rows.
-- One-root-per-project is owned by `project_product_roots` (primary key per
-- project + the 02_project_product_root_valid guard), and every serving root
-- lookup now anchors there.

drop index if exists public.parts_one_root_per_project_idx;
