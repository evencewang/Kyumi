// Card UX1: the one camera glide (DECISIONS "UI pass 2, big alignment round" 9A, "gaps round" 11A). Smooth camera moves
// are on by default, about 250 ms, and off when the Settings switch is off or the system asks for reduced motion; then
// every move jumps to its end. PN1's pin turns run through it with their own duration; UX3's views, Fit all, Fit
// selected, Default, Normal to and the zoom buttons will glide on it too. Undo, Redo, Reset and a model load jump.
//
// Pure except moveCamera, which runs one requestAnimationFrame loop on the viewer.

// Mirrored by --x-motion-camera in frame.css (an agreement test keeps them equal).
export const MOTION_MS = 250;

// Does the system ask for reduced motion?
export const reducedMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

// A camera move glides only while the switch is on and the system does not ask for reduced motion.
export const motionAllowed = ({smooth = true, reducedMotion: reduced = false} = {}) => Boolean(smooth) && !reduced;

// The lab's easing for camera moves (the list's fly-to used it since F2a; PN1's turn since then).
export const easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
// A move that takes over from a running one (a held zoom key's repeats, a view pressed mid-glide) starts at speed and
// settles: ease-out, so the camera never stalls at each repeat (UX3 stack-top review, Major 2).
export const easeOut = t => 1 - Math.pow(1 - t, 3);

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => a.map((value, index) => lerp(value, b[index], t));
const length = v => Math.hypot(...v);
const unit = v => { const l = length(v); return l > 1e-12 ? v.map(value => value / l) : null; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// Rotate a vector about a unit axis by an angle (Rodrigues). The one copy: turn-to-pin.js and the trackball arrows use it
// (UX1-UX2 review, Minor 6).
export function rotate(vector, axis, angle) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const across = cross(axis, vector), along = dot(axis, vector);
  return vector.map((value, index) => value * cos + across[index] * sin + axis[index] * along * (1 - cos));
}

// The camera's pose as plain arrays: where it is, what it looks at, and its zoom.
export function cameraPose(viewer) {
  return {position: [...viewer.getCameraPosition()], target: [...viewer.getCameraTarget()], zoom: viewer.getCameraZoom()};
}

// The unit direction part way from `a` to `b` along the great circle (t from 0 to 1). Opposite directions turn about
// any axis square to them.
export function slerpDirection(a, b, t) {
  const from = unit(a), to = unit(b);
  if (!from || !to) return to || from || [0, 0, 1];
  const cos = Math.max(-1, Math.min(1, dot(from, to)));
  if (cos > 1 - 1e-12) return unit(lerp3(from, to, t));
  const angle = Math.acos(cos);
  if (cos < -1 + 1e-9) {
    // Half way round: turn through a direction square to `from`.
    const side = Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const across = unit(cross(from, side));
    const half = t < 0.5 ? t * 2 : (t - 0.5) * 2;
    return t < 0.5 ? slerpDirection(from, across, half) : slerpDirection(across, to, half);
  }
  const sin = Math.sin(angle);
  const wa = Math.sin((1 - t) * angle) / sin, wb = Math.sin(t * angle) / sin;
  return unit(from.map((value, index) => value * wa + to[index] * wb));
}

// The pose part way from `from` to `to` (t from 0 to 1, eased): the target moves straight, the view direction turns on
// the great circle, the distance and the zoom move between their ends.
export function interpolatePose(from, to, t, {ease = easeInOut} = {}) {
  const k = ease(Math.max(0, Math.min(1, t)));
  const target = lerp3(from.target, to.target, k);
  const fromOffset = from.position.map((value, index) => value - from.target[index]);
  const toOffset = to.position.map((value, index) => value - to.target[index]);
  const direction = slerpDirection(fromOffset, toOffset, k);
  const distance = lerp(length(fromOffset), length(toOffset), k);
  const pose = {target, position: target.map((value, index) => value + direction[index] * distance), direction};
  if (Number.isFinite(from.zoom) && Number.isFinite(to.zoom)) pose.zoom = lerp(from.zoom, to.zoom, k);
  else if (Number.isFinite(to.zoom)) pose.zoom = to.zoom;
  return pose;
}

// Put a pose on the viewer without drawing (the loop draws once per frame).
export function applyPose(viewer, pose) {
  if (finite3(pose.target)) viewer.setCameraTarget(pose.target, false);
  if (finite3(pose.position)) viewer.setCameraPosition(pose.position, false, false);
  if (Number.isFinite(pose.zoom)) viewer.setCameraZoom(pose.zoom, false);
}

