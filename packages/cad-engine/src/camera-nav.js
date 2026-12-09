// Card NV1a: the lab's camera module. The lab drives the camera itself (the viewer's controls stay alive for the target and
// the arrow-key turns, with `enabled = false`): orbit about a point, upright, pan, zoom at a point, roll and the Holroyd
// trackball turn. The moves are pure functions on a plain view ({position, target, up} as [x, y, z] arrays, plus the
// projection facts); createCameraNav applies them to three-cad-viewer 5.0.7's camera and controls.
//
// Conventions (three.js): the camera looks along -Z of its own frame; `up` is the controls' up (the orbit axis under
// Orbit; the camera's own up under Trackball). Screen dx and dy are CSS px, right and down positive.

const EPS = 1e-6;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = length(a); return l > 1e-12 ? scale(a, 1 / l) : null; };
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Rotate `v` about the unit `axis` by `angle` radians (Rodrigues).
export function rotate(v, axis, angle) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const across = cross(axis, v), along = dot(axis, v) * (1 - cos);
  return [v[0] * cos + across[0] * sin + axis[0] * along, v[1] * cos + across[1] * sin + axis[1] * along, v[2] * cos + across[2] * sin + axis[2] * along];
}
const rotateAbout = (point, pivot, axis, angle) => add(pivot, rotate(sub(point, pivot), axis, angle));

// The turn per pixel, as the orbit controls turn (2 pi per canvas height, "yes, height").
export const turnPerPixel = height => 2 * Math.PI / Math.max(1, height || 1);

// The camera's frame: where it looks (forward), its screen right and screen up, and the distance to the target. At a pole
// (up along the view) the camera's own right (`view.right`, from its matrix) keeps the frame.
export function viewBasis(view) {
  const forward = unit(sub(view.target, view.position)) || [0, 0, -1];
  let right = unit(cross(forward, finite3(view.up) ? view.up : [0, 0, 1]));
  if (!right) right = (finite3(view.right) && unit(view.right)) || unit(cross(forward, [0, 1, 0])) || [1, 0, 0];
  return {forward, right, up: cross(right, forward), distance: length(sub(view.target, view.position))};
}

// Where a world point shows, in CSS px from the canvas's top left ({x, y, depth}); null behind the camera.
export function projectPoint(view, point) {
  const {forward, right, up} = viewBasis(view);
  const rel = sub(point, view.position);
  const depth = dot(rel, forward);
  const width = view.width || 1, height = view.height || 1;
  let sx, sy;
  if (view.ortho) {
    const f = view.frustum || {left: -1, right: 1, top: 1, bottom: -1};
    const zoom = view.zoom || 1;
    sx = (dot(rel, right) * zoom - (f.right + f.left) / 2) / ((f.right - f.left) / 2);
    sy = (dot(rel, up) * zoom - (f.top + f.bottom) / 2) / ((f.top - f.bottom) / 2);
  } else {
    if (!(depth > EPS)) return null;
    const tan = Math.tan((view.fov || 50) * Math.PI / 360) / (view.zoom || 1);
    sx = dot(rel, right) / depth / (tan * (view.aspect || width / height));
    sy = dot(rel, up) / depth / tan;
  }
  return {x: (sx + 1) * width / 2, y: (1 - sy) * height / 2, depth};
}

// Card NV1a (3): the controls' target on the view axis at the pivot's depth. The camera does not move, so nothing jumps;
// the arrow turns and Centre zoom then work about the new centre. A point at or behind the camera keeps the target.
export function recentreTarget(view, pivot) {
  if (!finite3(pivot)) return view.target;
  const {forward} = viewBasis(view);
  const depth = dot(sub(pivot, view.position), forward);
  return depth > EPS ? add(view.position, scale(forward, depth)) : view.target;
}

