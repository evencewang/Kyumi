// Line looks (card H1; DECISIONS 26 Sep 2026: "Edge highlights: alignment" and "picks", "Measure legs and distance
// line", "White casing: where it stays", "Highlights: last three picks", "Highlights and marks: final alignment
// answers" 1B, 2 and 5, "Final alignment round" 2A). One table of every line the lab draws, keyed by role, with a
// theme input. Every line is one solid line: no white casing, no dashes, no breaks. It reads by colour and width alone
// (highlights are not held to 3:1).
//
// The colours mirror the x- locals in frame.css (design system locked at v1.9: new values are viewer locals, never
// sheet edits); a unit test checks that the two agree. Bright teal (#1edbcb, --teal-bright) and ink (#143642, the
// light --text-primary, pinned as --x-mark-ink) come from the sheet.
//
// Pure: no Three.js and no DOM. The 3D highlight lines take one cached material per colour, width and theme from
// createLineMaterials, so a theme switch swaps materials and never rebuilds geometry.

export const LINE_COLOURS = Object.freeze({
  tealBright: '#1edbcb',
  tealMiddle: '#14a397',
  ink: '#143642',
  white: '#ffffff',
  hoverOrange: '#ff7a00',
  hoverOrangeDark: '#ff9a3d',
  // Card MX3c (ruling 2B): Dark see-through edges take the same pale steel as Dark wireframe edges (was grey #c5ced3).
  seeThroughDark: '#a8bcc6',
  // Card MX3c (DECISIONS 27 Sep 2026 "Dark wireframe edges" 1, W3): the model's own CAD edge ink, and pale steel, the
  // edge colour Wireframe takes in Dark (Light and the other display modes keep the ink). Two inks, never merged:
  // `edgeInk` #182127 is the CAD edges' only; `ink` #143642 is the lines' (and the Light see-through edges').
  edgeInk: '#182127',
  wireDark: '#a8bcc6',
  axisX: '#e5484d',
  axisY: '#2fa84f',
  axisZ: '#2f7ff0',
});

// The X, Y, Z leg labels: white chips whose letter and value take a darker shade of the axis colour, the same in Dark.
export const AXIS_TEXT = Object.freeze({X: '#c9383d', Y: '#23873f', Z: '#2566cc'});

// One bright teal wash everywhere (1B), at these levels (gap 2). A hovered part has an orange rim and no wash (gap 1);
// the Select Other and History previews have no wash (gap 4).
export const WASH = Object.freeze({colour: LINE_COLOURS.tealBright, faceHover: 0.5, faceSelected: 0.4, faceMeasure: 0.4, partSelected: 0.3});

const both = colour => Object.freeze({light: colour, dark: colour});

// Card MX3d (DECISIONS "Measure line colour scope"): the five Measure line colours, mirroring style.css --x-trace-* (a test
// keeps them in step). Only Ink changes with the theme. Which one a line takes: its host's data-colour (measure-cursor.js, measurement.js).
export const MEASURE_LINE_COLOURS = Object.freeze({ink: Object.freeze({light: LINE_COLOURS.ink, dark: '#c9d1d5'}), teal: both('#1fc8b8'),
  orange: both('#f08c00'), magenta: both('#e0218a'), yellow: both('#ffd400')});
const orange = Object.freeze({light: LINE_COLOURS.hoverOrange, dark: LINE_COLOURS.hoverOrangeDark});
const inkOrWhite = Object.freeze({light: LINE_COLOURS.ink, dark: LINE_COLOURS.white});

