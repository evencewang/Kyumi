-- Durable persistence for occurrence-local Make Independent.
--
-- Storage copying cannot participate in the final Product Structure database
-- transaction. These tables therefore retain one immutable plan, one receipt
-- per object, a shared project filename reservation, and immutable source to
-- clone provenance. The existing Product Structure operation remains the
-- idempotency/audit header and keeps its original terminal state machine.

-- ---------------------------------------------------------------------------
-- The generic operation header recognizes the new command but retains the
-- existing pending -> completed | conflicted | terminated lifecycle.
-- ---------------------------------------------------------------------------

alter table public.product_structure_operations
  drop constraint product_structure_operations_kind_valid,
  add constraint product_structure_operations_kind_valid check (
    command_kind in (
      'create_definition', 'place', 'duplicate', 'move', 'replace',
      'edit_usage', 'reorder', 'remove', 'archive', 'batch',
      'legacy_create_place', 'legacy_delete', 'make_independent'
    )
  ),
  add constraint product_structure_operations_id_org_project_kind_key
    unique (id, org_id, project_id, command_kind);

-- ---------------------------------------------------------------------------
-- One immutable Make Independent plan and its independent durable phase.
-- ---------------------------------------------------------------------------

create table public.make_independent_operations (
  operation_id uuid primary key,
  org_id uuid not null,
  project_id uuid not null,
  operation_kind text generated always as ('make_independent') stored,
  plan_fingerprint text not null
    constraint make_independent_operations_fingerprint_shape
      check (plan_fingerprint ~ '^[0-9a-f]{64}$'),
  plan jsonb not null
    constraint make_independent_operations_plan_object
      check (jsonb_typeof(plan) = 'object'),
  phase text not null default 'planned'
    constraint make_independent_operations_phase_valid check (
      phase in (
        'planned', 'preparing', 'ready', 'finalizing', 'executed',
        'cancelled', 'conflicted', 'cleaning'
      )
    ),
  retry_count integer not null default 0
    constraint make_independent_operations_retry_count_valid
      check (retry_count >= 0),
  last_error_code text,
  prepared_at timestamptz,
  terminal_at timestamptz,
  cleanup_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint make_independent_operations_terminal_shape check (
    (phase in ('executed', 'cancelled', 'conflicted', 'cleaning'))
      = (terminal_at is not null)
  ),
  constraint make_independent_operations_cleanup_shape check (
    cleanup_completed_at is null or phase = 'cleaning'
  ),
  constraint make_independent_operations_operation_project_key
    unique (operation_id, org_id, project_id),
  constraint make_independent_operations_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint make_independent_operations_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict,
  constraint make_independent_operations_operation_scope_fkey
    foreign key (operation_id, org_id, project_id, operation_kind)
    references public.product_structure_operations (
      id, org_id, project_id, command_kind
    ) on delete cascade
);

comment on table public.make_independent_operations is
  'One immutable Make Independent plan and its durable prepare/finalize phase. The Product Structure header remains the idempotency and terminal audit envelope.';

-- ---------------------------------------------------------------------------
-- One deterministic receipt for every object copied from the selected release.
-- Destination database identities are planned before their rows become live.
-- ---------------------------------------------------------------------------

