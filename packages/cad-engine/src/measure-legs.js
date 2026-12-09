// X, Y, Z legs (card F3 change 5; ruling 2A, Q9, F3 alignment 2). Pure: no Three.js and no DOM.
//
// The legs are one connected chain from the minimum-distance witness p to q, p → p + d1·e1 → p + d1·e1 + d2·e2 → q, on
// world axes or, with Coordinates on Local and a committed frame, on the frame's axes. Each leg's value is the projection
// of q − p on its axis and must equal the service's signed delta within 1e-6 mm, or nothing is drawn. Of the six axis
// orders the one whose path covers the least of the model on screen is used; after the view settles another order
// replaces it only when it covers at least 25% fewer samples.

export const LEG_NAMES = Object.freeze(['X', 'Y', 'Z']);
// X, Y, Z first: on a tie it wins.
export const LEG_ORDERS = Object.freeze([[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map(order => Object.freeze(order)));
export const LEG_TOLERANCE_MM = 1e-6;
export const LEG_MIN_PX = 0.5;
export const LEG_SAMPLE_PX = 8;
export const LEG_MAX_SAMPLES = 40;
export const LEG_SETTLE_GAIN = 0.25;
export const WORLD_AXES = Object.freeze([Object.freeze([1, 0, 0]), Object.freeze([0, 1, 0]), Object.freeze([0, 0, 1])]);

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

// World axes, or the committed frame's axes while Coordinates is Local.
export function legAxes({coordinateMode = 'world', frame = null} = {}) {
  const local = coordinateMode === 'local' && frame && [frame.xAxis, frame.yAxis, frame.zAxis].every(finite3);
  return local ? {frame: 'local', axes: [[...frame.xAxis], [...frame.yAxis], [...frame.zAxis]]} : {frame: 'world', axes: WORLD_AXES.map(axis => [...axis])};
}

// The minimum-distance witness pair [p, q] of a pair result, or null.
export function legWitness(results = []) {
  const points = results.find(result => result?.id === 'minimum_distance')?.points;
  return Array.isArray(points) && finite3(points[0]) && finite3(points[1]) ? [[...points[0]], [...points[1]]] : null;
}

// The service's signed deltas for the axes in use: world delta_x, delta_y, delta_z, or the local minimum-distance row.
export function serviceDeltas({results = [], localResults = [], frame = 'world'} = {}) {
  if (frame === 'local') {
    const delta = localResults.find(row => row?.id === 'minimum_distance')?.deltaMm;
    return finite3(delta) ? [...delta] : null;
  }
  const values = ['delta_x', 'delta_y', 'delta_z'].map(id => results.find(result => result?.id === id)?.value);
  return values.every(value => typeof value === 'number' && Number.isFinite(value)) ? values : null;
}

export const legValues = (p, q, axes) => axes.map(axis => dot(sub(q, p), axis));
// Card H1 (coordinator ruling, H1 visual check): with one non-zero axis the legs would only redraw the distance line and
// their chip repeat its value, so they hide. Non-zero: more than the legs' own 1e-6 mm tolerance.
export const legsWorthDrawing = values => values.filter(value => Math.abs(value) > LEG_TOLERANCE_MM).length >= 2;

// Everything the legs need, or why they cannot be drawn. Null when there is no witness pair (a single reference, no
// minimum distance): nothing to draw and nothing to report.
export function legsFor({results = [], localResults = [], coordinateMode = 'world', frame = null} = {}) {
  const witness = legWitness(results);
  if (!witness) return null;
  const [p, q] = witness;
  const {frame: frameName, axes} = legAxes({coordinateMode, frame});
  const values = legValues(p, q, axes);
  const expected = serviceDeltas({results, localResults, frame: frameName});
  if (!expected) return {ok: false, reason: 'missing', frame: frameName, p, q, axes, values, expected: null};
  const mismatch = values.map((value, index) => Math.abs(value - expected[index]));
  if (mismatch.some(difference => !(difference <= LEG_TOLERANCE_MM))) return {ok: false, reason: 'mismatch', frame: frameName, p, q, axes, values, expected, mismatch};
  return {ok: true, frame: frameName, p, q, axes, values, expected};
}

// The chain's four points for one axis order. The last point is p plus every leg, which is q for orthonormal axes.
export function legChain(p, values, axes, order = LEG_ORDERS[0]) {
  const chain = [[...p]];
  let current = [...p];
  for (const axis of order) {
    current = current.map((value, index) => value + values[axis] * axes[axis][index]);
    chain.push(current);
  }
  return chain;
}

// Screen points along a projected chain, about every `step` px and at most `max`, at the middles of equal parts of the
// whole path. `points` are {x, y}; a null point (off screen) gives no samples.
export function samplePath(points = [], {step = LEG_SAMPLE_PX, max = LEG_MAX_SAMPLES} = {}) {
  if (!points.length || points.some(point => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y))) return [];
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (!(total > 0)) return [];
  const count = Math.max(1, Math.min(max, Math.round(total / step)));
  const samples = [];
  let segment = 0, start = 0;
  for (let k = 0; k < count; k++) {
    const at = (k + 0.5) * total / count;
    while (segment < lengths.length - 1 && at > start + lengths[segment]) { start += lengths[segment]; segment++; }
    const t = lengths[segment] > 0 ? (at - start) / lengths[segment] : 0;
    const a = points[segment], b = points[segment + 1];
    samples.push({x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y)});
  }
  return samples;
}

