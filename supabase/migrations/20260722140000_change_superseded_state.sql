-- Change state 'superseded': when a sibling change releases, in-flight changes
-- based on the now-superseded release lost the race. They are terminal (no
-- review launch, no rework resume) and render struck-through. Distinct from the
-- user-archived states (withdrawn/abandoned), so archived_at stays null.
--
-- checked_out siblings are deliberately NOT swept: the holder is actively
-- editing and the stale-base guard rejects their eventual check-in with a
-- clear error instead of yanking work out from under them.

alter table public.nodes
  drop constraint nodes_change_state_valid;

alter table public.nodes
  add constraint nodes_change_state_valid check (
    change_state is null or change_state in (
      'draft',
      'request_submitted',
      'request_approved',
      'request_rejected',
      'checked_out',
      'checked_in',
      'in_review',
      'approved',
      'rejected',
      'released',
      'withdrawn',
      'abandoned',
      'superseded'
    )
  );
