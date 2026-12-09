// The pin visibility model (card PN1, item 1; DECISIONS "New requests before the cards", Pin extras 5; plan review gap
// 22). One pure function says, per pin, whether it is shown and whether it is faded, and why. Every drawer reads it: the
// heads, feet and leaders (pin-view.js), the list badges (comment-controller.js) and PN2's count bubble. Nothing else
// fades or hides a pin.
//
// Hidden (not drawn), first reason wins in this order:
//   'hidden'    the user hid it (Hide this pin, Hide all), for the session, per file;
//   'filtered'  a Place Pin menu filter leaves it out (PN3 feeds the filters in);
//   'part'      its part is hidden;
//   'cut'       its point is on the cut-away side, or a cut surface (cap) lies between the camera and it.
// Faded (drawn at PIN_FADE), every reason listed:
//   'behind'    another part, or its own part, is nearer the camera at its spot, or it faces away;
//   'other-open' another issue is open;
//   'clear'     its part is at 0% opacity (card TX1 item 11, 27 Sep ruling 1; exact: 1% to 99% keeps the other rules).
// One fade level for every reason, never multiplied: a pin behind a part while another issue is open is still 50%.
// A draft (the pin being placed) is never hidden by the user, a filter or the cut, and never faded. The open pin is never
// filtered out (card PN3 code review 2, coordinator): a filter hides it once it closes. A pin lit by its
// right-click menu (menu C) is drawn at full strength while the menu is open, so the menu's pin is plain to see.

export const PIN_FADE = 0.5;
export const HIDDEN_REASONS = Object.freeze(['hidden', 'filtered', 'part', 'cut']);
export const FADED_REASONS = Object.freeze(['behind', 'other-open', 'clear']);

// Shared, frozen results for the common cases, so a pass over many pins makes no new arrays (code review 5).
const NONE = Object.freeze([]);
const SHOWN = Object.freeze({shown: true, faded: false, opacity: 1, reasons: NONE, hiddenBy: null});
const ONE = Object.freeze(Object.fromEntries([...HIDDEN_REASONS, ...FADED_REASONS].map(reason => [reason, Object.freeze([reason])])));
const BOTH_FADED = Object.freeze(['behind', 'other-open']);

export function pinVisibility({userHidden = false, filteredOut = false, partShown = true, cutAway = false, behindCap = false, behindPart = false,
  otherIssueOpen = false, partClear = false, lit = false, draft = false, open = false} = {}) {
  const hide = [!draft && userHidden, !draft && !open && filteredOut, !partShown, !draft && (cutAway || behindCap)];
  const count = hide.filter(Boolean).length;
  if (count) {
    const reasons = count === 1 ? ONE[HIDDEN_REASONS[hide.indexOf(true)]] : Object.freeze(HIDDEN_REASONS.filter((_, index) => hide[index]));
    return {shown: false, faded: false, opacity: 0, reasons, hiddenBy: reasons[0]};
  }
  const behind = !draft && behindPart, other = !draft && otherIssueOpen, clear = !draft && partClear;
  if (lit || (!behind && !other && !clear)) return SHOWN;
  const reasons = !clear ? (behind && other ? BOTH_FADED : ONE[behind ? 'behind' : 'other-open'])
    : behind || other ? Object.freeze(FADED_REASONS.filter((reason, index) => [behind, other, clear][index])) : ONE.clear;
  return {shown: true, faded: true, opacity: PIN_FADE, reasons, hiddenBy: null};
}

// "n of m shown" (gap 22): only the user's hides and the filters count. A pin hidden with its part or by the cut is
// still "shown" here: those are the model's states, which the list badges name.
export function shownCount(pins = [], {userHidden = new Set(), filteredOut = new Set()} = {}) {
  const ids = (pins || []).map(pin => pin?.id).filter(Boolean);
  const shown = ids.filter(id => !userHidden.has(id) && !filteredOut.has(id)).length;
  return {shown, total: ids.length};
}

// Pins ] and [ step through (1A, gap 20): the list order, skipping every pin in `userHidden` and `filteredOut`, wrapping at
// the ends. The controller passes every hidden pin in `userHidden` (the user's hides and those hidden by part or cut). From no open pin, ] goes to the first and [ to the last. Null when no pin can be stepped to.
export function stepPin(pins = [], currentId = null, step = 1, {userHidden = new Set(), filteredOut = new Set()} = {}) {
  const ids = (pins || []).map(pin => pin?.id).filter(Boolean);
  // The open pin is never filtered out (card PN3): stepping from it keeps its place in the order.
  const steppable = ids.filter(id => !userHidden.has(id) && (!filteredOut.has(id) || id === currentId));
  if (!steppable.length) return null;
  const forward = step >= 0;
  const at = currentId ? ids.indexOf(currentId) : -1;
  if (at < 0) return forward ? steppable[0] : steppable[steppable.length - 1];
  for (let offset = 1; offset <= ids.length; offset++) {
    const id = ids[((at + (forward ? offset : -offset)) % ids.length + ids.length) % ids.length];
    if (steppable.includes(id)) return id;
  }
  return null;
}

// Card L13 (port 2.9, 32.2 R10A): the pins in the host's order (its list as shown). Ids with no pin here (the fold's issues,
// "Pinned on rev N") are skipped; pins it does not name keep the lab's order after the named ones. null: the lab's order.
export function inHostOrder(pins = [], order = null) {
  if (!Array.isArray(order)) return pins;
  const at = new Map(order.map((id, index) => [String(id), index]));
  return [...pins].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity));
}

// The Place Pin menu's filter input (card PN3 item 3, gap 23): `filters` names, per group, the values left unchecked
// ({severity: Set, kind: Set, raisedBy: Set, target: Set}); `facetsOf(pin)` gives the pin's value in each group. A pin is
// filtered out when any of its values is unchecked. All checked (every set empty) leaves nothing out. Returns the ids.
export function filteredOutIds(pins = [], filters = {}, facetsOf = () => ({})) {
  const groups = Object.entries(filters || {}).filter(([, off]) => off?.size);
  if (!groups.length) return [];
  return (pins || []).filter(pin => {
    if (!pin?.id) return false;
    const facets = facetsOf(pin) || {};
    return groups.some(([group, off]) => off.has(facets[group]));
  }).map(pin => pin.id);
}

// The filter gate's next state (card PN3 code review, stack-top round, Major 1). `state` is {filteredOut: Set, keepShownId};
// `ids` the ids the filters now leave out. A pin just saved (`keepShownId`) stays shown until the user moves on: only a
// change of the filters themselves (`filtersChanged`: a filter ticked, Show all) lets it go. A re-apply after the pins
// changed (the save itself, a move, a re-anchor) keeps it, even though its id joins the left-out set.
// Returns {filteredOut, keepShownId, changed}; `changed` false means nothing to redraw.
export function nextFilterGate(state = {}, ids = [], {filtersChanged = false} = {}) {
  const before = state.filteredOut || new Set();
  const next = new Set(ids);
  const same = next.size === before.size && [...next].every(id => before.has(id));
  const keepShownId = filtersChanged ? null : (state.keepShownId ?? null);
  const changed = !same || keepShownId !== (state.keepShownId ?? null);
  return {filteredOut: same ? before : next, keepShownId, changed};
}
