// Drawings on pins (card AN1, build items 1, 5, 6 and 8; DECISIONS "AN1 annotations on pins" rounds 1 to 4, B1 to B6).
// Pure: no Three.js and no DOM. The stroke record and `normalizeDrawings`, the pin plane's maths, Shift's constraints,
// the simplification on commit, the eraser hit tests and the partial split, the session undo model with Cancel's
// own-strokes rule, the Done step's id lists and the restore, the visibility rule, the edge-on gate, the drawing turn's
// request, the size bound and the Move spot notice.
//
// Naming: the data and modules are "drawings" (the UI word), so nothing collides with GT1's annotation modules or MX2's
// `measurement.updateAnnotation()`.
//
// A pin carries `drawings: {v: 1, strokes: [...]}`. One stroke:
//   {id, tool, colour: '#rrggbb', width: 1..12 (px, screen-constant), head, both,
//    plane: {origin, normal, up},  // {x, y, z} each, in the pin's part frame (source mm); a copy per stroke (S3A)
//    points: [[u, v], ...],        // in-plane mm: u along the plane's right, v along its up
//    createdAt, by, parentId}      // by: the raiser record ({name, initials}); parentId: the stroke a partial erase split
//
// The plane's normal points from the plane towards the viewer who drew on it; `up` is the camera's up at that moment,
// projected into the plane; right = up × normal. So (u, v) read as screen x and y at the moment the session started.
//
// Screen work (simplifying, the minimum size, the erasers, Select) runs in CSS px through a `project([u, v])` function the
// caller builds from the camera and the stroke's plane, returning [x, y] or null; the partial split can take the inverse
// `unproject([x, y])` (the ray's hit on the plane) so a cut lands exactly where the eraser's edge crossed the stroke.

import {normalizeRaiser} from './raiser.js';
import {PIN_FADE} from './pin-visibility.js';
import {TURN_LIMIT_DEG} from './turn-to-pin.js';

export const DRAWINGS_VERSION = 1;
export const STROKE_TOOLS = Object.freeze(['pen', 'high', 'arrow', 'line', 'dash', 'box', 'circle', 'cloud']);
// Pen and highlighter keep every point; the rest keep two (the corners, or the ends).
export const FREEHAND_TOOLS = Object.freeze(['pen', 'high']);
export const HEAD_KINDS = Object.freeze(['none', 'open', 'filled', 'dot', 'bar']);
export const DEFAULT_HEAD = 'open';
export const WIDTH_MIN = 1;
export const WIDTH_MAX = 12;
// The size bound (research an1-surface-saving "Data placement"): 64 KB of JSON per pin, after simplification.
export const DRAWINGS_MAX_BYTES = 64 * 1024;
export const DRAWING_FULL = "This pin's drawing is full.";
// Screen tolerances, CSS px.
export const SIMPLIFY_PX = 0.5;
export const PEN_STEP_PX = 2;
export const MIN_STROKE_PX = 3;
export const ERASER_MIN_PX = 7;
// Select's reach beyond a stroke's drawn half width.
export const SELECT_SLOP_PX = 4;
// B5: full to 60°, 50% from 60° to 80°, hidden past 80°; a stroke can start only up to 60°.
export const EDGE_FULL_DEG = 60;
export const EDGE_HIDE_DEG = 80;
// The drawing turn (item 5): the least turn that brings the drawing's plane within 10° of the view.
export const DRAWING_TURN_LIMIT_DEG = 10;
// Display's Drawings choice (R3-8A, V1), stored as the flat preference `drawingsShown`.
export const DRAWINGS_CHOICES = Object.freeze(['with-pin', 'all', 'none']);
export const DEFAULT_DRAWINGS_CHOICE = 'with-pin';
export const drawingsChoiceOf = value => DRAWINGS_CHOICES.includes(value) ? value : DEFAULT_DRAWINGS_CHOICE;

// Move spot on a pin with drawings (S3A): the strokes keep their planes, and the notice says so with the part's name.
export const spotMovedNotice = partName => `Spot moved. Drawings stay on ${partName}.`;

// ---------------------------------------------------------------------------------------------------------------------
// Vectors
// ---------------------------------------------------------------------------------------------------------------------
const DEG = Math.PI / 180;
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(isNumber);
const finite2 = value => Array.isArray(value) && value.length >= 2 && isNumber(value[0]) && isNumber(value[1]);
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = vector => {
  if (!finite3(vector)) return null;
  const length = Math.hypot(...vector);
  return length > 1e-12 ? scale(vector, 1 / length) : null;
};
const xyz = value => value && isNumber(value.x) && isNumber(value.y) && isNumber(value.z) ? [value.x, value.y, value.z]
  : finite3(value) ? [...value] : null;
