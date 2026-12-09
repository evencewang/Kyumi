// Card MX1: the Measure cursor (DECISIONS "Measure pick flow and cursor: APPLY", 26 Sep 2026, Jimmy: cursor option 1,
// running distance inside the badge, a faint trace line, "two switch, off by default, apply").
//
// While Measure is armed and a mouse or pen is over the model: a small point cursor (an ink point and a short
// crosshair, in the small-mark white halo) with a badge beside the pointer, an ink chip with a white letter: "A" until
// A is picked, then "B". The badge never covers the snap mark. Two switches in the Measure dropdown, both off by
// default and remembered:
// - Running distance: after A, the badge reads "B 42.26", the assembled distance from A to the snapped point under the
//   cursor, live, in the lab's number format (the chosen units and precision, no unit word);
// - Trace line: after A, a line from A to the snapped point. Card MX3b (DECISIONS "Trace line colour"): solid 1.5 px in the
//   chosen colour over a 3.5 px halo (was faint 1 px ink, white in Dark).
// Both end on the click that sets B (the badge then reads "A" again). On touch there is no cursor.
//
// A's point: a point pick's own (assembled) point; an entity pick's clicked point, the snap's assembled source point
// noted at the click (notePick). A pair seeded from a selection has no clicked point: the badge then reads "B" only.

import {TRACE_COLOURS} from './preferences.js';
import {rovingIndex} from './menu-keys.js';

// Card MX3b ("MX3 review round" 1 and 2): the trace colour in use. A picked colour applies in both themes; while nothing
// is picked it follows the theme, Ink in Light and Orange in Dark.
export const resolveTraceColour = (stored, dark = false) => (TRACE_COLOURS.includes(stored) ? stored : dark ? 'orange' : 'ink');

// Card MX3d (DECISIONS "Measure line colour scope", 28 Sep 2026): one Measure line colour. The trace (this host's
// data-colour), the distance line and its two end dots, and every kept distance line and its end dots (#dimension-overlay's
// data-colour, measurement.js) take the name resolveTraceColour gives; style.css maps it to the --x-trace-* locals. The
// legs, the tags, the leaders and the leader's end dots keep their own looks (tests/mx3d.test.js resolves each through the
// stylesheet). A drawn colour name: a known one, else Ink.
export const measureLineName = colour => (TRACE_COLOURS.includes(colour) ? colour : 'ink');

// Card MX3b (review m6): the Line colour radiogroup's keys. Right and Down pick the next colour, Left and Up the one
// before, both wrapping; Home and End the ends (menu-keys.js rovingIndex). Null for any other key.
const TRACE_KEYS = Object.freeze({ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowUp: 'ArrowUp', Home: 'Home', End: 'End'});
export function nextTraceColour(key, current) {
  const index = rovingIndex(TRACE_KEYS[key], TRACE_COLOURS.indexOf(current), TRACE_COLOURS.length);
  return index < 0 ? null : TRACE_COLOURS[index];
}

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
// The snap mark's box is style.css .snap-mark (25 px since H1; a test keeps the two in step). The gap clears it by 2 px.
export const SNAP_MARK_BOX = 25;
export const BADGE_GAP = 15;

// Which letter the badge shows, or null for no badge (a frame or total pick is armed, or nothing measures).
export function cursorLetter({entities = [], heldB = null, armedSlot = null, framePick = false, aggregate = false} = {}) {
  if (framePick || aggregate) return null;
  if (armedSlot === 'A' || armedSlot === 'B') return armedSlot;
  if (heldB) return 'A';
  return entities.length === 1 ? 'B' : 'A';
}

// The badge's words: the letter, and with Running distance on, after A, the distance ("B 42.26").
export function badgeText({letter, running = false, distanceText = ''} = {}) {
  if (!letter) return '';
  return letter === 'B' && running && distanceText ? `B ${distanceText}` : letter;
}

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// Where the badge sits: beside the pointer, lower right first, then lower left, upper right, upper left; the first that
// keeps clear of the snap mark (its 25 px box, plus 2 px) and inside the stage. `pointer`, `snap` in stage px. Card UX2
// (wave 2 visual 5): `avoid` is the chrome (the nav cube, the pill, the tree, open menus, in stage px); a side over chrome
// is passed over, and when every side is over it the spot comes back `covered` and the badge hides.
export function placeBadge({pointer, size, snap = null, bounds = null, gap = BADGE_GAP, avoid = []}) {
  const {width, height} = size;
  const spots = [
    {side: 'lower-right', x: pointer.x + gap, y: pointer.y + gap},
    {side: 'lower-left', x: pointer.x - gap - width, y: pointer.y + gap},
    {side: 'upper-right', x: pointer.x + gap, y: pointer.y - gap - height},
    {side: 'upper-left', x: pointer.x - gap - width, y: pointer.y - gap - height},
  ];
  const half = SNAP_MARK_BOX / 2 + 2;
  const mark = snap ? {x: snap.x - half, y: snap.y - half, width: half * 2, height: half * 2} : null;
  const inside = spot => !bounds || (spot.x >= 0 && spot.y >= 0 && spot.x + width <= bounds.width && spot.y + height <= bounds.height);
  const clear = spot => !mark || !overlaps({...spot, width, height}, mark);
  const free = spot => !avoid.some(rect => rect && overlaps({...spot, width, height}, rect));
  const spot = spots.find(item => clear(item) && inside(item) && free(item)) || spots.find(item => clear(item) && inside(item)) || spots.find(clear) || spots[0];
  return {...spot, covered: !free(spot)};
}

export function distanceBetween(a, b) {
  return finite3(a) && finite3(b) ? Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) : null;
}