// `width` in CSS px; `hoverWidth` where a hovered line grows (a selected edge or an edge picked in Measure: no orange
// over a selection, gap 3).
export const LINE_LOOKS = Object.freeze({
  'edge-hover': Object.freeze({colour: orange, width: 2}),
  'edge-selected': Object.freeze({colour: both(LINE_COLOURS.tealBright), width: 3, hoverWidth: 4}),
  'edge-measure': Object.freeze({colour: both(LINE_COLOURS.tealMiddle), width: 3, hoverWidth: 4}),
  'part-hover': Object.freeze({colour: orange, width: 2}),
  'part-selected': Object.freeze({colour: both(LINE_COLOURS.tealBright), width: 2.5}),
  'face-hover': Object.freeze({colour: both(LINE_COLOURS.tealBright), width: 2}),
  'face-selected': Object.freeze({colour: both(LINE_COLOURS.tealMiddle), width: 2}),
  'face-measure': Object.freeze({colour: both(LINE_COLOURS.tealMiddle), width: 2}),
  preview: Object.freeze({colour: orange, width: 2}),
  'see-through': Object.freeze({colour: Object.freeze({light: LINE_COLOURS.ink, dark: LINE_COLOURS.seeThroughDark}), width: 1.25}),
  'leg-x': Object.freeze({colour: both(LINE_COLOURS.axisX), width: 1.5}),
  'leg-y': Object.freeze({colour: both(LINE_COLOURS.axisY), width: 1.5}),
  'leg-z': Object.freeze({colour: both(LINE_COLOURS.axisZ), width: 1.5}),
  // Card MX3d: the distance line takes the Measure line colour (the overlay's data-colour); this is its default
  // with no colour stored, Ink in Light and Orange in Dark (was ink or white).
  distance: Object.freeze({colour: Object.freeze({light: LINE_COLOURS.ink, dark: MEASURE_LINE_COLOURS.orange.dark}), width: 2.5}),
  leader: Object.freeze({colour: inkOrWhite, width: 1}),
  // Helpers (the Properties bounds box): a slate helper tone, 1 px, so it never reads as the model's own edges
  // (coordinator ruling, H1 visual check 3).
  helper: Object.freeze({colour: both('#5b6b74'), width: 1}),
});
export const LINE_ROLES = Object.freeze(Object.keys(LINE_LOOKS));
export const THEMES = Object.freeze(['light', 'dark']);

export const normalizeLineTheme = theme => theme === 'dark' ? 'dark' : 'light';

// Card MX3c (DECISIONS 27 Sep 2026 "Dark wireframe edges" 1, W3, and its coordinator call): the colour the model's own
// CAD edges draw in, by display mode and theme. Pale steel for Wireframe in Dark; the ink in Light and in the other
// display modes (Shaded with edges in Dark keeps the ink on the light grey parts). A see-through part takes the
// 'see-through' look over this (see-through.js).
export const cadEdgeColour = ({displayMode, theme} = {}) =>
  displayMode === 'wireframe' && normalizeLineTheme(theme) === 'dark' ? LINE_COLOURS.wireDark : LINE_COLOURS.edgeInk;

// The look of one role: {role, theme, colour, width}. `hovered` grows the roles that grow; the others ignore it.
export function lineLook(role, {theme = 'light', hovered = false} = {}) {
  const spec = LINE_LOOKS[role];
  if (!spec) throw new Error(`Unknown line role: ${role}`);
  const which = normalizeLineTheme(theme);
  return {role, theme: which, colour: spec.colour[which], width: hovered && spec.hoverWidth ? spec.hoverWidth : spec.width};
}

// The x- locals this module mirrors (frame.css, `:root` and `html.dark`), for the agreement test and the port.
export const X_LOCALS = Object.freeze({
  '--x-hover-orange': LINE_COLOURS.hoverOrange,
  '--x-hover-orange-dark': LINE_COLOURS.hoverOrangeDark,
  '--x-teal-middle': LINE_COLOURS.tealMiddle,
  '--x-see-through-dark': LINE_COLOURS.seeThroughDark,
  '--x-wire-dark': LINE_COLOURS.wireDark,
  '--x-axis-x': LINE_COLOURS.axisX,
  '--x-axis-y': LINE_COLOURS.axisY,
  '--x-axis-z': LINE_COLOURS.axisZ,
  '--x-axis-x-text': AXIS_TEXT.X,
  '--x-axis-y-text': AXIS_TEXT.Y,
  '--x-axis-z-text': AXIS_TEXT.Z,
  '--x-wash-face-hover': WASH.faceHover,
  '--x-wash-face-selected': WASH.faceSelected,
  '--x-wash-face-measure': WASH.faceMeasure,
  '--x-wash-part-selected': WASH.partSelected,
  '--x-helper-slate': '#5b6b74',
});

// One material per colour, width and theme (and the overlay variant a preview draws over the part with), made once by
// `make(look, {overlay})` and reused by every line of that look. Nothing is disposed until `dispose()` (a new model).
export function createLineMaterials(make) {
  const cache = new Map();
  const keyOf = (look, overlay) => `${look.colour}|${look.width}|${look.theme}|${overlay ? 'over' : 'depth'}`;
  return {
    get(look, {overlay = false} = {}) {
      const key = keyOf(look, overlay);
      if (!cache.has(key)) {
        const material = make(look, {overlay});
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