const toXYZ = vector => ({x: vector[0], y: vector[1], z: vector[2]});
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---------------------------------------------------------------------------------------------------------------------
// The pin plane
// ---------------------------------------------------------------------------------------------------------------------

// `up` made perpendicular to the normal; when the two are parallel, the world axis least along the normal stands in.
function planeUp(normal, up) {
  const flat = vector => unit(sub(vector, scale(normal, dot(vector, normal))));
  const given = finite3(up) ? flat(up) : null;
  if (given) return given;
  const axes = [[0, 0, 1], [0, 1, 0], [1, 0, 0]];
  const least = axes.reduce((best, axis) => Math.abs(dot(axis, normal)) < Math.abs(dot(best, normal)) ? axis : best);
  return flat(least);
}

// A stored plane, checked: origin finite, normal a unit vector, up a unit vector in the plane. Null when malformed.
// A plane that is already clean is kept as stored, bit for bit (a store round trip never drifts it).
const CLEAN_EPS = 1e-9;
export function normalizePlane(value) {
  if (!value || typeof value !== 'object') return null;
  const origin = xyz(value.origin);
  const given = xyz(value.normal);
  const normal = given && Math.abs(Math.hypot(...given) - 1) < CLEAN_EPS ? given : unit(given);
  if (!origin || !normal) return null;
  const storedUp = xyz(value.up);
  const cleanUp = storedUp && Math.abs(Math.hypot(...storedUp) - 1) < CLEAN_EPS && Math.abs(dot(storedUp, normal)) < CLEAN_EPS;
  const up = cleanUp ? storedUp : planeUp(normal, storedUp);
  if (!up) return null;
  return {origin: toXYZ(origin), normal: toXYZ(normal), up: toXYZ(up)};
}

// The session's plane (item 1): through `point` (the pin's position), facing `towardViewer` (from the model towards the
// camera, after the turn), with the camera's `up` projected into it; all in the pin's part frame.
export function planeFromView({point, towardViewer, up = null} = {}) {
  return normalizePlane({origin: point, normal: towardViewer, up});
}

// The plane as vectors: {origin, normal, up, right}, arrays.
export function planeBasis(plane) {
  const origin = xyz(plane?.origin), normal = xyz(plane?.normal), up = xyz(plane?.up);
  if (!origin || !normal || !up) return null;
  return {origin, normal, up, right: cross(up, normal)};
}

// In-plane mm to the part frame, and back (the point's projection onto the plane).
export function planeToPoint(plane, uv) {
  const basis = planeBasis(plane);
  if (!basis || !finite2(uv)) return null;
  return add(basis.origin, add(scale(basis.right, uv[0]), scale(basis.up, uv[1])));
}
export function pointToPlane(plane, point) {
  const basis = planeBasis(plane), p = xyz(point);
  if (!basis || !p) return null;
  const offset = sub(p, basis.origin);
  return [dot(offset, basis.right), dot(offset, basis.up)];
}

// Where a ray (part frame) meets the plane, in-plane, or null when it runs along the plane or the plane is behind it.
export function rayToPlane(plane, origin, direction) {
  const basis = planeBasis(plane), from = xyz(origin), along = unit(xyz(direction));
  if (!basis || !from || !along) return null;
  const facing = dot(along, basis.normal);
  if (Math.abs(facing) < 1e-9) return null;
  const t = dot(sub(basis.origin, from), basis.normal) / facing;
  if (t < -1e-9) return null;
  return pointToPlane(plane, add(from, scale(along, t)));
}

// The angle between the plane and the view, 0° face on to 90° edge on. A plane has no back: seen from behind, the angle is
// measured to the flipped normal.
export function viewAngleDeg(plane, towardViewer) {
  const normal = unit(xyz(plane?.normal)), view = unit(xyz(towardViewer));
  if (!normal || !view) return 90;
  return Math.acos(Math.min(1, Math.abs(dot(normal, view)))) / DEG;
}

// B5: 1 up to 60°, PIN_FADE up to 80°, 0 past it.
export function edgeOnOpacity(angleDeg) {
  if (!isNumber(angleDeg)) return 0;
  if (angleDeg <= EDGE_FULL_DEG) return 1;
  return angleDeg <= EDGE_HIDE_DEG ? PIN_FADE : 0;
}
// A stroke can start only while the session's plane is within 60° of the view; past it the "Turn to pin to draw" toast
// shows and a left drag orbits.
export const canDrawAt = angleDeg => isNumber(angleDeg) && angleDeg <= EDGE_FULL_DEG;

