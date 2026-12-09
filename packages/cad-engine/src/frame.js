// Card U0, the page frame: the side card column and the regions that cover the model.
//
// Card UX5 (T2 with the clickable review round's 1C, gaps 19A and 24A): the side card is open or a 40 px rail; there is no
// fully hidden state on desktop. Docked at SIDE_CARD_DOCK_MIN px and wider (the stage re-centres beside it), an overlay
// under that (the stage keeps its size; the frame's --x-side-inset follows: 360 open, 40 on the rail). One panel glyph in
// the card head collapses it and the same glyph at the top of the rail opens it; the rail's pin (with the issue count and
// a draft dot) opens it too; the key I toggles it (lab-keymap.js). Open and collapse slide in about 180 ms (frame.css).
// Collapsing never asks: a pin draft or a spot move is kept, the rail's pin shows a dot and says so (19A). A draft placed
// while on the rail opens the card (`show()`). The state is per session (not stored); it starts open on desktop and is
// kept across the 1280 breakpoint. Phones (760 px and below since PL1, row.js PHONE_MAX; 2A): no rail; the card is a
// bottom sheet, closed at first and whenever the window crosses into the phone width; a floating Issues button opens it
// and the sheet head's panel glyph closes it; crossing back out restores the desktop state it had (open stays open).
import {PHONE_QUERY} from './row.js';

export const SIDE_CARD_DOCK_MIN = 1280;
export const SIDE_CARD_QUERY = `(min-width: ${SIDE_CARD_DOCK_MIN}px)`;
// PL1: the phone query is row.js's PHONE_QUERY (one source of truth).
export const SIDE_CARD_PHONE_QUERY = PHONE_QUERY;
export const SIDE_CARD_OPEN_PX = 360;
export const SIDE_CARD_RAIL_PX = 40;

export const sideCardStartsOpen = phone => !phone;
// 'docked', 'overlay' or 'rail': #lab-body's data-side-card, which sets the frame's --x-side-inset.
export const sideCardState = ({open = false, docked = false} = {}) => !open ? 'rail' : docked ? 'docked' : 'overlay';
// The panel glyph and I flip open and rail; nothing is ever guarded (19A).
export const sideCardToggle = ({open = false} = {}) => ({open: !open});
// The width the card takes from the viewer column's right edge (--x-side-inset, frame.css): the overlay 360, the rail 40
// under 1280; nothing when docked (it is beside the stage) or on a phone (a bottom sheet).
export const sideCardInset = ({state = 'rail', docked = false, phone = false} = {}) =>
  phone || docked ? 0 : state === 'overlay' ? SIDE_CARD_OPEN_PX : SIDE_CARD_RAIL_PX;
// Crossing the widths: into the phone width closes the card and remembers the desktop state; back out restores it (or
// keeps a sheet the user opened); the 1280 breakpoint keeps the state.
export function sideCardAfterCross({open = false, phone = false, wasPhone = false, desktopOpen = true} = {}) {
  if (phone && !wasPhone) return {open: false, desktopOpen: open};
  if (!phone && wasPhone) return {open: open || desktopOpen, desktopOpen};
  return {open, desktopOpen};
}

// Escape's pin-draft rung (coordinator ruling after the UX5 live run, 26 Sep): a draft kept while the card is collapsed (the
// rail, or a closed phone sheet) is not on screen, so Escape leaves it alone (19A keeps it); with the card open, Escape
// removes it as before. A spot move is on the model and keeps its rung either way.
export const draftRungLive = ({draft = false, moving = false, open = false} = {}) => Boolean(moving) || (Boolean(draft) && Boolean(open));

