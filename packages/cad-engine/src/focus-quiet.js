// Stack-top visual call 9: focus that comes back after a menu closes shows a ring only when the menu was opened from the
// keyboard. Chrome counts the Escape that closes a menu as keyboard use, so the returned focus matched :focus-visible and
// the whole viewer (main.lab-stage) was framed by the 2 px ring after a right-click menu. A menu opened with the pointer
// now hands focus back quietly: the element gets `x-quiet-focus` (no ring, style.css) until it loses focus.
//
// `surfaceOpen()` says whether any dropdown, menu or sheet is open (frame.js OPEN_SURFACES). `watch()` is called when that
// may have changed (main.js's one observer for them); focus given back within RETURN_MS of a close counts as returned.
export const QUIET_CLASS = 'x-quiet-focus';
export const RETURN_MS = 120;

// Pure: whether focus landing now is a quiet return. `openedBy` is how the last menu was opened ('pointer' or 'keyboard'),
// `sinceClose` the ms since it closed (Infinity when none did).
export const quietReturn = ({openedBy = 'keyboard', sinceClose = Infinity} = {}) => openedBy === 'pointer' && sinceClose <= RETURN_MS;

export function createQuietFocus({doc = globalThis.document, surfaceOpen = () => false, now = () => globalThis.performance?.now?.() ?? Date.now()} = {}) {
  let lastInput = 'keyboard';
  let open = Boolean(surfaceOpen());
  let openedBy = 'keyboard';
  let closedAt = -Infinity;
  const quiet = element => {
    if (!element?.classList || element === doc?.body) return;
    element.classList.add(QUIET_CLASS);
    element.addEventListener?.('blur', () => element.classList.remove(QUIET_CLASS), {once: true});
  };
  const returned = () => quietReturn({openedBy, sinceClose: now() - closedAt});
  doc?.addEventListener?.('pointerdown', () => { lastInput = 'pointer'; }, true);
  doc?.addEventListener?.('keydown', () => { lastInput = 'keyboard'; }, true);
  // Focus given back a moment after the close (a surface that returns it on the next frame).
  doc?.addEventListener?.('focusin', event => { if (!open && returned()) quiet(event.target); }, true);
  function watch() {
    const next = Boolean(surfaceOpen());
    if (next === open) return;
    open = next;
    if (open) { openedBy = lastInput; return; }
    closedAt = now();
    // Focus given back while closing (the usual path): already where it went.
    if (returned()) quiet(doc?.activeElement);
  }
  return {watch, get state() { return {open, openedBy, lastInput}; }};
}
