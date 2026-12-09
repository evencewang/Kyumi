import {END_DOT} from './mark-shapes.js';

// Pin heads, feet, leaders, floating heads and dragging for lab pins and measure tags (card F4; DECISIONS "Draggable
// pins and labels", "Pin and label look chosen" and "F4 marks card aligned", 24 September; card L1 and DECISIONS "Pin
// head: the raiser's face in a severity ring", 25 September; card PN1, 26 September: heads float along the pin's
// direction and a dragged head keeps a 3D offset; the screen offsets below serve the measure tags only). Pure helpers
// first, then one small pointer-gesture binder shared by pin heads and measure tags. Colours live in style.css as viewer-only locals; the hex values here mirror
// them for tests and are the same in light and dark mode, but Minor (card 2.64: `ringColour(severity, {dark})`).

const isNumber = value => typeof value === 'number' && Number.isFinite(value);

// ---------------------------------------------------------------------------------------------------------------
// Heads (card L1): the raiser's face in a severity ring, no shape per severity (Jimmy overrides L24 for the head)
// ---------------------------------------------------------------------------------------------------------------

// Viewer-only locals (--x-sev-*), NOT design-system tokens. Only three severities (Jimmy, port DECISIONS round 7 5A
// and round 8 3A): there is no saved grey ring, and a stored pin without a severity shows as Major (mapped on read,
// never rewritten).
export const SEVERITY_RINGS = Object.freeze({critical: '#c8102e', major: '#ee7f1b', minor: '#c9930a'});
// Card 2.64 (batch-3 F5, align 2M A): Minor is amber gold, #c9930a Light and #f2b53d Dark (it was #fff06a in both).
export const SEVERITY_RINGS_DARK = Object.freeze({...SEVERITY_RINGS, minor: '#f2b53d'});
// Grey only ever means "still placing" (Jimmy, round 7 option A): a draft's ring is dashed until the pin is saved; it is
// grey until a severity is picked in the compose box, then takes that severity's colour. Nothing is preselected.
export const DRAFT_RING = '#8e979d';
export const DRAFT_DASH = Object.freeze([3, 2.4]);
// The face (initials only, card S1): the design system avatar's light values (--avatar-bg, --avatar-text, --avatar-ring), pinned
// as viewer-only locals so the head is the same in both themes.
export const FACE_COLOURS = Object.freeze({ground: '#e4eaec', text: '#35525f', ring: '#a8b5bc'});
export const MARK_INK = '#143642';
export const MARK_HALO = '#ffffff';
export const MEASURE_TAG_FILL = '#1edbcb';
const chosen = value => typeof value === 'string' && Object.hasOwn(SEVERITY_RINGS, value);
export const severityKey = value => chosen(value) ? value : 'major';
export const ringColour = (severity, {draft = false, dark = false} = {}) => draft && !chosen(severity) ? DRAFT_RING
  : (dark ? SEVERITY_RINGS_DARK : SEVERITY_RINGS)[severityKey(severity)];

// The spec (port/design/pin-head-avatar-spec, Claude Design turn 4 frame 1B-a and its cad-kit head()): a 22 px face,
// initials 11 px weight 500; a 3 px severity ring directly around it; a 1.5 px ink outline outside the ring; a 2 px
// white halo outside the outline, 35 across. Opened: the whole head grows 1.15 and its outline goes to 2.4.
export const HEAD = Object.freeze({face: 22, initials: 11, ring: 3, outline: 1.5, halo: 2, openScale: 1.15, openOutline: 2.4});

// The head in its own drawing units (the SVG is drawn at scale 1 and the opened marker is scaled 1.15 by CSS, so the
// outline is divided by the scale to land at 2.4 px on screen; the halo scales with the head, as turn 4 draws it).
// `outer` and the `screen` radii are screen px. The halo is a white disc under everything, so a draft's dashed ring
// shows white between its dashes.
export function headGeometry({open = false} = {}) {
  const scale = open ? HEAD.openScale : 1;
  const face = HEAD.face / 2;
  const ringOuter = face + HEAD.ring;
  const outline = (open ? HEAD.openOutline : HEAD.outline) / scale;
  const halo = HEAD.halo;
  const haloRadius = ringOuter + outline + halo;
  return {scale, faceRadius: face, faceRing: face - 0.5, ringRadius: face + HEAD.ring / 2, ringWidth: HEAD.ring,
    outlineRadius: ringOuter + outline / 2, outlineWidth: outline, haloRadius, initials: HEAD.initials,
    screen: {face: face * scale, ring: HEAD.ring * scale, outline: outline * scale, halo: halo * scale, edge: (ringOuter + outline) * scale},
    outer: haloRadius * scale};
}