// The rail's pin: the issue count bubble (hidden at zero) and the draft dot, with what it says.
export function railModel({count = 0, draft = false} = {}) {
  const n = Math.max(0, Number(count) || 0);
  return {count: String(n), bubble: n > 0, dot: Boolean(draft), label: draft ? 'Issues, with an unsaved draft' : 'Issues'};
}
// The phone's floating Issues button (2A): the count when above zero, the same dot, "Issues, 3, with an unsaved draft";
// shown only on a phone while the sheet is closed. Stack-top visual call 1: it also hides while any dropdown, menu or sheet
// is open (`covered`, from OPEN_SURFACES), so it never draws over one (it sits above the dropdown slot).
export function fabModel({count = 0, draft = false, open = false, phone = false, covered = false} = {}) {
  const n = Math.max(0, Number(count) || 0);
  return {hidden: !phone || Boolean(open) || Boolean(covered), count: String(n), bubble: n > 0, dot: Boolean(draft),
    label: `Issues, ${n}${draft ? ', with an unsaved draft' : ''}`};
}
// The Issues button's bottom offset in the stage: 8 px above the bottom slot (the pill, and the Measure card when it shows
// over it), or 8 px above the phone view sheet while that is open (UX3).
export const fabBottom = ({stageBottom = 0, slotTop = 0, viewSheetOpen = false, viewSheetHeight = 0, gap = 8} = {}) =>
  Math.max(0, Math.round(viewSheetOpen ? viewSheetHeight + gap : stageBottom - slotTop + gap));

// Stack-top visual call 1: the surfaces that hide the phone's Issues button while open: the row's dropdowns (not a card
// docked with its pushpin, which is not a dropdown, nor the side card's own Issues panel), More, Snap, the Selection Mode
// menus, the right-click menus, the Place Pin menu, the shortcuts overlay and the pin draft's Discard question. The phone
// view sheet (760 px and below, card PL1) is not one of them: the Issues button stays and sits 8 px above the open sheet
// (fabBottom), as ruled (TODO 28, Jimmy 27 Sep: the comment only).
export const OPEN_SURFACES = [
  '.tool-settings:not([hidden]):not(#comments-settings)',
  '#row-more-menu:not([hidden])',
  '#snap-settings:not([hidden])',
  '#selection-settings:not([hidden])',
  '#selection-pill-menu:not([hidden])',
  '#selection-context-menu:not([hidden])',
  '#place-pin-menu:not([hidden])',
  '#shortcut-sheet:not([hidden])',
  '#pin-discard:not([hidden])',
].join(', ');
// The surfaces' own elements (OPEN_SURFACES without their open state): a change elsewhere cannot open or close one.
export const SURFACE_ELEMENTS = OPEN_SURFACES.split(', ').map(selector => selector.replace(/:not\(\[hidden\]\)/g, '')).join(', ');
// Whether a batch of attribute changes touched a surface (main.js sweep, Minor 17: the page-wide hidden observer sweeps
// the surfaces only then, not for every snap mark or pivot dot).
export const touchesSurface = records => (records || []).some(record => Boolean(record?.target?.matches?.(SURFACE_ELEMENTS)));
// Whether one of them is open in `doc` (a docked card is skipped).
export const surfaceOpen = (doc = globalThis.document) =>
  [...(doc?.querySelectorAll?.(OPEN_SURFACES) || [])].some(element => !element.closest?.('#dock-slot'));

const HEAD_WORDS = {collapse: ['Collapse the side card', 'Collapse the side card'], close: ['Close the side card', 'Close the side card']};

