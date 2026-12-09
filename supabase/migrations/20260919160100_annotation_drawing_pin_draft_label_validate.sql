-- Validates the widened draft-label check that `20260919160000` re-added
-- `not valid` (R325; pins on drawings). In its own transaction, so the scan
-- of `annotations` holds SHARE UPDATE EXCLUSIVE, not the ACCESS EXCLUSIVE the
-- add took: reads and writes of the table go on while it runs. Every row the
-- old check admitted passes the new one, which only admits more. Re-runnable:
-- validating a check already valid does nothing.

alter table public.annotations
  validate constraint annotations_draft_label_bounded;
