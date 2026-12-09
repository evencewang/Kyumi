-- Product Structure usage foundation (change 1 of the reusable-structure
-- program). A Part becomes a reusable *definition*; one physical placement of
-- a definition inside an Assembly becomes one `assembly_usages` row; an
-- Assembly revision's content becomes immutable usage snapshots.
--
-- Everything here is additive. `parts.parent_part_id` and `revision_children`
-- remain present and authoritative for serving: the application dual-writes
-- both representations and only later changes cut reads over. The schema
-- deliberately admits repeated siblings and multiple parents — the target is
-- a project-scoped acyclic multigraph — while the application compatibility
-- gate, not the database, holds live cardinality at one during this phase.
--
-- As everywhere else: the database holds only what it must enforce against
-- any code path (tenancy, shape, liveness, acyclicity, immutability by
-- privilege). Deciding what to write stays in Python.

-- The child foreign keys below lean on the existing kind-free triple proof
-- `parts_org_id_id_project_id_key` (org_id, id, project_id): a usage's child
-- may be a leaf or an assembly, so only its organization and project are
-- constrained.

-- ---------------------------------------------------------------------------
-- Finite 4x4 transforms, validated once.
-- ---------------------------------------------------------------------------
--
-- Sixteen finite row-major values. NaN and the infinities are representable in
-- double precision and would round-trip silently; a placement that is "at NaN"
-- is not a placement. In Postgres `'NaN'::float8 = 'NaN'::float8` is true, so
-- the equality test below does catch it.

create function private.product_structure_transform_is_valid(
  p_transform double precision[]
) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_transform is not null
    and array_ndims(p_transform) = 1
    and array_length(p_transform, 1) = 16
    and not exists (
      select 1
      from unnest(p_transform) as element
      where element is null
        or element = 'NaN'::double precision
        or element = 'Infinity'::double precision
        or element = '-Infinity'::double precision
    );
$$;

revoke all on function private.product_structure_transform_is_valid(double precision[])
from public, anon, authenticated;

-- Unlike the trigger guards below — whose EXECUTE is only checked when the
-- trigger is created — a CHECK constraint calls its function with the writing
-- role's privileges, so the executor needs an explicit grant.
grant execute on function private.product_structure_transform_is_valid(double precision[])
  to app_request_executor;