create table public.make_independent_object_copies (
  operation_id uuid not null,
  position integer not null
    constraint make_independent_object_copies_position_valid check (position >= 0),
  org_id uuid not null,
  project_id uuid not null,
  source_file_id uuid not null,
  source_file_version_id uuid not null,
  destination_file_id uuid not null,
  destination_file_version_id uuid not null,
  source_bucket text not null,
  source_path text not null,
  destination_bucket text not null,
  destination_path text not null,
  file_type public.file_type not null,
  member_role text not null
    constraint make_independent_object_copies_role_valid
      check (member_role in ('model', 'drawing')),
  expected_size_bytes bigint not null
    constraint make_independent_object_copies_size_valid
      check (expected_size_bytes >= 0),
  expected_mime_type text not null
    constraint make_independent_object_copies_mime_valid
      check (char_length(btrim(expected_mime_type)) between 1 and 255),
  expected_sha256 text not null
    constraint make_independent_object_copies_sha256_shape
      check (expected_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null default 'planned'
    constraint make_independent_object_copies_state_valid check (
      state in ('planned', 'copying', 'verified', 'cleanup_pending', 'cleaned')
    ),
  attempt_count integer not null default 0
    constraint make_independent_object_copies_attempt_count_valid
      check (attempt_count >= 0),
  last_error_code text,
  object_metadata jsonb not null default '{}'::jsonb
    constraint make_independent_object_copies_metadata_object
      check (jsonb_typeof(object_metadata) = 'object'),
  verified_at timestamptz,
  cleanup_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  primary key (operation_id, position),
  constraint make_independent_object_copies_cleanup_shape check (
    (state = 'cleaned') = (cleanup_completed_at is not null)
  ),
  constraint make_independent_object_copies_paths_distinct check (
    source_bucket <> destination_bucket or source_path <> destination_path
  ),
  constraint make_independent_object_copies_source_bucket_nonempty
    check (btrim(source_bucket) <> ''),
  constraint make_independent_object_copies_source_path_nonempty
    check (btrim(source_path) <> ''),
  constraint make_independent_object_copies_destination_bucket_nonempty
    check (btrim(destination_bucket) <> ''),
  constraint make_independent_object_copies_destination_path_nonempty
    check (btrim(destination_path) <> ''),
  constraint make_independent_object_copies_operation_scope_key
    unique (operation_id, position, org_id, project_id),
  constraint make_independent_object_copies_destination_file_key
    unique (destination_file_id),
  constraint make_independent_object_copies_destination_version_key
    unique (destination_file_version_id),
  constraint make_independent_object_copies_destination_object_key
    unique (destination_bucket, destination_path),
  constraint make_independent_object_copies_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint make_independent_object_copies_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict,
  constraint make_independent_object_copies_operation_scope_fkey
    foreign key (operation_id, org_id, project_id)
    references public.make_independent_operations (
      operation_id, org_id, project_id
    ) on delete cascade,
  constraint make_independent_object_copies_source_file_fkey
    foreign key (org_id, source_file_id)
    references public.files (org_id, id) on delete restrict,
  constraint make_independent_object_copies_source_version_fkey
    foreign key (org_id, source_file_version_id)
    references public.file_versions (org_id, id) on delete restrict
);

comment on table public.make_independent_object_copies is
  'One retry-safe, deterministic physical-copy receipt for a member of the selected immutable released fileset.';

-- ---------------------------------------------------------------------------
-- Shared live filename reservation namespace. Ordinary initial uploads and
-- Make Independent both own rows here before external object work begins.
-- ---------------------------------------------------------------------------

create table public.project_file_name_reservations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  owner_kind text not null
    constraint project_file_name_reservations_owner_kind_valid
      check (owner_kind in ('make_independent', 'file_upload')),
  make_independent_operation_id uuid,
  object_position integer,
  file_upload_reservation_id uuid,
  final_name text not null,
  normalized_name text generated always as (
    lower(btrim(final_name, E' \t\n\r\f\v'))
  ) stored,
  state text not null default 'reserved'
    constraint project_file_name_reservations_state_valid
      check (state in ('reserved', 'consumed', 'released', 'expired')),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint project_file_name_reservations_name_valid check (
    char_length(btrim(final_name, E' \t\n\r\f\v')) between 1 and 255
  ),
  constraint project_file_name_reservations_owner_shape check (
    (
      owner_kind = 'make_independent'
      and make_independent_operation_id is not null
      and object_position is not null
      and file_upload_reservation_id is null
    ) or (
      owner_kind = 'file_upload'
      and make_independent_operation_id is null
      and object_position is null
      and file_upload_reservation_id is not null
    )
  ),
  constraint project_file_name_reservations_consumed_shape check (
    (state = 'consumed') = (consumed_at is not null)
  ),
  constraint project_file_name_reservations_released_shape check (
    (state in ('released', 'expired')) = (released_at is not null)
  ),
  constraint project_file_name_reservations_operation_position_key
    unique (make_independent_operation_id, object_position),
  constraint project_file_name_reservations_upload_key
    unique (file_upload_reservation_id),
  constraint project_file_name_reservations_org_id_id_project_key
    unique (id, org_id, project_id),
  constraint project_file_name_reservations_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint project_file_name_reservations_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict,
  constraint project_file_name_reservations_make_independent_owner_fkey
    foreign key (
      make_independent_operation_id, object_position, org_id, project_id
    ) references public.make_independent_object_copies (
      operation_id, position, org_id, project_id
    ) on delete cascade,
  constraint project_file_name_reservations_upload_owner_fkey
    foreign key (org_id, file_upload_reservation_id)
    references public.file_upload_reservations (org_id, id) on delete cascade
);

