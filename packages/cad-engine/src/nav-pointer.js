// Card NV2 (NV2 code review Minor 10): the navigation's pointer decisions as pure functions, so their sequences have unit
// tests. main.js keeps the side effects (the camera, the dot, the DOM); it asks these what a pointer event means.
import {dragButtonReleased} from './mouse-scheme.js';
import {dragZoomFactor, wheelZoomFactor} from './camera-nav.js';
import {pinchZoomFactor, scrollPanDelta} from './input-device.js';

// ---------------------------------------------------------------------------------------------------------------------
// The canvas view drag's pointers (sweep Minor 6, NV2 review Minor 6): pointerId -> pointerType. A primary press starts a
// new gesture for its own device only (isPrimary is per pointer type): it drops that type's pointers whose lift was lost,
// never another device's (a finger panning while the mouse presses stays counted).
// ---------------------------------------------------------------------------------------------------------------------
export function pressCanvasPointer(pointers, {id, type = 'mouse', primary = true} = {}) {
  if (primary) for (const [other, otherType] of [...pointers]) if (otherType === type) pointers.delete(other);
  pointers.set(id, type);
  return pointers;
}
// A lift or cancel: true when it was the last pointer (the canvas drag ends).
export function liftCanvasPointer(pointers, id) {
  pointers.delete(id);
  return pointers.size === 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// A navigation drag's pointer events (card NV2 items 2 and 5, sweep M1, m3, m4, NV2 review Minors 3, 4, 10). `drag` is
// main.js's navDrag: {pointerId, button, x, y, lastX, lastY, moved, slop}.
// ---------------------------------------------------------------------------------------------------------------------
// A pointermove: 'ignore' (no drag, or another pointer); 'end' with reason 'chord' (the drag's own button was let go
// while another stays down); 'wait' (within the slop: still a click); 'none' (no movement); 'begin' (the first step past
// the slop, its delta from the press, so nothing is lost) or 'step' (from the last move).
export function navMove(drag, {pointerId, x, y, buttons} = {}) {
  if (!drag || pointerId !== drag.pointerId) return {type: 'ignore'};
  if (dragButtonReleased(drag, {buttons})) return {type: 'end', reason: 'chord'};
  if (!drag.moved && drag.slop && Math.hypot(x - drag.x, y - drag.y) <= drag.slop) return {type: 'wait'};
  const dx = x - drag.lastX, dy = y - drag.lastY;
  if (!dx && !dy) return {type: 'none'};
  return {type: drag.moved ? 'step' : 'begin', dx, dy};
}

// Which pointer event ends the drag, and why: 'release' (pointerup), 'cancel' (pointercancel), 'lost-capture' (whether
// the drag moved or not: the dot shows from the press). Null when the event is another pointer's.
const END_REASONS = Object.freeze({pointerup: 'release', pointercancel: 'cancel', lostpointercapture: 'lost-capture'});
export function navEndReason(drag, {type, pointerId} = {}) {
  if (!drag || pointerId !== drag.pointerId) return null;
  return END_REASONS[type] || null;
}

// What an end does: the capture is let go unless it was already lost; the controls' end event and 'navend' fire only
// for a drag that moved; the dot hides.
export const navEndEffects = (drag, reason) => ({releaseCapture: reason !== 'lost-capture', ended: Boolean(drag?.moved), hideDot: true});

// NV2 review Minor 4: an orbit press held still whose dot shows (a mouse, pen or trackpad press, or a finger's touch-down).
export const heldOrbitPress = ({dotVisible = false, drag = null, touchPress = null, touchDrag = null} = {}) =>
  Boolean(dotVisible) && Boolean((drag && !drag.moved) || (touchPress && !touchDrag));

// Sweep Minor 3 and NV2 review Minor 4: Escape takes the gesture rung for a navigation drag that moved, a touch drag, or a
// held orbit press. It ends the drag and the press's release is no click (`clearClick`).
export function escapeNav(state = {}) {
  const takes = Boolean(state.drag?.moved) || Boolean(state.touchDrag) || heldOrbitPress(state);
  return {takes, end: takes, clearClick: takes};
}

// NV2 review Minor 3: a drag that starts, or that Escape or a camera action ends, marks its secondary press dragged (its
// K1 menu stays shut even if the release comes back within CLICK_MOVE_PX).
export const marksSecondary = (rightPress, drag) => Boolean(rightPress?.down && drag && rightPress.pointerId === drag.pointerId);

// Sweep Minor 4: the camera actions that end a live navigation or touch drag first: the jumps (`jumping`, main.js's
// JUMPING_CAMERA_ACTIONS) and the glides (views, Default, fits, zoom, Normal to, the projection, Reset).
export const GLIDING_CAMERA_ACTIONS = Object.freeze(['fit', 'zoom-in', 'zoom-out', 'zoom-selected', 'normal-to', 'projection', 'reset-inspection', 'view-default']);
export const cameraActionEndsDrag = (action, {jumping = []} = {}) => jumping.includes(action) || GLIDING_CAMERA_ACTIONS.includes(action) || String(action).startsWith('view-');

// ---------------------------------------------------------------------------------------------------------------------
// Wave 7 (NV2 code review "Rebase onto TX1", TX1 review Minor 13): a person's navigation step as camera inputs
// ({kind: 'orbit' | 'roll' | 'twist' | 'zoom' | 'pan', ...}), and the one door they reach the camera through
// (runNavInputs). Orbit, upright, roll, twist and zoom go through cameraNav's own methods, which scale them by Settings'
// Orbit speed and Zoom speed (TX1 item 13); a pan tracks the pointer 1:1 (there is no pan speed); a drag's recentre is no
// input and main.js calls it itself, unscaled.
// ---------------------------------------------------------------------------------------------------------------------
// A drag step: `action` is the drag's action for this step (Creo's zoom-roll already locked to 'zoom' or 'roll').
// `zoomAt(x, y)` is main.js's Zoom towards rule (the press point, or null for the view centre), the one the wheel, the
// pinch and touch take too (wave 7 stack review m2), applied to the drag's press point.
export function dragInputs(drag, action, {dx = 0, dy = 0} = {}, zoomAt = () => null) {
  if (action === 'orbit' || action === 'upright') return [{kind: 'orbit', pivot: drag.pivot, dx, dy, upright: action === 'upright'}];
  if (action === 'pan') return [{kind: 'pan', dx, dy}];
  if (action === 'zoom') return [{kind: 'zoom', factor: dragZoomFactor(dy, drag.zoomIn), at: drag.zoomAt ? zoomAt(drag.zoomAt.x, drag.zoomAt.y) : null}];
  if (action === 'roll') return [{kind: 'roll', dx}];
  return [];
}

// A wheel event as main.js's wheelZoom reads it (`seen`: the classifier's reading): a pinch zooms (never reversed), a
// trackpad's two-finger scroll pans, anything else is the wheel's zoom (a ctrl-large wheel is never reversed, NV2 review
// W15 Minor 14). Returns {action, inputs}, or null for nothing to do. `pageHeight()` is read only for a page-mode scroll pan.
export function wheelInputs(event, seen, {engine = 'other', reverse = false, shiftSpeed = 1, pageHeight = () => 800, zoomAt = () => null} = {}) {
  if (seen?.pinch) {
    if (seen.zoomSkip) return null;
    const factor = pinchZoomFactor(event, {engine});
    return factor !== 1 ? {action: 'pinch', inputs: [{kind: 'zoom', factor, at: zoomAt(event.clientX, event.clientY)}]} : null;
  }
  if (seen?.device === 'trackpad' && !event.ctrlKey) {
    const {dx, dy} = scrollPanDelta(event, {pageHeight: pageHeight()});
    return dx || dy ? {action: 'scroll-pan', inputs: [{kind: 'pan', dx, dy}]} : null;
  }
  const factor = wheelZoomFactor(event, {reverse: reverse && !seen?.ctrlLarge, shiftSpeed});
  return factor !== 1 ? {action: 'wheel', inputs: [{kind: 'zoom', factor, at: zoomAt(event.clientX, event.clientY)}]} : null;
}

// Safari's gesturechange factor (the classifier's gesture()): a zoom toward the gesture's point.
export const gestureInputs = (factor, at = null) => (factor > 0 && factor !== 1 ? [{kind: 'zoom', factor, at}] : []);

// A touch tracker step during a touch drag ({action: 'orbit' | 'pan', pivot} for one finger): one finger orbits about the
// pivot or pans (the pill's Pan hold); two fingers pan, pinch-zoom toward the fingers (`zoomAt`) and twist.
export function touchInputs(touchDrag, step, zoomAt = () => null) {
  if (step?.type === 'one') {
    return touchDrag?.action === 'orbit' ? [{kind: 'orbit', pivot: touchDrag.pivot, dx: step.dx, dy: step.dy, upright: false}]
      : [{kind: 'pan', dx: step.dx, dy: step.dy}];
  }
  if (step?.type !== 'two') return [];
  const inputs = [];
  if (step.pan.dx || step.pan.dy) inputs.push({kind: 'pan', dx: step.pan.dx, dy: step.pan.dy});
  if (step.scale !== 1) inputs.push({kind: 'zoom', factor: step.scale, at: zoomAt(step.at.x, step.at.y)});
  if (step.roll) inputs.push({kind: 'twist', angle: step.roll});
  return inputs;
}

// The one door: each input onto `nav` (camera-nav.js createCameraNav), in order.
export function runNavInputs(nav, inputs = []) {
  for (const input of inputs) {
    if (input.kind === 'orbit') nav.orbit(input.pivot, input.dx, input.dy, {upright: Boolean(input.upright)});
    else if (input.kind === 'roll') nav.roll(input.dx);
    else if (input.kind === 'twist') nav.twist(input.angle);
    else if (input.kind === 'zoom') nav.zoom(input.factor, input.at ?? null);
    else if (input.kind === 'pan') nav.pan(input.dx, input.dy);
  }
  return inputs.length;
}
