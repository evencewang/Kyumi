-- Product Structure reuse cutover: one irreversible compatibility boundary.
--
-- The normalized Product Structure is a DAG of Part definitions connected by
-- Assembly Usage occurrences. The legacy `parts.parent_part_id` projection can
-- describe at most one parent, so it remains authoritative only until a
-- project first places one definition more than once. That first graph-only
-- operation latches the project permanently: normalized usages become the
-- sole structural authority, while legacy parent and revision-pin data stay
-- frozen as diagnostics for rollback investigation and historical support.
--
-- A future structured-STEP importer uses this same boundary. It can create
-- definitions and usages in one executor transaction, latch before the first
-- repeated usage, and insert the completed operation envelope later in that
-- transaction. No importer-specific schema path is needed.

-- ---------------------------------------------------------------------------
-- Operation ownership is tenant/project scoped all the way through.
-- ---------------------------------------------------------------------------

alter table public.product_structure_operations
  add constraint product_structure_operations_id_org_project_key
  unique (id, org_id, project_id);

-- The original child references proved operation identity but independently
-- trusted the child's org/project columns. Replace them with composite
-- references so no privileged or out-of-band writer can attach a child row to
-- an operation owned by another tenant or project. Header deletion still owns
-- and erases its immutable children.
alter table public.product_structure_operation_items
  drop constraint if exists product_structure_operation_items_operation_id_fkey,
  add constraint product_structure_operation_items_operation_scope_fkey
    foreign key (operation_id, org_id, project_id)
    references public.product_structure_operations (id, org_id, project_id)
    on delete cascade;

alter table public.product_structure_operation_parents
  drop constraint if exists product_structure_operation_parents_operation_id_fkey,
  add constraint product_structure_operation_parents_operation_scope_fkey
    foreign key (operation_id, org_id, project_id)
    references public.product_structure_operations (id, org_id, project_id)
    on delete cascade;

-- ---------------------------------------------------------------------------
-- One paired, irreversible latch on the explicit project root.
-- ---------------------------------------------------------------------------

alter table public.project_product_roots
  add column compatibility_latched_at timestamptz,
  add column compatibility_latched_by_operation_id uuid,
  add constraint project_product_roots_compatibility_latch_paired
    check (
      (compatibility_latched_at is null) =
      (compatibility_latched_by_operation_id is null)
    ),
  add constraint project_product_roots_compatibility_operation_fkey
    foreign key (compatibility_latched_by_operation_id, org_id, project_id)
    references public.product_structure_operations (id, org_id, project_id)
    on delete no action
    deferrable initially deferred;

comment on column public.project_product_roots.compatibility_latched_at is
  'Non-null means this project crossed the irreversible normalized-only Product Structure boundary. The legacy parent tree and revision pins are diagnostics from that point onward.';

comment on column public.project_product_roots.compatibility_latched_by_operation_id is
  'The completed, tenant-scoped Product Structure operation that first required graph-only structure semantics.';

-- The deferred latch reference permits the existing project-erasure transaction
-- to delete operation headers before the explicit root. NO ACTION validates at
-- commit, after both rows are gone; SET NULL or CASCADE would make the latch
-- clearable and would destroy the audit meaning of the surviving root row.

create index project_product_roots_compatibility_latched_idx
  on public.project_product_roots (org_id, compatibility_latched_at, project_id)
  where compatibility_latched_at is not null;

-- Existing FORCE RLS and the root table's standard tenant policies cover the
-- new columns. Browser roles receive no new privilege. Only the request
-- executor can perform the one legal null -> paired-value transition.
grant update (compatibility_latched_at, compatibility_latched_by_operation_id)
  on public.project_product_roots to app_request_executor;