create unique index project_file_name_reservations_active_name_idx
  on public.project_file_name_reservations (project_id, normalized_name)
  where state = 'reserved';

comment on table public.project_file_name_reservations is
  'The shared project namespace reservation honored by ordinary initial uploads and Make Independent before external object work starts.';
comment on column public.project_file_name_reservations.normalized_name is
  'Exactly lower(btrim(name, ASCII boundary whitespace)), matching unique_project_file_name on live files.';

-- ---------------------------------------------------------------------------
-- Immutable source-to-clone provenance.
-- ---------------------------------------------------------------------------

create table public.part_derivations (
  operation_id uuid not null,
  org_id uuid not null,
  project_id uuid not null,
  source_part_id uuid not null,
  source_release_node_id uuid not null,
  cloned_part_id uuid not null,
  cloned_release_node_id uuid not null,
  part_kind text not null
    constraint part_derivations_kind_valid check (part_kind in ('part', 'assembly')),
  source_release_kind text generated always as ('release') stored,
  cloned_release_kind text generated always as ('release') stored,
  created_at timestamptz not null default now(),

  primary key (operation_id, source_part_id),
  constraint part_derivations_cloned_part_key unique (cloned_part_id),
  constraint part_derivations_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint part_derivations_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict,
  constraint part_derivations_operation_scope_fkey
    foreign key (operation_id, org_id, project_id)
    references public.make_independent_operations (
      operation_id, org_id, project_id
    ) on delete cascade,
  constraint part_derivations_source_part_fkey
    foreign key (org_id, source_part_id, project_id, part_kind)
    references public.parts (org_id, id, project_id, kind) on delete restrict,
  constraint part_derivations_cloned_part_fkey
    foreign key (org_id, cloned_part_id, project_id, part_kind)
    references public.parts (org_id, id, project_id, kind) on delete restrict,
  constraint part_derivations_source_release_fkey
    foreign key (source_release_node_id, source_part_id, source_release_kind)
    references public.nodes (id, part_id, kind) on delete restrict,
  constraint part_derivations_cloned_release_fkey
    foreign key (cloned_release_node_id, cloned_part_id, cloned_release_kind)
    references public.nodes (id, part_id, kind) on delete restrict
);

comment on table public.part_derivations is
  'Immutable Make Independent provenance from one source Part/release to its new cloned Part/Revision 1.';

create table public.assembly_usage_derivations (
  operation_id uuid not null,
  org_id uuid not null,
  project_id uuid not null,
  source_usage_id uuid not null,
  cloned_usage_id uuid not null,
  created_at timestamptz not null default now(),

  primary key (operation_id, source_usage_id),
  constraint assembly_usage_derivations_cloned_usage_key
    unique (cloned_usage_id),
  constraint assembly_usage_derivations_org_id_fkey
    foreign key (org_id) references public.organizations (id) on delete cascade,
  constraint assembly_usage_derivations_project_fkey
    foreign key (org_id, project_id)
    references public.projects (org_id, id) on delete restrict,
  constraint assembly_usage_derivations_operation_scope_fkey
    foreign key (operation_id, org_id, project_id)
    references public.make_independent_operations (
      operation_id, org_id, project_id
    ) on delete cascade,
  constraint assembly_usage_derivations_source_usage_fkey
    foreign key (org_id, source_usage_id, project_id)
    references public.assembly_usages (org_id, id, project_id) on delete restrict,
  constraint assembly_usage_derivations_cloned_usage_fkey
    foreign key (org_id, cloned_usage_id, project_id)
    references public.assembly_usages (org_id, id, project_id) on delete restrict
);

comment on table public.assembly_usage_derivations is
  'Immutable Make Independent provenance from each copied source Assembly Usage to its new usage identity.';

-- ---------------------------------------------------------------------------
-- Lifecycle, source-lineage, and cross-table filename concurrency guards.
-- ---------------------------------------------------------------------------

