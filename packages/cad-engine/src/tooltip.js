// Card UX2: the one tooltip helper every control in the viewer uses (DECISIONS "UI pass 2", clickable review round 5).
// One .x-tip element reads `data-tip` (and `data-tip-keys`, a chord shown after it through `keycaps`) and `data-tip-pos`
// (below, above, left, right) on any control. Rules:
//   - a tooltip shows 600 ms after the pointer enters its control;
//   - once one has shown, moving to another control within 300 ms of it hiding shows the next at once (the toolbar
//     pattern);
//   - leaving hides it; a press hides it until the pointer leaves that control; the window losing focus hides it; a key
//     hides it; a control with no box (hidden, gone) shows none;
//   - none on a touch screen (hover: none); none on a control whose visible label already names it (a labelled split main,
//     the labelled Selection Mode button, a pill tool while its label shows);
//   - none on a disabled control that says why: U1's reason tooltip (row-tooltip-now) shows its reason at once.
// Hover only (coordinator call): keyboard users have every control's aria-label. Card 2.38 (49.8.4 A): a control marked
// `data-tip-focus` (menu C's cut spot) also shows its tooltip at once on keyboard focus and hides it on blur; its
// `data-tip-pos` "over" lays the tooltip over the control itself, left edges lined up (58.5 C).
import {viewerTimers} from './lifecycle.js';
import {keycaps} from './row.js';

export const TIP_DELAY = 600;
export const TIP_WARM = 300;

// A chord for a tooltip: "⇧E" and "⌘⇧Z" on a Mac, "Shift+E" and "Ctrl+Shift+Z" on Windows.
export function tipChord(chord, isMac = false) {
  const caps = keycaps(chord, isMac);
  return isMac ? caps.join('') : caps.join('+');
}

// The tooltip's text for a control's data: "Explode (⇧E)", or the plain text.
export function tipText({tip = '', keys = ''} = {}, isMac = false) {
  const text = String(tip || '').trim();
  if (!text) return '';
  return keys ? `${text} (${tipChord(keys, isMac)})` : text;
}

// Pure timing: which control's tooltip shows and when, driven by enter, leave, press and blur. `schedule(fn, ms)` and
// `cancel(handle)` are the timer; `show(control)` and `hide()` draw it; `allowed(control)` says whether a control may
// show one at all.
export function createTipLogic({now = () => globalThis.performance?.now?.() ?? Date.now(), schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = handle => clearTimeout(handle), show = () => {}, hide = () => {}, allowed = () => true, delay = TIP_DELAY, warmFor = TIP_WARM} = {}) {
  let target = null;
  let timer = null;
  let shown = false;
  let hiddenAt = -Infinity;
  let pressed = null;

  function stop(warm) {
    if (timer !== null) { cancel(timer); timer = null; }
    if (shown && warm) hiddenAt = now();
    if (!warm) hiddenAt = -Infinity;
    if (shown) hide();
    shown = false;
    target = null;
  }
  function reveal(control) {
    timer = null;
    if (target !== control) return;
    shown = true;
    show(control);
  }

  return {
    // The pointer is over `control` (null: over nothing that has a tooltip).
    enter(control) {
      if (control === target) return;
      const warm = shown || now() - hiddenAt < warmFor;
      stop(true);
      if (!control || control === pressed || !allowed(control)) return;
      target = control;
      if (warm) reveal(control);
      else timer = schedule(() => reveal(control), delay);
    },
    // The pointer left `control` for `to` (null: outside the page).
    leave(control, to = null) {
      if (!control || control === to) return;
      if (control === pressed) pressed = null;
      if (control === target) stop(true);
    },
    // Keyboard focus on `control`: its tooltip at once (a control just pressed shows none).
    focus(control) {
      if (control === target && shown) return;
      stop(false);
      if (!control || control === pressed || !allowed(control)) return;
      target = control;
      reveal(control);
    },
    press(control) { pressed = control || null; stop(false); },
    blur() { pressed = null; stop(false); },
    get state() { return {target, shown, pending: timer !== null, pressed}; },
  };
}

