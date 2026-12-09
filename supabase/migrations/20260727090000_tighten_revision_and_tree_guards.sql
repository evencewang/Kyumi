-- Two guards from the previous two migrations held only against the writes the
-- application happens to make, not against the schema. Close both.
--
-- 1. `03_release_revision_sequence` fired on INSERT only, so promoting a change
--    node to a release *by UPDATE* skipped the "starts at 1, advances by one"
--    check entirely: a Part could end up with revisions 1 and 99. Moving a
--    release between Parts was equally unguarded.
--
-- 2. `enforce_part_tree_acyclic` skipped the ancestor walk on INSERT, reasoning
--    that a fresh row cannot be anyone's ancestor. That is true row-by-row but
--    false per statement: the parent FK is checked at end-of-statement, so one
--    INSERT naming two rows as each other's parent committed a cycle. A BEFORE
--    trigger cannot see it either — rows inserted earlier in the same statement
--    are not visible to it — so the check moves to AFTER, where the whole
--    statement is. The walk also used UNION ALL, which never terminates once a
--    cycle exists; UNION does.

-- ---------------------------------------------------------------------------
-- Revision numbers: guard the UPDATE shape too.
-- ---------------------------------------------------------------------------

drop trigger "03_release_revision_sequence" on public.nodes;

create trigger "03_release_revision_sequence"
after insert or update of kind, revision_number, part_id on public.nodes
for each row
when (new.kind = 'release')
execute function private.enforce_release_revision_sequence();

-- ---------------------------------------------------------------------------
-- Cycles: check after the statement, and terminate on a malformed graph.
-- ---------------------------------------------------------------------------

create or replace function private.enforce_part_tree_acyclic()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.parent_part_id is null then
    return null;
  end if;

  if new.parent_part_id = new.id then
    raise check_violation using
      message = 'A Part cannot contain itself',
      constraint = 'parts_parent_acyclic';
  end if;

  -- Two concurrent reparents would each validate against the other's
  -- pre-state; the lock makes them serialise. An INSERT needs no lock: a row
  -- another transaction cannot see yet cannot be part of its ancestor chain.
  if tg_op = 'UPDATE'
    and old.parent_part_id is distinct from new.parent_part_id then
    perform pg_advisory_xact_lock(
      hashtextextended('part-tree:' || new.project_id::text, 0)
    );
  end if;

  if exists (
    with recursive ancestors as (
      select candidate.id, candidate.parent_part_id
      from public.parts as candidate
      where candidate.id = new.parent_part_id
      union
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

  return null;
end;
$$;

drop trigger "02_part_tree_acyclic" on public.parts;

create trigger "02_part_tree_acyclic"
after insert or update of id, parent_part_id on public.parts
for each row execute function private.enforce_part_tree_acyclic();
