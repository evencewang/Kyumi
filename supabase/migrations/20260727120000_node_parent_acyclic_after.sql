-- `nodes_parent_acyclic` is the direct sibling of the Part-tree guard that
-- 20260727090000 moved to AFTER, and it has the same hole for the same reason:
-- a BEFORE row trigger runs before its own row exists, so an ancestor walk
-- stops one hop short of closing a cycle through it. Two nodes naming each
-- other as parent in one statement commit a cycle, and
-- `nodes_parent_same_part_fkey` is DEFERRABLE so the FK does not catch it
-- either. Reproduced against a live database before this migration:
--
--   insert into public.nodes (id, org_id, part_id, kind, parent_id, ...)
--   values (A, org, part, 'change', B, ...), (B, org, part, 'change', A, ...);
--   -- NOTICE: NODES mutual INSERT: ACCEPTED, rows=2
--
-- The repository inserts nodes one at a time, so nothing in the application
-- reaches this today. It is closed anyway: a guard that holds only against the
-- writes the application happens to make is not a guard, and leaving this one
-- weaker than its twin reads as an oversight rather than a decision.
--
-- The walk itself already uses `union`, so it terminates on a malformed graph;
-- only the timing changes.

create or replace function private.enforce_node_parent_acyclic()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.parent_id is null then
    return null;
  end if;

  if new.parent_id = new.id then
    raise check_violation using
      message = 'A Part node cannot contain itself',
      constraint = 'nodes_parent_acyclic';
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

  return null;
end;
$$;

drop trigger "nodes_parent_acyclic" on public.nodes;

create trigger "nodes_parent_acyclic"
after insert or update of id, part_id, parent_id on public.nodes
for each row execute function private.enforce_node_parent_acyclic();
