-- A Part is born at the revision its creator names (R334; 12-structure, the
-- add part window). A part that existed before Kyumi is already on Rev 7, so
-- its first revision here is Rev 7 and its next up-rev is Rev 8.
--
-- The sequence rule stands, with the first revision read from the chain
-- rather than from the number:
--
--   * the release the Part is born at is the one with no parent, and it takes
--     any number from 1 up. One Part has exactly one of them, and an index
--     holds that up rather than a lookup inside the trigger: two concurrent
--     inserts cannot see each other's uncommitted row, so an `exists` check
--     would let both through (the code review, finding 1.1);
--   * every other release chains from its own parent and advances by one from
--     it. The parent must be a release of the same Part numbered one below,
--     so a release cannot hang off a `change` node or fork the lineage (the
--     code review, finding 1.2).
--
-- Four read paths now define the first revision as "the release with no
-- parent" (`open_revision_one`, the revisions read's `files_editable`, the
-- node state read's `moved_on`, the Activity page's `revision_is_first`), so
-- the guard below refuses to apply this file at all if any Part already
-- breaks the rule: better a migration that stops than a released revision
-- whose files become editable.
--
-- Additive: an index and a function body. Nothing is written or deleted, and
-- the trigger fires on insert only, so every row already in the table stands.
-- The uniqueness of (part_id, revision_number) and the immutability of a
-- released number are untouched. Re-runnable.

do $$
begin
  if exists (
    select 1
    from public.nodes
    where kind = 'release' and parent_id is null
    group by part_id
    having count(*) > 1
  ) then
    raise exception 'A Part already holds more than one parentless release: the born-at rule cannot be applied';
  end if;
end;
$$;

create unique index if not exists nodes_one_born_at_release_per_part
  on public.nodes (part_id)
  where kind = 'release' and parent_id is null;

comment on index public.nodes_one_born_at_release_per_part is
  'One Part is born once: exactly one release with no parent, whatever number it carries (R334).';

create or replace function private.enforce_release_revision_sequence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The revision the Part is born at. `nodes_one_born_at_release_per_part`
  -- holds "one per Part"; `nodes_revision_number_positive` holds "1 or more".
  if new.parent_id is null then
    return null;
  end if;

  -- Every other release advances by one from its own parent, which is a
  -- release of the same Part.
  if not exists (
    select 1
    from public.nodes as prior
    where prior.id = new.parent_id
      and prior.part_id = new.part_id
      and prior.kind = 'release'
      and prior.revision_number = new.revision_number - 1
  ) then
    raise check_violation using
      message = 'A revision advances by one from the revision it was made from',
      constraint = 'nodes_revision_number_sequential';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_release_revision_sequence()
from public, anon, authenticated;

comment on column public.nodes.revision_number is
  'Revision N of this Part: an integer counting per Part from the number it was born at, 1 unless its creator named another (R334), and advancing by one from the revision it was made from. Immutable once written.';
