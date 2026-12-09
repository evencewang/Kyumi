import {viewerTimers} from './lifecycle.js';
import {glyph} from './row-glyphs.js';
import {kindLabel, severityLabel, shownKind, shownSeverity, targetText} from './pin-model.js';
import {kindGlyphMarkup} from './comments-panel.js';
import {HEAD_CLEARANCE} from './marks.js';

// The pin hover card (card PN2; DECISIONS "New requests before the cards", Pin extras 1, hover preview B). Hovering a head
// shows a small card: the title; severity and kind chips (the kind with its glyph, card 2.49); the spot and who raised it
// on one line ("on Face 3, Bracket, Jimmy K"). No actions, and it never takes the pointer.
// - Also on keyboard focus (the WAI-ARIA tooltip pattern; coordinator call).
// - Opens after about HOVER_DELAY_MS so a pass over the model does not flash cards (Fusion 360 and Onshape tooltips wait
//   about this long); closes at once on leave.
// - Never on touch (plan review gap 20).
// - Never covers its own head: it sits on the side the head floats to (away from its foot), flipping when the canvas
//   edge leaves no room.
// - Hides on a pointer down, a drag, an orbit (any view change) and when the pin opens; pin-view.js tells it.

export const HOVER_DELAY_MS = 300;
// Space between the head's halo and the card.
export const CARD_GAP_PX = 8;
// Kept clear of the stage's edges.
export const CARD_MARGIN_PX = 8;

// What the card says, from a pin and its raiser ({name}). Commas, never "·" (card S1). Card L27 (2.16a review items 5
// and 6): `target`, the pin's target text with its entity as re-found in the open model (comment-controller pinTarget);
// without it the saved one. The card's look is unchanged (39 P2A).
export function hoverCardContent(pin, raiser = null, target = null) {
  if (!pin) return null;
  const severity = shownSeverity(pin.severity), kind = shownKind(pin.kind);
  const who = typeof raiser?.name === 'string' && raiser.name.trim() ? `, ${raiser.name.trim()}` : '';
  return {title: pin.title || 'Untitled pin', severity: {key: severity, label: severityLabel(pin.severity)}, kind: {key: kind, label: kindLabel(pin.kind)},
    line: `on ${target || targetText(pin)}${who}`, drawing: Array.isArray(pin.drawings?.strokes) && pin.drawings.strokes.length > 0};
}

// A touch never shows the card (gap 20); a mouse or pen hover does. Keyboard focus shows it only when the focus is
// visible (a Tab, not the focus a tap or a click leaves behind).
export const hoverCardAllowed = ({pointerType = 'mouse', focusVisible = null} = {}) =>
  focusVisible === null ? pointerType !== 'touch' : Boolean(focusVisible) && pointerType !== 'touch';

// Where the card goes (stage px): beyond the head along the way it floats from its foot, clear of its halo by the gap;
// inside the stage by the margin; turned to the other side, then across, when that would make it cover the head.
// `head` {x, y}, `foot` {x, y} or null, `size` {width, height}, `bounds` {width, height}. `avoid`: other heads and
// bubbles as circles {x, y, r}: the card takes the first side (in that order) that covers none of them, else the side
// covering fewest (wave 1 visual 7). Returns {x, y (top left), side}.
export function hoverCardPlacement({head, foot = null, size, bounds, radius = HEAD_CLEARANCE, gap = CARD_GAP_PX, margin = CARD_MARGIN_PX, avoid = []}) {
  let ux = foot ? head.x - foot.x : 0, uy = foot ? head.y - foot.y : 0;
  const length = Math.hypot(ux, uy);
  // No float direction (the head sits on its foot): up and right, as a head at rest falls back.
  if (!(length > 1e-6)) { ux = 20 / Math.hypot(20, 28); uy = -28 / Math.hypot(20, 28); } else { ux /= length; uy /= length; }
  const place = (dx, dy) => {
    const reach = Math.abs(dx) * size.width / 2 + Math.abs(dy) * size.height / 2;
    const cx = head.x + dx * (radius + gap + reach), cy = head.y + dy * (radius + gap + reach);
    const fit = (value, extent, limit) => limit - 2 * margin < extent ? margin : Math.min(limit - margin - extent, Math.max(margin, value));
    return {x: fit(cx - size.width / 2, size.width, bounds.width), y: fit(cy - size.height / 2, size.height, bounds.height)};
  };
  const covers = at => head.x + radius > at.x && head.x - radius < at.x + size.width && head.y + radius > at.y && head.y - radius < at.y + size.height;
  const hits = at => (avoid || []).filter(circle => {
    const x = Math.max(at.x, Math.min(circle.x, at.x + size.width)), y = Math.max(at.y, Math.min(circle.y, at.y + size.height));
    return Math.hypot(circle.x - x, circle.y - y) < circle.r;
  }).length;
  const sides = [['along', ux, uy], ['back', -ux, -uy], ['across', -uy, ux], ['across', uy, -ux]];
  let best = null;
  for (const [side, dx, dy] of sides) {
    const at = place(dx, dy);
    if (covers(at)) continue;
    const count = hits(at);
    if (!count) return {...at, side};
    if (!best || count < best.count) best = {...at, side, count};
  }
  if (best) return {x: best.x, y: best.y, side: best.side};
  const at = place(ux, uy);
  return {...at, side: 'along'};
}

