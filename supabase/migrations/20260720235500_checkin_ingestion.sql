-- Change-control ticket 04: immutable check-in ingestion.
--
-- File bytes still enter through file_upload_reservations.  The Part command
-- consumes those reservations in the same transaction that records the
-- immutable fileset, releases the lock, and (on a fast path) advances current.

-- Promotion and provenance are independent relationships. A Release promotes a
-- Checkin from a Change on the same Part; it may optionally incorporate any
-- other node on that Part (Ticket 05 uses this for Release provenance).
alter table public.nodes
  drop constraint nodes_promoted_checkin_same_change_fkey,
  drop constraint nodes_incorporates_same_part_fkey,
  drop constraint nodes_promotion_fields_consistent,
  drop column incorporates_node_kind;

alter table public.nodes
  add constraint nodes_incorporates_requires_promotion
    check (incorporates_node_id is null or promoted_checkin_id is not null),
  add constraint nodes_incorporates_same_part_fkey
    foreign key (incorporates_node_id, part_id)
    references public.nodes (id, part_id),
  add constraint nodes_promoted_checkin_fkey
    foreign key (org_id, promoted_checkin_id)
    references public.checkins (org_id, id)
    on delete set null (promoted_checkin_id);

create function private.enforce_release_promoted_checkin_part()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind <> 'release' or new.promoted_checkin_id is null then
    return new;
  end if;

  if not exists (
    select 1
    from public.checkins as checkin
    join public.nodes as change
      on change.org_id = checkin.org_id
     and change.id = checkin.node_id
     and change.kind = 'change'
    where checkin.org_id = new.org_id
      and checkin.id = new.promoted_checkin_id
      and change.part_id = new.part_id
  ) then
    raise foreign_key_violation using
      message = 'A promoted check-in must belong to a Change on the same Part',
      constraint = 'nodes_promoted_checkin_same_part';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_release_promoted_checkin_part()
from public, anon, authenticated;

create trigger "02_release_promoted_checkin_part_guard"
before insert or update of org_id, part_id, kind, promoted_checkin_id on public.nodes
for each row execute function private.enforce_release_promoted_checkin_part();

alter table public.parts
  add column part_number text,
  add constraint parts_part_number_nonempty
    check (
      part_number is null
      or (btrim(part_number) <> '' and char_length(btrim(part_number)) <= 128)
    );

create unique index parts_current_part_number_org_unique
  on public.parts (org_id, lower(btrim(part_number)))
  where part_number is not null;

alter table public.file_upload_reservations
  add column consumed_by_checkin_id uuid,
  add column consumed_at timestamptz;

alter table public.file_upload_reservations
  add constraint file_upload_reservations_consumed_checkin_fkey
  foreign key (org_id, consumed_by_checkin_id)
  references public.checkins (org_id, id)
  deferrable initially deferred,
  add constraint file_upload_reservations_consumed_state_consistent
  check (
    (
      consumed_by_checkin_id is null
      and consumed_at is null
    )
    or
    (
      consumed_by_checkin_id is not null
      and consumed_at is not null
      and owner_kind = 'uprev'
      and state = 'finalized'
      and file_version_id is not null
    )
  ),
  add constraint file_upload_reservations_consumed_fileset_fkey
  foreign key (consumed_by_checkin_id, file_version_id)
  references public.checkin_files (checkin_id, file_version_id)
  deferrable initially deferred;

create index file_upload_reservations_consumed_checkin_idx
  on public.file_upload_reservations (org_id, consumed_by_checkin_id)
  where consumed_by_checkin_id is not null;

create table public.part_number_reservations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  part_id uuid not null,
  change_id uuid not null,
  change_kind text generated always as ('change'::text) stored,
  checkin_id uuid not null,
  part_number text not null,
  state text not null,
  reserved_by uuid not null,
  reserved_at timestamptz not null default now(),
  official_at timestamptz,
  freed_at timestamptz,
  freed_reason text,
  constraint part_number_reservations_number_nonempty
    check (btrim(part_number) <> '' and char_length(btrim(part_number)) <= 128),
  constraint part_number_reservations_state_valid
    check (state in ('reserved', 'official', 'freed')),
  constraint part_number_reservations_state_timestamps_consistent
    check (
      (
        state = 'reserved'
        and official_at is null
        and freed_at is null
        and freed_reason is null
      )
      or
      (
        state = 'official'
        and official_at is not null
        and freed_at is null
        and freed_reason is null
      )
      or
      (
        state = 'freed'
        and official_at is null
        and freed_at is not null
        and btrim(freed_reason) <> ''
      )
    ),
  constraint part_number_reservations_org_id_id_key unique (org_id, id),
  constraint part_number_reservations_change_id_key unique (change_id),
  constraint part_number_reservations_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint part_number_reservations_part_id_fkey
    foreign key (org_id, part_id)
    references public.parts (org_id, id) on delete cascade,
  constraint part_number_reservations_change_id_fkey
    foreign key (org_id, change_id, change_kind)
    references public.nodes (org_id, id, kind) on delete cascade,
  constraint part_number_reservations_change_same_part_fkey
    foreign key (change_id, part_id, change_kind)
    references public.nodes (id, part_id, kind) on delete cascade,
  constraint part_number_reservations_checkin_same_change_fkey
    foreign key (org_id, checkin_id, change_id)
    references public.checkins (org_id, id, node_id),
  constraint part_number_reservations_reserved_by_fkey
    foreign key (reserved_by) references auth.users (id)
);