// The side card's DOM glue. `head` is the card head's panel glyph, `railOpen` and `railPin` the rail's two buttons (with
// `bubble` and `dot` in the pin), `fab` the phone's Issues button (with its own `.side-card-fab-count` and
// `.side-card-draft-dot`). `info()` returns {count, draft}. `onChange(state, previous)` runs whenever the card opens,
// collapses, docks or overlays, and once more when its slide ends (`settled`), so marks can be placed against the new
// covers. `onSync(open)` runs on every sync.
export function createSideCard({element, body, head = null, railOpen = null, railPin = null, bubble = null, dot = null, fab = null,
  info = () => ({count: 0, draft: false}), covered = () => false, onSync = () => {}, onChange = () => {}, doc = globalThis.document,
  media = globalThis.matchMedia?.(SIDE_CARD_QUERY), phoneMedia = globalThis.matchMedia?.(SIDE_CARD_PHONE_QUERY),
  // Card L22 (port 2.11; 21.5A): the open state is a panel state of the person's: the card starts on the desktop as
  // `startsOpen` says (the lab's default, open), and opening or collapsing it on the desktop is reported to `onToggle(open)`.
  startsOpen = true, onToggle = () => {}}) {
  let wasPhone = Boolean(phoneMedia?.matches);
  let open = sideCardStartsOpen(wasPhone) && startsOpen !== false;
  let desktopOpen = startsOpen !== false;
  let state = null;
  const setText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  const setAttr = (node, name, value) => { if (node && node.getAttribute?.(name) !== value) node.setAttribute(name, value); };
  function sync() {
    const docked = Boolean(media?.matches);
    const phone = Boolean(phoneMedia?.matches);
    const next = sideCardState({open, docked});
    const hidden = phone && !open;
    if (element.hidden !== hidden) element.hidden = hidden;
    element.classList?.toggle('is-rail', !open && !phone);
    if (body.dataset.sideCard !== next) body.dataset.sideCard = next;
    const {count = 0, draft = false} = info() || {};
    if (head) {
      const [label, tip] = HEAD_WORDS[phone ? 'close' : 'collapse'];
      setAttr(head, 'aria-label', label);
      setAttr(head, 'data-tip', tip);
      setAttr(head, 'aria-expanded', String(open));
    }
    const rail = railModel({count, draft});
    for (const button of [railOpen, railPin]) setAttr(button, 'aria-expanded', String(open));
    if (railPin) { setAttr(railPin, 'aria-label', rail.label); setAttr(railPin, 'data-tip', rail.label); }
    if (bubble) { setText(bubble, rail.count); bubble.hidden = !rail.bubble; }
    if (dot) dot.hidden = !rail.dot;
    if (fab) {
      const model = fabModel({count, draft, open, phone, covered: phone && !open && Boolean(covered())});
      fab.hidden = model.hidden;
      setAttr(fab, 'aria-label', model.label);
      setAttr(fab, 'aria-expanded', String(open));
      const fabCount = fab.querySelector?.('.side-card-fab-count');
      if (fabCount) { setText(fabCount, model.count); fabCount.hidden = !model.bubble; }
      const fabDot = fab.querySelector?.('.side-card-draft-dot');
      if (fabDot) fabDot.hidden = !model.dot;
    }
    onSync(open);
    const previous = state;
    state = next;
    if (previous !== null && previous !== next) onChange(next, previous);
    return next;
  }
  // Keyboard focus follows the control: collapsing from the head's glyph lands on the rail's, opening from the rail (or
  // the Issues button) lands on the head's.
  function set(want) {
    if (Boolean(want) === open) return sync();
    const active = doc?.activeElement;
    const focusMoves = Boolean(active) && (element.contains?.(active) || active === fab);
    open = Boolean(want);
    const result = sync();
    if (!phoneMedia?.matches) onToggle(open);
    if (focusMoves) (open ? head : (phoneMedia?.matches ? fab : railOpen))?.focus?.({preventScroll: true});
    return result;
  }
  const show = () => set(true);
  for (const button of [railOpen, railPin, fab]) button?.addEventListener('click', show);
  // The slide has ended: the covers are final.
  element.addEventListener?.('transitionend', event => { if (event.target === element && event.propertyName === 'width') onChange(state, state); });
  const cross = () => {
    const phone = Boolean(phoneMedia?.matches);
    ({open, desktopOpen} = sideCardAfterCross({open, phone, wasPhone, desktopOpen}));
    wasPhone = phone;
    sync();
  };
  media?.addEventListener?.('change', cross);
  phoneMedia?.addEventListener?.('change', cross);
  sync();
  return {
    sync,
    ready() { return sync(); },
    toggle() { return set(sideCardToggle({open}).open); },
    // Open the card (a draft was placed while it was on the rail, or the rail was clicked).
    show,
    // Collapse it to the rail (on a phone, close the sheet). Never guarded (19A).
    hide() { return set(false); },
    // `shown`: the open card is showing (not the rail, not a closed phone sheet), as U0's harness scripts read it.
    get state() { return {open, shown: open && !element.hidden, docked: Boolean(media?.matches), phone: Boolean(phoneMedia?.matches), hidden: Boolean(element.hidden), state}; },
  };
}