-- ---------------------------------------------------------------------------
-- The explicit Product Structure root.
-- ---------------------------------------------------------------------------
--
-- Today "the root" is inferred from `parent_part_id is null`. Once definitions
-- can be unplaced, a null legacy parent stops meaning "root", so the root
-- becomes an explicit association. One row per project; the referenced Part
-- must be an assembly in the same organization and project. Liveness ("the
-- root is not soft-deleted", "the root is not the child of a live usage") is
-- held by the triggers below, which see every write path.

create table public.project_product_roots (
  project_id uuid primary key,
  org_id uuid not null,
  root_part_id uuid not null,
  root_kind text generated always as ('assembly'::text) stored,
  created_by uuid,
  created_at timestamptz not null default now(),

  constraint project_product_roots_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,

  constraint project_product_roots_project_fkey
    foreign key (org_id, project_id) references public.projects (org_id, id)
    on delete cascade,

  -- Cascade matches the erasure kernels: outside erasure a root Part can only
  -- be soft-deleted, and the liveness trigger refuses that while this row
  -- exists.
  constraint project_product_roots_root_is_assembly_fkey
    foreign key (org_id, root_part_id, project_id, root_kind)
    references public.parts (org_id, id, project_id, kind) on delete cascade,

  constraint project_product_roots_created_by_fkey
    foreign key (created_by) references auth.users (id) on delete set null
);

comment on table public.project_product_roots is
  'The explicit Product Structure root of a project: exactly one live Assembly definition, distinct from unplaced definitions.';

create index project_product_roots_org_root_idx
  on public.project_product_roots (org_id, root_part_id);

-- Insert and read only. The root of a project never changes while the project
-- exists, so update is withheld entirely; deletion belongs to the erasure
-- kernels, which run as the function owner.
grant select on public.project_product_roots to app_runtime;
grant select, insert on public.project_product_roots to app_request_executor;

-- ---------------------------------------------------------------------------
-- Assembly usages: one row per physical placement.
-- ---------------------------------------------------------------------------

create table public.assembly_usages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  parent_assembly_part_id uuid not null,
  parent_kind text generated always as ('assembly'::text) stored,
  child_part_id uuid not null,
  occurrence_name text,
  reference_designator text,
  local_transform double precision[] not null
    default array[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]::double precision[],
  sort_order integer not null default 0,
  row_version integer not null default 1,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  retired_at timestamptz,
  retired_by uuid,

  constraint assembly_usages_org_id_id_key unique (org_id, id),
  constraint assembly_usages_org_id_id_project_id_key
    unique (org_id, id, project_id),

  constraint assembly_usages_not_self
    check (parent_assembly_part_id <> child_part_id),

  constraint assembly_usages_transform_valid
    check (private.product_structure_transform_is_valid(local_transform)),

  constraint assembly_usages_row_version_positive check (row_version > 0),

  constraint assembly_usages_retirement_consistent
    check (retired_by is null or retired_at is not null),

  constraint assembly_usages_occurrence_name_not_blank
    check (occurrence_name is null or btrim(occurrence_name) <> ''),

  constraint assembly_usages_reference_designator_not_blank
    check (reference_designator is null or btrim(reference_designator) <> ''),

  constraint assembly_usages_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,

  constraint assembly_usages_project_fkey
    foreign key (org_id, project_id) references public.projects (org_id, id)
    on delete cascade,

  -- Cascade, like `revision_children`'s parent pin: a usage row is part of its
  -- parent Assembly's composition history and goes when that history goes.
  -- Outside the erasure kernels a Part with live usages cannot even be
  -- soft-deleted (trigger below), so this action only ever fires under erasure.
  constraint assembly_usages_parent_is_assembly_fkey
    foreign key (org_id, parent_assembly_part_id, project_id, parent_kind)
    references public.parts (org_id, id, project_id, kind) on delete cascade,

  -- Restrict, like `revision_children`'s child pin: a definition that usage
  -- history references can only leave through soft deletion or the erasure
  -- kernels, which clear these rows first.
  constraint assembly_usages_child_same_project_fkey
    foreign key (org_id, child_part_id, project_id)
    references public.parts (org_id, id, project_id) on delete restrict,

  constraint assembly_usages_created_by_fkey
    foreign key (created_by) references auth.users (id) on delete set null,

  constraint assembly_usages_retired_by_fkey
    foreign key (retired_by) references auth.users (id) on delete set null
);

comment on table public.assembly_usages is
  'One direct physical placement of a child definition inside an Assembly definition. Repeated parent/child pairs are valid; quantity is the count of live usages, never a stored scalar.';
comment on column public.assembly_usages.local_transform is
  'Sixteen finite doubles, row-major 4x4, parent-local. Defaults to identity.';
comment on column public.assembly_usages.row_version is
  'Optimistic concurrency: every successful mutation, including retirement, advances it by exactly one. The one exception is the auth.users ON DELETE SET NULL referential action clearing audit columns, which mutates no placement fact.';
comment on column public.assembly_usages.sort_order is
  'Placement-creation sequence within the parent during the compatibility phase — NOT the served order, which the legacy tree still derives from definition names. Becomes the authoritative display order only when the command-cutover change serves it and its reorder command writes it deliberately.';
comment on column public.assembly_usages.retired_at is
  'Removal retires a usage instead of deleting it; a later re-add allocates a new usage ID. Retired rows anchor history.';

-- There is deliberately NO unique (parent, child): parallel usages are
-- separate physical placements with separate identities.