// Distance from the head centre to the outer edge of its ink outline along a direction (the head is round), or 0 for
// no direction.
export function headEdgeDistance(direction, {open = false} = {}) {
  const [dx, dy] = direction || [];
  if (!isNumber(dx) || !isNumber(dy) || !(Math.hypot(dx, dy) > 0)) return 0;
  return headGeometry({open}).screen.edge;
}

// The outer edge of a head (the white halo beyond the outline) along a direction: where a leader meets the head.
export function headOuterDistance(direction, {open = false} = {}) {
  const [dx, dy] = direction || [];
  if (!isNumber(dx) || !isNumber(dy) || !(Math.hypot(dx, dy) > 0)) return 0;
  return headGeometry({open}).outer;
}

// ---------------------------------------------------------------------------------------------------------------
// Feet (card H1, pin mark B): the pin's spot shows its feature form in ink, in a white halo (mark-shapes.js PIN_FORMS):
// a vertex a dot, an edge a short dash along the edge, a face a small square patch, a circle centre a ring with a dot, a
// whole part a hexagon outline.
// ---------------------------------------------------------------------------------------------------------------

// The edge dash's angle in degrees (SVG, y down): along the edge as drawn, from the screen points of the spot and of a
// point a little way along the edge's tangent. Null when the edge runs straight at the viewer (no screen direction):
// the dash then keeps its last angle.
export function footAngle(at, along) {
  if (!at || !along || ![at.x, at.y, along.x, along.y].every(isNumber)) return null;
  const dx = along.x - at.x, dy = along.y - at.y;
  if (!(Math.hypot(dx, dy) > 1e-6)) return null;
  // A dash is symmetric: fold into (-90, 90] so the same edge seen either way gives one angle.
  let angle = Math.atan2(dy, dx) * 180 / Math.PI;
  if (angle > 90) angle -= 180;
  if (angle <= -90) angle += 180;
  return Math.round(angle * 100) / 100;
}

// ---------------------------------------------------------------------------------------------------------------
// Leaders (card H1, leader C and gaps 6 and 8): one solid 1 px line, ink in Light and white in Dark, with no casing and
// no dashed style. A tag's leader ends in the filled snap mark of its pick (a single pick) or the end dot (two picks);
// a pin's ends at its feature form (mark-shapes.js).
// ---------------------------------------------------------------------------------------------------------------

// A pin's leader runs from its spot, under the foot (its feature form is drawn over the leader's start), to the head's
// outer (halo) edge;
// null when the head covers the spot. The foot never moves when the head is dragged: the leader stretches.
export function pinLeader({anchor, head, open = false}) {
  if (!anchor || !head || ![anchor.x, anchor.y, head.x, head.y].every(isNumber)) return null;
  const dx = head.x - anchor.x, dy = head.y - anchor.y, length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  const ux = dx / length, uy = dy / length;
  const headEdge = headOuterDistance([-ux, -uy], {open});
  if (length <= headEdge) return null;
  return {x1: anchor.x, y1: anchor.y, x2: head.x - ux * headEdge, y2: head.y - uy * headEdge};
}

// The leader from an anchor to the nearest point of a tag rectangle grown by its halo, or null when the anchor is
// under the tag. `start`: how far from the anchor it starts, a number or a function of the unit direction (the lit
// vertex's edge for a single vertex pick).
export function tagLeader(anchor, rect, halo = 4, start = END_DOT.outer) {
  if (!anchor || !rect || ![anchor.x, anchor.y, rect.x, rect.y, rect.width, rect.height].every(isNumber)) return null;
  const left = rect.x - halo, top = rect.y - halo, right = rect.x + rect.width + halo, bottom = rect.y + rect.height + halo;
  const x = Math.min(right, Math.max(left, anchor.x)), y = Math.min(bottom, Math.max(top, anchor.y));
  const dx = x - anchor.x, dy = y - anchor.y, length = Math.hypot(dx, dy);
  const from = typeof start === 'function' ? start(dx / length, dy / length) : start;
  if (length <= from) return null;
  return {x1: anchor.x + dx / length * from, y1: anchor.y + dy / length * from, x2: x, y2: y};
}