// The order to draw. `counts[i]`: how many of order i's samples cover the model (null when the id buffer cannot be
// read: X, Y, Z). `reason` 'initial' (a result appears, the legs turn on, the frame or Coordinates change) takes the
// least covered order, X, Y, Z first on a tie; 'settle' (the camera stopped) keeps `current` unless the best covers at
// least 25% fewer samples. `moving` (a drag or orbit in progress) never changes the order.
export function chooseLegOrder({counts = null, current = null, reason = 'initial', moving = false} = {}) {
  const keep = Number.isInteger(current) && current >= 0 && current < LEG_ORDERS.length ? current : null;
  if (moving) return {index: keep ?? 0, changed: false, fallback: false};
  if (!Array.isArray(counts) || counts.length !== LEG_ORDERS.length || !counts.every(count => Number.isInteger(count) && count >= 0)) {
    // Unreadable on a settle: keep the order (no jump back to X, Y, Z, so the 25% rule holds). X, Y, Z only when none
    // is chosen yet.
    if (reason === 'settle' && keep !== null) return {index: keep, changed: false, fallback: true};
    return {index: 0, changed: keep !== 0, fallback: true};
  }
  let best = 0;
  for (let index = 1; index < counts.length; index++) if (counts[index] < counts[best]) best = index;
  if (reason === 'settle' && keep !== null) {
    const gain = counts[keep] - counts[best];
    const clearlyBetter = counts[best] < counts[keep] && gain >= LEG_SETTLE_GAIN * counts[keep];
    return clearlyBetter ? {index: best, changed: best !== keep, fallback: false} : {index: keep, changed: false, fallback: false};
  }
  return {index: best, changed: best !== keep, fallback: false};
}