create or replace function private.enforce_product_structure_compatibility_latch()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.compatibility_latched_at is not null
       or new.compatibility_latched_by_operation_id is not null then
      raise check_violation using
        message = 'A Product Structure root must be created before its compatibility latch is set',
        constraint = 'project_product_roots_compatibility_latch_insert_unset';
    end if;
    return new;
  end if;

  if new.compatibility_latched_at is not distinct from old.compatibility_latched_at
     and new.compatibility_latched_by_operation_id
       is not distinct from old.compatibility_latched_by_operation_id then
    return new;
  end if;

  -- This lock is the boundary shared with every Assembly Usage mutation. It
  -- prevents a second usage from racing a latch transition and observing the
  -- wrong compatibility mode.
  perform pg_advisory_xact_lock(
    hashtextextended('product-structure:' || new.project_id::text, 0)
  );

  if old.compatibility_latched_at is not null
     or old.compatibility_latched_by_operation_id is not null then
    raise check_violation using
      message = 'A Product Structure compatibility latch is immutable',
      constraint = 'project_product_roots_compatibility_latch_immutable';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_product_structure_compatibility_latch()
from public, anon, authenticated;

create trigger "04_product_structure_compatibility_latch"
before insert or update of compatibility_latched_at, compatibility_latched_by_operation_id
on public.project_product_roots
for each row
execute function private.enforce_product_structure_compatibility_latch();

-- The composite FK may resolve to an existing pending envelope, so validate
-- the semantic half of the reference at transaction end too. Deferral is
-- deliberate: a fast executor must latch before it inserts the second usage,
-- then may insert its directly-completed envelope later in the same atomic
-- transaction. A pending operation can never become the durable latch owner.
create or replace function private.enforce_compatibility_latch_completed_operation()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_operation_state text;
  v_operation_completed_at timestamptz;
begin
  -- The append-only latch remains valid after multiplicity is later removed.
  -- Validate the semantic crossing only for the first null -> value update;
  -- ordinary epoch updates on an already-latched root must not require the
  -- project to remain non-tree-representable forever.
  if tg_op <> 'UPDATE'
     or old.compatibility_latched_by_operation_id is not null
     or new.compatibility_latched_by_operation_id is null then
    return null;
  end if;

  -- A root updated and subsequently erased in this transaction has no latch
  -- left to validate. This keeps latch-and-delete maintenance transactions
  -- compatible with the same deferred erasure semantics as the FK.
  if not exists (
    select 1
    from public.project_product_roots as current_root
    where current_root.project_id = new.project_id
      and current_root.org_id = new.org_id
      and current_root.compatibility_latched_by_operation_id =
        new.compatibility_latched_by_operation_id
  ) then
    return null;
  end if;

  -- Missing or cross-scope references belong to the deferred composite FK so
  -- callers receive its precise tenant/project constraint. This trigger adds
  -- the state, audit timestamp, and post-state predicates a foreign key cannot
  -- express.
  select operation.state, operation.completed_at
  into v_operation_state, v_operation_completed_at
  from public.product_structure_operations as operation
  where operation.id = new.compatibility_latched_by_operation_id
    and operation.org_id = new.org_id
    and operation.project_id = new.project_id;

  if not found then
    return null;
  end if;

  if v_operation_state <> 'completed'
     or v_operation_completed_at is null then
    raise check_violation using
      message = 'A Product Structure compatibility latch must reference a completed operation',
      constraint = 'project_product_roots_compatibility_operation_completed';
  end if;

  if new.compatibility_latched_at is distinct from v_operation_completed_at then
    raise check_violation using
      message = 'A Product Structure compatibility latch timestamp must match its completed operation',
      constraint = 'project_product_roots_compatibility_operation_timestamp';
  end if;

  -- This is the irreversible boundary itself. Deferring to transaction end
  -- lets the executor latch before inserting the second usage, but refuses a
  -- latch whose committed post-state is still representable by the legacy
  -- single-parent tree. Later removal of multiplicity never clears the latch.
  if not exists (
    select 1
    from public.assembly_usages as usage
    where usage.org_id = new.org_id
      and usage.project_id = new.project_id
      and usage.retired_at is null
    group by usage.child_part_id
    having count(*) > 1
  ) then
    raise check_violation using
      message = 'A Product Structure compatibility latch requires a non-tree-representable committed usage state',
      constraint = 'project_product_roots_compatibility_requires_multiplicity';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_compatibility_latch_completed_operation()