// Card NV1a (3, 4): one step of an orbit drag about `pivot`, a rigid turn of the camera about the point, so the point stays
// where it is on screen and the target stays on the view axis.
// - Orbit style: sideways turns about the up axis through the pivot, up and down pitch about the screen's right; the pitch
//   is clamped as the controls clamp it (the view never passes over the up axis). The up axis stays. `upright` is the same.
// - Trackball style: the Holroyd turn, about the screen axis square to the drag (the camera's up turns with it).
//   `upright` turns about the model's vertical (`modelUp`) through the pivot, then pitches about the screen's right.
export function orbitStep(view, {pivot, dx = 0, dy = 0, height = 1, style = 'orbit', upright = false, modelUp = [0, 0, 1]} = {}) {
  const centre = finite3(pivot) ? pivot : view.target;
  const k = turnPerPixel(height);
  const basis = viewBasis(view);
  let {position, target} = view;
  let up = finite3(view.up) ? view.up : [0, 0, 1];
  if (style === 'trackball') {
    if (upright) {
      const vertical = unit(modelUp) || [0, 0, 1];
      const yaw = -k * dx;
      position = rotateAbout(position, centre, vertical, yaw);
      target = rotateAbout(target, centre, vertical, yaw);
      up = rotate(up, vertical, yaw);
      const right = rotate(basis.right, vertical, yaw);
      const pitch = -k * dy;
      position = rotateAbout(position, centre, right, pitch);
      target = rotateAbout(target, centre, right, pitch);
      up = rotate(up, right, pitch);
    } else {
      const move = Math.hypot(dx, dy);
      const axis = unit(add(scale(basis.up, dx), scale(basis.right, dy)));
      if (axis && move > 0) {
        const angle = -k * move;
        position = rotateAbout(position, centre, axis, angle);
        target = rotateAbout(target, centre, axis, angle);
        up = rotate(up, axis, angle);
      }
    }
    return {...view, position, target, up: unit(up) || up};
  }
  const axisUp = unit(up) || [0, 0, 1];
  // The polar angle of the view's back direction from the up axis, clamped away from the poles.
  const back = scale(basis.forward, -1);
  const phi = Math.acos(clamp(dot(back, axisUp), -1, 1));
  const nextPhi = clamp(phi - k * dy, EPS, Math.PI - EPS);
  const pitch = nextPhi - phi;
  if (pitch) {
    position = rotateAbout(position, centre, basis.right, pitch);
    target = rotateAbout(target, centre, basis.right, pitch);
  }
  const yaw = -k * dx;
  if (yaw) {
    position = rotateAbout(position, centre, axisUp, yaw);
    target = rotateAbout(target, centre, axisUp, yaw);
  }
  return {...view, position, target, up};
}

// World units per CSS px at the target's depth (ortho: the frustum over the zoom; perspective: the field of view).
export function worldPerPixel(view) {
  const height = view.height || 1;
  if (view.ortho) {
    const f = view.frustum || {top: 1, bottom: -1};
    return (f.top - f.bottom) / (view.zoom || 1) / height;
  }
  const distance = length(sub(view.target, view.position));
  return 2 * Math.tan((view.fov || 50) * Math.PI / 360) * distance / (view.zoom || 1) / height;
}

// One pan step: the model follows the pointer (drag right, the model moves right).
export function panStep(view, {dx = 0, dy = 0} = {}) {
  const {right, up} = viewBasis(view);
  const per = worldPerPixel(view);
  const delta = add(scale(right, -dx * per), scale(up, dy * per));
  return {...view, position: add(view.position, delta), target: add(view.target, delta)};
}

