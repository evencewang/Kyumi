// Card 2.48 (batch-1 F7, R1 9B, R1 10A, R1 11A, R3 4A, R4 4A, R4 5A, R4 6A; call 16): Enter finishes the tool. Enter over
// the viewer finishes Measure, Place Pin, Annotate and the callouts, and nothing else (R4 6A), each through the tool's own
// path:
// - a GD&T bar open: its Done (nothing while Done is off: a taken datum letter, a frame with no tolerance);
// - GD&T placing with no bar: placing ends, as Escape's place rung ends it;
// - Annotate armed: the drawing bar's Done (with no session too: Annotate off);
// - a pin draft shown in the side card: the lab's form saves as Save issue does (a field missing: its words on the line,
//   focus on it), or the host's form hears host.submitDraft() (left out: nothing, call 16); a draft kept on the rail is
//   left alone, as Escape leaves it (draftRungLive);
// - Place Pin armed with no draft: placing stops, as "Stop placing" does;
// - Measure armed: Measure off, quietly (R4 4A); kept results stay.
// A spot move ignores Enter (R4 6A), and so does any drag in progress. main.js's document keydown asks this after the
// confirm and context menu gate, annotate.onKey and gdt.onKey, and before the shortcut table (resolveShortcut).
//
// It runs only with the host's keyScope 'viewer', no menu or sheet open (escapeState's menu rung, and every shown menu as
// the arrow keys' guard counts it: the choice menus that close themselves, a menu inside a pinned card), a plain Enter (no Shift, Ctrl, Alt or ⌘; a held
// Enter acts once), no input method composing, and only when nothing focused takes Enter itself: the stage, the viewer's
// container (#viewer, card 2.65), the canvas or the page body. A focused button, link, menu row, tree row, History row
// or select keeps its Enter; the GD&T bar's field (gdt-bars.js) and the lab form's fields (comments-panel.js) keep theirs.
import {draftRungLive} from './frame.js';

export const ENTER_STEPS = Object.freeze(['gdt-done', 'gdt-place', 'annotate-done', 'pin-save', 'pin-stop', 'measure-leave']);

// Nothing focused takes Enter: the key went to the stage, the canvas or the page body (or nothing has focus). Card 2.65
// (5.21 S2): or the viewer's own container (#viewer, which three-cad-viewer makes focusable with tabindex 0 inside the
// stage), where a click on the model or the empty canvas leaves focus.
export function enterFree(target, {stage = null, canvas = null, container = null, doc = null} = {}) {
  if (!target) return true;
  return target === stage || target === canvas || (container !== null && target === container) || target === doc?.body || target === doc?.documentElement;
}

// The step Enter runs now, or null (Enter does nothing). `state`: `keyScope`, `free` (enterFree), `menu` and `gesture`
// (escapeState's rungs of those names), `moving` (a spot move, or Move anchor: card 2.51), `gdtBar`, `gdtPlacing`, `annotate` (armed), `draft` (a pin
// draft), `draftShown` (it shows in the side card), `placing` (Place Pin armed) and `measuring`.
export function enterStep(event, state = {}) {
  if (!event || event.key !== 'Enter' || event.defaultPrevented) return null;
  // An input method's Enter confirms its text only (gdt-bars.js: Safari sends it after compositionend as keyCode 229).
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return null;
  if (state.keyScope !== 'viewer' || !state.free || state.menu || state.gesture || state.moving) return null;
  if (state.gdtBar) return 'gdt-done';
  if (state.gdtPlacing) return 'gdt-place';
  if (state.annotate) return 'annotate-done';
  if (state.draft) return state.draftShown ? 'pin-save' : null;
  if (state.placing) return 'pin-stop';
  if (state.measuring) return 'measure-leave';
  return null;
}

// Card 2.48 (call 16): the host's optional submitDraft(), read at the press (the member is the host's own): false when the
// host left it out. A host that answers with a promise has its refusal reported, never left unhandled; a throw goes to the
// caller (the comment controller reports it).
export function hostSubmitDraft(host, report = error => (globalThis.reportError || console.error)(error)) {
  if (typeof host?.submitDraft !== 'function') return false;
  const answer = host.submitDraft();
  if (typeof answer?.then === 'function') answer.then(null, report);
  return true;
}

// The rule as main.js runs it. `rungs(event)` is main.js's escapeState (its `menu` and `gesture`); `comments` the comment
// controller; `gdt()` and `annotate()` the GD&T and Annotate controllers (or null); `canvas()` the viewer's canvas (or null);
// `container` the viewer's focusable container (#viewer; card 2.65);
// `menuOpen()` is main.js's anyMenuOpen, the arrows' guard (a shown menu anywhere: the Measure card's Mode, the pin form's Kind
// and Severity, a select in a pinned card; a pinned card itself is no menu); `sideCardOpen()` and `measuring()` read the frame
// and Measure; `stopPlacing()` is "Stop placing" and `leaveMeasure()`
// Measure off without a line. `onKey(event, keyScope)` is true when Enter was the lab's: the key goes no further.
export function createEnterKey({doc = null, stage = null, container = null, canvas = () => null, rungs = () => ({}), comments, gdt = () => null, annotate = () => null,
  menuOpen = () => false, sideCardOpen = () => true, measuring = () => false, stopPlacing = () => {}, leaveMeasure = () => {}}) {
  function read(event) {
    const state = rungs(event) || {};
    const gdtNow = gdt(), annotateNow = annotate();
    return {free: enterFree(event.target, {stage, canvas: canvas(), container, doc}), menu: Boolean(state.menu) || Boolean(menuOpen()), gesture: Boolean(state.gesture),
      moving: Boolean(comments.moving || gdtNow?.anchorMove), gdtBar: Boolean(gdtNow?.editOpen), gdtPlacing: Boolean(gdtNow?.placing), annotate: Boolean(annotateNow?.armed),
      draft: Boolean(comments.hasDraft), draftShown: draftRungLive({draft: comments.hasDraft, open: sideCardOpen()}), placing: Boolean(comments.armed),
      measuring: Boolean(measuring())};
  }
  const steps = {
    'gdt-done': () => gdt().done(),
    'gdt-place': () => gdt().escapePlace(),
    'annotate-done': () => annotate().leave('done'),
    'pin-save': () => comments.submitDraft(),
    'pin-stop': () => stopPlacing(),
    'measure-leave': () => leaveMeasure(),
  };
  return {
    onKey(event, keyScope = 'viewer') {
      if (event?.key !== 'Enter') return false;
      const step = enterStep(event, {...read(event), keyScope});
      if (!step) return false;
      event.preventDefault();
      steps[step]();
      return true;
    },
    // For checks: what a press would read now.
    read,
  };
}