from public, anon, authenticated;

create constraint trigger "05_compatibility_latch_completed_operation"
after insert or update on public.project_product_roots
deferrable initially deferred
for each row
execute function private.enforce_compatibility_latch_completed_operation();

-- ---------------------------------------------------------------------------
-- Cardinality changes at the latch, never before it.
-- ---------------------------------------------------------------------------

drop index if exists public.assembly_usages_single_placement_idx;

-- A partial unique index cannot express "unique only while another table is
-- unlatched". The per-project advisory lock plus this AFTER trigger is the
-- equivalent race-safe backstop: pre-latch projects retain the exact old
-- single-placement invariant; latched projects may create any number of
-- distinct occurrences of one definition.
create or replace function private.enforce_pre_latch_single_placement()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.retired_at is not null then
    return null;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('product-structure:' || new.project_id::text, 0)
  );

  if exists (
    select 1
    from public.project_product_roots as root
    where root.org_id = new.org_id
      and root.project_id = new.project_id
      and root.compatibility_latched_at is not null
  ) then
    return null;
  end if;

  if exists (
    select 1
    from public.assembly_usages as other_usage
    where other_usage.org_id = new.org_id
      and other_usage.project_id = new.project_id
      and other_usage.child_part_id = new.child_part_id
      and other_usage.retired_at is null
      and other_usage.id <> new.id
  ) then
    raise check_violation using
      message = 'A definition may have only one live usage before the project compatibility latch is set',
      constraint = 'assembly_usages_pre_latch_single_placement';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_pre_latch_single_placement()
from public, anon, authenticated;

create trigger "04_pre_latch_single_placement"
after insert or update of org_id, project_id, child_part_id, retired_at
on public.assembly_usages
for each row
execute function private.enforce_pre_latch_single_placement();

-- ---------------------------------------------------------------------------
-- Freeze lossy legacy projections after graph-only semantics begin.
-- ---------------------------------------------------------------------------

-- Null stays legal for a newly created, unplaced Part definition. Any
-- non-null insert or actual parent change after latch would pretend the legacy
-- tree can represent a reusable definition, so reject it without rewriting or
-- clearing the old diagnostic value.
create or replace function private.reject_latched_legacy_parent_write()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if tg_op = 'INSERT' and new.parent_part_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.parent_part_id is not distinct from old.parent_part_id then
    return new;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('product-structure:' || new.project_id::text, 0)
  );

  if exists (
    select 1
    from public.project_product_roots as root
    where root.org_id = new.org_id
      and root.project_id = new.project_id
      and root.compatibility_latched_at is not null
  ) then
    raise check_violation using
      message = 'Legacy Part parent diagnostics are frozen after the Product Structure compatibility latch',
      constraint = 'parts_legacy_parent_frozen_after_latch';
  end if;

  return new;
end;
$$;

revoke all on function private.reject_latched_legacy_parent_write()
from public, anon, authenticated;

create trigger "02_compatibility_legacy_parent_guard"
before insert or update of parent_part_id on public.parts
for each row
execute function private.reject_latched_legacy_parent_write();

-- `revision_children` is the legacy definition-level pin and cannot express
-- two occurrences of the same child. Keep every existing row for historical
-- diagnosis, but reject all new or rewritten pins for a latched project. The
-- project is resolved through the parent Assembly because this legacy table
-- predates explicit project scope.
create or replace function private.reject_latched_legacy_revision_pin_write()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_project_ids uuid[];
  v_project_id uuid;