create or replace function private.enforce_make_independent_operation_lifecycle()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.operation_id is distinct from old.operation_id
     or new.org_id is distinct from old.org_id
     or new.project_id is distinct from old.project_id
     or new.plan_fingerprint is distinct from old.plan_fingerprint
     or new.plan is distinct from old.plan
     or new.created_at is distinct from old.created_at then
    raise check_violation using
      message = 'Make Independent operation intent is immutable',
      constraint = 'make_independent_operations_intent_immutable';
  end if;

  if new.retry_count < old.retry_count then
    raise check_violation using
      message = 'Make Independent retry count cannot decrease',
      constraint = 'make_independent_operations_retry_monotonic';
  end if;

  if new.phase is distinct from old.phase
     and not (
       (old.phase = 'planned'
         and new.phase in ('preparing', 'cancelled', 'conflicted'))
       or (old.phase = 'preparing'
         and new.phase in ('ready', 'cancelled', 'conflicted'))
       or (old.phase = 'ready'
         and new.phase in ('finalizing', 'cancelled', 'conflicted'))
       or (old.phase = 'finalizing'
         and new.phase in ('executed', 'conflicted'))
       or (old.phase in ('cancelled', 'conflicted')
         and new.phase = 'cleaning')
     ) then
    raise check_violation using
      message = 'Invalid Make Independent operation phase transition',
      constraint = 'make_independent_operations_phase_transition';
  end if;

  if old.phase = 'executed' then
    raise check_violation using
      message = 'An executed Make Independent operation is immutable',
      constraint = 'make_independent_operations_executed_immutable';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_make_independent_operation_lifecycle()
from public, anon, authenticated;

create trigger "02_operation_lifecycle"
before update on public.make_independent_operations
for each row
execute function private.enforce_make_independent_operation_lifecycle();

create or replace function private.enforce_make_independent_object_copy_lifecycle()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.operation_id is distinct from old.operation_id
     or new.position is distinct from old.position
     or new.org_id is distinct from old.org_id
     or new.project_id is distinct from old.project_id
     or new.source_file_id is distinct from old.source_file_id
     or new.source_file_version_id is distinct from old.source_file_version_id
     or new.destination_file_id is distinct from old.destination_file_id
     or new.destination_file_version_id is distinct from old.destination_file_version_id
     or new.source_bucket is distinct from old.source_bucket
     or new.source_path is distinct from old.source_path
     or new.destination_bucket is distinct from old.destination_bucket
     or new.destination_path is distinct from old.destination_path
     or new.file_type is distinct from old.file_type
     or new.member_role is distinct from old.member_role
     or new.expected_size_bytes is distinct from old.expected_size_bytes
     or new.expected_mime_type is distinct from old.expected_mime_type
     or new.expected_sha256 is distinct from old.expected_sha256
     or new.created_at is distinct from old.created_at then
    raise check_violation using
      message = 'Make Independent object-copy intent is immutable',
      constraint = 'make_independent_object_copies_intent_immutable';
  end if;

  if new.attempt_count < old.attempt_count then
    raise check_violation using
      message = 'Make Independent object-copy attempt count cannot decrease',
      constraint = 'make_independent_object_copies_attempt_monotonic';
  end if;

  if new.state is distinct from old.state
     and not (
       (old.state = 'planned'
         and new.state in ('copying', 'cleanup_pending'))
       or (old.state = 'copying'
         and new.state in ('verified', 'cleanup_pending'))
       or (old.state = 'verified' and new.state = 'cleanup_pending')
       or (old.state = 'cleanup_pending' and new.state = 'cleaned')
     ) then
    raise check_violation using
      message = 'Invalid Make Independent object-copy state transition',
      constraint = 'make_independent_object_copies_state_transition';
  end if;

  if old.state = 'cleaned' then
    raise check_violation using
      message = 'A cleaned Make Independent object-copy receipt is immutable',
      constraint = 'make_independent_object_copies_cleaned_immutable';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_make_independent_object_copy_lifecycle()
from public, anon, authenticated;

create trigger "02_object_copy_lifecycle"
before update on public.make_independent_object_copies
for each row
execute function private.enforce_make_independent_object_copy_lifecycle();

