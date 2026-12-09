import {viewerTimers} from './lifecycle.js';
import {glyph} from './gdt-glyphs.js';
import {boxTooltip, frameGrid, homeSpot, leaderFormFor, rowDimmed, TEXT_MAX, TEXT_SIZE_PX, TEXT_WRAP_SAMPLE, textWrapWidth} from './annotation-model.js';
import {bindMarkDrag, headGeometry, headOffsetFromDrop, severityKey} from './marks.js';
import {finishSymbol} from './finish-symbol.js';
import {weldSymbol} from './weld-symbol.js';
import {pinDepthTolerance, pinOccluded} from './pin-view.js';
import {createPinHead} from './pin-head.js';
import {LIST_HEAD_PX, pinListHead} from './comments-panel.js';

// Card GT1a build 4 and 11: the GT1 overlay (#annotation-overlay, beside #pin-overlay in the stage). Each item is a
// screen-facing, screen-constant box (HTML: the frame grid, the datum flag's letter box, the text box) and one leader in a
// shared SVG, from the box's side nearest the anchor to the anchor, with its end mark. The GT1 leader look (3B): Light an
// ink line 1.5 px with no casing; Dark the same ink line over a 3.5 px paper casing; heads the same. It is GT1's only: pins
// and Measure tags keep H1's 1 px line. The boxes are not model covers (frame.js MODEL_COVERS): the overlay sits on the
// marks' tier, under pin heads and Measure tags (frame.css), so a box never hides or fades a pin.
//
// A box sits at its anchor's projection plus its dragged 3D offset, or at the home spot (annotation-model.js homeSpot)
// before any drag; the home spot is never stored, so an undragged box re-homes as the view turns. A left press and 4 px of
// movement drags a box (the leader re-routes, the anchor stays); a press without a move is a click. Card 2.50 (batch-1 G3):
// the selected or edited item wears the lit ring and its leader runs to the anchor with its end drawn; there is no anchor
// handle (the anchor moves through the item menu's Move anchor, 2.51). An item whose anchor is behind a part reads at 50%
// (the pin rule, sampled once the view settles); no angle fade.

// The GT1 leader look, mirrored from frame.css (--x-leader-gdt-w, --x-leader-gdt-casing; a unit test checks they agree).
export const GT1_LEADER = Object.freeze({width: 1.5, casing: 3.5});
// Heads (card item 4): a filled triangle 10 long and 8 across (4 each side), the open arrow the same, a dot r 3, a bar 5
// each side, the datum triangle 9 long and 10 across (5 each side). Card 2.52 (G2 C): a datum's elbow, a leg 10 long
// from the box to the triangle's tip and a flat shoulder 17 each side of the triangle, as the picked still draws them.
export const HEADS = Object.freeze({filled: {length: 10, half: 4}, open: {length: 10, half: 4}, dot: {radius: 3}, bar: {half: 5}, datum: {length: 9, half: 5},
  elbow: {leg: 10, half: 17}});
export const BEHIND_OPACITY = 0.5;
// Card 2.51 (G8 B): Move anchor's ghost end, at the pin ghost's fade (style.css .pin-ghost.is-faded).
export const GHOST_OPACITY = 0.5;
export const DRAFT_LEADER_OPACITY = 0.85;
// Card 2.52 fix round (review fix 1): an edge whose direction shows less than this much of its length on screen is seen end
// on, and the near triangle keeps the leader-square base.
export const EDGE_END_ON = 0.2;
const EDGE_STEP_PX = 16;
export const OCCLUSION_WAIT_MS = 90;

const n = value => Math.round(value * 100) / 100;
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Where the leader leaves the box (rect {x, y, width, height}) for an anchor point: the midpoint of the side nearest the
// anchor (the side its direction from the centre crosses); a datum flag leaves from its top or bottom middle.
export function leaderPort(rect, anchor, {type = 'gdt'} = {}) {
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const dx = anchor.x - cx, dy = anchor.y - cy;
  if (type === 'datum') return dy < 0 ? {x: cx, y: rect.y, side: 'top'} : {x: cx, y: rect.y + rect.height, side: 'bottom'};
  const across = Math.abs(dx) / Math.max(rect.width / 2, 1e-6), down = Math.abs(dy) / Math.max(rect.height / 2, 1e-6);
  if (across >= down) return dx < 0 ? {x: rect.x, y: cy, side: 'left'} : {x: rect.x + rect.width, y: cy, side: 'right'};
  return dy < 0 ? {x: cx, y: rect.y, side: 'top'} : {x: cx, y: rect.y + rect.height, side: 'bottom'};
}

// The leader's line and head for an end kind (leaderEndFor), from the port `a` to the anchor `b` (screen px). A filled
// triangle ends the line at its base so the tip is sharp. Card 2.50: the end always sits on the anchor (no handle).
// Card 2.52 (batch-1 F4a, G2 C): the datum triangle stands with its base on the anchor, square to the leader, and the line
// runs from its tip to the box. `elbow` ('datum-filled' | 'datum-open', leaderFormFor) draws the elbow form, a polyline:
// from the port a leg to the datum triangle's tip, the triangle standing on a flat shoulder, then the leader from the
// shoulder's end nearer the anchor to the anchor, with the end (a dot or the filled arrow). The leg runs down from a
// bottom port and up from a top one. The result's `elbow` holds the leg and shoulder (`line`) and the triangle.
// Card 2.52 fix round (review fix 1; G2 C "its base along the edge"): `along`, the edge's direction on screen (a unit
// vector, EDGE_ALONG), lays the datum triangle's base along the edge, centred on the anchor, its tip on the side that faces
// the port; the line runs from the tip to the port. Without it (a vertex, a centre, a face, an edge seen end on) the base
// stays square to the leader.
export function leaderGeometry(a, b, end, {elbow = null, along = null} = {}) {
  if (elbow === 'datum-filled' || elbow === 'datum-open') return elbowGeometry(a, b, end, elbow);
  const tip = {x: b.x, y: b.y};
  const length = Math.hypot(tip.x - a.x, tip.y - a.y) || 1;
  const ux = (tip.x - a.x) / length, uy = (tip.y - a.y) / length, px = -uy, py = ux;
  const line = end => `M${n(a.x)} ${n(a.y)}L${n(end.x)} ${n(end.y)}`;
  const triangle = ({length: l, half}) => {
    const base = {x: tip.x - ux * l, y: tip.y - uy * l};
    return {base, d: `M${n(tip.x)} ${n(tip.y)}L${n(base.x + px * half)} ${n(base.y + py * half)}L${n(base.x - px * half)} ${n(base.y - py * half)}Z`};
  };
  if (end === 'filled') {
    const t = triangle(HEADS.filled);
    return {line: line(t.base), head: {kind: 'fill', d: t.d}, tip};
  }
  if (end === 'datum-filled' || end === 'datum-open') {
    const {length: l, half} = HEADS.datum;
    const alongLength = along ? Math.hypot(along.x, along.y) : 0;
    // The base's direction (along the edge, or square to the leader) and the tip's (square to the base, towards the port).
    const bx = alongLength > 1e-9 ? along.x / alongLength : px, by = alongLength > 1e-9 ? along.y / alongLength : py;
    let nx = -by, ny = bx;
    if (nx * (a.x - tip.x) + ny * (a.y - tip.y) < 0) { nx = -nx; ny = -ny; }
    const apex = {x: tip.x + nx * l, y: tip.y + ny * l};
    return {line: line(apex), head: {kind: end === 'datum-open' ? 'outline' : 'fill',
      d: `M${n(apex.x)} ${n(apex.y)}L${n(tip.x + bx * half)} ${n(tip.y + by * half)}L${n(tip.x - bx * half)} ${n(tip.y - by * half)}Z`}, tip};
  }
  if (end === 'open') {
    const {length: l, half} = HEADS.open, base = {x: tip.x - ux * l, y: tip.y - uy * l};
    return {line: line(tip), head: {kind: 'stroke', d: `M${n(base.x + px * half)} ${n(base.y + py * half)}L${n(tip.x)} ${n(tip.y)}L${n(base.x - px * half)} ${n(base.y - py * half)}`}, tip};
  }
  if (end === 'dot') return {line: line(tip), head: {kind: 'dot', cx: n(tip.x), cy: n(tip.y), r: HEADS.dot.radius}, tip};
  if (end === 'bar') {
    const {half} = HEADS.bar;
    return {line: line(tip), head: {kind: 'stroke', d: `M${n(tip.x + px * half)} ${n(tip.y + py * half)}L${n(tip.x - px * half)} ${n(tip.y - py * half)}`}, tip};
  }
  return {line: line(tip), head: null, tip};
}

