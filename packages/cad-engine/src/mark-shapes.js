// Small marks (card H1; DECISIONS 26 Sep 2026 "Snap marks and pin marks: picks", group 1 and B; "White casing: where it
// stays"; "Highlights and marks: final alignment answers" 3B; visual reference alignment-2026-09-26/chosen-designs,
// section 3). One path library, drawn in SVG and centred on 0, for every small mark on the model:
//
// - snap marks (group 1, the AutoCAD object snap set): vertex or end a square, midpoint a triangle, centre a circle, a
//   point on an edge an hourglass, a point on a face a plus (a Kyumi addition), a whole part a hexagon. Hollow ink 1.6 px
//   in a 4.5 px white halo while hovering, for every hover that snaps (Measure and Place Pin). The filled version of each
//   ends a single-pick tag's leader (leader C);
// - pin marks (B, the feature form, in ink): a vertex a dot, an edge a short dash along the edge, a face a small square
//   patch, a circle centre a ring with a dot, a whole part a hexagon outline. A pin snapped to a midpoint is an edge pin
//   and shows the edge dash (there is no midpoint pin mark);
// - the end dot: the plain ink dot at each end of a two-pick measurement and at a two-pick tag's leader end (3B);
// - the pick ring: a live single point or vertex pick in Measure, which draws no tag (card 2.55);
// - the ghost foot: the hollow snap mark the ghost pin follows while placing (PN1 draws the ghost).
//
// Small marks keep their white halo (lines lost theirs). Ink is the same in both themes. Pure: no DOM.

const n = value => Number(value.toFixed(3));
const circlePath = r => `M${n(r)} 0A${n(r)} ${n(r)} 0 1 1 ${n(-r)} 0A${n(r)} ${n(r)} 0 1 1 ${n(r)} 0Z`;
// A rectangle w x h centred on 0 with corner radius r (r = h / 2 makes a capsule).
function roundRectPath(w, h, r = 0) {
  const x = w / 2, y = h / 2, k = Math.min(r, x, y);
  if (!(k > 0)) return `M${n(-x)} ${n(-y)}H${n(x)}V${n(y)}H${n(-x)}Z`;
  return `M${n(-x + k)} ${n(-y)}H${n(x - k)}A${n(k)} ${n(k)} 0 0 1 ${n(x)} ${n(-y + k)}V${n(y - k)}A${n(k)} ${n(k)} 0 0 1 ${n(x - k)} ${n(y)}`
    + `H${n(-x + k)}A${n(k)} ${n(k)} 0 0 1 ${n(-x)} ${n(y - k)}V${n(-y + k)}A${n(k)} ${n(k)} 0 0 1 ${n(-x + k)} ${n(-y)}Z`;
}
// A pointy-top hexagon of circumradius r.
const hexPoints = r => [0, 1, 2, 3, 4, 5].map(i => { const a = (i * 60 - 90) * Math.PI / 180; return [n(r * Math.cos(a)), n(r * Math.sin(a))]; });
const hexPath = r => `M${hexPoints(r).map(([x, y]) => `${x} ${y}`).join('L')}Z`;

// ---------------------------------------------------------------------------------------------------------------
// Snap marks
// ---------------------------------------------------------------------------------------------------------------

export const MARK_STROKE = Object.freeze({ink: 1.6, halo: 4.5});
// Every snap kind (snapping.js SNAP_KINDS) and its shape.
export const SNAP_SHAPES = Object.freeze({vertex: 'square', endpoint: 'square', midpoint: 'triangle', centre: 'circle', 'on-edge': 'hourglass',
  'on-face': 'plus', part: 'hexagon'});
// The hollow shapes, stroked (chosen-designs section 3: a 10 px square, a 14 px triangle, a 6 px radius circle, a 10 x 14
// hourglass, a 14 px plus, a hexagon 20 px tall).
export const SHAPE_PATHS = Object.freeze({
  square: 'M-5 -5H5V5H-5Z',
  triangle: 'M0 -7L7 5H-7Z',
  circle: circlePath(6),
  hourglass: 'M-5 -7H5L-5 7H5Z',
  plus: 'M0 -7V7M-7 0H7',
  hexagon: 'M0 -10L9 -5V5L0 10L-9 5V-5Z',
});
// The filled shapes, the same outlines filled with ink; the plus, which has no inside, becomes a solid 3 px cross.
export const FILLED_PATHS = Object.freeze({
  ...SHAPE_PATHS,
  plus: 'M-1.5 -7H1.5V-1.5H7V1.5H1.5V7H-1.5V1.5H-7V-1.5H-1.5Z',
});
// The filled mark's white halo: a stroke this wide under the ink (1.5 px beyond its edge).
export const FILLED_HALO = 3;
// Half the box a hollow snap mark and its halo need (the hexagon's 10 plus the halo's 2.25, rounded up).
export const SNAP_BOX = 12.5;

export const snapShape = kind => SNAP_SHAPES[kind] || null;
// The hollow mark for a snap kind, or null for an unknown kind.
export const snapMarkPath = kind => SHAPE_PATHS[snapShape(kind)] || null;
// The filled mark for a snap kind (a single-pick tag's leader end).
export const filledMarkPath = kind => FILLED_PATHS[snapShape(kind)] || null;
// The ghost pin's foot while placing: the hollow snap mark it follows.
export const ghostFootPath = kind => snapMarkPath(kind);