// ---------------------------------------------------------------------------------------------------------------------
// The stroke record
// ---------------------------------------------------------------------------------------------------------------------
const HEX = /^#[0-9a-f]{6}$/i;
export const normalizeColour = value => typeof value === 'string' && HEX.test(value.trim()) ? value.trim().toLowerCase() : null;
// Widths are whole px from 1 to 12 (R3-3A); anything else is rounded and clamped, a non-number is dropped.
export const normalizeWidth = value => isNumber(value) ? Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(value))) : null;
export const headOf = value => HEAD_KINDS.includes(value) ? value : null;

const cleanPoints = (points, tool) => {
  if (!Array.isArray(points)) return null;
  const clean = points.filter(finite2).map(point => [point[0], point[1]]);
  if (clean.length < 2) return null;
  return FREEHAND_TOOLS.includes(tool) ? clean : [clean[0], clean[clean.length - 1]];
};

// One stored stroke, checked field by field; null when it cannot be drawn (no id, an unknown tool, no colour, no width,
// no plane, fewer than two points).
export function normalizeStroke(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id) return null;
  const tool = STROKE_TOOLS.includes(value.tool) ? value.tool : null;
  const colour = normalizeColour(value.colour);
  const width = normalizeWidth(value.width);
  const plane = normalizePlane(value.plane);
  const points = tool ? cleanPoints(value.points, tool) : null;
  if (!tool || !colour || !width || !plane || !points) return null;
  return {id: value.id, tool, colour, width, head: headOf(value.head) || (tool === 'arrow' ? DEFAULT_HEAD : 'none'), both: value.both === true,
    plane, points, createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString(), by: normalizeRaiser(value.by),
    parentId: typeof value.parentId === 'string' && value.parentId ? value.parentId : null};
}

export const emptyDrawings = () => ({v: DRAWINGS_VERSION, strokes: []});

// A pin's stored drawings, checked: bad strokes and repeated ids are dropped; anything that is not version 1 reads as none.
export function normalizeDrawings(value) {
  if (!value || typeof value !== 'object' || value.v !== DRAWINGS_VERSION || !Array.isArray(value.strokes)) return emptyDrawings();
  const seen = new Set();
  const strokes = [];
  for (const raw of value.strokes) {
    const stroke = normalizeStroke(raw);
    if (!stroke || seen.has(stroke.id)) continue;
    seen.add(stroke.id);
    strokes.push(stroke);
  }
  return {v: DRAWINGS_VERSION, strokes};
}

export const pinStrokes = pin => Array.isArray(pin?.drawings?.strokes) ? pin.drawings.strokes : [];
export const hasDrawing = pin => pinStrokes(pin).length > 0;
export const strokeIds = strokes => (strokes || []).map(stroke => stroke.id);

// A new stroke from the session's settings; null when it would not be a valid stroke.
export function createStroke({id, tool, colour, width, head = 'none', both = false, plane, points, createdAt = new Date().toISOString(), by = null, parentId = null} = {}) {
  return normalizeStroke({id, tool, colour, width, head, both, plane, points, createdAt, by, parentId});
}

// The JSON size of a pin's drawings, in UTF-8 bytes.
export function drawingsBytes(drawings) {
  const text = JSON.stringify(drawings ?? emptyDrawings());
  return typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length;
}
export const fitsBound = (drawings, limit = DRAWINGS_MAX_BYTES) => drawingsBytes(drawings) <= limit;

// The pin's drawings with `strokes` in place of its own, or the refusal when they would pass the bound: the stroke is
// refused, nothing that was there is lost, and the notice says why. Removing strokes is never refused.
export function withStrokes(drawings, strokes, {limit = DRAWINGS_MAX_BYTES} = {}) {
  const before = normalizeDrawings(drawings);
  const next = {v: DRAWINGS_VERSION, strokes: strokes.map(stroke => ({...stroke}))};
  const grows = drawingsBytes(next) > drawingsBytes(before);
  if (grows && !fitsBound(next, limit)) return {ok: false, drawings: before, notice: DRAWING_FULL};
  return {ok: true, drawings: next, notice: null};
}

// Select edits a stroke's colour, width and arrow style (one undo step each). The edited stroke takes a new id, so the
// lab's Undo can put the old one back from the archive by id after Done; null when nothing changes.
export function editStroke(stroke, {colour, width, head, both} = {}, newId) {
  if (!stroke || typeof newId !== 'function') return null;
  const next = {...stroke};
  if (colour !== undefined && normalizeColour(colour)) next.colour = normalizeColour(colour);
  if (width !== undefined && normalizeWidth(width)) next.width = normalizeWidth(width);
  if (stroke.tool === 'arrow' && head !== undefined && headOf(head)) next.head = head;
  if (stroke.tool === 'arrow' && both !== undefined) next.both = both === true;
  if (next.colour === stroke.colour && next.width === stroke.width && next.head === stroke.head && next.both === stroke.both) return null;
  return normalizeStroke({...next, id: newId()});
}

