// Drawing looks (card AN1, build items 4 and 5; DECISIONS "AN1 annotations on pins" R3-2C as amended by builder choice 2,
// R3-3A, R4 9A, B3, B5; AD1). The inks, the widths, the highlighter rule, the dashed line, the head sizes, the one pass
// over the parts (AD1), and one cached material per colour, width, opacity and dash, on H1's line-look.js pattern.
//
// The four inks mirror the x- locals in frame.css (`--x-ink-red`, `--x-ink-orange`, `--x-ink-green`, `--x-ink-blue`, the
// same in `:root` and `html.dark`; the design system is locked at v1.9, so they are viewer locals, never sheet edits); a
// unit test checks that the two agree. The inks are the same in both themes, as is a custom colour, so a theme switch
// keeps every drawing material.
//
// Pure: no Three.js and no DOM. Widths are CSS px on screen at any zoom (R3-3A), as the Measure lines.

export const INKS = Object.freeze([
  Object.freeze({key: 'red', name: 'Red', colour: '#e03131'}),
  // Builder choice 2 (27 Sep): the second ink is orange, tooltip "Orange" (the mockup's "Yellow" is superseded).
  Object.freeze({key: 'orange', name: 'Orange', colour: '#f08c00'}),
  Object.freeze({key: 'green', name: 'Green', colour: '#2f9e44'}),
  Object.freeze({key: 'blue', name: 'Blue', colour: '#1971c2'}),
]);
export const DEFAULT_INK = INKS[0].colour;
export const inkName = colour => INKS.find(ink => ink.colour === String(colour || '').toLowerCase())?.name || null;

// R3-3A: Thin 2, Medium 3 (the default), Thick 5, plus a custom 1 to 12.
export const WIDTH_PRESETS = Object.freeze([
  Object.freeze({name: 'Thin', width: 2}),
  Object.freeze({name: 'Medium', width: 3}),
  Object.freeze({name: 'Thick', width: 5}),
]);
export const DEFAULT_WIDTH = 3;

// The highlighter: 4x the width, 40% opacity, drawn under the other strokes.
export const HIGHLIGHTER = Object.freeze({widthFactor: 4, opacity: 0.4});
// The dashed line: dash 2.4w, gap 2w, butt caps.
export const DASH = Object.freeze({dash: 2.4, gap: 2});
// Heads grow with the width (B3, R4 9A): max(8, 4w) px long; a dot's radius is a third of that; a filled head shortens
// its line by 0.8 of it so the tip stays crisp.
export const headSize = width => Math.max(8, 4 * (Number(width) || 0));
export const dotRadius = width => headSize(width) / 3;
export const FILLED_CUT = 0.8;
export const filledCut = width => FILLED_CUT * headSize(width);

// AD1 (DECISIONS "Drawings at full strength AD1", reversing B5's two passes for drawings): every stroke draws once, with
// the depth test off, at full strength, over the parts in front of it; the highlighter at its own 40%, the same in front
// of and behind a part. GD&T frames, text callouts, their leaders and pins keep their 50% fade behind a part (not here).
export const PASSES = Object.freeze(['over']);
export const PASS_OPACITY = Object.freeze({over: 1});

const round3 = value => Math.round(value * 1000) / 1000;

// The look of one stroke: {colour, width (drawn px), opacity, pass, depthTest, dashed, dashSize, gapSize, under}.
// `opacity` is the drawing's (the visibility rule and the edge-on gate); the highlighter's 40% multiplies in.
export function strokeLook(stroke, {opacity = 1} = {}) {
  const high = stroke?.tool === 'high';
  const width = (stroke?.width || DEFAULT_WIDTH) * (high ? HIGHLIGHTER.widthFactor : 1);
  const dashed = stroke?.tool === 'dash';
  return {
    colour: String(stroke?.colour || DEFAULT_INK).toLowerCase(),
    width,
    opacity: round3((high ? HIGHLIGHTER.opacity : 1) * PASS_OPACITY.over * Math.max(0, Math.min(1, opacity))),
    pass: 'over',
    depthTest: false,
    dashed,
    dashSize: dashed ? DASH.dash * stroke.width : 0,
    gapSize: dashed ? DASH.gap * stroke.width : 0,
    under: high,
  };
}

// A stroke's one look (AD1), or none when the drawing is hidden.
export const strokeLooks = (stroke, {opacity = 1} = {}) => opacity > 0 ? [strokeLook(stroke, {opacity})] : [];

// The x- locals this module mirrors (frame.css, `:root` and `html.dark`), for the agreement test and the port.
export const X_LOCALS = Object.freeze(Object.fromEntries(INKS.map(ink => [`--x-ink-${ink.key}`, ink.colour])));

// One material per colour, width, opacity and dash (one pass since AD1), made once by `make(look)` and reused by every stroke of that
// look. Recolouring or re-widthing a stroke takes another material from here; its geometry stays. Nothing is disposed
// until `dispose()` (a new model).
export function createDrawingMaterials(make) {
  const cache = new Map();
  const keyOf = look => `${look.colour}|${look.width}|${look.opacity}|${look.dashed ? 'dash' : 'solid'}`;
  return {
    keyOf,
    get(look) {
      const key = keyOf(look);
      if (!cache.has(key)) {
        const material = make(look);
        if (!material) return null;
        cache.set(key, material);
      }
      return cache.get(key);
    },
    get size() { return cache.size; },
    get keys() { return [...cache.keys()]; },
    dispose() {
      for (const material of cache.values()) material?.dispose?.();
      const had = cache.size;
      cache.clear();
      return had;
    },
  };
}