// What a single pick's tag leader ends in: its snap kind for a point pick, else the entity kind's (square vertex,
// hourglass edge, plus face, hexagon whole part). Null for anything else (a two-pick tag ends in the end dot).
export function pickMarkKind(ref) {
  if (!ref) return null;
  if (ref.kind === 'point') return SNAP_SHAPES[ref.snap] ? ref.snap : null;
  return {vertex: 'vertex', edge: 'on-edge', face: 'on-face', component: 'part', part: 'part'}[ref.kind] || null;
}

// ---------------------------------------------------------------------------------------------------------------
// End dot and lit vertex
// ---------------------------------------------------------------------------------------------------------------

// The end dot (3B): a 3 px ink dot in a 2 px white halo (5 across the halo), in both themes.
export const END_DOT = Object.freeze({radius: 3, halo: 2, outer: 5});
// The lit vertex (card UI1 item B2, replacing H1's gap 9 rounded square): a dot 8 px across (radius 4) in a white rim, the
// rim drawn as a 3 px stroke under the fill (1.5 px beyond its edge): bright teal selected, middle teal picked in Measure,
// the hover orange while hovered (vertex-mark.js).
export const LIT_VERTEX = Object.freeze({radius: 4, halo: 3});
// How far the lit vertex's white rim reaches from its centre: where a single vertex pick's tag leader starts, since the
// lit vertex is that pick's mark (coordinator ruling, H1 visual check 1). A dot reaches as far in every direction; the
// direction arguments stay for tagLeader's reach callback.
export function litVertexReach() {
  return LIT_VERTEX.radius + LIT_VERTEX.halo / 2;
}

// ---------------------------------------------------------------------------------------------------------------
// The pick ring (card 2.55; batch-1 F5, R4 19A, G4 A2)
// ---------------------------------------------------------------------------------------------------------------

// A live single point or vertex pick in Measure draws no tag; this ring marks the pick instead. A hollow ring 10 px across:
// a 2 px ink wall (radius 3 to 5) with a 1.5 px white halo outside and inside it, drawn as the snap marks are (a stroked
// path, the ink over its wider white halo). `path` is the wall's centre line; `ink` and `halo` are the two stroke widths
// (style.css .mark-ring-ink and .mark-ring-halo); `outer` is how far the halo reaches from the pick.
export const PICK_RING = Object.freeze({radius: 4, path: circlePath(4), ink: 2, halo: 5, outer: 6.5});

// ---------------------------------------------------------------------------------------------------------------
// Pin marks (B, the feature form, in ink)
// ---------------------------------------------------------------------------------------------------------------

// A ring (annulus) of centre radius r and stroke w, as an even-odd fill.
const ringPath = (r, w) => `${circlePath(r + w / 2)}${circlePath(r - w / 2)}`;
// A hexagon outline of circumradius r and stroke w (measured across the sides), as an even-odd fill.
const hexRingPath = (r, w) => { const grow = w / 2 / Math.cos(Math.PI / 6); return `${hexPath(r + grow)}${hexPath(r - grow)}`; };

// Each form's ink (filled, even-odd) and its white halo (filled under it), from chosen-designs section 3's pin row, and
// `reach`: how far its halo reaches from the spot.
export const PIN_FORMS = Object.freeze({
  vertex: Object.freeze({ink: circlePath(2.6), halo: circlePath(4.2), reach: 4.2}),
  edge: Object.freeze({ink: roundRectPath(12, 3, 1.5), halo: roundRectPath(16, 7, 3.5), reach: 8}),
  face: Object.freeze({ink: roundRectPath(6, 6, 1), halo: roundRectPath(10, 10, 2), reach: n(Math.hypot(5, 5))}),
  // The centre ring's halo is 2 px beyond the ring, as the other forms' (the drawing's 5.5 left under 1 px of white).
  centre: Object.freeze({ink: `${ringPath(4, 1.3)}${circlePath(1.3)}`, halo: circlePath(6.65), reach: 6.65}),
  part: Object.freeze({ink: hexRingPath(6, 1.5), halo: hexPath(8.6), reach: 8.6}),
});
export const PIN_FORM_KINDS = Object.freeze(Object.keys(PIN_FORMS));
// The form for a pin's attachment target; anything else is a face. A midpoint pin is an edge pin (pin-model.js).
export const pinFormKind = target => Object.hasOwn(PIN_FORMS, target) ? target : 'face';
export const pinForm = target => PIN_FORMS[pinFormKind(target)];
// How far the widest pin mark reaches with its halo, and the right-press radius on a pin's spot (context-menus.js
// PIN_ANCHOR_HIT_PX): that reach, rounded up to the next half pixel.
export const PIN_MARK_REACH = Math.max(...Object.values(PIN_FORMS).map(form => form.reach));
export const PIN_MARK_HIT_PX = Math.ceil(PIN_MARK_REACH * 2) / 2;