create or replace function private.enforce_project_file_name_reservation_lifecycle()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.id is distinct from old.id
     or new.org_id is distinct from old.org_id
     or new.project_id is distinct from old.project_id
     or new.owner_kind is distinct from old.owner_kind
     or new.make_independent_operation_id
       is distinct from old.make_independent_operation_id
     or new.object_position is distinct from old.object_position
     or new.file_upload_reservation_id
       is distinct from old.file_upload_reservation_id
     or new.final_name is distinct from old.final_name
     or new.created_at is distinct from old.created_at then
    raise check_violation using
      message = 'Project filename reservation identity is immutable',
      constraint = 'project_file_name_reservations_identity_immutable';
  end if;

  if new.state is distinct from old.state
     and not (
       old.state = 'reserved'
       and new.state in ('consumed', 'released', 'expired')
     ) then
    raise check_violation using
      message = 'Invalid project filename reservation state transition',
      constraint = 'project_file_name_reservations_state_transition';
  end if;

  if old.state <> 'reserved' then
    raise check_violation using
      message = 'A terminal project filename reservation is immutable',
      constraint = 'project_file_name_reservations_terminal_immutable';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_project_file_name_reservation_lifecycle()
from public, anon, authenticated;

create trigger "02_name_reservation_lifecycle"
before update on public.project_file_name_reservations
for each row
execute function private.enforce_project_file_name_reservation_lifecycle();

create or replace function private.reject_make_independent_provenance_update()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  raise check_violation using
    message = 'Make Independent provenance is immutable',
    constraint = tg_table_name || '_immutable';
end;
$$;

revoke all on function private.reject_make_independent_provenance_update()
from public, anon, authenticated;

create trigger "02_part_derivation_immutable"
before update on public.part_derivations
for each row
execute function private.reject_make_independent_provenance_update();

create trigger "02_usage_derivation_immutable"
before update on public.assembly_usage_derivations
for each row
execute function private.reject_make_independent_provenance_update();

create or replace function private.enforce_make_independent_copy_source_scope()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not exists (
    select 1
    from public.file_versions as version
    join public.files as file
      on file.org_id = version.org_id
     and file.id = version.file_id
    where version.org_id = new.org_id
      and version.id = new.source_file_version_id
      and file.id = new.source_file_id
      and file.project_id = new.project_id
  ) then
    raise foreign_key_violation using
      message = 'Make Independent source FileVersion must belong to its source ProjectFile and project',
      constraint = 'make_independent_object_copies_source_scope_fkey';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_make_independent_copy_source_scope()
from public, anon, authenticated;

create trigger "02_object_copy_source_scope"
before insert or update on public.make_independent_object_copies
for each row
execute function private.enforce_make_independent_copy_source_scope();

create or replace function private.enforce_project_file_name_reservation_available()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.state <> 'reserved' then
    return new;
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('project-upload:' || new.project_id::text, 0)
  );
  if exists (
    select 1
    from public.files as file
    where file.org_id = new.org_id
      and file.project_id = new.project_id
      and file.deleted_at is null
      and lower(btrim(file.name, E' \t\n\r\f\v'))
        = lower(btrim(new.final_name, E' \t\n\r\f\v'))
  ) then
    raise unique_violation using
      message = 'Project filename is already live',
      constraint = 'project_file_name_reservations_live_name_conflict';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_project_file_name_reservation_available()
from public, anon, authenticated;

create trigger "03_name_reservation_available"
before insert or update of state, final_name, project_id
on public.project_file_name_reservations
for each row
execute function private.enforce_project_file_name_reservation_available();

create or replace function private.enforce_project_file_name_not_reserved()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.deleted_at is not null then
    return new;
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('project-upload:' || new.project_id::text, 0)
  );
  if exists (
    select 1
    from public.project_file_name_reservations as reservation
    where reservation.org_id = new.org_id
      and reservation.project_id = new.project_id
      and reservation.state = 'reserved'
      and reservation.normalized_name
        = lower(btrim(new.name, E' \t\n\r\f\v'))
  ) then
    raise unique_violation using
      message = 'Project filename is reserved by an in-progress operation',
      constraint = 'files_active_name_reservation_conflict';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_project_file_name_not_reserved()
from public, anon, authenticated;

create trigger "02_project_file_name_reservation_guard"
before insert or update of project_id, name, deleted_at on public.files
for each row
execute function private.enforce_project_file_name_not_reserved();

create trigger set_make_independent_operations_updated_at
before update on public.make_independent_operations
for each row execute function public.set_updated_at();

create trigger set_make_independent_object_copies_updated_at
before update on public.make_independent_object_copies
for each row execute function public.set_updated_at();

