-- Display provenance is separate from updated_at/structure versions. Historical
-- generic timestamps also include non-content writes, so their semantic date is
-- unknown until the next content write. No fabricated rollout-time backfill.
alter table public.projects add column content_updated_at timestamptz;
alter table public.parts add column content_updated_at timestamptz;

create function public.stamp_catalog_content_date() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if TG_OP = 'INSERT' then
    NEW.content_updated_at := NEW.created_at;
  elsif TG_TABLE_NAME = 'projects' then
    if (NEW.name, NEW.description, NEW.project_number) is distinct from
       (OLD.name, OLD.description, OLD.project_number) then
      NEW.content_updated_at := clock_timestamp();
    end if;
  elsif (NEW.name, NEW.kind, NEW.part_number, NEW.current_release_id,
         NEW.deleted_at, NEW.archived_at) is distinct from
        (OLD.name, OLD.kind, OLD.part_number, OLD.current_release_id,
         OLD.deleted_at, OLD.archived_at) then
    -- parent_part_id is a compatibility placement mirror, not Part content.
    NEW.content_updated_at := clock_timestamp();
  end if;
  return NEW;
end $$;
revoke all on function public.stamp_catalog_content_date() from public, anon, authenticated;
create trigger catalog_project_content_date before insert or update on public.projects
  for each row execute function public.stamp_catalog_content_date();
create trigger catalog_part_content_date before insert or update on public.parts
  for each row execute function public.stamp_catalog_content_date();

-- All writes still use the caller's existing scoped executor/RLS. No definer,
-- new browser privilege, or alternative mutation path. A failed timestamp write
-- rolls back the original write with it.
create function public.propagate_catalog_content_date() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  source_row jsonb := case when TG_OP = 'DELETE' then to_jsonb(OLD) else to_jsonb(NEW) end;
  old_row jsonb := case when TG_OP = 'INSERT' then '{}'::jsonb else to_jsonb(OLD) end;
  org uuid := (source_row->>'org_id')::uuid;
  project uuid := (source_row->>'project_id')::uuid;
  part uuid;
  stamp timestamptz := clock_timestamp();
begin
  if TG_TABLE_NAME = 'parts' then
    if TG_OP = 'UPDATE' and NEW.content_updated_at is not distinct from OLD.content_updated_at then
      return null;
    end if;
  elsif TG_TABLE_NAME = 'files' then
    if TG_OP = 'UPDATE' and
      (source_row->'name', source_row->'current_version_id', source_row->'deleted_at') is not distinct from
      (old_row->'name', old_row->'current_version_id', old_row->'deleted_at') then
      return null;
    end if;
    -- A file's saved content affects each owning definition, not its placements.
    update public.parts p set content_updated_at = greatest(p.content_updated_at, stamp)
    where p.org_id = org and p.id in (
      select m.part_id from public.part_members m where m.org_id = org
        and m.file_id = (source_row->>'id')::uuid
    );
  elsif TG_TABLE_NAME = 'part_members' then
    if TG_OP = 'UPDATE' and
      (source_row->'part_id', source_row->'file_id', source_row->'role') is not distinct from
      (old_row->'part_id', old_row->'file_id', old_row->'role') then return null; end if;
    part := (source_row->>'part_id')::uuid;
    update public.parts p set content_updated_at = greatest(p.content_updated_at, stamp) where p.org_id = org and p.id = part;
    -- A re-home, if ever supported here, also updates the source definition.
    if TG_OP = 'UPDATE' and old_row->>'part_id' <> source_row->>'part_id' then
      update public.parts p set content_updated_at = greatest(p.content_updated_at, stamp)
      where p.org_id = org and p.id = (old_row->>'part_id')::uuid;
    end if;
    return null; -- the Part trigger propagated the project date
  elsif TG_TABLE_NAME = 'related_file_associations' then
    if TG_OP = 'UPDATE' and
      (source_row->'classification', source_row->'removed_at') is not distinct from
      (old_row->'classification', old_row->'removed_at') then return null; end if;
    update public.parts p set content_updated_at = greatest(p.content_updated_at, stamp)
    where p.org_id = org and p.id in (
      select n.part_id from public.nodes n where n.org_id = org
        and n.id = (source_row->>'checkin_id')::uuid
    );
    return null;
  elsif TG_TABLE_NAME = 'nodes' then
    -- Opening/processing a change is not saving a revision/check-in.
    if source_row->>'kind' not in ('release', 'checkin') then return null; end if;
    if TG_OP = 'UPDATE' and
      (source_row->'label', source_row->'revision_number', source_row->'promoted_checkin_id', source_row->'released_at') is not distinct from
      (old_row->'label', old_row->'revision_number', old_row->'promoted_checkin_id', old_row->'released_at') then return null; end if;
    update public.parts p set content_updated_at = greatest(p.content_updated_at, stamp)
    where p.org_id = org and p.id = (source_row->>'part_id')::uuid;
    return null;
  elsif TG_TABLE_NAME = 'assembly_usages' then
    if TG_OP = 'UPDATE' and
      (source_row - ARRAY['updated_at','row_version']) is not distinct from
      (old_row - ARRAY['updated_at','row_version']) then return null; end if;
  end if;
  if project is not null then
    update public.projects p set content_updated_at = greatest(p.content_updated_at, stamp) where p.org_id = org and p.id = project;
  end if;
  return null;
end $$;
revoke all on function public.propagate_catalog_content_date() from public, anon, authenticated;
create trigger catalog_parts_content_changed after insert or update or delete on public.parts
  for each row execute function public.propagate_catalog_content_date();
create trigger catalog_files_content_changed after insert or update or delete on public.files
  for each row execute function public.propagate_catalog_content_date();
create trigger catalog_members_content_changed after insert or update or delete on public.part_members
  for each row execute function public.propagate_catalog_content_date();
create trigger catalog_nodes_content_changed after insert or update or delete on public.nodes
  for each row execute function public.propagate_catalog_content_date();
create trigger catalog_usages_content_changed after insert or update or delete on public.assembly_usages
  for each row execute function public.propagate_catalog_content_date();

create trigger catalog_related_content_changed after insert or update or delete on public.related_file_associations
  for each row execute function public.propagate_catalog_content_date();

create index projects_content_updated_idx on public.projects(org_id, content_updated_at desc, id);
create index parts_content_updated_idx on public.parts(org_id, project_id, content_updated_at desc, id);
