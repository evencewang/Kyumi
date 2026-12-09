-- Batch 25 (2D markup tools, Jimmy 18 Sep 2026): freehand markup geometry now
-- carries more than a black or red pen. Widen the one validator that both the
-- annotations payload check and the freehand scope trigger call, keeping every
-- existing bound (100 strokes, 2000 points per stroke, 10000 points, 1 MiB,
-- percent coordinates) and every record written before this change valid.
--
-- A stroke is {color, width, points} plus optional:
--   kind      'pen' | 'highlighter' | 'arrow' | 'rect' | 'ellipse' | 'text'
--             (absent means pen)
--   text      the text box's content, kind 'text' only, 1..500 characters
--   fontSize  the text box's size in px, kind 'text' only, integer 8..72
-- color is 'black' | 'red' (legacy names) or '#rrggbb'.
-- width is 4..24 (integer) for a highlighter, otherwise 1..6 in halves.
-- arrow, rect and ellipse have exactly two points; text has exactly one.

CREATE OR REPLACE FUNCTION "private"."is_valid_thread_markup_geometry"("p_geometry" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
declare
  v_strokes jsonb;
  v_stroke jsonb;
  v_points jsonb;
  v_point jsonb;
  v_kind text;
  v_color text;
  v_width numeric;
  v_font_size numeric;
  v_x numeric;
  v_y numeric;
  v_total_points integer := 0;
begin
  if jsonb_typeof(p_geometry) <> 'object'
    or not (p_geometry ? 'strokes')
  then
    return false;
  end if;

  if p_geometry ? 'hasCaption'
    and jsonb_typeof(p_geometry -> 'hasCaption') <> 'boolean'
  then
    return false;
  end if;

  v_strokes := p_geometry -> 'strokes';
  if jsonb_typeof(v_strokes) <> 'array'
    or jsonb_array_length(v_strokes) > 100
  then
    return false;
  end if;

  -- Reject excessive nested cardinality before serializing or walking every
  -- coordinate. This keeps adversarial validation work predictably bounded.
  for v_stroke in select value from jsonb_array_elements(v_strokes)
  loop
    if jsonb_typeof(v_stroke) <> 'object'
      or not (v_stroke ? 'points')
    then
      return false;
    end if;
    v_points := v_stroke -> 'points';
    if jsonb_typeof(v_points) <> 'array'
      or jsonb_array_length(v_points) = 0
      or jsonb_array_length(v_points) > 2000
    then
      return false;
    end if;
    v_total_points := v_total_points + jsonb_array_length(v_points);
    if v_total_points > 10000 then
      return false;
    end if;
  end loop;

  if octet_length(p_geometry::text) > 1048576
    or (p_geometry - array['strokes', 'hasCaption']::text[]) <> '{}'::jsonb
  then
    return false;
  end if;

  v_total_points := 0;

  for v_stroke in select value from jsonb_array_elements(v_strokes)
  loop
    if jsonb_typeof(v_stroke) <> 'object'
      or not (v_stroke ?& array['color', 'width', 'points']::text[])
      or (v_stroke - array['kind', 'color', 'width', 'points', 'text', 'fontSize']::text[]) <> '{}'::jsonb
      or jsonb_typeof(v_stroke -> 'color') <> 'string'
      or jsonb_typeof(v_stroke -> 'width') <> 'number'
    then
      return false;
    end if;

    -- Kind: absent is a pen stroke written before Batch 25.
    if v_stroke ? 'kind' then
      if jsonb_typeof(v_stroke -> 'kind') <> 'string' then
        return false;
      end if;
      v_kind := v_stroke ->> 'kind';
      if v_kind not in ('pen', 'highlighter', 'arrow', 'rect', 'ellipse', 'text') then
        return false;
      end if;
    else
      v_kind := 'pen';
    end if;

    -- Colour: the two legacy names, or a hex triplet.
    v_color := v_stroke ->> 'color';
    if v_color not in ('black', 'red')
      and v_color !~ '^#[0-9a-fA-F]{6}$'
    then
      return false;
    end if;

    -- Width: the highlighter nib is wide and whole; every other kind keeps the
    -- pen's 1..6 in halves.
    v_width := (v_stroke ->> 'width')::numeric;
    if v_width::text = 'NaN' then
      return false;
    end if;
    if v_kind = 'highlighter' then
      if v_width < 4 or v_width > 24 or mod(v_width, 1) <> 0 then
        return false;
      end if;
    elsif v_width < 1 or v_width > 6 or mod(v_width * 2, 1) <> 0 then
      return false;
    end if;

    -- Text fields belong to text strokes only, and text strokes need both.
    if v_kind = 'text' then
      if not (v_stroke ?& array['text', 'fontSize']::text[])
        or jsonb_typeof(v_stroke -> 'text') <> 'string'
        or jsonb_typeof(v_stroke -> 'fontSize') <> 'number'
        or char_length(v_stroke ->> 'text') < 1
        or char_length(v_stroke ->> 'text') > 500
      then
        return false;
      end if;
      v_font_size := (v_stroke ->> 'fontSize')::numeric;
      if v_font_size::text = 'NaN'
        or v_font_size < 8
        or v_font_size > 72
        or mod(v_font_size, 1) <> 0
      then
        return false;
      end if;
    elsif (v_stroke ? 'text') or (v_stroke ? 'fontSize') then
      return false;
    end if;

    v_points := v_stroke -> 'points';
    if jsonb_typeof(v_points) <> 'array'
      or jsonb_array_length(v_points) = 0
      or jsonb_array_length(v_points) > 2000
    then
      return false;
    end if;

    -- Point counts by kind: two corners for arrows and shapes, one anchor for text.
    if v_kind in ('arrow', 'rect', 'ellipse') and jsonb_array_length(v_points) <> 2 then
      return false;
    end if;
    if v_kind = 'text' and jsonb_array_length(v_points) <> 1 then
      return false;
    end if;

    v_total_points := v_total_points + jsonb_array_length(v_points);
    if v_total_points > 10000 then
      return false;
    end if;

    for v_point in select value from jsonb_array_elements(v_points)
    loop
      if jsonb_typeof(v_point) <> 'array'
        or jsonb_array_length(v_point) <> 2
        or jsonb_typeof(v_point -> 0) <> 'number'
        or jsonb_typeof(v_point -> 1) <> 'number'
      then
        return false;
      end if;

      v_x := (v_point ->> 0)::numeric;
      v_y := (v_point ->> 1)::numeric;
      if v_x::text = 'NaN' or v_y::text = 'NaN'
        or v_x < 0 or v_x > 100
        or v_y < 0 or v_y > 100
      then
        return false;
      end if;
    end loop;
  end loop;

  return true;
exception
  when others then
    return false;
end;
$$;
