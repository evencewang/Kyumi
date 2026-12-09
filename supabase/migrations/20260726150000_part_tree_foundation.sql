-- Parts become a tree. A Part is either an `assembly` (an internal node that
-- holds children and never files) or a `part` (a leaf that holds the fileset) —
-- in CAD an assembly *is* a part, so both stay rows in `parts` and `part_id`
-- keeps its meaning everywhere.
--
-- Every project gets exactly one root assembly, structurally identical to any
-- sub-assembly and just topmost. Today's top-level Parts become its children.

-- ---------------------------------------------------------------------------
-- Kind and parent.
-- ---------------------------------------------------------------------------

alter table public.parts
  add column kind text not null default 'part',
  add column parent_part_id uuid,
  -- Constant generated columns are how the composite FKs below prove a *shape*
  -- rather than merely an identity: the parent must be an assembly, and a Part
  -- that owns file members must be a leaf.
  add column parent_kind text generated always as ('assembly'::text) stored;

alter table public.parts
  add constraint parts_kind_valid check (kind in ('part', 'assembly'));

alter table public.parts
  add constraint parts_org_id_id_kind_key unique (org_id, id, kind),
  add constraint parts_org_id_id_project_id_kind_key
    unique (org_id, id, project_id, kind);

-- ---------------------------------------------------------------------------
-- Assemblies hold neither files nor locks; leaves hold both.
-- `representative_file_id` was NOT NULL and would have rejected every assembly.
-- ---------------------------------------------------------------------------

alter table public.parts
  alter column representative_file_id drop not null;

alter table public.parts
  add constraint parts_representative_file_leaf_only check (
    (kind = 'part' and representative_file_id is not null)
    or (kind = 'assembly' and representative_file_id is null)
  ),
  add constraint parts_lock_columns_leaf_only check (
    kind = 'part'
    or num_nonnulls(
      lock_holder_id, lock_token, lock_change_id, locked_at, lock_last_activity_at
    ) = 0
  );

alter table public.part_members
  add column part_kind text generated always as ('part'::text) stored;

alter table public.part_members
  add constraint part_members_part_is_leaf_fkey
  foreign key (org_id, part_id, part_kind)
  references public.parts (org_id, id, kind) on delete cascade;

-- ---------------------------------------------------------------------------
-- One root assembly per project.
-- ---------------------------------------------------------------------------

alter table public.parts
  add constraint parts_parent_is_assembly_fkey
  foreign key (org_id, parent_part_id, project_id, parent_kind)
  references public.parts (org_id, id, project_id, kind);

create unique index parts_one_root_per_project_idx
  on public.parts (org_id, project_id)
  where parent_part_id is null;

-- The index says "at most one root". "At least one" is the restapi's job:
-- creating a root assembly, and the Revision 1 it is born at, is work, and work
-- lives in Python where it is readable, unit-testable without a database, and
-- visible in a stack trace. Both project-creation paths call the same helper —
-- `part_membership.create_project_root_assembly` — so there is one
-- implementation rather than a trigger racing a service.

-- ---------------------------------------------------------------------------
-- No cycles.
--
-- The ancestor walk alone is not enough: two concurrent reparents each validate
-- against the other's pre-state and both commit, leaving a cycle. The advisory
-- lock lives *inside* the trigger rather than in an application helper so no
-- writer can forget it, and it is taken only when a parent actually changes —
-- a fresh row cannot be anyone's ancestor, so INSERT needs only the self-check.
-- ---------------------------------------------------------------------------

create function private.enforce_part_tree_acyclic()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.parent_part_id is null then
    return new;
  end if;

  if new.parent_part_id = new.id then
    raise check_violation using
      message = 'A Part cannot contain itself',
      constraint = 'parts_parent_acyclic';
  end if;

  if tg_op = 'INSERT'
    or old.parent_part_id is not distinct from new.parent_part_id then
    return new;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('part-tree:' || new.project_id::text, 0)
  );

  if exists (
    with recursive ancestors as (
      select candidate.id, candidate.parent_part_id
      from public.parts as candidate
      where candidate.id = new.parent_part_id
      union all
      select candidate.id, candidate.parent_part_id
      from public.parts as candidate
      join ancestors on candidate.id = ancestors.parent_part_id
    )
    select 1 from ancestors where id = new.id
  ) then
    raise check_violation using
      message = 'A Part cannot descend from itself',
      constraint = 'parts_parent_acyclic';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_part_tree_acyclic()
from public, anon, authenticated;

create trigger "02_part_tree_acyclic"
before insert or update of id, parent_part_id on public.parts
for each row execute function private.enforce_part_tree_acyclic();

-- ---------------------------------------------------------------------------
-- Indexes.
-- ---------------------------------------------------------------------------

create index parts_parent_part_idx
  on public.parts (parent_part_id)
  where parent_part_id is not null;

comment on column public.parts.kind is
  'assembly = an internal node holding children and never files; part = a leaf holding the fileset. Both are Parts.';
comment on column public.parts.parent_part_id is
  'Strict single parent, acyclic. Null marks the one root assembly of a project.';
