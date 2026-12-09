// Card K1: one close layer for every transient surface (a row dropdown or More, a right-click menu with its Select
// Other submenu, the Place Pin menu once PN3 registers it, and these surfaces as phone sheets at 390).
//
// Rules (DECISIONS "Final alignment round" 6A, research/click-outside.md, plan review gaps 28 and 29):
// - One surface is open at a time: opening another closes the first ('replaced').
// - A pointer down outside the open surface closes it, on the pointer down, so an orbit drag that starts there still
//   orbits. Nothing here calls preventDefault on a pointer event: the camera gets every press.
// - A pointer down on the model that closed a surface is consumed for picking (gap 28): the pick path asks
//   `consumed(event)` and skips that press; the click that follows it on the model is swallowed (no pin opens, no
//   selection changes). An orbit or pan drag from that press still moves the view.
// - A pointer down on the lab's own chrome only closes the surface; the click then does what that control does.
// - A pointer down on the surface's opener closes it and swallows the click that follows, so the opener toggles it shut
//   and never opens it again. A keyboard press on the opener has no pointer down: the surface's own toggle closes it.
// - A docked card (a dropdown pinned with its pushpin) is not registered, or says `docked()`; it never closes here.
// - `passThrough(entry, event)` lets a press on the model reach a pick the open surface itself armed (entry.key names it:
//   a Section face pick from Section, a Measure slot, frame or total pick from Measure): that surface stays and the press
//   is not consumed. Any other surface closes and consumes the press as usual.
// - A double-click on the model within DBLCLICK_MS of a consumed press is swallowed too.
// - Escape (the menu rung) closes through the same path with reason 'escape'; a surface returns focus to its opener
//   then. A pointer close leaves focus where the pointer went.
export const CLOSE_REASONS = Object.freeze(['model', 'chrome', 'opener', 'replaced', 'escape', 'program']);
export const DBLCLICK_MS = 500;
export const DBLCLICK_PX = 6;

const within = (element, target) => Boolean(element && target && (element === target || element.contains?.(target)));

// `ignore(target)`: presses that leave the open surface alone (a modal question shown over it, such as the pin draft's
// Discard question, answers first and the surface stays).
export function createDismissLayer({doc = globalThis.document, isModel = () => false, passThrough = () => false, ignore = () => false,
  now = () => globalThis.performance?.now?.() ?? Date.now()} = {}) {
  let current = null;
  // A double-click on the model within DBLCLICK_MS of a consumed press belongs to it too (code review 4).
  let consumedUntil = -Infinity;
  // Where and when the last press over the model was consumed: the second press of a double-click there is consumed too
  // (visual check Major: it used to pick, and with Measure armed it lost the result).
  let lastConsumed = null;
  // The press that closed a surface over the model: consumed for picking until the next real press.
  let consumedPress = null;
  // The opener whose click must not open its surface again (it was just closed by that press).
  let swallowOpener = null;
  const log = [];

  const partsOf = entry => [entry.element, ...(entry.parts?.() || [])].filter(Boolean);
  const inside = (entry, target) => partsOf(entry).some(part => within(part, target));

  function finish(entry, reason) {
    if (!entry || current !== entry) return false;
    current = null;
    log.push({kind: entry.kind, reason});
    if (log.length > 50) log.shift();
    entry.onClose?.({reason, kind: entry.kind});
    return true;
  }

  // Register the one open surface. `opener` is an element, a list, or a function giving either. Returns its handle:
  // close(reason) closes it (running onClose), release() drops it without running onClose (the surface closed itself by
  // its own path), `open` says whether it is still the one.
  // `key` names the surface for `passThrough` (the row's dropdown key).
  function openLayer(element, {onClose, kind = 'menu', key = null, opener = null, parts = null, docked = null} = {}) {
    if (current && current.element === element) {
      Object.assign(current, {onClose, kind, key, opener, parts, docked});
      return current.handle;
    }
    if (current) finish(current, 'replaced');
    const entry = {element, onClose, kind, key, opener, parts, docked};
    entry.handle = {
      close: (reason = 'program') => finish(entry, reason),
      release: () => { if (current === entry) current = null; },
      get open() { return current === entry; },
    };
    current = entry;
    return entry.handle;
  }

  // A trusted press on the model within DBLCLICK_MS and DBLCLICK_PX of the consumed press, or one the browser counts as
  // the second of a double-click (detail 2 or more) in that time.
  function secondPress(event) {
    if (!lastConsumed || now() > lastConsumed.until || !isModel(event.target)) return false;
    const near = Number.isFinite(event.clientX) && Math.hypot(event.clientX - lastConsumed.x, event.clientY - lastConsumed.y) <= DBLCLICK_PX;
    return near || (event.detail ?? 0) >= 2;
  }

  function onPointerDown(event) {
    // A forwarded press (a pin head passes its right or middle press on to the canvas) belongs to the press before it.
    if (event.isTrusted !== false) {
      consumedPress = null; swallowOpener = null;
      if (!current && secondPress(event)) { consumedPress = {pointerId: event.pointerId ?? null}; lastConsumed = null; return; }
    }
    const entry = current;
    if (!entry) return;
    const target = event.target;
    if (inside(entry, target) || entry.docked?.() || ignore(target)) return;
    const openers = [typeof entry.opener === 'function' ? entry.opener() : entry.opener].flat().filter(Boolean);
    const opener = openers.find(element => within(element, target));
    if (opener) { swallowOpener = opener; finish(entry, 'opener'); return; }
    if (isModel(target)) {
      if (passThrough(entry, event)) return;
      consumedPress = {pointerId: event.pointerId ?? null};
      consumedUntil = now() + DBLCLICK_MS;
      lastConsumed = {x: event.clientX, y: event.clientY, until: consumedUntil};
      finish(entry, 'model');
      return;
    }
    finish(entry, 'chrome');
  }

  function onClick(event) {
    if (swallowOpener && within(swallowOpener, event.target)) {
      swallowOpener = null;
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    if (consumedPress && isModel(event.target)) {
      event.stopPropagation();
      event.preventDefault();
    }
    // The press has ended with its click: a later keyboard click is its own.
    consumedPress = null;
  }

  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('dblclick', event => {
    if (now() <= consumedUntil && isModel(event.target)) { event.stopPropagation(); event.preventDefault(); }
  }, true);
  doc.addEventListener('keydown', () => { consumedPress = null; swallowOpener = null; consumedUntil = -Infinity; lastConsumed = null; }, true);

  return {
    openLayer,
    // Escape's menu rung: the open surface closes with reason 'escape' (it returns focus to its opener).
    escape() { return current ? finish(current, 'escape') : false; },
    close(reason = 'program') { return current ? finish(current, reason) : false; },
    // Card UI1 review m4: a press on the model that closed something outside this layer (a nested choice menu in the pin
    // form or the pinned Section card) is consumed as a press that closed a surface: no pick, no clear, no question.
    consume(event = null) {
      consumedPress = {pointerId: event?.pointerId ?? null};
      consumedUntil = now() + DBLCLICK_MS;
      lastConsumed = {x: event?.clientX, y: event?.clientY, until: consumedUntil};
    },
    // Did the press this event belongs to close a surface over the model? Then it picks, clears and selects nothing.
    consumed(event = null) {
      if (!consumedPress) return false;
      return event?.pointerId === undefined || consumedPress.pointerId === null || event.pointerId === consumedPress.pointerId;
    },
    get open() { return current ? {kind: current.kind, element: current.element} : null; },
    get kind() { return current?.kind || null; },
    // For checks: the last closes, newest last.
    get log() { return log.map(entry => ({...entry})); },
  };
}