// ---------------------------------------------------------------------------------------------------------------
// Floating heads (card PN1 item 2, plan review gap 11; DECISIONS "Pin heads on spin: option 1" and "Plan review
// settled" 3): a head at rest floats off its spot along the pin's direction as drawn, so it turns with the model.
// ---------------------------------------------------------------------------------------------------------------

// Half a head with its halo (card L1: 11 + 3 + 1.5 + 2): the head must fit this far inside the viewport.
export const HEAD_CLEARANCE = headGeometry().outer;
// A head at rest sits this far from its foot, centre to spot, in screen px.
export const FLOAT_DISTANCE = 36;
// When the pin's direction drawn on screen (at FLOAT_DISTANCE) is shorter than this, the face points at the viewer and
// the head eases to the fallback direction: fully at 0 px, not at all from FALLBACK_BELOW_PX up, so it never jumps.
export const FALLBACK_BELOW_PX = 12;
// The fallback: up and right, the old rest offset's direction (20 right, 28 up), at FLOAT_DISTANCE.
export const FALLBACK_DIRECTION = Object.freeze((() => { const length = Math.hypot(20, 28); return {x: 20 / length, y: -28 / length}; })());

// Where a head at rest sits. `anchor` is the spot on screen; `along` the screen point of the spot moved a little way
// along the pin's direction, and `sine` how far that direction leans across the view (0 when it points straight at or
// away from the viewer, 1 when it lies in the screen plane). Without a direction the fallback holds.
// Returns {x, y, fallback}: `fallback` is how much of the fallback direction was used (0 to 1).
export function floatHeadPosition(anchor, {along = null, sine = null, distance = FLOAT_DISTANCE, below = FALLBACK_BELOW_PX} = {}) {
  if (!anchor || !isNumber(anchor.x) || !isNumber(anchor.y)) return null;
  const dx = along && isNumber(along.x) ? along.x - anchor.x : 0, dy = along && isNumber(along.y) ? along.y - anchor.y : 0;
  const length = Math.hypot(dx, dy);
  const drawn = isNumber(sine) && length > 1e-9 ? distance * Math.min(1, Math.abs(sine)) : 0;
  const weight = drawn >= below ? 1 : Math.max(0, drawn / below);
  let direction = FALLBACK_DIRECTION;
  if (weight > 0) direction = weight >= 1 ? {x: dx / length, y: dy / length} : turnBetween(FALLBACK_DIRECTION, {x: dx / length, y: dy / length}, weight);
  return {x: anchor.x + direction.x * distance, y: anchor.y + direction.y * distance, fallback: 1 - weight};
}

// A unit screen direction part way from `a` to `b` (t from 0 to 1), the short way round.
function turnBetween(a, b, t) {
  const from = Math.atan2(a.y, a.x);
  let delta = Math.atan2(b.y, b.x) - from;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  const angle = from + delta * t;
  return {x: Math.cos(angle), y: Math.sin(angle)};
}

// ---------------------------------------------------------------------------------------------------------------
// Dragged heads (card PN1 item 3, gap 12): the head keeps a 3D offset in mm from its spot, in the part's own frame, so
// it rides an explode and turns with the model. The drop lands on the plane through the head's current point that faces
// the camera (the usual 3D label drag in SolidWorks and Fusion annotations).
// ---------------------------------------------------------------------------------------------------------------

const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(isNumber);

// Where a ray {origin, direction} meets the plane through `point` with normal `normal`, or null when it runs along it.
export function rayPlanePoint(ray, point, normal) {
  if (!ray || !finite3(ray.origin) || !finite3(ray.direction) || !finite3(point) || !finite3(normal)) return null;
  const denominator = vdot(ray.direction, normal);
  if (Math.abs(denominator) < 1e-12) return null;
  const t = vdot(vsub(point, ray.origin), normal) / denominator;
  return ray.direction.map((value, index) => ray.origin[index] + value * t);
}

