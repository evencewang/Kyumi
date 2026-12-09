import {Viewer, Display} from 'three-cad-viewer';
import 'three-cad-viewer/css';
import '../vendor/kyumi.css';
import './style.css';
// The frame (card U0), then one stylesheet per region card: the row and dropdowns (U1), the tree (U2), the lane, cube
// and bottom slot (U3), the side card (U4).
import './frame.css';
import './row.css';
import './tree.css';
import './bottom.css';
import './side-card.css';
import './section.css';
import './menu.css';
import './view-pill.css';
import './place-pin-menu.css';
// GT1a: the GD&T and callout boxes, their leaders and the anchor handle.
import './annotation-view.css';
import './shortcuts-overlay.css';
// Card 2.47: the module's confirm (the callout delete question), on the shortcuts overlay's scrim and box.
import './confirm-box.css';
import {buildAssemblyIndex, formatMeasurement, parseEntityPath} from './cad-state.js';
// Card L23 (E1A): Measure against a busy server.
import {createMeasureService, retryLabel} from './measure-retry.js';
// Card L24 (E2A): a rebuilt model swaps in at camera rest.
import {cameraAtRest, waitForRest} from './model-swap.js';
// Card L26 (E4): Fit clears the side card's covers.
import {fitSpan} from './turn-to-pin.js';
import {createMeasureCursor} from './measure-cursor.js';
import {createInspectionState} from './inspection-state.js';
import {anyArmed, endsThenRuns, otherToolFor} from './armed-tools.js';
import {anyMenuOpen, bindMenuKeys, labArrowsHeld} from './menu-keys.js';
import {DRAG_THRESHOLD_PX} from './marks.js';
import {createChoiceMenu, menusHoldArrows} from './measure-mode-menu.js';
import {createMenuPlacer, createSelectMenu} from './select-menu.js';
import {takeExternalAnnotations} from './annotation-store.js';
import {blankClickClearsSelection, isolateVisibility, orderCandidates, pointPassesCuts, preferredCandidate, resolveViewportClick, selectedPartIds} from './selection-model.js';
import {activeSelectionTool, clickRule, createSelectionState, derivedFaceTarget, hasRestingSelection, highlightTargets, measureSeed,
  leafComponentCount, MODE_ONLY_LABELS, modeLabel, pickRadiusFor, restingFace, selectionComponentIds, TOOL_LABELS, litKeptHistory, darkenKept} from './selection-state.js';
import {escapeFocusKindFor, resolveEscape} from './escape-priority.js';
// Card 2.48: Enter finishes Measure, Place Pin, Annotate and the callouts.
import {createEnterKey, hostSubmitDraft} from './enter-key.js';
import {LAB_VIEWER_KEYMAP} from './viewer-keymap.js';
import {ACTION_BUTTONS, armingKeyBlocked, focusKeepsKey, heldChordRepeat, resolveShortcut, shortcutGroups} from './lab-keymap.js';
import {createShortcutsOverlay} from './shortcuts-overlay.js';
import {calloutDeleteWords, createConfirmBox} from './confirm-box.js';
import {glyph as rowGlyph} from './row-glyphs.js';
import {createViewGlide, createViewPill} from './view-pill.js';
import {createContextMenu} from './context-menu.js';
import {createDismissLayer} from './dismiss.js';
import {createMeasurementController, resetMeasurementSnapshot} from './measurement.js';
import {createPropertiesController, importNoteLines, modelSummary, renderImportNotes} from './properties.js';
import {createSectionController} from './section-controls.js';
import {createViewEffects, prepareLooks} from './view-effects.js';
import {capEligible, createFaceTools, normalCameraPose} from './face-tools.js';
import {clearSelectedObjectGroups, collectOriginalHits, contextComponentIds, seedObjectGroupSelectionState, setComponentOpacity, viewportRay} from './viewer-selection.js';
import {createTopologyFeedback, topologyFeedbackEligible, topologyPath} from './topology-feedback.js';
import {displayModeHasEdges, readLegs, readMeasureCursor, readPreferences, readSnapKinds, readSnapping, resetSettings, saveLegs, saveMeasureCursor, savePreferences, saveSnapKinds,
  saveSnapping, SETTINGS_KEYS, speedFactor, viewerRenderOptions, keyboardIsMac} from './preferences.js';
// MX3b: the Tag shows chips and the trace line colour, each its own remembered key.
import {readTagShows, readTraceColour, saveTagShows, saveTraceColour, TRACE_COLOURS} from './preferences.js';
// Card L22 (port 2.11): the settings service behind every store, and the person's defaults Reset puts back.
import {guardSettings, PERSON_DEFAULTS, settingsStorage} from './preferences.js';
import {fileStartingValues} from './preferences.js';
import {nextTraceColour, resolveTraceColour} from './measure-cursor.js';
import {markShown, narrowSnapKinds} from './snap-menu.js';
import {createTooltips} from './tooltip.js';
import {normalizeTheme, resolveTheme, syncViewerTheme} from './theme.js';
import {DEFAULT_FRONT, DEFAULT_ORIENTATION, frontsFor, orientationFrame, orientationOf, reducedMotion, runningMove, trackballTurn, turnBetweenFrames, viewFor} from './camera-moves.js';
// view-cube-axes G3 (design.md 3): the view cube widget in #cube-slot and its Size.
import {createViewCube, cubeBox, cubePose, pillRoom} from './view-cube.js';
import {createCameraMoveSavings, hoverIdleDuringDrag, isCameraMoving} from './camera-move-savings.js';
import {chooseSnap, edgeSegments, snapCandidates, snapNotice, snappingActive, vertexPoint} from './snapping.js';
import {measureSnapKinds, ORIGIN_NOTICE, originSnapKinds, pointRefFromHit, pointRefFromSnap} from './measure-points.js';
import {CAP_NOTICE, findCapHit, meshBounds, pointBehindCap} from './cap-test.js';
import {boxDiagonal, entityPoints, featureFrameBox} from './feature-frame.js';
import {CAP_ZIGZAG, capOutline, zigzagPath} from './cap-mark.js';
import {CAP_FAILED_NOTICE, CAP_LOADING_NOTICE} from './cap-profile.js';
import {capClickAction, createCapPicking} from './cap-picking.js';
import {createCapLook} from './cap-look.js';
import {createGeometryClient} from './geometry-client.js';
import {countCoveredSamples, createIdPick, createSnapMark, createTimingLog, indexRegistry, pickWindowSize, pressHoverForClick, readAtPoint} from './hover-controller.js';
import {applyPinReveal, commentSnapKinds, cutHiddenNotice, cutsDiffer, edgeTangentAt, faceTolerances, headAtRest, mergeSavedCut, occurrenceLabels, selectFirstRequest} from './pin-model.js';
import {createCommentController, PANEL_ACTIONS} from './comment-controller.js';
import {clearSeeThroughEdges, createSeeThroughState, forgetSeeThrough, paintSeeThrough, passThroughHits, SEE_THROUGH_OPACITY, seeThroughEdgeColour, setSeeThroughOwnEdgeColour, setSeeThroughTheme} from './see-through.js';
import {createPanelFit} from './panel-fit.js';
import {createHighlightLook, hoverWash} from './highlight-look.js';
import {cadEdgeColour, LINE_COLOURS, lineLook} from './line-look.js';
import {hoverDotVertex, nativeHoverIds, vertexDot, vertexDotDrawn} from './vertex-mark.js';
import {commentToolLine, createNoticeLane, deadNotice, measureStepLine, SECTION_PICK_LINE} from './notice-lane.js';
import {createSideCard, draftRungLive, fabBottom, MODEL_COVERS, oneSheet, PAGE_COVERS, sheetClearance, surfaceOpen, touchesSurface} from './frame.js';
import {SIDE_CARD_PHONE_QUERY, SIDE_CARD_QUERY} from './frame.js';
import {TREE_PHONE_QUERY} from './tree.js';
import {createToolRow, PHONE_QUERY as PHONE_MEDIA_QUERY, renderRangeFill} from './row.js';
import {createPartsTree, readableName, rowVisibility, treeMenuItems, treeMenuPlacement} from './tree.js';
import {createPill, holdEnds, LEFT_BUTTON, leftButtonFor, navBlocksPicks, oneFingerFor, pillLifts, pillState} from './pill.js';
// Card AN1: Annotate (the session, the pick toast, the drawing bar and the drawings in the scene).
import {createAnnotateController, rerenderKeep, STATUS as ANNOTATE_STATUS} from './annotate-controller.js';
import {createAnnotateBar, sideInset} from './annotate-bar.js';
import {DRAWINGS_CHOICES, pinStrokes} from './drawings.js';
import {applyTreeGround, checkedTreeGround, treeGroundOf, wireTreeGround} from './tree-ground.js';
// GT1a: GD&T frames, datums and text callouts (the controller, the bars, the overlay, the list window).
import {anchorGhostFor, anchorMoveLine, createGdtController, createTextOutside, pickFromHover, STATUS as GDT_STATUS} from './gdt-controller.js';
import {createGdtBars} from './gdt-bars.js';
import {annotationBoxAt, createAnnotationOverlay, createHomeWalls} from './annotation-view.js';
import {createAnnotationsList, PIN_ROW_PREFIX} from './annotations-list.js';
import {anchorPartShown, calloutName as nameOfCallout, datumEndOf, questionName, faceCurved, itemName, placingSnapKinds, TYPE_GLYPHS, TYPE_LABELS} from './annotation-model.js';
import {glyph as gdtGlyph} from './gdt-glyphs.js';
import {modelPinKey} from './pin-store.js';
import {createPlacePinMenu, FILTER_KEYS, HOST_FILTER_KEYS} from './place-pin-menu.js';
import {createMiddleDoubleClick, dragSlopFor, dragZoomIn, gestureRows, lockAxis, navPressOwner, pressAction, secondaryChordReleased, secondaryPress, secondaryRelease, secondaryReleaseButton, shiftWheelSpeed, trackpadOneFinger, treeMenuTiming, dragButtonReleased, middlePressRole} from './mouse-scheme.js';
import {boundsCentre, chooseOrbitPivot, createCameraNav, hoverPivotFresh, pivotPassesThrough} from './camera-nav.js';
import {createPivotDotState} from './pivot-dot.js';
import {cameraActionEndsDrag, dragInputs, escapeNav, gestureInputs, heldOrbitPress as heldOrbitPressOf, liftCanvasPointer, marksSecondary, navEndEffects, navEndReason, navMove, pressCanvasPointer, runNavInputs, touchInputs, wheelInputs} from './nav-pointer.js';
import {createInputClassifier, createTouchTracker, detectEngine, shownDevice, TOUCH_TAP_PX} from './input-device.js';
import {armedKind, createNoticeView, measureMenuBox, noticeKind, hostFailureView, noticeUnderDropdown, noticeView} from './notice-view.js';
import {hostWordsKind, NO_ACCESS_LINE} from './ruled-refusals.js';
import {fillSideCardGlyphs, pinListHead} from './comments-panel.js';
import {fitDropdownsAboveBottom} from './bottom-clear.js';
import {drawnPixelPart, geometryMenuItems, groundMenuItems, isOpacityRow, createOpacityEdits, makeTransparentValue, menuPlace, rightClickPart, menuPlacement, normalToState, ONE_PART_REASON,
  opacityView, pinAtPoint, pinMenuItems, pinMenuPlacement, selectOtherRows, toPercent, withoutIsolate, annotationMenuItems, calloutIssuesItems,
  CUBE_MENU_REASONS, cubeAxisList, cubeMenuItems} from './context-menus.js';
import {createFrameThrottle} from './colour-picker.js';
import {createToastLane, toastLaneWait} from './toast-lane.js';
import {createQuietFocus} from './focus-quiet.js';
import {createFocusNav} from './focus-nav.js';
import {readDisplayIndex, readDisplayResponse, viewerShapes} from './display-format.js';

// Card L1 (port 2.1, design D1 and D2): the lab's markup lives in viewer.html; createViewer writes it into the root it is
// given and runs the lab's code over it, so the lab page (index.html, lab-page.js) is a thin shell around one call. The
// body below is today's module body, not indented, so its lines (and the tests that read them) stay as they were.
import VIEWER_HTML from './viewer.html?raw';
import {createScopedDocument} from './scoped-document.js';
import {createLifecycle} from './lifecycle.js';
import {releaseOrbitKeys} from './orbit-keys.js';
import {labKeepsInBrowser, withLabDefaults} from './lab-services.js';
import {createViewerSurface, dirtyKind} from './viewer-surface.js';
import {annotationDeleteFailedLine, annotationSaveFailedLine, ANNOTATION_SAVE_FAILED_KIND, annotationChangedLine, createAnnotationSync} from './annotation-sync.js';
import {createKeptSync} from './kept-sync.js';
import {leavePinStep, rebasePinHistory, recordAnchorMoveStep, recordPinMoveStep} from './pin-history.js';
import {forgetKeeps, recordKeepStep, walkKeepStep} from './keep-history.js';
import {bytesLine, createFrameState} from './frame-state.js';
import {countedResponse} from './load-progress.js';
import {createModeReporter, dropThemeRow, pageSelectorsFor} from './host-chrome.js';
import {cameraStateOf, loadCamera, loadCameraSnapshot} from './load-camera.js';
import {startDeviationRead} from './deviation-sidecar.js';
// attach-cad-index-after-view (import-speed plan §15, D64): a model on screen while its index of faces and edges is still
// being made (a "view"), the one wording for what waits, and which actions, menu items and row panels wait.
import {INDEXING_TOOLS, indexingReason} from './indexing-reasons.js';
import {INDEXING_ACTIONS, INDEXING_MENU_ITEMS, INDEXING_PANELS} from './indexing-gates.js';
import {checkIndex, copyIndex, indexMismatch} from './index-attach.js';
// add-live-presence (design D12): the host's `pointer` event, the parts' frames, and the others' pointers on the model.
import {createPointerReporter, pointerReport} from './pointer-report.js';
import {createPartFrames} from './part-frames.js';
import {createRemotePointers} from './remote-pointers.js';

export function createViewer(root, services = {}) {
root.classList.add('kcv');
root.innerHTML = VIEWER_HTML;
// Card L3 (port 2.3, 25.9A, design D2 "Disposal"): this viewer's lifetime (lifecycle.js). Every listener on the window,
// the document or a media query, every observer, animation frame and timer below registers through it, so dispose()
// takes them all down; the lines that use them stay as they were.
const lifecycle = createLifecycle();
const window = lifecycle.window;
const globalThis = lifecycle.window;
const {addEventListener, ResizeObserver, MutationObserver, requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout} = lifecycle;
// Card L2 (port 2.2, 27.6A): every page lookup below finds this viewer's own element (scoped-document.js); the lines
// that read `document` stay as they were.
// Card L8 (port 2.8a, 34.2B): with `labChrome` false the lab page's file controls (Open, Sample, the file name) are not
// reached for on the page (host-chrome.js).
const document = createScopedDocument(root, {lifecycle, pageSelectors: pageSelectorsFor(services.options)});
// Card L4 (port 2.4, 25.7A, design D2 "ViewerServices"): what the viewer asks of its host, each service the host left
// out being the lab's own (lab-services.js), so the lab page behaves as it did.
// Card 2.27 (b): pins and GD&T items stay in browser storage only when they are the lab's own (lab-services.js).
const keepInBrowser = {pins: labKeepsInBrowser(services, 'pins'), annotations: labKeepsInBrowser(services, 'annotations')};
// view-cube-axes G2b: the orientation is the lab's own (kept in memory, always editable and known) unless the host brings
// its `services.orientation` (the app: the file revision's, read and saved through the API).
const labOrientation = labKeepsInBrowser(services, 'orientation');
services = withLabDefaults(services, {win: window, doc: document});
// Card 01a (KYU-275): the person may edit this file, read live from the host (host.canEdit; a host without it, the lab
// page: yes). A throw is reported and reads yes, so nothing goes dead by mistake (the server still refuses).
const hostCanEdit = () => {
  if (typeof services.host.canEdit !== 'function') return true;
  try { return services.host.canEdit() !== false; } catch (error) { (globalThis.reportError || console.error)(error); return true; }
};
const NO_ISSUE_CREATE_RIGHTS = 'You do not have permission to create issues here.';
const hostCanCreateIssue = () => {
  if (typeof services.host.canCreateIssue !== 'function') return true;
  try { return services.host.canCreateIssue() === true; }
  catch (error) { (globalThis.reportError || console.error)(error); return false; }
};
// The geometry service as this viewer asks it: through its lifetime, so an answer after dispose is never handed back (L3).
// Card L41 (port 2.20): the instance surface (viewer-surface.js), made near the end; the UI sync reports to it from then on.
let viewerSurface = null;
// CC57: a setting pushed from another tab or the host applies quietly (no line where the person did nothing): while it
// applies, the lane takes no message.
const quietly = run => {
  const post = notices.post;
  notices.post = () => {};
  try { run(); } finally { notices.post = post; }
};
// Card L42 (port 2.21): the frame while the model is not on screen (frame-state.js), and a failed host conversion's line
// ({text, retry}) while it shows.
let frameState = null;
let hostFailure = null;
// Card L22 (port 2.11; R4-5A): a setting pushed from elsewhere (settings.apply, applyFile) is shown, never saved back to
// the service it came from (no echo, 2.20 review): while one applies, the stores and the panel states write nothing.
let applyingPush = false;
const pushed = run => { applyingPush = true; try { quietly(run); } finally { applyingPush = false; } };
// Card L22 (checklist 1): the host's settings service through a guard: a throwing read gives the lab's defaults, a throwing
// save keeps the change on screen; either is reported.
const settingsService = guardSettings(services.settings);
const patchPerson = fields => { if (!applyingPush) settingsService.patch(fields); };
const geometryService = {
  health: options => lifecycle.guard(services.geometry.health(options)),
  measure: (body, options) => lifecycle.guard(services.geometry.measure(body, options)),
  // Card 2.35 (6.2 review): a host service carrying `robust: true` retries itself; the flag passes through this guard so
  // createMeasureService uses it as it is (index.d.ts), still inside the viewer's lifetime.
  ...(services.geometry.robust === true ? {robust: true} : {}),
};
// Card L23 (port 2.12; E1A, C9): Measure's requests (Inspect, its angle, totals, frames and the cut surface profiles) ask
// through the busy-server handling: quiet retries, cancelled with their picks, answers remembered (measure-retry.js).
// CC85: the quiet retries only for a host's measuring service; the lab page's own keeps the freeze's behaviour.
const measureService = createMeasureService(geometryService, {setTimer: setTimeout, clearTimer: clearTimeout, quiet: !services.geometry.measure?.lab});

const host = document.querySelector('#viewer');
const stage = document.querySelector('.lab-stage');
const status = document.querySelector('#status');
// Card L17 (port 2.8a, 39 F1A, CC14): the mode word goes to the host (the lab page writes its header's mode line).
const reportMode = createModeReporter(services.host);
// The notice line (card B1): see setStatus and syncNotice below. Created first, so any early message has a lane.
// Set up once every controller exists: until then only messages reach the line.
let noticeReady = false;
// Loading a file, the model on screen, and a load that failed with no model to fall back to: the resting line.
let loadingText = '';
// A host's viewer (labChrome false) waits for its load with an empty line; the lab page starts with "Starting local viewer…".
let restText = services.options.labChrome === false ? '' : status.textContent.trim();
let loadError = '';
// A failed load stays on the line, above the tool line, until the next action: the next message, arming a tool, or
// the next load (card B1 correction round).
let loadFailure = '';
// Card L23 (E1A): the Retry Measure offers after its quiet retries ({text, kind, readyAt, retry}), held on the line above
// the tool line until the picks change, Measure closes or Retry runs; its label counts Retry-After down.
let measureRetry = null;
let measureRetryTick = 0;
const sectionHiddenCountLine = document.querySelector('#section-hidden-count');
// attach-cad-index-after-view: the Section card's note line and its own words (viewer.html), which give way to the
// cut-surface reason while a view is on screen.
const sectionNote = document.querySelector('#section-note');
const sectionNoteWords = sectionNote.textContent;
// Card 2.26 (L40, round 40): the host's toasts in the lane, under the line (toast-lane.js); the lab page renders none.
const toastLane = createToastLane(document.querySelector('#toast-lane'), {timers: {setTimeout, clearTimeout}});
// Card U3: the lane draws the line as one x-notice (or the placing toast), with the armed border. Card UX2: no Press F hint.
const laneView = createNoticeView({lane: document.querySelector('#notice-lane'), notice: document.querySelector('#notice'),
  // Card L3: this viewer's window.
  win: window,
  armed: document.querySelector('#armed-border'), dialog: document.querySelector('#pin-discard'),
  // W7FIX2 5: the open desktop Measure menu (not its phone sheet, not pinned in the dock), which the lane keeps clear of.
  avoid: () => measureMenuBox(document.querySelector('#measure-settings')),
  // W7FIX2 review m2: what moves the lane, observed for size (never the lane itself).
  watch: ['main.lab-stage', '#view-pill', '#measure-settings', '#side-card'].map(selector => document.querySelector(selector)),
  // W7FIX2 review round (final check finding 1): with no room beside the Measure menu, the row places it under the notice.
  onMenuTop: () => toolRow?.placeOpen?.(),
  // W7FIX3 review M1: a notice waiting undrawn keeps its time until it can show (the lane is created below).
  onWait: on => notices?.hold(on),
  // Card 2.26: the toasts follow the line's place and wait with it.
  onPlace: () => syncToastLane(),
  on: {stop: () => stopPlacing(), 'cancel-annotate': () => annotate?.leave('escape'), 'cancel-gdt': () => gdt?.escapePlace(),
    // Card L23: Measure's Retry, once its wait is over.
    'retry-measure': () => { if (measureRetry && measureRetry.readyAt <= Date.now()) measureRetry.retry(); }, retry: () => retryHostLoad()},
  // Card P1: the "New issue" toast carries the draft's head, the composer foot's placing head (dashed, grey until a
  // severity is picked, then that colour), with the "Raised as" initials.
  head: severity => {
    const face = pinListHead('draft', noticeReady ? comments.raiser.person : null, DRAFT_TOAST_HEAD_PX);
    if (severity) face.dataset.severity = severity;
    face.classList.add('is-placing');
    face.removeAttribute('role');
    face.removeAttribute('aria-label');
    face.removeAttribute('title'); // P1 review 2: no severity title on the draft's head
    return face;
  }});
// The phone rules (the side card is a bottom sheet): the draft toast says "below" there, not "on the right".
// PL1: row.js's PHONE_QUERY (760 px and below; was 600).
const PHONE_QUERY = globalThis.matchMedia?.(PHONE_MEDIA_QUERY);
// Card PN3: the Place Pin menu, made once the comment controller exists (below).
let placePinMenu = null;
const DRAFT_TOAST_HEAD_PX = 20;
PHONE_QUERY?.addEventListener?.('change', () => drawNotice());
// Card U3: the pill. Navigation holds (Orbit, Select, Pan) and the two tools (Measure, Place Pin); one on at a time.
let navMode = 'select';
let toolWasArmed = false;
// Main.js sweep, Minor 13: the one list of armed tools (armed-tools.js ARMED_TOOLS), read here; every "is another tool
// armed" and "end the other tools" asks it. Card AN1: Annotate armed counts as a tool: the pill's hold goes back to
// Select while it is armed. GT1a: GT1 placing counts too.
// Card 2.51: a callout's Move anchor is a `move` too.
const armedTools = () => ({measure: measuring, place: Boolean(comments.armed), move: Boolean(comments.moving || gdt?.anchorMove), sectionPick: selection.sectionPickArmed,
  annotate: Boolean(annotate?.armed), gdt: Boolean(gdt?.placing)});
const toolArmedNow = () => noticeReady && anyArmed(armedTools());
// Ends Measure, Place Pin (with a spot move; with its draft unless `draft: false`) and a Section face pick, as each tool's
// own button would. Annotate and GD&T end through their own paths (their leave and disarm, with what they keep).
function endArmedTools({except = [], draft = true} = {}) {
  if (!except.includes('measure') && mode === 'measure') setInspector('measure');
  if (!except.includes('place') && (comments.armed || comments.moving || (draft && comments.hasDraft))) comments.disarm();
  if (!except.includes('sectionPick') && selection.disarmSectionPick()) syncInspectionUi();
  // Card 2.51: a callout's Move anchor ends as a spot move does (the anchor stays).
  if (!except.includes('move') && gdt?.anchorMove) gdt.cancelAnchorMove();
}
// Orbit and Pan leave clicks on the model to the view: nothing is picked or hovered.
const navHeld = () => navBlocksPicks({nav: navMode, toolArmed: toolArmedNow()});
const pill = createPill({win: window, root: document.querySelector('#pill'), isMac: /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || ''), on: {
  orbit: () => setNavMode('orbit'),
  select: () => setNavMode('select'),
  pan: () => setNavMode('pan'),
  // Measure and Place Pin run Measure and Comment through ACTION_BUTTONS (lab-keymap.js), the one click path (card UX2:
  // Measure lives only in the pill); the pill only gives the keys back to the model first.
  measure: () => stage.focus({preventScroll: true}),
  place: () => stage.focus({preventScroll: true}),
  // Card UX2 (S3): a right-click or a long press on Select opens Selection Mode's menu above the pill.
  modes: options => toolRow?.openPillModes(options),
  modesOpen: () => Boolean(toolRow?.pillModesOpen),
}});
const notices = createNoticeLane({
  // Card L3: its message timers are this viewer's, so they go with it.
  setTimer: setTimeout, clearTimer: clearTimeout,
  read: () => noticeInputs(),
  // MX3b: a message's kind ('message', 'warning', 'error') goes to the drawn notice and the lab:notice event.
  write: ({tier, text, kind}) => {
    if (status.textContent !== text) status.textContent = text;
    status.dataset.tier = tier;
    drawNotice({tier, text, kind});
    host.dispatchEvent(new CustomEvent('lab:notice', {detail: {tier, text, kind}}));
  },
  now: () => performance.now(),
  // MX3b: a coloured Measure message fades for its last 150 ms.
  leave: on => laneView.setLeaving(on),
});

// The side card column (card U0, frame.js): open or on its rail before the viewer is sized, so the stage has its width from
// the start. Card U4 (coordinator follow-up): the Comments panel (the issue list, the opened issue or the composer) is the
// card's content, independent of the Comment tool, which only arms placing (as the app's Place Pin); placing a draft opens
// a collapsed card. Card UX5 (T2, 1C, 19A): the head's panel glyph (ACTION_BUTTONS 'side-card', also the key I) collapses
// it to the 40 px rail and the rail opens it; collapsing never asks, a pin draft or a spot move is kept and the rail's pin
// shows a dot. The rail and the phone's Issues button read the count and the draft from the panel's render. When the card
// opens, collapses, docks or overlays (and when its slide ends), the marks are placed again against the new covers (the
// overlay does not resize the stage, so the ResizeObserver would not do it).
fillSideCardGlyphs(document);
let sideCardInfo = {count: 0, draft: false};
// Stack-top visual call 2: set once the view pill exists (oneSheetAtATime, below, runs from the first side card sync).
let sheetsReady = false;
let sheetsWere = {issues: false, view: false};
const sideCard = createSideCard({
  // Card L2: this viewer's own lookups. Card L3: its own media queries, each made here as the freeze's defaults made them
  // (their change callbacks keep the freeze's order).
  doc: document, media: globalThis.matchMedia?.(SIDE_CARD_QUERY), phoneMedia: globalThis.matchMedia?.(SIDE_CARD_PHONE_QUERY),
  element: document.querySelector('#side-card'),
  body: document.querySelector('#lab-body'),
  head: document.querySelector('#side-card-collapse'),
  railOpen: document.querySelector('#side-card-rail-open'),
  railPin: document.querySelector('#side-card-rail-pin'),
  bubble: document.querySelector('#side-card-bubble'),
  dot: document.querySelector('#side-card-draft-dot'),
  fab: document.querySelector('#side-card-fab'),
  info: () => sideCardInfo,
  // Stack-top visual call 1: the phone's Issues button hides while a dropdown, menu or sheet is open (watched below).
  covered: () => surfaceOpen(document),
  // Stack-top visual call 2: on a phone, opening the Issues sheet closes the view sheet.
  onSync: () => oneSheetAtATime(),
  // Card L22 (port 2.11; 21.5A): the card starts as the person left it (the lab page: open, as at the freeze) and its
  // opening or collapsing is saved.
  startsOpen: settingsService.person().sideCardOpen, onToggle: open => patchPerson({sideCardOpen: open}),
  // Call 8: the draft toast's words follow the card (on the right, or open it to finish).
  onChange: () => { if (loaded) { comments.place(); measurement.updateAnnotation(); } if (noticeReady) drawNotice(); },
});
document.querySelector('#side-card').addEventListener('sidecard:render', event => {
  const next = {count: event.detail.count, draft: event.detail.draft};
  if (next.count === sideCardInfo.count && next.draft === sideCardInfo.draft) return;
  sideCardInfo = next;
  sideCard.sync();
});

// Stack-top visual call 2 (frame.js oneSheet): on a phone the Issues sheet and the view sheet show one at a time; the one
// just opened stays. Runs on every side card sync and view pill change, once both exist.
function oneSheetAtATime() {
  if (!sheetsReady || !viewPill) return;
  const phone = Boolean(PHONE_QUERY?.matches);
  const now = {issues: phone && sideCard.state.open, view: phone && viewPill.state.sheetOpen};
  const {closeIssues, closeView} = oneSheet({...now, was: sheetsWere});
  sheetsWere = {issues: now.issues && !closeIssues, view: now.view && !closeView};
  if (closeView) viewPill.setOpen(false, {remember: false});
  if (closeIssues) sideCard.hide();
}

// Card U1: the tool row, its dropdowns and the pinned card; created once every controller exists (see the end).
let toolRow = null;
// Card AN1: the Annotate controller, made once the comment controller exists (below).
let annotate = null;
// GT1a: the GD&T controller, its overlay and the Annotations list window (made after Annotate, below).
let gdt = null;
let annotationOverlay = null;
// Card 2.46: the callout whose item menu is open, with the "Open issues (N)" count it shows.
let annotationMenuFor = null;
let annotationsList = null;
// Card UX3: the view pill (view-pill.js) and the glide the views, fits, Normal to and zoom buttons run on.
let viewPill = null;
let viewGlide = null;
// Card NV1a: the last face hover point (reused as the orbit pivot while it is fresh: same pointer, same camera), found
// through the pivot's pick filter; cleared by every hover and every inspection change.
let lastFaceHover = null;
// Card UX2: the shared tooltip helper (tooltip.js), made once the row is.
let tooltips = null;

const TREE_WIDTH = 0;
// The size the viewer was last given. A stage resize while no model is loaded (the side card toggled during the first
// load) waits, and is applied once the model is on screen, only when the stage size really changed (card U0, review F5).
let viewerSize = null;
let resizePending = false;
function resizeViewer() {
  viewerSize = {width: stage.clientWidth, height: stage.clientHeight};
  viewer.resizeCadView(viewerSize.width, TREE_WIDTH, viewerSize.height);
}
function applyPendingResize() {
  if (!resizePending) return;
  resizePending = false;
  if (stage.clientWidth !== viewerSize.width || stage.clientHeight !== viewerSize.height) resizeViewer();
}
const options = {
  cadWidth: stage.clientWidth,
  treeWidth: TREE_WIDTH,
  height: stage.clientHeight,
  // Card L5 (14.4): the host's theme (services.theme), not the page's class.
  theme: services.theme.current(),
  pinning: false,
  tools: false,
  newTreeBehavior: true,
  measureTools: false,
  selectTool: true,
  explodeTool: false,
  zscaleTool: false,
  zebraTool: false,
  studioTool: false,
  keymap: LAB_VIEWER_KEYMAP,
};
viewerSize = {width: options.cadWidth, height: options.height};

let mode = null;
let measuring = false;
let theme = options.theme;
let loaded = false;
// attach-cad-index-after-view (design Decision 2): the one flag for a view on screen, a model whose index of faces and
// edges is still being made: null (no view: no model, or a full one), 'running' (indexing under way) or 'failed' (the host
// said it failed). Only showModel, attachIndex and indexingFailed write it. Its readers are syncInspectionUi (the dimmed
// buttons, the row and the view pill), runLabAction (one guard) and showMenu (the menu items), through indexingWhy; and
// the callouts' sync, which is closed while it is set. No tool module reads it: during a view the stores and the kept
// list are closed, the measuring client and the face tools hold no capabilities and Properties has no model (showModel),
// so a path that slipped past the flag still cannot read a list, resolve a pin or reach the measuring service.
let indexing = null;
// The reason a tool waits now, by its key in INDEXING_TOOLS; '' when no view is on screen.
const indexingWhy = tool => (indexing === null ? '' : indexingReason(INDEXING_TOOLS[tool], {failed: indexing === 'failed'}));
let currentPayload = null;
let assembly = buildAssemblyIndex(null, []);
// One selection state model (selection-state.js): Selection Mode memory, resting selection, the Section face
// pick and previews. Measure's A/B, slots and total mode stay in measurement.js and are read, never copied.
const selection = createSelectionState();
let isolateSnapshot = null;
// Card AS1 item 8: the file has one leaf component (counted once per load, buildTree); Isolate is then left out.
let onePart = false;
let visibility = new Map();
let hiddenSinceSync = new Set();
let requestEpoch = 0;
// Card 2.10a (6.3b, CC81, R3-9A): kept measurements through services.measurements (kept-sync.js): each new model loads its
// list first, saves follow each change the person makes, tagged with the shown model's bundle (the host's
// LoadRequest.bundleId, else the display's). 2.10a review fix 5: a refused load keeps saves off for that model.
let shownRequestBundle = null;
const keptSync = createKeptSync({
  load: () => services.measurements.load(),
  save: list => services.measurements.save(list),
  history: () => measurement?.history || [],
  restore: list => measurement?.restoreHistory(list),
  say: text => setStatus(text),
  guard: promise => lifecycle.guard(promise),
});
let loadController = null;
// attach-cad-index-after-view (design Decisions 4 and 8): the attach in flight (attachIndex), its fetch's controller and
// its turn; a newer load, the Preparing frame, another attach or the viewer's disposal ends it (endAttach).
let attachController = null;
let attachEpoch = 0;
// Card 2.56: the new-model fit waiting for its frame; a later model (its own fit, or a camera loaded with it) makes it stale.
let newModelFit = 0;
let ortho = true;
let edgesVisible = true;
let opacityByPart = new Map();
let pointerStart = null;
let candidateCamera = null;
let inspection = createInspectionState({});
// Global see-through and See inside (card F2b): view settings outside Undo, painted on part materials only.
const seeThrough = createSeeThroughState();
// A drag of the view in progress: the explode slider held, or a press on the model (orbit, pan). Pins' fading and rest
// flips wait for it to end (card F2b correction 8).
const viewDrag = {explode: false, canvas: false};
// Card NV2 (main.js sweep Minor 6): the pointers pressed on the canvas; the canvas drag ends when the last one lifts, so a
// two-finger touch keeps it while a finger stays down.
// NV2 review Minor 6: keyed by pointer type (nav-pointer.js), so one device's primary press never drops another's.
const canvasPointers = new Map();
function endViewDrag(kind) {
  if (!viewDrag[kind]) return;
  viewDrag[kind] = false;
  if (!viewDrag.explode && !viewDrag.canvas) {
    comments.viewSettled();
    // A drag that moved the camera: the legs may choose a clearer order once it rests (card F3).
    if (legCameraMoved) { clearTimeout(legSettleTimer); legSettleTimer = setTimeout(legViewSettled, LEG_SETTLE_MS); }
  }
}
const seeThroughTimings = createTimingLog(200);
// Hover: the lab owns it (GPU id buffer), so three-cad-viewer's own hover preselection is switched off below.
const pointer = {inside: false, x: 0, y: 0, buttons: 0, type: 'mouse'};
// add-live-presence (design D12): the `pointer` event's pacing and the others' pointers, made near the end (before the
// instance surface); a render before then has none.
let pointerReporter = null;
let remotePointers = null;
let altHeld = false;
let hoverFrame = 0;
let hoverTarget = null;
// Card MX1: the Measure cursor, made once Measure exists (below); syncs before then find it null.
let measureCursor = null;
// The cap under the pointer, if any, and its outline (card L2, placeCapMark).
let capHover = null;
let capOutlineCache = {key: '', lines: []};
let capMarkSvg = null;
// Card MX2: the service capability load of the open model (a cut surface pin's re-find waits for it).
let capabilitiesLoaded = Promise.resolve();
let hoverIndex = {byPath: new Map(), facesByPart: new Map()};
let partBounds = new Map();
let partById = new Map();
// use-measured-pick-window (design Decision 1): the model on screen's face tolerances, with its deviation sidecar when one
// was valid at its load; a new model replaces them, a re-render keeps them.
let faceTolerance = faceTolerances();
let modelDiagonal = 1;
const WHEEL_QUIET_MS = 120;
let lastWheelAt = -Infinity;
let wheelTimer = 0;
let menuTarget = null;
// The part a parts tree row previews on the model (card U2), or null.
let treePreview = null;
// What the hover showed at the last left press: the click commits exactly that (F2a correction 11).
let pressHover = null;
// Where the last press of any button landed, in the pointer event's own (sub-pixel) coordinates. The contextmenu
// event reports whole pixels, so the menu reads its hovers at this point, as a left click there would.
let lastPress = null;
// The secondary press (the right button, or Ctrl+left on a Mac): where it was made, on what, whether it is still down,
// and at its release whether it was still (card K1: every menu opens from that release; a drag opens nothing).
let rightPress = null;
// Card K1: a tree row menu asked for while its secondary press is still down (macOS), opened on a still release.
let pendingTreeMenu = null;
const hoverTimings = createTimingLog(4000);
// Card 2.62 (B9-17): the detected system. It stays the pointer's: the secondary press (Ctrl+click is the right button on a
// Mac), the drag modifiers, the annotate controller's Ctrl+click and the pill's own press watch.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
// Card 2.62 (batch-2 R4 1A; B9-1, B9-17): the keys, from Settings' Keyboard row ('mac', 'windows', or 'auto', the detected
// system). Every key label (the sheet's keyboard rows, tooltips, menu keycaps, the snapping notice) and the Undo, Redo and
// Full screen chords take it; the modules that hold it take this getter, so a change shows without a reload.
const macKeys = () => keyboardIsMac(preferences.keyboard, isMac);
// Card L22 (port 2.11; R4-5A, 27.7A): every store reads and writes through the settings service (services.settings; the
// lab page's is its browser storage, lab-services.js), field by field, in the lab's own keys (preferences.js).
const preferenceStorage = settingsStorage(settingsService, {held: () => applyingPush});
let preferences = readPreferences(preferenceStorage);
let snappingEnabled = readSnapping(preferenceStorage);
// Card UX2: the kinds the Snap menu keeps on (all six by default), remembered; they narrow every tool's snaps.
let snapKinds = readSnapKinds(preferenceStorage);
// Card UX4 (7A): Mode alone decides edges; the CAD edges checkbox is gone.
edgesVisible = displayModeHasEdges(preferences.displayMode);
document.querySelector('#display-mode').value = preferences.displayMode;
// Card UX1: the theme choice (Light, Dark or System; nothing stored is Light) and the theme it draws. The early script in
// index.html already set the dark class for the first frame by the same rule.
const DARK_QUERY = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
// Card L5 (14.4): the theme is the host's (services.theme): the lab page's is this choice, stored, resolved against the
// system (lab-services.js); the app's follows the app. The Theme row shows the choice where the host has one.
let themeChoice = services.theme.choice?.() ?? services.theme.current();
theme = services.theme.current();
options.theme = theme;
// What the viewer was rendered with (card UX1): a Rotate style change renders the model again. view-cube-axes: the viewer
// always renders with Z up; the orientation never renders again (it moves the camera only).
let renderedWith = {rotateStyle: preferences.rotateStyle};
// view-cube-axes (design.md 2): the file revision's orientation, Up and Front (default +Z / -Y), and who set it, from the
// host (commands.orientation.set, LoadRequest.orientation); `frame` is its axes (camera-moves.js orientationFrame), which
// every named view, Default view, Reset inspection, Normal to and the orbit's up follow.
let orientation = {...orientationOf(null), canEdit: false, setBy: null, setAt: null};
let frame = orientationFrame(orientation);
// view-cube-axes G2b (design.md 2 "Loading"): whether the host has said the orientation yet (Properties shows a loading line
// until then); the lab's own orientation is known from the start. `orientationSaves` numbers this viewer's own saves (a newer
// one overtakes an older answer); `orientationFollow` the live changes waiting for the camera to rest (a newer change or a
// host's set overtakes one still waiting).
let orientationKnown = labOrientation;
let orientationSaves = 0;
let orientationFollow = 0;
// The line a refused save of Up and Front posts; Settings › Model's note; whether that note shows the refused save
// (checkpoint 3 fix, syncModelNote); a turn's glide kind (turnToFrame).
const ORIENTATION_NOT_SAVED = 'Could not save Up and Front. They are back as they were.';
const MODEL_NOTE = 'For everyone on this file.';
let orientationSaveFailed = false;
const ORIENTATION_GLIDE = 'orientation';
// #status is cleared, then set again after this long, so the same words are heard twice (setStatus, announceAgain).
const ANNOUNCE_AGAIN_MS = 100;
let announceTimer = 0;
// view-cube-axes G3: the view cube (view-cube.js), made before the first frame draws (viewer.onAfterRender drives it).
let viewCube = null;
const renderTimings = createTimingLog(50);
const snapMark = createSnapMark(document.querySelector('#snap-mark'));

const display = new Display(host, options);
let measurement;
let section;
let properties;
let topologyFeedback;
const viewer = new Viewer(display, options, changes => handleViewerChange(changes));
// Native hover preselection ignores Selection Mode and re-renders the scene on every mouse move. The lab's
// hover (runHover) reads the same GPU id buffer and re-renders only when the hover target changes.
if (viewer.pickingController) viewer.pickingController.hoverPreselectActive = () => false;
const effects = createViewEffects(viewer);
// Review of 2.3, card L4: the face descriptors go through the geometry service, as this viewer asks it.
const faceTools = createFaceTools({onStatus: message => setStatus(message),onEligibilityChange: () => syncInspectionUi(),service: geometryService});
// One geometry client: Measure's, and the cut surface profiles' (card MX2).
const geometryClient = createGeometryClient({service: measureService});
// MX3b: the Measure menu's Tag shows chips (both off by default, remembered); every tag reads them when it is drawn.
let measureTagShows = readTagShows(preferenceStorage);
// MX3b: the trace line's colour: the picked one in both themes, else Ink in Light and Orange in Dark. MX3d: the one
// Measure line colour, also for the distance line, its end dots and the kept lines (measurement.js lineColour).
let traceColourStored = readTraceColour(preferenceStorage);
const traceColourNow = () => resolveTraceColour(traceColourStored, theme === 'dark');
measurement = createMeasurementController({viewer, display, stage, status: (message, options) => setStatus(message, options), geometryClient,
  onHistoryChange: () => keptSync.changed(), // Card 2.10a (6.3b)
  onKeepChange: change => keepHistoryChanged(change), // Card 2.63 (71.1 B)
  // Card L2: this viewer's own lookups. Card L4: Inspect through the geometry service.
  doc: document, geometry: measureService,
  // Card L23 (E1A): the Retry after the quiet retries, drawn on the lab's line.
  onRetry: offer => setMeasureRetry(offer),
  // Card UI1 review m1: an end on a picked vertex draws no end dot only where the vertex's dot is drawn.
  vertexDotShown: ref => vertexDotShown(ref),
  // Wave 3 visual call 1 (card UX3): a tag keeps its side through a view glide; the side choice runs again after it.
  sidesHeld: () => Boolean(viewGlide?.running),
  // Card TX1 item 14: Settings' Kept tags.
  keptLimit: () => preferences.keptLimit,
  // Card 2.61 (R1 6A, R3 9A; B9-15, B9-16): the person's Measure mode, read as Measure opens and saved as the card's mode
  // changes (a person setting, as gdtStandard is saved by its dropdown).
  savedMode: () => preferences.measureMode,
  onModeChange: mode => { if (mode !== preferences.measureMode) preferences = savePreferences(preferenceStorage, {...preferences, measureMode: mode}); },
  // MX3b: the Tag shows chips, for the live tag and every kept tag.
  tagShows: () => measureTagShows,
  // MX3d: the Line colour row's colour, for the distance line, its end dots and every kept line and its end dots.
  lineColour: () => traceColourNow(),
  onSelectionChange: () => syncInspectionUi(), onHistoryPreview: record => {
    selection.setHistoryPreview(record?.entities?.[0] || null);
    topologyFeedback?.setHistory(record);
  },
  // Card MX2 (gap 16; coordinator ruling, review 1): a click or Enter on a History row made on a cut surface puts its cut
  // back, as one Undo step. Hovering or focusing the row only previews.
  onHistoryRestore: record => { if (record?.cut) restoreCutForRecord(record.cut); },
  // Card MX2: the cut a cut surface pick is made on, and the one kept results compare with.
  currentCut: () => section?.hasCuts ? section.state : null,
  isPartVisible: partId => visibility.get(partId) !== false, externalPicking: true,
  // Card F3: picks are named by component; the legs' order reads the GPU id buffer and never changes mid-drag.
  componentName: partId => partComponentName(partId),
  // Card P1: the chips' tooltip says which occurrence ("Cover occurrence (1 of 2)").
  occurrenceName: partId => partOccurrenceName(partId),
  legCoverage: samples => legCoverage(samples),
  viewHeld: () => viewDrag.explode || viewDrag.canvas,
  onPointToPoint: () => { closeCandidates(); syncInspectionUi(); scheduleHover(); },
  // Card U3: with Measure off, the card's chips arm Measure first (review F5). Card UX2: the card's (i) is gone; Measure's
  // menu opens from the pill's chevron. Card MX3a: the card's legs switch went (the menu's switch is the one).
  onActivate: then => armMeasureKeepingPicks(then),
  // Card S1: the hidden-tags note clears the same bottom chrome as the dropdowns (bottomChrome, below).
  bottomCovers: () => bottomChrome(),
  // Card UX2 (wave 2 visual 2): the hidden-tags note steps aside while the Measure menu is open from the pill.
  noteAside: () => toolRow?.openKey === 'measure',
  // Card MX1: Measure works while exploded. Picks and values stay assembled; the lines, marks and tags are drawn on the
  // exploded parts, the legs hide while exploded, and every mark follows the cut rule.
  partOffset: partId => partOffset(partId), exploded: () => effects.explodeAmount > 0, cutKeep: () => cutKeep(),
  // Card UX1: the one stored units and decimals setting (Settings).
  units: () => preferences.units, precision: () => preferences.precision});
// Card MX1: the Measure cursor (point, crosshair and the A or B badge) with its two remembered switches, Running distance
// and Trace line (DECISIONS "Measure pick flow and cursor: APPLY"). Mouse and pen only; synced on pointer moves, hovers,
// frames and every UI sync.
let measureCursorSettings = readMeasureCursor(preferenceStorage);
measureCursor = createMeasureCursor({host: document.querySelector('#measure-cursor'), stage, measurement,
  pointer: () => ({x: pointer.x, y: pointer.y, inside: pointer.inside, type: pointer.type}),
  hover: () => measuring && hoverTarget?.snap ? {point: hoverTarget.snap.point, sourcePoint: hoverTarget.snap.sourcePoint} : null,
  project: point => {
    if (!viewer.ready) return null;
    const {project, rect} = makeProjector(), at = project(point);
    if (!at) return null;
    const stageRect = stage.getBoundingClientRect();
    return {x: rect.left - stageRect.left + at.x, y: rect.top - stageRect.top + at.y};
  },
  partOffset: partId => partOffset(partId), settings: () => ({...measureCursorSettings, traceColour: traceColourNow()}), // MX3b: traceColour
  // Card UX2 (wave 2 visual 5): the badge keeps off the chrome (the covers every controller uses) and hides over it.
  covers: () => [...document.querySelectorAll(`${MODEL_COVERS}, ${PAGE_COVERS}`)].map(element => element.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0),
  distanceText: value => {
    const formatted = formatMeasurement({value, unit: 'mm'}, preferences.units, preferences.precision);
    return formatted.text.replace(` ${formatted.unit}`, '');
  }});
// Card UX1 (11A, 14A): Properties and Measure read the one stored units and decimals setting directly.
// W7FIX2 3: Properties names a part as the tree does; a part with no name of its own (the generic "Part", camera-mount's)
// is counted instead ("1 part").
// Card L4: Properties asks through the geometry service too (its own client, as before).
properties = createPropertiesController({viewer,stage,units:()=>preferences.units,precision:()=>preferences.precision,doc:document,client:createGeometryClient({service:geometryService}),onHelperChange:()=>syncInspectionUi(),
  partName:id=>{ const name = partOccurrenceName(id); return name === 'Part' ? '' : name; },
  // Card 2.36 (R4-5A): the density is the file's, saved through patchFile (null clears it); a pushed one is never sent back.
  onDensityChange:density => { if (!applyingPush) settingsService.patchFile({density}); },
  // view-cube-axes G2b (design.md 2; KYU-302 S2A): the Orientation row, first.
  orientation:() => orientationRow()});
section = createSectionController({
  viewer,
  // Card L2: this viewer's own lookups.
  doc: document,
  effects,
  stage,
  units: preferences.units,
  planeColours: preferences.planeColours,
  onColoursChange(planeColours) {
    preferences = savePreferences(preferenceStorage, {...preferences, planeColours});
  },
  onChange: () => { recordInspectionChange(); topologyFeedback?.refresh(); },
  // Card MX2: a plane drag takes the cap looks off at once (they belong to the cut before it).
  onDragStart: () => { inspection.begin(); syncCapLook(); },
  onDragEnd: completed => {
    if (completed) inspection.finish();
    else { const previous = inspection.cancel(); if (previous) restoreInspection(inspection.value); }
    syncInspectionUi();
  },
});
topologyFeedback = createTopologyFeedback(viewer, {eligible(ref, context) {
  if (!loaded) return false;
  return topologyFeedbackEligible(ref, context, {generation: currentPayload?.generation, visibility, section: section.state,
    transparentPicking: preferences.transparentPicking, displayMode: preferences.displayMode,
    opacityFor: partId => Math.min(opacityByPart.get(partId) ?? 1, Number(viewer.nestedGroup.groups[partId]?.alpha ?? 1))});
}, onPreviewChange: () => syncHighlightLook()});
// Card K1: the one close layer for dropdowns, menus and phone sheets (dismiss.js). The model is the canvas and the marks
// drawn on it (pins, tags, point marks); a control inside a mark layer (a tag's keep control) is chrome. A pointer down on
// the model that closes a surface is consumed for picking; one on chrome only closes it. A press on the model reaches a
// pick the open dropdown itself armed (Section: its face pick; Measure: a slot, frame or total pick), and that dropdown
// waits for it; any other dropdown closes and consumes the press (code review 1).
const MODEL_LAYERS = '#viewer, #selection-marks, #vertex-hover-mark, #measure-point-marks, #pin-overlay, .section-helper-overlay, #properties-overlay, #dimension-overlay, #candidate-preview, #snap-mark';
const onModel = target => {
  if (!target || !stage.contains(target)) return false;
  if (target === stage) return true;
  const layer = target.closest?.(MODEL_LAYERS);
  if (!layer) return false;
  // A pin head is a mark on the model; another button inside a mark layer is a control.
  const control = target.closest?.('button, input, select, textarea, a, summary');
  return !control || !layer.contains(control) || Boolean(control.closest('.pin-marker'));
};
// Card 2.61 fix round (K1): a Total mode arms its pick even with nothing picked yet (hasPendingPick, the Escape ladder's
// flag, counts only picks to clear), so the Measure dropdown still lets the first edge or face press through.
const pickArmedBy = key => Boolean((key === 'measure' && measuring && (measurement?.hasPendingPick || Boolean(measurement?.aggregatePickKind))) || (key === 'section' && selection.sectionPickArmed));
const dismiss = createDismissLayer({doc: document, isModel: onModel,
  // Card AN1: while a stroke can start, a model press through an open bar menu or the Annotate dropdown draws (the
  // controller closes the menu on the stroke's press).
  passThrough: entry => entry.kind === 'dropdown' && (pickArmedBy(entry.key) || Boolean(annotate?.passThrough(entry.key))),
  // The pin draft's Discard question is answered over the open surface, which stays.
  ignore: target => Boolean(target?.closest?.('#pin-discard, #pin-discard-backdrop'))});
// MX3a: the lab's own Mode menu on the Measure card (items 5; 13A, M4), opening upward, a surface on the close layer. A
// choice made with Measure off arms Measure first (as the card's chips do), keeping the picks.
const measureChoice = (value, apply) => (measuring ? apply() : armMeasureKeepingPicks(apply));
createChoiceMenu({doc: document, button: document.querySelector('#measure-card-mode'), menu: document.querySelector('#measure-card-mode-menu'),
  select: document.querySelector('#measure-mode'), layer: dismiss, key: 'measure-card-mode', choose: measureChoice});
// MX3a item 6 (N2, 16A): the Measure menu's Mode and Coordinates rows open the same menus under their buttons, nested in the
// Measure dropdown (which holds the close layer): an outside press or Escape closes only the row's menu.
// Card UI1 review round (visual-final finding 2): they are placed as the select menus are (select-menu.js
// createMenuPlacer): under the button, or above it when short, inside the Measure menu or its phone sheet.
// W7FIX3 1: their placers too, so an open row menu re-anchors when the Measure menu moves under it.
const measureRowPlacers = [];
const measureRowMenus = [['mode', measureChoice], ['coordinates', undefined]].map(([name, choose]) => {
  const button = document.querySelector(`#measure-${name}-button`), menu = document.querySelector(`#measure-${name}-menu`);
  let rowMenu = null;
  const placer = createMenuPlacer({doc: document, button, menu, isOpen: () => Boolean(rowMenu?.isOpen)});
  rowMenu = createChoiceMenu({doc: document, button, menu, select: document.querySelector(`#measure-${name}`), choose, onOpen: placer.place});
  measureRowPlacers.push(() => { if (rowMenu.isOpen) placer.place(); });
  return rowMenu;
});
// MX3a review m1: the row menus close with the Measure menu (its close, pin or any other path hides the panel).
// W7FIX2 5: the lane moves out of the Measure menu's column as it opens, moves or closes.
// W7FIX3 1: an open row menu (Mode, Coordinates) follows its button when the Measure menu moves anyway.
new MutationObserver(() => { if (document.querySelector('#measure-settings').hidden) for (const rowMenu of measureRowMenus) rowMenu.close('program'); else for (const place of measureRowPlacers) place(); laneView.refit(); })
  .observe(document.querySelector('#measure-settings'), {attributes: true, attributeFilter: ['hidden', 'class', 'style']});
// Card UI1 (DECISIONS 28 Sep "Lab menus for every dropdown", "Lab menus approved"): the six other dropdowns open the same
// menu (select-menu.js), nested in their panel as the Measure rows are: an outside press or Escape closes only the menu,
// and the menu closes with its panel. Their selects stay sr-only; every writer keeps writing them.
const selectMenus = [['#setting-mouse', 'row', '#settings-panel'], ['#setting-up-axis', 'row', '#settings-panel'],
  ['#setting-front', 'row', '#settings-panel'], ['#setting-decimals', 'row', '#settings-panel'],
  ['#setting-kept-limit', 'row', '#settings-panel'], ['#section-overlap', 'field', '#section-settings'], ['#pin-kind', 'field', '#pin-compose'],
  ['#pin-severity', 'field', '#pin-compose']].map(([id, variant, panel]) => ({panel, id, menu: createSelectMenu({doc: document, variant,
  button: document.querySelector(`${id}-button`), menu: document.querySelector(`${id}-menu`), select: document.querySelector(id),
  // Review m4: the press on the model that puts a menu away (the pin form, the pinned Section card: no close layer) picks,
  // clears and asks nothing, as a press that closes a dropdown.
  onOutsidePress: event => { if (onModel(event.target)) dismiss.consume(event); }})}));
for (const panel of new Set(selectMenus.map(entry => entry.panel))) {
  new MutationObserver(() => { if (document.querySelector(panel).hidden) for (const entry of selectMenus) if (entry.panel === panel) entry.menu?.close('program'); })
    .observe(document.querySelector(panel), {attributes: true, attributeFilter: ['hidden']});
}
const contextMenu = createContextMenu({
  dismiss,
  // Card L3: this viewer's document.
  doc: document,
  host: document.querySelector('#selection-context-menu'),
  onAction: (item, modifiers) => handleContextAction(item, modifiers),
  onPreview: item => previewCandidate(item),
  // Select Other's submenu (card U5, 1S-a): opening it opens the candidates; closing it (arrow left, Escape, another
  // row) closes them and their preview, and the menu stays.
  onSubmenu: item => (item.id === 'cube-up' || item.id === 'cube-front' ? cubeAxisList(item.id === 'cube-up' ? 'up' : 'front', orientation) : openSelectOther(item)),
  onSubmenuClose: () => { endSelectOther(); scheduleHover(); },
  // Card UX4: the Opacity row's field and slider.
  onOpacity: event => onOpacityEdit(event),
  // view-cube-axes G5b: Cube Settings' Size slider (and its Reset).
  onRange: event => onCubeSize(event),
  isMac: macKeys, // Card 2.62: the keycaps at open take the Keyboard setting
  // Menus stay above the pill (1S-d).
  avoid: () => { const pill = document.querySelector('#pill'); return pill && pill.offsetParent ? [pill.getBoundingClientRect()] : []; },
  onClose: () => {
    // The tree row menu's placement note goes with it (U2 review F2), so a later menu never carries it.
    delete document.querySelector('#selection-context-menu').dataset.place;
    endSelectOther();
    // view-cube-axes G5b: Cube Settings closed; a Size the slider showed but never committed goes back to the saved one.
    if (cubeMenu) { cubeMenu = null; cubeSizeShown = null; fitCube(); }
    // The right-click target stops being highlighted with the menu; hover resumes from the pointer. Menu C's pin stops
    // being lit (card PN1).
    menuTarget = null;
    comments.setLit(null);
    // Card 2.38: menu C's spot tooltip goes with the menu (a close by the program leaves no tooltip over nothing).
    if (tooltips?.state.target && !tooltips.state.target.isConnected) tooltips.hide();
    scheduleHover();
  },
});
// The parts tree (card U2, tree.js): rows select, show or hide, preview their part on the model and open the row menu.
// The lab's state reaches it through syncTreeState.
const partsTree = createPartsTree({
  // Card L3: this viewer's window, document and phone query (its own list, as the freeze's default made it).
  win: window, doc: document, phone: globalThis.matchMedia?.(TREE_PHONE_QUERY),
  host: document.querySelector('#tree-host'),
  onSelect: (id, {toggle}) => selectComponent(id, {toggle}),
  // The eye says what it did, as Tab and Shift+Tab do (card P1, S1 call e).
  onVisibility: (id, visible) => {
    const node = assembly.byId.get(id);
    if (!node) return;
    setPartsVisibility(node.partIds, visible);
    setStatus(visible ? `Shown: ${componentName(id)}.` : `Hidden: ${componentName(id)}. Its eye in the tree shows it again.`);
  },
  onPreview: id => previewFromTree(id),
  // Card L22 (port 2.11; 21.5A): the whole-tree fold is the person's panel state (the lab page: open for every model, as
  // at the freeze); the person's fold or unfold is saved.
  startsOpen: () => settingsService.person().partsTreeOpen, onFold: open => patchPerson({partsTreeOpen: open}),
  // Card K1: a tree row's menu opens on a still release too. macOS sends the row's contextmenu on the press: the menu
  // waits for the release; Windows sends it after a still release: it opens now; the keyboard opens it at once.
  onMenu: (id, place) => {
    const timing = treeMenuTiming({press: rightPress, now: performance.now()});
    if (timing === 'wait') pendingTreeMenu = {id, place};
    else if (timing === 'open') showTreeMenu(id, place);
  },
});
// Comment and lab pins (card F2a): Comment's armed state, the draft, the stand-in list, the overlay that draws pins
// and flying to them live in comment-controller.js. Only one of Measure and Comment is armed.
const comments = createCommentController({
  canCreateIssue: hostCanCreateIssue,
  createDisabledReason: NO_ISSUE_CREATE_RIGHTS,
  viewer, stage, selection,
  // Card L41 review: the host's pin changes refresh the Place Pin filters, as the lab's own do.
  pinsChanged: () => { placePinMenu?.refresh(); renderAnnotationsList(); }, // Card 01a: the Drawings group follows
  // Card L2: this viewer's own lookups.
  doc: document,
  // Card 2.27 (b): the pins stay in browser storage only when they are the lab's own.
  keepPinsInBrowser: keepInBrowser.pins,
  // Card L9, L10 (port 2.8b): the pin form and the discard question are the host's where it says so (the app's).
  ownPinForm: services.options.ownPinForm, ownDiscardQuestion: services.options.ownDiscardQuestion,
  // Card 2.65 (CC175): the word on the host's form's submit button, for the draft's line (the lab page has none: Save).
  pinSubmitWord: services.options.pinSubmitWord,
  askDiscard: kind => services.host.askDiscard(kind),
  // Card 2.48 (call 16): Enter over the viewer with the host's form open runs its optional host.submitDraft() (enter-key.js);
  // a host that left it out gets nothing.
  submitDraft: () => hostSubmitDraft(services.host, error => (globalThis.reportError || console.error)(error)),
  // Card L14 (port 2.8c): the lab's own list's delete, through the pins service.
  requestDelete: id => services.pins.requestDelete(id),
  // Card 2.10b: the Undo step being walked (its saves' cause), dropping it, and recording a host pin's move (CC103).
  undoCause: () => undoCause,
  undoSkipped: cause => undoSkipped(cause),
  // 2.10 fix round: the step's id comes back, so a move the host refuses can take its step away (dropStep).
  recordPinMove: (id, before, after) => {
    const step = recordPinMoveStep(inspection, inspectionSnapshot(), id, before, after);
    syncInspectionUi();
    return step;
  },
  dropStep: id => undoSkipped(id),
  // Card 2.51: a followed pin the host refused leaves the Move anchor step (the callout and the other pins stay in it).
  leavePinStep: (step, id, spot) => { if (leavePinStep(inspection, step, id, spot)) syncInspectionUi(); },
  // 2.10b review fix 3: the host changed a pin (an upsert, or a refused move put back): every Undo state takes it.
  pinRebase: (id, change) => { if (rebasePinHistory(inspection, id, change)) syncInspectionUi(); },
  // Card 2.37: a host pin's head offset saved on the host's side, when it saves heads; an answer after dispose never arrives.
  // Card L16 (2.10a): a host pin's new spot, with its version (the lab page's pins carry none, so nothing is sent).
  // Card L16 (2.10a, R3-11A, M6A): a host pin's drawings stroke by stroke, with its version; the bar's row follows.
  saveDrawingsService: (id, change, version) => lifecycle.guard(Promise.resolve().then(() => services.pins.saveDrawings(id, change, version))),
  drawingSaveChanged: () => annotate?.refreshBar?.(),
  moveService: (id, spot, version) => lifecycle.guard(Promise.resolve().then(() => services.pins.move(id, spot, version))),
  saveHeadService: typeof services.pins.saveHead === 'function'
    ? (id, offset, version) => lifecycle.guard(Promise.resolve().then(() => services.pins.saveHead(id, offset, version))) : null,
  // Card 2.34 (D2 host.user, 31.5B): the host's signed-in person for new pins; none on the lab page (its default is marked).
  hostUser: services.host.user?.labDefault ? null : () => services.host.user(),
  // Card 2.32: menu C's Remove pin, only when the host's pins service offers it; an answer after dispose never arrives.
  removePinService: typeof services.pins.removePin === 'function' ? id => lifecycle.guard(Promise.resolve().then(() => services.pins.removePin(id))) : null,
  get loaded() { return loaded; },
  get payload() { return currentPayload; },
  get assembly() { return assembly; },
  get partById() { return partById; },
  // use-measured-pick-window (design Decision 2): a face's display tolerance and a part's cut-surface tolerance.
  faceToleranceMm: (partId, face) => faceTolerance.faceToleranceMm(partId, face),
  partCapToleranceMm: partId => faceTolerance.partCapToleranceMm(partId),
  get visibility() { return visibility; },
  get preferences() { return preferences; },
  get opacityByPart() { return opacityByPart; },
  get mode() { return mode; },
  get measuring() { return measuring; },
  get modelDiagonal() { return modelDiagonal; },
  get effects() { return effects; },
  get section() { return section; },
  get seeInsideId() { return seeThrough.insidePinId; },
  get seeThroughKey() { return seeThrough.key; },
  snapping: () => snappingActive({enabled: snappingEnabled, altKey: altHeld}),
  // Card UX2: the Snap menu's kinds, which narrow Place Pin's snaps too.
  snapKinds: () => snapKinds,
  partSeeThrough: id => partSeeThrough(id),
  capTester: options => pinCapTester(options),
  cutKeep: () => cutKeep(),
  viewHeld: () => viewDrag.explode || viewDrag.canvas,
  revealForPin: plan => revealForPin(plan),
  setSeeInside: (pinId, partIds) => setSeeInside(pinId, partIds),
  // Heads moved without a render (a drop, a reset, a layout, a fan): tags avoid heads, so place them again (F4 carry-over).
  headsMoved: () => measurement?.updateAnnotation(),
  // Card PN2: the fanned pin bubble registers on K1's close layer.
  get dismiss() { return dismiss; },
  makeProjector: () => makeProjector(),
  partOffset: id => partOffset(id),
  partOpacity: id => partOpacity(id),
  partComponentName: id => partComponentName(id),
  // Card 2.10b: the controller's own coloured lines (M5A's yellow lines) keep their kind.
  setStatus: (message, options) => setStatus(message, options),
  // Card B1: the notice line reads Comment's line, the question and the cut count; the pin menu opens here. Arming
  // Comment ends the current message (correction round).
  syncNotice: () => syncNotice(),
  clearMessage: () => endMessageForTool(),
  showPinMenu: (id, point) => showPinMenu(id, point),
  emit: (name, detail) => emit(name, detail),
  syncInspectionUi: () => syncInspectionUi(),
  syncTreeState: () => syncTreeState(),
  clearComponentHighlight: () => clearComponentHighlight(),
  setInspector: name => setInspector(name),
  // Card U4: Comment's mode ends when Comment disarms (Save, Escape, C, a committed spot move); a placed draft shows the
  // side card when it is folded.
  toolEnded: () => { if (mode === 'comments' && !comments.armed) setInspector(null); },
  showSideCard: () => sideCard.show(),
  scheduleHover: () => scheduleHover(),
  // Card MX2: re-find a cut surface pin after reprocessing (the service, once per pin and model).
  refindCap: pin => capPicks.refind(pin),
  // Card AN1: a turn made for a drawing aims at its plane (10 degrees); a drawing hides and shows with its pin.
  drawingTurn: pin => annotate?.turnRequest(pin) || null,
  // view-cube-axes review fix 6 (C4): the orientation's Up U, turn-to-pin's up when the camera gives none.
  modelUp: () => [...frame.U],
  pinStatesChanged: () => annotate?.syncLayer(),
  // Card 2.46: the opened issue's "Raised from" line names the callout as Raise issue titles it, and lights it; the
  // callouts' issue marks follow the pins.
  calloutName: id => calloutName(id),
  lightCallout: (id, options) => gdt?.light(id, options),
  linksChanged: () => calloutLinksChanged(),
  // Card 2.59 (B9-9, B9-13): a linked pin on its callout's anchor stands behind the callout's mark while the overlay draws
  // the callout (its one answer, `drawn`); the ring lit for it goes when that issue closes (gdt.clearLit, only while it is
  // still that callout's); the hover card from the mark sits at the mark.
  calloutRecord: id => gdt?.itemsView.find(item => item.id === id) || null,
  // Fix round 3: at 760 px and under the mark opens nothing (2.46), so it stands for no pin: the head stays the way in.
  calloutDrawn: id => Boolean(loaded && !PHONE_QUERY?.matches && annotationOverlay?.drawn(id)),
  calloutMarkSpot: id => annotationOverlay?.markSpot(id) || null,
  unlightCallout: id => gdt?.unlight(id),
});
// Pickable cut surfaces (card MX2): section profiles asked for when the cut settles while Measure or Place Pin is armed.
const capPicks = createCapPicking({
  geometryClient,
  loaded: () => loaded,
  payload: () => currentPayload,
  // use-measured-pick-window (design Decision 2): a cut surface click is taken within the part's largest face tolerance.
  capToleranceMm: partId => faceTolerance.partCapToleranceMm(partId),
  sectionState: () => section?.hasCuts ? section.state : null,
  dragging: () => Boolean(section?.dragging),
  parts: () => capParts(),
  exploded: () => effects.explodeAmount > 0,
  wireframe: () => preferences.displayMode === 'wireframe',
  pickContext: () => { const context = toolContext(); return {...context, topology: clickRule(context.tool, currentMode(context), context.forced).topology}; },
  partShown: partId => visibility.get(partId) !== false && !partSeeThrough(partId),
  capabilities: () => capabilitiesLoaded,
  componentName: partId => partComponentName(partId),
  onReady: () => { scheduleHover(); syncCapLook(); },
  onCutChange: () => { measurement.cutChanged(); comments.place(); },
}, {now: () => performance.now(),
  // Card 2.3b: the settle timer on this viewer's clock (lifecycle.js), so dispose() cancels it.
  setTimer: setTimeout, clearTimer: clearTimeout});

// Card PN3: the Place Pin menu, from UX2's chevron beside Place Pin in the pill, on K1's close layer. Its filters and
// Hide all, Show all and Reset all heads run through the comment controller (PN1's visibility model). No Snap row: the
// row's Snap split is snap's one home (card UX2).
placePinMenu = createPlacePinMenu({
  // Card L2: this viewer's own lookups.
  doc: document,
  slot: document.querySelector('#menu-slot'),
  chevron: pill.placeMenuButton,
  anchor: () => pill.placeSplit || pill.placeMenuButton,
  // Above the Measure card when it shows (6A), else above the pill.
  floor: () => Math.min(...bottomChrome().filter(element => element && !element.hidden && element.getClientRects().length).map(element => element.getBoundingClientRect().top)),
  // Card L13 (39 R4A): the menu counts the heads of the host's list as shown (the bucket's), "4 of 4" on Open.
  read: () => ({pins: loaded ? comments.listedPins : [], userHidden: comments.userHiddenIds, exempt: comments.filterExemptIds, fileKey: comments.storage.key || '',
    raiserOf: comments.raiserOf, headAtRest, canMove: id => comments.canMove(id),
    // Card 2.31 (CC67): a host's viewer keeps Raised by and Attached to; Severity and Kind are the app's Filter.
    groupKeys: services.options.labChrome === false ? HOST_FILTER_KEYS : FILTER_KEYS}),
  on: {
    setFilteredOut: (ids, options) => comments.setFilteredOut(ids, options),
    hideAll: () => comments.hideAll(),
    showAll: () => comments.showAllPins(),
    resetAllHeads: () => comments.resetAllHeads(),
  },
  phone: () => Boolean(PHONE_QUERY?.matches),
  layer: dismiss,
});
// Card AN1: Annotate. The controller owns the session, the pick toast's state, the drawing bar and the drawings in the
// scene; main.js gates AS1's click and hover path while it is armed, hands it the wheel, explode and Escape, and keeps
// the lab's one Undo step per session (inspectionSnapshot's `drawings` map, restoreInspection writes it back).
annotate = createAnnotateController({
  viewer, stage, doc: document, isMac,
  canEdit: () => hostCanEdit(), // Card 01a (KYU-275): the bin after Cancel
  // Card L3: this viewer's window and frames, so the drawing's window listeners go with the viewer.
  win: window, frame: requestAnimationFrame,
  loaded: () => loaded,
  phone: () => Boolean(PHONE_QUERY?.matches),
  openPinId: () => selection.openPinId,
  pins: () => comments.pinsView,
  flying: () => comments.flying,
  // Review M5: Measure or Place Pin armed by any path (the context menu, the Measure card's chips, Move spot); main.js sweep
  // Minor 12: a Section face pick too.
  otherToolArmed: () => otherToolFor(armedTools()),
  draftOpen: () => comments.hasDraft || Boolean(comments.moving),
  guardDraftLoss: run => comments.guardDraftLoss(run),
  updateDrawings: (pinId, drawings) => comments.updateDrawings(pinId, drawings),
  drawingSave: () => comments.drawingSave, // Card L16 (2.10a, M6A)
  // AN1 review2 Minor 3: the pins' store kept a write in memory only; Done and Cancel add the storage line.
  storageDegraded: () => Boolean(comments.storage.degraded),
  markers: () => comments.overlayState.markers,
  drawingsShown: () => preferences.drawingsShown,
  partOffset: id => partOffset(id),
  raiser: () => comments.raiser.person || null,
  // Arming Annotate ends a Measure or Place Pin arm and a Section face pick, as another tool does (the draft asked first).
  endOtherTools: () => endArmedTools({draft: false}),
  dismiss,
  closeAnnotateDropdown: () => { if (toolRow?.openKey === 'annotate') dismiss.close('program'); },
  drawingsMap: () => inspection.value.drawings || {},
  joinDrawings: map => { inspection.replace({...inspection.value, drawings: map}); },
  recordDrawings: map => { inspection.change({...inspectionSnapshot(), drawings: map}, 'drawing'); syncInspectionUi(); },
  turn: (point, direction, limitDeg, onDone) => comments.turnForDrawing({point, direction, limitDeg, onDone}),
  towardViewer: point => {
    const camera = viewer.camera.getCamera();
    if (camera.isOrthographicCamera) return camera.getWorldDirection(new window.THREE.Vector3()).toArray().map(value => -value);
    return camera.position.toArray().map((value, index) => value - point[index]);
  },
  ray: (clientX, clientY) => viewportRay({viewer, clientX, clientY}),
  toScreen: point => {
    const camera = viewer.camera.getCamera();
    const rect = viewer.getCanvas().getBoundingClientRect();
    const vector = new window.THREE.Vector3(point[0], point[1], point[2]).project(camera);
    if (!Number.isFinite(vector.x) || vector.z < -1 || vector.z > 1) return null;
    return [rect.left + (vector.x + 1) * rect.width / 2, rect.top + (1 - vector.y) * rect.height / 2];
  },
  render: () => viewer.update(true, false),
  sync: () => syncInspectionUi(),
  setStatus: message => setStatus(message),
  emit: (name, detail) => emit(name, detail),
  accent: () => token('--accent'),
});
// W7FIX3 regression fix: the two bars, for syncBarsSlot's fold before the lift.
const barViews = {};
annotate.attachBar(barViews.annotate = createAnnotateBar({doc: document, slot: document.querySelector('#bars-slot'), notice: document.querySelector('#bars-notice'),
  bar: document.querySelector('#annotate-bar'), dropdownBody: document.querySelector('#annotate-settings-body'), stage, isMac: macKeys, on: {
    change: next => annotate.change(next),
    menu: key => annotate.setMenu(key),
    closeMenu: () => annotate.closeMenu(),
    widthField: text => annotate.setWidthField(text),
    ddCustom: () => annotate.toggleDdCustom(),
    // AN1 review2 Major 1: a field left with a previewed value (its change event may never come) commits it.
    commit: () => annotate.flushPreview(),
    syncSlot: () => syncBarsSlot(),
    undo: () => annotate.undo(),
    redo: () => annotate.redo(),
    discard: () => annotate.discard(),
    clear: () => annotate.clearAll(),
    done: () => annotate.leave('done'),
    cancel: () => annotate.leave('cancel'),
    turn: () => annotate.turnToSession(),
    retrySave: () => comments.retryDrawings(), // Card L16 (M6A)
  }}));
// Card 2.54: #tool-annotate runs 'annotate' through ACTION_BUTTONS (lab-keymap.js), the one click path, as A does.
// A pin opened while Annotate is armed (a head, a tile, ] and [, the pick toast): the session moves to it once its turn
// lands; the pin being gone or closed ends the session (annotate.sync).
host.addEventListener('lab:pinopen', event => annotate.pinOpened({id: event.detail.id, flying: comments.flying}));
host.addEventListener('lab:pinflown', event => { if (event.detail.moved) annotate.flightLanded({id: event.detail.id}); });
host.addEventListener('lab:pindeleted', () => annotate.sync());
PHONE_QUERY?.addEventListener?.('change', () => annotate.sync());
// Display's Drawings row (With pin | All | None): a stored Display choice, not a Settings row.
function syncDrawingsChoice() {
  for (const button of document.querySelectorAll('[data-drawings-choice]')) {
    const on = button.dataset.drawingsChoice === preferences.drawingsShown;
    button.classList.toggle('s-active', on);
    button.setAttribute('aria-pressed', String(on));
  }
}
document.querySelectorAll('[data-drawings-choice]').forEach(button => button.addEventListener('click', () => {
  const choice = button.dataset.drawingsChoice;
  if (!DRAWINGS_CHOICES.includes(choice) || choice === preferences.drawingsShown) return;
  preferences = savePreferences(preferenceStorage, {...preferences, drawingsShown: choice});
  syncDrawingsChoice();
  annotate.syncLayer();
  emit('drawingsshown', {choice});
}));
syncDrawingsChoice();
// Card TR1: Display's Tree row (Transparent | Background), a stored Display choice; it lands as body[data-tree-ground],
// read by tree.css. Transparent by default; Reset to defaults puts it back (resetSettings).
function setTreeGround(value) {
  const ground = treeGroundOf(value);
  if (ground !== preferences.treeGround) preferences = savePreferences(preferenceStorage, {...preferences, treeGround: ground});
  applyTreeGround(document, preferences.treeGround);
  emit('treeground', {ground: preferences.treeGround});
  return preferences.treeGround;
}
wireTreeGround(document, {current: () => preferences.treeGround, choose: setTreeGround});
applyTreeGround(document, preferences.treeGround);

// ---------------------------------------------------------------------------------------------------------------
// GT1a: GD&T frames, datums and text callouts. The controller owns the type, placing, the draft and its bars, the item
// actions and the store; main.js gates the click and hover path while it places (one toast; Auto's kinds with snapping on,
// narrowed by the chosen kinds only while Snap is on, whatever Selection Mode says; no cut hover), draws the overlay,
// records one lab Undo step per committed change (the snapshot's `annotations`), and hands it Escape, Delete and the menus.
// ---------------------------------------------------------------------------------------------------------------
// The context GT1's placing hover and click are computed in (Place Pin's targeting in Auto, never Selection Mode's).
// GT1b review Minor 9: the chrome a GT1 box's home spot keeps clear of (HOME_WALLS), read once and kept until it may have
// moved (annotation-view.js createHomeWalls; AN1-GT1 review2, Minor 9: the stage's size and its transitions too).
// Wave 6 visual check, Major 2 (and Minor 3): a wall moving (the view pill opening, the side card sliding) lays the
// undragged boxes out again at once, not at the next view change.
// Card 2.3b: its observers and frame are this viewer's (lifecycle.js), disconnected and cancelled at dispose.
const homeWalls = createHomeWalls({doc: document, stage, win: window, Resize: ResizeObserver, Mutation: MutationObserver,
  onChange: () => { if (loaded) annotationOverlay?.render(); }});
const homeWallRects = () => homeWalls.rects();
const GDT_CONTEXT = Object.freeze({tool: 'comment', forced: null, gdt: true});
const gdtViewDirection = () => { const camera = viewer.camera.getCamera(); const d = camera.getWorldDirection(new window.THREE.Vector3()); return [d.x, d.y, d.z]; };
function gdtTowardsCamera(point) {
  const camera = viewer.camera.getCamera();
  if (camera.isOrthographicCamera) return gdtViewDirection().map(value => -value);
  const offset = [camera.position.x - point[0], camera.position.y - point[1], camera.position.z - point[2]];
  const length = Math.hypot(...offset) || 1;
  return offset.map(value => value / length);
}
function gdtDepthOf(point) {
  const camera = viewer.camera.getCamera();
  const d = gdtViewDirection();
  return (point[0] - camera.position.x) * d[0] + (point[1] - camera.position.y) * d[1] + (point[2] - camera.position.z) * d[2];
}
// One GPU pick texel in mm at a point (the pin overlay's rule).
// Card 2.52 fix round (review fix 1): the edge's direction at a callout's anchor, in the part's source frame, from the edge's
// display polyline (edgeTangentAt, as the pin's edge foot lies along the edge), cached per item and spot; null off an edge.
const gdtEdgeTangents = new Map();
function gdtEdgeTangent(record) {
  if (record?.anchor?.target !== 'edge' || record.anchor.entity?.kind !== 'edge') return null;
  const {x, y, z} = record.position;
  const key = `${currentPayload?.generation}|${record.anchor.partId}|${record.anchor.entity.index}|${x},${y},${z}`;
  const cached = gdtEdgeTangents.get(record.id);
  if (cached?.key === key) return cached.tangent;
  let tangent = null;
  try { tangent = edgeTangentAt(partById.get(record.anchor.partId)?.shape, record.anchor.entity.index, [x, y, z]); } catch { tangent = null; }
  if (gdtEdgeTangents.size > 256) gdtEdgeTangents.clear();
  gdtEdgeTangents.set(record.id, {key, tangent});
  return tangent;
}
function gdtTexelWorld(point) {
  const camera = viewer.camera.getCamera();
  const height = viewer.getCanvas().getBoundingClientRect().height || 1;
  const perCss = camera.isOrthographicCamera ? (camera.top - camera.bottom) / (camera.zoom || 1) / height
    : 2 * Math.tan(camera.fov * Math.PI / 360) * Math.max(gdtDepthOf(point) || 0, 1e-6) / height;
  return perCss * 2 / Math.max(0.5, window.devicePixelRatio || 1);
}
function gdtPickAt(x, y) {
  if (!loaded || !viewer.idPicker) return null;
  const hit = createIdPick(viewer, {generation: currentPayload.generation, x, y}).pick({topoFilter: ['face'], windowSize: 1});
  if (!hit || visibility.get(hit.entity.partId) === false) return null;
  return {partId: hit.entity.partId, seeThrough: partOpacity(hit.entity.partId) < 1 || partSeeThrough(hit.entity.partId), depth: hit.point ? gdtDepthOf(hit.point) : null};
}
// The spot under a client point with GT1's placing rule (the anchor handle's drag), or null over nothing.
function gdtSpotAt(clientX, clientY) {
  const result = readAtPoint(pointer, {x: clientX, y: clientY}, () => computeHover({context: GDT_CONTEXT, mode: 'auto', ignoreMenu: true, query: true}));
  const pick = pickFromHover(result?.target);
  return pick ? comments.spotFor(pick) : null;
}
// Card 2.51 (G8 B; call 21): Move anchor's ghost end at the spot the hover shows, a dot over a face and the arrow over an
// edge, a vertex or a centre; none over a whole part or nothing (and none on touch, which has no hover).
function anchorGhostSpot() {
  const ghost = anchorGhostFor(hoverTarget);
  return ghost && gdt?.anchorMove ? {id: gdt.anchorMove, ...ghost} : null;
}
// One selected face, edge, vertex or centre (an entity, not a whole part) seeds the anchor (select first, as AS1 does).
function gdtSeedPick() {
  const request = selectFirstRequest({resting: selection.resting, entityAnchor: entity => selection.entityAnchor(entity),
    shapeOf: id => partById.get(id)?.shape, snapOf: id => currentPayload?.snapGeometry?.[id] || null});
  return request.kind === 'draft' && request.target !== 'part' ? request : null;
}
const gdtShown = record => (record.type === 'gdt' || record.type === 'datum') ? preferences.gdtShown !== false : preferences.calloutsShown !== false;
// Wave 7 visual check, Minor 8: an item whose anchor part is hidden hides with it, leader included, as pins do (their
// partShown); the Annotations list marks it. Undo and showing the part bring it back (the overlay draws every frame).
const gdtPartShown = record => anchorPartShown(record, visibility);
// The bars slot shows while AN1's bar (or its notice row) or a GT1 bar shows. Main.js sweep, Minor 18: this is its one
// owner; AN1's bar and GT1's render both call it (the elements are looked up here, as AN1's bar renders before this line).
const barsSlot = document.querySelector('#bars-slot');
const gdtBarsHost = document.querySelector('#gdt-bars');
function syncBarsSlot() {
  const slot = document.querySelector('#bars-slot');
  const gdtShownNow = !document.querySelector('#gdt-bars').hidden;
  const anShown = !document.querySelector('#annotate-bar').hidden || !document.querySelector('#bars-notice').hidden;
  const hidden = !gdtShownNow && !anShown;
  if (slot.hidden !== hidden) slot.hidden = hidden;
  // W7FIX3 regression fix (an1-b "16 bars · 761"): the bars fold first, against the slot unlifted (the draw may have
  // measured them inside the hidden slot), then the lift: the slot lifts only when even a folded bar does not fit.
  if (!hidden) {
    stage.classList.remove('x-lift');
    barViews.annotate?.fit?.();
    barViews.gdt?.fit?.();
  }
  // W7FIX3 review m1: a bar shown, hidden or drawn again lifts (or drops) the bottom slot at once, in the same frame, so
  // a bar wider than the slot never paints a frame unlifted over the cube's row. This runs after the bars draw, never
  // inside a ResizeObserver callback; resizes still reach fitPill through the lift observer's next frame.
  fitPill();
}
// Review Minor 7: true once the clipboard took the text, false when the browser refused it.
function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(() => true, () => false);
  const area = document.createElement('textarea');
  area.value = text;
  area.style.cssText = 'position:fixed;left:-9999px;top:0';
  root.append(area); // Card L5: inside the viewer's box, not the page's body
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return Promise.resolve(ok);
}
// Card 01a (KYU-275, 6A): the Drawings group, one tile per pin with drawings (its title, count and raiser), in pin order;
// the tiles' Edit and Delete follow the file's edit right.
function renderAnnotationsList() {
  if (!annotationsList) return; // made after the comment controller, so `comments` is there from then on
  const drawings = loaded ? comments.pinsView.filter(pin => pinStrokes(pin).length > 0)
    .map(pin => ({id: pin.id, title: pin.title, count: pinStrokes(pin).length, raiser: comments.raiserOf(pin)?.name || ''})) : [];
  annotationsList.render(gdt?.itemsView || [], {units: preferences.units, litId: gdt?.litId || null, partHidden: record => !gdtPartShown(record), drawings, canEdit: hostCanEdit()});
}
// Card L16 (2.10a): a host that owns the GD&T items gets each committed change through its annotations service; the lab
// page keeps them in its own store only.
const annotationSync = keepInBrowser.annotations ? null : createAnnotationSync({
  // attach-cad-index-after-view (design Decision 2): closed while a view is on screen (the callouts' store keeps nothing
  // then, so nothing pushed is recorded as the host's and no Undo asks the host to remove it).
  closed: () => indexing !== null,
  items: () => gdt?.inspectionItems() || [],
  save: (item, version) => lifecycle.guard(Promise.resolve().then(() => services.annotations.save(item, version))),
  remove: (id, version) => lifecycle.guard(Promise.resolve().then(() => services.annotations.remove(id, version))),
  // Card 2.42 (59.7 A): red, the failure kind.
  // Card 01a (KYU-275, Q10A): a refused removal says delete, not save.
  report: (error, entry) => { console.error(error); setStatus(entry?.remove ? annotationDeleteFailedLine(error) : annotationSaveFailedLine(error), ANNOTATION_SAVE_FAILED_KIND); },
  // Card 2.10b: a Stale on an undo's save drops that step; the line (warning) names them.
  undoSkipped: cause => undoSkipped(cause),
  say: (text, options) => setStatus(text, options),
  // Card 2.66 (CC185, S21): a refused save puts the host's copy back (a refused new item goes), taken as the host's change
  // (every Undo state gets it, gdt storeChanged), before the red line.
  revert: (id, item) => { if (item) gdt.store.update(item); else gdt.store.remove(id); gdt.storeChanged(); },
});
gdt = createGdtController({
  doc: document, stage,
  canEdit: () => hostCanEdit(), // Card 01a (KYU-275)
  // Card L3: the store hears other tabs through this viewer's window, so its listener goes with the viewer.
  storeOptions: {events: window, persist: keepInBrowser.annotations},
  loaded: () => loaded,
  phone: () => Boolean(PHONE_QUERY?.matches),
  units: () => preferences.units,
  standard: () => preferences.gdtStandard || 'asme',
  raiser: () => comments.raiser.person || null,
  // Card 2.53: a line's kind goes with it (the paste refusal is yellow, 39 M3B).
  setStatus: (message, options) => setStatus(message, options),
  // Wave 7 fix review m3: Done on an item whose anchor part is hidden says so.
  partShown: record => gdtPartShown(record),
  // Review m4: the list shows a hidden item's part again through the pins' reveal (one Undo step).
  showPart: record => revealForPin({showPartIds: [record.anchor.partId]}),
  clearMessage: () => endMessageForTool(),
  // Review Minor 5: a Section face pick too. Card 2.51: Move anchor's own `move` is GD&T's, not another tool.
  otherToolArmed: () => anyArmed({...armedTools(), move: Boolean(comments.moving)}, {except: ['gdt']}),
  emit: (name, detail) => emit(name, detail),
  sync: () => syncInspectionUi(),
  // Card 2.59: a callout drawn or not (Display's rows, a delete, an Undo) redraws the pins that stand behind its mark.
  render: () => { syncBarsSlot(); if (loaded) { comments.place(); annotationOverlay?.render(); } },
  dismiss,
  endOtherTools: () => endArmedTools({draft: false}),
  draftOpen: () => comments.hasDraft || Boolean(comments.moving),
  guardDraftLoss: run => comments.guardDraftLoss(run),
  leaveAnnotate: () => { if (annotate?.armed) annotate.leave('gdt'); },
  closeDropdown: () => { if (toolRow?.openKey === 'gdt') dismiss.close('program'); },
  seedPick: () => gdtSeedPick(),
  spotFor: pick => comments.spotFor(pick),
  featureOfSize: record => record?.anchor?.target === 'centre'
    || (record?.anchor?.target === 'face' && faceCurved(partById.get(record.anchor.partId)?.shape, record.anchor.entity?.index)),
  // Review M5: an open transaction another control left (a slider pressed without a move) closes first.
  // Card 2.51 (R3 7A, call 20): a Move anchor's followed pins are folded into its step (recorded after both writes); then the
  // callout goes to the host (annotations.save) and each host pin through pins.move with its version.
  recordStep: ({pins = []} = {}) => {
    const step = recordAnchorMoveStep(inspection, inspectionSnapshot(), pins);
    syncInspectionUi();
    annotationSync?.changed();
    if (pins.length) comments.sendFollowers(pins, step);
  },
  // Card 2.51 (R4 9B): the callout's linked pins that sit on its old anchor follow it.
  followAnchor: (record, spot) => comments.followAnchor(record, spot),
  // The list turns the model to the item as a pin turns (planTurnToPin with the anchor's point and normal, PN1's glide).
  turnTo: record => {
    const offset = partOffset(record.anchor.partId) || [0, 0, 0];
    const point = [record.position.x + offset[0], record.position.y + offset[1], record.position.z + offset[2]];
    const direction = record.normal ? [record.normal.x, record.normal.y, record.normal.z] : null;
    comments.turnForDrawing({point, direction: record.anchor.target === 'face' ? direction : null});
  },
  raiseIssue: (pick, title, calloutId) => comments.raiseIssue(pick, title, calloutId),
  copy: text => copyToClipboard(text),
  // Card 2.47: Delete on a callout with open issues raised from it asks first (the module's confirm).
  askDelete: item => askCalloutDelete(item),
  // Card 2.53 (R4 18A, R6 12A; call 28): Done on a saved text emptied of its words asks through the same confirm, always
  // ("Delete {name}?", with 2.47's line when it has open issues).
  askEmptied: item => askCalloutDelete(item, {always: true}),
  // Card 2.53 review fix 3: the empty-text question closes quietly when the edit it asks about ends another way.
  questionGone: () => { if (confirmFor?.empty && confirmBox.open) { confirmFor = null; confirmBox.cancel({focus: false}); } },
  // Card 2.46: an edited callout renames the opened issue's "Raised from" line; a deleted one takes it away.
  // Card 2.47: the open delete question and the mark's list follow too (a rename, a host's removal).
  listChanged: () => { renderAnnotationsList(); comments.calloutsChanged(); calloutQuestionsFollow(); annotationMenuFollows(); },
  // GT1b review Minor 3: another tab's change becomes the current state's list (not a step of this tab), so this tab's
  // next Undo takes back only its own change and never the other tab's.
  // Another tab's GT1 change becomes part of every state in this tab's history (AN1-GT1 review2, Minor 6), so this tab's
  // Undo and Redo take back only its own steps.
  external: () => { if (loaded) takeExternalAnnotations(inspection, gdt.inspectionItems()); syncInspectionUi(); },
});
gdt.attachBars(barViews.gdt = createGdtBars({doc: document, slot: barsSlot, host: gdtBarsHost, stage, on: {
  menu: key => gdt.setMenu(key),
  closeMenu: () => gdt.closeMenu(),
  change: edit => gdt.change(edit),
  newDatum: (row, cell) => gdt.newDatum(row, cell),
  done: () => gdt.done(),
  cancel: () => gdt.cancel(),
  focusRow: row => gdt.focusRow(row),
  // Card 2.53: the text field takes the caret; a paste there meets the shared 300 limit.
  textFocus: () => gdt.caretTo('bar'),
  // Card 2.53 review fix 1: a pointer press on a bar control gives the caret back to its field.
  refocusText: () => gdt.refocus(),
  textPaste: event => gdt.guardTextPaste(event),
  // GT1b: the weld side being edited (the other fades).
  focusSide: side => gdt.focusSide(side),
  // Card 01a (KYU-275, 2C): the saved callout's bin, as the menu's Delete (the open-issues question, Undo).
  remove: () => { const id = gdt.editingId; if (id && hostCanEdit()) gdt.remove(id); },
}}));
annotationOverlay = createAnnotationOverlay({win: window, host: document.querySelector('#annotation-overlay'), context: {
  items: () => gdt.overlayItems(),
  projector: () => makeProjector(),
  partOffset: id => partOffset(id),
  units: () => preferences.units,
  shown: record => gdtShown(record) && gdtPartShown(record),
  selectedId: () => gdt.selectedId,
  litId: () => gdt.litId,
  // The home spot keeps clear of the pin heads and the Measure tags.
  // GT1b: and the chrome walls (the view pill, the pill, the cube, the Measure card, the tree, the bars slot...).
  // GT1b review Minor 9: the chrome walls' rects are cached until the window resizes, a wall resizes, or a wall shows or
  // hides (hidden, class, the side card's mode, the dock filling); the pin heads and tags move with the view, read each time.
  // Wave 6 visual check, Minor 3: a pin bubble counts as a head.
  blocked: () => [...document.querySelectorAll('#pin-overlay .pin-marker, #pin-overlay .pin-bubble, #dimension-overlay:not([hidden]) .measure-tag:not([hidden])')]
    .map(element => element.getBoundingClientRect()).filter(rect => rect.width && rect.height),
  // Wave 6 visual check, Major 2: the chrome is a wall of its own (never under it while a clear spot exists), and the home
  // spot stays in the stage the side card overlay or rail leaves.
  walls: () => homeWallRects(),
  uncoveredWidth: () => stage.getBoundingClientRect().width - sideInset(stage),
  towardsCamera: point => gdtTowardsCamera(point),
  viewDirection: () => gdtViewDirection(),
  edgeTangent: record => gdtEdgeTangent(record), // Card 2.52 fix round (review fix 1)
  rayAt: (clientX, clientY) => viewer.ready ? viewportRay({viewer, clientX, clientY}) : null,
  pickAt: (x, y) => gdtPickAt(x, y),
  depthOf: point => gdtDepthOf(point),
  texelWorld: point => gdtTexelWorld(point),
  wireframe: () => preferences.displayMode === 'wireframe',
  viewHeld: () => viewDrag.explode || viewDrag.canvas,
  viewSignature: () => JSON.stringify([cameraSnapshot(), effects.explodeAmount, preferences.displayMode, [...visibility.values()].map(Number).join(''), gdt.itemsView.length]),
  canvas: () => viewer.ready ? viewer.getCanvas() : null,
  phone: () => Boolean(PHONE_QUERY?.matches),
  gated: () => Boolean(gdt.placing || gdt.anchorMove || annotate?.armed),
  onClick: id => gdt.click(id),
  // Card 2.53 (call 23): a double click on a box resets it; the text typed on its box writes the one text (R2 12).
  onResetPosition: id => gdt.resetPosition(id),
  onTextInput: value => gdt.change({kind: 'text', value}),
  onTextFocus: () => gdt.caretTo('box'),
  onTextDone: () => gdt.done(),
  onTextPaste: event => gdt.guardTextPaste(event),
  onBoxDrop: (id, offset) => gdt.onBoxDrop(id, offset),
  onDrag: (id, phase) => gdt.onDrag(id, phase),
  // Card 2.51 (G8 B; calls 21, 33): Move anchor's ghost end at the spot the hover shows (the handle's pickSpot went).
  ghost: () => (gdt.anchorMove ? anchorGhostSpot() : null),
  // Card 2.46: the callout's issue mark and its click.
  issueMark: record => comments.calloutMark(record.id),
  onMark: id => openCalloutIssues(id),
  // Card 2.59 (batch-2 R1 3A; B9-7, B9-10): the mark's hover shows its pin's hover card at the mark.
  onMarkHover: (id, options) => comments.markHover(id, options),
  onMarkLeave: () => comments.markLeave(),
}});
// Card 01a (KYU-275, 1A, 6A): a tile's Edit and Delete. A callout's Edit opens its bar and turns to it (Q9B); its Delete is
// the menu's (the open-issues question, Undo). A pin's Drawings tile ("pin:<id>") opens the pin; Edit arms Annotate first
// so the session starts as the pin lands; Delete clears its drawings (one Undo step).
const pinRowId = id => (String(id).startsWith(PIN_ROW_PREFIX) ? String(id).slice(PIN_ROW_PREFIX.length) : null);
function editDrawings(pinId) {
  if (!hostCanEdit() || !comments.pinsView.some(pin => pin.id === pinId)) return;
  if (annotate.sessionPinId === pinId) return;
  if (comments.hasDraft && comments.guardDraftLoss(() => editDrawings(pinId))) return;
  if (!annotate.armed && !annotate.arm()) return;
  comments.openPin(pinId, {turn: true});
}
annotationsList = createAnnotationsList({body: document.querySelector('#annotations-list'), glyph: (name, size) => gdtGlyph(name, size),
  onRow: id => { const pinId = pinRowId(id); if (pinId) comments.openPin(pinId, {turn: true}); else gdt.light(id); },
  onEdit: id => { if (!hostCanEdit()) return; const pinId = pinRowId(id); if (pinId) editDrawings(pinId); else gdt.editFromList(id); },
  onDelete: id => { if (!hostCanEdit()) return; const pinId = pinRowId(id); if (pinId) annotate.clearPin(pinId); else gdt.remove(id); }});
for (const name of ['pindrawings', 'pindeleted', 'pinsaved']) host.addEventListener(`lab:${name}`, () => renderAnnotationsList());
// Card 2.54: #tool-gdt runs 'gdt' through ACTION_BUTTONS (lab-keymap.js), the one click path, as G does.
// Card 2.59 fix round 3: crossing 760 px changes which pins stand behind their marks.
PHONE_QUERY?.addEventListener?.('change', () => { gdt.sync(); if (loaded) comments.place(); });
// The GD&T dropdown (G1): the head, Type (five rows, a check on the current one; choosing swaps the split's main action
// without arming), Standard (ASME Y14.5 | ISO 1101, hidden while Weld is chosen; remembered as gdtStandard), a hairline,
// then Show list with its key.
const GDT_DD_TYPES = Object.freeze(['gdt', 'datum', 'text', 'finish', 'weld']);
function renderGdtDropdown() {
  const current = gdt.type;
  const head = document.querySelector('#gdt-settings-glyph');
  if (head.dataset.glyph !== TYPE_GLYPHS[current]) { head.dataset.glyph = TYPE_GLYPHS[current]; head.innerHTML = gdtGlyph(TYPE_GLYPHS[current], 16); }
  const name = document.querySelector('#gdt-settings-name');
  if (name.textContent !== TYPE_LABELS[current]) name.textContent = TYPE_LABELS[current];
  const standard = preferences.gdtStandard === 'iso' ? 'iso' : 'asme';
  const html = `<span class="dd-label">Type</span><div class="gt-types" role="group" aria-label="Type">${GDT_DD_TYPES.map(key => `<button class="gt-typerow${key === current ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${key === current}" data-gdt-type="${key}">${gdtGlyph(TYPE_GLYPHS[key], 16)}<span>${TYPE_LABELS[key]}</span>${key === current ? `<span class="k">${rowGlyph('check', 14)}</span>` : ''}</button>`).join('')}</div>`
    + (current === 'weld' ? '' : `<span class="dd-label">Standard</span><div class="segmented dd-seg" role="group" aria-label="Standard"><button class="tab is-sm${standard === 'asme' ? ' s-active' : ''}" type="button" data-gdt-standard="asme" aria-pressed="${standard === 'asme'}">ASME Y14.5</button><button class="tab is-sm${standard === 'iso' ? ' s-active' : ''}" type="button" data-gdt-standard="iso" aria-pressed="${standard === 'iso'}">ISO 1101</button></div>`)
    + `<div class="gt-ddfoot"><button class="gt-typerow" type="button" data-gdt-showlist>${gdtGlyph('list', 16)}<span>Show list</span><span class="k"><span class="kbd">${macKeys() ? '⇧' : 'Shift'}</span><span class="kbd">G</span></span></button></div>`;
  const body = document.querySelector('#gdt-settings-body');
  if (body.dataset.html !== html) { body.dataset.html = html; body.innerHTML = html; }
}
// Fix-round review, Minor 3: the type rows (menuitemradio) walk with Up, Down, Home and End, as the row's other menus do.
bindMenuKeys(document.querySelector('#gdt-settings-body'), {doc: document});
document.querySelector('#gdt-settings-body').addEventListener('click', event => {
  const typeRow = event.target.closest('[data-gdt-type]');
  const standard = event.target.closest('[data-gdt-standard]');
  if (typeRow) { gdt.chooseType(typeRow.dataset.gdtType); renderGdtDropdown(); toolRow?.render(); return; }
  if (standard) {
    const value = standard.dataset.gdtStandard;
    if (value !== preferences.gdtStandard) { preferences = savePreferences(preferenceStorage, {...preferences, gdtStandard: value}); emit('gdtstandard', {standard: value}); }
    renderGdtDropdown();
    return;
  }
  if (event.target.closest('[data-gdt-showlist]')) { dismiss.close('program'); toolRow?.open('annots'); }
});
renderGdtDropdown();
// Display's GD&T and Callouts rows (Show | Hide): stored Display choices, not Settings rows.
function syncGdtChoices() {
  for (const [attribute, key] of [['gdtChoice', 'gdtShown'], ['calloutsChoice', 'calloutsShown']]) {
    for (const button of document.querySelectorAll(`[data-${attribute === 'gdtChoice' ? 'gdt' : 'callouts'}-choice]`)) {
      const on = (button.dataset[attribute] === 'show') === (preferences[key] !== false);
      button.classList.toggle('s-active', on);
      button.setAttribute('aria-pressed', String(on));
    }
  }
}
for (const [selector, attribute, key] of [['[data-gdt-choice]', 'gdtChoice', 'gdtShown'], ['[data-callouts-choice]', 'calloutsChoice', 'calloutsShown']]) {
  document.querySelectorAll(selector).forEach(button => button.addEventListener('click', () => {
    const shown = button.dataset[attribute] === 'show';
    if (shown === (preferences[key] !== false)) return;
    preferences = savePreferences(preferenceStorage, {...preferences, [key]: shown});
    syncGdtChoices();
    gdt.render();
    emit('gdtshown', {[key]: shown});
  }));
}
syncGdtChoices();
// The item menu (GT1 right-click menu): on a still right-click on a box, never on a phone.
// Card 2.46: with open issues raised from the callout, "Open issues (N)" after Raise issue.
function showAnnotationMenu(id, point) {
  const record = gdt.itemsView.find(item => item.id === id);
  if (!record || PHONE_QUERY?.matches || !loaded) return;
  const openIssues = comments.calloutMark(id)?.count ?? 0;
  // Card 2.52 (call 32): a datum's menu carries the Leader end group, its choice checked.
  const leaderEnd = record.type === 'datum' ? datumEndOf(record) : null;
  const items = annotationMenuItems({title: itemName(record), atHome: !record.boxOffset3d, isMac: macKeys(), openIssues, moveAnchor: true, leaderEnd, canDelete: hostCanEdit()});
  menuTarget = null;
  applyHover(null);
  showMenu(items.map(action => ({...action, annotationId: id, clientX: point.x, clientY: point.y, focusTarget: stage})), {x: point.x, y: point.y, focusTarget: stage});
  annotationMenuFor = {id, openIssues, leaderEnd, label: items[0].label};
  emit('gdtmenu', {id});
}

// Card 2.46 (batch-1 R4 10A, call 10): a callout's name as Raise issue titles it, or null once it is gone from this file.
// Card 2.47 (CC140): through annotation-model.js calloutName, the one the package exports and annotations.nameOf reads.
// Card 2.53 review fix 5 (call 15): `short` names a long text by its first 60 characters and "…" (the delete questions).
function calloutName(id, {short = false} = {}) {
  const record = gdt?.itemsView.find(item => item.id === id);
  if (!record) return null;
  return short ? questionName(record, {units: preferences.units}) : nameOfCallout(record, {units: preferences.units});
}
// Card 2.46 (call 11): the mark's click and "Open issues (N)": one open issue opens it as a tile does (openPin, pinopen); two
// or more open the mark's list (card 2.47, G10 A). At 760 px and under nothing opens. `point` is where the callout menu
// opened ("Open issues (N)"), for a list whose mark is not drawn.
function openCalloutIssues(id, {point = null} = {}) {
  if (!loaded || PHONE_QUERY?.matches) return false;
  const linked = comments.linkedIssues(id);
  if (linked.length > 1) return showCalloutIssues(id, linked, point);
  if (linked.length !== 1) return false;
  comments.openPin(linked[0].id, {turn: true});
  emit('gdtissuesopen', {id, count: 1, issueId: linked[0].id});
  return true;
}
// Card 2.47 (batch-1 G10 A, R1 4A; call 11): the mark's list, a menu drawn by the context menu (context-menus.js
// calloutIssuesItems): on K1's close layer as every right-click menu is, so an outside press closes it and Escape's menu
// rung closes it; its rows walk with the arrows, Enter or a click opens one as a tile does, and focus returns to where it
// was. It opens beside the mark, as the pin menu sits beside its head (pinMenuPlacement), else at the menu's point.
let issueListFor = null;
const linkedKey = linked => JSON.stringify(linked.map(issue => [issue.id, issue.title, issue.kind, issue.severity, issue.raiser?.name ?? null]));
function showCalloutIssues(id, linked, point = null) {
  const name = calloutName(id);
  if (name === null) return false;
  const items = calloutIssuesItems({name, issues: linked});
  const box = annotationOverlay?.rectOf(id);
  const at = point || (box ? {x: box.right, y: box.bottom} : {x: 8, y: 8});
  const was = document.activeElement;
  const focusTarget = was && was !== document.body && was.isConnected && !was.closest?.('#annotation-overlay') ? was : stage;
  menuTarget = null;
  applyHover(null);
  showMenu(items.map(item => ({...item, annotationId: id})), {x: at.x, y: at.y, focusTarget, place: calloutListPlace(id, at)});
  issueListFor = {id, name, label: items[0].label, key: linkedKey(linked)};
  emit('gdtissueslist', {id, count: linked.length, issueIds: items.filter(item => item.pinId).map(item => item.pinId)});
  return true;
}
function calloutListPlace(id, point) {
  return size => {
    const rect = annotationOverlay?.markRect(id);
    const viewport = {width: innerWidth, height: innerHeight};
    const pill = document.querySelector('#pill');
    const avoid = pill && pill.offsetParent ? [pill.getBoundingClientRect()] : [];
    if (!rect) return menuPlacement({x: point.x, y: point.y, menu: size, viewport, avoid});
    return pinMenuPlacement({head: rect, menu: size, viewport, avoid});
  };
}
// A row of the list: that issue opens as a tile does (openPin, pinopen).
function openListedIssue(item) {
  if (!loaded || !comments.linkedIssues(item.annotationId).some(issue => issue.id === item.pinId)) return;
  comments.openPin(item.pinId, {turn: true});
  emit('gdtissuesopen', {id: item.annotationId, count: 1, issueId: item.pinId});
}
// Card 2.47 (round 46 item 7): the open list closes when what it lists changes (an issue closed, raised, retitled; the
// callout renamed or gone).
function issueListFollows() {
  const list = issueListFor;
  if (!list) return;
  const menu = document.querySelector('#selection-context-menu');
  if (!contextMenu.open || !menu?.classList.contains('is-issue-list') || menu.getAttribute('aria-label') !== list.label) { issueListFor = null; return; }
  if (calloutName(list.id) !== list.name || linkedKey(comments.linkedIssues(list.id)) !== list.key) { issueListFor = null; contextMenu.close(); }
}
// Card 2.47 (batch-1 R2 5A, R3 8A, G9 B; calls 7, 12): the module's confirm (confirm-box.js), drawn in this viewer's box on
// the shortcuts overlay's scrim; focus goes back to the stage when it closes.
const confirmBox = createConfirmBox({doc: document, host: document.querySelector('#shortcut-scrim').parentElement, returnFocus: () => stage});
lifecycle.onDispose(() => confirmBox.dispose());
let confirmFor = null;
// Delete on a callout with open issues raised from it (the menu's Delete, Del or Backspace; gdt-controller.js remove): the
// question, and its answer. With no open issue, nothing to ask (it deletes as before).
// Card 2.53: `always` asks with no open issue too (an emptied text: "Delete {name}?" with no body line).
function askCalloutDelete(item, {always = false} = {}) {
  const count = comments.calloutMark(item.id)?.count ?? 0;
  if (!count && !always) return null;
  // An open dropdown or menu closes first (a question is answered alone).
  dismiss.close('program');
  const asking = {id: item.id, empty: always};
  confirmFor = asking;
  const answer = confirmBox.askConfirm({...calloutDeleteWords({name: calloutName(item.id, {short: true}), count}), confirmLabel: 'Delete', danger: true});
  emit(always ? 'gdtemptyask' : 'gdtdeleteask', {id: item.id, count});
  return lifecycle.guard(answer).finally(() => { if (confirmFor === asking) confirmFor = null; });
}
// The open question follows the callout: a host's rename (upsert) or a count change gives it new words; a removal (a host's
// annotations.remove, another tab) closes it quietly, deleting nothing.
function confirmFollows() {
  if (!confirmFor || !confirmBox.open) return;
  const name = calloutName(confirmFor.id, {short: true});
  if (name === null) { confirmFor = null; confirmBox.cancel(); return; }
  confirmBox.update(calloutDeleteWords({name, count: comments.calloutMark(confirmFor.id)?.count ?? 0}));
}
function calloutQuestionsFollow() { issueListFollows(); confirmFollows(); }
// Card 2.53 (R1 14A): a click outside the typed text's box and the bar ends the typing as Done (gdt-controller.js
// createTextOutside); inside are the text's box, the bars slot (the bar and its menus) and the confirm.
const textOutside = createTextOutside({gdt: () => gdt,
  inside: target => Boolean(target?.closest?.('#annotation-overlay .annotation-box.is-draft, #bars-slot, .x-confirm-scrim')),
  menuOpen: () => Boolean(gdt?.menuOpen) || confirmBox.open || anyMenuOpen(document, {surfaces: () => surfaceOpen(document)}),
  threshold: DRAG_THRESHOLD_PX,
  // Card 2.53 review fix 1: the caret goes back on the next task after a release that did not end the typing.
  later: run => setTimeout(run, 0), focused: () => document.activeElement});
// Registered after createDismissLayer's own listeners (review fix 4): its press closes a menu first and its click is
// already prevented when this one reads it.
document.addEventListener('pointerdown', event => textOutside.down(event), true);
document.addEventListener('pointerup', event => textOutside.up(event), true);
document.addEventListener('click', event => textOutside.click(event), true);
// Card 2.46 (round 46 item 7): the marks follow the pins at once; the callout's open menu, whose "Open issues (N)" no
// longer says the count, closes.
// Card 2.47: so do the mark's open list and the delete question.
function calloutLinksChanged() {
  if (loaded) annotationOverlay?.render();
  calloutQuestionsFollow();
  const open = annotationMenuFor;
  if (!open || !contextMenu.open || document.querySelector('#selection-context-menu')?.getAttribute('aria-label') !== open.label) { annotationMenuFor = null; return; }
  if ((comments.calloutMark(open.id)?.count ?? 0) !== open.openIssues) { annotationMenuFor = null; contextMenu.close(); }
}
// Card 2.52 (round 46 item 7): a datum's open menu whose Leader end check no longer says the saved choice (a host's push,
// another tab, an Undo), or whose callout went, closes.
function annotationMenuFollows() {
  const open = annotationMenuFor;
  if (!open || !contextMenu.open || document.querySelector('#selection-context-menu')?.getAttribute('aria-label') !== open.label) return;
  const record = gdt.itemsView.find(item => item.id === open.id);
  if (!record || (record.type === 'datum' ? datumEndOf(record) : null) !== open.leaderEnd) { annotationMenuFor = null; contextMenu.close(); }
}

// The pins changed (saved, moved, re-anchored, shown by opening, hidden, their raiser): the filters apply again.
// Card 2.31 review N3: a removed pin leaves the menu's filters (and the host's filters event) at once.
for (const name of ['pinsaved', 'pinanchorcommit', 'pinmoved', 'pinraiser', 'pinhidden', 'pinopen', 'pinheadsreset', 'pindeleted'])
  host.addEventListener(`lab:${name}`, () => placePinMenu.refresh());

// Card L5: the colours this viewer's box resolves (the page's tokens reach it; the scoped sheet, L6, sets them on it).
const token = name => getComputedStyle(root).getPropertyValue(name).trim();
const emit = (name, detail) => host.dispatchEvent(new CustomEvent(`lab:${name}`, {detail}));
const labApp = {
  viewer,
  display,
  effects,
  section,
  measurement,
  properties,
  faceTools,
  load,
  get payload() { return currentPayload; },
  // speed-up-cad-viewer-frames, for checks: the savings' counters and state.
  get cameraMoveSavings() { return cameraMoveSavings; },
  // add-live-presence, for checks: the shared pointer, a part's frame, and the others' pointers.
  pointer,
  partFrame: partId => partFrame(partId),
  get remotePointers() { return remotePointers; },
  // attach-cad-index-after-view, for checks: the view flag (null, 'running' or 'failed'), and the two commands.model
  // members as the host runs them.
  get indexing() { return indexing; },
  // view-cube-axes, for checks and the cube: the orientation ({up, front, canEdit, setBy, setAt}), its frame
  // (camera-moves.js orientationFrame), setOrientation(value, {turn}) and whether the camera is at rest (no drag, glide,
  // pin flight or recent wheel or key turn).
  get orientation() { return orientationForHost(); },
  get frame() { return frame; },
  // view-cube-axes G3, for checks: the cube's box, switches, frame and pieces, and its Size ({want, cap, k, box}).
  get cube() { return viewCube ? {...viewCube.state(), size: cubeFit && {...cubeFit}} : null; },
  setOrientation: (value, options) => setOrientation(value, options),
  // G2b, for checks: the person's own change (Settings, Reset to defaults) and a live change from elsewhere.
  changeOrientation: value => changeOrientation(value),
  followOrientation: (value, options) => followOrientation(value, options ?? {}),
  cameraResting: () => cameraResting(),
  attachIndex: request => attachIndex(request),
  indexingFailed: (failed = true) => indexingFailed(failed),
  // Card K1: the armed tool only (Measure or Place Pin); a Section face pick is selectionTool's 'sectionPick'. The open
  // dropdown is toolRow.open.
  get mode() { return mode; },
  get armedTool() { return mode; },
  // What the header's mode line names: the armed tool, else the open tool dropdown.
  get headerMode() { return headerMode(); },
  // Card K1: the close layer, for checks: what is open and the last closes with their reasons.
  get dismiss() { return {open: dismiss.kind, log: dismiss.log}; },
  // Card U1: the row's open dropdown, pinned card, lit tools and overflow, for checks; openDropdown opens one by key.
  get toolRow() { return toolRow?.state || null; },
  openDropdown: key => toolRow?.open(key),
  get inspection() { return inspection.value; },
  get selection() { return selection.state; },
  get selectionTool() { return {...toolContext(), mode: currentMode()}; },
  get faceTarget() { return faceTarget(); },
  get hover() { return hoverTarget ? structuredClone({...hoverTarget, ids: undefined}) : null; },
  get snapMark() { return {visible: snapMark.visible, kind: snapMark.kind}; },
  get snapping() { return {enabled: snappingEnabled, altHeld, active: snappingActive({enabled: snappingEnabled, altKey: altHeld}), kinds: [...snapKinds]}; },
  // Card UX3, for checks: the view pill (open, names, list or sheet) and the last glide's frame times.
  get viewPill() { return viewPill?.state || null; },
  get viewGlide() { return viewGlide ? {running: viewGlide.running, pending: viewGlide.pending?.kind || null, frames: viewGlide.frames} : null; },
  // Card UX2, for checks: the shared tooltip (its target, whether it shows, its text).
  get tooltip() { return tooltips?.state || null; },
  // Card F3, read only, for checks: the switches, the point marks, the legs and their order-choice timings.
  get pointToPoint() { return measurement.pointToPoint; },
  get measurePoints() { return {pointPicks: measurement.pointPicks, slots: measurement.slots, resolutions: measurement.resolutions, marks: measurement.pointMarks, heldB: measurement.heldB}; },
  get legs() { return {on: measurement.legsOn, drawn: measurement.legs, issue: measurement.legsIssue, order: measurement.legOrder}; },
  get legTimings() { return measurement.legTimings; },
  // Card MX1, read only, for checks: the Measure cursor (letter, badge text, pointer, trace, distance) and A's point.
  get measureCursor() { return measureCursor ? {state: measureCursor.state, anchor: measureCursor.anchor} : null; },
  legReads: () => legReadLog.entries,
  // Card AN1, read only, for checks: Annotate's state (armed, the session, the settings, the layer's strokes).
  get annotate() { return annotate?.state || null; },
  // GT1a, read only, for checks: GT1's state (the type, placing, the draft, the items) and the overlay's placed boxes.
  get gdt() { return gdt ? {...gdt.state, overlay: annotationOverlay?.state || null, compact: document.querySelector('#gdt-bars .gt-bar.is-compact') !== null} : null; },
  // Lab pins, read only, for checks.
  get pins() { return comments.pins; },
  get pinDraft() { return comments.draft; },
  get commentArmed() { return comments.armed; },
  get openPinId() { return selection.openPinId; },
  get pinOverlay() { return comments.overlayState; },
  get pinStorage() { return comments.storage; },
  get flying() { return comments.flying; },
  get pinDiscardAsked() { return comments.confirmOpen; },
  // use-measured-pick-window, for checks: the pin draft a pick makes (spotAt, as Place Pin and GD&T anchors make it), with
  // nothing placed; null with no model.
  spotFor: pick => (loaded ? comments.spotFor(pick) : null),
  // use-measured-pick-window, read only, for checks: the model on screen's face and cut-surface tolerances.
  faceToleranceMm: (partId, face) => faceTolerance.faceToleranceMm(partId, face),
  partCapToleranceMm: partId => faceTolerance.partCapToleranceMm(partId),
  // Card F2b, read only, for checks.
  get pinMoving() { return comments.moving; },
  get pinAnchors() { return comments.anchors; },
  get pinHidden() { return comments.hiddenStates; },
  // Card PN3, read only, for checks: the Place Pin menu (open, the file's filters, the count and the actions it offers),
  // the ids the filters leave out, and the user's hides.
  get placePinMenu() {
    if (!placePinMenu) return null;
    const model = placePinMenu.model;
    return {open: placePinMenu.open, filters: placePinMenu.filters, count: model.countText, actions: model.actions,
      groups: model.groups.map(group => ({key: group.key, label: group.label, choices: group.choices.map(choice => [choice.label, choice.checked])})),
      filteredOut: comments.filteredOutIds, userHidden: comments.userHiddenIds};
  },
  get seeThrough() { return {global: seeThrough.global, insidePinId: seeThrough.insidePinId}; },
  seeThroughTimings,
  // Card UX4, for checks and harnesses: each part's own opacity in percent (100 unlisted), the slider's last value, and
  // setting it the way the menu's row does (one Undo step). dragFrames: one entry per applied frame of a drag.
  get opacity() { return {parts: Object.fromEntries([...opacityByPart].map(([id, value]) => [id, toPercent(value)])), last: opacityEdits.last}; },
  setPartOpacity: (partIds, percent) => { if (!loaded) return; setPartsOpacity([partIds].flat(), percent); opacityEdits.applied(percent); recordInspectionChange(); },
  get dragFrames() { return dragFrames; },
  hoverTimings,
  // Card B1, read only, for checks: what the notice line shows and why (its tier), and the live message.
  // MX3b: the message tier carries its kind; `leaving` while a coloured message fades.
  get notice() { return {...notices.current, message: notices.message, leaving: notices.leaving}; },
  // Card U0, read only, for checks: the side card column. Card UX5: {open, shown, docked, phone, hidden, state, count, draft};
  // setSideCard(open) opens it or collapses it to the rail as the panel glyph does (for harness scripts).
  get sideCard() { return {...sideCard.state, ...sideCardInfo}; },
  setSideCard: open => (open ? sideCard.show() : sideCard.hide()),
  // Card UX5, read only, for checks: the shortcuts overlay (open, the query, the groups and rows shown, the empty line).
  get shortcuts() { return shortcuts.state; },
  // Card U2, read only, for checks: the parts tree, and whether a row's hover preview is on the model.
  get tree() { return {...partsTree.state, preview: treePreview ? treePreview.componentId : null}; },
  // Card L2, read only, for checks: the lab's highlight lines and the refused cap under the pointer.
  get highlightLook() { return highlightLook.debug(); },
  get capHover() { return capHover ? {...capHover, lines: capOutlineCache.lines.length} : null; },
  capAt: (clientX, clientY) => { const cap = capAt(clientX, clientY); return cap ? {partId: cap.partId, key: cap.key} : null; },
  get capPartCount() { return capParts().length; },
  // Card MX2, read only, for checks: section profile requests and settles, a part's profile state, and the cap looks.
  get capPicks() { return capPicks.state; },
  capPartState: partId => capPicks.partState(partId),
  get capLook() { return capLook.debug(); },
  // Card U3, read only, for checks: the pill's hold and tools, the drawn notice and the armed border (card UX2: no hint;
  // `lifted` when the pill sits above the nav cube's row).
  get bottomChrome() {
    return {nav: navMode, navHeld: navHeld(), pill: pillState({nav: navMode, measuring, placing: comments.armed || Boolean(comments.moving), toolArmed: toolArmedNow()}),
      notice: {kind: document.querySelector('#notice').dataset.kind, hidden: document.querySelector('#notice').hidden, underDropdown: document.querySelector('#notice').dataset.underDropdown === 'true'},
      armed: document.querySelector('#armed-border').dataset.armed || '', lifted: stage.classList.contains('x-lift'),
      leftButton: loaded && viewer.ready ? leftButtonFor({nav: navMode, toolArmed: toolArmedNow()}) : null};
  },
  // Card NV1a, read only, for checks: the Mouse preset, the drag in progress (its action and pivot), the pivot dot, the
  // controls' state (disabled for the mouse; no modifier reaches them) and the navigation steps' timings.
  get navigation() {
    const controls = loaded && viewer.ready ? viewer.controls?.controls : null;
    const dot = document.querySelector('#pivot-dot');
    return {scheme: preferences.mouseScheme, controlsEnabled: controls ? controls.enabled !== false : null, up: loaded && viewer.ready ? viewer.camera.getCamera().up.toArray() : null,
      drag: navDrag ? {button: navDrag.button, action: navDrag.action, map: navDrag.rightMap, slop: navDrag.slop, moved: navDrag.moved, pivot: navDrag.pivot, source: navDrag.source, axis: navDrag.axis} : null,
      pivotDot: dot ? {hidden: dot.hidden, left: dot.style.left, top: dot.style.top, owner: pivotDotState.owner, reason: pivotDotState.reason} : null, controlHeld,
      // Card NV1b: the Input preference, Auto's decision and the rule that made it, the right button's map, the last
      // wheel's reading, the touch drag and the canvas's touch-action.
      input: {preference: preferences.inputDevice, decided: inputClassifier.decided, rule: inputClassifier.rule, engine: inputClassifier.engine,
        rightMap: inputClassifier.rightMap(preferences.inputDevice), wheelDevice: inputClassifier.wheelDevice(preferences.inputDevice), lastWheel: lastWheelSeen,
        touch: {count: touches.count, multi: touches.multi, drag: touchDrag ? {kind: touchDrag.kind, action: touchDrag.action, pivot: touchDrag.pivot, source: touchDrag.source} : null},
        touchAction: loaded && viewer.ready ? viewer.getCanvas().style.touchAction || null : null}};
  },
  // Card NV1b: forget Auto's decision (checks start each stream from undecided).
  resetInputDevice: () => { inputClassifier.reset(); lastWheelSeen = null; return true; },
  orbitPivotAt: (clientX, clientY) => (loaded ? orbitPivotAt(clientX, clientY) : null),
  get navTimings() { return navTimings; },
  runAction: (action, arg) => runLabAction(action, {arg, source: 'api'}),
  setStatus,
  // Card UX1: the one theme hook for harnesses ('light', 'dark' or 'system'), and the Settings rows for checks.
  setTheme: value => applyTheme(value),
  get settings() {
    return {...Object.fromEntries(SETTINGS_KEYS.map(key => [key, preferences[key]])), theme: themeChoice, resolvedTheme: theme,
      rendered: {...renderedWith}, ortho};
  },
  setSetting: (key, value) => setSetting(key, value),
  resetSettings: () => resetAllSettings(),
  // Card TR1: Display's Tree row for harnesses ('transparent' or 'background'), as a click on the row would.
  get treeGround() { return preferences.treeGround; },
  setTreeGround: value => setTreeGround(checkedTreeGround(value)), // TR1 review m4: a mistyped value throws
  renderTimings,
  on(name, listener) {
    const type = `lab:${name}`;
    host.addEventListener(type, listener);
    return () => host.removeEventListener(type, listener);
  },
};

// ---------------------------------------------------------------------------------------------------------------
// The notice line (card B1; BEHAVIOUR 8b): one line, four tiers, decided by notice-lane.js. setStatus posts a one-off
// message (about 4 s); the question, the armed tool's line (with the snap name) and the ongoing states are read from
// the lab whenever syncNotice runs. The line's text is written only when it changes, so the polite live region never
// hears the same text again because a frame was drawn.
// ---------------------------------------------------------------------------------------------------------------

// MX3b: `options.kind` ('warning' or 'error') colours the message: Measure's, the host's pin and GD&T lines (M5A's
// yellow; card 2.42, 59.7 A: the "Could not …" failures red).
function setStatus(message, options) {
  if (loadFailure && message !== loadFailure) loadFailure = '';
  const before = notices.current;
  const shown = notices.post(message, options);
  // Checkpoint 3 fix: the same words posted again while they show (two identical notices within 4 s) are heard again:
  // #status is cleared, then set once more a moment later. Not while a push applies quietly (no post then).
  if (shown && shown.tier === 'message' && shown.text === before.text && shown.text === notices.message?.text) announceAgain(shown.text);
  emit('status', {message});
}
function announceAgain(text) {
  clearTimeout(announceTimer);
  status.textContent = '';
  announceTimer = setTimeout(() => {
    announceTimer = 0;
    if (!lifecycle.disposed && status.textContent === '' && notices.current.text === text) status.textContent = text;
  }, ANNOUNCE_AGAIN_MS);
}

// Arming or switching a tool ends the current message at that moment, so the new tool line shows at once (card B1
// correction round, coordinator ruling). Called before the arming action posts its own messages
// ("The selected entity is A.", several selected), which then keep their 4 s. Messages posted while the tool is on keep
// the 4 s rule. Three callers: Measure opening (setInspector), Comment arming (comment-controller arm(), which covers
// C, the menu's Comment and Move spot) and the Section face pick.
function endMessageForTool() {
  loadFailure = '';
  notices.dismissMessage();
}

// The armed tool's line (tier 3): Move spot, placing a pin, the Section face pick, or Measure's step. The snap name the
// hover shows is its second part.
function toolLine() {
  if (!noticeReady) return null;
  // Card AN1 (2A, T4): the pick toast, until a pin is picked or Cancel or Escape.
  if (annotate?.picking) return {text: 'Pick a pin to annotate', annotate: true, snap: ''};
  // GT1a: GT1's one placing toast, with the type's glyph.
  if (gdt?.placing) return {text: gdt.toast, gdt: true, icon: TYPE_GLYPHS[gdt.placingType], snap: ''};
  // Card 2.51 (G8 B, call 10): Move anchor, as the pin's Move spot line; the spot under the cursor is its second row (its
  // name even with the snap mark hidden, call 33).
  if (gdt?.anchorMove) return {text: anchorMoveLine(calloutName(gdt.anchorMove) || 'the callout'), hint: 'Escape cancels', snap: hoverTarget?.notice || ''};
  const line = commentToolLine(comments.toolLine)
    || (selection.sectionPickArmed ? {...SECTION_PICK_LINE} : null)
    || (measuring ? measureStepLine({slots: measurement.slots, pairFinished: measurement.pairFinished, armedSlot: measurement.armedSlot,
      framePickSlot: measurement.framePickSlot, framePickPoints: measurement.framePickPoints, aggregatePickKind: measurement.aggregatePickKind,
      pointPicks: measurement.pointPicks}) : null);
  if (!line) return null;
  return {...line, snap: hoverTarget?.showMark ? hoverTarget.notice || '' : ''};
}

// Ongoing states (tier 4), shown only while no tool is armed: the pins hidden by the cut, See inside and global
// see-through, together on the one line. (Loading ranks above the tool line: `busy` in noticeInputs.)
function ongoingStates() {
  // While the Section card is pinned its footer carries the count, so the lane leaves it out (card U6 review 5).
  const count = loaded && toolRow?.docked !== 'section' ? comments.cutHiddenCount : 0;
  return [count > 0 ? cutHiddenNotice(count) : '', seeThrough.insidePinId ? 'See inside: other parts are see-through.' : '',
    seeThrough.global ? 'See-through on.' : ''].filter(Boolean);
}

function noticeInputs() {
  if (!noticeReady) return {rest: restText};
  const tool = toolLine();
  return {question: comments.question, busy: loadingText || loadFailure || measureRetry?.text || null, tool, states: tool ? [] : ongoingStates(),
    rest: loaded ? restText : loadError || restText};
}

// The Section card's footer counts the pins the cut hides whenever there are any (card U6, canvas 1V-a and 1P-b); the
// notice lane carries the same line while no tool is armed, and the Comments list badges each pin.
function syncSectionHiddenCount() {
  const count = noticeReady && loaded ? comments.cutHiddenCount : 0;
  const show = count > 0;
  const text = show ? cutHiddenNotice(count).replace(/\.$/, '') : '';
  if (sectionHiddenCountLine.textContent !== text) sectionHiddenCountLine.textContent = text;
  if (sectionHiddenCountLine.hidden === show) sectionHiddenCountLine.hidden = !show;
}

function syncNotice() {
  notices.sync();
  syncSectionHiddenCount();
}

// Card L23 (E1A): Measure offers Retry (or takes it back); while it is held the line is drawn again at each whole second
// left, so its label counts down (#status keeps the words alone).
function setMeasureRetry(offer) {
  measureRetry = offer;
  clearTimeout(measureRetryTick);
  measureRetryTick = 0;
  if (offer) notices.dismissMessage();
  syncNotice();
  const tick = () => {
    measureRetryTick = 0;
    if (!measureRetry) return;
    drawNotice();
    const wait = measureRetry.readyAt - Date.now();
    if (wait > 0) measureRetryTick = setTimeout(tick, (wait % 1000 || 1000) + 20);
  };
  tick();
  emit('measureretry', {offer: offer ? {text: offer.text, kind: offer.kind, status: offer.status, readyAt: offer.readyAt} : null});
}

// Card U3: how the lane draws the line it shows (notice-view.js). Before the lab is set up only messages and the starting
// line reach it.
function drawNotice({tier, text, kind: messageKind} = notices.current) {
  const ready = noticeReady;
  if (!ready) { laneView.render(noticeView({kind: tier === 'message' ? noticeKind({tier, messageKind}) : 'busy', text})); return; }
  const tool = ready && tier === 'tool' ? toolLine() : null;
  const kind = noticeKind({tier, text, messageKind, comment: ready ? comments.toolLine : null, sectionPick: ready && selection.sectionPickArmed, annotating: ready && (Boolean(annotate?.picking) || Boolean(gdt?.placing)),
    measuring, busy: Boolean(loadingText || loadFailure), ongoing: ready && tier === 'state' && ongoingStates().length > 0, loaded, anchorMoving: ready && Boolean(gdt?.anchorMove)});
  // Stack-top visual call 8: the draft toast points to the rail (or the Issues button) while the card is collapsed.
  // Card L23 (E1A): Measure's Retry line: the words in their colour, with Retry (held while its wait counts down).
  const retry = measureRetry && tier === 'state' && text === measureRetry.text ? measureRetry : null;
  const wait = retry ? Math.max(0, retry.readyAt - Date.now()) : 0;
  const shown = retry ? {...noticeView({kind: retry.kind, text}), actions: [{id: 'retry-measure', label: retryLabel(wait), disabled: wait > 0}]}
    : noticeView({kind, text, tool, phone: Boolean(PHONE_QUERY?.matches), collapsed: !sideCard.state.open});
  // P1 review 7: the draft toast's head carries the "Raised as" initials, so a new name draws it again.
  let view = shown.badge ? {...shown, badge: {...shown.badge, raiser: comments.raiser.person?.name || ''}} : shown;
  // Card L42: a failed host conversion reads in the error kind (the ring), with Retry where the request carries it.
  // Card 2.43 (62.24 A): a failed download with no model on screen keeps the lab's words, red with the ring, and Retry.
  if (hostFailure && text === hostFailure.text) view = hostFailureView({text, failure: hostFailure});
  // Card 5.12a review fix 2 (58.10 A): a host's lost-access load line with a model on screen (no failure record) stays
  // yellow while it is kept, as its message was; the lab's other kept load lines are unchanged.
  else if (tier === 'state' && loadFailure && text === loadFailure && hostWordsKind(text) === 'warning') view = noticeView({kind: 'warning', text});
  // While a dropdown is open under the row the lane steps aside (canvas: dropdowns drop 4 px under the row); #status
  // keeps the whole line for screen readers. The discard question is modal and stays. MX3b review m2: not for the upward
  // desktop Measure menu, which never covers the lane.
  const underDropdown = noticeUnderDropdown({menuOpen: toolRow?.menuOpen, openKey: toolRow?.openKey,
    measureSheet: Boolean(document.querySelector('#measure-settings')?.classList.contains('is-sheet'))}) && !view.hidden && !view.dialog;
  laneView.render(underDropdown ? {...view, hidden: true, underDropdown: true} : view);
  syncToastLane();
}

// Card 2.26 (L40; 40.1A, W7FIX3): the host's toasts sit 8 px under the line, or in its spot when it is empty, and wait
// undrawn while a lab menu is open, as the line does (toast-lane.js toastLaneWait).
function syncToastLane() {
  // Before the viewer is set up (and handed to its host) there are no toasts; the first full sync places the lane.
  if (!noticeReady) return;
  const notice = document.querySelector('#notice');
  const measureSheet = Boolean(document.querySelector('#measure-settings')?.classList.contains('is-sheet'));
  const measureMenu = measureMenuBox(document.querySelector('#measure-settings'));
  toastLane.sync({line: !notice.hidden, lineBottom: notice.hidden ? 0 : notice.offsetTop + notice.offsetHeight, wait: toastLaneWait({menuUnderRow: noticeUnderDropdown({menuOpen: toolRow?.menuOpen, openKey: toolRow?.openKey, measureSheet}),
    lineWaiting: notice.classList.contains('x-wait'), question: !document.querySelector('#pin-discard').hidden, measureMenu, line: !notice.hidden,
    lane: measureMenu ? document.querySelector('#notice-lane').getBoundingClientRect() : null, aside: notice.dataset.aside || ''})});
}

// Choosing a hold (Orbit, Select or Pan) turns off whatever tool is armed, as the tool's own button would: Measure closes,
// Place Pin (or a spot move) disarms, a Section face pick ends. Then the chosen hold is held. The Selection Mode stays as
// it was (unlike V, which also goes back to Auto). A pin draft or spot move asks first: Discard ends it and holds the
// choice; Keep editing leaves the tool and the pill as they were (review F1, F4).
function setNavMode(next) {
  const ends = holdEnds(next);
  const hold = () => {
    // Card AN1 (round 4 10A): the pill's Orbit and Pan holds end Annotate as Done does (strokes kept, one Undo step); then
    // the hold takes effect as usual. Main.js sweep, Minor 14: inside the draft question's run, so Keep editing keeps it.
    if (noticeReady && annotate?.armed && ends.annotate) annotate.leave('pill');
    endArmedTools();
    // main.js sweep, Major 2: Orbit and Pan end GD&T placing and its bar too (inside the draft question's run), so the next
    // click orbits or pans instead of placing an anchor under an Orbit the pill draws held.
    if (ends.gdt && (gdt?.placing || gdt?.barOpen)) gdt.disarm();
    navMode = next;
    syncInspectionUi();
    scheduleHover();
    stage.focus({preventScroll: true});
    emit('navmode', {nav: navMode});
  };
  if (noticeReady) comments.cancelFlight();
  if (noticeReady && (comments.hasDraft || comments.moving) && comments.guardDraftLoss(hold)) return;
  hold();
}
// The pill, the left button's action and the armed border follow the tools. Arming a tool lets the hold go back to
// Select, so Select is held again once the tool is off.
function syncBottomChrome() {
  const armedNow = toolArmedNow();
  if (armedNow && !toolWasArmed) {
    navMode = 'select';
    // Arming a tool (C or M with the menu focused, say) closes the Place Pin menu (card PN3 code review 9).
    placePinMenu?.close();
  }
  toolWasArmed = armedNow;
  const placing = noticeReady && (comments.armed || Boolean(comments.moving));
  pill.render(pillState({nav: navMode, measuring, placing, toolArmed: armedNow}));
  // Card NV1a: the lab drives every mouse drag (camera-nav.js); the controls take no input, so nothing mirrors the hold on
  // them (main.js sweep, Minor 19: labApp's leftButton readout reads leftButtonFor). The right and middle buttons' actions
  // come from the Mouse preset per press (mouse-scheme.js buttonsFor). Card NV1b: touch is the lab's own (the touch
  // handler below reads the hold per finger with oneFingerFor).
  const nav = navHeld() ? navMode : 'select';
  if (stage.dataset.nav !== nav) stage.dataset.nav = nav;
  fitDropdowns();
  laneView.renderArmed(armedKind({measuring, commentArmed: noticeReady && comments.armed, draft: noticeReady && comments.hasDraft,
    moving: noticeReady && Boolean(comments.moving)}));
}

// The row's dropdowns stop 16 px above the Measure card or the pill (U3 visual check finding 1). Run when a dropdown opens
// or moves (the row's onLayout), when the card or pill changes size or shows (their ResizeObserver, below) and with the UI.
const dropdownSlot = document.querySelector('#dropdown-slot');
// Card AN1: the bars slot (a shown bar counts; an empty or hidden slot does not).
// show-cad-indexing-progress (contracts Part C, C6): the status strip slot, the same way: while the host's strip is in it,
// it is the top of the bottom chrome, so every dropdown stops 16 px above the strip; empty, it has no box and counts for nothing.
const bottomChrome = () => [document.querySelector('#measurement-strip'), document.querySelector('#pill'), document.querySelector('#bars-slot'), document.querySelector('#status-strip-slot')];
// Stack-top visual call 3: the view pill at rest is the view cluster the dropdowns stop 8 px above; open, the row moves
// a dropdown that reaches down beside it 8 px left of it instead (wave 3 call 4, row.js).
const viewCluster = () => (viewPill && !viewPill.state.listOpen ? [document.querySelector('#view-pill')] : []);
function fitDropdowns() {
  fitDropdownsAboveBottom(dropdownSlot, bottomChrome, viewCluster);
  // The Place Pin menu stays on the pill when the pill rises or lifts (card PN3 code review 7).
  placePinMenu?.position();
}

// "Stop placing" in the placing toast: Place Pin turns off as its own button turns it off (a draft asks first); a spot
// move is cancelled as Escape cancels it.
function stopPlacing() {
  // Card 2.51: Stop moving on Move anchor keeps the old anchor, as Escape does.
  if (gdt?.anchorMove) gdt.cancelAnchorMove();
  else if (comments.moving && !comments.hasDraft) comments.cancelMove();
  else if (comments.armed || comments.hasDraft) runLabAction('comment');
  stage.focus({preventScroll: true});
}

// Measure arms without taking the selection as A and B (M does take it): the card's chips act on the pair the card shows
// (review F5, F6). A pin draft asks first, as any panel switch does.
function armMeasureKeepingPicks(then = () => {}) {
  if (mode === 'measure') { then(); return; }
  const run = () => { comments.cancelFlight(); setInspector('measure'); then(); scheduleHover(); };
  if (comments.guardPanelSwitch(run)) return;
  run();
}

function materialList(group) {
  if (!group?.front) return [];
  return Array.isArray(group.front.material) ? group.front.material : [group.front.material];
}

// The part's own opacity, then global see-through or See inside on top when they cover it (card F2b). Writing the
// own look drops the see-through record, so the record is always the part's current own look.
function applyPartOpacity(partId) {
  const group = viewer.nestedGroup.groups[partId];
  if (!group) return;
  const opacity = opacityByPart.get(partId) ?? 1;
  forgetSeeThrough(group);
  setComponentOpacity(group,opacity);
  if (seeThrough.seeThrough(partId)) paintSeeThrough(group, true);
}

// Is the part drawn see-through by global see-through or See inside?
const partSeeThrough = partId => loaded && seeThrough.seeThrough(partId);

// While a cut is on, snap candidates on the cut-away side are never offered (card F2b): a pin or a Measure snap there
// would sit where nothing is drawn. Null without a cut.
function cutKeep() {
  if (!section?.hasCuts) return null;
  const cuts = section.state;
  return point => pointPassesCuts(point, cuts);
}

// The fast path (card F2b change 5): every part's face and edge materials take the see-through look or get their own
// look back; no appearance rebuild, no colour work, one render. Returns the time it took in ms (JavaScript + render).
function paintSeeThroughAll() {
  if (!loaded || !viewer.ready) return 0;
  const started = performance.now();
  for (const part of currentPayload.shapes.parts) paintSeeThrough(viewer.nestedGroup.groups[part.id], seeThrough.seeThrough(part.id));
  // Caps of see-through parts are not drawn (card F2b correction): the parts inside show, and clicks reach them.
  effects.setNoCaps(currentPayload.shapes.parts.filter(part => seeThrough.seeThrough(part.id)).map(part => part.id));
  viewer.update(true, false);
  return performance.now() - started;
}

// Card UX3: See-through's one button is the view pill's (pressed while on); the row icon went.
function syncSeeThroughButton() {
  viewPill?.sync({seeThrough: seeThrough.global});
}

// T and the See-through button: every visible part at about 40% visible, pins inside show and can be clicked, clicks
// pass through to inner parts. A view setting: never in Undo.
function toggleSeeThrough(next = !seeThrough.global) {
  if (!loaded) return;
  if (!seeThrough.setGlobal(next)) return;
  const ms = paintSeeThroughAll();
  seeThroughTimings.push({at: performance.now(), on: seeThrough.global, ms, parts: currentPayload.shapes.parts.length});
  syncSeeThroughButton();
  closeCandidates();
  topologyFeedback?.refresh();
  syncInspectionUi();
  comments.place();
  setStatus(seeThrough.global ? `See-through on: every part at ${Math.round(SEE_THROUGH_OPACITY * 100)}% visible. Clicks pass through to inner parts. T turns it off.`
    : 'See-through off. Every part is back to its own opacity.');
  emit('seethrough', {on: seeThrough.global, ms});
}

// See inside (card F2b change 6): every part except the opened pin's part goes see-through; null ends it.
function setSeeInside(pinId, partIds = []) {
  const changed = pinId ? seeThrough.startInside(pinId, partIds) : seeThrough.endInside();
  if (!changed) return;
  const ms = paintSeeThroughAll();
  seeThroughTimings.push({at: performance.now(), inside: Boolean(pinId), ms, parts: currentPayload?.shapes.parts.length || 0});
  syncInspectionUi();
}

// ---------------------------------------------------------------------------------------------------------------
// Card UX4: part opacity by right-click (P2 with P2b) and Make transparent (Shift+T). Opacity stays in opacityByPart and
// applyPartOpacity; global see-through (T) and See inside paint on top as before. It is inspection state, in Undo, never
// stored. A part at 100% has no entry.
// ---------------------------------------------------------------------------------------------------------------
const partPercent = partId => toPercent(opacityByPart.get(partId));
const opacityViewFor = partIds => opacityView(partIds.map(partPercent));
// Timings of the opacity and colour drags, for checks: one entry per applied frame.
const dragFrames = {opacity: [], colour: []};
const logFrame = (kind, started) => { const log = dragFrames[kind]; log.push({at: started, ms: performance.now() - started}); if (log.length > 600) log.shift(); };

function setPartsOpacity(partIds, percent) {
  const opacity = Math.max(0, Math.min(100, Math.round(percent))) / 100;
  for (const partId of partIds) {
    if (opacity >= 1) opacityByPart.delete(partId); else opacityByPart.set(partId, opacity);
    applyPartOpacity(partId);
  }
  viewer.update(true, false);
}

// The Opacity row's edits (context-menus.js createOpacityEdits): one Undo step per drag or typed value; the model follows
// at most once a frame; the slider's last value is each edit's final value.
// Card 2.3b: on this viewer's frames (lifecycle.js), so dispose() cancels a waiting one.
const opacityFrame = createFrameThrottle(({partIds, value}) => {
  const started = performance.now();
  setPartsOpacity(partIds, value);
  logFrame('opacity', started);
}, callback => requestAnimationFrame(callback), id => cancelAnimationFrame(id));
const opacityEdits = createOpacityEdits({inspection, frame: opacityFrame, canApply: () => loaded,
  record: phase => recordInspectionChange('edit', {keepMenu: phase === 'commit'}), restore: value => restoreInspection(value), sync: () => syncInspectionUi()});
const onOpacityEdit = event => opacityEdits.handle(event);

// Make transparent (15B, 23A): every target at 100% goes to the slider's last value, or 40% when there is none (or it
// is 100); otherwise they all go back to 100%. Per part, one Undo step; the open menu's row follows.
function makeTransparent(partIds) {
  if (!loaded) return false;
  if (!partIds.length) { setStatus('Select a part first.'); return false; }
  const value = makeTransparentValue(partIds.map(partPercent), opacityEdits.last);
  setPartsOpacity(partIds, value);
  recordInspectionChange('edit', {keepMenu: true});
  contextMenu.refreshOpacity();
  setStatus(value < 100 ? `Made transparent: ${value}% opacity. Shift+T again makes it solid.` : 'Solid again: 100% opacity.');
  return true;
}

function paintPartGeometry(part, group) {
  if (!group?.front?.geometry) return;
  const geometry = group.front.geometry;
  const ColorClass = materialList(group)[0]?.color?.constructor;
  if (!ColorClass) return;
  const fallback = new ColorClass(token('--canvas-part'));
  const base = new ColorClass(part.colorSource === 'fallback' ? token('--canvas-part') : (part.color || token('--canvas-part')));
  const faceColours = Array.isArray(part.faceColors) ? part.faceColors : [];
  const perFace = Array.from(part.shape?.triangles_per_face || []);
  const position = geometry.getAttribute('position');
  if (!position || faceColours.length !== perFace.length || faceColours.length === 0) {
    geometry.deleteAttribute('color');
    for (const material of materialList(group)) {
      material.vertexColors = false;
      material.color.copy(base);
      material.needsUpdate = true;
    }
    group.originalColor = base.clone();
    return;
  }
  const colours = new Float32Array(position.count * 3);
  for (let vertex = 0; vertex < position.count; vertex++) {
    colours[vertex * 3] = base.r; colours[vertex * 3 + 1] = base.g; colours[vertex * 3 + 2] = base.b;
  }
  const index = geometry.getIndex();
  let triangleOffset = 0;
  perFace.forEach((triangleCount, faceIndex) => {
    const colour = faceColours[faceIndex] ? new ColorClass(faceColours[faceIndex]) : fallback;
    for (let triangle = 0; triangle < triangleCount; triangle++) {
      for (let corner = 0; corner < 3; corner++) {
        const sourceIndex = (triangleOffset + triangle) * 3 + corner;
        const vertexIndex = index ? index.getX(sourceIndex) : sourceIndex;
        colours[vertexIndex * 3] = colour.r;
        colours[vertexIndex * 3 + 1] = colour.g;
        colours[vertexIndex * 3 + 2] = colour.b;
      }
    }
    triangleOffset += triangleCount;
  });
  geometry.setAttribute('color', new position.constructor(colours, 3));
  for (const material of materialList(group)) {
    material.vertexColors = true;
    material.color.set(0xffffff);
    material.needsUpdate = true;
  }
  group.originalColor = new ColorClass(0xffffff);
}

// The custom colour during a drag or while its hex is typed (card UX4, Pick B): every part takes the one colour, at most
// once a frame; only the colour changes, so the materials are not rebuilt.
// Card 2.3b: on this viewer's frames (lifecycle.js), so dispose() cancels a waiting one.
const colourFrame = createFrameThrottle(() => {
  const started = performance.now();
  recolourUniform();
  logFrame('colour', started);
}, callback => requestAnimationFrame(callback), id => cancelAnimationFrame(id));
// The fast path: with Custom already on, only the one colour changes (no vertex colours to drop, no material rebuild, no
// display mode pass). Anything else takes the full applyAppearance.
function recolourUniform() {
  if (!loaded || !currentPayload) return;
  if (!document.querySelector('#uniform-colour').checked) { applyAppearance(); return; }
  const groups = currentPayload.shapes.parts.map(part => viewer.nestedGroup.groups[part.id]).filter(Boolean);
  if (groups.some(group => materialList(group).some(material => material.vertexColors))) { applyAppearance(); return; }
  const ColorClass = groups.map(group => materialList(group)[0]?.color?.constructor).find(Boolean);
  if (!ColorClass) return;
  const colour = new ColorClass(document.querySelector('#uniform-colour-value').value);
  for (const group of groups) {
    for (const material of materialList(group)) material.color.copy(colour);
    group.originalColor = colour.clone();
  }
  viewer.update(true, false);
}
// Card L22 (2.20 review): a pushed model colour: 'original' (or nothing) the part colours, else the Custom colour.
function applyModelColour(value) {
  const custom = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  document.querySelector('#uniform-colour').checked = custom;
  if (custom) document.querySelector('#uniform-colour-value').value = value.toLowerCase();
  applyAppearance();
}
function applyAppearance() {
  if (!loaded || !currentPayload) return;
  const uniform = document.querySelector('#uniform-colour').checked;
  for (const part of currentPayload.shapes.parts) {
    const group = viewer.nestedGroup.groups[part.id];
    if (!group) continue;
    if (uniform) {
      const ColorClass = materialList(group)[0]?.color?.constructor;
      if (!ColorClass) continue;
      const uniformColour = new ColorClass(document.querySelector('#uniform-colour-value').value);
      for (const material of materialList(group)) {
        material.vertexColors = false;
        material.color.copy(uniformColour);
        material.needsUpdate = true;
      }
      group.originalColor = uniformColour.clone();
    } else {
      paintPartGeometry(part, group);
    }
  }
  viewer.update(true, false);
  applyDisplayMode();
}

function applyDisplayMode() {
  if (!viewer.ready) return;
  for (const [partId, shown] of visibility) {
    const group = viewer.nestedGroup.groups[partId];
    for (const material of materialList(group)) material.visible = shown && preferences.displayMode !== 'wireframe';
    viewer.setObject(partId, shown && (preferences.displayMode === 'wireframe' || edgesVisible) ? 1 : 0, 1, false, false);
    applyPartOpacity(partId);
  }
  effects.refreshCapEligibility();
  topologyFeedback?.refresh();
  // Card MX3c: the edge colour follows the display mode at once (pale steel for Wireframe in Dark). The full edge pass
  // runs only when the colour changes (review m1); render and theme switches always run it.
  if (cadEdgeHex() !== appliedEdgeHex) applyViewportAppearance();
  else viewer.update(true, false);
}

// Card NV1a: the controls set-up after every render (the controls are made again for every model and Rotate style). The
// lab drives the camera (camera-nav.js): the controls stay alive for their target and the arrow-key turns, with
// `enabled = false` so no pointer, wheel or key reaches them. Never disconnect() them: that clears the canvas's
// touch-action (three-cad-viewer bundle 92421). Reverse zoom and Zoom towards are read by the lab's wheel and drag zoom
// (Reverse zoom flips the mouse wheel only, never pinch or drag zoom; UX1's setZoomSpeed(-1) flipped all three). Card
// NV1b: touch is the lab's too (NV1a's touch bridge is gone), so the controls take no input at all; after a Rotate style
// switch rebuilds them this runs again, and the canvas keeps `touch-action: none` so the browser never pans or zooms the
// page under a finger. The trackball moves only while dragged (no drift).
function applyNavigationPreferences() {
  if (!viewer.ready) return;
  const controls = viewer.controls?.controls;
  if (!controls) return;
  if (controls.enabled !== false) controls.enabled = false;
  if ('staticMoving' in controls) controls.staticMoving = true;
  const canvas = viewer.getCanvas?.();
  if (canvas?.style && canvas.style.touchAction !== 'none') canvas.style.touchAction = 'none';
}

// Card MX3c: the CAD edge colour for the current display mode and theme, as the viewer's number, and the last one the
// edge pass applied (null for a new model).
function cadEdgeHex() { return parseInt(cadEdgeColour({displayMode: preferences.displayMode, theme}).slice(1), 16); }
let appliedEdgeHex = null;

function applyViewportAppearance() {
  if (!viewer.ready) return;
  // Keep CAD boundaries crisp in both shell themes. Supplying the intended
  // colour at render time handles the initial frame; this also restores it
  // after native tools have temporarily changed an edge material.
  // Card MX3c: the colour follows the display mode and the theme (line-look.js cadEdgeColour): pale steel for Wireframe
  // in Dark, the ink otherwise. It runs after a render, a theme switch and a display mode switch (applyDisplayMode).
  const edgeHex = cadEdgeHex();
  appliedEdgeHex = edgeHex;
  viewer.setEdgeColor(edgeHex, false);
  const groups = Object.values(viewer.nestedGroup.groups);
  seedObjectGroupSelectionState(groups);
  for (const group of groups) {
    if (!group?.edgeMaterial || group.edgeMaterial.vertexColors) continue;
    // The viewer restores an edge material from edge_color (setBlackEdges(false)), so it is kept in step (MX3c). An
    // edge-only group's own highlight restore reads originalColor: unused by the lab today (hover, selection and Measure
    // go through the shader highlight), kept in step so it never brings the ink back (review m4).
    group.edge_color = edgeHex;
    if (!group.front && group.originalColor?.setHex) group.originalColor.setHex(edgeHex);
    // A see-through part keeps its see-through edge colour (card H1; MX3c: ink in Light, pale steel in Dark) and gets
    // this mode's colour back when see-through ends.
    setSeeThroughOwnEdgeColour(group, edgeHex);
    // A LineMaterial's colour is a uniform: no program update (review m1).
    group.edgeMaterial.color.set(seeThroughEdgeColour(group) ?? edgeHex);
  }
  viewer.update(true, false);
}

// Card UX1 (13A): the theme choice is Light, Dark or System, set in Settings (the one home); System follows the system's
// dark setting live. Everything drawn takes the resolved theme.
function applyTheme(value = themeChoice, persist = true) {
  themeChoice = normalizeTheme(value);
  theme = resolveTheme(themeChoice, DARK_QUERY?.matches);
  // Card L5 (14.4): the viewer never writes the page's theme. A choice made here (the lab's Theme row, setTheme) goes to
  // the host's theme service first, which stores it and paints the page (the lab page's: the dark class on <html>), so
  // everything below reads the new colours.
  if (persist) services.theme.choose?.(themeChoice);
  syncSettings();
  syncViewerTheme(viewer, theme);
  setSeeThroughTheme(theme);
  // Card H1: the highlight lines and the viewer's own hover colour follow the theme (materials swap, geometry stays).
  highlightLook.setTheme(theme);
  capLook.setTheme(theme);
  annotate?.themeChanged();
  syncCapLook();
  applyHighlightColours();
  applyViewportAppearance();
  viewCube?.setTheme(theme);
  effects.refreshCapEligibility();
  measurement?.updateAnnotation();
  emit('theme', {choice: themeChoice, theme});
}
// Card L5 (14.4): the host's theme changing (the lab page's: the system's dark setting while System is chosen, another
// tab's choice) reaches the viewer through services.theme; the viewer lets go of it when disposed.
lifecycle.onDispose(services.theme.subscribe(resolved => {
  const choice = services.theme.choice?.() ?? resolved;
  if (resolved !== theme || choice !== themeChoice) applyTheme(choice, false);
}));

// Comments is the stand-in issue list (compose box and pins). Its button is the pill's Place Pin (card U3), which the
// pill itself shows pressed (pill.js), so the row loop below has no button for it.
const INSPECTORS = ['measure', 'comments', 'section', 'explode', 'appearance', 'properties'];
// Card K1 (plan review conflict 18, Plan review settled 9): the armed tools are Measure and Place Pin ('comments'); the
// other five are dropdowns the row opens, which arm nothing. `mode` holds only an armed tool.
const ARMED_TOOLS = ['measure', 'comments'];
const DROPDOWN_TOOLS = INSPECTORS.filter(name => !ARMED_TOOLS.includes(name));
// The header's mode line: the armed tool, else the open tool dropdown.
const headerMode = () => mode || (DROPDOWN_TOOLS.includes(toolRow?.openKey) ? toolRow.openKey : null);
// Card UX2: only the Section and Explode main halves show pressed here (card UX3 took View out); Measure lives in the
// pill (pill.js), and Display and Properties are icons that open menus (row.js shows them open or lit).
const inspectorButton = name => ['section', 'explode'].includes(name) ? document.querySelector(`#tool-${name}`) : null;

function cameraSnapshot() {
  if (!viewer.ready) return null;
  // The up carries a roll (card NV1a) through Undo, Reset and Persp./Ortho (UX5-AS1-NV1a stack-top review, Minor 4).
  return {position: viewer.getCameraPosition(), target: viewer.getCameraTarget(), zoom: viewer.getCameraZoom(), up: viewer.camera?.getCamera?.()?.up?.toArray?.() || null, ortho};
}

// Undo, Redo and Reset put the camera back (they jump, 11A: a running glide stops first): the projection, the up with its
// roll, the target, the position and the zoom. Card 2.56: a model loaded with a host's camera starts here too.
function applyCameraSnapshot(camera) {
  viewGlide?.cancel();
  ortho = camera.ortho;
  viewer.setOrtho(ortho, false);
  syncViewPill();
  if (camera.up) cameraNav.setUp(camera.up);
  viewer.setCameraTarget(camera.target, false);
  viewer.setCameraPosition(camera.position, false, false);
  // A perspective camera loaded with no zoom keeps its distance (load-camera.js); Undo's snapshots always carry one.
  if (Number.isFinite(camera.zoom)) viewer.setCameraZoom(camera.zoom, false);
}

function closeCandidates() {
  if (contextMenu.open) contextMenu.close({focus: false});
  endSelectOther();
}

// Select Other's candidates end (its submenu or the menu closed): their list, preview and camera watch go (code review 10).
function endSelectOther() {
  selection.closeCandidates();
  topologyFeedback?.setCandidate(null);
  candidateCamera = null;
  document.querySelector('#candidate-preview').hidden = true;
}
// A part's component, for Select Other under Component (one row per component, code review 6).
const partComponentId = partId => assembly.partToComponent.get(partId) || partId;

function previewCandidate(item) {
  selection.previewCandidate(item?.entity || null);
  topologyFeedback?.setCandidate(item);
  const marker = document.querySelector('#candidate-preview');
  if (!item) scheduleHover();
  if (!item?.point || !viewer.ready) { marker.hidden = true; return; }
  marker.textContent = item.label;
  const point = new window.THREE.Vector3(...item.point).project(viewer.camera.getCamera());
  const canvasRect = viewer.getCanvas().getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();
  marker.style.left = `${canvasRect.left - stageRect.left + (point.x + 1) * canvasRect.width / 2}px`;
  marker.style.top = `${canvasRect.top - stageRect.top + (1 - point.y) * canvasRect.height / 2}px`;
  marker.hidden = point.z < -1 || point.z > 1;
  // The label never peeks out from under or beside the menus (card U5, TODO 15): it shows only where it clears both.
  if (!marker.hidden) {
    const label = marker.getBoundingClientRect();
    const layers = [document.querySelector('#selection-context-menu'), contextMenu.submenu].filter(layer => layer && !layer.hidden);
    if (layers.some(layer => rectsOverlap(label, layer.getBoundingClientRect(), 4))) marker.hidden = true;
  }
}

const rectsOverlap = (a, b, pad = 0) => a.left < b.right + pad && b.left < a.right + pad && a.top < b.bottom + pad && b.top < a.bottom + pad;

// While global see-through is on, pick-through is forced on (card F2b change 5, BEHAVIOUR 1.3): see-through parts
// never make a spot unpickable, and a click passes through to the inner part behind (see-through.js passThroughHits).
const pickTransparent = () => seeThrough.global || preferences.transparentPicking;
// The opacity picking sees: a see-through part counts as see-through.
const partPickOpacity = partId => partSeeThrough(partId) ? Math.min(partOpacity(partId), SEE_THROUGH_OPACITY) : partOpacity(partId);

function originalHits(clientX, clientY, filter = 'auto', radius = 6) {
  const hits = collectOriginalHits({viewer, payload: currentPayload, clientX, clientY, visibility, section: section.state,
    transparentPicking: pickTransparent(), displayMode: preferences.displayMode, filter, radius});
  return seeThrough.global ? passThroughHits(hits, {seeThrough: partSeeThrough}) : hits;
}

const sameFaceRef = (a,b) => Boolean(a && b && ['generation','partId','kind','index'].every(key => a[key] === b[key]));
// Derived, never stored: the resting selection's face, else Measure's A/B face.
const faceTarget = () => derivedFaceTarget({resting: selection.resting, measureEntities: measurement?.entities || []});

// Which tool's Selection Mode is in force, and any kind a pending pick forces for now.
function toolContext() {
  return activeSelectionTool({sectionPickArmed: selection.sectionPickArmed, framePickKind: measuring ? measurement.framePickKind : null,
    aggregatePickKind: measuring ? measurement.aggregatePickKind : null, measuring, commentArmed: comments.armed});
}
const currentMode = (context = toolContext()) => context.forced || selection.modeFor(context.tool);
const selectedComponentIds = () => selectionComponentIds(selection.resting, assembly.partToComponent);
// Readable names only (card S1, U3 visual finding 2): a STEP name made only of "?" (an exporter that lost a non-ASCII
// name, camera-mount's '??????') or a path falls back: a leaf to its part's name, then "Part"; an assembly to "Assembly",
// as the tree reads it (S1 code review 1).
const componentName = componentId => {
  const node = assembly.byId.get(componentId);
  const leaf = !node?.children?.length;
  return readableName(node?.name) || (leaf ? readableName(partById.get(node?.partIds?.[0])?.name) || 'Part' : 'Assembly');
};
// A part's component with its occurrence ("Bolt M3 (4 of 8)"), from one map per assembly (card P1, the chips' tooltip).
let occurrenceMap = {assembly: null, labels: new Map()};
const partOccurrenceName = partId => {
  if (occurrenceMap.assembly !== assembly) occurrenceMap = {assembly, labels: occurrenceLabels(assembly)};
  return occurrenceMap.labels.get(assembly.partToComponent.get(partId)) || partComponentName(partId);
};
const partComponentName = partId => readableName(assembly.byId.get(assembly.partToComponent.get(partId))?.name) || readableName(partById.get(partId)?.name) || 'Part';
const partOpacity = partId => Math.min(opacityByPart.get(partId) ?? 1, Number(viewer.nestedGroup?.groups?.[partId]?.alpha ?? 1));
const partOffset = partId => viewer.nestedGroup?.groups?.[partId]?.position?.toArray?.() || [0, 0, 0];

// A face picked by Section Pick face or context Normal-to becomes the resting selection.
function selectFace(ref) {
  if (!ref) return;
  selectEntity(ref);
}

function selectEntity(entity, {toggle = false, at = null} = {}) {
  if (!entity) return;
  comments.closeOpenPin({sync: false});
  clearComponentHighlight();
  selection.selectEntity(entity, toggle, at);
  const face = restingFace(selection.resting);
  if (face) void faceTools.preflight(face);
  syncTreeState();
  emit('entityselection', {entities: selection.resting.entities});
}

// `pinId`: the pin menu's "Normal to its face" (card B1). The pin stays open (and See inside with it), so its face is
// never made the selection; the turn goes ahead while that pin is still the open one.
async function normalToFace(ref = faceTarget(), {explicit = false, pinId = null} = {}) {
  if (!loaded || !ref || preferences.displayMode === 'wireframe') { setStatus('Select an original face in a shaded display mode.'); return; }
  if (explicit && !pinId) selectFace(ref);
  const plane = await faceTools.resolve(ref);
  const stillWanted = pinId ? selection.openPinId === pinId : sameFaceRef(faceTarget(), ref);
  if (!plane || !loaded || currentPayload?.bundleId !== ref.generation || !stillWanted) return;
  const pose = normalCameraPose(plane, viewer.getCameraPosition(), viewer.getCameraTarget(), frame);
  if (!pose) { setStatus('Current camera cannot be oriented to this face.'); return; }
  // Card UX3 (11A): Normal to glides. view-cube-axes: with the orientation's up (the Top and Bottom rules on a face square
  // to it).
  glideCamera(() => {
    cameraNav.place(pose);
    viewer.update(true,false);
  });
  syncInspectionUi();
  setStatus('Camera normal to original planar face.');
}

async function useFaceSection(ref = faceTarget()) {
  if (!loaded || !ref || preferences.displayMode === 'wireframe') { setStatus('Select an original face in a shaded display mode.'); return; }
  const plane = await faceTools.resolve(ref);
  if (!plane || !loaded || currentPayload?.bundleId !== ref.generation || !sameFaceRef(faceTarget(),ref)) return;
  section.setFacePlane(plane);
  section.setSourceHidden(ref.partId,visibility.get(ref.partId) === false);
  setStatus('Section plane follows the original oriented face normal.');
}

// A click that passed the cap test (BEHAVIOUR 1.1): with no tool armed it selects and highlights and starts
// nothing; in Measure it sets A, then B (plain clicks, card MX1); forced picks go to their pick. A committed click closes an opened pin.
// `at` is the pointer ({clientX, clientY, hits}) so a resting click records where it landed (BEHAVIOUR 4.2).
function applyCandidate(hit, shift = false, at = null) {
  if (!hit) return;
  comments.closeOpenPin();
  if (selection.sectionPickArmed) {
    selection.disarmSectionPick();
    if (hit.entity.kind === 'face') { selectFace(hit.entity); void useFaceSection(hit.entity); }
    else setStatus('Pick an original face for the section plane.');
    syncInspectionUi();
    return;
  }
  if (measuring && measurement.framePickKind) { measurement.pickFrameEntity(measurement.framePickPoints ? pointPickFor(hit) || hit.entity : hit.entity); return; }
  if (measuring && measurement.aggregatePickKind) { measurement.pickAggregateEntity(hit.entity); return; }
  const context = toolContext();
  const rule = clickRule(context.tool, currentMode(context), context.forced);
  if (rule.target === 'component') {
    const componentId = assembly.partToComponent.get(hit.entity.partId);
    if (componentId) selectComponent(componentId, {toggle: shift, anchor: comments.componentClickAnchor(hit, at?.hits || [])});
    return;
  }
  if (rule.target === 'entity') { selectEntity(hit.entity, {toggle: shift, at: comments.restingClickPoint(hit, at)}); return; }
  // Point to point (card F3): the click picks the point the hover showed. Off, the entity as before.
  measurement.pickEntity(measurement.pointPicks ? pointPickFor(hit) || hit.entity : hit.entity);
  // Card MX1: where A was clicked (assembled), for the running distance and the trace line.
  const offset = partOffset(hit.entity.partId);
  measureCursor.notePick(hit.pointRef?.point || (Array.isArray(hit.point) ? hit.point.map((value, index) => value - offset[index]) : null));
  syncInspectionUi();
}

// A point pick for a click: the hover's point, else (no hover was read: the CPU hit path, Select Other) the spot on the
// face or edge under the cursor, or the vertex. The service projects it onto the true geometry.
function pointPickFor(hit) {
  return hit?.pointRef || pointRefFromHit(hit, partOffset(hit?.entity?.partId));
}

// The origin slot with Point to point on takes exact points only: a click on the model with none under it says so.
const originPointsArmed = () => measuring && measurement.framePickPoints;

// The cap under a screen point in front of `tFirst` (the first eligible hit), or null.
function capParts() {
  if (!loaded || !section?.hasCuts || preferences.displayMode === 'wireframe' || !currentPayload) return [];
  // See-through parts draw no caps, so a click is never a cap click there (card F2b correction); the rest as before.
  return currentPayload.shapes.parts.filter(part => capEligible(part) && visibility.get(part.id) !== false && !partSeeThrough(part.id)
    && (preferences.transparentPicking || partOpacity(part.id) >= 1))
    .map(part => ({id: part.id, positions: part.shape?.vertices || [], triangles: part.shape?.triangles || [], bounds: partBounds.get(part.id), offset: partOffset(part.id)}));
}

function capAt(clientX, clientY, tFirst = Infinity) {
  const parts = capParts();
  if (!parts.length) return null;
  const ray = viewportRay({viewer, clientX, clientY});
  return ray ? findCapHit({ray, section: section.state, tFirst, parts}) : null;
}

// Is a cut surface (cap) between the camera and a pin's drawn point (card F2b change 2)? The same cap test as a
// click, along the ray from the camera to the point, stopping at the point. Occlusion ignores see-through parts (card
// F2b change 5), so their caps never hide a pin either. One tester serves a whole pass: the cut solids, the cut and the
// camera are read once (card F2b correction). While the view moves, a pass costing more than CAP_MOVING_BUDGET
// triangle tests is skipped (null): big cut solids wait for the view to settle. `camera` overrides the viewer's own
// ({position, direction, orthographic}), for a camera a pin is about to fly to.
const CAP_MOVING_BUDGET = 300000;
function pinCapTester({moving = false, pins = 1, camera = null} = {}) {
  if (!loaded || !section?.hasCuts || !viewer.ready) return null;
  const parts = capParts().filter(part => partPickOpacity(part.id) >= 1);
  if (!parts.length) return () => false;
  const triangles = parts.reduce((sum, part) => sum + part.triangles.length / 3, 0);
  if (moving && triangles * Math.max(1, pins) > CAP_MOVING_BUDGET) return null;
  const own = viewer.camera.getCamera();
  const view = camera || {position: own.position.toArray(), direction: own.getWorldDirection(new window.THREE.Vector3()).toArray(),
    orthographic: Boolean(own.isOrthographicCamera)};
  const cuts = section.state;
  return world => Array.isArray(world) && pointBehindCap(world, view, {section: cuts, parts});
}

// A History record made on a cut surface (card MX2, gap 16): a click or Enter on its row puts its cut back when the current
// cut differs, as one Undo step (Undo puts the current cut back). The explode amount stays.
function restoreCutForRecord(cut) {
  if (!loaded || !cutsDiffer(cut, section.hasCuts ? section.state : null)) return false;
  const next = mergeSavedCut(section.state, cut);
  if (!next) return false;
  // One Undo step, as opening a pin brings back its cut (applyPinReveal).
  applyPinReveal({cut}, {
    setCut: () => {
      section.setState(next);
      if (next.sourceMode === 'face' && next.face?.ref) section.setSourceHidden(next.face.ref.partId, visibility.get(next.face.ref.partId) === false);
      syncTreeState();
    },
    record: () => recordInspectionChange(),
  });
  topologyFeedback?.refresh();
  emit('cutrestored', {source: 'history'});
  return true;
}

// Opening a pin brings back what it needs (card F2b, Q3 and Q5) as one Undo step: its hidden solids, and its saved cut
// when that differs from the current one. The explode amount stays.
function revealForPin(plan) {
  if (!loaded) return false;
  return applyPinReveal(plan, {
    showParts: partIds => { for (const partId of partIds) setPartVisibility(partId, true); },
    setCut: cut => {
      const next = mergeSavedCut(section.state, cut);
      if (!next) return;
      section.setState(next);
      if (next.sourceMode === 'face' && next.face?.ref) section.setSourceHidden(next.face.ref.partId, visibility.get(next.face.ref.partId) === false);
    },
    record: () => {
      if (!plan.cut && !section.reapply()) viewer.update(true, false);
      syncTreeState();
      recordInspectionChange();
      topologyFeedback?.refresh();
    },
  });
}

// What the right-click menu's items act on under the cursor, read from the same GPU hover a left click commits (F2a
// correction 7), so an item never reaches a hidden or occluded entity: the part (Hide, Isolate, Fit), the face (Normal
// to), Measure's entity with Measure's setting and Comment's target with Comment's setting. An entry is null when no
// hover can be read there (the CPU hits then decide, as before); its `target` is null when nothing is under the cursor.
// Read at the menu's point, then the shared pointer is put back (main.js sweep, Minor 9); a query never moves the orbit
// pivot's face hover.
function menuHovers(clientX, clientY) {
  const resting = {tool: 'none', forced: null};
  const read = (context, mode = null) => computeHover({context, mode, ignoreMenu: true, query: true});
  const measureMode = selection.modeFor('measure');
  return readAtPoint(pointer, {x: clientX, y: clientY}, () => ({
    part: read(resting, 'component'),
    face: read(resting, 'face'),
    measure: read({tool: 'measure', forced: null}, measureMode === 'component' ? 'auto' : null),
    comment: read({tool: 'comment', forced: null}),
  }));
}

// The part a right-click on the model acts on when the pick rule would pass through it (a translucent part with Pick
// see-through parts off): openStageMenu lights that part for the menu instead of the one behind it.
let menuDrawnPart = null;
function drawnPartUnder(clientX, clientY) {
  if (seeThrough.global || !currentPayload) return null;
  // Card TX1 item 10: the drawn pixel first (the GPU id buffer, as the left click reads it), so both clicks name the same
  // part on exactly coincident faces; the CPU hits only when the pixel gives no drawn part.
  // Review M2: by the left click's usable rule (drawnPixelPart): no face pick in wireframe, no hit the cut removed.
  const wireframe = preferences.displayMode === 'wireframe';
  let drawnPartId = null;
  if (viewer.ready && viewer.idPicker && !wireframe) {
    const rect = viewer.getCanvas().getBoundingClientRect();
    const hit = createIdPick(viewer, {generation: currentPayload.generation, x: clientX - rect.left, y: clientY - rect.top}).pick({topoFilter: ['face'], windowSize: 1});
    drawnPartId = drawnPixelPart({hit, wireframe, passesCuts: point => pointPassesCuts(point, section.state)});
  }
  const hits = () => collectOriginalHits({viewer, payload: currentPayload, clientX, clientY, visibility, section: section.state,
    transparentPicking: true, displayMode: preferences.displayMode, filter: 'auto'});
  return rightClickPart({drawnPartId, hits, opacityOf: partPickOpacity, shown: partId => visibility.get(partId) !== false});
}

// The right-click menus by place (card B1; BEHAVIOUR 8b): on geometry, today's menu; on empty ground (and a cap, and the
// keyboard menu key), the view commands plus the selection's actions; on a pin, the pin menu (showPinMenu).
function openContextMenu(clientX, clientY, focusTarget = stage, source = 'pointer') {
  if (!loaded) return;
  let hits = source === 'keyboard' ? [] : originalHits(clientX, clientY);
  const onCap = source !== 'keyboard' && Boolean(capAt(clientX, clientY, hits[0]?.depth ?? Infinity));
  if (onCap) { hits = []; setStatus(CAP_NOTICE); }
  const under = source === 'keyboard' || onCap ? null : menuHovers(clientX, clientY);
  const pickedPartId = under?.part ? under.part.target?.partId || null : hits[0]?.entity.partId || null;
  // Card UX4 (coordinator ruling): the menu targets the nearest drawn part under the pointer, even a translucent one the
  // pick rule passes through (Pick see-through parts off); global see-through (T) keeps its pass-through.
  const drawnPartId = source === 'keyboard' || onCap ? null : drawnPartUnder(clientX, clientY);
  const targetPartId = drawnPartId || pickedPartId;
  menuDrawnPart = drawnPartId && drawnPartId !== pickedPartId ? drawnPartId : null;
  const measureMode = selection.modeFor('measure');
  const measureEntity = under?.measure ? under.measure.target?.entity || null
    : preferredCandidate(hits, {filter: measureMode === 'component' ? 'auto' : measureMode, topology: true})?.entity || null;
  const commentUnder = under?.comment ? Boolean(under.comment.target) : hits.length > 0;
  if (menuPlace({keyboard: source === 'keyboard', onCap, partUnder: Boolean(targetPartId), measureUnder: Boolean(measureEntity), commentUnder}) === 'ground') {
    openGroundMenu(clientX, clientY, focusTarget);
    return;
  }
  const current = currentMode();
  // Select Other keeps the full depth list under the cursor.
  const candidateHits = current === 'auto' || current === 'component' ? hits : hits.filter(hit => hit.entity.kind === current);
  const targetId = targetPartId ? assembly.partToComponent.get(targetPartId) : null;
  const componentIds = contextComponentIds(selectedComponentIds(), targetId, source);
  const onSelection = sameIds(componentIds, selectedComponentIds());
  const partIds = selectedPartIds(assembly, componentIds);
  const visiblePartIds = partIds.filter(id => visibility.get(id) !== false);
  const hiddenPartIds = partIds.filter(id => visibility.get(id) === false);
  const faceUnder = under?.face ? (under.face.target?.entity?.kind === 'face' ? under.face.target.entity : null)
    : hits.find(hit => hit.entity.kind === 'face')?.entity || null;
  // Normal to: the face under the pointer, else the selection's one planar face (R3-14).
  const faceRef = faceUnder || faceTarget();
  const wireframe = preferences.displayMode === 'wireframe';
  // With Point to point on (Measure open), the item picks the point the hover shows there (card F3).
  const measurePick = under?.measure?.target?.pointRef || measureEntity;
  const seed = measureEntity ? [] : measureSeed(selection.resting);
  const items = geometryMenuItems({
    // Wave 3 visual call 2: the right-clicked (drawn) part's name as the header, occurrence included, as its tree row reads.
    title: targetPartId ? partOccurrenceName(targetPartId) : '',
    measureEnabled: Boolean(measureEntity) || seed.length > 0,
    // Comment on the target under the cursor with Comment's own setting, else the selection (F2a correction 12): the
    // same hover and snap a Comment click there would place.
    comment: comments.contextMenuItem({hits, clientX, clientY, source, hover: under ? under.comment : undefined}),
    visibleCount: visiblePartIds.length, partCount: partIds.length, isolated: Boolean(isolateSnapshot),
    normal: normalToState({faceRef, wireframe, eligibility: faceTools.eligibility(faceRef)}),
    // The count Select Other's row shows is its submenu's (card U5): the stack without repeats, one row per part under Component.
    candidateCount: selectOtherRows(orderCandidates(candidateHits), {component: current === 'component', componentOf: partComponentId}).length, anyHidden: [...visibility.values()].some(shown => !shown), hiddenCount: hiddenPartIds.length,
    // Card UX4: the opacity group acts on the same parts: the selection (selectedParts, features' parts included) when
    // the right-clicked part is in it, else that part.
    percents: partIds.map(partPercent),
    // Card AS1 item 7: Select part steps up from the feature under the pointer to its part; not in Component mode, where
    // the click already takes the part.
    selectPart: Boolean(targetId) && current !== 'component',
    onePart,
  });
  // Move spot lives in the pin menu and the opened pin's row now (card B1), not here.
  const actions = items.map(action => ({...action, hits: action.id === 'select-other' ? candidateHits : hits, faceRef, measureEntity: measurePick,
    partIds, hiddenPartIds, seed, clientX, clientY, focusTarget, onSelection, selectComponentIds: targetId ? [targetId] : [],
    ...(isOpacityRow(action) ? {read: () => opacityViewFor(partIds)} : {})}));
  showMenu(actions, {x: clientX, y: clientY, focusTarget});
}

// Empty ground (3J-d, "Adopt, plus selection"): Fit all, Default view, Show all, Zoom to selection and Normal to (card
// UX3 took Home and Standard views out); with something selected, Measure, Comment, Hide and Isolate acting on the selection (BEHAVIOUR 1.1).
function openGroundMenu(clientX, clientY, focusTarget = stage) {
  const resting = selection.resting;
  const partIds = selectedParts();
  const visiblePartIds = partIds.filter(id => visibility.get(id) !== false);
  const hiddenPartIds = partIds.filter(id => visibility.get(id) === false);
  const faceRef = faceTarget();
  const seed = measureSeed(resting);
  const canFit = [...visibility].some(([id, shown]) => shown && partById.get(id)?.shape?.vertices?.length);
  const items = groundMenuItems({
    canFit,
    anyHidden: [...visibility.values()].some(shown => !shown),
    normal: normalToState({faceRef, wireframe: preferences.displayMode === 'wireframe', eligibility: faceTools.eligibility(faceRef)}),
    selection: hasRestingSelection(resting) ? {visibleCount: visiblePartIds.length, hiddenCount: hiddenPartIds.length, measureSeedCount: seed.length,
      // Comment with nothing under the pointer: the selection's one target, as select first (BEHAVIOUR 4.2).
      comment: comments.contextMenuItem({hits: [], clientX, clientY, source: 'ground'}), isolated: Boolean(isolateSnapshot),
      // Card AS1: with features selected, Select part steps up to their parts (the keyboard menu's way there).
      selectPart: resting.entities.length > 0 && currentMode() !== 'component'} : null,
    onePart,
  });
  const selectComponentIds = selectedComponentIds();
  const actions = items.map(action => ({...action, hits: [], faceRef, measureEntity: null, partIds, hiddenPartIds, seed, clientX, clientY, focusTarget,
    onSelection: true, selectComponentIds}));
  showMenu(actions, {x: clientX, y: clientY, focusTarget});
}

// Menu C (card PN1): comment-controller lights the pin, then calls this. The issue does not open. Its rows act on the pin:
// Open issue (Enter) opens and turns to it; Move spot, Reset head, See inside and Hide this pin.
function showPinMenu(pinId, point) {
  const facts = comments.pinMenuFacts(pinId);
  if (!facts || !loaded) return;
  const items = pinMenuItems(facts);
  const x = Number.isFinite(point?.x) ? point.x : pointer.x, y = Number.isFinite(point?.y) ? point.y : pointer.y;
  const actions = items.map(action => ({...action, pinId, clientX: x, clientY: y, focusTarget: stage}));
  // No geometry stays highlighted for the menu: the lit pin shows what the menu is for.
  menuTarget = null;
  applyHover(null);
  // Beside the head, clear of the head and its foot, flipping near the edges (card U5, 1S-b; checkpoint 2 defect 4).
  const place = pinPlace(pinId, {x, y});
  showMenu(actions, {x, y, focusTarget: stage, place});
  requestAnimationFrame(() => { if (contextMenu.open && document.querySelector('#selection-context-menu').getAttribute('aria-label') === items[0]?.label) contextMenu.position(place); });
}

// Where the pin menu opens for a pin: beside its head and foot (pinMenuPlacement), else at the point.
function pinPlace(pinId, point) {
  return size => {
    const head = [...document.querySelectorAll('.pin-marker')].find(marker => marker.dataset.pinId === pinId);
    const rect = head?.getBoundingClientRect();
    const viewport = {width: innerWidth, height: innerHeight};
    const pill = document.querySelector('#pill');
    const avoid = pill && pill.offsetParent ? [pill.getBoundingClientRect()] : [];
    if (!rect || !(rect.width > 0)) return menuPlacement({x: point.x, y: point.y, menu: size, viewport, avoid});
    const foot = comments.overlayState.markers?.find(marker => marker?.id === pinId)?.anchor || null;
    return pinMenuPlacement({head: rect, foot, menu: size, viewport, avoid});
  };
}

// Show a menu, then settle Normal to once its face has been checked (a planar face needs the service's descriptor).
function showMenu(actions, {x, y, focusTarget, place = null}) {
  if (!hostCanCreateIssue()) actions = actions.map(action => ['comment', 'annotation-issue'].includes(action.id)
    ? {...action, enabled: false, reason: NO_ISSUE_CREATE_RIGHTS} : action);
  // Only the tree's row menu says where it was placed (showTreeMenu sets it after this); every other menu starts clean.
  delete document.querySelector('#selection-context-menu').dataset.place;
  // attach-cad-index-after-view (design Decision 7): while a view is on screen every item that needs the index (Measure,
  // Place Pin, Normal to, Properties) is drawn dimmed with the one reason and does not run; the Normal to preflight below
  // is skipped, since its answer would overwrite the reason.
  if (indexing !== null) {
    contextMenu.show(actions.map(action => (Object.hasOwn(INDEXING_MENU_ITEMS, action.id ?? '')
      ? {...action, enabled: false, reason: indexingWhy(INDEXING_MENU_ITEMS[action.id])} : action)), {x, y, focusTarget, place});
    return;
  }
  contextMenu.show(actions, {x, y, focusTarget, place});
  const normalAction = actions.find(action => action.id === 'normal-to');
  const faceRef = normalAction?.faceRef;
  if (!faceRef || preferences.displayMode === 'wireframe') return;
  const normalButton = document.querySelector('#selection-context-menu [data-action="normal-to"]');
  void faceTools.preflight(faceRef).then(result => {
    if (!contextMenu.open || !normalButton?.isConnected || !currentPayload || currentPayload.bundleId !== faceRef.generation) return;
    if (normalAction.enabled === result.enabled && normalAction.reason === result.reason) return;
    normalAction.enabled = result.enabled;
    normalAction.reason = result.reason;
    // The row is drawn again with its reason line (card U5); the menu keeps its place unless it no longer fits.
    contextMenu.updateItem(normalAction);
  });
}

function handleContextAction(item, modifiers = {}) {
  if (item.id === 'measure') {
    // Measure would replace Comments with a pin draft open: ask first (F2a ruling 2B).
    if (mode !== 'measure' && comments.guardPanelSwitch(() => handleContextAction(item))) return;
    if (mode !== 'measure') setInspector('measure');
    if (!measuring) return;
    // Under the cursor with Measure's own setting (read when the menu opened), else the selection.
    seedMeasurement(item.measureEntity ? [item.measureEntity] : item.seed);
    syncInspectionUi();
  } else if (item.id === 'comment') comments.runContextItem(item);
  // Menu C (card PN1).
  else if (item.id === 'open-issue') comments.openFromMenu(item.pinId);
  // GT1a: the item menu's rows.
  else if (item.id === 'annotation-edit') gdt.edit(item.annotationId);
  else if (item.id === 'annotation-issue') gdt.raiseIssue(item.annotationId);
  else if (item.id === 'annotation-open-issues') openCalloutIssues(item.annotationId, {point: {x: item.clientX, y: item.clientY}}); // Card 2.46 (call 11): as the mark
  else if (item.id === 'callout-issue') openListedIssue(item); // Card 2.47: a row of the mark's list
  else if (item.id === 'annotation-move-anchor') gdt.startAnchorMove(item.annotationId); // Card 2.51
  else if (item.id === 'annotation-reset') gdt.resetPosition(item.annotationId);
  else if (item.id === 'annotation-leader-end') gdt.setLeaderEnd(item.annotationId, item.value); // Card 2.52
  else if (item.id === 'annotation-copy') gdt.copy(item.annotationId);
  else if (item.id === 'annotation-delete') gdt.remove(item.annotationId);
  else if (item.id === 'move-spot') comments.startMove(item.pinId);
  else if (item.id === 'reset-head') comments.resetHead(item.pinId);
  else if (item.id === 'see-inside') comments.toggleSeeInside(item.pinId);
  else if (item.id === 'hide-pin') comments.hidePin(item.pinId);
  else if (item.id === 'remove-pin') comments.removeFromHost(item.pinId);
  else if (item.id === 'show') setPartsVisibility(item.hiddenPartIds, true);
  else if (item.id === 'hide') hideParts(item.partIds);
  else if (item.id === 'isolate') toggleIsolate(item.partIds);
  // Card AS1: on the selection, Fit selection frames its features (fitSelected); a tree row or a part outside the
  // selection frames that part.
  else if (item.id === 'zoom-selection') { if (item.onSelection) fitSelected(); else fitPartIds(item.partIds); }
  // Card AS1 item 7: the part that owns the right-clicked feature (or, from the ground menu, the selected features'
  // parts); Shift on the row adds.
  else if (item.id === 'select-part') selectParts(item.selectComponentIds || [], {add: Boolean(modifiers.shiftKey)});
  // Card UX4: the menu row stays open; its field and slider follow (context-menu.js refreshOpacity).
  else if (item.id === 'make-transparent') makeTransparent(item.partIds);
  else if (item.id === 'properties') {
    // The tree row's Properties (card U2): the Properties panel, scoped to the row just selected. It stays open if it is.
    // Opening it arms and ends no tool (card K1).
    toolRow?.open('properties');
  }
  else if (item.id === 'normal-to') void normalToFace(item.faceRef, item.pinId ? {pinId: item.pinId} : {explicit: true});
  else if (item.id === 'show-all') showAllParts();
  else if (item.id === 'fit-all') fitPartIds([...visibility.keys()]);
  // Card UX3: Default view replaces Home; Standard views went with Space's views menu.
  else if (item.id === 'view-default') defaultView();
  else if (item.id === 'candidate') applyCandidate(item, false);
  // view-cube-axes G5b: Cube Settings. Up axis takes its default Front; Front keeps Up; both are saved for everyone on the
  // file (changeOrientation). The switches and Size are the person's own settings; Projection keeps the menu open.
  else if (item.id === 'cube-up-axis') changeOrientation({up: item.value, front: DEFAULT_FRONT[item.value]});
  else if (item.id === 'cube-front-axis') changeOrientation({up: orientation.up, front: item.value});
  else if (item.id === 'cube-reset-orientation') changeOrientation(DEFAULT_ORIENTATION);
  else if (item.id === 'cube-arrows') setSetting('cubeArrows', !preferences.cubeArrows);
  else if (item.id === 'cube-axes') setSetting('cubeAxes', !preferences.cubeAxes);
  else if (item.id === 'cube-projection') { if ((item.value === 'ortho') !== ortho) toggleProjection(); }
}

// view-cube-axes G5b (design.md 3, Menu; spec view-cube "The cube's area", "Cube Settings"): Cube Settings, from a
// right-click release in the cube's box, a Mac Ctrl+click, a touch long-press (view-cube.js onMenu) or the menu key while
// the pointer rests over the box; at the pointer, or as the bottom sheet on a phone (760 px and under). Escape gives focus
// back to where it was when the press began. `cubeMenu` holds its rows while it is open.
let cubeMenu = null;
// A Size the slider shows before it is saved (fitCube draws it; the stage's resizes keep it), else null.
let cubeSizeShown = null;
// Up axis, Front and Reset up and front: editable, or why not (the person cannot edit the file; the orientation failed to
// load; nothing yet while it is still on its way).
function cubeOrientationState() {
  if (orientationEditable()) return {editable: true, reason: ''};
  if (!orientationKnown) return {editable: false, reason: ''};
  return {editable: false, reason: hostCanEdit() ? CUBE_MENU_REASONS.unknown : CUBE_MENU_REASONS.viewOnly};
}
function cubeMenuRows() {
  const canFit = loaded && [...visibility].some(([id, shown]) => shown && partById.get(id)?.shape?.vertices?.length);
  return cubeMenuItems({orientation, ...cubeOrientationState(), arrows: preferences.cubeArrows, axes: preferences.cubeAxes, size: preferences.cubeSize,
    cap: () => cubeFit?.cap ?? Infinity, ortho, canFit, phone: Boolean(PHONE_QUERY?.matches)});
}
function openCubeMenu({x, y, focus = null} = {}) {
  if (lifecycle.disposed) return;
  closeCandidates();
  tooltips?.hide?.();
  const items = cubeMenuRows();
  // An earlier menu's close runs first (show closes it), so `cubeMenu` is set after.
  const phone = Boolean(PHONE_QUERY?.matches);
  delete document.querySelector('#selection-context-menu').dataset.place;
  contextMenu.show(items, {x, y, focusTarget: focus || document.activeElement || stage, ...(phone ? {sheet: () => stage.getBoundingClientRect()} : {})});
  cubeMenu = {items};
}
// The Size slider: each value shows at once (the cube, its arrows and X Y Z scale together); the release, a key step, Reset or
// a double-click saves it as the person's setting.
function onCubeSize({phase, item, value}) {
  if (item?.id !== 'cube-size' || !Number.isFinite(value)) return;
  if (phase === 'input') { cubeSizeShown = value; fitCube(); return; }
  if (phase !== 'commit') return;
  cubeSizeShown = null;
  if (value === preferences.cubeSize) fitCube(); else setSetting('cubeSize', value);
}
// The Size value in an open Cube Settings, once the cube is drawn: the cap moves with the stage and the cube itself (the
// bottom slot follows the box), so "150% (fits at 145%)" is written again from the cap just found.
function paintCubeSize() {
  if (!cubeMenu || !contextMenu.open) return;
  const item = cubeMenu.items.find(entry => entry.id === 'cube-size');
  const block = document.querySelector('#selection-context-menu [data-action="cube-size"]');
  if (!item || !block) return;
  const text = item.text(cubeSizeShown ?? preferences.cubeSize);
  const value = block.querySelector('.context-block-value');
  if (value && value.textContent !== text) value.textContent = text;
  block.querySelector('.context-block-range')?.setAttribute('aria-valuetext', text);
}
// An orientation that changed while Cube Settings is open (another person's, at rest): its rows draw again, an open list
// closes (its rows would be stale).
function refreshCubeMenu() {
  if (!cubeMenu || !contextMenu.open) return;
  const next = cubeMenuRows();
  for (const id of ['cube-up', 'cube-front', 'cube-reset-orientation']) {
    const shown = cubeMenu.items.find(entry => entry.id === id);
    const fresh = next.find(entry => entry.id === id);
    if (!shown || !fresh) continue;
    if (['valueText', 'enabled', 'reason'].every(key => shown[key] === fresh[key])) continue;
    if (id !== 'cube-reset-orientation') contextMenu.closeSubmenu();
    for (const key of ['valueText', 'enabled', 'reason']) { if (key in fresh) shown[key] = fresh[key]; else delete shown[key]; }
    contextMenu.updateItem(shown);
  }
}

// Select Other's rows (card U5, 1S-a): the stack under the right-click point, nearest first, "Face 3, Bracket" and
// "2 of 3", never an internal path. Under Component, one row per part. Opening it opens the candidates; a camera move
// closes the menu (candidateCamera).
function openSelectOther(item) {
  const hits = selection.openCandidates(item.hits);
  const rows = selectOtherRows(hits, {component: currentMode() === 'component', partName: partComponentName, componentOf: partComponentId});
  candidateCamera = JSON.stringify(cameraSnapshot());
  return {label: 'Select Other', heading: 'Stacked here, nearest first', items: rows};
}

function inspectionSnapshot({includeCamera = false} = {}) {
  const previous = inspection.value;
  return {
    visibility: [...visibility],
    isolateSnapshot: isolateSnapshot ? [...isolateSnapshot] : null,
    section: section?.state || null,
    opacity: [...opacityByPart],
    explode: effects.explodeAmount,
    uniform: document.querySelector('#uniform-colour').checked,
    uniformColour: document.querySelector('#uniform-colour-value').value,
    edgesVisible,
    displayMode: preferences.displayMode,
    axesVisible: document.querySelector('#show-axes').checked,
    selected: includeCamera ? selection.resting.components : previous.selected || [],
    selectedEntities: includeCamera ? selection.resting.entities : previous.selectedEntities || [],
    camera: includeCamera ? cameraSnapshot() : previous.camera || null,
    activeTool: includeCamera ? (measuring ? 'measure' : null) : previous.activeTool || null,
    measurement: includeCamera ? measurement.snapshot() : previous.measurement || null,
    // Card AN1: each pin drawn on since the model opened, with its stroke ids; carried forward like `selected` (the one
    // Undo step per session is recorded at Done with the pin's ids then).
    drawings: previous.drawings || {},
    // GT1a: the GD&T items, read live from the store (every GT1 change is saved and recorded together).
    annotations: gdt ? gdt.inspectionItems() : [],
    // Card 2.10b (CC103): the spots of the host's pins moved since the model opened, carried forward like `drawings`
    // (a pin move is an Undo step only when the host brings its own pins service; the lab page's Undo is as at the freeze).
    ...(previous.pinSpots ? {pinSpots: previous.pinSpots} : {}),
    // Card 2.63 (71.1 B): the kept state of each History record a Keep press changed, carried forward the same way (only a
    // 'keep' step changes it; keep-history.js).
    ...(previous.measureKeeps ? {measureKeeps: previous.measureKeeps} : {}),
  };
}
// Card 2.63: a new model (or a re-render, whose Undo starts again) holds no Keep press: History's ids start again.
function newModelSnapshot() {
  const {measureKeeps: _keeps, ...snapshot} = inspectionSnapshot({includeCamera: true});
  return snapshot;
}

function syncSelectionModeControl() {
  const context = toolContext();
  const control = document.querySelector('#selection-filter');
  const toolName = TOOL_LABELS[context.tool];
  control.value = currentMode(context);
  control.disabled = Boolean(context.forced);
  control.title = context.forced ? `${toolName} picks ${MODE_ONLY_LABELS[context.forced].toLowerCase()} until the pick is done` : `Selection Mode for ${toolName}`;
  control.setAttribute('aria-label', `Selection Mode for ${toolName}`);
  control.dataset.tool = context.tool;
  const label = document.querySelector('#selection-mode-label');
  // The origin with Point to point on takes exact points, not only vertices (card F3): the label says so.
  const originPoints = context.tool === 'framePick' && measuring && measurement.framePickPoints;
  if (originPoints) control.title = 'Frame pick takes a vertex, edge end, circle centre or midpoint until the pick is done';
  label.textContent = originPoints ? 'Exact points only' : modeLabel({mode: selection.modeFor(context.tool), forced: context.forced});
  label.hidden = !label.textContent;
  label.title = label.textContent ? `${toolName}: ${label.textContent.toLowerCase()}` : '';
  const faceOption = control.querySelector('option[value="face"]');
  faceOption.disabled = preferences.displayMode === 'wireframe';
  faceOption.title = faceOption.disabled ? 'Face picking is unavailable in wireframe' : '';
}

// Geometry highlights (card L2, restyled by card H1; highlight-look.js and line-look.js): the bright teal washes and the
// solid highlight lines on the model, and the lit vertex as a mark. They follow explode and cuts; the vertex marks are
// placed after each render.
const SVG_NS = 'http://www.w3.org/2000/svg';
const selectionMarksHost = document.querySelector('#selection-marks');
const highlightLook = createHighlightLook(viewer, {shapeFor: partId => partById.get(partId)?.shape, edgeSegments,
  isShown: partId => visibility.get(partId) !== false, theme});
// Card MX2: a hovered or measured cut face or edge, drawn with the looks of real ones.
const capLook = createCapLook(viewer, {theme});
function syncCapLook() {
  if (!loaded || !viewer.ready) return;
  const items = capPicks.lookItems({hover: topologyFeedback?.hasPreview ? null : hoverTarget, measured: measuredRefs()});
  if (capLook.sync(items)) viewer.update(true, false);
}
// The parts of selected components (the whole-part highlight: a 30% wash and a 2.5 px rim).
const componentSelectedParts = () => selection.resting.components.flatMap(id => assembly.byId.get(id)?.partIds || []);
// The refs Measure lights (the A and B picks, the Total picks and the kept records): their edges and faces take the
// middle teal, and a lit vertex among them the middle teal mark (card H1). Worked out when the committed highlights are
// (syncInspectionUi), not on every hover.
let measuredCache = [];
// Card TX1 item 8: the kept records that went dark when Measure was last turned off (selection-state.js litHistory).
let darkKept = 0;
function collectMeasuredRefs() {
  const generation = currentPayload?.generation;
  const kept = litKeptHistory(measurement.history, {measuring, dark: darkKept}).filter(record => record?.kept && record.generation === generation).flatMap(record => record.entities || []);
  measuredCache = [...measurement.highlightPicks, ...(measurement.aggregateRefs || []), ...kept].filter(ref => ref && ref.kind !== 'point');
  return measuredCache;
}
const measuredRefs = () => measuredCache;
// The hover's rim: a component's parts, or the hovered face.
function hoverLook() {
  if (!hoverTarget || topologyFeedback?.hasPreview) return null;
  // A tree row previews every shown part of that row, an assembly row included (card U2's preview carries them, L2 review
  // finding 3); a hover on the model outlines the leaf component under the pointer.
  if (hoverTarget.kind === 'component') {
    const partIds = Array.isArray(hoverTarget.partIds) ? hoverTarget.partIds : componentPartIds(hoverTarget.partId).partIds;
    return {kind: 'component', partIds: partIds.filter(id => visibility.get(id) !== false)};
  }
  if (hoverTarget.kind === 'entity' && ['face', 'edge'].includes(hoverTarget.entity?.kind)) return {kind: hoverTarget.entity.kind, entity: hoverTarget.entity};
  return null;
}
// The ids the viewer's own hover flag lights: vertex-mark.js nativeHoverIds (L2 correction V3; card UI1: none for a vertex).
function syncHighlightLook() {
  if (!loaded || !viewer.ready) return;
  const components = componentSelectedParts();
  const hover = hoverLook();
  const preview = Boolean(topologyFeedback?.hasPreview);
  const changed = [highlightLook.syncMaterials(components), highlightLook.setHoverWash(hoverWash({hoverKind: hover?.kind, preview})),
    highlightLook.sync({hover, components, committed: topologyFeedback?.litRefs || [], measured: measuredRefs(), preview: topologyFeedback?.previewRefs || []})].some(Boolean);
  if (changed) viewer.update(true, false);
  syncCapLook();
}
// The viewer's own highlight colours (the edges and vertex points it widens under the lab's lines and marks): bright
// teal for selected, the hover orange of the theme for hover (card H1).
function applyHighlightColours() {
  const uniforms = viewer.ready ? viewer.nestedGroup?.highlight?.uniforms : null;
  uniforms?.uHighlightSelectedColor?.value?.set?.(LINE_COLOURS.tealBright);
  uniforms?.uHighlightHoverColor?.value?.set?.(lineLook('edge-hover', {theme}).colour);
}

// A lit vertex (card H1, gap 9; card UI1 item B2, vertex-mark.js): a dot 8 px across in a white rim, bright teal when
// selected and middle teal when picked in Measure. Every lit vertex: the resting selection, Measure picks, an opened pin.
function placeSelectionMarks() {
  if (!selectionMarksHost) return;
  const lit = topologyFeedback?.litRefs || selection.resting.entities;
  const seen = new Set();
  const vertices = loaded && viewer.ready ? lit.filter(entity => entity?.kind === 'vertex' && entity.generation === currentPayload?.generation)
    .filter(entity => { const key = topologyPath(entity); if (seen.has(key)) return false; seen.add(key); return true; }) : [];
  // An <svg> has no `hidden` property, so toggle the attribute.
  // Review m6: the hover dot follows the same lit list at the same moment (a click that lights the hovered vertex drops it).
  placeVertexHoverMark();
  if (!vertices.length) { if (!selectionMarksHost.hasAttribute('hidden')) { selectionMarksHost.replaceChildren(); selectionMarksHost.setAttribute('hidden', ''); } return; }
  const measured = new Set(measuredRefs().filter(ref => ref.kind === 'vertex').map(topologyPath));
  const {project, rect} = makeProjector();
  const stageRect = stage.getBoundingClientRect();
  const cuts = section?.state;
  const marks = [];
  for (const vertex of vertices) {
    const source = vertexPoint(partById.get(vertex.partId)?.shape, vertex.index);
    if (!source || visibility.get(vertex.partId) === false) continue;
    const offset = partOffset(vertex.partId);
    const world = source.map((value, index) => value + offset[index]);
    if (!pointPassesCuts(world, cuts)) continue;
    const screen = project(world);
    if (!screen) continue;
    marks.push(vertexDot(document, {x: rect.left - stageRect.left + screen.x, y: rect.top - stageRect.top + screen.y,
      role: measured.has(topologyPath(vertex)) ? 'measure' : 'selected'}));
  }
  selectionMarksHost.replaceChildren(...marks);
  selectionMarksHost.toggleAttribute('hidden', marks.length === 0);
}

// Card UI1 review m1: whether a vertex's dot is drawn, from the same list and filters placeSelectionMarks uses (the lit
// list of this load, the part shown); an end of a Measure line on that vertex then draws no end dot over it.
function vertexDotShown(ref) {
  return loaded && vertexDotDrawn(ref, topologyFeedback?.litRefs || selection.resting.entities, topologyPath,
    {generation: currentPayload?.generation, isShown: partId => visibility.get(partId) !== false});
}

// Card UI1 item B2: the hovered vertex's orange dot, in place of the viewer's own hover point (nativeHoverIds gives it
// none). Not while the hover snaps (the snap square shows) nor on a vertex already lit (its own dot stays).
const vertexHoverHost = document.querySelector('#vertex-hover-mark');
function placeVertexHoverMark() {
  if (!vertexHoverHost) return;
  const entity = loaded && viewer.ready ? hoverDotVertex(hoverTarget, topologyFeedback?.litRefs || selection.resting.entities, topologyPath,
    {preview: Boolean(topologyFeedback?.hasPreview), generation: currentPayload?.generation}) : null;
  const source = entity && visibility.get(entity.partId) !== false ? vertexPoint(partById.get(entity.partId)?.shape, entity.index) : null;
  const offset = source ? partOffset(entity.partId) : null;
  const {project, rect} = source ? makeProjector() : {};
  const screen = source ? project(source.map((value, index) => value + offset[index])) : null;
  if (!screen) { if (!vertexHoverHost.hasAttribute('hidden')) { vertexHoverHost.replaceChildren(); vertexHoverHost.setAttribute('hidden', ''); } return; }
  const stageRect = stage.getBoundingClientRect();
  vertexHoverHost.replaceChildren(vertexDot(document, {x: rect.left - stageRect.left + screen.x, y: rect.top - stageRect.top + screen.y, role: 'hover'}));
  vertexHoverHost.removeAttribute('hidden');
}

function syncInspectionUi() {
  // A hover pivot belongs to the parts, cut and see-through it was found with (UX5-AS1-NV1a stack-top review, Major 2).
  lastFaceHover = null;
  const face = faceTarget();
  faceTools.select(face);
  if (face) void faceTools.preflight(face);
  const resting = selection.resting;
  // A held B (A refused while B stays, card F3) still counts as a pick: highlighted and counted. MX3a open 3: none in a
  // Total mode (highlightPicks).
  const measurePicks = measurement.highlightPicks;
  topologyFeedback?.syncCommitted(highlightTargets({resting, measureEntities:measurePicks, aggregateRefs:measurement.aggregateRefs,
    history:litKeptHistory(measurement.history, {measuring, dark: darkKept}), generation:currentPayload?.generation, pinRefs: comments.highlightRefs()}));
  // Card MX2: the cut, the tool or the parts may have changed: section profiles follow (asked for once the cut settles).
  capPicks.sync();
  collectMeasuredRefs();
  syncHighlightLook();
  placeSelectionMarks();
  const hasCuts = section?.hasCuts || false;
  const propertyHelpers = properties?.visibleHelpers || {bounds:false,centroid:false};
  document.querySelector('#disable-cuts').hidden = !hasCuts;
  syncSelectionModeControl();
  const selectedVisibleParts = selectedParts().filter(partId => visibility.get(partId) !== false);
  const faceEligibility = faceTools.eligibility(face);
  // Card UX3: the View menu's Normal to row went; the bottom pill's and the view pill's Normal to share its state.
  const faceDead = !faceEligibility.enabled || preferences.displayMode === 'wireframe';
  const faceReason = faceDead ? (preferences.displayMode === 'wireframe' ? 'Face picking is unavailable in wireframe' : faceEligibility.reason) || 'Select an original planar face' : '';
  // attach-cad-index-after-view (design Decision 7): while a view is on screen Normal to and a section from a face wait
  // for the index, each with the one reason; with no view both are '' and every state below is as it was.
  const normalWaits = indexingWhy('normalTo'), faceSectionWaits = indexingWhy('faceSection');
  const normalDead = faceDead || Boolean(normalWaits);
  const normalReason = normalWaits || faceReason;
  const fromSelected = document.querySelector('#section-from-selected');
  fromSelected.disabled = faceDead || Boolean(faceSectionWaits);
  fromSelected.title = faceSectionWaits || faceReason;
  // Card UX2: the pill's Normal to is dead with its reason (the reason tooltip) when it is.
  const pillNormal = document.querySelector('#pill-normal');
  if (normalDead) { pillNormal.setAttribute('aria-disabled', 'true'); pillNormal.dataset.reason = normalReason; }
  else { pillNormal.removeAttribute('aria-disabled'); delete pillNormal.dataset.reason; }
  pillNormal.setAttribute('aria-description', pillNormal.dataset.reason || '');
  const pickFace = document.querySelector('#section-pick-face');
  pickFace.disabled = Boolean(faceSectionWaits) || preferences.displayMode === 'wireframe' || !faceTools.available;
  pickFace.title = faceSectionWaits || (preferences.displayMode === 'wireframe' ? 'Face picking is unavailable in wireframe' : pickFace.disabled ? 'Original face descriptors are unavailable from this service' : '');
  // The pill's Measure and Place Pin (with its menu's chevron) wait too; the Section card's note line says that the cut
  // surfaces stay unfilled. The row's own controls take their reasons below (toolRow.sync), the view pill's Normal to
  // through syncViewPill.
  toolRow?.setWaiting(document.querySelector('#pill-measure'), indexingWhy('measure'));
  toolRow?.setWaiting(document.querySelector('#pill-place'), !hostCanCreateIssue() ? NO_ISSUE_CREATE_RIGHTS : indexingWhy('placePin'));
  toolRow?.setWaiting(pill.placeMenuButton, indexingWhy('placePin'));
  const sectionNoteNow = indexingWhy('cutSurfaces') || sectionNoteWords;
  if (sectionNote.textContent !== sectionNoteNow) sectionNote.textContent = sectionNoteNow;
  syncSeeThroughButton();
  document.querySelector('#active-features').textContent = [hasCuts && 'Cuts active', effects.explodeAmount && 'Exploded', measuring && 'Measuring',
    comments.moving ? 'Moving a pin spot' : comments.armed && 'Placing a pin', seeThrough.global && 'See-through', seeThrough.insidePinId && 'See inside',
    propertyHelpers.bounds && 'Bounds shown',propertyHelpers.centroid && 'Centroid shown'].filter(Boolean).join(', ');
  for (const name of INSPECTORS) {
    const button = inspectorButton(name);
    const active = name === 'comments' ? comments.armed : mode === name || toolRow?.openKey === name || (name === 'section' && hasCuts) || (name === 'explode' && effects.explodeAmount > 0) ||
      (name === 'measure' && measuring) || (name === 'properties' && (propertyHelpers.bounds || propertyHelpers.centroid));
    if (button) {
      button.classList.toggle('s-selected', active);
      button.setAttribute('aria-pressed', String(active));
    }
    // The row's dropdowns are row.js's (card U1); the Comments panel follows the side card (card U4, frame.js onSync).
  }
  const explodeRange = document.querySelector('#explode-range');
  toolRow?.sync({measuring, hasCuts, exploded: effects.explodeAmount > 0, helpers: propertyHelpers.bounds || propertyHelpers.centroid, annotating: Boolean(annotate?.armed), gdt: Boolean(gdt?.placing || gdt?.barOpen),
    explodeReason: loaded && !effects.canExplode ? explodeRange.title || 'Needs at least two parts' : '',
    // attach-cad-index-after-view: the dropdowns whose tools wait for the index, each with its reason (none with no view).
    reasons: indexing === null ? {} : Object.fromEntries(Object.entries(INDEXING_PANELS).map(([panel, tool]) => [panel, indexingWhy(tool)]))});
  const canFit = loaded && [...visibility].some(([id, shown]) => shown && currentPayload?.shapes.parts.some(part => part.id === id && part.shape?.vertices?.length));
  const selectedVisible = selectedVisibleParts.length > 0;
  // Card UX3: the view pill's dead commands and their reasons (the reason tooltip and aria-description).
  // Card TX1 (gap 31): Fit all and Default stay dead with no reason (true); Normal to keeps its face reason; item 15 (27 Sep,
  // row 54) gives the dead Fit selected its reason back, its cause being out of sight.
  syncViewPill({reasons: {fit: !canFit, default: !canFit, 'fit-selected': selectedVisible ? '' : 'Select something visible first', normal: normalReason}});
  // Card UX2: Undo and Redo are row icons; their reason is read by a screen reader (and said when the key is pressed).
  // Card AN1: off while a drawing session is open (the bar's Undo and the keys own the session).
  const drawingSession = Boolean(annotate?.sessionOpen);
  // GT1a: off while a GD&T bar is open.
  const gdtBar = Boolean(gdt?.barOpen);
  for (const [id, can] of [['undo', inspection.canUndo && !drawingSession && !gdtBar], ['redo', inspection.canRedo && !drawingSession && !gdtBar]]) {
    const button = document.querySelector(`#${id}`);
    button.disabled = !can;
    if (can) delete button.dataset.reason; else button.dataset.reason = drawingSession ? `${id === 'undo' ? 'Undo' : 'Redo'} is in the drawing bar while annotating`
      : gdtBar ? `${id === 'undo' ? 'Undo' : 'Redo'} is off while a GD&T bar is open` : `Nothing to ${id}`;
    button.setAttribute('aria-description', button.dataset.reason || '');
  }
  document.querySelector('#explode-range').disabled = !effects.canExplode;
  document.querySelector('#explode-range').title = effects.canExplode ? '' : 'Needs at least two parts';
  document.querySelector('#explode-range').setAttribute('aria-description', document.querySelector('#explode-range').title);
  // The mode's frame (card U0): the header's mode line and the side card, which shows while Comments is open. Every path
  // that changes the mode (setInspector, a model load, a restore that ends Measure) ends here.
  // Comment is a tool (card U4): its mode lasts while it is armed, and the line names the tool, Place Pin (card P1).
  const shownMode = headerMode();
  // Card TX1: the mode line uses the names the row shows (Display, not the code's "appearance").
  const modeName = {comments: 'Place Pin', appearance: 'Display'}[shownMode] || (shownMode ? shownMode[0].toUpperCase() + shownMode.slice(1) : 'View');
  reportMode(modeName);
  // Card L41: the host hears the mode word, unsaved work and a pin closing (D2 mode, dirty, pinclose).
  viewerSurface?.sync({word: modeName, tool: shownMode || null, openPinId: selection.openPinId || null});
  sideCard.sync();
  // Card U3: the pill, the navigation hold and the armed border.
  syncBottomChrome();
  // Tools, see-through and the cut count all end up here: the notice line follows (card B1).
  syncNotice();
  // The lane redraws when what it shows changes kind without changing words (a tool arming under a message).
  drawNotice();
  measureCursor?.sync();
  // Card AN1: the session follows the open pin and the phone width; the drawings follow the pins' visibility.
  if (noticeReady && annotate && !annotateSyncing) { annotateSyncing = true; try { annotate.sync(); } finally { annotateSyncing = false; } }
  // GT1a: the GD&T dropdown, the list (units may have changed), the phone rule and the bars slot.
  if (gdt) { gdt.sync(); renderGdtDropdown(); renderAnnotationsList(); syncBarsSlot(); }
}
let annotateSyncing = false;

// `keepMenu`: the change came from the open right-click menu's own Opacity row or Make transparent (card UX4), so the
// menu stays; every other change closes it with Select Other's candidates.
function recordInspectionChange(kind = 'edit', {keepMenu = false} = {}) {
  if (inspection.restoring || !loaded) return;
  if (!keepMenu) closeCandidates();
  inspection.change(inspectionSnapshot(), kind);
  syncInspectionUi();
}

function setMeasuring(next) {
  if (measuring === next) return;
  measuring = next;
  if (!next) darkKept = darkenKept(measurement.history, darkKept);
  measurement.setActive(next);
  syncInspectionUi();
}

// Arms or ends a tool (Measure, Place Pin). Card K1: Section, Display, Explode and Properties are dropdowns the row
// toggles (card UX3 took the View dropdown out); they arm nothing, so opening one leaves Measure armed with its picks
// (Plan review settled 9).
function setInspector(next) {
  if (next && !INSPECTORS.includes(next)) return;
  if (DROPDOWN_TOOLS.includes(next)) { toolRow?.toggle(next); return; }
  const previous = mode;
  mode = next === mode ? null : next;
  if (mode === 'measure') {
    // Measure arms: the current message ends now, before this action posts its own (card B1 correction round). The
    // explode stays (card MX1, 13A): Measure and Explode are independent.
    endMessageForTool();
    setMeasuring(true);
  } else if (measuring && mode !== 'measure') {
    // Card MX1 (7A): Measure turned off by its button, the last Escape or another tool (Place Pin, a hold, a Section face
    // pick) clears the card and the unkept tag; History keeps its record and kept tags stay. Opening a dropdown is not
    // another tool (card K1: `mode` holds only an armed tool).
    measurement.finish();
    setMeasuring(false);
  }
  // Arming a tool is another tool for a Section face pick: it ends (card K1).
  if (mode) selection.disarmSectionPick();
  // A pick is never left armed in a closed tool: arming Measure disarms Comment and drops a draft (card K1: a dropdown
  // arms and ends nothing, and never reaches here).
  comments.onInspectorChange(mode);
  syncOpenTools();
  syncInspectionUi();
  // Tags avoid the open panel: place them again now the panels have changed (card F4).
  measurement.updateAnnotation();
  scheduleHover();
  emit('modechange', {mode, previous});
}

// Section and Properties work while their settings show: as the open dropdown or as the pinned card (card U1 correction
// F3). A Section face pick is never left armed once Section is neither. Card K1: the row says which shows, not the mode.
function syncOpenTools() {
  const shows = key => Boolean(toolRow?.shows(key));
  // Checkpoint 3 fix: Settings closing ends its failed-save note; opening it reads the edit right again (it arrives live).
  if (!shows('settings')) setOrientationSaveFailed(false);
  else syncOrientationRows();
  if (!shows('section')) selection.disarmSectionPick();
  properties.setInspectorOpen(shows('properties'));
  section.setActive(shows('section'));
}

function restoreInspection(snapshot, {full = false} = {}) {
  if (!loaded || !snapshot) return;
  // Main.js sweep, Minor 15: a throw inside (a malformed GT1 item, a stale face ref) never leaves Undo recording off.
  // Card 2.69 (R5-2): what the Display menu shows before the step, so the restore writes a file Display field only when the
  // step changes it (a GD&T Undo sends no file write).
  const colourBefore = shownModelColour();
  inspection.whileRestoring(() => {
    // Card AN1: every pin in the map back to its stroke ids (removing added ones, re-adding archived ones); the view fields
    // below are the existing code's.
    annotate?.restore(snapshot.drawings || {});
    // GT1a: the GD&T items back as the step had them (added, updated and removed by id).
    if (Array.isArray(snapshot.annotations)) gdt?.restore(snapshot.annotations);
    if (snapshot.pinSpots) comments.restoreSpots(snapshot.pinSpots); // Card 2.10b
    for (const [partId, shown] of snapshot.visibility || []) if (visibility.has(partId)) setPartVisibility(partId, shown);
    if (!full) measurement.invalidatePartIds([...visibility].filter(([, shown]) => !shown).map(([id]) => id));
    isolateSnapshot = snapshot.isolateSnapshot ? new Map(snapshot.isolateSnapshot) : null;
    section.setState(snapshot.section);
    opacityByPart = new Map(snapshot.opacity || []);
    effects.setExplode(snapshot.explode || 0);
    document.querySelector('#explode-range').value = String(snapshot.explode || 0);
    document.querySelector('#explode-value').textContent = `${snapshot.explode || 0}%`;
    document.querySelector('#uniform-colour').checked = Boolean(snapshot.uniform);
    document.querySelector('#uniform-colour-value').value = snapshot.uniformColour || token('--canvas-part');
    // Card L22 (2.11 review item 1): an Undo or Redo that changes the model colour saves it per file; card 2.69: only then.
    if (shownModelColour() !== colourBefore) saveModelColour();
    const displayMode = snapshot.displayMode || preferences.displayMode;
    if (displayMode !== preferences.displayMode) preferences = savePreferences(preferenceStorage, {...preferences, displayMode});
    document.querySelector('#display-mode').value = preferences.displayMode;
    edgesVisible = displayModeHasEdges(preferences.displayMode);
    document.querySelector('#show-axes').checked = Boolean(snapshot.axesVisible);
    viewer.setAxes(Boolean(snapshot.axesVisible));
    for (const [partId, shown] of visibility) viewer.setObject(partId, shown && edgesVisible ? 1 : 0, 1, false, false);
    applyAppearance();
    if (full) {
      if (snapshot.selectedEntities?.length) selection.setEntities(snapshot.selectedEntities);
      else selection.setComponents(snapshot.selected || []);
      selection.disarmSectionPick();
      refreshComponentHighlight();
      if (snapshot.camera) applyCameraSnapshot(snapshot.camera);
      setMeasuring(snapshot.activeTool === 'measure');
      measurement.restore(snapshot.measurement);
    }
    syncTreeState();
    section.reapply();
    viewer.update(true, false);
  });
  syncInspectionUi();
}

// A part hidden since the last sync leaves the selection (BEHAVIOUR 1.1). Tree-selecting a part that is
// already hidden stays allowed, so only a hide transition drops it.
function dropNewlyHiddenFromSelection() {
  if (!hiddenSinceSync.size) return;
  const hidden = [...hiddenSinceSync];
  hiddenSinceSync = new Set();
  const dropped = selection.dropHiddenParts(hidden, {isHidden: id => visibility.get(id) === false,
    componentPartIds: id => assembly.byId.get(id)?.partIds || []});
  if (dropped) refreshComponentHighlight();
}

function syncTreeState() {
  dropNewlyHiddenFromSelection();
  partsTree.sync({selected: selection.resting.components, visibility, isolated: Boolean(isolateSnapshot)});
  // A row's preview follows its part: hiding it from under the pointer ends the preview, showing it brings it back.
  if (treePreview || partsTree.hoverId) previewFromTree(partsTree.hoverId);
  properties?.setScope(assembly,selectedComponentIds());
  syncInspectionUi();
}

// Changing a part's selection tint only edits materials; repaint at once so a cleared part never stays tinted
// until something else redraws (the native hover used to redraw on every pointer move).
function clearComponentHighlight({render = true} = {}) {
  clearSelectedObjectGroups(Object.values(viewer.ready ? viewer.nestedGroup.groups : {}));
  for (const partId of opacityByPart.keys()) applyPartOpacity(partId);
  viewer.removeLastBbox();
  if (render && viewer.ready) viewer.update(true, false);
}

// Component selection tints whole parts; an entity selection highlights through the committed list instead.
function refreshComponentHighlight() {
  clearComponentHighlight({render: false});
  if (!viewer.ready) return;
  // Card L2: the part is marked selected without the viewer's colour swap and edge widening; its look is the teal wash
  // and rim (highlight-look.js). Clearing still goes through clearHighlights.
  for (const id of selection.resting.components) for (const partId of assembly.byId.get(id)?.partIds || []) {
    const group = viewer.nestedGroup.groups[partId];
    if (group && !group.isSelected) group.isSelected = true;
  }
  for (const partId of selectedParts()) applyPartOpacity(partId);
  viewer.update(true, false);
  syncHighlightLook();
}

// The tree follows: syncTreeState reveals a newly selected row (tree.js).
function selectComponent(componentId, {toggle = false, anchor = null} = {}) {
  const node = assembly.byId.get(componentId);
  if (!node) return;
  comments.closeOpenPin({sync: false});
  selection.selectComponent(componentId, toggle, anchor);
  refreshComponentHighlight();
  syncTreeState();
  emit('componentselection', {componentId, partIds: node.partIds});
}

// Card AS1 item 7 (Select part): the resting selection becomes these parts. `add` keeps what is selected, as parts: a
// feature selection gives way to its owning parts, so Shift + Select part adds without dropping anything at part level
// (the resting selection holds parts or features, never both).
function selectParts(componentIds, {add = false} = {}) {
  const ids = componentIds.filter(id => assembly.byId.has(id));
  if (!ids.length) return;
  comments.closeOpenPin({sync: false});
  selection.setComponents(add ? [...selectedComponentIds(), ...ids] : ids);
  refreshComponentHighlight();
  syncTreeState();
  for (const id of ids) emit('componentselection', {componentId: id, partIds: assembly.byId.get(id)?.partIds || []});
}
const sameIds = (a, b) => a.length === b.length && a.every(id => b.includes(id));

function setPartVisibility(partId, visible) {
  closeCandidates();
  if (!visible && visibility.get(partId) !== false) hiddenSinceSync.add(partId);
  visibility.set(partId, visible);
  // The semantic assembly ids do not necessarily exist in three-cad-viewer's
  // own tree model. Drive the render group directly through the viewer API.
  viewer.setObject(partId, visible ? 1 : 0, 0, false, false);
  viewer.setObject(partId, visible && edgesVisible ? 1 : 0, 1, false, false);
  for (const material of materialList(viewer.nestedGroup.groups[partId])) material.visible = visible && preferences.displayMode !== 'wireframe';
  section.setSourceHidden(partId,!visible);
  applyPartOpacity(partId);
  topologyFeedback?.refresh();
}

function setPartsVisibility(partIds, visible) {
  for (const partId of partIds) setPartVisibility(partId, visible);
  if (!visible) measurement.invalidatePartIds(partIds);
  if (!section.reapply()) viewer.update(true, false);
  syncTreeState();
  recordInspectionChange();
}

function selectedParts() { return selectedPartIds(assembly, selectedComponentIds()); }

function hideParts(partIds) {
  if (partIds.length) setPartsVisibility(partIds, false);
}

function toggleIsolate(partIds) {
  if (isolateSnapshot) {
    for (const [partId, shown] of isolateSnapshot) setPartVisibility(partId, shown);
    isolateSnapshot = null;
  } else {
    if (!partIds.length) return;
    const isolation = isolateVisibility(visibility, partIds);
    isolateSnapshot = isolation.before;
    for (const [partId, shown] of isolation.isolated) setPartVisibility(partId, shown);
  }
  measurement.invalidatePartIds([...visibility].filter(([, shown]) => !shown).map(([id]) => id));
  if (!section.reapply()) viewer.update(true, false);
  syncTreeState();
  recordInspectionChange();
}

function showAllParts() {
  isolateSnapshot = null;
  for (const partId of visibility.keys()) setPartVisibility(partId, true);
  if (!section.reapply()) viewer.update(true, false);
  syncTreeState();
  recordInspectionChange();
}

function buildTree(payload) {
  // Card L8 (port 2.8a): the file name box is the lab page's; the app's breadcrumb names the file (34.2B).
  if (services.options.labChrome) document.querySelector('#model-name').textContent = payload.name;
  assembly = buildAssemblyIndex(payload.assemblyTree || payload.shapes.assemblyTree, payload.shapes.parts);
  onePart = leafComponentCount(assembly.partToComponent) <= 1;
  if (assembly.root.id === '/assembly') assembly.root.name = payload.name;
  partsTree.setModel({assembly, modelName: payload.name});
  visibility = new Map(payload.shapes.parts.map(part => [part.id, true]));
  hiddenSinceSync = new Set();
  // A new file clears the selection. Each tool keeps its Selection Mode for the session (BEHAVIOUR 1.2); only a
  // reload starts every tool on Auto.
  selection.resetModel();
  isolateSnapshot = null;
  syncTreeState();
  // Card TX1: the import notes are Properties' folded last row.
  renderImportNotes(document.querySelector('#import-notes'), importNoteLines(payload));
}

function framePartIds(partIds) {
  if (!loaded || partIds.length === 0) return false;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const partId of partIds) {
    if (visibility.get(partId) === false) continue;
    const vertices = currentPayload.shapes.parts.find(part => part.id === partId)?.shape?.vertices || [];
    for (let i = 0; i + 2 < vertices.length; i += 3) for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], vertices[i + axis]);
      max[axis] = Math.max(max[axis], vertices[i + axis]);
    }
  }
  if (!min.every(Number.isFinite)) return false;
  return frameBox({min, max});
}

// Frame a world box ({min, max}) in the stage: the parts' fit (framePartIds) and card AS1's feature fit (fitSelected).
function frameBox({min, max}) {
  if (!loaded || !min?.every(Number.isFinite) || !max?.every(Number.isFinite)) return false;
  const centreArray = min.map((value, index) => (value + max[index]) / 2);
  const THREE = window.THREE;
  const centre = new THREE.Vector3(...centreArray);
  const radius = Math.hypot(...max.map((value, index) => value - min[index])) / 2;
  const camera = viewer.camera.getCamera();
  const paddedRadius = Math.max(radius * 1.3, 1e-6);
  // Wave 2 visual 8 (card UX2): while the Measure card shows, the fit leaves room for it: the model is fitted into the
  // stage above the card (8 px clear) and centred there, as the card would otherwise cover its lower part.
  const canvasRect = viewer.getCanvas().getBoundingClientRect();
  const card = document.querySelector('#measurement-strip');
  const cardTop = card && !card.hidden && card.getClientRects().length ? card.getBoundingClientRect().top : Infinity;
  const freeHeight = Math.min(canvasRect.height, cardTop - canvasRect.top - 8);
  const room = freeHeight > canvasRect.height * 0.3 && freeHeight < canvasRect.height - 0.5 ? freeHeight / canvasRect.height : 1;
  // Card L26 (port 2.15; E4, C11, 39 F6A): and the side card's covers, as turn-to-pin takes them: under 1280 px the model is
  // fitted into the canvas the card's overlay (or its rail) leaves, and centred there (turn-to-pin.js fitSpan).
  const span = fitSpan(canvasRect, [...document.querySelectorAll(PAGE_COVERS)].map(element => element.getBoundingClientRect())
    .map(rect => ({x: rect.left - canvasRect.left, y: rect.top - canvasRect.top, width: rect.width, height: rect.height})));
  const widthRoom = span.width < canvasRect.width - 0.5 ? span.width / canvasRect.width : 1;
  // Native camera bounds also include distance from the world origin. Use the
  // actual frustum, so a small translated occurrence still fills the viewport.
  viewer.setCameraTarget(centre, false);
  let worldPerPx;
  if (camera.isOrthographicCamera) {
    const halfSpan = Math.min((camera.right - camera.left) * widthRoom, (camera.top - camera.bottom) * room) / 2;
    const zoom = halfSpan / paddedRadius;
    viewer.setCameraZoom(zoom, false);
    worldPerPx = (camera.top - camera.bottom) / zoom / canvasRect.height;
  } else {
    const verticalHalfFov = camera.fov * Math.PI / 360;
    const freeHalfFov = Math.atan(Math.tan(verticalHalfFov) * room);
    const limitingHalfFov = Math.min(freeHalfFov, Math.atan(Math.tan(verticalHalfFov) * camera.aspect * widthRoom));
    const distance = paddedRadius / Math.sin(limitingHalfFov);
    const direction = camera.position.clone().sub(centre).normalize();
    viewer.setCameraPosition(centre.clone().addScaledVector(direction, distance).toArray(), false, false);
    worldPerPx = 2 * distance * Math.tan(verticalHalfFov) / canvasRect.height;
  }
  if (room < 1 || widthRoom < 1) {
    // Move the view down by half the covered height, so the model's centre sits in the middle of the free stage.
    viewer.update(true, false);
    camera.updateMatrixWorld();
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    const shift = up.multiplyScalar(room < 1 ? -((canvasRect.height - freeHeight) / 2) * worldPerPx : 0);
    // Card L26: and sideways by the free span's offset from the canvas's centre (the side card on the right: to its left).
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    shift.addScaledVector(right, (canvasRect.width / 2 - (span.x + span.width / 2)) * worldPerPx);
    viewer.setCameraTarget(centre.clone().add(shift), false);
    viewer.setCameraPosition(new THREE.Vector3(...viewer.getCameraPosition()).add(shift).toArray(), false, false);
  }
  viewer.update(true, false);
  return true;
}

function handleViewerChange(changes) {
  emit('viewerchange', changes);
}

// Put a model on screen: a load (`keep` null), or card UX1's re-render of the model on screen in place (`keep`: what
// survives it). three-cad-viewer 5.0.7 reads the up axis and the controls type only when it renders (its Camera maps the
// views through `up` at construction, the orbit controls cache their up at construction, and the viewer has no public
// switch for either), so a Rotate style change renders the same payload again (view-cube-axes: the up is Z always; the
// orientation moves the camera, never renders). A re-render keeps visibility,
// the cut, explode, see-through, part opacity, the uniform colour, the display mode, Measure with its results and kept
// tags (in memory), and brings the pins back from their store; Undo starts again (coordinator call); the view fits.
// Card 2.56 (CC131): `camera`, a host's LoadRequest camera (load-camera.js loadCamera): a load opens in it, its projection
// included, instead of the new-model camera (PK9 A: iso, then the fit a frame later), so no fit shows first. Missing or
// unusable, the new-model camera, quietly.
// use-measured-pick-window (design Decision 3): `deviation`, a load's checked deviation sidecar (deviation-sidecar.js), or
// null for the floors; a re-render keeps the tolerances of the model on screen.
// attach-cad-index-after-view (design Decisions 1 to 3): `viewing`, a load whose display is a view (LoadRequest.indexing):
// the final drawing with every index field null. The model is drawn and set up as any model, and the previous model's
// pins, callouts, drawings, kept measurements and measure history go as on any load. What needs the index waits for
// attachIndex: the callouts' and the pins' stores and the kept list stay closed, Properties gets no model, the face tools
// and Measure no capabilities, so nothing is read, resolved, saved or asked of the measuring service. It emits
// modelviewing where a full load emits modelloaded. A re-render of a view stays a view.
function showModel(data, {keep = null, camera = null, deviation = null, viewing: viewLoad = false} = {}) {
  // The flag first, so every step below reads it (the callouts' sync, each syncInspectionUi): a load sets it from its
  // request; a re-render keeps what the model on screen is.
  if (!keep) indexing = viewLoad ? 'running' : null;
  const viewing = indexing !== null;
  const started = performance.now();
  // A model load jumps (11A): a running glide stops.
  viewGlide?.cancel();
  // A drag or a touch on the old model ends too (UX5-AS1-NV1a stack-top review, Minor 6: NV1b's touch tracker replaced
  // the bridge; it is cleared on blur and here).
  resetNavInput();
  closeCandidates();
  clearHover();
  selection.resetModel();
  placePinMenu.close();
  // Card AN1: opening another file saves the session's strokes (they are saved already) and ends Annotate; the new model's
  // Undo starts with no drawings. A re-render has done it already (rerenderKeep, before its snapshot).
  if (!keep) annotate?.beforeNewModel();
  annotate?.newModel();
  inspection.replace({...inspection.value, drawings: {}});
  comments.resetForModel();
  // GT1a: the new model's GD&T items (the pins' model key); placing and any bar end.
  // A view opens no model: the callouts' store closes with nothing read, and the earlier model's items are forgotten.
  gdt?.openModel(viewing ? null : modelPinKey(data), {keep: Boolean(keep)});
  annotationSync?.seen(gdt?.inspectionItems() || [], {replace: !keep || viewing}); // Card 2.10a: a model's items are the host's
  // Card 2.10a (6.3b): the kept measurements come back. A view reads no list, and nothing is saved while it shows (closed
  // before the History changes below, so none is saved under the previous model's bundle).
  if (!keep) { if (viewing) keptSync.close(); else keptSync.open(shownRequestBundle || data.bundleId || null); }
  // A new model turns see-through and See inside off (the old materials go with the old model); a re-render paints them
  // again on the new materials.
  if (!keep) seeThrough.reset();
  syncSeeThroughButton();
  highlightLook.clear();
  // Card MX2: the cap looks go with the old scene; a new model's profiles are asked for again. A re-render of the model on
  // screen keeps them: the same parts in the same places (NV1b-MX2 stack-top review, Minor 7).
  capLook.clear();
  if (!keep) capPicks.reset();
  // A re-render turns the cut off and back on (section.setModel, then restoreInspection): cap picking waits for the kept
  // state, so the unkept cap result stays and the profiles are not asked for again (waves 1 to 5 review, Major 1).
  else capPicks.pause();
  clearSeeThroughEdges();
  opacityByPart = new Map();
  if (!keep) {
    mode = null;
    properties.setInspectorOpen(false);
    setMeasuring(false);
    // A view shows no panel of a tool that waits for the index: an open or pinned one (the Measure menu, Snap, Annotate,
    // GD&T, the Annotations list, Properties) closes, so none shows the previous model's content.
    if (viewing) for (const key of Object.keys(INDEXING_PANELS)) if (toolRow?.shows(key)) toolRow.close(key);
  }
  section.setActive(false);
  // Card UX1: a model opens in the projection chosen in Settings (Open in); a re-render keeps the projection on screen.
  // Card 2.56: a model loaded with a camera opens in that camera's projection (its own, else Open in).
  const startCamera = keep ? null : loadCameraSnapshot(camera, {openInOrtho: preferences.openIn !== 'perspective'});
  if (!keep) ortho = startCamera ? startCamera.ortho : preferences.openIn !== 'perspective';
  syncViewPill();
  document.querySelector('#uniform-colour').checked = false;
  document.querySelector('#show-axes').checked = false;
  document.querySelector('#explode-range').value = '0';
  document.querySelector('#explode-value').textContent = '0%';
  effects.reset();
  section.setModel(null);
  if (!keep) {
    properties.setModel(null);
    emit('modelwillchange', {previous: currentPayload, next: data});
  }
  loaded = false;
  topologyFeedback.clearModel();
  viewer.clear();
  appliedEdgeHex = null; // MX3c review m1: a new model's groups take the full edge pass
  // The viewer gets its own tree; the lab no longer clones the big typed arrays for it (card G4). three-cad-viewer
  // still copies them inside render(), now a fast buffer copy.
  const shapes = viewerShapes(data.shapes);
  for (const part of shapes.parts) if (part.colorSource === 'fallback') part.color = token('--canvas-part');
  viewer.render(shapes, {
    ambientIntensity: 0.72,
    directIntensity: 0.9,
    metalness: 0,
    roughness: 0.82,
    // Card MX3c review m3: the mode's and theme's CAD edge colour from the first frame (every group's edge_color).
    edgeColor: cadEdgeHex(),
    defaultOpacity: 1,
  }, viewerRenderOptions({ortho, rotateStyle: preferences.rotateStyle}));
  renderedWith = {rotateStyle: preferences.rotateStyle};
  loaded = true;
  applyPendingResize();
  currentPayload = data;
  partById = new Map(data.shapes.parts.map(part => [part.id, part]));
  if (!keep) faceTolerance = faceTolerances(data.shapes.parts, deviation);
  partBounds = new Map(data.shapes.parts.map(part => [part.id, meshBounds(part.shape?.vertices)]));
  hoverIndex = indexRegistry(viewer.nestedGroup?.registry);
  applyHighlightColours();
  cameraMoveSavings.installModel(); // speed-up-cad-viewer-frames: before any highlight state is set for this model
  topologyFeedback.setModel(data);
  effects.setModel(data);
  modelDiagonal = Math.max(1e-6, effects.sectionBounds?.diagonal || 1);
  section.setModel(effects.sectionBounds);
  if (!keep && viewing) {
    // A view: Properties stays without a model and the face tools without a bundle, so neither asks the measuring service
    // for its capabilities or an answer before the index is attached.
    void faceTools.setModel(null);
  } else if (!keep) {
    // Card 2.36: the file's saved density to start from (the lab page's service keeps none).
    properties.setModel(data, {density: settingsService.file().density ?? null});
    void faceTools.setModel(data).then(() => syncInspectionUi());
  }
  applyTheme(themeChoice, false);
  buildTree(data);
  document.querySelector('#uniform-colour-value').value = token('--canvas-part');
  applyAppearance();
  // view-cube-axes: the new-model view is Default view in the orientation's frame (viewFor), about the model's centre.
  placeView('iso', modelCentre());
  display.setTool('select', false);
  applyViewportAppearance();
  applyNavigationPreferences();
  if (keep) {
    // What survives the re-render, then Fit all (12A); Undo starts again from here. Cap picking compares cuts again once
    // the cut is back (the syncInspectionUi below).
    try { restoreInspection(keep); } finally { capPicks.resume(); }
    // UX1-UX2 review, Minor 2: the selection survives a Rotate style change (lit, in the tree and Properties).
    if (keep.resting) { selection.restoreResting(keep.resting); refreshComponentHighlight(); syncTreeState(); }
    paintSeeThroughAll();
    syncSeeThroughButton();
    framePartIds([...visibility.keys()]);
    inspection.newModel(newModelSnapshot());
  } else {
    // Card 2.56: the host's camera now, before the first frame; else (or if it cannot be put back) the fit a frame later.
    // Only the latest model's fit runs, so a camera loaded right after another load is not fitted away.
    const fit = ++newModelFit;
    if (!(startCamera && placeLoadCamera(startCamera))) requestAnimationFrame(() => { if (fit === newModelFit) framePartIds([...visibility.keys()]); });
    measurement.setModel(data);
    if (viewing) {
      // A view asks for no capabilities: Measure's client (the cut surface profiles' too) answers no operation until the
      // index is attached, and nothing waits on a capability load.
      measurement.setCapabilities(null);
      capabilitiesLoaded = Promise.resolve();
    } else {
      capabilitiesLoaded = measurement.loadCapabilities();
      // A late capability answer (section_profile_v1) lets cap picks ask for profiles now (NV1b-MX2 stack-top review, Minor 5).
      const capabilitiesFor = data;
      capabilitiesLoaded.then(() => { if (loaded && currentPayload === capabilitiesFor) syncInspectionUi(); }, () => {});
    }
    inspection.newModel(newModelSnapshot());
  }
  // A pinned Section or Properties card works on the new model too (card U1 correction F3).
  syncOpenTools();
  syncInspectionUi();
  // A view opens no pin store: no pin is read or found again before the index is attached (attachIndex opens it).
  if (!viewing) {
    comments.openModel(data);
    // The file's filters for this session (card PN3) apply again.
    placePinMenu.refresh();
  }
  // Card L25 (port 2.14; E3A): every look prepared now, so none waits for its shaders at its first use (view-effects.js).
  const looksMs = prepareLooks(viewer);
  if (keep) {
    measurement.updateAnnotation();
    const ms = performance.now() - started;
    renderTimings.push({at: performance.now(), ms, rotateStyle: preferences.rotateStyle, parts: data.shapes.parts.length});
    emit('modelrerendered', {ms, rotateStyle: preferences.rotateStyle});
    return;
  }
  // The model on screen is the resting line (tier 4, lowest); its arrival is a message too, replacing "Processing".
  loadingText = '';
  loadError = '';
  // Wave 7 visual check, Minor 6: "camera-mount.step: 1 part, 57 faces, 165 edges (mm)".
  restText = modelSummary(data);
  setStatus(restText);
  // The host hears `model` ready; for a view, viewing (ready follows when attachIndex has attached the index).
  emit(viewing ? 'modelviewing' : 'modelloaded', {payload: data, ms: performance.now() - started, looksMs});
}

// Card 2.56: the loaded camera through Undo's restore; false (reported, never thrown) when it could not be put back.
function placeLoadCamera(camera) {
  try {
    applyCameraSnapshot(camera);
    viewer.update(true, false);
    return true;
  } catch (error) {
    (globalThis.reportError || console.error)(error);
    return false;
  }
}

// Card 2.56 (CC131): the camera on screen for the host (viewer.commands.camera.get()), in the pin's CameraState shape;
// null with no model on screen: none loaded, or a frame over a hidden one (Preparing, a load with no model shown yet,
// failed; 2.56 review fix 1), and after dispose.
function cameraForHost() {
  if (!loaded || frameState?.state || lifecycle.disposed) return null;
  return cameraStateOf(cameraSnapshot());
}

// Card UX1: render the model on screen again for a new Rotate style (see showModel). Nothing to do without a model or when
// the viewer already runs with it. view-cube-axes: Up and Front never render again (setOrientation moves the camera).
function rerenderModel() {
  if (!loaded || !currentPayload) return false;
  if (renderedWith.rotateStyle === preferences.rotateStyle) return false;
  // A pin draft or a spot move would go with the render: ask first (F4 review answer 2). The rows show what is on screen
  // until Discard; Keep editing leaves both as they were.
  if (comments.hasDraft || comments.moving) {
    const wanted = {rotateStyle: preferences.rotateStyle};
    preferences = savePreferences(preferenceStorage, {...preferences, ...renderedWith});
    syncSettings();
    comments.guardDraftLoss(() => {
      preferences = savePreferences(preferenceStorage, {...preferences, ...wanted});
      syncSettings();
      rerenderModel();
    });
    return false;
  }
  // Card AN1 review M2: a session ends (its strokes saved, one Undo step) before the re-render, and the kept view carries no
  // drawings map, so the restore after the re-render never rewrites a pin's strokes.
  // UX1-UX2 review, Minor 2: the resting selection (with where each pick landed) comes back after the re-render.
  const keep = rerenderKeep(annotate, () => ({...inspectionSnapshot({includeCamera: false}), resting: selection.keepResting()}));
  showModel(currentPayload, {keep});
  return true;
}

// Card L24 (E2A): the camera is at rest (model-swap.js cameraAtRest), read from the lab's own drag, glide, flight and wheel.
// 2.13 review note 1: the last of a held key's turns or pans counts as a wheel turn does.
let lastKeyNavAt = -Infinity;
const cameraResting = () => cameraAtRest({dragging: viewDrag.canvas || viewDrag.explode || Boolean(viewCube?.busy), gliding: Boolean(viewGlide?.running) || Boolean(comments?.flying),
  lastWheelAt: Math.max(lastWheelAt, lastKeyNavAt), now: performance.now()});
// Card 2.25 (L46): `file.request`, the host's LoadRequest (the instance's load(request), 2.21); its `units` and
// `standard` start the file where mm and ASME stood.
async function load(file) {
  const epoch = ++requestEpoch;
  // Card 2.56 (CC131): the host's camera to open in, read once as the load starts.
  const camera = file?.request ? loadCamera(file.request) : null;
  // attach-cad-index-after-view (design Decision 1): whether the request's display is a view (LoadRequest.indexing), read
  // once as the load starts.
  const viewing = file?.request?.indexing === true;
  // view-cube-axes (design.md 2): the revision's orientation (LoadRequest.orientation), read once as the load starts, so the
  // first frame opens turned; left out, the orientation on hand stays (a host's commands.orientation.set).
  const startOrientation = loadOrientation(file?.request);
  loadController?.abort();
  loadController = new AbortController();
  endAttach(); // an attach still fetching copies nothing into the model this load replaces
  // use-measured-pick-window (design Decision 3): the request's deviation sidecar, read once now and fetched beside the
  // display under this load's signal. The model never waits for it; it applies only when it is in, and valid for the
  // model, by the time the model is shown. A view load reads none: the read links no sidecar before the build is ready,
  // and the attach takes its own.
  const sidecar = file?.request && !viewing ? startDeviationRead(file.request, loadController.signal) : null;
  hostFailure = null; // Card L42: a new load ends the failed frame and the preparing one
  // Card 2.40 (58.6 A; 34.3A, 39 F2A, CC12, D3): a host's viewer with no model on screen (none yet, or hidden by Preparing)
  // enters the loading frame as the load starts, "Loading model" until a length is known. A model on screen stays with its
  // tools and lane until the swap (M7A, E2A, 30.3A); the lab page keeps its own load line.
  const hostLoading = services.options.labChrome === false && !(loaded && !frameState?.state);
  frameState?.set(hostLoading ? 'loading' : null);
  // CC117 (CC12, M7A): that later load in a host is silent: no "Processing {file}…" line on the lane, aria-busy only. A
  // failure line left by an earlier load goes as this one starts, as the load line used to replace it.
  const silentLoad = services.options.labChrome === false && !hostLoading;
  // Loading is an ongoing state that ranks above the tool line until the load ends or fails (card B1 correction round);
  // its start is also a message.
  loadingText = silentLoad ? '' : file ? `Processing ${file.name}…` : 'Preparing sample part…';
  emit('modelloading', {name: file?.name || 'Sample part'}); // Card L41: the D2 model event
  if (!silentLoad) setStatus(loadingText);
  else if (loadFailure) {
    if (notices.message?.text === loadFailure) notices.dismissMessage();
    loadFailure = '';
    syncNotice();
  }
  host.setAttribute('aria-busy', 'true');
  try {
    // Card L4: the model service (the lab's: /api/import for a file, /api/demo for the sample).
    // Card L42: a host's load carries its own request (viewer.load, D2 LoadRequest).
    // Card L29 (2.16c, PK11 A): the bytes as they arrive, whenever the answer's length is known: on the lab's load line
    // on the lab page; a host's viewer (labChrome false) shows 39 F2A's spinner with "Loading model" and the bytes.
    const baseText = loadingText;
    let shownBytes = '';
    // Card 2.40: in a host with a model on screen the bytes go to the host's model event only; nothing new on screen.
    const onBytes = (bytes, total) => {
      if (epoch !== requestEpoch || !(total > 0) || !(bytes >= 0)) return;
      const line = bytesLine(bytes, total);
      if (line === shownBytes) return;
      shownBytes = line;
      if (services.options.labChrome === false) { if (hostLoading) frameState?.set('loading', {bytes: {loaded: bytes, total}}); }
      else { loadingText = `${baseText} ${line}`; syncNotice(); }
      emit('modelprogress', {name: file?.name || 'Sample part', loaded: bytes, total});
    };
    const response = await services.model.load(file?.request || (file ? {name: file.name, file} : {name: 'sample'}), {signal: loadController.signal, onProgress: onBytes});
    const data = await readDisplayResponse(countedResponse(response, onBytes));
    if (epoch !== requestEpoch) return;
    // Card L24 (port 2.13; E2A, R2-12A): with a model on screen, the new one waits for the camera to rest (no drag of the
    // view, no glide or pin flight, the wheel quiet); the old one stays until then. A newer load drops this one.
    if (loaded && !(await waitForRest({atRest: cameraResting, stillWanted: () => epoch === requestEpoch, setTimer: setTimeout}))) return;
    if (file) { data.name = file.name; data.shapes.name = file.name; }
    shownRequestBundle = file?.request?.bundleId ?? null; // Card 2.10a (6.3b N3): the kept list's bundle is the request's
    // 2.56 review fix 1: the loading frame ends as the model shows (the same task, nothing drawn between), so the host's
    // `model` ready handler, heard inside showModel, reads the new model's camera.
    if (frameState?.state === 'loading') frameState.set(null);
    if (startOrientation !== undefined) setOrientation(startOrientation, {turn: false});
    showModel(data, {camera, deviation: sidecar?.take(data) ?? null, viewing});
    applyFileStarts(file?.request ?? null);
    } catch (error) {
    // Card L42: the host's service refused the conversion: its words, in the error kind. Only an error the host marks
    // as a failed conversion (CC65); any other (a dropped connection, the display fetch) takes the lab's line below.
    if (epoch === requestEpoch && error.name !== 'AbortError' && file?.request && error.conversionFailed === true) failHostLoad(error, file);
    else if (epoch === requestEpoch && error.name !== 'AbortError') {
      // A message, then kept above the tool line until the next action (the model on screen, if any, stays); with no
      // model on screen it also stays as the resting line.
      loadingText = '';
      // Card 5.12a review fix 2 (58.10 A, D11, 4.3 note 5): a host's load refused with "You no longer have access to this
      // file." (a lost-access read, the re-read after a refused Retry) reads those words alone, yellow; every other failure
      // keeps the lab's "Could not load part: {error}" as before.
      const accessLost = Boolean(file?.request) && typeof error.message === 'string' && error.message.trim() === NO_ACCESS_LINE;
      loadError = accessLost ? NO_ACCESS_LINE : `Could not load part: ${error.message}`;
      loadFailure = loadError;
      // Card 2.43 (59.3 A; 39 F2A, CC65, 59.5 B, 62.24 A): in a host with no model on screen, the failed frame (no tools,
      // pill or cube) under the same words, drawn red with the ring, with Retry, which fetches the display again through the
      // same LoadRequest (no reconversion, CC-3.7-1). A refetch writes nothing, so Retry is for everyone. A model on screen
      // keeps the line alone.
      if (services.options.labChrome === false && file?.request && !loaded) {
        hostFailure = {text: loadError, retry: () => { if (!lifecycle.disposed) void load(file); }, refetch: true};
        frameState?.set('failed');
      }
      if (accessLost) setStatus(loadError, {kind: 'warning'});
      else setStatus(loadError);
      emit('modelfailed', {name: file?.name || 'Sample part', error: error.message}); // Card L41: the D2 model event
      console.error(error);
    }
  } finally {
    // use-measured-pick-window: a sidecar read still running when its load ends (shown, failed or replaced) stops.
    sidecar?.abort();
    // Card L29: the download's frame goes with the load (a failed conversion keeps its own).
    if (epoch === requestEpoch && frameState?.state === 'loading') frameState.set(null);
    if (epoch === requestEpoch) {
      host.setAttribute('aria-busy', 'false');
      loadingText = '';
      syncNotice();
    }
  }
}

// Card L42 (39 M3B, 29.4A, R3-8A, CC5): a failed host conversion. The line reads the service's words ("File processing
// failed.") in the error kind with the ring, and Retry as its text button when the request carries retry (writers); the
// frame stays as in Preparing (no tools, pill or cube) while no model is on screen. The lab's own loads keep its words.
function failHostLoad(error, file) {
  loadingText = '';
  hostFailure = {text: error.message, retry: typeof file.request.retry === 'function' ? file.request.retry : null};
  loadError = error.message;
  loadFailure = loadError;
  if (!loaded) frameState?.set('failed');
  // Card 5.12a review fix 2: the kind follows the words (the access line yellow; "File processing failed." red as before).
  setStatus(loadError, {kind: hostWordsKind(loadError)});
  emit('modelfailed', {name: file.name, error: error.message});
}
// Retry: the host starts the conversion again (and shows Preparing); the failed line goes. Card 2.43: after a failed
// download, the module loads the same request again (the loading frame, then the model or the failed frame again).
function retryHostLoad() {
  const retry = hostFailure?.retry;
  hostFailure = null;
  loadFailure = '';
  syncNotice();
  // The host's retry may refuse: reported, never unhandled (2.21 review).
  Promise.resolve().then(() => retry?.()).catch(error => (globalThis.reportError || console.error)(error));
}
// D2 showPreparing(): the host converts on the server (34.3A, 39 F2A).
function showPreparing() {
  // A load in flight ends: its late answer draws nothing, and a late failure never turns Preparing into Failed (2.21 review).
  ++requestEpoch;
  loadController?.abort();
  endAttach(); // so does an attach in flight: the view goes behind the frame
  loadingText = '';
  host.setAttribute('aria-busy', 'false');
  hostFailure = null;
  loadFailure = '';
  frameState.set('preparing');
  viewerSurface?.fire('model', {state: 'preparing', name: currentPayload?.name ?? ''});
  syncNotice();
}

// attach-cad-index-after-view (design Decision 8): an attach in flight ends. Its fetch is aborted, it copies nothing and
// fires no ready, and its promise resolves, as a superseded load's does: a rejection of attachIndex always means "the
// index could not be attached, do a full load".
function endAttach() {
  attachEpoch += 1;
  attachController?.abort();
  attachController = null;
}

// attach-cad-index-after-view (design Decision 4; contracts Part C, C5): commands.model.attachIndex. The view on screen
// (a model loaded with LoadRequest.indexing) gets its index from the build's final display: the display is fetched and
// read for its index fields only (readDisplayIndex: no drawing work), checked to be the view's own (bundle id, generation,
// part ids in order) and copied into the payload and part objects the scene, the tools and the section effects already
// hold. Then the set-up the view load left out runs, in showModel's order, and the host hears `model` ready.
// The model is not drawn again and the camera does not move: nothing here renders or clears the scene, sets a view or
// the camera, builds the tree, resets the selection, the section, the explode or the Undo history. It does not wait for
// camera rest either: that rule protects the scene under the pointer, and the scene stays.
// Rejects with an IndexMismatch when no view is on screen or the index is not the view's; a failed fetch or an
// unreadable file rejects with its own error. After any rejection nothing was copied and the view stays a view.
async function attachIndex(request) {
  endAttach(); // a newer attach ends an older one
  const epoch = attachEpoch;
  const data = currentPayload;
  // The view this attach started on is still the model on screen (no frame over it, no other model, not attached yet).
  const viewOnScreen = () => loaded && !lifecycle.disposed && !frameState?.state && indexing !== null && currentPayload === data;
  const current = () => epoch === attachEpoch && viewOnScreen();
  if (!viewOnScreen()) throw indexMismatch('No view is on screen to attach an index to.');
  if (request?.bundleId !== data.bundleId) throw indexMismatch('The index is another bundle\'s than the model on screen.');
  const controller = new AbortController();
  attachController = controller;
  // The served bundle's deviation sidecar, read beside the display as a load reads it; it applies only when it is in, and
  // valid for the model, by the time the index is attached.
  const sidecar = startDeviationRead(request, controller.signal);
  const release = () => {
    sidecar?.abort();
    if (attachController === controller) attachController = null;
  };
  let index;
  try {
    const response = await request.fetch(controller.signal);
    index = await readDisplayIndex(response);
  } catch (error) {
    release();
    // Overtaken while it fetched (its own abort included): it ends without an error.
    if (!current()) return;
    throw error;
  }
  if (!current()) { release(); return; }
  try {
    const started = performance.now();
    checkIndex(data, index);
    copyIndex(data, index);
    // The view is a full model from here: the flag first, so the callouts' sync takes items again and each sync below
    // un-dims the tools. Then what showModel does for a full load and left out for the view, in its order.
    indexing = null;
    // The callouts: the model's own, which are the host's; every Undo state takes them, so a step made during the view
    // (when the store held none) never removes one.
    gdt?.openModel(modelPinKey(data));
    const callouts = gdt?.inspectionItems() || [];
    annotationSync?.seen(callouts, {replace: true});
    takeExternalAnnotations(inspection, callouts);
    // The kept measurements come back (read in a microtask: the host hears ready below first).
    keptSync.open(shownRequestBundle || data.bundleId || null);
    faceTolerance = faceTolerances(data.shapes.parts, sidecar?.take(data) ?? null);
    properties.setModel(data, {density: settingsService.file().density ?? null});
    properties.setScope(assembly, selectedComponentIds());
    void faceTools.setModel(data).then(() => { if (!lifecycle.disposed) syncInspectionUi(); });
    // The import notes now hold the final display's skipped geometry and its validity answer.
    renderImportNotes(document.querySelector('#import-notes'), importNoteLines(data));
    capabilitiesLoaded = measurement.loadCapabilities();
    capabilitiesLoaded.then(() => { if (!lifecycle.disposed && loaded && currentPayload === data) syncInspectionUi(); }, () => {});
    comments.openModel(data);
    placePinMenu.refresh();
    // A cut made during the view draws its cut surfaces now (the parts' classes arrived): one redraw, no new scene.
    effects.refreshCapEligibility();
    if (section.hasCuts) viewer.update(true, false);
    // An open right-click menu was drawn with dimmed rows.
    closeCandidates();
    syncOpenTools();
    syncTreeState();
    emit('modelloaded', {payload: data, ms: performance.now() - started, attached: true});
  } finally {
    release();
  }
}

// attach-cad-index-after-view (design Decision 5; contracts Part C, C5): commands.model.indexingFailed. The host learned
// that indexing failed: every dimmed tool's reason changes to the failed wording, and the model, the camera and
// everything shown stay. `false` puts the waiting wording back (a Retry under way: the view on screen is still the
// build's). No line and no model event: the strip is the app's. Without a view on screen nothing happens.
function indexingFailed(failed = true) {
  if (indexing === null) return;
  const next = failed ? 'failed' : 'running';
  if (next === indexing) return;
  indexing = next;
  // An open right-click menu was drawn with the other wording.
  closeCandidates();
  syncInspectionUi();
}

// view-cube-axes G3 (design.md 3): the cube in #cube-slot, its faces named by the orientation's frame. G4: the cube moves
// the real camera through these hooks. A piece's click glides to its view (viewFor, about the model's centre) and fits the
// model, as Default view does; an arrow's turn glides about the view centre, from the cube's own pending glide's end while
// it runs (its clicks add up); a drag or a hold puts each step on the camera at once. Glides follow Smooth camera moves and
// reduced motion (viewGlide). Cube Settings (G5) takes `onMenu`.
const CUBE_GLIDE = 'cube';
const cubeCamera = {
  ready: () => Boolean(loaded && viewer.ready && !frameState?.state),
  quaternion: () => viewer.getCameraQuaternion(),
  gliding: () => viewGlide?.pending?.kind === CUBE_GLIDE,
  motion: () => (preferences.smoothCamera === false ? 'jump' : reducedMotion() ? 'reduced' : 'glide'),
  // Jimmy 21 Oct "Cube follows Rotate style": a cube drag turns as the viewer's own controls do (the style it runs now, as
  // cameraNav reads it, so a Settings change follows at once).
  style: () => renderedWith.rotateStyle,
  pick(view) {
    if (!cubeCamera.ready()) return false;
    comments.cancelFlight();
    const done = glideCamera(() => { if (!placeView(view, modelCentre())) return false; framePartIds([...visibility.keys()]); return true; }, CUBE_GLIDE);
    scheduleHover();
    return done;
  },
  turnTo(quaternion, {glide = false} = {}) {
    if (!cubeCamera.ready()) return false;
    const end = glide && cubeCamera.gliding() ? viewGlide.pending.end : null;
    const target = end?.target || viewer.getCameraTarget();
    const position = end?.position || viewer.getCameraPosition();
    const distance = Math.hypot(...position.map((value, index) => value - target[index]));
    const pose = cubePose(quaternion, {target, distance, frame});
    if (!glide) return cameraNav.place(pose);
    comments.cancelFlight();
    return glideCamera(() => { if (!cameraNav.place(pose)) return false; viewer.update(true, false); return true; }, CUBE_GLIDE);
  },
  // A drag or a hold: a running glide or pin flight stops where it is, and the controls' start and end events fire around it.
  start() {
    if (!cubeCamera.ready()) return false;
    endLiveDrags('camera-action');
    viewGlide?.cancel();
    runningMove(viewer)?.cancel();
    comments.cancelFlight();
    cameraNav.start();
    return true;
  },
  end() { cameraNav.end(); scheduleHover(); },
};
viewCube = createViewCube({host: document.querySelector('#cube'), doc: document, camera: cubeCamera, isMac,
  // G5b: Cube Settings (a right-click release, a Mac Ctrl+click, a touch long-press in the box).
  onMenu: event => openCubeMenu(event)});
viewCube.setFrame(frame);
viewCube.set({arrows: preferences.cubeArrows, axes: preferences.cubeAxes});
viewCube.setTheme(theme);

viewer.onAfterRender = () => {
  // Pins first: measure tags keep clear of pin heads, so they are placed against this frame's heads (F4 carry-over).
  if (loaded) comments.place();
  measurement?.updateAnnotation();
  measureCursor?.sync();
  // Card AN1: the drawings' edge-on fade and the 60 degree gate follow the view, once a frame.
  annotate?.afterRender();
  // GT1a: the boxes and leaders follow the view.
  if (loaded) annotationOverlay?.render();
  section?.refreshOverlay();
  properties?.refreshHelpers();
  // add-live-presence: the others' markers follow the view; the host's pointer report is read again once it is quiet.
  remotePointers?.place();
  pointerReporter?.schedule();
  if (!loaded) return;
  placeSnapMark();
  placeSelectionMarks();
  placeCapMark();
  watchLegCamera();
  if (candidateCamera && candidateCamera !== JSON.stringify(cameraSnapshot())) closeCandidates();
  // view-cube-axes G3: the cube shows the camera's view of model space, each frame. G4: while a person turns the view (an
  // orbit or touch drag, the arrow keys), the piece nearest the view tints.
  viewCube?.render(viewer.getCameraQuaternion(), {turning: Boolean(navDrag?.moved || touchDrag) || performance.now() - lastKeyNavAt < 200});
};

// Model colour (card UX4): Original or Custom is one Undo step. A custom colour edit (a picker drag, a typed hex, a key
// on the picker) recolours at most once a frame while it runs and records one Undo step when it ends ('change').
document.querySelector('#uniform-colour').addEventListener('change', () => { colourFrame.cancel(); applyAppearance(); recordInspectionChange(); saveModelColour(); });
document.querySelector('#uniform-colour-value').addEventListener('input', () => {
  document.querySelector('#uniform-colour').checked = true;
  if (loaded && !inspection.inTransaction) inspection.begin();
  colourFrame.push();
});
document.querySelector('#uniform-colour-value').addEventListener('change', () => {
  if (colourFrame.pending) colourFrame.flush();
  recordInspectionChange();
  inspection.finish();
  syncInspectionUi();
  saveModelColour();
});
// Card L22 (2.11 review item 1; D9, CC86): the Display menu's model colour is the file's: the person's own change (the
// Custom row, its colour, an Undo or Redo that puts one back) saves it per file, a custom colour or null for Original.
// A pushed colour is never saved back. The lab's service keeps no model colour (not in FILE_KEYS): the lab page is as it was.
// Card 2.69: the model colour the menu shows, the saved form (a lower-case colour, null for Original).
function shownModelColour() {
  return document.querySelector('#uniform-colour').checked ? document.querySelector('#uniform-colour-value').value.toLowerCase() : null;
}
function saveModelColour() {
  if (applyingPush) return;
  settingsService.patchFile({modelColour: shownModelColour()});
}
document.querySelector('#display-mode').addEventListener('change', event => {
  preferences = savePreferences(preferenceStorage, {...preferences, displayMode: event.target.value});
  edgesVisible = displayModeHasEdges(preferences.displayMode);
  applyDisplayMode();
  // Wireframe removes Face from every tool's Selection Mode, not only the active one.
  if (preferences.displayMode === 'wireframe' && selection.replaceMode('face', 'auto').length) {
    setStatus('Face picking is unavailable in wireframe. Selection Mode returned to Auto.');
  }
  recordInspectionChange();
});
// ---------------------------------------------------------------------------------------------------------------
// Card UX1: Settings (SR1), the one home for the viewer's preferences. Each row saves the preference and applies it at
// once: navigation to the controls, units and decimals to Measure, its tags and History and to Properties (they read the
// one setting), Rotate style by rendering the model again (then Fit all), Open in at the next load and at
// Reset inspection, Smooth camera moves on the next camera move. Settings never enter Undo.
// ---------------------------------------------------------------------------------------------------------------
function syncSettings() {
  const panel = document.querySelector('#settings-panel');
  if (!panel) return;
  for (const group of panel.querySelectorAll('[data-setting]')) {
    const key = group.dataset.setting;
    // Card 2.62 (B9-1): while Keyboard is 'auto' the detected system's segment is pressed.
    const value = key === 'theme' ? themeChoice : key === 'keyboard' ? (macKeys() ? 'mac' : 'windows') : String(preferences[key]);
    for (const tab of group.querySelectorAll('[data-value]')) {
      const on = tab.dataset.value === value;
      tab.classList.toggle('s-active', on);
      tab.setAttribute('aria-pressed', String(on));
    }
  }
  document.querySelector('#setting-mouse').value = preferences.mouseScheme;
  document.querySelector('#setting-reverse-zoom').checked = preferences.reverseZoom;
  document.querySelector('#setting-pick-see-through').checked = preferences.transparentPicking;
  document.querySelector('#setting-smooth-camera').checked = preferences.smoothCamera;
  document.querySelector('#setting-decimals').value = preferences.precision;
  // Card TX1 items 13 and 14: the speed sliders (the step's index) and Kept tags.
  for (const [id, key] of [['#setting-orbit-speed', 'orbitSpeed'], ['#setting-zoom-speed', 'zoomSpeed']]) {
    const range = document.querySelector(id);
    if (range.value !== String(preferences[key])) range.value = String(preferences[key]);
    range.setAttribute('aria-valuetext', `${speedFactor(preferences[key])}x`);
    renderRangeFill(range);
  }
  document.querySelector('#setting-kept-limit').value = String(preferences.keptLimit);
}

// Measure (the card, its tags, History, Copy text and the details lines), the Measure cursor and Properties read the
// units again; the section plane labels take the new unit.
function refreshUnits() {
  section.setUnits(preferences.units);
  measurement.render();
  measurement.updateAnnotation();
  measureCursor?.sync();
  properties.render();
  // Card 2.46 review fix 3: the open issue's "Raised from {name}" names a frame in the new unit.
  comments.calloutsChanged();
  // Card 2.47 review fix 2: so does the open delete question's title; the open list, whose header names it, closes.
  calloutQuestionsFollow();
}

// Card 2.25 (L46, R3-6A, 21.1A, PK18 A): the file on screen starts in its own length unit and standard where the person
// has set neither (services.settings.person(); preferences.js fileStartingValues); the person's choices win. Shown for
// this file: nothing is saved or heard as a Settings change here, and the next file starts again. The lab page's person
// always has both (its stored record), so the lab runs as it did.
function applyFileStarts(request) {
  const before = preferences;
  // The person through the guarded service (L22): a throwing read is reported and reads as nothing set.
  const starts = fileStartingValues(settingsService.person(), request);
  if (Object.entries(starts).every(([key, value]) => before[key] === value)) return;
  // Held (the 2.11 review's landing condition): the settings facade's record takes the file's values without sending
  // them, so a later Settings change sends only its own field, never the file's unit or standard as the person's.
  pushed(() => { preferences = savePreferences(preferenceStorage, {...preferences, ...starts}); });
  applySettings(before);
  syncSettings();
  if (before.gdtStandard !== preferences.gdtStandard) renderGdtDropdown();
}

// Apply what changed between two preference records (the Settings rows only).
function applySettings(before) {
  const changed = key => before[key] !== preferences[key];
  if (changed('transparentPicking')) { closeCandidates(); topologyFeedback?.refresh(); scheduleHover(); }
  if (changed('units') || changed('precision')) refreshUnits();
  // 12A: with a model open, a new Rotate style applies at once and the view fits again.
  if (changed('rotateStyle')) rerenderModel();
  // Card 2.62: a new Keyboard shows without a reload: the row draws its keycaps again, an open annotate bar its Undo and Redo
  // tips, the GD&T dropdown its foot, the view pill its chords and an open sheet its rows (a host's push can land while it
  // shows); tooltips, menus and the sheet read macKeys() when they open.
  if (changed('keyboard')) { toolRow?.render(); annotate?.refreshBar(); renderGdtDropdown(); viewPill?.sync(); shortcuts?.refresh(); }
  // view-cube-axes G3: the cube's arrows, X, Y, Z and Size.
  if (changed('cubeArrows') || changed('cubeAxes')) viewCube?.set({arrows: preferences.cubeArrows, axes: preferences.cubeAxes});
  if (changed('cubeSize')) fitCube();
}

function setSetting(key, value) {
  if (key === 'theme') { applyTheme(value); return; }
  if (!SETTINGS_KEYS.includes(key)) return;
  const before = preferences;
  preferences = savePreferences(preferenceStorage, {...preferences, [key]: value});
  applySettings(before);
  syncSettings();
  emit('settings', {key, value: preferences[key]});
}

// Reset to defaults: every row back to its default and Light, each applied as a change would be. Card L21 (port 2.11;
// R2-6A, 25 R8B "Reset covers every saved setting", 21.7A): every other personal setting goes back too (resetSettings,
// resetPersonSettings); the file's own Display (its Tree row included, which card TR1 used to reset) stays.
function resetAllSettings() {
  const before = preferences;
  preferences = savePreferences(preferenceStorage, resetSettings(preferences));
  applySettings(before);
  // Card L18 (port 2.8a, 14.4): the theme is reset only where Settings has the Theme row (the app's theme is its own).
  if (services.options.ownThemeRow) applyTheme('light');
  syncSettings();
  resetPersonSettings(before);
  // view-cube-axes G2b (ruling 2B, 19 Oct; 20 Oct "Keep, no notice"): Up and Front go back to +Z / -Y for everyone on the
  // file, saved as the person's own change (no line).
  changeOrientation(DEFAULT_ORIENTATION);
  emit('settings', {key: null});
}
// Card L21: the personal settings outside the Settings menu, back to their defaults (PERSON_DEFAULTS) and shown at once:
// the GD&T Standard, the plane colours, the Measure switches, tag chips and line colour, snap, the view pill's names and
// open state, and the panel states (the parts tree and the side card open; 21.5A).
function resetPersonSettings(before) {
  const defaults = PERSON_DEFAULTS;
  settingsService.patch({...defaults, snapKinds: [...defaults.snapKinds]});
  if (before.gdtStandard !== preferences.gdtStandard) { renderGdtDropdown(); emit('gdtstandard', {standard: preferences.gdtStandard}); }
  // Card 2.61 (R3 9A): Measure goes back to Inspect A/B, on the card too while Measure is on.
  if (measuring && measurement.aggregateMode !== 'inspect') measurement.setAggregateMode('inspect');
  if (JSON.stringify(before.planeColours) !== JSON.stringify(preferences.planeColours)) section.setPlaneColours(preferences.planeColours);
  snappingEnabled = defaults.snapping;
  snapKinds = [...defaults.snapKinds];
  measurement.setLegs(defaults.legs);
  measureCursorSettings = {running: defaults.runningDistance, trace: defaults.traceLine};
  document.querySelector('#measure-running-distance').checked = defaults.runningDistance;
  document.querySelector('#measure-trace-line').checked = defaults.traceLine;
  measureTagShows = {pickNames: defaults.tagPickNames, partNames: defaults.tagPartNames};
  document.querySelector('#measure-tag-pick-names').setAttribute('aria-pressed', String(defaults.tagPickNames));
  document.querySelector('#measure-tag-part-names').setAttribute('aria-pressed', String(defaults.tagPartNames));
  traceColourStored = defaults.lineColour;
  syncTraceColourRow();
  viewPill.setNames(defaults.viewNames);
  viewPill.setOpen(defaults.viewPillOpen);
  partsTree.setTreeOpen(defaults.partsTreeOpen);
  if (!sideCard.state.phone && sideCard.state.open !== defaults.sideCardOpen) (defaults.sideCardOpen ? sideCard.show() : sideCard.hide());
  toolRow?.render();
  measureCursor.sync();
  measurement.updateAnnotation();
  scheduleHover();
}

{
  const panel = document.querySelector('#settings-panel');
  // Card L18 (port 2.8a, 14.4): a host that owns the theme (`ownThemeRow` false) gets no Theme row in Settings.
  if (!services.options.ownThemeRow) dropThemeRow(panel);
  panel.addEventListener('click', event => {
    const tab = event.target.closest?.('[data-setting] [data-value]');
    if (!tab || !panel.contains(tab)) return;
    setSetting(tab.closest('[data-setting]').dataset.setting, tab.dataset.value);
  });
  document.querySelector('#setting-mouse').addEventListener('change', event => setSetting('mouseScheme', event.target.value));
  document.querySelector('#setting-reverse-zoom').addEventListener('change', event => setSetting('reverseZoom', event.target.checked));
  document.querySelector('#setting-pick-see-through').addEventListener('change', event => setSetting('transparentPicking', event.target.checked));
  document.querySelector('#setting-smooth-camera').addEventListener('change', event => setSetting('smoothCamera', event.target.checked));
  document.querySelector('#setting-decimals').addEventListener('change', event => setSetting('precision', event.target.value));
  document.querySelector('#setting-orbit-speed').addEventListener('input', event => setSetting('orbitSpeed', Number(event.target.value)));
  document.querySelector('#setting-zoom-speed').addEventListener('input', event => setSetting('zoomSpeed', Number(event.target.value)));
  document.querySelector('#setting-kept-limit').addEventListener('change', event => setSetting('keptLimit', Number(event.target.value)));
  document.querySelector('#settings-reset').addEventListener('click', () => resetAllSettings());
  // view-cube-axes G2b: Up axis (Front goes to that Up's default) and Front, the file revision's.
  document.querySelector('#setting-up-axis').addEventListener('change', event => {
    if (event.target.value === orientation.up) return;
    if (!changeOrientation({up: event.target.value, front: DEFAULT_FRONT[event.target.value]})) syncOrientationRows();
  });
  document.querySelector('#setting-front').addEventListener('change', event => {
    if (event.target.value === orientation.front) return;
    if (!changeOrientation({up: orientation.up, front: event.target.value})) syncOrientationRows();
  });
  syncSettings();
  syncOrientationRows();
}

document.querySelector('#selection-filter').addEventListener('change', event => {
  setSelectionMode(event.target.value);
  // Give the keys back to the model, so dropdown type-ahead never takes V, X or E.
  stage.focus({preventScroll: true});
});
// The one snap toggle: the row's Snap main half, the Snap menu's switch and Shift+S run the same function (card UX2: the
// row's Snap split is snap's one home; the state has no DOM holder).
function setSnapping(enabled) {
  snappingEnabled = saveSnapping(preferenceStorage, enabled);
  toolRow?.render();
  setStatus(snappingEnabled ? `Snapping on. Hold ${macKeys() ? 'Option' : 'Alt'} to suspend it.` : 'Snapping off.');
  scheduleHover();
}
// Card UX2: the Snap menu's kinds, remembered; the hover (and so the mark) follows at once.
function setSnapKinds(kinds) {
  snapKinds = saveSnapKinds(preferenceStorage, kinds);
  toolRow?.render();
  scheduleHover();
}
// The legs switch is remembered like Units (card F3); the controller draws or removes them.
document.querySelector('#measure-legs').addEventListener('change', event => saveLegs(preferenceStorage, event.target.checked));
// Card MX1: the Measure cursor's switches, off by default and remembered.
for (const [name, selector] of [['running', '#measure-running-distance'], ['trace', '#measure-trace-line']]) {
  const control = document.querySelector(selector);
  control.checked = measureCursorSettings[name];
  control.addEventListener('change', event => {
    measureCursorSettings = {...measureCursorSettings, [name]: saveMeasureCursor(preferenceStorage, name, event.target.checked)};
    measureCursor.sync();
  });
}
// MX3b: the Tag shows chips (Pick names, Part names): toggle buttons, off by default and remembered; a press redraws every
// tag at once (live and kept), without waiting for a frame.
for (const [name, selector] of [['pickNames', '#measure-tag-pick-names'], ['partNames', '#measure-tag-part-names']]) {
  const chip = document.querySelector(selector);
  chip.setAttribute('aria-pressed', String(measureTagShows[name]));
  chip.addEventListener('click', () => {
    const on = saveTagShows(preferenceStorage, name, chip.getAttribute('aria-pressed') !== 'true');
    measureTagShows = {...measureTagShows, [name]: on};
    chip.setAttribute('aria-pressed', String(on));
    measurement.updateAnnotation();
  });
}
// MX3b: the Line colour row, shown while Trace line is on. Its swatches are one radio group (the chosen one checked and
// the only one in the Tab order); a click or Left, Right, Up, Down, Home, End picks, saves and redraws the line at once.
// With nothing picked the chosen swatch follows the theme.
const traceColourRow = document.querySelector('#measure-trace-colour');
const traceSwatches = [...traceColourRow.querySelectorAll('[data-trace-colour]')];
function syncTraceColourRow() {
  traceColourRow.hidden = !measureCursorSettings.trace;
  const colour = traceColourNow();
  for (const swatch of traceSwatches) {
    const on = swatch.dataset.traceColour === colour;
    swatch.setAttribute('aria-checked', String(on));
    swatch.tabIndex = on ? 0 : -1;
  }
}
// Card L22: a pushed line colour; null (none picked) follows the theme again.
function applyLineColour(name) {
  if (name == null) { traceColourStored = null; syncTraceColourRow(); measureCursor.sync(); measurement.updateAnnotation(); return; }
  pickTraceColour(name);
}
function pickTraceColour(name, {focus = false} = {}) {
  if (!TRACE_COLOURS.includes(name)) return;
  traceColourStored = saveTraceColour(preferenceStorage, name);
  syncTraceColourRow();
  if (focus) traceSwatches.find(swatch => swatch.dataset.traceColour === name)?.focus({preventScroll: true});
  measureCursor.sync();
  measurement.updateAnnotation(); // MX3d: the live and kept lines take it at once
}
for (const swatch of traceSwatches) swatch.addEventListener('click', () => pickTraceColour(swatch.dataset.traceColour));
traceColourRow.querySelector('[role="radiogroup"]').addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const next = nextTraceColour(event.key, traceColourNow());
  if (!next) return;
  event.preventDefault();
  pickTraceColour(next, {focus: true});
});
document.querySelector('#measure-trace-line').addEventListener('change', () => syncTraceColourRow());
host.addEventListener('lab:theme', () => { syncTraceColourRow(); measureCursor.sync(); });
syncTraceColourRow();
document.querySelector('#show-axes').addEventListener('change', event => { if (loaded) viewer.setAxes(event.target.checked); recordInspectionChange(); });
// Card UX3: the view pill and the phone view sheet (view-pill.js). Its buttons in ACTION_BUTTONS are bound just below;
// it binds Names, View and the rest (its Normal to, the sheet). It is not on the close layer: Escape, an outside press
// and another surface opening leave it.
// Card 2.3b: the glide's frames are this viewer's (lifecycle.js), so dispose() stops a glide in flight.
viewGlide = createViewGlide({viewer, smooth: () => preferences.smoothCamera !== false, raf: requestAnimationFrame, caf: cancelAnimationFrame,
  // The tags choose their side again once the glide ends (the last frame drew them held).
  onDone: record => { measurement?.updateAnnotation(); scheduleHover(); emit('viewglide', {kind: record.kind, frames: record.frames.length}); }});
// Card 2.60 fix round: the keys for the items' aria-keyshortcuts (row.js ariaChord), as the tooltips take them (card 2.62:
// macKeys, the Keyboard setting).
viewPill = createViewPill({doc: document, storage: preferenceStorage, Observer: ResizeObserver, bound: new Set(Object.values(ACTION_BUTTONS).map(selector => selector.slice(1))), isMac: macKeys,
  runAction: (action, options) => runLabAction(action, options), phone: PHONE_QUERY,
  onChange: () => { fitDropdowns(); toolRow?.render(); if (loaded) { comments.place(); comments.relayout(); measurement.updateAnnotation(); } oneSheetAtATime(); }});
sheetsReady = true;
oneSheetAtATime();
syncViewPill();
// Buttons and their shortcuts share one path: each button runs its action through runLabAction.
for (const [action, selector] of Object.entries(ACTION_BUTTONS)) {
  document.querySelector(selector).addEventListener('click', () => runLabAction(action));
}
// Card UX5: the side card head's panel glyph runs 'side-card' through ACTION_BUTTONS (bound above), as I does; the rail and
// the phone's Issues button open it (frame.js). The row's dropdowns close through row.js.
document.querySelector('#explode-range').addEventListener('input', event => {
  if (!inspection.inTransaction) inspection.begin();
  const value = Number(event.target.value);
  // Card AN1 (10A): an explode change finishes the stroke in progress; the drawings ride their parts.
  annotate?.cancelGesture({keep: true});
  effects.setExplode(value);
  document.querySelector('#explode-value').textContent = effects.canExplode ? `${value}%` : 'Unavailable';
  recordInspectionChange();
});
document.querySelector('#explode-range').addEventListener('pointerdown', () => { inspection.begin(); viewDrag.explode = true; });
// Review M5 (lab-wide): a press on the slider that changed nothing (no 'change' follows) closes its transaction on release,
// so later changes are never merged into it; a press that moved closes it on 'change' as before.
document.querySelector('#explode-range').addEventListener('pointerup', () => { if (inspection.inTransaction && !inspection.dirty) inspection.cancel(); endViewDrag('explode'); });
document.querySelector('#explode-range').addEventListener('change', () => { inspection.finish(); syncInspectionUi(); endViewDrag('explode'); });
document.querySelector('#explode-range').addEventListener('pointercancel', () => {
  endViewDrag('explode');
  if (inspection.cancel()) restoreInspection(inspection.value);
});
document.querySelector('#explode-reset').addEventListener('click', () => {
  document.querySelector('#explode-range').value = '0';
  document.querySelector('#explode-value').textContent = '0%';
  annotate?.cancelGesture({keep: true});
  effects.setExplode(0);
  recordInspectionChange();
});
// Card U6: the Disable cuts switch (#section-clear) is the section controller's own; the row's × turns cuts off too.
document.querySelector('#disable-cuts').addEventListener('click', () => section.disableCuts());
document.querySelector('#section-from-selected').addEventListener('click', () => void useFaceSection());
document.querySelector('#section-pick-face').addEventListener('click', () => {
  if (preferences.displayMode === 'wireframe') { setStatus('Face picking is unavailable in wireframe.'); return; }
  // Card K1: a Section face pick is another tool. Measure turns off (card MX1: through setInspector, which clears the
  // card and the unkept tag and keeps the record) and Place Pin disarms; a pin draft or spot move asks first.
  const arm = () => {
    endArmedTools({except: ['sectionPick']});
    // The face pick arms: the current message ends now (card B1 correction round).
    endMessageForTool();
    selection.armSectionPick();
    // "Pick an original planar face for the section plane. Escape cancels" is the tool line while armed (card B1).
    syncInspectionUi();
    scheduleHover();
  };
  if ((comments.hasDraft || comments.moving) && comments.guardDraftLoss(arm)) return;
  arm();
});
// ---------------------------------------------------------------------------------------------------------------
// Card UX3: the view commands (the view pill, their keys, the ground menu and the cube)
// ---------------------------------------------------------------------------------------------------------------

// The view pill's state from the lab's: the projection, See-through, full screen, and the dead commands' reasons.
function syncViewPill(next = {}) {
  // Card 03a (KYU-230): pressed follows the browser's full screen of the page, however it was entered.
  viewPill?.sync({ortho, seeThrough: seeThrough.global, fullscreen: Boolean(document.fullscreenElement), ...next});
}

// Smooth camera moves (9A, 11A): `jump` is the command's own jump; the glide reads where it ends and glides there in
// MOTION_MS, or jumps when Smooth camera moves is off or the system asks for reduced motion. A second command cancels a
// running glide and starts from where the camera is. Returns the jump's result (false: nothing to do).
function glideCamera(jump, kind = 'view') {
  // Card NV2 (sweep Minor 4): a glide from anywhere (the cube, a menu) ends a live drag first too.
  endLiveDrags('camera-action');
  if (!viewGlide || !viewer.ready) return jump();
  // A glide takes the camera back from a fly to a pin, as a key or button does; it starts at speed then (waves 1 to 5
  // review, Minor 10), since the pin turn was moving the camera.
  // view-cube-axes (checkpoint 2, defect 2): the cube's own glides (a piece's click, a chevron, a turn arrow) ease out from
  // the start in MOTION_MS (250 ms), as the picked page's glideTo does (1 - (1 - t)^3); the view pill and the keys keep the
  // shared easing (in and out from rest).
  const takingOver = Boolean(comments.flying) || kind === CUBE_GLIDE;
  comments.cancelFlight();
  return viewGlide.glide(jump, {kind, takingOver});
}

// view-cube-axes (design.md 2): the model's centre, where three-cad-viewer's presets look from (its bounding box), else
// the view centre.
function modelCentre() {
  const centre = viewer.bbox?.center?.();
  return Array.isArray(centre) && centre.length === 3 && centre.every(Number.isFinite) ? [...centre] : viewer.getCameraTarget();
}
// view-cube-axes (design.md 2): put a named view (camera-moves.js viewFor: a face, an edge, a corner or 'iso') on the
// camera in the orientation's frame, looking at `target`, with the up U (the Top and Bottom rules at the poles; a roll or a
// trackball turn is undone). The distance stays (a perspective camera's zoom is its distance); an orthographic camera sits
// at three-cad-viewer's own camera distance, as its presets put it. False for an unknown name or no camera.
function placeView(name, target = viewer.getCameraTarget()) {
  if (!viewer.ready) return false;
  const position = viewer.getCameraPosition();
  const current = Math.hypot(...position.map((value, index) => value - target[index]));
  const preset = viewer.camera?.camera_distance;
  const distance = ortho && Number.isFinite(preset) && preset > 0 ? preset : current;
  const pose = viewFor(name, frame, {target, distance});
  if (!pose || !cameraNav.place(pose)) return false;
  viewer.update(true, false);
  return true;
}
// A standard view, keeping the view centre (the six views, the cube's faces, edges and corners).
function orientJump(view) {
  return placeView(view, viewer.getCameraTarget());
}
// view-cube-axes (design.md 2): the orientation from the host, {up, front, canEdit, setBy, setAt} (commands.orientation.set;
// LoadRequest.orientation with `turn: false`, the load then opens in the new frame). Up and Front are cleaned
// (camera-moves.js orientationOf: an unknown pair is +Z / -Y, a Front on Up's axis is Up's default). A new Up or Front moves
// the camera only, never renders the model again: it turns about its target by the old-to-new frame rotation, then up = U
// (turnToFrame; it glides as the views do, or jumps with Smooth camera moves off or reduced motion). A glide ends a live
// drag, so a live change from elsewhere waits for the camera to rest first (cameraResting; the app side's timing, G2b).
// Returns whether Up or Front changed.
function setOrientation(value, {turn = true} = {}) {
  const pair = orientationOf(value);
  const setBy = value?.setBy && typeof value.setBy === 'object' ? {id: typeof value.setBy.id === 'string' ? value.setBy.id : null,
    name: typeof value.setBy.name === 'string' ? value.setBy.name : ''} : null;
  const from = frame;
  orientation = {...pair, canEdit: value?.canEdit === true, setBy, setAt: typeof value?.setAt === 'string' ? value.setAt : null};
  frame = orientationFrame(pair);
  orientationKnown = true;
  const changed = from.up !== frame.up || from.front !== frame.front;
  if (changed && turn) turnToFrame(from);
  // view-cube-axes G3: the cube's faces take the new frame's names.
  if (changed) viewCube?.setFrame(frame);
  // G2b: Settings' Up axis and Front (an open list redraws) and Properties' Orientation row follow.
  syncOrientationRows();
  refreshCubeMenu();
  properties?.render();
  emit('orientation', {...orientation, setBy: setBy && {...setBy}, changed});
  return changed;
}
// view-cube-axes G2b (design.md 2): whether the person may change Up and Front here: the host's `canEdit` (false while the
// orientation is unknown, a failed read included, so the viewer never saves over a value it has not seen), or the lab's own.
function orientationEditable() { return labOrientation || orientation.canEdit === true; }
// Settings › Model: Up axis (all six) and Front (the four square to Up), greyed while not editable. The Front list is
// refilled for the Up shown; an open list draws its rows again (another person's change lands while it is open).
function axisText(axis) { return axis.replace('-', '\u2212'); }
function syncOrientationRows() {
  const up = document.querySelector('#setting-up-axis'), front = document.querySelector('#setting-front');
  if (!up || !front) return;
  const fronts = frontsFor(orientation.up);
  if ([...front.options].map(option => option.value).join() !== fronts.join()) {
    front.replaceChildren(...fronts.map(axis => { const option = document.createElement('option'); option.value = axis; option.textContent = axisText(axis); return option; }));
  }
  const off = !orientationEditable();
  for (const [select, value] of [[up, orientation.up], [front, orientation.front]]) {
    if (select.value !== value) select.value = value;
    if (select.disabled !== off) select.disabled = off;
    select.closest('.settings-line')?.classList.toggle('x-line-off', off);
  }
  // Checkpoint 3 fix: a person who cannot edit the file is told why (G5b's split: the host says view-only); greyed because
  // the orientation could not be read (or is still on its way) shows no line.
  const reason = document.querySelector('#setting-orientation-reason');
  const viewOnly = off && orientationKnown && !hostCanEdit();
  if (reason && reason.hidden === viewOnly) reason.hidden = !viewOnly;
  syncModelNote();
  for (const entry of selectMenus) if ((entry.id === '#setting-up-axis' || entry.id === '#setting-front') && entry.menu?.isOpen) entry.menu.renderRows();
}
// The person's own change (Settings' Up axis or Front, Reset to defaults; Cube Settings later): shown at once (the camera
// turns), then saved for everyone on the file through `services.orientation.save`. A new Up takes its default Front. The
// saved answer (who and when) replaces the shown one; a refused save puts the old value back (the camera turns back) and
// says so. No line on success: the person made the change (design.md 2, "Your own change in this tab shows no notice").
// Checkpoint 3 fix (coordinator): a save that fails while Settings is open also says so in Settings › Model's note, in the
// error colour, until Settings closes or the next change saves; the note then reads as before. The notice and #status are
// unchanged.
function syncModelNote() {
  const note = document.querySelector('#setting-model-note');
  if (!note) return;
  const text = orientationSaveFailed ? ORIENTATION_NOT_SAVED : MODEL_NOTE;
  if (note.textContent !== text) note.textContent = text;
  note.classList.toggle('is-error', orientationSaveFailed);
}
function setOrientationSaveFailed(on) {
  if (orientationSaveFailed === on) return;
  orientationSaveFailed = on;
  syncModelNote();
}
function changeOrientation(value) {
  if (lifecycle.disposed || !orientationEditable()) return false;
  const next = orientationOf(value);
  if (next.up === orientation.up && next.front === orientation.front) return false;
  const before = orientationForHost();
  const atDefault = next.up === DEFAULT_ORIENTATION.up && next.front === DEFAULT_ORIENTATION.front;
  let me = null;
  try { me = services.host.user(); } catch (error) { (globalThis.reportError || console.error)(error); }
  orientationFollow += 1; // a live change still waiting is older than this one
  setOrientation({...next, canEdit: orientation.canEdit, setBy: atDefault ? null : {id: me?.id ?? null, name: me?.name ?? ''},
    setAt: atDefault ? null : new Date().toISOString()});
  const ticket = ++orientationSaves;
  // Review fix 4: a live change followed after this save started (another person's, or this one settled by the stream)
  // is newer than the save's answer: it stands, whatever the answer says.
  const follows = orientationFollow;
  Promise.resolve().then(() => services.orientation.save({up: next.up, front: next.front})).then(saved => {
    if (lifecycle.disposed || ticket !== orientationSaves) return;
    setOrientationSaveFailed(false);
    if (follows !== orientationFollow) return;
    if (!saved || typeof saved !== 'object') return;
    setOrientation(saved);
  }, error => {
    // Review fix 2: a failure the host marks expected is already said here (the line below); anything else is reported.
    if (error?.expected !== true) (globalThis.reportError || console.error)(error);
    if (lifecycle.disposed || ticket !== orientationSaves || follows !== orientationFollow) return;
    setOrientation(before);
    setStatus(ORIENTATION_NOT_SAVED, {kind: 'error'});
    if (toolRow?.shows('settings')) setOrientationSaveFailed(true);
  });
  return true;
}
// Another person's change (or this person's in another tab), from the host (commands.orientation.follow): applied once the
// camera is at rest (no drag, glide, pin flight, wheel or key turn, nor a drawing stroke), then the camera turns and the
// line says who changed it. A newer change, a host's set or the person's own change overtakes one still waiting.
// Review fix 5: `quiet`, the person's own save settled by the stream after someone else's change, turns with no line.
function followOrientation(value, {byName = null, quiet = false} = {}) {
  const ticket = ++orientationFollow;
  return waitForRest({atRest: () => cameraResting() && !annotate?.stroking,
    stillWanted: () => !lifecycle.disposed && ticket === orientationFollow, setTimer: setTimeout}).then(rested => {
    if (!rested || lifecycle.disposed || ticket !== orientationFollow) return false;
    const changed = setOrientation(value);
    const named = [byName, value?.setBy?.name].find(text => typeof text === 'string' && text.trim());
    const name = named ? named.trim() : 'Someone';
    if (changed && !quiet) setStatus(`Up and front changed by ${name}`);
    return changed;
  });
}
// Properties' Orientation row (KYU-302 S2A): "Up +Z, front −Y" and "Default", or "Set by {name} · {date}" ("you" for the
// person), or a loading line until the host has said it.
function orientationRow() {
  const dateParts = {day: 'numeric', month: 'short'};
  if (!orientationKnown) return {label: 'Orientation', text: 'Loading…'};
  const pair = `Up ${axisText(orientation.up)}, front ${axisText(orientation.front)}`;
  if (orientation.up === DEFAULT_ORIENTATION.up && orientation.front === DEFAULT_ORIENTATION.front) return {label: 'Orientation', text: `${pair}\nDefault`};
  let me = null;
  try { me = services.host.user(); } catch { /* reported where it is used for a save */ }
  const by = orientation.setBy;
  const who = by && me?.id && by.id === me.id ? 'you' : by?.name?.trim() || 'Someone';
  const at = orientation.setAt ? new Date(orientation.setAt) : null;
  const date = at && Number.isFinite(at.getTime())
    ? at.toLocaleDateString('en-GB', at.getFullYear() === new Date().getFullYear() ? dateParts : {...dateParts, year: 'numeric'}) : '';
  return {label: 'Orientation', text: `${pair}\nSet by ${who}${date ? ` \u00b7 ${date}` : ''}`};
}
// The camera turned from `from`'s frame into the current one (camera-moves.js turnBetweenFrames). Nothing without a model.
// Checkpoint 3 fix: a turn that starts while an earlier orientation turn still glides (two quick changes, a save refused
// at once) turns from where that glide will end, as the cube's arrows build on its pending glide, so the camera ends
// exactly where one turn from rest would.
function turnToFrame(from) {
  if (!loaded || !viewer.ready || frameState?.state) return false;
  const pending = viewGlide?.pending?.kind === ORIENTATION_GLIDE ? viewGlide.pending.end : null;
  const view = pending?.position && pending?.target ? {position: pending.position, target: pending.target}
    : {position: viewer.getCameraPosition(), target: viewer.getCameraTarget()};
  const pose = turnBetweenFrames(view, from, frame);
  if (!pose) return false;
  comments.cancelFlight();
  return glideCamera(() => { cameraNav.place(pose); viewer.update(true, false); }, ORIENTATION_GLIDE);
}
// LoadRequest.orientation read once (a host's getter may throw: reported, and the orientation on hand stays): undefined
// when the request has none, else the value (null reads as the default).
function loadOrientation(request) {
  try {
    if (!request || typeof request !== 'object' || !('orientation' in request)) return undefined;
    const value = request.orientation;
    return value === undefined ? undefined : value === null ? null : {...value};
  } catch (error) {
    (globalThis.reportError || console.error)(error);
    return undefined;
  }
}
const orientationForHost = () => ({...orientation, setBy: orientation.setBy && {...orientation.setBy}});
function orientTo(view) {
  if (!loaded) return;
  glideCamera(() => orientJump(view));
}
// Card U3's cube: its faces are views, so their clicks glide too (coordinator call). view-cube-axes G3: the cube's onPick.
// Default view (round 3 7A, big alignment 5A): the iso view fitted to the model; it replaces Home. The view pill's
// Default, Shift+7 and the ground menu run it.
function defaultView() {
  if (!loaded) return false;
  return glideCamera(() => { placeView('iso', modelCentre()); framePartIds([...visibility.keys()]); });
}
// Fit all and Fit selected glide (11A); a load and Reset inspection fit with framePartIds, which jumps.
function fitPartIds(partIds) {
  if (!loaded || !partIds.length) return false;
  return glideCamera(() => framePartIds(partIds));
}
// Card AS1 item 6: Fit selection with features selected frames the features (their display points, as drawn, explode
// included), never smaller than about 10% of the largest owning part's diagonal; with parts selected, the parts as before.
// A feature on a hidden part does not count.
function fitSelected() {
  if (!loaded) return false;
  const entities = selection.resting.entities.filter(entity => visibility.get(entity.partId) !== false);
  if (!entities.length) return fitPartIds(selectedParts());
  const points = entities.flatMap(entity => entityPoints(partById.get(entity.partId)?.shape, entity, partOffset(entity.partId)));
  const ownerDiagonal = Math.max(0, ...selectedParts().map(partId => boxDiagonal(partBounds.get(partId))));
  const box = featureFrameBox(points, {ownerDiagonal});
  if (!box) return fitPartIds(selectedParts());
  return glideCamera(() => frameBox(box));
}
// Persp. or Ortho: switches the projection (gaps 7A: the button shows the current one).
function toggleProjection() {
  if (!loaded) return;
  viewGlide?.cancel();
  ortho = !ortho;
  // The other camera keeps its own up: the roll comes across with the rotation (three-cad-viewer copies only that).
  const up = cameraNav.up();
  viewer.setOrtho(ortho);
  if (up && cameraNav.setUp(up)) { viewer.controls?.controls?.update?.(); viewer.update(true, false); }
  syncViewPill();
  setStatus(ortho ? 'Orthographic projection.' : 'Perspective projection.');
}
// Card 2.10b (18.3A, R2-7A): an undo or redo of your own pin move, drawing session or GD&T change goes through the host's
// service with the current version (the saves are 2.10a's); the step walked is their cause, so a Stale answer drops it
// (undoSkipped) and the line names who changed the thing since.
let undoCause = null;
function walkInspection(state) {
  if (!state) return;
  undoCause = inspection.lastCommandId;
  try {
    restoreInspection(state, {full: inspection.lastTransitionKind === 'reset'});
    annotationSync?.changed({cause: undoCause});
  } finally { undoCause = null; }
}
function undoSkipped(cause) { if (cause && inspection.drop(cause)) syncInspectionUi(); }
function undoInspection() {
  walkOrKeep(inspection.undo(), undoInspection);
}
function redoInspection() {
  walkOrKeep(inspection.redo(), redoInspection);
}
// Card 2.63 (71.1 B, reverses CC149): a Keep press (Keep, K, a tag's pushpin) is one Undo step, holding the keep only (keep-history.js). Its
// walk sets the record's kept state back, with no line of its own (the lab's Undo line); a keep the kept limit now refuses
// says the Keep's own refusal (measurement.js setKept) and leaves the history; a step whose record is gone walks on to the
// next one.
function walkOrKeep(state, again) {
  if (!state || inspection.lastTransitionKind !== 'keep') { walkInspection(state); return; }
  const walked = walkKeepStep(inspection, state, {keptState: id => measurement.keptState(id), setKept: (id, kept) => measurement.setKept(id, kept)});
  syncInspectionUi();
  if (walked.skip) again();
}
// Card 2.63: after a Keep press, its step; after any other History change, the records it changed leave every state and
// step of the history, wherever they wait (review fix 1; an old step never undoes them).
function keepHistoryChanged({id = null, kept = false, elsewhere = false, ids = []} = {}) {
  if (elsewhere) { if (forgetKeeps(inspection, ids)) syncInspectionUi(); return; }
  if (!loaded || inspection.restoring) return;
  if (recordKeepStep(inspection, id, kept) !== null) syncInspectionUi();
}
// Reset inspection (the view pill's Reset): everything back to how the model opened, one Undo step. It jumps (11A).
function resetInspection() {
  if (!loaded) return;
  viewGlide?.cancel();
  const before = inspectionSnapshot({includeCamera: true});
  const defaults = structuredClone(before);
  defaults.visibility = [...visibility.keys()].map(id => [id, true]);
  defaults.isolateSnapshot = null;
  defaults.section = structuredClone(section.state);
  defaults.section.activeAxis = 'X';
  defaults.section.mode = 'independent';
  defaults.section.sourceMode = 'xyz';
  defaults.section.face.enabled = false;
  defaults.section.face.ref = null;
  defaults.section.showHelpers = true;
  for (const [axis, plane] of Object.entries(defaults.section.planes)) {
    const index = {X: 0, Y: 1, Z: 2}[axis];
    const bounds = effects.sectionBounds;
    plane.enabled = false;
    plane.flip = false;
    if (bounds) plane.coordinate = (bounds.min[index] + bounds.max[index]) / 2;
  }
  defaults.explode = 0;
  defaults.opacity = [];
  defaults.uniform = false;
  defaults.edgesVisible = displayModeHasEdges(preferences.displayMode);
  defaults.axesVisible = false;
  defaults.selected = [];
  defaults.selectedEntities = [];
  defaults.activeTool = null;
  defaults.measurement = resetMeasurementSnapshot(before.measurement);
  // Card UX1: Reset inspection returns to the projection models open in (Settings, Open in).
  if (defaults.camera) defaults.camera.ortho = preferences.openIn !== 'perspective';
  restoreInspection(defaults, {full: true});
  // Card NV1a: Reset inspection is a Default view too: the orientation's up comes back after a roll (view-cube-axes).
  placeView('iso', modelCentre());
  framePartIds([...visibility.keys()]);
  inspection.replace(before);
  inspection.change({...inspectionSnapshot({includeCamera: true}), camera: cameraSnapshot()}, 'reset');
  syncInspectionUi();
}
// Full screen enters and leaves; the view pill's button shows pressed while it is on.
// Card 03a (KYU-230, supersedes 2.60's own mode): the browser's full screen of the whole page, from the button and ⌘⇧F or
// Ctrl+Shift+F. The host's toggleFullScreen() runs it (the app's covers the whole app); a host without one gets the same
// here: leave, or enter on the page's root and lock Escape (Chromium), so a short Esc stays the viewer's and a held Esc
// leaves. A refused request does nothing. The line and the pressed state come from fullscreenchange (below), since the
// request is async and can be refused.
function toggleFullscreen() {
  const toggle = services.host.toggleFullScreen;
  if (typeof toggle === 'function') {
    try { toggle(); } catch (error) { (globalThis.reportError || console.error)(error); }
    return;
  }
  void (async () => {
    try {
      if (document.fullscreenElement) { await document.exitFullscreen(); return; }
      await document.documentElement.requestFullscreen();
      await navigator.keyboard?.lock?.(['Escape']);
    } catch { /* refused: nothing changes */ }
  })();
}
// Card 03a (KYU-230): every change of the page's full screen, from any source, re-syncs the pill and says the new state.
document.addEventListener('fullscreenchange', () => {
  syncViewPill();
  setStatus(document.fullscreenElement ? 'Full screen on.' : 'Full screen off.');
});
// Opening another file leaves a pin draft: ask first (F4 review answer 2); Discard goes on to the file.
// Card L8 (port 2.8a, 34.2B): the lab page's Open, file input and Sample; a host with `labChrome` false has none (the
// lookups find nothing, host-chrome.js).
document.querySelector('#open')?.addEventListener('click', () => {
  // After Discard the Comments panel closes and Comment disarms before the file chooser opens (F4 carry-over), so a
  // cancelled chooser leaves nothing armed.
  const afterDiscard = () => {
    comments.disarm();
    if (mode === 'comments') setInspector('comments');
    document.querySelector('#file').click();
  };
  if (comments.guardDraftLoss(afterDiscard)) return;
  document.querySelector('#file').click();
});
document.querySelector('#file')?.addEventListener('change', event => {
  if (event.target.files[0]) load(event.target.files[0]);
  event.target.value = '';
});
document.querySelector('#demo')?.addEventListener('click', () => { if (!comments.guardDraftLoss(() => load())) load(); });

// A genuine blank viewport click, and Escape's selection rung: drop the resting selection (components or
// entities, including a face from Section Pick face or context Normal-to) and the measurement. History and
// kept labels stay.
function clearViewportSelection() {
  selection.clearResting();
  comments.closeOpenPin({sync: false});
  clearComponentHighlight();
  measurement.clear();
  syncTreeState();
}

// ---------------------------------------------------------------------------------------------------------
// Selection Mode
// ---------------------------------------------------------------------------------------------------------

// The one control edits the active tool's setting (BEHAVIOUR 1). V, Shift+C, X, E and Shift+V run the same function.
function setSelectionMode(value) {
  const context = toolContext();
  if (context.forced) {
    setStatus(`${TOOL_LABELS[context.tool]} picks ${MODE_ONLY_LABELS[context.forced].toLowerCase()} until the pick is done.`);
    syncSelectionModeControl();
    return false;
  }
  if (preferences.displayMode === 'wireframe' && value === 'face') {
    setStatus('Face picking is unavailable in wireframe.');
    syncSelectionModeControl();
    return false;
  }
  if (!selection.setMode(context.tool, value)) { syncSelectionModeControl(); return false; }
  closeCandidates();
  syncInspectionUi();
  setStatus(`Selection Mode: ${value === 'auto' ? 'Auto' : MODE_ONLY_LABELS[value]}`);
  scheduleHover();
  return true;
}

// ---------------------------------------------------------------------------------------------------------
// Actions shared by buttons and shortcuts
// ---------------------------------------------------------------------------------------------------------

// An action consumes the resting selection: Measure takes the entities as A (and B) and the selection with its
// highlight is cleared, so no stale face stays lit and Normal to follows Measure's face.
function seedMeasurement(seed) {
  if (!measuring || !seed?.length || !measurement.seed(seed)) return false;
  selection.clearResting();
  clearComponentHighlight();
  syncTreeState();
  return true;
}

// Measure acts on the selection: one selected entity becomes A, two become A and B (BEHAVIOUR 1.1).
function toggleMeasure() {
  const opening = mode !== 'measure';
  const selectedCount = selection.resting.entities.length;
  setInspector('measure');
  if (!opening || !measuring) return;
  const seed = measureSeed(selection.resting);
  if (!seedMeasurement(seed)) return;
  const extra = selectedCount > 2 ? ' Measure uses the first two selected.' : '';
  setStatus(`${seed.length === 1 ? 'The selected entity is A.' : 'The selected entities are A and B.'}${extra}`);
}

// The zoom buttons and Z / Shift+Z glide (11A). A zoom pressed during a zoom glide builds on where that glide ends, so a
// held key zooms as far as it did when it jumped.
function zoomBy(factor) {
  if (!loaded || !viewer.ready) return;
  const pending = viewGlide?.pending;
  const base = pending?.kind === 'zoom' && Number.isFinite(pending.end.zoom) ? pending.end.zoom : viewer.getCameraZoom();
  glideCamera(() => { viewer.setCameraZoom(base * factor, false); viewer.update(true, false); }, 'zoom');
}

// Arrows orbit the model 15° (Shift 90°) about the view target: Right turns it right, Up tips its front up.
function rotateView(direction, degrees) {
  if (!loaded || !viewer.ready || !viewer.controls) return;
  // Card UX1: under Trackball the view turns about the camera's own axes (screen-relative): left and right about the
  // screen's up, up and down about its right. The orbit controls' turns do not exist there.
  if (renderedWith.rotateStyle === 'trackball') {
    const camera = viewer.camera.getCamera();
    const turned = trackballTurn({position: viewer.getCameraPosition(), target: viewer.getCameraTarget(), up: camera.up.toArray()}, direction, degrees, frame.U);
    if (!turned) return;
    camera.position.set(...turned.position);
    camera.up.set(...turned.up);
    camera.lookAt(...viewer.getCameraTarget());
    viewer.controls.update();
    viewer.update(true, false);
    return;
  }
  if (direction === 'left' || direction === 'right') viewer.controls.rotateLeft(direction === 'right' ? degrees : -degrees);
  else viewer.controls.rotateUp(direction === 'up' ? degrees : -degrees);
  viewer.update(true, false);
}

// Ctrl+Shift+arrows move the model a tenth of the view in the arrow's direction.
function panView(direction) {
  if (!loaded || !viewer.ready) return;
  const THREE = window.THREE;
  const camera = viewer.camera.getCamera();
  camera.updateMatrixWorld();
  const target = new THREE.Vector3(...viewer.getCameraTarget());
  const position = new THREE.Vector3(...viewer.getCameraPosition());
  const height = camera.isOrthographicCamera ? (camera.top - camera.bottom) / camera.zoom
    : 2 * Math.tan(camera.fov * Math.PI / 360) * position.distanceTo(target);
  const step = height * 0.1;
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  const [sx, sy] = {left: [1, 0], right: [-1, 0], up: [0, -1], down: [0, 1]}[direction] || [0, 0];
  const delta = right.multiplyScalar(sx * step).add(up.multiplyScalar(sy * step));
  viewer.setCameraTarget(target.add(delta).toArray(), false);
  viewer.setCameraPosition(position.add(delta).toArray(), false, false);
  viewer.update(true, false);
}

// Card UX5: the keyboard shortcuts overlay O1 (shortcuts-overlay.js), built from the keymap with K1's gesture rows on
// every open. One surface on the close layer; it owns its Escape (the search first, then close) and `?`.
const shortcuts = createShortcutsOverlay({doc: document, scrim: document.querySelector('#shortcut-scrim'), dialog: document.querySelector('#shortcut-sheet'),
  // Card 2.8d (L19, 39 P3A): the host's groups last (the app's "Issues and tasks"); the lab page has none.
  // Card 2.62 (B9-17, B9-18): the keyboard rows take the Keyboard setting (macKeys(), read on every open); the gesture rows
  // and their caps stay on the detected system (isMac), as they name the drag modifiers the pointer really takes.
  groups: () => shortcutGroups(macKeys(), gestureRows(preferences.mouseScheme, shownDevice(preferences.inputDevice, inputClassifier.decided, pointer.type), {isMac}), services.options.extraShortcutGroups), glyph: rowGlyph, dismiss, opener: () => document.querySelector('#pill-keys'),
  fallbackFocus: () => stage, onChange: () => scheduleHover(), isMac /* SC1 review m1, card 2.62: the gesture caps take main.js's detected system; the one source of the keys is macKeys() */});
function toggleShortcutSheet(open) { shortcuts.toggle(open); }

// Card UX3 (6C): Space does nothing; the pointer views menu (Space) went with its ground menu item.

// The visible part under the pointer: the id buffer at the pointer, or the cut part when the pointer is on its cap.
function partUnderPointer() {
  if (!loaded || !pointer.inside || !viewer.idPicker) return null;
  const rect = viewer.getCanvas().getBoundingClientRect();
  const session = createIdPick(viewer, {generation: currentPayload.generation, x: pointer.x - rect.left, y: pointer.y - rect.top});
  let hit = session.pick({windowSize: 1});
  if (hit && visibility.get(hit.entity.partId) === false) hit = session.pick({topoFilter: ['face'], windowSize: 1});
  if (hit && visibility.get(hit.entity.partId) === false) hit = null;
  const ray = viewportRay({viewer, clientX: pointer.x, clientY: pointer.y});
  // A hit the cut has removed never hides a cap (L2, as in computeHover).
  const tFirst = hit?.point && ray && pointPassesCuts(hit.point, section.state) ? Math.hypot(...hit.point.map((value, index) => value - ray.origin[index])) : Infinity;
  const cap = ray && section.hasCuts ? findCapHit({ray, section: section.state, tFirst, parts: capParts()}) : null;
  return cap?.partId || hit?.entity.partId || null;
}

// The nearest hidden part along the pointer ray (hidden parts are not in the id buffer).
function hiddenPartUnderPointer() {
  const THREE = window.THREE;
  if (!loaded || !pointer.inside || !THREE?.Raycaster) return null;
  const rect = viewer.getCanvas().getBoundingClientRect();
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera({x: (pointer.x - rect.left) / rect.width * 2 - 1, y: 1 - (pointer.y - rect.top) / rect.height * 2}, viewer.camera.getCamera());
  let best = null;
  for (const part of currentPayload.shapes.parts) {
    if (visibility.get(part.id) !== false) continue;
    const group = viewer.nestedGroup.groups[part.id];
    if (!group?.front) continue;
    group.updateMatrixWorld(true);
    const hit = raycaster.intersectObject(group.front, false)[0];
    if (hit && (!best || hit.distance < best.distance)) best = {partId: part.id, distance: hit.distance};
  }
  return best?.partId || null;
}

const componentPartIds = partId => {
  const componentId = assembly.partToComponent.get(partId);
  return {componentId, partIds: assembly.byId.get(componentId)?.partIds || [partId]};
};

// V: back to the resting Select state, as the app's V (Select tool). Measure closes exactly as its button closes
// it (card MX1, 7A: the card and the unkept tag clear, History keeps the record, kept tags stay), Comment disarms and drops its draft (the Comments list stays open), a
// Section face pick is disarmed, and the resting Selection Mode is Auto.
function returnToSelect() {
  // Card U3: V is the pill's Select, so an Orbit or Pan hold goes back to Select too.
  navMode = 'select';
  endArmedTools();
  setSelectionMode('auto');
}

// Tab hides the part under the pointer, Shift+Tab shows the hidden part under it: the same paths as Hide and
// the tree's show checkbox, so each is one Undo entry.
function hideUnderPointer(resolved, {howBack = 'Shift+Tab over it shows it again.'} = {}) {
  const partId = resolved || partUnderPointer();
  if (!partId) return;
  const {componentId, partIds} = componentPartIds(partId);
  hideParts(partIds);
  setStatus(`Hidden: ${componentName(componentId)}. ${howBack}`);
}

// Y: the visible selection first (the Hide button's path), else the part under the pointer. With neither, the
// Hide button's reason is shown.
function hidePointerOrSelection() {
  const componentIds = selectedComponentIds();
  if (selectedParts().some(partId => visibility.get(partId) !== false)) {
    runLabAction('hide', {source: 'key'});
    setStatus(`Hidden: ${componentIds.map(componentName).join(', ')}. Shift+Y shows all.`);
    return;
  }
  const partId = partUnderPointer();
  if (partId) { hideUnderPointer(partId, {howBack: 'Shift+Y shows all.'}); return; }
  runLabAction('hide', {source: 'key'});
}

function showUnderPointer(resolved) {
  const partId = resolved || hiddenPartUnderPointer();
  if (!partId) return;
  const {componentId, partIds} = componentPartIds(partId);
  setPartsVisibility(partIds.filter(id => visibility.get(id) === false), true);
  setStatus(`Shown: ${componentName(componentId)}.`);
}

// Why an action that has no button of its own does nothing now (card U2: the tree replaced the Model panel's Hide,
// Isolate and Show all buttons; the keys, the menus and the tree's rows run them). Hide said this as its button's title.
const ACTION_BLOCKED = {
  hide: () => selectedParts().some(partId => visibility.get(partId) !== false) ? ''
    : selectedParts().length ? 'The selection is already hidden. Show it from the tree or the right-click menu.' : 'Select a visible component first',
};

const LAB_ACTIONS = {
  measure: toggleMeasure,
  comment: () => comments.toggle(),
  // Card K1: these toggle their dropdown and arm nothing.
  section: () => toolRow?.toggle('section'),
  explode: () => toolRow?.toggle('explode'),
  appearance: () => toolRow?.toggle('appearance'),
  properties: () => toolRow?.toggle('properties'),
  // Card AS1 item 8: in a one-part file Shift+I says why and does nothing (a key has no menu row to leave out).
  isolate: () => { if (onePart && !isolateSnapshot) { setStatus(ONE_PART_REASON); return; } toggleIsolate(selectedParts()); },
  hide: () => hideParts(selectedParts()),
  'show-all': () => showAllParts(),
  // Card UX3: the view pill's commands (and their keys); views, Default, fits, Normal to and zoom glide.
  fit: () => fitPartIds([...visibility.keys()]),
  'view-front': () => orientTo('front'),
  'view-rear': () => orientTo('rear'),
  'view-top': () => orientTo('top'),
  'view-bottom': () => orientTo('bottom'),
  'view-left': () => orientTo('left'),
  'view-right': () => orientTo('right'),
  'view-default': () => defaultView(),
  'reset-inspection': () => resetInspection(),
  fullscreen: () => void toggleFullscreen(),
  projection: () => toggleProjection(),
  'normal-to': () => void normalToFace(),
  undo: undoInspection,
  redo: redoInspection,
  'zoom-in': () => zoomBy(1.25),
  'zoom-out': () => zoomBy(1 / 1.25),
  'rotate-15': direction => rotateView(direction, 15),
  'rotate-90': direction => rotateView(direction, 90),
  pan: direction => panView(direction),
  // Card AS1: the selected features when features are selected (fitSelected), else the parts.
  'zoom-selected': () => fitSelected(),
  'mode-component': () => setSelectionMode('component'),
  'mode-edge': () => setSelectionMode('edge'),
  'mode-face': () => setSelectionMode('face'),
  'mode-vertex': () => setSelectionMode('vertex'),
  'select-tool': returnToSelect,
  'hide-under-pointer': hideUnderPointer,
  'show-under-pointer': showUnderPointer,
  'hide-pointer-or-selection': hidePointerOrSelection,
  'snap-toggle': () => setSnapping(!snappingEnabled),
  'see-through': () => toggleSeeThrough(),
  // Card UX4: Shift+T, per-part opacity on the selection (its features' parts included); T stays global see-through.
  'make-transparent': () => makeTransparent(selectedParts()),
  'shortcut-sheet': () => toggleShortcutSheet(),
  // Card UX5 (1C): I and the head's panel glyph open or collapse the side card (Shift+I stays Isolate).
  'side-card': () => sideCard.toggle(),
  // Card PN1: the next and previous pin in the list order, opened with turnToPin.
  // Card AN1: the Annotate split's main half (no key): arm, or disarm when armed (round 2 1A).
  annotate: () => annotate?.toggle(),
  // GT1a: the GD&T split's main half arms the current type (disarms when armed); Shift+G toggles the Annotations window.
  // Card 2.54: A and G run these too, and only arm (runLabAction's key gate).
  gdt: () => gdt?.toggle(),
  // Card 2.54 (batch-1 F1, R4 1A, R6 6B): K is the Measure card's Keep (measure-card.js on.keep): keep the live result, or
  // stop keeping a kept one. Keep off (disabled) is a dead button with no title, so K does nothing and says nothing.
  keep: () => {
    const button = document.querySelector('#measure-card-keep');
    if (!button || button.disabled) { if (deadNotice(button)) setStatus(deadNotice(button)); return; }
    measurement.pressKeep();
  },
  'annotations-list': () => toolRow?.toggle('annots'),
  'next-pin': () => comments.step(1),
  'previous-pin': () => comments.step(-1),
};

// One entry point for buttons and keys. A key whose button is disabled does nothing and says why.
// Card UX3: the camera moves that do not glide (the arrows, keyboard pan, Undo and Redo) and PN1's pin turns (] and [)
// stop a running glide first.
const JUMPING_CAMERA_ACTIONS = Object.freeze(['rotate-15', 'rotate-90', 'pan', 'undo', 'redo', 'next-pin', 'previous-pin']);
// Card UX3: `button` is the control that ran it when that is not the action's ACTION_BUTTONS home (the view pill's Normal
// to); a dead one says why beside it. The phone view sheet runs its commands as 'sheet': a dead one says why on the
// notice line.
function runLabAction(action, {arg, source = 'button', button: pressed = null} = {}) {
  if (action === 'comment' && !hostCanCreateIssue()) {
    comments.refreshAccess();
    setStatus(NO_ISSUE_CREATE_RIGHTS);
    return false;
  }
  // Card AN1: while a session is open, Undo and Redo (the keys) step through the session; the row's buttons are off.
  if (annotate?.sessionOpen && (action === 'undo' || action === 'redo')) { if (action === 'undo') annotate.undo(); else annotate.redo(); return true; }
  // GT1a: while a GT1 bar is open the lab's Undo and Redo do nothing (one Undo press means one thing).
  if (gdt?.barOpen && (action === 'undo' || action === 'redo')) return true;
  // Card 2.54 (batch-1 R4 2B, R4 3B, R6 7A, call 29): A and G only arm, never turn a tool off, and wait while another tool
  // is on (lab-keymap.js armingKeyBlocked). On a phone they say the tools' own phone lines. The buttons keep their toggling.
  if (source === 'key' && (action === 'annotate' || action === 'gdt')) {
    if (PHONE_QUERY?.matches) { setStatus(action === 'annotate' ? ANNOTATE_STATUS.phone : GDT_STATUS.phone); return false; }
    if (armingKeyBlocked(action, {tools: armedTools(), placeDraft: comments.hasDraft, gdtBar: Boolean(gdt?.barOpen)})) return false;
  }
  // GT1a: arming Measure, Place Pin or Annotate with a GT1 bar open cancels the bar (placing disarms). A frame kept aside
  // that goes with it says Discarded. once the tool has armed (its arming ends the current message; review2 Minor 7).
  // Card AN1 (4A, 10A): arming Measure or Place Pin leaves Annotate, strokes kept. Main.js sweep, Minor 14: both happen
  // inside the run below, after the pin draft's question, so Keep editing loses neither.
  const arming = (action === 'measure' && !measuring) || (action === 'comment' && !comments.armed);
  const endsGdt = Boolean(gdt?.barOpen || gdt?.placing) && (arming || (action === 'annotate' && !annotate?.armed));
  const endsAnnotate = Boolean(annotate?.armed) && arming;
  const ends = () => {
    const discarded = endsGdt && Boolean(gdt.state.aside);
    if (endsGdt) gdt.disarm();
    if (endsAnnotate && annotate.armed) annotate.leave(action === 'measure' ? 'measure' : 'place');
    return discarded ? () => setStatus(GDT_STATUS.cancelled) : null;
  };
  const selector = ACTION_BUTTONS[action];
  if (selector) {
    const button = document.querySelector(selector);
    // A dead button (disabled, or a pill or view pill button aria-disabled with its reason) says why and does nothing; a
    // click on a disabled button never arrives, so only keys and an aria-disabled click reach here. (A row main half
    // that is aria-disabled keeps its key, as before: the key path gives its own reason.)
    const dead = button?.disabled || (button?.getAttribute('aria-disabled') === 'true' && Boolean(button.closest('#pill, #view-pill')));
    if (dead && (source !== 'button' || !button.disabled)) {
      const shown = pressed || button;
      if (source === 'button' && shown.dataset.reason) toolRow?.showReason(shown);
      // Review m4: a dead command with no reason (TX1 gap 31: its fix is obvious) does nothing and says nothing.
      else if (deadNotice(button)) setStatus(deadNotice(button));
      return false;
    }
  }
  // attach-cad-index-after-view (design Decision 7): while a view is on screen an action that needs the index does nothing
  // and says the one reason: beside its button for a press, on the lane for a key, the phone view sheet and a host's
  // command. (The pill's actions, M, C and N, are answered by the dead-button branch above with the same sentence.)
  if (indexing !== null && Object.hasOwn(INDEXING_ACTIONS, action)) {
    const shown = pressed || (selector ? document.querySelector(selector) : null);
    if (source === 'button' && shown?.dataset.reason) toolRow?.showReason(shown);
    else setStatus(indexingWhy(INDEXING_ACTIONS[action]));
    return false;
  }
  const blocked = ACTION_BLOCKED[action]?.();
  if (blocked) { setStatus(blocked); return false; }
  const base = LAB_ACTIONS[action] || (action.startsWith('view-') ? () => orientTo(arg || action.slice(5)) : null);
  if (!base) return false;
  // Card NV2 (sweep Minor 4): every action that moves the camera ends a live navigation or touch drag first, so the two
  // never write the camera in turn (nav-pointer.js cameraActionEndsDrag: the jumps above, and the glides).
  if (cameraActionEndsDrag(action, {jumping: JUMPING_CAMERA_ACTIONS})) endLiveDrags('camera-action');
  const run = endsGdt || endsAnnotate ? endsThenRuns(ends, base) : base;
  // A key or button takes the camera back from a fly to a pin. A view glide stops when another camera move starts (a
  // second view command cancels it inside its own glide and starts from where the camera is); other actions leave it.
  comments.cancelFlight();
  if (JUMPING_CAMERA_ACTIONS.includes(action)) viewGlide?.cancel();
  // Card L24 (2.13 review note 1): a held arrow key's turns and pans move the camera by jumps: each one counts in the
  // camera-rest quiet window, as a wheel turn does.
  if (['rotate-15', 'rotate-90', 'pan'].includes(action)) lastKeyNavAt = performance.now();
  // Another panel would replace Comments with a pin draft open: ask first (F2a ruling 2B); Discard goes ahead. Card K1:
  // only arming Measure does that now; a dropdown opens beside the draft and Place Pin stays armed.
  if (PANEL_ACTIONS.includes(action) && !DROPDOWN_TOOLS.includes(action) && comments.guardPanelSwitch(() => { run(arg); scheduleHover(); })) return true;
  // V with a pin draft asks first too (F4 review answer 2); C asks inside comments.toggle().
  if (action === 'select-tool' && comments.guardDraftLoss(() => { run(arg); scheduleHover(); })) return true;
  run(arg);
  // A key can move the camera or change the tool under a resting pointer.
  scheduleHover();
  return true;
}

// ---------------------------------------------------------------------------------------------------------
// Hover: GPU id buffer, snapping and marks
// ---------------------------------------------------------------------------------------------------------

function makeProjector() {
  const THREE = window.THREE;
  const camera = viewer.camera.getCamera();
  const rect = viewer.getCanvas().getBoundingClientRect();
  const vector = new THREE.Vector3();
  const direction = camera.getWorldDirection(new THREE.Vector3());
  const origin = camera.position.clone();
  return {rect, project(point) {
    vector.set(point[0], point[1], point[2]).project(camera);
    if (!Number.isFinite(vector.x) || !Number.isFinite(vector.y) || vector.z < -1 || vector.z > 1) return null;
    return {x: (vector.x + 1) * rect.width / 2, y: (1 - vector.y) * rect.height / 2,
      depth: (point[0] - origin.x) * direction.x + (point[1] - origin.y) * direction.y + (point[2] - origin.z) * direction.z};
  }};
}

const hoverFromHit = hit => hit ? {kind: hit.entity.kind, index: hit.entity.index, point: hit.point} : null;
const idForEntity = entity => hoverIndex.byPath.get(topologyPath(entity)) ?? null;

// What a click would pick at the pointer, found through the id buffer (never the CPU raycast unless
// transparent parts must be skipped), plus the snap mark Measure shows.
// `context` and `mode` read the hover another tool and Selection Mode would show at the pointer (the right-click menu's
// items); `ignoreMenu` reads it while a menu is open.
// `query`: a read at another point (a menu, a GD&T spot) that leaves the orbit pivot's face hover alone (main.js sweep,
// Minor 9).
function computeHover({context: contextOverride = null, mode: modeOverride = null, ignoreMenu = false, query = false} = {}) {
  // Card NV1a: the hover pivot is only what this hover finds (UX5-AS1-NV1a stack-top review, Major 2); a press keeps the
  // one found before it.
  if (!pointer.buttons && !query) lastFaceHover = null;
  // While a menu is open its right-click target stays highlighted (as the native hover did before F1).
  if (contextMenu.open && !ignoreMenu) return menuTarget ? {target: menuTarget, timing: null} : null;
  if (!loaded || !viewer.ready || !pointer.inside || pointer.buttons || topologyFeedback?.hasPreview || !viewer.idPicker) return null;
  // Mid-zoom the buffer would re-render on every wheel step; wait for the wheel to go quiet.
  if (viewer.idPicker.dirty && performance.now() - lastWheelAt < WHEEL_QUIET_MS) return null;
  const started = performance.now();
  const rect = viewer.getCanvas().getBoundingClientRect();
  const cursor = {x: pointer.x - rect.left, y: pointer.y - rect.top};
  // GT1a: while GT1 places, Place Pin's targeting in Auto, whatever Selection Mode says.
  const context = contextOverride || (gdt?.placing || gdt?.anchorMove ? GDT_CONTEXT : toolContext());
  const current = modeOverride || (context.gdt ? 'auto' : currentMode(context));
  const rule = clickRule(context.tool, current, context.forced);
  const session = createIdPick(viewer, {generation: currentPayload.generation, x: cursor.x, y: cursor.y});
  // Card AS1: a finger with no tool armed reaches vertices and edges 12 px away (6 px otherwise, and in every tool).
  const radius = pickRadiusFor({tool: context.tool, pointerType: pointer.type});
  const wide = pickWindowSize(window.devicePixelRatio || 1, radius);
  const usable = hit => visibility.get(hit.entity.partId) !== false && !(preferences.displayMode === 'wireframe' && hit.entity.kind === 'face');
  let skipped = false;
  const pick = options => { const hit = session.pick(options); if (hit && !usable(hit)) skipped = true; return hit && usable(hit) ? hit : null; };
  // Card F3: with Point to point on, a Measure click picks a point (Comment's targeting), and the frame origin looks for
  // exact points on edges too (circle centres and midpoints), so its id-buffer read is not limited to vertices.
  const pointMode = measuring && measurement.pointPicks && context.tool === 'measure' && !context.forced;
  const originPoints = measuring && context.tool === 'framePick' && measurement.framePickPoints;
  const pickFilter = originPoints ? 'auto' : rule.filter;
  const onlyKind = {face: ['face'], edge: ['edge'], vertex: ['vertex']}[pickFilter] || null;
  let primary = rule.topology ? pick({topoFilter: onlyKind, windowSize: pickFilter === 'face' ? 1 : wide}) : pick({windowSize: 1});
  // A hidden part's edge and vertex pick layers stay in the id buffer; look again for a visible face beneath.
  if (!primary && skipped && (!onlyKind || pickFilter === 'face')) primary = pick({topoFilter: ['face'], windowSize: 1});
  const timing = {at: started, tool: context.tool, mode: current, rerender: session.dirtyBefore, pickMs: performance.now() - started, capMs: 0, snapMs: 0, cpuFallback: false};
  const done = target => ({target, timing: {...timing, reads: session.reads}});
  const ray = viewportRay({viewer, clientX: pointer.x, clientY: pointer.y});
  // A cap is tested even with nothing in the id buffer: through a cut the buffer sees no part (card L2's refused rim).
  if (!primary && !(section.hasCuts && ray)) return done(null);
  // GT1a: no cut hover while GT1 places (a cap is not an anchor in GT1; MX2 TODO).
  if (section.hasCuts && ray && !context.gdt) {
    const capStarted = performance.now();
    // A hit the cut has removed (the id buffer can still hold it) never hides a cap: the click path agrees (card L2).
    const tFirst = primary?.point && pointPassesCuts(primary.point, section.state) ? Math.hypot(...primary.point.map((value, index) => value - ray.origin[index])) : Infinity;
    const cap = findCapHit({ray, section: section.state, tFirst, parts: capParts()});
    timing.capMs = performance.now() - capStarted;
    // Card MX2 (14A, 3A): Measure and Place Pin pick a cap whose exact section is known, with the snaps of real geometry.
    // Anywhere else nothing is picked on a cap and the refused cap's zigzag rim shows it (card L2). While its section is
    // on its way nothing shows.
    if (cap) {
      const capState = capPicks.stateAt(cap, {...context, topology: rule.topology});
      if (capState === 'refused') return {...done(null), cap};
      const snapActive = snappingActive({enabled: snappingEnabled, altKey: altHeld});
      const kinds = context.tool === 'comment' ? commentSnapKinds(current, {snapping: snapActive})
        : measureSnapKinds(current, {pointToPoint: pointMode, snapping: snapActive});
      return done(capState === 'ready' ? capPicks.hoverTarget({cap, context, mode: current, kinds, cursor, project: makeProjector().project, snapActive, pointMode}) : null);
    }
  }
  if (!primary) return done(null);
  // The id buffer draws see-through parts as opaque. With "Pick transparent geometry" off, follow the CPU path; with
  // global see-through on, always (clicks pass through to inner parts, card F2b).
  if (seeThrough.global || (!pickTransparent() && partPickOpacity(primary.entity.partId) < 1)) {
    timing.cpuFallback = true;
    const hit = preferredCandidate(originalHits(pointer.x, pointer.y, 'auto', radius), {filter: rule.filter, topology: rule.topology, radius});
    if (!hit) return done(null);
    primary = {entity: hit.entity, point: hit.point, id: idForEntity(hit.entity)};
  }
  // Card NV1a: the face under the pointer is the orbit pivot while it stays fresh, only when the pivot's own pick filter
  // keeps it (UX5-AS1-NV1a stack-top review, Major 2: a hidden, cut-away or see-through part's point was a pivot).
  if (primary.entity.kind === 'face' && !pivotFiltered(primary) && !query) {
    lastFaceHover = {x: pointer.x, y: pointer.y, point: [...primary.point], partId: primary.entity.partId, camera: JSON.stringify(cameraSnapshot()),
      generation: currentPayload.generation, at: performance.now()};
  }
  if (!rule.topology) {
    const {componentId, partIds} = componentPartIds(primary.entity.partId);
    const ids = partIds.flatMap(partId => visibility.get(partId) === false ? [] : hoverIndex.facesByPart.get(partId) || []);
    // Card H1: a whole-part hover that snaps (Measure and Place Pin) shows the hexagon snap mark at the point under the
    // pointer. It is only drawn: the component hover and what a click commits are unchanged.
    const marks = (context.tool === 'measure' || context.tool === 'comment') && snappingActive({enabled: snappingEnabled, altKey: altHeld});
    const partMark = marks && Array.isArray(primary.point) && primary.point.every(Number.isFinite) ? [...primary.point] : null;
    return done({kind: 'component', componentId, partId: primary.entity.partId, ids, key: `component:${componentId}`, partMark});
  }
  const snapStarted = performance.now();
  const commentTool = context.tool === 'comment';
  const snapActive = snappingActive({enabled: snappingEnabled, altKey: altHeld});
  // Comment commits every snap kind (face first in Auto). Measure keeps F1's kinds, or with Point to point on takes
  // Comment's rule (card F3); the origin slot then offers exact points only.
  const wireframe = preferences.displayMode === 'wireframe';
  // GT1a: while GT1 places, its placing kinds (Auto with snapping on, narrowed by the chosen kinds only while Snap is on);
  // the narrowing below then keeps them as they are (the plain kinds are the same list).
  const kindsFor = snapping => context.gdt ? placingSnapKinds({snapOn: snapActive, chosen: snapKinds, wireframe})
    : commentTool ? commentSnapKinds(current, {snapping, wireframe})
    : originPoints ? originSnapKinds({pointToPoint: true, snapping})
      : measureSnapKinds(current, {pointToPoint: pointMode, snapping, wireframe});
  // Card UX2: the Snap menu's kinds narrow the tool and Selection Mode rule; a kind that is off falls back to the tool's
  // plain pick (its rule with snapping off), for Measure and Place Pin alike.
  const kinds = narrowSnapKinds(kindsFor(snapActive), {chosen: snapKinds, plain: kindsFor(false), active: snapActive});
  const projector = makeProjector();
  const depthTolerance = modelDiagonal * 0.01;
  const keep = cutKeep();
  const candidatesFor = hits => {
    const byPart = new Map();
    for (const hit of hits.filter(Boolean)) {
      if (!byPart.has(hit.entity.partId)) byPart.set(hit.entity.partId, []);
      byPart.get(hit.entity.partId).push(hoverFromHit(hit));
    }
    return [...byPart].flatMap(([partId, hovers]) => snapCandidates({hovers, shape: partById.get(partId)?.shape, snap: currentPayload.snapGeometry?.[partId] || null,
      cursor, project: projector.project, ray, offset: partOffset(partId), depthTolerance, keep}).map(candidate => ({...candidate, partId})));
  };
  let best = chooseSnap(candidatesFor([primary]), {kinds, radius});
  if (!best && pickFilter === 'auto' && !timing.cpuFallback) {
    // A vertex just outside 6 px can win the id-buffer window; look again for the nearest edge and the face.
    best = chooseSnap(candidatesFor([primary, pick({topoFilter: ['edge'], windowSize: wide}), pick({topoFilter: ['face'], windowSize: 1})]), {kinds, radius});
  }
  timing.snapMs = performance.now() - snapStarted;
  if (!best) return done(null);
  const snapped = current === 'edge' && best.via ? best.via : best.entity;
  const entity = {generation: currentPayload.generation, partId: best.partId, kind: snapped.kind, index: snapped.index};
  const id = idForEntity(entity);
  // Card UX2: no mark for a kind the Snap menu has off (it was picked as the plain pick).
  const showMark = context.gdt ? markShown(best.kind, snapActive ? snapKinds : undefined)
    : (context.tool === 'measure' || context.tool === 'framePick' || commentTool) && snapActive && markShown(best.kind, snapKinds);
  // The point a Point to point click (or an origin pick) sends: the snap's assembled source point (card F3).
  const pointRef = pointMode || originPoints ? pointRefFromSnap({generation: currentPayload.generation, partId: best.partId, snap: best}) : null;
  return done({kind: 'entity', entity, partId: best.partId, ids: id === null ? [] : [id], key: `entity:${topologyPath(entity)}`,
    snap: {kind: best.kind, point: best.point, sourcePoint: best.sourcePoint, entity: best.entity, via: best.via || null, distancePx: best.distancePx},
    pointRef, showMark, notice: showMark ? snapNotice(best, partComponentName(best.partId)) : ''});
}

// X, Y, Z legs (card F3): the samples of each axis order that fall on a shown part, from the GPU id buffer. A part's
// faces and edges count; a hidden part's leftover edge and vertex layers do not.
function legCoverage(samples) {
  if (!loaded || !viewer.ready || !viewer.idPicker) return null;
  const registry = viewer.idPicker.registry || viewer.nestedGroup?.registry;
  const shown = new Map();
  const covers = id => {
    if (!id) return false;
    if (!shown.has(id)) {
      const entity = parseEntityPath(registry?.get?.(id)?.path);
      shown.set(id, Boolean(entity && entity.kind !== 'vertex' && visibility.get(entity.partId) !== false));
    }
    return shown.get(id);
  };
  const read = countCoveredSamples(viewer, samples, covers);
  if (read) legReadLog.push({at: performance.now(), ...read});
  return read;
}
const legReadLog = createTimingLog(200);

// The legs choose their order again once the camera has settled (card F3): 250 ms after the last camera change with no
// drag held, or at the release of a drag that moved it.
const LEG_SETTLE_MS = 250;
let legCameraKey = '';
let legCameraMoved = false;
let legSettleTimer = 0;
function watchLegCamera() {
  const key = JSON.stringify(cameraSnapshot());
  if (key === legCameraKey) return;
  const first = !legCameraKey;
  legCameraKey = key;
  if (first) return;
  legCameraMoved = true;
  clearTimeout(legSettleTimer);
  legSettleTimer = setTimeout(legViewSettled, LEG_SETTLE_MS);
}
function legViewSettled() {
  if (!legCameraMoved || viewDrag.canvas || viewDrag.explode) return;
  legCameraMoved = false;
  // Pointer over the model: the choice never reads on its own; it becomes due and runs inside the next hover, right after
  // that hover's id-buffer read (card F3 correction review F2). No extra hover is started for it: that hover's own read
  // could wait behind a queued scene render. Off the model it reads on a timer, or waits if the buffer is stale.
  if (pointer.inside) measurement.settleLegs({inHover: true});
  else measurement.settleLegs();
}

// The refused cap under the pointer (card L2, cap-mark.js): its outline in an ink zigzag in a white halo. The outline is
// worked out once per part, plane and cut, then projected each frame while the pointer stays on the cap.
function capMarkHost() {
  if (capMarkSvg) return capMarkSvg;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'cap-refusal-mark');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('hidden', '');
  for (const role of ['halo', 'ink']) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('data-role', role);
    path.setAttribute('stroke-width', String(role === 'halo' ? CAP_ZIGZAG.halo : CAP_ZIGZAG.ink));
    svg.append(path);
  }
  stage.append(svg);
  capMarkSvg = svg;
  return svg;
}
function placeCapMark() {
  const part = capHover && loaded && viewer.ready && section?.hasCuts ? capParts().find(item => item.id === capHover.partId) : null;
  const host = capMarkHost();
  if (!part) { if (!host.hasAttribute('hidden')) host.setAttribute('hidden', ''); return; }
  const key = JSON.stringify([part.id, capHover.key, section.state, part.offset]);
  if (capOutlineCache.key !== key) capOutlineCache = {key, lines: capOutline(part, capHover.key, section.state)};
  const {project, rect} = makeProjector();
  const stageRect = stage.getBoundingClientRect();
  const dx = rect.left - stageRect.left, dy = rect.top - stageRect.top;
  const d = capOutlineCache.lines.map(line => zigzagPath(line.map(point => { const screen = project(point); return screen ? {x: screen.x + dx, y: screen.y + dy} : null; })))
    .filter(Boolean).join('');
  for (const path of host.children) if (path.getAttribute('d') !== d) path.setAttribute('d', d);
  host.toggleAttribute('hidden', !d);
}

function placeSnapMark() {
  placeVertexHoverMark();
  // A snapped entity's mark, or a whole part's hexagon (card H1).
  // Card 2.51 (call 33): no snap mark while Move anchor runs; its ghost end is the one mark at the cursor.
  const mark = gdt?.anchorMove ? null : hoverTarget?.showMark && hoverTarget.snap ? {kind: hoverTarget.snap.kind, point: hoverTarget.snap.point}
    : hoverTarget?.kind === 'component' && hoverTarget.partMark ? {kind: 'part', point: hoverTarget.partMark} : null;
  if (!mark || !viewer.ready) { snapMark.hide(); return; }
  const {project, rect} = makeProjector();
  const screen = project(mark.point);
  if (!screen) { snapMark.hide(); return; }
  const stageRect = stage.getBoundingClientRect();
  snapMark.show({kind: mark.kind, x: rect.left - stageRect.left + screen.x, y: rect.top - stageRect.top + screen.y});
}

function applyHover(target) {
  const highlight = viewer.ready ? viewer.nestedGroup?.highlight : null;
  if (highlight && !topologyFeedback?.hasPreview) {
    const ids = nativeHoverIds(target);
    const key = ids.length === 0 ? '' : ids.length === 1 ? `i${ids[0]}` : `lab:${target.key}`;
    // three-cad-viewer's own pointerleave clears the hover flags without drawing, so a hover that ended still
    // needs a repaint even when the key already reads empty.
    const hadHover = nativeHoverIds(hoverTarget).length > 0;
    if (highlight.hoverKey !== key || (hadHover && !ids.length)) {
      if (ids.length <= 1 || typeof highlight._applyHover !== 'function') highlight.setHover(ids[0] ?? null);
      else highlight._applyHover(key, ids);
      viewer.update(true, false);
    }
  }
  hoverTarget = target;
  syncHighlightLook();
  selection.setHover(target ? {kind: target.kind, entity: target.entity || null, componentId: target.componentId || null, snap: target.snap?.kind || null} : null);
  placeSnapMark();
  measureCursor?.sync();
  // Card PN1: while Place Pin is armed the ghost pin follows the snap mark.
  comments.setGhost(target);
  // Card 2.51: Move anchor's ghost end follows the hover (the overlay reads it through its ghost()).
  if (loaded && gdt?.anchorMove) annotationOverlay?.render();
  placeCapMark();
  // The snap name is the tool line's second part (card B1): no longer borrowing the whole line.
  syncNotice();
}

function runHover() {
  // speed-up-cad-viewer-frames (design Decision 5): a live camera drag with nothing hovered has nothing to clear (the
  // clear below re-ran the highlight look on every frame of it).
  if (hoverIdleDuringDrag({dragging: Boolean(navDrag?.moved || touchDrag), hovered: hoverTarget !== null || capHover !== null,
    previewing: Boolean(treePreview)})) return;
  // Card U3: an Orbit or Pan hold shows no hover on the model; the parts tree's row preview still works (review F3).
  // L2's refused-cap outline goes too (review M3).
  // Card AN1: no hover marks while Annotate is armed (the pick toast is a pick step; a session owns the left button).
  if (annotate?.gatesPicks && !treePreview) { capHover = null; applyHover(null); return; }
  if (navHeld() && !treePreview) { capHover = null; applyHover(null); return; }
  const started = performance.now();
  // A tree row under the pointer previews its part (card U2); the pointer is off the model then, so nothing else shows.
  const result = treePreview && !contextMenu.open ? {target: treePreview, timing: null} : computeHover();
  // The hover has read (and, after a view change, re-rendered) the id buffer: a legs order choice that waited for a
  // fresh buffer, or a camera-settled choice that is due, runs now, before applyHover can queue a scene render the
  // readback would wait for (card F3 corrections). Only after a hover that really read the buffer (not the menu's
  // held target); an error in the choice never skips updating the hover target. The choice never renders the buffer.
  let legChoiceMs = 0;
  if (result?.timing?.reads && viewer.idPicker && !viewer.idPicker.dirty) {
    const choiceStarted = performance.now();
    try { measurement.idBufferFresh({now: true}); } catch (error) { console.warn('X, Y, Z legs order choice failed.', error); }
    legChoiceMs = performance.now() - choiceStarted;
  }
  capHover = result?.cap ? {partId: result.cap.partId, key: result.cap.key} : null;
  applyHover(result?.target || null);
  // The hover's own cost excludes the legs choice (logged with the legs).
  if (result?.timing) hoverTimings.push({...result.timing, target: result.target?.snap?.kind || result.target?.kind || null, totalMs: performance.now() - started - legChoiceMs, legChoiceMs});
}

// The tree's hover preview (card U2, 1H-a "Hover previews on the model"): the part's shown faces, drawn by the same hover
// outline a component hover on the model draws. Null when the pointer leaves the rows or the row's part is hidden.
function previewFromTree(componentId) {
  const node = componentId ? assembly.byId.get(componentId) : null;
  const partIds = (node?.partIds || []).filter(partId => visibility.get(partId) !== false);
  treePreview = loaded && partIds.length ? {kind: 'component', componentId, partId: partIds[0], partIds,
    ids: partIds.flatMap(partId => hoverIndex.facesByPart.get(partId) || []), key: `tree:${componentId}`} : null;
  scheduleHover();
}

// The tree's row menu (3J-c): the row is selected first, as the canvas draws it, then the menu opens beside the row, right
// of the tree and never over it. Its items act on that row's component, through the model menu's own actions.
function showTreeMenu(componentId, {row, tree, focusTarget}) {
  const node = assembly.byId.get(componentId);
  if (!node || !loaded) return;
  const components = selection.resting.components;
  if (components.length !== 1 || components[0] !== componentId) selectComponent(componentId);
  const state = rowVisibility(node.partIds, visibility);
  const name = focusTarget?.querySelector?.(':scope > .x-tree-row .x-tree-label')?.title || componentName(componentId);
  const partIds = node.partIds;
  // Card UX4 (17A): the row's opacity group acts on its parts, an assembly row's every part.
  const built = treeMenuItems({name, state, isolated: Boolean(isolateSnapshot), percents: partIds.map(partPercent)});
  // Card AS1 item 8: no Isolate in a one-part file.
  const items = onePart && !isolateSnapshot ? withoutIsolate(built) : built;
  const hiddenPartIds = partIds.filter(id => visibility.get(id) === false);
  const actions = items.map(action => ({...action, partIds, hiddenPartIds, hits: [], faceRef: null, clientX: tree.right, clientY: row.top, focusTarget,
    ...(isOpacityRow(action) ? {read: () => opacityViewFor(partIds)} : {})}));
  menuTarget = null;
  applyHover(null);
  showMenu(actions, {x: tree.right, y: row.top, focusTarget});
  const host = document.querySelector('#selection-context-menu');
  const place = treeMenuPlacement({row, tree, menu: {width: host.offsetWidth, height: host.offsetHeight}, viewport: {width: innerWidth, height: innerHeight}});
  host.style.left = `${place.x}px`;
  host.style.top = `${place.y}px`;
  host.dataset.place = `tree-${place.side}`;
}

function scheduleHover() {
  if (!hoverFrame) hoverFrame = requestAnimationFrame(() => { hoverFrame = 0; runHover(); });
}

function clearHover() {
  if (hoverFrame) { cancelAnimationFrame(hoverFrame); hoverFrame = 0; }
  hoverTarget = null;
  treePreview = null;
  capHover = null;
  placeCapMark();
  selection.setHover(null);
  snapMark.hide();
  syncNotice();
  syncHighlightLook();
}

function setAltHeld(value) {
  if (altHeld === Boolean(value)) return;
  altHeld = Boolean(value);
  scheduleHover();
}

// ---------------------------------------------------------------------------------------------------------
// Escape
// ---------------------------------------------------------------------------------------------------------

function escapeState(event) {
  const rangeTransaction = Boolean(event.target?.matches?.('input[type="range"]') && inspection.inTransaction);
  return {
    // The pin compose box gives Escape to its draft (F2a ruling 1A); other text fields keep their own.
    // An input method's own Escape (composing) never reaches the draft.
    // GT1a: a GT1 bar's fields give Escape to the bar (its Cancel), through the bars' data-escape-cancels-draft marker.
    'text-entry': escapeFocusKindFor(event.target, {draftOpen: comments.hasDraft, annotationEditOpen: Boolean(gdt?.editOpen), composing: event.isComposing || event.keyCode === 229}) === 'text-entry',
    // A slider counts as a gesture only while its transaction changed something; a pin head or measure tag drag is one.
    // Card AN1: a stroke or erase drag in progress.
    gesture: section.dragging || comments.dragging || measurement.dragging || (rangeTransaction && inspection.dirty) || Boolean(annotate?.stroking)
      // GT1a: a box or anchor handle drag.
      || Boolean(annotationOverlay?.dragging)
      // Card NV2 (main.js sweep Minor 3): an orbit, pan or zoom drag that moved, or a touch drag. NV2 review Minor 4: or a
      // held orbit press whose dot shows (mouse, pen, trackpad or a finger).
      || escapeNav(navGestureState()).takes,
    // An open row dropdown or More closes on this rung too (card U1).
    // A fanned pin bubble closes here too (card PN2).
    // Card 2.47: the delete question (Escape is its Cancel).
    menu: contextMenu.open || shortcuts.isOpen || comments.confirmOpen || Boolean(toolRow?.menuOpen) || Boolean(toolRow?.pillModesOpen) || Boolean(annotate?.menuOpen) || Boolean(gdt?.menuOpen) || confirmBox.open || comments.fanOpen || Boolean(placePinMenu?.open),
    // Card AN1: a session (a selected stroke clears first; then the session ends, strokes kept, back to the pick toast),
    // then Annotate armed (disarm).
    'annotate-session': Boolean(annotate?.sessionOpen),
    'annotate-tool': Boolean(annotate?.armed),
    // GT1a: a GT1 bar open (as Cancel), then GT1 placing (disarm).
    'annotation-edit': Boolean(gdt?.editOpen),
    'annotation-place': Boolean(gdt?.placing || gdt?.anchorMove), // Card 2.51: Move anchor too (Escape keeps the old anchor)
    // An armed pick: Section's face pick (from the open dropdown or the pinned card, card U1 correction F1), Measure's
    // slots and total mode.
    'pending-pick': selection.sectionPickArmed || (measuring && measurement.hasPendingPick),
    // A spot move in progress (Move spot) shares the pin-draft rung (card F2b change 7).
    // Card UX5 (coordinator ruling): a draft kept on the rail is off screen, so Escape leaves it (draftRungLive).
    'pin-draft': draftRungLive({draft: comments.hasDraft, moving: comments.moving, open: sideCard.state.open}),
    // Card 2.61 (R4 6A, B9-14): a Total mode draws no A and B (MX3a review m6), so a pair kept under it is no rung: the
    // Escape after the total's clear leaves Measure.
    measurement: measurement.hasContent && !measurement.aggregatePickKind,
    // The selection includes an opened pin.
    // GT1a: a lit or selected GD&T item clears here too.
    selection: hasRestingSelection(selection.resting) || Boolean(selection.openPinId) || Boolean(gdt?.hasLit),
    // The last rung (card B1, "One step per press"): Measure armed, or Comment armed with no draft and no spot move.
    tool: measuring || (comments.armed && !comments.hasDraft && !comments.moving),
  };
}

// Card 2.8e (L9 continued, PK12 A, R3-10A): with the host's discard question, Escape on an open GD&T bar asks the host
// ('gdt': "Discard this change?"); Discard closes the bar as Cancel does, Continue keeps it. One question at a time; a
// host that throws, or an answer after dispose, keeps the bar. The lab page closes the bar at once, as before.
let gdtAsking = false;
function askGdtDiscard() {
  if (gdtAsking) return;
  gdtAsking = true;
  lifecycle.guard(Promise.resolve().then(() => services.host.askDiscard('gdt')))
    .catch(error => { (globalThis.reportError || console.error)(error); return false; })
    .then(discard => { gdtAsking = false; if (discard && gdt?.barOpen) gdt.escapeEdit(); });
}

function runEscape(rung) {
  // Card NV2 (sweep Minor 3): Escape during a navigation drag ends the drag where the camera is (a view move is not in
  // Undo) and stops; the pointer does nothing more until it is released.
  // NV2 review Minor 4: a held orbit press ends too, and its release is no click.
  if (rung === 'gesture' && escapeNav(navGestureState()).takes) { endLiveDrags('escape'); pointerStart = null; return; }
  if (rung === 'gesture' && annotate?.stroking) {
    // A stroke in progress goes; an erase drag ends keeping what is gone (6B).
    annotate.cancelGesture({keep: false});
    return;
  }
  if (rung === 'annotate-session') { annotate.escapeSession(); return; }
  if (rung === 'annotate-tool') { annotate.escapeTool(); return; }
  // GT1a: a box or handle drag goes back and records nothing; a bar closes as Cancel; placing disarms.
  if (rung === 'gesture' && annotationOverlay?.dragging) { annotationOverlay.cancelDrag(); setStatus('Drag cancelled.'); return; }
  // Card 01a (KYU-275, 1A): leaving an edit that changed nothing asks nothing (every callout type); a new draft still asks.
  if (rung === 'annotation-edit' && !gdt.leaveAsks) { gdt.escapeEdit(); return; }
  if (rung === 'annotation-edit' && services.options.ownDiscardQuestion === false) { askGdtDiscard(); return; } // Card 2.8e: the host asks first
  if (rung === 'annotation-edit') { gdt.escapeEdit(); return; }
  if (rung === 'annotation-place') { gdt.escapePlace(); return; }
  if (rung === 'selection' && gdt?.hasLit && !hasRestingSelection(selection.resting) && !selection.openPinId) { gdt.clearLit(); return; }
  if (rung === 'gesture') {
    // A head or tag drag goes back to where it started.
    if (comments.dragging || measurement.dragging) { comments.cancelDrag(); measurement.cancelDrag(); setStatus('Drag cancelled.'); return; }
    if (section.dragging) section.handleEscape();
    else if (inspection.cancel()) restoreInspection(inspection.value);
    setStatus('Change cancelled.');
  } else if (rung === 'menu') {
    // Card 2.47: the delete question answers Cancel.
    if (confirmBox.open) confirmBox.cancel();
    // The discard question answers Keep editing.
    else if (comments.confirmOpen) comments.keepEditing();
    else if (shortcuts.isOpen) shortcuts.escape();
    // Select Other's submenu closes first (card U5), then the open surface on the close layer (card K1: the menu or
    // the dropdown, through the same close as an outside click, with focus back to its opener). A fanned pin bubble is
    // one of those surfaces (card PN2).
    else if (contextMenu.submenuOpen) contextMenu.closeSubmenu({focus: true});
    else if (!dismiss.escape()) toolRow?.escape();
  }
  else if (rung === 'pending-pick') {
    if (selection.sectionPickArmed) selection.disarmSectionPick();
    else measurement.handleEscape();
    syncInspectionUi();
    setStatus('Pick cancelled.');
  } else if (rung === 'pin-draft' && services.options.ownDiscardQuestion === false) comments.escapeDraft(); // Card L9: the host asks first
  else if (rung === 'pin-draft') {
    if (comments.hasDraft) { comments.removeDraft(); setStatus('Pin draft removed.'); }
    else comments.cancelMove();
  }
  // Card MX1 (7A): History keeps the cleared result's record, as Measure off does.
  else if (rung === 'measurement') {
    // A full History cannot keep it: the notice says so with the clear (MX1 review 2).
    const saved = measurement.recordUnkept({quiet: true});
    measurement.clear(); syncInspectionUi();
    // MX3b review m4: the History full refusal is yellow here too, as from Measure's own paths.
    setStatus(saved?.ok === false ? `Measurement cleared. ${saved.reason}` : 'Measurement cleared.', saved?.ok === false ? {kind: 'warning'} : undefined);
  }
  else if (rung === 'selection') {
    const onlyPin = !hasRestingSelection(selection.resting);
    clearViewportSelection();
    setStatus(onlyPin ? 'Pin closed.' : 'Selection cleared.');
  } else if (rung === 'tool') {
    // Turns the armed tool off exactly as its own button does, back to resting Select: Measure disarms (kept tags stay;
    // its settings dropdown, if open, was closed on the menu rung first); Comment disarms and its list stays open.
    if (measuring) { runLabAction('measure', {source: 'escape'}); setStatus('Measure off.'); }
    else runLabAction('comment', {source: 'escape'});
  }
}

// ---------------------------------------------------------------------------------------------------------
// Pointer and keyboard
// ---------------------------------------------------------------------------------------------------------

// The tool and Selection Mode a hover was computed for; a click commits the press hover only under the same ones.
const toolKey = (context = toolContext()) => `${context.tool}|${currentMode(context)}|${context.forced || ''}|${measurement.pointPicks ? 'points' : 'entities'}`;

// What a hover depends on besides the camera and the tool: the model, what is shown, exploded, cut and see-through,
// the display, snapping (the toggle and Alt) and the Undo position. A change between press and release (Tab hiding the
// part while the button is held, say) sends the click back to the CPU hit path.
function sceneKey() {
  return JSON.stringify([currentPayload?.generation || null, [...visibility.values()].map(Number).join(''), effects.explodeAmount,
    section?.hasCuts ? section.state : null, [...opacityByPart], preferences.displayMode, preferences.transparentPicking, seeThrough.key,
    snappingActive({enabled: snappingEnabled, altKey: altHeld}), inspection.undoCount, inspection.redoCount]);
}

// The same key at press and at release: camera, tool and scene as they are now.
const clickKey = (context = toolContext()) => ({camera: JSON.stringify(cameraSnapshot()), tool: toolKey(context), scene: sceneKey()});

// The hover at the press point, computed there and then (F2a correction 11): exactly what the click will commit when
// the pointer stays within the click threshold. Null when no hover can be read (a menu, a preview, a zoom in progress),
// so the CPU hit path decides; a null target means the hover showed nothing under the press.
function hoverAtPress(event) {
  Object.assign(pointer, {inside: true, x: event.clientX, y: event.clientY});
  const buttons = pointer.buttons;
  pointer.buttons = 0;
  let result = null;
  try { result = computeHover(); } finally { pointer.buttons = buttons; }
  return result ? {target: result.target, x: event.clientX, y: event.clientY, ...clickKey()} : null;
}

// A hover target as a click hit: the entity it showed, at its snapped point; a component hover as the part's own
// front hit (for the click point select first records).
function hitFromHover(target, hits) {
  if (target.kind === 'component') {
    return hits.find(hit => hit.entity.partId === target.partId && hit.entity.kind === 'face') || hits.find(hit => hit.entity.partId === target.partId)
      || {entity: {generation: currentPayload.generation, partId: target.partId, kind: 'face', index: -1}, point: null};
  }
  return {entity: {...target.entity}, point: target.snap?.point || null, pointRef: target.pointRef || null};
}

// A genuine blank click: cancels a Section face pick, else clears the selection and the measurement.
function blankClick() {
  if (selection.sectionPickArmed) { selection.disarmSectionPick(); syncInspectionUi(); setStatus('Face pick cancelled on empty space.'); return; }
  if (!blankClickClearsSelection(measurement)) return;
  // Card MX1 review 3 (coordinator ruling, one rule for every clear): an empty click in Measure keeps the unkept result
  // in History before it clears, as Measure off and Escape do.
  if (measuring) measurement.recordUnkept();
  clearViewportSelection();
}

// Wherever a press ends, the view drag it started ends with it.
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, event => {
  endViewDrag('explode');
  if (liftCanvasPointer(canvasPointers, event.pointerId)) endViewDrag('canvas');
}, true);
// Card K1: the secondary press's release opens the menu for where it was pressed, only on a still release (within
// CLICK_MOVE_PX, no time limit); after a drag (an orbit, or a Ctrl pan) nothing opens. Every menu: the pin menu, the
// geometry and ground menus, and a tree row menu that waited (macOS). The browser's contextmenu event only has its
// default prevented; it never times a menu.
// Order (card NV2, sweep Minor 7): this window capture listener is registered before the navigation's pointerup (further
// down), so the menu opens before the drag ends; pinned in tests/nv2.test.js.
addEventListener('pointerup', event => {
  // Review W15 Minor 2 (card NV2): only the secondary press's own button releases it (a left release after a chord never opens a menu).
  if (!rightPress?.down || event.pointerId !== rightPress.pointerId || event.button !== secondaryReleaseButton(rightPress)) return;
  rightPress.down = false;
  rightPress.upAt = performance.now();
  rightPress.still = secondaryRelease(rightPress, {x: event.clientX, y: event.clientY}) === 'menu';
  const tree = pendingTreeMenu;
  pendingTreeMenu = null;
  if (!rightPress.still) return;
  if (tree) { showTreeMenu(tree.id, tree.place); return; }
  if (rightPress.onModel) openStageMenu(rightPress);
}, true);
addEventListener('pointercancel', () => { pendingTreeMenu = null; if (rightPress) rightPress.down = false; }, true);
addEventListener('blur', () => { endViewDrag('explode'); canvasPointers.clear(); endViewDrag('canvas'); });
stage.addEventListener('pointerdown', event => {
  if (viewer.ready && viewer.getCanvas().contains(event.target)) {
    // A primary press starts a new gesture: a pointer whose lift was never seen is dropped.
    pressCanvasPointer(canvasPointers, {id: event.pointerId, type: event.pointerType || 'mouse', primary: event.isPrimary !== false});
    viewDrag.canvas = true;
  }
  // Card MX1: a touch shows no Measure cursor.
  pointer.type = event.pointerType || 'mouse';
  lastPress = {x: event.clientX, y: event.clientY};
  if (viewer.ready && viewer.getCanvas().contains(event.target)) { comments.cancelFlight(); viewGlide?.cancel(); }
  pressHover = null;
  // view-cube-axes G4: a press in the cube's box is the cube's (view-cube.js): it never picks, and a right or Mac Ctrl press
  // there is never the stage's secondary press (the cube's own menu, G5).
  if (event.target?.closest?.('#cube-slot')) { pointerStart = null; return; }
  // Card K1: the secondary press (the right button, or Ctrl+left on a Mac) is a menu press: it never picks; a drag from
  // it orbits (Ctrl: pans); a still release opens the menu. A Mac Ctrl+left press is the lab's own drag's, as a right press.
  // A pin head passes its right press on to the canvas (marks.js): that forwarded press belongs to the one before it.
  if (event.isTrusted === false && rightPress?.down && event.pointerId === rightPress.pointerId) { pointerStart = null; return; }
  if (secondaryPress(event, isMac)) {
    const onCanvas = viewer.ready && viewer.getCanvas().contains(event.target);
    const head = event.target?.closest?.('.pin-marker') || null;
    // GT1a: a secondary press on a GD&T box opens its item menu on the still release.
    const box = event.target?.closest?.('.annotation-box:not(.is-draft)') || null;
    rightPress = {x: event.clientX, y: event.clientY, pointerId: event.pointerId, down: true, onModel: onCanvas || Boolean(head) || Boolean(box),
      head: head?.dataset?.pinId || null, annotation: box?.dataset?.annotationId || null, macCtrl: event.button === 0, upAt: null, still: false};
    pendingTreeMenu = null;
    // Card NV1a: its drag (orbit, a Ctrl pan, or nothing, per the Mouse preset) is the navigation handler's (below).
    pointerStart = null;
    return;
  }
  // Card K1 (gap 28): a press that closed a menu, dropdown or sheet over the model picks, clears and selects nothing;
  // the close layer closed it on this press already. A drag from it still orbits or pans.
  if (dismiss.consumed(event)) { pointerStart = null; return; }
  // Card AN1: while Annotate is armed AS1's click path never sees a left press (the pick toast selects nothing; a session
  // draws, or past 60 degrees orbits).
  if (annotate?.gatesPicks) { pointerStart = null; return; }
  if (event.button !== 0 || !viewer.ready || !viewer.getCanvas().contains(event.target)) { pointerStart = null; return; }
  pointerStart = {id: event.pointerId, x: event.clientX, y: event.clientY, camera: JSON.stringify(cameraSnapshot())};
  // Card U3: an Orbit or Pan hold picks nothing.
  pressHover = loaded && !navHeld() ? hoverAtPress(event) : null;
}, true);
stage.addEventListener('pointerup', event => {
  const started = pointerStart;
  const press = pressHover;
  pointerStart = null;
  pressHover = null;
  pointer.buttons = event.buttons;
  scheduleHover();
  if (!viewer.ready || !viewer.getCanvas().contains(event.target)) return;
  // Card NV1b: a finger's tap has its own tolerance (TOUCH_TAP_PX, larger than the mouse's 4 px); a finger of a
  // two-finger tap, or one that dragged, never picks. The order is load-bearing (card NV2, main.js sweep Minor 7): the
  // touch tracker records this lift in its own pointerup listener further down, a window capture listener, and window
  // capture runs before this stage capture listener for the same event, so tapAllowed reads this lift, not the one
  // before. tests/nv2.test.js pins it; a port that puts both on one element must call the tracker first.
  const touch = event.pointerType === 'touch';
  if (touch && !touches.tapAllowed(event.pointerId)) return;
  const tolerance = touch ? TOUCH_TAP_PX : 4;
  const still = Boolean(started) && started.id === event.pointerId && Math.hypot(event.clientX - started.x, event.clientY - started.y) <= tolerance
    && started.camera === JSON.stringify(cameraSnapshot());
  // GT1a: the next click on the model clears the item the list lit. Card NV2 (main.js sweep Minor 5): on the click (a still
  // release), not the press, so an orbit or pan started from the model keeps the item lit.
  if (still && gdt?.litId) gdt.clearLit();
  if (navHeld()) return;
  if (!still) return;
  const context = toolContext();
  const rule = clickRule(context.tool, currentMode(context), context.forced);
  const radius = pickRadiusFor({tool: context.tool, pointerType: event.pointerType || pointer.type});
  const hits = originalHits(event.clientX, event.clientY, 'auto', radius);
  const previewState = selection.state;
  const outcome = resolveViewportClick({start: started, end: {id:event.pointerId,x:event.clientX,y:event.clientY},
    camera: JSON.stringify(cameraSnapshot()), previewed: Boolean(previewState.historyPreview || previewState.candidatePreview),
    hits, filter: rule.filter, topology: rule.topology, radius, tolerance});
  if (outcome.kind === 'ignore') return;
  // A click on a cap never picks what is behind it. Card MX2 (reverses BEHAVIOUR 1.3 for these two tools, 14A and 3A):
  // Measure and Place Pin pick the cap itself, as the hover showed it; while its section is on its way the click waits.
  // Selection with no tool, a frame or total pick, exploded, wireframe or a service without section profiles: refused as
  // before (CAP_NOTICE, card L2).
  // GT1a: while GT1 places, a click sets the anchor from what the hover showed, or leaves the toast and selects nothing.
  if (gdt?.placing) {
    const shownGdt = pressHoverForClick(press, {x: event.clientX, y: event.clientY, ...clickKey(context), tolerance});
    if (shownGdt?.target) gdt.placeFromHover(shownGdt.target);
    return;
  }
  // Card 2.51: while Move anchor runs, the click's spot is its new anchor (a touch tap too, with no hover before it): what
  // the press showed, else the GT1 spot under the point (gdtSpotAt, the handle's rule). A whole part or nothing is refused
  // and the move stays.
  if (gdt?.anchorMove) {
    const shownGdt = pressHoverForClick(press, {x: event.clientX, y: event.clientY, ...clickKey(context), tolerance});
    if (!(shownGdt?.target && gdt.anchorFromHover(shownGdt.target))) gdt.anchorAt(gdtSpotAt(event.clientX, event.clientY));
    return;
  }
  const cap = capAt(event.clientX, event.clientY, outcome.kind === 'pick' ? outcome.hit.depth : Infinity);
  const capState = cap ? capPicks.stateAt(cap, {...context, topology: rule.topology}) : null;
  const at = {clientX: event.clientX, clientY: event.clientY, hits};
  // The click commits exactly what the hover showed at the press (F2a correction 11); nothing shown is a blank click.
  const shown = pressHoverForClick(press, {x: event.clientX, y: event.clientY, ...clickKey(context), tolerance});
  // On a cap only the hover can say what is picked: the CPU hits see the geometry behind it. A cap the press showed
  // nothing on is no blank click: Measure keeps its picks (NV1b-MX2 stack-top review, Major 3).
  const capAction = capClickAction({cap, state: capState, shownTarget: shown?.target || null});
  // MX3b: while Measure is the tool these are Measure's messages, yellow (the loading notice, the refusal) or red (the
  // cap's profile failed); from Select or Place Pin they stay the white message.
  const capKind = kind => (measuring ? {kind} : undefined);
  if (capAction === 'loading') { setStatus(CAP_LOADING_NOTICE, capKind('warning')); emit('cappending', {partId: cap.partId, plane: cap.key}); return; }
  if (capAction === 'failed') { setStatus(CAP_FAILED_NOTICE, capKind('error')); void capPicks.retry(); emit('capfailed', {partId: cap.partId, plane: cap.key}); return; }
  if (capAction === 'refused') { setStatus(CAP_NOTICE, capKind('warning')); emit('caprejected', {partId: cap.partId, plane: cap.key}); return; }
  if (capAction === 'nothing') { emit('capnothing', {partId: cap.partId, plane: cap.key}); return; }
  if (shown) {
    if (context.tool === 'comment') { comments.placeFromClick({hits, clientX: event.clientX, clientY: event.clientY, hover: shown.target}); return; }
    if (shown.target) applyCandidate(hitFromHover(shown.target, hits), event.shiftKey, at);
    else if (originPointsArmed() && hits.length) setStatus(ORIGIN_NOTICE, {kind: 'warning'}); // MX3b: a Measure refusal
    else blankClick();
    return;
  }
  // Comment places the draft under every Selection Mode, Component included (the whole part at the clicked spot).
  if (context.tool === 'comment') { comments.placeFromClick({outcome, hits, clientX: event.clientX, clientY: event.clientY}); return; }
  if (outcome.kind === 'pick') applyCandidate(outcome.hit, event.shiftKey, at);
  else if (outcome.kind === 'clear') {
    if (originPointsArmed() && hits.length) setStatus(ORIGIN_NOTICE, {kind: 'warning'}); // MX3b: a Measure refusal
    else blankClick();
  }
}, true);
stage.addEventListener('pointermove', event => {
  pointer.inside = Boolean(viewer.ready && viewer.getCanvas().contains(event.target));
  pointer.x = event.clientX;
  pointer.y = event.clientY;
  pointer.buttons = event.buttons;
  pointer.type = event.pointerType || 'mouse';
  measureCursor.sync();
  setAltHeld(event.altKey);
  scheduleHover();
}, true);
stage.addEventListener('pointerleave', () => { pointer.inside = false; measureCursor.sync(); scheduleHover(); });
// Zooming re-renders the id buffer on every step. Pause hover until the wheel has been quiet for 120 ms.
// Card NV1a (7, 9): the lab's wheel, a capture listener that is not passive, so it can keep the page from scrolling or
// zooming. It zooms only for a wheel on the canvas: a pin head or a tag forwards its own wheel to the canvas (marks.js),
// so the head's event itself never zooms twice.
stage.addEventListener('wheel', event => {
  // Card NV2 (main.js sweep Minor 11): a wheel over the chrome inside the stage (the tree, a dropdown, a list, the view
  // pill) scrolls that chrome and leaves flights, glides, strokes and hover alone. Ctrl + wheel still never zooms the
  // page there (the document guard below).
  if (!viewer.ready || !viewer.getCanvas().contains(event.target)) return;
  // Card AN1 (R3-5B): a wheel mid-stroke finishes the stroke.
  annotate?.cancelGesture({keep: true});
  comments.cancelFlight();
  viewGlide?.cancel();
  lastWheelAt = performance.now();
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(scheduleHover, WHEEL_QUIET_MS);
  event.preventDefault();
  wheelZoom(event);
}, {passive: false, capture: true});
// Card K1: the browser's menu event never opens or times a menu (on macOS it fires on the press); the menu opens from the
// secondary press's still release (above). Card NV1a (9): on the stage it is always cancelled (a right drag over the
// chrome never shows the browser's menu), except in a text field, which keeps its own (paste).
stage.addEventListener('contextmenu', event => {
  if (textEntryTarget(event.target)) return;
  event.preventDefault();
}, true);

// The menu for where a secondary press was made, at its press point: a pin's menu (its head, the head drawn at the point,
// or its foot within PIN_ANCHOR_HIT_PX; a draft head has none), else the geometry or ground menu with the hover there.
function openStageMenu(press) {
  if (!viewer.ready) return;
  const at = {x: press.x, y: press.y};
  // GT1a: the item menu for a GD&T box. Main.js sweep, Minor 10: a two-finger tap carries no box, so the point is looked up.
  const annotation = press.annotation || annotationBoxAt(document.elementFromPoint(at.x, at.y));
  if (annotation) { showAnnotationMenu(annotation, at); return; }
  const drawn = press.head ? null : document.elementFromPoint(at.x, at.y)?.closest?.('.pin-marker');
  const head = press.head || drawn?.dataset?.pinId || null;
  const pinId = !loaded ? null : head || (drawn ? null : pinAtPoint(comments.overlayState.markers, at));
  if (drawn && !pinId) return;
  if (pinId) { comments.openPinMenu(pinId, at); return; }
  // Main.js sweep, Minor 9: the hover at the press point, with the shared pointer put back afterwards.
  let target = readAtPoint(pointer, at, () => computeHover({query: true}))?.target || null;
  menuDrawnPart = null;
  openContextMenu(at.x, at.y, stage);
  // Card UX4: a translucent part the pick rule passes through is the menu's part: it is the one lit.
  if (menuDrawnPart) {
    const componentId = assembly.partToComponent.get(menuDrawnPart);
    const partIds = (assembly.byId.get(componentId)?.partIds || [menuDrawnPart]).filter(id => visibility.get(id) !== false);
    target = {kind: 'component', componentId, partId: menuDrawnPart, partIds, ids: partIds.flatMap(id => hoverIndex.facesByPart.get(id) || []), key: `menu:${componentId}`};
  }
  menuTarget = contextMenu.open && target ? {...target, showMark: false, notice: ''} : null;
  applyHover(menuTarget);
}
// Card 2.48 (batch-1 F7, R1 9B, R1 10A, R1 11A, R3 4A, R4 4A, R4 5A, R4 6A): Enter finishes the tool (enter-key.js), each
// step through the tool's own path: the GD&T bar's Done, the end of GD&T placing (as Escape's place rung), the drawing bar's
// Done, the pin draft's save (the lab's form or host.submitDraft), "Stop placing", and Measure off, quietly. A drag in progress
// is escapeState's gesture rung; a menu is its menu rung or any shown menu the arrows' guard counts (anyMenuOpen: the choice
// menus that close themselves, a menu inside a pinned card; 2.48 review fix 1); a draft kept on the rail is left, as Escape
// leaves it (draftRungLive).
const enterKey = createEnterKey({doc: document, stage, container: host, canvas: () => (viewer.ready ? viewer.getCanvas() : null), rungs: event => escapeState(event), comments,
  menuOpen: () => anyMenuOpen(document, {surfaces: () => surfaceOpen(document)}), gdt: () => gdt, annotate: () => annotate,
  sideCardOpen: () => sideCard.state.open, measuring: () => measuring, stopPlacing: () => stopPlacing(), leaveMeasure: () => leaveMeasureByEnter()});
// Card 2.48 (R1 9B, R4 4A): Enter leaves Measure as its button does, quietly: the unkept result goes (History keeps its
// record, MX1 7A) with no line, not even History's full-list one; kept results stay.
function leaveMeasureByEnter() {
  measurement.finish({quiet: true});
  runLabAction('measure', {source: 'enter'});
}
addEventListener('keydown', event => {
  // Card 2.23 (L44, 19.1B, R2-3A): the host says first whose key this is. 'none' (typing in its field, its dialog open, its
  // 2D stage showing): the viewer does nothing with it, Escape and Alt included. 'panel' (focus in its panel) and 'viewer'
  // run the lab's keys; in the panel its radio groups keep their arrows (lab-keymap.js focusKeepsKey). The lab page's host
  // answers 'viewer' (lab-services.js), so the lab runs as it did.
  // A host whose keyScope throws is reported and the key reads as 'viewer', so the lab's keys never go dead (2.23 review).
  let keyScope = 'viewer';
  try { keyScope = services.host.keyScope(event); } catch (error) { (globalThis.reportError || console.error)(error); }
  if (keyScope === 'none') return;
  if (event.key === 'Alt') { setAltHeld(true); if (pointer.inside) event.preventDefault(); }
  // view-cube-axes G5b (design.md 3): the menu key opens Cube Settings at the pointer while it rests over the cube's box,
  // wherever focus is (a text field and a control that took the key for its own menu keep it); else the stage's menu as before.
  if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && !event.defaultPrevented && !textEntryTarget(event.target)) {
    const at = viewCube?.menuKeyPoint();
    if (at) { event.preventDefault(); openCubeMenu({...at, focus: document.activeElement}); return; }
  }
  // Card 2.65: the viewer's container (#viewer, focused by a click on the model) counts as the stage, as for Enter.
  if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && (event.target === stage || event.target === host || event.target === viewer.getCanvas())) {
    event.preventDefault();
    const rect = viewer.getCanvas().getBoundingClientRect();
    openContextMenu(rect.left + rect.width / 2, rect.top + rect.height / 2, stage, 'keyboard');
    return;
  }
  if (event.key === 'Escape') {
    // A held Escape does not run the whole ladder.
    if (event.repeat) return;
    const state = escapeState(event);
    // An unmoved slider click leaves a clean transaction: close it quietly and continue down the order.
    if (!state.gesture && !state['text-entry'] && event.target?.matches?.('input[type="range"]') && inspection.inTransaction) inspection.cancel();
    const rung = resolveEscape(state);
    if (!rung || rung === 'text-entry') return;
    event.preventDefault();
    runEscape(rung);
    return;
  }
  // Card UX3 (6C): Space does nothing over the model or with the stage focused (no scroll, nothing pressed); a focused
  // button still presses (focusKeepsKey) unless the pointer is on the model itself (a press left on the model), and a text
  // field keeps it. The pointer over the stage's chrome (the view pill, the pill) is not over the model.
  const spaceOverModel = pointer.inside && onModel(document.elementFromPoint(pointer.x, pointer.y));
  if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && !focusKeepsKey(event.target, ' ', {pointerOverModel: spaceOverModel})) {
    event.preventDefault();
    return;
  }
  // While the discard question is open only its own buttons (and Escape, above) act.
  // Card 2.47: so while the delete question is open (its buttons and Tab are its own).
  if (comments.confirmOpen || confirmBox.open || contextMenu.open || !loaded) return;
  // Card AN1: Delete or Backspace removes the selected stroke.
  if (annotate?.onKey(event)) return;
  // GT1a: Delete or Backspace deletes the selected (or edited, or lit) GD&T item.
  if (gdt?.onKey(event)) return;
  // Card 2.48: Enter finishes the tool, before the shortcut table (it is no chord there), with the host's keyScope 'viewer' only.
  if (enterKey.onKey(event, keyScope)) return;
  // W7FIX2 2 (DECISIONS "Recheck 1 calls" b): while a dropdown or menu is open the arrows never turn the model; a menu's own
  // walk has already taken them when focus is in it.
  if (labArrowsHeld(event, document, surfaceOpen)) return;
  // Card UI1 (DECISIONS 28 Sep, recheck 1 call b): while a choice menu is open and shown the arrows never turn the model; in
  // the menu or on its button they walk the rows (menu-keys.js, select-menu.js). Review m3: one no longer shown closes.
  if (menusHoldArrows([...measureRowMenus, ...selectMenus.map(entry => entry.menu)], event)) return;
  // Card 2.62: the chords of the Keyboard setting (Undo, Redo and Full screen by platform, lab-keymap.js tableFor).
  const shortcut = resolveShortcut(event, {pointerOverModel: pointer.inside, isMac: macKeys(), partUnderPointer, hiddenPartUnderPointer, keyScope});
  // Card 2.60 fix round: a held ⌘ or Ctrl chord the lab binds runs once, and its repeats are the lab's too, so the
  // browser's own ⌘⇧F (Firefox's full screen, Chrome's toolbar) never gets them (lab-keymap.js heldChordRepeat).
  if (!shortcut && heldChordRepeat(event, {isMac: macKeys()})) event.preventDefault();
  if (!shortcut) return;
  // While the shortcuts overlay is open only "?" (and Escape, above) act: letters do nothing on the viewer behind it.
  if (shortcuts.isOpen && shortcut.action !== 'shortcut-sheet') return;
  event.preventDefault();
  runLabAction(shortcut.action, {arg: shortcut.arg, source: 'key'});
});
// Over the model, Alt only suspends snapping: keep Windows browsers from moving focus to their menu on key-up.
addEventListener('keyup', event => { if (event.key === 'Alt') { setAltHeld(false); if (pointer.inside) event.preventDefault(); } });
addEventListener('blur', () => { setAltHeld(false); pendingTreeMenu = null; if (rightPress) rightPress.down = false; });

// ---------------------------------------------------------------------------------------------------------
// Card NV1a: navigation. The lab drives the camera (camera-nav.js); each press gets one action from the Mouse preset
// (mouse-scheme.js pressAction, read at the press, so a preset change never lands mid-drag): orbit about the point under
// the press (a pivot dot shows it), upright, pan, drag zoom, roll, or nothing. The pill's Orbit and Pan holds give the left
// button orbit or pan in every preset. A still right release still opens the menu (K1, above); a right drag of 5 px or
// more that is none does nothing. Card NV1b: the trackpad map (input-device.js) and touch are the lab's too.
// ---------------------------------------------------------------------------------------------------------
const cameraNav = createCameraNav({viewer, style: () => renderedWith.rotateStyle, modelUp: () => [...frame.U],
  // Card TX1 item 13: Settings' Orbit speed and Zoom speed.
  orbitSpeed: () => speedFactor(preferences.orbitSpeed), zoomSpeed: () => speedFactor(preferences.zoomSpeed)});
// speed-up-cad-viewer-frames (design Decision 1): read at every render, so there is no start and end to pair. Every
// moveCamera (view glides, pin flights, the drawing turn) is owned by the viewer, so runningMove(viewer) sees them all.
let navStepping = 0;
const cameraMoving = () => isCameraMoving({explodeHeld: viewDrag.explode, animating: Boolean(viewer.hasAnimationLoop),
  dragMoved: Boolean(navDrag?.moved), touching: Boolean(touchDrag), stepping: navStepping > 0, gliding: Boolean(runningMove(viewer)?.running)});
const cameraMoveSavings = createCameraMoveSavings({viewer, moving: cameraMoving});
const pivotDot = document.querySelector('#pivot-dot');
const middleClicks = createMiddleDoubleClick();
const navTimings = createTimingLog(2000);
// The drag in progress: {pointerId, button, action, x, y, lastX, lastY, moved, pivot, source, axis, zoomAt}.
let navDrag = null;
// A Control key held (a Ctrl + wheel then is a mouse's Ctrl + wheel, not a pinch): from its keydown and keyup, and from
// every mouse or pen event's ctrlKey, which reports the real key (NV1b stack-top review, Major 1: the keydown can go to
// another frame or window; a trackpad pinch's ctrlKey is only on its synthetic wheels).
let controlHeld = false;
// Card NV1a: the last face hover point (lastFaceHover, declared with the lab's state above).
// Card NV1b: Auto's classifier (input-device.js), the touch tracker and the touch drag in progress.
const inputClassifier = createInputClassifier({engine: detectEngine({userAgent: navigator.userAgent || '', brands: navigator.userAgentData?.brands || null,
  hasGestureEvent: typeof window.GestureEvent === 'function'})});
const touches = createTouchTracker();
// {kind: 'one' | 'two', action, pivot, source, steps}
let touchDrag = null;
// Card NV2 item 5: the first finger's press when its one-finger drag would orbit: {point, source}, the pivot found there.
let touchPress = null;
// Would a one-finger drag orbit now (touchStep's rules: a drawing session draws, the pill's Pan hold pans)?
const touchOrbits = () => !(annotate?.drawingTouch || annotate?.canDraw) && oneFingerFor({nav: navMode, toolArmed: toolArmedNow()}) !== 1;

const textEntryTarget = target => Boolean(target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));
const navControls = () => (loaded && viewer.ready ? viewer.controls?.controls || null : null);

// Card NV1a (3): the orbit pivot at a client point: the model point under it from the GPU id buffer, faces only, through
// the pick filter (a hidden part, and a see-through part while Pick see-through parts is off, are passed through); the
// last hover point when it is fresh; from empty space, the centre of the shown parts.
// The orbit pivot's pick filter on a face hit ({entity: {partId}, point}): true when the pivot passes through it.
function pivotFiltered(hit) {
  const partId = hit?.entity?.partId ?? hit?.partId;
  return pivotPassesThrough(hit, {visible: visibility.get(partId) !== false, seeThroughGlobal: seeThrough.global, pickTransparent: pickTransparent(),
    opacity: partPickOpacity(partId), passesCuts: Array.isArray(hit?.point) && pointPassesCuts(hit.point, section.state)});
}
function orbitPivotAt(clientX, clientY) {
  const fresh = hoverPivotFresh(lastFaceHover, {x: clientX, y: clientY, camera: JSON.stringify(cameraSnapshot()), generation: currentPayload?.generation,
    now: performance.now()});
  // The hover point is checked again: the parts, the cut or see-through may have changed since it was found.
  const hover = fresh && !pivotFiltered(lastFaceHover) ? lastFaceHover : null;
  let hit = null;
  let idPick = null;
  if (!hover && viewer.idPicker && currentPayload) {
    const rect = viewer.getCanvas().getBoundingClientRect();
    idPick = createIdPick(viewer, {generation: currentPayload.generation, x: clientX - rect.left, y: clientY - rect.top});
    hit = idPick.pick({topoFilter: ['face'], windowSize: 1});
  }
  const passThrough = Boolean(hit) && pivotFiltered(hit);
  // Card NV2 item 5: an edge or vertex texel (drawn over the faces) is still the model: the same texel read unfiltered.
  const edgeHit = () => { const edge = idPick?.pick({windowSize: 1}) || null; return edge ? {hit: edge, passThrough: pivotFiltered(edge)} : null; };
  // Card NV2 (item 4): from empty space, the point under the press at the model centre's depth (the press stays put).
  const space = middle => cameraNav.spaceAt(clientX, clientY, middle);
  const chosen = chooseOrbitPivot({hover, hit, passThrough, centre: modelCentre, space, edgeHit,
    throughHit: () => originalHits(clientX, clientY).find(item => item.entity?.kind === 'face' && Array.isArray(item.point) && item.point.every(Number.isFinite))})
    || spaceOrTarget(space, viewer.getCameraTarget());
  // A cut surface (cap) nearer than the model point is what shows there: the orbit turns about it (NV1b-MX2 stack-top
  // review, Minor 8). A hover point is never behind a cap (the hover stops at a cap and records none).
  if (!hover && section.hasCuts) {
    const ray = viewportRay({viewer, clientX, clientY});
    const tFirst = chosen.source === 'model' && ray ? Math.hypot(...chosen.point.map((value, index) => value - ray.origin[index])) : Infinity;
    const cap = ray ? capAt(clientX, clientY, tFirst) : null;
    if (Array.isArray(cap?.point) && cap.point.every(Number.isFinite)) return {point: [...cap.point], source: 'cap'};
  }
  return chosen;
}

// Card NV2: with no parts' bounds, empty space pivots at the view target's depth (the target itself when that fails).
function spaceOrTarget(space, target) {
  const point = Array.isArray(target) && target.every(Number.isFinite) ? space(target) : null;
  return point && point.every(Number.isFinite) ? {point, source: 'space'} : {point: target, source: 'centre'};
}

// The centre of the shown parts' bounds (exploded where they are); every part when none is shown.
function modelCentre() {
  const items = shown => [...partBounds].filter(([partId, bounds]) => bounds && (!shown || visibility.get(partId) !== false))
    .map(([partId, bounds]) => ({bounds, offset: partOffset(partId)}));
  return boundsCentre(items(true)) || boundsCentre(items(false));
}

// The pivot dot (--x-pivot-dot). Card NV2 item 5: shown at the pivot from the press of every orbit (mouse, pen, trackpad,
// touch, the pill's holds), hidden on release, cancel, lost capture, a chord, a second finger, Escape, a camera action
// and blur; one owner (pivot-dot.js). showPivotDot draws a snapshot of that state.
const pivotDotState = createPivotDotState();
function showPivotDot(snapshot, stageRect = null) {
  if (snapshot?.visible) placePivotDot(snapshot.point, stageRect);
  else if (pivotDot && !pivotDot.hidden) pivotDot.hidden = true;
}
// NV2 review Minor 2: after a camera write that is not the drag's own step (the wheel or a pinch during a held press), the
// shown dot is drawn again at its pivot's new place on screen.
function refreshPivotDot() {
  if (pivotDotState.visible) placePivotDot(pivotDotState.point, navDrag?.stageRect || touchDrag?.stageRect || null);
}
function placePivotDot(point, stageRect = null) {
  if (!pivotDot) return;
  const screen = point ? cameraNav.project(point) : null;
  if (!screen) { if (!pivotDot.hidden) pivotDot.hidden = true; return; }
  stageRect ||= stage.getBoundingClientRect();
  pivotDot.style.left = `${screen.x - stageRect.left}px`;
  pivotDot.style.top = `${screen.y - stageRect.top}px`;
  if (pivotDot.hidden) pivotDot.hidden = false;
}

// The left button's hold (pill.js).
// Card AN1: past 60 degrees from the session's plane a left drag orbits as the pill's Orbit hold does, in every preset.
const leftHold = () => (annotate?.leftOrbits ? LEFT_BUTTON.orbit : leftButtonFor({nav: navMode, toolArmed: toolArmedNow()}));

// Card NV2: a one-finger (left) press on the trackpad map: a drawing session keeps its stroke (AN1), the pill's Pan hold
// pans, anything else orbits (mouse-scheme.js trackpadOneFinger).
const oneFingerNow = () => trackpadOneFinger({hold: oneFingerFor({nav: navMode, toolArmed: toolArmedNow()}),
  drawing: Boolean(annotate?.canDraw), leftOrbits: Boolean(annotate?.leftOrbits)});
const holdNavPointer = pointerId => { try { viewer.getCanvas().setPointerCapture?.(pointerId); } catch { /* the pointer may already be gone */ } };

function startNavDrag(event) {
  // Card NV1b: the buttons follow the trackpad map under Trackpad, and under Auto until it decides (or decided trackpad).
  // Card NV2: the left button too. A press ends Auto's wheel stream, and a middle press decides Mouse before the map is
  // read (DECISIONS "NV2 review questions" 1: only signs a trackpad cannot send decide Mouse).
  inputClassifier.settle({force: true});
  inputClassifier.press({button: event.button, pointerType: event.pointerType || 'mouse'});
  // Card NV2 item 7 (DECISIONS "Trackpad orbit and the pivot dot" 7, TODO 19): box select, when it comes, starts here with
  // Shift + a left drag on every device. Reserved: no behaviour of its own yet (on a trackpad it falls back to the orbit;
  // on a mouse a left drag does nothing, as before).
  const rightMap = inputClassifier.rightMap(preferences.inputDevice);
  const action = pressAction(event, {preset: preferences.mouseScheme, isMac, left: leftHold(), rightMap, oneFinger: oneFingerNow()});
  if (action === 'none') { showPivotDot(pivotDotState.press('mouse', {orbit: false})); return null; }
  const drag = {pointerId: event.pointerId, button: event.button, action, rightMap, x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY,
    moved: false, pivot: null, source: null, axis: null, zoomIn: dragZoomIn(action), zoomAt: {x: event.clientX, y: event.clientY}, steps: 0,
    // Card NV2 (sweep Major 1): every press stays a click until it passes CLICK_MOVE_PX; the pointer is held from then.
    slop: dragSlopFor({map: rightMap, button: event.button})};
  // Card NV2 item 5 (DOT-DIAGNOSIS fix 1): an orbit finds its pivot at the press and the dot shows there now. The target
  // moves to the pivot's depth only when the drag starts (beginNavMove), so a still click keeps its camera.
  if (action === 'orbit' || action === 'upright') {
    // NV2 review Minor 2: a running camera move (a pin turn) stops at the press, so the pivot and the dot are the view's
    // the orbit will turn (the AS1 press already stops a glide and a flight).
    runningMove(viewer)?.cancel();
    const pivot = orbitPivotAt(drag.x, drag.y);
    drag.pivot = pivot.point;
    drag.source = pivot.source;
  }
  showPivotDot(pivotDotState.press('mouse', {orbit: Boolean(drag.pivot), pivot: drag.pivot}));
  return drag;
}

// The first movement past the slop starts the move: the glide or pin turn running stops (camera-moves: one move per
// owner), the controls' start event fires, and an orbit puts the target at the depth of the pivot found at the press.
function beginNavMove(drag) {
  drag.moved = true;
  // NV2 review Minor 3: the secondary press this drag belongs to is no longer a click (its menu stays shut).
  if (marksSecondary(rightPress, drag)) rightPress.dragged = true;
  holdNavPointer(drag.pointerId);
  viewGlide?.cancel();
  runningMove(viewer)?.cancel();
  comments.cancelFlight();
  cameraNav.start();
  // The canvas and stage boxes are read once for the drag (UX5-AS1-NV1a stack-top review, Minor 5).
  cameraNav.holdSize();
  drag.stageRect = stage.getBoundingClientRect();
  if (drag.pivot) {
    cameraNav.recentre(drag.pivot);
    showPivotDot(pivotDotState.move('mouse', drag.pivot), drag.stageRect);
  }
  emit('navstart', {action: drag.action, button: drag.button, source: drag.source});
}

// `move` is nav-pointer.js navMove's reading: within the slop a press is still a click (sweep Major 1); its first step
// then moves from the press.
function stepNavDrag(drag, event, move) {
  if (move.type !== 'begin' && move.type !== 'step') return;
  const {dx, dy} = move;
  if (move.type === 'begin') beginNavMove(drag);
  drag.lastX = event.clientX;
  drag.lastY = event.clientY;
  const started = performance.now();
  let action = drag.action;
  if (action === 'zoom-roll') {
    // Creo's Ctrl + middle: the first AXIS_LOCK_PX decide the axis; until then nothing moves.
    if (!drag.axis) {
      drag.axis = lockAxis(event.clientX - drag.x, event.clientY - drag.y);
      if (!drag.axis) return;
    }
    action = drag.axis;
  }
  // Wave 7: every step goes through nav-pointer.js's one door (orbit, zoom and roll scaled by Settings' speeds, pans not).
  runNavInputs(cameraNav, dragInputs(drag, action, {dx, dy}, zoomAt));
  if (action === 'orbit' || action === 'upright') showPivotDot(pivotDotState.move('mouse', drag.pivot), drag.stageRect);
  drag.steps++;
  navTimings.push({at: started, ms: performance.now() - started, action});
}

// `reason` (pivot-dot.js PIVOT_DOT_END_REASONS): why the drag ended. The dot hides here, synchronously, inside the
// release's own handler, so the frame after a still release has no dot.
function endNavDrag(event = null, reason = 'release') {
  const drag = navDrag;
  if (!drag) return;
  navDrag = null;
  cameraNav.releaseSize();
  // A lost capture needs no release; every other end lets the pointer go (Escape and a camera action have no event).
  const effects = navEndEffects(drag, reason);
  try { if (event || effects.releaseCapture) viewer.getCanvas().releasePointerCapture?.(drag.pointerId); } catch { /* already released */ }
  showPivotDot(pivotDotState.end('mouse', reason));
  if (drag.moved) { cameraNav.end(); emit('navend', {action: drag.action, steps: drag.steps}); }
}

// The wheel zoom (card NV1a, 7): toward the cursor for zoom in and out alike with Zoom towards Cursor, the view centre
// with Centre; forward zooms in in every preset; Reverse zoom flips the mouse wheel only.
// Card NV1b: Auto's classifier sees every wheel. A pinch (ctrlKey with no Control key down) zooms in every device and
// follows the fingers (never reversed); under Trackpad (or Auto decided trackpad) two-finger scroll pans; otherwise the
// wheel zooms as NV1a's. A stream keeps the device it started with (never a flip mid-gesture).
const zoomAt = (x, y) => (preferences.pivotChoice === 'cursor' ? {x, y} : null);
function wheelZoom(event) {
  if (!loaded || !navControls()) return;
  const seen = inputClassifier.wheel(event, {at: event.timeStamp || performance.now(), controlHeld, dpr: window.devicePixelRatio || 1, preference: preferences.inputDevice});
  lastWheelSeen = {device: seen.device, pinch: seen.pinch, rule: seen.evidence.rule, evidence: seen.evidence.device, newGesture: seen.newGesture};
  // A pinch zooms; a trackpad's two-finger scroll pans; a Ctrl + wheel that is no pinch is a mouse's Ctrl + wheel: the
  // wheel's own step (never the pinch's x10). Card NV2 (review W15 Minor 14): a ctrl-large wheel is never reversed.
  // Wave 7: nav-pointer.js wheelInputs reads it, and its inputs go through the one door (runNavInputs).
  const step = wheelInputs(event, seen, {engine: inputClassifier.engine, reverse: preferences.reverseZoom, shiftSpeed: shiftWheelSpeed(preferences.mouseScheme),
    pageHeight: () => cameraNav.size().height, zoomAt});
  if (!step) return;
  runningMove(viewer)?.cancel();
  const started = performance.now();
  cameraNav.start();
  navStepping += 1;
  try { runNavInputs(cameraNav, step.inputs); } finally { navStepping -= 1; }
  cameraNav.end();
  refreshPivotDot();
  navTimings.push({at: started, ms: performance.now() - started, action: step.action});
}
// The last wheel's reading, for checks (labApp.navigation.input).
let lastWheelSeen = null;

// Card NV1b: Safari's pinch (gesturestart, gesturechange, gestureend) on the canvas: a trackpad for Auto, and a zoom by
// the gesture's scale toward its point, counted once with Safari 15's ctrl wheels for the same pinch. The document guard
// (below) keeps the page from zooming. A touch pinch (iPad Safari) fires them too and is left to the touch handler.
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  stage.addEventListener(type, event => {
    event.preventDefault();
    // An iPad's touch pinch fires these too: the touch handler already zooms it, and it is no trackpad.
    if (touches.count) return;
    const factor = inputClassifier.gesture(type, {scale: event.scale, at: event.timeStamp});
    if (!loaded || !navControls() || type !== 'gesturechange' || !(factor > 0) || factor === 1) return;
    runningMove(viewer)?.cancel();
    cameraNav.start();
    navStepping += 1;
    try { runNavInputs(cameraNav, gestureInputs(factor, zoomAt(event.clientX, event.clientY))); } finally { navStepping -= 1; }
    cameraNav.end();
    refreshPivotDot();
  }, {passive: false});
}

// ---------------------------------------------------------------------------------------------------------
// Card NV1b: touch (Navigation additions 6), the same in every preset. One finger orbits about the touch point (the
// pill's Pan hold pans it; Orbit and Select orbit), two fingers pan, pinch zooms toward the fingers (Zoom towards Cursor)
// or the view centre, a twist rolls; a tap (within TOUCH_TAP_PX) is AS1's click; a still two-finger tap opens the
// menu at the fingers and never selects. Nothing moves until a finger passes the tap tolerance, so a tap never turns the
// view. The pivot dot shows as for a mouse orbit.
// ---------------------------------------------------------------------------------------------------------
function touchOneBegin(step) {
  viewGlide?.cancel();
  runningMove(viewer)?.cancel();
  comments.cancelFlight();
  cameraNav.start();
  const hold = oneFingerFor({nav: navMode, toolArmed: toolArmedNow()});
  touchDrag = {kind: 'one', action: hold === 1 ? 'pan' : 'orbit', pivot: null, source: null, steps: 0};
  cameraNav.holdSize();
  touchDrag.stageRect = stage.getBoundingClientRect();
  if (touchDrag.action === 'orbit') {
    // Card NV2 item 5: the pivot the touch-down found (the dot is already there); read again only if it had none.
    const pivot = touchPress?.point ? touchPress : orbitPivotAt(step.start.x, step.start.y);
    touchDrag.pivot = pivot.point;
    touchDrag.source = pivot.source;
    cameraNav.recentre(touchDrag.pivot);
    showPivotDot(pivotDotState.press('touch', {orbit: true, pivot: touchDrag.pivot}), touchDrag.stageRect);
  }
  emit('navstart', {action: touchDrag.action, button: 'touch', source: touchDrag.source});
}
function touchTwoBegin() {
  viewGlide?.cancel();
  runningMove(viewer)?.cancel();
  comments.cancelFlight();
  cameraNav.start();
  touchDrag = {kind: 'two', action: 'two', pivot: null, source: null, steps: 0};
  cameraNav.holdSize();
  emit('navstart', {action: 'two', button: 'touch', source: null});
}
function touchEnd(reason = 'release') {
  const drag = touchDrag;
  touchDrag = null;
  touchPress = null;
  if (drag) cameraNav.releaseSize();
  showPivotDot(pivotDotState.end('touch', reason));
  if (drag) { cameraNav.end(); emit('navend', {action: drag.action, steps: drag.steps}); }
}
function touchStep(step) {
  const started = performance.now();
  if (step.type === 'one') {
    // Card AN1: one finger draws while a session can draw (two fingers still pan and pinch).
    // NV2 review Minor 8: annotate's own canDraw (at a phone width a session is view only, so one finger orbits).
    if (annotate?.drawingTouch || annotate?.canDraw) return;
    if (step.begin) touchOneBegin(step);
    if (!touchDrag) return;
    runNavInputs(cameraNav, touchInputs(touchDrag, step, zoomAt));
    if (touchDrag.action === 'orbit') showPivotDot(pivotDotState.move('touch', touchDrag.pivot), touchDrag.stageRect);
    else refreshPivotDot();
  } else if (step.type === 'two') {
    if (step.begin) touchTwoBegin();
    if (!touchDrag) return;
    runNavInputs(cameraNav, touchInputs(touchDrag, step, zoomAt));
    refreshPivotDot();
  } else return;
  touchDrag.steps++;
  navTimings.push({at: started, ms: performance.now() - started, action: `touch-${touchDrag.action}`});
}
// A still two-finger tap: the menu for the point between the fingers, as a still right release opens it (K1, AS1's rows).
function touchMenu(at) {
  if (!viewer.ready) return;
  rightPress = {x: at.x, y: at.y, pointerId: null, down: false, onModel: true, head: null, macCtrl: false, upAt: performance.now(), still: true};
  openStageMenu(rightPress);
  emit('touchmenu', {x: at.x, y: at.y});
}

// Card NV1b: a mouse or pen event says whether Control is down.
const noteControl = event => { if (event.pointerType !== 'touch' && typeof event.ctrlKey === 'boolean') controlHeld = event.ctrlKey; };
stage.addEventListener('pointerdown', event => {
  noteControl(event);
  const controls = navControls();
  if (controls && controls.enabled !== false) controls.enabled = false;
  // Card NV1b: a finger on the canvas is the touch tracker's (a second finger ends a one-finger drag; no tap after it).
  if (event.pointerType === 'touch') {
    if (!controls || !viewer.getCanvas().contains(event.target)) return;
    const down = touches.down({id: event.pointerId, x: event.clientX, y: event.clientY, primary: event.isPrimary === true});
    // A new primary touch after a lost lift: the stuck finger's drag ends first (NV1b stack-top review, Minor 9).
    if ((down.type === 'two' && down.cancelOne) || down.reset) touchEnd(down.reset ? 'reset' : 'second-finger');
    // Card NV2 item 5: the dot from the touch-down of a one-finger orbit; a second finger hides it (two fingers pan).
    if (down.type === 'one') {
      // NV2 review Minor 2: as the mouse press, a running camera move stops at an orbit's touch-down.
      if (loaded && touchOrbits()) runningMove(viewer)?.cancel();
      touchPress = loaded && touchOrbits() ? orbitPivotAt(event.clientX, event.clientY) : null;
      showPivotDot(pivotDotState.press('touch', {orbit: Boolean(touchPress), pivot: touchPress?.point}));
    } else if (down.type === 'two') { touchPress = null; showPivotDot(pivotDotState.end('touch', 'second-finger')); }
    return;
  }
  // Card NV1a (8): a middle double-click on the model fits; any other press (or a chorded one) breaks the pair. A pin
  // head's middle press reaches the canvas as its forwarded copy (marks.js); its own press is left out (middlePressRole).
  const onCanvas = viewer.getCanvas().contains(event.target);
  const role = middlePressRole({onCanvas, button: event.button});
  if (role === 'press') middleClicks.press({button: event.button, buttons: event.buttons, x: event.clientX, y: event.clientY, at: performance.now()});
  else if (role === 'reset') middleClicks.reset();
  // Card NV2 (item 3): only a press on the canvas navigates; pin heads, GD&T boxes and handles, the anchor and section
  // handles are page elements over it and keep their own drags.
  if (!controls || navDrag || navPressOwner({onCanvas}) !== 'nav') return;
  navDrag = startNavDrag(event);
}, true);
addEventListener('pointermove', event => {
  noteControl(event);
  if (event.pointerType === 'touch') { if (touches.count) touchStep(touches.move({id: event.pointerId, x: event.clientX, y: event.clientY})); return; }
  // A chorded button (a pointermove with a button change) breaks a middle double-click.
  if (event.button !== -1) middleClicks.reset(); else middleClicks.move({x: event.clientX, y: event.clientY});
  // Review W15 Minor 2 (card NV2): a chord that lets the secondary button go releases its press too (not still: no menu),
  // whether or not it drove a drag (SolidWorks' right drag is none).
  if (secondaryChordReleased(rightPress, event)) { rightPress.down = false; rightPress.still = false; rightPress.upAt = performance.now(); }
  // A chord (the drag's own button let go while another stays down: no pointerup comes for it) ends the drag.
  const move = navMove(navDrag, {pointerId: event.pointerId, x: event.clientX, y: event.clientY, buttons: event.buttons});
  if (move.type === 'ignore') return;
  if (move.type === 'end') { endNavDrag(event, move.reason); return; }
  stepNavDrag(navDrag, event, move);
}, true);
addEventListener('pointerup', event => {
  if (event.pointerType === 'touch') {
    const up = touches.up({id: event.pointerId});
    if (up.type === 'end') touchEnd();
    else if (up.type === 'menu') touchMenu(up);
    // Card NV2 item 5: a tap or any other lift hides a dot shown at the touch-down, in this handler (no frame with it).
    if (!touchDrag) { touchPress = null; showPivotDot(pivotDotState.end('touch', 'release')); }
    return;
  }
  const upReason = navEndReason(navDrag, {type: 'pointerup', pointerId: event.pointerId});
  if (upReason) endNavDrag(event, upReason);
  if (event.pointerType !== 'touch' && middleClicks.release({button: event.button, x: event.clientX, y: event.clientY}) && loaded) {
    runLabAction('fit', {source: 'mouse'});
    emit('middlefit', {});
  }
}, true);
addEventListener('pointercancel', event => {
  if (event.pointerType === 'touch') {
    if (touches.cancel(event.pointerId).type === 'end' || (touchDrag && !touches.count)) touchEnd('cancel');
    else if (!touchDrag) { touchPress = null; showPivotDot(pivotDotState.end('touch', 'cancel')); }
    return;
  }
  const cancelReason = navEndReason(navDrag, {type: 'pointercancel', pointerId: event.pointerId});
  if (cancelReason) endNavDrag(event, cancelReason);
  middleClicks.reset();
}, true);
// Card NV2 item 5 (DOT-DIAGNOSIS cause 5): a lost capture ends the drag whether it moved or not (the dot shows from the press).
stage.addEventListener('lostpointercapture', event => { const reason = navEndReason(navDrag, {type: 'lostpointercapture', pointerId: event.pointerId}); if (reason) endNavDrag(null, reason); }, true);
// NV2 review Minor 4: an orbit press held still with its dot showing (its drag has not started).
const navGestureState = () => ({dotVisible: pivotDotState.visible, drag: navDrag, touchPress, touchDrag});
const heldOrbitPress = () => heldOrbitPressOf(navGestureState());
// Card NV2 (sweep Minors 3 and 4): Escape or a camera action ends a live navigation or touch drag first. Returns whether
// one was live. The touch tracker drops its fingers, so the rest of that touch moves nothing.
function endLiveDrags(reason) {
  const live = Boolean(navDrag || touchDrag);
  // view-cube-axes G4: a cube drag or hold ends where the camera is too.
  viewCube?.endInput();
  // NV2 review Minor 3: a secondary press whose drag Escape or a camera action ended opens no menu on its release.
  if (marksSecondary(rightPress, navDrag)) rightPress.dragged = true;
  if (navDrag) endNavDrag(null, reason);
  if (touchDrag || touchPress) { touches.cancel(); touchEnd(reason); }
  return live;
}
function resetNavInput() {
  endNavDrag(null, 'blur');
  middleClicks.reset();
  touches.cancel();
  touchEnd('blur');
  showPivotDot(pivotDotState.blur());
}
addEventListener('blur', () => { resetNavInput(); controlHeld = false; });
// Card NV1a (9): the browser guards. A middle press never starts Windows autoscroll; Ctrl + wheel never zooms the page
// (a pinch arrives as one) and Safari's gesture events never zoom it either. K1's Alt keyup cancel stays (above).
stage.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); }, true);
// Card L5: the page-zoom guards stay page-wide while the viewer is open (25.8C: the whole page, header included, counts as
// inside the viewer); they go with it (the scoped document hands them the viewer's signal, L3).
document.addEventListener('wheel', event => { if (event.ctrlKey) event.preventDefault(); }, {passive: false});
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, event => event.preventDefault(), {passive: false});
addEventListener('keydown', event => { if (event.key === 'Control') controlHeld = true; }, true);
addEventListener('keyup', event => { if (event.key === 'Control') controlHeld = false; }, true);

new ResizeObserver(() => {
  if (!loaded) { resizePending = true; return; }
  resizeViewer();
  comments.place();
  measurement.updateAnnotation();
}).observe(stage);
// Card P1: on a phone the bottom slot rises above a side card sheet taller than the room under the pill (frame.js).
{
  const labBody = document.querySelector('#lab-body');
  const sheet = document.querySelector('#side-card');
  const clearSheet = () => {
    // Card UX5 (wave 3 visual call 3): the side card sheet stacks above the open phone view sheet (UX3 sets --x-vsheet-h on the
    // stage; the card is outside it, so the height is handed to the card), and the pill rises above both.
    const below = parseFloat(stage.style.getPropertyValue('--x-vsheet-h')) || 0;
    if (sheet.style.getPropertyValue('--x-vsheet-h') !== `${below}px`) sheet.style.setProperty('--x-vsheet-h', `${below}px`);
    const value = `${sheetClearance({phone: Boolean(PHONE_QUERY?.matches), state: labBody.dataset.sideCard, height: sheet.hidden ? 0 : sheet.offsetHeight, below})}px`;
    if (labBody.style.getPropertyValue('--x-sheet-h') === value) return;
    labBody.style.setProperty('--x-sheet-h', value);
    // P1 review 3: an open dropdown stops above the risen pill and card again.
    fitDropdowns();
    if (loaded) { comments.place(); measurement.updateAnnotation(); }
  };
  new ResizeObserver(clearSheet).observe(sheet);
  new MutationObserver(clearSheet).observe(labBody, {attributes: true, attributeFilter: ['data-side-card']});
  new MutationObserver(clearSheet).observe(stage, {attributes: true, attributeFilter: ['style']});
  PHONE_QUERY?.addEventListener?.('change', clearSheet);
  clearSheet();
}
// Card UX5 (2A): the phone's Issues button sits 8 px above the bottom chrome (the pill, and the Measure card over it), or 8 px
// above the phone view sheet while that is open (UX3), so the Issues sheet stays reachable with both.
{
  const fab = document.querySelector('#side-card-fab');
  const slot = document.querySelector('#bottom-slot');
  const viewSheet = document.querySelector('#view-sheet');
  const placeFab = () => {
    if (fab.hidden) return;
    // The top of the bottom chrome that shows (the pill, and the Measure card over it), not the slot's own box.
    const shown = bottomChrome().filter(element => element && !element.hidden && element.getClientRects().length);
    const slotTop = shown.length ? Math.min(...shown.map(element => element.getBoundingClientRect().top)) : slot.getBoundingClientRect().top;
    const value = `${fabBottom({stageBottom: stage.getBoundingClientRect().bottom, slotTop,
      viewSheetOpen: Boolean(viewSheet?.classList.contains('open')), viewSheetHeight: viewSheet?.offsetHeight || 0})}px`;
    if (fab.style.bottom !== value) fab.style.bottom = value;
  };
  const refit = new ResizeObserver(placeFab);
  for (const element of [stage, slot, viewSheet]) if (element) refit.observe(element);
  new MutationObserver(placeFab).observe(fab, {attributes: true, attributeFilter: ['hidden']});
  if (viewSheet) new MutationObserver(placeFab).observe(viewSheet, {attributes: true, attributeFilter: ['class']});
  // PL1 review (Minor 4 run, builder call, vetoable): the sheet heights the bottom chrome rides on (--x-vsheet-h after the
  // view sheet's slide, --x-msheet-h) live on the stage's style and move the pill without resizing anything, so the button
  // follows them too; before, closing a Measure sheet stacked on the view sheet left it where it was (off screen at 600 tall).
  new MutationObserver(placeFab).observe(stage, {attributes: true, attributeFilter: ['style']});
  placeFab();
}
// Stack-top visual call 1: any surface opening or closing (they show by the hidden attribute) syncs the side card, so the
// phone's Issues button hides while one is open and shows again after. Call 9 (focus-quiet.js): focus given back as one
// closes shows no ring unless it was opened from the keyboard.
{
  let wasOpen = surfaceOpen(document);
  const quietFocus = createQuietFocus({doc: document, surfaceOpen: () => surfaceOpen(document)});
  const watch = records => {
    // Main.js sweep, Minor 17: only a surface's own hidden change can open or close one.
    if (records && !touchesSurface(records)) return;
    quietFocus.watch();
    const now = surfaceOpen(document);
    if (now === wasOpen) return;
    wasOpen = now;
    sideCard.sync();
  };
  new MutationObserver(watch).observe(document.body, {attributes: true, attributeFilter: ['hidden'], subtree: true});
}
// Card 01d (KYU-275): focus rings in the viewer only in keyboard navigation mode, on with Tab or Shift+Tab into or inside
// the root and off on any pointerdown (focus-nav.js; the rings' rules in cad-engine-additions.css). Taken down at dispose.
{
  const focusNav = createFocusNav({doc: document, root});
  lifecycle.onDispose(() => focusNav.dispose());
}
// P1 review 7: a new "Raised as" name draws the draft toast's head again.
host.addEventListener('lab:pinraiser', () => drawNotice());
// Card U3: the card appearing, growing or going, the pill resizing or the stage resizing refits the dropdowns' bottom stop.
{ const refit = new ResizeObserver(() => fitDropdowns()); for (const element of [...bottomChrome(), stage]) refit.observe(element); }
// The Measure panel ends 8 px above the result strip and the Notes button, and scrolls inside itself past that point
// (card F3 correction, panel item). Fitted whenever the stage, the strip or the Notes button changes size or appears.
// Card UX2: opened from the pill, the Measure menu sits above the pill and the card (row.js places it upward, so this fit
// then has no top to work from); the pill is in the list for a top-anchored Measure panel.
const measurePanelFit = createPanelFit({panel: document.querySelector('#measure-settings'), stage,
  avoid: [document.querySelector('#measurement-strip'), document.querySelector('#measurement-notes'), document.querySelector('#pill')]});
// Card U1: the row. Its main halves are the tool buttons bound above; tails, pins and closes are its own. A dropdown or
// card that opens, closes or moves re-fits the Measure panel and places pins and tags against the new covers.
toolRow = createToolRow({runAction: action => runLabAction(action), getMode: () => mode, isMac: macKeys, dismiss,
  // Card L2: this viewer's own lookups. Card L3: its phone query (its own list, as the freeze's default made it) and
  // observers.
  doc: document, phone: globalThis.matchMedia?.(PHONE_MEDIA_QUERY), Observer: ResizeObserver,
  // GT1a: the GD&T split reads the current type.
  gdtType: () => ({label: TYPE_LABELS[gdt?.type || 'gdt'], glyph: TYPE_GLYPHS[gdt?.type || 'gdt']}),
  // Wave 3 visual call 4 (card UX3): the open view pill, which the row's dropdowns keep 8 px clear of.
  viewPillRect: () => viewPill?.state.listOpen ? document.querySelector('#view-pill').getBoundingClientRect() : null,
  // W7FIX2 review round: the Measure menu's top clears the notice when the lane has no room beside it.
  measureTop: () => laneView.menuTop,
  // Card UX2: the Snap split and its menu read the one snapping state and the remembered kinds.
  getSnap: () => ({on: snappingEnabled, kinds: snapKinds}), onSnapKinds: kinds => setSnapKinds(kinds),
  // Card K1: a dropdown opening or closing arms and ends no tool; Section and Properties follow what shows.
  // AN1 review2 Major 1: the Annotate dropdown closing commits a width or colour it previewed onto the selected stroke.
  onOpenChange: shown => { if (shown !== 'annotate') annotate?.flushPreview(); syncOpenTools(); syncInspectionUi(); scheduleHover(); },
  // Card U3: the lane hides while a dropdown is open, so it is drawn again when one opens or closes.
  // UX1-UX2 review, Minor 4: a row change (a menu opened or closed) hides the hover tooltip; fix-round review, Minor 6: so
  // does an item moving into or out of More.
  onOverflowChange: () => tooltips?.hide(),
  onLayout: () => { tooltips?.hide(); fitDropdowns(); measurePanelFit.fit(); drawNotice(); if (loaded) { comments.place(); measurement.updateAnnotation(); } },
  onDockChange: () => { syncOpenTools(); syncInspectionUi(); syncNotice(); }});

// Card UX2: the pill's Normal to says why it is dead, as the row's dead controls do. Card UX3: so do the view pill's.
toolRow.attachReason(document.querySelector('#pill-normal'));
for (const button of viewPill.reasonButtons()) toolRow.attachReason(button);
// Card UX2: one tooltip helper for every control with a data-tip (tooltip.js).
tooltips = createTooltips({doc: document, win: window, isMac: macKeys}); // Card 2.62: tipText at show time takes the Keyboard setting
// Card UX2 (9A, 8A): the pill keeps clear of the view pill's column; when it overflows its slot with its labels dropped
// it lifts above the nav cube's row (the stage's x-lift). Decided without the lift each time, so it never flips back and
// forth; a ResizeObserver runs it as fitDropdowns runs.
function fitPill() {
  const pillElement = document.querySelector('#pill');
  const slot = document.querySelector('#bottom-slot');
  if (!pillElement || !slot) return;
  stage.classList.remove('x-lift');
  // A phone keeps its own bottom rules (above the cube, or above the side card sheet).
  if (PHONE_QUERY?.matches) return;
  // Card AN1: a drawing bar wider than the slot lifts it too (the slot then starts at the stage's left edge plus 8 px).
  const bar = document.querySelector('#annotate-bar');
  const barWide = Boolean(bar && !bar.hidden && bar.scrollWidth > slot.clientWidth + 0.5);
  // GT1a: a GD&T, datum or text bar wider than the slot lifts it the same way.
  const gdtWide = [...document.querySelectorAll('#gdt-bars:not([hidden]) .gt-bar')].some(item => item.scrollWidth > slot.clientWidth + 0.5);
  if (pillLifts({pillWidth: pillElement.scrollWidth, slotWidth: slot.clientWidth})) stage.classList.add('x-lift');
  else if (barWide || gdtWide) stage.classList.add('x-lift');
}
// W7FIX3 2: the lift moves the bottom slot, which resizes the bars slot and the bars observed here and in the bars' own
// observers: it runs on the next frame, never inside the observer (the "ResizeObserver loop" window error at 800).
{ let lifting = 0; const lift = new ResizeObserver(() => { if (!lifting) lifting = requestAnimationFrame(() => { lifting = 0; fitPill(); }); }); lift.observe(stage); lift.observe(document.querySelector('#pill')); lift.observe(document.querySelector('#annotate-bar')); lift.observe(document.querySelector('#gdt-bars')); }
fitPill();

// view-cube-axes G3 (design.md 3, Size): the cube's box is 177 px (83 px on a phone) times the person's Size, capped at 30%
// of the stage's height and, off a phone, at the widest box that keeps the bottom pill from lifting (fitPill), never under
// 50%. --x-cube-w and --x-cube-h on .kcv follow the drawn box (the stage-left, the bottom slot, the dropdowns' max height
// and the side card button read them). It runs again when the stage or the pill resizes, a frame later (as fitPill).
let cubeFit = null;
// Checkpoint 4 fix 3 (coordinator): the room is measured against the pill's compact layout (its labels dropped, the bottom
// slot's container rule at 540 px and under), never its live width. The live width flipped between the compact and the
// wide layout as the cube moved the slot's edge, so the cap depended on itself and the cube flipped every frame. The
// slot's right edge without the cube (the side card, the view pill's column) is read the same way, so nothing here
// depends on the box drawn now and one change settles at once. Both are read with the slot set aside for one synchronous
// layout and put back before anything paints (no resize is ever observed).
const PILL_COMPACT_SLOT_PX = 540;
function cubeRoom() {
  const slot = document.querySelector('#bottom-slot');
  const pillElement = document.querySelector('#pill');
  if (!slot || !pillElement) return Infinity;
  const inset = parseFloat(getComputedStyle(root).getPropertyValue('--x-stage-inset'));
  if (!Number.isFinite(inset)) return Infinity;
  const kept = slot.getAttribute('style');
  let left, right, width, pillWidth;
  try {
    slot.style.setProperty('--x-bottom-side', '0px');
    const style = getComputedStyle(slot);
    left = parseFloat(style.left); right = parseFloat(style.right); width = slot.clientWidth;
    slot.style.setProperty('width', `${PILL_COMPACT_SLOT_PX}px`);
    pillWidth = pillElement.scrollWidth;
  } finally {
    if (kept === null) slot.removeAttribute('style'); else slot.setAttribute('style', kept);
  }
  if (![left, right, width].every(Number.isFinite)) return Infinity;
  return pillRoom({container: left + width + right, inset, pillWidth, rightOther: right});
}
function fitCube() {
  const phone = Boolean(PHONE_QUERY?.matches);
  // G5b: the Size the slider shows while it moves, else the saved one.
  const next = cubeBox({value: cubeSizeShown ?? preferences.cubeSize, phone, stageHeight: stage.clientHeight || Infinity, room: phone ? Infinity : cubeRoom()});
  const same = cubeFit && cubeFit.box === next.box;
  cubeFit = next;
  viewCube?.setPhone(phone);
  paintCubeSize();
  if (same) return;
  root.style.setProperty('--x-cube-w', `${next.box}px`);
  root.style.setProperty('--x-cube-h', `${next.box}px`);
  viewCube?.setBox(next.box);
}
{ let fitting = 0; const watch = new ResizeObserver(() => { if (!fitting) fitting = requestAnimationFrame(() => { fitting = 0; fitCube(); }); }); watch.observe(stage); watch.observe(document.querySelector('#pill')); }
PHONE_QUERY?.addEventListener?.('change', () => fitCube());
fitCube();

// Card L42 (port 2.21): the frame's preparing and failed states.
frameState = createFrameState({body: document.querySelector('#lab-body'), stage, doc: document});
// Card L11 (port 2.8c, 32.3, D2 slots): the side card's body slot, where the host draws its issue and task content. While
// it holds anything the lab's own list, opened issue and form step aside (side-card.css); the lab page leaves it empty.
const sideCardBody = document.createElement('div');
sideCardBody.className = 'side-card-body-slot';
sideCardBody.id = 'side-card-body-slot';
document.querySelector('#comments-settings').insertBefore(sideCardBody, document.querySelector('#pin-compose'));
// add-live-presence (design D12; spec live-cursors). A part's own frame (part-frames.js): the scene point of a part-local
// point follows explode; the model point is the scene point less the part's offset.
const partFrame = createPartFrames({groups: () => viewer.nestedGroup?.groups, Vector3: window.THREE.Vector3});

// The host's `pointer` event (pointer-report.js): what is under the pointer, read from the id buffer as the hover reads
// it, a hidden part passed over for the face beneath as the hover passes it and a face in Wireframe left out; a point a
// cut has removed is nothing. Read only while a host listens (`pointerListeners`), never while a button pressed on the
// model is held, the camera moves or the wheel zooms.
function readPointerReport() {
  if (!loaded || !viewer.ready || !pointer.inside || !viewer.idPicker || !currentPayload) return null;
  const rect = viewer.getCanvas().getBoundingClientRect();
  const session = createIdPick(viewer, {generation: currentPayload.generation, x: pointer.x - rect.left, y: pointer.y - rect.top});
  let hit = session.pick({windowSize: 1});
  if (hit && visibility.get(hit.entity.partId) === false) hit = session.pick({topoFilter: ['face'], windowSize: 1});
  if (hit && (visibility.get(hit.entity.partId) === false || (preferences.displayMode === 'wireframe' && hit.entity.kind === 'face'))) hit = null;
  if (hit && section?.hasCuts && !pointPassesCuts(hit.point, section.state)) hit = null;
  return pointerReport({hit, generation: currentPayload.generation, viewing: indexing !== null, frame: hit ? partFrame(hit.entity.partId) : null});
}
// A press on the model, held until any release or the window losing focus (its own flag: the hover's `pointer.buttons`
// only changes on the stage, so a release elsewhere would leave it set).
let pointerPressed = false;
pointerReporter = createPointerReporter({
  frame: requestAnimationFrame,
  cancelFrame: cancelAnimationFrame,
  quiet: () => pointerPressed || cameraMoving() || performance.now() - lastWheelAt < WHEEL_QUIET_MS,
  read: readPointerReport,
  overCanvas: () => pointer.inside,
  setTimer: setTimeout, clearTimer: clearTimeout,
  emit: report => viewerSurface?.fire('pointer', report),
});
// The move is heard on the root, before the stage's own handlers ask for the hover's frame, so this frame's id-buffer
// read runs ahead of the hover's and never waits behind the render the hover's highlight asks for (Gate M6 review 1).
root.addEventListener('pointermove', () => pointerReporter.schedule(), {capture: true, passive: true});
stage.addEventListener('pointerdown', event => {
  if (viewer.ready && viewer.getCanvas().contains(event.target)) pointerPressed = true;
  pointerReporter.schedule();
}, {capture: true, passive: true});
for (const type of ['pointerleave', 'wheel']) stage.addEventListener(type, () => pointerReporter.schedule(), {capture: true, passive: true});
for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, () => { pointerPressed = false; pointerReporter.schedule(); }, true);
for (const type of ['modelloading', 'modelviewing', 'modelloaded', 'modelfailed']) host.addEventListener(`lab:${type}`, () => pointerReporter.schedule());

// The others' pointers (remote-pointers.js), placed after every render over the canvas. Its width is the part the side
// card's overlay or rail leaves, so a point under the card gets an arrow at the edge a person can see.
function remotePointerProjector() {
  const camera = viewer.camera.getCamera();
  camera.updateMatrixWorld();
  const rect = viewer.getCanvas().getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();
  const uncovered = Math.max(0, Math.min(rect.width, stageRect.right - sideInset(stage) - rect.left));
  const view = new window.THREE.Vector3();
  return {width: uncovered, height: rect.height, left: rect.left - stageRect.left, top: rect.top - stageRect.top,
    project(point) {
      view.set(point[0], point[1], point[2]).applyMatrix4(camera.matrixWorldInverse);
      // In front of a perspective camera a point's view depth is negative; behind it the projection mirrors the point.
      const behind = !camera.isOrthographicCamera && view.z >= 0;
      view.applyMatrix4(camera.projectionMatrix);
      if (!Number.isFinite(view.x) || !Number.isFinite(view.y)) return null;
      const sign = behind ? -1 : 1;
      return {x: (sign * view.x + 1) * rect.width / 2, y: (1 - sign * view.y) * rect.height / 2, behind};
    }};
}
remotePointers = createRemotePointers({
  stage, doc: document,
  ready: () => loaded && viewer.ready && Boolean(currentPayload),
  generation: () => currentPayload?.generation ?? null,
  frameOf: partId => partFrame(partId),
  shapeOf: partId => partById.get(partId)?.shape || null,
  partName: partId => (partById.has(partId) ? partComponentName(partId) : ''),
  partShown: partId => partById.has(partId) && visibility.get(partId) !== false,
  projector: remotePointerProjector,
  viewKey: shown => `${JSON.stringify(cameraSnapshot())}|${sceneKey()}|${shown.width}x${shown.height}`,
  moving: () => cameraMoving() || viewDrag.explode || viewDrag.canvas || performance.now() - lastWheelAt < WHEEL_QUIET_MS,
  pickAt: (x, y) => gdtPickAt(x, y),
  depthOf: point => gdtDepthOf(point),
  texelWorld: point => gdtTexelWorld(point),
  depthFloor: () => modelDiagonal * 1e-4,
  setTimer: setTimeout, clearTimer: clearTimeout,
});

// Card L41 (port 2.20, D2 "Viewer"): the instance surface over the lab's bus and actions (viewer-surface.js).
viewerSurface = createViewerSurface({bus: host, listen: lifecycle.listen,
  observe: fn => new MutationObserver(fn).observe(document.querySelector('#lab-body'), {attributes: true, attributeFilter: ['data-side-card']}),
  lab: {
    escape: () => {
      const event = {target: document.activeElement, isComposing: false};
      const state = escapeState(event);
      // As the key does: an unmoved slider's clean transaction closes quietly first.
      if (!state.gesture && !state['text-entry'] && event.target?.matches?.('input[type="range"]') && inspection.inTransaction) inspection.cancel();
      const rung = resolveEscape(state);
      if (!rung || rung === 'text-entry') return false;
      runEscape(rung);
      return true;
    },
    focus: () => stage.focus({preventScroll: true}),
    comments, gdt, sideCard, setStatus,
    // add-live-presence: the `pointer` event is read only while the host has a handler for it; the others' pointers.
    pointerListeners: count => { pointerReporter.setActive(count > 0); pointerReporter.schedule(); },
    remotePointers,
    // Card 2.56 (CC131): camera.get(), the camera on screen in the pin's CameraState shape.
    cameraState: () => cameraForHost(),
    // attach-cad-index-after-view: commands.model, the view on screen.
    attachIndex: request => attachIndex(request),
    indexingFailed: failed => indexingFailed(failed),
    // Card 2.47 (CC140): annotations.nameOf, the callout's name as the "Raised from" line shows it.
    calloutName: id => calloutName(id),
    // Card 2.10a: what the host pushes is the host's (nothing sent back); 7.3b's notice for another person's save.
    annotationSync, annotationChangedLine,
    runAction: action => runLabAction(action, {source: 'api'}),
    sideCardOpen: () => sideCard.state.open,
    // Review of 2.20: gdt.barOpen, the lab's own unsaved-bar flag (it holds through "New datum on the model").
    // Card 01a (KYU-275): an open edit that changed nothing is no unsaved work (Close and Back ask nothing).
    dirty: () => dirtyKind({draft: comments.hasDraft, moving: Boolean(comments.moving), gdt: Boolean(gdt?.barOpen && gdt.leaveAsks), placing: comments.armed}),
    // Card L22 (port 2.11): every person field of the settings service (PersonSettings, preferences.js), each shown as its
    // own control shows it, never saved back (pushed); the Settings rows through setSetting.
    applySetting: (key, value) => pushed(() => {
      if (key === 'snapping') setSnapping(Boolean(value));
      else if (key === 'snapKinds') setSnapKinds(value);
      else if (key === 'traceColour' || key === 'lineColour') applyLineColour(value);
      else if (key === 'legs') measurement.setLegs(Boolean(value));
      else if (key === 'runningDistance' || key === 'traceLine') {
        measureCursorSettings = {...measureCursorSettings, [key === 'traceLine' ? 'trace' : 'running']: Boolean(value)};
        document.querySelector(key === 'traceLine' ? '#measure-trace-line' : '#measure-running-distance').checked = Boolean(value);
        syncTraceColourRow();
        measureCursor.sync();
      } else if (key === 'tagPickNames' || key === 'tagPartNames') {
        measureTagShows = {...measureTagShows, [key === 'tagPickNames' ? 'pickNames' : 'partNames']: Boolean(value)};
        document.querySelector(key === 'tagPickNames' ? '#measure-tag-pick-names' : '#measure-tag-part-names').setAttribute('aria-pressed', String(Boolean(value)));
        measurement.updateAnnotation();
      } else if (key === 'viewNames') viewPill.setNames(Boolean(value));
      else if (key === 'viewPillOpen') viewPill.setOpen(Boolean(value));
      else if (key === 'partsTreeOpen') partsTree.setTreeOpen(Boolean(value));
      else if (key === 'sideCardOpen') { if (!sideCard.state.phone) (value ? sideCard.show() : sideCard.hide()); }
      else if (key === 'planeColours') {
        preferences = savePreferences(preferenceStorage, {...preferences, planeColours: value});
        section.setPlaneColours(preferences.planeColours);
      } else if (key === 'gdtStandard') {
        const before = preferences.gdtStandard;
        preferences = savePreferences(preferenceStorage, {...preferences, gdtStandard: value});
        if (preferences.gdtStandard !== before) { renderGdtDropdown(); emit('gdtstandard', {standard: preferences.gdtStandard}); }
      } else if (key === 'measureMode') {
        // Card 2.61: the person's Measure mode, chosen elsewhere; an open Measure card takes it now (as an open would).
        const before = preferences.measureMode;
        preferences = savePreferences(preferenceStorage, {...preferences, measureMode: value});
        if (preferences.measureMode !== before && measuring) measurement.followSavedMode();
      } else if (key !== 'theme') setSetting(key, value); // the theme is the host's (services.theme, 14.4)
    }),
    applyFileSetting: (key, value) => pushed(() => {
      // Card L22: the Display menu's model colour, 'original' or a colour: as the Custom row shows it, outside Undo.
      if (key === 'modelColour') { applyModelColour(value); return; }
      // Card 2.36: a density pushed for this file shows in Properties (and asks again when shown); never saved back.
      if (key === 'density') { properties.setDensity(value ?? null); return; }
      if (key === 'treeGround') setTreeGround(treeGroundOf(value));
      else if (key === 'displayMode') {
        const select = document.querySelector('#display-mode');
        if (select.value !== value && [...select.options].some(option => option.value === value)) { select.value = value; select.dispatchEvent(new Event('change')); }
      } else if (key === 'drawingsShown') document.querySelector(`[data-drawings-choice="${value}"]`)?.click();
      else if (key === 'gdtShown' || key === 'calloutsShown') document.querySelector(`[data-${key === 'gdtShown' ? 'gdt' : 'callouts'}-choice="${value === false ? 'hide' : 'show'}"]`)?.click();
    }),
  }});
// view-cube-axes (design.md 2; index.d.ts ViewerCommands.orientation): the file revision's Up and Front from the host, and
// what the viewer holds. A change moves the camera only (setOrientation); after dispose it does nothing.
viewerSurface.commands.orientation = {
  // A host's set overtakes a live change still waiting for the camera to rest.
  set: value => { if (lifecycle.disposed) return false; orientationFollow += 1; return setOrientation(value); },
  get: () => orientationForHost(),
  // G2b (design.md 2 "Live change"): another person's change, applied at rest with "Up and front changed by {name}".
  follow: (value, options) => (lifecycle.disposed ? Promise.resolve(false) : followOrientation(value, options ?? {})),
};
applyTheme(themeChoice, false);
// The legs switch is remembered like Units (card F3); Point to point always starts off.
measurement.setLegs(readLegs(preferenceStorage));
noticeReady = true;
sideCard.ready();
syncInspectionUi();
// The lab page shows its sample at once; a host's viewer waits for its own load(request), whose `model: loading` is the
// first (2.7 review, blocks 4.1a).
if (services.options.labChrome !== false) load();

// Card L3 (25.9A read by R2-4A, 05-mount-3 R4, design D2 "Disposal"): take the viewer down. The load in flight is
// dropped; every listener, observer, animation frame and timer goes (lifecycle.js); the library's viewer and display are
// disposed (the renderer and its WebGL context with them); the data-theme the library wrote on the page's body goes
// (card L5: the page handles are the lab page's own now); the root is emptied. Safe to call twice (React StrictMode mounts, disposes and mounts again).
function dispose() {
  if (lifecycle.disposed) return;
  requestEpoch += 1;
  loadController?.abort();
  endAttach();
  measurement?.abortRequest(); // 2.12 review note 4: Inspect's request in flight stops at the server too
  pointerReporter?.dispose();
  remotePointers?.dispose();
  lifecycle.dispose();
  const shared = sharedTextures();
  // Card 2.33: three's orbit controls take their capture keydown listener off `domElement.getRootNode()`, which is the
  // detached tree, not the page, when the host removed the root first (React's cleanup order); the page's copy stayed.
  // It is taken off the page itself too (a no-op when it is already gone).
  // Card 2.44 (4.0b review fix 1): three-cad-viewer's `controls` getter throws until the first render, so the read sits
  // inside the guard (a dispose before any model is drawn: StrictMode's mount and dispose, a Close while preparing).
  releaseOrbitKeys(viewer);
  try {
    viewer.dispose();
  } finally {
    try { display.dispose(); } finally {
      viewerSurface?.dispose(); // Card L41 review: the host's on() handlers go too
      // three r184 keeps one DFG lookup texture for every renderer, and each renderer that used it leaves a dispose
      // listener on it that renderer.dispose() never removes: that listener would hold this whole viewer. Disposing the
      // shared texture makes three let go of every renderer's hold; a live renderer uploads it again when it needs it.
      for (const texture of shared) texture.dispose();
      // Review of 2.3: the see-through module keeps the painted groups at module level; let go of this viewer's.
      clearSeeThroughEdges();
      document.body.removeAttribute('data-theme');
      root.style.removeProperty('--x-cube-w');
      root.style.removeProperty('--x-cube-h');
      root.replaceChildren();
      root.classList.remove('kcv');
    }
  }
}

// The textures three shares between renderers (module level) that this viewer's renderer has used, read from its
// materials' uniforms before the library is disposed.
function sharedTextures() {
  const found = new Set();
  try {
    viewer.rendered?.scene?.traverse(object => {
      for (const material of [object.material].flat().filter(Boolean)) {
        const texture = viewer.renderer?.properties?.get(material)?.uniforms?.dfgLUT?.value;
        if (texture) found.add(texture);
      }
    });
  } catch { /* nothing rendered yet: no shared texture was used */ }
  return found;
}

// Card L1: what the host holds. The rest of the D2 instance surface (ready, load, events, commands, slots) comes with
// L41. Card L5 (25 R1A, R2-5A): the test handle, today's labApp plus the library's THREE, only when the host asks for it;
// the lab page puts it on window.labApp (lab-page.js).
// Card L41: ready (the chrome is built and the settings applied before the first draw, 27.7A), the events and commands.
// Card L7 (port 2.7, 2.20 review): the instance is D2's Viewer; the root and the merged services stay the host's own.
// Card L42: load(request) with the host's D2 LoadRequest, showPreparing(). Card L11 (2.8c): the slots, one object; card
// 2.26 (L40) fills its toastLane. show-cad-indexing-progress (contracts Part C, C6): statusStrip, the empty box above the
// pill (viewer.html) where the host draws its indexing strip.
return {ready: Promise.resolve(), load: request => load({name: request.name, request}), showPreparing, on: viewerSurface.on, commands: viewerSurface.commands,
  slots: {sideCardBody, toastLane: toastLane.element, statusStrip: document.querySelector('#status-strip-slot')}, dispose,
  ...(services.options.test ? {test: Object.assign(labApp, {THREE: window.THREE})} : {})};
}