// Does a visible label already name this control? Then it has no tooltip.
export function namedByLabel(control) {
  if (control.matches?.('.split-main') && !control.closest?.('.x-split')?.classList.contains('is-icon')) return true;
  if (control.matches?.('#selection-mode-button') && !control.classList.contains('is-icon')) return true;
  const label = control.querySelector?.('.pill-label');
  return Boolean(label && label.offsetWidth > 1);
}

// Card 2.62 (B9-17): `isMac` is a boolean or a getter (main.js's macKeys(), the Keyboard setting), read when a tip shows, so a
// change shows without a reload.
const macOf = isMac => Boolean(typeof isMac === 'function' ? isMac() : isMac);

// The DOM glue: one .x-tip on body, document-level pointer listeners.
export function createTooltips({doc = document, win = globalThis.window, isMac = false,
  hoverNone = () => Boolean(win?.matchMedia?.('(hover: none)').matches), timers = {}} = {}) {
  const tip = doc.createElement('div');
  tip.className = 'x-tip';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('aria-hidden', 'true');
  tip.hidden = true;
  (doc.root || doc.body).append(tip); // Card L5: in the viewer's box (main.js's scoped document), not the page's body
  const GAP = 8;
  const EDGE = 4;

  function place(control) {
    const rect = control.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const viewport = doc.documentElement.clientWidth;
    const pos = control.dataset.tipPos || 'below';
    let x;
    let y;
    if (pos === 'over') { x = rect.left; y = rect.top + rect.height / 2 - height / 2; }
    else if (pos === 'left') { x = rect.left - width - GAP; y = rect.top + rect.height / 2 - height / 2; }
    // Card 2.52 (call 5): beside a menu row, on its right (the Leader end rows' Auto).
    else if (pos === 'right') { x = rect.right + GAP; y = rect.top + rect.height / 2 - height / 2; }
    else if (pos === 'above') { x = rect.left + rect.width / 2 - width / 2; y = rect.top - height - GAP; }
    else { x = rect.left + rect.width / 2 - width / 2; y = rect.bottom + GAP; }
    tip.style.left = `${Math.round(Math.max(EDGE, Math.min(x, viewport - width - EDGE)))}px`;
    tip.style.top = `${Math.round(Math.max(EDGE, y))}px`;
  }

  // Review of 2.3: the tip's delay runs on this viewer's timers (lifecycle.js), unless the caller brings its own.
  const own = viewerTimers(win);
  const logic = createTipLogic({schedule: (fn, ms) => own.setTimeout(fn, ms), cancel: handle => own.clearTimeout(handle), ...timers,
    allowed: control => !hoverNone() && !namedByLabel(control) && Boolean(tipText({tip: control.dataset.tip}))
      && !(control.getAttribute('aria-disabled') === 'true' && control.dataset.reason),
    // A control gone or hidden (no client rects: a row Escape hid, a menu that closed) shows none (UX1-UX2 review, Minor 4).
    show: control => {
      if (!control.isConnected || !control.getClientRects?.().length) return;
      tip.textContent = tipText({tip: control.dataset.tip, keys: control.dataset.tipKeys}, macOf(isMac));
      tip.hidden = false;
      place(control);
    },
    hide: () => { tip.hidden = true; }});

  const tipped = node => node?.closest?.('[data-tip]') || null;
  doc.addEventListener('mouseover', event => logic.enter(tipped(event.target)));
  doc.addEventListener('mouseout', event => logic.leave(tipped(event.target), tipped(event.relatedTarget)));
  doc.addEventListener('pointerdown', event => logic.press(tipped(event.target)), true);
  const focusTipped = node => node?.closest?.('[data-tip][data-tip-focus]') || null;
  doc.addEventListener('focusin', event => { const control = focusTipped(event.target); if (control) logic.focus(control); });
  doc.addEventListener('focusout', event => { const control = focusTipped(event.target); if (control) logic.leave(control, focusTipped(event.relatedTarget)); });
  // A key hides it: a shortcut may open a menu under it (D opens Display under "Display (D)"; UX1-UX2 review, Minor 4; card 2.54 moved Display from A to D).
  doc.addEventListener('keydown', () => logic.blur(), true);
  win?.addEventListener?.('blur', () => logic.blur());

  return {
    element: tip,
    hide: () => logic.blur(),
    get state() { return {...logic.state, text: tip.hidden ? '' : tip.textContent}; },
  };
}
