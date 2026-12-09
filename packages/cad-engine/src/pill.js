// Card U3: the bottom pill (Claude Design turn 4, 1E-a). Card UX2 redraws it in the confirmed order (DECISIONS "UI pass 2",
// round 2 item 4 and 5A, group 1, group 2 accepted, group 4 accepted): Select, Orbit, Pan (icons only; Select has no
// chevron) | Measure and Place Pin, each a split with its chevron | Normal to | the keyboard shortcuts button (pick K1).
// One tool on at a time: arming Measure or Place Pin lets Select go in the same click, and Select is held again once the
// tool is off.
//
// Navigation holds (Jimmy, 23 Sep: "the navigate buttons (pan, spin, cursor)"):
//   select  a click picks and a left drag does nothing; the right drag orbits and the middle drag pans (card K1, the
//           Onshape layout, mouse-scheme.js; the resting state);
//   orbit   a left drag orbits and a click picks nothing;
//   pan     a left drag pans and a click picks nothing.
// Select's second home for Selection Mode (S3): a right-click (Ctrl+click on a Mac), or a 500 ms press, opens the modes
// above the pill; the click that follows a long press does nothing.
// Measure's chevron opens the Measure menu (row.js places it upward) and never arms. Place Pin's chevron is built here
// with card PN3's pattern and stays aria-disabled until PN3 wires its menu.
// The lab keeps the name Comment for its tool; the pill's button reads "Place Pin", as in the canvas.
import {viewerTimers} from './lifecycle.js';
import {glyph} from './bottom-glyphs.js';
import {glyph as rowGlyph} from './row-glyphs.js';
import {secondaryPress} from './mouse-scheme.js';

export const NAV_MODES = Object.freeze(['orbit', 'select', 'pan']);
// three.js MOUSE: ROTATE 0, DOLLY 1, PAN 2, -1 none. The left button's action for a navigation hold (card K1: under
// Select, and with a tool armed, a left drag no longer orbits).
export const LEFT_BUTTON = Object.freeze({orbit: 0, select: -1, pan: 2});

// Pure: which pill buttons show pressed. `nav` is the navigation hold; `measuring` and `placing` the armed tools, and
// `toolArmed` any tool that owns the left button (Annotate, GD&T placing, a Section face pick, besides those two). Normal
// to and the shortcuts button run once; they are never pressed. While a tool owns the left button, the left button
// selects for it (leftButtonFor), so Select shows held, never an Orbit or Pan that is not in force (main.js sweep, Major 2).
export function pillState({nav = 'select', measuring = false, placing = false, toolArmed = false} = {}) {
  const tool = measuring ? 'measure' : placing ? 'place' : null;
  const held = tool ? null : toolArmed ? 'select' : NAV_MODES.includes(nav) ? nav : 'select';
  return {tool, nav: held, pressed: {select: held === 'select', orbit: held === 'orbit', pan: held === 'pan', measure: tool === 'measure', place: tool === 'place'}};
}

// The pill's order, left to right (the separators fall between the groups).
export const PILL_ORDER = Object.freeze(['pill-select', 'pill-orbit', 'pill-pan', 'pill-measure', 'pill-measure-menu', 'pill-place', 'pill-place-menu',
  'pill-normal', 'pill-keys']);

