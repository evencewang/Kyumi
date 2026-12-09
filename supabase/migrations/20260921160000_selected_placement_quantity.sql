-- Scalar quantity belongs to one stored usage, never sibling count.
alter table public.assembly_usages
  add column quantity integer not null default 1
  constraint assembly_usages_quantity_positive check (quantity between 1 and 2147483647);
alter table public.assembly_revision_usages
  add column quantity integer not null default 1
  constraint assembly_revision_usages_quantity_positive check (quantity between 1 and 2147483647);

-- ADD COLUMN defaults initialize old rows without issuing UPDATEs against the
-- exact +1 usage-version guard. Identity changes from every writer share a token.
alter table public.parts add column identity_row_version bigint not null default 1
  constraint parts_identity_row_version_positive check (identity_row_version > 0);

create function private.advance_part_identity_row_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.identity_row_version := 1;
  elsif new.name is distinct from old.name
     or new.part_number is distinct from old.part_number then
    new.identity_row_version := old.identity_row_version + 1;
  else
    new.identity_row_version := old.identity_row_version;
  end if;
  return new;
end;
$$;
revoke all on function private.advance_part_identity_row_version()
  from public, anon, authenticated;
create trigger parts_identity_row_version
before insert or update on public.parts
for each row execute function private.advance_part_identity_row_version();

comment on column public.assembly_usages.quantity is
  'Positive scalar of this independent stored placement; move retains it.';
comment on column public.parts.identity_row_version is
  'Concurrency token for shared name/part_number only; exposed as decimal string.';