// The stored offset for a head dropped where `ray` meets the camera-facing plane through `planePoint`: the drop point
// less the spot's drawn point (both in the exploded scene, so the offset is the same in the part's own frame).
export function headOffsetFromDrop({ray, planePoint, viewDirection, spot}) {
  if (!finite3(spot)) return null;
  const hit = rayPlanePoint(ray, planePoint, viewDirection);
  if (!hit) return null;
  const [x, y, z] = vsub(hit, spot);
  return {x, y, z};
}

// ---------------------------------------------------------------------------------------------------------------
// Offsets and dragging (rulings 2A, 3A, 6A)
// ---------------------------------------------------------------------------------------------------------------

// Offsets are stored as in the app's port: a percentage of the viewport, so a head keeps the same screen distance
// from its spot while orbiting. An offset of 3 px or less is the automatic rest position (the app's
// PIXEL_OFFSET_VISIBILITY_THRESHOLD).
export const AUTO_OFFSET = Object.freeze({x: 0, y: 0});
export const OFFSET_VISIBLE_PX = 3;
export const DRAG_THRESHOLD_PX = 4;

export const offsetToPixels = (offset, {width, height}) => ({x: (Number(offset?.x) || 0) / 100 * width, y: (Number(offset?.y) || 0) / 100 * height});
export const pixelsToOffset = (pixels, {width, height}) => ({x: width > 0 ? pixels.x / width * 100 : 0, y: height > 0 ? pixels.y / height * 100 : 0});
export const isAutoOffset = (offset, size) => {
  const pixels = offsetToPixels(offset, size);
  return !(Math.hypot(pixels.x, pixels.y) > OFFSET_VISIBLE_PX);
};

// Keep a centre inside a box so a thing of half size (halfWidth, halfHeight) stays `margin` inside it.
export function clampCentre(centre, {width, height}, halfWidth = HEAD_CLEARANCE, halfHeight = halfWidth, margin = 0) {
  const clamp = (value, low, high) => low > high ? (low + high) / 2 : Math.min(high, Math.max(low, value));
  return {x: clamp(centre.x, halfWidth + margin, width - halfWidth - margin), y: clamp(centre.y, halfHeight + margin, height - halfHeight - margin)};
}

// A dragged tag stays off the panels, strip and cube (the areas the default placement avoids): moved the shortest way
// out of any rectangle it overlaps, inside the bounds. When no single move clears it (a tall panel beside the strip leaves
// no room above the strip at that x), the nearest spot that clears two rectangles at once, from the edges of every
// blocked rectangle (card F3). Unchanged when it overlaps nothing or no clear spot is found.
export function clearOfRects(rect, blocked = [], bounds, padding = 8) {
  const overlaps = (a, b) => !(a.x + a.width + padding <= b.x || b.x + b.width + padding <= a.x || a.y + a.height + padding <= b.y || b.y + b.height + padding <= a.y);
  const inside = a => a.x >= padding - 1e-9 && a.y >= padding - 1e-9 && a.x + a.width <= bounds.width - padding + 1e-9 && a.y + a.height <= bounds.height - padding + 1e-9;
  const hit = blocked.filter(b => overlaps(rect, b));
  if (!hit.length) return rect;
  const nearest = list => list.filter(candidate => inside(candidate) && !blocked.some(b => overlaps(candidate, b)))
    .sort((a, b) => Math.hypot(a.x - rect.x, a.y - rect.y) - Math.hypot(b.x - rect.x, b.y - rect.y))[0] || null;
  const candidates = hit.flatMap(b => [{...rect, x: b.x - rect.width - padding}, {...rect, x: b.x + b.width + padding},
    {...rect, y: b.y - rect.height - padding}, {...rect, y: b.y + b.height + padding}]);
  const single = nearest(candidates);
  if (single) return single;
  const xs = [rect.x, ...blocked.flatMap(b => [b.x - rect.width - padding, b.x + b.width + padding])];
  const ys = [rect.y, ...blocked.flatMap(b => [b.y - rect.height - padding, b.y + b.height + padding])];
  return nearest(xs.flatMap(x => ys.map(y => ({...rect, x, y})))) || rect;
}