// Card NV1a (6, 7): zoom by `factor` (above 1 zooms in) toward a screen point `at` ({x, y} CSS px on the canvas), or the
// view centre when `at` is null. The point under `at` stays under it. Ortho changes the zoom and slides the camera across;
// perspective dollies along the ray through `at` (the lab's own zoom-at-point: upstream dolly passes clientX twice).
export function zoomStep(view, {factor = 1, at = null, minZoom = 0, maxZoom = Infinity, minDistance = 0, maxDistance = Infinity} = {}) {
  if (!(factor > 0) || factor === 1) return view;
  const width = view.width || 1, height = view.height || 1;
  const nx = at ? (at.x / width) * 2 - 1 : 0;
  const ny = at ? 1 - (at.y / height) * 2 : 0;
  const {forward, right, up, distance} = viewBasis(view);
  if (view.ortho) {
    const f = view.frustum || {left: -1, right: 1, top: 1, bottom: -1};
    const zoom = view.zoom || 1;
    const next = clamp(zoom * factor, Math.max(minZoom, 1e-9), maxZoom);
    const ox = nx * (f.right - f.left) / 2 + (f.right + f.left) / 2;
    const oy = ny * (f.top - f.bottom) / 2 + (f.top + f.bottom) / 2;
    const s = 1 / zoom - 1 / next;
    const shift = at ? add(scale(right, ox * s), scale(up, oy * s)) : [0, 0, 0];
    return {...view, zoom: next, position: add(view.position, shift), target: add(view.target, shift)};
  }
  const nextDistance = clamp(distance / factor, Math.max(minDistance, 1e-9), maxDistance);
  const tan = Math.tan((view.fov || 50) * Math.PI / 360) / (view.zoom || 1);
  const aspect = view.aspect || width / height;
  const ray = at ? unit(add(forward, add(scale(right, nx * tan * aspect), scale(up, ny * tan)))) || forward : forward;
  const position = add(view.position, scale(ray, distance - nextDistance));
  return {...view, position, target: add(position, scale(forward, nextDistance))};
}

// Card NV1a (5): roll about the view direction through the view centre (drag right turns the model clockwise). The up
// turns; the camera and the target stay. Card NV1b: `twist` (radians, screen clockwise positive, a two-finger twist)
// turns the model with the fingers.
export function rollStep(view, {dx = 0, height = 1, twist = null} = {}) {
  const {forward} = viewBasis(view);
  const angle = Number.isFinite(twist) ? -twist : -turnPerPixel(height) * dx;
  if (!angle) return view;
  return {...view, up: rotate(finite3(view.up) ? view.up : [0, 0, 1], forward, angle)};
}

// ---------------------------------------------------------------------------------------------------------------------
// The orbit pivot (card NV1a, 3; Navigation additions 3), `orbitPivot`: the model point under the press, from the GPU id
// buffer (faces only) through the pick filter; the last hover point while it is fresh (same pointer, same camera, same
// model, within PIVOT_HOVER_MS); from empty space, the centre of the shown parts.
// ---------------------------------------------------------------------------------------------------------------------
export const PIVOT_HOVER_MS = 500;
export function hoverPivotFresh(hover, {x, y, camera, generation, now}) {
  return Boolean(hover && finite3(hover.point) && hover.generation === generation && hover.camera === camera
    && Math.hypot(hover.x - x, hover.y - y) <= 0.5 && now - hover.at <= PIVOT_HOVER_MS);
}
// The pick filter for a pivot hit: a hidden part, a part the cut removed there, and a see-through part while picking
// passes through it (global see-through, or Pick see-through parts off and the part below full opacity) pass through.
export function pivotPassesThrough(hit, {visible = true, seeThroughGlobal = false, pickTransparent = true, opacity = 1, passesCuts = true} = {}) {
  if (!hit) return false;
  return !visible || !finite3(hit.point) || !passesCuts || seeThroughGlobal || (!pickTransparent && opacity < 1);
}
// `hit`: the id buffer's face hit or null; `throughHit()`: the first face along the ray the pick filter keeps (the CPU
// path), read only when the buffer's hit passes through; `centre()`: the shown parts' centre.
// Card NV2 (item 4): `space(middle)`, when given, turns the centre into the empty-space pivot: the point under the press at
// the centre's depth (spaceUnderPointer), source 'space'. Without it, or when it gives nothing, the centre as before.
// Card NV2 item 5 (DOT-DIAGNOSIS cause 1, fix 2): `edgeHit()`, read only when the face read found nothing, is the same
// texel read without the face filter ({hit, passThrough}): an edge or vertex drawn over the faces. A kept one with a point
// is the model under the press; a filtered one goes to the CPU ray (`throughHit`), as a filtered face does. Only a texel
// with nothing on it is empty space. The line or dot is drawn a few px wide, so its point can sit 2 to 4 px from the
// press: with `space`, the pivot is the point under the press at that point's depth (the press and the dot stay put).
export function chooseOrbitPivot({hover = null, hit = null, passThrough = false, throughHit = () => null, centre = () => null, space = null, edgeHit = null} = {}) {
  if (hover && finite3(hover.point)) return {point: [...hover.point], source: 'hover'};
  if (hit && !passThrough && finite3(hit.point)) return {point: [...hit.point], source: 'model'};
  const edge = !hit && typeof edgeHit === 'function' ? edgeHit() : null;
  if (edge?.hit && !edge.passThrough && finite3(edge.hit.point)) {
    const under = typeof space === 'function' ? space(edge.hit.point) : null;
    return {point: finite3(under) ? [...under] : [...edge.hit.point], source: 'model'};
  }
  if (hit || edge?.hit) {
    const through = throughHit();
    if (through && finite3(through.point)) return {point: [...through.point], source: 'model'};
  }
  const middle = centre();
  if (!finite3(middle)) return null;
  const spot = typeof space === 'function' ? space(middle) : null;
  return finite3(spot) ? {point: [...spot], source: 'space'} : {point: [...middle], source: 'centre'};
}

