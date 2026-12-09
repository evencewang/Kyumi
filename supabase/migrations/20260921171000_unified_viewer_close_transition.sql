-- Preserve actual close-transition time independently of outcome edits.
-- Existing resolved_at is also updated by a second close of an already-closed Issue.
-- No backfill: legacy sorting falls back to resolved_at, then updated_at.
alter table public.threads add column closed_at timestamptz;

create function private.stamp_thread_close_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.closed_at := case when new.status in ('resolved', 'closed') then clock_timestamp() else null end;
  elsif new.status in ('resolved', 'closed') and old.status not in ('resolved', 'closed') then
    new.closed_at := clock_timestamp();
  else
    -- No-op close/outcome edit, unrelated edit, and reopen retain the prior transition.
    new.closed_at := old.closed_at;
  end if;
  return new;
end;
$$;
revoke all on function private.stamp_thread_close_transition() from public, anon, authenticated;
create trigger stamp_thread_close_transition
before insert or update on public.threads
for each row execute function private.stamp_thread_close_transition();