// Where the refusal notice goes beside its tag (card F4 correction 1): below, else above, else right, else left of the
// tag, the first that stays inside the bounds and clear of the panels, strip and cube. Each is slid along the tag's edge
// to stay inside. With none clear, the one that overlaps least (the notice also draws above the panels), never one
// that covers its own tag when another does not (card F2b change 9).
export function placeNotice(tag, size, {bounds, blocked = [], gap = 10, margin = 8} = {}) {
  const clampX = x => Math.max(margin, Math.min(x, bounds.width - size.width - margin));
  const clampY = y => Math.max(margin, Math.min(y, bounds.height - size.height - margin));
  const candidates = [
    {side: 'below', x: clampX(tag.x), y: tag.y + tag.height + gap},
    {side: 'above', x: clampX(tag.x), y: tag.y - size.height - gap},
    {side: 'right', x: tag.x + tag.width + gap, y: clampY(tag.y)},
    {side: 'left', x: tag.x - size.width - gap, y: clampY(tag.y)},
  ].map(candidate => ({...candidate, width: size.width, height: size.height}));
  const inside = c => c.x >= margin - 1e-9 && c.y >= margin - 1e-9 && c.x + c.width <= bounds.width - margin + 1e-9 && c.y + c.height <= bounds.height - margin + 1e-9;
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const covered = c => blocked.reduce((sum, rect) => sum + overlap(c, rect), 0);
  const clear = candidates.find(c => inside(c) && covered(c) === 0);
  if (clear) return clear;
  // Clamping into the bounds can slide a spot onto the tag: the tag's own overlap decides first, then the panels'.
  const onTag = c => overlap(c, tag);
  const fallback = candidates.map(c => ({...c, x: clampX(c.x), y: clampY(c.y)}))
    .sort((a, b) => onTag(a) - onTag(b) || covered(a) - covered(b))[0];
  return fallback;
}

// The offset after a drag: the start offset moved by the pointer, with the dragged thing kept inside the viewport.
// `anchor` is the spot's current screen point; `size` the viewport the offset is a percentage of.
export function draggedOffset({anchor, startPixels, dx, dy, size, halfWidth = HEAD_CLEARANCE, halfHeight = halfWidth, margin = 0, bounds = size}) {
  const centre = clampCentre({x: anchor.x + startPixels.x + dx, y: anchor.y + startPixels.y + dy}, bounds, halfWidth, halfHeight, margin);
  return pixelsToOffset({x: centre.x - anchor.x, y: centre.y - anchor.y}, size);
}

// The gesture on one head or tag: a press, then a drag once the pointer has moved DRAG_THRESHOLD_PX, else a click.
// Pure, so the threshold, cancel and reset rules are testable without a DOM.
export function createDragState({threshold = DRAG_THRESHOLD_PX} = {}) {
  let press = null;
  let dragging = false;
  return {
    down(x, y, pointerId = 1) { press = {x, y, pointerId}; dragging = false; },
    // {started, dragging, dx, dy}: `started` is true on the move that crosses the threshold.
    move(x, y, pointerId = 1) {
      if (!press || pointerId !== press.pointerId) return {started: false, dragging: false, dx: 0, dy: 0};
      const dx = x - press.x, dy = y - press.y;
      const started = !dragging && Math.hypot(dx, dy) >= threshold;
      if (started) dragging = true;
      return {started, dragging, dx, dy};
    },
    // 'drag' after a drag, 'click' after a press that stayed under the threshold, null without a press.
    up(pointerId = 1) {
      if (!press || pointerId !== press.pointerId) return null;
      const outcome = dragging ? 'drag' : 'click';
      press = null; dragging = false;
      return outcome;
    },
    // Escape or a lost pointer: 'cancelled' when a drag was running (its start offset comes back).
    cancel() { const was = dragging; press = null; dragging = false; return was ? 'cancelled' : null; },
    get pressed() { return Boolean(press); },
    get dragging() { return dragging; },
  };
}

// Events a mark hands to the canvas so zoom and pan work with the pointer on it (F2a correction 7): the wheel, and
// presses of any button but the left one.
export function forwardedPointerInit(event) {
  const init = {bubbles: true, cancelable: true, composed: true};
  for (const key of ['clientX', 'clientY', 'screenX', 'screenY', 'button', 'buttons', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey',
    'pointerId', 'pointerType', 'isPrimary', 'width', 'height', 'pressure', 'deltaX', 'deltaY', 'deltaZ', 'deltaMode']) {
    if (event?.[key] !== undefined) init[key] = event[key];
  }
  return init;
}

