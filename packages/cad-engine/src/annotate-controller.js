// Annotate (card AN1, build items 3 to 8; DECISIONS "AN1 annotations on pins" rounds 1 to 4, B1 to B6): arming, the pick
// toast, the session on one pin, the pointer while drawing and erasing, Select, the session's undo, Done, Cancel and every
// other leave, the lab's one Undo step at Done, the "Turn to pin to draw" gate and which drawings show.
//
// States: off; armed with no session (the "Pick a pin to annotate" toast, drawn by the notice lane); armed with a session on
// the open pin (the drawing bar in #bars-slot). main.js hands the lab in through `lab` (see createAnnotateController) and
// asks this module: `gatesPicks` (AS1's click, hover and box path skip), `leftOrbits` (past 60 degrees a left drag orbits as
// the pill's Orbit hold), `stroking` (the Escape gesture rung), `menuOpen`, the two Escape rungs, `turnRequest(pin)` (the
// drawing turn for PN1's turnToPin), and `passThrough(key)` (a model press through an open bar menu or the dropdown starts a
// stroke).
import {canDrawAt, constrainEnd, createDrawingSession, createStroke, createStrokeArchive, DRAWING_FULL, drawingsChoiceOf, drawingsClip, drawingsMapAt,
  drawingTurnRequest, drawingVisibility, EDGE_FULL_DEG, editStroke, eraseMove, eraserRadius, FREEHAND_TOOLS, joinDrawingsMap, latestStroke,
  normalizeDrawings, planeFromView, pinStrokes, rayToPlane, restoreDrawings, simplifyPoints, strokeAt, strokeTooSmall, takesPoint, viewAngleDeg,
  withStrokes} from './drawings.js';
import {changeSettings, DEFAULT_SETTINGS, toggleMenu} from './annotate-menu.js';
import {createDrawingLayer, planeProjector} from './drawing-layer.js';
import {pinVisibility} from './pin-visibility.js';

export const ANNOTATE_ACTIONS = Object.freeze(['annotate']);
// Why a session ended: Done keeps and disarms; 'pick' keeps and goes back to the pick toast; Cancel removes the session's
// strokes. Every leave but Cancel is Done (R4-2A).
export const LEAVE_REASONS = Object.freeze(['done', 'armed', 'escape', 'measure', 'place', 'section', 'pill', 'pin', 'closed', 'phone', 'file', 'gdt', 'cancel']);
export const STATUS = Object.freeze({
  done: count => count ? `Drawing saved: ${count} stroke${count === 1 ? '' : 's'} on this pin.` : 'Annotate off.',
  cancelled: count => count ? `Discarded ${count} stroke${count === 1 ? '' : 's'}.` : 'Annotate off.',
  off: 'Annotate off.',
  phone: 'Drawing is not available on a phone.',
  draft: 'A pin draft cannot be annotated. Save it first.',
  notSaved: 'The drawing could not be saved.',
  // Card 01a (KYU-275, 6A): a pin's drawings deleted from the Annotations list.
  cleared: 'Drawings deleted.',
  // Review2 Minor 3: the store kept the strokes in memory only (a refused write); Done and Cancel say so, as GT1's lines do.
  storage: 'Browser storage is off. Drawings last until the page closes.',
});

