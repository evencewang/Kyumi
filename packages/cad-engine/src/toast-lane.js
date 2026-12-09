// Card 2.26 (L40; DECISIONS round 40 1A to 6A, CC6, CC7, CC16; design D2 `renderToast` and `slots.toastLane`, D11 "App
// toasts inside the viewer"): the host's toasts inside the viewer, in the lab's notice lane.
//   - The lane (#toast-lane) sits inside #notice-lane: 8 px under the lab's line, or in the line's own spot when the line
//     is empty (40.1A), so it is centred on the model canvas left of the side card, on the line's centre line (40.2A). When
//     the line appears, clears or changes height the stack moves over the line's 150 ms, without restarting a toast (CC7;
//     bottom.css transitions the lane's top).
//   - A toast is the lab's notice (.x-notice: width, type, padding, radius, shadow, colours) with the host's words, icon and
//     actions as the lab's text buttons (40.3A); kinds 'message' (white), 'warning' (soft yellow), 'error' (soft red), the
//     icon in that kind's colour (CC6). Markup from the messages board's picked.js toastHtml (CC16).
//   - Newest on top, at most 3 (a fourth pushes the oldest out), 8 px apart (40.4A, CC7); in: down 8 px while fading in,
//     out: fading while rising 8 px, 150 ms linear each way, the line's --x-notice-fade (40.6A).
//   - While a lab menu is open the lane waits undrawn, as the line does (W7FIX3: a notice never covers an open menu). How
//     long a toast stays is the host's own (M1A: sonner's 4 s, the archive toast's 6 s Undo): given as `duration` the lane
//     holds it, pausing while it waits (CC78); else the lane says when it waits (data-wait and a `toastwait` event) so a
//     host timing its own toasts keeps each one's remaining time.
//   - Card 2.42 (59.8 A): a toast fits its words on one line, growing past the lane as the line does (centred, up to
//     notice-view.js noticeGrowth, bottom.css --x-notice-max), and wraps only past that.
// The lab page renders no toasts, so its lane stays empty (Q1A).
import {FADE_MS} from './notice-lane.js';
import {NOTICE_RING} from './notice-view.js';
import {viewerTimers} from './lifecycle.js';

export const TOAST_LANE = Object.freeze({gap: 8, max: 3, drop: 8, fadeMs: FADE_MS});
export const TOAST_KINDS = Object.freeze(['message', 'warning', 'error']);
export const toastKind = kind => (TOAST_KINDS.includes(kind) ? kind : 'message');
export const TOAST_WAIT_EVENT = 'toastwait';

const live = lane => [...lane.children].filter(toast => toast.dataset?.leaving !== 'true');
// A host's action that throws is reported and never breaks the lane (round 46 checklist 1).
const report = error => (globalThis.reportError || console.error)(error);
// The lane's timers: the viewer's lifetime when the viewer made the lane (createToastLane), so dispose() cancels a fade
// still queued; else the page's.
const LANE_TIMERS = Symbol('toast lane timers');

// CC78: a toast's own time, when the host gives a duration; stopped when the toast leaves.
const HELD = new WeakMap();

// A toast leaves: it fades while rising 8 px (bottom.css), then goes. Twice, or after it has gone, is harmless.
function leave(toast) {
  if (!toast || toast.dataset.leaving === 'true' || !toast.parentElement) return;
  HELD.get(toast)?.();
  HELD.delete(toast);
  toast.dataset.leaving = 'true';
  const timers = toast.parentElement[LANE_TIMERS] || viewerTimers(toast.ownerDocument);
  timers.setTimeout(() => toast.remove(), TOAST_LANE.fadeMs);
}

// CC78: the lane holds a toast's time, the way the lab's own line holds its message (notice-lane.js hold): the time runs
// only while the lane is drawn, pausing while it waits for an open lab menu (data-wait, the toastwait event) and running
// on after; when it runs out the toast leaves. On the viewer's timers, so dispose() cancels it.
function holdTime(lane, toast, duration) {
  const timers = lane[LANE_TIMERS] || viewerTimers(lane.ownerDocument);
  let remaining = duration;
  let started = null;
  let timer = 0;
  const run = () => { started = Date.now(); timer = timers.setTimeout(() => { timer = 0; leave(toast); }, remaining); };
  const pause = () => { if (started === null) return; timers.clearTimeout(timer); timer = 0; remaining = Math.max(0, remaining - (Date.now() - started)); started = null; };
  const onWait = event => { if (event.detail?.waiting) pause(); else if (started === null) run(); };
  lane.addEventListener(TOAST_WAIT_EVENT, onWait);
  // A host renders at any time: the lane may be waiting already (the event fires only on changes).
  if (lane.dataset.wait !== 'true') run();
  HELD.set(toast, () => { pause(); lane.removeEventListener(TOAST_WAIT_EVENT, onWait); });
}

