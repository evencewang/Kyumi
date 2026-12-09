// Card K1, the mouse scheme (DECISIONS "Mouse scheme and right-click menu", 26 Sep 2026, Jimmy: Onshape layout).
//
// - Left click picks and selects; a left drag on the model does nothing (the pill's Orbit and Pan holds still make the
//   left button orbit or pan, pill.js). Right drag orbits, middle drag pans, the wheel zooms.
// - Ctrl plus a right drag pans (a trackpad has no middle button). Card NV1a: the lab drives the camera itself and
//   buttonsFor (below) names Ctrl + right drag pan explicitly; no modifier reaches the viewer's controls.
// - The right-click menu opens on the release, only when the pointer moved no more than CLICK_MOVE_PX, with no time
//   limit, for every menu. The browser's contextmenu event is never used for timing (on macOS it fires on the press).
// - Mac: Ctrl+click is a right-click (a Ctrl+left press is the secondary press: a still release opens the menu, a drag
//   pans as a Ctrl+right-drag does). A two-finger trackpad click arrives as a right button already.
import {CLICK_MOVE_PX} from './hover-controller.js';
import {DBLCLICK_MS, DBLCLICK_PX} from './dismiss.js';

// three.js MOUSE: ROTATE 0, DOLLY 1, PAN 2; -1 is no action.
export const MOUSE_ACTION = Object.freeze({none: -1, rotate: 0, dolly: 1, pan: 2});

// Is this press the secondary (menu) press: the right button, or Ctrl with the left button on a Mac.
export const secondaryPress = (event, isMac = false) => Boolean(event) && (event.button === 2 || (isMac && event.button === 0 && Boolean(event.ctrlKey)));

// A still release: within CLICK_MOVE_PX of the press, however long it was held.
export const stillRelease = (press, release) => Boolean(press && release) && Number.isFinite(press.x) && Number.isFinite(release.x)
  && Math.hypot(release.x - press.x, release.y - press.y) <= CLICK_MOVE_PX;

// Review W15 Minor 2 (card NV2): the button a secondary press's release must be: the right button, or the left for a Mac
// Ctrl + click (`macCtrl`). A release of any other button never opens its menu.
export const secondaryReleaseButton = press => (press?.macCtrl ? 0 : 2);
// A chord: the secondary press's own button was let go while another stays down (the browser sends only a pointermove
// whose `buttons` lost its bit, no pointerup). Its menu is then off: the press counts as released, not still.
export const secondaryChordReleased = (press, event) => Boolean(press?.down) && event?.pointerId === press.pointerId
  && Number.isFinite(event?.buttons) && (event.buttons & (press.macCtrl ? 1 : 2)) === 0;

// What the release of a secondary press does: 'menu' opens the menu for where it was pressed, 'none' when it was a drag.
// NV2 review Minor 3: a press whose drag started (`dragged`: it passed the slop, even if it came back within
// CLICK_MOVE_PX) or that Escape or a camera action ended is no still release either.
export const secondaryRelease = (press, release) => !press?.dragged && stillRelease(press, release) ? 'menu' : 'none';

// A tree row's menu request (tree.js calls on its contextmenu event): 'wait' while the secondary press is still down
// (macOS fires the event on the press), 'open' right after a still release (Windows fires it after the release) or from
// the keyboard (no press), 'drop' after a drag.
export function treeMenuTiming({press = null, recentMs = 1000, now = 0} = {}) {
  if (!press) return 'open';
  if (press.down) return 'wait';
  if (!Number.isFinite(press.upAt) || now - press.upAt > recentMs) return 'open';
  return press.still ? 'open' : 'drop';
}