-- A non-null reference designator is unique among *live* siblings after
-- trim/case normalization. Retired rows release their designator.
create unique index assembly_usages_live_sibling_designator_idx
  on public.assembly_usages (parent_assembly_part_id, lower(btrim(reference_designator)))
  where retired_at is null and reference_designator is not null;

-- Live direct children of an assembly, in order, with the child id covered.
create index assembly_usages_live_children_idx
  on public.assembly_usages (org_id, parent_assembly_part_id, sort_order, id)
  include (child_part_id)
  where retired_at is null;

-- Live incoming uses of a definition ("where used", cardinality gate).
create index assembly_usages_live_incoming_idx
  on public.assembly_usages (org_id, child_part_id)
  include (parent_assembly_part_id)
  where retired_at is null;

-- Full (non-partial) foreign-key sources: referential checks must also see
-- retired rows.
create index assembly_usages_child_part_idx
  on public.assembly_usages (org_id, child_part_id, project_id);

create index assembly_usages_parent_part_idx
  on public.assembly_usages (org_id, parent_assembly_part_id);

-- Per-project reconciliation, live and historical.
create index assembly_usages_project_idx
  on public.assembly_usages (org_id, project_id);

grant select on public.assembly_usages to app_runtime;
grant select, insert, update on public.assembly_usages to app_request_executor;

-- ---------------------------------------------------------------------------
-- Immutable usage snapshots: what an Assembly release pinned, per placement.
-- ---------------------------------------------------------------------------
--
-- `revision_children` pins (child, child release); this pins the *placement* —
-- usage identity, exact child release, and every revision-significant
-- placement field observed at freeze time. Historical reads never join the
-- mutable `assembly_usages` row. Insert and read only, exactly like
-- `revision_children`: withholding update/delete is a cheaper guarantee than
-- a trigger.

create table public.assembly_revision_usages (
  org_id uuid not null,
  project_id uuid not null,
  release_node_id uuid not null,
  usage_id uuid not null,
  parent_assembly_part_id uuid not null,
  child_part_id uuid not null,
  child_release_node_id uuid not null,
  occurrence_name text,
  reference_designator text,
  local_transform double precision[] not null,
  sort_order integer not null,
  usage_row_version integer not null,
  created_at timestamptz not null default now(),
  release_node_kind text generated always as ('release'::text) stored,
  parent_kind text generated always as ('assembly'::text) stored,
  child_release_kind text generated always as ('release'::text) stored,

  constraint assembly_revision_usages_pkey
    primary key (release_node_id, usage_id),

  constraint assembly_revision_usages_child_is_not_parent
    check (child_part_id <> parent_assembly_part_id),

  constraint assembly_revision_usages_transform_valid
    check (private.product_structure_transform_is_valid(local_transform)),

  constraint assembly_revision_usages_usage_row_version_positive
    check (usage_row_version > 0),

  constraint assembly_revision_usages_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,

  constraint assembly_revision_usages_project_fkey
    foreign key (org_id, project_id) references public.projects (org_id, id)
    on delete cascade,

  -- These snapshots belong to the parent's own history, exactly like
  -- `revision_children`: they go when the release, the parent definition, or
  -- the usage row itself is erased. The project column rides on the usage and
  -- parent foreign keys, so a snapshot can never straddle two projects and
  -- project deletion can clear it by its own key.
  constraint assembly_revision_usages_release_node_fkey
    foreign key (release_node_id, parent_assembly_part_id, release_node_kind)
    references public.nodes (id, part_id, kind) on delete cascade,

  constraint assembly_revision_usages_parent_is_assembly_fkey
    foreign key (org_id, parent_assembly_part_id, project_id, parent_kind)
    references public.parts (org_id, id, project_id, kind) on delete cascade,

  constraint assembly_revision_usages_usage_fkey
    foreign key (org_id, usage_id, project_id)
    references public.assembly_usages (org_id, id, project_id) on delete cascade,

  -- Restrict, not cascade: a hard delete of a pinned child definition would
  -- rewrite history retroactively. Soft delete is the only way out; the
  -- erasure kernels clear snapshots first.
  constraint assembly_revision_usages_child_part_fkey
    foreign key (org_id, child_part_id)
    references public.parts (org_id, id) on delete restrict,

  constraint assembly_revision_usages_child_release_fkey
    foreign key (child_release_node_id, child_part_id, child_release_kind)
    references public.nodes (id, part_id, kind)
);