function elbowGeometry(a, b, end, elbow) {
  const {leg, half: shoulder} = HEADS.elbow, {length: l, half} = HEADS.datum;
  const down = a.side === 'top' ? -1 : a.side === 'bottom' ? 1 : (b.y >= a.y ? 1 : -1);
  const apex = {x: a.x, y: a.y + down * leg}, base = {x: a.x, y: a.y + down * (leg + l)};
  const left = {x: base.x - shoulder, y: base.y}, right = {x: base.x + shoulder, y: base.y};
  const from = b.x <= base.x ? left : right;
  const leader = leaderGeometry(from, b, end);
  return {...leader, elbow: {line: `M${n(a.x)} ${n(a.y)}L${n(apex.x)} ${n(apex.y)}M${n(left.x)} ${n(left.y)}L${n(right.x)} ${n(right.y)}`,
    triangle: {kind: elbow === 'datum-open' ? 'outline' : 'fill', d: `M${n(apex.x)} ${n(apex.y)}L${n(base.x + half)} ${n(base.y)}L${n(base.x - half)} ${n(base.y)}Z`},
    from: {x: from.x, y: from.y}}};
}

// Card 2.51 (G8 B; calls 21, 33): Move anchor's ghost end alone (no line): the head of a leader from the box's port to the
// spot under the cursor, so an arrow points the way the leader will come; a dot or the filled arrow, at the ghost's fade.
export function ghostEndSVG(geometry) {
  const head = geometry?.head;
  if (!head) return '';
  const drawn = head.kind === 'dot' ? `<circle class="gt-hc" cx="${head.cx}" cy="${head.cy}" r="${head.r}"/><circle class="gt-hf" cx="${head.cx}" cy="${head.cy}" r="${head.r}"/>`
    : head.kind === 'fill' ? `<path class="gt-hc" d="${head.d}"/><path class="gt-hf" d="${head.d}"/>` : '';
  return drawn ? `<g class="gt-leader gt-ghost" opacity="${GHOST_OPACITY}">${drawn}</g>` : '';
}

// A leader as SVG: the casing (drawn in Dark only, by CSS) under the ink. Card 2.52: the elbow form draws two paths, the
// leader and the elbow (leg and shoulder), then the end and the datum triangle.
export function leaderSVG(geometry, {opacity = 1} = {}) {
  const head = geometry.head;
  const elbow = geometry.elbow || null;
  let casing = `<path class="gt-lc" d="${geometry.line}"/>`, ink = `<path class="gt-li" d="${geometry.line}"/>`;
  if (elbow) { casing += `<path class="gt-lc" d="${elbow.line}"/>`; ink += `<path class="gt-li" d="${elbow.line}"/>`; }
  if (head?.kind === 'fill' || head?.kind === 'outline') {
    casing += `<path class="gt-hc" d="${head.d}"/>`;
    ink += `<path class="${head.kind === 'fill' ? 'gt-hf' : 'gt-ho'}" d="${head.d}"/>`;
  } else if (head?.kind === 'stroke') {
    casing += `<path class="gt-lc" d="${head.d}"/>`;
    ink += `<path class="gt-li" d="${head.d}"/>`;
  } else if (head?.kind === 'dot') {
    casing += `<circle class="gt-hc" cx="${head.cx}" cy="${head.cy}" r="${head.r}"/>`;
    ink += `<circle class="gt-hf" cx="${head.cx}" cy="${head.cy}" r="${head.r}"/>`;
  }
  if (elbow) {
    casing += `<path class="gt-hc" d="${elbow.triangle.d}"/>`;
    ink += `<path class="${elbow.triangle.kind === 'fill' ? 'gt-hf' : 'gt-ho'}" d="${elbow.triangle.d}"/>`;
  }
  return `<g class="gt-leader"${opacity < 1 ? ` opacity="${opacity}"` : ''}>${casing}${ink}</g>`;
}

// ---------------------------------------------------------------------------------------------------------------
// The boxes' markup
// ---------------------------------------------------------------------------------------------------------------

const partsHTML = parts => parts.map(part => part.glyph ? glyph(part.glyph, part.glyph === 'modST' ? 14 : part.glyph === 'diameter' ? 13 : 14) : `<span>${esc(part.text)}</span>`).join('');

