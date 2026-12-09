// Card UX3: the view pill V1 and the phone view sheet (DECISIONS "UI pass 2": round 1 items 3 and 4, round 2 8A to 12A,
// round 3 item 6 and 7A, group 3 accepted V1, big alignment round 5A, 6C, 8A, 9A, gaps round 7A to 11A, clickable review
// 4A and 8A, item 8 of the clickable page).
//
// At rest a 40 px cluster bottom right: zoom in, zoom out, a hairline and View. View grows the list upward out of the
// cluster (the zoom buttons stay put) and becomes the collapse chevron. The list holds every view command, top down:
// Names; the six views; Default, Normal, Fit all, Fit selected, Reset, Full screen; Persp. or Ortho, See-through. Names
// widens the open list to about 66 px with a short caption under every icon. The open state and Names are remembered.
// The pill is persistent: it is not on the close layer (dismiss.js), so Escape, an outside press or another surface
// opening leave it. On a phone (760 px and below since PL1, row.js PHONE_MAX) the cluster is View alone and opens the view sheet, which stays open
// until collapsed.
//
// Also here: the view glide (createViewGlide), which reads a command's destination by running its jump with drawing
// suppressed, puts the camera back, then glides there through UX1's moveCamera.
import {viewerTimers} from './lifecycle.js';
import {glyph} from './row-glyphs.js';
import {ariaChord, PHONE_QUERY} from './row.js';
import {cameraPose, easeInOut, easeOut, interpolatePose, MOTION_MS, moveCamera, reducedMotion as systemReducedMotion, runningMove} from './camera-moves.js';
import {readViewNames, readViewPillOpen, saveViewNames, saveViewPillOpen} from './preferences.js';

// The list, top down (null is a separator). `action` is the lab action the button runs (the one its key runs); `keys` is
// that key for the hover text. The Names toggle has no action: it is the pill's own setting.
export const VIEW_ITEMS = Object.freeze([
  {key: 'names', id: 'view-names', short: 'Names', full: 'Show names', glyph: 'viewNames'},
  null,
  {key: 'front', id: 'view-front', action: 'view-front', short: 'Front', full: 'Front', glyph: 'viewFront', keys: 'Shift+1'},
  {key: 'back', id: 'view-back', action: 'view-rear', short: 'Back', full: 'Back', glyph: 'viewBack', keys: 'Shift+2'},
  {key: 'top', id: 'view-top', action: 'view-top', short: 'Top', full: 'Top', glyph: 'viewTop', keys: 'Shift+5'},
  {key: 'bottom', id: 'view-bottom', action: 'view-bottom', short: 'Bottom', full: 'Bottom', glyph: 'viewBottom', keys: 'Shift+6'},
  {key: 'left', id: 'view-left', action: 'view-left', short: 'Left', full: 'Left', glyph: 'viewLeft', keys: 'Shift+3'},
  {key: 'right', id: 'view-right', action: 'view-right', short: 'Right', full: 'Right', glyph: 'viewRight', keys: 'Shift+4'},
  null,
  {key: 'default', id: 'view-default', action: 'view-default', short: 'Default', full: 'Default view', glyph: 'viewDefault', keys: 'Shift+7'},
  {key: 'normal', id: 'view-normal', action: 'normal-to', short: 'Normal', full: 'Normal to', glyph: 'normal', keys: 'N'},
  {key: 'fit', id: 'view-fit', action: 'fit', short: 'Fit all', full: 'Fit all', glyph: 'fit', keys: 'F'},
  {key: 'fit-selected', id: 'view-fit-selected', action: 'zoom-selected', short: 'Fit selected', full: 'Fit selected', glyph: 'zoomSel', keys: 'Shift+F'},
  {key: 'reset', id: 'view-reset', action: 'reset-inspection', short: 'Reset', full: 'Reset inspection', glyph: 'resetView'},
  // Card 2.60 (B9-4): the chord as `fit` has F: "Full screen (⌘⇧F)" on a Mac, "Full screen (Ctrl+Shift+F)" on Windows.
  {key: 'fullscreen', id: 'view-fullscreen', action: 'fullscreen', short: 'Full screen', full: 'Full screen', glyph: 'fullscreen', keys: 'Cmd+Shift+F'},
  null,
  {key: 'projection', id: 'view-projection', action: 'projection', short: 'Ortho', full: 'Switch to Perspective', glyph: 'ortho'},
  {key: 'see-through', id: 'view-see-through', action: 'see-through', short: 'See-through', full: 'See-through', glyph: 'seeThrough', keys: 'T'},
  null,
]);
// The cluster under the list: zoom in, zoom out, a hairline, then View (the collapse chevron while open).
export const ZOOM_ITEMS = Object.freeze([
  {key: 'zoom-in', id: 'view-zoom-in', action: 'zoom-in', full: 'Zoom in', glyph: 'zoomIn', keys: 'Shift+Z'},
  {key: 'zoom-out', id: 'view-zoom-out', action: 'zoom-out', full: 'Zoom out', glyph: 'zoomOut', keys: 'Z'},
]);
// The phone view sheet's grid: the list without Names and its separator (and without the trailing separator); no zoom.
export const SHEET_ITEMS = Object.freeze(VIEW_ITEMS.slice(2, -1));
export const sheetId = key => `view-sheet-${key}`;

