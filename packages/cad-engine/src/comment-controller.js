import {chooseSnap, rayFaceHit, snapCandidates} from './snapping.js';
import {narrowSnapKinds} from './snap-menu.js';
import {HIDING_COVERS, MODEL_COVERS, PAGE_COVERS} from './frame.js';
import {createIdPick} from './hover-controller.js';
import {viewportRay} from './viewer-selection.js';
import {hasRestingSelection} from './selection-state.js';
import {buildPinDraft, calloutIdOf, PIN_SEVERITIES, PIN_TITLE_MAX, CHOOSE_KIND, CHOOSE_SEVERITY, commentSnapKinds, commentTarget, CUT_HIDDEN_MARKER, cutHiddenNotice, edgeTangentAt, SECTION_HIDES_NOTE, finalizePin, fromXYZ, movedPin, PIN_TOLERANCE_MM,
  cleanName, occurrenceLabels, PART_HIDDEN_MARKER, USER_HIDDEN_MARKER, pinDirection, pinDisplayPoint, pinHighlightRefs, pinRevealPlan, resolveCommentPick, restingEdgeSnapKinds,
  headAtRest, headOffsetOf, kindLabel, kindOf, selectFirstRequest, severityLabel, severityOf, shownKind, shownSeverity, targetText, toXYZ} from './pin-model.js';
import {createRaiserSetting, normalizeRaiser, shownRaiser} from './raiser.js';
import {hasDrawing, pinStrokes, spotMovedNotice, strokeIds} from './drawings.js';
import {resolvePinAnchor} from './pin-anchor.js';
import {pointPassesCuts} from './selection-model.js';
import {createPinStore, modelPinKey} from './pin-store.js';
import {createPinOverlay, pinDepthTolerance} from './pin-view.js';
import {planTurnToPin, poseAt, savedViewDirection, TURN_MS} from './turn-to-pin.js';
import {moveCamera} from './camera-moves.js';
import {viewerTimers} from './lifecycle.js';
import {inHostOrder, nextFilterGate, shownCount, stepPin} from './pin-visibility.js';
import {createCommentsPanel, createDiscardConfirm} from './comments-panel.js';
import {hoverCardContent} from './pin-hover-card.js';
import {staleLine} from './viewer-surface.js';
import {hostWordsKind} from './ruled-refusals.js';
import {worstFirst} from './context-menus.js';
import {draftSubmitWord} from './notice-lane.js';

// Comment and lab pins (card F2a; BEHAVIOUR sections 3, 4 and 10; design D4 and D5), moved out of main.js in the
// correction round. It owns Comment's armed state, the draft, the saved pins of the open file, the Comments panel,
// the discard question, the pin overlay and flying to a pin. main.js hands it the lab's state through `lab`:
//   viewer, stage, selection; getters loaded, payload, assembly, partById, visibility, preferences, opacityByPart,
//   mode, measuring, modelDiagonal, effects, section; functions snapping(), makeProjector(), partOffset(id),
//   partOpacity(id), partComponentName(id), setStatus(text), emit(name, detail), syncInspectionUi(), syncTreeState(),
//   clearComponentHighlight(), setInspector(name), scheduleHover().
// Card F2b adds: cutKeep(), viewHeld(), partSeeThrough(id), capTester(options), revealForPin(plan), seeInsideId,
//   setSeeInside(pinId, partIds) and headsMoved().
// Card B1 adds: syncNotice() (the notice line reads Comment's line, the question and the cut count from here) and
//   showPinMenu(id, point) (the pin menu, drawn by main.js; since card PN1 menu C, with the pin lit and not opened).
// Card L1 adds the "Raised as" setting (whose face new pins carry) and the edge foot's direction; it needs nothing new
//   from main.js.
// Card U4 moves the panel into the side card (list, opened issue, composer): a pin's kind, back to the list and Reset
//   head from the opened issue. Comment only arms placing: toolEnded() ends its mode when it disarms, and showSideCard()
//   shows a folded card when a draft is placed.
// Card PN1: the pin visibility model's inputs (the pins the user hid, the filters, the lit pin), turnToPin for a head
//   click, ] and [, the list and menu C's Open issue, a dragged head's 3D offset, Hide this pin and the ghost pin.
// Card PN2: the hover card's facts, what the heads keep clear of (Measure tags and the chrome), and ] or [ into a bubble
//   fans it.

// The panels whose opening would replace Comments (F2a ruling 2B asks first when a draft is open).
export const PANEL_ACTIONS = Object.freeze(['measure', 'section', 'explode', 'appearance', 'view', 'properties']);
// Measure tags the heads nudge off (card PN2): the result's tag, the kept tags and the legs' chips.
export const TAG_SELECTOR = '#dimension-overlay:not([hidden]) #dimension-label:not([hidden]), #dimension-overlay:not([hidden]) #kept-dimensions > :not([hidden]), '
  + '#dimension-overlay:not([hidden]) .measure-leg-tags:not([hidden]) > :not([hidden])';