// Card NV2 (item 4; DECISIONS "Trackpad orbit and the pivot dot" 3): an orbit from empty space turns about the point under
// the pointer at the model centre's depth, on the plane through `depthPoint` facing the camera. `at` is {x, y} in CSS px
// from the canvas's top left. Perspective: along the ray through `at`; ortho: the ray is the view direction from the
// point's place on the near plane. A depth at or behind the camera (perspective) falls back to the target's depth; null
// when there is none. The orbit is a rigid turn about the point (orbitStep), so the pressed spot stays where it is.
export function spaceUnderPointer(view, at, depthPoint) {
  if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y) || !finite3(depthPoint)) return null;
  const {forward, right, up} = viewBasis(view);
  const width = view.width || 1, height = view.height || 1;
  const nx = (at.x / width) * 2 - 1, ny = 1 - (at.y / height) * 2;
  let depth = dot(sub(depthPoint, view.position), forward);
  if (view.ortho) {
    const f = view.frustum || {left: -1, right: 1, top: 1, bottom: -1};
    const zoom = view.zoom || 1;
    const ox = (nx * (f.right - f.left) / 2 + (f.right + f.left) / 2) / zoom;
    const oy = (ny * (f.top - f.bottom) / 2 + (f.top + f.bottom) / 2) / zoom;
    return add(add(view.position, add(scale(right, ox), scale(up, oy))), scale(forward, depth));
  }
  if (!(depth > EPS)) depth = dot(sub(view.target, view.position), forward);
  if (!(depth > EPS)) return null;
  const tan = Math.tan((view.fov || 50) * Math.PI / 360) / (view.zoom || 1);
  const aspect = view.aspect || width / height;
  // The ray's direction scaled so its forward part is 1: the point at `depth` is position + depth * that direction.
  const direction = add(forward, add(scale(right, nx * tan * aspect), scale(up, ny * tan)));
  return add(view.position, scale(direction, depth));
}
// The centre of a list of {min, max} bounds, each moved by its `offset` (an exploded part); null for none.
export function boundsCentre(items) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const {bounds, offset = [0, 0, 0]} of items) {
    if (!bounds) continue;
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], bounds.min[axis] + offset[axis]);
      max[axis] = Math.max(max[axis], bounds.max[axis] + offset[axis]);
    }
  }
  return min.every(Number.isFinite) && max.every(Number.isFinite) ? min.map((value, axis) => (value + max[axis]) / 2) : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The wheel (card NV1a, 7). Forward (deltaY < 0) zooms in, in every preset. The step is the orbit controls' own
