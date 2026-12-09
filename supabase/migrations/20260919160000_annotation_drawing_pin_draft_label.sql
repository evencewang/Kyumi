-- A pin sits on the revision's model or its drawing (R325; 21-issues-tasks,
-- pins on drawings). A drawing pin is a 2D `pin` row that carries a severity
-- (a raise's own 2D annotation never does), at `page_number`, `x_percent`
-- and `y_percent` as DFM's 2D pins are. A drawing pin placed on a live
-- draft's drawing keeps that draft's tag ("Draft 2 › 3") on its own row, as
-- a draft's model pin does (21-issues-tasks G2 fix, item 9), so the tag's
-- check widens from `pin_3d` to either pin. Additive: the check only admits
-- more rows; nothing is written or deleted. Re-runnable.
--
-- This file runs in one transaction: between the drop and the add a row the
-- old check refused could otherwise be written. The check is re-added
-- `not valid`, as `annotations_payload_valid` is, so `annotations` is not
-- scanned under the ACCESS EXCLUSIVE lock the add takes; new rows are checked
-- at once. The next file, `20260919160100`, validates the existing rows in
-- its own transaction under SHARE UPDATE EXCLUSIVE, which lets reads and
-- writes go on.

alter table public.annotations
  drop constraint if exists annotations_draft_label_bounded;
alter table public.annotations
  add constraint annotations_draft_label_bounded
    check (
      draft_label is null
      or (
        (shape = 'pin_3d' or (shape = 'pin' and severity is not null))
        and btrim(draft_label) <> ''
        and char_length(draft_label) <= 200
      )
    ) not valid;

comment on column public.annotations.draft_label is
  'An Issue''s pin (on a model or a drawing) placed on a live draft''s file: that draft''s tag at placement (R212, R325); null on a revision''s own file.';