// The list buttons whose disabled reason main.js supplies (their action's own reason).
export const REASON_KEYS = Object.freeze(['default', 'normal', 'fit', 'fit-selected']);

// What the pill and the sheet show. One open state for desktop and phone (8A): on a phone it opens the sheet, otherwise
// the list. The toggle is View at rest and the collapse chevron while open (pressed).
export function pillView({open = false, names = true, phone = false} = {}) {
  const listOpen = Boolean(open) && !phone;
  return {listOpen, sheetOpen: Boolean(open) && Boolean(phone), names: Boolean(names),
    toggle: {label: listOpen ? 'Collapse' : 'View', glyph: listOpen ? 'chevDown' : 'view', pressed: Boolean(open)},
    namesTip: names ? 'Hide names' : 'Show names'};
}

// The view pill's transition ends that change its size or place (UX3 stack-top review, Minor 4): the list's grow, the
// Names button's widening (every button widens together; one end stands for all) and the pill's move with the side card.
export function pillTransitionEnds(event, {pill, list} = {}) {
  const target = event?.target, property = event?.propertyName;
  if (!target) return false;
  if (target === list) return property === 'grid-template-rows';
  if (target === pill) return property === 'right';
  return target.dataset?.viewKey === 'names' && property === 'width';
}

// Persp./Ortho shows the current projection; its hover names the switch (gaps 7A).
export function projectionView(ortho = true) {
  return ortho ? {short: 'Ortho', full: 'Switch to Perspective', glyph: 'ortho'} : {short: 'Persp.', full: 'Switch to Orthographic', glyph: 'persp'};
}

// A list too tall for the stage scrolls; it fades at the edge that has more (item 8). Pure: from the scroll metrics.
export function fadeState({open = true, scrollTop = 0, scrollHeight = 0, clientHeight = 0} = {}) {
  const more = Boolean(open) && scrollHeight > clientHeight + 1;
  return {above: more && scrollTop > 1, below: more && scrollTop + clientHeight < scrollHeight - 1};
}

// ---------------------------------------------------------------------------------------------------------------------
// The view glide
// ---------------------------------------------------------------------------------------------------------------------

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

// The camera's whole state: the pose (position, target, zoom) plus what a straight glide does not carry (the rotation, the
// up and the camera's own zoom and target fields), so a destination can be put back exactly.
export function captureCamera(viewer) {
  const camera = viewer.camera?.getCamera?.() || null;
  const own = viewer.camera?.target;
  return {...cameraPose(viewer),
    quaternion: camera?.quaternion?.toArray ? camera.quaternion.toArray() : null,
    up: camera?.up?.toArray ? camera.up.toArray() : null,
    rawZoom: Number.isFinite(camera?.zoom) ? camera.zoom : null,
    ownTarget: own?.toArray ? {ref: own, value: own.toArray()} : null};
}