// D2: renderToast(lane, {text, kind, icon?, actions?, duration?}) → remove(). `lane` is viewer.slots.toastLane; `icon` the
// host's SVG element (a warning or error without one shows the lab's ring with "!", as the line does); `actions`
// [{label, run}]; `duration` in ms (CC78): the lane holds the toast's time and removes it when it runs out; without it the
// host removes the toast itself.
export function renderToast(lane, {text = '', kind = 'message', icon = null, actions = [], duration = null} = {}) {
  const doc = lane.ownerDocument;
  const make = (tag, className) => { const element = doc.createElement(tag); if (className) element.className = className; return element; };
  const toast = make('div', 'x-notice x-toast');
  toast.dataset.kind = toastKind(kind);
  toast.setAttribute('role', 'status');
  const mark = make('span', 'x-notice-icon');
  mark.setAttribute('aria-hidden', 'true');
  if (icon && typeof icon === 'object') mark.append(icon);
  else if (toast.dataset.kind !== 'message') mark.innerHTML = NOTICE_RING;
  mark.hidden = !icon && toast.dataset.kind === 'message';
  const words = make('span', 'x-notice-text');
  const main = make('span', 'x-notice-main');
  main.textContent = String(text);
  words.append(main);
  toast.append(mark, words);
  const buttons = (Array.isArray(actions) ? actions : []).filter(action => action && action.label).map(action => {
    const button = make('button', 'btn btn-ghost is-frame x-notice-action');
    button.type = 'button';
    button.textContent = action.label;
    button.addEventListener('click', () => { try { action.run?.(); } catch (error) { report(error); } });
    return button;
  });
  if (buttons.length) {
    const row = make('span', 'x-notice-actions');
    row.append(...buttons);
    toast.append(row);
  }
  lane.prepend(toast);
  if (Number.isFinite(duration) && duration >= 0) holdTime(lane, toast, duration);
  for (const old of live(lane).slice(TOAST_LANE.max)) leave(old);
  return () => leave(toast);
}

// Pure: whether the lane waits undrawn. It waits while the line would: a dropdown under the row is open (notice-view.js
// noticeUnderDropdown), the line itself waits for the Measure menu (x-wait), or the lab's own discard question is up
// (it takes the line's spot). Beside the open Measure menu the lane moves aside with the line; where the menu instead
// clears the line from below ('clear'), or meets the lane with no line to move aside, the toasts would cover it: they wait.
// Review F1: `aside` counts only while the line shows (`line`): the line cleared, the lane is back at its full width even
// if the notice's data-aside still reads 'aside' from its last layout, so the toasts would cover the menu: they wait.
export function toastLaneWait({menuUnderRow = false, lineWaiting = false, question = false, measureMenu = null, lane = null, line = true, aside = ''} = {}) {
  if (menuUnderRow || lineWaiting || question) return true;
  if (!measureMenu || !lane || (line && aside === 'aside')) return false;
  return measureMenu.right > lane.left && measureMenu.left < lane.right && measureMenu.bottom > lane.top;
}

// Pure: the lane's top in the notice lane's frame: the line's spot (0) while the line is empty, else 8 px under the
// line's bottom (`lineBottom`, px from the notice lane's top).
export const toastLaneTop = ({line = false, lineBottom = 0} = {}) => (line ? Math.round(lineBottom) + TOAST_LANE.drop : 0);

// The lane's states, written only when they change: `line` (whether the line shows), `top` (toastLaneTop; every change,
// the line appearing, clearing or changing height, moves the stack over the line's 150 ms) and `wait`. `timers` are the
// viewer's (lifecycle.js), which its toasts' fades use.
export function createToastLane(lane, {timers = null} = {}) {
  if (lane && timers) lane[LANE_TIMERS] = timers;
  let line = null;
  let top = null;
  let wait = null;
  return {
    element: lane,
    sync({line: nextLine = false, lineBottom = 0, wait: nextWait = false} = {}) {
      if (!lane) return;
      if (nextLine !== line) { line = nextLine; lane.dataset.line = String(line); }
      const nextTop = toastLaneTop({line, lineBottom});
      if (nextTop !== top) { top = nextTop; lane.style.top = `${top}px`; }
      if (nextWait === wait) return;
      const first = wait === null;
      wait = nextWait;
      lane.dataset.wait = String(wait);
      const View = lane.ownerDocument?.defaultView;
      if (!first && typeof View?.CustomEvent === 'function') lane.dispatchEvent(new View.CustomEvent(TOAST_WAIT_EVENT, {detail: {waiting: wait}}));
    },
    get state() { return {line: Boolean(line), top: top ?? 0, wait: Boolean(wait), shown: lane ? live(lane).length : 0}; },
  };
}