// ---------------------------------------------------------------------------------------------------------------------
// Card NV1a: the four mouse presets (DECISIONS "Navigation additions" 1, "Mouse presets and single-part Auto" 1 to 4,
// research/mouse-presets.md). The lab drives the camera itself (camera-nav.js); buttonsFor is the only place a press
// gets its action. Actions: orbit, upright (orbit that keeps the up axis, Onshape Alt), pan, zoom (drag up zooms in),
// roll, none, and Creo's zoom-roll (Ctrl + middle: vertical zooms, drag down zooms in; sideways rolls; the axis locks on
// the first AXIS_LOCK_PX). A modifier combination a preset does not name falls back to the button's plain action
// (coordinator call), so no combination is dead except the ones the table sets to none.
// ---------------------------------------------------------------------------------------------------------------------
export const NAV_ACTIONS = Object.freeze(['orbit', 'upright', 'pan', 'zoom', 'roll', 'zoom-roll', 'none']);
export const MOUSE_SCHEMES = Object.freeze(['onshape', 'solidworks', 'fusion', 'creo']);
export const DEFAULT_MOUSE_SCHEME = 'onshape';
export const MOUSE_SCHEME_LABELS = Object.freeze({onshape: 'Onshape', solidworks: 'SolidWorks', fusion: 'Fusion', creo: 'Creo'});

const buttonRows = (plain, rows = {}) => Object.freeze({plain, ...rows});
// Rows keyed by the modifiers held: 'ctrl', 'shift', 'alt', 'ctrl+shift' (and any other join of ctrl, shift, alt in that
// order). Left drag is none in every preset until box select (TODO 19); the pill's Orbit and Pan holds give it orbit or pan.
export const MOUSE_PRESETS = Object.freeze({
  onshape: Object.freeze({
    LEFT: buttonRows('none'),
    RIGHT: buttonRows('orbit', {ctrl: 'pan', alt: 'upright'}),
    MIDDLE: buttonRows('pan', {ctrl: 'pan', shift: 'pan', alt: 'pan', 'ctrl+shift': 'pan'}),
    shiftWheel: 1,
  }),
  solidworks: Object.freeze({
    LEFT: buttonRows('none'),
    RIGHT: buttonRows('none', {ctrl: 'none', alt: 'none'}),
    MIDDLE: buttonRows('orbit', {ctrl: 'pan', shift: 'zoom', alt: 'roll', 'ctrl+shift': 'orbit'}),
    // SolidWorks' faster zoom (coordinator call: twice the speed).
    shiftWheel: 2,
  }),
  fusion: Object.freeze({
    LEFT: buttonRows('none'),
    RIGHT: buttonRows('none', {ctrl: 'none', alt: 'none'}),
    MIDDLE: buttonRows('pan', {ctrl: 'pan', shift: 'orbit', alt: 'pan', 'ctrl+shift': 'zoom'}),
    shiftWheel: 1,
  }),
  creo: Object.freeze({
    LEFT: buttonRows('none'),
    RIGHT: buttonRows('none', {ctrl: 'none', alt: 'none'}),
    MIDDLE: buttonRows('orbit', {ctrl: 'zoom-roll', shift: 'pan', alt: 'orbit', 'ctrl+shift': 'orbit'}),
    // Creo's fine zoom (coordinator call: a quarter of the speed).
    shiftWheel: 0.25,
  }),
});

export const normalizeMouseScheme = value => (MOUSE_SCHEMES.includes(value) ? value : DEFAULT_MOUSE_SCHEME);

// Card NV2 (DECISIONS "Trackpad orbit and the pivot dot" 1, 2, 5 and 7; replaces NV1b's follow-up 6 map): one trackpad map
// in every preset. A one-finger click-drag (the left button) orbits, Option + it is upright (coordinator call, NV2); a
// still one-finger click still selects (the 4 px rule, main.js). A two-finger click arrives as the right button: its drag
// pans (Ctrl or Option + it pans too); a still two-finger click opens the menu (K1's still release). Pinch zooms and
// two-finger scroll pans (the wheel, main.js and input-device.js). Presets change only the mouse.
// Shift + a left drag is reserved for box select (TODO 19, ruling 7): it has no behaviour of its own yet and falls back to
// the plain orbit, as every unnamed modifier does.
export const TRACKPAD_MAP = Object.freeze({
  LEFT: buttonRows('orbit', {alt: 'upright'}),
  RIGHT: buttonRows('pan', {ctrl: 'pan', alt: 'pan'}),
});

