-- A pin's draft tag lives with the pin (21-issues-tasks G2 fix, item 9): a
-- pin placed on a live draft's model keeps "Draft 2 › 3" (or the draft's
-- name) on its own annotation row, served as `pin_draft_label`, so
-- `threads.draft_label` stays the send-back Blocker's alone (R36, R212).
-- Additive: one nullable column, and the tag a pin placed before this wrote
-- on its Issue moved onto the pin, so no stale tag reads beside
-- `pin_draft_label` (21-issues-tasks G3 fix, item 12). A send-back Blocker's
-- own tag stays. Re-runnable.

alter table public.annotations
  add column if not exists draft_label text;

alter table public.annotations
  drop constraint if exists annotations_draft_label_bounded;
alter table public.annotations
  add constraint annotations_draft_label_bounded
    check (
      draft_label is null
      or (shape = 'pin_3d' and btrim(draft_label) <> '' and char_length(draft_label) <= 200)
    );

comment on column public.annotations.draft_label is
  'A 3D pin on a live draft''s model: that draft''s tag at placement (R212); null on a revision''s own file.';

-- A pin placed on a draft's model before this column wrote its tag on the
-- Issue, which names the same file as `pinned_file_version_id`. A send-back
-- Blocker (a Blocker born with its tasks) keeps its tag: it is the draft it
-- came from, not a pin's.
update public.annotations as annotation
set draft_label = thread.draft_label
from public.threads as thread
where thread.org_id = annotation.org_id
  and thread.id = annotation.thread_id
  and annotation.shape = 'pin_3d'
  and annotation.draft_label is null
  and thread.draft_label is not null
  and thread.pinned_file_version_id = annotation.file_version_id
  and not (thread.thread_type = 'blocker' and thread.born_as_task);

-- The Issue's copy goes wherever its pin now holds the same tag.
update public.threads as thread
set draft_label = null
from public.annotations as annotation
where annotation.org_id = thread.org_id
  and annotation.thread_id = thread.id
  and annotation.shape = 'pin_3d'
  and annotation.draft_label = thread.draft_label
  and thread.pinned_file_version_id = annotation.file_version_id
  and not (thread.thread_type = 'blocker' and thread.born_as_task);