// The controller. `host` holds an SVG (the trace line and the point cursor) and the badge; main.js calls sync() when the
// pointer moves, the hover changes or a frame renders. Options:
// - measurement: the Measure controller (active, entities, slots, heldB, armedSlot, framePickKind, aggregatePickKind);
// - pointer(): {x, y, inside, type} in client px; hover(): the hover's snap {point, sourcePoint} or null;
// - project(world): stage px or null; partOffset(partId); stage (for its rect);
// - settings(): {running, trace, traceColour}; distanceText(mm): the lab's number without the unit. Card MX3b:
//   `traceColour` (one of TRACE_COLOURS) is written as data-colour on the host, so style.css draws the line in it.
// - covers(): the chrome's rects in page px (card UX2): the badge keeps off it, and hides when it cannot.
export function createMeasureCursor({host, stage, measurement, pointer, hover, project, partOffset = () => [0, 0, 0], settings = () => ({}), distanceText = String,
  covers = () => []}) {
  const svg = host.querySelector('svg');
  const trace = svg.querySelector('.measure-trace');
  // Card MX3b: the halo under the line, drawn first; it takes the same ends and shows and hides with it.
  const traceHalo = svg.querySelector('.measure-trace-halo');
  const traceLines = [traceHalo, trace].filter(Boolean);
  const mark = svg.querySelector('.measure-cursor-point');
  const badge = host.querySelector('.measure-cursor-badge');
  let anchor = null; // {key, partId, source}
  let shown = null;
  const keyOf = ref => ref ? JSON.stringify([ref.partId, ref.kind, ref.index ?? null, ref.entity?.kind ?? null, ref.entity?.index ?? null, ref.snap ?? null, ref.point ?? null]) : '';

  // After a Measure click: when that click set A alone, remember where it was clicked (assembled).
  function notePick(source) {
    const [a] = measurement.entities;
    if (measurement.entities.length !== 1 || !a) { anchor = null; return; }
    const own = a.kind === 'point' && finite3(a.point) ? a.point : null;
    const point = own || (finite3(source) ? source : null);
    anchor = point ? {key: keyOf(a), partId: a.partId, source: [...point]} : null;
  }

  function anchorNow() {
    const entities = measurement.entities;
    if (entities.length !== 1) return null;
    const a = entities[0];
    if (anchor && anchor.key === keyOf(a)) return anchor;
    // A point pick needs no click note: its own point is A's.
    if (a.kind === 'point' && finite3(a.point)) return {key: keyOf(a), partId: a.partId, source: [...a.point]};
    return null;
  }

  function hide() {
    if (host.hidden && shown === null) return;
    host.hidden = true;
    shown = null;
    if (stage.dataset.measureCursor) delete stage.dataset.measureCursor;
  }

  // Card MX3b: the colour follows the settings at once, whether or not the cursor shows.
  function syncColour(colour) {
    const next = measureLineName(colour);
    if (host.dataset.colour !== next) host.dataset.colour = next;
  }

  function sync() {
    syncColour((settings() || {}).traceColour);
    const at = pointer();
    if (!measurement.active || !at?.inside || at.type === 'touch') { hide(); return; }
    const stageRect = stage.getBoundingClientRect();
    const here = {x: at.x - stageRect.left, y: at.y - stageRect.top};
    const letter = cursorLetter({entities: measurement.entities, heldB: measurement.heldB, armedSlot: measurement.armedSlot,
      framePick: Boolean(measurement.framePickKind), aggregate: Boolean(measurement.aggregatePickKind)});
    const {running = false, trace: traceOn = false} = settings() || {};
    const snap = hover();
    const a = letter === 'B' ? anchorNow() : null;
    const snapSource = snap && finite3(snap.sourcePoint) ? snap.sourcePoint : null;
    const distance = a && snapSource ? distanceBetween(a.source, snapSource) : null;
    const text = badgeText({letter, running, distanceText: distance === null ? '' : distanceText(distance)});
    // The trace: from A drawn on its part (explode offset) to the snapped point drawn.
    let line = null;
    if (traceOn && a && snap && finite3(snap.point)) {
      const offset = partOffset(a.partId) || [0, 0, 0];
      const from = project(a.source.map((value, index) => value + (Number(offset[index]) || 0)));
      const to = project(snap.point);
      if (from && to) line = {x1: from.x, y1: from.y, x2: to.x, y2: to.y};
    }
    host.hidden = false;
    stage.dataset.measureCursor = 'on';
    mark.setAttribute('transform', `translate(${here.x} ${here.y})`);
    for (const node of traceLines) {
      if (line) {
        for (const [key, value] of Object.entries(line)) node.setAttribute(key, String(value));
        node.style.display = '';
      } else node.style.display = 'none';
    }
    badge.hidden = !text;
    if (text && badge.textContent !== text) { badge.textContent = text; badge._size = null; }
    if (text) {
      if (!badge._size) badge._size = {width: badge.offsetWidth || 16, height: badge.offsetHeight || 16};
      const snapAt = snap && finite3(snap.point) ? project(snap.point) : null;
      const avoid = (covers() || []).map(rect => ({x: rect.left - stageRect.left, y: rect.top - stageRect.top, width: rect.width, height: rect.height}));
      const spot = placeBadge({pointer: here, size: badge._size, snap: snapAt, bounds: {width: stageRect.width, height: stageRect.height}, avoid});
      badge.hidden = spot.covered;
      badge.style.left = `${spot.x}px`;
      badge.style.top = `${spot.y}px`;
      badge.dataset.side = spot.side;
    }
    shown = {letter, text, pointer: here, trace: line, distance};
  }

  return {
    sync,
    notePick,
    hide,
    // Read only, for checks.
    get state() { return shown ? structuredClone(shown) : null; },
    get anchor() { return anchor ? structuredClone(anchor) : null; },
  };
}