// ---------------------------------------------------------------------------------------------------------------------
// Drawing: Shift, sampling, simplification
// ---------------------------------------------------------------------------------------------------------------------
export const LINE_TOOLS = Object.freeze(['line', 'arrow', 'dash']);
export const BOX_TOOLS = Object.freeze(['box', 'circle', 'cloud']);

// Shift constrains lines, arrows and dashed lines to 45° steps (keeping the length) and squares boxes, circles and
// clouds (the larger side wins, each keeping its sign), in the plane.
export function constrainEnd(tool, start, end) {
  if (!finite2(start) || !finite2(end)) return end;
  const dx = end[0] - start[0], dy = end[1] - start[1];
  if (LINE_TOOLS.includes(tool)) {
    const length = Math.hypot(dx, dy);
    if (!length) return [...end];
    const step = Math.PI / 4, angle = Math.round(Math.atan2(dy, dx) / step) * step;
    const snap = value => Math.abs(value) < 1e-12 ? 0 : value;
    return [start[0] + snap(Math.cos(angle) * length), start[1] + snap(Math.sin(angle) * length)];
  }
  if (BOX_TOOLS.includes(tool)) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return [start[0] + (dx < 0 ? -side : side), start[1] + (dy < 0 ? -side : side)];
  }
  return [...end];
}

// A pen or highlighter adds a point every 2 px of screen movement.
export const takesPoint = (lastScreen, nowScreen) => finite2(lastScreen) && finite2(nowScreen) && dist2(lastScreen, nowScreen) >= PEN_STEP_PX;

// A stroke whose points all lie within 3 px of its first is dropped on release.
export function strokeTooSmall(points, project) {
  const screen = (points || []).map(point => project(point)).filter(finite2);
  if (screen.length < 2) return true;
  return Math.max(...screen.map(point => dist2(point, screen[0]))) < MIN_STROKE_PX;
}

function perpendicular(point, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  if (!length) return dist2(point, a);
  return Math.abs(dx * (a[1] - point[1]) - dy * (a[0] - point[0])) / length;
}

// Ramer Douglas Peucker on commit, measured on screen (0.5 px): the kept points, in plane mm. Two-point strokes and a
// point that does not project are kept as they are.
export function simplifyPoints(points, project, tolerance = SIMPLIFY_PX) {
  if (!Array.isArray(points) || points.length <= 2) return (points || []).map(point => [...point]);
  const screen = points.map(point => project(point));
  if (!screen.every(finite2)) return points.map(point => [...point]);
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let far = -1, index = -1;
    for (let k = first + 1; k < last; k++) {
      const d = perpendicular(screen[k], screen[first], screen[last]);
      if (d > far) { far = d; index = k; }
    }
    if (index > 0 && far > tolerance) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, k) => keep[k]).map(point => [...point]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hit tests: Select and the erasers (CSS px)
// ---------------------------------------------------------------------------------------------------------------------
export const ELLIPSE_HIT_SEGMENTS = 48;

// The half width a stroke draws at: the highlighter is 4x wide (R3-3A).
export const strokeHalfWidth = stroke => (stroke?.tool === 'high' ? 4 : 1) * (stroke?.width || 1) / 2;
// The eraser's radius follows the current width (7A): max(7, 2w) px.
export const eraserRadius = width => Math.max(ERASER_MIN_PX, 2 * (normalizeWidth(width) || 1));

const rectCorners = ([a, b]) => [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]], [a[0], a[1]]];
function ellipseLoop([a, b], segments = ELLIPSE_HIT_SEGMENTS) {
  const cu = (a[0] + b[0]) / 2, cv = (a[1] + b[1]) / 2, ru = Math.abs(b[0] - a[0]) / 2, rv = Math.abs(b[1] - a[1]) / 2;
  return Array.from({length: segments + 1}, (_, k) => {
    const angle = k / segments * 2 * Math.PI;
    return [cu + ru * Math.cos(angle), cv + rv * Math.sin(angle)];
  });
}

