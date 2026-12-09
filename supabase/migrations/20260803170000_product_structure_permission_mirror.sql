-- Mirror explicit structural permission overrides onto the granular
-- Product Structure actions, then retire the decomposed key (change 3).
--
-- Fixed-role presets are backend registry state and were remapped there:
-- roles with `part.create` gained `part.place`, roles with `part.move`
-- gained `part.edit_usage`, and `part.delete` was replaced by `part.remove`
-- plus `part.archive`. What the database owns is the EXPLICIT per-member
-- three-state overrides in `project_members.permissions_added` /
-- `permissions_removed`, and those must carry their prior intent onto the
-- new keys without inventing state:
--
--   explicit part.create  -> mirror to part.place
--   explicit part.move    -> mirror to part.edit_usage
--   explicit part.delete  -> mirror to part.remove AND part.archive,
--                            then the part.delete entry itself is REMOVED
--
-- `part.delete` is retired because the backend debaselined it: the policy
-- engine's fail-closed override allowlist is the baseline key set, so a
-- stored override still carrying `part.delete` raises a configuration error
-- on every decision and locks the member out of the whole project. Its
-- intent survives on the two granular keys. `part.create` / `part.move`
-- remain live actions and are kept.
--
-- Rules, in order of precedence:
--   * A pre-existing explicit target state is preserved untouched.
--   * A contradictory collision resolves to deny and is recorded in the
--     membership audit — in BOTH directions: source-deny/target-allow flips
--     the target to deny; source-allow/target-deny leaves the deny in place
--     (no array change) but still records the contradiction.
--   * An absent source stays inherited — nothing is invented.
--   * Added and removed arrays never overlap (verified at the end).
--
-- Idempotent by construction: mirrors and the retirement re-run to no-ops,
-- and the audit insert is guarded so an identical observation (including a
-- collision-only pass that changes no arrays) is recorded exactly once.

create or replace function private.mirror_product_structure_permissions()
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_mirrored integer := 0;
  v_member record;
  v_pairs constant jsonb := '[
    {"source": "part.create", "targets": ["part.place"]},
    {"source": "part.move",   "targets": ["part.edit_usage"]},
    {"source": "part.delete", "targets": ["part.remove", "part.archive"]}
  ]'::jsonb;
  v_pair jsonb;
  v_target text;
  v_added text[];
  v_removed text[];
  v_changed boolean;
  v_collisions jsonb;
begin
  for v_member in
    select org_id, project_id, user_id, permissions_added, permissions_removed
    from public.project_members
    where permissions_added && array['part.create', 'part.move', 'part.delete']
       or permissions_removed && array['part.create', 'part.move', 'part.delete']
  loop
    v_added := coalesce(v_member.permissions_added, '{}');
    v_removed := coalesce(v_member.permissions_removed, '{}');
    v_changed := false;
    v_collisions := '[]'::jsonb;

    for v_pair in select * from jsonb_array_elements(v_pairs) loop
      for v_target in
        select * from jsonb_array_elements_text(v_pair -> 'targets')
      loop
        -- A pre-existing explicit target state wins outright; contradictions
        -- with the source resolve to deny and are recorded either way.
        if v_target = any(v_added) or v_target = any(v_removed) then
          if (v_pair ->> 'source') = any(v_removed)
             and v_target = any(v_added) then
            v_added := array_remove(v_added, v_target);
            v_removed := array_append(v_removed, v_target);
            v_changed := true;
            v_collisions := v_collisions || jsonb_build_object(
              'source', v_pair ->> 'source',
              'target', v_target,
              'resolution', 'deny_wins'
            );
          elsif (v_pair ->> 'source') = any(v_added)
             and v_target = any(v_removed) then
            -- Deny already authoritative on the target; nothing to change,
            -- but the contradiction must not vanish silently.
            v_collisions := v_collisions || jsonb_build_object(
              'source', v_pair ->> 'source',
              'target', v_target,
              'resolution', 'deny_wins'
            );
          end if;
          continue;
        end if;
        if (v_pair ->> 'source') = any(v_removed) then
          v_removed := array_append(v_removed, v_target);
          v_changed := true;
        elsif (v_pair ->> 'source') = any(v_added) then
          v_added := array_append(v_added, v_target);
          v_changed := true;
        end if;
      end loop;
    end loop;

    -- Retire the decomposed key AFTER its intent has been mirrored.
    if 'part.delete' = any(v_added) or 'part.delete' = any(v_removed) then
      v_added := array_remove(v_added, 'part.delete');
      v_removed := array_remove(v_removed, 'part.delete');
      v_changed := true;
    end if;

    if v_changed or v_collisions <> '[]'::jsonb then
      if v_added && v_removed then
        raise exception 'permission mirror produced overlapping arrays for %/%',
          v_member.project_id, v_member.user_id;
      end if;
      if v_changed then
        update public.project_members
        set permissions_added = v_added,
            permissions_removed = v_removed
        where org_id = v_member.org_id
          and project_id = v_member.project_id
          and user_id = v_member.user_id;
      end if;

      insert into public.org_membership_audit (
        org_id, project_id, actor_user_id, target_user_id, action, metadata
      )
      select
        v_member.org_id,
        v_member.project_id,
        null,
        v_member.user_id,
        'project_member_access_set',
        jsonb_build_object(
          'migration', 'product-structure-permission-mirror',
          'permissions_added', to_jsonb(v_added),
          'permissions_removed', to_jsonb(v_removed),
          'collisions', v_collisions
        )
      where not exists (
        select 1 from public.org_membership_audit
        where project_id = v_member.project_id
          and target_user_id = v_member.user_id
          and action = 'project_member_access_set'
          and metadata ->> 'migration' = 'product-structure-permission-mirror'
          and metadata -> 'permissions_added' = to_jsonb(v_added)
          and metadata -> 'permissions_removed' = to_jsonb(v_removed)
          and metadata -> 'collisions' = v_collisions
      );
      if found then
        v_mirrored := v_mirrored + 1;
      end if;
    end if;
  end loop;
  return v_mirrored;
end;
$$;

revoke all on function private.mirror_product_structure_permissions()
from public, anon, authenticated;

-- Run the mirror once at deploy; retries and tests may call it again — a
-- second pass finds every mirror explicit, the retired key absent, and every
-- collision already recorded, so it changes nothing.
select private.mirror_product_structure_permissions();