// Put a captured state back without drawing (the caller suppresses drawing or draws once after).
export function restoreCamera(viewer, state) {
  if (!state) return;
  if (state.ownTarget && viewer.camera) {
    viewer.camera.target = state.ownTarget.ref;
    state.ownTarget.ref.set?.(...state.ownTarget.value);
  }
  if (finite3(state.target)) viewer.setCameraTarget(state.target, false);
  const camera = viewer.camera?.getCamera?.() || null;
  if (camera?.position?.set && finite3(state.position)) {
    camera.position.set(...state.position);
    if (state.up && camera.up?.set) camera.up.set(...state.up);
    if (state.quaternion && camera.quaternion?.set) camera.quaternion.set(...state.quaternion);
    if (Number.isFinite(state.rawZoom)) camera.zoom = state.rawZoom;
    camera.updateProjectionMatrix?.();
    camera.updateMatrixWorld?.();
    return;
  }
  if (finite3(state.position)) viewer.setCameraPosition(state.position, false, false);
  if (Number.isFinite(state.zoom)) viewer.setCameraZoom(state.zoom, false);
}

// The screen's up for a camera rotation (the quaternion [x, y, z, w] applied to +Y).
export function screenUp(q) {
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return null;
  const [x, y, z, w] = q;
  return [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
}

// Quaternions [x, y, z, w]: the shortest slerp, and a vector turned by one.
export function slerpQuaternion(a, b, t) {
  let [bx, by, bz, bw] = b;
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let wa, wb;
  if (cos > 1 - 1e-9) { wa = 1 - t; wb = t; }
  else { const angle = Math.acos(Math.min(1, cos)), sin = Math.sin(angle); wa = Math.sin((1 - t) * angle) / sin; wb = Math.sin(t * angle) / sin; }
  const q = [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
  const length = Math.hypot(...q) || 1;
  return q.map(value => value / length);
}
export function rotateByQuaternion([x, y, z, w], v) {
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}
const quaternion4 = q => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite);

// The glide's pose at t (0 to 1): the view centre moves straight and the distance and zoom move between their ends, as
// UX1's interpolatePose does; the camera's rotation turns on the shortest slerp from the start's to the end's, and the
// camera sits on its own back axis, so the view direction and the roll turn together and never pass through a
// degenerate look-at (Back to Top rolls half a turn smoothly). Without rotations it is UX1's straight glide.
export function glidePose(start, end, t, {ease = easeInOut} = {}) {
  const pose = interpolatePose(start, end, t, {ease});
  if (!quaternion4(start.quaternion) || !quaternion4(end.quaternion)) return pose;
  const k = ease(Math.max(0, Math.min(1, t)));
  const q = t >= 1 ? [...end.quaternion] : slerpQuaternion(start.quaternion, end.quaternion, k);
  const distance = Math.hypot(...pose.position.map((value, index) => value - pose.target[index]));
  const back = rotateByQuaternion(q, [0, 0, 1]);
  return {...pose, quaternion: q, position: t >= 1 ? [...end.position] : pose.target.map((value, index) => value + back[index] * distance)};
}

const near = (a, b) => (a == null && b == null) || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) < 1e-9))
  || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9);
export const sameCamera = (a, b) => ['position', 'target', 'zoom', 'quaternion', 'up'].every(key => near(a?.[key], b?.[key]));