const newStrokeId = () => globalThis.crypto?.randomUUID?.() || `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const xyz = value => value ? [value.x, value.y, value.z] : null;

// A pin marker (pin-view.js overlay state) as the visibility model's result: shown unless hidden, faded for its reasons.
export function markerVisibility(marker) {
  if (!marker || marker.hiddenReason || !marker.world) return pinVisibility({partShown: false});
  const reasons = marker.reasons || [];
  return pinVisibility({behindPart: reasons.includes('behind'), otherIssueOpen: reasons.includes('other-open'), partClear: reasons.includes('clear')});
}

// A same-model re-render (Up axis, Rotate style) keeps the view but not the drawings map (review M2, review2 Minor 4):
// the session ends first (its strokes saved, one Undo step), then `snapshot()` is taken, and the kept view carries no
// drawings, so the restore after the re-render never rewrites a pin's strokes.
export function rerenderKeep(annotate, snapshot) {
  annotate?.beforeNewModel();
  return {...snapshot(), drawings: {}};
}

// `lab` (from main.js):
//   viewer, stage, doc; loaded(); phone(); openPinId(); pins() (the saved pins); openPin(id, {turn});
//   draftOpen(); guardDraftLoss(run) (true when it asked); updateDrawings(pinId, drawings) (saved at once);
//   markers() (the pin overlay's markers); drawingsShown(); partOffset(partId); raiser(); endOtherTools() (Measure and
//   Place Pin disarm); dismiss (K1's layer); closeAnnotateDropdown(); drawingsMap(), joinDrawings(map) (no step),
//   recordDrawings(map) (one Undo step); storageDegraded() (writes refused: memory only); turn(point, direction, limitDeg,
//   onDone); ray(clientX, clientY) and
//   toScreen(point) (client px); render(); sync() (the lab's UI); setStatus(text); emit(name, detail); accent(); isMac.
export function createAnnotateController(lab) {
  const {stage, doc = globalThis.document} = lab;
  // The window and the frame scheduler (a fake lab passes its own in the unit tests).
  const win = lab.win || globalThis;
  const frame = lab.frame || (callback => globalThis.requestAnimationFrame(callback));
  let armed = false;
  let session = null; // {pinId, partId, clip, plane, model}
  let settings = DEFAULT_SETTINGS;
  let hsv = [270, 0.67, 0.75];
  let menu = null;
  let menuLayer = null;
  let widthField = '';
  let ddCustomOpen = false;
  // The selected stroke's edit a live preview left uncommitted: {colour, width} (review2 Major 1). It commits once, at the
  // control's own commit or, when that event never comes (the redraw replaced the control), at the next menu or dropdown
  // close, selection change, focus leaving the field, or the session's end.
  let pendingEdit = null;
  let gesture = null; // {kind: 'draw'|'erase', pointerId, ...}
  let pendingPin = null;
  let turnNeeded = false;
  let lastViewKey = '';
  let viewFrame = 0;
  const archive = createStrokeArchive();
  const layer = createDrawingLayer(lab.viewer, {partOffset: id => lab.partOffset(id), accent: () => lab.accent?.()});
  let bar = null;

  const pinById = id => lab.pins().find(pin => pin.id === id) || null;
  // Card 01b (KYU-275, 2A): the right to edit the file (the host's live canEdit, as the callouts'; a lab without one: yes).
  // Without it the bin, More's Discard and Clear and the Delete key on a stroke do nothing; Undo and Redo stay.
  const canEdit = () => lab.canEdit?.() !== false;
  // A status line, with the storage line while the browser refuses writes (`lab.storageDegraded()`, review2 Minor 3).
  const say = text => lab.setStatus(lab.storageDegraded?.() ? `${text} ${STATUS.storage}` : text);

  // ---- the bar's view ----
  function barView() {
    const pin = session ? pinById(session.pinId) : null;
    return {settings, hsv, menu, widthField, ddCustomOpen, turnNeeded: Boolean(session) && turnNeeded, shown: Boolean(session) && !lab.phone(),
      save: lab.drawingSave?.() || null, // Card L16 (2.10a, M6A)
      session: {canUndo: Boolean(session?.model.canUndo), canRedo: Boolean(session?.model.canRedo), sessionCount: session?.model.sessionCount || 0,
        pinCount: pin ? session.model.strokes.length : 0,
        // Card 01a (KYU-275, round 5 3A): the pin had drawings when the session began (the bin after Cancel); the right to
        // edit the file (the host's live canEdit, as the callouts').
        hadDrawings: Boolean(session?.model.initialIds?.length), canEdit: canEdit()}};
  }
  function renderBar() {
    bar?.render(barView());
    const drawing = Boolean(session) && !turnNeeded && !lab.phone();
    stage.classList.toggle('xa-drawing', drawing && !settings.erasing && settings.tool !== 'select');
    stage.classList.toggle('xa-erasing', drawing && settings.erasing);
    stage.classList.toggle('xa-annotating', Boolean(armed));
    syncMenuLayer();
  }

  // ---- the bar's menus on K1's close layer ----
  function syncMenuLayer() {
    if (!menu) { if (menuLayer?.open) menuLayer.release(); menuLayer = null; return; }
    if (menuLayer?.open) return;
    const barElement = doc.querySelector('#annotate-bar');
    menuLayer = lab.dismiss?.openLayer(doc.querySelector('#bars-notice'), {kind: 'dropdown', key: 'annotate-bar',
      opener: () => [bar?.openMenuButton].filter(Boolean),
      parts: () => [barElement?.querySelector('.xa-pop')?.parentElement].filter(Boolean),
      onClose: () => { menuLayer = null; flushPreview(); menu = null; widthField = ''; renderBar(); }}) || null;
  }
  function setMenu(key) {
    const next = toggleMenu(menu, key);
    if (next === menu) return;
    if (menuLayer?.open) menuLayer.release();
    menuLayer = null;
    menu = next;
    if (menu !== 'width') widthField = '';
    if (menu === 'width' && settings.customWidth) widthField = String(settings.width);
    renderBar();
  }
  function closeMenu(reason = 'program') {
    flushPreview();
    if (!menu) return false;
    if (menuLayer?.open) { menuLayer.close(reason); return true; }
    menu = null;
    widthField = '';
    renderBar();
    return true;
  }

  // ---- settings (session memory) ----
  // The bar's colour, width and arrow style onto the selected stroke, as one session step.
  function editSelected({colour = false, width = false, head = false, both = false} = {}) {
    const selected = session?.model.selectedId;
    const stroke = selected && session.model.strokes.find(item => item.id === selected);
    if (!stroke) return false;
    const current = settings.customOn && settings.custom ? settings.custom : settings.colour;
    const edited = editStroke(stroke, {colour: colour ? current : undefined, width: width ? settings.width : undefined,
      head: head ? settings.head : undefined, both: both ? settings.both : undefined}, newStrokeId);
    return edited ? commit(session.model.strokes.map(item => item.id === selected ? edited : item), {editedFrom: {[edited.id]: selected}}) : false;
  }
  // A preview still waiting to reach the selected stroke commits now.
  function flushPreview() {
    const fields = pendingEdit;
    pendingEdit = null;
    return fields ? editSelected(fields) : false;
  }
  function change(next) {
    if (next.type === 'custom' && next.hsv) hsv = next.hsv;
    else if (next.type === 'custom' && next.colour) hsv = bar?.hsvFor(next.colour, hsv) || hsv;
    const before = settings;
    settings = changeSettings(settings, next);
    if (next.type === 'custom' && !before.custom && settings.custom) hsv = bar?.hsvFor(settings.custom, hsv) || hsv;
    // Select: the bar's colour, width and arrow style apply to the selected stroke (one session step each).
    const selected = session?.model.selectedId;
    const fields = {colour: ['colour', 'custom'].includes(next.type), width: ['width', 'custom-width'].includes(next.type), head: next.type === 'head', both: next.type === 'both'};
    // A live preview (the width slider held, the hex field typing, the picker's keys held) changes the settings only and
    // is remembered; the selected stroke takes the edit once, when the control commits or the preview is left (review
    // Minor 6: one Undo step per edit, not per event; review2 Major 1: never lost with the control a redraw replaced).
    if (selected && Object.values(fields).some(Boolean)) {
      if (next.preview) pendingEdit = {...pendingEdit, ...Object.fromEntries(Object.entries(fields).filter(([, on]) => on))};
      else {
        const all = {...pendingEdit, ...Object.fromEntries(Object.entries(fields).filter(([, on]) => on))};
        pendingEdit = null;
        editSelected(all);
      }
    }
    if (next.type === 'tool' && next.tool !== 'select' && session) { flushPreview(); session.model.select(null); }
    renderBar();
    syncLayer();
  }

  // ---- saving: every commit writes the pin at once ----
  // `bound: false` for an erase (review Minor 1): a partial erase may add a few bytes (its pieces), and must never be refused
  // on a nearly full pin. A write the store cannot keep is reported and not committed (Minor 2).
  function write(pinId, strokes, {bound = true} = {}) {
    const pin = pinById(pinId);
    if (!pin) return false;
    const result = withStrokes(pin.drawings, strokes, bound ? {} : {limit: Infinity});
    if (!result.ok) { lab.setStatus(DRAWING_FULL); return false; }
    archive.add(result.drawings.strokes);
    if (lab.updateDrawings(pinId, result.drawings) === false) { lab.setStatus(STATUS.notSaved); return false; }
    return true;
  }
  function commit(strokes, options = {}) {
    if (!session) return false;
    if (!write(session.pinId, strokes, {bound: options.bound !== false})) return false;
    const done = session.model.commit(strokes, options);
    lab.emit('drawingcommit', {pinId: session.pinId, count: strokes.length});
    renderBar();
    syncLayer();
    return done;
  }

  // ---- arming ----
  function arm() {
    if (lab.phone()) { lab.setStatus(STATUS.phone); return false; }
    lab.endOtherTools();
    armed = true;
    lab.closeAnnotateDropdown?.();
    const open = lab.openPinId();
    if (open) startSession(open);
    lab.sync();
    renderBar();
    lab.emit('annotatearmed', {pin: open || null});
    return true;
  }
  function toggle() {
    if (armed) { leave('armed'); return; }
    // Arming with a pin draft open goes through the draft's own guard; keeping the draft leaves Annotate unarmed.
    if (lab.draftOpen() && lab.guardDraftLoss(() => arm())) return;
    arm();
  }
  function disarm() {
    armed = false;
    pendingPin = null;
    closeMenu();
    turnNeeded = false;
    lab.sync();
    renderBar();
    syncLayer();
  }

  // ---- the session ----
  // The plane is fixed now: through the pin's point, facing the view (after the turn), the camera's up in it.
  function startSession(pinId) {
    const pin = pinById(pinId);
    if (!pin || !lab.loaded()) return false;
    const camera = lab.viewer.camera?.getCamera?.();
    const offset = lab.partOffset(pin.anchor?.partId) || [0, 0, 0];
    const point = xyz(pin.position);
    const world = point.map((value, index) => value + offset[index]);
    const towardViewer = lab.towardViewer(world);
    // The screen's up (the camera's matrix Y), not camera.up, which can differ after an orbit (review Minor 9).
    const e = camera?.matrixWorld?.elements;
    const screenUp = e ? [e[4], e[5], e[6]] : camera?.up?.toArray?.() || [0, 0, 1];
    const plane = planeFromView({point, towardViewer, up: screenUp});
    if (!plane) return false;
    const strokes = pinStrokes(pin);
    archive.add(strokes);
    lab.joinDrawings(joinDrawingsMap(lab.drawingsMap(), pinId, strokes));
    session = {pinId, partId: pin.anchor?.partId, clip: drawingsClip(pin), plane, model: createDrawingSession({pinId, strokes, plane})};
    pendingPin = null;
    turnNeeded = false;
    lastViewKey = '';
    viewChanged();
    renderBar();
    syncLayer();
    lab.emit('annotatesession', {pinId, plane});
    return true;
  }

  // Card AE1 (ruling 4): a session that ends ends erasing, so the next one opens with the last drawing tool; colour, width,
  // eraser kind and the rest stay remembered.
  function endErasing() { if (settings.erasing) settings = Object.freeze({...settings, erasing: false}); }

  // Done and every leave but Cancel: the strokes are already saved; one step joins the lab's Undo when anything changed.
  function finishSession() {
    if (!session) return 0;
    cancelGesture({keep: true});
    flushPreview();
    const {pinId, model} = session;
    const count = model.sessionCount;
    if (model.changed) lab.recordDrawings(drawingsMapAt(lab.drawingsMap(), pinId, model.strokes));
    session = null;
    turnNeeded = false;
    endErasing();
    closeMenu();
    lab.emit('annotatedone', {pinId, count});
    return count;
  }
  function cancelSession() {
    if (!session) return 0;
    cancelGesture({keep: false});
    pendingEdit = null;
    const {pinId, model} = session;
    const count = model.sessionCount;
    const kept = model.withoutSession();
    if (count) write(pinId, kept);
    // Anything else the session changed (an older stroke erased) stays, as one Undo step.
    const changed = JSON.stringify(kept.map(stroke => stroke.id)) !== JSON.stringify(model.initialIds);
    if (changed) lab.recordDrawings(drawingsMapAt(lab.drawingsMap(), pinId, kept));
    session = null;
    turnNeeded = false;
    endErasing();
    closeMenu();
    lab.emit('annotatecancel', {pinId, count});
    return count;
  }

  // Leaving: Done, the armed button, Measure, Place Pin, a pill hold, the phone width, another file (strokes kept, off);
  // 'pick' (the last-but-one Escape rung, a closed pin): kept, back to the pick toast; 'cancel': the session's strokes go.
  function leave(reason = 'done') {
    if (!armed && !session) return false;
    if (reason === 'cancel') {
      const count = cancelSession();
      disarm();
      say(STATUS.cancelled(count));
      return true;
    }
    const count = finishSession();
    if (reason === 'pick' || reason === 'closed') { pendingPin = null; lab.sync(); renderBar(); syncLayer(); return true; }
    disarm();
    if (reason === 'done' || reason === 'armed' || reason === 'escape') say(STATUS.done(count));
    return true;
  }

  // A pin opened (a head, a tile, ] and [, or the pick toast): while armed, the session moves to it when its turn lands.
  function pinOpened({id, flying = false} = {}) {
    if (!armed || lab.phone()) return;
    if (session?.pinId === id) return;
    if (session) finishSession();
    pendingPin = id;
    lab.sync();
    renderBar();
    // main.js's sync (syncInspectionUi) may have started it already (the M3 line in sync): once only (review2 Minor 2).
    if (!flying && session?.pinId !== id) startSession(id);
  }
  function flightLanded({id} = {}) {
    if (armed && pendingPin && pendingPin === id) startSession(id);
  }

  // ---- the pointer ----
  const onCanvas = target => (lab.onCanvas ? lab.onCanvas(target) : Boolean(lab.viewer.ready && lab.viewer.getCanvas?.().contains(target)));
  const canDraw = () => Boolean(session) && !turnNeeded && !lab.phone();
  function worldPlane() {
    const offset = lab.partOffset(session.partId) || [0, 0, 0];
    const plane = session.plane;
    return {origin: {x: plane.origin.x + offset[0], y: plane.origin.y + offset[1], z: plane.origin.z + offset[2]}, normal: plane.normal, up: plane.up};
  }
  // Plane mm to client px and back, for the session's plane (every stroke of a session shares it; an older stroke's own
  // plane is used for its hit tests).
  function projectorFor(plane) {
    const offset = lab.partOffset(session.partId) || [0, 0, 0];
    const world = {origin: {x: plane.origin.x + offset[0], y: plane.origin.y + offset[1], z: plane.origin.z + offset[2]}, normal: plane.normal, up: plane.up};
    return {project: planeProjector(world, point => lab.toScreen(point)), unproject: screen => { const ray = lab.ray(screen[0], screen[1]); return ray ? rayToPlane(world, ray.origin, ray.direction) : null; }};
  }
  // Hit tests on a pin's strokes, each stroke through its own plane.
  function strokeProject(stroke) { return projectorFor(stroke.plane).project; }

  function onPointerDown(event) {
    if (!session) return;
    // A second finger while a finger draws: the stroke goes, and the two-finger pan and pinch take over.
    if (gesture && event.pointerType === 'touch' && gesture.pointerType === 'touch' && event.pointerId !== gesture.pointerId) { cancelGesture({keep: gesture.kind === 'erase'}); return; }
    if (gesture || event.button !== 0 || !onCanvas(event.target) || !canDraw()) return;
    if (event.pointerType === 'mouse' && (event.ctrlKey && lab.isMac)) return;
    // A press that closed a bar menu or the dropdown still draws (their layer let it through): close them now.
    if (menu) closeMenu('program');
    lab.closeAnnotateDropdown?.();
    const at = [event.clientX, event.clientY];
    if (!settings.erasing && settings.tool === 'select') { selectAt(at); return; }
    const {project, unproject} = projectorFor(session.plane);
    try { stage.setPointerCapture?.(event.pointerId); } catch { /* a synthetic press */ }
    if (settings.erasing) {
      // The view does not move during a drag: each stroke is projected once per drag (review Minor 5).
      gesture = {kind: 'erase', pointerId: event.pointerId, pointerType: event.pointerType, last: at, strokes: session.model.strokes, born: new Set(), changed: false, screens: new WeakMap()};
      eraseTo(at);
      return;
    }
    const uv = unproject(at);
    if (!uv) return;
    gesture = {kind: 'draw', pointerId: event.pointerId, pointerType: event.pointerType, tool: settings.tool, points: [uv, uv], lastScreen: at, project, unproject};
    syncLayer();
  }
  function onPointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    // The release was missed (a window switch, a lost capture): the stroke ends with what it has (review M4).
    if (event.pointerType !== 'touch' && typeof event.buttons === 'number' && (event.buttons & 1) === 0) { endGesture(); return; }
    const at = [event.clientX, event.clientY];
    if (gesture.kind === 'erase') { eraseTo(at); return; }
    const uv = gesture.unproject(at);
    if (!uv) return;
    if (FREEHAND_TOOLS.includes(gesture.tool)) {
      if (!takesPoint(gesture.lastScreen, at)) return;
      gesture.points.push(uv);
      gesture.lastScreen = at;
    } else gesture.points = [gesture.points[0], event.shiftKey ? constrainEnd(gesture.tool, gesture.points[0], uv) : uv];
    scheduleLive();
  }
  function onPointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    endGesture();
  }
  function eraseTo(at) {
    const radius = eraserRadius(settings.width);
    // Each stroke through its own plane: strokes from another session sit on another plane.
    const before = gesture.strokes;
    const byPlane = new Map();
    for (const stroke of before) {
      const key = JSON.stringify(stroke.plane);
      if (!byPlane.has(key)) byPlane.set(key, {plane: stroke.plane, strokes: []});
      byPlane.get(key).strokes.push(stroke);
    }
    let next = [];
    let changed = false;
    const order = new Map(before.map((stroke, index) => [stroke.id, index]));
    for (const {plane, strokes} of byPlane.values()) {
      const {project: proj, unproject} = projectorFor(plane);
      const result = eraseMove(strokes, {from: gesture.last, to: at, radius, kind: settings.eraser, project: proj, unproject, newId: newStrokeId, born: gesture.born, screens: gesture.screens});
      if (result.changed) changed = true;
      next.push(...result.strokes.map(stroke => ({stroke, at: order.get(stroke.id) ?? order.get(stroke.parentId) ?? Infinity})));
    }
    gesture.last = at;
    if (!changed) return;
    // Pieces keep their parent's place in the drawing order.
    next = next.sort((a, b) => a.at - b.at).map(item => item.stroke);
    gesture.strokes = next;
    gesture.changed = true;
    syncLayer();
  }
  function endGesture() {
    const done = gesture;
    gesture = null;
    if (!done) return;
    try { stage.releasePointerCapture?.(done.pointerId); } catch { /* already released */ }
    // The pin went mid-stroke (review Minor 3): nothing to commit to.
    if (!session || !pinById(session.pinId)) { syncLayer(); return; }
    if (done.kind === 'erase') { if (done.changed) commit(done.strokes, {bound: false}); else syncLayer(); return; }
    const {project} = projectorFor(session.plane);
    if (strokeTooSmall(done.points, project)) { syncLayer(); return; }
    const points = FREEHAND_TOOLS.includes(done.tool) ? simplifyPoints(done.points, project) : done.points;
    const colour = settings.customOn && settings.custom ? settings.custom : settings.colour;
    const stroke = createStroke({id: newStrokeId(), tool: done.tool, colour, width: settings.width, head: done.tool === 'arrow' ? settings.head : 'none',
      both: done.tool === 'arrow' && settings.both, plane: session.plane, points, by: lab.raiser?.() || null});
    if (!stroke) { syncLayer(); return; }
    if (!commit([...session.model.strokes, stroke], {drawnIds: [stroke.id]})) syncLayer();
  }
  // The gesture rung (Escape mid-stroke) and a wheel or explode change: a stroke in progress ends; `keep` commits it (the
  // wheel and explode finish the stroke, R3-5B and 10A; Escape cancels a stroke and keeps what an erase drag removed, 6B).
  function cancelGesture({keep = false} = {}) {
    if (!gesture) return false;
    if (keep || gesture.kind === 'erase') { endGesture(); return true; }
    try { stage.releasePointerCapture?.(gesture.pointerId); } catch { /* already released */ }
    gesture = null;
    syncLayer();
    return true;
  }
  function selectAt(at) {
    const strokes = session.model.strokes;
    let found = null;
    for (const stroke of [...strokes].reverse()) {
      const one = strokeAt([stroke], at, strokeProject(stroke));
      if (one) { found = one; break; }
    }
    // Pens over highlighters, as they draw.
    if (found && found.tool === 'high') {
      const pen = [...strokes].reverse().find(stroke => stroke.tool !== 'high' && strokeAt([stroke], at, strokeProject(stroke)));
      if (pen) found = pen;
    }
    if ((found?.id || null) !== session.model.selectedId) flushPreview();
    session.model.select(found?.id || null);
    renderBar();
    syncLayer();
  }

  let liveFrame = 0;
  function scheduleLive() {
    if (liveFrame) return;
    liveFrame = frame(() => { liveFrame = 0; syncLayer(); });
  }

  // ---- the session's undo and the More menu ----
  function undo() { if (!session) return false; const list = session.model.undo(); if (list) { write(session.pinId, list); renderBar(); syncLayer(); } return Boolean(list); }
  function redo() { if (!session) return false; const list = session.model.redo(); if (list) { write(session.pinId, list); renderBar(); syncLayer(); } return Boolean(list); }
  // Card 01b (KYU-275): neither runs without the right to edit the file.
  function discard() { if (session?.model.sessionCount && canEdit()) commit(session.model.withoutSession()); }
  function clearAll() { if (session?.model.strokes.length && canEdit()) commit([]); }
  // Card 01a (KYU-275, 6A): the Annotations list's Delete on a pin's Drawings tile: every drawing on that pin goes, one lab
  // Undo step, no question, as Clear does. A session open on that pin clears through it (its Done records the step).
  function clearPin(pinId) {
    const pin = pinById(pinId);
    const strokes = pinStrokes(pin);
    if (!pin || !strokes.length) return false;
    if (session?.pinId === pinId) { clearAll(); return true; }
    archive.add(strokes);
    lab.joinDrawings(joinDrawingsMap(lab.drawingsMap(), pinId, strokes));
    if (!write(pinId, [])) return false;
    lab.recordDrawings(drawingsMapAt(lab.drawingsMap(), pinId, []));
    syncLayer();
    say(STATUS.cleared);
    lab.emit('drawingscleared', {pinId, count: strokes.length});
    return true;
  }
  function deleteSelected() {
    const id = session?.model.selectedId;
    if (!id) return false;
    pendingEdit = null;
    commit(session.model.strokes.filter(stroke => stroke.id !== id));
    return true;
  }

  // ---- the view: the 60 degree gate, the edge-on fade, the zoom-dependent parts ----
  function viewChanged() {
    if (!lab.loaded() || !lab.viewer.ready) return;
    const camera = lab.viewer.camera?.getCamera?.();
    const key = camera ? `${camera.position.toArray().map(value => value.toFixed(4))}|${camera.zoom}|${camera.quaternion.toArray().map(value => value.toFixed(5))}` : '';
    if (session) {
      const plane = worldPlane();
      const angle = viewAngleDeg(plane, lab.towardViewer([plane.origin.x, plane.origin.y, plane.origin.z]));
      const needed = !canDrawAt(angle);
      if (needed !== turnNeeded) { turnNeeded = needed; if (needed && gesture?.kind === 'draw') cancelGesture({keep: true}); renderBar(); lab.emit('annotateturn', {needed, angle}); }
    }
    // M3: a pin picked from the toast whose turn was interrupted (an orbit, a wheel) starts its session once it is open.
    if (pendingPin && !lab.flying?.() && lab.openPinId() === pendingPin) { startSession(pendingPin); return; }
    if (key === lastViewKey) return;
    lastViewKey = key;
    // The items are rebuilt, so a pin fading or unfading as the view moves takes its drawing with it (review Minor 8).
    syncLayer();
  }
  // After each render: the view is sampled once a frame.
  function afterRender() {
    if (viewFrame || (!armed && !layer.strokeCount)) return;
    viewFrame = frame(() => { viewFrame = 0; viewChanged(); });
  }

  // ---- which drawings show (item 8) ----
  function layerItems() {
    if (!lab.loaded()) return [];
    const choice = drawingsChoiceOf(lab.drawingsShown());
    const markers = new Map((lab.markers() || []).map(marker => [marker.id, marker]));
    const openId = lab.openPinId();
    const items = [];
    for (const pin of lab.pins()) {
      const own = session?.pinId === pin.id;
      const strokes = own ? (gesture?.kind === 'erase' ? gesture.strokes : session.model.strokes) : pinStrokes(pin);
      if (!own && !strokes.length) continue;
      const visibility = markerVisibility(markers.get(pin.id));
      const shown = drawingVisibility({choice, pinId: pin.id, openPinId: openId, sessionPinId: session?.pinId || null, visibility});
      if (!shown.shown) continue;
      items.push({pinId: pin.id, partId: pin.anchor?.partId, clip: drawingsClip(pin), opacity: shown.opacity, strokes, selectedId: own ? session.model.selectedId : null});
    }
    return items;
  }
  function syncLayer() {
    if (!lab.loaded() || !lab.viewer.ready) return;
    const live = gesture?.kind === 'draw' && session ? {pinId: session.pinId, partId: session.partId, clip: session.clip,
      stroke: createStroke({id: 'live', tool: gesture.tool, colour: settings.customOn && settings.custom ? settings.custom : settings.colour, width: settings.width,
        head: gesture.tool === 'arrow' ? settings.head : 'none', both: gesture.tool === 'arrow' && settings.both, plane: session.plane, points: gesture.points})} : null;
    if (layer.sync(layerItems(), {live: live?.stroke ? live : null})) lab.render();
  }

  // ---- the lab's Undo: a restore writes each pin's strokes back ----
  // While a session is open its pin is the session's: a restore (a cancelled slider or plane drag, an Undo from elsewhere)
  // never rewrites it (review M1).
  function restore(map) {
    if (!map || !lab.loaded()) return;
    const writes = restoreDrawings(map, pinId => { if (session?.pinId === pinId) return null; const pin = pinById(pinId); return pin ? pinStrokes(pin) : null; }, archive);
    for (const {pinId, strokes} of writes) lab.updateDrawings(pinId, normalizeDrawings({v: 1, strokes}));
    if (writes.length) syncLayer();
  }

  // ---- the drawing turn (item 5) ----
  // Every turn made for a drawing uses its plane with a 10 degree limit: while armed, and for a head click on a pin whose
  // drawing is past 60 degrees from the view. A pin with no strokes keeps PN1's own turn.
  function turnRequest(pin) {
    if (!pin || !pinStrokes(pin).length) return null;
    const request = drawingTurnRequest({pin, sessionPlane: session?.pinId === pin.id ? session.plane : null});
    if (!request || request.via === 'pin') return null;
    if (!armed) {
      const latest = latestStroke(pinStrokes(pin));
      const offset = lab.partOffset(pin.anchor?.partId) || [0, 0, 0];
      const origin = xyz(latest.plane.origin).map((value, index) => value + offset[index]);
      if (viewAngleDeg(latest.plane, lab.towardViewer(origin)) <= EDGE_FULL_DEG) return null;
    }
    return request;
  }
  // The toast's Turn to pin: the view comes within 10 degrees of the session's plane, then drawing resumes.
  function turnToSession() {
    if (!session) return;
    const pin = pinById(session.pinId);
    const request = pin && drawingTurnRequest({pin, sessionPlane: session.plane});
    if (!request) return;
    const offset = lab.partOffset(pin.anchor?.partId) || [0, 0, 0];
    lab.turn(request.point.map((value, index) => value + offset[index]), request.direction, request.limitDeg, () => viewChanged());
  }

  // ---- keys ----
  function onKey(event) {
    if (!session || event.defaultPrevented) return false;
    if ((event.key === 'Delete' || event.key === 'Backspace') && session.model.selectedId && !event.metaKey && !event.ctrlKey) {
      const target = event.target;
      if (target?.closest?.('input, textarea, [contenteditable]')) return false;
      event.preventDefault();
      if (!canEdit()) return true; // Card 01b (KYU-275, 2A): without the right the key does nothing (as the callouts')
      return deleteSelected();
    }
    return false;
  }

  // ---- the Escape rungs ----
  function escapeSession() {
    if (!session) return false;
    if (session.model.selectedId) { flushPreview(); session.model.select(null); renderBar(); syncLayer(); return true; }
    leave('pick');
    lab.setStatus('Drawing kept. Pick a pin to annotate, or press Escape to stop.');
    return true;
  }
  function escapeTool() { if (!armed) return false; leave('escape'); return true; }

  const api = {
    // State for main.js and the checks
    get armed() { return armed; },
    get picking() { return armed && !session; },
    get sessionOpen() { return Boolean(session); },
    // Card NV2 (NV2 review Minor 8): a left press or one finger draws now (a session, no turn needed, not a phone width).
    get canDraw() { return canDraw(); },
    get sessionPinId() { return session?.pinId || null; },
    get stroking() { return Boolean(gesture); },
    get menuOpen() { return Boolean(menu); },
    get turnNeeded() { return Boolean(session) && turnNeeded; },
    // AS1's click, hover and box path skip while Annotate is armed (the toast is a pick step; a session owns the left button).
    get gatesPicks() { return armed; },
    // Past 60 degrees a left drag orbits as the pill's Orbit hold (every preset).
    get leftOrbits() { return Boolean(session) && turnNeeded; },
    get drawingTouch() { return gesture?.pointerType === 'touch'; },
    get settings() { return {...settings}; },
    get state() {
      return {armed, picking: armed && !session, session: session ? {pinId: session.pinId, plane: structuredClone(session.plane), strokes: session.model.strokes.length,
        sessionCount: session.model.sessionCount, undo: session.model.undoCount, redo: session.model.redoCount, selected: session.model.selectedId} : null,
        settings: {...settings}, menu, turnNeeded: Boolean(session) && turnNeeded, stroking: gesture ? gesture.kind : null, pendingPin, layer: layer.debug(),
        materials: layer.materialCount};
    },
    passThrough: key => (key === 'annotate-bar' || key === 'annotate') && canDraw(),
    attachBar(created) { bar = created; renderBar(); },
    // Card L16 (2.10a): the drawings' save changed ("Saving…", "Not saved"): the bar's row follows.
    refreshBar() { renderBar(); },
    toggle,
    arm,
    leave,
    undo,
    redo,
    discard,
    clearAll,
    clearPin,
    deleteSelected,
    change,
    // A preview left without its commit event (the bar's focusout, the Annotate dropdown closing) reaches the stroke.
    flushPreview,
    get previewPending() { return Boolean(pendingEdit); },
    setMenu,
    closeMenu,
    setWidthField(text) { widthField = String(text ?? ''); renderBar(); },
    toggleDdCustom() { ddCustomOpen = !ddCustomOpen; renderBar(); },
    turnToSession,
    turnRequest,
    pinOpened,
    flightLanded,
    cancelGesture,
    escapeSession,
    escapeTool,
    onKey,
    restore,
    afterRender,
    viewChanged,
    sync() {
      // M5 (ruling 10A): Measure or Place Pin armed by any path (the context menu, the Measure card's chips, Move spot) ends
      // Annotate, strokes kept; so does a Section face pick (main.js sweep, Minor 12: its pick could never be made).
      const other = armed ? lab.otherToolArmed?.() : null;
      if (other) { leave(['measure', 'section'].includes(other) ? other : 'place'); return; }
      // M3: the pin picked from the toast is open and its turn is over (landed or interrupted): the session starts.
      if (armed && pendingPin && !lab.flying?.() && lab.openPinId() === pendingPin) startSession(pendingPin);
      // The session's pin closed (or went) by another path: the session ends as Done, back to the pick toast.
      if (session && lab.openPinId() !== session.pinId && !pendingPin) {
        if (!pinById(session.pinId)) { cancelGesture({keep: false}); session = null; turnNeeded = false; endErasing(); closeMenu(); }
        else leave('closed');
      }
      // Crossing into the phone width ends Annotate (a stored armed state never survives it).
      if (armed && lab.phone()) { leave('phone'); return; }
      renderBar();
      syncLayer();
    },
    syncLayer,
    // A new file: the session is saved and ends first (the caller does it before the pins go), then the archive empties.
    beforeNewModel() { if (armed || session) leave('file'); },
    newModel() { archive.clear(); gesture = null; layer.clear(); lastViewKey = ''; },
    themeChanged() { if (layer.themeChanged()) lab.render(); },
    onPointerDown,
    onPointerMove,
    onPointerUp,
    layer,
  };
  stage.addEventListener('pointerdown', onPointerDown, true);
  win.addEventListener?.('pointermove', onPointerMove, true);
  win.addEventListener?.('pointerup', onPointerUp, true);
  win.addEventListener?.('pointercancel', event => { if (gesture && event.pointerId === gesture.pointerId) cancelGesture({keep: gesture.kind === 'erase'}); }, true);
  // M4: a lost capture or a window blur mid-stroke ends the stroke keeping its points (a release that never comes).
  stage.addEventListener('lostpointercapture', event => { if (gesture && event.pointerId === gesture.pointerId) endGesture(); }, true);
  win.addEventListener?.('blur', () => { if (gesture) endGesture(); });
  return api;
}