create trigger set_project_file_name_reservations_updated_at
before update on public.project_file_name_reservations
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Deterministic indexes for status/retry, source, destination, and cleanup.
-- ---------------------------------------------------------------------------

create index make_independent_operations_project_status_idx
  on public.make_independent_operations (
    org_id, project_id, phase, updated_at, operation_id
  );

create index make_independent_operations_active_idx
  on public.make_independent_operations (org_id, phase, updated_at, operation_id)
  where phase not in ('executed', 'cancelled', 'conflicted');

create index make_independent_object_copies_operation_state_idx
  on public.make_independent_object_copies (operation_id, state, position);

create index make_independent_object_copies_source_version_idx
  on public.make_independent_object_copies (org_id, source_file_version_id);

create index make_independent_object_copies_cleanup_idx
  on public.make_independent_object_copies (
    org_id, state, updated_at, operation_id, position
  ) where state = 'cleanup_pending';

create index project_file_name_reservations_project_idx
  on public.project_file_name_reservations (org_id, project_id, id);

create index project_file_name_reservations_expiry_idx
  on public.project_file_name_reservations (org_id, expires_at, id)
  where state = 'reserved';

create index part_derivations_source_idx
  on public.part_derivations (
    org_id, project_id, source_part_id, source_release_node_id
  );

create index assembly_usage_derivations_source_idx
  on public.assembly_usage_derivations (
    org_id, project_id, source_usage_id
  );

-- ---------------------------------------------------------------------------
-- Least privilege and the standard tenant policy/guard set on every table.
-- ---------------------------------------------------------------------------

revoke all on table
  public.make_independent_operations,
  public.make_independent_object_copies,
  public.project_file_name_reservations,
  public.part_derivations,
  public.assembly_usage_derivations
from public, anon, authenticated;

grant select on public.make_independent_operations to app_runtime;
grant select, insert on public.make_independent_operations to app_request_executor;
grant update (
  phase, retry_count, last_error_code, prepared_at, terminal_at,
  cleanup_completed_at, updated_at
) on public.make_independent_operations to app_request_executor;

grant select on public.make_independent_object_copies to app_runtime;
grant select, insert on public.make_independent_object_copies to app_request_executor;
grant update (
  state, attempt_count, last_error_code, object_metadata, verified_at,
  cleanup_completed_at, updated_at
) on public.make_independent_object_copies to app_request_executor;

grant select on public.project_file_name_reservations to app_runtime;
grant select, insert on public.project_file_name_reservations
  to app_request_executor;
grant update (state, expires_at, consumed_at, released_at, updated_at)
  on public.project_file_name_reservations to app_request_executor;

grant select on public.part_derivations to app_runtime;
grant select, insert on public.part_derivations to app_request_executor;
grant select on public.assembly_usage_derivations to app_runtime;
grant select, insert on public.assembly_usage_derivations
  to app_request_executor;

alter table public.make_independent_operations enable row level security;
alter table public.make_independent_operations force row level security;
alter table public.make_independent_object_copies enable row level security;
alter table public.make_independent_object_copies force row level security;
alter table public.project_file_name_reservations enable row level security;
alter table public.project_file_name_reservations force row level security;
alter table public.part_derivations enable row level security;
alter table public.part_derivations force row level security;
alter table public.assembly_usage_derivations enable row level security;
alter table public.assembly_usage_derivations force row level security;

create policy backend_tenant_access_v1 on public.make_independent_operations
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.make_independent_operations
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.make_independent_operations
  as restrictive to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

create policy backend_tenant_access_v1 on public.make_independent_object_copies
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.make_independent_object_copies
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.make_independent_object_copies
  as restrictive to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

create policy backend_tenant_access_v1 on public.project_file_name_reservations
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.project_file_name_reservations
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.project_file_name_reservations
  as restrictive to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

create policy backend_tenant_access_v1 on public.part_derivations
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.part_derivations
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.part_derivations
  as restrictive to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

create policy backend_tenant_access_v1 on public.assembly_usage_derivations
  to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_org_wall_v1 on public.assembly_usage_derivations
  as restrictive to app_request_executor, app_runtime
  using (private.tenant_context_allows(org_id))
  with check (private.tenant_context_allows(org_id));
create policy tenant_lifecycle_wall_v1 on public.assembly_usage_derivations
  as restrictive to app_request_executor, authenticated, app_runtime
  using ((select private.organization_is_operational(org_id)))
  with check ((select private.organization_is_operational(org_id)));

