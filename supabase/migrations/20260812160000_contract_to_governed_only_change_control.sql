-- Coordinated contraction. Run only after the authorized blocker inventory in
-- 20260812150000 has been drained through completion or explicit abandon.
-- No unresolved work is rewritten, approved, or silently unlocked here.


lock table public.projects in access exclusive mode;
lock table public.parts in share row exclusive mode;
lock table public.nodes in share row exclusive mode;
lock table public.structural_operations in share row exclusive mode;
lock table public.product_structure_operations in share row exclusive mode;

do $$
declare
  blocker_count bigint;
begin
  select count(*)
  into blocker_count
  from private.governed_cutover_blockers;

  if blocker_count <> 0 then
    raise exception 'Governed-only cutover blocked by % unresolved Fast work item(s)',
      blocker_count using errcode = '55000';
  end if;

  if exists (
    select 1
    from public.structural_operations
    where state = 'pending'
      and not exists (
        select 1
        from public.nodes
        where nodes.structural_operation_id = structural_operations.id
          and nodes.path = 'governed'
      )
  ) then
    raise exception 'Governed-only cutover blocked by an unresolved legacy structural operation'
      using errcode = '55000';
  end if;
end;
$$;

update public.projects
set flow_mode = 'governed',
    updated_at = now()
where flow_mode <> 'governed';

drop trigger if exists governed_only_project_mode on public.projects;
drop function if exists private.reject_new_fast_project_mode();

alter table public.projects
  drop constraint if exists projects_flow_mode_valid,
  drop column flow_mode;