// What the heads keep clear of that shows and hides by its own `hidden` (card PN2): the Measure card, the side card and the
// phone's Issues button (waves 1 to 5 review, Minor 5: it hides while a surface is open, and a head laid out then must move
// when it shows again). `coversShownKey` reads which show, with the count of Measure tags.
export const RELAYOUT_COVERS = Object.freeze(['#measurement-strip', '#side-card', '#side-card-fab']);
export const coversShownKey = (stage, doc) => [stage.querySelectorAll(TAG_SELECTOR).length, ...RELAYOUT_COVERS.map(selector => doc.querySelector(selector)?.hidden)].join('|');
export const STORAGE_NOTICE = 'Browser storage is unavailable: pins are kept for this session only.';
// The one-off notice when a pin the user hid opens (card PN1 item 9; coordinator call, vetoable).
export const PIN_SHOWN_NOTE = 'Pin shown.';
// The issue list when the Place Pin menu's filters leave every pin out (card PN3).
export const FILTERED_EMPTY = 'No pins match the filters.';
// Card 2.67 (batch 10 smoke O2): a line that ends on a person's title ends it with a stop only when the title has none of
// its own: "Pin removed: Motor bolt circle 16 or 19 mm?", never "…mm?.". Every "{title}." line goes through it.
export const withStop = text => (/[.?!]$/.test(String(text ?? '')) ? String(text ?? '') : `${text ?? ''}.`);
// Card 2.32: Remove pin's lines (W1, approved as drawn, 59.8).
export const pinRemovedLine = title => withStop(`Pin removed: ${title}`);
// Card 2.42 (59.4 A, W2): a refused removal shows the host's own words alone ("Couldn't remove the pin. Try again."); a
// refusal with no words of its own keeps the lab's line. Red, the failure kind (59.7 A, 39 M3B).
export const PIN_REMOVE_FAILED = 'Could not remove the pin.';
const errorWords = error => (typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : '').trim();
export const pinRemoveFailedLine = error => errorWords(error) || PIN_REMOVE_FAILED;
// Card L15 (2.10a, 39 M2A): the line after an issue is deleted, by the lab's own trash or by the host's (card 5.12a).
export const issueDeletedLine = title => withStop(`Issue deleted: ${title}`);
// Card 2.37: a head save the host refused (W4, approved as drawn, 59.8); red (59.7 A).
export const headSaveFailedLine = error => `Could not save the head: ${error?.message || String(error)}`;
// Card L16 (2.10a): a spot move the host refused for another reason than Stale (W3, approved as drawn, 59.8); red (59.7 A).
export const pinMoveFailedLine = error => `Could not move the pin: ${error?.message || String(error)}`;
// Card 2.42 (59.7 A, 39 M3B): the "Could not …" lines of W2, W3, W4 and W7 are failures, so the line shows them red.
export const FAILED_KIND = Object.freeze({kind: 'error'});
// 39 M5A: an undo or redo someone else's change overtook; the step is dropped (card 2.10b).
export const undoSkippedLine = name => `Undo skipped: ${name} changed this pin since.`;
// 39 M6A: "Saving…" once a drawing's save has taken this long.
export const DRAWING_SAVING_DELAY_MS = 800;
// Card 2.31: the host's save came back after the person discarded the draft (W5, approved as drawn, 59.8).
export const committedAfterDiscard = title => withStop(`Saved before the discard: ${title}`);
// 39 M2A: the lab's line after a pin is saved (card 2.67: through withStop).
export const pinSavedLine = title => `${withStop(`Pin saved: ${title}`)} Press C for the next pin.`;
const finitePoint = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const newPinId = () => globalThis.crypto?.randomUUID?.() || `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// The right-click menus' Place Pin item (TX1 item 15, row 51: the reason is back, its cause being out of sight; TX1 review
// 2 m6: pure, so it is tested by behaviour).
// Card 2.51 (batch-1 R4 9B; call 20): a pin sits on a callout's anchor when it is on the same part and entity (a hole's
// centre: the same target and snap too) and its point is within PIN_TOLERANCE_MM of the callout's. A pin with no anchor
// (CC51), or on a whole part, does not.
export function pinSitsOnAnchor(pin, record) {
  const a = pin?.anchor, b = record?.anchor;
  if (!a || !b || !a.entity || !b.entity || a.partId !== b.partId || a.entity.kind !== b.entity.kind || a.entity.index !== b.entity.index) return false;
  if ((a.target === 'centre' || b.target === 'centre') && (a.target !== b.target || (a.snap ?? null) !== (b.snap ?? null))) return false;
  const p = fromXYZ(pin.position), q = fromXYZ(record.position);
  return Boolean(p && q) && Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= PIN_TOLERANCE_MM;
}

export function placePinMenuItem({moving = false, commentPick = null, fromSelection = false} = {}) {
  if (moving) return {id: 'comment', label: 'Place Pin', enabled: false, reason: 'Finish or cancel the spot move first', commentPick: null, fromSelection: false};
  return {id: 'comment', label: 'Place Pin', enabled: Boolean(commentPick), reason: 'Right-click a part first', commentPick, fromSelection};
}

// speed-up-cad-viewer-frames (design Decision 4): true when every record is an attribute write that left the attribute's
// presence as it was (the observer is created with attributeOldValue), so nothing a relayout reads changed.
export const onlyUnchangedAttributes = records => records.every(record => record.type === 'attributes'
  && (record.oldValue !== null) === Boolean(record.target?.hasAttribute?.(record.attributeName)));

export function createCommentController(lab) {
  const {viewer, stage, selection} = lab;
  // Card L9, L10 (port 2.8b, C8, 19.4A, 39 P1A): who owns the pin form and the discard question. The lab page owns both
  // (its #pin-compose and #pin-discard); the app passes false for both and fills in the issue and asks through the host.
  const ownPinForm = lab.ownPinForm !== false;
  const ownDiscardQuestion = lab.ownDiscardQuestion !== false;
  // Card 2.65 (5.21 S6, CC175): the draft's line names the button the person sees: the lab form's Save, or with the host's
  // form its own word (options.pinSubmitWord, the app's "Publish"); left out or blank, Save.
  const submitWord = draftSubmitWord(ownPinForm ? null : lab.pinSubmitWord);
  // Card L2 (port 2.2, 27.6A): the viewer's own lookups (main.js passes its root-scoped document); the page by default.
  const document = lab.doc || globalThis.document;
  // Card 2.3b: the pin flight and the drawing turn run on this viewer's frames (lifecycle.js viewerTimers), so dispose()
  // stops a turn in flight.
  const {requestAnimationFrame: raf, cancelAnimationFrame: caf} = viewerTimers(document);
  // Card 2.10a: M6A's "Saving…" timer, on the viewer's lifetime too.
  const {setTimeout: later, clearTimeout: stopLater} = viewerTimers(document);
  let armed = false;
  // Card L13 (39 R6A): Place Pin armed for an existing issue (the fold's Place Pin): the click's draft carries its id and
  // no form opens; the host saves at once and commits the draft (commands.pins.commitDraft).
  let placingFor = null;
  const labForm = () => ownPinForm && !placingFor;
  let draft = null;
  let pins = [];
  let occurrenceByComponent = new Map();
  // The running pin turn (camera-moves.js handle), or null.
  let turnMove = null;
  let pendingSwitch = null;
  // Move spot (card F2b change 7): the opened pin whose spot is being picked again, or null. While set, Comment is
  // armed with its own Selection Mode and snapping, and the next valid click commits the new spot.
  let moving = null;
  // Each pin's anchor in the open model (card F2b change 8), found on load: never written back.
  let resolved = new Map();
  // Card L43: the host's pins this person may not move (PinView.canMove false).
  const immovable = new Set();
  const canMove = id => !immovable.has(id);
  // Card 2.46 (batch-1 R3 10A, call 8): the host's pins whose issue is not open (PinView.status, kept beside canMove and
  // version). The lab page's own pins are all open. A closed issue's pin stops counting on its callout, with no write.
  const notOpen = new Set();
  // Card 5.12a (63.36 A, 59.2 A): the issues deleted in this viewer, by the lab's own trash or by the host's own UI
  // (commands.pins.deleted). A delete is for good ("This can't be undone."), so anything later about one is older news: a
  // write's late answer or refusal says nothing, a write still queued is not sent, and a late upsert or commit draws nothing.
  const deletedIds = new Set();
  const isDeleted = id => deletedIds.has(String(id));
  // Why each saved pin is not drawn ('hidden' | 'filtered' | 'part' | 'cut' | null), reported by the overlay when it changes.
  let hiddenStates = new Map();
  // Card 2.57 (CC146): each pin's row 3 as the lab's own list last drew it (id → {marker, note}, only pins with one), for
  // the host's list (commands.pins.markOf) and its `pinmarks` redraw.
  let shownMarks = new Map();
  // Card PN1: pins the user hid (Hide this pin), for the session, per file (model key → ids); the filters PN3 feeds in.
  const userHiddenByModel = new Map();
  let filteredOut = new Set();
  // Card PN3 code review 2 (coordinator): the open pin is never filtered out, and a pin saved while a filter would hide it
  // stays shown until the user moves on (another pin opens, it opens and closes, Comment arms again, or the filters
  // change). The issue list follows the filters: a filtered pin leaves the list.
  let keepShownId = null;
  // Card L13 (port 2.9, 32.2 R10A): the host's shown issues in its order (commands.pins.show), or null on the lab page.
  // `menuOut` is what the Place Pin menu's filters leave out; `hostOut` the pins the host's list did not show when it said
  // so (a pin that arrives later shows until the next show). `filteredOut` is both.
  let hostOrder = null;
  let hostOut = new Set();
  let menuOut = [];
  // Card 2.31 (38.8A): whether the menu's "Attached to" leaves anything out, and what the host was last told.
  let menuAttachedTo = false;
  let reportedFilters = JSON.stringify([[], false]);
  const filterHides = id => filteredOut.has(id) && id !== selection.openPinId && id !== keepShownId;
  const shownFilteredOut = () => new Set([...filteredOut].filter(filterHides));
  // The pin its right-click menu lights (menu C), or null.
  let litId = null;
  // Card 2.59 (B9-13): the callout lit for the open pin that stands behind its mark ({pinId, calloutId}), or null. Its ring
  // goes when that issue closes or another pin opens, as the open head's look does.
  let litMark = null;
  let cutHiddenIds = '';
  const status = message => lab.setStatus(message);
  const reportHostError = error => (globalThis.reportError || console.error)(error);
  // The open file's hidden pins (a new set per file, kept for the session).
  const userHidden = () => {
    const key = store?.key || '';
    if (!userHiddenByModel.has(key)) userHiddenByModel.set(key, new Set());
    return userHiddenByModel.get(key);
  };
  // The notice line reads Comment's state from here; tell it when that changes (card B1).
  const syncNotice = () => lab.syncNotice?.();
  const toSource = (point, partId) => { const offset = lab.partOffset(partId); return point.map((value, index) => value - offset[index]); };

  const store = createPinStore({
    // Card 2.27 (b): memory only when the host owns the pins (main.js keepPinsInBrowser).
    persist: lab.keepPinsInBrowser !== false,
    getStorage: () => window.localStorage,
    onFailure: () => { panel.setStorageNote(true); status(STORAGE_NOTICE); },
  });
  // Who new pins are raised by (card L1). A pin saved before that has no raisedBy and shows this face; it is never
  // rewritten.
  const raiserSetting = createRaiserSetting({getStorage: () => window.localStorage});
  // Card 2.34 (D2 host.user, 31.5B): in the app a new pin is the signed-in person's; their initials go in the ruled ring.
  // Read when Place Pin arms (and once at the start), so a head drawn every frame never calls the host; a host that throws
  // or names nobody is reported once and the lab's "Raised as" stands in. The lab page has no host user (lab-services
  // marks its default), so it keeps its own setting.
  let hostPerson = null;
  let hostUserReported = false;
  function readHostUser() {
    if (typeof lab.hostUser !== 'function') return;
    try { hostPerson = normalizeRaiser(lab.hostUser()); } catch (error) {
      hostPerson = null;
      if (!hostUserReported) { hostUserReported = true; (globalThis.reportError || console.error)(error); }
    }
  }
  readHostUser();
  const currentRaiser = () => hostPerson || raiserSetting.raiser;
  const raiserOf = pin => shownRaiser(pin, currentRaiser());
  const panel = createCommentsPanel({
    root: document.querySelector('#side-card'),
    // Card L43: whether this person may move a pin (Move spot and Reset head in its Pin actions).
    canMove: id => canMove(id),
    canDelete: () => lab.canCreateIssue?.() !== false,
    onSave: fields => savePin(fields),
    // Card 2.48 (R4 5A): Enter with a field missing: saveReason()'s words on the lab's line, as savePin says them.
    onMissing: reason => status(`${reason}.`),
    onCancel: () => { if (removeDraft()) status('Pin draft removed.'); },
    onOpen: id => openPin(id, {turn: true}),
    // Card L14 (port 2.8c, R4-3A): the lab's own list's trash asks the host first (services.pins.requestDelete; the lab's
    // default deletes at once, as today).
    // Card 2.31 checklist: a host that throws, even at once, is reported and the pin stays (the lab's list is its own).
    // Card 5.12a: the issue then counts as deleted for good, as after commands.pins.deleted (issueDeleted below).
    onDelete: id => { Promise.resolve().then(() => lab.canCreateIssue?.() === false ? false : (lab.requestDelete ? lab.requestDelete(id) : true)).then(ok => { if (ok) { deletedIds.add(id); deletePin(id); } }, reportHostError); },
    onSeverityChange: severity => { if (draft) { draft = {...draft, severity}; overlay.refresh(); syncNotice(); } },
    // The draft's tool line drops each part as it is chosen (card U4).
    onKindChange: () => syncNotice(),
    onTitleInput: () => syncNotice(),
    onSeeInside: id => toggleSeeInside(id),
    onMoveSpot: id => toggleMove(id),
    onResetHead: id => resetHead(id),
    onBack: () => backToList(),
    raiser: raiserSetting,
    onRaiserChange: raiser => { refresh(); lab.emit('pinraiser', {raiser}); },
    // Card 2.46 (batch-1 R2 6A, R3 9A, R4 8B, R4 10A, G14 A): the opened issue's "Raised from {name}" line, the callout's
    // name as Raise issue titles it now (none once the callout is deleted); a click lights the callout.
    raisedFrom: pin => raisedFrom(pin),
    onRaisedFrom: id => lab.lightCallout?.(id),
  });
  // Card 2.46: the callout a pin was raised from, while it exists on this file: {id, name}, else null.
  function raisedFrom(pin) {
    const id = pin?.calloutId;
    const name = id ? lab.calloutName?.(id) : null;
    return typeof name === 'string' && name ? {id, name} : null;
  }
  const confirm = createDiscardConfirm({
    root: document.querySelector('#pin-discard'),
    backdrop: document.querySelector('#pin-discard-backdrop'),
    onDiscard: () => {
      const run = pendingSwitch;
      pendingSwitch = null;
      const wasMove = Boolean(moving) && !draft;
      removeDraft();
      cancelMove({quiet: true});
      status(wasMove ? 'Spot move discarded.' : 'Pin draft discarded.');
      run?.();
    },
    // Keep: back to what was being done. A spot move has no form to focus (card F2b correction 6).
    onKeep: () => {
      pendingSwitch = null;
      if (draft) { panel.focusTitle(); status('Still editing the pin draft.'); }
      else if (moving) status('Still moving the spot.');
    },
  });
  // The chrome over the canvas (frame.js covers: panels, the pill, the card, the cube, the tree, the lane), in canvas px: a
  // turn to a pin keeps the pin clear of them.
  const coversInCanvas = () => {
    if (!viewer.ready) return [];
    const canvas = viewer.getCanvas().getBoundingClientRect();
    return coverRects().map(rect => ({x: rect.left - canvas.left, y: rect.top - canvas.top, width: rect.width, height: rect.height}));
  };
  const overlay = createPinOverlay({host: document.querySelector('#pin-overlay'), stage, cardHost: document.querySelector('#menu-slot'), doc: lab.doc, context: {
    // Card L43: a head this person may not move never drags or resets.
    canMove: id => canMove(id),
    items: () => pinItems(),
    projector: () => lab.makeProjector(),
    displayPoint: pin => pinDisplayPoint(pin, lab.partOffset(pin.anchor?.partId)),
    partShown: partId => lab.visibility.get(partId) !== false,
    // Card TX1 item 11: a part at exactly 0% opacity fades its pins (the part's own opacity, not see-through).
    partClear: partId => (lab.opacityByPart?.get(partId) ?? 1) <= 0,
    userHidden: id => userHidden().has(id),
    filteredOut: id => filterHides(id),
    litId: () => litId,
    wireframe: () => lab.preferences.displayMode === 'wireframe',
    viewSignature: () => viewSignature(),
    towardsCamera: point => towardsCameraAt(point),
    floatStep: () => Math.max(lab.modelDiagonal * 0.01, 1e-3),
    rayAt: (clientX, clientY) => viewer.ready ? viewportRay({viewer, clientX, clientY}) : null,
    pickAt: (x, y) => pickAt(x, y),
    depthOf: point => depthOf(point),
    depthTolerance: (point, pin) => depthTolerance(point, pin),
    canvas: () => viewer.ready ? viewer.getCanvas() : null,
    // Clicking a head opens its issue and turns the view to it (card PN1 item 5, Pin extras 2).
    onOpen: id => openPin(id, {turn: true}),
    onHeadOffset: (id, offset, phase) => setHeadOffset(id, offset, phase),
    cuts: () => lab.section?.hasCuts ? lab.section.state : null,
    capTester: options => lab.capTester(options),
    viewHeld: () => lab.viewHeld(),
    onStates: states => onHiddenStates(states),
    onHeadsMoved: () => lab.headsMoved(),
    raiser: pin => raiserOf(pin),
    footAlong: (pin, world) => footAlong(pin, world),
    // Card PN2: the fan is a surface on K1's close layer.
    dismiss: () => lab.dismiss || null,
    layoutRects: () => ({tags: [...stage.querySelectorAll(TAG_SELECTOR)].map(element => element.getBoundingClientRect()).filter(rect => rect.width && rect.height),
      covers: coverRects(),
      // A pin whose foot is under these is not drawn (wave 1 visual 5 and 6; DECISIONS "Wave 1 visual check calls").
      hides: [...document.querySelectorAll(HIDING_COVERS)].map(element => element.getBoundingClientRect()).filter(rect => rect.width && rect.height)}),
    // The hover card: a saved pin's title, severity, kind, spot and who raised it. None for the draft.
    hoverFacts: id => { const pin = pins.find(item => item.id === id); return pin ? hoverCardContent(pin, raiserOf(pin), pinTarget(pin)) : null; }, // L27: the re-found entity
    // Card 2.59: a pin behind its callout's mark is not drawn; the card from the mark sits at the mark.
    behindMark: pin => behindMark(pin),
    markSpot: calloutId => lab.calloutMarkSpot?.(calloutId) || null,
    onPlaced: placedNow => syncLitMark(placedNow),
  }});

  // Card 2.59 (batch-2 R1 1A, R3 8A, R4 5A; B9-9): a pin stands behind its callout's issue mark while it is linked to the
  // callout (`calloutId`), still sits on its anchor (pinSitsOnAnchor, call 20), the callout is drawn now (the annotation
  // overlay's one answer, `drawn`) and the mark counts it (one of linkedPins' open pins: a resolved one never is). Any
  // callout type that can raise an issue: frames, datums, text, finishes and welds.
  function standsForMark(pin) {
    const id = pin?.calloutId;
    if (!id || !lab.loaded || notOpen.has(pin.id)) return false;
    const record = lab.calloutRecord?.(id);
    return Boolean(record) && pinSitsOnAnchor(pin, record) && linkedPins(id).some(linked => linked.id === pin.id);
  }
  function behindMark(pin) { return standsForMark(pin) && lab.calloutDrawn?.(pin.calloutId) === true; }
  // Card 2.59 (batch-2 R1 2A; B9-13; fix round 1): the open issue is never shown nowhere. Whenever the open pin stands behind
  // its callout's mark (opened there, or moved there while open: Callouts shown, a push onto the anchor, the callout back,
  // the issue reopened), its callout wears 2.50's ring, lit without a turn (openPin turns to the same spot); when the issue
  // closes, another opens, or its pin leaves the mark (moved off, resolved, the callout hidden or gone), the ring goes and
  // the open head shows it. Run after each place of the pins, where `drawn` is seen. The light is set before it is lit, so
  // the place that lighting runs again finds it and does nothing. While it stays set, nothing is lit again: a list light of
  // another callout, or a click that clears the ring, is never taken back.
  function syncLitMark({openId = null, behindMark: calloutId = null} = {}) {
    if (litMark && (litMark.pinId !== openId || litMark.calloutId !== calloutId)) dropLitMark();
    if (litMark || !openId || !calloutId) return;
    litMark = {pinId: openId, calloutId};
    lab.lightCallout?.(calloutId, {turn: false});
  }
  function dropLitMark() {
    if (!litMark) return;
    const {calloutId} = litMark;
    litMark = null;
    lab.unlightCallout?.(calloutId);
  }
  // Card 2.59 (B9-7, B9-10): the pointer over a callout's mark shows its pin's hover card at the mark: the one open issue's,
  // or with two or more the worst one's, as 2.47's list orders them.
  function markHover(calloutId, options = {}) {
    // Fix round 2 (call 8): the open issue shows no card from the mark (it is on the side card); a badge shows the worst of
    // the others.
    const linked = linkedPins(calloutId).filter(pin => pin.id !== selection.openPinId);
    if (!linked.length) return false;
    const worst = linked.length === 1 ? linked[0] : worstFirst(linked.map(pin => ({id: pin.id, severity: shownSeverity(pin.severity)})))[0];
    return overlay.requestMarkCard(worst.id, calloutIdOf(calloutId), options);
  }

  // What the heads keep clear of appearing or going (a Measure tag, the Measure card, the side card overlay) lays them out
  // again once the view is still (card PN2). Tags moving each frame are not watched: they keep clear of heads themselves.
  if (globalThis.MutationObserver) {
    // Only a change in which of them show counts (an unchanged `hidden` written every frame is not one).
    let shownKey = '';
    const relayout = new MutationObserver(records => {
      // speed-up-cad-viewer-frames (design Decision 4): a `hidden` written with the presence it already had changes
      // nothing (about ten such writes a frame woke this observer); its stage-wide query is skipped for them.
      if (onlyUnchangedAttributes(records)) return;
      const key = coversShownKey(stage, document);
      if (key === shownKey) return;
      shownKey = key;
      overlay.relayout();
    });
    const watch = (element, options) => { if (element) relayout.observe(element, options); };
    watch(stage.querySelector?.('#dimension-overlay'), {attributes: true, attributeFilter: ['hidden'], attributeOldValue: true, subtree: true, childList: true});
    for (const selector of RELAYOUT_COVERS) watch(document.querySelector(selector), {attributes: true, attributeFilter: ['hidden'], attributeOldValue: true});
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Where a resting click landed (select first, BEHAVIOUR 4.2)
  // ---------------------------------------------------------------------------------------------------------------

  // A resting component click: the part's front face under the cursor when there is one.
  function componentClickAnchor(hit, hits = []) {
    const partId = hit?.entity?.partId;
    if (!partId) return null;
    const face = hit.entity.kind === 'face' && finitePoint(hit.point) ? hit
      : hits.find(item => item.entity.kind === 'face' && item.entity.partId === partId && finitePoint(item.point));
    const source = face || (finitePoint(hit.point) ? hit : null);
    return source ? {partId, sourcePoint: toSource(source.point, partId), faceIndex: face ? face.entity.index : null} : null;
  }

  // A resting face or edge click keeps its standard point (table 3): the clicked spot on a face; the snapped spot on
  // an edge (endpoint, midpoint or on the line, following the snap toggle and Alt). A vertex needs none.
  function restingClickPoint(hit, at) {
    const entity = hit.entity;
    if (entity.kind === 'face' && finitePoint(hit.point)) return {sourcePoint: toSource(hit.point, entity.partId), snap: 'on-face'};
    if (entity.kind !== 'edge') return null;
    if (at && Number.isFinite(at.clientX) && viewer.ready) {
      const rect = viewer.getCanvas().getBoundingClientRect();
      const candidates = snapCandidates({hovers: [{kind: 'edge', index: entity.index, point: hit.point}], shape: lab.partById.get(entity.partId)?.shape,
        snap: lab.payload?.snapGeometry?.[entity.partId] || null, cursor: {x: at.clientX - rect.left, y: at.clientY - rect.top},
        project: lab.makeProjector().project, offset: lab.partOffset(entity.partId), keep: lab.cutKeep()});
      // Card UX2: the Snap menu's kinds narrow the resting edge point too (an off kind falls back to the plain edge point).
      const active = lab.snapping();
      const best = chooseSnap(candidates, {kinds: narrowSnapKinds(restingEdgeSnapKinds({snapping: active}),
        {chosen: lab.snapKinds?.(), plain: restingEdgeSnapKinds({snapping: false}), active})});
      if (best) return {sourcePoint: [...best.sourcePoint], snap: best.kind};
    }
    return finitePoint(hit.point) ? {sourcePoint: toSource(hit.point, entity.partId), snap: 'on-edge'} : null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Camera helpers
  // ---------------------------------------------------------------------------------------------------------------

  // One scratch vector for the camera's view direction, reused on every call (code review 5: towardsCameraAt and depthOf
  // run for every pin on every pass).
  let scratch = null;
  const viewDirection = camera => camera.getWorldDirection(scratch ||= new window.THREE.Vector3());

  // Unit vector from a point towards the camera (the view direction reversed for the orthographic camera).
  function towardsCameraAt(point) {
    const camera = viewer.camera.getCamera();
    if (camera.isOrthographicCamera || !finitePoint(point)) {
      const direction = viewDirection(camera);
      return [-direction.x, -direction.y, -direction.z];
    }
    const offset = [camera.position.x - point[0], camera.position.y - point[1], camera.position.z - point[2]];
    const length = Math.hypot(...offset) || 1;
    return offset.map(value => value / length);
  }

  // Distance along the view direction, so a picked surface and a pin compare by depth.
  function depthOf(point) {
    if (!finitePoint(point) || !viewer.ready) return null;
    const camera = viewer.camera.getCamera();
    const direction = viewDirection(camera);
    return (point[0] - camera.position.x) * direction.x + (point[1] - camera.position.y) * direction.y + (point[2] - camera.position.z) * direction.z;
  }

  // One GPU pick texel (2 / devicePixelRatio CSS px) in mm at the pin, then pinDepthTolerance.
  function depthTolerance(point, pin) {
    if (!viewer.ready) return 0;
    const camera = viewer.camera.getCamera();
    const height = viewer.getCanvas().getBoundingClientRect().height || 1;
    const perCss = camera.isOrthographicCamera ? (camera.top - camera.bottom) / (camera.zoom || 1) / height
      : 2 * Math.tan(camera.fov * Math.PI / 360) * Math.max(depthOf(point) || 0, 1e-6) / height;
    const texelWorld = perCss * 2 / Math.max(0.5, window.devicePixelRatio || 1);
    return pinDepthTolerance({texelWorld, direction: fromXYZ(pin.normal), towardsCamera: towardsCameraAt(point), target: pin.anchor?.target,
      floor: lab.modelDiagonal * 1e-4});
  }

  function cameraState() {
    const camera = viewer.camera.getCamera();
    return {position: toXYZ(viewer.getCameraPosition()), target: toXYZ(viewer.getCameraTarget()), up: toXYZ(camera.up.toArray()),
      zoom: viewer.getCameraZoom(), projection: camera.isOrthographicCamera ? 'orthographic' : 'perspective'};
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Picking
  // ---------------------------------------------------------------------------------------------------------------

  // The whole part at the clicked spot on its surface (Component setting), from the CPU hits.
  function partPickAt(hits, clientX, clientY, partId = null) {
    const own = partId ? hits.filter(hit => hit.entity.partId === partId) : hits;
    if (!own.length) return null;
    const frontFace = own.find(hit => hit.entity.kind === 'face');
    const hit = frontFace || own[0];
    const ray = viewportRay({viewer, clientX, clientY});
    const onFace = frontFace && ray ? rayFaceHit({shape: lab.partById.get(hit.entity.partId)?.shape, faceIndex: frontFace.entity.index, ray,
      offset: lab.partOffset(hit.entity.partId), keep: lab.cutKeep()}) : null;
    const sourcePoint = onFace?.sourcePoint || (finitePoint(hit.point) ? toSource(hit.point, hit.entity.partId) : null);
    return sourcePoint ? {target: 'part', snap: null, entity: null, partId: hit.entity.partId, faceIndex: frontFace ? frontFace.entity.index : null, sourcePoint} : null;
  }

  // Comment picking (BEHAVIOUR 1.1 and 2) from the CPU hits under a point: the front surface only, then the snapping
  // engine with Comment's own setting.
  function commentPickAt(hits, clientX, clientY) {
    if (!hits.length || !viewer.ready) return null;
    const current = selection.modeFor('comment');
    if (current === 'component') return partPickAt(hits, clientX, clientY);
    const ray = viewportRay({viewer, clientX, clientY});
    const frontFace = hits.find(hit => hit.entity.kind === 'face');
    const surface = frontFace
      ? hits.filter(hit => hit.entity.kind === 'face' ? hit === frontFace : hit.depth <= frontFace.depth + Math.max(1e-4, frontFace.depth * 1e-4))
      : hits;
    const rect = viewer.getCanvas().getBoundingClientRect();
    const cursor = {x: clientX - rect.left, y: clientY - rect.top};
    const {project} = lab.makeProjector();
    const byPart = new Map();
    for (const hit of surface) {
      if (!byPart.has(hit.entity.partId)) byPart.set(hit.entity.partId, []);
      byPart.get(hit.entity.partId).push({kind: hit.entity.kind, index: hit.entity.index, point: hit.point});
    }
    const keep = lab.cutKeep();
    const candidates = [...byPart].flatMap(([partId, hovers]) => snapCandidates({hovers, shape: lab.partById.get(partId)?.shape,
      snap: lab.payload.snapGeometry?.[partId] || null, cursor, project, ray, offset: lab.partOffset(partId), depthTolerance: lab.modelDiagonal * 0.01, keep})
      .map(candidate => ({...candidate, partId})));
    // Card UX2: the Snap menu's kinds narrow Place Pin's snaps (an off kind falls back to the plain pick).
    const snapping = lab.snapping();
    const wireframe = lab.preferences.displayMode === 'wireframe';
    const allowed = narrowSnapKinds(commentSnapKinds(current, {snapping, wireframe}), {chosen: lab.snapKinds?.(), plain: commentSnapKinds(current, {snapping: false, wireframe}), active: snapping});
    const pick = resolveCommentPick(candidates.filter(candidate => allowed.includes(candidate.kind)), {mode: current, snapping, wireframe});
    if (!pick) return null;
    return {target: pick.target, snap: pick.snap, entity: pick.entity, partId: pick.candidate.partId,
      faceIndex: pick.target === 'face' ? pick.entity.index : null, sourcePoint: [...pick.candidate.sourcePoint]};
  }

  // The pin exactly as the hover showed it at the press (F2a correction 11).
  function hoverPick(target, hits, clientX, clientY) {
    if (!target) return null;
    if (target.kind === 'component') return partPickAt(hits, clientX, clientY, target.partId);
    // Card MX2 (3A, gap 23): a "Cut surface" pin on the hovered cap face, at the snapped point, along the cap's normal.
    if (target.kind === 'cap') return target.pin?.cap ? {target: 'cap', snap: target.pin.snap, entity: null, partId: target.partId, faceIndex: null,
      sourcePoint: [...target.pin.sourcePoint], cap: target.pin.cap, capNormal: target.pin.normal} : null;
    const snap = target.snap;
    if (!snap || !finitePoint(snap.sourcePoint)) return null;
    const picked = commentTarget({kind: snap.kind, entity: snap.entity, via: snap.via}, selection.modeFor('comment'));
    if (!picked) return null;
    return {...picked, partId: target.partId, faceIndex: picked.target === 'face' ? picked.entity.index : null, sourcePoint: [...snap.sourcePoint]};
  }

  function missText() {
    const current = selection.modeFor('comment');
    if (current === 'edge') return 'No edge within 6 px. Click on or next to an edge to place the pin.';
    if (current === 'vertex') return 'No vertex within 6 px. Click next to a vertex to place the pin.';
    return 'Click a part to place the pin.';
  }

  // Arm first (BEHAVIOUR 4.1): a valid click drops the draft and opens compose; a new valid click moves it. With a press
  // hover (`hover` given, possibly null) the click places exactly what the hover showed.
  function placeFromClick({outcome, hits, clientX, clientY, hover}) {
    const pick = hover !== undefined ? hoverPick(hover, hits, clientX, clientY)
      : outcome?.kind === 'pick' ? commentPickAt(hits, clientX, clientY) : null;
    if (!pick) { status(missText()); return; }
    if (moving) { onAnchorCommit(pick); return; }
    closeOpenPin();
    placeDraft(pick);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Draft, arming, save
  // ---------------------------------------------------------------------------------------------------------------

  // The draft pin at a pick or a selection's standard point. Direction per table 3; the point is saved assembled; the
  // camera view is saved with it (F2a correction 5).
  // A spot as a draft pin: the saved point, direction per table 3, anchor, the camera and, on a cut model, the whole cut
  // (card F2b change 2). Shared by a new draft and Move spot.
  // use-measured-pick-window (design Decision 2): the anchor's tolerance is its face's display tolerance on a face, the
  // largest of its part's faces on a cut surface, and PIN_TOLERANCE_MM on an edge, vertex, centre or whole part.
  function spotTolerance(pick) {
    if (pick.target === 'face' && pick.entity?.kind === 'face' && Number.isInteger(pick.entity.index)) return lab.faceToleranceMm?.(pick.partId, pick.entity.index) ?? PIN_TOLERANCE_MM;
    if (pick.target === 'cap') return lab.partCapToleranceMm?.(pick.partId) ?? PIN_TOLERANCE_MM;
    return PIN_TOLERANCE_MM;
  }
  function spotAt(pick, severity) {
    const partId = pick.partId;
    const componentId = lab.assembly.partToComponent.get(partId) || null;
    const offset = lab.partOffset(partId);
    const world = pick.sourcePoint.map((value, index) => value + offset[index]);
    const {direction} = pinDirection({target: pick.target, entity: pick.entity, faceIndex: pick.faceIndex, shape: lab.partById.get(partId)?.shape,
      snap: lab.payload?.snapGeometry?.[partId] || null, sourcePoint: pick.sourcePoint, towardsCamera: towardsCameraAt(world), capNormal: pick.capNormal || null});
    return buildPinDraft({target: pick.target, snap: pick.snap, entity: pick.entity, partId, componentId,
      occurrenceLabel: occurrenceByComponent.get(componentId) || lab.partComponentName(partId), sourcePoint: pick.sourcePoint, direction,
      generation: lab.payload?.generation, topology: lab.partById.get(partId)?.topologyDigest || null, toleranceMm: spotTolerance(pick),
      severity, cameraState: cameraState(), savedCut: lab.section?.hasCuts ? lab.section.state : null, cap: pick.cap || null});
  }

  function placeDraft(pick) {
    if (!mayCreateIssue()) return;
    const next = spotAt(pick, draft ? draft.severity : labForm() ? panel.severity : null);
    if (!next) { status('That spot cannot hold a pin.'); return; }
    const moving = Boolean(draft);
    // Card 2.46 (batch-1 R6 13A): a raised draft keeps its callout when a placing click moves it.
    const calloutId = draft?.calloutId || null;
    // Card L10: with the host's form the draft keeps what the form sent (updateDraft) when it moves.
    draft = {...next, id: 'draft', title: '', ...(labForm() || !draft ? {} : {kind: draft.kind, title: draft.title}), ...(calloutId ? {calloutId} : {})};
    // The composer lives in the side card: a folded card shows (card U4). Card L10: the host's form is the host's.
    lab.showSideCard?.();
    if (labForm()) panel.openCompose(draft, {fresh: !moving});
    refresh();
    if (labForm()) panel.focusTitle();
    // "Draft pin on {target}. Add a title, pick a kind and severity, then Save", each part dropping as it is chosen, is
    // Comment's tool line while the draft is open (cards B1, L1 and U4, tier 3; notice-lane.js draftStepText).
    lab.emit('pindraft', {draft: draftView(), ...(placingFor ? {issueId: placingFor} : {}), ...(calloutId ? {calloutId} : {}), ...draftHead()});
  }
  // Card 2.46: the draft as `pindraft` hands it (D2 PinDraft); its callout goes beside it as the event's `calloutId`.
  const draftView = () => { const {calloutId, ...shown} = draft; return structuredClone(shown); };
  // Card 2.58 (CC146): the draft's dragged head beside it, as the event's `headOffset3d`, where and as the saved pin keeps
  // it (PinView.headOffset3d); none while the head is at rest. `sentHead` is what the host was last told.
  let sentHead = null;
  const draftHead = () => { sentHead = draft?.headOffset3d ?? null; return sentHead ? {headOffset3d: structuredClone(sentHead)} : {}; };

  // GT1a (N2A, option A): Raise issue on a GD&T item opens the pin editor pre-filled: a draft on the item's own feature (its
  // target, snap, entity, part, point and normal), the title named after the item, the description empty, kind and severity
  // unchosen. Place Pin arms as C would; the draft's toast and Escape rung are the pin draft's. A draft already open asks
  // first (the draft's own guard).
  // Card 2.46 (batch-1 R6 13A): `calloutId`, the callout raised from, stays on the draft (draft.calloutId, moves included)
  // and goes on every `pindraft` of it and onto the saved pin; nothing is written to the callout.
  function raiseIssue(pick, title, calloutId = null) {
    if (!mayCreateIssue()) return false;
    if (!lab.loaded || !pick) return false;
    const link = calloutIdOf(calloutId);
    const run = () => {
      if (!mayCreateIssue()) return;
      if (draft) removeDraft();
      moving = null;
      // 2.46 review fix 1: a raise is always a new issue (2.39), never the pin of the issue the fold's Place Pin was armed
      // for, so a later move's pindraft cannot carry that issue's id beside the callout's.
      placingFor = null;
      if (!armed) arm();
      closeOpenPin();
      const next = spotAt(pick, null);
      if (!next) { status('That spot cannot hold a pin.'); return; }
      draft = {...next, severity: null, id: 'draft', title: '', ...(link ? {calloutId: link} : {})};
      // Card 2.31: with the host's form the prefilled title goes with the draft (pindraft's draft.title); no lab form opens.
      if (!ownPinForm) draft = {...draft, title: String(title || '').slice(0, PIN_TITLE_MAX)};
      lab.showSideCard?.();
      if (ownPinForm) panel.openCompose(draft, {fresh: true});
      const field = ownPinForm ? document.querySelector('#pin-title') : null;
      if (field) { field.value = String(title || '').slice(0, PIN_TITLE_MAX); field.dispatchEvent(new Event('input', {bubbles: true})); }
      refresh();
      lab.syncInspectionUi();
      if (ownPinForm) panel.focusTitle();
      lab.emit('pindraft', {draft: draftView(), raised: true, ...(link ? {calloutId: link} : {}), ...draftHead()});
    };
    if (guardDraftLoss(run)) return true;
    run();
    return true;
  }
  // GT1a: a pick as a spot (a pin draft's position, normal and anchor), for GT1's anchors and the anchor handle.
  const spotFor = pick => (pick && lab.loaded ? spotAt(pick, null) : null);

  // Cancel or Escape (pin-draft rung): the draft goes; Comment stays armed for the next click.
  function removeDraft() {
    if (!armed) placingFor = null;
    if (!draft) return false;
    const hadFocus = panel.ownsFocus();
    draft = null;
    panel.closeCompose();
    refresh();
    if (hadFocus) stage.focus({preventScroll: true});
    return true;
  }

  function disarm() {
    const was = armed || Boolean(draft) || Boolean(moving);
    armed = false;
    placingFor = null;
    moving = null;
    overlay.setGhost(null);
    removeDraft();
    // Comment's mode lasts while it is armed (card U4).
    lab.toolEnded?.();
    lab.syncInspectionUi();
    lab.scheduleHover();
    return was;
  }

  // Card 2.67 item 7 (5.29 call 6, CC184): the pin whose undo was skipped and the line said for it, so a host that learns the
  // mover's name late can say it again with that name (`pins.renameUndoSkipped`), as `pins.stale` does for M5A's line.
  let undoSkippedSaid = null;
  function sayUndoSkipped(id, name) {
    const text = undoSkippedLine(name);
    undoSkippedSaid = {id: String(id), text};
    lab.setStatus(text, {kind: 'warning'});
  }
  // The same line with a new name, only while it is still the line on screen (`shownText`, the lab's notice as drawn) and
  // for the same pin; true when the line changed. Nothing else is touched: the dropped step stays dropped.
  function renameUndoSkipped(issueId, byName, shownText) {
    const name = typeof byName === 'string' ? byName.trim() : '';
    if (!undoSkippedSaid || !name || undoSkippedSaid.id !== String(issueId) || shownText !== undoSkippedSaid.text) return false;
    const text = undoSkippedLine(name);
    if (text === undoSkippedSaid.text) return false;
    sayUndoSkipped(issueId, name);
    return true;
  }

  // Card 2.67 (5.28 call 1): the host's `pins.stopPlace()`. Place Pin ends, with or without a draft, as Stop placing ends
  // it, but quietly: no line and no discard question (the host asked its own). A spot move is not Place Pin and is left
  // as it is. Returns whether anything ended.
  function stopPlace() {
    if (moving || (!armed && !draft)) return false;
    pendingSwitch = null;
    if (confirm.open) confirm.dismiss();
    disarm();
    return true;
  }

  function mayCreateIssue() {
    if (lab.canCreateIssue?.() !== false) return true;
    stopPlace();
    status(lab.createDisabledReason || 'You do not have permission to create issues here.');
    return false;
  }

  function refreshAccess() {
    if (lab.canCreateIssue?.() === false) stopPlace();
    renderRows();
    lab.syncInspectionUi();
  }

  // Arming (C, the menu's Comment, Move spot) ends the current message first (card B1 correction round).
  function arm() {
    lab.clearMessage?.();
    armed = true;
    if (lab.mode !== 'comments') lab.setInspector('comments');
    keepShownId = null;
    readHostUser(); // Card 2.34: the person the draft's head shows
  }

  // The resting selection is handed to the pin, as Measure takes it as A and B.
  function handOverSelection() {
    selection.clearResting();
    lab.clearComponentHighlight();
    lab.syncTreeState();
  }

  const selectFirst = (toolArmed) => selectFirstRequest({resting: selection.resting, componentAnchor: id => selection.componentAnchor(id),
    entityAnchor: entity => selection.entityAnchor(entity), toolArmed, shapeOf: id => lab.partById.get(id)?.shape,
    snapOf: id => lab.payload?.snapGeometry?.[id] || null});

  // C and the Comment button. Armed: C disarms. Otherwise Comment arms (the Comments panel opens, Measure disarms and
  // keeps its results); one resting target with no tool armed drops the draft at its standard point (select first).
  function toggle() {
    if (!mayCreateIssue()) return;
    if (!lab.loaded) return;
    if (armed) {
      const off = () => { disarm(); status('Place Pin off.'); };
      if (!guardDraftLoss(off)) off();
      return;
    }
    const request = selectFirst(lab.measuring || selection.sectionPickArmed);
    arm();
    if (request.kind === 'draft') {
      handOverSelection();
      placeDraft(request);
    } else if (request.reason === 'several') {
      // Arming itself shows as Comment's tool line (card B1); only the several-selected case needs a message.
      status('Place Pin: more than one item is selected. Click where the pin goes.');
    }
    lab.syncInspectionUi();
    lab.scheduleHover();
  }

  // Save: the pin is stored and drawn; Comment disarms and the viewer returns to Select (placing ends once saved, as the
  // app). A save the browser refused keeps the one-time storage notice on screen (F2a correction 9).
  function savePin(fields) {
    if (!mayCreateIssue()) return;
    if (!draft) return;
    const pin = finalizePin(draft, fields, {id: newPinId(), raisedBy: currentRaiser()});
    // The form's order (card S1): title, kind, severity.
    if (!pin) { status(!String(fields?.title || '').trim() ? 'Add a title to save the pin.' : !kindOf(fields?.kind) ? `${CHOOSE_KIND}.` : !severityOf(fields?.severity) ? `${CHOOSE_SEVERITY}.` : 'The pin could not be saved.'); return; } // S1 review 11: no repeated title message
    const storageWorked = !store.degraded;
    const saved = store.add(pin) || pin;
    const noticeJustShown = storageWorked && store.degraded;
    pins = store.list();
    keepShownId = saved.id;
    resolveAnchor(saved);
    const hadFocus = panel.ownsFocus();
    draft = null;
    panel.closeCompose();
    armed = false;
    overlay.setGhost(null);
    refresh();
    if (hadFocus) stage.focus({preventScroll: true});
    lab.toolEnded?.();
    lab.syncInspectionUi();
    lab.scheduleHover();
    if (!noticeJustShown) status(pinSavedLine(saved.title));
    lab.emit('pinsaved', {pin: structuredClone(saved)});
  }

  // Card 2.48 (R1 10A, R4 5A; call 16): Enter over the viewer with a draft open. The lab's form saves as Save issue does (a
  // field missing: its words on the line and focus on it); the host's form hears host.submitDraft() (main.js reads the
  // member at the press; left out, nothing), and a host that throws is reported. A draft for an existing issue (the fold's
  // Place Pin) has no form: the host commits it on its own. True when something was asked of a form.
  function submitDraft() {
    if (!mayCreateIssue()) return false;
    if (!draft || placingFor) return false;
    if (labForm()) { panel.trySave(); return true; }
    try { return Boolean(lab.submitDraft?.()); } catch (error) { reportHostError(error); return true; }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Open, close, delete, fly
  // ---------------------------------------------------------------------------------------------------------------

  // Open a pin (BEHAVIOUR 4.3): its geometry highlights through the committed list and its list row is selected. While
  // Measure is armed the pin opens without leaving Measure or switching panels (F2a ruling 3B); the row shows when
  // Comments opens.
  //
  // Card PN1 (reverses BEHAVIOUR 4.3 and Q7): a head click, ] and [, the issue list and menu C's Open issue turn the view
  // to the pin (`turn`, turnToPin: the least turn, the zoom kept). Move spot and See inside from menu C open without a
  // turn. A pin the user hid shows again, with a one-off "Pin shown." (item 9).
  //
  // Opening also brings back what the pin needs (card F2b changes 2 and 4, Q3 and Q5), as one Undo step: the hidden
  // solids of its part, and its saved cut when that differs from the current cut (the explode amount stays). Opening
  // another pin, or while a spot move of another pin is in progress, asks first.
  function openPin(id, {turn = false} = {}) {
    const pin = pins.find(item => item.id === id);
    if (!pin) return;
    if (moving && moving.id !== id && guardDraftLoss(() => openPin(id, {turn}))) return;
    const wasHidden = userHidden().delete(id);
    if (keepShownId !== id) keepShownId = null;
    if (hasRestingSelection(selection.resting)) { selection.clearResting(); lab.clearComponentHighlight(); }
    const previous = selection.openPinId;
    selection.openPin(id);
    // See inside belongs to the pin it was turned on for: opening another pin ends it.
    if (previous && previous !== id) endSeeInside(previous);
    const partIds = pinPartIds(pin);
    const plan = pinRevealPlan({pin, partIds, isHidden: partId => lab.visibility.get(partId) === false,
      currentCut: lab.section?.hasCuts ? lab.section.state : null, cutHidden: cut => cutAwayUnder(pin, cut)});
    const partShown = plan.showPartIds.length > 0;
    lab.revealForPin(plan);
    // The side card shows the opened issue whenever it is shown (card U4): opening a pin no longer switches the tool.
    lab.syncTreeState();
    refresh();
    const flight = turn ? planTurn(pin) : null;
    if (flight?.moved) runFlight(pin, flight);
    // A cap between the camera the open ends at and the pin hides it too (card F2b correction 2): say so.
    const notes = [...(wasHidden ? [PIN_SHOWN_NOTE] : []), ...plan.notes];
    if (!notes.includes(SECTION_HIDES_NOTE) && behindCapAfterOpen(pin, flight)) notes.push(SECTION_HIDES_NOTE);
    const note = resolved.get(id)?.note;
    // Commas, not "·" (Jimmy's rule).
    status([`${pin.title}, ${kindLabel(pin.kind)}, ${severityLabel(pin.severity)}, on ${pinTarget(pin)}.`, partShown ? `Shown again: ${cleanName(pin.anchor?.occurrenceLabel)}.` : '',
      ...notes, note || ''].filter(Boolean).join(' '));
    lab.emit('pinopen', {id, turn, shown: plan.showPartIds, cutRestored: Boolean(plan.cut), notes, unhidden: wasHidden});
  }

  // Is the opened pin behind a cap of the (possibly just restored) cut, seen from where the camera ends up: the view a
  // turn ends at, else the current one?
  function behindCapAfterOpen(pin, flight) {
    if (!lab.section?.hasCuts || lab.visibility.get(pin.anchor?.partId) === false || cutAwayUnder(pin, lab.section.state)) return false;
    const to = flight?.to;
    const camera = to ? {position: to.target.map((value, index) => value + to.direction[index] * to.distance), direction: to.direction.map(value => -value),
      orthographic: Boolean(viewer.camera.getCamera().isOrthographicCamera)} : null;
    const behind = lab.capTester({camera});
    const world = pinDisplayPoint(pin, lab.partOffset(pin.anchor?.partId));
    return Boolean(behind && world && behind(world));
  }

  // Every solid of the pin's leaf component (a part is one row of the tree), else its own solid.
  function pinPartIds(pin) {
    const component = pin.anchor?.componentId && lab.assembly.byId.get(pin.anchor?.componentId) ? pin.anchor?.componentId : lab.assembly.partToComponent.get(pin.anchor?.partId);
    const ids = component ? lab.assembly.byId.get(component)?.partIds || [] : [];
    // Card 2.27 (CC51): a pin with no lab anchor names no part.
    return ids.length ? [...ids] : [pin.anchor?.partId].filter(Boolean);
  }

  // Is the pin's drawn point on the cut-away side of a cut state?
  function cutAwayUnder(pin, cut) {
    if (!cut) return false;
    const world = pinDisplayPoint(pin, lab.partOffset(pin.anchor?.partId));
    return Boolean(world) && !pointPassesCuts(world, cut);
  }

  // Closing the pin (Escape's selection rung, a blank click, a pick, another pin) ends See inside and a spot move.
  function closeOpenPin({sync = true} = {}) {
    const was = selection.closePin();
    if (!was) return false;
    endSeeInside(was);
    if (keepShownId === was) keepShownId = null;
    if (moving?.id === was) cancelMove({quiet: true});
    refresh();
    if (sync) lab.syncInspectionUi();
    return true;
  }

  // Back to the list from the opened issue (card U4): the pin closes as Escape's selection rung closes it, ending See
  // inside; a spot move in progress is cancelled first, with its own message. Card 2.71 (CC212): true when it closed a
  // pin, false when none was open (commands.pins.close). Unsent strokes stay queued: closing a pin never touches them.
  function backToList() {
    if (!selection.openPinId) return false;
    const wasMoving = Boolean(moving);
    if (wasMoving) cancelMove();
    closeOpenPin();
    lab.syncTreeState();
    if (!wasMoving) status('Pin closed.');
    return true;
  }

  // Reset head (card U4, Pin actions; card PN1 menu C): the head goes back to floating at rest, as a double-click on it
  // does (F4 change 4): its 3D offset is cleared. Nothing to save when it is already there.
  function resetHead(id) {
    const pin = pins.find(item => item.id === id);
    if (!pin || !canMove(id)) return;
    if (headAtRest(pin)) { status(`${pin.title} is already at its rest position.`); return; }
    setHeadOffset(id, null, 'reset');
    overlay.refresh();
    lab.headsMoved();
  }

  // Hide this pin (card PN1 item 9, gap 22): hidden for the session, for this file. Opening it from the list shows it
  // again. The open pin closes first (its See inside and spot move end with it).
  function hidePin(id) {
    const pin = pins.find(item => item.id === id);
    if (!pin || !store.key) return;
    if (selection.openPinId === id) closeOpenPin();
    userHidden().add(id);
    refresh();
    lab.headsMoved();
    status(withStop(`Pin hidden: ${pin.title}`));
    lab.emit('pinhidden', {id});
  }

  // Card PN3, the Place Pin menu. Hide all: every pin of this file hidden for the session (the open pin closes first).
  // Show all: every hide cleared (the menu clears its filters). Reset all heads: every dragged head back at rest, saved
  // in place, one message. Each returns how many pins it changed.
  function hideAll() {
    if (!store.key) return 0;
    const hidden = userHidden();
    const ids = pins.map(pin => pin.id).filter(id => !hidden.has(id));
    if (!ids.length) return 0;
    if (selection.openPinId && ids.includes(selection.openPinId)) closeOpenPin();
    for (const id of ids) hidden.add(id);
    refresh();
    lab.headsMoved();
    lab.emit('pinshidden', {ids});
    return ids.length;
  }
  function showAllPins() {
    const hidden = userHidden();
    const ids = [...hidden];
    hidden.clear();
    if (ids.length) { refresh(); lab.headsMoved(); }
    lab.emit('pinsshown', {ids});
    return ids.length;
  }
  function resetAllHeads() {
    const moved = pins.filter(pin => !headAtRest(pin) && canMove(pin.id));
    if (!moved.length) return 0;
    for (const pin of moved) store.update({...pin, headOffset3d: null});
    pins = store.list();
    refresh();
    lab.headsMoved();
    for (const pin of moved) saveHeadToHost(pin.id, null, pin.headOffset3d ?? null); // Card 2.37
    lab.emit('pinheadsreset', {ids: moved.map(pin => pin.id)});
    return moved.length;
  }

  // Card L13: the Place Pin menu's filters and the host's list together draw the heads and the list.
  function applyFilters({filtersChanged = false} = {}) {
    const ids = [...new Set([...menuOut, ...hostOut])];
    const gate = nextFilterGate({filteredOut, keepShownId}, ids, {filtersChanged});
    if (!gate.changed) return;
    filteredOut = gate.filteredOut;
    keepShownId = gate.keepShownId;
    refresh();
    lab.headsMoved();
  }
  // ] and [ (card PN1 item 8, 1A, gap 20): the next or previous shown pin in the list order, wrapping at the ends; each
  // opens with turnToPin. Every hidden pin is skipped (coordinator, code review 8): the user's hides, the filters, and
  // pins hidden with their part or by the cut (the overlay's hiddenStates).
  // Card L13: with the host's order the pins are stepped in it (`pins` here is that order; the others follow and stay
  // hidden with hostOut). Issues with no pin on this model are not pins here, so fold and "Pinned on rev N" tiles are skipped.
  const pinsInHostOrder = () => inHostOrder(pins, hostOrder);
  function step(by, pins = pinsInHostOrder()) {
    if (!lab.loaded) return null;
    const hidden = new Set([...userHidden(), ...[...hiddenStates].filter(([, reason]) => reason).map(([pinId]) => pinId)]);
    // The filters as drawn: the open pin and a pin just saved are not filtered out (card PN3 code review 2).
    const filteredOut = shownFilteredOut();
    const id = stepPin(pins, selection.openPinId, by, {userHidden: hidden, filteredOut});
    if (!id) { status('No pins to step through.'); return null; }
    // Into a bubble: it fans out, so the pin shows (card PN2, coordinator call); only when the view does not turn (code
    // review 7): a turn would close the fan at once, and the open pin then stands on its own anyway.
    const pin = pins.find(item => item.id === id);
    const turns = Boolean(pin && planTurn(pin)?.moved);
    openPin(id, {turn: true});
    if (!turns) overlay.fanFor(id);
    return id;
  }

  function deletePin(id, {quiet = false, title = ''} = {}) {
    const pin = pins.find(item => item.id === id);
    if (!pin || !store.remove(id)) return false;
    pins = store.list();
    resolved.delete(id);
    versions.delete(id); // 2.37 review note
    spotVersions.delete(id); // 2.10 fix round
    notOpen.delete(id); // Card 2.46
    // Card 2.10a: the pin's unsent strokes go with it. Card 5.12a: so does a "Not saved" of its strokes when nothing else
    // waits (Retry would send nothing); with other pins' strokes waiting it stays, and Retry sends those.
    const failedHere = drawingState === 'failed' && drawingQueue[0]?.id === id;
    for (let index = drawingQueue.length - 1; index >= 0; index -= 1) if (drawingQueue[index].id === id && !(index === 0 && drawingBusy)) drawingQueue.splice(index, 1);
    if (failedHere && !drawingQueue.length) setDrawingState(null);
    if (moving?.id === id) cancelMove({quiet: true});
    if (selection.openPinId === id) { selection.closePin(); endSeeInside(id); }
    refresh();
    lab.syncInspectionUi();
    // Card L15 (2.10a, R4-3A, 39 M2A): the lab's side card is an issues stand-in; the app's wording (5.5: also after the
    // host deletes the issue through the lab's own trash). Card 5.12a: the host's title for it when it gives one.
    if (!quiet) status(issueDeletedLine(title || pin.title));
    // Card AN1: its drawings went with it (they are pin data).
    lab.emit('pindeleted', {id, drawings: hasDrawing(pin)});
    return true;
  }

  // Card 5.12a (63.36 A, 59.2 A, 39 M2A, L15; commands.pins.deleted): the host deleted this issue by its own UI (its tile's
  // trash, the opened issue's "…" Delete) and says so: the lab's own delete path runs, without asking the host again. The
  // pin goes (a head drag, a spot move and the open pin with it; its unsent strokes too) and the line reads "Issue deleted:
  // {title}.", the host's title first, else the pin's. With no pin drawn (a fold or "Pinned on rev N" tile, a pin already
  // removed) the line still says so when a title is known. The fold's Place Pin armed for it ends quietly. Once per issue:
  // a second call does nothing.
  function issueDeleted(issueId, {title = ''} = {}) {
    const id = issueId == null ? '' : String(issueId);
    if (!id || deletedIds.has(id)) return false;
    deletedIds.add(id);
    const words = typeof title === 'string' ? title.trim() : '';
    if (placingFor === id) disarm();
    if (overlay.dragId === id) overlay.cancelDrag();
    if (!deletePin(id, {title: words}) && words) status(issueDeletedLine(words));
    return true;
  }

  // Card L41 (port 2.20, D2 commands.pins): the host's pins, drawn as the lab draws its own. A pin changed or added
  // elsewhere replaces its record where it is and is found on the model again; a removal is quiet (the host said it).
  // Card 5.12a: an issue deleted in this viewer is not drawn again (a late push is older than the delete).
  // Card 2.46 (call 8): `status`, the issue's (PinView.status): a pin whose issue is not open leaves its callout's count.
  function upsertPin(record, {canMove = true, version, status} = {}) {
    if (record && isDeleted(record.id)) return null;
    const was = pins.find(item => item.id === record?.id) || null;
    const saved = store.update(record);
    if (!saved) return null;
    // 2.10b review fix 3: the host changed the pin's spot or strokes: the Undo history takes it (main.js rebasePin), so an
    // Undo, Redo or a cancelled gesture never puts back what the host just said.
    if (was) hostChanged(saved.id, was, saved);
    // Card 2.37: the host's version of the pin, sent back with a head save.
    if (typeof version === 'string' && version) versions.set(saved.id, version); else if (version === null) versions.delete(saved.id);
    // Card L43 (31.8A): Move spot, the head drag and Reset head follow the host's PinView.canMove (the author or a writer,
    // the issue open); the lab's own pins can always move.
    if (canMove === false) immovable.add(saved.id); else immovable.delete(saved.id);
    // Card 2.46: no status (an older host) reads as open, as the lab page's own pins.
    if (status == null || status === 'open') notOpen.delete(saved.id); else notOpen.add(saved.id);
    // 2.22 review: a spot move or head drag of a pin that can no longer move ends now (the server would refuse its save).
    if (canMove === false && moving?.id === saved.id) cancelMove({quiet: true});
    if (canMove === false && overlay.dragId === saved.id) overlay.cancelDrag();
    pins = store.list();
    resolved.delete(saved.id);
    resolveAnchor(saved);
    refresh();
    lab.syncInspectionUi();
    // Review of 2.20: the Place Pin filters apply again, as after the lab's own pin changes.
    lab.pinsChanged?.();
    return saved;
  }
  function replacePins(records, {canMove: movable = () => true, version: versionOf = () => undefined, status: statusOf = () => undefined} = {}) {
    const ids = new Set(records.map(record => record?.id));
    for (const pin of pins) if (!ids.has(pin.id)) deletePin(pin.id, {quiet: true});
    const saved = records.map(record => upsertPin(record, {canMove: movable(record.id), version: versionOf(record.id), status: statusOf(record.id)})).filter(Boolean);
    // Card L13 (2.9 review): the host's list as last shown applies to the new pins too (a replace after show).
    if (hostOrder) { const listed = new Set(hostOrder); hostOut = new Set(pins.filter(pin => !listed.has(pin.id)).map(pin => pin.id)); applyFilters(); }
    return saved;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // See inside (card F2b change 6; Q8; Jimmy 2A): a button in the opened pin's row
  // ---------------------------------------------------------------------------------------------------------------

  function toggleSeeInside(id) {
    const pin = pins.find(item => item.id === id);
    if (!pin) return;
    // From menu C the pin is not open yet: it opens first, without a turn (See inside belongs to the open pin, Q8).
    if (selection.openPinId !== id) openPin(id);
    if (selection.openPinId !== id) return;
    const on = lab.seeInsideId !== id;
    lab.setSeeInside(on ? id : null, on ? pinPartIds(pin) : []);
    renderRows();
    status(on ? `See inside: the other parts are see-through until ${pin.title} closes.` : 'See inside off.');
    lab.emit('seeinside', {id, on});
  }

  function endSeeInside(id) {
    if (!id || lab.seeInsideId !== id) return false;
    lab.setSeeInside(null, []);
    lab.emit('seeinside', {id, on: false});
    return true;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Move spot (card F2b change 7; DECISIONS "Draggable pins and labels" 2A; the app's onAnchorCommit)
  // ---------------------------------------------------------------------------------------------------------------

  // Arms a re-pick for the opened pin with Comment's Selection Mode and snapping; pressing it again cancels. A pin
  // draft is asked about first (the discard-safety rule).
  function toggleMove(id) {
    if (moving?.id === id) { cancelMove(); return; }
    startMove(id);
  }

  function startMove(id) {
    const pin = pins.find(item => item.id === id);
    if (!pin || !lab.loaded || !canMove(id)) return;
    if (draft && guardDraftLoss(() => startMove(id))) return;
    if (selection.openPinId !== id) openPin(id);
    if (selection.openPinId !== id) return;
    moving = {id};
    arm();
    refresh();
    lab.syncInspectionUi();
    lab.scheduleHover();
    // "Move spot: click the new spot for {title}" is the tool line while the move is armed (card B1, tier 3).
    lab.emit('pinmovearmed', {id});
  }

  function cancelMove({quiet = false} = {}) {
    if (!moving) return false;
    moving = null;
    armed = false;
    overlay.setGhost(null);
    refresh();
    lab.toolEnded?.();
    lab.syncInspectionUi();
    lab.scheduleHover();
    if (!quiet) status('Spot move cancelled. The pin stays where it was.');
    return true;
  }

  // The next valid click: the pin takes the new spot's point, direction, anchor, cut (when the model is cut) and
  // camera; its dragged head offset, words and severity stay. Saved at once, like the app's anchor move.
  function onAnchorCommit(pick) {
    const pin = pins.find(item => item.id === moving?.id);
    if (!pin) { cancelMove({quiet: true}); return; }
    const spot = spotAt(pick, pin.severity);
    const next = spot && movedPin(pin, spot);
    if (!next) { status('That spot cannot hold a pin.'); return; }
    const saved = store.update(next) || next;
    pins = store.list();
    resolveAnchor(saved);
    // Card 2.10b (CC103): a host pin's move is an Undo step; the lab page's is not (as at the freeze).
    const step = versions.has(saved.id) ? lab.recordPinMove?.(saved.id, spotOf(pin), spotOf(saved)) ?? null : null;
    // Card 2.51: on the lab page a Move spot is no step, but a pin that followed a Move anchor is in the history's spots:
    // every state that holds it takes the new spot, the Move anchor step included (`own`, 2.51 review fix 1), so neither
    // that step's Undo or Redo nor any later one takes the person's own move back (CC103, call 20).
    if (!versions.has(saved.id)) lab.pinRebase?.(saved.id, {spot: spotOf(saved), added: [], removed: [], own: true});
    // Card L16 (2.10a): and on the host's side, with the pin's version. 2.10 fix round: a refused move takes its step away.
    moveToHost(saved, pin, null, step);
    moving = null;
    armed = false;
    overlay.setGhost(null);
    refresh();
    lab.toolEnded?.();
    lab.syncInspectionUi();
    lab.scheduleHover();
    // Card AN1 (S3A): the drawings keep their own planes; the notice names the part they stay on.
    if (hasDrawing(saved)) status(spotMovedNotice(cleanName(pin.anchor?.occurrenceLabel) || lab.partComponentName(pin.anchor?.partId) || 'the part'));
    else status(`Spot moved: ${saved.title}, on ${targetText(saved)}.`); // "on" marks where the target starts (S1 review 4)
    lab.emit('pinanchorcommit', {id: saved.id, pin: structuredClone(saved)});
  }

  // Card AN1: a pin's drawings, saved at once (the lab's storage is synchronous; no chip, S2A). The list order stays.
  function updateDrawings(id, drawings) {
    const pin = pins.find(item => item.id === id);
    if (!pin) return false;
    const saved = store.update({...pin, drawings});
    // Review Minor 2: a store that could not take it (no model key, a malformed record) says so; nothing changes.
    if (!saved) return false;
    // Card L16 (2.10a): and on the host's side, per stroke; 2.10 fix round: only what the store took.
    queueDrawings(id, pinStrokes(pin), pinStrokes(saved));
    pins = store.list();
    renderRows();
    lab.emit('pindrawings', {id, strokes: (saved || pin).drawings?.strokes?.length ?? 0});
    return true;
  }

  function cancelFlight() {
    turnMove?.cancel();
    turnMove = null;
  }

  // The regions that cover the canvas (frame.js: panels, the strip, the cube, the tree, the lane, the side card
  // overlay).
  function coverRects() {
    return [...document.querySelectorAll(`${MODEL_COVERS}, ${PAGE_COVERS}`)]
      .map(element => element.getBoundingClientRect()).filter(rect => rect.width && rect.height);
  }

  // turnToPin (card PN1 item 4, turn-to-pin.js): the least turn that brings the pin's direction within 35 degrees of the
  // view, about the pin's point, keeping the zoom; the view centre moves only as far as needed to keep the pin clear of
  // the chrome. The pin's saved view is used only when it has no direction. Planned first, so an open can test what the
  // pin looks like from where the camera ends (card F2b correction 2).
  // view-cube-axes review fix 6 (C4): the orientation's Up for planTurnToPin, used only when the camera gives no up (the
  // viewer's camera always has one, so today's turns are unchanged).
  function modelUp() {
    const up = typeof lab.modelUp === 'function' ? lab.modelUp() : null;
    return Array.isArray(up) && up.length === 3 ? {modelUp: up} : {};
  }
  function planTurn(pin) {
    cancelFlight();
    if (!lab.loaded || !viewer.ready) return null;
    const camera = viewer.camera.getCamera();
    const rect = viewer.getCanvas().getBoundingClientRect();
    // Card AN1: a turn made for a drawing aims at the drawing's plane with a 10 degree limit (annotate-controller.js
    // turnRequest); a pin with no drawing keeps its own direction and the 35 degree limit.
    const drawing = lab.drawingTurn?.(pin) || null;
    const plan = planTurnToPin({point: pinDisplayPoint(pin, lab.partOffset(pin.anchor?.partId)), direction: drawing ? drawing.direction : fromXYZ(pin.normal),
      savedDirection: savedViewDirection(pin.cameraState), ...(drawing ? {limitDeg: drawing.limitDeg} : {}),
      camera: {position: viewer.getCameraPosition(), target: viewer.getCameraTarget(), up: camera.up.toArray(), orthographic: Boolean(camera.isOrthographicCamera),
        zoom: viewer.getCameraZoom(), fov: camera.fov, frustumHeight: camera.isOrthographicCamera ? camera.top - camera.bottom : null},
      viewport: {width: rect.width, height: rect.height}, covers: coversInCanvas(), ...modelUp()});
    if (plan && !plan.moved) lab.emit('pinflown', {id: pin.id, moved: false, via: plan.via, angleBefore: plan.angleBefore});
    return plan;
  }

  // Card AN1: the drawing turn from the "Turn to pin" button: the least turn that brings `direction` (the session's plane
  // normal) within `limitDeg` of the view, about `point`, with PN1's glide, covers and reduced-motion jump.
  function turnForDrawing({point, direction, limitDeg, onDone = () => {}} = {}) {
    cancelFlight();
    if (!lab.loaded || !viewer.ready) return null;
    const camera = viewer.camera.getCamera();
    const rect = viewer.getCanvas().getBoundingClientRect();
    const plan = planTurnToPin({point, direction, limitDeg,
      camera: {position: viewer.getCameraPosition(), target: viewer.getCameraTarget(), up: camera.up.toArray(), orthographic: Boolean(camera.isOrthographicCamera),
        zoom: viewer.getCameraZoom(), fov: camera.fov, frustumHeight: camera.isOrthographicCamera ? camera.top - camera.bottom : null},
      viewport: {width: rect.width, height: rect.height}, covers: coversInCanvas(), ...modelUp()});
    const done = () => { lab.emit('drawingturn', {moved: Boolean(plan?.moved), angleBefore: plan?.angleBefore ?? null, angleAfter: plan?.angleAfter ?? null}); onDone(plan); };
    if (!plan?.moved) { done(); return plan; }
    turnMove = moveCamera(viewer, {poseAt: t => poseAt(plan, t), ms: TURN_MS, smooth: lab.preferences?.smoothCamera !== false, raf, caf,
      onDone: () => { turnMove = null; lab.scheduleHover(); done(); }});
    return plan;
  }

  // Smooth, with the lab's easing, through the one camera glide (card UX1, camera-moves.js): PN1's turn about the pin keeps
  // its own path and its TURN_MS; it jumps when Smooth camera moves is off or the system asks for reduced motion (9A).
  function runFlight(pin, plan) {
    turnMove = moveCamera(viewer, {poseAt: t => poseAt(plan, t), ms: TURN_MS, smooth: lab.preferences?.smoothCamera !== false, raf, caf,
      onDone: () => {
        turnMove = null;
        lab.scheduleHover();
        lab.emit('pinflown', {id: pin.id, moved: true, turned: plan.turned, via: plan.via, angleBefore: plan.angleBefore, angleAfter: plan.angleAfter});
      }});
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------------------------------------------

  // A head dragged, dropped, cancelled or double-clicked (card F4 change 4; card PN1 item 3). The offset is the head's
  // 3D offset from its spot in mm, in the part's own frame (`headOffset3d`), saved with the pin; null is floating at
  // rest. A draft keeps its offset until Save. Moves only redraw; the drop and the reset save. The old screen
  // `labelOffset` is never written.
  // Card 2.37 (from 5.4): a host pin's head offset (a drag's drop, Reset head, Reset all heads) is saved through the
  // host's pins.saveHead with the version it gave; the answer's version is kept. Someone else's change first (Stale):
  // the head goes back and M5A's yellow line names them; any other refusal: the head goes back with the host's words.
  // No saveHead (the lab page) or no version: the lab's store only, as before.
  const versions = new Map();
  // 2.10a review fix 1, 2.10b review fix 2 (the 2.37 fix 2 pattern for every write): one write per pin in flight across
  // Move spot, drawings and heads. Each call waits for the pin's previous answer and reads the version when it starts, so
  // no two writes of this person go out on the same version (a certain Stale against their own write). The answer's
  // version is kept before the next call starts.
  const pinTails = new Map(); // id -> the pin's last write, settled
  // Card 5.12a: a write waiting behind another for an issue deleted meanwhile is not sent (it settles as refused, and its
  // caller says nothing for a deleted issue); an answer arriving after the delete keeps no version.
  function pinWrite(id, send) {
    const start = () => {
      if (isDeleted(id)) return Promise.reject(new Error('The issue was deleted.'));
      return Promise.resolve().then(() => send(versions.get(id))).then(answer => {
        if (!isDeleted(id) && typeof answer?.version === 'string' && answer.version) versions.set(id, answer.version);
        return answer;
      });
    };
    const tail = pinTails.get(id);
    const call = tail ? tail.then(start) : start();
    const settled = call.then(() => {}, () => {});
    pinTails.set(id, settled);
    settled.then(() => { if (pinTails.get(id) === settled) pinTails.delete(id); });
    return call;
  }
  // CC114 (2.10b review fix 1): the version the pin's last own spot write (a Move spot, an undo's or redo's) got back. An
  // undo or redo of a move sends it, not the latest the host gave, so a move by someone else since is refused as Stale
  // (and the host resends on the fresh version when only the version moved, CC80).
  const spotVersions = new Map();
  // 2.10b review fix 3: what the host changed on a pin (its spot, its strokes) goes into every Undo state.
  function hostChanged(id, was, now) {
    const spot = samePlace(was, now) ? null : spotOf(now);
    const had = new Set(strokeIds(pinStrokes(was))), has = new Set(strokeIds(pinStrokes(now)));
    const added = [...has].filter(strokeId => !had.has(strokeId)), removed = [...had].filter(strokeId => !has.has(strokeId));
    if (spot || added.length || removed.length) lab.pinRebase?.(id, {spot, added, removed});
  }
  // Card L16 (2.10a, R3-11A, 39 M6A): a host pin's drawings are saved stroke by stroke through the host's
  // pins.saveDrawings, in order, one at a time, each with the version the last answer gave. A save still going after 0.8 s
  // shows "Saving…"; a refused one stops the queue and shows "Not saved" with Retry (the row above the drawing bar), and
  // Retry sends the rest from there. The lab page's pins carry no version, so nothing is sent.
  const drawingQueue = [];
  let drawingBusy = false, drawingState = null, drawingError = null, savingTimer = 0;
  function setDrawingState(next, error = null) {
    if (drawingState === next && drawingError === error) return;
    drawingState = next;
    drawingError = error;
    lab.drawingSaveChanged?.();
  }
  function queueDrawings(id, before, after) {
    if (typeof lab.saveDrawingsService !== 'function' || !versions.has(id)) return;
    const had = new Set(strokeIds(before)), has = new Set(strokeIds(after));
    const cause = lab.undoCause?.() ?? null; // Card 2.10b: an undo's or redo's own strokes
    for (const stroke of after) if (!had.has(stroke.id)) drawingQueue.push({id, cause, change: {add: structuredClone(stroke)}});
    for (const strokeId of had) if (!has.has(strokeId)) drawingQueue.push({id, cause, change: {remove: strokeId}});
    runDrawings();
  }
  function runDrawings() {
    if (drawingBusy || drawingState === 'failed') return;
    const next = drawingQueue[0];
    if (!next) { stopLater(savingTimer); savingTimer = 0; setDrawingState(null); return; }
    drawingBusy = true;
    if (!savingTimer && drawingState !== 'saving') savingTimer = later(() => { savingTimer = 0; if (drawingBusy) setDrawingState('saving'); }, DRAWING_SAVING_DELAY_MS);
    pinWrite(next.id, version => lab.saveDrawingsService(next.id, next.change, version)).then(() => {
      drawingBusy = false;
      if (drawingQueue[0] === next) drawingQueue.shift();
      runDrawings();
    }, error => {
      drawingBusy = false;
      // Card 5.12a: the issue was deleted while its stroke was on its way: that save is dropped quietly and the queue goes on.
      if (isDeleted(next.id)) {
        if (drawingQueue[0] === next) drawingQueue.shift();
        runDrawings();
        return;
      }
      // Card 2.10b (M5A): someone else changed the pin since this undo or redo: its step is dropped with the line, the
      // rest of that step's strokes go too (the host fetches the pin), and the queue goes on.
      if (next.cause && typeof error?.byName === 'string' && error.byName) {
        for (let index = drawingQueue.length - 1; index >= 0; index -= 1) if (drawingQueue[index].cause === next.cause && drawingQueue[index].id === next.id) drawingQueue.splice(index, 1);
        lab.undoSkipped?.(next.cause);
        sayUndoSkipped(next.id, error.byName);
        runDrawings();
        return;
      }
      stopLater(savingTimer);
      savingTimer = 0;
      console.error(error);
      setDrawingState('failed', error);
    });
  }
  function retryDrawings() {
    if (drawingState !== 'failed') return false;
    drawingState = null;
    drawingError = null;
    runDrawings();
    lab.drawingSaveChanged?.();
    return true;
  }

  // Card 2.10b (CC103, 18.3A): a pin's spot as an Undo step keeps it, and its restore. A host pin whose spot differs from
  // the step's goes back to it and through pins.move (moveToHost, the step as its cause).
  const spotOf = pin => pin ? structuredClone({position: pin.position, normal: pin.normal ?? null, anchor: pin.anchor ?? null, savedCut: pin.savedCut ?? null,
    cameraState: pin.cameraState ?? null}) : null;
  function restoreSpots(map = {}) {
    let changed = false;
    for (const [id, spot] of Object.entries(map || {})) {
      const pin = pins.find(item => item.id === id);
      if (!pin || !spot || samePlace(pin, spot)) continue;
      const saved = store.update({...pin, ...structuredClone(spot)});
      if (!saved) continue;
      pins = store.list();
      resolved.delete(id);
      resolveAnchor(saved);
      moveToHost(saved, pin);
      changed = true;
    }
    if (changed) { refresh(); lab.headsMoved(); lab.pinsChanged?.(); }
    return changed;
  }

  // Card L16 (2.10a, 39 M5A, 5.1): a host pin's new spot goes through the host's pins.move with the version it came with;
  // the answer's version is kept. Someone else moved it first (Stale): the pin goes back where it was and M5A's yellow
  // line names them (the host fetches and upserts the pin); another refusal: back, with the host's words. The lab page
  // (no version on its pins) keeps the spot in its own store, as before.
  // The same spot: the point and what it is on (a stored anchor is normalized, so its other fields may differ).
  const placeKey = pin => JSON.stringify([pin?.position ?? null, pin?.anchor?.partId ?? null, pin?.anchor?.target ?? null, pin?.anchor?.entity ?? null]);
  const samePlace = (a, b) => placeKey(a) === placeKey(b);
  // `cause`: the Undo step an undo or redo walks (card 2.10b); `step`: the Undo step a Move spot just recorded, or (card
  // 2.51) `{fold: id}`, the Move anchor step this pin's move is folded into: a refused pin leaves that step and the step stays.
  function moveToHost(saved, before, cause = lab.undoCause?.() ?? null, step = null) {
    if (typeof lab.moveService !== 'function' || !versions.has(saved.id)) return;
    const spot = {position: {...saved.position}, normal: saved.normal ? {...saved.normal} : null, anchor: saved.anchor ?? null};
    pinWrite(saved.id, version => lab.moveService(saved.id, spot, cause ? spotVersions.get(saved.id) ?? version : version)).then(answer => {
      if (!isDeleted(saved.id) && typeof answer?.version === 'string' && answer.version) spotVersions.set(saved.id, answer.version);
    }, error => {
      // 2.10a review note (fix round): a Move spot the host refused is no Undo step.
      if (step && !step.fold) lab.dropStep?.(step);
      // Card 5.12a: the issue was deleted meanwhile: "Issue deleted" stays the line, and nothing is put back.
      if (isDeleted(saved.id)) return;
      const now = store.list().find(item => item.id === saved.id);
      if (now && samePlace(now, saved)) {
        const back = store.update({...now, position: before.position, normal: before.normal, anchor: before.anchor, savedCut: before.savedCut, cameraState: before.cameraState});
        pins = store.list();
        if (back) { resolved.delete(back.id); resolveAnchor(back); }
        refresh();
        lab.headsMoved();
        lab.pinsChanged?.();
        // 2.10b review fix 3: the spot it went back to is every Undo state's (a cancelled gesture never replays it).
        if (back) lab.pinRebase?.(back.id, {spot: spotOf(back), added: [], removed: []});
      }
      // Card 2.51: the refused pin leaves the Move anchor step where the refusal left it (the callout and the others stay in it).
      if (step?.fold) { const where = store.list().find(item => item.id === saved.id); if (where) lab.leavePinStep?.(step.fold, saved.id, spotOf(where)); }
      if (typeof error?.byName === 'string' && error.byName) {
        // Card 2.10b (39 M5A): on an undo or redo the step is dropped and the line says the undo was skipped.
        if (cause) { lab.undoSkipped?.(cause); sayUndoSkipped(saved.id, error.byName); return; }
        lab.setStatus(staleLine(error.byName), {kind: 'warning'});
        return;
      }
      console.error(error);
      lab.setStatus(pinMoveFailedLine(error), FAILED_KIND);
    });
  }

  // 2.37 review: one save in flight per pin; a change made meanwhile waits and goes with the answer's version (else the
  // second save would be Stale against the person's own write). On a refusal the head goes back only if it still sits
  // where that save put it and nothing newer waits (a fetched pin the host upserted meanwhile is kept).
  const headSaves = new Map(); // id -> {queued: {offset, previous} | null}
  const sameOffset = (a, b) => JSON.stringify(headOffsetOf({headOffset3d: a})) === JSON.stringify(headOffsetOf({headOffset3d: b}));
  function saveHeadToHost(id, offset, previous) {
    // Card 5.12a: nothing more for an issue deleted in this viewer (a head save queued behind the one in flight included).
    if (typeof lab.saveHeadService !== 'function' || !versions.has(id) || isDeleted(id)) return;
    const running = headSaves.get(id);
    if (running) { running.queued = {offset, previous: running.queued?.previous ?? previous}; return; }
    const entry = {queued: null};
    headSaves.set(id, entry);
    pinWrite(id, version => lab.saveHeadService(id, offset, version)).then(() => {
      headSaves.delete(id);
      if (entry.queued) saveHeadToHost(id, entry.queued.offset, offset);
    }, error => {
      headSaves.delete(id);
      if (isDeleted(id)) return; // Card 5.12a: deleted meanwhile; "Issue deleted" stays the line
      const pin = store.list().find(item => item.id === id);
      if (pin && !entry.queued && sameOffset(pin.headOffset3d, offset)) {
        store.update({...pin, headOffset3d: previous});
        pins = store.list();
        refresh();
        lab.headsMoved();
        lab.pinsChanged?.();
      }
      if (typeof error?.byName === 'string' && error.byName) { lab.setStatus(staleLine(error.byName), {kind: 'warning'}); return; }
      console.error(error);
      lab.setStatus(headSaveFailedLine(error), FAILED_KIND);
    });
  }

  function setHeadOffset(id, offset, phase) {
    const clean = headOffsetOf({headOffset3d: offset});
    if (id === 'draft') {
      if (!draft) return;
      draft = {...draft, headOffset3d: clean};
      if (phase === 'end' || phase === 'reset') {
        status(phase === 'reset' ? 'Draft pin back at its rest position.' : 'Draft pin moved. Double-click it to put it back.');
        lab.emit('pinmoved', {id, headOffset3d: clean, phase});
        // Card 2.58 (CC146): the host's form publishes what `pindraft` last said, so a drag's end (or Reset head) says it
        // again, with the head (a drag back where the host was last told sends nothing). Not for the fold's Place Pin
        // (`issueId`): its host saved at the click, and a second `pindraft` would save it twice.
        if (!placingFor && !sameOffset(clean, sentHead)) {
          const calloutId = draft.calloutId || null;
          lab.emit('pindraft', {draft: draftView(), ...(calloutId ? {calloutId} : {}), ...draftHead()});
        }
      }
      return;
    }
    const pin = pins.find(item => item.id === id);
    // Card L43 (2.22 review): a head this person may not move is never moved or saved, even by a drag begun before.
    if (!pin || !canMove(id)) return;
    pins = pins.map(item => item.id === id ? {...item, headOffset3d: clean} : item);
    if (phase !== 'end' && phase !== 'reset') return;
    // 2.37 review: where the head was saved before this gesture (the moves above only redraw `pins`).
    const saved = store.list().find(item => item.id === id)?.headOffset3d ?? null;
    // Saved in place: the list order and the drawing order stay as they were.
    store.update({...pin, headOffset3d: clean});
    pins = store.list();
    // Card 2.37: and on the host's side, when it saves heads; a drag that ends where it started sends nothing.
    if (!sameOffset(clean, saved)) saveHeadToHost(id, clean, saved);
    // The opened issue's Reset head follows the head (card U4).
    if (selection.openPinId === id) renderRows();
    status(phase === 'reset' ? `${pin.title} is back at its rest position.` : `${pin.title} moved. Double-click it to put it back.`);
    lab.emit('pinmoved', {id, headOffset3d: clean, phase});
  }

  // The edge foot lies along the edge (card L1): a world point a little way along the edge's direction at the spot, from
  // the edge's display polyline (the re-found edge when the model was processed again). Cached per pin and spot.
  const tangents = new Map();
  function edgeTangent(pin) {
    const found = pin.id === 'draft' ? null : resolved.get(pin.id);
    const entity = found ? found.entity : pin.anchor?.entity;
    if (entity?.kind !== 'edge') return null;
    const key = `${lab.payload?.generation}|${pin.anchor?.partId}|${entity.index}|${pin.position.x},${pin.position.y},${pin.position.z}`;
    const cached = tangents.get(pin.id);
    if (cached?.key === key) return cached.tangent;
    const tangent = edgeTangentAt(lab.partById.get(pin.anchor?.partId)?.shape, entity.index, fromXYZ(pin.position));
    tangents.set(pin.id, {key, tangent});
    return tangent;
  }
  function footAlong(pin, world) {
    if (pin?.anchor?.target !== 'edge' || !finitePoint(world)) return null;
    const tangent = edgeTangent(pin);
    if (!tangent) return null;
    const step = Math.max(lab.modelDiagonal * 0.01, 1e-3);
    return world.map((value, index) => value + tangent[index] * step);
  }

  function highlightRefs() {
    const pin = lab.loaded && selection.openPinId ? pins.find(item => item.id === selection.openPinId) : null;
    if (!pin) return [];
    return pinHighlightRefs(pin, {generation: lab.payload?.generation, partIdsOf: id => lab.assembly.byId.get(id)?.partIds || [],
      faceCount: id => lab.partById.get(id)?.shape?.triangles_per_face?.length || 0,
      edgeCount: id => lab.partById.get(id)?.shape?.segments_per_edge?.length || 0, wireframe: lab.preferences.displayMode === 'wireframe',
      resolved: resolved.get(pin.id) || resolveAnchor(pin)});
  }

  // Re-find (card F2b change 8): the pin's entity in the open model, computed once per pin and model.
  function resolveAnchor(pin) {
    const partId = pin.anchor?.partId;
    // use-measured-pick-window (design Decision 2): a face pin's candidates are looked for within their own tolerances.
    const result = resolvePinAnchor(pin, {generation: lab.payload?.generation || null, part: lab.partById.get(partId) || null,
      snap: lab.payload?.snapGeometry?.[partId] || null, faceTolerance: lab.faceToleranceMm ? face => lab.faceToleranceMm(partId, face) : null});
    resolved.set(pin.id, result);
    // Card MX2: a cut surface pin from an earlier conversion asks the service for its cap on its saved cut, once; a stale
    // answer leaves it where it was, with the anchor note.
    if (result.state === 'cap-pending' && lab.refindCap) {
      const generation = lab.payload?.generation;
      void lab.refindCap(pin).then(found => {
        if (!found || lab.payload?.generation !== generation || resolved.get(pin.id) !== result) return;
        resolved.set(pin.id, found);
        renderRows();
      });
    }
    return result;
  }

  function pinItems() {
    if (!lab.loaded) return [];
    const openId = selection.openPinId;
    return [...pins.map(pin => ({pin, draft: false, selected: pin.id === openId, target: pinTarget(pin)})), ...(draft ? [{pin: draft, draft: true, selected: false}] : [])];
  }

  function refresh() {
    overlay.refresh();
    renderRows();
    syncNotice();
    reportFilters();
    // Card 2.46: the callouts' issue marks follow the pins (saved, moved, removed, closed, a raiser changed).
    lab.linksChanged?.();
  }

  // Card 2.46 (batch-1 R3 10A, R6 13A, G1 final; call 8): the open issues raised from a callout, in the issue list's order:
  // the pins whose `calloutId` is its id and whose issue is open. A closed, deleted or removed one stops counting, with no
  // write; a pin hidden by the cut, a filter or the user still counts.
  function linkedPins(calloutId) {
    const id = calloutIdOf(calloutId);
    return id ? inHostOrder(pins.filter(pin => pin.calloutId === id && !notOpen.has(pin.id)), hostOrder) : [];
  }
  // Card 2.51 (batch-1 R4 9B, R6 1B; calls 19, 20): Move anchor takes the callout's open linked pins that still sit on its
  // old anchor (`record`, the callout before the move) to the new spot (`spot`, the pin draft spotFor gave) in the same step:
  // written here, with no line. A pin moved elsewhere keeps its spot and its link; a pin this person may not move stays.
  // Returns [{id, before, after}] (spotOf), for the step; sendFollowers then sends each to the host once it is recorded.
  function followAnchor(record, spot) {
    if (!record?.id || !spot || !lab.loaded) return [];
    const moves = [];
    for (const pin of linkedPins(record.id)) {
      if (!canMove(pin.id) || isDeleted(pin.id) || moving?.id === pin.id || !pinSitsOnAnchor(pin, record)) continue;
      const next = movedPin(pin, spot);
      const saved = next ? store.update(next) : null;
      if (saved) moves.push({id: saved.id, before: spotOf(pin), after: spotOf(saved)});
    }
    if (!moves.length) return [];
    pins = store.list();
    for (const move of moves) { resolved.delete(move.id); const pin = pins.find(item => item.id === move.id); if (pin) resolveAnchor(pin); }
    refresh();
    lab.headsMoved?.();
    lab.pinsChanged?.();
    lab.emit('pinsfollowed', {calloutId: record.id, ids: moves.map(move => move.id)});
    return moves;
  }
  // Each followed host pin goes through pins.move with its version (2.10a), its move folded into the step (`step`, the id
  // recordAnchorMoveStep gave). The lab page's pins carry no version, so nothing is sent.
  function sendFollowers(moves = [], step = null) {
    for (const move of moves || []) {
      const pin = pins.find(item => item.id === move?.id);
      if (pin && move.before) moveToHost(pin, move.before, null, step ? {fold: step} : null);
    }
  }
  // The callout's mark (G1 final): none at zero; one issue, its raiser's head in its severity ring; two or more, the count
  // ringed in the worst open severity.
  function calloutMark(calloutId) {
    const linked = linkedPins(calloutId);
    if (!linked.length) return null;
    if (linked.length === 1) return {count: 1, pinId: linked[0].id, severity: shownSeverity(linked[0].severity), raiser: raiserOf(linked[0])};
    const worst = PIN_SEVERITIES.find(level => linked.some(pin => shownSeverity(pin.severity) === level));
    return {count: linked.length, pinId: null, severity: worst, raiser: null};
  }
  // Card 2.31 (38.8A): the Place Pin menu's filters reach the host, which drops those tiles from its list and hides the
  // fold while "Attached to" leaves anything out. The ids are the heads the menu hides (the open pin and a pin just saved
  // stay, as their heads do). Told once per change.
  function reportFilters() {
    const filteredOutIds = menuOut.filter(id => id !== selection.openPinId && id !== keepShownId);
    const key = JSON.stringify([filteredOutIds, menuAttachedTo]);
    if (key === reportedFilters) return;
    reportedFilters = key;
    lab.emit('pinfilters', {filteredOutIds, attachedTo: menuAttachedTo});
  }

  // The list with each row's marker (hidden by the cut or with its part) and re-find note (card F2b changes 3, 8).
  // Card L27 (R4-8A fix 1, lab TODO 16): a pin's target text names the entity as re-found in the open model.
  function pinTarget(pin) {
    return targetText(pin, lab.loaded && pin?.anchor ? resolved.get(pin.id) || resolveAnchor(pin) : null);
  }
  function renderRows() {
    const states = new Map(pins.map(pin => {
      const reason = hiddenStates.get(pin.id);
      const marker = reason === 'hidden' ? USER_HIDDEN_MARKER : reason === 'part' ? PART_HIDDEN_MARKER : reason === 'cut' ? CUT_HIDDEN_MARKER : null;
      // Card L27 (R4-8A fix 1): the tile and the opened issue name the re-found entity's number.
      return [pin.id, {marker, note: resolved.get(pin.id)?.note || null, target: pinTarget(pin)}];
    }));
    // The list follows the filters (card PN3 code review 2): a filtered pin leaves it; the open pin and a pin just saved stay.
    const listed = filteredOut.size ? pins.filter(pin => !filterHides(pin.id)) : pins;
    // Card L10 (2.8b review): a draft in the host's form keeps the rail's draft dot, as the lab's form does.
    panel.renderList(listed, {hostDraft: !ownPinForm && Boolean(draft),
      emptyText: listed.length < pins.length ? FILTERED_EMPTY : undefined, openId: selection.openPinId, states, seeInsideId: lab.seeInsideId, movingId: moving?.id || null, raiserOf});
    reportMarks(states);
  }

  // Card 2.57 (CC146): the host's list draws row 3 as the lab's list does (commands.pins.markOf). After the lab's list is
  // drawn, the pins whose badge ("Hidden by cut", "Part hidden", "Pin hidden") or re-find note changed go on `pinmarks`
  // (a cut moved, a part hid, the model loaded, a cap was found again, a pin came or went), so the host draws again.
  function reportMarks(states) {
    const next = new Map();
    for (const [id, {marker, note}] of states) if (marker || note) next.set(id, {marker: marker || null, note: note || null});
    const same = (a, b) => a?.marker === b?.marker && a?.note === b?.note;
    const ids = [...new Set([...shownMarks.keys(), ...next.keys()])].filter(id => !same(shownMarks.get(id), next.get(id)));
    shownMarks = next;
    if (ids.length) lab.emit('pinmarks', {ids});
  }

  // The overlay says which pins are hidden and why. The list badges it; the count of pins hidden by the cut is an
  // ongoing state of the notice line (card B1, tier 4: shown while no tool is armed, else in the Section settings
  // footer). When the last one comes back, a one-off message says so.
  function onHiddenStates(states) {
    hiddenStates = states;
    renderRows();
    // Card AN1: a drawing hides and shows with its pin.
    lab.pinStatesChanged?.();
    const ids = [...states].filter(([, reason]) => reason === 'cut').map(([id]) => id).sort().join('|');
    if (ids === cutHiddenIds) return;
    const before = cutHiddenIds;
    cutHiddenIds = ids;
    const count = ids ? ids.split('|').length : 0;
    if (!count && before) status(cutHiddenNotice(0));
    else syncNotice();
    lab.emit('pincuthidden', {count});
  }

  const cutHiddenCount = () => cutHiddenIds ? cutHiddenIds.split('|').length : 0;

  // What occlusion depends on besides the pins: camera, canvas size, explode, visibility, opacity, display and cuts.
  function viewSignature() {
    if (!viewer.ready) return '';
    const round = value => Math.round(value * 1e6) / 1e6;
    const rect = viewer.getCanvas().getBoundingClientRect();
    const section = lab.section;
    return [viewer.getCameraPosition().map(round), viewer.getCameraQuaternion().map(round), round(viewer.getCameraZoom()), rect.width, rect.height,
      lab.effects.explodeAmount, lab.preferences.displayMode, [...lab.visibility.values()].map(Number).join(''), [...lab.opacityByPart].join(';'),
      section?.hasCuts ? JSON.stringify(section.state) : '', lab.seeThroughKey].join('|');
  }

  // The face the GPU id buffer shows at a canvas point: its part, whether that part is see-through, and its depth.
  // Only faces hide a pin. Edges and vertices are lines and points, drawn several pixels wide in the pick buffer: where
  // one covers the pin's pixel there is nothing to compare, so the pin counts as visible (a nearer edge beside an edge
  // pin must not fade it). Hidden parts draw no faces.
  function pickAt(x, y) {
    if (!lab.loaded || !viewer.idPicker) return null;
    const session = createIdPick(viewer, {generation: lab.payload.generation, x, y});
    const hit = session.pick({topoFilter: ['face'], windowSize: 1});
    if (!hit || lab.visibility.get(hit.entity.partId) === false) return null;
    // Global see-through and See inside count as see-through: occlusion ignores those parts (card F2b change 5).
    return {partId: hit.entity.partId, seeThrough: lab.partOpacity(hit.entity.partId) < 1 || lab.partSeeThrough(hit.entity.partId),
      depth: hit.point ? depthOf(hit.point) : null};
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Panel switches, the right-click menu and Escape
  // ---------------------------------------------------------------------------------------------------------------

  // Another panel would replace Comments while a draft is open: ask first (F2a ruling 2B). Returns true when asked;
  // `run` goes ahead only on Discard.
  function guardPanelSwitch(run) {
    if ((!draft && !moving) || lab.mode !== 'comments') return false;
    pendingSwitch = run;
    if (!ownDiscardQuestion) return askHost();
    confirm.show(discardQuestion());
    syncNotice();
    lab.emit('pindiscardask', {move: !draft});
    return true;
  }

  const discardQuestion = () => draft ? 'Discard this pin draft?' : 'Discard this spot move?';

  // Card L9 (C8, 19.4A): with the host's discard question the lab's #pin-discard never shows. The host asks with its own
  // dialog for the kind at hand ('pin-draft' or 'move-spot'); Discard runs what was waiting, as the lab's Discard does;
  // Continue keeps the draft or the move. While it asks nothing else is asked again.
  let hostAsking = false;
  function askHost() {
    if (hostAsking) return true;
    hostAsking = true;
    const kind = draft ? 'pin-draft' : 'move-spot';
    lab.emit('pindiscardask', {move: !draft, host: true});
    // Card 2.31 checklist: a host that throws, even at once, is reported and answers Continue (the draft is kept).
    Promise.resolve().then(() => lab.askDiscard?.(kind) ?? false).catch(error => { reportHostError(error); return false; }).then(discard => {
      hostAsking = false;
      const run = pendingSwitch;
      pendingSwitch = null;
      if (!discard) return;
      const wasMove = Boolean(moving) && !draft;
      removeDraft();
      cancelMove({quiet: true});
      status(wasMove ? 'Spot move discarded.' : 'Pin draft discarded.');
      run?.();
    });
    return true;
  }
  // Card L9: Escape on a draft or a spot move (the pin-draft rung). The lab page removes it as before; with the host's
  // question, the host asks first.
  function escapeDraft() {
    if (!ownDiscardQuestion) { pendingSwitch = null; askHost(); return; }
    if (draft) { removeDraft(); status('Pin draft removed.'); }
    else cancelMove();
  }

  // Card L10 (39 P1A): the host's form sends its live values; the draft's toast (the severity chip, the steps) and its
  // head ring follow.
  function updateDraft(patch = {}) {
    if (!draft) return null;
    const next = {...draft};
    if ('severity' in patch) next.severity = severityOf(patch.severity);
    if ('kind' in patch) next.kind = kindOf(patch.kind);
    if ('title' in patch) next.title = String(patch.title ?? '');
    draft = next;
    overlay.refresh();
    syncNotice();
    return structuredClone(draft);
  }
  // Card L10: the host published the issue for this draft: its pin takes the draft's place, and the lab's own line
  // follows, as the lab's Save does ("Pin saved: {title}. Press C for the next pin.", M2A).
  function commitDraft(record, options = {}) {
    // Card 5.12a: the save of a pin for an issue deleted meanwhile (the fold's Place Pin): nothing drawn, nothing said.
    if (record && isDeleted(record.id)) return null;
    // Card 2.31 (replaces the 2.8b review's draw): the draft already gone (Escape and Discard while the save was in
    // flight) leaves the model as the person left it, and the line says the save arrived after the discard.
    if (!draft) { if (record?.title) status(committedAfterDiscard(record.title)); return null; }
    // Card 2.37: the published pin's version (and canMove) go along, so its head saves at once.
    const saved = upsertPin(record, options);
    if (!saved) return null;
    keepShownId = saved.id;
    draft = null;
    panel.closeCompose();
    armed = false;
    placingFor = null;
    overlay.setGhost(null);
    refresh();
    lab.toolEnded?.();
    lab.syncInspectionUi();
    lab.scheduleHover();
    // D7 (2.8b review): after Publish focus returns to the stage, from the side card (the host's form in its slot) or the page.
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.closest?.('#side-card')) stage.focus({preventScroll: true});
    status(pinSavedLine(saved.title));
    lab.emit('pinsaved', {pin: structuredClone(saved)});
    return saved;
  }

  // Leaving a draft by any path (Close, V, C again, opening another file) asks first, even with nothing typed, as a
  // panel switch does (F4 review answer 2, "Always ask"). The explicit cancels (Cancel, Escape) do not ask. Returns
  // true when asked; `run` goes ahead only on Discard.
  function guardDraftLoss(run) {
    if (!draft && !moving) return false;
    pendingSwitch = run;
    if (!ownDiscardQuestion) return askHost();
    confirm.show(discardQuestion());
    syncNotice();
    lab.emit('pindiscardask', {move: !draft});
    return true;
  }

  // "Comment" in the right-click menu (F2a correction 12): the target under the cursor with Comment's own setting,
  // else the selection, as select first. `hover` is the hover Comment would show at the right-click (the same hover and
  // snap a Comment click there commits, so never a hidden or occluded entity); without one the CPU hits decide.
  function contextMenuItem({hits = [], clientX, clientY, source = 'pointer', hover} = {}) {
    const pick = source === 'keyboard' ? null : hover ? hoverPick(hover.target, hits, clientX, clientY) : commentPickAt(hits, clientX, clientY);
    const request = pick ? null : selectFirst(false);
    const commentPick = pick || (request?.kind === 'draft' ? request : null);
    return placePinMenuItem({moving: Boolean(moving), commentPick, fromSelection: !pick});
  }

  // Right-click on a pin (card PN1 item 6, gap 14; reverses card B1 and BEHAVIOUR 8b): the pin lights (drawn at full
  // strength, with its lit ring) and menu C shows beside its head. The issue does not open. A draft has no menu.
  function openPinMenu(id, point) {
    if (!lab.loaded || !id || id === 'draft') return false;
    const pin = pins.find(item => item.id === id);
    if (!pin) return false;
    // Lit after the menu shows: showing it closes any menu already open, and that close un-lights (code review 6).
    lab.showPinMenu(id, point);
    setLit(id);
    return true;
  }

  // The pin a menu lights, or null when the menu closes.
  function setLit(id) {
    const next = id && pins.some(pin => pin.id === id) ? id : null;
    if (next === litId) return;
    litId = next;
    overlay.place();
  }

  // What menu C shows for a pin (card PN1, "Pin right-click menu: C, with issue facts"): its title, then its severity,
  // kind and spot, and the state its rows need.
  function pinMenuFacts(id) {
    const pin = pins.find(item => item.id === id);
    if (!pin) return null;
    return {id, title: pin.title, severity: shownSeverity(pin.severity), severityLabel: severityLabel(pin.severity), kind: shownKind(pin.kind),
      kindLabel: kindLabel(pin.kind), spot: pinTarget(pin), headAtRest: headAtRest(pin), moving: moving?.id === id, seeInside: lab.seeInsideId === id, canMove: canMove(id),
      canRemove: typeof lab.removePinService === 'function', removing: removing.has(id)};
  }

  // Card 2.32 (47.5, Jimmy: "add remove pin"): menu C's Remove pin, through the host's pins.removePin. One call per pin at a
  // time; on success the pin leaves the scene and the list (the host moves its issue to the fold); on failure the pin stays
  // and the line gives the host's words. main.js hands a call guarded by the viewer's lifetime (an answer after dispose
  // never arrives).
  const removing = new Set();
  function removeFromHost(id) {
    const pin = pins.find(item => item.id === id);
    if (!pin || removing.has(id) || typeof lab.removePinService !== 'function' || !canMove(id)) return false;
    removing.add(id);
    Promise.resolve().then(() => lab.removePinService(id)).then(() => {
      removing.delete(id);
      if (isDeleted(id)) return; // Card 5.12a: the issue was deleted meanwhile; "Issue deleted" stays the line
      if (pins.some(item => item.id === id)) deletePin(id, {quiet: true});
      status(pinRemovedLine(pin.title));
    }, error => {
      removing.delete(id);
      if (isDeleted(id)) return;
      // A refusal is the host's answer, on the line; logged as the lab logs a failed load (not raised as a page error).
      console.error(error);
      // Card 5.12a (58.10 A, 39 M3B): the host's words take their ruled kind: "You no longer have access to this file." is a
      // refusal (yellow); any other is a failure (red, 59.7 A).
      const line = pinRemoveFailedLine(error);
      lab.setStatus(line, {kind: hostWordsKind(line)});
    });
    return true;
  }

  // Menu C's Open issue (and Enter): opens it and turns to it.
  const openFromMenu = id => openPin(id, {turn: true});

  // The ghost pin while placing (card PN1 item 10, Pin extras 8): it follows the snap mark the hover shows while Place Pin
  // is armed, floating by the same rule as a head at rest, and goes when the pointer leaves the model or placing ends.
  function setGhost(target) {
    overlay.setGhost(armed ? ghostAt(target) : null);
  }
  function ghostAt(target) {
    if (!target || !lab.loaded) return null;
    const point = target.kind === 'component' ? target.partMark : target.snap?.point;
    if (!finitePoint(point)) return null;
    let direction = null;
    // Card MX2: on a cap the ghost floats along the cap's normal.
    if (target.kind === 'cap') direction = Array.isArray(target.pin?.normal) ? [...target.pin.normal] : null;
    else if (target.kind !== 'component' && target.snap) {
      const picked = commentTarget({kind: target.snap.kind, entity: target.snap.entity, via: target.snap.via}, selection.modeFor('comment'));
      const partId = target.partId;
      if (picked && partId && finitePoint(target.snap.sourcePoint)) {
        const found = pinDirection({target: picked.target, entity: picked.entity, faceIndex: picked.target === 'face' ? picked.entity.index : null,
          shape: lab.partById.get(partId)?.shape, snap: lab.payload?.snapGeometry?.[partId] || null, sourcePoint: target.snap.sourcePoint,
          towardsCamera: towardsCameraAt(point)});
        direction = found.fallback ? null : found.direction;
      }
    }
    return {world: [...point], direction};
  }

  // The menus' Comment item. (Move spot in the pin menu calls startMove directly.)
  function runContextItem(item) {
    if (!mayCreateIssue()) return;
    if (!item?.commentPick || !lab.loaded) return;
    if (!armed) arm();
    if (item.fromSelection) handOverSelection();
    closeOpenPin();
    placeDraft(item.commentPick);
    lab.syncInspectionUi();
    lab.scheduleHover();
  }

  return {
    // Card L41 (port 2.20): the host's pins (D2 commands.pins upsert, replace, remove). Card 5.12a: deleted.
    upsertPin, replacePins, removePin: id => { deletePin(id, {quiet: true}); }, issueDeleted, isDeleted: id => isDeleted(id),
    // Card L43: whether this person may move the pin (the Place Pin menu's Reset all heads).
    canMove: id => canMove(id),
    // Card 2.10b: an Undo step's pin spots back (main.js restoreInspection).
    restoreSpots,
    // Card L16 (2.10a, M6A): the drawings' save for the bar's row ({state: null | 'saving' | 'failed'}) and its Retry.
    get drawingSave() { return {state: drawingState, error: drawingError?.message ?? null}; },
    retryDrawings,
    // Card L16, for checks: a spot move's host save, as the Move spot commit starts it.
    spotMoved: (saved, before) => moveToHost(saved, before),
    // 2.37 review, for checks: a head drag's phases as the overlay reports them ('move' redraws, 'end' saves).
    headDragged: (id, offset, phase) => setHeadOffset(id, offset, phase),
    // Card L9, L10 (port 2.8b): the host's form and question.
    updateDraft, commitDraft, escapeDraft,
    // Card 2.48: Enter over the viewer with a draft open.
    submitDraft,
    // Card L11 (port 2.8c): the host's head.
    setHead: head => panel.setHead(head),
    // State
    get armed() { return armed; },
    get hasDraft() { return Boolean(draft); },
    // A spot move in progress (Move spot): the pin-draft Escape rung cancels it.
    get moving() { return moving ? moving.id : null; },
    get anchors() { return Object.fromEntries([...resolved].map(([id, value]) => [id, structuredClone(value)])); },
    get hiddenStates() { return Object.fromEntries(hiddenStates); },
    get draft() { return draft ? structuredClone(draft) : null; },
    get pins() { return structuredClone(pins); },
    // Card AN1: the saved pins without a copy, read only (the drawing layer reads them every frame of a stroke).
    get pinsView() { return pins; },
    // Card L1: the "Raised as" setting and the person new work is raised by. Card 2.65 (5.21 S1): that person is the host's
    // signed-in one where the host brings user() (currentRaiser, as the draft's head and a saved pin's raisedBy), else the
    // "Raised as" stand-in; the lab page's "Raised as" row reads the setting itself, so it is unchanged.
    get raiser() { return {setting: raiserSetting.setting, person: currentRaiser()}; },
    get overlayState() { return overlay.state; },
    get storage() { return {key: store.key, degraded: store.degraded}; },
    get flying() { return Boolean(turnMove?.running); },
    get confirmOpen() { return confirm.open; },
    // Card B1: the notice line's question, Comment's tool line and the cut count.
    get question() { return confirm.question; },
    get toolLine() {
      // CC66 (2.9 review): a fold tile's Place Pin keeps the armed placing line through the save, until "Pin saved"
      // replaces it; the New issue draft toast never shows for an existing issue.
      if (placingFor && draft) return {armed, draftTarget: null, draftSeverity: null, draftKind: null, draftTitled: false, movingTitle: null};
      return {armed, draftTarget: draft ? targetText(draft) : null, draftSeverity: draft ? severityOf(draft.severity) : null,
      draftKind: draft ? (labForm() ? panel.kind : draft.kind ?? null) : null, draftTitled: draft ? (labForm() ? panel.titled : Boolean(draft.title)) : false, draftSubmitWord: submitWord, movingTitle: moving ? pins.find(pin => pin.id === moving.id)?.title ?? 'the pin' : null}; },
    get cutHiddenCount() { return cutHiddenCount(); },
    // Card PN1: "n of m shown" (only the user's hides and the filters count), the hidden ids, the lit pin.
    get shownCount() { return shownCount(pins, {userHidden: userHidden(), filteredOut: shownFilteredOut()}); },
    get userHiddenIds() { return [...userHidden()]; },
    get litId() { return litId; },
    get dragging() { return overlay.dragging; },
    // Card PN2: a fanned bubble closes on the menu rung of Escape.
    get fanOpen() { return overlay.fanOpen; },
    closeFan: () => overlay.closeFan(),
    // Hooks from main.js
    place: () => overlay.place(),
    // Stack-top visual call 4: the view pill or sheet opened, closed or ended its move; the heads are laid out again.
    relayout: () => overlay.relayout(),
    viewSettled: () => overlay.settled(),
    highlightRefs,
    toggle,
    disarm,
    removeDraft,
    stopPlace,
    refreshAccess,
    renameUndoSkipped,
    cancelMove,
    startMove,
    openPinMenu,
    pinMenuFacts,
    openFromMenu,
    setLit,
    hidePin,
    removeFromHost,
    step,
    setGhost,
    // PN3 feeds its filters in: the ids a filter leaves out.
    // `filtersChanged`: the user changed the filters (a tick, Show all); a pin just saved stays shown through any other
    // re-apply (PN3 stack-top review, Major 1: the save's own refresh hid it at once).
    // Card L13: the menu's ids and the host's list's together.
    setFilteredOut(ids = [], {filtersChanged = false, attachedTo = false} = {}) {
      menuOut = [...ids];
      menuAttachedTo = Boolean(attachedTo);
      applyFilters({filtersChanged});
      reportFilters();
    },
    // Card 2.16f (CC83 A, R4-8A fix 1): a pin's target text as the lab's own list shows it (the entity re-found in the open
    // model; the kind only when not found again; safe with no anchor), or null for an issue with no pin here.
    targetOf(id) {
      const pin = pins.find(item => item.id === String(id));
      return pin ? pinTarget(pin) : null;
    },
    // Card 2.57 (CC146): the pin's row 3 as the lab's own list shows it: its badge ("Hidden by cut", "Part hidden", "Pin
    // hidden") and its re-find note, or null when it has neither, has no pin here, or its issue was deleted here (5.12a).
    markOf(id) {
      const key = String(id);
      const mark = !isDeleted(key) && pins.some(item => item.id === key) ? shownMarks.get(key) : null;
      return mark ? {...mark} : null;
    },
    // Card L13 (32.2 R10A): the host's list as shown, in its order: a pin it leaves out loses its head (as a filter
    // hides it), and ] [ step in this order. null gives the lab's own order and every pin back.
    show(order = null) {
      hostOrder = Array.isArray(order) ? order.map(String) : null;
      const listed = new Set(hostOrder || []);
      hostOut = new Set(hostOrder ? pins.filter(pin => !listed.has(pin.id)).map(pin => pin.id) : []);
      applyFilters();
      lab.pinsChanged?.();
    },
    // Card L13 (39 R6A): Place Pin for an existing issue; the caller arms Place Pin. Not while a draft is open.
    // 5.12a review fix 1: never for an issue deleted in this viewer (a fold tile still on screen before the host's list reloads).
    placeFor(issueId = null) {
      if (!mayCreateIssue()) return false;
      if (draft) return false;
      if (issueId && isDeleted(issueId)) return false;
      placingFor = issueId ? String(issueId) : null;
      return true;
    },
    get placingFor() { return placingFor; },
    // The pins of the host's list as shown (every pin on the lab page): what the Place Pin menu counts and filters.
    // Card 2.31: a pin the menu's own filters hide stays the menu's (the host leaves its tile out because of the menu), so
    // the menu keeps counting and filtering it; without this the two would undo each other.
    get listedPins() { return hostOrder ? pins.filter(pin => !hostOut.has(pin.id) || menuOut.includes(pin.id)) : pins; },
    // Pins a filter leaves shown (the open pin, a pin just saved): the menu's count counts them as shown.
    get filterExemptIds() { return [selection.openPinId, keepShownId].filter(Boolean); },
    hideAll,
    showAllPins,
    resetAllHeads,
    // Card PN3: the person a pin's head shows (its raiser, else the current "Raised as"), for the Raised by filter.
    raiserOf: pin => raiserOf(pin),
    get filteredOutIds() { return [...filteredOut]; },
    toggleSeeInside,
    resetHead,
    backToList,
    closeOpenPin,
    cancelFlight,
    // Card AN1: open a pin as a head click does (with the turn), and write its drawings.
    openPin,
    updateDrawings,
    turnForDrawing,
    placeFromClick,
    // GT1a: Raise issue's entry and GT1's spots.
    raiseIssue,
    // Card 2.46: a callout's mark, its open issues in the list's order (each as a tile names it), and the opened issue's
    // "Raised from" line drawn again when the callouts change (an edit renames it, a delete takes it away).
    calloutMark,
    // Card 2.59: the mark's hover card, and whether a pin stands behind its mark.
    markHover,
    markLeave: () => overlay.releaseMarkCard(),
    behindMark: id => behindMark(pins.find(pin => pin.id === id)),
    linkedIssues: calloutId => linkedPins(calloutId).map(pin => ({id: pin.id, title: pin.title, kind: shownKind(pin.kind), severity: shownSeverity(pin.severity),
      raiser: raiserOf(pin)})),
    calloutsChanged() { if (pins.find(pin => pin.id === selection.openPinId)?.calloutId) renderRows(); },
    // Card 2.51: Move anchor's linked pins.
    followAnchor,
    sendFollowers,
    spotFor,
    componentClickAnchor,
    restingClickPoint,
    guardPanelSwitch,
    guardDraftLoss,
    cancelDrag: () => overlay.cancelDrag(),
    contextMenuItem,
    runContextItem,
    keepEditing: () => confirm.keep(),
    // Leaving Comments disarms Comment and drops a draft; Measure's results stay.
    onInspectorChange(mode) {
      if (mode !== 'comments' && (armed || draft || moving)) disarm();
      if (mode === 'comments') refresh();
    },
    resetForModel() {
      cancelFlight();
      armed = false;
      litId = null;
      filteredOut = new Set();
      keepShownId = null;
      hostOrder = null;
      hostOut = new Set();
      menuOut = [];
      menuAttachedTo = false;
      placingFor = null;
      draft = null;
      moving = null;
      pins = [];
      resolved = new Map();
      tangents.clear();
      hiddenStates = new Map();
      litMark = null;
      cutHiddenIds = '';
      pendingSwitch = null;
      confirm.dismiss();
      panel.closeCompose();
      overlay.clear();
      store.close();
      panel.renderList([]);
      // Card 2.57: the old model's marks go; the host's list hears it.
      reportMarks(new Map());
    },
    // On load (the lab's only bundle change) every pin's entity is found again (card F2b change 8).
    openModel(payload) {
      occurrenceByComponent = occurrenceLabels(lab.assembly);
      pins = store.open(modelPinKey(payload));
      resolved = new Map();
      for (const pin of pins) resolveAnchor(pin);
      refresh();
    },
  };
}