create trigger "00_tenant_org_guard"
before insert or update on public.make_independent_operations
for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard"
before insert or update on public.make_independent_operations
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.make_independent_object_copies
for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard"
before insert or update on public.make_independent_object_copies
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.project_file_name_reservations
for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard"
before insert or update on public.project_file_name_reservations
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.part_derivations
for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard"
before insert or update on public.part_derivations
for each row execute function private.enforce_current_tenant_write();

create trigger "00_tenant_org_guard"
before insert or update on public.assembly_usage_derivations
for each row execute function private.enforce_tenant_identity();
create trigger "01_current_tenant_write_guard"
before insert or update on public.assembly_usage_derivations
for each row execute function private.enforce_current_tenant_write();

-- Project erasure replacement follows below. It removes name reservations,
-- then detailed operations (cascading receipts/provenance), then the existing
-- Product Structure header before erasing usage history and the project.

create or replace function private.delete_projects_atomic(
  p_project_ids uuid[],
  p_operation_id uuid
) returns uuid[]
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_org_id uuid;
  v_org_count bigint;
  v_project_count bigint;
  v_project_ids uuid[];
  v_project_id uuid;
  v_deletion_items jsonb;
  v_deleted_count integer;
  v_payload_hash text;
  v_operation_receipt public.project_delete_operation_receipts;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;
  if p_operation_id is null then
    raise exception 'Operation ID is required';
  end if;
  if p_project_ids is null or cardinality(p_project_ids) = 0 then
    raise exception 'At least one project is required';
  end if;
  if cardinality(p_project_ids) > 100 then
    raise exception 'At most 100 projects can be deleted at once';
  end if;

  select array_agg(selected.project_id order by selected.project_id)
  into v_project_ids
  from (
    select distinct requested.project_id
    from unnest(p_project_ids) as requested(project_id)
    where requested.project_id is not null
  ) as selected;

  if v_project_ids is null or cardinality(v_project_ids) = 0 then
    raise exception 'At least one project is required';
  end if;

  v_payload_hash := private.payload_sha256(jsonb_build_object(
    'project_ids', v_project_ids
  ));

  perform pg_advisory_xact_lock(hashtextextended(
    'project-delete-operation:'
      || v_actor_id::text
      || ':'
      || p_operation_id::text,
    0
  ));

  select receipt.*
  into v_operation_receipt
  from public.project_delete_operation_receipts as receipt
  where receipt.requested_by = v_actor_id
    and receipt.operation_id = p_operation_id;

  if v_operation_receipt.operation_id is not null then
    if v_operation_receipt.payload_hash <> v_payload_hash then
      raise exception using
        errcode = '22023',
        message = 'Project deletion operation ID was already used with another payload';
    end if;
    return v_operation_receipt.project_ids;
  end if;

  select (array_agg(distinct project.org_id))[1],
         count(distinct project.org_id),
         count(distinct project.id)
    into v_org_id, v_org_count, v_project_count
  from public.projects as project
  where project.id = any(v_project_ids);
  if v_project_count <> cardinality(v_project_ids) or v_org_count <> 1 then
    raise exception 'Projects must exist in one organization';
  end if;

  -- Lock in UUID order so overlapping bulk deletions cannot deadlock.
  foreach v_project_id in array v_project_ids loop
    perform pg_advisory_xact_lock(
      hashtextextended('project-delete:' || v_project_id::text, 0)
    );
  end loop;

  -- Authorize the complete batch before deleting any project.
  foreach v_project_id in array v_project_ids loop
    if not exists (
      select 1
      from public.project_deletion_receipts as receipt
      where receipt.requested_by = v_actor_id
        and receipt.project_id = v_project_id
    ) then
      if not exists (
        select 1
        from public.projects as project
        where project.id = v_project_id
      ) then
        raise exception 'Project not found';
      end if;
      if not private.tenant_context_allows(v_org_id) then
        raise exception 'You do not have permission to delete every selected project';
      end if;
    end if;
  end loop;

  foreach v_project_id in array v_project_ids loop
    if not exists (
      select 1
      from public.project_deletion_receipts as receipt
      where receipt.requested_by = v_actor_id
        and receipt.project_id = v_project_id
    ) then
      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'drawings',
        version.storage_path,
        v_actor_id
      from public.file_versions as version
      join public.files as file on file.id = version.file_id
      where file.project_id = v_project_id
        and length(btrim(version.storage_path)) > 0
        and split_part(version.storage_path, '/', 1) = v_org_id::text
        and split_part(version.storage_path, '/', 2) = v_project_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      -- A prepared copy is not represented by FileVersion until atomic
      -- finalization. Preserve its destination before cascading its only
      -- durable receipt; finalized destinations harmlessly deduplicate with
      -- the live-FileVersion queue above.
      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        object_copy.destination_bucket,
        object_copy.destination_path,
        v_actor_id
      from public.make_independent_object_copies as object_copy
      where object_copy.org_id = v_org_id
        and object_copy.project_id = v_project_id
        and object_copy.state <> 'cleaned'
        and object_copy.destination_bucket = 'drawings'
        and length(btrim(object_copy.destination_path)) > 0
        and split_part(object_copy.destination_path, '/', 1) = v_org_id::text
        and split_part(object_copy.destination_path, '/', 2) = v_project_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'drawings',
        document.storage_path,
        v_actor_id
      from public.documents as document
      where document.project_id = v_project_id
        and document.storage_path is not null
        and length(btrim(document.storage_path)) > 0
        and split_part(document.storage_path, '/', 1) = v_org_id::text
        and split_part(document.storage_path, '/', 2) = v_project_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      insert into public.project_drawing_deletions (
        org_id,
        project_id,
        bucket_id,
        storage_path,
        requested_by
      )
      select
        v_org_id,
        v_project_id,
        'processing-artifacts',
        artifact.storage_path,
        v_actor_id
      from public.processing_artifacts as artifact
      join public.file_versions as version
        on version.id = artifact.file_version_id
      join public.files as file on file.id = version.file_id
      where file.project_id = v_project_id
        and length(btrim(artifact.storage_path)) > 0
        and split_part(artifact.storage_path, '/', 1) = v_org_id::text
        and split_part(artifact.storage_path, '/', 2)
          = artifact.file_version_id::text
      on conflict on constraint project_drawing_deletions_bucket_path_key do nothing;

      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'deletion_id', deletion.id,
            'bucket_id', deletion.bucket_id,
            'storage_path', deletion.storage_path
          )
          order by deletion.created_at, deletion.id
        ),
        '[]'::jsonb
      )
      into v_deletion_items
      from public.project_drawing_deletions as deletion
      where deletion.project_id = v_project_id
        and deletion.requested_by = v_actor_id
        and deletion.completed_at is null;

      insert into public.project_deletion_receipts (
        org_id,
        requested_by,
        project_id,
        drawing_deletion_items
      )
      values (
        v_org_id,
        v_actor_id,
        v_project_id,
        v_deletion_items
      );

      -- Clear durable Make Independent ownership before the generic operation
      -- header. The detailed-operation delete cascades object-copy receipts and
      -- both immutable provenance tables; reservations are deleted explicitly
      -- first because the same namespace also belongs to ordinary uploads.
      delete from public.project_file_name_reservations
      where project_id = v_project_id;

      delete from public.make_independent_operations
      where project_id = v_project_id;

      delete from public.product_structure_operations
      where project_id = v_project_id;

      delete from public.assembly_revision_usages
      where project_id = v_project_id;

      delete from public.assembly_usages
      where project_id = v_project_id;

      delete from public.project_product_roots
      where project_id = v_project_id;

      delete from public.product_structure_backfill_receipts
      where project_id = v_project_id;

      delete from public.revision_children as pin
      using public.parts as part
      where part.id = pin.parent_part_id
        and part.project_id = v_project_id;

      delete from public.review_sessions
      where project_id = v_project_id;

      delete from public.fai_reports
      where project_id = v_project_id;

      delete from public.projects
      where id = v_project_id;
      get diagnostics v_deleted_count = row_count;
      if v_deleted_count <> 1 then
        raise exception 'Project deletion did not affect exactly one row';
      end if;
    end if;
  end loop;

  insert into public.project_delete_operation_receipts (
    org_id,
    requested_by,
    operation_id,
    payload_hash,
    project_ids
  )
  values (
    v_org_id,
    v_actor_id,
    p_operation_id,
    v_payload_hash,
    v_project_ids
  );

  return v_project_ids;
end;
$$;
