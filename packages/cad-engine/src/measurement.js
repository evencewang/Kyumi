import {ruledRefusal} from './ruled-refusals.js';
import {viewerTimers} from './lifecycle.js';
import {createLabGeometry} from './lab-services.js';
import {entityKey, EXACT_GEOMETRY_LINE, formatMeasurement, measurementResultLabel, precisionLine, parseEntityPath, replaceMeasurementSlot, updateMeasurementSelection} from './cad-state.js';
import {MODEL_COVERS, PAGE_COVERS} from './frame.js';
import {noteBottom} from './bottom-clear.js';
import {createMeasurementHistory, historyFullReason, KEPT_OVERLAY_LIMIT, MEASUREMENT_HISTORY_LIMIT, sameMeasurement} from './measurement-history.js';
import {heldPlacement, NO_ROOM_REASON, placeDimensionLabels} from './dimension-layout.js';
import {bindMarkDrag, clampCentre, clearOfRects, draggedOffset, isAutoOffset, offsetToPixels, placeNotice, tagLeader} from './marks.js';
import {END_DOT, filledMarkPath, litVertexReach, PICK_RING, pickMarkKind} from './mark-shapes.js';
import {endOnLitVertex} from './vertex-mark.js';
import {renderTagContent, tagAxes, tagCaption, tagPickName, tagSource, tagValue, tagValueLine} from './measure-tag.js';
import {canonicalRef, createGeometryClient, SECTION_PROFILE, uniqueOriginalRefs} from './geometry-client.js';
import {baseKind, onCap} from './cap-profile.js';
import {cutsDiffer, normalizeSavedCut} from './pin-model.js';
import {createReferenceFrame} from './reference-frame.js';
import {angleRequestable, isPointRef, METHOD_LABELS, movedText, ORIGIN_NOTICE, POINT_CAPABILITY, POINT_GATE_REASON, pointRefusal, referenceLabel,
  resolutionLabel, resolvedPoint} from './measure-points.js';
import {chooseLegOrder, LEG_NAMES, LEG_ORDERS, legChain, legSegments, legsFor, legsWorthDrawing, placeLegTag, samplePieces} from './measure-legs.js';
import {createMeasureCard, firstResultId, isTotalMode, isVertexAnswer, measureCardModel, MODE_NAMES, totalCount} from './measure-card.js';
import {choiceButtonHtml, renderChoiceButton} from './measure-mode-menu.js';
import {ASSEMBLED_LINE, assembledLine, drawnPoint, drawnResult, keptPointPairEnds} from './measure-explode.js';
import {clipToRect, insideRect, minDepthFor, trimSegment, viewDepth} from './measure-clip.js';
import {measureLineName} from './measure-cursor.js';
import {BUSY_WORDS, createMeasureService} from './measure-retry.js';

const DEBOUNCE_MS = 140;
// A reference's geometry in words (MX3a visual 3), by the service's type.
const GEOMETRY_WORDS = Object.freeze({line:'Straight edge', circle:'Circle', curve:'Curve', plane:'Plane', cylinder:'Cylinder', cone:'Cone', sphere:'Sphere', torus:'Torus',
  vertex:'Vertex', surface:'Surface'});
// The service's frames in words (MX3a visual 3 and review m3; Properties' FRAME_NAMES): "assembled-world" reads "World";
// any other name is a service slug and is not shown.
export const FRAME_WORDS = Object.freeze({'assembled-world': 'World'});
export const frameWords = frame => FRAME_WORDS[frame] || '';
// Why Local is off until the frame is valid: the refusal's words, and the Coordinates menu's reason (card MX3a item 6).
export const LOCAL_REFUSAL = 'Set a valid service frame before showing local values.';
// A kept result whose cut is not the current cut (card MX2): its History row says why its tag is not drawn.
export const CUT_HIDDEN_REASON = 'its cut is not the current cut';
// MX3a follow-up (wave 7 final visual finding 5, coordinator call): History's line for a kept result whose tag is hidden.
// No room on screen reads "Tag hidden: no room on screen." (was "Label hidden, No clear label position. Numeric result
// remains above."); another reason (a cut) is said the same way, one sentence.
export const hiddenTagLine = reason => (!reason ? '' : reason === NO_ROOM_REASON ? 'Tag hidden: no room on screen.' : `Tag hidden: ${reason}.`);

export function measurementRequestSignature({bundleId, generation, operation = 'inspect', entities = [], frameRefs = null, settings = {}}) {
  return JSON.stringify({bundleId, generation, operation, entities, frameRefs, settings});
}

export function measurementTokenIsCurrent(token, current) {
  return token.epoch === current.epoch && token.signature === current.signature;
}

const boundedPoint = point => Array.isArray(point) && point.length === 3 && point.every(value => typeof value === 'number' && Number.isFinite(value));

export function dimensionWitness(result, references = []) {
  // An inspect result's single-entity anchor is bounded on the original CAD
  // vertex, edge, or face. Pair/angle anchors may be synthetic midpoints.
  // A single point pick's anchor is its resolved point (card F3).
  // A cut surface pick (card MX2) is bounded on its cut face, edge or vertex the same way.
  if (references.length === 1 && ['vertex', 'edge', 'face', 'point'].includes(baseKind(references[0]?.kind)) && boundedPoint(result?.anchor)) return [...result.anchor];
  if (references.length === 1) return null;
  const firstPoint = result?.points?.[0];
  if (boundedPoint(firstPoint)) return [...firstPoint];
  return null;
}

const midpoint = (a, b) => a.map((value, index) => (value + b[index]) / 2);

// Where a measure tag's leader ends (card F4 change 6): for a pair, the witness midpoint (the midpoint of the result's
// own witness pair, which is the drawn dimension line; for a result without one, such as the analytic angle, the
// midpoint of the pair's minimum-distance witnesses); for one entity, its bounded witness.
export function tagAnchor(result, references = []) {
  if (references.length === 2) {
    const [a, b] = Array.isArray(result?.points) ? result.points : [];
    if (boundedPoint(a) && boundedPoint(b)) return midpoint(a, b);
    const [p, q] = Array.isArray(result?.pairWitness) ? result.pairWitness : [];
    if (boundedPoint(p) && boundedPoint(q)) return midpoint(p, q);
  }
  return dimensionWitness(result, references);
}

// A pair result drawn without its own witness pair borrows the pair's minimum-distance witnesses for its tag anchor.
export function withPairWitness(results, references = []) {
  if (references.length !== 2) return results;
  const witness = results.find(result => result.id === 'minimum_distance')?.points;
  if (!Array.isArray(witness) || !boundedPoint(witness[0]) || !boundedPoint(witness[1])) return results;
  return results.map(result => Array.isArray(result.points) && boundedPoint(result.points[0]) && boundedPoint(result.points[1])
    ? result : {...result, pairWitness: [[...witness[0]], [...witness[1]]]});
}

export function resetMeasurementSnapshot(saved) {
  return {
    ...structuredClone(saved),
    entities:[], results:[], notes:[], selectedResultId:null, responseMetadata:null, armedSlot:null,
    // Card F3: a held B and the point resolutions go with the picks (Reset is a clear path).
    resolutions:[], heldB:null,
    frameState:{pending:{origin:null,normal:null,xDirection:null},committed:null},
    coordinateMode:'world', localResults:[], aggregateMode:'inspect', aggregateRefs:[], aggregateAnswer:null, aggregateGoodRefs:[],
  };
}