// Card NV2 (ruling 6, coordinator calls): what a one-finger (left) press does on the trackpad map, from the lab's state.
// - a drawing session that can draw (AN1) keeps its stroke: 'none' (past 60 degrees, `leftOrbits`, it orbits);
// - the pill's Pan hold makes it pan (`hold` is pill.js oneFingerFor: 0 turns, 1 pans), as a finger does;
// - otherwise it orbits (the Orbit and Select holds, and with a tool armed: a still click still picks for the tool).
// Pin heads, GD&T boxes and their handles, the anchor handle and the section handle are page elements over the canvas: a
// press on one never reaches the navigation (navPressOwner, below), so their own drags keep priority.
export function trackpadOneFinger({hold = 0, drawing = false, leftOrbits = false} = {}) {
  if (leftOrbits) return 'orbit';
  if (drawing) return 'none';
  return hold === 1 ? 'pan' : 'orbit';
}

// Card NV2 (item 3): who owns a press. 'nav' only for a press on the viewer canvas itself; a press on a pin head, a GD&T box
// or its anchor handle, the section handle (page elements over the canvas) is 'own'. A drawing session's stroke is decided
// by trackpadOneFinger (the stroke is drawn from the canvas press).
export const navPressOwner = ({onCanvas = false} = {}) => (onCanvas ? 'nav' : 'own');

// Card NV2 (item 2; main.js sweep Major 1, DOT-DIAGNOSIS fix 4): the movement a press needs before its drag starts, for
// every mouse, pen and trackpad button and every map: more than CLICK_MOVE_PX (4 px) from the press, the same line the
// still rules draw (AS1's click, and K1's secondary release, whose drag starts at 5 px). Until then nothing moves, so a
// still click keeps its camera (the click still selects, the menu reads the view it was pressed on); the first step then
// applies the whole offset from the press. Touch keeps its own TOUCH_TAP_PX (input-device.js).
export const dragSlopFor = () => CLICK_MOVE_PX;

// The Ctrl a row names, per button. On a Mac, Command replaces Ctrl only in the rows that name Ctrl with a middle drag
// (and would for a left drag, since Ctrl + click is a right-click there); Ctrl + right drag stays Ctrl, as Onshape
// documents. The Windows key never counts.
const ctrlFor = (button, {ctrl = false, meta = false, isMac = false} = {}) => (isMac && button !== 'RIGHT' ? Boolean(meta) : Boolean(ctrl));

// The row key for the modifiers held on this button: 'plain', 'ctrl', 'shift', 'alt', 'ctrl+shift', ...
export function modifierKey(button, modifiers = {}) {
  const held = [ctrlFor(button, modifiers) && 'ctrl', modifiers.shift && 'shift', modifiers.alt && 'alt'].filter(Boolean);
  return held.length ? held.join('+') : 'plain';
}

// The action each button's drag makes in `preset` with these modifiers ({ctrl, shift, alt, meta, isMac}). Card NV1b:
// `rightMap` 'trackpad' (Input Trackpad, or Auto not yet decided or decided trackpad, input-device.js rightButtonMap)
// takes the buttons from TRACKPAD_MAP, whatever the preset says for a mouse. Card NV2: the left button too (the name
// `rightMap` is kept; it is the whole device map now).
export function buttonsFor(preset = DEFAULT_MOUSE_SCHEME, modifiers = {}, {rightMap = 'mouse'} = {}) {
  const table = MOUSE_PRESETS[normalizeMouseScheme(preset)];
  const pick = (button, source = table) => { const rows = source[button]; return rows[modifierKey(button, modifiers)] ?? rows.plain; };
  const trackpad = rightMap === 'trackpad';
  return {LEFT: trackpad ? pick('LEFT', TRACKPAD_MAP) : pick('LEFT'), MIDDLE: pick('MIDDLE'), RIGHT: trackpad ? pick('RIGHT', TRACKPAD_MAP) : pick('RIGHT')};
}

// The pill hold's left button (pill.js LEFT_BUTTON, three.js MOUSE numbers) as a navigation action.
export const leftHoldAction = left => (left === MOUSE_ACTION.rotate ? 'orbit' : left === MOUSE_ACTION.pan ? 'pan' : 'none');

