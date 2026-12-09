// Card L41 (port 2.20, 25.7A, design D2 "Viewer"): the instance surface a host holds, over today's lab bus (the lab:*
// events on #viewer) and the lab's own actions. It adds nothing a person sees: the events report what the lab already
// does, the commands run what its buttons, keys and stores already run.
//
// Events (D2 ViewerEvents): model, mode, dirty, pindraft, pinopen, pinclose, sidecard, notice; filters (2.31) and
// pinmarks (2.57). `on(name, fn)` returns the unsubscribe. Commands (D2 ViewerCommands, the members card L41 owns):
// escape, focus, pins (replace, upsert, remove, open, next, prev, startPlace, cancelDraft, stopPlace and renameUndoSkipped (2.67), close (2.71), stale), sideCard (open, close), annotations (replace, upsert, remove),
// settings (apply, applyFile); pins.show and startPlace({issueId}) (card L13, port 2.9). load and showPreparing are the
// instance's own (main.js, 2.21). updateDraft and commitDraft come from card 2.8b. The later cards add the rest of D2:
// sideCard.setHead and slots.sideCardBody (2.8c), slots.toastLane (2.26), pins.deleted (5.12a), camera.get (2.56), pins.markOf (2.57).
// attach-cad-index-after-view: the model event's `viewing` state and the `model` commands (attachIndex, indexingFailed).
// add-live-presence (design D12): the `pointer` event (pointer-report.js), which the lab reads only while a host listens
// (`lab.pointerListeners`), and `remotePointers.set` (remote-pointers.js).
import {normalizePin} from './pin-model.js';

export const VIEWER_EVENTS = Object.freeze(['model', 'mode', 'dirty', 'pindraft', 'pinopen', 'pinclose', 'sidecard', 'notice', 'filters', 'pinmarks', 'pointer']);

// A host's pin (D2 PinView) as the lab keeps a pin: the issue's id, its words and its spot. Fields the lab does not keep
// yet (status, version, revision, canMove) are the later cards' (L13, L16, L43). Card 2.46 (batch-1 R6 13A): the callout it
// was raised from (`calloutId`), read from the pin's geometry by the host.
export function pinFromView(view) {
  if (!view || typeof view !== 'object') return null;
  return normalizePin({id: view.issueId, title: view.title, kind: view.kind, severity: view.severity, description: view.description,
    createdAt: view.createdAt, position: view.position, normal: view.normal, anchor: view.anchor, headOffset3d: view.headOffset3d,
    savedCut: view.savedCut, drawings: view.drawings, raisedBy: view.raiser, cameraState: view.cameraState, calloutId: view.calloutId});
}

// What unsaved work the viewer holds (D2 dirty, 19.4A): a pin draft, a spot move, an open GD&T bar with a draft, or Place
// Pin armed with nothing placed yet. 'drawing' (a stroke save in flight) never shows in the lab: strokes save as drawn.
export function dirtyKind({draft = false, moving = false, gdt = false, placing = false} = {}) {
  if (draft) return 'pin-draft';
  if (moving) return 'move-spot';
  if (gdt) return 'gdt';
  if (placing) return 'placing';
  return null;
}

// Card 2.58: a head offset as PinView keeps it (XYZ, mm, the part's frame), else none.
const isOffset = value => Boolean(value) && ['x', 'y', 'z'].every(axis => Number.isFinite(value[axis]));

// The words of 39 M5A (D10 L16): another person moved the pin first.
export const staleLine = byName => `${byName} moved this pin first. Move it again if you need to.`;

