-- A removed Part gives its files back.
--
-- `part_members` is unique per file org-wide, so a soft-deleted Part that kept
-- its rows held those files against every future Part: re-forming a Part from
-- the files of one you just removed came back "This file already belongs to
-- another Part", naming a Part no live read returns. Deleting the rows was
-- impossible while a leaf had to name a representative and that representative
-- had to be a member row, so the tombstone kept the fileset forever.
--
-- A tombstone survives only because `revision_children` pins it, and a pin
-- resolves the child's name and kind, never its live fileset. Its history is
-- `checkins`/`checkin_files`, which this does not touch.

alter table public.parts
  drop constraint parts_representative_file_leaf_only;

alter table public.parts
  add constraint parts_representative_file_leaf_only check (
    (kind = 'part' and (representative_file_id is not null or deleted_at is not null))
    or (kind = 'assembly' and representative_file_id is null)
  );

comment on constraint parts_representative_file_leaf_only on public.parts is
  'A live leaf names its representative; an assembly names none. A removed leaf may name none, because removing it releases its fileset.';