// The frame: one grid with shared columns (frameGrid); the edited row full ink and the other at 40% while editing (E2).
export function frameHTML(gdt, {units = 'mm', editRow = null} = {}) {
  const grid = frameGrid(gdt, {units});
  if (!grid) return '';
  const cells = grid.cells.map(cell => {
    const dim = cell.kind !== 'symbol' || !grid.composite ? rowDimmed(grid.rows, cell.source, editRow) : false;
    const place = `grid-row:${cell.row}${cell.rowSpan > 1 ? ` / span ${cell.rowSpan}` : ''};grid-column:${cell.column}`;
    const cls = `fc fc-${cell.kind}${dim ? ' is-dim' : ''}`;
    if (cell.kind === 'symbol') return `<span class="${cls}" style="${place}">${glyph(cell.sym, 18)}</span>`;
    if (cell.kind === 'value') {
      const empty = !cell.parts.some(part => part.text);
      return `<span class="${cls}" style="${place}"><span class="fv">${partsHTML(cell.parts.filter(part => part.glyph || part.text))}${empty ? '<span class="ph">0.00</span>' : ''}</span></span>`;
    }
    return `<span class="${cls}" style="${place}">${esc(cell.text)}${cell.mod ? glyph(cell.mod, 13) : ''}</span>`;
  }).join('');
  return `<span class="frame-grid" style="grid-template-columns:${grid.template}">${cells}</span>`;
}

// GT1b: a finish's and a weld's symbol on paper; the weld's side not being edited fades (E2).
// Card 2.53 (G11 B): a text box's `wrapWidth` (px) is its max width, 60 characters of its font plus its padding.
export function boxHTML(record, {units = 'mm', editRow = null, editSide = null, wrapWidth = null} = {}) {
  if (record.type === 'finish') return `<span class="finish-box">${finishSymbol(record.finish)?.svg || ''}</span>`;
  if (record.type === 'weld') return `<span class="weld-box${editSide ? ` is-edit-${editSide}` : ''}">${weldSymbol(record.weld)?.svg || ''}</span>`;
  if (record.type === 'gdt') return frameHTML(record.gdt, {units, editRow});
  if (record.type === 'datum') return `<span class="datum-box">${esc(record.datum.letter)}</span>`;
  if (record.type === 'text') {
    const text = record.text.text ? esc(record.text.text) : '<span class="ph">Text</span>';
    return `<span class="text-box is-${record.text.style}" style="font-size:${TEXT_SIZE_PX[record.text.size]}px;font-weight:${record.text.bold ? 600 : 400}${wrapWidth ? `;max-width:${wrapWidth}px` : ''}">${record.text.style === 'ref' ? `(${text})` : text}</span>`;
  }
  return '';
}

// GT1b: where a finish's and a weld's leader leaves the box: the vee's tip (S3A) and the reference line's arrow end (W4A),
// in the box's px; null for the other types (they leave from the nearest side).
export function boxAttach(record) {
  if (record?.type === 'finish') return finishSymbol(record.finish)?.attach || null;
  if (record?.type === 'weld') return weldSymbol(record.weld)?.attach || null;
  return null;
}
// GT1b (the open item from GT1a): the chrome a box's home spot keeps clear of, beside other boxes, pin heads and Measure
// tags: the tree, the pinned card, the nav cube, the Measure card, the pill, the view pill (at rest or open), the phone view
// sheet, the phone Issues button, the bars slot and the side card overlay. Open menus are not walls (they come and go).
export const HOME_WALLS = Object.freeze(['#tree-slot', '#dock-slot:not(:empty)', '#cube', '#measurement-strip:not([hidden])', '#pill', '#view-pill', '#view-sheet.open',
  '#side-card-fab:not([hidden])', '#bars-slot:not([hidden])', '.lab-body[data-side-card="overlay"] #side-card:not([hidden])',
  '.lab-body[data-side-card="rail"] #side-card:not([hidden])']);
// Wave 7 visual check, Minor 9: the walls no box ever goes under while a place clear of them exists, even when every place
// meets some chrome: the view pill, open or at rest (its rect is flagged `hard`).
export const HOME_HARD_WALLS = Object.freeze(['#view-pill']);

// The saved GD&T item whose box holds `element` (a draft box has no item menu), or null: a secondary press on a box and a
// still two-finger tap on one open its item menu alike (main.js sweep, Minor 10).
export const annotationBoxAt = element => element?.closest?.('.annotation-box:not(.is-draft)')?.dataset?.annotationId || null;

// Wave 6 visual check, Minor 3: what a box's home spot keeps clear of besides the chrome, heads and tags: the boxes placed
// before it in this frame, the boxes that stay put (dragged, with an offset) where the last frame drew them, and, for a
// draft (which grows as it is typed), every other box where the last frame drew it. Undragged saved boxes keep the
// placing order among themselves, so the layout never flips between frames.
export function homeBlockers({id, draft = false, next = [], placed = []} = {}) {
  const here = new Set(next.map(entry => entry.id));
  const earlier = placed.filter(entry => entry.id !== id && !here.has(entry.id) && (draft || entry.record?.boxOffset3d));
  return [...next.map(entry => entry.rect), ...earlier.map(entry => entry.rect)];
}

// The walls' client rects, read once and kept until something may have moved them (GT1b review Minor 9; AN1-GT1 review2,
// Minor 9): a wall's own size (a ResizeObserver per wall; its first report, the one observe sends, is not a change), the
// stage's size, a transition in the stage ending (the side card's width, the pill and cube moving with it), the window's
// size, a wall showing, hiding or changing state (`mutations`), and the pinned card's contents.
const LAYOUT_PROPERTIES = new Set(['left', 'right', 'top', 'bottom', 'inset', 'width', 'height', 'max-width', 'max-height', 'transform', 'translate', 'grid-template-rows',
  'grid-template-columns']);
