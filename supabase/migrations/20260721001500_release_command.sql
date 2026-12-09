-- Change-control ticket 05: archive lifecycle hardening.
--
-- Release topology and current-pointer invariants shipped with the rebuilt Part
-- schema. Archive is now a first-class command, so an archived Change must also
-- retain the human reason that explains why it left the active state machine.

alter table public.nodes
  drop constraint nodes_archive_fields_consistent;

update public.nodes
set archive_reason = 'Legacy archive (reason unavailable)'
where kind = 'change'
  and change_state in ('request_rejected', 'withdrawn', 'abandoned')
  and (archive_reason is null or btrim(archive_reason) = '');

alter table public.nodes
  add constraint nodes_archive_fields_consistent check (
    (
      kind = 'change'
      and change_state in ('request_rejected', 'withdrawn', 'abandoned')
      and archived_at is not null
      and archive_reason is not null
      and btrim(archive_reason) <> ''
    )
    or
    (
      kind = 'change'
      and change_state not in ('request_rejected', 'withdrawn', 'abandoned')
      and archived_at is null
      and archive_reason is null
    )
    or kind = 'release'
  ) not valid;

alter table public.nodes
  validate constraint nodes_archive_fields_consistent;