comment on table public.assembly_revision_usages is
  'The complete immutable placement snapshot pinned by an Assembly release: one row per (release, usage), including the exact child release and every revision-significant placement field observed when frozen.';

create index assembly_revision_usages_org_release_idx
  on public.assembly_revision_usages (org_id, release_node_id);

create index assembly_revision_usages_org_child_idx
  on public.assembly_revision_usages (org_id, child_part_id, child_release_node_id);

create index assembly_revision_usages_usage_idx
  on public.assembly_revision_usages (org_id, usage_id);

create index assembly_revision_usages_parent_idx
  on public.assembly_revision_usages (org_id, parent_assembly_part_id);

create index assembly_revision_usages_child_release_idx
  on public.assembly_revision_usages (child_release_node_id);

create index assembly_revision_usages_project_idx
  on public.assembly_revision_usages (org_id, project_id);

grant select on public.assembly_revision_usages to app_runtime;
grant select, insert on public.assembly_revision_usages to app_request_executor;

-- ---------------------------------------------------------------------------
-- Backfill receipts: one durable, idempotent record per project.
-- ---------------------------------------------------------------------------
--
-- A retry has to be able to prove whether it is replaying the same source. The
-- receipt stores the algorithm version, source and result fingerprints, and
-- reconciliation counts; a changed source is reconciled under the project's
-- product-structure lock and the receipt is updated, never duplicated.

create table public.product_structure_backfill_receipts (
  project_id uuid primary key,
  org_id uuid not null,
  algorithm_version integer not null,
  source_fingerprint text not null,
  result_fingerprint text not null,
  root_part_id uuid not null,
  live_usage_count integer not null,
  history_usage_count integer not null,
  snapshot_count integer not null,
  legacy_pin_count integer not null,
  completed_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint product_structure_backfill_receipts_algorithm_positive
    check (algorithm_version > 0),

  constraint product_structure_backfill_receipts_counts_nonnegative
    check (
      live_usage_count >= 0 and history_usage_count >= 0
      and snapshot_count >= 0 and legacy_pin_count >= 0
    ),

  constraint product_structure_backfill_receipts_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,

  constraint product_structure_backfill_receipts_project_fkey
    foreign key (org_id, project_id) references public.projects (org_id, id)
    on delete cascade,

  constraint product_structure_backfill_receipts_root_fkey
    foreign key (org_id, root_part_id) references public.parts (org_id, id)
    on delete cascade
);

comment on table public.product_structure_backfill_receipts is
  'Idempotent per-project Product Structure backfill receipts: algorithm version, source/result fingerprints, and reconciliation counts.';

create index product_structure_backfill_receipts_root_idx
  on public.product_structure_backfill_receipts (org_id, root_part_id);

-- Read-only for both runtime roles: the receipt is a rollout gate written
-- exclusively by the privileged operational backfill path, never by a request.
grant select on public.product_structure_backfill_receipts to app_runtime;
grant select on public.product_structure_backfill_receipts
  to app_request_executor;

-- ---------------------------------------------------------------------------
-- Live-graph invariants: locked, validated after the statement, terminating.
-- ---------------------------------------------------------------------------
--
-- Unlike `enforce_part_tree_acyclic`, the lock is taken on INSERT too. A fresh
-- `parts` row cannot be anyone's ancestor, but a fresh *usage* connects two
-- pre-existing definitions, so concurrent `A -> B` and `B -> A` inserts would
-- each validate against the other's pre-state and commit a cycle. AFTER, not
-- BEFORE, for the same reason its sibling moved: a BEFORE row trigger cannot
-- see rows inserted earlier in the same statement. The recursive walk uses
-- UNION so a malformed graph terminates instead of spinning.