// Card F3 options: `componentName(partId)` names picks in labels; `legCoverage(samplesByOrder)` counts, per axis order,
// the samples (canvas CSS px) the GPU id buffer shows the model under, or null; `viewHeld()` is true during a drag or
// orbit; `onPointToPoint(on)` follows the Point to point switch (hover kinds change).
// Card U3 options (card MX3a took the card's legs switch, and its `onLegs`, away: the menu's switch is the one):
// `onActivate(then)` arms Measure (without taking the selection) and then runs `then`, so a chip click or a clear × with Measure off acts as it does with Measure on.
// Card MX2: `currentCut()` is the section state while a cut is on, else null. A pick on a cut surface carries the cut it
// was made on (`cut`, pin-model.js saved-cut form): the active result clears when the cut changes (cutChanged), and a kept
// one keeps its cut and hides while the current cut differs (gap 16). `onHistoryRestore(record)`: a History row was
// clicked or took Enter (coordinator ruling, MX2 review 1): main.js puts back a cut surface record's cut, one Undo step.
// Hovering or focusing a row only previews it.
// Card MX1 options: `partOffset(partId)` is the part's explode offset (drawing only: picks and results stay assembled);
// `exploded()` is true while the explode amount is above 0; `cutKeep()` is main.js's cut rule (a point test, or null
// without a cut) that every mark follows.
export function createMeasurementController({viewer, display, stage, status, onSelectionChange, onHistoryPreview, isPartVisible, externalPicking = false, geometryClient = createGeometryClient(),
  componentName = () => 'Part', occurrenceName = null, legCoverage = null, viewHeld = () => false, onPointToPoint = null, onActivate = null,
  bottomCovers = () => [], partOffset = null, exploded = () => false, cutKeep = () => null, units = () => 'mm', precision = () => 'auto', currentCut = () => null, onHistoryRestore = null,
  noteAside = () => false, sidesHeld = () => false, keptLimit = () => KEPT_OVERLAY_LIMIT, vertexDotShown = () => false,
  // Card 2.10a (6.3b): told after each change the person makes to History (so a host keeps the list).
  onHistoryChange = () => {},
  // Card 2.63 (71.1 B): told after a press of Keep, K or a tag's pushpin changed History, {id, kept} (main.js records the
  // Undo step), and {elsewhere: true, ids} after any other History change (History's own rows, Remove, Clear, a host
  // restore) with the records whose kept state it changed or which left History, so an old step never undoes it. An Undo
  // or Redo of the step (setKept) tells nothing.
  onKeepChange = () => {},
  // Card 2.61 (batch-2 R1 6A, R3 9A; B9-15, B9-16): the person's Measure mode ('inspect', 'aggregate_length' or
  // 'aggregate_area'), read each time Measure opens; told after every change of mode the person makes on the card (the
  // menu, or arming a slot or a frame pick or acting on a selection, which go back to Inspect A/B), so the last mode on the
  // card is the saved one. A History or Undo restore shows its snapshot's mode and tells nothing.
  savedMode = () => 'inspect',
  onModeChange = () => {},
  // Card MX3b: the Measure menu's Tag shows chips, {pickNames, partNames}, read on every tag draw (live and kept tags).
  tagShows = () => ({}),
  // Card MX3d: the Line colour row's colour (one of TRACE_COLOURS, main.js resolves the theme default), read on every
  // draw and written as the overlay's data-colour; style.css draws the distance line, its end dots and every kept line
  // and its end dots in it.
  lineColour = () => 'ink',
  // Card L2 (port 2.2, 27.6A): the viewer's own lookups (main.js passes its root-scoped document); the page by default.
  doc = globalThis.document,
  // Card L4 (25.7A): Inspect's requests go through the geometry service (D2 `geometry`); the lab's own by default.
  geometry = createLabGeometry(),
  // Card L23 (port 2.12; E1A, C9): the Retry offered after the quiet retries ({text, kind, readyAt, retry}, or null when it
  // goes); main.js draws it on the lab's line. Without it the words are posted as a message.
  onRetry = null}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(doc);
  // Card L23 (E1A): Inspect asks through the busy-server handling (measure-retry.js: quiet retries, cancelling, remembered
  // answers); a service main.js already wrapped is used as it is.
  geometry = createMeasureService(geometry, {setTimer: setTimeout, clearTimer: clearTimeout, quiet: !geometry?.measure?.lab});
  const document = doc;
  const strip = document.querySelector('#measurement-strip');
  const selectionText = document.querySelector('#measurement-selection');
  const copyButton = document.querySelector('#copy-measurement');
  const clearButton = document.querySelector('#clear-measurement');
  const saveButton = document.querySelector('#save-measurement');
  const detailsHost = document.querySelector('#measurement-details-content');
  const historyList = document.querySelector('#measurement-history-list');
  const historyCount = document.querySelector('#measurement-history-count');
  const historyPreview = document.querySelector('#measurement-history-preview');
  const clearHistoryButton = document.querySelector('#clear-measurement-history');
  // Card MX3a item 6: Mode and Coordinates are one-line rows in the Measure menu, each a button opening the lab's own menu
  // (main.js wires measure-mode-menu.js); their selects stay sr-only for the harness, written here as before. The
  // Details aggregate panel went (7A): the card's Total line replaced it.
  const measureMode = document.querySelector('#measure-mode');
  const modeButton = document.querySelector('#measure-mode-button');
  const coordinateButton = document.querySelector('#measure-coordinates-button');
  for (const button of [modeButton, coordinateButton]) if (button && !button.dataset.mx3aGlyph) { button.dataset.mx3aGlyph = 'choice'; button.innerHTML = choiceButtonHtml(); }
  const descriptorStatus = document.querySelector('#measure-reference-status');
  const descriptorList = document.querySelector('#measure-reference-list');
  const coordinateControl = document.querySelector('#measure-coordinates');
  const frameButtons = Object.fromEntries(['origin','normal','xDirection'].map(slot => [slot,document.querySelector(`#frame-${slot}`)]));
  // Card TX1: each frame row names its picked reference beside its Pick button.
  const frameRefs = Object.fromEntries(Object.keys(frameButtons).map(slot => [slot,document.querySelector(`#frame-${slot}-ref`)]));
  const descriptorLabel = document.querySelector('#measure-reference-label');
  const detailsLabel = document.querySelector('#measurement-details-label');
  const frameClear = document.querySelector('#frame-clear');
  const frameStatus = document.querySelector('#frame-status');
  const localHost = document.querySelector('#measure-local-results');
  const overlay = document.querySelector('#dimension-overlay');
  const dimensionLabel = document.querySelector('#dimension-label');
  const keptHost = document.querySelector('#kept-dimensions');
  const keptLines = document.querySelector('#kept-dimension-lines');
  const overflowIndicator = document.querySelector('#dimension-overflow');
  // Where the stylesheet puts the hidden-tags line (card U0 moved it right of the nav cube): read even while it is hidden.
  const indicatorLeft = () => {
    try { const left = parseFloat(globalThis.getComputedStyle?.(overflowIndicator)?.left); return Number.isFinite(left) ? left : 8; } catch { return 8; }
  };
  // The note clears the bottom chrome: the Measure card, else the pill, where they meet its column (card S1).
  const indicatorWidth = stageWidth => Math.min(360, stageWidth * .7);
  function indicatorBottomFor(stageRect) {
    // `bottomCovers()` is main.js's bottomChrome (the Measure card and the pill), the dropdowns' covers too (S1 review 6).
    const covers = bottomCovers()
      .filter(element => element && !element.hidden && typeof element.getBoundingClientRect === 'function').map(element => element.getBoundingClientRect())
      .filter(rect => rect && rect.width > 0 && rect.height > 0);
    const left = stageRect.left + indicatorLeft();
    return noteBottom({left, right: left + indicatorWidth(stageRect.width)}, covers, stageRect.top + stageRect.height);
  }
  const tagNotice = document.querySelector('#measure-tag-notice');
  // Card H1: one solid line each (no casing), the distance line's plain ink end dots (3B, no ticks), and the leader's end:
  // the plain dot for a two-pick tag, the filled snap mark of the pick's kind for a single pick (leader C).
  const overlayLeader = overlay.querySelector('.dimension-leader');
  const overlaySpan = overlay.querySelector('.dimension-span');
  const overlayEnds = ['a', 'b'].map(end => overlay.querySelector(`.dimension-end-${end}`));
  const overlayDot = overlay.querySelector('.dimension-anchor');
  const overlayTagEnd = overlay.querySelector('.dimension-tag-end');
  // Card F3: the switches, the intro, the point marks and the legs.
  const pointControl = document.querySelector('#measure-point-to-point');
  const pointReason = document.querySelector('#measure-point-to-point-reason');
  const legsControl = document.querySelector('#measure-legs');
  const pointMarksHost = document.querySelector('#measure-point-marks');
  const pointMarksSvg = pointMarksHost.querySelector('svg');
  // Card 2.55: the ring on a live single point or vertex pick (no tag), in its own layer above the lit vertex. A page
  // without the layer draws no ring.
  const pickRingHost = document.querySelector('#measure-pick-ring');
  const pickRingMark = pickRingHost?.querySelector?.('.mark-ring') || null;
  const legsHost = overlay.querySelector('.measure-legs');
  const legsSvg = legsHost.querySelector('svg');
  // Leg tags live in their own layer above the dimension line and the legs (card F3 correction 5).
  const legTagsHost = overlay.querySelector('.measure-leg-tags');
  const dimensionSvg = overlay.querySelector('.dimension-lines');

  let payload = null;
  let active = false;
  // Card 2.55: where the ring on a live single point or vertex pick is drawn (overlay px), or null.
  let ringPlaced = null;
  let entities = [];
  let results = [];
  let notes = [];
  let selectedResultId = null;
  let armedSlot = null;
  // Closing Measure finishes the pair: A and B stay shown, and the next plain click after reopening starts a
  // new pair.
  let pairFinished = false;
  let responseMetadata = null;
  let geometrySettings = {};
  const frameState = createReferenceFrame();
  let framePickSlot = null;
  let coordinateMode = 'world';
  let aggregateMode = 'inspect';
  let aggregateRefs = [];
  let aggregateAnswer = null;
  // Card MX3a item 8 (8A): the refs the shown total was computed for. A failed total keeps the last good one, and the
  // refs return to these (the failed click is not added).
  let aggregateGoodRefs = [];
  let descriptors = [];
  let descriptorError = '';
  // Card TX1 item 7: each reference's geometry type, from the descriptors read for it (canonical ref key to type).
  const geometryTypes = new Map();
  const typeKey = entity => JSON.stringify(canonicalRef(entity));
  const rememberTypes = received => { for (const descriptor of received) if (descriptor?.originalRef && descriptor.geometryType) geometryTypes.set(typeKey(descriptor.originalRef), descriptor.geometryType); };
  // The pair's types for the angle gate: read from what the descriptors gave, else asked once for the missing refs. A cut
  // reference (never sent to `references`) and a failed read stay unknown (null). Review m7: the read waits its turn in the
  // service queue (runService), as every other request does, and is skipped once the pick is stale.
  async function pairTypes(pair, stillCurrent = () => true) {
    const missing = pair.filter(entity => !isPointRef(entity) && !onCap(entity) && !geometryTypes.has(typeKey(entity)));
    if (missing.length && payload?.bundleId && geometryClient.supports('references')) {
      try {
        const bundleId = payload.bundleId;
        const answer = await runService(() => geometryClient.request({bundleId, operation: 'references', entities: missing.map(entity => canonicalRef(entity))}), stillCurrent);
        rememberTypes(Array.isArray(answer?.references) ? answer.references : []);
      } catch { /* unknown types keep today's request */ }
    }
    return pair.map(entity => onCap(entity) ? null : geometryTypes.get(typeKey(entity)) || null);
  }
  let localResults = [];
  let frameError = '';
  let geometryEpoch = 0;
  let frameEpoch = 0;
  let descriptorEpoch = 0;
  let aggregateEpoch = 0;
  // Card 2.63: History changes made by a Keep press, or by the walk of its Undo step, are not another route's.
  let keepOwn = 0;
  // Card 2.63 review fix 1: each record's kept state as of the last History change, so another route's change names the
  // records it changed (kept or unkept, or gone), wherever their steps wait in Undo or Redo.
  let keptBefore = new Map();
  function keptChangedIds() {
    const now = new Map(history.records.map(record => [record.id, Boolean(record.kept)]));
    const ids = [...keptBefore].filter(([id, kept]) => now.get(id) !== kept).map(([id]) => id);
    keptBefore = now;
    return ids;
  }
  // Card TX1 item 14: Settings' Kept tags refuses new keeps at its limit.
  const history = createMeasurementHistory(undefined, {keptLimit, onChange: () => {
    onHistoryChange();
    const ids = keptChangedIds();
    if (!keepOwn && ids.length) keepChanged({elsewhere:true, ids});
  }});
  const keptLabelNodes = new Map();
  const historyStatusNodes = new Map();
  const hiddenLabelReasons = new Map();
  let epoch = 0;
  let timer = null;
  // Card L23 (E1A): the in-flight Inspect's abort, and the Retry on offer (setRetryOffer).
  let requestAbort = null;
  let retryOffer = null;
  let serviceTail = Promise.resolve();
  let resettingNative = false;
  let currentSignature = '';
  // Measure tags (card F4 changes 6 and 7). Offsets are viewport percentages from the tag's anchor to its centre, as a
  // pin's labelOffset; the active tag's lasts while that result is shown, a kept tag's while it is kept.
  let activeOffset = null;
  const keptOffsets = new Map();
  const tagPlacements = new Map();
  // Wave 3 visual call 1 (card UX3): while `sidesHeld()` (a view glide runs) the automatic tags keep the side they had when
  // it started (their offsets from their anchors); the side choice runs again on the first frame after.
  let heldSides = null;
  let tagDrag = null;
  let notice = null;
  // Card F3. Point to point: session only, off after every reload, kept across files. The legs switch is a preference
  // (main.js reads and saves it). `resolutions[i]`: the service's resolution of point pick i for the shown answer.
  // `heldB`: B kept while a refused A is picked again. `lastSlot`: the slot the latest pick set.
  let pointToPoint = false;
  let legsOn = false;
  let resolutions = [];
  let heldB = null;
  let lastSlot = null;
  // The legs' axis order: `key` names the chain it was chosen for, `index` the order (null until chosen), `provisional`
  // an X, Y, Z order drawn during a drag until the view settles.
  let legState = {key: null, index: null, counts: null, fallback: false, provisional: false, pending: null};
  let legChoiceFrame = 0;
  let legChoiceReason = null;
  let legsIssue = null;
  let legsDrawn = null;
  const legTimings = [];
  let previewRecord = null;
  // Card MX1: whether Details last said "Assembled distance".
  let detailsExploded = false;
  const READING_TEXT = 'Reading original CAD geometry…';
  // With Measure off the card still shows the last pair; its chips then arm Measure first (review F5).
  const whenActive = run => { if (active || !onActivate) return run(); onActivate(() => { if (active) run(); }); };
  const card = createMeasureCard({doc: document, on:{
    armSlot:slot => whenActive(() => armSlot(slot)),
    removeSlot:slot => whenActive(() => removeSlot(slot)),
    select:id => selectResult(id),
    // Card MX3a item 8: Remove last in a Total mode.
    removeLast:() => removeLastAggregate(),
    keep:() => pressKeep(),
  }});
  // The card's Keep. Card MX3a item 4: in a Total mode Keep saves the total to History (never a tag). Card 2.54: K runs this
  // same function (main.js LAB_ACTIONS keep), so a key and the button make the same change. Card 2.63 (71.1 B): a keep or
  // an unkeep is one Undo step (keepStep); a Total mode's save and a refused keep make none.
  function pressKeep() {
    if (isTotalMode(aggregateMode)) { keepTotal(); return; }
    const kept = activeKeptId();
    if (kept !== null) keepStep(() => unkeep(kept), kept, false);
    else keepStep(() => keepActive(), null, true);
  }
  // Card 2.63: one Keep press (the card's Keep, K, and review fix 3 a tag's pushpin, which runs the same keep): `run` keeps
  // or unkeeps; when record `id` (a new or matched record's for a keep) really became `kept`, the press is one Undo step.
  function keepStep(run, id, kept) {
    const before = new Map(history.records.map(record => [record.id, Boolean(record.kept)]));
    keepOwn += 1;
    let outcome;
    try { outcome = run(); } finally { keepOwn -= 1; }
    const target = id ?? outcome?.record?.id;
    if (outcome?.ok && target !== undefined && before.get(target) !== kept && keptState(target) === kept) keepChanged({id:target, kept});
    return outcome;
  }
  function keepChanged(change) { try { onKeepChange(change); } catch (error) { console.error(error); } }
  // Card 2.61: the mode Measure opens in: the saved one when the service supports it, else Inspect A/B, quietly (the menu's
  // refusal line is for a choice the person makes). The setting is not written here, so the next open tries again.
  function openingMode() {
    let mode = 'inspect';
    try { mode = savedMode(); } catch (error) { console.error(error); }
    return isTotalMode(mode) && geometryClient.supports(mode) ? mode : 'inspect';
  }
  function modeChanged(mode) { try { onModeChange(mode); } catch (error) { console.error(error); } }
  // Card 2.63: a record's kept state (null when it is not in History), and the Undo or Redo of a Keep press setting it back,
  // as Keep and Stop keeping do (the dragged tag place carried) but with no line of their own; a keep the kept limit refuses
  // now says the Keep's own refusal.
  function keptState(id) { const record = history.records.find(item => item.id === id); return record ? Boolean(record.kept) : null; }
  function setKept(id, kept) {
    const record = history.records.find(item => item.id === id);
    if (!record) return {ok:false, reason:'History record is unavailable.'};
    if (Boolean(record.kept) === Boolean(kept)) return {ok:true};
    keepOwn += 1;
    try {
      const outcome = history.keep(id, Boolean(kept));
      if (outcome.ok) { carryOffset(record, Boolean(kept)); if (!kept) keptOffsets.delete(id); }
      else notify(outcome.reason, 'warning');
      render();
      return outcome;
    } finally { keepOwn -= 1; }
  }

  // Card MX3b (O4): Measure's messages carry their kind: 'warning' (a refusal or another Measure notice, yellow), 'error'
  // (a failure, red) or none (a confirmation, the white message).
  const notify = (message, kind) => status?.(message, kind ? {kind} : undefined);
  // Card MX3a item 2 (10B): with nothing chosen the first tile is (the card's order, measureCardModel).
  const selectedResult = () => results.find(result => result.id === selectedResultId) || results.find(result => result.id === firstResultId(results)) || null;
  // Card F3 helpers. Point picks need the service capability; the switch alone is not enough.
  const pointsSupported = () => geometryClient.supports(POINT_CAPABILITY);
  const pointPicks = () => pointToPoint && pointsSupported();
  const pickLabel = ref => referenceLabel(ref, componentName(ref?.partId));
  // Card P1: the chips' tooltip names which occurrence ("Cover occurrence (1 of 2)"); the chip itself shows the part only.
  const pickTitle = ref => referenceLabel(ref, (occurrenceName || componentName)(ref?.partId));
  // The two slots, with B held while a refused A is picked again.
  const slots = () => [entities[0] || null, entities[1] || heldB || null];
  // Card MX3a item 4: a single vertex's or point's X, Y and Z results (in that order), else null; its tag, Copy and Keep
  // take all three.
  const AXIS_IDS = ['x', 'y', 'z'];
  // Review m5 (coordinator ruling): in Local the tag, Copy and Keep read the same local coordinates the card's row shows,
  // labelled local (tagAxes `local`); in World they read the world ones as before.
  const localVertexAxes = () => {
    if (coordinateMode !== 'local') return null;
    const rows = AXIS_IDS.map(id => localResults.find(row => row?.id === id));
    return rows.every(row => row && typeof row.value === 'number' && Number.isFinite(row.value)) ? rows.map(row => ({id:row.id, value:row.value, unit:row.unit || 'mm'})) : null;
  };
  const vertexAxes = (refs = entities, list = results) => refs.length === 1 && isVertexAnswer([refs[0], null], list)
    ? localVertexAxes() || AXIS_IDS.map(id => list.find(result => result.id === id)) : null;
  const vertexLocal = () => Boolean(vertexAxes() && localVertexAxes());
  const axesWords = (axes, local, shownUnits = units(), shownPrecision = precision()) => tagAxes(axes, shownUnits, shownPrecision, {local});
  // A vertex's tag caption for screen readers: the pick, not one axis.
  const vertexCaption = refs => singlePoint(refs) ? 'Point' : 'Vertex';
  // Card MX3a item 4: a total's History result, its words and its Copy text.
  const totalName = mode => MODE_NAMES[mode] || mode;
  const totalResult = () => aggregateAnswer?.result ? {...aggregateAnswer.result, id:aggregateMode, label:totalName(aggregateMode)} : null;
  const resultLabel = (result, refs = entities) => measurementResultLabel(result, refs);
  const singlePoint = refs => refs.length === 1 && isPointRef(refs[0]);
  // Millimetre values in the chosen units and precision: one value, or a point as "x, y, z unit".
  const lengthText = value => formatMeasurement({value, unit:'mm'}, units(), precision()).text;
  // A geometric tolerance keeps its own digits (Auto) in the chosen units (review m3, as Properties).
  const toleranceText = value => formatMeasurement({value, unit:'mm'}, units(), 'auto').text;
  // Kernel noise (a centre at -9.9e-32) reads as 0 through the shared formatter.
  function coordinatesText(point) {
    const parts = point.map(value => formatMeasurement({value, unit:'mm'}, units(), precision()));
    return `${parts.map(part => part.text.replace(` ${part.unit}`, '')).join(', ')} ${parts[0].unit}`;
  }
  // The frame references' tooltips (what each Pick takes; card TX1 keeps them, the kind is not guessable), verb first
  // (item 15, 27 Sep), and names.
  const frameWanted = slot => slot === 'origin' ? pointPicks() ? 'Pick a vertex or a point' : 'Pick a vertex'
    : slot === 'normal' ? 'Pick a planar face' : 'Pick a straight edge';
  const frameRefLabel = ref => referenceLabel(ref, componentName(ref.partId));
  // A committed frame's origin row names the service's resolution for a point origin (card F3 change 4).
  function frameRefText(slot) {
    const resolution = slot === 'origin' ? frameState.current?.originResolution : null;
    if (resolution) return resolutionLabel(resolution, componentName(resolution.entity?.partId));
    const ref = frameState.pending[slot];
    return ref ? frameRefLabel(ref) : '';
  }

  function renderGeometryTools() {
    for (const option of measureMode.options || []) {
      if (option.value !== 'inspect') { option.disabled = !geometryClient.supports(option.value); option.title = option.disabled ? 'Not available from this service' : ''; }
    }
    measureMode.value = aggregateMode;
    renderChoiceButton(modeButton, {name:MODE_NAMES[aggregateMode] || MODE_NAMES.inspect});
    const descriptorsAvailable = geometryClient.supports('references');
    // Descriptors are read for entity picks only (card F3): a point pick's details are under Result Details.
    const entityCount = entities.filter(entity => !isPointRef(entity) && !onCap(entity)).length;
    // Card TX1: only a refusal is written here; the list itself shows what was read.
    descriptorStatus.textContent = !descriptorsAvailable ? 'Reference geometry is not available from this service.'
      : entityCount ? descriptorError : '';
    let nextDescriptor = 0;
    descriptorList.replaceChildren(...entities.map((entity,index) => {
      const row = document.createElement('div');
      if (isPointRef(entity)) {
        row.textContent = `${index ? 'B' : 'A'}: ${referenceLabel(entity,componentName(entity.partId))}`;
        return row;
      }
      if (onCap(entity)) return null;
      const descriptor = descriptors[nextDescriptor++];
      if (!descriptor) return null;
      const ref = descriptor.originalRef || entity;
      // MX3a visual 3 (wave 7 visual 022bdd0, Minor 3): plain words only. The geometry by name (no frame slug), the
      // points and directions that exist, rounded to the display precision (near zero reads 0), no method slugs, and no
      // line for a point or direction the service does not give ("Not an axis-bearing entity").
      const headings = [`${index ? 'B' : 'A'}: ${pickLabel(ref)}`];
      if (descriptor.geometryType) headings.push(`Geometry: ${GEOMETRY_WORDS[descriptor.geometryType] || descriptor.geometryType}`);
      if (descriptor.available === false) headings.push(`Unavailable: ${descriptor.reason || 'Service did not provide original geometry'}`);
      if (typeof descriptor.closed === 'boolean') headings.push(descriptor.closed ? 'Closed edge' : 'Open edge');
      const pointNames = {vertex:'Vertex',start:'Oriented start',end:'Oriented end',midpoint:'Trimmed half-length midpoint',centre:'Supporting circle centre'};
      const shown = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
      for (const [key,label] of Object.entries(pointNames)) {
        const slot = descriptor.points?.[key];
        if (slot?.available === true && shown(slot.value)) headings.push(`${label}: ${coordinatesText(slot.value)}`);
      }
      const axisLabel = descriptor.geometryType === 'line' ? 'Original supporting line (infinite; oriented edge direction)'
        : descriptor.geometryType === 'circle' ? 'Supporting circle axis (infinite)'
          : descriptor.geometryType === 'cylinder' ? 'Supporting cylinder axis (infinite)' : 'Supporting axis (infinite)';
      const direction = values => values.map(value => formatMeasurement({value, unit:''}, units(), precision()).text).join(', ');
      for (const [key,label] of [['axis',axisLabel],['normal','Oriented planar normal']]) {
        const slot = descriptor[key];
        if (slot?.available === true && shown(slot.direction)) headings.push(`${label}: direction ${direction(slot.direction)}${shown(slot.originMm) ? `, through ${coordinatesText(slot.originMm)}` : ''}`);
      }
      // One line per heading (card S1: a line break, never "·"; style.css draws the breaks with pre-line).
      row.textContent = headings.join('\n');
      return row;
    }).filter(Boolean));
    descriptorLabel.hidden = descriptorList.children.length === 0;
    const frameCapability = geometryClient.supports('reference_frame');
    // Card TX1: one row per frame reference, its name, the picked reference and a Pick button (the tooltip names what it
    // takes); the status line under them is a refusal, or item 15's starter and confirmation.
    for (const [slot,button] of Object.entries(frameButtons)) {
      button.disabled = !frameCapability;
      button.setAttribute('aria-pressed',String(framePickSlot === slot));
      button.dataset.tip = frameWanted(slot);
      // Review m11: what each Pick takes, for a screen reader and a touch screen too (no hover there).
      button.setAttribute('aria-description', frameWanted(slot));
      const text = frameRefText(slot);
      if (frameRefs[slot] && frameRefs[slot].textContent !== text) { frameRefs[slot].textContent = text; frameRefs[slot].title = text; }
    }
    frameClear.disabled = !frameState.current && !Object.values(frameState.pending).some(Boolean);
    const localAvailable = geometryClient.supports('inspect_v1') && Boolean(frameState.current);
    const localOption = coordinateControl.querySelector('option[value="local"]');
    localOption.disabled = !localAvailable;
    // Card MX3a item 6 (call 8): the Coordinates menu shows why Local is off, in today's refusal words.
    localOption.title = localAvailable ? '' : LOCAL_REFUSAL;
    coordinateControl.value = coordinateMode;
    renderChoiceButton(coordinateButton, {name:coordinateMode === 'local' ? 'Local' : 'World'});
    // Item 15 (27 Sep, row 13): a first-use line until the frame is valid, then its confirmation; the old "World
    // coordinates" line stays gone.
    const frameLine = frameError || (!frameCapability ? 'Local frame is not available from this service.'
      : frameState.current ? 'Frame set.' : 'Pick an origin, a normal face and an X edge.');
    // Review m12: the live region stays in the tree; an empty one is hidden by CSS (:empty), never by toggling hidden.
    // Review 2 m2: written only when it changes, so a screen reader does not announce the same line on every render.
    if (frameStatus.textContent !== frameLine) frameStatus.textContent = frameLine;
    localHost.replaceChildren();
    if (coordinateMode === 'local') {
      const lines = [];
      const seenDeltas = new Set();
      for (const row of localResults) {
        if (['x','y','z'].includes(row.id) && typeof row.value === 'number' && Number.isFinite(row.value))
          lines.push(`Local ${row.id.toUpperCase()}: ${formatMeasurement(row,units(),precision()).text}`);
        if (Array.isArray(row.deltaMm) && row.deltaMm.length === 3 && row.deltaMm.every(Number.isFinite)) {
          const key = JSON.stringify(row.deltaMm);
          if (!seenDeltas.has(key)) { seenDeltas.add(key); lines.push(`Local witness delta B−A: ${row.deltaMm.map((value,index) => `${'XYZ'[index]} ${formatMeasurement({value,unit:'mm'},units(),precision()).text}`).join(', ')}`); }
        }
      }
      for (const line of lines.length ? lines : ['Local values unavailable for the current references.']) {
        const item = document.createElement('div'); item.textContent = line; localHost.append(item);
      }
    }
  }

  function renderDetails() {
    const result = selectedResult();
    const analyticAngle = result?.id === 'analytic_angle';
    // MX3a review m3 (as Properties' Details, w7fix detailLines): the frame in words only (World for the assembled world
    // frame, Local for the service's local frame; another name is a slug and is left out), no method slugs, and the
    // tolerance through the lab's number format (Auto: at a set number of decimals it would read 0).
    const suppliedFrame = result?.frame || (analyticAngle ? null : responseMetadata?.frame);
    const frameName = typeof suppliedFrame === 'string' ? FRAME_WORDS[suppliedFrame] : !analyticAngle && responseMetadata?.localFrame ? 'Local' : null;
    const tolerance = Number.isFinite(result?.toleranceMm) ? result.toleranceMm : !analyticAngle && Number.isFinite(responseMetadata?.toleranceMm) ? responseMetadata.toleranceMm : null;
    const lines = result ? [
      // Card MX1 (13A): while exploded the value is still the assembled one, and Details says so.
      ...(assembledLine(result, exploded()) ? [ASSEMBLED_LINE] : []),
      // Card TX1: the source by name (no hash); the picks' names are on the card, only a point pick's resolution is here.
      `Source: ${payload?.name || 'Unavailable'}`,
      ...entities.flatMap((entity, index) => isPointRef(entity) ? pointDetails(entity, resolutions[index], index ? 'B' : 'A') : []),
      ...(frameName ? [`Frame: ${frameName}`] : []),
      ...(tolerance !== null ? [`Geometric tolerance: ${toleranceText(tolerance)}`] : []),
      // Card TX1 item 15 (27 Sep, row 22): inside the folded Details these cost nothing.
      precisionLine(precision()),
      EXACT_GEOMETRY_LINE,
      ...legsDetails(),
    ].filter(line => !/: Unavailable$/.test(line)) : [];
    // Card TX1: no result, no lines (the card's Notes say why a result is unavailable); a line with nothing to say
    // ("Method: Unavailable") is left out.
    detailsHost.replaceChildren(...lines.map(line => { const row = document.createElement('div'); row.textContent = line; return row; }));
    detailsLabel.hidden = lines.length === 0;
  }

  // Result Details for a point pick (card F3): the G2 method label, the resolved point, how far the pick moved onto the
  // true geometry and the tolerance, all from the service's resolution (never the sent point).
  function pointDetails(ref, resolution, slot) {
    const lines = [`${slot}: ${pickLabel(ref)}`, `${slot} method: ${METHOD_LABELS[resolution?.snap || ref.snap] || 'Unavailable'}`];
    const point = resolvedPoint(resolution);
    if (!point) return [...lines, `${slot} resolved point: waiting for the service`];
    lines.push(`${slot} resolved point: ${coordinatesText(point)}`);
    const moved = movedText(resolution, lengthText);
    if (moved) lines.push(`${slot}: ${moved}`);
    if (Number.isFinite(resolution.toleranceMm)) lines.push(`${slot} tolerance: ${toleranceText(resolution.toleranceMm)}`);
    return lines;
  }

  // The legs' line in Result Details: which axes they use, while the legs are on. Card MX3a item 1 (group 8): the service's
  // "equally close pairs" note is dropped with the other explanations.
  function legsDetails() {
    // Card MX1: the legs hide while exploded, so their line goes too (the switch stays on).
    if (!legsOn || exploded() || entities.length !== 2 || !results.some(result => result.id === 'minimum_distance')) return [];
    const legs = currentLegs();
    if (!legs) return [];
    const axes = legs.frame === 'local' ? 'the local frame axes' : 'world axes';
    const state = legs.ok ? `X, Y, Z legs: ${axes}, order ${LEG_ORDERS[legState.index ?? 0].map(axis => LEG_NAMES[axis]).join(', ')}.`
      : legs.reason === 'mismatch' ? `X, Y, Z legs not drawn: they do not match the service's ${legs.frame === 'local' ? 'local' : 'world'} deltas.`
        : `X, Y, Z legs not drawn: the service gave no ${legs.frame === 'local' ? 'local' : 'world'} deltas.`;
    return [state];
  }

  function renderHistory() {
    const records = history.records;
    historyCount.textContent = `${records.length}/${MEASUREMENT_HISTORY_LIMIT}`;
    clearHistoryButton.disabled = records.length === 0;
    historyStatusNodes.clear();
    historyList.replaceChildren(...records.map(record => {
      const row = document.createElement('div');
      row.className = 'history-record';
      const value = document.createElement('div');
      value.textContent = historyValueText(record);
      const refs = document.createElement('div');
      // Review m4: a total has no A and B: its row lists its edges or faces by name.
      refs.textContent = isTotalMode(record.result?.id) ? record.entities.map(entity => tagPickName(entity) || pickLabel(entity)).join(', ')
        : record.entities.map((entity, index) => `${index ? 'B' : 'A'}: ${pickLabel(entity)}`).join('   ');
      // MX3a visual 4 (wave 7 visual 022bdd0, Minor 4): only the provenance values that exist; no line when none does.
      const provenance = document.createElement('div');
      // Review m3: the frame in words, no method slug, the tolerance in the lab's number format.
      const frameText = typeof record.frame === 'string' ? FRAME_WORDS[record.frame] : '';
      provenance.textContent = [frameText && `Frame: ${frameText}`, Number.isFinite(record.toleranceMm) && `Geometric tolerance: ${toleranceText(record.toleranceMm)}`].filter(Boolean).join(', ');
      provenance.hidden = !provenance.textContent;
      const labelStatus = document.createElement('div');
      labelStatus.className = 'history-label-status';
      labelStatus.hidden = !record.kept || !hiddenLabelReasons.has(record.id);
      labelStatus.textContent = labelStatus.hidden ? '' : hiddenTagLine(hiddenLabelReasons.get(record.id));
      historyStatusNodes.set(record.id,labelStatus);
      const actions = document.createElement('div');
      const keep = document.createElement('button'); keep.type = 'button'; keep.className = 'btn btn-ghost';
      keep.textContent = record.kept ? 'Stop keeping' : 'Keep'; // Card TX1: the Measure card's words (no "overlay")
      keep.addEventListener('click', () => { const outcome = history.keep(record.id, !record.kept); if (!outcome.ok) notify(outcome.reason, 'warning'); else carryOffset(record, !record.kept); render(); });
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn btn-ghost'; remove.textContent = 'Remove';
      remove.addEventListener('click', () => { history.remove(record.id); hiddenLabelReasons.delete(record.id); setPreviewRecord(null, false); onHistoryPreview?.(null); render(); });
      // Card MX3a item 4 (3A): a total is never kept on the model, so its row has no Keep.
      if (isTotalMode(record.result?.id)) actions.append(remove);
      else actions.append(keep, remove);
      row.append(value, refs, provenance, labelStatus, actions);
      const preview = () => {
        history.setPreview(record.id);
        // Review m11 (coordinator ruling): a vertex's (or a total's) preview reads its row's value, not one axis.
        const what = Array.isArray(record.axes) || isTotalMode(record.result?.id) ? historyValueText(record) : resultLabel(record.result, record.entities);
        historyPreview.textContent = `Preview: ${record.entities.map(pickLabel).join('   ')}, ${what}`;
        historyPreview.hidden = false;
        setPreviewRecord(record);
        onHistoryPreview?.(record);
      };
      const endPreview = () => { history.setPreview(null); historyPreview.hidden = true; setPreviewRecord(null); onHistoryPreview?.(null); };
      row.addEventListener('mouseenter', preview);
      row.addEventListener('mouseleave', endPreview);
      row.addEventListener('focusin', preview);
      row.addEventListener('focusout', event => { if (!row.contains?.(event.relatedTarget)) endPreview(); });
      // Card MX2: a click on the row (not its buttons) or Enter on it restores its cut.
      if (record.cut) {
        row.tabIndex = 0;
        row.title = 'Restore the section it was measured on';
        const restore = event => { if (event?.target?.closest?.('button')) return; onHistoryRestore?.(record); };
        row.addEventListener('click', restore);
        row.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target === row) { event.preventDefault?.(); restore(event); } });
      }
      return row;
    }));
  }

  // A History row's value (card MX3a item 4): "Bounded minimum distance, 36.05 mm"; a vertex's three coordinates,
  // "X -15, Y 17.5, Z 5 mm"; a total, "Total edge length 34.56 mm, 3 edges" (the clickable's words, final/mx3-36 to 38).
  function historyValueText(record) {
    const formatted = formatMeasurement(record.result, units(), precision()).text;
    if (isTotalMode(record.result?.id)) return `${totalName(record.result.id)} ${formatted}, ${totalCount(record.result.id, record.entities?.length || 0)}`;
    if (Array.isArray(record.axes) && record.axes.length === 3) return axesWords(record.axes, record.coordinates === 'local').label;
    return `${resultLabel(record.result, record.entities)}, ${formatted}`;
  }

  function invalidateRequest() {
    epoch += 1;
    currentSignature = '';
    clearTimeout(timer);
    timer = null;
    // Card L23 (E1A): the request in flight for the old picks is cancelled, and a Retry offered for them goes.
    requestAbort?.abort();
    requestAbort = null;
    setRetryOffer(null);
  }
  // Card L23 (E1A, C9): after the quiet retries the lab's "unavailable" tier: D11's words for a 429, 503 or 504 (a request
  // that never reached the service keeps the lab's own "Could not inspect selection: …"), in their colour, with Retry held
  // for Retry-After.
  function setRetryOffer(offer) {
    if (retryOffer === offer) return;
    retryOffer = offer;
    if (onRetry) onRetry(offer);
    else if (offer) notify(offer.text, offer.kind);
  }
  function offerRetry(error) {
    const text = BUSY_WORDS[error.status] ? error.message : `Could not inspect selection: ${error.message}`;
    setRetryOffer({text, kind: error.kind || 'error', status: error.status, readyAt: Date.now() + (Number(error.retryAfterMs) || 0), retry: () => scheduleInspect()});
  }

  function runService(work, stillCurrent) {
    const queued = serviceTail.then(() => stillCurrent() ? work() : null);
    serviceTail = queued.then(() => {}, () => {});
    return queued;
  }

  function resetNativeSelection() {
    if (externalPicking || !active || resettingNative) return;
    resettingNative = true;
    display.setTool('select', false);
    display.setTool('select', true);
    resettingNative = false;
  }

  // The switches (card F3): Point to point is disabled with its reason when the service cannot resolve points; while
  // it is on, the intro and the selection line say so, so the mode is never hidden.
  function renderSwitches() {
    const supported = pointsSupported();
    pointControl.checked = pointPicks();
    pointControl.disabled = !supported;
    pointControl.title = supported ? '' : POINT_GATE_REASON;
    pointControl.setAttribute('aria-description', supported ? '' : POINT_GATE_REASON);
    pointReason.hidden = supported;
    pointReason.textContent = POINT_GATE_REASON;
    legsControl.checked = legsOn;
  }

  // The selection line (card F3) is the Measure card's screen-reader line now (card U3): the chips show the picks. While
  // the service reads the picks, the card's quiet status line says so.
  function setSelectionText(text) {
    selectionText.textContent = text;
    selectionText.title = text;
    card.setStatus(text === READING_TEXT ? text : '');
  }

  function selectionLine() {
    const [a, b] = slots();
    const picks = [['A', a], ['B', b]].filter(([, entity]) => entity).map(([slot, entity]) => `${slot}: ${pickLabel(entity)}`).join('   ');
    if (pointPicks()) return picks ? `Point to point   ${picks}` : 'Point to point. Pick a point for A.';
    return picks || 'Select an original vertex, edge or face.';
  }

  // `keepPreview` (card MX2): a History preview that restored its cut is not ended by the clear that cut change causes.
  function render({keepPreview = false} = {}) {
    if (!keepPreview && history.preview) { history.setPreview(null); historyPreview.hidden = true; setPreviewRecord(null, false); onHistoryPreview?.(null); }
    // Card MX3a item 1 (1A, group 8): the card has no Notes, so notes alone never show it.
    strip.hidden = !active && entities.length === 0 && !heldB && results.length === 0;
    renderSwitches();
    setSelectionText(selectionLine());
    renderCard();
    // Card MX3a item 4: in a Total mode Copy acts on the total.
    copyButton.disabled = isTotalMode(aggregateMode) ? !totalResult() : !selectedResult();
    // MX3a visual 10 (wave 7 visual 022bdd0, Minor 10): Save result is off while the shown result is the newest record.
    const saved = savedAlready();
    saveButton.disabled = (isTotalMode(aggregateMode) ? !totalResult() : !selectedResult()) || saved;
    // Card TX1 item 15 (27 Sep, row 60): the cause is out of sight, so the full History says so.
    saveButton.title = history.full ? historyFullReason() : saved ? ALREADY_SAVED : '';
    renderGeometryTools();
    renderDetails();
    updateAnnotation();
    renderHistory();
    onSelectionChange?.();
  }

  // The Measure card (card U3): chips, the quiet line, the deltas and the legs switch, Copy, Keep and Clear.
  function renderCard() {
    const [a, b] = slots();
    card.render(measureCardModel({slots:[a, b], labels:[a ? pickLabel(a) : '', b ? pickLabel(b) : ''], titles:[a ? pickTitle(a) : '', b ? pickTitle(b) : ''], armedSlot, pointPicks:pointPicks(),
      results, selectedId:selectedResult()?.id || null, units:units(), precision:precision(), coordinateMode, legsOn, localResults,
      point:singlePoint(entities), keptId:activeKeptId(), mode:aggregateMode,
      total:isTotalMode(aggregateMode) ? {result:totalResult(), count:aggregateGoodRefs.length} : null}));
  }

  // The kept History record for the shown result, or null: the card's Keep then reads Kept, and a press stops keeping it.
  function activeKeptId() {
    const result = selectedResult();
    if (!result) return null;
    return history.records.find(record => record.kept && sameMeasurement(record, currentMeasurement()))?.id ?? null;
  }

  // A tile (or the sr-only chooser) picks the shown result (card MX3a item 2): the one the tag, Copy, Keep and Save act on.
  function selectResult(id) {
    const result = results.find(item => item.id === id);
    if (!result) return false;
    selectedResultId = result.id;
    render();
    return true;
  }

  // The card's clear × (card U3). Clearing B keeps A; clearing A keeps B in slot B (held, as after a refused A) until A is
  // picked again.
  function removeSlot(slot) {
    const [a, b] = slots();
    if (!active && !a && !b) return false;
    if (slot === 'B' && b) {
      invalidateRequest();
      entities = a ? [a] : []; heldB = null; armedSlot = null; lastSlot = null; pairFinished = false;
      if (entities.length) { scheduleInspect(); requestDescriptors(); } else clear();
      return true;
    }
    if (slot === 'A' && a) {
      invalidateRequest();
      results = []; localResults = []; responseMetadata = null; selectedResultId = null; resolutions = []; notes = [];
      entities = []; heldB = b; armedSlot = null; lastSlot = null; pairFinished = false;
      requestDescriptors();
      if (!b) clear();
      else render();
      return true;
    }
    return false;
  }

  function nativeEntity(shape) {
    const entity = shape ? parseEntityPath(shape.backendId) : null;
    return entity ? {...entity,generation:payload?.generation} : null;
  }

  function reconcileNativeSelection(clicked) {
    const native = [...viewer.cadTools.selectObject.selectedShapes];
    const desired = new Set(entities.map(entityKey));
    const candidates = [...native];
    if (clicked && !candidates.some(shape => shape.equals(clicked))) candidates.push(clicked);
    for (const shape of native) {
      if (!desired.has(entityKey(nativeEntity(shape)))) shape.clearHighlights();
    }
    const selectedShapes = [];
    for (const entity of entities) {
      const shape = candidates.find(candidate => entityKey(nativeEntity(candidate)) === entityKey(entity));
      if (!shape) continue;
      if (!native.some(candidate => candidate.equals(shape))) shape.toggleSelection();
      selectedShapes.push(shape);
    }
    viewer.cadTools.selectObject.selectedShapes = selectedShapes;
  }

  async function loadCapabilities() {
    const ticket = ++geometryEpoch;
    await geometryClient.loadCapabilities();
    if (ticket !== geometryEpoch) return;
    // Card 2.61 fix round: Measure opened before the service answered opens in Inspect A/B; the answer puts it on the saved
    // mode while it is still on Inspect with nothing picked or armed.
    if (active && aggregateMode === 'inspect' && !entities.length && !heldB && !armedSlot && !framePickSlot) followSavedMode();
    render();
    requestDescriptors();
  }

  function setCapabilities(health) {
    geometryEpoch += 1;
    geometryClient.setCapabilities(health);
    render();
    requestDescriptors();
  }

  async function requestDescriptors() {
    const ticket = ++descriptorEpoch;
    descriptors = [];
    descriptorError = '';
    // Point picks never go to `references` (card F3): descriptors are read for the entity picks only.
    // Nor cut surface picks (card MX2): `references` refuses cap references (G5).
    const entityRefs = entities.filter(entity => !isPointRef(entity) && !onCap(entity));
    if (!payload?.bundleId || !entityRefs.length || !geometryClient.supports('references')) { render(); return; }
    const refs = entityRefs.map(entity => canonicalRef(entity));
    const bundleId = payload.bundleId;
    try {
      const answer = await runService(() => geometryClient.request({bundleId,operation:'references',entities:refs}),
        () => ticket === descriptorEpoch && bundleId === payload?.bundleId && active);
      if (!answer) return;
      if (ticket !== descriptorEpoch || bundleId !== payload?.bundleId) return;
      const received = Array.isArray(answer.references) ? answer.references : [];
      if (received.length !== refs.length || received.some((descriptor,index) =>
        JSON.stringify(canonicalRef(descriptor.originalRef)) !== JSON.stringify(refs[index]))) {
        descriptorError = 'Reference descriptors did not match the requested order.';
      } else { descriptors = received; rememberTypes(received); }
    } catch (error) {
      if (ticket !== descriptorEpoch) return;
      descriptorError = `Reference geometry unavailable: ${error.message}`;
    }
    render();
  }

  async function requestFrame() {
    const refs = frameState.frameRefs;
    const ticket = ++frameEpoch;
    if (!refs || !payload?.bundleId || !geometryClient.supports('reference_frame')) return;
    const bundleId = payload.bundleId;
    frameError = 'Checking original reference frame…';
    render();
    try {
      const answer = await runService(() => geometryClient.request({bundleId,operation:'reference_frame',frameRefs:refs}),
        () => ticket === frameEpoch && bundleId === payload?.bundleId && active);
      if (!answer) return;
      if (ticket !== frameEpoch || bundleId !== payload?.bundleId) return;
      if (!frameState.commit(answer.frame,refs)) throw new Error('Service returned an invalid frame.');
      frameError = '';
      invalidateRequest();
      if (coordinateMode === 'local' && entities.length) scheduleInspect();
    } catch (error) {
      if (ticket !== frameEpoch) return;
      // MX3a visual 2: "Last valid frame retained." only when there is one.
      frameError = `Frame unavailable: ${String(error.message).replace(/\.$/, '')}.${frameState.current ? ' Last valid frame retained.' : ''}`;
    }
    render();
  }

  function armFrameSlot(slot) {
    if (!active || !geometryClient.supports('reference_frame') || !Object.hasOwn(frameButtons,slot)) return false;
    if (aggregateMode !== 'inspect') setAggregateMode('inspect');
    armedSlot = null;
    framePickSlot = framePickSlot === slot ? null : slot;
    render();
    return true;
  }

  // MX3a visual 2 (wave 7 visual 022bdd0, Minor 2) and review m12 (coordinator ruling): X direction takes a straight
  // edge only and Normal a planar face only, refused at the click in plain words. The reference's type is what the
  // descriptors gave, else read once through the queue; an unknown type (no references service, a failed read) is sent
  // as before and the service answers. The service's types (server/inspection.py describe): an edge is a line, circle or
  // curve; a face a plane, cylinder or surface.
  const FRAME_GATES = Object.freeze({
    xDirection: {kind:'edge', refused:type => type === 'circle' || type === 'curve', reason:'X direction needs a straight edge.'},
    normal: {kind:'face', refused:type => type === 'cylinder' || type === 'surface', reason:'Normal needs a planar face.'},
  });
  function pickFrameEntity(entity) {
    if (!active || !framePickSlot) return false;
    const slot = framePickSlot, gate = FRAME_GATES[slot];
    if (gate && entity?.kind === gate.kind && !onCap(entity) && geometryClient.supports('references')) {
      const known = geometryTypes.get(typeKey(entity));
      if (gate.refused(known)) { notify(gate.reason, 'warning'); return false; }
      if (!known) {
        // The pick waits for its type in its own slot: arming the next slot meanwhile does not lose it; a newer pick for
        // the same slot, Clear frame or a new model does.
        const token = {};
        gatePending[slot] = token;
        pairTypes([entity], () => active && gatePending[slot] === token).then(([type]) => {
          if (!active || gatePending[slot] !== token) return;
          delete gatePending[slot];
          if (gate.refused(type)) { notify(gate.reason, 'warning'); return; }
          setFrameEntity(entity, slot);
        });
        return true;
      }
    }
    delete gatePending[slot];
    return setFrameEntity(entity, slot);
  }
  const gatePending = {};
  const dropGatePending = () => { for (const key of Object.keys(gatePending)) delete gatePending[key]; };

  function setFrameEntity(entity, slot = framePickSlot) {
    // With Point to point on, the origin takes an exact point too; a spot on an edge or face is refused (card F3 change 4).
    const points = slot === 'origin' && pointPicks();
    if (!frameState.setRef(slot,entity,{pointToPoint:points})) {
      notify(points ? ORIGIN_NOTICE : `Pick a ${ {origin:'vertex',normal:'face',xDirection:'edge'}[slot] } for this frame reference.`, 'warning');
      return false;
    }
    if (framePickSlot === slot) framePickSlot = null;
    frameError = '';
    frameEpoch += 1;
    invalidateRequest();
    if (frameState.frameRefs) requestFrame();
    else render();
    return true;
  }

  function clearFrame() {
    frameEpoch += 1; dropGatePending();
    frameState.clear(); framePickSlot = null; frameError = ''; localResults = [];
    coordinateMode = 'world';
    invalidateRequest();
    render();
  }

  function setCoordinateMode(next) {
    if (next === 'local' && (!geometryClient.supports('inspect_v1') || !frameState.current)) { notify(LOCAL_REFUSAL, 'warning'); render(); return false; }
    if (!['world','local'].includes(next) || next === coordinateMode) return false;
    coordinateMode = next;
    localResults = [];
    if (active && entities.length) scheduleInspect();
    else { invalidateRequest(); render(); }
    return true;
  }

  function setAggregateMode(next) {
    if (!['inspect','aggregate_length','aggregate_area'].includes(next) || (next !== 'inspect' && !geometryClient.supports(next))) { notify('Aggregate operation is unavailable from this service.', 'warning'); render(); return false; }
    putMode(next);
    render();
    // Card 2.61 (B9-16): the person's choice on the card is the saved mode.
    modeChanged(next);
    return true;
  }
  function putMode(next) {
    framePickSlot = null; armedSlot = null;
    aggregateMode = next;
    aggregateRefs = []; aggregateAnswer = null; aggregateGoodRefs = [];
    aggregateEpoch += 1;
  }
  // Card 2.61: with Measure on, the card takes the saved mode now, as an open does (a host's push of the setting, L22):
  // quietly, telling nothing back. The same mode leaves the card and its picks as they are. Fix round: a card holding a
  // total's picks, an armed slot or a frame pick keeps them; the saved mode applies at the next open.
  function followSavedMode() {
    if (!active || totalHeld() || armedSlot || framePickSlot) return false;
    const next = openingMode();
    if (next === aggregateMode) return false;
    putMode(next);
    render();
    return true;
  }

  // Card MX3a item 8 (8A): the total for the current refs. The last good total stays on the card while asking; a failure
  // keeps it, says why once, and puts the refs back to the ones it was computed for (the failed click is not added).
  async function requestAggregate() {
    const ticket = ++aggregateEpoch;
    if (aggregateMode === 'inspect' || !aggregateRefs.length) { aggregateAnswer = null; aggregateGoodRefs = []; render(); return; }
    const operation = aggregateMode, refs = uniqueOriginalRefs(aggregateRefs), bundleId = payload?.bundleId;
    render();
    try {
      const answer = await runService(() => geometryClient.request({bundleId,operation,entities:refs}),
        () => ticket === aggregateEpoch && bundleId === payload?.bundleId && operation === aggregateMode && active);
      if (!answer) return;
      if (ticket !== aggregateEpoch || bundleId !== payload?.bundleId || operation !== aggregateMode) return;
      if (answer.result?.available !== true || typeof answer.result.value !== 'number' || !Number.isFinite(answer.result.value)) throw new Error(answer.result?.reason || 'Aggregate result unavailable.');
      aggregateAnswer = answer;
      aggregateGoodRefs = structuredClone(refs);
    } catch (error) {
      if (ticket !== aggregateEpoch) return;
      aggregateRefs = structuredClone(aggregateGoodRefs);
      notify(`Aggregate unavailable: ${error.message}`, 'error');
    }
    render();
  }

  // A click in a Total mode adds its edge or face; one already in the total adds nothing (silently).
  function pickAggregateEntity(entity) {
    if (!active || aggregateMode === 'inspect' || !geometryClient.supports(aggregateMode)) return false;
    const ref = canonicalRef(entity);
    const kind = aggregateMode === 'aggregate_area' ? 'face' : 'edge';
    if (!ref || ref.kind !== kind || ref.generation !== payload?.bundleId) { notify(`Pick an original ${kind} for this total.`, 'warning'); return false; }
    const next = uniqueOriginalRefs([...aggregateRefs,ref]);
    if (next.length === aggregateRefs.length) return true;
    if (next.length > 64) { notify('Select at most 64 unique original references.', 'warning'); return false; }
    aggregateRefs = next;
    requestAggregate();
    return true;
  }

  // Remove last (card MX3a item 8, call 4): the most recently added ref goes and the service is asked again.
  function removeLastAggregate() {
    if (aggregateMode === 'inspect' || !aggregateRefs.length) return false;
    aggregateRefs = aggregateRefs.slice(0, -1);
    requestAggregate();
    return true;
  }

  function clearAggregate() { aggregateEpoch += 1; aggregateRefs = []; aggregateAnswer = null; aggregateGoodRefs = []; render(); }
  // Card 2.61 (B9-14): a Total mode holds something to clear while it has picks or a total (a pick still being asked
  // included); an empty Total mode is no pending pick, so Escape goes on down the ladder.
  const totalHeld = () => isTotalMode(aggregateMode) && Boolean(aggregateRefs.length || aggregateAnswer);

  function scheduleInspect() {
    invalidateRequest();
    results = [];
    notes = [];
    localResults = [];
    responseMetadata = null;
    selectedResultId = null;
    resolutions = [];
    render();
    if (!active || !payload?.bundleId || entities.length === 0) return;
    const frameRefs = coordinateMode === 'local' ? frameState.current?.frameRefs || null : null;
    const useV1 = geometryClient.supports('inspect_v1');
    currentSignature = measurementRequestSignature({bundleId: payload.bundleId, generation: payload.generation, entities, frameRefs,
      settings:{...geometrySettings,coordinateMode,contractVersion:useV1 ? 1 : 0}});
    const ticket = {epoch, signature: currentSignature};
    timer = setTimeout(async () => {
      setSelectionText(READING_TEXT);
      const abort = requestAbort = new AbortController();
      try {
        const reply = await runService(async () => {
          // Point picks go on the wire in their exact shape (G2): inspect is where they are accepted.
          const answer = await geometry.measure({bundleId: payload.bundleId, generation: payload.generation, operation:'inspect',
            // Cut surface picks (card MX2, G5 cap references) go in their canonical shape: their `cut` stays here.
            entities: entities.map(entity => canonicalRef(entity, {points:true, caps:geometryClient.supports(SECTION_PROFILE)}) || entity),
            ...(useV1 ? {contractVersion:1} : {}), ...(frameRefs ? {frameRefs} : {})}, {signal: abort.signal}); // Card L23: cancelled with its picks
          return {answer};
        }, () => measurementTokenIsCurrent(ticket,{epoch,signature:currentSignature}) && active);
        if (!reply) return;
        const {answer} = reply;
        if (!measurementTokenIsCurrent(ticket, {epoch, signature: currentSignature}) || !active) return;
        if (!answer.ok) throw Object.assign(new Error(answer.error || 'Inspection unavailable'), {code:answer.code, reason:answer.reason, entity:answer.entity,
          status:answer.status, retryAfterMs:answer.retryAfterMs, kind:answer.kind}); // Card L23: a busy answer's status, wait and colour
        results = withPairWitness(Array.isArray(answer.results) ? answer.results.filter(result => typeof result.value === 'number' && Number.isFinite(result.value)) : [], entities);
        // Each point pick's resolution: the resolved point, its method, how far it moved, the tolerance (G2).
        resolutions = entities.map((entity, index) => isPointRef(entity) && Array.isArray(answer.entities) && answer.entities.length === entities.length
          ? answer.entities[index]?.resolution || null : null);
        // A point has no direction: no angle request, and the service's note says why (card F3). Nor has a vertex (card
        // P1): its pair is not sent either. With the analytic service, a legacy angle from inspect never shows.
        const analyticAngleService = entities.length === 2 && geometryClient.supports('angle_v1') && !entities.some(isPointRef);
        // Card TX1 item 7: only a pair whose geometry types the service answers asks for an angle (no 422 for a cylinder
        // and a plane, a cut face and a curved face).
        const angleKinds = analyticAngleService && angleRequestable(entities);
        if (analyticAngleService) results = results.filter(result => !['deg','°'].includes(result.unit));
        notes = Array.isArray(answer.notes) ? [...answer.notes] : answer.notes ? [answer.notes] : [];
        if (answer.angleConvention) notes.push(answer.angleConvention);
        const NO_RESULT = 'No available numeric result was returned.';
        // Card MX3a item 1: with the card's Notes gone, a no-result says so on the notice line. Card MX3b: red, posted once per
        // answer (here, below when the angle gate closes, or when the angle fails with nothing else).
        if (!results.length && !angleKinds) notes.push(NO_RESULT);
        let noResultPosted = false;
        const postNoResult = () => { if (noResultPosted) return; noResultPosted = true; notify(NO_RESULT, 'error'); };
        if (!results.length && !angleKinds) postNoResult();
        responseMetadata = {frame:typeof answer.frame === 'string' ? answer.frame : null,
          localFrame:answer.frame && typeof answer.frame === 'object' ? answer.frame : null,
          method:answer.method, toleranceMm:answer.toleranceMm};
        localResults = frameRefs && Array.isArray(answer.local?.results) ? answer.local.results : [];
        // Card MX3a item 2 (10B): a new answer chooses the first tile; no kind is remembered.
        selectedResultId = firstResultId(results);
        render();
        // Review m7: the distance is drawn first; the pair's types (for the angle gate) come after, through the queue.
        const types = angleKinds ? await pairTypes(entities, () => measurementTokenIsCurrent(ticket, {epoch, signature: currentSignature}) && active) : [];
        if (!measurementTokenIsCurrent(ticket, {epoch, signature: currentSignature}) || !active) return;
        const analyticAngleEnabled = angleKinds && angleRequestable(entities, types);
        if (angleKinds && !analyticAngleEnabled && !results.length) { notes.push(NO_RESULT); render(); }
        if (angleKinds && !analyticAngleEnabled && !results.length) postNoResult(); // Card MX3b
        if (analyticAngleEnabled) {
          try {
            const angle = await runService(() => geometryClient.request({bundleId:payload.bundleId,operation:'angle',entities}),
              () => measurementTokenIsCurrent(ticket,{epoch,signature:currentSignature}) && active);
            if (!angle) return;
            if (!measurementTokenIsCurrent(ticket,{epoch,signature:currentSignature}) || !active) return;
            const value = angle.value ?? angle.result?.value;
            const unit = angle.unit || angle.result?.unit;
            const method = angle.method || angle.result?.method;
            if (typeof value !== 'number' || !Number.isFinite(value) || !['deg','°'].includes(unit) || method !== 'acute-analytic')
              throw new Error('Service did not supply a valid acute analytic angle.');
            const toleranceMm = angle.tolerance?.cadLinearMm;
            results = withPairWitness([...results,{id:'analytic_angle',label:'Acute analytic angle',value,unit,method,
              ...(typeof angle.frame === 'string' ? {frame:angle.frame} : {}),
              ...(Number.isFinite(toleranceMm) ? {toleranceMm} : {})}], entities);
            notes.push('Analytic angle uses the acute convention.');
            render();
          } catch (error) {
            if (!measurementTokenIsCurrent(ticket,{epoch,signature:currentSignature})) return;
            notes.push(`Analytic angle unavailable: ${error.message}`);
            render();
            if (!results.length) postNoResult(); // MX3b review m3: a failed angle with nothing else is the red no-result
          }
        }
      } catch (error) {
        if (!measurementTokenIsCurrent(ticket, {epoch, signature: currentSignature})) return;
        const refusal = pointRefusal(error, entities, lastSlot);
        if (refusal) { dropPick(refusal); return; }
        results = [];
        notes = [error.message];
        render();
        if (error.code === 'busy') { offerRetry(error); return; } // Card L23 (E1A): the words with Retry
        // Card 2.35 (6.2 A, M3B, PK3 A): a ruled refusal from the host's service reads plainly, in its own colour.
        const ruled = ruledRefusal(error);
        if (ruled?.kind === 'warning') notify(ruled.text, 'warning');
        else notify(ruled ? ruled.text : `Could not inspect selection: ${error.message}`, 'error');
      }
    }, DEBOUNCE_MS);
  }

  // A refused point pick (card F3, G2 errors): the service's text goes on the notice line, that pick is dropped and the
  // other stays. Beyond tolerance also re-arms the dropped slot. A dropped A leaves B in slot B (held) until A is
  // picked again; a remaining A is inspected on its own.
  function dropPick({slot, rearm, message}) {
    const [a, b] = [entities[0] || null, entities[1] || heldB || null];
    invalidateRequest();
    results = []; localResults = []; responseMetadata = null; selectedResultId = null; resolutions = [];
    notes = [message];
    pairFinished = false;
    if (slot === 'A') { entities = []; heldB = b; }
    else { entities = a ? [a] : []; heldB = null; }
    armedSlot = rearm ? slot : null;
    lastSlot = null;
    notify(message, 'warning');
    requestDescriptors();
    if (entities.length) scheduleInspect();
    else render();
  }

  function clear({native = true, keepPreview = false} = {}) {
    invalidateRequest();
    pairFinished = false;
    entities = [];
    heldB = null; resolutions = []; lastSlot = null;
    results = [];
    notes = [];
    selectedResultId = null;
    responseMetadata = null;
    armedSlot = null;
    framePickSlot = null;
    descriptors = []; descriptorError = ''; localResults = [];
    descriptorEpoch += 1;
    aggregateEpoch += 1; aggregateRefs = []; aggregateAnswer = null; aggregateGoodRefs = [];
    if (native) resetNativeSelection();
    render({keepPreview});
  }

  // The cut changed (card MX2, 14A and gap 16): the shown result, if a pick of it is on a cut surface of another cut,
  // clears (kept results stay in History and keep their cut); kept tags follow the new cut.
  function cutChanged() {
    const current = currentCut();
    const stale = [...entities, heldB].some(entity => entity && onCap(entity) && cutsDiffer(entity.cut, current));
    // One rule for every clear (coordinator, 26 Sep; MX2 review 3): the unkept result goes to History first, with its cut.
    if (stale) { recordUnkept({quiet:true}); clear({keepPreview:true}); }
    else updateAnnotation();
    return stale;
  }

  function setActive(next) {
    const value = Boolean(next);
    if (active === value) return;
    active = value;
    invalidateRequest();
    if (active) {
      // Card 2.61 (R1 6A, B9-16): Measure opens in the saved mode (openingMode); a mode it no longer shows drops its picks.
      const opening = openingMode();
      if (opening !== aggregateMode) putMode(opening);
      if (!externalPicking) display.setTool('select', true);
      if (entities.length && !results.length && !notes.length) scheduleInspect();
      if (entities.length && geometryClient.supports('references')) requestDescriptors();
    } else {
      frameEpoch += 1; descriptorEpoch += 1; aggregateEpoch += 1;
      if (frameError.startsWith('Checking')) frameError = frameState.current
        ? 'Frame change cancelled. Last valid frame retained.' : 'Frame change cancelled. Pick a reference to retry.';
      armedSlot = null;
      framePickSlot = null;
      pairFinished = entities.length > 0;
      // Leaving Measure ends total length or area picking, so no pick stays armed in a closed tool. Card 2.61 (R1 6A): the
      // mode stays; the next open reads the saved one.
      aggregateRefs = []; aggregateAnswer = null; aggregateGoodRefs = [];
      resettingNative = true;
      if (!externalPicking) display.setTool('select', false);
      resettingNative = false;
    }
    render();
  }

  function snapshot() {
    return structuredClone({
      bundleId: payload?.bundleId || null,
      generation: payload?.generation || null,
      entities,
      results,
      notes,
      selectedResultId,
      responseMetadata,
      armedSlot,
      frameState:frameState.snapshot(),
      coordinateMode,
      localResults,
      aggregateMode,
      aggregateRefs,
      aggregateAnswer,
      // MX3a review m7: the refs the shown total covers (a pending click is in aggregateRefs only).
      aggregateGoodRefs,
      resolutions,
      heldB,
    });
  }

  function restore(saved) {
    invalidateRequest();
    if (!saved || saved.bundleId !== (payload?.bundleId || null) || saved.generation !== (payload?.generation || null)) return false;
    entities = structuredClone(saved.entities || []);
    // Snapshots from before card F3 have no resolutions and no held B.
    resolutions = structuredClone(Array.isArray(saved.resolutions) ? saved.resolutions : []);
    heldB = saved.heldB ? structuredClone(saved.heldB) : null;
    lastSlot = null;
    results = structuredClone(saved.results || []);
    notes = structuredClone(saved.notes || []);
    selectedResultId = saved.selectedResultId || null;
    responseMetadata = structuredClone(saved.responseMetadata || null);
    armedSlot = saved.armedSlot || null;
    frameState.clear();
    if (saved.frameState) frameState.restore(saved.frameState);
    framePickSlot = null; frameError = ''; descriptorError = '';
    coordinateMode = saved.coordinateMode === 'local' && frameState.current && geometryClient.supports('inspect_v1') ? 'local' : 'world';
    localResults = structuredClone(saved.localResults || []);
    aggregateMode = ['aggregate_length','aggregate_area'].includes(saved.aggregateMode) && geometryClient.supports(saved.aggregateMode) ? saved.aggregateMode : 'inspect';
    aggregateRefs = structuredClone(saved.aggregateRefs || []);
    aggregateAnswer = structuredClone(saved.aggregateAnswer || null);
    // Review m7: snapshots from before it have no aggregateGoodRefs; their answer covered their refs.
    aggregateGoodRefs = !aggregateAnswer ? [] : structuredClone(Array.isArray(saved.aggregateGoodRefs) ? saved.aggregateGoodRefs : aggregateRefs);
    descriptorEpoch += 1; frameEpoch += 1; aggregateEpoch += 1;
    render();
    requestDescriptors();
    if (active && entities.length && !results.length && !notes.length) scheduleInspect();
    // A snapshot taken while a total was being asked holds a ref its answer does not cover: ask again.
    if (active && aggregateMode !== 'inspect' && JSON.stringify(aggregateRefs) !== JSON.stringify(aggregateGoodRefs)) requestAggregate();
    return true;
  }

  function setModel(nextPayload) {
    invalidateRequest();
    geometryEpoch += 1; frameEpoch += 1; descriptorEpoch += 1; aggregateEpoch += 1;
    payload = nextPayload;
    geometryTypes.clear();
    entities = [];
    heldB = null; resolutions = []; lastSlot = null; previewRecord = null;
    results = [];
    notes = [];
    selectedResultId = null;
    responseMetadata = null;
    armedSlot = null;
    frameState.clear(); framePickSlot = null; coordinateMode = 'world'; frameError = ''; dropGatePending();
    // Card 2.61 (R1 6A): a new model keeps the mode (the picks were the old model's); Measure opens in the saved one.
    aggregateRefs = []; aggregateAnswer = null; aggregateGoodRefs = [];
    descriptors = []; descriptorError = ''; localResults = [];
    if (nextPayload) { history.newModel(); keptBefore = new Map(); keptLabelNodes.clear(); hiddenLabelReasons.clear(); keptOffsets.clear(); activeOffset = null; notice = null; onHistoryPreview?.(null); }
    render();
  }

  function handleViewerChange(changes) {
    if (externalPicking || !active || resettingNative || !Object.hasOwn(changes, 'selected')) return;
    const clicked = viewer.lastObject;
    const entity = nativeEntity(clicked);
    if (!entity) return;
    if (framePickSlot) { pickFrameEntity({...entity,generation:payload?.generation}); return; }
    if (aggregateMode !== 'inspect') { pickAggregateEntity({...entity,generation:payload?.generation}); return; }
    entities = armedSlot ? replaceMeasurementSlot(entities, entity, armedSlot) : updateMeasurementSelection(entities, entity);
    armedSlot = null;
    reconcileNativeSelection(clicked);
    scheduleInspect();
    requestDescriptors();
  }

  function invalidatePartIds(partIds) {
    if (![...entities, heldB].some(entity => entity && partIds.includes(entity.partId))) return;
    clear();
    notify('Measurement cleared because selected geometry was hidden.', 'warning');
  }

  // Card MX1: plain clicks only. A second argument (a Shift flag from before) is ignored.
  function pickEntity(entity) {
    if (!active || !entity || (entity.generation && entity.generation !== payload?.generation)) return false;
    if (framePickSlot) return pickFrameEntity(entity);
    if (aggregateMode !== 'inspect') return pickAggregateEntity(entity);
    if (heldB) {
      // A refused A picked again: B stays B (card F3). The same pick as B follows the duplicate rule: nothing changes.
      if (entityKey(entity) === entityKey(heldB)) return true;
      entities = [entity, heldB];
      heldB = null; armedSlot = null; pairFinished = false; lastSlot = 'A';
      scheduleInspect();
      requestDescriptors();
      return true;
    }
    const current = pairFinished && !armedSlot ? [] : entities;
    pairFinished = false;
    entities = armedSlot ? replaceMeasurementSlot(entities, entity, armedSlot) : updateMeasurementSelection(current, entity);
    // Which slot this pick set: a refusal of that point drops this slot when A and B share an entity.
    lastSlot = armedSlot || (entities.length === 2 && entityKey(entities[1]) === entityKey(entity) ? 'B' : 'A');
    armedSlot = null;
    scheduleInspect();
    requestDescriptors();
    return true;
  }

  // Measure acting on a selection: the given entities become A (and B) in one step.
  function seed(list = []) {
    if (!active) return false;
    const refs = list.filter(entity => entity && (!entity.generation || entity.generation === payload?.generation)).slice(0, 2);
    if (!refs.length) return false;
    if (aggregateMode !== 'inspect') setAggregateMode('inspect');
    framePickSlot = null;
    pairFinished = false;
    entities = structuredClone(refs);
    heldB = null; lastSlot = null;
    armedSlot = null;
    scheduleInspect();
    requestDescriptors();
    return true;
  }

  function armSlot(slot) {
    if (!active || !['A','B'].includes(slot) || (slot === 'B' && !entities[0])) return false;
    if (aggregateMode !== 'inspect') setAggregateMode('inspect');
    framePickSlot = null;
    armedSlot = armedSlot === slot ? null : slot;
    render();
    return true;
  }

  // Card 2.61 (batch-2 R1 5A, R4 6A; B9-14): a frame pick, then an armed slot, clear first; then a Total mode's picks and
  // total clear as the card's Clear does, and the mode stays. With nothing to clear it returns false (the ladder goes on,
  // so the next Escape leaves Measure).
  function handleEscape() {
    if (framePickSlot) { framePickSlot = null; render(); return true; }
    if (armedSlot) { armedSlot = null; render(); return true; }
    if (totalHeld()) { clearAggregate(); return true; }
    return false;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Measure tags (card F4 changes 5 to 7)
  // ---------------------------------------------------------------------------------------------------------------

  // A point pick's key includes its snap and point (card F3).
  const refKey = entity => entityKey(entity);
  // The active tag's dragged place lasts while the same references are picked: switching the result, World or Local, or
  // the frame re-inspects but keeps it (card F4 correction 7).
  const activeKey = () => JSON.stringify([payload?.bundleId || null, payload?.generation || null, entities.map(refKey)]);
  const currentMeasurement = () => ({bundleId:payload?.bundleId, generation:payload?.generation, entities, result:selectedResult()});
  const offsetFor = id => id === 'active' ? (activeOffset?.key === activeKey() ? activeOffset.offset : null) : keptOffsets.get(id) || null;
  function setTagOffset(id, offset) {
    if (id === 'active') activeOffset = offset ? {key:activeKey(), offset} : null;
    else if (offset) keptOffsets.set(id, offset);
    else keptOffsets.delete(id);
  }
  // Keeping the shown result carries its dragged place to the kept tag; stopping carries it back.
  function carryOffset(record, kept) {
    if (!record || !sameMeasurement(record, currentMeasurement())) return;
    if (kept && offsetFor('active')) { keptOffsets.set(record.id, offsetFor('active')); activeOffset = null; }
    else if (!kept && keptOffsets.has(record.id)) { activeOffset = {key:activeKey(), offset:keptOffsets.get(record.id)}; keptOffsets.delete(record.id); }
  }

  function tagNode(id) {
    if (id === 'active') return dimensionLabel;
    let node = keptLabelNodes.get(id);
    if (!node) {
      node = document.createElement('div');
      node.className = 'measure-tag kept-dimension';
      node.dataset.recordId = String(id);
      keptLabelNodes.set(id, node);
    }
    return node;
  }

  // A tag is dragged like a pin head: a drag starts after 4 px, a double-click puts it back at its default place, and
  // the keep control on it is a plain button. Bound once per tag node.
  function bindTag(node, id) {
    if (node._tagGesture) return;
    node._tagGesture = bindMarkDrag(node, {
      ignore: '.measure-tag-keep',
      start: () => {
        const placement = tagPlacements.get(id);
        if (!placement || placement.hidden || !placement.anchor) return null;
        tagDrag = {id, key:id === 'active' ? activeKey() : null, startOffset:offsetFor(id), halfWidth:placement.width / 2, halfHeight:placement.height / 2,
          startPixels:{x:placement.x + placement.width / 2 - placement.anchor.x, y:placement.y + placement.height / 2 - placement.anchor.y}};
        node.dataset.dragging = 'true';
        return tagDrag;
      },
      move: (start, dx, dy) => {
        const placement = tagPlacements.get(start.id);
        if (!placement?.anchor || (start.id === 'active' && start.key !== activeKey())) return;
        const canvasRect = viewer.getCanvas().getBoundingClientRect(), stageRect = stage.getBoundingClientRect();
        setTagOffset(start.id, draggedOffset({anchor:placement.anchor, startPixels:start.startPixels, dx, dy, size:{width:canvasRect.width, height:canvasRect.height},
          halfWidth:start.halfWidth, halfHeight:start.halfHeight, margin:8, bounds:{width:stageRect.width, height:stageRect.height}}));
        updateAnnotation();
      },
      end: () => { tagDrag = null; delete node.dataset.dragging; notify('Tag moved. Double-click it to put it back.'); updateAnnotation(); },
      cancel: start => { tagDrag = null; delete node.dataset.dragging; setTagOffset(start.id, start.startOffset); updateAnnotation(); },
      click: () => {},
      reset: () => { setTagOffset(id, null); notify('Tag back at its default place.'); updateAnnotation(); },
      canvas: () => viewer.ready ? viewer.getCanvas() : null,
    });
    const control = node._tagParts?.control;
    control?.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      // Card 2.63 review fix 3: the pushpin is the card's Keep on this tag, so it makes the same Undo step.
      if (id === 'active') keepStep(() => keepActive(), null, true);
      else keepStep(() => unkeep(id), id, false);
    });
    control?.addEventListener('pointerdown', event => event.stopPropagation());
  }

  // The keep control on the active tag: Save result and Keep in one step (5A). Refused with three kept; nothing is saved
  // then. The refusal shows once, on the notice lane (U3 visual check call d, 25 Sep): no second note beside the tag.
  function keepActive() {
    const result = selectedResult();
    if (!result) return {ok:false, reason:'Choose an available result first.'};
    const outcome = history.saveAndKeep(recordInput());
    if (!outcome.ok) { notify(outcome.reason, 'warning'); render(); return outcome; }
    carryOffset(outcome.record, true);
    const axes = vertexAxes();
    notify(axes ? `Kept on the model: ${axesWords(axes, vertexLocal()).label}. It stays in History.`
      : `Kept on the model: ${tagCaption(result, {point:singlePoint(entities)})} ${tagValue(result, units(), precision())}. It stays in History.`);
    render();
    return outcome;
  }

  // Keep in a Total mode (card MX3a item 4, 3A): the total goes to History only (never a tag, not counted in the kept
  // limit); the same total again saves nothing.
  // The History record of the shown total, or null (review m6: Save result saves it too).
  function totalInput() {
    const result = totalResult();
    return result ? {bundleId:payload?.bundleId, generation:payload?.generation, entities:structuredClone(aggregateGoodRefs), result,
      method:typeof result.method === 'string' ? result.method : null, frame:null, toleranceMm:null, notes:[]} : null;
  }
  function keepTotal() {
    const input = totalInput();
    if (!input) return {ok:false, reason:'Choose an available result first.'};
    if (history.records.some(record => sameMeasurement(record, input))) return {ok:true, saved:false};
    const outcome = history.save(input);
    if (!outcome.ok) { notify(outcome.reason, 'warning'); render(); return outcome; }
    notify(`Saved to History: ${historyValueText(outcome.record)}.`);
    render();
    return {...outcome, saved:true};
  }

  function unkeep(id) {
    const record = history.records.find(item => item.id === id);
    const outcome = history.keep(id, false);
    if (outcome.ok) { carryOffset(record, false); keptOffsets.delete(id); notify('No longer kept on the model. It stays in History.'); }
    render();
    return outcome;
  }

  // Card MX3d: one Measure line colour. The overlay's data-colour follows the Line colour row (an unknown name draws Ink).
  function syncLineColour() {
    const colour = measureLineName(lineColour?.());
    if (overlay.dataset.colour !== colour) overlay.dataset.colour = colour;
  }
  function setLine(line, segment) {
    line.style.display = segment ? '' : 'none';
    if (!segment) return;
    line.setAttribute('x1', String(segment.x1)); line.setAttribute('y1', String(segment.y1));
    line.setAttribute('x2', String(segment.x2)); line.setAttribute('y2', String(segment.y2));
  }
  // An end dot (3B): the plain ink dot in its white halo (a stroke painted under the fill, style.css .mark-end-dot).
  function setDot(dot, point, show = true) {
    dot.style.display = show && point ? '' : 'none';
    if (!show || !point) return;
    dot.setAttribute('cx', String(point.x)); dot.setAttribute('cy', String(point.y)); dot.setAttribute('r', String(END_DOT.radius));
  }
  // A single pick's leader end (leader C): the filled snap mark of the pick's kind, in its white halo, at the anchor.
  function setTagEnd(group, kind, point) {
    const d = kind ? filledMarkPath(kind) : null;
    group.style.display = d && point ? '' : 'none';
    if (!d || !point) return;
    for (const path of group.children) if (path.getAttribute('d') !== d) path.setAttribute('d', d);
    group.setAttribute('transform', `translate(${point.x} ${point.y})`);
    group.dataset.kind = kind;
  }
  // What a tag's leader ends in: the filled mark of a single pick's kind, else (two picks) the end dot. A single vertex
  // pick ends at the lit vertex's edge with no mark of its own: the lit vertex is its mark (coordinator, H1 visual 1).
  // A cut surface pick ends in its plain kind's mark (card MX2); a cut vertex has no lit vertex, so it keeps its mark.
  const litVertexPick = refs => refs.length === 1 && refs[0]?.kind === 'vertex';
  const tagEndKind = refs => refs.length === 1 && !litVertexPick(refs)
    ? pickMarkKind(refs[0]?.kind === 'point' ? refs[0] : {...refs[0], kind:baseKind(refs[0]?.kind)}) : null;
  // Card 2.55 (batch-1 F5, R4 19A, R4 20A, G4 A2): a live single point pick, or a single vertex pick (a cut vertex too),
  // draws no tag, leader or leader end on the model; the ring marks the pick and the card's X, Y, Z is the text. Keep draws
  // the kept tag as before (the record's own tag, below); a second pick clears the result, so the ring goes and the
  // pair's tag shows when its answer comes.
  const ringPick = refs => refs.length === 1 && (isPointRef(refs[0]) || baseKind(refs[0]?.kind) === 'vertex');
  function setPickRing(point) {
    ringPlaced = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? {x:point.x, y:point.y} : null;
    if (!pickRingHost) return;
    // An svg has no `hidden` property: the attribute itself, as main.js hides #selection-marks.
    pickRingHost.toggleAttribute?.('hidden', !ringPlaced);
    if (!ringPlaced || !pickRingMark) return;
    for (const path of pickRingMark.children || []) if (path.getAttribute('d') !== PICK_RING.path) path.setAttribute('d', PICK_RING.path);
    pickRingMark.setAttribute('transform', `translate(${ringPlaced.x} ${ringPlaced.y})`);
  }
  const leaderFor = (anchor, rect, refs) => tagLeader(anchor, rect, 4, litVertexPick(refs) ? litVertexReach : END_DOT.outer);
  // Card H1 (4A): a single measured edge is its own dimension, so its length draws no line over it; the tag points at it.
  const spanDrawn = (result, refs) => !(refs.length === 1 && baseKind(refs[0]?.kind) === 'edge' && result?.id === 'length');
  const svgNode = (name, attributes) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    return element;
  };

  // Where overlay coordinates start: the overlay's own rect when it is laid out, else the stage's content origin (its
  // rect less any scroll). Marks, tags and panel rectangles are all measured from it, so a stage scroll can never be
  // counted twice (card F3 second correction; the stage itself no longer scrolls: overflow clip).
  function overlayOrigin() {
    const stageRect = stage.getBoundingClientRect();
    const own = overlay.getBoundingClientRect?.();
    if (own && own.width > 0 && own.height > 0) return {left:own.left, top:own.top, width:stageRect.width, height:stageRect.height};
    return {left:stageRect.left - (Number(stage.scrollLeft) || 0), top:stageRect.top - (Number(stage.scrollTop) || 0), width:stageRect.width, height:stageRect.height};
  }

  // World point to overlay px ({x, y}), or null off screen. `canvasOnly` gives canvas px (for the GPU id buffer).
  function stageProjector({canvasOnly = false} = {}) {
    const canvasRect = viewer.getCanvas().getBoundingClientRect();
    const stageRect = overlayOrigin();
    const camera = viewer.camera.getCamera();
    const left = canvasOnly ? 0 : canvasRect.left - stageRect.left, top = canvasOnly ? 0 : canvasRect.top - stageRect.top;
    const finitePoint = point => Array.isArray(point) && point.length === 3 && point.every(value => Number.isFinite(Number(value)));
    const project = point => {
      if (!finitePoint(point)) return null;
      const source = camera.position.clone().set(...point).project(camera);
      if (!Number.isFinite(source.x) || source.z < -1 || source.z > 1) return null;
      return {x:left + (source.x + 1) * canvasRect.width / 2, y:top + (1 - source.y) * canvasRect.height / 2};
    };
    // Card MF1: a point already trimmed to the front of the near plane projects whatever its depth range says (a far
    // end beyond the far plane still has a place on screen).
    const projectAny = point => {
      const source = camera.position.clone().set(...point).project(camera);
      if (!Number.isFinite(source.x) || !Number.isFinite(source.y)) return null;
      return {x:left + (source.x + 1) * canvasRect.width / 2, y:top + (1 - source.y) * canvasRect.height / 2};
    };
    const screen = {x:left, y:top, width:canvasRect.width, height:canvasRect.height};
    // Far outside the canvas a line is cut short, so its coordinates stay small; the SVG clips it at the edge anyway.
    const reach = 2 * Math.max(canvasRect.width, canvasRect.height, 1);
    const guard = {x:left - reach, y:top - reach, width:canvasRect.width + 2 * reach, height:canvasRect.height + 2 * reach};
    // Card MF1: a world segment a → b as drawn: trimmed at the near plane in camera space, then projected. Null when
    // nothing of it is in front of the camera (or near the canvas). `ends[i]` is true when that end is a real end on
    // screen: in front of the near plane, not trimmed, inside the canvas (only then does it get its end dot).
    const projectSegment = (a, b) => {
      if (!finitePoint(a) || !finitePoint(b)) return null;
      a = a.map(Number); b = b.map(Number);
      const minDepth = minDepthFor(camera), depthA = viewDepth(camera, a), depthB = viewDepth(camera, b);
      let from, to, trimmed = [false, false];
      if (minDepth === null || depthA === null || depthB === null) {
        // No view matrix (a test double): both ends must project, as before.
        from = project(a); to = project(b);
      } else {
        const kept = trimSegment(a, b, depthA, depthB, minDepth);
        if (!kept) return null;
        trimmed = kept.trimmed;
        from = projectAny(kept.a); to = projectAny(kept.b);
      }
      if (!from || !to) return null;
      const clipped = clipToRect(from, to, guard);
      if (!clipped) return null;
      const ends = [clipped.from, clipped.to].map((point, index) => !trimmed[index] && !clipped.clipped[index] && insideRect(point, screen));
      return {from:clipped.from, to:clipped.to, ends};
    };
    return {project, projectSegment, canvasRect, stageRect};
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Point marks (card F3 change 2): a point pick has no topology highlight. It shows as the end dot (card H1, 3B: the
  // plain ink dot in its white halo, which replaced the F3 point mark), at the sent point until the answer arrives, then
  // at the resolved point. A previewed History row shows its point picks at their saved resolved points.
  // A kept record's point picks show no loose marks; a kept point pair draws its own line and end dots instead
  // (card MX1, checkpoint 2 defect 10: keptPointPairLines). Previewing it in History shows its marks again. Every mark
  // is drawn on its exploded part and follows the cut rule.
  // ---------------------------------------------------------------------------------------------------------------
  function pointMarks() {
    const marks = [];
    const visible = ref => !isPartVisible || isPartVisible(ref.partId);
    // Card MX1: a mark is drawn on its exploded part, and follows the cut rule every other mark follows (checkpoint 2
    // defect 10): a point on the cut-away side is not drawn.
    const keep = cutKeep?.() || null;
    const drawn = (point, ref) => { const at = drawnPoint(point, ref, partOffset); return keep && !keep(at) ? null : at; };
    // Review m6: a Total mode draws no A and B marks either.
    if (!isTotalMode(aggregateMode)) slots().forEach((ref, index) => {
      if (!isPointRef(ref) || !visible(ref)) return;
      const resolved = resolvedPoint(resolutions[index]);
      const point = drawn(resolved || ref.point, ref);
      if (point) marks.push({point, state:resolved ? 'resolved' : 'sent', slot:index ? 'B' : 'A', source:'active'});
    });
    if (previewRecord && previewRecord.generation === payload?.generation) {
      (previewRecord.entities || []).forEach((ref, index) => {
        const resolved = resolvedPoint(previewRecord.resolutions?.[index]);
        const point = resolved && drawn(resolved, ref);
        if (isPointRef(ref) && point && visible(ref)) marks.push({point, state:'resolved', slot:index ? 'B' : 'A', source:'preview'});
      });
    }
    return marks;
  }
  let placedPointMarks = [];
  function placePointMarks() {
    const marks = viewer.ready ? pointMarks() : [];
    placedPointMarks = [];
    if (marks.length) {
      const {project} = stageProjector();
      for (const mark of marks) { const at = project(mark.point); if (at) placedPointMarks.push({...mark, x:at.x, y:at.y}); }
    }
    pointMarksSvg.replaceChildren(...placedPointMarks.map(mark => svgNode('circle', {class:`measure-point-mark is-${mark.state}`, cx:mark.x, cy:mark.y,
      r:END_DOT.radius, 'data-slot':mark.slot, 'data-source':mark.source})));
    pointMarksHost.hidden = placedPointMarks.length === 0;
  }
  function setPreviewRecord(record, redraw = true) {
    if ((previewRecord?.id ?? null) === (record?.id ?? null)) return;
    previewRecord = record ? structuredClone(record) : null;
    if (redraw) placePointMarks();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // X, Y, Z legs (card F3 change 5): the active result's minimum-distance witnesses p → q as one connected chain on
  // world axes or the local frame's. Card H1: each leg one solid 1.5 px line in its axis colour (X red, Y green, Z blue,
  // no dashes, no casing), with a white chip at its middle whose letter and value take the axis text colour (4A).
  // ---------------------------------------------------------------------------------------------------------------
  function currentLegs() {
    if (!legsOn || entities.length !== 2) return null;
    return legsFor({results, localResults, coordinateMode, frame:frameState.current});
  }
  const legsKeyFor = legs => JSON.stringify([legs.frame, legs.p, legs.q, legs.axes]);
  const legTagNodes = [];
  function hideLegs() {
    legsDrawn = null;
    legsHost.hidden = true;
    legTagsHost.hidden = true;
    legsSvg.replaceChildren();
    for (const node of legTagNodes) if (node) node.hidden = true;
  }
  function legTagNode(axis) {
    if (!legTagNodes[axis]) {
      const node = document.createElement('div');
      node.className = 'leg-tag';
      node.dataset.axis = LEG_NAMES[axis];
      legTagNodes[axis] = node;
    }
    return legTagNodes[axis];
  }
  const legValueText = value => {
    const formatted = formatMeasurement({value, unit:'mm'}, units(), precision());
    return formatted.text.replace(` ${formatted.unit}`, '');
  };
  // `project` gives stage px; `blocked` are the rectangles leg tags keep clear of (the active tag, the A and B marks,
  // panels, kept tags); `lines` the segments no tag may sit on (the minimum-distance span, the active tag's leader).
  function drawLegs({project, projectSegment = null, show, blocked, lines: avoid = [], bounds}) {
    const legs = show ? currentLegs() : null;
    if (!legs) { legsIssue = null; hideLegs(); return; }
    if (!legs.ok) {
      const issue = JSON.stringify([legs.reason, legs.frame, legs.values, legs.expected]);
      // Never drawn off the service's numbers: a mismatch is logged once per answer.
      if (legs.reason === 'mismatch' && legsIssue?.key !== issue) console.warn('X, Y, Z legs not drawn: the legs differ from the service deltas by more than 1e-6 mm.', {frame:legs.frame, values:legs.values, expected:legs.expected});
      legsIssue = {key:issue, reason:legs.reason, frame:legs.frame, values:legs.values, expected:legs.expected};
      hideLegs();
      return;
    }
    legsIssue = null;
    // One non-zero axis: the legs and their chip hide (they would only repeat the distance line).
    if (!legsWorthDrawing(legs.values)) { hideLegs(); return; }
    const key = legsKeyFor(legs);
    if (legState.key !== key) { legState = {key, index:null, counts:null, fallback:false, provisional:false, pending:null}; requestLegChoice('initial'); }
    if (legState.index === null) { hideLegs(); return; }
    const order = LEG_ORDERS[legState.index];
    // Card MF1: each leg trimmed at the near plane, as the distance line is.
    const segments = legSegments(legChain(legs.p, legs.values, legs.axes, order), order, project, projectSegment);
    if (!segments) { hideLegs(); return; }
    const lines = [];
    for (const segment of segments.filter(item => item.drawn)) {
      const ends = {x1:segment.from.x, y1:segment.from.y, x2:segment.to.x, y2:segment.to.y};
      lines.push(svgNode('line', {class:`leg-line leg-${segment.name.toLowerCase()}`, 'data-axis':segment.name, ...ends}));
    }
    legsSvg.replaceChildren(...lines);
    // The A and B ends of the chain are the witness points: tags keep clear of them too.
    const placed = [...blocked, ...[segments[0].from, segments.at(-1).to].filter(Boolean).map(point => ({x:point.x - 7, y:point.y - 7, width:14, height:14}))];
    const drawnLegs = segments.filter(item => item.drawn);
    const tags = [];
    // Text first, then sizes (read once per text change), then positions: no layout between writes.
    const shown = segments.map(segment => {
      const node = legTagNode(segment.axis);
      if (!segment.drawn) { node.hidden = true; return null; }
      const text = `${segment.name} ${legValueText(legs.values[segment.axis])}`;
      if (node.textContent !== text) { node.textContent = text; node._size = null; }
      node.hidden = false;
      return {segment, node, text};
    }).filter(Boolean);
    legTagsHost.hidden = false;
    const current = [...(legTagsHost.children || [])];
    const wanted = legTagNodes.filter(Boolean);
    if (current.length !== wanted.length || current.some((node, index) => node !== wanted[index])) legTagsHost.replaceChildren(...wanted);
    for (const item of shown) if (!item.node._size) item.node._size = {width:item.node.offsetWidth || 64, height:item.node.offsetHeight || 18};
    for (const {segment, node, text} of shown) {
      const size = node._size;
      // Clear of the minimum-distance span, the active leader and the other legs; its own leg may run under it.
      const others = drawnLegs.filter(item => item !== segment).map(item => ({x1:item.from.x, y1:item.from.y, x2:item.to.x, y2:item.to.y}));
      const spot = placeLegTag({from:segment.from, to:segment.to, size, lines:[...avoid, ...others], blocked:placed, bounds})
        || clearOfRects({x:segment.mid.x - size.width / 2, y:segment.mid.y - size.height / 2, width:size.width, height:size.height}, placed, bounds, 4);
      node.style.left = `${spot.x}px`;
      node.style.top = `${spot.y}px`;
      placed.push(spot);
      tags.push({axis:segment.name, text, x:spot.x, y:spot.y, width:size.width, height:size.height});
    }
    legsHost.hidden = false;
    legsDrawn = {frame:legs.frame, order:order.map(axis => LEG_NAMES[axis]), values:[...legs.values], expected:[...legs.expected], p:[...legs.p], q:[...legs.q],
      axes:legs.axes.map(axis => [...axis]), segments:segments.map(({name, from, to, length, drawn}) => ({axis:name, from:from ? {...from} : null, to:to ? {...to} : null, length, drawn})), tags};
  }

  function requestLegChoice(reason) {
    legChoiceReason = legChoiceReason === 'initial' ? 'initial' : reason;
    if (legChoiceFrame) return;
    // A timer, not a frame: the choice draws nothing itself, so it never asks the browser for a frame.
    const schedule = callback => setTimeout(callback, 0);
    legChoiceFrame = schedule(() => { legChoiceFrame = 0; const why = legChoiceReason; legChoiceReason = null; chooseLegs(why); });
  }

  // Of the six axis orders, the one whose path covers the least of the model on screen, sampled about every 8 px
  // (at most 40 samples per order) against the GPU id buffer. Never during a drag or orbit: then X, Y, Z is drawn
  // until the view settles.
  function chooseLegs(reason) {
    const legs = currentLegs();
    if (!legs?.ok || !viewer.ready || legState.key !== legsKeyFor(legs)) return;
    const moving = Boolean(viewHeld?.());
    if (moving) {
      if (legState.index === null) { legState = {...legState, index:0, provisional:true}; updateAnnotation(); }
      return;
    }
    const started = performance.now();
    const {projectSegment, canvasRect} = stageProjector({canvasOnly:true});
    // Card MF1 review, minor 1: each leg as drawn, trimmed at the near plane and clipped to the canvas; a leg with
    // nothing on the canvas gives no samples.
    const canvas = {x:0, y:0, width:canvasRect.width, height:canvasRect.height};
    const samples = LEG_ORDERS.map(order => {
      const chain = legChain(legs.p, legs.values, legs.axes, order);
      return samplePieces(order.map((_, index) => {
        const part = projectSegment(chain[index], chain[index + 1]);
        return part && clipToRect(part.from, part.to, canvas);
      }));
    });
    let coverage = null;
    try { coverage = legCoverage ? legCoverage(samples) : null; } catch { coverage = null; }
    const initial = reason !== 'settle' || legState.provisional || legState.index === null;
    if (coverage?.stale) {
      // The id buffer is stale (the view changed and no hover has re-read it). The choice never renders it (card F3
      // correction 2): keep the order drawn now (X, Y, Z until one is chosen) and choose after the next hover re-render.
      const index = legState.index ?? 0;
      const drawNow = legState.index === null;
      legState = {...legState, index, provisional:legState.provisional || drawNow, pending:initial ? 'initial' : 'settle'};
      legTimings.push({at:started, reason:initial ? 'initial' : 'settle', ms:performance.now() - started, stale:true, index, order:LEG_ORDERS[index].map(axis => LEG_NAMES[axis]),
        previous:legState.provisional ? null : index, changed:false, samples:samples.map(list => list.length)});
      if (legTimings.length > 200) legTimings.shift();
      // Redraw only when there was nothing drawn: an unchanged order needs no DOM change (and so no new frame).
      if (drawNow) updateAnnotation();
      return;
    }
    const counts = Array.isArray(coverage) ? coverage : Array.isArray(coverage?.counts) ? coverage.counts : null;
    const previous = legState.provisional ? null : legState.index;
    const choice = chooseLegOrder({counts, current:previous, reason:initial ? 'initial' : 'settle'});
    legState = {key:legState.key, index:choice.index, counts, fallback:choice.fallback, provisional:false, pending:null};
    legTimings.push({at:started, reason:initial ? 'initial' : 'settle', ms:performance.now() - started, counts, index:choice.index,
      order:LEG_ORDERS[choice.index].map(axis => LEG_NAMES[axis]), previous, changed:previous !== null && previous !== choice.index, fallback:choice.fallback,
      samples:samples.map(list => list.length), ...(coverage && !Array.isArray(coverage) ? {read:{...coverage, counts:undefined}} : {})});
    if (legTimings.length > 200) legTimings.shift();
    updateAnnotation();
  }

  // The camera settled (main.js, after a drag, orbit, zoom or view key): choose again, switching only on a clear gain.
  // Only while the legs are drawn.
  // `inHover`: the pointer is over the model, so a hover follows; the choice waits for it and reads right after the
  // hover's own read, never on its own (card F3 correction review F2).
  function settleLegs({inHover = false} = {}) {
    if (!legsDrawn || !legState.key || !currentLegs()?.ok) return false;
    const reason = legState.provisional || legState.index === null ? 'initial' : 'settle';
    if (!inHover) { requestLegChoice(reason); return true; }
    if (legChoiceFrame) { clearTimeout(legChoiceFrame); legChoiceFrame = 0; legChoiceReason = null; }
    legState = {...legState, pending:legState.pending === 'initial' ? 'initial' : reason};
    return true;
  }

  // A hover has read a fresh id buffer (main.js): a choice that waited for one runs now, at the cost of one readback.
  // `now`: run it in the same task, right after the hover's own read and before the hover queues any new GPU work (a
  // highlight change renders the scene), so the readback never waits behind a scene render (card F3 second correction:
  // on the Drone in software GL a deferred read waited 1.3 to 1.7 s for the hover's scene render).
  function idBufferFresh({now = false} = {}) {
    if (!legState.pending || !legsDrawn || !currentLegs()?.ok) return false;
    if (!now) { requestLegChoice(legState.pending); return true; }
    const reason = legChoiceReason === 'initial' ? 'initial' : legState.pending;
    if (legChoiceFrame) { clearTimeout(legChoiceFrame); legChoiceFrame = 0; }
    legChoiceReason = null;
    chooseLegs(reason);
    return true;
  }

  function setLegs(next) {
    legsOn = Boolean(next);
    legState = {key:null, index:null, counts:null, fallback:false, provisional:false, pending:null};
    render();
    return legsOn;
  }

  function setPointToPoint(next) {
    const value = Boolean(next);
    if (value && !pointsSupported()) { notify(POINT_GATE_REASON, 'warning'); render(); return false; }
    if (value === pointToPoint) { render(); return true; }
    pointToPoint = value;
    render();
    onPointToPoint?.(pointToPoint);
    return true;
  }

  // Tags on every frame: the active result's tag (teal paper) and up to three kept tags (white paper), each with a solid
  // 1 px leader (card H1, leader C: never dashed) that ends in the filled snap mark of a single pick's kind, or in the end
  // dot at the middle of a two-pick distance line. A dragged tag keeps its offset,
  // clamped inside the viewport; the others take the default placement (dimension-layout.js), which avoids panels, the
  // strip, the cube and dragged tags.
  // A kept result made on a cut surface shows only while its cut is the current cut (card MX2, gap 16).
  const cutShown = record => !record?.cut || !cutsDiffer(record.cut, currentCut());
  function updateAnnotation() {
    syncLineColour();
    // Review m6 (coordinator ruling): in a Total mode the A and B result is not drawn (no tag, line or legs); the card shows
    // the total, and the picks come back with Inspect A/B.
    const result = isTotalMode(aggregateMode) ? null : selectedResult();
    const allKept = history.kept;
    const kept = allKept.filter(cutShown);
    const keptIds = new Set(kept.map(record => record.id));
    // A kept tag hidden by its cut keeps its dragged place for when the cut comes back.
    for (const id of [...keptOffsets.keys()]) if (!allKept.some(record => record.id === id)) keptOffsets.delete(id);
    for (const record of allKept) if (!keptIds.has(record.id)) updateHistoryLabelStatus(record.id, CUT_HIDDEN_REASON);
    for (const id of [...keptLabelNodes.keys()]) if (!keptIds.has(id)) { if (tagDrag?.id === id) tagDrag = null; keptLabelNodes.get(id)._tagGesture?.cancel(); keptLabelNodes.delete(id); }
    if (activeOffset && activeOffset.key !== activeKey()) activeOffset = null;
    // Card MX1: Details names the assembled distance while exploded; it follows the slider crossing 0.
    const explodedNow = Boolean(exploded());
    if (explodedNow !== detailsExploded) { detailsExploded = explodedNow; renderDetails(); }
    // Point marks show from the first click, before any answer (card F3).
    placePointMarks();
    if (!viewer.ready || (!result && !kept.length)) {
      overlay.hidden = true;
      overflowIndicator.hidden = true;
      tagNotice.hidden = true;
      tagPlacements.clear();
      hideLegs();
      for (const record of kept) updateHistoryLabelStatus(record.id, 'Viewer unavailable');
      setPickRing(null);
      return;
    }
    overlay.hidden = false;
    const {project, projectSegment, canvasRect, stageRect} = stageProjector();
    const size = {width:canvasRect.width, height:canvasRect.height};
    const shownUnits = units(), shownPrecision = precision();
    // The shown result, once kept, is drawn by its kept tag.
    const standIn = result ? kept.find(record => sameMeasurement(record, currentMeasurement())) || null : null;
    const showActive = Boolean(result) && !standIn;
    // Card 2.55: a live single point or vertex pick shows the ring, not the tag (a kept one is drawn by its kept tag).
    const ringOnly = showActive && ringPick(entities);
    if ((!showActive || ringOnly) && tagDrag?.id === 'active') tagDrag = null;
    // Card MX1: the shown result as drawn, its witnesses on the exploded parts (the same object while assembled).
    const shownResult = result ? drawnResult(result, entities, partOffset) : null;
    const activeWitness = shownResult ? tagAnchor(shownResult, entities) : null;
    const activeAnchor = activeWitness ? project(activeWitness) : null;
    const labels = [];
    // Card MX3b: the Tag shows chips (both off by default) apply to every tag, live and kept.
    const {pickNames = false, partNames = false} = tagShows() || {};
    const shows = {pickNames:Boolean(pickNames), partNames:Boolean(partNames)};
    // Card 2.55 review fix 1 (CC142, call 4 changed): the ring is a mark on the model, so it follows the cut rule as the
    // point mark it rings and the end dots do (checkpoint 2 defect 10), and it hides with its part.
    const ringKeep = cutKeep?.() || null;
    const ringShown = ringOnly && Boolean(activeWitness) && (!ringKeep || ringKeep(activeWitness))
      && (!isPartVisible || isPartVisible(entities[0]?.partId));
    setPickRing(ringShown ? activeAnchor : null);
    if (showActive && !ringOnly) {
      // Card MX3a item 4: a single vertex or point reads its three coordinates on one line.
      const axes = vertexAxes();
      const words = axes ? axesWords(axes, vertexLocal(), shownUnits, shownPrecision) : null;
      renderTagContent(dimensionLabel, {caption:axes ? vertexCaption(entities) : tagCaption(result, {point:singlePoint(entities)}), value:words ? words.text : tagValueLine(result, shownUnits, shownPrecision),
        source:tagSource(result, entities, {componentName, point:singlePoint(entities), ...shows}), kept:false, axes:words});
      bindTag(dimensionLabel, 'active');
      dimensionLabel.hidden = false;
      labels.push({id:'active', anchor:activeAnchor, offset:offsetFor('active'), unavailableReason:activeWitness ? 'Witness is outside the viewport' : 'No bounded CAD witness supplied',
        width:dimensionLabel.offsetWidth || 200, height:dimensionLabel.offsetHeight || 52});
    } else dimensionLabel.hidden = true;
    const keptNodes = [];
    for (const record of kept) {
      const node = tagNode(record.id);
      const axes = Array.isArray(record.axes) && record.axes.length === 3 ? record.axes : null;
      const words = axes ? axesWords(axes, record.coordinates === 'local', shownUnits, shownPrecision) : null;
      renderTagContent(node, {caption:axes ? vertexCaption(record.entities || []) : tagCaption(record.result, {point:singlePoint(record.entities || [])}),
        value:words ? words.text : tagValueLine(record.result, shownUnits, shownPrecision),
        source:tagSource(record.result, record.entities || [], {componentName, point:singlePoint(record.entities || []), ...shows}), kept:true, axes:words});
      bindTag(node, record.id);
      node.hidden = false;
      keptNodes.push(node);
    }
    // Only re-insert on a change: moving a node would drop a drag's pointer capture.
    const current = [...(keptHost.children || [])];
    if (current.length !== keptNodes.length || current.some((node, index) => node !== keptNodes[index])) keptHost.replaceChildren(...keptNodes);
    for (const [index, record] of kept.entries()) {
      const sourceVisible = !isPartVisible || record.entities.every(entity => isPartVisible(entity.partId));
      // Card MX1 (9A, gap 25): a kept tag rides its part; a two-part tag sits at the middle of the exploded witnesses.
      const witness = tagAnchor(drawnResult(record.result, record.entities, partOffset), record.entities);
      labels.push({id:record.id, anchor:sourceVisible && witness ? project(witness) : null, offset:offsetFor(record.id),
        unavailableReason:!sourceVisible ? 'Source component hidden' : witness ? 'Witness is outside the viewport' : 'No bounded CAD witness supplied',
        width:keptNodes[index].offsetWidth || 200, height:keptNodes[index].offsetHeight || 52});
    }
    // The regions that cover the model (frame.js), plus the hover chip.
    const panels = [...(stage.querySelectorAll?.(`${MODEL_COVERS}, #candidate-preview:not([hidden])`) || []),
      // Card L2: the page covers of this viewer (its scoped document), never another viewer's side card.
      ...(document?.querySelectorAll?.(PAGE_COVERS) || [])]
      .map(element => element.getBoundingClientRect()).map(rect => ({x:rect.left-stageRect.left,y:rect.top-stageRect.top,width:rect.width,height:rect.height}));
    const blocked = [...panels];
    // The default placement also keeps clear of pin heads and the shown result's witness dots when it can; it gives up
    // the witness dots first, then the heads, rather than hide a tag (card F4 corrections 5 and 10).
    const heads = [...(stage.querySelectorAll?.('.pin-marker:not([hidden]), .pin-bubble:not([hidden])') || [])].map(element => element.getBoundingClientRect())
      .map(rect => ({x:rect.left - stageRect.left, y:rect.top - stageRect.top, width:rect.width, height:rect.height}));
    const spanPoints = shownResult && spanDrawn(result, entities) && Array.isArray(shownResult.points) && shownResult.points.length >= 2 ? shownResult.points.slice(0,2).map(project) : null;
    const witnessDots = spanPoints?.every(Boolean) ? spanPoints.map(point => ({x:point.x - 6, y:point.y - 6, width:12, height:12})) : [];
    // Card 2.55: the ring stands in for the live tag, which the kept tags kept clear of; they keep clear of it as of the
    // witness dots.
    const ringDot = ringPlaced ? [{x:ringPlaced.x - PICK_RING.outer, y:ringPlaced.y - PICK_RING.outer, width:2 * PICK_RING.outer, height:2 * PICK_RING.outer}] : [];
    const prefer = [heads, [...witnessDots, ...ringDot]];
    // Dragged tags first: anchor plus offset, clamped inside the viewport and kept off the panels, strip and cube, so a
    // dragged tag can always be grabbed again. The stored offset is unchanged: the tag returns when a panel closes.
    const inView = anchor => anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) && anchor.x >= 0 && anchor.x <= stageRect.width && anchor.y >= 0 && anchor.y <= stageRect.height;
    const dragged = new Map();
    for (const label of labels) {
      if (!label.offset || isAutoOffset(label.offset, size)) continue;
      if (!inView(label.anchor)) { dragged.set(label.id, {...label, hidden:true, reason:label.unavailableReason || 'Witness is outside the viewport'}); continue; }
      const pixels = offsetToPixels(label.offset, size);
      const centre = clampCentre({x:label.anchor.x + pixels.x, y:label.anchor.y + pixels.y}, {width:stageRect.width, height:stageRect.height}, label.width / 2, label.height / 2, 8);
      const clear = clearOfRects({x:centre.x - label.width / 2, y:centre.y - label.height / 2, width:label.width, height:label.height}, panels, {width:stageRect.width, height:stageRect.height}, 8);
      dragged.set(label.id, {...label, x:clear.x, y:clear.y, hidden:false, dragged:true});
    }
    const draggedRects = [...dragged.values()].filter(label => !label.hidden).map(({x, y, width, height}) => ({x, y, width, height}));
    const automatic = labels.filter(label => !dragged.has(label.id));
    if (sidesHeld()) {
      if (!heldSides) {
        heldSides = new Map();
        for (const [id, placement] of tagPlacements) if (placement && !placement.hidden && !placement.dragged && placement.anchor) heldSides.set(id, {dx:placement.x - placement.anchor.x, dy:placement.y - placement.anchor.y});
      }
    } else heldSides = null;
    const holding = Boolean(heldSides) && automatic.length > 0 && automatic.every(label => heldSides.has(label.id));
    let autoPlaced = holding ? automatic.map(label => heldPlacement(label, heldSides.get(label.id), {width:stageRect.width, height:stageRect.height, padding:8}))
      : placeDimensionLabels(automatic,{width:stageRect.width,height:stageRect.height,blocked:[...blocked, ...draggedRects],prefer,padding:8});
    const indicatorBottom = indicatorBottomFor(stageRect);
    if (!holding && [...autoPlaced, ...dragged.values()].some(label => label.hidden)) {
      const indicator = {x:indicatorLeft(),y:stageRect.height-indicatorBottom-40,width:indicatorWidth(stageRect.width),height:40};
      autoPlaced = placeDimensionLabels(automatic,{width:stageRect.width,height:stageRect.height,blocked:[...blocked,...draggedRects,indicator],prefer,padding:8});
    }
    const placed = labels.map(label => dragged.get(label.id) || autoPlaced.find(item => item.id === label.id));
    tagPlacements.clear();
    for (const placement of placed) tagPlacements.set(placement.id, placement);
    // The active tag: its leader and its end, and the distance line itself (card H1: solid 2.5 px, ink in Light and white
    // in Dark, no casing, with a plain ink dot at each end). The line also shows while a kept tag stands in for the result.
    // Card MF1: only the tag, its leader and the leader's end hide when the tag has no room; the line and its end dots
    // are drawn whenever there is a result with known ends, trimmed at the near plane (the SVG clips at the view edge).
    const activePlaced = showActive ? placed.find(label => label.id === 'active') : standIn ? placed.find(label => label.id === standIn.id) : null;
    const activeShown = Boolean(activePlaced && !activePlaced.hidden);
    if (showActive) dimensionLabel.hidden = !activeShown;
    dimensionSvg.removeAttribute('hidden');
    if (activeShown && showActive) {
      dimensionLabel.style.left = `${activePlaced.x}px`;
      dimensionLabel.style.top = `${activePlaced.y}px`;
    }
    const leaderShown = activeShown && showActive;
    const endKind = tagEndKind(entities);
    setLine(overlayLeader, leaderShown ? leaderFor(activeAnchor, activePlaced, entities) : null);
    setDot(overlayDot, activeAnchor, leaderShown && !endKind && !litVertexPick(entities));
    setTagEnd(overlayTagEnd, leaderShown ? endKind : null, activeAnchor);
    const spanEnds = shownResult && spanDrawn(result, entities) && Array.isArray(shownResult.points) && shownResult.points.length >= 2 ? shownResult.points.slice(0, 2) : null;
    const span = spanEnds ? projectSegment(spanEnds[0], spanEnds[1]) : null;
    setLine(overlaySpan, span ? {x1:span.from.x, y1:span.from.y, x2:span.to.x, y2:span.to.y} : null);
    // Card MF1 review, minor 2: one rule for active and kept ends: an end on the cut-away side has no dot.
    const endKeep = cutKeep?.() || null;
    // Card UI1 item B2: an end on a picked vertex whose dot is drawn shows that dot only (vertex-mark.js endOnLitVertex).
    overlayEnds.forEach((dot, index) => setDot(dot, span ? (index ? span.to : span.from) : null, Boolean(span?.ends[index]) && !(endKeep && !endKeep(spanEnds[index]))
      && !endOnLitVertex(entities, index, vertexDotShown)));
    // The legs follow the dimension line: shown with it, for the active result only (never a kept record alone). Their
    // tags keep clear of the active tag and the A and B marks.
    const markRects = [...witnessDots, ...placedPointMarks.filter(mark => mark.source === 'active').map(mark => ({x:mark.x - 7, y:mark.y - 7, width:14, height:14}))];
    const spanLine = span ? {x1:span.from.x, y1:span.from.y, x2:span.to.x, y2:span.to.y} : null;
    const leaderLine = leaderShown ? leaderFor(activeAnchor, activePlaced, entities) : null;
    const keptRects = placed.filter(label => label && label.id !== 'active' && !label.hidden).map(({x, y, width, height}) => ({x, y, width, height}));
    // Card MX1 (plan review settled 6): the legs hide while exploded and come back once assembled; the switch stays on.
    // Card MF1: they show whenever the line has known ends (its tag may be hidden), each leg trimmed as the line is.
    const legsShown = (activeShown || Boolean(spanEnds && (showActive || standIn))) && !explodedNow;
    drawLegs({project, projectSegment, show:legsShown, bounds:{width:stageRect.width, height:stageRect.height}, lines:[spanLine, leaderLine].filter(Boolean),
      blocked:[...(activeShown && activePlaced ? [{x:activePlaced.x, y:activePlaced.y, width:activePlaced.width, height:activePlaced.height}] : []), ...markRects, ...panels, ...keptRects]});
    for (const [index,record] of kept.entries()) {
      const placement = placed.find(label => label.id === record.id);
      keptNodes[index].hidden = !placement || placement.hidden;
      if (placement && !placement.hidden) { keptNodes[index].style.left = `${placement.x}px`; keptNodes[index].style.top = `${placement.y}px`; }
      updateHistoryLabelStatus(record.id,placement?.hidden ? placement.reason : null);
    }
    const keptWitnessLines = [];
    for (const placement of placed.filter(label => label.id !== 'active' && !label.hidden)) {
      const record = kept.find(item => item.id === placement.id);
      const segment = leaderFor(placement.anchor, placement, record?.entities || []);
      if (segment) keptWitnessLines.push(svgNode('line', {class:'mark-leader', ...segment}));
      const endKind = tagEndKind(record?.entities || []);
      const d = endKind ? filledMarkPath(endKind) : null;
      if (d) {
        const end = svgNode('g', {class:'mark-tag-end', 'data-kind':endKind, transform:`translate(${placement.anchor.x} ${placement.anchor.y})`});
        end.append(svgNode('path', {class:'mark-end-halo', d}), svgNode('path', {class:'mark-end-ink', d}));
        keptWitnessLines.push(end);
      } else if (!litVertexPick(record?.entities || [])) keptWitnessLines.push(svgNode('circle', {class:'mark-end-dot', cx:placement.anchor.x, cy:placement.anchor.y, r:END_DOT.radius}));
    }
    keptWitnessLines.push(...keptPointPairLines({kept, standIn, projectSegment}));
    keptLines.replaceChildren(...keptWitnessLines);
    // A refused keep says why next to the tag: below it, else above or beside, never under a panel, the strip or the
    // cube (card F4 correction 1).
    const noticeAt = activeShown ? activePlaced : null;
    tagNotice.hidden = !notice || !noticeAt;
    if (notice && noticeAt) {
      if (tagNotice.textContent !== notice.text) tagNotice.textContent = notice.text;
      const size = {width:tagNotice.offsetWidth || 240, height:tagNotice.offsetHeight || 28};
      const spot = placeNotice(noticeAt, size, {bounds:{width:stageRect.width, height:stageRect.height}, blocked:panels});
      tagNotice.style.left = `${spot.x}px`;
      tagNotice.style.top = `${spot.y}px`;
      tagNotice.dataset.side = spot.side;
    }
    const hidden = placed.filter(label => label.hidden);
    // Wave 2 visual 2 (card UX2): the note steps aside while the Measure menu is open over the bottom, as the lane does
    // under an open dropdown (`noteAside`).
    overflowIndicator.hidden = hidden.length === 0 || noteAside();
    if (hidden.length) {
      overflowIndicator.style.bottom = `${indicatorBottom}px`;
      // W7FIX3 3: "tag", as the rest of Measure names it (was "dimension label").
      overflowIndicator.textContent = `${hidden.length} dimension tag${hidden.length === 1 ? '' : 's'} hidden; values remain in the results and History.`;
    }
  }

  // Checkpoint 2 defect 10 (card MX1): a kept point pair draws its distance line between its ends and a dot at each end,
  // on the exploded parts. An end on the cut-away side follows the cut rule: its dot is not drawn. The shown result's own
  // record (its stand-in) is drawn by the active line instead.
  // Card MF1: the line no longer follows its tag: it is drawn while the record is kept (and shown for the current cut)
  // and its parts are visible, trimmed at the near plane; an end dot only for an end on screen in front of the camera.
  function keptPointPairLines({kept, standIn, projectSegment}) {
    const keep = cutKeep?.() || null;
    const nodes = [];
    for (const record of kept) {
      if (record.id === standIn?.id || !keptPointPairEnds(record)) continue;
      if (isPartVisible && !(record.entities || []).every(entity => isPartVisible(entity.partId))) continue;
      const ends = drawnResult(record.result, record.entities, partOffset).points.slice(0, 2);
      const span = projectSegment(ends[0], ends[1]);
      if (!span) continue;
      const screen = [span.from, span.to];
      const segment = {x1:screen[0].x, y1:screen[0].y, x2:screen[1].x, y2:screen[1].y};
      nodes.push(svgNode('line', {class:'dimension-span kept-span', 'data-record-id':record.id, ...segment}));
      ends.forEach((point, index) => {
        if (keep && !keep(point)) return;
        if (!span.ends[index]) return;
        const at = screen[index];
        nodes.push(svgNode('circle', {class:'mark-end-dot kept-end', 'data-record-id':record.id, 'data-slot':index ? 'B' : 'A', cx:at.x, cy:at.y, r:END_DOT.radius}));
      });
    }
    return nodes;
  }

  function updateHistoryLabelStatus(id, reason) {
    if (reason) hiddenLabelReasons.set(id,reason);
    else hiddenLabelReasons.delete(id);
    const node = historyStatusNodes.get(id);
    if (node) {
      node.hidden = !reason;
      node.textContent = hiddenTagLine(reason);
    }
  }

  // Copy names the result and, for point picks, each pick with its G2 method label (card F3). Card MX3a item 4: a single
  // vertex or point copies all three ("X -15, Y 17.5, Z 5 mm"); a total copies "Total edge length 34.56 mm (3 edges)".
  function copyText(result = selectedResult()) {
    if (isTotalMode(aggregateMode)) {
      const total = totalResult();
      return total ? `${totalName(aggregateMode)} ${formatMeasurement(total, units(), precision()).text} (${totalCount(aggregateMode, aggregateGoodRefs.length)})` : '';
    }
    if (!result) return '';
    const formatted = formatMeasurement(result, units(), precision());
    const picks = entities.some(isPointRef) ? entities.map((entity, index) => `${index ? 'B' : 'A'}: ${isPointRef(entity)
      ? `${METHOD_LABELS[resolutions[index]?.snap || entity.snap]} (${pickLabel(entity)})` : pickLabel(entity)}`) : [];
    const axes = vertexAxes();
    return [axes ? axesWords(axes, vertexLocal()).label : `${resultLabel(result)}: ${formatted.text}`, ...picks].join('. ');
  }

  async function copySelected() {
    const result = selectedResult();
    if (!result && !isTotalMode(aggregateMode)) return;
    const text = copyText(result);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${text}`);
    } catch {
      notify('Clipboard access is unavailable.', 'error');
    }
  }

  // The History record for the shown result (Save result, and the keep control on the tag).
  function recordInput() {
    // Card MX3a item 4 (4A, coordinator call 1): a single vertex or point is one record, its result the X and `axes` all
    // three, whichever axis is chosen.
    const axes = vertexAxes();
    const result = axes ? axes[0] : selectedResult();
    const analyticAngle = result?.id === 'analytic_angle';
    return {bundleId:payload?.bundleId, generation:payload?.generation, entities, ...(axes ? {axes} : {}), ...(axes && vertexLocal() ? {coordinates:'local'} : {}),
      result, frame:result?.frame || (analyticAngle ? null : responseMetadata?.frame) || null,
      method:typeof result?.method === 'string' ? result.method : typeof responseMetadata?.method === 'string' ? responseMetadata.method : null,
      toleranceMm:Number.isFinite(result?.toleranceMm) ? result.toleranceMm : !analyticAngle && Number.isFinite(responseMetadata?.toleranceMm) ? responseMetadata.toleranceMm : null,
      notes, resolutions:entities.map((entity, index) => isPointRef(entity) ? resolutions[index] || null : null),
      cut:entities.some(onCap) ? normalizeSavedCut(entities.find(onCap)?.cut || currentCut()) : null};
  }

  // Card MX1 (7A, plan review gaps 26 and 27): turning Measure off clears the card and the unkept tag; kept tags stay.
  // History keeps the unkept result's record first, so it can be previewed later. A result already in History is not
  // saved twice. A full History saves nothing (its limit stands) and says why, so the result is never lost silently
  // (MX1 review 2): `{ok: false, reason}`; null when there was nothing to save.
  function recordUnkept({quiet = false} = {}) {
    const result = selectedResult();
    if (!result || history.records.some(record => sameMeasurement(record, currentMeasurement()))) return null;
    const outcome = history.save(recordInput());
    if (outcome.ok) return outcome.record;
    if (!quiet) notify(outcome.reason, 'warning');
    return {ok:false, reason:outcome.reason};
  }
  // Card 2.48 (R4 4A): `quiet`, Enter's leave, says nothing at all, not even History's full-list refusal.
  function finish({quiet = false} = {}) {
    const record = recordUnkept({quiet:true});
    clear();
    // Said after the clear, so no render in between drops it.
    if (record?.ok === false && !quiet) notify(record.reason, 'warning');
    return record;
  }

  // The shown result is History's newest record (MX3a visual 10): saving it again would only repeat it.
  const ALREADY_SAVED = 'Already saved to History.';
  function savedAlready() {
    const newest = history.records.at(-1);
    const shown = isTotalMode(aggregateMode) ? totalInput() : selectedResult() ? currentMeasurement() : null;
    return Boolean(newest && shown && sameMeasurement(newest, shown));
  }

  function saveSelected() {
    if (savedAlready()) { notify(ALREADY_SAVED, 'warning'); render(); return {ok:false, reason:ALREADY_SAVED}; }
    // Review m6 (coordinator ruling): in a Total mode Save result saves the total the card shows, as Keep does there.
    if (isTotalMode(aggregateMode)) return keepTotal();
    const outcome = history.save(recordInput());
    if (!outcome.ok) notify(outcome.reason, 'warning');
    render();
    return outcome;
  }

  // Card MX3a item 8: in a Total mode Clear clears the total's refs (Measure and the A and B picks stay).
  clearButton.addEventListener('click', () => { if (isTotalMode(aggregateMode)) clearAggregate(); else clear(); });
  copyButton.addEventListener('click', copySelected);
  saveButton.addEventListener('click', saveSelected);
  clearHistoryButton.addEventListener('click', () => { history.clear(); hiddenLabelReasons.clear(); setPreviewRecord(null, false); onHistoryPreview?.(null); render(); });
  pointControl.addEventListener('change', event => setPointToPoint(event.target.checked));
  legsControl.addEventListener('change', event => setLegs(event.target.checked));
  measureMode.addEventListener('change', event => setAggregateMode(event.target.value));
  coordinateControl.addEventListener('change', event => setCoordinateMode(event.target.value));
  for (const [slot,button] of Object.entries(frameButtons)) button.addEventListener('click', () => armFrameSlot(slot));
  frameClear.addEventListener('click', clearFrame);

  return {
    loadCapabilities,
    setCapabilities,
    setCoordinateMode,
    setAggregateMode,
    followSavedMode,
    pickAggregateEntity,
    removeLastAggregate,
    clearAggregate,
    armFrameSlot,
    pickFrameEntity,
    clearFrame,
    setActive,
    setModel,
    handleViewerChange,
    invalidatePartIds,
    pickEntity,
    seed,
    armSlot,
    removeSlot,
    selectResult,
    handleEscape,
    saveSelected,
    // Card MX1: Measure off (finish) and the Escape step that clears the result (recordUnkept, then clear).
    finish,
    recordUnkept,
    keepHistory(id, next) { const record = history.records.find(item => item.id === id); const outcome = history.keep(id,next); if (outcome.ok) carryOffset(record, Boolean(next)); render(); return outcome; },
    // The keep control on the tags (card F4 change 7).
    keepActive,
    // Card 2.54: the card's Keep, for K (main.js checks the button is on first: Keep off does nothing).
    pressKeep,
    unkeep,
    // Card 2.63: for main.js's Undo step of a Keep press.
    keptState,
    setKept,
    // Escape during a tag drag puts it back where the drag started.
    cancelDrag() {
      if (!tagDrag) return false;
      const node = tagDrag.id === 'active' ? dimensionLabel : keptLabelNodes.get(tagDrag.id);
      return Boolean(node?._tagGesture?.cancel());
    },
    get dragging() { return Boolean(tagDrag) && (tagDrag.id === 'active' ? !dimensionLabel.hidden : keptLabelNodes.has(tagDrag.id)); },
    get tags() {
      return [...tagPlacements.values()].map(placement => ({id:placement.id, hidden:Boolean(placement.hidden), reason:placement.reason || null,
        x:placement.x ?? null, y:placement.y ?? null, width:placement.width, height:placement.height, anchor:placement.anchor ? {...placement.anchor} : null,
        offset:offsetFor(placement.id) ? {...offsetFor(placement.id)} : null}));
    },
    removeHistory(id) { const removed = history.remove(id); hiddenLabelReasons.delete(id); if (previewRecord?.id === id) setPreviewRecord(null, false); render(); return removed; },
    clearHistory() { history.clear(); hiddenLabelReasons.clear(); setPreviewRecord(null, false); onHistoryPreview?.(null); render(); },
    // Card 2.10a (6.3b): the host's kept list for the model on screen (History and the kept tags come back).
    // Card 2.63: a restore is another route: every record it replaced leaves the Keep steps (its records take new ids).
    restoreHistory(list) {
      const count = history.restore(list); render();
      const ids = keptChangedIds();
      if (ids.length) keepChanged({elsewhere:true, ids});
      return count;
    },
    previewHistory(id) { const record = history.setPreview(id); setPreviewRecord(record); onHistoryPreview?.(record); renderHistory(); return record; },
    updateAnnotation,
    // Card UX1: draw again after a units or decimals change in Settings (the card, History, tags and details).
    render,
    clear,
    cutChanged,
    snapshot,
    restore,
    get active() { return active; },
    get armedSlot() { return armedSlot; },
    // The notice line's Measure step reads these (card B1): a finished pair, and the frame slot waiting for its pick.
    get pairFinished() { return pairFinished; },
    get framePickSlot() { return framePickSlot; },
    // Card 2.61 (B9-14): a Total mode counts only while it has picks or a total.
    get hasPendingPick() { return Boolean(armedSlot || framePickSlot || totalHeld()); },
    // Card 2.61: the mode on the card now.
    get aggregateMode() { return aggregateMode; },
    get hasContent() { return entities.length > 0 || Boolean(heldB) || results.length > 0 || notes.length > 0; },
    get framePickKind() { return framePickSlot ? {origin:'vertex',normal:'face',xDirection:'edge'}[framePickSlot] : null; },
    // Card 2.61: the mode stays while Measure is closed, but a closed tool arms no pick.
    get aggregatePickKind() { return !active ? null : aggregateMode === 'aggregate_area' ? 'face' : aggregateMode === 'aggregate_length' ? 'edge' : null; },
    get frame() { return frameState.current; },
    get coordinateMode() { return coordinateMode; },
    get localResults() { return structuredClone(localResults); },
    get aggregateRefs() { return structuredClone(aggregateRefs); },
    get aggregateAnswer() { return structuredClone(aggregateAnswer); },
    get descriptors() { return structuredClone(descriptors); },
    get history() { return history.records; },
    get entities() { return entities.slice(); },
    get results() { return results.slice(); },
    // Card F3.
    setPointToPoint,
    setLegs,
    // 2.12 review note 4: dispose() stops Inspect's request in flight.
    abortRequest() { requestAbort?.abort(); requestAbort = null; },
    // Card L23 (E1A), for checks: the Retry on offer, or null.
    get retryOffer() { return retryOffer ? {...retryOffer} : null; },
    settleLegs,
    idBufferFresh,
    copyText,
    // The switch as set, and whether clicks pick points now (the service resolves points).
    get pointToPoint() { return pointToPoint; },
    get pointPicks() { return pointPicks(); },
    // The origin slot is armed with Point to point on: exact points are offered there.
    get framePickPoints() { return framePickSlot === 'origin' && pointPicks(); },
    get legsOn() { return legsOn; },
    // Card U3, read only, for checks: what the Measure card shows.
    get card() { return card.model ? structuredClone(card.model) : null; },
    get keptActiveId() { return activeKeptId(); },
    get slots() { return structuredClone(slots()); },
    // MX3a open 3 (DECISIONS "MX3a open items"): the picks the model highlights. A Total mode draws no A and B (review m6),
    // so their highlight goes too; the total's own refs light as before (aggregateRefs).
    get highlightPicks() { return isTotalMode(aggregateMode) ? [] : structuredClone(slots().filter(Boolean)); },
    get resolutions() { return structuredClone(resolutions); },
    get heldB() { return structuredClone(heldB); },
    get pointMarks() { return placedPointMarks.map(mark => ({...mark, point:[...mark.point]})); },
    // Card 2.55, read only, for checks: where the ring on a live single point or vertex pick is drawn, or null.
    get pickRing() { return ringPlaced ? {...ringPlaced} : null; },
    get legs() { return legsDrawn ? structuredClone(legsDrawn) : null; },
    get legsIssue() { return legsIssue ? structuredClone(legsIssue) : null; },
    get legOrder() { return {...structuredClone(legState), order:legState.index === null ? null : LEG_ORDERS[legState.index].map(axis => LEG_NAMES[axis])}; },
    get legTimings() { return structuredClone(legTimings); },
  };
}
