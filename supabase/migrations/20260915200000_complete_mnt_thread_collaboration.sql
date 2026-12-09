-- complete-mnt-thread-collaboration backend persisted shape (#61 #69 #73 #78 #79).
--
-- Classification (database-boundary checklist): persisted shape + relational
-- integrity only. archived_at/archived_by record the reversible archive
-- marker; the message key + composite FK make reply-owned attachments
-- parent-bound; the snapshot-scope contraction is a relational-integrity
-- contraction of the existing private function (validating the saved pair,
-- checking native membership only when a file is supplied) — no product
-- policy moves into SQL, and no trigger, role, or RLS change is made.
-- All statements are additive: no data rewrite, no renumbering.

-- #61 Archive/restore: reversible frozen marker, original status retained.
alter table public.threads
  add column archived_at timestamptz,
  add column archived_by uuid;

comment on column public.threads.archived_at is
  'Non-null freezes the thread (all new user mutations refused) until an authorized restore; the original status is retained and never rewritten.';
comment on column public.threads.archived_by is
  'Actor who set the archive marker; plain uuid following the created_by pattern so a later-deleted profile cannot destroy the identity.';

-- #78 Message-owned attachments: exact tenant/thread/message parent binding.
alter table public.thread_messages
  add constraint thread_messages_thread_identity_key
    unique (org_id, thread_id, id);

alter table public.thread_attachments
  add column message_id uuid;

comment on column public.thread_attachments.message_id is
  'Owning reply when non-null; null is a thread-root attachment. Bound to the exact tenant/thread/message identity, not a bare message id.';

alter table public.thread_attachments
  add constraint thread_attachments_message_fkey
    foreign key (org_id, thread_id, message_id)
    references public.thread_messages (org_id, thread_id, id)
    on delete cascade;

create index thread_attachments_message_idx
  on public.thread_attachments (org_id, thread_id, message_id);

-- #73 File-independent saved-revision threads: contract the existing
-- snapshot-scope integrity check. The saved Part+Check-in pair must exist in
-- the selected organization and belong to the thread's project; native
-- check-in file membership is verified only when a file is supplied. Project
-- and organization containment and identity immutability are unchanged.
create or replace function private.enforce_thread_snapshot_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  snapshot_project_id uuid;
begin
  if new.part_id is null and new.checkin_id is null then
    return new;
  end if;

  select part.project_id
  into snapshot_project_id
  from public.parts as part
  join public.nodes as node
    on node.org_id = part.org_id
   and node.part_id = part.id
  join public.checkins as checkin
    on checkin.org_id = node.org_id
   and checkin.node_id = node.id
  where part.org_id = new.org_id
    and part.id = new.part_id
    and checkin.id = new.checkin_id;

  if snapshot_project_id is null then
    raise foreign_key_violation using
      message = 'Thread snapshot scope must name a saved Check-in of the selected Part',
      constraint = 'threads_snapshot_pair_identity';
  end if;
  if snapshot_project_id is distinct from new.project_id then
    raise foreign_key_violation using
      message = 'Thread snapshot scope crosses project boundaries',
      constraint = 'threads_snapshot_project_identity';
  end if;

  if new.file_version_id is not null then
    select part.project_id
    into snapshot_project_id
    from public.parts as part
    join public.nodes as node
      on node.org_id = part.org_id
     and node.part_id = part.id
    join public.checkins as checkin
      on checkin.org_id = node.org_id
     and checkin.node_id = node.id
    join public.checkin_files as snapshot_file
      on snapshot_file.org_id = checkin.org_id
     and snapshot_file.checkin_id = checkin.id
    where part.org_id = new.org_id
      and part.id = new.part_id
      and checkin.id = new.checkin_id
      and snapshot_file.file_version_id = new.file_version_id;

    if snapshot_project_id is null then
      raise foreign_key_violation using
        message = 'Thread snapshot scope must name a Check-in file in the selected Part',
        constraint = 'threads_snapshot_file_identity';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_thread_snapshot_scope()
from public, anon, authenticated;