create function private.enforce_assembly_usage_graph()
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
      and endpoint.deleted_at is not null
  ) then
    raise check_violation using
      message = 'A live usage must connect live definitions',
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

create trigger "02_assembly_usage_graph"
after insert or update of parent_assembly_part_id, child_part_id, retired_at
on public.assembly_usages
for each row execute function private.enforce_assembly_usage_graph();

-- Every mutation consumes and advances the row version — including retirement.
-- Held in a trigger rather than left to the application so audit history and
-- snapshot `usage_row_version` references cannot silently skip a state. The
-- one carve-out is the `auth.users` ON DELETE SET NULL referential action:
-- clearing `created_by`/`retired_by` erases an account, not a placement fact,
-- and refusing it would make user deletion impossible for anyone who ever
-- touched a usage.

create function private.enforce_assembly_usage_row_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.row_version is distinct from old.row_version + 1 then
    if new.row_version = old.row_version
      and (new.created_by is null or new.created_by = old.created_by)
      and (new.retired_by is null or new.retired_by = old.retired_by)
      and (new.created_by is distinct from old.created_by
        or new.retired_by is distinct from old.retired_by)
      -- `parent_kind` is a stored generated column, which a BEFORE trigger
      -- sees as not-yet-computed on NEW; it cannot change, so it is excluded
      -- alongside the audit columns.
      and to_jsonb(new) - 'created_by' - 'retired_by' - 'parent_kind'
        = to_jsonb(old) - 'created_by' - 'retired_by' - 'parent_kind'
    then
      return new;
    end if;
    raise check_violation using
      message = 'A usage mutation must advance row_version by exactly one',
      constraint = 'assembly_usages_row_version_advances';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_assembly_usage_row_version()
from public, anon, authenticated;

create trigger "03_assembly_usage_row_version"
before update on public.assembly_usages
for each row execute function private.enforce_assembly_usage_row_version();

create trigger set_assembly_usages_updated_at
before update on public.assembly_usages
for each row execute function set_updated_at();

create trigger set_product_structure_backfill_receipts_updated_at
before update on public.product_structure_backfill_receipts
for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- Parts stay live while the structure references them.
-- ---------------------------------------------------------------------------
--
-- A soft-deleted Part referenced by a live usage would corrupt the graph
-- invariant "live usages connect live definitions", and a soft-deleted root
-- would orphan the whole tree. Writers retire usages before soft-deleting the
-- definition; this trigger is what makes forgetting that impossible.

create function private.enforce_parts_product_structure_liveness()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.deleted_at is not null or new.deleted_at is null then
    return null;
  end if;

  -- The same project lock the usage-graph trigger takes. Without it a
  -- soft-delete and a concurrent first placement of the same definition each
  -- validate against the other's pre-state and both commit — leaving a live
  -- usage pointing at a deleted definition. The two guards defend one
  -- invariant from opposite sides, so they must serialize on one lock.
  perform pg_advisory_xact_lock(
    hashtextextended('product-structure:' || new.project_id::text, 0)
  );

  if exists (
    select 1
    from public.project_product_roots as root
    where root.org_id = new.org_id
      and root.root_part_id = new.id
  ) then
    raise check_violation using
      message = 'The Product Structure root cannot be deleted',
      constraint = 'parts_product_structure_liveness';
  end if;

  if exists (
    select 1
    from public.assembly_usages as live
    where live.org_id = new.org_id
      and live.retired_at is null
      and (live.parent_assembly_part_id = new.id or live.child_part_id = new.id)
  ) then
    raise check_violation using
      message = 'A definition referenced by a live usage cannot be deleted',
      constraint = 'parts_product_structure_liveness';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_parts_product_structure_liveness()