// S3: a press on Select that opens the modes. A secondary press (right button, or Ctrl+click on a Mac) opens them on its
// still release; a primary press held LONG_PRESS_MS opens them while held, and the click that follows does nothing.
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP_PX = 5;
export function createPressWatch({open = () => {}, isMac = false, schedule = (fn, ms) => setTimeout(fn, ms), cancel = handle => clearTimeout(handle),
  wasOpen = () => false} = {}) {
  let timer = null;
  let press = null;
  let swallow = false;
  const stop = () => { if (timer !== null) { cancel(timer); timer = null; } };
  return {
    down(event) {
      stop();
      swallow = false;
      // A press on Select while its menu is open closes it (the close layer's opener rule); it never opens it again.
      if (wasOpen()) { press = null; return; }
      const secondary = secondaryPress(event, isMac);
      press = {x: event.clientX, y: event.clientY, secondary};
      // Only a Mac Ctrl+click (the primary button) is followed by a click to swallow; a right press sends none, so a flag
      // set for it would eat the next keyboard click on Select (UX1-UX2 review, Minor 3).
      if (secondary) { swallow = event.button === 0; return; }
      if (event.button !== 0) { press = null; return; }
      timer = schedule(() => { timer = null; swallow = true; press = null; open(); }, LONG_PRESS_MS);
    },
    move(event) {
      if (!press || !Number.isFinite(event.clientX)) return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP_PX) { stop(); if (!press.secondary) press = null; }
    },
    up(event) {
      stop();
      const was = press;
      press = null;
      if (was?.secondary && (!Number.isFinite(event?.clientX) || Math.hypot(event.clientX - was.x, event.clientY - was.y) <= LONG_PRESS_SLOP_PX)) open();
    },
    cancel() { stop(); press = null; },
    // Does this click belong to a long press or a secondary press? Then it does nothing (asked once per click).
    takeClick() { const value = swallow; swallow = false; return value; },
    get pending() { return timer !== null; },
  };
}

// Pure: what choosing a hold ends. Every hold ends Measure, Place Pin (with its draft or spot move) and a Section face pick;
// Orbit and Pan also end Annotate (round 4 10A, strokes kept) and GD&T placing with its bar (main.js sweep, Major 2), so the
// hold they draw is the one in force.
export const holdEnds = next => ({measure: true, place: true, sectionPick: true, annotate: next !== 'select', gdt: next !== 'select'});

// Pure: a contextmenu event with no pointer press on its control within the last second came from the keyboard
// (Shift+F10, the ContextMenu key). A pointer's own contextmenu follows its press (Windows on release, Mac on press).
export const CONTEXT_PRESS_MS = 1000;
export function contextMenuFromKeyboard(event, pressedAt = -Infinity) {
  if (event?.pointerType === 'mouse' || event?.pointerType === 'touch' || event?.pointerType === 'pen') return false;
  const at = event?.timeStamp ?? Date.now();
  return !(at - pressedAt <= CONTEXT_PRESS_MS);
}

// Pure: with a tool armed, the model takes clicks for the tool whatever the hold; otherwise only Select picks.
export const navBlocksPicks = ({nav = 'select', toolArmed = false} = {}) => !toolArmed && (nav === 'orbit' || nav === 'pan');
export const leftButtonFor = ({nav = 'select', toolArmed = false} = {}) => toolArmed ? LEFT_BUTTON.select : LEFT_BUTTON[nav] ?? LEFT_BUTTON.select;
// three.js TOUCH: ROTATE 0, PAN 1. The one-finger drag for a hold: Pan pans, anything else turns the model.
export const ONE_FINGER = Object.freeze({orbit: 0, select: 0, pan: 1});
export const oneFingerFor = ({nav = 'select', toolArmed = false} = {}) => toolArmed ? ONE_FINGER.select : ONE_FINGER[nav] ?? ONE_FINGER.select;

const BUTTONS = Object.freeze([
  {key: 'select', id: 'pill-select', glyph: 'select'},
  {key: 'orbit', id: 'pill-orbit', glyph: 'orbit'},
  {key: 'pan', id: 'pill-pan', glyph: 'pan'},
  {key: 'measure', id: 'pill-measure', glyph: 'measure'},
  {key: 'place', id: 'pill-place', glyph: 'pin'},
]);

