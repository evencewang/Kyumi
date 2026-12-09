// One Escape ladder (ruling 6A, 23 Sep 2026): menu, then pick, then measurement, then
// selection, then the armed tool, then stop. Escape resolves to the first rung whose flag is set,
// so each press does one step. No rung closes the viewer or a panel (the armed tool's rung turns
// the tool off exactly as its own button does); with no rung set, Escape does nothing.
// The last rung, `tool` (card B1; DECISIONS "Turn 3 review /align" round 1, item 1, "One step per
// press"): Measure armed, or Comment armed with no draft and no spot move.
// Card AN1 (round 2 1A, R3-7A): two rungs after the menu: `annotate-session` (with a stroke selected, clear the
// selection; else end the session on its pin, strokes kept, back to the pick toast), then `annotate-tool` (disarm).
// GT1a: two rungs after AN1's: `annotation-edit` (a GD&T, datum or text bar open: close it as Cancel does) and
// `annotation-place` (GT1 placing armed: disarm, the toast goes). A GT1 drag is the gesture rung; its bar menus and the item
// menu the menu rung; a lit or selected item clears on the selection rung.
// Card 03a (KYU-230): full screen is the browser's now, so 2.60's full screen rung is gone: Escape never leaves it (Chromium
// locks Escape; a held Esc leaves, the browser's own).
export const ESCAPE_ORDER = Object.freeze(['text-entry', 'gesture', 'menu', 'annotate-session', 'annotate-tool', 'annotation-edit', 'annotation-place', 'pending-pick', 'pin-draft', 'measurement', 'selection', 'tool']);

const TEXT_ENTRY_INPUTS = new Set(['text', 'number', 'search', 'email', 'url', 'password']);

// Only text entry keeps its own Escape. Select, checkbox, radio, range, button and colour do not.
export function escapeFocusKind(target) {
  if (!target) return 'other';
  if (target.isContentEditable) return 'text-entry';
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return 'text-entry';
  if (tag === 'INPUT' && TEXT_ENTRY_INPUTS.has(String(target.type || 'text').toLowerCase())) return 'text-entry';
  return 'other';
}

export function resolveEscape(state = {}) {
  return ESCAPE_ORDER.find(rung => Boolean(state[rung])) || null;
}

// The pin compose box (marked data-escape-cancels-draft) gives Escape to the pin-draft rung even from its text fields,
// as the app's pin form does (F2a ruling 1A). Every other text field keeps its own Escape, and so does an input method
// that is composing (its Escape ends the composition, never the draft).
// GT1a: every GT1 bar carries the same marker; from a text field inside one (tested first) Escape is the bar's Cancel
// ('annotation-form', run as the annotation-edit rung), never while an input method is composing.
// Card 2.53 (batch-1 R1 14A): so does the text typed on its box on the model (the box carries the marker): Escape puts the
// old words back, as the bar's Cancel does; an input method composing there keeps its Escape.
export const ANNOTATION_FORMS = '#bars-slot [data-escape-cancels-draft], #annotation-overlay [data-escape-cancels-draft]';
export function escapeFocusKindFor(target, {draftOpen = false, composing = false, annotationEditOpen = false} = {}) {
  const kind = escapeFocusKind(target);
  if (kind === 'text-entry' && annotationEditOpen && !composing && typeof target?.closest === 'function' && target.closest(ANNOTATION_FORMS)) return 'annotation-form';
  if (kind === 'text-entry' && draftOpen && !composing && typeof target?.closest === 'function' && target.closest('[data-escape-cancels-draft]')) return 'draft-form';
  return kind;
}