create unique index part_number_reservations_active_org_number_unique
  on public.part_number_reservations (org_id, lower(btrim(part_number)))
  where state in ('reserved', 'official');

create index part_number_reservations_org_part_idx
  on public.part_number_reservations (org_id, part_id);
create index part_number_reservations_org_checkin_idx
  on public.part_number_reservations (org_id, checkin_id);
create index part_number_reservations_reserved_by_idx
  on public.part_number_reservations (reserved_by);

-- A row trigger can validate one member, but only a deferred constraint can
-- prove that the whole immutable snapshot is present at transaction commit.
create function private.enforce_checkin_fileset_complete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_checkin_id uuid;
  v_org_id uuid;
  v_part_id uuid;
  v_expected_count integer;
  v_expected_primary_count integer;
  v_actual_count integer;
  v_actual_primary_count integer;
begin
  if tg_table_name = 'checkins' then
    v_checkin_id := coalesce(new.id, old.id);
  else
    v_checkin_id := coalesce(new.checkin_id, old.checkin_id);
  end if;

  select checkin.org_id, node.part_id
  into v_org_id, v_part_id
  from public.checkins as checkin
  join public.nodes as node
    on node.org_id = checkin.org_id and node.id = checkin.node_id
  where checkin.id = v_checkin_id;

  -- Cascading tenant deletion may remove the owning check-in first.
  if not found then
    return null;
  end if;

  select
    count(*)::integer,
    count(*) filter (where member.role = 'primary')::integer
  into v_expected_count, v_expected_primary_count
  from public.part_members as member
  where member.org_id = v_org_id and member.part_id = v_part_id;

  select
    count(*)::integer,
    count(*) filter (where snapshot.role = 'primary')::integer
  into v_actual_count, v_actual_primary_count
  from public.checkin_files as snapshot
  where snapshot.org_id = v_org_id and snapshot.checkin_id = v_checkin_id;

  if v_expected_count = 0
    or v_expected_primary_count <> 1
    or v_actual_count <> v_expected_count
    or v_actual_primary_count <> 1
    or exists (
      select 1
      from public.part_members as member
      where member.org_id = v_org_id
        and member.part_id = v_part_id
        and not exists (
          select 1
          from public.checkin_files as snapshot
          join public.file_versions as version
            on version.org_id = snapshot.org_id
           and version.id = snapshot.file_version_id
          where snapshot.org_id = v_org_id
            and snapshot.checkin_id = v_checkin_id
            and version.file_id = member.file_id
            and snapshot.role = member.role
        )
    )
  then
    raise check_violation using
      message = 'A check-in must snapshot every current Part member with exactly one primary',
      constraint = 'checkin_files_fileset_complete';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_checkin_fileset_complete()
from public, anon, authenticated;

create constraint trigger checkins_fileset_complete
after insert or update on public.checkins
deferrable initially deferred
for each row execute function private.enforce_checkin_fileset_complete();

create constraint trigger checkin_files_fileset_complete
after insert or update or delete on public.checkin_files
deferrable initially deferred
for each row execute function private.enforce_checkin_fileset_complete();

alter table public.part_number_reservations enable row level security;
alter table public.part_number_reservations force row level security;

create policy backend_tenant_access_v1 on public.part_number_reservations
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.part_number_reservations as restrictive
  to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(part_number_reservations.org_id)))
  with check ((select private.organization_is_operational(part_number_reservations.org_id)));
create policy tenant_org_wall_v1 on public.part_number_reservations as restrictive
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));

create trigger "00_tenant_org_guard"
before insert or update on public.part_number_reservations
for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard"
before insert or update on public.part_number_reservations
for each row execute function private.enforce_current_tenant_write();

revoke all on table public.part_number_reservations
from public, anon, authenticated, app_request_executor, app_runtime;
grant select, insert, update on table public.part_number_reservations
to app_request_executor;
grant select on table public.part_number_reservations to app_runtime;

-- Ticket 01 made these append-only by granting read only.  The command kernel
-- is now present, so it receives insert (never update/delete) authority.
grant insert on table public.checkins to app_request_executor;
grant insert on table public.checkin_files to app_request_executor;