// Card 02a (KYU-227): the wheel copy a mark hands to the canvas. wheelDeltaX/Y and wheelDelta are not init fields, so a
// constructed WheelEvent derives them from delta (a pinch step reads 1, not 120); the source's values go on as own
// read-only properties so pinch speed and the device classifier see the real event.
export function forwardedWheelEvent(event) {
  const copy = new WheelEvent('wheel', forwardedPointerInit(event));
  const legacy = {};
  for (const key of ['wheelDeltaX', 'wheelDeltaY', 'wheelDelta']) {
    const value = event?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) legacy[key] = {value, enumerable: true, configurable: true};
  }
  Object.defineProperties(copy, legacy);
  return copy;
}

// Binds the gesture to a head or tag. `handlers`: start() → the start state (or null to refuse), move(start, dx, dy),
// end(start), cancel(start), click(event), reset() on double-click, canvas() for forwarded wheel and right or
// middle presses, and `ignore` (a selector whose presses are left alone, such as the tag's keep control).
export function bindMarkDrag(element, handlers) {
  const gesture = createDragState();
  let start = null;
  let pointerId = null;
  let suppressClick = false;
  const release = () => { if (pointerId !== null) { try { element.releasePointerCapture?.(pointerId); } catch { /* already released */ } } pointerId = null; };
  const cancel = () => {
    const outcome = gesture.cancel();
    const was = start;
    start = null;
    release();
    if (outcome === 'cancelled' && was) { handlers.cancel?.(was); return true; }
    return false;
  };
  element.addEventListener('pointerdown', event => {
    // Card 2.46 review fix 2: with `passSecondary` the ignored control (the callout's issue mark) keeps only the primary
    // press; a right or middle press on it goes to the canvas as one on the box does. Without it (the Measure tag's keep
    // control) the ignored control keeps every press.
    if (handlers.ignore && (!handlers.passSecondary || event.button === 0) && event.target?.closest?.(handlers.ignore)) { event.stopPropagation(); return; }
    if (event.button !== 0) {
      // Right and middle presses pan or orbit as they would on the model. A right-click on a pin head opens that pin and
      // its menu (main.js, card B1); the press itself still reaches the canvas, so a right-drag pans as before.
      event.preventDefault();
      handlers.canvas?.()?.dispatchEvent(new PointerEvent('pointerdown', forwardedPointerInit(event)));
      return;
    }
    event.stopPropagation();
    cancel();
    suppressClick = false;
    gesture.down(event.clientX, event.clientY, event.pointerId);
    pointerId = event.pointerId;
    try { element.setPointerCapture?.(event.pointerId); } catch { /* the pointer may already be gone */ }
  });
  element.addEventListener('pointermove', event => {
    if (!gesture.pressed || event.pointerId !== pointerId) return;
    const step = gesture.move(event.clientX, event.clientY, event.pointerId);
    if (step.started) {
      start = handlers.start?.() ?? null;
      if (!start) { gesture.cancel(); release(); return; }
    }
    if (step.dragging && start) { event.preventDefault(); handlers.move?.(start, step.dx, step.dy); }
  });
  element.addEventListener('pointerup', event => {
    if (event.pointerId !== pointerId) return;
    const outcome = gesture.up(event.pointerId);
    const was = start;
    start = null;
    release();
    if (outcome === 'drag' && was) { suppressClick = true; handlers.end?.(was); }
  });
  element.addEventListener('pointercancel', event => { if (event.pointerId === pointerId) cancel(); });
  element.addEventListener('lostpointercapture', event => { if (event.pointerId === pointerId && gesture.dragging) cancel(); });
  element.addEventListener('click', event => {
    if (handlers.ignore && event.target?.closest?.(handlers.ignore)) return;
    event.preventDefault();
    event.stopPropagation();
    if (suppressClick) { suppressClick = false; return; }
    handlers.click?.(event);
  });
  element.addEventListener('dblclick', event => {
    if (handlers.ignore && event.target?.closest?.(handlers.ignore)) return;
    event.preventDefault();
    event.stopPropagation();
    handlers.reset?.();
  });
  element.addEventListener('wheel', event => {
    event.preventDefault();
    handlers.canvas?.()?.dispatchEvent(forwardedWheelEvent(event));
  }, {passive: false});
  element.addEventListener('contextmenu', event => event.preventDefault());
  return {
    get dragging() { return gesture.dragging && Boolean(start); },
    cancel,
  };
}
