// Live presence (add-live-presence design D12; spec live-cursors "The 3D viewer reports where the pointer is on the
// model"): the host's `pointer` event. What is under the pointer comes from the GPU id buffer at the pointer, the read
// hover-controller.js's id pick makes for the hover. A report goes out at most once a displayed frame, never while a
// button is held or the camera moves, once more when that quiet ends, and once as null when the pointer leaves the
// model or moves onto a control drawn over it. While no host listens nothing is scheduled and nothing is read, so a
// viewer without the feature is unchanged.

/** Over the canvas but between parts, the pointer counts as off the model only after this long (Gate M6 review 5): a
 * sweep across an assembly's gaps does not make the others' marker blink out. Leaving the canvas is said at once. */
export const BACKGROUND_GRACE_MS = 150;

const round = value => Math.round(value * 1000) / 1000;
const finitePoint = point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite);
const roundPoint = point => point.map(round);

// The report for an id-buffer hit ({entity: {partId, kind, index}, point}), or null for none. `frame` is the hit part's
// frame (part-frames.js), null when the scene has no group for it. Points are millimetres, to the micrometre. While a
// view is on screen (`viewing`: the model's index of faces and edges is still being made) only the model point goes out.
export function pointerReport({hit = null, generation = null, viewing = false, frame = null} = {}) {
  if (!hit?.entity || !finitePoint(hit.point)) return null;
  const model = frame ? frame.toModel(hit.point) : hit.point;
  if (!finitePoint(model)) return null;
  const pointMm = roundPoint(model);
  if (viewing) return {partId: null, entity: null, pointLocalMm: null, pointMm, generation: null};
  const local = frame ? frame.toLocal(hit.point) : null;
  const {partId, kind, index} = hit.entity;
  return {partId, entity: kind && Number.isInteger(index) ? {kind, index} : null, pointLocalMm: finitePoint(local) ? roundPoint(local) : null,
    pointMm, generation: generation ?? null};
}

const samePoint = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.every((value, index) => value === b[index]));

// Two reports that say the same thing: nothing new to send.
export function samePointerReport(a, b) {
  if (a === null || b === null) return a === b;
  return a.partId === b.partId && a.generation === b.generation && a.entity?.kind === b.entity?.kind && a.entity?.index === b.entity?.index
    && samePoint(a.pointMm, b.pointMm) && samePoint(a.pointLocalMm, b.pointLocalMm);
}

// The pacing. `frame`/`cancelFrame`: the viewer's animation frames. `quiet()`: a button is held or the camera moves (the
// frame then waits for the next one, so the report that follows the quiet reads where the pointer ends up). `read()`:
// the report now. `overCanvas()`: the pointer is over the canvas, so a null read is the background between parts, said
// only after BACKGROUND_GRACE_MS (`setTimer`/`clearTimer`). `emit(report)`: to the host. Starts inactive:
// `setActive(true)` once a host listens.
export function createPointerReporter({frame, cancelFrame, quiet = () => false, read, emit, overCanvas = () => false,
  setTimer = setTimeout, clearTimer = clearTimeout, report = error => (globalThis.reportError || console.error)(error)}) {
  let active = false;
  let handle = 0;
  // What the host last heard: null, as nothing was under the pointer before anyone listened.
  let last = null;
  let failed = false;
  // The background grace: its timer, and whether it has run out for the null now read.
  let grace = 0;
  let graceOver = false;
  const endGrace = () => {
    if (grace) clearTimer(grace);
    grace = 0;
    graceOver = false;
  };
  function schedule() {
    if (active && !handle) handle = frame(run);
  }
  function run() {
    handle = 0;
    if (!active) return;
    if (quiet()) { handle = frame(run); return; }
    let next = null;
    try { next = read(); } catch (error) {
      // Reported once; the pointer then reads as off the model, and the viewer goes on.
      if (!failed) { failed = true; report(error); }
    }
    if (next === null && last !== null && overCanvas() && !graceOver) {
      if (!grace) grace = setTimer(() => { grace = 0; graceOver = true; schedule(); }, BACKGROUND_GRACE_MS);
      return;
    }
    endGrace();
    if (samePointerReport(last, next)) return;
    last = next;
    emit(next);
  }
  return {
    get active() { return active; },
    setActive(on) {
      active = Boolean(on);
      if (active) return;
      if (handle) cancelFrame(handle);
      handle = 0;
      endGrace();
      last = null;
    },
    // Something the report reads changed (the pointer, a button, the camera, the model): read again on the next frame.
    schedule,
    dispose() { this.setActive(false); },
  };
}