export function createHomeWalls({doc = globalThis.document, stage = null, win = doc?.defaultView || globalThis, Resize = globalThis.ResizeObserver,
  Mutation = globalThis.MutationObserver, walls = HOME_WALLS, onChange = null} = {}) {
  let cache = null;
  // `onChange` runs once per drop that follows a read (a burst of reports while a wall moves asks once per frame at most).
  let asked = false;
  const drop = () => {
    const had = Boolean(cache);
    cache = null;
    if (!had || !onChange || asked) return;
    asked = true;
    const run = () => { asked = false; onChange(); };
    // Card 2.3b: the viewer's frame (`win`, the lifecycle's window in main.js), so dispose() cancels it; the page's
    // without one.
    const frames = typeof win?.requestAnimationFrame === 'function' ? win : globalThis;
    if (typeof frames.requestAnimationFrame === 'function') frames.requestAnimationFrame(run); else run();
  };
  const watched = new WeakSet(), reported = new WeakSet();
  const observer = typeof Resize === 'function' ? new Resize(entries => {
    let changed = false;
    for (const entry of entries) { if (reported.has(entry.target)) changed = true; else reported.add(entry.target); }
    if (changed) drop();
  }) : null;
  const watch = element => { if (element && !watched.has(element)) { watched.add(element); observer?.observe(element); } };
  watch(stage);
  // Fix-round review, Minor 5: a transition moves a wall only when it runs on a wall or on a layout property (the view pill
  // sliding with the side card); a hover fade on a button (the view pill's, the bar's switches) does not.
  const layoutMoved = event => LAYOUT_PROPERTIES.has(event.propertyName) || Boolean(event.target?.matches?.(walls.join(', ')));
  for (const type of ['transitionend', 'transitioncancel']) stage?.addEventListener?.(type, event => { if (layoutMoved(event)) drop(); });
  win?.addEventListener?.('resize', drop);
  // Main.js sweep, Minor 17: only the walls' own elements (by the ids HOME_WALLS names) and the body's side card state are
  // watched, not every class or hidden change in the page (pin heads, GD&T boxes and snap marks flip them every frame).
  const stateIds = [...new Set(walls.flatMap(selector => [...selector.matchAll(/#([\w-]+)/g)].map(match => match[1])))];
  const mutation = typeof Mutation === 'function' ? new Mutation(drop) : null;
  const observed = new WeakSet();
  const observeState = () => {
    if (!mutation) return;
    const watchOne = (element, options) => { if (element && !observed.has(element)) { observed.add(element); mutation.observe(element, options); } };
    for (const id of stateIds) watchOne(doc?.querySelector?.(`#${id}`), {attributes: true, attributeFilter: ['hidden', 'class']});
    watchOne(doc?.querySelector?.('.lab-body'), {attributes: true, attributeFilter: ['data-side-card']});
    const dock = doc?.querySelector?.('#dock-slot');
    if (dock && !observed.has(dock)) { observed.add(dock); new Mutation(drop).observe(dock, {childList: true, attributes: true, attributeFilter: ['hidden', 'class']}); }
  };
  observeState();
  return {
    rects() {
      if (!cache) {
        // A wall made after start (the view sheet on a phone) is watched once it exists.
        observeState();
        const elements = [...doc.querySelectorAll(walls.join(', '))];
        cache = elements.map(element => {
          const rect = element.getBoundingClientRect();
          return HOME_HARD_WALLS.some(selector => element.matches?.(selector)) ? {left: rect.left, top: rect.top, width: rect.width, height: rect.height, hard: true} : rect;
        }).filter(rect => rect.width && rect.height);
        elements.forEach(watch);
      }
      return cache;
    },
    drop,
    get cached() { return Boolean(cache); },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Card 2.46: the issue mark on a callout (batch-1 R1 3M, G1 final; overnight calls 3 and 30)
// ---------------------------------------------------------------------------------------------------------------

// The mark's spoken words (call 30, PK3 provisional): "1 open issue, raised by {raiser}", {raiser} the pin's raiser as the
// tiles name it (no name: "1 open issue"), or "{N} open issues".
export function issueMarkLabel({count = 0, raiser = null} = {}) {
  if (count !== 1) return `${count} open issues`;
  const name = String(raiser?.name || '').trim();
  return name ? `1 open issue, raised by ${name}` : '1 open issue';
}
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgNode = (name, attributes) => {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
};
// The count badge (G1 final) in the head's place and size: the head's own drawing at the list size, its face an ink disc
// with the count, its ring the worst open severity, and a white halo where the head has its ink outline (side-card look).
export function countBadge(count, severity, size = LIST_HEAD_PX) {
  const icon = document.createElement('span');
  icon.className = 'pin-sev pin-list-head is-count';
  icon.dataset.severity = severityKey(severity);
  const head = createPinHead({className: 'pin-list-head-svg', size: 36, scale: size / 36});
  const digits = svgNode('text', {class: 'annotation-mark-count', x: 0, y: 0.5, 'text-anchor': 'middle', 'dominant-baseline': 'central'});
  digits.textContent = String(count);
  head.children[1].replaceChildren(svgNode('circle', {class: 'annotation-mark-disc', r: headGeometry().faceRadius}), digits);
  icon.append(head);
  return icon;
}
// The mark as markup, inside the callout's box: a button centred on the box's bottom-right corner, over the corner (the
// box does not grow). One open issue: the raiser's list head (pinListHead, 24 px, its severity ring); two or more: the count
// badge. Not a Tab stop: the keyboard path to the issues is the callout menu's "Open issues (N)" and the issue list's tiles.
// Card 2.59 (B9-7): hovering it shows its pin's hover card, so its own tooltip words go; the empty `data-tip` stays so the
// box's tooltip (tooltip.js reads the nearest `data-tip`) does not show through the mark either. Its `aria-label` stays.
export function issueMarkHTML(mark) {
  const label = issueMarkLabel(mark);
  const head = mark.count === 1 ? pinListHead(mark.severity, mark.raiser, LIST_HEAD_PX) : countBadge(mark.count, mark.severity);
  for (const name of ['role', 'aria-label', 'title']) head.removeAttribute(name);
  head.setAttribute('aria-hidden', 'true');
  return `<button class="annotation-issue-mark${mark.count === 1 ? '' : ' is-count'}" type="button" tabindex="-1" data-count="${mark.count}"`
    + `${mark.pinId ? ` data-pin-id="${esc(mark.pinId)}"` : ''} aria-label="${esc(label)}" data-tip="">${head.outerHTML}</button>`;
}
// What the mark's markup depends on: the box's HTML is built again only when it changes.
export const issueMarkKey = mark => (mark ? JSON.stringify([mark.count, severityKey(mark.severity), mark.pinId ?? null, mark.raiser?.initials ?? null, issueMarkLabel(mark)]) : '');

// ---------------------------------------------------------------------------------------------------------------
// The overlay
// ---------------------------------------------------------------------------------------------------------------

const worldOf = (record, offset) => [record.position.x + offset[0], record.position.y + offset[1], record.position.z + offset[2]];

// `context` (main.js):
//   items()          [{record, draft, editRow}] in drawing order; `draft` for the bar's live preview (id 'draft')
//   projector()      {rect (the canvas's client rect), project(world) → {x, y, depth} canvas px or null}
//   partOffset(id)   the part's explode offset
//   units()          Settings' Length
//   shown(record)    Display's GD&T and Callouts rows
//   selectedId()     the selected or edited item (card 2.50: it wears the lit ring); litId() the item the list lit
//   blocked()        client rects the home spot keeps clear of (pin heads, Measure tags)
//   towardsCamera(world), viewDirection(), rayAt(clientX, clientY), pickAt(x, y), depthOf(world), texelWorld(world)
//   edgeTangent(record) → the edge's world direction at an edge anchor, or null (card 2.52 fix round: the near triangle)
//   wireframe(), viewHeld(), viewSignature(), canvas(), phone(), gated() (placing or an AN1 session: no box input)
//   onClick(id), onBoxDrop(id, offset), onDrag(id, phase)
//   onResetPosition(id) (card 2.53: a double click on a box, as a pin head's)
//   onTextInput(value), onTextFocus(), onTextDone(), onTextPaste(event) (card 2.53: the text being edited, typed on its box)
//   issueMark(record) → {count, pinId, severity, raiser} or null (card 2.46), onMark(id, element) (the mark's click)
//   onMarkHover(id, {pointerType}), onMarkLeave(id) (card 2.59: the pointer over a callout's mark and off it again)
//   ghost() → {id, world, end} or null (card 2.51: Move anchor's ghost end at the spot under the cursor, gdt-controller.js
//   anchorGhostFor; the item's own leader stays on its old anchor)
// Card L3: `win`, the viewer's window (main.js), so the blur listener below goes with the viewer; the lines read
// `globalThis` as they did.
export function createAnnotationOverlay({host, context, win = globalThis}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(win);
  const globalThis = win;
  host.innerHTML = '<svg class="annotation-leaders" aria-hidden="true"></svg><div class="annotation-boxes"></div>';
  const svg = host.firstElementChild;
  const boxesHost = host.lastElementChild;
  const boxes = new Map(); // id → {element, key, drag, width, height}
  const occluded = new Map();
  let placed = [];
  let boxDrag = null; // {id, centre}
  let lastSignature = '';
  let lastLeaders = '';
  const htmlCache = new WeakMap();
  // Card 2.46: each mark's markup by its key (issueMarkKey), built once.
  const markCache = new Map();
  const markHTMLFor = (mark, key) => {
    if (!mark) return '';
    if (!markCache.has(key)) { if (markCache.size > 64) markCache.clear(); markCache.set(key, issueMarkHTML(mark)); }
    return markCache.get(key);
  };
  let occlusionTimer = 0;
  let runs = 0;
  let ghostShown = null; // Card 2.51: the ghost end as last drawn, for the checks

  // Card 2.52 fix round (review fix 1): the edge's direction at a datum's anchor on screen, a unit vector, from the host's
  // world tangent (context.edgeTangent, the pin foot's edgeTangentAt); null for anything but an edge, without a polyline, or
  // for an edge seen end on (under EDGE_END_ON of its length across the view).
  function edgeAlong(record, world, anchor, projector) {
    if (record.anchor?.target !== 'edge') return null;
    const t = context.edgeTangent?.(record);
    if (!Array.isArray(t) || t.length !== 3 || !t.every(Number.isFinite)) return null;
    const v = context.viewDirection?.() || null;
    if (Array.isArray(v) && v.length === 3) {
      const d = t[0] * v[0] + t[1] * v[1] + t[2] * v[2];
      if (Math.hypot(t[0] - d * v[0], t[1] - d * v[1], t[2] - d * v[2]) < EDGE_END_ON * Math.hypot(...t)) return null;
    }
    const step = (context.texelWorld?.(world) || 0.01) * EDGE_STEP_PX;
    const far = projector.project([world[0] + t[0] * step, world[1] + t[1] * step, world[2] + t[2] * step]);
    if (!far) return null;
    const dx = far.x - anchor.x, dy = far.y - anchor.y, length = Math.hypot(dx, dy);
    return length > 1e-6 ? {x: dx / length, y: dy / length} : null;
  }

  // Card 2.53 (G11 B): a text box's wrap width, 60 times its font's average character width (TEXT_WRAP_SAMPLE measured on a
  // canvas in the box's own font) plus its padding. Kept per size and weight once the page's fonts have loaded; with no
  // canvas, half the font size stands in.
  const wrapWidths = new Map();
  function wrapWidthFor(text) {
    const px = TEXT_SIZE_PX[text?.size] || TEXT_SIZE_PX.M;
    const weight = text?.bold ? 600 : 400;
    const key = `${weight} ${px}`;
    if (wrapWidths.has(key)) return wrapWidths.get(key);
    let average = px / 2;
    let measured = false;
    try {
      const style = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(boxesHost) : null;
      const family = style?.getPropertyValue?.('--font-sans')?.trim() || style?.fontFamily || 'sans-serif';
      const pen = document.createElement('canvas').getContext?.('2d');
      if (pen) {
        pen.font = `${weight} ${px}px ${family}`;
        const width = pen.measureText(TEXT_WRAP_SAMPLE).width;
        if (width > 0) { average = width / TEXT_WRAP_SAMPLE.length; measured = true; }
      }
    } catch { measured = false; }
    const width = textWrapWidth(average);
    if (measured && document.fonts?.status !== 'loading') wrapWidths.set(key, width);
    return width;
  }

  // Card 2.53 (batch-1 F9; R2 12, R3 5A, G13; call 25): the text being edited is typed on its box. The box holds a textarea
  // sized to its words (a hidden copy of them in the same grid cell sets the size), up to the wrap width. It is built once
  // per edit with the DOM, so a redraw never replaces it while it has the caret; its words come from the draft whenever
  // it does not have the caret. The words are muted while the caret is in the bar's field.
  function textEditor(entry) {
    if (entry.editor) return entry.editor;
    const make = (tag, className) => { const element = document.createElement(tag); if (className) element.className = className; return element; };
    const box = make('span', 'text-box is-editing');
    const open = make('span', 'text-paren');
    open.textContent = '(';
    const close = make('span', 'text-paren');
    close.textContent = ')';
    const grid = make('span', 'text-edit');
    const area = make('textarea', 'annotation-text-input');
    area.setAttribute('rows', '1');
    area.setAttribute('maxlength', String(TEXT_MAX));
    area.setAttribute('aria-label', 'Text');
    area.setAttribute('placeholder', 'Text');
    area.setAttribute('spellcheck', 'true');
    area.setAttribute('autocomplete', 'off');
    grid.append(area);
    box.append(open, grid, close);
    entry.editor = {box, open, close, grid, area};
    return entry.editor;
  }
  const sizeCopy = (editor, value) => { editor.grid.dataset.value = value || editor.area.getAttribute('placeholder') || ''; };
  function syncEditor(entry, record, caret) {
    const editor = entry.editor;
    const text = record.text;
    editor.box.className = `text-box is-${text.style} is-editing${caret === 'bar' ? ' is-muted' : ''}`;
    editor.box.style.fontSize = `${TEXT_SIZE_PX[text.size]}px`;
    editor.box.style.fontWeight = String(text.bold ? 600 : 400);
    editor.box.style.maxWidth = `${wrapWidthFor(text)}px`;
    editor.open.hidden = text.style !== 'ref';
    editor.close.hidden = text.style !== 'ref';
    if (document.activeElement !== editor.area && editor.area.value !== text.text) editor.area.value = text.text;
    sizeCopy(editor, editor.area.value);
  }

  function boxFor(id) {
    let entry = boxes.get(id);
    if (entry) return entry;
    const element = document.createElement('div');
    element.className = 'annotation-box';
    element.dataset.annotationId = id;
    element.dataset.tipPos = 'above';
    entry = {element, key: '', width: 0, height: 0};
    entry.drag = bindMarkDrag(element, {
      // Card 2.46: a press on the issue mark never drags the box; its click is the mark's (below).
      // Card 2.53: nor does a press in the text being typed: it places the caret.
      ignore: '.annotation-issue-mark, .annotation-text-input',
      // Review fix 2: a right or middle press on it still orbits or pans, as on the box.
      passSecondary: true,
      start: () => {
        if (context.phone() || context.gated()) return null;
        const at = placed.find(item => item.id === id);
        if (!at) return null;
        boxDrag = {id, centre: {x: at.rect.x + at.rect.width / 2, y: at.rect.y + at.rect.height / 2}, from: null};
        boxDrag.from = {...boxDrag.centre};
        context.onDrag(id, 'start');
        return {id};
      },
      move: (start, dx, dy) => { if (boxDrag?.id === id) { boxDrag.centre = {x: boxDrag.from.x + dx, y: boxDrag.from.y + dy}; render(); } },
      end: () => {
        const drag = boxDrag;
        boxDrag = null;
        if (!drag) return;
        const item = placed.find(entry => entry.id === id);
        const offset = item ? dropOffset(item, drag.centre) : null;
        context.onDrag(id, 'end');
        if (offset) context.onBoxDrop(id, offset);
        render();
      },
      cancel: () => { boxDrag = null; context.onDrag(id, 'cancel'); render(); },
      click: () => { if (!context.phone() && !context.gated()) context.onClick(id); },
      // Card 2.53 (call 23): a double click puts the box at its home spot, as Reset position does.
      reset: () => { if (!context.phone() && !context.gated()) context.onResetPosition?.(id); },
      canvas: () => context.canvas(),
    });
    boxesHost.append(element);
    boxes.set(id, entry);
    return entry;
  }

  // The dropped box's centre as a 3D offset from its anchor, on the plane through the anchor facing the camera.
  function dropOffset(item, centre) {
    const rect = context.projector().rect;
    const ray = context.rayAt(rect.left + centre.x, rect.top + centre.y);
    if (!ray) return null;
    return headOffsetFromDrop({ray, planePoint: item.world, viewDirection: context.viewDirection(), spot: item.world});
  }

  // Card 2.46: the mark's click (a button, so Enter and Space too): one open issue opens it as a tile does, two or more open
  // the mark's list (2.47). At 760 px and under, and while placing or drawing, it draws and does not open.
  boxesHost.addEventListener('click', event => {
    const mark = event.target?.closest?.('.annotation-issue-mark');
    if (!mark) return;
    event.preventDefault();
    event.stopPropagation();
    if (context.phone() || context.gated()) return;
    const id = mark.closest('.annotation-box')?.dataset.annotationId;
    if (id) context.onMark?.(id, mark);
  });

  // Card 2.59 (batch-2 R1 3A; B9-7): the pointer over the mark asks for its pin's hover card; off the mark (not into its own
  // drawing) lets it go. Never at 760 px and under, where the mark opens nothing either.
  const markUnder = node => node?.closest?.('.annotation-issue-mark') || null;
  const markBox = mark => mark?.closest?.('.annotation-box')?.dataset.annotationId || null;
  boxesHost.addEventListener('pointerover', event => {
    const mark = markUnder(event.target);
    if (!mark || markUnder(event.relatedTarget) === mark || context.phone()) return;
    const id = markBox(mark);
    if (id) context.onMarkHover?.(id, {pointerType: event.pointerType || 'mouse'});
  });
  boxesHost.addEventListener('pointerout', event => {
    const mark = markUnder(event.target);
    if (!mark || markUnder(event.relatedTarget) === mark) return;
    const id = markBox(mark);
    if (id) context.onMarkLeave?.(id);
  });

  // Card 2.53: the typed box's own keys and events. Enter is Done and Shift+Enter a new line (R2 11); an input method's
  // Enter only confirms its text. A click or double click in it stays with it (it never selects, opens or resets the box).
  const typedIn = event => event.target?.closest?.('.annotation-text-input') || null;
  let typing = false;
  boxesHost.addEventListener('input', event => {
    const area = typedIn(event);
    if (!area) return;
    const entry = [...boxes.values()].find(each => each.editor?.area === area);
    if (entry) sizeCopy(entry.editor, area.value);
    if (event.isComposing || typing) { render(); return; }
    context.onTextInput?.(area.value);
  });
  boxesHost.addEventListener('compositionstart', event => { if (typedIn(event)) typing = true; });
  boxesHost.addEventListener('compositionend', event => {
    const area = typedIn(event);
    if (!area || !typing) return;
    typing = false;
    context.onTextInput?.(area.value);
  });
  boxesHost.addEventListener('focusin', event => { if (typedIn(event)) context.onTextFocus?.(); });
  boxesHost.addEventListener('focusout', event => {
    const area = typedIn(event);
    if (area && typing) { typing = false; context.onTextInput?.(area.value); }
  });
  boxesHost.addEventListener('keydown', event => {
    if (!typedIn(event) || event.key !== 'Enter' || event.shiftKey) return;
    if (event.isComposing || event.keyCode === 229 || typing) return;
    event.preventDefault();
    context.onTextDone?.();
  });
  boxesHost.addEventListener('paste', event => { if (typedIn(event)) context.onTextPaste?.(event); });
  for (const type of ['click', 'dblclick']) boxesHost.addEventListener(type, event => { if (typedIn(event)) event.stopPropagation(); });

  // Review Minor 1: the window losing focus ends a box drag with the box where it was.
  globalThis.addEventListener?.('blur', () => { if (boxDrag) api.cancelDrag(); });

  function render() {
    if (!context.canvas()) return;
    const projector = context.projector();
    const hostRect = host.getBoundingClientRect();
    const shift = {x: projector.rect.left - hostRect.left, y: projector.rect.top - hostRect.top};
    // Wave 6 visual check, Major 2: the stage the side card overlay or rail leaves.
    const bounds = {width: Math.max(0, Math.min(projector.rect.width, context.uncoveredWidth?.() ?? Infinity)), height: projector.rect.height};
    const toClient = rect => ({x: rect.x + projector.rect.left, y: rect.y + projector.rect.top, width: rect.width, height: rect.height});
    // GT1b review Minor 9: the rects a home spot keeps clear of are read only when a box needs its home spot (never for a
    // frame where every box has a stored offset), once per render.
    let external = null;
    let chrome = null;
    const local = rect => ({x: rect.left - projector.rect.left, y: rect.top - projector.rect.top, width: rect.width, height: rect.height, ...(rect.hard ? {hard: true} : {})});
    const walls = () => external ||= (context.blocked() || []).map(local);
    const chromeWalls = () => chrome ||= (context.walls?.() || []).map(local);
    const units = context.units();
    const selectedId = context.selectedId();
    const litId = context.litId();
    const items = context.items().filter(item => item.draft || context.shown(item.record));
    const seen = new Set();
    const next = [];
    const leaders = [];
    for (const item of items) {
      const record = item.record;
      // A new item's draft is 'draft'; an edit's draft keeps its item's id (its drags then save that item).
      const id = record.id;
      seen.add(id);
      const entry = boxFor(id);
      const world = worldOf(record, context.partOffset(record.anchor.partId) || [0, 0, 0]);
      const anchor = projector.project(world);
      // Card 2.46: the callout's issue mark (a new item's draft has none); its key is part of the look, so the box's markup
      // is built again when the mark changes (a pin saved, closed or removed, a raiser renamed).
      const mark = id === 'draft' ? null : context.issueMark?.(record) || null;
      const markKey = issueMarkKey(mark);
      // Card 2.53: the text being edited holds the textarea (textEditor); its box is drawn from the DOM, and only the mark's
      // markup is written. It is measured on every frame, since it grows as it is typed.
      const typed = Boolean(item.draft) && record.type === 'text';
      let cached;
      if (typed) {
        const editor = textEditor(entry);
        const html = `edit|${markHTMLFor(mark, markKey)}`;
        if (html !== entry.key || editor.box.parentElement !== entry.element) {
          const focused = document.activeElement === editor.area;
          const from = focused ? editor.area.selectionStart : null, to = focused ? editor.area.selectionEnd : null;
          entry.key = html;
          entry.element.innerHTML = html.slice(5);
          entry.element.prepend(editor.box);
          if (focused) { editor.area.focus?.({preventScroll: true}); try { editor.area.setSelectionRange?.(from, to); } catch { /* no selection */ } }
        }
        syncEditor(entry, record, item.caret);
        entry.element.setAttribute('data-escape-cancels-draft', '');
        entry.width = 0;
        cached = {attach: null};
      } else {
        if (entry.editor) { entry.editor = null; entry.element.removeAttribute('data-escape-cancels-draft'); }
        // Review Minor 2: a record's markup is built once per record object and look (records change by replacement).
        const wrapWidth = record.type === 'text' ? wrapWidthFor(record.text) : null;
        const look = `${units}|${item.editRow ?? ''}|${item.editSide ?? ''}|${markKey}|${wrapWidth ?? ''}`;
        cached = htmlCache.get(record);
        if (!cached || cached.look !== look) {
          cached = {look, html: boxHTML(record, {units, editRow: item.editRow ?? null, editSide: item.editSide ?? null, wrapWidth}) + markHTMLFor(mark, markKey), attach: boxAttach(record)};
          htmlCache.set(record, cached);
        }
        const html = cached.html;
        if (html !== entry.key) { entry.key = html; entry.element.innerHTML = html; entry.width = 0; }
      }
      if (!anchor) { entry.element.hidden = true; continue; }
      entry.element.hidden = false;
      if (!entry.width) { entry.width = entry.element.offsetWidth; entry.height = entry.element.offsetHeight; }
      const size = {width: entry.width, height: entry.height};
      let rect;
      if (boxDrag?.id === id) rect = {x: boxDrag.centre.x - size.width / 2, y: boxDrag.centre.y - size.height / 2, ...size};
      else if (record.boxOffset3d) {
        const o = record.boxOffset3d;
        const centre = projector.project([world[0] + o.x, world[1] + o.y, world[2] + o.z]);
        rect = centre ? {x: centre.x - size.width / 2, y: centre.y - size.height / 2, ...size} : null;
      }
      const attach = cached.attach;
      if (!rect) rect = homeSpot({anchor, size, bounds, blocked: [...walls(), ...homeBlockers({id, draft: Boolean(item.draft), next, placed})], walls: chromeWalls(),
        port: record.type === 'datum' ? 'middle' : 'corner', attach});
      // Card 2.50 (G3): the ring follows the selected item or the item being edited (an edit's draft keeps its item's id; a
      // new item's draft is selected as 'draft'), as well as the item the list lit.
      const selected = selectedId === id || Boolean(item.draft && id !== 'draft');
      const behind = !item.draft && occluded.get(id) === true;
      entry.element.style.left = `${n(rect.x + shift.x)}px`;
      entry.element.style.top = `${n(rect.y + shift.y)}px`;
      entry.element.classList.toggle('is-draft', Boolean(item.draft));
      entry.element.classList.toggle('is-lit', litId === id || selected);
      entry.element.classList.toggle('is-selected', selected);
      entry.element.classList.toggle('is-drag', boxDrag?.id === id);
      entry.element.classList.toggle('is-behind', behind);
      entry.element.dataset.type = record.type;
      const tip = item.draft ? '' : boxTooltip(record);
      if (entry.element.dataset.tip !== tip) { if (tip) entry.element.dataset.tip = tip; else delete entry.element.dataset.tip; entry.element.setAttribute('aria-label', tip || 'Draft'); }
      // Card 2.52: the form (the end, and a datum's elbow) follows the record: its choice, its anchor and its box offset.
      // Fix round (review fix 3; R6 9A): a box being dragged has left its first spot as soon as it moves, so a near datum
      // takes the dragged form mid-drag; a press not yet moved, and Escape (the drag cancelled), keep the near form.
      const boxMoved = boxDrag?.id === id && (boxDrag.centre.x !== boxDrag.from.x || boxDrag.centre.y !== boxDrag.from.y);
      const form = leaderFormFor(boxMoved && !record.boxOffset3d ? {...record, boxOffset3d: {x: 0, y: 0, z: 0}} : record);
      const end = form?.end ?? null;
      const placedItem = {id, rect, anchor, world, record, end, elbow: form?.elbow ?? null, selected, draft: Boolean(item.draft), behind, issues: mark?.count ?? 0};
      next.push(placedItem);
      if (end) {
        const port = attach ? {x: rect.x + attach.x, y: rect.y + attach.y, side: 'attach'} : leaderPort(rect, anchor, {type: record.type});
        // Review fix 1: a near datum triangle on an edge lies along the edge on screen.
        const along = placedItem.elbow || !/^datum-/.test(end) ? null : edgeAlong(record, world, anchor, projector);
        placedItem.along = along;
        const geometry = leaderGeometry({x: port.x + shift.x, y: port.y + shift.y, side: port.side}, {x: anchor.x + shift.x, y: anchor.y + shift.y}, end, {elbow: placedItem.elbow, along});
        placedItem.port = port;
        leaders.push(leaderSVG(geometry, {opacity: (item.draft ? DRAFT_LEADER_OPACITY : 1) * (behind ? BEHIND_OPACITY : 1)}));
      }
    }
    for (const [id, entry] of boxes) if (!seen.has(id)) { entry.drag.cancel(); entry.element.remove(); boxes.delete(id); occluded.delete(id); }
    placed = next;
    // Card 2.51: Move anchor's ghost end, from the moving item's box towards the spot under the cursor.
    const ghost = context.ghost?.() || null;
    const moving = ghost ? next.find(item => item.id === ghost.id && !item.draft) : null;
    const at = moving ? projector.project(ghost.world) : null;
    ghostShown = null;
    if (at) {
      const attach = htmlCache.get(moving.record)?.attach;
      const port = attach ? {x: moving.rect.x + attach.x, y: moving.rect.y + attach.y} : leaderPort(moving.rect, at, {type: moving.record.type});
      // Card 2.52: a datum's dot or arrow always comes with its elbow, so its ghost points from the elbow's end, the way the
      // leader will come; still the end head alone (call 21), never the triangle.
      const elbow = moving.record.type === 'datum' ? (moving.record.standard === 'iso' ? 'datum-open' : 'datum-filled') : null;
      const drawn = ghostEndSVG(leaderGeometry({x: port.x + shift.x, y: port.y + shift.y, side: port.side}, {x: at.x + shift.x, y: at.y + shift.y}, ghost.end === 'dot' ? 'dot' : 'filled', {elbow}));
      if (drawn) { leaders.push(drawn); ghostShown = {id: ghost.id, end: ghost.end === 'dot' ? 'dot' : 'filled', at: {x: at.x, y: at.y}}; }
    }
    // Review Minor 2: the leader SVG is written only when it changed.
    const leaderMarkup = leaders.join('');
    if (leaderMarkup !== lastLeaders) { lastLeaders = leaderMarkup; svg.innerHTML = leaderMarkup; }
    scheduleOcclusion();
  }

  // Behind a part: the pin rule (facing away by the saved normal, or a nearer surface at the anchor in the id buffer),
  // once the view has settled for 90 ms, never while it is held.
  function scheduleOcclusion() {
    const signature = context.viewSignature();
    if (signature === lastSignature) return;
    lastSignature = signature;
    clearTimeout(occlusionTimer);
    occlusionTimer = setTimeout(runOcclusion, OCCLUSION_WAIT_MS);
  }
  function runOcclusion() {
    occlusionTimer = 0;
    if (context.viewHeld()) { lastSignature = ''; scheduleOcclusion(); return; }
    runs += 1;
    const wireframe = context.wireframe();
    let changed = false;
    for (const item of placed) {
      if (item.draft) continue;
      const normal = item.record.normal ? [item.record.normal.x, item.record.normal.y, item.record.normal.z] : null;
      const towards = context.towardsCamera(item.world);
      // Review Minor 11: a face anchor facing away is behind without reading the id buffer.
      const facingAway = !wireframe && item.record.anchor.target === 'face' && normal && normal[0] * towards[0] + normal[1] * towards[1] + normal[2] * towards[2] < -1e-6;
      if (facingAway) { if (occluded.get(item.id) !== true) { occluded.set(item.id, true); changed = true; } continue; }
      const picked = context.pickAt(item.anchor.x, item.anchor.y);
      const tolerance = pinDepthTolerance({texelWorld: context.texelWorld(item.world), direction: normal, towardsCamera: towards, target: item.record.anchor.target});
      const value = pinOccluded({wireframe, direction: item.record.anchor.target === 'face' ? normal : null, towardsCamera: towards, picked,
        pinPartId: item.record.anchor.partId, pinDepth: context.depthOf(item.world), depthTolerance: tolerance});
      if (occluded.get(item.id) !== value) { occluded.set(item.id, value); changed = true; }
    }
    if (changed) render();
  }

  const api = {
    render,
    // Escape mid-drag: the box goes back; nothing is recorded.
    cancelDrag() {
      if (!boxDrag) return false;
      const id = boxDrag.id;
      boxes.get(id)?.drag.cancel();
      boxDrag = null;
      render();
      return true;
    },
    get dragging() { return Boolean(boxDrag); },
    // Card 2.53: the textarea of the text being typed on its box, or null.
    textField() { for (const entry of boxes.values()) if (entry.editor && entry.editor.box.parentElement === entry.element) return entry.editor.area; return null; },
    // Client rects of the drawn boxes (for the checks and the home spot's neighbours).
    rectOf(id) { return boxes.get(id)?.element.getBoundingClientRect() || null; },
    // Card 2.47 (G10 A): the client rect of a callout's issue mark while it is drawn (the list opens beside it), else null.
    markRect(id) {
      const element = boxes.get(id)?.element;
      const mark = element && !element.hidden ? element.querySelectorAll('.annotation-issue-mark')[0] : null;
      const rect = mark?.getBoundingClientRect?.();
      return rect && rect.width > 0 ? rect : null;
    },
    // Card 2.59: whether a callout is drawn now, by the render's own rule: its record passes Display's rows and its part
    // (context.shown) and its anchor projects. Read live, so the pin view and this overlay agree within one frame whichever
    // draws first.
    drawn(id) {
      if (!id || id === 'draft' || !context.canvas()) return false;
      const item = context.items().find(entry => entry.record?.id === id);
      if (!item || !(item.draft || context.shown(item.record))) return false;
      const {project} = context.projector();
      return Boolean(project(worldOf(item.record, context.partOffset(item.record.anchor.partId) || [0, 0, 0])));
    },
    // Card 2.59 (B9-7): where the pin's hover card goes from a callout's mark: the mark's client rect and the callout's
    // anchor on screen (client px), while both are drawn; else null.
    markSpot(id) {
      const mark = api.markRect(id);
      const item = mark ? placed.find(entry => entry.id === id) : null;
      if (!item?.anchor) return null;
      const {rect} = context.projector();
      return {mark, anchor: {x: rect.left + item.anchor.x, y: rect.top + item.anchor.y}};
    },
    get state() {
      return {items: placed.map(item => ({id: item.id, type: item.record.type, rect: item.rect, anchor: {x: item.anchor.x, y: item.anchor.y}, end: item.end, elbow: item.elbow, along: item.along || null,
        port: item.port || null, behind: item.behind, draft: item.draft, offset: item.record.boxOffset3d, issues: item.issues})), occlusionRuns: runs, dragging: Boolean(boxDrag),
        ghost: ghostShown ? {...ghostShown, at: {...ghostShown.at}} : null};
    },
    clear() { for (const entry of boxes.values()) entry.element.remove(); boxes.clear(); occluded.clear(); placed = []; svg.innerHTML = ''; lastLeaders = ''; ghostShown = null; },
  };
  return api;
}

