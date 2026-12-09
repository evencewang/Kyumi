import {viewerTimers} from './lifecycle.js';
import {capPinOffCut, fromXYZ, headOffsetOf, severityLabel, severityOf, targetText} from './pin-model.js';
import {pointPassesCuts} from './selection-model.js';
import {bindMarkDrag, floatHeadPosition, footAngle, forwardedPointerInit, HEAD_CLEARANCE, headOffsetFromDrop, pinLeader, severityKey} from './marks.js';
import {pinForm, pinFormKind} from './mark-shapes.js';
import {createPinHead, setHeadFace, setHeadGeometry} from './pin-head.js';
import {pinVisibility} from './pin-visibility.js';
import {blockedByTags, BUBBLE_RADIUS, bubbleFaded, bubbleSeverity, fanReach, fanRing, layoutPins} from './pin-layout.js';
import {createPinHoverCard} from './pin-hover-card.js';
import {LIST_HEAD_PX} from './comments-panel.js';

export {forwardedPointerInit};

// Drawing lab pins (cad-v3 design D5, cards F4, L1 and PN1). A DOM overlay outside the three-cad-viewer container (keys
// and Escape stay with the lab), positioned from each pin's point after every render. Each pin is a head (the raiser's
// face in a severity ring, card L1), a leader and a foot at the exact spot, shaped by what the pin is attached to (card
// H1: the feature form in ink with its white halo, and one solid 1 px leader, ink in Light and white in Dark, with no
// casing).
//
// Card PN1: a head at rest floats 36 px off its spot along the pin's direction as drawn, so it turns with the model (the
// rest quadrants are retired); a dragged head keeps a 3D offset from its spot and rides an explode. Whether a pin shows
// and whether it fades come from the one visibility model (pin-visibility.js): one 50% fade for a pin behind a part
// (facing away, or another surface nearer at its spot, as the app's Annotation3dPin.tsx) and for the other pins while an
// issue is open, never multiplied. Occlusion is recomputed about every 90 ms and never while the view is moving. While
// Place Pin is armed a ghost pin (head and leader at the fade level, the grey draft ring) follows the snap mark.
//
// Card PN2: when the view settles (the same 90 ms wait as occlusion, never during an orbit or a drag) the layout
// (pin-layout.js) nudges heads off each other, the Measure tags and the chrome, and merges crowded heads into a count
// bubble; between runs every head keeps its last nudge and every bubble its pins. A bubble clicked (or stepped into with
// ] or [) fans out into a ring of heads; the fan closes on an outside press, Escape or any view change. Hovering or
// focusing a head shows the small hover card (pin-hover-card.js), never on touch.

export const OCCLUSION_INTERVAL_MS = 90;
// Card 2.59: the hover card's clearance round a callout's mark, its half size (2.46's 24 px list head).
export const MARK_CARD_RADIUS = LIST_HEAD_PX / 2;
// Behind-a-cap needs no id buffer, so it keeps up while the view moves (an explode drag), at most this often.
export const CAP_INTERVAL_MS = 100;
const FACING_EPSILON = 1e-6;
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(isNumber);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// The ghost has no saved pin: no id and no dragged offset.
const GHOST_PIN = Object.freeze({id: 'ghost'});

// Occlusion decision (pure). Drafts and wireframe never fade. Facing away from the camera by the saved direction
// fades first. Then the GPU id buffer at the pin's screen point: whatever it shows (another part, or the pin's own
// part, such as the near wall of a bore) fades the pin when it is nearer the camera than the pin by more than the
// tolerance, as the app's occludedAt does (F2a correction 4). See-through parts and empty pixels never hide a pin.
// Without a picked depth (no float pick target) the older rule applies: another part there fades it.
export function pinOccluded({wireframe = false, draft = false, direction = null, towardsCamera = null, picked = null, pinPartId = null,
  pinDepth = null, depthTolerance = 0} = {}) {
  if (wireframe || draft) return false;
  if (finite3(direction) && finite3(towardsCamera) && dot(direction, towardsCamera) < -FACING_EPSILON) return true;
  if (!picked?.partId || picked.seeThrough) return false;
  if (isNumber(picked.depth) && isNumber(pinDepth)) return picked.depth < pinDepth - Math.max(0, depthTolerance);
  return picked.partId !== pinPartId;
}

// How much nearer than the pin the picked surface may be and still count as the pin's own spot. One pick texel is
// `texelWorld` mm across at the pin; a surface seen at a slant changes depth across it by the texel times the slope.
// Edges, vertices and centres sit where faces meet, so they get the steepest allowed slope.
export const MAX_DEPTH_SLOPE = 8;
export function pinDepthTolerance({texelWorld, direction = null, towardsCamera = null, target = 'face', floor = 0} = {}) {
  let slope = MAX_DEPTH_SLOPE;
  if ((target === 'face' || target === 'part') && finite3(direction) && finite3(towardsCamera)) {
    const cosine = Math.min(1, Math.abs(dot(direction, towardsCamera)));
    slope = Math.min(MAX_DEPTH_SLOPE, Math.sqrt(Math.max(0, 1 - cosine * cosine)) / Math.max(cosine, 1e-6));
  }
  return Math.max(isNumber(floor) ? floor : 0, (isNumber(texelWorld) ? texelWorld : 0) * (2 + 2 * slope));
}

// Is the pin facing the camera (the first occlusion test)? Separate so the id buffer is read only when it is.
export const pinFacing = (direction, towardsCamera) => !(finite3(direction) && finite3(towardsCamera) && dot(direction, towardsCamera) < -FACING_EPSILON);

// The head centre in canvas CSS px (card PN1): a dragged head at its 3D offset drawn on screen (`dragged`, the
// projection of the spot plus the offset); otherwise floating at rest (marks.js floatHeadPosition: 36 px along the pin's
// direction as drawn, easing to the up-right fallback when the face points at the viewer). `auto` says it is at rest.
export function pinHeadPosition(anchor, {dragged = null, along = null, sine = null} = {}) {
  if (!anchor || !isNumber(anchor.x) || !isNumber(anchor.y)) return null;
  if (dragged && isNumber(dragged.x) && isNumber(dragged.y)) return {x: dragged.x, y: dragged.y, auto: false};
  const rest = floatHeadPosition(anchor, {along, sine});
  return {x: rest.x, y: rest.y, auto: true, fallback: rest.fallback};
}

// How far a direction leans across the view: 1 in the screen plane, 0 pointing straight at or away from the viewer.
export const acrossView = (direction, towardsCamera) => finite3(direction) && finite3(towardsCamera)
  ? Math.sqrt(Math.max(0, 1 - Math.min(1, dot(direction, towardsCamera) ** 2))) : null;

// ---------------------------------------------------------------------------------------------------------------
// DOM overlay
// ---------------------------------------------------------------------------------------------------------------

const SVG = 'http://www.w3.org/2000/svg';
const svgElement = (name, attributes = {}) => {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
};
const round = value => Math.round(value * 100) / 100;