// The card's DOM, inside `host` (the menu slot, above the cube and tags). `facts(id)` gives hoverCardContent for a pin
// (null when it has none to show); `where(id)` its head and foot in stage px ({head, foot, radius?, avoid?}) or null.
// `allowed()`: false while the card must not show (wave 1 visual 1: a right-click menu on the close layer, or a pin lit
// by menu C).
export function createPinHoverCard({host, facts, where, allowed = () => true, delay = HOVER_DELAY_MS, doc = host?.ownerDocument || globalThis.document}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(doc);
  let element = null;
  let timer = 0;
  let pendingId = null;
  let shownId = null;
  let shows = 0;

  function build() {
    if (element || !host) return element;
    element = doc.createElement('div');
    element.className = 'panel x-pin-card';
    element.setAttribute('role', 'tooltip');
    element.id = 'pin-hover-card';
    element.hidden = true;
    host.append(element);
    return element;
  }

  function render(content) {
    const card = build();
    const title = doc.createElement('div');
    title.className = 'x-pin-card-title';
    title.textContent = content.title;
    const chips = doc.createElement('div');
    chips.className = 'x-pin-card-chips';
    const chip = (text, data) => { const span = doc.createElement('span'); span.className = 'badge x-pin-card-chip'; span.textContent = text; Object.assign(span.dataset, data); return span; };
    chips.append(chip(content.severity.label, {severity: content.severity.key, chip: 'severity'}));
    // Card AN1 (I4): the "Drawing" chip after the severity when the pin has strokes (the hover card shows no drawing).
    if (content.drawing) {
      const drawn = doc.createElement('span');
      drawn.className = 'x-drawchip';
      drawn.dataset.chip = 'drawing';
      drawn.innerHTML = `${glyph('pen', 12)}<span>Drawing</span>`;
      chips.append(drawn);
    }
    // Card 2.49 (batch-1 R6 10A, call 17): the kind chip draws the kind's glyph at 12 px before its word, in the chip's
    // neutral ink, as the opened issue's Kind chip does. The glyph is aria-hidden; the word stays the chip's label.
    const kind = chip(content.kind.label, {kind: content.kind.key, chip: 'kind'});
    const mark = doc.createElement('span');
    mark.className = 'pin-kind-glyph';
    mark.dataset.kind = content.kind.key;
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = kindGlyphMarkup(content.kind.key);
    const word = doc.createElement('span');
    word.textContent = content.kind.label;
    kind.replaceChildren(mark, word);
    chips.append(kind);
    const line = doc.createElement('div');
    line.className = 'x-pin-card-line';
    line.textContent = content.line;
    card.replaceChildren(title, chips, line);
  }

  function position() {
    if (!element || element.hidden || !shownId) return;
    const spot = where(shownId);
    if (!spot?.head) { hide(); return; }
    const bounds = {width: host.clientWidth, height: host.clientHeight};
    // Card 2.59: `where` may answer its own clearance (a callout's mark: its half size); a head's is HEAD_CLEARANCE.
    const at = hoverCardPlacement({head: spot.head, foot: spot.foot, size: {width: element.offsetWidth, height: element.offsetHeight}, bounds, avoid: spot.avoid || [],
      ...(Number.isFinite(spot.radius) ? {radius: spot.radius} : {})});
    element.style.left = `${Math.round(at.x)}px`;
    element.style.top = `${Math.round(at.y)}px`;
    element.dataset.side = at.side;
  }

  function show(id) {
    timer = 0;
    pendingId = null;
    const content = allowed() ? facts(id) : null;
    if (!content || !where(id)?.head) { hide(); return; }
    render(content);
    shownId = id;
    element.hidden = false;
    shows++;
    position();
  }

  function hide() {
    clearTimeout(timer);
    timer = 0;
    pendingId = null;
    shownId = null;
    if (element) element.hidden = true;
  }

  return {
    // Hover or focus asks for the card after the delay; the same pin already shown or pending changes nothing.
    request(id, {pointerType = 'mouse', focusVisible = null} = {}) {
      if (!hoverCardAllowed({pointerType, focusVisible}) || !allowed()) { hide(); return false; }
      if (id === shownId || id === pendingId) return true;
      hide();
      pendingId = id;
      timer = setTimeout(() => show(id), delay);
      return true;
    },
    // Leave or blur: closes at once (only for the pin it is about).
    release(id) { if (id === shownId || id === pendingId) hide(); },
    hide,
    position,
    get state() { return {shownId, pendingId, shows, side: element?.dataset.side || null}; },
    get element() { return element; },
  };
}
