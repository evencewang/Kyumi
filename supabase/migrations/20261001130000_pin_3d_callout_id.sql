-- pin-3d-callout-id: the pin keeps its callout (cad-lab-port-v2 card 3.11f; Port Fixes batch-1
-- R6 13A, overnight call 15; design D7).
--
-- private.is_valid_annotation_payload is re-created with one change: the pin_3d branch's key
-- list gains calloutId, the GD&T callout the Issue was raised from (a uuid string, checked by
-- the API in _pin_placement; the database checks the key name only, as it does for the other
-- optional keys). Everything else is the function as 20260930110000_pin_3d_lab_geometry.sql
-- created it. The constraint annotations_payload_valid is unchanged (it calls this function).
-- No table and no data change: existing pins are untouched and still valid, and the erasure
-- inventory (private.organization_erasure_inventory) needs no re-creation.
-- Safe to re-run: create or replace with the same definition.

CREATE OR REPLACE FUNCTION "private"."is_valid_annotation_payload"("p_shape" "public"."annotation_shape", "p_page_number" integer, "p_x" numeric, "p_y" numeric, "p_geometry" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO 'pg_catalog'
    AS $$
declare
  v_key_count integer;
  v_key text;
  v_value jsonb;
  v_camera jsonb;
begin
  if p_shape is null
    or p_page_number is null
    or p_page_number not between 1 and 10000
    or p_geometry is null
    or jsonb_typeof(p_geometry) <> 'object'
  then
    return false;
  end if;

  -- Bound raw top-level cardinality before serializing or validating values.
  select count(*)::integer
  into v_key_count
  from (
    select 1
    from jsonb_object_keys(p_geometry)
    limit 65
  ) as bounded_keys;
  if v_key_count > 64 then
    return false;
  end if;

  if octet_length(p_geometry::text) > 1048576 then
    return false;
  end if;

  if (p_x is null) <> (p_y is null) then
    return false;
  end if;
  if p_x is not null and (
    p_x::text in ('NaN', 'Infinity', '-Infinity')
    or p_y::text in ('NaN', 'Infinity', '-Infinity')
    or p_x not between 0 and 100
    or p_y not between 0 and 100
  ) then
    return false;
  end if;

  if p_shape in ('pin', 'gdt', 'arrow', 'rect', 'circle', 'text')
    and p_x is null
  then
    return false;
  end if;
  if p_shape = 'pin_3d' and p_x is not null then
    return false;
  end if;

  if p_shape = 'freehand' then
    return private.is_valid_thread_markup_geometry(p_geometry);
  end if;

  if p_shape = 'pin' then
    return (p_geometry - array['labelOffset']::text[]) = '{}'::jsonb
      and (
        not (p_geometry ? 'labelOffset')
        or private.is_valid_annotation_label_offset(p_geometry -> 'labelOffset')
      );
  end if;

  if p_shape = 'pin_3d' then
    -- The lab viewer's pin record (cad-lab-port-v2 D7, R4-1A): the key names, the two
    -- required vectors and the drawings size are checked here; the API checks the rest
    -- (`_pin_placement`), and the viewer owns what is inside anchor, savedCut and drawings.
    -- calloutId (3.11f, batch-1 R6 13A): the GD&T callout the Issue was raised from; the
    -- API checks it is a uuid string.
    if not (p_geometry ?& array['position', 'normal']::text[])
      or (p_geometry - array[
        'position', 'normal', 'labelOffset', 'headOffset3d', 'cameraState',
        'anchor', 'savedCut', 'drawings', 'calloutId'
      ]::text[]) <> '{}'::jsonb
      or not private.is_valid_annotation_vector3(p_geometry -> 'position')
      or not private.is_valid_annotation_vector3(p_geometry -> 'normal')
    then
      return false;
    end if;

    if p_geometry ? 'drawings'
      and (p_geometry -> 'drawings') <> 'null'::jsonb
      and (
        jsonb_typeof(p_geometry -> 'drawings') <> 'object'
        or octet_length((p_geometry -> 'drawings')::text) > 65536
      )
    then
      return false;
    end if;

    return true;
  end if;

  if p_shape = 'gdt' then
    if not (p_geometry ?& array[
      'symbol', 'tolerance', 'hasDiameter', 'modifier',
      'datumA', 'datumB', 'datumC'
    ]::text[])
      or (p_geometry - array[
        'symbol', 'tolerance', 'hasDiameter', 'modifier',
        'datumA', 'datumB', 'datumC', 'labelOffset',
        'frameOffsetX', 'frameOffsetY'
      ]::text[]) <> '{}'::jsonb
      or jsonb_typeof(p_geometry -> 'symbol') <> 'string'
      or (p_geometry ->> 'symbol') not in (
        'flatness', 'straightness', 'circularity', 'cylindricity',
        'parallelism', 'perpendicularity', 'angularity', 'position',
        'concentricity', 'symmetry', 'circularRunout', 'totalRunout',
        'profileLine', 'profileSurface'
      )
      or jsonb_typeof(p_geometry -> 'tolerance') <> 'string'
      or char_length(p_geometry ->> 'tolerance') not between 1 and 100
      or jsonb_typeof(p_geometry -> 'hasDiameter') <> 'boolean'
    then
      return false;
    end if;

    if (p_geometry -> 'modifier') <> 'null'::jsonb
      and (
        jsonb_typeof(p_geometry -> 'modifier') <> 'string'
        or (p_geometry ->> 'modifier') not in ('M', 'L', 'S')
      )
    then
      return false;
    end if;

    foreach v_key in array array['datumA', 'datumB', 'datumC'] loop
      v_value := p_geometry -> v_key;
      if v_value <> 'null'::jsonb and (
        jsonb_typeof(v_value) <> 'string'
        or char_length(v_value #>> '{}') > 16
      ) then
        return false;
      end if;
    end loop;

    if p_geometry ? 'labelOffset'
      and not private.is_valid_annotation_label_offset(p_geometry -> 'labelOffset')
    then
      return false;
    end if;
    if p_geometry ? 'frameOffsetX'
      and not private.is_finite_json_number(p_geometry -> 'frameOffsetX', -10000, 10000)
    then
      return false;
    end if;
    if p_geometry ? 'frameOffsetY'
      and not private.is_finite_json_number(p_geometry -> 'frameOffsetY', -10000, 10000)
    then
      return false;
    end if;
    return true;
  end if;

  -- Legacy inactive shapes remain a bounded flat scalar object. This prevents
  -- arbitrary nested payloads while retaining their existing scalar metadata.
  if v_key_count > 16 then
    return false;
  end if;
  for v_key, v_value in select key, value from jsonb_each(p_geometry) loop
    if jsonb_typeof(v_value) in ('array', 'object') then
      return false;
    end if;
    if jsonb_typeof(v_value) = 'string'
      and char_length(v_value #>> '{}') > 20000
    then
      return false;
    end if;
    if jsonb_typeof(v_value) = 'number'
      and not private.is_finite_json_number(
        v_value,
        -1000000000,
        1000000000
      )
    then
      return false;
    end if;
  end loop;
  return true;
exception
  when others then
    return false;
end;
$$;
