-- A Carry forward mark is not activity (21-issues-tasks G1 fix, item 15): an
-- update of an Issue that changes only `carry` keeps its `updated_at`, so an
-- open editor's `expected_version` stays valid. Additive: one function and one
-- trigger. BEFORE triggers fire in name order, so this runs after
-- `threads_set_updated_at` and puts the old value back.

create or replace function private.keep_thread_updated_at_on_carry()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if new.carry is distinct from old.carry
    and (to_jsonb(new) - 'carry' - 'updated_at')
      = (to_jsonb(old) - 'carry' - 'updated_at')
  then
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$;

comment on function private.keep_thread_updated_at_on_carry() is
  'Keeps threads.updated_at when an update changes only carry (21-issues-tasks G1 fix).';

-- Re-runnable, as its neighbours are (rebuild_ground.sql).
create or replace trigger threads_zz_keep_updated_at_on_carry
  before update of carry on public.threads
  for each row execute function private.keep_thread_updated_at_on_carry();