// Card UX3 (coordinator fix 1): one camera move at a time. The running move for each owner (the viewer, or `owner` when a
// caller drives the viewer through a wrapper, as UX3's view glide does); a new move for the same owner cancels it, so a
// pin turn stops a view glide and a view glide stops a pin turn. The cancelled move never calls its onDone.
const runningMoves = new WeakMap();
export const runningMove = owner => (owner && typeof owner === 'object' ? runningMoves.get(owner) || null : null);

// Move the camera from `from` to `to` in `ms`, one requestAnimationFrame loop, each frame drawn with
// viewer.update(true, false). `poseAt(t)` replaces the straight glide when a move has its own path (PN1's turn about the
// pin). With motion not allowed (`smooth` off or `reducedMotion`) it applies the end at once and still calls `onDone`.
// Returns a handle whose cancel() stops the loop where it is (onDone is then not called).
export function moveCamera(viewer, {owner = viewer, from = null, to = null, ms = MOTION_MS, smooth = true, reducedMotion: reduced = reducedMotion(), poseAt = null,
  onFrame = null, onDone = null, raf = globalThis.requestAnimationFrame?.bind(globalThis), caf = globalThis.cancelAnimationFrame?.bind(globalThis),
  now = () => globalThis.performance?.now?.() ?? Date.now()} = {}) {
  // The previous move this owner runs stops where it is (card UX3); this one starts from there.
  const ownerKey = owner && typeof owner === 'object' ? owner : null;
  if (ownerKey) runningMoves.get(ownerKey)?.cancel();
  const start = from || (poseAt ? null : cameraPose(viewer));
  const at = poseAt || (t => interpolatePose(start, to, t));
  let frame = 0;
  let running = true;
  const draw = t => {
    applyPose(viewer, at(t));
    viewer.update(true, false);
    onFrame?.(t);
  };
  const release = () => { if (ownerKey && runningMoves.get(ownerKey) === handle) runningMoves.delete(ownerKey); };
  const finish = () => { running = false; frame = 0; release(); onDone?.(); };
  const handle = {
    get running() { return running; },
    cancel() { if (frame) caf?.(frame); frame = 0; running = false; release(); },
  };
  if (ownerKey) runningMoves.set(ownerKey, handle);
  if (!motionAllowed({smooth, reducedMotion: reduced}) || !(ms > 0) || typeof raf !== 'function') {
    draw(1);
    finish();
    return handle;
  }
  const started = now();
  const step = time => {
    if (!running) return;
    const t = Math.min(1, ((Number.isFinite(time) ? time : now()) - started) / ms);
    draw(t);
    if (t < 1) { frame = raf(step); return; }
    finish();
  };
  frame = raf(step);
  return handle;
}

// Card UX1: an arrow-key turn under Trackball, about the camera's own axes (screen-relative, what a trackball user
// expects): left and right about the screen's up, up and down about the screen's right, as Orbit's arrows read (Right
// turns the model right, Up tips its front up). The camera's up turns with it, so the view may roll free of the up
// axis. Returns the new {position, up}, or null for an unknown direction or a degenerate camera. view-cube-axes: `modelUp`
// is the frame's U, used when the camera gives no up.
export function trackballTurn({position, target, up = null}, direction, degrees, modelUp = [0, 0, 1]) {
  if (!finite3(position) || !finite3(target) || !Number.isFinite(degrees)) return null;
  const offset = position.map((value, index) => value - target[index]);
  const back = unit(offset);
  if (!back) return null;
  const vertical = finite3(up) ? up : finite3(modelUp) ? modelUp : [0, 0, 1];
  const right = unit(cross(vertical, back)) || unit(cross([0, 1, 0], back)) || [1, 0, 0];
  const screenUp = cross(back, right);
  const angle = degrees * Math.PI / 180;
  const turn = {right: [screenUp, -angle], left: [screenUp, angle], up: [right, angle], down: [right, -angle]}[direction];
  if (!turn) return null;
  const [axis, a] = turn;
  const turned = rotate(offset, axis, a);
  return {position: target.map((value, index) => value + turned[index]), up: unit(rotate(screenUp, axis, a))};
}

