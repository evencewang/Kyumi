-- Collapse the change-control vocabulary onto one scheme before nested
-- assemblies arrive.
--
--   * Revisions are integers restarting at 1 per Part and advancing by one.
--     The ASME letter alphabet, "Rev A", "Initial release", and the derived
--     "vN" fallback all disappear; a release's identity is its number.
--   * Change class is gone from both Check-ins and Change Requests. Every
--     advance is a release, so Major/Minor/Iteration no longer gate anything,
--     and Part numbers become user-owned free text with no reserve/official/
--     free lifecycle.
--   * `nodes.release_state` is gone. The current release of a Part is
--     `parts.current_release_id` and nothing else; superseded is derivable by
--     absence. This makes the coming freeze insert-only and removes the
--     deferred-constraint dance around supersede updates.
--   * Change-control mode moves from three values per Part to a binary
--     `projects.flow_mode`. Both halves must land here: the backend path
--     resolver has nothing to read if the column arrives in a later migration.

-- ---------------------------------------------------------------------------
-- Flow mode: project-level and binary.
-- ---------------------------------------------------------------------------

alter table public.projects
  add column flow_mode text not null default 'fast';

alter table public.projects
  add constraint projects_flow_mode_valid
  check (flow_mode in ('fast', 'governed'));

-- Any Part that asked for Change Requests at all makes its whole project
-- governed; only an all-'off' project stays fast.
update public.projects as project
set flow_mode = 'governed',
    updated_at = now()
where exists (
  select 1
  from public.parts as part
  where part.org_id = project.org_id
    and part.project_id = project.id
    and part.mode <> 'off'
);

alter table public.parts
  drop column mode;

comment on column public.projects.flow_mode is
  'Change-control flow for the whole project: fast advances immediately, governed routes every advance through a Change Request. Toggled only while the project is quiescent.';

-- ---------------------------------------------------------------------------
-- Integer revision numbers.
-- ---------------------------------------------------------------------------

alter table public.nodes
  add column revision_number integer;

update public.nodes as node
set revision_number = ordered.revision_number
from (
  select
    id,
    (row_number() over (
      partition by part_id
      order by released_at, created_at, id
    ))::integer as revision_number
  from public.nodes
  where kind = 'release'
) as ordered
where node.id = ordered.id;

-- Every release label in the wild is a generated "Rev A" or "Initial release".
-- The number is the identity now, so the label carries nothing.
update public.nodes
set label = null
where kind = 'release'
  and label is not null;

-- release_state's dependents have to come off before the column can.
alter table public.parts
  drop constraint parts_current_release_same_part_fkey;

alter table public.parts
  drop column current_release_state;

drop index public.nodes_one_current_release_per_part;

alter table public.nodes
  drop constraint nodes_id_part_id_kind_release_state_key;

alter table public.nodes
  drop constraint nodes_kind_fields_disjoint,
  drop constraint nodes_release_state_valid,
  drop column release_state,
  drop column revision_label;

alter table public.parts
  add constraint parts_current_release_same_part_fkey
  foreign key (current_release_id, id, current_release_kind)
  references public.nodes (id, part_id, kind)
  deferrable initially immediate;

alter table public.nodes
  add constraint nodes_revision_number_positive
  check (revision_number is null or revision_number >= 1);

alter table public.nodes
  add constraint nodes_kind_fields_disjoint check (
    (
      kind = 'release'
      and revision_number is not null
      and released_at is not null
      and change_state is null
      and path is null
      and based_on_release_id is null
      and archived_at is null
      and archive_reason is null
    )
    or
    (
      kind = 'change'
      and revision_number is null
      and released_at is null
      and released_by is null
      and promoted_checkin_id is null
      and incorporates_node_id is null
      and change_state is not null
      and path is not null
    )
  );

create unique index nodes_part_revision_number_unique
  on public.nodes (part_id, revision_number)
  where kind = 'release';

comment on column public.nodes.revision_number is
  'Revision N of this Part: an integer restarting at 1 per Part and advancing by one. Immutable once written.';

-- Uniqueness is declarative; "starts at 1, no gaps" needs a statement-visible
-- check. An AFTER trigger sees every row of a multi-row insert, so a freeze
-- that mints one revision per dirty assembly in one statement validates too.
create function private.enforce_release_revision_sequence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.revision_number = 1 then
    return null;
  end if;

  if not exists (
    select 1
    from public.nodes as prior
    where prior.part_id = new.part_id
      and prior.kind = 'release'
      and prior.revision_number = new.revision_number - 1
  ) then
    raise check_violation using
      message = 'Revision numbers start at 1 and advance by one',
      constraint = 'nodes_revision_number_sequential';
  end if;

  return null;
end;
$$;

revoke all on function private.enforce_release_revision_sequence()
from public, anon, authenticated;

create trigger "03_release_revision_sequence"
after insert on public.nodes
for each row
when (new.kind = 'release')
execute function private.enforce_release_revision_sequence();

create function private.enforce_release_revision_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise check_violation using
    message = 'A released revision number is immutable',
    constraint = 'nodes_revision_number_immutable';
end;
$$;

revoke all on function private.enforce_release_revision_immutable()
from public, anon, authenticated;

create trigger "03_release_revision_immutable"
before update on public.nodes
for each row
when (
  old.kind = 'release'
  and new.revision_number is distinct from old.revision_number
)
execute function private.enforce_release_revision_immutable();

-- ---------------------------------------------------------------------------
-- Change class, and the Part-number reservation lifecycle it gated.
-- ---------------------------------------------------------------------------

alter table public.checkins
  drop constraint checkins_change_class_valid,
  drop column change_class;

alter table public.change_requests
  drop constraint change_requests_part_number_valid,
  drop constraint change_requests_change_class_valid,
  drop column change_class;

-- The Major-implies-part-number rule is rewritten, not dropped: a Part number
-- is optional free text, but when supplied it still has to be a usable one.
alter table public.change_requests
  add constraint change_requests_part_number_valid check (
    part_number is null
    or (
      btrim(part_number) <> ''
      and char_length(btrim(part_number)) <= 128
    )
  );

drop table public.part_number_reservations;

-- ---------------------------------------------------------------------------
-- Mode stamp: the change node's `path` already records how each change ran.
-- ---------------------------------------------------------------------------

alter table public.checkins
  drop constraint checkins_mode_stamp_valid,
  drop column mode_stamp;