// `bus`: the element the lab emits on (#viewer). `listen(target, type, fn)`: the viewer's lifetime (lifecycle.js), so
// every listener here goes at dispose. `lab`: the lab's own state and actions, handed in by main.js.
export function createViewerSurface({bus, listen, observe = null, lab}) {
  const listeners = new Map(VIEWER_EVENTS.map(name => [name, new Set()]));
  let disposed = false;
  // A host's handler never breaks the lab: an error is reported and the next handler (and the lab's sync) goes on.
  const report = error => (globalThis.reportError || console.error)(error);
  const fire = (name, event) => {
    for (const fn of [...listeners.get(name)]) {
      try { fn(event); } catch (error) { report(error); }
    }
  };
  // add-live-presence: the lab hears how many host handlers the `pointer` event has, so it reads the pointer only then.
  const counted = name => { if (name === 'pointer') lab.pointerListeners?.(listeners.get(name).size); };
  const on = (name, fn) => {
    const set = listeners.get(name);
    if (!set) throw new Error(`No viewer event "${name}" (the events are ${VIEWER_EVENTS.join(', ')}).`);
    if (disposed) return () => {};
    set.add(fn);
    counted(name);
    return () => { if (set.delete(fn)) counted(name); };
  };

  // The lab's bus, read into D2's events.
  const hear = (type, read) => listen(bus, `lab:${type}`, event => read(event.detail || {}));
  hear('modelloading', ({name}) => fire('model', {state: 'loading', name}));
  hear('modelloaded', ({payload}) => fire('model', {state: 'ready', name: payload?.name ?? '', bundleId: payload?.bundleId}));
  // attach-cad-index-after-view (design Decision 1): a view load's model is on screen, its index still being made. `ready`
  // stays modelloaded's alone: it follows when the index is attached (main.js attachIndex), or from a later full load.
  hear('modelviewing', ({payload}) => fire('model', {state: 'viewing', name: payload?.name ?? '', bundleId: payload?.bundleId}));
  hear('modelfailed', ({name, error}) => fire('model', {state: 'failed', name, error}));
  // Card L29 (2.16c): the bytes so far, when the answer's length is known.
  hear('modelprogress', ({name, loaded, total}) => fire('model', {state: 'loading', name, loadedBytes: loaded, totalBytes: total}));
  // Card L13 (39 R6A): a draft placed for an existing issue carries its id. Card 2.39 (56.4 A): a draft from GD&T's
  // "Raise issue" carries `raised: true` (the host's form takes its prefilled title); any other draft has no `raised`.
  // Card 2.46 (batch-1 R6 13A): every draft of a "Raise issue" carries the callout's id (`calloutId`), moves included.
  // Card 2.58 (CC146): a draft whose head was dragged carries it (`headOffset3d`, PinView's shape), also again when the
  // drag ends or Reset head puts it back (then with none), so the host's Publish sends it.
  hear('pindraft', ({draft, issueId, raised, calloutId, headOffset3d}) => {
    fire('pindraft', {draft, ...(issueId ? {issueId} : {}), ...(raised === true ? {raised: true} : {}), ...(typeof calloutId === 'string' && calloutId ? {calloutId} : {}),
      ...(isOffset(headOffset3d) ? {headOffset3d: {x: headOffset3d.x, y: headOffset3d.y, z: headOffset3d.z}} : {})});
    checkDirty();
  });
  hear('pinopen', ({id}) => fire('pinopen', {issueId: id}));
  // Card 2.31 (38.8A): the Place Pin menu's filters, for the host's list: the tiles to leave out, and whether "Attached to"
  // leaves anything out (it hides the fold: a pin-only filter).
  hear('pinfilters', ({filteredOutIds = [], attachedTo = false}) => fire('filters', {filteredOutIds: [...filteredOutIds], attachedToActive: Boolean(attachedTo)}));
  // Card 2.57 (CC146): the pins whose row 3 (badge or re-find note) changed; the host's list reads `pins.markOf` again.
  hear('pinmarks', ({ids = []}) => fire('pinmarks', {issueIds: [...ids]}));
  // The line follows every change of tool, draft and move (the lab's notice sync), so unsaved work is read again there.
  let lastNotice = null;
  // Card 2.67 item 7: the line as drawn now, for pins.renameUndoSkipped (only while the undo-skipped line still shows).
  let shownText = '';
  hear('notice', ({text, kind}) => {
    shownText = text || '';
    const event = {text: text || '', kind: kind || 'message', shown: Boolean(text)};
    const key = `${event.kind} ${event.text}`;
    if (key !== lastNotice) { lastNotice = key; fire('notice', event); }
    checkDirty();
  });

  // What the lab's own paths change without a bus event: read at every UI sync (main.js syncInspectionUi), unsaved work
  // also at every notice sync (lab.dirty()), and the side card's state as its attribute changes.
  let last = {word: null, tool: null, openPinId: null};
  let lastDirty = null;
  function checkDirty() {
    const kind = lab.dirty?.() ?? null;
    if (kind === lastDirty) return;
    lastDirty = kind;
    fire('dirty', {dirty: Boolean(kind), kind});
  }
  // `last` is set before any event fires, so a handler that runs a command (and so the lab's sync again) never fires the
  // same change twice.
  function sync({word, tool = null, openPinId = null} = {}) {
    const was = last;
    last = {word: word === undefined ? was.word : word, tool, openPinId};
    if (word !== undefined && (word !== was.word || tool !== was.tool)) fire('mode', {tool, word});
    checkDirty();
    if (was.openPinId && openPinId !== was.openPinId) fire('pinclose', {});
  }
  let sideOpen = lab.sideCardOpen?.() ?? null;
  observe?.(() => {
    const open = Boolean(lab.sideCardOpen?.());
    if (open === sideOpen) return;
    sideOpen = open;
    fire('sidecard', {open});
  });

  const commands = {
    // One rung of the lab's Escape ladder; false at the bottom (18.2B, 19.2A).
    escape: () => lab.escape(),
    focus: () => lab.focus(),
    pins: {
      // Card L43 (31.8A): each pin's canMove goes along (Move spot, the head drag, Reset head). Card 2.46 (call 8): and its
      // issue's status, which the callouts' issue count reads (open only).
      replace: views => {
        const movable = new Map(views.map(view => [view?.issueId, view?.canMove !== false]));
        const versions = new Map(views.map(view => [view?.issueId, view?.version]));
        const statuses = new Map(views.map(view => [view?.issueId, view?.status]));
        lab.comments.replacePins(views.map(pinFromView).filter(Boolean), {canMove: id => movable.get(id) !== false, version: id => versions.get(id),
          status: id => statuses.get(id)});
      },
      upsert: view => { const record = pinFromView(view); if (record) lab.comments.upsertPin(record, {canMove: view.canMove !== false, version: view.version, status: view.status}); },
      // Card 2.37 (from 5.4): the opened issue's Pin actions in the app run the lab's Move spot and Reset head (both follow
      // canMove: refused for a pin this person may not move).
      startMove: issueId => { lab.comments.startMove(issueId); },
      resetHead: issueId => { lab.comments.resetHead(issueId); },
      remove: issueId => { lab.comments.removePin(issueId); },
      // Card 5.12a (63.36 A, 59.2 A, 39 M2A, L15): the host deleted the issue by its own UI (its tile's trash, the opened
      // issue's "…" Delete): the lab's own delete path runs without asking the host again, and the line reads "Issue
      // deleted: {title}." (`options.title`, else the pin's). Safe with no pin drawn, called twice (once only) and after
      // dispose (nothing).
      deleted: (issueId, options) => { if (!disposed) lab.comments.issueDeleted(issueId, {title: options?.title ?? ''}); },
      // Turn to the pin (13.3), as its head and tile do.
      open: issueId => { lab.comments.openPin(issueId, {turn: true}); },
      next: () => { lab.runAction('next-pin'); },
      prev: () => { lab.runAction('previous-pin'); },
      // Card L13 (32.2 R10A): the host's list as shown, in its order: heads and ] [ follow it.
      show: order => { lab.comments.show(Array.isArray(order) ? order : null); },
      // C, the fold's Place Pin, "Place Pin" from the node: Place Pin armed, as its button arms it. Card L13 (39 R6A): with
      // an issue's id the click places that issue's pin (pindraft carries the id, no form); Stop placing or Escape before
      // the click leaves the issue as it was.
      startPlace: ({issueId = null} = {}) => {
        if (!lab.comments.placeFor(issueId)) return;
        if (!lab.comments.armed) lab.runAction('comment');
        if (!lab.comments.armed) lab.comments.placeFor(null);
      },
      refreshAccess: () => { if (!disposed) lab.comments.refreshAccess?.(); },
      cancelDraft: () => { lab.comments.removeDraft(); },
      // Card 2.67 (5.28 call 1): Place Pin ends from the host, with or without a draft, quietly (no line, no question), as
      // no Escape rung can promise: a live selection or kept measurement would take the press first. A spot move stays.
      // True when it ended anything; false when Place Pin was off, during a spot move, and after dispose.
      stopPlace: () => (disposed ? false : Boolean(lab.comments.stopPlace?.())),
      // Card 2.71 (CC212, 2.19 smoke C19-1): the open pin closes from the host, as the lab's own "‹ Issues" closes it when
      // no host back is set (backToList): Escape's selection rung for the pin (marker, tile, lit part, See inside), a spot
      // move cancelled first with its own line, else "Pin closed.", and pinclose. Unsent strokes stay queued. True when it
      // closed a pin; false when none was open, and after dispose.
      close: () => (disposed ? false : Boolean(lab.comments.backToList?.())),
      // Card 2.67 item 7 (5.29 call 6, CC184): "Undo skipped: {Name} changed this pin since." said again with the name the
      // host learned late, only while that line still shows and for the pin it was said for; true when the line changed.
      // As `stale` renames M5A's line. After dispose nothing.
      renameUndoSkipped: (issueId, byName) => (disposed ? false : Boolean(lab.comments.renameUndoSkipped?.(issueId, byName, shownText))),
      // Card 2.16f (CC83 A): the pin's target text with its re-found entity, for renderIssueList's targetOf.
      targetOf: issueId => lab.comments.targetOf(issueId) ?? null,
      // Card 2.57 (CC146): the pin's badge and re-find note as the lab's own list shows them, for renderIssueList's markOf.
      markOf: issueId => lab.comments.markOf(issueId) ?? null,
      // Card L10 (39 P1A): the host's form's live values drive the draft's toast and head ring; Publish commits it.
      updateDraft: patch => { lab.comments.updateDraft(patch || {}); },
      commitDraft: view => { const record = pinFromView(view); if (record) lab.comments.commitDraft(record, {canMove: view.canMove !== false, version: view.version, status: view.status}); },
      // Another person moved it first (39 M5A): a move of that pin in progress ends and the line says so, in yellow.
      // 5.12a review fix 1: a late one for an issue deleted in this viewer says nothing ("Issue deleted" stays the line).
      stale: (issueId, byName) => {
        if (lab.comments.isDeleted?.(issueId)) return;
        if (lab.comments.moving === issueId) lab.comments.cancelMove({quiet: true});
        lab.setStatus(staleLine(byName), {kind: 'warning'});
      },
    },
    sideCard: {
      open: () => { lab.sideCard.show(); },
      close: () => { lab.sideCard.hide(); },
      // Card L11 (40.7A, 39 X1A): {title, back?, count} or null for the lab's own head.
      setHead: head => { lab.comments.setHead(head ?? null); },
    },
    annotations: {
      replace: items => { lab.gdt.store.restore(items); lab.gdt.storeChanged(); lab.annotationSync?.seen(items || [], {replace: true}); },
      // Card 2.10a (7.3b, R3-10A): `changedBy` names another person whose save this is: the lab's line says so.
      upsert: (item, {changedBy = null} = {}) => {
        lab.gdt.store.update(item);
        lab.gdt.storeChanged();
        lab.annotationSync?.seen([item]);
        if (typeof changedBy === 'string' && changedBy.trim() && lab.annotationChangedLine) lab.setStatus(lab.annotationChangedLine(changedBy.trim()));
      },
      remove: id => { lab.gdt.store.remove(id); lab.gdt.storeChanged(); lab.annotationSync?.forget(id); },
      // Card 2.46 (batch-1 R2 6A): lights the callout as the Annotations list does (the app's "Raised from" line).
      light: id => { lab.gdt.light(id); },
      // Card 2.47 (CC140): the callout's name as the lab's "Raised from" line shows it (Raise issue's title with Settings'
      // Length), or null when it is not loaded here.
      nameOf: id => { const name = lab.calloutName?.(id); return typeof name === 'string' ? name : null; },
    },
    // attach-cad-index-after-view (design Decisions 4 and 5; contracts Part C, C5): the view on screen. attachIndex takes
    // the build's final display and attaches its index without drawing the model again (the promise is main.js's: an
    // IndexMismatch, the fetch's own error, or nothing); indexingFailed changes the dimmed tools' reason and back.
    model: {
      attachIndex: request => lab.attachIndex(request),
      indexingFailed: (failed = true) => { if (!disposed) lab.indexingFailed(failed); },
    },
    // Card 2.56 (CC131; PK9 A, 5.11b): the camera on screen as a plain CameraState (the pin's saved-camera shape), for the
    // host to keep and load a model with again (LoadRequest.camera); null with no model on screen (Preparing, or a load with
    // no model shown yet), after dispose, or if the read fails (reported).
    camera: {
      get: () => {
        if (disposed) return null;
        try { return lab.cameraState?.() ?? null; } catch (error) { report(error); return null; }
      },
    },
    // A live push of settings changed elsewhere (R4-5A): each field applied as its own control applies it, quietly (CC57:
    // no line on a tab where the person did nothing). Card L22 (2.11): every PersonSettings field (the Settings rows,
    // snapping and snap kinds, the Measure switches, tag chips and line colour, the view pill, the panel states, the plane
    // colours and the GD&T Standard) and every FileSettings field the lab has (the Display rows with the model colour, Up
    // axis, the tree ground), never saved back (main.js pushed); an unknown field is left alone.
    settings: {
      apply: patch => { for (const [key, value] of Object.entries(patch || {})) lab.applySetting(key, value); },
      applyFile: patch => { for (const [key, value] of Object.entries(patch || {})) lab.applyFileSetting(key, value); },
    },
    // add-live-presence (design D12): the others' pointers on this model, drawn over it (remote-pointers.js); [] clears
    // them. Nothing after dispose.
    remotePointers: {
      set: list => { if (!disposed) lab.remotePointers?.set(list); },
    },
  };

  // Card L41 review: the host's handlers go with the viewer (D2 "every listener"); on() after it subscribes nothing.
  function dispose() {
    disposed = true;
    for (const set of listeners.values()) set.clear();
    lab.pointerListeners?.(0);
  }

  return {on, sync, commands, fire, dispose};
}
