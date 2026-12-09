-- A related file may be of any type (R336; 12-structure, the add part
-- window). The file type domain gains `other` beside pdf, image and cad: a
-- spreadsheet, a simulation deck, an archive, anything the model and drawing
-- slots do not take. Additive: the enum only gains a value, and nothing is
-- written or deleted.
--
-- `other` is what the backend stores for a file it does not render: its
-- storage path keeps the file's own extension when that extension is plain
-- (never renamed to .pdf or .step), it is reserved and stored as
-- `application/octet-stream` (the finalize seals the object against the
-- reservation, so the two always agree), it is handed over as an attachment
-- and never inline, and it never queues processing. The block list of
-- executables and scripts, and the 200 MB cap, are the backend's
-- (`app/repositories/files.py`).
--
-- `alter type ... add value` cannot be used in the same transaction that
-- adds it, so this file adds the value alone; everything that writes `other`
-- is in a later file or in the backend. Re-runnable.

alter type public.file_type add value if not exists 'other';
