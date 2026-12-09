alter table public.checkins
  add column tags text[] not null default '{}'::text[];

alter table public.checkins
  add constraint checkins_tags_allowed
  check (
    tags <@ array[
      'design_change',
      'fix',
      'investigation',
      'cost',
      'manufacturability',
      'supplier_request',
      'okt',
      'nokt'
    ]::text[]
  ),
  add constraint checkins_tags_unique
  check (
    cardinality(array_positions(tags, 'design_change')) <= 1
    and cardinality(array_positions(tags, 'fix')) <= 1
    and cardinality(array_positions(tags, 'investigation')) <= 1
    and cardinality(array_positions(tags, 'cost')) <= 1
    and cardinality(array_positions(tags, 'manufacturability')) <= 1
    and cardinality(array_positions(tags, 'supplier_request')) <= 1
    and cardinality(array_positions(tags, 'okt')) <= 1
    and cardinality(array_positions(tags, 'nokt')) <= 1
  ),
  add constraint checkins_tags_outcome_exclusive
  check (not (tags @> array['okt', 'nokt']::text[]));

comment on column public.checkins.tags is
  'Immutable controlled purpose and OKT/NOKT outcome tags authored with the check-in fileset.';