// The one action a press makes: a left press follows the pill hold (Orbit or Pan), except a Mac Ctrl + left press, which
// is a right press (Ctrl + right drag); the middle and right follow the preset. `left` is the hold's three.js number.
// Card NV1b: `rightMap` as buttonsFor takes it (a Mac Ctrl + click is a right press, so it follows the right map too).
// Card NV2: on the trackpad map a left (one-finger) press follows `oneFinger` (trackpadOneFinger: 'orbit', 'pan' or
// 'none'), and an orbit reads the map's LEFT row for its modifiers (Option: upright); the pill's `left` is the mouse's.
// Where a left drag is decided: Shift + drag is reserved for box select (TODO 19), with no behaviour of its own yet.
export function pressAction(event, {preset = DEFAULT_MOUSE_SCHEME, isMac = false, left = MOUSE_ACTION.none, rightMap = 'mouse', oneFinger = 'orbit'} = {}) {
  if (!event) return 'none';
  const modifiers = {ctrl: Boolean(event.ctrlKey), shift: Boolean(event.shiftKey), alt: Boolean(event.altKey), meta: Boolean(event.metaKey), isMac};
  const buttons = () => buttonsFor(preset, modifiers, {rightMap});
  if (event.button === 0 && isMac && event.ctrlKey) return buttons().RIGHT;
  if (event.button === 0 && rightMap === 'trackpad') return oneFinger === 'orbit' ? buttons().LEFT : oneFinger === 'pan' ? 'pan' : 'none';
  if (event.button === 0) return leftHoldAction(left);
  if (event.button === 1) return buttons().MIDDLE;
  if (event.button === 2) return buttons().RIGHT;
  return 'none';
}

// Which way a drag zoom zooms in: up for every drag zoom except Creo's Ctrl + middle, where drag down zooms in (as Creo).
export const dragZoomIn = action => (action === 'zoom-roll' ? 'down' : 'up');

// Creo's Ctrl + middle drag: the first AXIS_LOCK_PX of movement decide the axis ('zoom' vertical, 'roll' sideways) for
// the rest of the drag; null until then.
export const AXIS_LOCK_PX = 5;
export const lockAxis = (dx, dy, px = AXIS_LOCK_PX) => (Math.hypot(dx, dy) < px ? null : Math.abs(dx) > Math.abs(dy) ? 'roll' : 'zoom');

// Shift + wheel's speed in a preset (SolidWorks faster, Creo fine, a plain zoom elsewhere).
export const shiftWheelSpeed = preset => MOUSE_PRESETS[normalizeMouseScheme(preset)].shiftWheel;

// ---------------------------------------------------------------------------------------------------------------------
// Card NV1a: a middle double-click fits (the browser's dblclick is left only). Two middle presses within DBLCLICK_MS and
// DBLCLICK_PX (dismiss.js, K1's one double-click rule), both still (the pointer never left DBLCLICK_PX of the first press
// between them), and no other button held (a chorded press never counts). The fit runs on the second press's release.
// ---------------------------------------------------------------------------------------------------------------------
// A button's bit in a pointer event's `buttons` (left 1, right 2, middle 4, back 8, forward 16).
export const buttonBit = button => ({0: 1, 1: 4, 2: 2, 3: 8, 4: 16})[button] || 0;
// A drag whose own button is no longer held (UX5-AS1-NV1a stack-top review, Major 3). With another button still down
// (a chord) the browser sends no pointerup for the released one, only a pointermove whose `buttons` lost its bit.
export const dragButtonReleased = (drag, event) => Boolean(drag) && Number.isFinite(event?.buttons) && (event.buttons & buttonBit(drag.button)) === 0;

// What a press does to the middle double-click (UX5-AS1-NV1a stack-top review, Minor 8): only a press on the canvas
// counts (a pin head's middle press arrives there as its forwarded copy); a middle press elsewhere (the pills, a menu, a
// pin head's own press before its copy) is left out without breaking the pair; any other press elsewhere breaks it.
export const middlePressRole = ({onCanvas = false, button = 0} = {}) => (onCanvas ? 'press' : button === 1 ? 'ignore' : 'reset');