// The line a stroke draws, in plane mm, for hit testing: the polyline, the two ends, the box (and the cloud's box), or
// the ellipse in the box. Heads and scallops are left out: a touch on the line is enough.
export function strokeOutline(stroke) {
  const points = stroke?.points || [];
  if (points.length < 2) return points.map(point => [...point]);
  if (FREEHAND_TOOLS.includes(stroke.tool)) return points.map(point => [...point]);
  const ends = [points[0], points[points.length - 1]];
  if (stroke.tool === 'box' || stroke.tool === 'cloud') return rectCorners(ends);
  if (stroke.tool === 'circle') return ellipseLoop(ends);
  return ends.map(point => [...point]);
}

// The distance from a point to a segment, and between two segments (all 2D).
export function segmentDistance(point, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length)) : 0;
  return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy);
}
function segmentsCross(a, b, c, d) {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = side(c, d, a), d2 = side(c, d, b), d3 = side(a, b, c), d4 = side(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
export function segmentsDistance(a, b, c, d) {
  if (segmentsCross(a, b, c, d)) return 0;
  return Math.min(segmentDistance(a, c, d), segmentDistance(b, c, d), segmentDistance(c, a, b), segmentDistance(d, a, b));
}

const projected = (points, project) => {
  const screen = points.map(point => project(point));
  return screen.every(finite2) ? screen : null;
};

// The screen distance from `from`..`to` (a point, or the eraser's path since the last move) to the stroke's line; Infinity
// when the stroke does not project.
export function strokeDistance(stroke, project, from, to = from) {
  const screen = projected(strokeOutline(stroke), project);
  if (!screen || !screen.length) return Infinity;
  if (screen.length === 1) return segmentDistance(screen[0], from, to);
  let best = Infinity;
  for (let k = 1; k < screen.length; k++) best = Math.min(best, segmentsDistance(from, to, screen[k - 1], screen[k]));
  return best;
}

// Whether a path from `from` to `to` passes within `pad` px of a stroke's projected outline (`screen`, client px). The
// eraser's one test, for a single move and for a drag's cached projections (AN1-GT1 review2, Minor 5).
export function touchedScreen(screen, from, to, pad) {
  if (!screen?.length) return false;
  if (screen.length === 1) return segmentDistance(screen[0], from, to) < pad;
  for (let k = 1; k < screen.length; k++) if (segmentsDistance(from, to, screen[k - 1], screen[k]) < pad) return true;
  return false;
}

// Whether the eraser (radius px) touches a stroke on its way from `from` to `to`.
export const strokeTouched = (stroke, project, {from, to = from, radius}) => touchedScreen(projected(strokeOutline(stroke), project), from, to, radius + strokeHalfWidth(stroke));

// The order strokes draw in: highlighters under everything else, each group in its stored order.
export const drawOrder = strokes => [...(strokes || []).filter(stroke => stroke.tool === 'high'), ...(strokes || []).filter(stroke => stroke.tool !== 'high')];

// Select: the topmost stroke within its half width plus 4 px of the point, or null.
export function strokeAt(strokes, point, project, {slop = SELECT_SLOP_PX} = {}) {
  const order = drawOrder(strokes);
  for (let k = order.length - 1; k >= 0; k--) {
    if (strokeDistance(order[k], project, point) <= strokeHalfWidth(order[k]) + slop) return order[k];
  }
  return null;
}

// Where a segment p→q (screen) is inside the circle: the [t0, t1] of it, or null.
function insideSpan(p, q, centre, radius) {
  const dx = q[0] - p[0], dy = q[1] - p[1], fx = p[0] - centre[0], fy = p[1] - centre[1];
  const a = dx * dx + dy * dy, b = 2 * (fx * dx + fy * dy), c = fx * fx + fy * fy - radius * radius;
  if (!a) return c < 0 ? [0, 1] : null;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return null;
  const root = Math.sqrt(disc);
  const t0 = Math.max(0, (-b - root) / (2 * a)), t1 = Math.min(1, (-b + root) / (2 * a));
  return t0 < t1 ? [t0, t1] : null;
}

// Partial eraser (5A, 7A): cut a pen or highlighter stroke where the eraser's circle (its radius plus the stroke's half
// width) covers it. Returns null when the circle misses the stroke, else the pieces left, each a new stroke with a new id
// and `parentId` (possibly none: the stroke is gone). A piece shorter than 1 px on screen is dropped. `parentOf` names the
// parent a piece records (a piece of a piece cut in the same drag keeps the first parent, so the drag's pieces all point at
// a stroke that was saved).
export function splitStroke(stroke, {centre, radius, project, unproject = null, newId, parentOf = s => s.id, screen: given = null} = {}) {
  if (!stroke || !FREEHAND_TOOLS.includes(stroke.tool) || !finite2(centre) || typeof newId !== 'function') return null;
  const screen = given || projected(stroke.points, project);
  if (!screen) return null;
  const reach = radius + strokeHalfWidth(stroke);
  const at = (k, t) => {
    const a = stroke.points[k], b = stroke.points[k + 1];
    if (t <= 0) return [...a];
    if (t >= 1) return [...b];
    const onScreen = [screen[k][0] + (screen[k + 1][0] - screen[k][0]) * t, screen[k][1] + (screen[k + 1][1] - screen[k][1]) * t];
    const exact = unproject ? unproject(onScreen) : null;
    return finite2(exact) ? [exact[0], exact[1]] : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const pieces = [];
  let run = dist2(screen[0], centre) < reach ? null : [[...stroke.points[0]]];
  let cut = !run;
  for (let k = 0; k + 1 < screen.length; k++) {
    const span = insideSpan(screen[k], screen[k + 1], centre, reach);
    if (!span) {
      if (!run) run = [at(k, 0)];
      run.push([...stroke.points[k + 1]]);
      continue;
    }
    cut = true;
    const [t0, t1] = span;
    if (t0 > 0) (run || (run = [at(k, 0)])).push(at(k, t0));
    if (run) pieces.push(run);
    run = t1 < 1 ? [at(k, t1), [...stroke.points[k + 1]]] : null;
  }
  if (run) pieces.push(run);
  if (!cut) return null;
  const parentId = parentOf(stroke);
  return pieces
    .filter(points => points.length >= 2)
    .filter(points => {
      const onScreen = projected(points, project);
      let length = 0;
      if (onScreen) for (let k = 1; k < onScreen.length; k++) length += dist2(onScreen[k - 1], onScreen[k]);
      return length >= 1;
    })
    .map(points => normalizeStroke({...stroke, id: newId(), points, parentId}))
    .filter(Boolean);
}

// One eraser move (the path from `from` to `to`, px) over a pin's strokes. Whole (6B) removes every stroke it touches at
// once; Partial cuts pen and highlighter strokes and removes a touched shape whole. `born` (a Set the caller keeps for one
// drag) holds the pieces this drag made, so a piece cut again is replaced, not kept, and its pieces keep the first parent.
// Returns {strokes, changed}.
// `screens` (a WeakMap the caller keeps for one drag, while the view stands still) holds each stroke's projected points and
// outline and their box, so a drag projects each stroke once and skips the strokes whose box the eraser is nowhere near.
export function eraseMove(strokes, {from, to = from, radius, kind = 'whole', project, unproject = null, newId, born = new Set(), screens = null} = {}) {
  if (!finite2(from) || !finite2(to)) return {strokes, changed: false};
  const cached = stroke => {
    let entry = screens?.get(stroke);
    if (entry) return entry;
    const outline = projected(strokeOutline(stroke), project);
    const points = FREEHAND_TOOLS.includes(stroke.tool) ? projected(stroke.points, project) : null;
    const all = outline || [];
    const box = all.length ? [Math.min(...all.map(p => p[0])), Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[0])), Math.max(...all.map(p => p[1]))] : null;
    entry = {outline, points, box};
    screens?.set(stroke, entry);
    return entry;
  };
  const near = (stroke, pad) => {
    const {box} = cached(stroke);
    if (!box) return false;
    return Math.max(from[0], to[0]) >= box[0] - pad && Math.min(from[0], to[0]) <= box[2] + pad && Math.max(from[1], to[1]) >= box[1] - pad && Math.min(from[1], to[1]) <= box[3] + pad;
  };
  const touched = stroke => {
    const pad = radius + strokeHalfWidth(stroke);
    return near(stroke, pad) && touchedScreen(cached(stroke).outline, from, to, pad);
  };
  if (kind !== 'partial') {
    const next = strokes.filter(stroke => !touched(stroke));
    return {strokes: next.length === strokes.length ? strokes : next, changed: next.length !== strokes.length};
  }
  // Partial: step along the path at half the radius so a quick drag cuts every stroke it crosses.
  const steps = Math.max(1, Math.ceil(dist2(from, to) / Math.max(1, radius / 2)));
  const centres = Array.from({length: steps + 1}, (_, k) => [from[0] + (to[0] - from[0]) * k / steps, from[1] + (to[1] - from[1]) * k / steps]);
  let current = strokes, changed = false;
  const parentOf = stroke => born.has(stroke.id) && stroke.parentId ? stroke.parentId : stroke.id;
  for (const centre of centres) {
    const next = [];
    for (const stroke of current) {
      if (!FREEHAND_TOOLS.includes(stroke.tool)) {
        if (touched(stroke)) { changed = true; continue; }
        next.push(stroke);
        continue;
      }
      if (!near(stroke, radius + strokeHalfWidth(stroke))) { next.push(stroke); continue; }
      const pieces = splitStroke(stroke, {centre, radius, project, unproject, newId, parentOf, screen: cached(stroke).points});
      if (!pieces) { next.push(stroke); continue; }
      changed = true;
      born.delete(stroke.id);
      for (const piece of pieces) { born.add(piece.id); next.push(piece); }
    }
    current = next;
  }
  return {strokes: changed ? current : strokes, changed};
}

// ---------------------------------------------------------------------------------------------------------------------
// The session (items 5 and 6)
// ---------------------------------------------------------------------------------------------------------------------

// One session on one pin: from Annotate pressed (or a pin picked) to Done, Cancel or any other leave. Every commit (a
// stroke, an erase drag, a Select edit, Discard, Clear all) is one step on the session's own stack; the bar's Undo and
// Redo and ⌘Z step through it. The stack holds the pin's whole stroke list before and after each commit.
//
// Cancel (R4-3A) and "Discard n strokes" remove only the strokes drawn in this session: a stroke drawn now, a piece a
// partial erase cut from one of those, and a Select edit of one of those. An erase of an older stroke stays erased, and its
// pieces are not the session's.
export function createDrawingSession({pinId, strokes = [], plane = null} = {}) {
  const initial = strokes.map(stroke => ({...stroke}));
  const drawn = new Set();
  let current = initial;
  let undoStack = [];
  let redoStack = [];
  let selectedId = null;
  const ids = list => new Set(list.map(stroke => stroke.id));
  return {
    pinId,
    plane,
    get strokes() { return current; },
    get initialIds() { return strokeIds(initial); },
    get canUndo() { return undoStack.length > 0; },
    get canRedo() { return redoStack.length > 0; },
    get undoCount() { return undoStack.length; },
    get redoCount() { return redoStack.length; },
    get selectedId() { return selectedId && current.some(stroke => stroke.id === selectedId) ? selectedId : null; },
    select(id) { selectedId = id && current.some(stroke => stroke.id === id) ? id : null; return selectedId; },
    // A commit: `next` is the pin's stroke list after it. `drawnIds`: strokes drawn now; `editedFrom`: {newId: oldId} for
    // a Select edit. A piece with a parent drawn in this session is the session's too. False when nothing changed.
    commit(next, {drawnIds = [], editedFrom = {}} = {}) {
      const before = ids(current);
      const after = next.map(stroke => ({...stroke}));
      const same = after.length === current.length && after.every((stroke, k) => JSON.stringify(stroke) === JSON.stringify(current[k]));
      if (same) return false;
      for (const id of drawnIds) drawn.add(id);
      for (const stroke of after) {
        if (before.has(stroke.id)) continue;
        const source = editedFrom[stroke.id] ?? stroke.parentId;
        if (source && drawn.has(source)) drawn.add(stroke.id);
      }
      undoStack = [...undoStack, {before: current, after}];
      redoStack = [];
      current = after;
      // A selected stroke that a Select edit replaced stays selected under its new id.
      if (selectedId && !after.some(stroke => stroke.id === selectedId)) selectedId = Object.keys(editedFrom).find(id => editedFrom[id] === selectedId) || null;
      return true;
    },
    // The list to write back, or null.
    undo() {
      if (!undoStack.length) return null;
      const step = undoStack.at(-1);
      undoStack = undoStack.slice(0, -1);
      redoStack = [...redoStack, step];
      current = step.before;
      return current;
    },
    redo() {
      if (!redoStack.length) return null;
      const step = redoStack.at(-1);
      redoStack = redoStack.slice(0, -1);
      undoStack = [...undoStack, step];
      current = step.after;
      return current;
    },
    // The strokes of this session still on the pin (Cancel's and Discard's list, and "Discard n strokes").
    sessionIds() { return current.filter(stroke => drawn.has(stroke.id)).map(stroke => stroke.id); },
    get sessionCount() { return current.filter(stroke => drawn.has(stroke.id)).length; },
    // The pin's list without this session's strokes (Discard as a commit, Cancel as the last write).
    withoutSession() { return current.filter(stroke => !drawn.has(stroke.id)); },
    // True when the pin's list differs from the one the session started with (a Done with no change records nothing).
    get changed() { return JSON.stringify(current) !== JSON.stringify(initial); },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The lab's inspection Undo (item 6): one step at Done
// ---------------------------------------------------------------------------------------------------------------------
// `inspectionSnapshot().drawings` is a map of pin id to that pin's stroke id list, for the pins drawn on since the model
// opened. An archive keeps every stroke body by id for the model's life, so a restore can put back an erased stroke.

// The map with a pin joined at the session's start (through `inspection.replace`, no step): unchanged when it is in.
export function joinDrawingsMap(map = {}, pinId, strokes = []) {
  if (!pinId || Object.hasOwn(map || {}, pinId)) return map || {};
  return {...(map || {}), [pinId]: strokeIds(strokes)};
}
// The map at Done: the pin's ids now.
export const drawingsMapAt = (map = {}, pinId, strokes = []) => ({...(map || {}), [pinId]: strokeIds(strokes)});

export function createStrokeArchive() {
  const bodies = new Map();
  return {
    add(strokes) { for (const stroke of [].concat(strokes || [])) if (stroke?.id) bodies.set(stroke.id, {...stroke}); },
    get(id) { const body = bodies.get(id); return body ? {...body} : null; },
    has(id) { return bodies.has(id); },
    get size() { return bodies.size; },
    clear() { bodies.clear(); },
  };
}

// The writes a restore makes: for each pin in the map that still exists (`strokesOf(pinId)` returns its list, or null for
// a pin that is gone), its list rebuilt from the map's ids, current bodies first, then the archive's. A pin already at its
// list is left alone; an id found nowhere is skipped. Returns [{pinId, strokes}].
export function restoreDrawings(map = {}, strokesOf, archive) {
  const writes = [];
  for (const [pinId, ids] of Object.entries(map || {})) {
    const current = strokesOf(pinId);
    if (!Array.isArray(current) || !Array.isArray(ids)) continue;
    const byId = new Map(current.map(stroke => [stroke.id, stroke]));
    const strokes = ids.map(id => byId.get(id) || archive?.get(id)).filter(Boolean);
    const same = strokes.length === current.length && strokes.every((stroke, k) => stroke.id === current[k].id);
    if (!same) writes.push({pinId, strokes});
  }
  return writes;
}

// ---------------------------------------------------------------------------------------------------------------------
// Which drawings show (item 8), the drawing turn (item 5), sections (MX2)
// ---------------------------------------------------------------------------------------------------------------------

// One pin's drawing: {shown, opacity}. `visibility` is the pin's pinVisibility() result; the drawing never has a flag of its
// own. The session's pin always shows its strokes while annotating (even under None) unless the pin itself is hidden.
// With pin: the open pin only. All: every shown pin, a faded pin's at PIN_FADE; the open pin's never fades (its strokes
// draw over the parts at full strength, AD1). None: nothing.
export function drawingVisibility({choice = DEFAULT_DRAWINGS_CHOICE, pinId, openPinId = null, sessionPinId = null, visibility = null} = {}) {
  const hidden = {shown: false, opacity: 0};
  if (!pinId || !visibility?.shown) return hidden;
  if (pinId === sessionPinId) return {shown: true, opacity: 1};
  const open = pinId === openPinId;
  const which = drawingsChoiceOf(choice);
  if (which === 'none') return hidden;
  if (which === 'with-pin') return open ? {shown: true, opacity: 1} : hidden;
  return {shown: true, opacity: !open && visibility.faded ? PIN_FADE : 1};
}

// A stroke's opacity: the drawing's, and the edge-on gate for its own plane; one fade level, never multiplied.
export const strokeOpacity = (drawingOpacity, angleDeg) => Math.min(drawingOpacity, edgeOnOpacity(angleDeg));

// The latest stroke on a pin (by createdAt, then stored order).
export function latestStroke(strokes = []) {
  let latest = null;
  for (const stroke of strokes || []) if (!latest || String(stroke.createdAt) >= String(latest.createdAt)) latest = stroke;
  return latest;
}

// What a drawing turn asks planTurnToPin for, in the pin's part frame: the pin's position, and the open session's plane
// normal (else the latest stroke's) with a 10° limit; a pin with no strokes keeps its own direction and PN1's 35°.
export function drawingTurnRequest({pin, sessionPlane = null} = {}) {
  const point = xyz(pin?.position);
  if (!point) return null;
  const plane = normalizePlane(sessionPlane) || latestStroke(pinStrokes(pin))?.plane || null;
  if (plane) return {point, direction: xyz(plane.normal), limitDeg: DRAWING_TURN_LIMIT_DEG, via: sessionPlane ? 'session' : 'stroke'};
  const own = unit(xyz(pin.normal));
  return {point, direction: own, limitDeg: TURN_LIMIT_DEG, via: 'pin'};
}

// Strokes take the model's clipping planes, except a Cut surface pin's (MX2, `anchor.target === 'cap'`): its plane lies on
// the cut, so clipping would halve every stroke; the pin already hides when its cut is not the active one.
export const drawingsClip = pin => pin?.anchor?.target !== 'cap';