begin
  if tg_op = 'DELETE' then
    select parent.project_id
    into v_project_id
    from public.parts as parent
    where parent.org_id = old.org_id
      and parent.id = old.parent_part_id;

    -- A parent Part can disappear from statement visibility before its FK
    -- cascade reaches this row. Resolve the project through the child or the
    -- normalized mirror before deciding this is legitimate erasure; treating
    -- every missing parent as deletion previously let a direct Assembly delete
    -- erase frozen compatibility history while its project/root survived.
    if v_project_id is null then
      select child.project_id
      into v_project_id
      from public.parts as child
      where child.org_id = old.org_id
        and child.id = old.child_part_id;
    end if;

    if v_project_id is null then
      select normalized_pin.project_id
      into v_project_id
      from public.assembly_revision_usages as normalized_pin
      where normalized_pin.org_id = old.org_id
        and normalized_pin.release_node_id = old.release_node_id
        and normalized_pin.child_part_id = old.child_part_id
      order by normalized_pin.usage_id
      limit 1;
    end if;

    if v_project_id is null then
      -- Organization cascades remove their owning row first and remain valid.
      -- Every supported project erasure deletes the explicit root and pins
      -- while Part endpoints still exist. With a surviving organization and
      -- no resolvable scope, fail closed instead of silently losing an audit
      -- row whose latch status can no longer be proven.
      if exists (
        select 1 from public.organizations as organization
        where organization.id = old.org_id
      ) then
        raise check_violation using
          message = 'Legacy revision child pins cannot be erased through a missing Part endpoint',
          constraint = 'revision_children_legacy_missing_parent_frozen';
      end if;
      return old;
    end if;

    perform pg_advisory_xact_lock(
      hashtextextended('product-structure:' || v_project_id::text, 0)
    );

    -- The project erasure kernel deliberately removes the explicit root
    -- before revision pins. Organization/project cascades make their owning
    -- row disappear first. Those are the only delete shapes retained here;
    -- a direct delete while the live latched project still exists is refused.
    if not exists (
      select 1 from public.organizations as organization
      where organization.id = old.org_id
    ) or not exists (
      select 1 from public.projects as project
      where project.org_id = old.org_id
        and project.id = v_project_id
    ) or not exists (
      select 1 from public.project_product_roots as root
      where root.org_id = old.org_id
        and root.project_id = v_project_id
    ) then
      return old;
    end if;

    if exists (
      select 1
      from public.project_product_roots as root
      where root.org_id = old.org_id
        and root.project_id = v_project_id
        and root.compatibility_latched_at is not null
    ) then
      raise check_violation using
        message = 'Legacy revision child pins cannot be deleted after the Product Structure compatibility latch',
        constraint = 'revision_children_legacy_delete_frozen_after_latch';
    end if;

    return old;
  end if;

  if tg_op = 'INSERT' then
    select array_agg(parent.project_id order by parent.project_id)
    into v_project_ids
    from public.parts as parent
    where parent.org_id = new.org_id
      and parent.id = new.parent_part_id;
  else
    select array_agg(distinct parent.project_id order by parent.project_id)
    into v_project_ids
    from public.parts as parent
    where (parent.org_id = new.org_id and parent.id = new.parent_part_id)
       or (parent.org_id = old.org_id and parent.id = old.parent_part_id);
  end if;

  foreach v_project_id in array coalesce(v_project_ids, array[]::uuid[]) loop
    perform pg_advisory_xact_lock(
      hashtextextended('product-structure:' || v_project_id::text, 0)
    );
  end loop;

  if exists (
    select 1
    from public.project_product_roots as root
    where root.project_id = any(coalesce(v_project_ids, array[]::uuid[]))
      and root.compatibility_latched_at is not null
  ) then
    raise check_violation using
      message = 'Legacy revision child pins are frozen after the Product Structure compatibility latch',
      constraint = 'revision_children_legacy_write_frozen_after_latch';
  end if;

  return new;
end;
$$;

revoke all on function private.reject_latched_legacy_revision_pin_write()
from public, anon, authenticated;

create trigger "02_compatibility_legacy_revision_pin_guard"
before insert or update on public.revision_children
for each row
execute function private.reject_latched_legacy_revision_pin_write();

create trigger "03_compatibility_legacy_revision_pin_delete_guard"
before delete on public.revision_children
for each row
execute function private.reject_latched_legacy_revision_pin_write();