// (0.95 per 100 px of delta; line mode x16, page mode x100), so the wheel feels as before. Reverse zoom flips it. Shift +
// wheel reads whichever axis moved (the browser may turn it sideways) at the preset's speed. Returns the zoom factor
// (above 1 zooms in), or 1 for no zoom. A pinch never comes here: the caller routes it to input-device.js
// pinchZoomFactor (never reversed); a Ctrl + wheel that reaches here is a mouse's, a normal zoom (waves 1 to 5 review,
// Minor 11: the old ctrlKey x10 reading ran only in tests).
// ---------------------------------------------------------------------------------------------------------------------
export function wheelZoomFactor(event, {reverse = false, shiftSpeed = 1} = {}) {
  if (!event) return 1;
  let delta = Number(event.deltaY) || 0;
  if (event.shiftKey && Math.abs(Number(event.deltaX) || 0) > Math.abs(delta)) delta = Number(event.deltaX) || 0;
  if (event.deltaMode === 1) delta *= 16;
  else if (event.deltaMode === 2) delta *= 100;
  if (reverse) delta = -delta;
  const speed = event.shiftKey ? shiftSpeed : 1;
  return delta ? Math.pow(0.95, delta * 0.01 * speed) : 1;
}

// A drag zoom's factor for a vertical move: DRAG_ZOOM_PX of drag doubles or halves the zoom (coordinator call). `zoomIn`
// 'up' (drag up zooms in) or 'down' (Creo's Ctrl + middle).
export const DRAG_ZOOM_PX = 200;
export const dragZoomFactor = (dy, zoomIn = 'up') => Math.pow(2, (zoomIn === 'down' ? dy : -dy) / DRAG_ZOOM_PX);

// ---------------------------------------------------------------------------------------------------------------------
// The adapter: reads the viewer's camera into a view, writes a view back, and keeps the controls in step.
// ---------------------------------------------------------------------------------------------------------------------

// Card NV1a (5): under Orbit the controls turn about their own up, cached at construction as `_quat` (up to +Y) and
// `_quatInverse`; after the up changes (a roll, a standard view) both are rebuilt from the camera's up so the next
// controls.update() keeps the tilt instead of undoing it. Pinned three.js OrbitControls internals.
export function syncControlsUp(controls, up) {
  if (!controls?._quat || !controls._quatInverse || !up?.clone) return false;
  const y = up.clone().set(0, 1, 0);
  const from = up.clone().normalize();
  if (!(from.lengthSq() > 0)) return false;
  controls._quat.setFromUnitVectors(from, y);
  controls._quatInverse.copy(controls._quat).invert();
  return true;
}

// Did the camera move, turn or zoom since `before` ({position, quaternion, zoom} as arrays and a number)?
export function cameraMoved(before, camera) {
  const far = (a, b) => !a || !b || a.some((value, index) => Math.abs(value - b[index]) > 1e-12);
  return far(before.position, camera.position.toArray()) || (Boolean(before.quaternion) && far(before.quaternion, camera.quaternion?.toArray?.()))
    || before.zoom !== camera.zoom;
}

// `viewer`: three-cad-viewer's Viewer. `style()` 'orbit' or 'trackball'; `modelUp()` the model's vertical [x, y, z]: the
// orientation's Up U (view-cube-axes), the axis Orbit turns about and the up a named view restores.
// Card TX1 item 13: Orbit speed scales a pointer's turn (orbit, upright, roll, a touch twist); Zoom speed scales a zoom
// step as a power, so a step out undoes a step in at any speed (0.5x halves the change, 2x doubles it).
export const scaledTurn = (value, speed = 1) => (Number.isFinite(value) ? value * (Number.isFinite(speed) && speed > 0 ? speed : 1) : value);
export const scaledZoom = (factor, speed = 1) => (factor > 0 && Number.isFinite(factor) ? Math.pow(factor, Number.isFinite(speed) && speed > 0 ? speed : 1) : factor);