// view-cube-axes (design.md 2): the file revision's orientation, Up U and Front F, each one of the six axes ('+X' to '-Z'),
// Front square to Up; Right R = U x F (+Z / -Y gives +X). The model never moves: three-cad-viewer renders with Z up always
// and every named view places the camera through viewFor(name, frame). The default is +Z / -Y; each Up has its own default
// Front (changing Up resets Front to it).
export const AXES = Object.freeze(['+X', '-X', '+Y', '-Y', '+Z', '-Z']);
export const DEFAULT_FRONT = Object.freeze({'+Z': '-Y', '-Z': '+Y', '+Y': '+Z', '-Y': '-Z', '+X': '-Y', '-X': '+Y'});
export const DEFAULT_ORIENTATION = Object.freeze({up: '+Z', front: '-Y'});
const AXIS_VECTORS = Object.freeze({'+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1]});
// An axis name as the API writes it ('+Y'); the typographic minus reads as '-'. Anything else is null.
export const axisName = value => {
  const name = typeof value === 'string' ? value.trim().replace('\u2212', '-').toUpperCase() : '';
  return AXIS_VECTORS[name] ? name : null;
};
export const axisVector = value => { const name = axisName(value); return name ? [...AXIS_VECTORS[name]] : null; };
const nameOfVector = v => AXES.find(name => AXIS_VECTORS[name].every((value, index) => Math.abs(value - v[index]) < 1e-9)) || null;
// The four Fronts that fit an Up (the axes square to it).
export const frontsFor = up => { const u = axisVector(up); return u ? AXES.filter(name => Math.abs(dot(AXIS_VECTORS[name], u)) < 1e-9) : []; };

// {up, front} cleaned: an unknown Up is the default pair; a Front on Up's axis (or unknown) is that Up's default Front.
export function orientationOf(value) {
  const up = axisName(value?.up);
  if (!up) return {...DEFAULT_ORIENTATION};
  const front = axisName(value?.front);
  return {up, front: front && frontsFor(up).includes(front) ? front : DEFAULT_FRONT[up]};
}

// The frame's names and unit vectors: {up, front, right, U, F, R}. Takes {up, front} (cleaned) or a frame.
export function orientationFrame(value) {
  const {up, front} = orientationOf(value);
  const U = axisVector(up), F = axisVector(front);
  const R = cross(U, F).map(value => value + 0); // never -0
  return Object.freeze({up, front, right: nameOfVector(R), U, F, R});
}
export const DEFAULT_FRAME = orientationFrame(DEFAULT_ORIENTATION);
const frameOf = frame => (frame && finite3(frame.U) && finite3(frame.F) && finite3(frame.R) ? frame : orientationFrame(frame));

// The named views' sides: Front +F, Back (the viewer's 'rear') -F, Right +R, Left -R, Top +U, Bottom -U. An edge or a
// corner names its faces joined by '-' in any order ('top-front', 'front-right-top'); Default view ('iso', 'default') is
// Front, Right and Top.
const FACE_SIDES = Object.freeze({front: ['F', 1], back: ['F', -1], right: ['R', 1], left: ['R', -1], top: ['U', 1], bottom: ['U', -1]});
export const VIEW_FACES = Object.freeze(Object.keys(FACE_SIDES));
const FACE_ORDER = ['top', 'bottom', 'front', 'back', 'right', 'left'];
// The faces a view name looks from, in FACE_ORDER, or null for an unknown name (opposite or repeated faces included).
export function viewFaces(name) {
  if (typeof name !== 'string') return null;
  const word = name.trim().toLowerCase();
  if (word === 'iso' || word === 'default') return ['top', 'front', 'right'];
  const faces = word.split('-').map(face => (face === 'rear' ? 'back' : face));
  if (!faces.length || faces.length > 3 || faces.some(face => !FACE_SIDES[face])) return null;
  const axes = faces.map(face => FACE_SIDES[face][0]);
  if (new Set(axes).size !== axes.length) return null;
  return FACE_ORDER.filter(face => faces.includes(face));
}
// The 26 views of the cube's targets (6 faces, 12 edges, 8 corners), each as its canonical name ('top-front-right').
export const CUBE_VIEWS = Object.freeze((() => {
  const names = [];
  const pick = (axis, signs) => signs.map(sign => (sign ? VIEW_FACES.find(face => FACE_SIDES[face][0] === axis && FACE_SIDES[face][1] === sign) : null));
  for (const u of pick('U', [1, -1, 0])) for (const f of pick('F', [1, -1, 0])) for (const r of pick('R', [1, -1, 0])) {
    const faces = [u, f, r].filter(Boolean);
    if (faces.length) names.push(faces.join('-'));
  }
  return names;
})());

// Looking along U exactly is a pole: the look-at has no heading there, and the orbit controls' update (three's
// OrbitControls: their spherical angle from the up axis is kept off the pole, and the heading is read from the offset)
// would choose one. The camera sits this far (radians) towards +F instead, so the look-at with up U, every controls
// update and a 1 px drag keep the Top and Bottom rules: Top's screen up is -F (the back at the top), Bottom's +F (the front
// at the top). 1e-5 rad is far below a pixel and far above the controls' own 1e-6 clamp.
export const POLE_TILT = 1e-5;

// A unit quaternion [x, y, z, w] from an orthonormal basis (the matrix's columns: the camera's right, up and back).
export function quaternionFromBasis(right, up, back) {
  const [m00, m10, m20] = right, [m01, m11, m21] = up, [m02, m12, m22] = back;
  const trace = m00 + m11 + m22;
  let x, y, z, w;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  return [x, y, z, w];
}

// The camera looking at `target` from the `back` side (target to camera), `distance` away, in the frame: up U, except
// along +-U, where the Top and Bottom rules give the screen up (with the POLE_TILT). Returns {position, target,
// quaternion, up, direction, screenUp, right}: `up` is the camera's up to set (U, the orbit's axis); `quaternion` is the
// camera's rotation, the same the look-at with up U gives (set it after the look-at, as three-cad-viewer's presetCamera
// does); `direction` is `back` as asked, `screenUp` and `right` the screen's axes in model space. Null for no direction.
export function poseFrom(back, frame = DEFAULT_FRAME, {target = [0, 0, 0], distance = 1} = {}) {
  const {U, F} = frameOf(frame);
  const look = unit(back);
  if (!look || !finite3(target)) return null;
  const along = dot(look, U);
  const pole = Math.abs(along) > 1 - 1e-9;
  const seat = pole ? unit(look.map((value, index) => value + POLE_TILT * F[index])) : look;
  const seatAlong = dot(seat, U);
  const up = unit(U.map((value, index) => value - seatAlong * seat[index]));
  const right = cross(up, seat);
  const reach = Number.isFinite(distance) && distance > 0 ? distance : 1;
  return {
    position: target.map((value, index) => value + seat[index] * reach),
    target: [...target],
    quaternion: quaternionFromBasis(right, up, seat),
    up: [...U],
    direction: look,
    screenUp: pole ? (along > 0 ? F.map(value => -value) : [...F]) : up,
    right: pole ? cross(along > 0 ? F.map(value => -value) : F, look) : right,
  };
}

// A named view in the frame (design.md 2): a face, an edge or a corner (from the sum of its faces' sides) or Default
// view ('iso', from F + R + U), placed `distance` from `target`. Null for an unknown name. `name` on the result is the
// canonical one.
export function viewFor(name, frame = DEFAULT_FRAME, {target = [0, 0, 0], distance = 1} = {}) {
  const faces = viewFaces(name);
  if (!faces) return null;
  const f = frameOf(frame);
  const back = [0, 0, 0];
  for (const face of faces) {
    const [axis, sign] = FACE_SIDES[face];
    const v = f[axis];
    for (let index = 0; index < 3; index += 1) back[index] += sign * v[index];
  }
  const pose = poseFrom(back, f, {target, distance});
  return pose && {...pose, name: faces.join('-')};
}

// A live orientation change (design.md 2): the camera turns about its target by the old-to-new frame rotation (what it
// looked at in the old frame it looks at in the new one), then up = the new U (the Top and Bottom rules at the poles).
// `view`: {position, target}. Returns the pose (poseFrom), or null for a degenerate camera.
export function turnBetweenFrames(view, from, to) {
  if (!finite3(view?.position) || !finite3(view?.target)) return null;
  const a = frameOf(from), b = frameOf(to);
  const offset = view.position.map((value, index) => value - view.target[index]);
  const distance = length(offset);
  if (!(distance > 1e-12)) return null;
  const coords = [dot(offset, a.R), dot(offset, a.U), dot(offset, a.F)];
  const back = [0, 1, 2].map(index => coords[0] * b.R[index] + coords[1] * b.U[index] + coords[2] * b.F[index]);
  return poseFrom(back, b, {target: view.target, distance});
}
