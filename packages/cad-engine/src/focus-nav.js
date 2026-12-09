// Card 01d (KYU-275, picks 1A 2A 3A 4A 5A, 19 Oct 2026): inside the viewer, focus rings show only in keyboard navigation
// mode. Chrome turns :focus-visible on for an element focused by a click at the next key press without Cmd, Ctrl or Alt,
// so in a viewer run by single-key shortcuts and Esc almost every key after a click drew a ring (the stage's 2 px frame
// after a callout click and Esc, a pin head's ring after a pin click and Esc). The mode turns on with a Tab or Shift+Tab
// keydown while focus is in the viewer or moving into it (the focus that follows lands in the root), and off on any
// pointerdown anywhere. The root carries `is-kbd-nav` while it is on; cad-engine-additions.css neutralises every
// :focus-visible ring under `.kcv:not(.is-kbd-nav)`, text entry apart. Only the look changes: focus moves as before.
// Call 9's quiet return (focus-quiet.js, `x-quiet-focus`) stays as it was.
export const KBD_NAV_CLASS = 'is-kbd-nav';

// Pure: whether a keydown turns the mode on. Tab or Shift+Tab only; Cmd, Ctrl or Alt with it is the browser's or the OS's.
export const navKey = event => event?.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey;

export function createFocusNav({doc = globalThis.document, root} = {}) {
  // A Tab pressed outside the root: the mode turns on if the focus it moves lands in the root (the next focusin).
  let pending = false;
  const inside = target => Boolean(target && root?.contains?.(target));
  const on = () => root?.classList?.add(KBD_NAV_CLASS);
  const off = () => { pending = false; root?.classList?.remove(KBD_NAV_CLASS); };
  const onKeydown = event => {
    if (!navKey(event)) return;
    if (inside(event.target)) { pending = false; on(); } else pending = true;
  };
  const onFocusin = event => {
    if (!pending) return;
    pending = false;
    if (inside(event.target)) on();
  };
  const listeners = [['keydown', onKeydown], ['focusin', onFocusin], ['pointerdown', off]];
  for (const [type, listener] of listeners) doc?.addEventListener?.(type, listener, true);
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const [type, listener] of listeners) doc?.removeEventListener?.(type, listener, true);
    off();
  }
  return {dispose, get active() { return Boolean(root?.classList?.contains(KBD_NAV_CLASS)); }};
}