// Card MF1 review, minor 1: samples along separate pieces ({from, to} each, null skipped), as samplePath samples one
// path: the pieces laid end to end by length, so a whole connected chain gives exactly samplePath's samples. The leg
// order is chosen from each leg trimmed at the near plane and clipped to the canvas (a leg behind the camera or off the
// canvas gives no samples).
export function samplePieces(pieces = [], {step = LEG_SAMPLE_PX, max = LEG_MAX_SAMPLES} = {}) {
  const kept = pieces.filter(piece => piece && [piece.from, piece.to].every(point => point && Number.isFinite(point.x) && Number.isFinite(point.y)));
  const lengths = kept.map(({from, to}) => Math.hypot(to.x - from.x, to.y - from.y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (!(total > 0)) return [];
  const count = Math.max(1, Math.min(max, Math.round(total / step)));
  const samples = [];
  let piece = 0, start = 0;
  for (let k = 0; k < count; k++) {
    const at = (k + 0.5) * total / count;
    while (piece < lengths.length - 1 && at > start + lengths[piece]) { start += lengths[piece]; piece++; }
    const t = lengths[piece] > 0 ? (at - start) / lengths[piece] : 0;
    const {from:a, to:b} = kept[piece];
    samples.push({x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y)});
  }
  return samples;
}

// The drawn legs of one chain on screen: a leg shorter than 0.5 px draws nothing and has no tag (its value stays in
// the results). `project(point)` returns {x, y} or null.
// Card MF1: with `projectSegment(a, b)` (the stage projector's: {from, to} trimmed at the near plane, or null) each leg
// is trimmed on its own, as the distance line is; a leg wholly behind the camera draws nothing (from and to null), and
// only when every leg is behind is the whole chain null.
export function legSegments(chain, order, project, projectSegment = null) {
  if (projectSegment) {
    const segments = order.map((axis, index) => {
      const part = projectSegment(chain[index], chain[index + 1]);
      if (!part) return {axis, name: LEG_NAMES[axis], from: null, to: null, length: 0, drawn: false, mid: null};
      const {from, to} = part;
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      return {axis, name: LEG_NAMES[axis], from, to, length, drawn: length >= LEG_MIN_PX, mid: {x: (from.x + to.x) / 2, y: (from.y + to.y) / 2}};
    });
    return segments.some(segment => segment.from) ? segments : null;
  }
  const screen = chain.map(point => project(point));
  if (screen.some(point => !point)) return null;
  return order.map((axis, index) => {
    const from = screen[index], to = screen[index + 1];
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return {axis, name: LEG_NAMES[axis], from, to, length, drawn: length >= LEG_MIN_PX, mid: {x: (from.x + to.x) / 2, y: (from.y + to.y) / 2}};
  });
}

// Does a segment {x1, y1, x2, y2} cross a rectangle {x, y, width, height} grown by `pad` (Liang-Barsky clip)?
export function segmentCrossesRect(segment, rect, pad = 0) {
  const x0 = rect.x - pad, y0 = rect.y - pad, x1 = rect.x + rect.width + pad, y1 = rect.y + rect.height + pad;
  const dx = segment.x2 - segment.x1, dy = segment.y2 - segment.y1;
  let low = 0, high = 1;
  for (const [p, q] of [[-dx, segment.x1 - x0], [dx, x1 - segment.x1], [-dy, segment.y1 - y0], [dy, y1 - segment.y1]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > high) return false; if (t > low) low = t; }
    else { if (t < low) return false; if (t < high) high = t; }
  }
  return low <= high;
}

const rectsOverlap = (a, b, pad = 0) => !(a.x + a.width + pad <= b.x || b.x + b.width + pad <= a.x || a.y + a.height + pad <= b.y || b.y + b.height + pad <= a.y);

// Where a leg's tag goes (card F3 correction 5): on its own leg at the middle, else slid along the leg, else stepped off
// it to either side, the first spot inside the bounds that no other line crosses (the minimum-distance span, the other
// legs, the active tag's leader) and that overlaps no blocked rectangle (the active tag, the A and B marks, other leg
// tags, panels). Its own leg may run under it: the tag paints above the lines. Null when no spot is clear.
export const LEG_TAG_ALONG = Object.freeze([0.5, 0.38, 0.62, 0.26, 0.74, 0.14, 0.86]);
export function placeLegTag({from, to, size, lines = [], blocked = [], bounds, pad = 3, margin = 4}) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const u = length > 0 ? {x: (to.x - from.x) / length, y: (to.y - from.y) / length} : {x: 1, y: 0};
  const n = {x: -u.y, y: u.x};
  // How far off the leg a tag must step to leave it: its half extent across the leg, plus a gap.
  const across = Math.abs(n.x) * size.width / 2 + Math.abs(n.y) * size.height / 2 + 4;
  // A leg shorter than its tag would vanish under it: step off first.
  const along = Math.abs(u.x) * size.width + Math.abs(u.y) * size.height;
  const offsets = length < along + 16 ? [across, -across, across + 14, -(across + 14), 0] : [0, across, -across, across + 14, -(across + 14)];
  const clear = rect => rect.x >= margin && rect.y >= margin && rect.x + rect.width <= bounds.width - margin && rect.y + rect.height <= bounds.height - margin
    && !blocked.some(other => rectsOverlap(rect, other, 2)) && !lines.some(line => segmentCrossesRect(line, rect, pad));
  for (const offset of offsets) {
    for (const t of LEG_TAG_ALONG) {
      const centre = {x: from.x + (to.x - from.x) * t + n.x * offset, y: from.y + (to.y - from.y) * t + n.y * offset};
      const rect = {x: centre.x - size.width / 2, y: centre.y - size.height / 2, width: size.width, height: size.height};
      if (clear(rect)) return rect;
    }
  }
  return null;
}