export function createMiddleDoubleClick({ms = DBLCLICK_MS, px = DBLCLICK_PX} = {}) {
  let first = null;     // {x, y, at, released}
  let second = false;
  const far = (x, y) => !first || !Number.isFinite(x) || Math.hypot(x - first.x, y - first.y) > px;
  return {
    // A press of any button: `buttons` is the event's bitmask (4 = the middle alone).
    press({button, buttons, x, y, at}) {
      const alone = button === 1 && buttons === 4;
      if (!alone) { first = null; second = false; return; }
      if (first && first.released && !second && at - first.at <= ms && !far(x, y)) { second = true; return; }
      first = {x, y, at, released: false};
      second = false;
    },
    move({x, y}) { if (first && far(x, y)) { first = null; second = false; } },
    // Returns true when this release completes a middle double-click.
    release({button, x, y}) {
      if (!first || button !== 1) { first = null; second = false; return false; }
      if (far(x, y)) { first = null; second = false; return false; }
      if (second) { first = null; second = false; return true; }
      first.released = true;
      return false;
    },
    reset() { first = null; second = false; },
    get armed() { return Boolean(first); },
  };
}

// Card UX5 (coordinator, 26 Sep), made preset-aware by card NV1a: the mouse gestures as the shortcuts overlay lists them
// under "Move the view". shortcutGroups (lab-keymap.js) takes these rows as an input, so the presets change only this
// function and the overlay stays as it is. {label, keys} rows in plain English; with no arguments, Onshape's (the
// default). Card NV1b: `device` 'mouse' (and 'auto', which acts as a mouse until it decides) gives the preset's rows;
// 'trackpad' the one trackpad map and 'touch' the touch map, the same in every preset. On a Mac, Alt reads Option and a
// middle-drag Ctrl reads Command (Ctrl + right-drag stays Ctrl, as Onshape documents).
export function gestureRows(preset = DEFAULT_MOUSE_SCHEME, device = 'mouse', {isMac = false} = {}) {
  const alt = isMac ? 'Option' : 'Alt';
  const midCtrl = isMac ? 'Command' : 'Ctrl';
  // Card NV2: a one-finger click-drag orbits, a two-finger click-drag pans.
  if (device === 'trackpad') return [
    {label: 'Orbit', keys: ['One-finger click-drag']},
    {label: 'Upright orbit', keys: [`${alt} + one-finger click-drag`]},
    {label: 'Pan', keys: ['Two-finger scroll', 'Two-finger click-drag']},
    {label: 'Zoom', keys: ['Pinch']},
    {label: 'Menu', keys: ['Two-finger click']},
  ];
  if (device === 'touch') return [
    {label: 'Orbit', keys: ['One-finger drag']},
    {label: 'Pan', keys: ['Two-finger drag']},
    {label: 'Zoom', keys: ['Pinch']},
    {label: 'Roll', keys: ['Two-finger twist']},
    {label: 'Menu', keys: ['Two-finger tap']},
  ];
  const fit = {label: 'Fit all', keys: ['Middle double-click']};
  switch (normalizeMouseScheme(preset)) {
    case 'solidworks': return [
      {label: 'Orbit', keys: ['Middle-drag']},
      {label: 'Pan', keys: [`${midCtrl} + middle-drag`]},
      {label: 'Zoom', keys: ['Scroll']},
      {label: 'Drag zoom', keys: ['Shift + middle-drag']},
      {label: 'Roll', keys: [`${alt} + middle-drag`]},
      fit,
    ];
    case 'fusion': return [
      {label: 'Orbit', keys: ['Shift + middle-drag']},
      {label: 'Pan', keys: ['Middle-drag']},
      {label: 'Zoom', keys: ['Scroll']},
      {label: 'Drag zoom', keys: [`${midCtrl} + Shift + middle-drag`]},
      fit,
    ];
    case 'creo': return [
      {label: 'Orbit', keys: ['Middle-drag']},
      {label: 'Pan', keys: ['Shift + middle-drag']},
      {label: 'Zoom', keys: ['Scroll']},
      {label: 'Drag zoom', keys: [`${midCtrl} + middle-drag down`]},
      {label: 'Roll', keys: [`${midCtrl} + middle-drag sideways`]},
      fit,
    ];
    default: return [
      {label: 'Orbit', keys: ['Right-drag']},
      {label: 'Upright orbit', keys: [`${alt} + right-drag`]},
      {label: 'Pan', keys: ['Middle-drag']},
      {label: 'Pan on a trackpad', keys: ['Ctrl + right-drag']},
      {label: 'Zoom', keys: ['Scroll']},
      fit,
    ];
  }
}