// The views, Default, Fit all, Fit selected, Normal to and the zoom buttons glide (9A, 11A). `glide(jump, {kind})` runs
// the command's own jump with drawing suppressed, reads where the camera ends, puts it back, then glides there in
// MOTION_MS through moveCamera; the end is put exactly (rotation included). With Smooth camera moves off or reduced motion
// on (`smooth()`, `reduced()`), moveCamera applies the end at once. A second glide cancels the first and starts from where
// the camera is (no queue). Every drawn frame runs the viewer's own after-render (pins, tags, legs, marks). Returns the
// jump's result (false: nothing to do).
export function createViewGlide({viewer, smooth = () => true, reduced = systemReducedMotion, ms = MOTION_MS, onDone = null,
  raf = globalThis.requestAnimationFrame?.bind(globalThis), caf = globalThis.cancelAnimationFrame?.bind(globalThis),
  now = () => globalThis.performance?.now?.() ?? Date.now()} = {}) {
  let handle = null;
  let pending = null;
  let frames = [];

  function quietly(fn) {
    const own = Object.prototype.hasOwnProperty.call(viewer, 'update');
    const real = viewer.update;
    viewer.update = () => {};
    try { return fn(); } finally { if (own) viewer.update = real; else delete viewer.update; }
  }

  // What moveCamera drives: the viewer's setters with their own draws suppressed, so each frame draws once (its
  // update(true, false)), not once per setter.
  const drawer = {
    getCameraPosition: () => viewer.getCameraPosition(),
    getCameraTarget: () => viewer.getCameraTarget(),
    getCameraZoom: () => viewer.getCameraZoom(),
    setCameraTarget: (...args) => quietly(() => viewer.setCameraTarget(...args)),
    setCameraPosition: (...args) => quietly(() => viewer.setCameraPosition(...args)),
    // A perspective camera's zoom is its distance, which the glided position already carries; three-cad-viewer measures
    // that distance from its camera's own target (not always the view centre), so setting it too would pull the path.
    setCameraZoom: (...args) => {
      if (viewer.camera?.getCamera?.()?.isPerspectiveCamera) return;
      quietly(() => viewer.setCameraZoom(...args));
    },
    update: (...args) => { orientFrame(); viewer.update(...args); },
  };

  function cancel() {
    handle?.cancel();
    handle = null;
    pending = null;
    orient = null;
  }

  // Coordinator fix 2: the roll turns with the glide (glidePose: one slerp of the rotation, the camera on its back axis);
  // the last frame is the end exactly (rotation and up), so nothing jumps when the glide ends. Set just before each frame
  // draws, after the setters' own control updates.
  let orient = null;
  function orientFrame() {
    if (!orient) return;
    const camera = viewer.camera?.getCamera?.();
    if (!camera) return;
    const {start, end, t} = orient;
    if (t >= 1) {
      if (finite3(end.position) && camera.position?.set) camera.position.set(...end.position);
      if (end.quaternion && camera.quaternion?.set) camera.quaternion.set(...end.quaternion);
      if (end.up && camera.up?.set) camera.up.set(...end.up);
      if (Number.isFinite(end.rawZoom) && !camera.isPerspectiveCamera) { camera.zoom = end.rawZoom; camera.updateProjectionMatrix?.(); }
      camera.updateMatrixWorld?.();
      return;
    }
    // The frame's rotation (the controls' own look-at in the setters used the camera's up; the slerp wins for the draw).
    const pose = orient.pose;
    if (!pose?.quaternion || !camera.quaternion?.set) return;
    if (finite3(pose.position) && camera.position?.set) camera.position.set(...pose.position);
    camera.quaternion.set(...pose.quaternion);
    camera.updateMatrixWorld?.();
  }

  // A glide that takes over from a running one (a held Z or Shift+Z repeats every ~30 to 80 ms; a view pressed mid-glide)
  // starts from where the camera is at speed and eases out, so a held key zooms steadily and ends without a lurch
  // (UX3 stack-top review, Major 2). A glide from rest eases in and out.
  // Waves 1 to 5 review, Minor 10: a glide that interrupts another camera move (PN1's pin turn, running on the viewer, or
  // one its caller stopped just before: `takingOver`) starts at speed too.
  function glide(jump, {kind = 'view', takingOver: interrupts = false} = {}) {
    const takingOver = Boolean(handle?.running) || Boolean(runningMove(viewer)?.running) || Boolean(interrupts);
    cancel();
    const start = captureCamera(viewer);
    let end = null;
    let result;
    quietly(() => {
      try { result = jump(); } finally { end = captureCamera(viewer); restoreCamera(viewer, start); }
    });
    if (result === false) return false;
    if (sameCamera(start, end)) return result ?? true;
    const ease = takingOver ? easeOut : easeInOut;
    const record = {kind, end, startedAt: now(), frames: [], ease: takingOver ? 'out' : 'in-out'};
    pending = record;
    frames = record.frames;
    orient = {start, end, t: 0};
    const state = orient;
    // Owned by the viewer (not the wrapper), so this glide and PN1's pin turn cancel each other (moveCamera, one move at
    // a time).
    handle = moveCamera(drawer, {owner: viewer, from: start, to: end, ms, smooth: smooth(), reducedMotion: reduced(), raf, caf, now,
      poseAt: t => { state.t = t; state.pose = glidePose(start, end, t, {ease}); return state.pose; },
      onFrame: t => record.frames.push({at: now(), t}),
      onDone: () => {
        // The last frame already drew the end exactly; put the camera's own fields (its target) back as the jump left them.
        quietly(() => restoreCamera(viewer, end));
        if (pending === record) { pending = null; handle = null; orient = null; }
        onDone?.(record);
      }});
    return result ?? true;
  }

  return {
    glide,
    cancel,
    get running() { return Boolean(handle?.running); },
    // The destination of the running glide (a repeated zoom key builds on it rather than on a mid-glide zoom).
    // Null once the glide ended or was cancelled (by a pin turn too).
    get pending() { return pending && handle?.running ? {kind: pending.kind, end: pending.end} : null; },
    // The last glide's frame times, for the live checks.
    get frames() { return frames.slice(); },
    // The last glide's easing ('out' when it took over from a running move, 'in-out' from rest), for the checks.
    get ease() { return pending?.ease || null; },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The DOM
// ---------------------------------------------------------------------------------------------------------------------

// `runAction(action, {source, button})` runs a lab action. `bound` holds the ids main.js already binds through
// ACTION_BUTTONS (their click runs the action there); the pill binds the rest. `phone` is the phone query (row.js PHONE_QUERY). `onChange`
// runs after the pill or the sheet opens, closes or changes size (covers moved).
// TX1 review 2 m5: while the view sheet slides shut (180 ms), its height stays on the stage until the slide ends, so a
// Measure sheet stacked on it (and the pill, the cube, the Issues button) do not drop under the sliding sheet. Only a
// close from an open height waits, and only with motion on.
export const holdSheetHeight = ({previous = '', next = '0px', motion = true} = {}) =>
  Boolean(motion && next === '0px' && previous && previous !== '0px');
export const SHEET_HOLD_MAX_MS = 400;

// Card 2.62 (B9-17): `isMac` is a boolean or a getter (main.js's macKeys(), the Keyboard setting); the buttons'
// aria-keyshortcuts follow it on every sync.
const macOf = isMac => Boolean(typeof isMac === 'function' ? isMac() : isMac);

export function createViewPill({doc = document, storage = null, runAction = () => {}, bound = new Set(), onChange = () => {},
  phone = globalThis.matchMedia?.(PHONE_QUERY), Observer = globalThis.ResizeObserver, isMac = false} = {}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(doc);
  const $ = selector => doc.querySelector(selector);
  const pill = $('#view-pill');
  const list = $('#view-list');
  const inner = $('#view-list-in');
  const toggle = $('#view-pill-toggle');
  const zooms = $('#view-zoom');
  const sheet = $('#view-sheet');
  const grid = $('#view-sheet-grid');
  const sheetClose = $('#view-sheet-close');
  const stage = pill?.closest('.lab-stage') || $('.lab-stage');

  let open = readViewPillOpen(storage);
  let names = readViewNames(storage);
  let facts = {ortho: true, seeThrough: false, fullscreen: false, reasons: {}};

  // Card 2.62: the buttons with a chord and the chord, for aria-keyshortcuts in the Keyboard setting's names.
  const keyed = [];
  const button = (item, {caption = true, tipPos = 'left', idOf = entry => entry.id} = {}) => {
    const element = doc.createElement('button');
    element.type = 'button';
    element.id = idOf(item);
    element.className = 'btn btn-ghost is-frame x-vbtn';
    element.dataset.viewKey = item.key;
    element.setAttribute('aria-label', item.full);
    if (tipPos) {
      element.dataset.tip = item.full;
      element.dataset.tipPos = tipPos;
      if (item.keys) element.dataset.tipKeys = item.keys;
    }
    // Card 2.60 fix round: in ARIA's key names and this system's chord (Meta+Shift+F on a Mac, Control+Shift+F on Windows).
    if (item.keys) { keyed.push([element, item.keys]); element.setAttribute('aria-keyshortcuts', ariaChord(item.keys, macOf(isMac))); }
    element.innerHTML = `<span class="x-vglyph">${glyph(item.glyph, 16)}</span>${caption ? '<span class="pill-label x-vcap"></span>' : ''}`;
    const cap = element.querySelector('.x-vcap');
    if (cap) cap.textContent = item.short;
    return element;
  };
  const separator = className => { const line = doc.createElement('span'); line.className = className; line.setAttribute('aria-hidden', 'true'); return line; };

  inner?.replaceChildren(...VIEW_ITEMS.map(item => item ? button(item) : separator('x-vsep')));
  zooms?.replaceChildren(...ZOOM_ITEMS.map(item => {
    const element = button(item, {caption: false});
    element.classList.add('icon-btn', 'x-vzoom');
    return element;
  }));
  // The sheet's buttons are always captioned: no hover text.
  grid?.replaceChildren(...SHEET_ITEMS.map(item => item ? button(item, {tipPos: null, idOf: entry => sheetId(entry.key)}) : separator('x-vsheet-sep')));
  if (sheetClose) sheetClose.innerHTML = glyph('chevDown', 16);

  const listButtons = key => [inner?.querySelector(`[data-view-key="${key}"]`), grid?.querySelector(`[data-view-key="${key}"]`)].filter(Boolean);
  const itemFor = key => VIEW_ITEMS.find(item => item?.key === key) || ZOOM_ITEMS.find(item => item.key === key);

  // Clicks: Names is the pill's own; the rest run their action (main.js already binds the ACTION_BUTTONS ids). The sheet
  // runs them as 'sheet' so a dead one says why on the notice line (its desktop twin is out of sight).
  pill?.addEventListener('click', event => {
    const target = event.target.closest?.('[data-view-key]');
    if (!target || !pill.contains(target)) return;
    if (target.dataset.viewKey === 'names') { setNames(!names); return; }
    if (bound.has(target.id)) return;
    const item = itemFor(target.dataset.viewKey);
    if (item?.action) runAction(item.action, {source: 'button', button: target});
  });
  grid?.addEventListener('click', event => {
    const target = event.target.closest?.('[data-view-key]');
    if (!target) return;
    const item = itemFor(target.dataset.viewKey);
    if (item?.action) runAction(item.action, {source: 'sheet', button: target});
  });
  toggle?.addEventListener('click', () => setOpen(!open));
  sheetClose?.addEventListener('click', () => setOpen(false));

  const isPhone = () => Boolean(phone?.matches);

  // `remember: false`: a close the user did not ask for (the phone's one sheet at a time) leaves the remembered state as it
  // was (waves 1 to 5 review, Minor 6: 8A's one remembered state is shared by desktop and phone).
  function setOpen(next, {remember = true} = {}) {
    open = remember ? saveViewPillOpen(storage, next) : Boolean(next);
    render();
  }
  function setNames(next) {
    names = saveViewNames(storage, next);
    render();
  }

  function fade() {
    if (!inner || !pill) return;
    const view = pillView({open, names, phone: isPhone()});
    const state = fadeState({open: view.listOpen, scrollTop: inner.scrollTop, scrollHeight: inner.scrollHeight, clientHeight: inner.clientHeight});
    inner.classList.toggle('x-more-above', state.above);
    inner.classList.toggle('x-more-below', state.below);
  }

  // The sheet's height on the stage, for UX5's Issues button and the risen pill and cube (0 while it is closed).
  let sheetHeight = '';
  let holding = null;
  function applySheetHeight(value) {
    if (holding) { clearTimeout(holding); holding = null; }
    sheetHeight = value;
    stage.style.setProperty('--x-vsheet-h', value);
    onChange();
  }
  function exposeSheet() {
    if (!stage) return;
    const view = pillView({open, names, phone: isPhone()});
    const value = `${view.sheetOpen && sheet ? Math.ceil(sheet.offsetHeight) : 0}px`;
    if (value === sheetHeight) { if (holding) { clearTimeout(holding); holding = null; } return; }
    if (holding) return;
    if (holdSheetHeight({previous: sheetHeight, next: value, motion: !systemReducedMotion()})) {
      // The slide's transitionend applies it (below); the timer is the guard if no transition runs.
      holding = setTimeout(() => { holding = null; if (!pillView({open, names, phone: isPhone()}).sheetOpen) applySheetHeight('0px'); else exposeSheet(); }, SHEET_HOLD_MAX_MS);
      return;
    }
    applySheetHeight(value);
  }

  function renderFacts() {
    // Card 2.62: the chords in this Keyboard setting's names (a change shows at the next sync; main.js syncs on it).
    const mac = macOf(isMac);
    for (const [element, keys] of keyed) {
      const chord = ariaChord(keys, mac);
      if (element.getAttribute('aria-keyshortcuts') !== chord) element.setAttribute('aria-keyshortcuts', chord);
    }
    const projection = projectionView(facts.ortho);
    for (const element of listButtons('projection')) {
      // Only a change of projection redraws the glyph (UX3 stack-top review, Minor 5: every sync rebuilt it). The cache is
      // data-projection-glyph, never data-glyph: row.js fills every [data-glyph] with a bare glyph, which would drop the
      // .x-vglyph span (UX3 review follow-up), and the span is never stripped now (waves 1 to 5 review, Minor 11: the old
      // rebuild branch could not run).
      if (element.dataset.projectionGlyph === projection.glyph) continue;
      const icon = element.querySelector('.x-vglyph');
      element.dataset.projectionGlyph = projection.glyph;
      element.dataset.tip = projection.full;
      element.setAttribute('aria-label', projection.full);
      if (icon) icon.innerHTML = glyph(projection.glyph, 16);
      const cap = element.querySelector('.x-vcap');
      if (cap && cap.textContent !== projection.short) cap.textContent = projection.short;
    }
    for (const [key, on] of [['see-through', facts.seeThrough], ['fullscreen', facts.fullscreen]]) {
      for (const element of listButtons(key)) {
        element.setAttribute('aria-pressed', String(Boolean(on)));
        element.classList.toggle('s-selected', Boolean(on));
      }
    }
    for (const key of REASON_KEYS) {
      // Card TX1: `true` is a dead command with no reason (gap 31: its fix is obvious); a string is its reason.
      const dead = Boolean(facts.reasons?.[key]);
      const reason = typeof facts.reasons?.[key] === 'string' ? facts.reasons[key] : '';
      for (const element of listButtons(key)) {
        if (dead) { element.setAttribute('aria-disabled', 'true'); if (reason) element.dataset.reason = reason; else delete element.dataset.reason; }
        else { element.removeAttribute('aria-disabled'); delete element.dataset.reason; }
        element.setAttribute('aria-description', reason);
      }
    }
  }

  function render() {
    const view = pillView({open, names, phone: isPhone()});
    // Phone: the open sheet has its own collapse chevron; the View button under it hides (UX3 stack-top review, Minor
    // 10: it floated over the sheet). Focus follows: to the sheet's chevron on opening, back to View on collapsing.
    const toggleHad = Boolean(toggle) && doc.activeElement === toggle;
    const closeHad = Boolean(sheetClose) && doc.activeElement === sheetClose;
    pill?.classList.toggle('x-sheet-open', view.sheetOpen);
    pill?.classList.toggle('open', view.listOpen);
    pill?.classList.toggle('names', view.names);
    if (list) {
      list.inert = !view.listOpen;
      list.setAttribute('aria-hidden', String(!view.listOpen));
    }
    if (toggle) {
      toggle.setAttribute('aria-expanded', String(Boolean(open)));
      toggle.setAttribute('aria-controls', isPhone() ? 'view-sheet' : 'view-list');
      toggle.setAttribute('aria-label', view.toggle.label);
      toggle.dataset.tip = view.toggle.label;
      toggle.classList.toggle('s-selected', view.toggle.pressed);
      if (toggle.dataset.glyph !== view.toggle.glyph) { toggle.dataset.glyph = view.toggle.glyph; toggle.innerHTML = glyph(view.toggle.glyph, 16); }
    }
    for (const element of listButtons('names')) {
      element.setAttribute('aria-pressed', String(view.names));
      element.classList.toggle('s-selected', view.names);
      element.dataset.tip = view.namesTip;
      element.setAttribute('aria-label', view.namesTip);
    }
    if (sheet) {
      sheet.classList.toggle('open', view.sheetOpen);
      sheet.setAttribute('aria-hidden', String(!view.sheetOpen));
      sheet.inert = !view.sheetOpen;
    }
    renderFacts();
    exposeSheet();
    fade();
    if (view.sheetOpen && toggleHad) sheetClose?.focus?.({preventScroll: true});
    else if (!view.sheetOpen && closeHad) toggle?.focus?.({preventScroll: true});
    onChange();
  }

  inner?.addEventListener('scroll', fade, {passive: true});
  // The grow (180 ms) and the names widening (120 ms) change the scroll metrics as they run: fade again at their ends.
  // transitionend bubbles from every button and fires once per property: only the grow, the Names button's widening (one
  // stands for all) and the move with the side card count (UX3 stack-top review, Minor 4: a relayout storm).
  pill?.addEventListener('transitionend', event => { if (pillTransitionEnds(event, {pill, list})) { fade(); onChange(); } });
  sheet?.addEventListener('transitionend', event => {
    if (event.target !== sheet || event.propertyName !== 'transform') return;
    // TX1 review 2 m5: the slide shut has ended; the held height goes now.
    if (holding && !pillView({open, names, phone: isPhone()}).sheetOpen) { applySheetHeight('0px'); return; }
    onChange();
  });
  if (typeof Observer === 'function') {
    const observer = new Observer(() => { fade(); exposeSheet(); });
    for (const element of [inner, pill, sheet, stage].filter(Boolean)) observer.observe(element);
  }
  // Crossing the phone breakpoint moves the one open state between the list and the sheet (8A).
  phone?.addEventListener?.('change', () => render());
  render();

  return {
    render,
    fade,
    setOpen,
    setNames,
    // main.js: the projection, See-through, full screen and the dead buttons' reasons.
    sync(next = {}) {
      facts = {...facts, ...next, reasons: {...(next.reasons || facts.reasons)}};
      renderFacts();
    },
    // The buttons that can be dead with a reason (for the row's reason tooltip).
    reasonButtons: () => REASON_KEYS.flatMap(key => listButtons(key).filter(element => inner?.contains(element))),
    get state() {
      const view = pillView({open, names, phone: isPhone()});
      return {open, names, listOpen: view.listOpen, sheetOpen: view.sheetOpen, phone: isPhone()};
    },
  };
}