from public, anon, authenticated;

create trigger "03_product_structure_liveness"
after update of deleted_at on public.parts
for each row execute function private.enforce_parts_product_structure_liveness();

-- ---------------------------------------------------------------------------
-- The root association itself is validated, not merely shaped.
-- ---------------------------------------------------------------------------
--
-- The composite foreign key proves the root is a same-project Assembly, but
-- only a trigger can prove it is live and is not already the child of a live
-- usage — and with SELECT+INSERT-only grants a wrong root row could never be
-- corrected by the application, so it must be impossible to write.

create function private.enforce_project_product_root()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(
    hashtextextended('product-structure:' || new.project_id::text, 0)
  );

  if exists (
    select 1
    from public.parts as root
    where root.org_id = new.org_id
      and root.id = new.root_part_id
      and root.deleted_at is not null
  ) then
    raise check_violation using
      message = 'The Product Structure root must be a live Assembly',
      constraint = 'project_product_roots_root_live';
  end if;

  if exists (
    select 1
    from public.assembly_usages as live
    where live.org_id = new.org_id
      and live.child_part_id = new.root_part_id
      and live.retired_at is null
  ) then
    raise check_violation using
      message = 'The Product Structure root cannot be the child of a live usage',
      constraint = 'project_product_roots_root_not_child';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_project_product_root()
from public, anon, authenticated;

create trigger "02_project_product_root_valid"
after insert or update of root_part_id on public.project_product_roots
for each row execute function private.enforce_project_product_root();

-- ---------------------------------------------------------------------------
-- Tenancy: the standard trio of policies and pair of guards, on all four.
-- ---------------------------------------------------------------------------

alter table public.project_product_roots enable row level security;
alter table public.project_product_roots force row level security;
alter table public.assembly_usages enable row level security;
alter table public.assembly_usages force row level security;
alter table public.assembly_revision_usages enable row level security;
alter table public.assembly_revision_usages force row level security;
alter table public.product_structure_backfill_receipts enable row level security;
alter table public.product_structure_backfill_receipts force row level security;

create policy backend_tenant_access_v1 on public.project_product_roots
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.project_product_roots as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.project_product_roots as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(project_product_roots.org_id)))
  with check ((select private.organization_is_operational(project_product_roots.org_id)));

create policy backend_tenant_access_v1 on public.assembly_usages
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.assembly_usages as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.assembly_usages as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(assembly_usages.org_id)))
  with check ((select private.organization_is_operational(assembly_usages.org_id)));

create policy backend_tenant_access_v1 on public.assembly_revision_usages
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.assembly_revision_usages as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.assembly_revision_usages as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(assembly_revision_usages.org_id)))
  with check ((select private.organization_is_operational(assembly_revision_usages.org_id)));

create policy backend_tenant_access_v1 on public.product_structure_backfill_receipts
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.product_structure_backfill_receipts as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.product_structure_backfill_receipts as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(product_structure_backfill_receipts.org_id)))
  with check ((select private.organization_is_operational(product_structure_backfill_receipts.org_id)));

create trigger "00_tenant_org_guard"
before insert or update on public.project_product_roots
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.project_product_roots
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.assembly_usages
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.assembly_usages
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.assembly_revision_usages
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.assembly_revision_usages
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.product_structure_backfill_receipts
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.product_structure_backfill_receipts
for each row execute function private.enforce_current_tenant_write();

-- ---------------------------------------------------------------------------
-- Project deletion clears the foundation rows it is about to orphan.
-- ---------------------------------------------------------------------------
--
-- Same reason `revision_children` is cleared up front: the RESTRICT child
-- references exist so history can never be hard-deleted piecemeal, and project
-- deletion is the one operation that legitimately removes the history too.
-- Replacing the kernel rather than editing 20260727150000 in place, which is
-- append-only.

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
      -- and backfill receipt are cleared in dependency order first.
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
