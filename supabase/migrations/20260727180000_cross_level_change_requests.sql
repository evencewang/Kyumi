-- Work is authorized on an Assembly and performed at the leaves beneath it.
-- The link between the two is a stored relation, never free text, so both
-- directions are queryable: "what does this Change Request authorize" and
-- "which Change Request authorized this revision".
--
-- Node -> node, not node -> Part. An item-keyed link cannot answer the second
-- question once a leaf has had two Change Requests: both would point at the
-- same `child_part_id` and neither would say which revision came from which.
--
-- Everything here is shape. *Which* leaves a Change Request may authorize is a
-- walk down the tree, and that walk already exists once, in Python
-- (`app/services/part_tree/cross_level.authorization_targets`). Encoding it a
-- second time as a trigger would be two implementations of one rule that must
-- agree — and unlike a cycle, a link to a Part outside the subtree is a
-- rejected command, not a corrupted tree. The acyclic guard stays the
-- exception because a cycle breaks everything that walks the tree.

-- ---------------------------------------------------------------------------
-- The link.
-- ---------------------------------------------------------------------------
--
-- The generated constant columns turn ordinary composite foreign keys into
-- proofs of shape:
--
--   * `assembly_cr_node_id` is a *change* node, and it hangs off
--     `assembly_part_id`, which is an *assembly*;
--   * `child_part_id` is a leaf, never an Assembly — approving the Assembly's
--     request creates a change node the engineer checks out, and an Assembly
--     has no fileset to check out;
--   * `child_cr_node_id`, once authorization fills it in, is a change node
--     belonging to that same leaf.
--
-- `assembly_part_id` is derivable from the node, and carried anyway for the
-- same reason `revision_children.parent_part_id` is: without it the "hangs off
-- an assembly" half of the invariant has nowhere to attach, and a link row
-- naming a *leaf's* change node as its assembly side would store cleanly.

create table public.change_request_links (
  org_id uuid not null,
  assembly_cr_node_id uuid not null,
  assembly_part_id uuid not null,
  child_part_id uuid not null,
  child_cr_node_id uuid,
  created_at timestamptz not null default now(),
  assembly_cr_kind text generated always as ('change'::text) stored,
  assembly_part_kind text generated always as ('assembly'::text) stored,
  child_part_kind text generated always as ('part'::text) stored,
  child_cr_kind text generated always as ('change'::text) stored,

  constraint change_request_links_pkey
    primary key (assembly_cr_node_id, child_part_id),

  constraint change_request_links_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,

  constraint change_request_links_assembly_is_assembly_fkey
    foreign key (org_id, assembly_part_id, assembly_part_kind)
    references public.parts (org_id, id, kind) on delete cascade,

  constraint change_request_links_assembly_cr_fkey
    foreign key (assembly_cr_node_id, assembly_part_id, assembly_cr_kind)
    references public.nodes (id, part_id, kind) on delete cascade,

  constraint change_request_links_child_is_leaf_fkey
    foreign key (org_id, child_part_id, child_part_kind)
    references public.parts (org_id, id, kind) on delete cascade,

  -- MATCH SIMPLE, so this is simply not checked while `child_cr_node_id` is
  -- null — which is the whole point: a link exists from selection onward and
  -- only names a node once the Assembly's request is approved.
  constraint change_request_links_child_cr_fkey
    foreign key (child_cr_node_id, child_part_id, child_cr_kind)
    references public.nodes (id, part_id, kind) on delete cascade,

  constraint change_request_links_child_is_not_the_assembly
    check (child_part_id <> assembly_part_id)
);

comment on table public.change_request_links is
  'Which leaves an Assembly Change Request authorizes, and the leaf change node each one got. Approval flows down; completion flows up.';

comment on column public.change_request_links.child_cr_node_id is
  'The leaf''s own change node. Null from selection until the Assembly request is approved and authorization creates it.';

-- One authorizing request per leaf change node, so "which Change Request
-- authorized this revision" has exactly one answer. Partial because the column
-- is null until authorization, and a plain unique constraint would let every
-- unauthorized row through while pretending to guard something.
create unique index change_request_links_child_cr_node_idx
  on public.change_request_links (child_cr_node_id)
  where child_cr_node_id is not null;

create index change_request_links_org_assembly_idx
  on public.change_request_links (org_id, assembly_cr_node_id);

create index change_request_links_org_child_idx
  on public.change_request_links (org_id, child_part_id);

grant select on public.change_request_links to app_runtime;
grant select, insert, update, delete on public.change_request_links
  to app_request_executor;

alter table public.change_request_links enable row level security;
alter table public.change_request_links force row level security;

create policy backend_tenant_access_v1 on public.change_request_links
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_org_wall_v1 on public.change_request_links as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create policy tenant_lifecycle_wall_v1 on public.change_request_links as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(change_request_links.org_id)))
  with check ((select private.organization_is_operational(change_request_links.org_id)));

create trigger "00_tenant_org_guard"
before insert or update on public.change_request_links
for each row execute function private.enforce_tenant_identity();

create trigger "01_current_tenant_write_guard"
before insert or update on public.change_request_links
for each row execute function private.enforce_current_tenant_write();