// Stack-top visual call 2: phone bottom sheets show one at a time (standard mobile practice). When both the Issues sheet
// and the view sheet are open, the one that just opened stays and the other closes (`was` is what was open before). Replaces
// wave 3 call 3 (the Issues sheet stacked above the view sheet), which put the pill under the header with both open.
export function oneSheet({issues = false, view = false, was = {}} = {}) {
  if (!issues || !view) return {closeIssues: false, closeView: false};
  const issuesNew = !was.issues;
  return {closeIssues: !issuesNew, closeView: issuesNew};
}

// Card P1 (checkpoint 2 gap 5): on a phone the side card is a bottom sheet, and the bottom slot (the Measure card over the
// pill) rises above it once it is taller than the room under the pill, as the short list sheet already leaves the pill
// clear; the tall composer sheet no longer covers it. Pure: the sheet's height in px for --x-sheet-h, 0 when it is not
// a bottom sheet (wider than a phone, docked, or hidden).
// Card UX5 (DECISIONS "Wave 3 visual check calls" 3): the sheet stacks above the open phone view sheet (`below`, UX3's
// --x-vsheet-h), so neither hides the other; the pill then rises above both. Since stack-top call 2 only one sheet shows at
// a time (oneSheet), so `below` is 0 once the sheets settle; it stays as a guard for the frame in between.
export const sheetClearance = ({phone = false, state = 'rail', height = 0, below = 0} = {}) =>
  phone && state === 'overlay' && Number.isFinite(height) && height > 0 ? Math.ceil(height + (Number.isFinite(below) && below > 0 ? below : 0)) : 0;

// The regions that cover the model, in one list for every controller: tags keep clear of them, and a pin under one is
// not in view (cards F2b, F4). MODEL_COVERS are inside the stage; PAGE_COVERS lie over it from outside (the side card
// overlay; docked, it is beside the stage and changes nothing). The lane covers only its shown notice, not its width.
// U1 (dropdowns, the dock), U3 (the Measure card, the pill, the lane, the cube) and U2 (the tree) change their entry
// here, not in the controllers.
export const MODEL_COVERS = [
  '.tool-settings:not([hidden])',
  '#measurement-strip:not([hidden])',
  '#cube',
  '#tree-slot',
  '#dock-slot:not(:empty)',
  '#row-more-menu:not([hidden])',
  // UX2: the Snap menu, the Selection Mode menus (under the row and above the pill).
  '#snap-settings:not([hidden])',
  '#selection-settings:not([hidden])',
  '#selection-pill-menu:not([hidden])',
  // U3: the drawn notice (#status is only the live region now) and the pill (UX2: the Press F hint is gone).
  '#notice-lane > .x-notice:not([hidden])',
  '#pill',
  // UX3: the view pill (always shown, open or at rest) and the phone view sheet while it is open.
  '#view-pill',
  '#view-sheet.open',
  // UX5 (2A): the phone's floating Issues button. The rail is the side card element itself (PAGE_COVERS).
  '#side-card-fab:not([hidden])',
  // AN1: the bars slot (the drawing bar and its notice row) while a bar shows; GT1's bars use the same slot.
  '#bars-slot:not([hidden])',
].join(', ');
export const PAGE_COVERS = '#side-card:not([hidden])';
// The chrome a pin whose foot lies under it is not drawn (wave 1 visual 5 and 6: the tree, the side card, the Measure card);
// elsewhere its head clears the chrome (MODEL_COVERS). Stack-top visual call 4 (PN2): the open view pill, the phone view
// sheet and the nav cube (resting or lifted over the sheet) join them, so a head never sits half under one. The follow-up
// adds the bottom pill (the Measure card over it was already here) and the phone's Issues button.
export const HIDING_COVERS = ['#tree-slot', '#side-card:not([hidden])', '#measurement-strip:not([hidden])', '#view-pill.open', '#view-sheet.open', '#cube',
  '#pill', '#side-card-fab:not([hidden])', '#bars-slot:not([hidden])'].join(', ');