// The DOM: fills the glyphs once, calls `on[key]()` on a click, and `render(state)` sets aria-pressed and the held tint.
// `on.modes()` opens Selection Mode's menu above the pill (S3).
// Card L3: `win`, the viewer's window (main.js), so Select's window listeners go with the viewer.
export function createPill({root, on = {}, isMac = false, win: viewerWindow = null}) {
  const buttons = new Map();
  for (const {key, id, glyph: name} of BUTTONS) {
    const button = root.querySelector(`#${id}`);
    if (!button) continue;
    if (!button.querySelector('svg')) button.insertAdjacentHTML('afterbegin', glyph(name));
    buttons.set(key, button);
  }
  const measureMenu = root.querySelector('#pill-measure-menu');
  const placeMenu = root.querySelector('#pill-place-menu');
  const normal = root.querySelector('#pill-normal');
  const keys = root.querySelector('#pill-keys');
  for (const chevron of [measureMenu, placeMenu]) if (chevron && !chevron.querySelector('svg')) chevron.innerHTML = glyph('chevUp', 12);
  if (normal && !normal.querySelector('svg')) normal.insertAdjacentHTML('afterbegin', rowGlyph('normal', 16));
  if (keys && !keys.querySelector('svg')) keys.innerHTML = rowGlyph('keyboard', 16);

  // S3 on Select: the long press and the secondary press (the browser's own menu never shows there).
  const select = buttons.get('select');
  // Review of 2.3: the long press waits on this viewer's timers (lifecycle.js).
  const own = viewerTimers(viewerWindow || root.ownerDocument?.defaultView);
  const watch = createPressWatch({open: () => on.modes?.(), isMac, wasOpen: () => Boolean(on.modesOpen?.()), schedule: (fn, ms) => own.setTimeout(fn, ms), cancel: handle => own.clearTimeout(handle)});
  if (select) {
    // Window capture: before the close layer's document capture closes the menu this press may be about.
    const win = viewerWindow || root.ownerDocument?.defaultView;
    win?.addEventListener('pointerdown', event => { if (select.contains(event.target)) watch.down(event); }, true);
    select.addEventListener('pointermove', event => watch.move(event));
    select.addEventListener('pointerup', event => watch.up(event));
    for (const type of ['pointercancel', 'pointerleave']) select.addEventListener(type, () => watch.cancel());
    // The browser's own menu never shows on Select. Shift+F10 or the ContextMenu key on a focused Select (no pointer press
    // just before) opens the modes with the keyboard: focus on the checked row (UX1-UX2 review, Minor 3).
    let pressedAt = -Infinity;
    win?.addEventListener('pointerdown', event => { if (select.contains(event.target)) pressedAt = event.timeStamp ?? Date.now(); }, true);
    select.addEventListener('contextmenu', event => {
      event.preventDefault();
      if (contextMenuFromKeyboard(event, pressedAt)) on.modes?.({keyboard: true});
    });
    // The keys themselves too: Chrome on a Mac sends no contextmenu for Shift+F10 (live proof, wave 6 fix round).
    // Taking the key stops a second open where the browser would send one; opening twice is harmless anyway.
    select.addEventListener('keydown', event => {
      if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
      event.preventDefault();
      on.modes?.({keyboard: true});
    });
  }
  for (const [key, button] of buttons) {
    button.addEventListener('click', event => {
      if (key === 'select' && watch.takeClick()) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      on[key]?.();
    });
  }
  // Place Pin's chevron does nothing until card PN3 wires its menu.
  placeMenu?.addEventListener('click', event => { if (placeMenu.getAttribute('aria-disabled') === 'true') { event.preventDefault(); event.stopImmediatePropagation(); } });

  let last = '';
  return {
    get measureMenuButton() { return measureMenu; },
    get placeMenuButton() { return placeMenu; },
    get placeSplit() { return placeMenu?.parentElement || null; },
    get normalButton() { return normal; },
    get keysButton() { return keys; },
    render(state) {
      const key = JSON.stringify(state.pressed);
      if (key === last) return;
      last = key;
      for (const [name, button] of buttons) {
        const pressed = Boolean(state.pressed[name]);
        button.setAttribute('aria-pressed', String(pressed));
        button.classList.toggle('s-selected', pressed);
      }
      root.dataset.tool = state.tool || '';
      root.dataset.nav = state.nav || '';
    },
  };
}

// Card UX2 (9A, 8A): the pill lifts above the nav cube's row when it still overflows its slot with its labels dropped (a
// narrow stage, the side card open). Pure: `fits` is whether the pill fits the slot it has without the lift.
export const pillLifts = ({pillWidth = 0, slotWidth = 0} = {}) => pillWidth > slotWidth + 0.5;
