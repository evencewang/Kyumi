-- Moving a Part between Assemblies, or removing one, changes what two
-- Assemblies contain at once. Both halves have to land together or neither
-- does, and both flow modes get an audit record — a fast restructure is still
-- one operation linking the two Revisions it produced, not two unrelated bumps
-- somebody has to correlate later.
--
-- Everything here is shape and invariant. Deciding *whether* a move is legal —
-- is the destination beneath the target, does the Assembly still hold children
-- — is a tree walk, and it lives in `app/services/part_tree/structural.py`.
-- The one thing an application check genuinely cannot hold is already shipped:
-- `private.enforce_part_tree_acyclic` walks the ancestors *and* takes the
-- per-project advisory lock inside the trigger, on every parent change, so two
-- concurrent moves cannot each validate against the other's pre-state and no
-- writer can forget to ask.

-- ---------------------------------------------------------------------------
-- Why a Revision advanced: the fourth reason, with the code that writes it.
-- ---------------------------------------------------------------------------
--
-- `baseline`, `checkin` and `freeze` shipped in change 03 because each had a
-- writer. `structural` gets added here, and not before, for the same reason: a
-- permitted value nothing produces is a state every reader has to handle and
-- can never see.

alter table public.nodes drop constraint nodes_release_reason_valid;

alter table public.nodes
  add constraint nodes_release_reason_valid check (
    release_reason is null
    or release_reason in ('baseline', 'checkin', 'freeze', 'structural')
  );

-- ---------------------------------------------------------------------------
-- The operation.
-- ---------------------------------------------------------------------------

create table public.structural_operations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  kind text not null,
  target_part_id uuid not null,
  source_parent_id uuid not null,
  destination_parent_id uuid,
  state text not null default 'pending',
  created_by uuid not null,
  created_at timestamptz not null default now(),
  executed_at timestamptz,
  source_release_node_id uuid,
  destination_release_node_id uuid,

  constraint structural_operations_org_id_id_key unique (org_id, id),

  constraint structural_operations_kind_valid
    check (kind in ('move', 'delete')),

  constraint structural_operations_state_valid
    check (state in ('pending', 'executed', 'cancelled')),

  -- A delete is a move with nowhere to go. Keeping the destination null rather
  -- than inventing a sentinel is what lets one table answer both, and the
  -- CHECK is what stops a move losing its other half.
  constraint structural_operations_destination_matches_kind check (
    (kind = 'move' and destination_parent_id is not null
      and destination_parent_id <> source_parent_id)
    or (kind = 'delete' and destination_parent_id is null)
  ),

  constraint structural_operations_target_is_not_its_parent
    check (target_part_id <> source_parent_id
      and (destination_parent_id is null or target_part_id <> destination_parent_id)),

  -- Executed means the rows moved. The Revisions it produced are the evidence,
  -- and a `pending` row that already names them would be lying about what has
  -- happened.
  constraint structural_operations_execution_consistent check (
    (state = 'executed' and executed_at is not null
      and source_release_node_id is not null
      and (kind = 'delete' or destination_release_node_id is not null))
    or (state <> 'executed' and executed_at is null
      and source_release_node_id is null
      and destination_release_node_id is null)
  ),

  constraint structural_operations_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,

  constraint structural_operations_project_fkey
    foreign key (org_id, project_id) references public.projects (org_id, id)
    on delete cascade,

  constraint structural_operations_target_fkey
    foreign key (org_id, target_part_id) references public.parts (org_id, id)
    on delete cascade,

  constraint structural_operations_source_fkey
    foreign key (org_id, source_parent_id) references public.parts (org_id, id)
    on delete cascade,

  constraint structural_operations_destination_fkey
    foreign key (org_id, destination_parent_id) references public.parts (org_id, id)
    on delete cascade,

  -- The evidence, held to the same standard as everything else here. These two
  -- columns are the whole reason the table outlives the operation: they are the
  -- link from "this move happened" to the two Revisions that record it, and an
  -- unenforced link is one that can point at a node that never existed or has
  -- since been removed. `on delete cascade` matches every other reference in
  -- this table — if the Revision is gone the audit row is describing nothing.
  constraint structural_operations_source_release_fkey
    foreign key (source_release_node_id) references public.nodes (id)
    on delete cascade,

  constraint structural_operations_destination_release_fkey
    foreign key (destination_release_node_id) references public.nodes (id)
    on delete cascade
);

comment on table public.structural_operations is
  'One move or delete, in either flow mode, linking the Revisions of the two Assemblies it changed.';

-- One at a time per target. Two pending moves of the same Part would each be
-- approved against a different source parent, and whichever executed second
-- would move it from somewhere it no longer was.
create unique index structural_operations_one_pending_per_target_idx
  on public.structural_operations (target_part_id)
  where state = 'pending';

create index structural_operations_org_target_idx
  on public.structural_operations (org_id, target_part_id);

create index structural_operations_open_idx
  on public.structural_operations (org_id, project_id)
  where state <> 'executed';

-- ---------------------------------------------------------------------------
-- The Changes that authorize it.
-- ---------------------------------------------------------------------------
--
-- Governed mode pairs the operation with a Change on each affected Assembly —
-- two for a move, one for a delete — and executes only once both are approved.
-- Fast mode writes none: there is nothing to approve, and the operation row is
-- born `executed`.

alter table public.nodes
  add column structural_operation_id uuid
    references public.structural_operations (id) on delete cascade;

comment on column public.nodes.structural_operation_id is
  'Set on the Change nodes that authorize a governed move or delete. Both must be approved before it executes.';

create index nodes_structural_operation_idx
  on public.nodes (structural_operation_id)
  where structural_operation_id is not null;

-- Only a Change authorizes anything. A release carrying this would claim to be
-- an approval of the operation rather than its result.
alter table public.nodes
  add constraint nodes_structural_operation_is_a_change check (
    structural_operation_id is null or kind = 'change'
  );

grant select on public.structural_operations to app_runtime;
grant select, insert, update on public.structural_operations
  to app_request_executor;

alter table public.structural_operations enable row level security;
alter table public.structural_operations force row level security;

create policy backend_tenant_access_v1 on public.structural_operations
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.structural_operations as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.structural_operations as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(structural_operations.org_id)))
  with check ((select private.organization_is_operational(structural_operations.org_id)));

create trigger "00_tenant_org_guard"
before insert or update on public.structural_operations
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.structural_operations
for each row execute function private.enforce_current_tenant_write();
