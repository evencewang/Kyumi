-- G9 proposal: a message CAS token must advance even in an older waiting transaction.
-- Scope only the existing message UPDATE trigger; no column, policy or API grant changes.
create function private.issue_comment_version() returns trigger
language plpgsql set search_path='' as $$
begin
 new.updated_at := greatest(pg_catalog.clock_timestamp(), old.updated_at + interval '1 microsecond');
 return new;
end $$;
revoke all on function private.issue_comment_version() from public,anon,authenticated;
create or replace trigger thread_messages_set_updated_at
 before update on public.thread_messages for each row
 execute function private.issue_comment_version();