// `context` supplies the lab's state:
//   items()                 [{pin, draft, selected, target}] in drawing order (`selected` is the open issue; card L27:
//                           `target`, the pin's target text with its re-found entity, optional)
//   projector()             {project(world) → {x, y} canvas px or null, rect}
//   displayPoint(pin)       world point (saved point + explode offset)
//   partShown(partId)       false while the part is hidden
//   partClear(partId)       true while the part is at 0% opacity (card TX1 item 11: its pins fade)
//   userHidden(id)          true while the user hid the pin (Hide this pin), for the session (card PN1)
//   filteredOut(id)         true while a Place Pin menu filter leaves it out (PN3; false until then)
//   litId()                 the pin its right-click menu lights (menu C), or null
//   wireframe()             no fading in wireframe
//   viewSignature()         changes whenever the camera, explode, visibility or display changes
//   towardsCamera(world)    unit vector from the point towards the camera
//   floatStep()             a short world length (mm) along a pin's direction, to draw that direction on screen
//   rayAt(clientX, clientY) the view ray {origin, direction} through a client point (a head drag)
//   pickAt(x, y)            {partId, seeThrough, depth} of the face the GPU id buffer shows at a canvas point, or null
//   depthOf(world)          the point's distance along the view direction
//   depthTolerance(world, pin)  see pinDepthTolerance
//   canvas()                the viewer canvas, which receives forwarded wheel and non-left presses
//   onOpen(id)              a head was clicked without dragging
//   onHeadOffset(id, offset, phase)  a head was dragged ('move', 'end', 'cancel') or double-clicked ('reset', offset null)
//   cuts()                  the section state while a cut is on, else null (card F2b)
//   capTester({moving, pins})  a world point → true when a cut surface (cap) lies between the camera and it, built
//                           once per pass; null when there is no cut, or while moving when the pass would cost too much
//   onStates(states)        Map pin id → 'hidden' | 'filtered' | 'part' | 'cut' | null, whenever why a saved pin is not
//                           drawn changes
//   onHeadsMoved()          heads moved without a render (a drop, a reset, a pin shown or hidden): tags place again
//   raiser(pin)             the face a pin shows: {name, initials} (card L1; initials only, card S1)
//   footAlong(pin, world)   a world point a little way along an edge pin's edge from its spot, or null (the bar's angle)
//   viewHeld()              true while the view is being dragged (the explode slider, a press on the model): fading
//                           waits for the drag to end, however long it pauses (card F2b correction 8)
//   layoutRects()           card PN2: {tags, covers} client rects the heads keep clear of (Measure tags; the chrome,
//                           the Measure card among it)
//   hoverFacts(id)          card PN2: the hover card's content for a pin (pin-hover-card.js hoverCardContent), or null
//   behindMark(pin)         card 2.59: true while the pin stands behind its callout's issue mark (linked, on the anchor, the
//                           callout drawn now, one of the open pins the mark counts): nothing of it is drawn
//   markSpot(calloutId)     card 2.59: {mark (client rect), anchor (client px)} of a callout's drawn mark, or null
//   onPlaced({openId, behindMark})  card 2.59 fix round: after each place, the open pin and the callout whose mark it
//                           stands behind (or null), so the callout's ring follows it
// `cardHost` is where the hover card goes (the menu slot, above the tags and the cube), positioned in its px.
// Card L3: `doc`, the viewer's document (comment-controller.js), so its listeners go with the viewer.
export function createPinOverlay({host, stage, context, cardHost = null, doc: viewerDoc = null}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(viewerDoc || host?.ownerDocument);
  const markers = new Map();
  const leaders = new Map();
  // Behind a part (occlusion), per pin: fed into the visibility model.
  let occluded = new Map();
  // Pins behind a cap (card F2b change 2): tested when the view settles and, throttled, while it moves; they count as
  // hidden by the cut.
  let capped = new Map();
  let stateKey = '';
  let capTimer = 0;
  let lastCapRun = -Infinity;
  let lastSignature = null;
  let lastRun = 0;
  let timer = 0;
  let runs = 0;
  let placed = [];
  let drag = null;
  // The ghost pin while placing (card PN1 item 10): {world, direction} at the snap mark, or null.
  let ghost = null;
  let ghostPlaced = null;
  // Card PN2: the last layout (nudges and bubbles), kept while the view moves; the open fan; the bubbles' buttons.
  let layout = {nudges: new Map(), bubbles: [], memberOf: new Map(), blocked: new Set(), covered: new Set()};
  let layoutKey = '';
  let layoutRuns = 0;
  let layoutMs = [];
  let fan = null;
  let layoutTimer = 0;
  let lastViewChange = -Infinity;
  const bubbleButtons = new Map();
  let bubblesPlaced = [];
  const doc = viewerDoc || host?.ownerDocument || globalThis.document;
  // No card while a right-click menu holds the close layer, or while menu C lights a pin (wave 1 visual 1).
  const cardAllowed = () => context.dismiss?.()?.kind !== 'menu' && !context.litId?.();
  // Card 2.59 (B9-7): the card asked for from a callout's mark ({pinId, calloutId}) sits at the mark, not at a head.
  let markCard = null;
  const hoverCard = cardHost ? createPinHoverCard({host: cardHost, facts: id => context.hoverFacts?.(id) || null, where: id => cardSpot(id), allowed: cardAllowed, doc}) : null;
  // Any press hides the card (a click, a drag, the start of an orbit); it shows again on the next hover.
  if (hoverCard) doc.addEventListener('pointerdown', () => hoverCard.hide(), true);
  // Escape dismisses the card (code review 14, the WAI-ARIA tooltip pattern); the key still goes on to the Escape ladder.
  if (hoverCard) doc.addEventListener('keydown', event => { if (event.key === 'Escape') hoverCard.hide(); }, true);

  host?.addEventListener('contextmenu', event => event.preventDefault());
  // One layer of leaders under every head.
  const leaderLayer = host ? svgElement('svg', {class: 'pin-leaders', 'aria-hidden': 'true'}) : null;
  if (leaderLayer) host.prepend(leaderLayer);

  const entryFor = id => placed.find(entry => entry.id === id) || null;
  const itemFor = id => context.items().find(candidate => candidate.pin.id === id) || null;

  // A head drag (card PN1 item 3): the head follows the pointer on the plane through its current point that faces the
  // camera; the offset is stored in mm from the spot's drawn point.
  function startDrag(id) {
    if (context.canMove && !context.canMove(id)) return null; // Card L43: a head this person may not move stays put
    const entry = entryFor(id);
    const item = itemFor(id);
    if (!entry || entry.hidden || !entry.canvas || !entry.world || !item) return null;
    const {rect} = context.projector();
    const towards = context.towardsCamera(entry.world);
    if (!finite3(towards)) return null;
    const offset = headOffsetOf(item.pin);
    const planePoint = offset ? [entry.world[0] + offset.x, entry.world[1] + offset.y, entry.world[2] + offset.z] : [...entry.world];
    drag = {id, startOffset: offset, planePoint, normal: towards, client: {x: rect.left + entry.canvas.x, y: rect.top + entry.canvas.y}};
    markers.get(id)?.classList.add('is-dragging');
    hoverCard?.hide();
    closeFan();
    return drag;
  }
  function dragTo(start, dx, dy) {
    const entry = entryFor(start.id);
    if (!entry?.world) return;
    const {rect} = context.projector();
    // The head stays inside the canvas.
    const inside = (value, low, high) => low > high ? (low + high) / 2 : Math.min(high, Math.max(low, value));
    const x = inside(start.client.x + dx, rect.left + HEAD_CLEARANCE, rect.left + rect.width - HEAD_CLEARANCE);
    const y = inside(start.client.y + dy, rect.top + HEAD_CLEARANCE, rect.top + rect.height - HEAD_CLEARANCE);
    const offset = headOffsetFromDrop({ray: context.rayAt(x, y), planePoint: start.planePoint, viewDirection: start.normal, spot: entry.world});
    if (!offset) return;
    context.onHeadOffset(start.id, offset, 'move');
    place();
  }
  function endDrag(start, phase) {
    markers.get(start.id)?.classList.remove('is-dragging');
    drag = null;
    if (phase === 'cancel') context.onHeadOffset(start.id, start.startOffset, 'cancel');
    else context.onHeadOffset(start.id, headOffsetOf(itemFor(start.id)?.pin) || start.startOffset, 'end');
    // Tags avoid heads: place them too.
    place();
    context.onHeadsMoved?.();
    requestOcclusion();
  }

  // Double-click: back to floating at rest. Nothing to save when the head is already at rest.
  function resetOffset(id) {
    if (context.canMove && !context.canMove(id)) return; // Card L43: its double-click reset is dead too
    const entry = entryFor(id);
    if (entry && entry.auto) return;
    context.onHeadOffset(id, null, 'reset');
    place();
    context.onHeadsMoved?.();
    requestOcclusion();
  }

  function markerFor(id) {
    let marker = markers.get(id);
    if (marker) return marker;
    marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'pin-marker';
    marker.dataset.pinId = id;
    marker.append(createPinHead({className: 'pin-head', size: 42}));
    // Before the drag binding: its right and middle presses are forwarded to the canvas (card PN2, see noteForward).
    marker.addEventListener('pointerdown', noteForward);
    // A drag moves the head; a click without a drag opens the pin; a double-click puts it back at rest (F4 change 4).
    const gesture = bindMarkDrag(marker, {
      start: () => startDrag(marker.dataset.pinId),
      move: (start, dx, dy) => dragTo(start, dx, dy),
      end: start => endDrag(start, 'end'),
      cancel: start => endDrag(start, 'cancel'),
      click: () => context.onOpen(marker.dataset.pinId),
      reset: () => resetOffset(marker.dataset.pinId),
      canvas: () => context.canvas(),
    });
    marker._gesture = gesture;
    // The hover card (card PN2): a mouse or pen hover, or keyboard focus that shows; never a touch.
    marker.addEventListener('pointerenter', event => { if (!drag) { markCard = null; hoverCard?.request(marker.dataset.pinId, {pointerType: event.pointerType}); } });
    marker.addEventListener('pointerleave', () => hoverCard?.release(marker.dataset.pinId));
    marker.addEventListener('focus', () => { markCard = null; hoverCard?.request(marker.dataset.pinId, {pointerType: 'keyboard', focusVisible: marker.matches?.(':focus-visible') ?? false}); });
    marker.addEventListener('blur', () => hoverCard?.release(marker.dataset.pinId));
    host.append(marker);
    markers.set(id, marker);
    return marker;
  }

  function leaderFor(id) {
    let group = leaders.get(id);
    if (group) return group;
    group = svgElement('g', {class: 'pin-leader', 'data-pin-id': id});
    // The foot is drawn over the leader's start, as the canvas's pin draws it: its white halo, then its ink.
    const foot = svgElement('g', {class: 'pin-foot'});
    foot.append(svgElement('path', {class: 'pin-foot-halo'}), svgElement('path', {class: 'pin-foot-ink'}));
    group.append(svgElement('line', {class: 'mark-leader'}), foot);
    leaderLayer.append(group);
    leaders.set(id, group);
    return group;
  }

  // The leader from the spot to the head's halo, and the foot at the spot (cards L1 and H1). The foot stays at the spot
  // when the head is dragged: only the leader stretches. An edge foot lies along the edge as drawn (`angle`, degrees).
  function drawLeader(group, {anchor, head, open, foot, angle}) {
    const [line, feet] = group.children;
    const segment = pinLeader({anchor, head, open});
    line.style.display = segment ? '' : 'none';
    if (segment) { line.setAttribute('x1', round(segment.x1)); line.setAttribute('y1', round(segment.y1)); line.setAttribute('x2', round(segment.x2)); line.setAttribute('y2', round(segment.y2)); }
    if (!feet) return;
    if (group.dataset.foot !== foot) {
      group.dataset.foot = foot;
      const form = pinForm(foot);
      const [halo, ink] = feet.children;
      halo.setAttribute('d', form.halo);
      ink.setAttribute('d', form.ink);
    }
    const turn = foot === 'edge' && isNumber(angle) ? angle : 0;
    feet.setAttribute('transform', `translate(${round(anchor.x)} ${round(anchor.y)})${turn ? ` rotate(${turn})` : ''}`);
  }

  // The edge dash's angle: the edge's direction at the spot, projected. An edge seen end on keeps its last angle.
  const footAngles = new Map();
  function edgeFootAngle(pin, world, screen, project) {
    const along = context.footAlong?.(pin, world);
    const angle = along ? footAngle(screen, project(along)) : null;
    if (angle !== null) footAngles.set(pin.id, angle);
    return footAngles.get(pin.id) ?? 0;
  }

  // Where a head sits: its dragged 3D offset drawn on screen, else floating along the pin's direction as drawn.
  function headAt(pin, world, screen, project, direction) {
    const offset = headOffsetOf(pin);
    if (offset) {
      const dragged = project([world[0] + offset.x, world[1] + offset.y, world[2] + offset.z]);
      if (dragged) return {...pinHeadPosition(screen, {dragged}), offset};
    }
    const step = context.floatStep?.() || 1;
    const along = direction ? project([world[0] + direction[0] * step, world[1] + direction[1] * step, world[2] + direction[2] * step]) : null;
    return {...pinHeadPosition(screen, {along, sine: direction ? acrossView(direction, context.towardsCamera(world)) : null}), offset: null};
  }

  // The ghost pin: a head with the grey draft ring and its leader, at the fade level, never taking the pointer. It exists
  // only while it is set (code review 3): its own class `pin-ghost`, never a `.pin-marker`, so pin counts and the heads'
  // order are unchanged.
  let ghostMarker = null;
  let ghostLeader = null;
  function removeGhost() {
    ghostMarker?.remove(); ghostLeader?.remove();
    ghostMarker = null; ghostLeader = null; ghostPlaced = null;
  }
  function drawGhost(project, toStage, rect) {
    if (!host) return;
    if (!ghost) { removeGhost(); return; }
    if (!ghostMarker) {
      ghostMarker = document.createElement('div');
      ghostMarker.className = 'pin-ghost is-faded';
      ghostMarker.setAttribute('aria-hidden', 'true');
      ghostMarker.append(createPinHead({className: 'pin-head', size: 42}));
      host.append(ghostMarker);
      ghostLeader = svgElement('g', {class: 'pin-ghost-leader is-faded'});
      ghostLeader.append(svgElement('line', {class: 'mark-leader'}));
      leaderLayer.append(ghostLeader);
    }
    setHeadFace(ghostMarker.firstElementChild, context.raiser?.(null) || null);
    const screen = project(ghost.world);
    const centre = screen ? headAt(GHOST_PIN, ghost.world, screen, project, ghost.direction) : null;
    ghostMarker.hidden = !centre;
    ghostLeader.style.display = centre ? '' : 'none';
    ghostPlaced = centre ? {x: rect.left + centre.x, y: rect.top + centre.y, anchor: {x: rect.left + screen.x, y: rect.top + screen.y}, fallback: centre.fallback} : null;
    if (!centre) return;
    const at = toStage(centre);
    ghostMarker.style.left = `${at.x}px`;
    ghostMarker.style.top = `${at.y}px`;
    drawLeader(ghostLeader, {anchor: toStage(screen), head: at, open: false});
  }

  function place() {
    if (!host) return;
    const items = context.items();
    const ids = new Set(items.map(item => item.pin.id));
    // A removed marker ends its drag (its pointer capture goes with it; lostpointercapture then fires at the document).
    for (const [id, marker] of markers) if (!ids.has(id)) { if (drag?.id === id) drag = null; marker.remove(); markers.delete(id); occluded.delete(id); footAngles.delete(id); }
    for (const [id, group] of leaders) if (!ids.has(id)) { group.remove(); leaders.delete(id); }
    for (const id of [...capped.keys()]) if (!ids.has(id)) capped.delete(id);
    placed = [];
    // No pins and no ghost: nothing to draw and no occlusion to watch, so a model without pins costs nothing per frame.
    if (!items.length && !ghost) {
      removeGhost();
      drawBubbles([]);
      hoverCard?.hide();
      lastSignature = null; reportStates(new Map());
      context.onPlaced?.({openId: null, behindMark: null});
      return;
    }
    const {project, rect} = context.projector();
    const stageRect = stage.getBoundingClientRect();
    const toStage = point => ({x: rect.left - stageRect.left + point.x, y: rect.top - stageRect.top + point.y});
    const wireframe = context.wireframe();
    // The cut is world-fixed while parts move, so a pin's drawn (exploded) point is what it tests (F2b change 2).
    const cuts = context.cuts?.() || null;
    const openId = items.find(item => item.selected && !item.draft)?.pin.id || null;
    const litId = context.litId?.() || null;
    const states = new Map();
    const drawn = [];
    // A focused head that merges into a bubble hands the focus to the bubble (code review 11).
    const active = doc?.activeElement;
    const focusedId = active && typeof active.closest === 'function' && active.closest('.pin-marker') === active ? active.dataset.pinId : null;
    for (const {pin, draft, selected, target} of items) {
      const marker = markerFor(pin.id);
      const group = leaderFor(pin.id);
      const world = context.displayPoint(pin);
      const partShown = Boolean(world) && context.partShown(pin.anchor?.partId);
      // Card MX2: a cut surface pin is hidden by the cut while the cut is not its own.
      const cutAway = Boolean(cuts && world && !pointPassesCuts(world, cuts)) || (!draft && capPinOffCut(pin, cuts));
      const visibility = pinVisibility({userHidden: context.userHidden?.(pin.id) === true, filteredOut: context.filteredOut?.(pin.id) === true,
        partShown, cutAway, behindCap: Boolean(cuts) && capped.get(pin.id) === true, behindPart: !wireframe && occluded.get(pin.id) === true,
        otherIssueOpen: Boolean(openId) && openId !== pin.id, partClear: context.partClear?.(pin.anchor?.partId) === true, lit: litId === pin.id, draft, open: openId === pin.id});
      if (!draft) states.set(pin.id, visibility.hiddenBy);
      // Card 2.59 (B9-9): a pin standing behind its callout's mark is not drawn and not placed: no head, leader or foot, no
      // bubble. A draw-time rule beside the visibility model, never a hidden reason, so its state stays as reported.
      const behindMark = visibility.shown && !draft && context.behindMark?.(pin) === true;
      const screen = visibility.shown && !behindMark ? project(world) : null;
      const direction = fromXYZ(pin.normal);
      const natural = screen ? headAt(pin, world, screen, project, direction) : null;
      // Wave 1 visual 5 and 6: a foot under the parts tree, the side card or the Measure card hides the pin (the last
      // layout says which; the draft and a dragged head always show).
      const underChrome = Boolean(natural) && !draft && drag?.id !== pin.id && layout.covered.has(pin.id);
      // Wave 1 visual 2: a head the layout could not clear of a Measure tag fades, as a pin behind a part does.
      const isFaded = visibility.faded || (!draft && layout.blocked.has(pin.id));
      const open = Boolean(selected) && !draft;
      // A saved pin's ring is its severity (one stored without a severity shows as Major). A draft's ring is dashed; it is
      // grey ('draft') until the compose box has a severity, then that severity's colour (Jimmy, round 7 option A).
      const severity = draft && !severityOf(pin.severity) ? 'draft' : severityKey(pin.severity);
      const foot = pinFormKind(pin.anchor?.target);
      marker.classList.toggle('is-draft', Boolean(draft));
      marker.classList.toggle('is-selected', open);
      marker.classList.toggle('is-faded', isFaded);
      marker.classList.toggle('is-lit', litId === pin.id);
      group.classList.toggle('is-faded', isFaded);
      if (marker.dataset.severity !== severity) marker.dataset.severity = severity;
      const head = marker.firstElementChild;
      if (head.dataset.open !== String(open)) setHeadGeometry(head, {open});
      const raiser = context.raiser?.(draft ? null : pin) || null;
      setHeadFace(head, raiser);
      marker.dataset.face = head.dataset.face;
      marker.setAttribute('aria-pressed', String(open));
      const by = raiser?.name ? `, raised by ${raiser.name}` : '';
      // Commas, never "·" (card S1); "on" marks where the target starts (S1 review 4).
      const label = draft ? `Draft pin on ${targetText(pin)}${by}` : `Pin: ${pin.title}, ${severityLabel(pin.severity)}, on ${target || targetText(pin)}${by}`; // L27: `target`, the re-found entity
      if (marker.getAttribute('aria-label') !== label) marker.setAttribute('aria-label', label);
      // Card PN2: the hover card shows the title (and more); the browser's own tooltip (the old `title`) is no longer set.
      const entry = {id: pin.id, draft: Boolean(draft), selected: open, hidden: !natural || underChrome, underChrome, hiddenReason: visibility.hiddenBy, partShown, cutAway,
        behindMark: behindMark ? pin.calloutId : null,
        faded: isFaded, reasons: visibility.reasons, opacity: visibility.opacity, lit: litId === pin.id, severity, foot,
        footAngle: null, face: head.dataset.face, initials: raiser?.initials ?? null,
        auto: Boolean(natural?.auto), fallback: natural?.auto ? round(natural.fallback) : null, headOffset: natural?.offset ? {...natural.offset} : null,
        x: null, y: null, canvas: null, natural: natural ? {x: natural.x, y: natural.y} : null, nudge: null, bubble: null, fanned: false,
        anchor: screen && natural ? {x: rect.left + screen.x, y: rect.top + screen.y} : null, anchorCanvas: screen && natural ? {x: screen.x, y: screen.y} : null, world};
      placed.push(entry);
      if (natural && !underChrome) drawn.push({entry, marker, group, screen, open, foot, angle: foot === 'edge' ? edgeFootAngle(pin, world, screen, project) : null});
      else { marker.hidden = true; group.style.display = 'none'; }
    }
    // Card PN2: where each head sits under the last layout (a nudge, a bubble, or a fanned ring), then draw.
    const bubbles = arrange(drawn, rect);
    for (const {entry, marker, group, screen, open, foot, angle} of drawn) {
      const inBubble = entry.bubble && !entry.fanned;
      marker.hidden = Boolean(inBubble);
      marker.classList.toggle('is-fanned', entry.fanned);
      group.style.display = '';
      const at = toStage(entry.canvas);
      if (!inBubble) { marker.style.left = `${at.x}px`; marker.style.top = `${at.y}px`; }
      drawLeader(group, {anchor: toStage(screen), head: at, open: open && !inBubble, foot, angle});
      entry.footAngle = foot === 'edge' ? footAngles.get(entry.id) ?? null : null;
      entry.x = rect.left + entry.canvas.x; entry.y = rect.top + entry.canvas.y;
      entry.stage = at;
      entry.stageAnchor = toStage(screen);
    }
    drawBubbles(bubbles, toStage, rect);
    if (focusedId) {
      const merged = placed.find(entry => entry.id === focusedId);
      if (merged?.bubble && !merged.fanned) bubbleButtons.get(merged.bubble)?.focus?.({preventScroll: true});
    }
    drawGhost(project, toStage, rect);
    reportStates(states);
    syncHoverCard();
    resumeFan();
    watchView();
    // Card 2.59 fix round: last, since lighting a callout draws again (and places the pins again).
    const openEntry = openId ? placed.find(entry => entry.id === openId) : null;
    context.onPlaced?.({openId, behindMark: openEntry?.behindMark ?? null});
  }

  // Heads under the last layout (card PN2). Each drawn pin's `entry.canvas` is set: its own place plus its nudge; for
  // a pin in a bubble, the bubble's centre (the middle of its pins' own places plus the bubble's nudge); in an open fan,
  // its place on the ring. A bubble whose pins are no longer at least two drawn does not show until the next layout.
  // Returns the bubbles to draw.
  function arrange(drawn, rect) {
    const byBubble = new Map();
    for (const item of drawn) {
      const key = layout.memberOf.get(item.entry.id);
      // The open, lit, dragged and draft pins stay plain heads even before the next layout says so.
      // Inside the open fan the open and the lit pins keep their place on the ring (code review 1: menu C on a fanned head).
      const inFan = fan?.key === key;
      const plain = item.entry.draft || drag?.id === item.entry.id || ((item.entry.selected || item.entry.lit) && !inFan);
      if (key && !plain) { if (!byBubble.has(key)) byBubble.set(key, []); byBubble.get(key).push(item); }
    }
    const shown = [];
    for (const bubble of layout.bubbles) {
      const members = byBubble.get(bubble.key);
      if (!members || members.length < 2) continue;
      const cx = members.reduce((sum, item) => sum + item.entry.natural.x, 0) / members.length + bubble.dx;
      const cy = members.reduce((sum, item) => sum + item.entry.natural.y, 0) / members.length + bubble.dy;
      const fanned = fan?.key === bubble.key;
      let centre = {x: cx, y: cy};
      if (fanned) {
        const ring = fanRing(members.length, {centre, bounds: {width: rect.width, height: rect.height}, covers: fan.covers});
        centre = {x: cx + ring.shift.x, y: cy + ring.shift.y};
        // The ring keeps the bubble's order (by id), the first at the top, clockwise.
        members.sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1)).forEach((item, index) => {
          item.entry.canvas = {x: centre.x + ring.offsets[index].x, y: centre.y + ring.offsets[index].y};
          item.entry.fanned = true;
          item.entry.bubble = bubble.key;
        });
      } else {
        for (const item of members) { item.entry.canvas = {...centre}; item.entry.bubble = bubble.key; }
      }
      shown.push({key: bubble.key, ids: members.map(item => item.entry.id).sort(), canvas: centre, fanned,
        severity: bubbleSeverity(members.map(item => item.entry.severity)), faded: bubbleFaded(members.map(item => item.entry.faded)) || (!fanned && layout.blocked.has(bubble.key))});
    }
    for (const item of drawn) {
      if (item.entry.canvas) continue;
      const nudge = drag?.id === item.entry.id || item.entry.draft ? null : layout.nudges.get(item.entry.id) || null;
      item.entry.nudge = nudge ? {dx: round(nudge.dx), dy: round(nudge.dy)} : null;
      item.entry.canvas = nudge ? {x: item.entry.natural.x + nudge.dx, y: item.entry.natural.y + nudge.dy} : {...item.entry.natural};
    }
    return shown;
  }

  // The count bubbles (card PN2, Pin extras 4): an ink disc with the count in a white halo, ringed in the worst severity
  // among its pins; faded only when all its pins are. A click (or a tap) fans it out; a click on a fanned bubble closes it.
  function bubbleFor(key) {
    let button = bubbleButtons.get(key);
    if (button) return button;
    button = doc.createElement('button');
    button.type = 'button';
    button.className = 'pin-bubble';
    button.dataset.bubble = key;
    const svg = svgElement('svg', {class: 'pin-bubble-disc', viewBox: '-21 -21 42 42', width: 42, height: 42, 'aria-hidden': 'true'});
    svg.append(svgElement('circle', {class: 'pin-bubble-halo', r: BUBBLE_RADIUS}), svgElement('circle', {class: 'pin-bubble-ring', r: BUBBLE_RADIUS - 4, 'stroke-width': 3}));
    const count = svgElement('text', {class: 'pin-bubble-count', x: 0, y: 0.5, 'text-anchor': 'middle', 'dominant-baseline': 'central'});
    svg.append(count);
    button.append(svg);
    button._count = count;
    // A drag that starts on a bubble does nothing, and its release is not a click (code review 9).
    button.addEventListener('pointerdown', event => { button._dragged = false; noteForward(event); });
    button._gesture = bindMarkDrag(button, {
      start: () => { button._dragged = true; return null; },
      click: () => { if (button._dragged) { button._dragged = false; return; } toggleFan(button.dataset.bubble); },
      canvas: () => context.canvas(),
    });
    host.append(button);
    bubbleButtons.set(key, button);
    return button;
  }

  function drawBubbles(bubbles, toStage = null, rect = null) {
    const keys = new Set(bubbles.map(bubble => bubble.key));
    for (const [key, button] of bubbleButtons) if (!keys.has(key)) { button.remove(); bubbleButtons.delete(key); }
    bubblesPlaced = [];
    for (const bubble of bubbles) {
      const button = bubbleFor(bubble.key);
      const at = toStage(bubble.canvas);
      button.style.left = `${at.x}px`;
      button.style.top = `${at.y}px`;
      if (button.dataset.severity !== bubble.severity) button.dataset.severity = bubble.severity;
      button.classList.toggle('is-faded', bubble.faded);
      button.classList.toggle('is-fanned', bubble.fanned);
      const count = String(bubble.ids.length);
      const text = button._count;
      if (text.textContent !== count) text.textContent = count;
      if (button.getAttribute('aria-expanded') !== String(bubble.fanned)) button.setAttribute('aria-expanded', String(bubble.fanned));
      const label = bubble.fanned ? `${count} pins, fanned out. Press to close.` : `${count} pins here. Press to fan them out.`;
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      bubblesPlaced.push({key: bubble.key, ids: bubble.ids, count: bubble.ids.length, severity: bubble.severity, faded: bubble.faded, fanned: bubble.fanned,
        x: rect.left + bubble.canvas.x, y: rect.top + bubble.canvas.y, canvas: {...bubble.canvas}});
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The layout (card PN2): run when the view settles, never while it moves
  // ---------------------------------------------------------------------------------------------------------------

  function runLayout() {
    // Nothing drawn (no pins, or the overlay was just cleared): nothing to lay out.
    if (!host || drag || context.viewHeld?.() || !placed.length) return false;
    const started = performance.now();
    const {rect} = context.projector();
    const toCanvas = box => ({x: box.left - rect.left, y: box.top - rect.top, width: box.width, height: box.height});
    const rects = context.layoutRects?.() || {tags: [], covers: []};
    // Pins hidden under the chrome by the last layout stay in: their feet are tested again.
    const heads = placed.filter(entry => entry.natural && (!entry.hidden || entry.underChrome)).map(entry => ({id: entry.id, x: entry.natural.x, y: entry.natural.y,
      anchor: entry.anchorCanvas, severity: entry.severity, faded: entry.faded,
      keep: entry.draft || entry.selected || entry.lit, fixed: entry.draft || entry.lit}));
    // A fan stays open (its pins together) only while all its pins are still drawn.
    if (fan && !fan.ids.every(id => heads.some(head => head.id === id))) closeFan({relayout: false});
    // A fan keeps its place and takes the room of its whole ring, so the heads round it nudge off the ring.
    const keep = fan ? [{ids: fan.ids, dx: fan.dx, dy: fan.dy, r: fanReach(fan.ids.length)}] : [];
    const hides = (rects.hides || []).map(toCanvas);
    const covers = (rects.covers || []).map(toCanvas);
    // The tags avoid the heads too: once the heads move, the tags are placed again, so the heads are laid out again
    // against where the tags went, a few times at most (wave 1 visual 2).
    let tags = (rects.tags || []).map(toCanvas);
    let changed = false;
    for (let pass = 0; pass < 3; pass++) {
      const next = layoutPins(heads, {tags, covers, hides, bounds: {width: rect.width, height: rect.height}, keepGroups: keep, previous: layout.memberOf});
      const key = [...[...next.nudges].map(([id, nudge]) => `${id}:${nudge.dx.toFixed(1)},${nudge.dy.toFixed(1)}`),
        ...next.bubbles.map(bubble => `${bubble.key}@${bubble.dx.toFixed(1)},${bubble.dy.toFixed(1)}`), `b:${[...next.blocked].join(',')}`,
        `c:${[...next.covered].join(',')}`].join(';');
      layout = next;
      if (key === layoutKey) break;
      layoutKey = key;
      changed = true;
      place(); context.onHeadsMoved?.();
      const after = (context.layoutRects?.()?.tags || []).map(toCanvas);
      const same = after.length === tags.length && after.every((box, index) => Math.abs(box.x - tags[index].x) < 0.5 && Math.abs(box.y - tags[index].y) < 0.5);
      tags = after;
      if (same) break;
    }
    // The tags may have moved once more after the last pass: which heads they cover is settled against where they are
    // now, without moving the heads again (so the tags stay put); those fade (wave 1 visual 2).
    const finalBlocked = new Set([...(layout.ringBlocked || []), ...blockedByTags(layout, heads, tags)]);
    if (finalBlocked.size !== layout.blocked.size || [...finalBlocked].some(id => !layout.blocked.has(id))) {
      layout.blocked = finalBlocked;
      layoutKey = `${layoutKey};final:${[...finalBlocked].join(',')}`;
      changed = true;
      place();
    }
    layoutRuns++;
    layoutMs.push({ms: performance.now() - started, heads: heads.length, changed});
    if (layoutMs.length > 50) layoutMs.shift();
    return changed;
  }

  // A layout on its own (what the heads keep clear of changed), once the view has been still for the settle wait. A view
  // change in the meantime leaves it to the settled occlusion pass.
  function scheduleLayout() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      layoutTimer = 0;
      const still = performance.now() - lastViewChange;
      if (still < OCCLUSION_INTERVAL_MS) { if (!timer) scheduleLayout(); return; }
      runLayout();
    }, OCCLUSION_INTERVAL_MS);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The fan (card PN2): a bubble's pins on a ring round it
  // ---------------------------------------------------------------------------------------------------------------

  function openFan(key) {
    const bubble = layout.bubbles.find(candidate => candidate.key === key);
    if (!bubble) return false;
    fan?.layer?.release();
    // The chrome the ring keeps clear of, as it is when the fan opens (code review 8).
    const {rect} = context.projector();
    // The Measure tags too (wave 1 visual rerun: a ring opened under a tag left heads under it).
    const around = context.layoutRects?.() || {};
    const covers = [...(around.covers || []), ...(around.tags || [])].map(box => ({x: box.left - rect.left, y: box.top - rect.top, width: box.width, height: box.height}));
    fan = {key, ids: [...bubble.ids], covers, layer: null, suspended: false, dx: bubble.dx, dy: bubble.dy};
    hoverCard?.hide();
    place();
    // Where the ring went (its shift off the edges and the chrome) is where the layout keeps it; the heads round it are
    // laid out again at once against the ring (the view is still).
    const shown = bubblesPlaced.find(item => item.key === key);
    const centroid = placed.filter(entry => fan.ids.includes(entry.id) && entry.natural);
    if (shown && centroid.length) {
      fan.dx = shown.canvas.x - centroid.reduce((sum, entry) => sum + entry.natural.x, 0) / centroid.length;
      fan.dy = shown.canvas.y - centroid.reduce((sum, entry) => sum + entry.natural.y, 0) / centroid.length;
    }
    registerFan();
    runLayout();
    context.onHeadsMoved?.();
    return true;
  }
  function closeFan({relayout = true} = {}) {
    if (!fan) return false;
    fan.layer?.release();
    fan = null;
    doc.removeEventListener('pointerdown', outsidePress, true);
    if (!host) return true;
    place();
    context.onHeadsMoved?.();
    if (relayout) requestOcclusion();
    return true;
  }
  function toggleFan(key) { if (fan?.key === key) closeFan(); else { closeFan({relayout: false}); openFan(key); } }
  // The fan is a surface on K1's close layer (dismiss.js, `context.dismiss`): an outside press closes it (a press on the
  // model is consumed, so it picks nothing), and Escape's menu rung closes it. Menu C opened on one of its heads replaces
  // it on the layer, but the fan stays on screen (code review 1) and takes the layer back once the menu has closed.
  // Without a close layer (the unit tests) the fan listens for outside presses itself.
  function registerFan() {
    if (!fan) return;
    const dismiss = context.dismiss?.();
    if (!dismiss) { doc.addEventListener('pointerdown', outsidePress, true); return; }
    const opened = fan;
    const button = bubbleButtons.get(opened.key);
    opened.suspended = false;
    opened.layer = dismiss.openLayer(button || host, {kind: 'pin-fan',
      parts: () => opened.ids.map(id => markers.get(id)).filter(Boolean),
      onClose: ({reason}) => {
        if (fan !== opened) return;
        opened.layer = null;
        // The canvas press a fanned head or the bubble forwards (a right or middle press) is not an outside press: the
        // fan takes the layer again at once (live check: menu C on a fanned head closed the ring).
        if (reason === 'model' && forwarding) { forwarding = false; registerFan(); return; }
        if (reason !== 'replaced') { closeFan(); return; }
        // Replaced: kept only when the new surface is menu C for one of its pins (lit just after the menu shows).
        opened.suspended = true;
        queueMicrotask(() => { if (fan === opened && opened.suspended && !opened.ids.includes(context.litId?.())) closeFan(); });
      }});
  }
  // The menu on a fanned head has closed (its pin is no longer lit): the fan takes the layer back.
  function resumeFan() {
    if (fan?.suspended && !fan.ids.includes(context.litId?.()) && !context.dismiss?.()?.open) registerFan();
  }
  // A head or the bubble forwards its right and middle presses to the canvas as a synthetic press, within the same task
  // (a later listener of the same press). A microtask would clear the flag between listeners, so a task (setTimeout)
  // ends it.
  let forwarding = false;
  function noteForward(event) {
    if (event.button === 0 || !fan) return;
    forwarding = true;
    setTimeout(() => { forwarding = false; }, 0);
  }
  // A press anywhere but the fanned bubble and its heads closes the fan (without a close layer).
  function outsidePress(event) {
    // Only a real press: a head forwards its right and middle presses to the canvas as synthetic events (code review 1).
    if (!fan || event.isTrusted === false) return;
    const target = event.target;
    const inside = target?.closest?.('.pin-bubble.is-fanned, .pin-marker.is-fanned');
    if (!inside) closeFan();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The hover card (card PN2)
  // ---------------------------------------------------------------------------------------------------------------

  // Where the card's pin is, in the card host's px: its head and its foot. Null when the head is not drawn as a head.
  function cardSpot(id) {
    if (markCard?.pinId === id) return markCardSpot(id, markCard.calloutId);
    const entry = placed.find(candidate => candidate.id === id);
    if (!entry || entry.hidden || !entry.stage || (entry.bubble && !entry.fanned)) return null;
    const hostRect = cardHost.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const shift = {x: stageRect.left - hostRect.left, y: stageRect.top - hostRect.top};
    // The other heads and bubbles the card should not cover (wave 1 visual 7).
    const avoid = [...placed.filter(other => other.id !== id && other.stage && !other.hidden && !(other.bubble && !other.fanned))
      .map(other => ({x: other.stage.x + shift.x, y: other.stage.y + shift.y, r: HEAD_CLEARANCE})),
    ...bubblesPlaced.map(bubble => ({x: bubble.x - stageRect.left + shift.x, y: bubble.y - stageRect.top + shift.y, r: BUBBLE_RADIUS}))];
    return {head: {x: entry.stage.x + shift.x, y: entry.stage.y + shift.y}, foot: entry.stageAnchor ? {x: entry.stageAnchor.x + shift.x, y: entry.stageAnchor.y + shift.y} : null, avoid};
  }
  // Card 2.59 (B9-7): from a callout's mark, the mark's centre is the head and the callout's anchor the foot, in the card
  // host's px, with the mark's half size as the clearance; the other heads and bubbles are avoided as for a head.
  function markCardSpot(id, calloutId) {
    const spot = context.markSpot?.(calloutId);
    if (!spot?.mark || !spot.anchor) return null;
    const hostRect = cardHost.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const shift = {x: stageRect.left - hostRect.left, y: stageRect.top - hostRect.top};
    const avoid = [...placed.filter(other => other.id !== id && other.stage && !other.hidden && !(other.bubble && !other.fanned))
      .map(other => ({x: other.stage.x + shift.x, y: other.stage.y + shift.y, r: HEAD_CLEARANCE})),
    ...bubblesPlaced.map(bubble => ({x: bubble.x - stageRect.left + shift.x, y: bubble.y - stageRect.top + shift.y, r: BUBBLE_RADIUS}))];
    return {head: {x: spot.mark.left + spot.mark.width / 2 - hostRect.left, y: spot.mark.top + spot.mark.height / 2 - hostRect.top},
      foot: {x: spot.anchor.x - hostRect.left, y: spot.anchor.y - hostRect.top}, radius: MARK_CARD_RADIUS, avoid};
  }
  // The card goes when its pin opens, is dragged, merges into a bubble or stops being drawn; it follows a nudge.
  function syncHoverCard() {
    if (!hoverCard) return;
    const {shownId, pendingId} = hoverCard.state;
    const id = shownId || pendingId;
    if (!id) return;
    if (!cardAllowed()) { hoverCard.hide(); return; }
    const entry = placed.find(candidate => candidate.id === id);
    // Card 2.59: a card at a mark follows the mark (its pin need not be drawn as a head).
    if (markCard?.pinId === id) {
      if (!entry || entry.selected || entry.draft || drag || !cardSpot(id)) { hoverCard.hide(); markCard = null; return; }
      if (shownId) hoverCard.position();
      return;
    }
    if (!entry || entry.hidden || entry.selected || entry.draft || drag || (entry.bubble && !entry.fanned)) { hoverCard.hide(); return; }
    if (shownId) hoverCard.position();
  }

  // Tell the list and the notice line when why a pin is not drawn changes (never on every frame).
  function reportStates(states) {
    const key = [...states].map(([id, reason]) => `${id}:${reason || ''}`).join('|');
    if (key === stateKey) return;
    stateKey = key;
    context.onStates?.(new Map(states));
  }

  // The app pauses occlusion while the view moves and throttles it to about every 90 ms. Here a view change (camera,
  // explode, visibility, display) restarts a 90 ms wait, so occlusion runs once the view has settled.
  function watchView() {
    const signature = context.viewSignature();
    if (signature === lastSignature) return;
    lastSignature = signature;
    lastViewChange = performance.now();
    // Card PN2: a view change hides the hover card and closes a fan; the layout runs again once the view settles.
    hoverCard?.hide();
    if (fan) closeFan({relayout: false});
    clearTimeout(timer);
    timer = setTimeout(runOcclusion, OCCLUSION_INTERVAL_MS);
    // While a cut is on, the cap test also runs during the movement, throttled (fading still waits for the view).
    if (!capTimer && context.cuts?.()) capTimer = setTimeout(runCapPass, Math.max(0, CAP_INTERVAL_MS - (performance.now() - lastCapRun)));
  }

  // Which saved pins a cap hides now (only pins whose part shows and whose point the cut keeps). Null while moving when
  // the test would cost too much: the last settled answer then holds until the view settles.
  function computeCapped(cuts, {moving = false} = {}) {
    const next = new Map();
    if (!cuts) return next;
    const tested = [];
    for (const item of context.items()) {
      const entry = placed.find(candidate => candidate.id === item.pin.id);
      if (entry?.world && !item.draft && entry.partShown && !entry.cutAway) tested.push([item.pin.id, entry.world]);
    }
    if (!tested.length) return next;
    const behind = context.capTester?.({moving, pins: tested.length});
    if (!behind) return moving ? null : next;
    for (const [id, world] of tested) next.set(id, Boolean(behind(world)));
    return next;
  }
  const sameMap = (a, b) => a.size === b.size && [...a].every(([id, value]) => b.get(id) === value);

  function runCapPass() {
    capTimer = 0;
    lastCapRun = performance.now();
    const next = computeCapped(context.cuts?.() || null, {moving: true});
    if (!next || sameMap(next, capped)) return;
    capped = next;
    place();
    context.onHeadsMoved?.();
  }

  // Pins or their states changed without a view change: throttled refresh.
  function requestOcclusion() {
    clearTimeout(timer);
    const wait = Math.max(0, OCCLUSION_INTERVAL_MS - (performance.now() - lastRun));
    timer = setTimeout(runOcclusion, wait);
  }

  function runOcclusion() {
    timer = 0;
    // Mid-drag: nothing fades; the lab calls settled() when the drag ends.
    if (context.viewHeld?.()) return;
    lastRun = performance.now();
    runs++;
    const wireframe = context.wireframe();
    const next = new Map();
    const all = context.items();
    const {project} = all.length ? context.projector() : {project: () => null};
    // Behind a cap: the id buffer cannot see caps, so the ray from the camera to each pin is tested against the cut
    // solids. Pins hidden only by a cap are tested again, so they come back when the view no longer hides them.
    const nextCapped = computeCapped(all.length ? context.cuts?.() || null : null);
    lastCapRun = performance.now();
    for (const item of all) {
      const entry = placed.find(candidate => candidate.id === item.pin.id);
      if (!entry || !entry.world || entry.hidden || item.draft) continue;
      const anchor = project(entry.world);
      const direction = item.pin.normal ? [item.pin.normal.x, item.pin.normal.y, item.pin.normal.z] : null;
      const towards = context.towardsCamera(entry.world);
      let picked = null;
      // The id buffer at the anchor itself, not at the head.
      if (!wireframe && pinFacing(direction, towards)) picked = anchor ? context.pickAt(anchor.x, anchor.y) : null;
      next.set(item.pin.id, pinOccluded({wireframe, draft: false, direction, towardsCamera: towards, picked, pinPartId: item.pin.anchor?.partId,
        pinDepth: context.depthOf(entry.world), depthTolerance: context.depthTolerance(entry.world, item.pin)}));
    }
    const changed = next.size !== occluded.size || [...next].some(([id, value]) => occluded.get(id) !== value);
    const cappedChanged = !sameMap(nextCapped, capped);
    occluded = next;
    capped = nextCapped;
    if (changed || cappedChanged) {
      place();
      // A pin shown or hidden moves heads without a render: tags place again (F4 carry-over).
      context.onHeadsMoved?.();
    }
    // A pin that just came out from behind a cap has not been checked for fading yet.
    if (cappedChanged) requestOcclusion();
    // Card PN2: the heads' layout, now the view has settled.
    runLayout();
  }

  return {
    place,
    // Rebuild after pins, the draft or the open pin changed; occlusion follows shortly.
    refresh() { place(); requestOcclusion(); },
    // The ghost pin while placing: {world, direction} at the snap mark, or null when the pointer leaves the model or
    // placing ends.
    setGhost(next) {
      const same = (!next && !ghost) || (next && ghost && next.world.every((value, index) => value === ghost.world[index])
        && String(next.direction) === String(ghost.direction));
      if (same) return;
      ghost = next ? {world: [...next.world], direction: next.direction ? [...next.direction] : null} : null;
      place();
    },
    clear() {
      cancelDrag();
      drag = null;
      for (const marker of markers.values()) marker.remove();
      for (const group of leaders.values()) group.remove();
      markers.clear(); leaders.clear(); footAngles.clear(); occluded = new Map(); capped = new Map(); placed = []; clearTimeout(timer); clearTimeout(capTimer); capTimer = 0;
      ghost = null;
      removeGhost();
      // Waves 1 to 5 review, Minor 3: the fan leaves the close layer too, so the next model's first click and Escape are
      // not taken by a stale entry.
      if (fan) { fan.layer?.release(); fan = null; doc.removeEventListener('pointerdown', outsidePress, true); }
      layout = {nudges: new Map(), bubbles: [], memberOf: new Map(), blocked: new Set(), covered: new Set()}; layoutKey = ''; clearTimeout(layoutTimer); layoutTimer = 0;
      drawBubbles([]);
      hoverCard?.hide();
      markCard = null;
      lastSignature = null; stateKey = '';
    },
    runOcclusionNow: runOcclusion,
    // Card PN2: the layout now (checks), or soon (what the heads keep clear of changed: it waits for a still view), the fan,
    // and the hover card.
    runLayoutNow: runLayout,
    relayout() { if (placed.length) scheduleLayout(); },
    // ] or [ into a bubble fans it (coordinator call): the pin's bubble, if it is in one.
    fanFor(id) { const key = layout.memberOf.get(id); return key && fan?.key !== key ? openFan(key) : Boolean(key); },
    openFan,
    closeFan: () => closeFan(),
    get fanOpen() { return Boolean(fan); },
    hideHoverCard: () => hoverCard?.hide(),
    // Card 2.59 (batch-2 R1 3A; B9-7, B9-10): the pointer over a callout's mark asks for its pin's card, placed at the mark;
    // off the mark it goes. The same content, delay and gate as a head's.
    requestMarkCard(pinId, calloutId, {pointerType = 'mouse'} = {}) {
      if (!hoverCard || !pinId || !calloutId) return false;
      const same = markCard?.pinId === pinId && markCard.calloutId === calloutId;
      if (!same) { hoverCard.hide(); markCard = {pinId, calloutId}; }
      const asked = hoverCard.request(pinId, {pointerType});
      if (!asked) markCard = null;
      // The same pin's card already shown at this mark: placed again at the mark as it is now.
      else if (hoverCard.state.shownId === pinId) hoverCard.position();
      return asked;
    },
    releaseMarkCard(pinId) {
      if (!markCard || (pinId && markCard.pinId !== pinId)) return;
      hoverCard?.release(markCard.pinId);
      markCard = null;
    },
    // A drag of the view ended: occlusion catches up now.
    settled() { requestOcclusion(); },
    // Escape during a head drag puts it back where the drag started.
    cancelDrag,
    get dragging() { return Boolean(drag && markers.has(drag.id)); },
    // Card L43 (2.22 review): the head being dragged, so a pin that can no longer move ends its drag.
    get dragId() { return drag && markers.has(drag.id) ? drag.id : null; },
    get state() {
      return {markers: placed.map(entry => ({...entry, world: entry.world ? [...entry.world] : null, canvas: entry.canvas && {...entry.canvas},
        anchor: entry.anchor && {...entry.anchor}, anchorCanvas: entry.anchorCanvas && {...entry.anchorCanvas}, reasons: [...entry.reasons],
        headOffset: entry.headOffset && {...entry.headOffset}, natural: entry.natural && {...entry.natural}, nudge: entry.nudge && {...entry.nudge},
        stage: entry.stage && {...entry.stage}, stageAnchor: entry.stageAnchor && {...entry.stageAnchor}})),
      ghost: ghostPlaced ? {...ghostPlaced, anchor: {...ghostPlaced.anchor}} : null, occlusionRuns: runs,
      bubbles: bubblesPlaced.map(bubble => ({...bubble, ids: [...bubble.ids], canvas: {...bubble.canvas}})), fan: fan ? {key: fan.key, ids: [...fan.ids]} : null,
      blocked: [...layout.blocked], covered: [...layout.covered],
      layoutRuns, layoutTimings: layoutMs.map(timing => ({...timing})), hoverCard: hoverCard ? hoverCard.state : null,
      markCard: markCard ? {...markCard} : null};
    },
  };

  function cancelDrag() {
    if (!drag) return false;
    const gesture = markers.get(drag.id)?._gesture;
    if (!gesture) { drag = null; return false; }
    return Boolean(gesture.cancel());
  }
}
