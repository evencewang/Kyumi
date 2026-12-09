// Card UX2: the Snap menu's pure parts (DECISIONS "UI pass 2", round 4 1A, group 2 accepted, gaps round 3B, clickable
// review 8A). The menu is 200 px wide under the row's Snap split: the Snap switch with "Hold Alt", a "Snap to" row whose
// link reads "All off" while any kind is on and "All on" once every kind is off, then one checkbox per kind with its
// AutoCAD object snap mark. While Snap is off the kinds dim and keep their ticks, and a click on one does nothing.
//
// The chosen kinds filter on top of the tool and Selection Mode rules, for Measure and Place Pin alike. A kind that is
// off behaves as Snap off does for that kind: the tool keeps its plain pick (the kinds it takes with snapping off), so
// turning every kind off never leaves a tool unable to pick; no snap mark is drawn for a kind that is off.
import {ENTITY_SNAP_KINDS} from './snapping.js';

// The marks: AutoCAD's object snap set in the lab's stroke (1.6 on the 16 grid). Vertex takes AutoCAD's Intersection
// cross (a vertex is where edges meet), since Endpoint owns the square (clickable review 8A).
const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.6"';
export const SNAP_MENU_KINDS = Object.freeze([
  {kind: 'vertex', label: 'Vertex', mark: `<path d="M4 4l8 8M12 4l-8 8" ${STROKE} stroke-linecap="round"/>`},
  {kind: 'endpoint', label: 'Endpoint', mark: `<rect x="4" y="4" width="8" height="8" ${STROKE}/>`},
  {kind: 'midpoint', label: 'Midpoint', mark: `<path d="M8 3 13.2 12H2.8z" ${STROKE} stroke-linejoin="round"/>`},
  {kind: 'centre', label: 'Centre', mark: `<circle cx="8" cy="8" r="4.6" ${STROKE}/>`},
  {kind: 'on-edge', label: 'On edge', mark: `<path d="M4 3h8L4 13h8z" ${STROKE} stroke-linejoin="round"/>`},
  {kind: 'on-face', label: 'On face', mark: `<path d="M8 3v10M3 8h10" ${STROKE} stroke-linecap="round"/>`},
]);

export const snapMark = kind => {
  const entry = SNAP_MENU_KINDS.find(item => item.kind === kind);
  return entry ? `<svg class="ic" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">${entry.mark}</svg>` : '';
};

// Only known kinds, once each, in the menu's order.
export function cleanKinds(kinds) {
  const list = Array.isArray(kinds) ? kinds : [];
  return ENTITY_SNAP_KINDS.filter(kind => list.includes(kind));
}

// The "Snap to" link's word and what it does.
export const allLinkText = chosen => cleanKinds(chosen).length ? 'All off' : 'All on';
export const toggleAll = chosen => cleanKinds(chosen).length ? [] : [...ENTITY_SNAP_KINDS];

// A click on a kind's row: it flips that kind, unless Snap is off (the rows are dimmed and keep their ticks).
export function toggleKind(chosen, kind, {snapOn = true} = {}) {
  const current = cleanKinds(chosen);
  if (!snapOn || !ENTITY_SNAP_KINDS.includes(kind)) return current;
  return current.includes(kind) ? current.filter(item => item !== kind) : cleanKinds([...current, kind]);
}

// The kinds a chooseSnap call takes: `kinds` (the tool and Selection Mode rule with snapping on), narrowed by the chosen
// set, plus `plain` (the same rule with snapping off, the tool's plain pick). With snapping inactive (off, or Alt held)
// the rule is already the plain one and is returned as it is.
export function narrowSnapKinds(kinds = [], {chosen = ENTITY_SNAP_KINDS, plain = [], active = true} = {}) {
  if (!active) return [...kinds];
  const keep = cleanKinds(chosen);
  return kinds.filter(kind => keep.includes(kind) || plain.includes(kind));
}

// Is a snap mark drawn for this kind? Only for a chosen kind (a whole part's hexagon is not a menu kind: always drawn).
export const markShown = (kind, chosen = ENTITY_SNAP_KINDS) => !ENTITY_SNAP_KINDS.includes(kind) || cleanKinds(chosen).includes(kind);

// What the menu shows, for the DOM and the checks.
export function snapMenuState({snapOn = true, chosen = ENTITY_SNAP_KINDS} = {}) {
  const kinds = cleanKinds(chosen);
  return {snapOn: Boolean(snapOn), dim: !snapOn, link: allLinkText(kinds),
    rows: SNAP_MENU_KINDS.map(({kind, label}) => ({kind, label, checked: kinds.includes(kind)}))};
}
