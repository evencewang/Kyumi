-- A draft starts from a picked base revision and aims at a chosen number
-- (batch 03, Jimmy 7 Oct: "Based on" picker and an editable "Becomes" number
-- that may skip numbers; 8 Oct: drafts opened before this batch keep "next").
--
--   * `drafts.target_revision_number`: the number the draft will become. The
--     start writes it always (the chosen number, else the latest plus one).
--     Drafts opened before this batch keep null and read today's "next"; no
--     backfill. A live draft's effective number is the larger of this and
--     the latest released number plus one, so a number someone else took
--     moves the draft on.
--   * The revision sequence loosens: a release hangs off a release of the
--     same Part numbered below it, not exactly one below, so numbers may be
--     skipped (Jimmy 7 Oct "2 yes"). The born-at rule (one parentless release
--     per Part, any number from 1 up), the unique (part_id, revision_number)
--     index and the immutability of a released number are unchanged, and the
--     constraint name `nodes_revision_number_sequential` stays for callers.
--
-- Additive: a nullable column, its check and a function body. Nothing is
-- written or deleted; every row already in the table stands. Re-runnable.

alter table public.drafts
  add column if not exists target_revision_number integer;

alter table public.drafts
  drop constraint if exists drafts_target_revision_number_range;

alter table public.drafts
  add constraint drafts_target_revision_number_range
  check (
    target_revision_number is null
    or target_revision_number between 2 and 9999
  );

comment on column public.drafts.target_revision_number is
  'The revision number this draft becomes, chosen at its start (else the latest plus one). Null on drafts opened before batch 03, which read the latest plus one. Numbers may be skipped; a number taken meanwhile moves the draft to the latest plus one.';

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

  -- Every other release is numbered above its own parent, which is a release
  -- of the same Part. Numbers may be skipped (batch 03, 7 Oct).
  if not exists (
    select 1
    from public.nodes as prior
    where prior.id = new.parent_id
      and prior.part_id = new.part_id
      and prior.kind = 'release'
      and prior.revision_number < new.revision_number
  ) then
    raise check_violation using
      message = 'A revision is numbered above the revision it was made from',
      constraint = 'nodes_revision_number_sequential';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_release_revision_sequence()
from public, anon, authenticated;

comment on column public.nodes.revision_number is
  'Revision N of this Part: an integer per Part from the number it was born at, 1 unless its creator named another (R334), and numbered above the revision it was made from; numbers may be skipped (batch 03, 7 Oct). Immutable once written.';
