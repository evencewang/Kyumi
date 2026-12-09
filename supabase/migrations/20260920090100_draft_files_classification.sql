-- A related file kept through an up-rev keeps its kind (R336; the research
-- `runs/visual/rulings/add-component-window/REUSE.md` §2, item 9). A draft's
-- related row carries the classification the revision's association carries,
-- so the release writes it back instead of losing it.
--
-- Additive: one nullable column on `draft_files`, bounded to the six
-- classifications the `related_file_associations` check already names
-- (analysis, test, datasheet, photo, document, others) and allowed only on a
-- related row. Existing rows keep null, which reads as "others" on release,
-- the value the association's own default carries today. Nothing is written
-- or deleted. Re-runnable.

alter table public.draft_files
  add column if not exists classification text;

alter table public.draft_files
  drop constraint if exists draft_files_classification_valid;
alter table public.draft_files
  add constraint draft_files_classification_valid
    check (
      classification is null
      or (
        slot = 'related'
        and classification in ('analysis', 'test', 'datasheet', 'photo', 'document', 'others')
      )
    );

comment on column public.draft_files.classification is
  'A related row''s kind, kept through the up-rev so the release writes it onto the revision''s association (R336); null on a model or drawing row.';