// `orbitSpeed()` and `zoomSpeed()` are the Settings factors (preferences.js speedFactor). Every orbit, zoom, roll and twist
// here is a person's input (mouse, trackpad, touch, the pill's Orbit hold); the arrow keys' turns and the view pill's zoom
// buttons move the camera elsewhere, unscaled. A pan is never scaled (there is no pan speed: the model tracks the pointer
// 1:1), nor is recentre (a drag's start, which moves nothing on screen). Wave 7: main.js reaches these four only through
// nav-pointer.js runNavInputs (tx1.test.js checks each entry at 0.5x and 2x).
export function createCameraNav({viewer, style = () => 'orbit', modelUp = () => [0, 0, 1], orbitSpeed = () => 1, zoomSpeed = () => 1} = {}) {
  const parts = () => {
    const camera = viewer?.camera?.getCamera?.() || null;
    const controls = viewer?.controls?.controls || null;
    return camera && controls ? {camera, controls} : null;
  };
  const measure = () => {
    const canvas = viewer?.getCanvas?.();
    const rect = canvas?.getBoundingClientRect?.();
    return {width: rect?.width || canvas?.clientWidth || 1, height: rect?.height || canvas?.clientHeight || 1, left: rect?.left || 0, top: rect?.top || 0};
  };
  // A drag holds the canvas box it started with (UX5-AS1-NV1a stack-top review, Minor 5): each move read it again, and
  // after the pivot dot moved that read forced a layout, two or three per pointer move.
  let held = null;
  const size = () => held || measure();

  function read() {
    const got = parts();
    if (!got) return null;
    const {camera, controls} = got;
    camera.updateMatrixWorld?.();
    const e = camera.matrixWorld?.elements;
    const {width, height} = size();
    return {
      position: camera.position.toArray(), target: controls.target.toArray(), up: camera.up.toArray(),
      right: e ? [e[0], e[1], e[2]] : null, ortho: Boolean(camera.isOrthographicCamera), zoom: camera.zoom || 1,
      frustum: camera.isOrthographicCamera ? {left: camera.left, right: camera.right, top: camera.top, bottom: camera.bottom} : null,
      fov: camera.fov, aspect: camera.aspect, width, height,
    };
  }

  // Put a view on the camera and let the controls update (which fires their change event, so the viewer draws and
  // everything that follows the camera follows it).
  function write(view) {
    const got = parts();
    if (!got || !view) return false;
    const {camera, controls} = got;
    if (![view.position, view.target, view.up].every(finite3)) return false;
    const before = {position: camera.position.toArray(), quaternion: camera.quaternion?.toArray?.() || null, zoom: camera.zoom};
    camera.position.set(...view.position);
    camera.up.set(...view.up);
    controls.target.set(...view.target);
    if (Number.isFinite(view.zoom) && view.zoom > 0 && camera.zoom !== view.zoom) { camera.zoom = view.zoom; camera.updateProjectionMatrix?.(); }
    camera.lookAt?.(...view.target);
    // view-cube-axes: a named view's rotation (camera-moves.js viewFor), set after the look-at as three-cad-viewer's
    // presetCamera does.
    if (Array.isArray(view.quaternion) && view.quaternion.length === 4 && view.quaternion.every(Number.isFinite)) camera.quaternion?.set?.(...view.quaternion);
    camera.updateMatrixWorld?.();
    if (style() !== 'trackball') syncControlsUp(controls, camera.up);
    // The controls report a change only when their own test sees one: the orbit controls miss an ortho zoom at the view
    // centre (their zoom test reads their own dolly scale), the trackball controls miss a roll (they test the position
    // and zoom only, and update() returns nothing). When the camera moved, turned or zoomed and the controls said
    // nothing, the change is fired here, once (UX5-AS1-NV1a stack-top review, Major 1: a roll under Trackball never drew).
    let heard = false;
    const hear = () => { heard = true; };
    controls.addEventListener?.('change', hear);
    let fired;
    try { fired = controls.update(); } finally { controls.removeEventListener?.('change', hear); }
    if (!heard && fired !== true && cameraMoved(before, camera)) controls.dispatchEvent?.({type: 'change'});
    return true;
  }

  function setUp(up) {
    const got = parts();
    if (!got || !finite3(up)) return false;
    got.camera.up.set(...up);
    if (style() !== 'trackball') syncControlsUp(got.controls, got.camera.up);
    return true;
  }

  const fire = type => parts()?.controls?.dispatchEvent?.({type});
  const apply = step => { const view = read(); if (!view) return null; const next = step(view); write(next); return next; };

  return {
    read,
    write,
    size,
    // The controls' start and end events around a lab-driven move, as the controls fire them for their own drags.
    start: () => fire('start'),
    end: () => fire('end'),
    // Put the target on the view axis at the pivot's depth (a drag's start; nothing moves on screen).
    recentre(pivot) { return apply(view => ({...view, target: recentreTarget(view, pivot)})); },
    orbit(pivot, dx, dy, {upright = false} = {}) {
      const speed = orbitSpeed();
      return apply(view => orbitStep(view, {pivot, dx: scaledTurn(dx, speed), dy: scaledTurn(dy, speed), height: view.height, style: style(), upright, modelUp: modelUp()}));
    },
    pan(dx, dy) { return apply(view => panStep(view, {dx, dy})); },
    // `at`: client coordinates, or null for the view centre.
    zoom(factor, at = null) {
      const {left, top} = size();
      const controls = parts()?.controls;
      factor = scaledZoom(factor, zoomSpeed());
      return apply(view => zoomStep(view, {factor, at: at ? {x: at.x - left, y: at.y - top} : null,
        minZoom: controls?.minZoom ?? 0, maxZoom: controls?.maxZoom ?? Infinity, minDistance: controls?.minDistance ?? 0, maxDistance: controls?.maxDistance ?? Infinity}));
    },
    roll(dx) { const speed = orbitSpeed(); return apply(view => rollStep(view, {dx: scaledTurn(dx, speed), height: view.height})); },
    // Card NV1b: a touch twist of `angle` radians (screen clockwise positive) rolls the model with the fingers.
    twist(angle) { const speed = orbitSpeed(); return apply(view => rollStep(view, {twist: scaledTurn(angle, speed)})); },
    // Hold the canvas box for a drag (its start), and let it go (its end).
    holdSize() { held = measure(); return held; },
    releaseSize() { held = null; },
    // The camera's up, and putting one on the camera with the controls kept in step. Persp./Ortho switches to the other
    // camera, which keeps its own up: the lab carries the roll across (UX5-AS1-NV1a stack-top review, Minor 4).
    up() { return parts()?.camera.up.toArray() || null; },
    setUp,
    // Card NV1a (5): a standard view or Default view restores the model's up (view-cube-axes: the orientation's U).
    restoreUp: () => setUp(modelUp()),
    // view-cube-axes: put a pose on the camera (camera-moves.js viewFor, poseFrom: position, target, up and the rotation
    // after the look-at), as write does.
    place: pose => write(pose),
    // Card NV2 (item 4): the empty-space pivot at a client point, at `depthPoint`'s depth.
    spaceAt(clientX, clientY, depthPoint) {
      const view = read();
      if (!view) return null;
      const {left, top} = size();
      return spaceUnderPointer(view, {x: clientX - left, y: clientY - top}, depthPoint);
    },
    // Where a world point shows, in client px.
    project(point) {
      const view = read();
      if (!view || !finite3(point)) return null;
      const screen = projectPoint(view, point);
      if (!screen) return null;
      const {left, top} = size();
      return {x: screen.x + left, y: screen.y + top, depth: screen.depth};
    },
  };
}
