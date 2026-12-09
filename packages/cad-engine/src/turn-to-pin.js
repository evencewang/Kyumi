import {clearOfRects, FLOAT_DISTANCE, HEAD_CLEARANCE} from './marks.js';
import {cross, easeInOut, rotate} from './camera-moves.js';

// The one camera turn to a pin (card PN1 item 4, plan review gap 13; DECISIONS "New requests before the cards" 1 and
// 12, Pin extras 2; "Final alignment round" 5B; "Plan review settled" 4). A head click, ] and [, the issue list and menu
// C's Open issue all use it. Pure: no Three.js and no DOM; comment-controller.js runs the plan it returns.
//
// - Turn the least that brings the pin's direction within TURN_LIMIT_DEG of the view, and keep the pin in view.
// - No turn when it already is within the limit and in view.
// - The zoom never changes (5B): the distance and the zoom stay; only the view direction and, when needed, the centre move.
// - The turn is about the pin's point, so the pin stays where it is on screen while the model turns round it; the view
//   centre then moves only as far as needed to keep the pin (with its head's reach) clear of the chrome covers.
// - The pin's saved view is used only when the pin has no usable direction: its direction is turned to in full.
//
// The camera model mirrors three-cad-viewer's orbit camera: it looks from `position` at `target` with a fixed `up` (the
// camera's, which a named view sets to the orientation's Up; `modelUp` when it has none), so a turn never rolls the view. Orthographic: `frustumHeight` world units fill the canvas height at zoom 1.
// Perspective: `fov` degrees vertically, divided by the zoom.

export const TURN_LIMIT_DEG = 35;
export const TURN_MS = 450;
// How far round a pin its head may reach on screen: the float distance and the head's halo.
export const PIN_REACH_PX = FLOAT_DISTANCE + HEAD_CLEARANCE;
// Kept clear of the canvas edge and the covers, as the menus keep 8 px.
export const TURN_MARGIN_PX = 8;

// Card L26 (port 2.15; E4, C11, 39 F6A, design D3 "Fit"): the canvas Fit all, Fit selected and Default view frame the
// model in: the canvas less what a cover walling one side of it takes. `canvas` {width, height}; `covers` in canvas px, as
// planTurnToPin takes them (main.js passes the side card's, PAGE_COVERS: under 1280 px its 360 px overlay or its 40 px
// rail over the canvas's right side; docked beside the canvas it covers none of it). A cover taller than half the canvas
// that reaches its right edge takes its width off the right, wherever it starts (2.15 review: a narrow canvas); one that
// reaches the left edge, off the left; one that spans the whole width (a phone's sheet) is not a side.
// Returns the free span {x, width}; the whole canvas when nothing walls a side or less than 30% would be left.
export function fitSpan({width = 0, height = 0} = {}, covers = []) {
  let left = 0, right = width;
  for (const rect of covers) {
    if (!rect || !(rect.width > 0) || Math.min(rect.y + rect.height, height) - Math.max(rect.y, 0) <= height / 2) continue;
    const reachesRight = rect.x + rect.width >= width - 1, reachesLeft = rect.x <= 1;
    if (reachesRight && !reachesLeft && rect.x < right) right = rect.x;
    else if (reachesLeft && !reachesRight && rect.x + rect.width > left) left = rect.x + rect.width;
  }
  return right - left < width * 0.3 ? {x: 0, width} : {x: left, width: right - left};
}

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(isNumber);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = v => { if (!finite3(v)) return null; const l = Math.hypot(...v); return l > 1e-12 ? scale(v, 1 / l) : null; };
const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
const DEG = Math.PI / 180;

// The easing, the cross product and the Rodrigues turn are camera-moves.js's (card UX1; UX1-UX2 review, Minor 6).

// The camera's screen axes looking from `position` at `target` with `up` fixed (three.js lookAt): right, screen up and
// back (towards the camera).
export function cameraBasis(position, target, up = [0, 0, 1]) {
  const back = unit(sub(position, target)) || [0, 0, 1];
  let right = unit(cross(up, back));
  if (!right) right = unit(cross([0, 1, 0], back)) || [1, 0, 0];
  return {right, up: cross(back, right), back};
}

// A world point on the canvas (CSS px, y down) for a camera pose, and how many px one mm spans at its depth. Null when
// the point is behind a perspective camera.
export function projectWith(camera, point, viewport) {
  const {right, up, back} = cameraBasis(camera.position, camera.target, camera.up);
  const relative = sub(point, camera.position);
  const x = dot(relative, right), y = dot(relative, up), depth = -dot(relative, back);
  const zoom = isNumber(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1;
  let perMm;
  if (camera.orthographic) perMm = viewport.height * zoom / (camera.frustumHeight || 1);
  else {
    if (!(depth > 1e-9)) return null;
    perMm = viewport.height / 2 * zoom / Math.tan((camera.fov || 50) * DEG / 2) / depth;
  }
  return {x: viewport.width / 2 + x * perMm, y: viewport.height / 2 - y * perMm, perMm, depth};
}

// Is a pin at screen point `at` in view: its reach inside the canvas, less the margin, and clear of every cover?
// Covers are {x, y, width, height} in canvas px.
export function pinClear(at, {viewport, covers = [], reach = PIN_REACH_PX, margin = TURN_MARGIN_PX} = {}) {
  if (!at || !isNumber(at.x) || !isNumber(at.y)) return false;
  const box = {x: at.x - reach, y: at.y - reach, width: reach * 2, height: reach * 2};
  const inside = box.x >= margin && box.y >= margin && box.x + box.width <= viewport.width - margin && box.y + box.height <= viewport.height - margin;
  const covered = covers.some(rect => rect && !(box.x + box.width <= rect.x || rect.x + rect.width <= box.x || box.y + box.height <= rect.y || rect.y + rect.height <= box.y));
  return inside && !covered;
}

// The nearest screen point the pin can move to so it is clear: into the canvas first, then out from under the covers.
export function clearSpot(at, {viewport, covers = [], reach = PIN_REACH_PX, margin = TURN_MARGIN_PX} = {}) {
  const fit = (value, size) => size - 2 * (reach + margin) < 0 ? size / 2 : Math.min(size - reach - margin, Math.max(reach + margin, value));
  const inside = {x: fit(at.x, viewport.width), y: fit(at.y, viewport.height)};
  const box = {x: inside.x - reach, y: inside.y - reach, width: reach * 2, height: reach * 2};
  const cleared = clearOfRects(box, covers.filter(Boolean), viewport, margin);
  return {x: cleared.x + reach, y: cleared.y + reach};
}

// The direction a saved view looked from (target to camera), or null.
export function savedViewDirection(cameraState) {
  const read = value => value && [value.x, value.y, value.z].every(isNumber) ? [value.x, value.y, value.z] : null;
  const position = read(cameraState?.position), target = read(cameraState?.target);
  return position && target ? unit(sub(position, target)) : null;
}

// The shortest turn can pass over the pole (straight up or down). The orbit camera keeps Z up, so there the view would
// flip half round mid-turn (code review 1). A path that comes within POLE_DEG of the pole is run as a turntable instead:
// a yaw about world up, then a tilt, ending at the same direction.
export const POLE_DEG = 20;
const POLE_SAMPLES = 24;

// Turn a vector part way (k from 0 to 1) through a turn: the great circle about `axis`, or the turntable's yaw about up
// then tilt towards or away from up.
function turnVector(turn, vector, k) {
  if (!turn || !k) return vector;
  if (turn.kind === 'turntable') {
    const yawed = rotate(vector, turn.up, turn.yaw * k);
    const heading = rotate(turn.sight, turn.up, turn.yaw * k);
    const tiltAxis = unit(cross(heading, turn.up));
    return tiltAxis ? rotate(yawed, tiltAxis, turn.tilt * k) : yawed;
  }
  return rotate(vector, turn.axis, turn.angle * k);
}

// The turn from `sight` to `goal` round `axis` by `angle`, as a great circle or, near the pole, a turntable.
function chooseTurn({sight, view, up, axis, angle}) {
  const great = {kind: 'great', axis, angle};
  const poleCos = Math.cos(POLE_DEG * DEG);
  const nearPole = [sight, view].some(vector => Array.from({length: POLE_SAMPLES + 1}, (_, index) => index / POLE_SAMPLES)
    .some(k => Math.abs(dot(rotate(vector, axis, angle * k), up)) > poleCos));
  if (!nearPole) return great;
  const end = rotate(sight, axis, angle);
  const flat = vector => sub(vector, scale(up, dot(vector, up)));
  const from = unit(flat(sight)), to = unit(flat(end));
  // Starting or ending at the pole itself: there is no heading to turn, so the great circle stays.
  if (!from || !to) return great;
  const yaw = Math.atan2(dot(cross(from, to), up), dot(from, to));
  const elevation = vector => Math.asin(Math.max(-1, Math.min(1, dot(vector, up))));
  return {kind: 'turntable', up: [...up], sight: [...sight], yaw, tilt: elevation(end) - elevation(sight), axis, angle};
}

// The plan. `camera`: {position, target, up, orthographic, zoom, fov, frustumHeight}; `viewport`: the canvas {width,
// height}; `covers`: the chrome over the canvas in canvas px. Returns {moved, turned, via, angleBefore, angleAfter, pivot,
// turn, angle, pan, from, to} or null when there is nothing to turn to. `to` is {position, target, direction, distance,
// zoom}; poseAt(plan, t) gives the camera part way.
//
// The angle is measured along the line of sight to the pin: the view axis for the orthographic camera, the line from the
// pin to the camera in perspective (code review 4).
// view-cube-axes (design.md 2): `modelUp` is the orientation's Up U, the up when the camera gives none (Z by default).
export function planTurnToPin({point, direction = null, savedDirection = null, camera, viewport, covers = [], limitDeg = TURN_LIMIT_DEG,
  reach = PIN_REACH_PX, margin = TURN_MARGIN_PX, modelUp = [0, 0, 1]} = {}) {
  if (!finite3(point) || !camera || !finite3(camera.position) || !finite3(camera.target) || !viewport) return null;
  const up = unit(finite3(camera.up) ? camera.up : null) || unit(finite3(modelUp) ? modelUp : null) || [0, 0, 1];
  const offset = sub(camera.position, camera.target);
  const distance = Math.hypot(...offset);
  if (!(distance > 0)) return null;
  const view = scale(offset, 1 / distance);
  const sight = camera.orthographic ? view : unit(sub(camera.position, point)) || view;
  const pinDirection = unit(direction);
  const saved = pinDirection ? null : unit(savedDirection);
  const goal = pinDirection || saved;
  const via = pinDirection ? 'direction' : saved ? 'saved-view' : 'none';
  const angleBefore = goal ? angleBetween(sight, goal) / DEG : null;
  // How far to turn: the least that brings a direction within the limit, or the whole way to a saved view.
  let angle = 0;
  if (pinDirection) angle = Math.max(0, angleBetween(sight, pinDirection) - limitDeg * DEG);
  else if (saved) angle = angleBetween(sight, saved);
  let axis = goal ? unit(cross(sight, goal)) : null;
  // Straight away from the view: turn round the screen's up.
  if (angle > 1e-9 && !axis) axis = cameraBasis(camera.position, camera.target, up).up;
  if (!(angle > 1e-9)) angle = 0;
  const turn = angle ? chooseTurn({sight, view, up, axis, angle}) : null;
  const turnedTarget = add(point, turnVector(turn, sub(camera.target, point), 1));
  const turnedView = turnVector(turn, view, 1);
  const turned = {...camera, up, target: turnedTarget, position: add(turnedTarget, scale(turnedView, distance))};
  const options = {viewport, covers, reach, margin};
  const at = projectWith(turned, point, viewport);
  let pan = [0, 0, 0];
  let target = turned.target;
  if (!at) {
    // Behind a perspective camera: centre on the pin instead.
    pan = sub(point, turned.target);
    target = [...point];
  } else if (!pinClear(at, options)) {
    const spot = clearSpot(at, options);
    const basis = cameraBasis(turned.position, turned.target, up);
    const perMm = at.perMm > 0 ? at.perMm : 1;
    // Moving the camera by -dx along right and +dy along up moves the point by +dx, +dy on screen (y down).
    pan = add(scale(basis.right, -(spot.x - at.x) / perMm), scale(basis.up, (spot.y - at.y) / perMm));
    target = add(turned.target, pan);
  }
  const panned = Math.hypot(...pan) > distance * 1e-9;
  const angleAfter = goal ? angleBetween(turnVector(turn, sight, 1), goal) / DEG : null;
  return {moved: angle > 0 || panned, turned: angle > 0, via, angleBefore, angleAfter, pivot: [...point], turn, axis: axis ? [...axis] : null, angle, pan,
    from: {position: [...camera.position], target: [...camera.target], direction: view, distance, zoom: camera.zoom ?? null},
    to: {position: add(target, scale(turnedView, distance)), target, direction: turnedView, distance, zoom: camera.zoom ?? null}};
}

// The camera part way through a plan (t from 0 to 1, eased): turned about the pin's point by the eased share of the turn
// (the great circle, or the turntable near the pole), panned by the eased share of the pan. The distance and the zoom
// never change.
export function poseAt(plan, t) {
  const k = easeInOut(Math.max(0, Math.min(1, t)));
  const {pivot, turn, pan, from} = plan;
  const target = add(add(pivot, turnVector(turn, sub(from.target, pivot), k)), scale(pan, k));
  const direction = turnVector(turn, from.direction, k);
  return {target, position: add(target, scale(direction, from.distance)), direction};
}
