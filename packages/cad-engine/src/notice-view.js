// Card U3: how the notice lane looks (turn 4 1K-a, 1W-a x-notice and x-armed-border; turn 3 3M-a). notice-lane.js (card
// B1) still decides WHAT shows, by its four tiers; this module draws it:
//   - one x-notice at the top centre: a .panel, one line (a bold instruction, then its quieter second part), at most two
//     actions;
//   - placing is the live pale-teal toast with "Stop placing" and an Esc keycap; over a snap, the snap name replaces the
//     instruction;
//   - the discard question keeps the lab's dialog (its focus, backdrop and keys), drawn as the lane's notice;
//   - the resting line (the model on screen) shows nothing, so the lane is empty (card UX2 removed the "Press F to fit
//     the model" hint for good);
//   - the armed border: a 2 px dashed accent ring while Measure is armed; none while placing a pin (W7FIX2 4).
// #status stays the polite live region with the full line (the checks read it); the drawn notice is hidden from
// screen readers except its buttons.
import {viewerTimers} from './lifecycle.js';
import {glyph} from './bottom-glyphs.js';
import {glyph as gdtGlyph} from './gdt-glyphs.js';
import {hostWordsKind} from './ruled-refusals.js';

// A toast's mark: the pill's glyphs, then GT1's (the GD&T placing toast shows the current type's glyph: wave 6 visual
// check, Minor 4; the pill's set has no type glyphs, so the mark was an empty disc).
export const markGlyph = name => glyph(name) || gdtGlyph(name, 16);

export const NOTICE_KINDS = Object.freeze(['rest', 'busy', 'question', 'message', 'warning', 'error', 'placing', 'move', 'measure', 'section', 'state']);
// Card MX3b (O4): Measure's coloured messages, a refusal or notice ('warning', soft yellow) and a failure ('error', soft red).
export const COLOURED_KINDS = Object.freeze(['warning', 'error']);
const clean = value => typeof value === 'string' ? value.trim() : '';
const stripStop = text => clean(text).replace(/[.\s]+$/, '');

// Which kind of notice the lane shows, from the B1 tier and what the lab is doing. `messageKind` (card MX3b) is the live
// message's own kind: a 'warning' or 'error' message shows as that kind, any other as the white message. Card 2.51:
// `anchorMoving` (Move anchor on a callout) is the pin's Move spot look ('move').
export function noticeKind({tier = 'state', text = '', messageKind = 'message', comment = null, sectionPick = false, measuring = false, busy = false, ongoing = false, loaded = true, annotating = false,
  anchorMoving = false} = {}) {
  if (tier === 'question') return 'question';
  if (tier === 'message') return COLOURED_KINDS.includes(messageKind) ? messageKind : 'message';
  if (tier === 'tool') {
    // Card AN1 (T4): the pick toast keeps the placing look (K1's tint in Dark).
    if (annotating) return 'placing';
    if (anchorMoving || (comment?.movingTitle !== null && comment?.movingTitle !== undefined)) return 'move';
    if (comment?.armed) return 'placing';
    if (sectionPick) return 'section';
    if (measuring) return 'measure';
    return 'measure';
  }
  if (busy) return 'busy';
  if (ongoing) return 'state';
  if (!loaded && clean(text)) return 'busy';
  return 'rest';
}

// The drawn notice: its parts, glyph and actions. `tool` is the armed tool's line ({text, hint, snap}); `text` the whole
// line (#status). Placing over a snap shows the snap name in place of the instruction (turn 3 alignment 1; 1K-a).
// Card P1 (checkpoint 2 gap 7, 1O-c): with a draft placed and no snap under the pointer, the toast is two short lines,
// "New issue" with the draft's head and its severity word, then where to fill it in: "on the right" beside the side card,
// "below" on a phone, where the card is a bottom sheet (`phone`).
// Stack-top visual call 8: with the card collapsed to the rail (the draft kept, 19A) the words point to the rail: "Open the
// side card to finish." (TX1 may refine); on a phone with the sheet closed, to the Issues button (coordinator-free call,
// the button's own name).
export const DRAFT_TOAST = Object.freeze({main: 'New issue', side: 'Fill in the issue on the right', phone: 'Fill in the issue below',
  rail: 'Open the side card to finish.', phoneClosed: 'Open Issues to finish.', noSeverity: 'No severity yet'});
export const draftToastLine = ({phone = false, collapsed = false} = {}) =>
  collapsed ? (phone ? DRAFT_TOAST.phoneClosed : DRAFT_TOAST.rail) : phone ? DRAFT_TOAST.phone : DRAFT_TOAST.side;
const SEVERITY_WORDS = Object.freeze({critical: 'Critical', major: 'Major', minor: 'Minor'});
// Card L42: `retry`, a failed host conversion's Retry (the line's own text button, 39 M3B).
export function noticeView({kind = 'rest', text = '', tool = null, phone = false, collapsed = false, retry = false} = {}) {
  const whole = clean(text);
  if (kind === 'rest' || !whole) return {kind: 'rest', hidden: true, main: '', second: '', icon: '', actions: [], keycap: ''};
  const snap = clean(tool?.snap);
  const second = snap || clean(tool?.hint);
  // Card AN1 (T4): "Pick a pin to annotate", the lab's pin glyph as its mark, then a ghost Cancel with its Esc key last.
  if (kind === 'placing' && tool?.annotate) {
    return {kind, hidden: false, main: stripStop(tool.text) || whole, second: '', icon: 'pin', mark: true, actions: [{id: 'cancel-annotate', label: 'Cancel'}], keycap: 'Esc', divider: true, oneLine: true};
  }
  // GT1a: GT1's placing toast, the same look with the type's glyph as its mark ("Click a face, edge or hole").
  if (kind === 'placing' && tool?.gdt) {
    return {kind, hidden: false, main: stripStop(tool.text) || whole, second: '', icon: tool.icon || 'typeGdt', mark: true, actions: [{id: 'cancel-gdt', label: 'Cancel'}], keycap: 'Esc', divider: true, oneLine: true};
  }
  if (kind === 'placing' && tool?.draft && !snap) {
    const severity = Object.hasOwn(SEVERITY_WORDS, tool.severity) ? tool.severity : null;
    return {kind, hidden: false, main: DRAFT_TOAST.main, second: draftToastLine({phone, collapsed}), icon: 'pin', mark: true,
      badge: {severity, text: severity ? SEVERITY_WORDS[severity] : DRAFT_TOAST.noSeverity}, actions: [{id: 'stop', label: 'Stop placing'}], keycap: 'Esc'};
  }
  if (kind === 'placing' || kind === 'move') {
    const instruction = stripStop(tool?.text) || whole;
    const main = kind === 'placing' && snap ? snap.split(/,\s*/)[0] : instruction.charAt(0).toUpperCase() + instruction.slice(1);
    // Card P1 (S1 call c): the snap's entity and part keep their comma ("Face 2, Cover occurrence"), never one run.
    const rest = kind === 'placing' && snap ? snap.split(/,\s*/).slice(1).join(', ') : second.replace(/^Escape\b.*$/i, '');
    return {kind, hidden: false, main, second: rest, icon: kind === 'placing' && snap ? 'snap' : 'pin', mark: true,
      actions: [{id: 'stop', label: kind === 'move' ? 'Stop moving' : 'Stop placing'}], keycap: 'Esc'};
  }
  if (kind === 'measure' || kind === 'section') {
    const main = stripStop(tool?.text) || whole;
    const rest = kind === 'section' ? second.replace(/^Escape\b.*$/i, '') : second;
    return {kind, hidden: false, main, second: rest, icon: kind, actions: [], keycap: kind === 'section' ? 'Esc' : ''};
  }
  if (kind === 'question') return {kind, hidden: false, main: whole, second: '', icon: '', actions: [], keycap: '', dialog: true};
  // Card MX3b: a coloured Measure message is the plain message with the mark before it (picked.js .tn .ic: a ring with
  // "!" in the status colour), never a new glyph.
  if (COLOURED_KINDS.includes(kind)) return {kind, hidden: false, main: whole, second: '', icon: kind, mark: true, actions: retry ? [{id: 'retry', label: 'Retry'}] : [], keycap: ''};
  const icon = /cut surface/i.test(whole) ? 'section' : /see-through|see inside/i.test(whole) ? 'seeThrough' : '';
  return {kind, hidden: false, main: whole, second: '', icon, actions: [], keycap: ''};
}

// Card L42 and 2.43: the line of a host's failed load. A failed conversion (M3B, CC5): its words in the error kind with the
// ring, Retry only when the request carries retry (writers). A failed download with no model on screen (59.3 A, CC65):
// the lab's own words (W10, 59.5 B), red with the ring over the failed frame (62.24 A), with Retry for everyone (a refetch
// writes nothing). With a model on screen there is no failure record, so the line stays as it is.
// Card 5.12a review fix 2 (58.10 A, D11, 4.3 note 5): the kind follows the words: "You no longer have access to this file."
// is a refusal, yellow with the ring; every other line (the failed conversion, "Could not load part: …") stays red.
export function hostFailureView({text, failure}) {
  return noticeView({kind: hostWordsKind(text), text, retry: Boolean(failure.refetch || failure.retry)});
}

// Whether the drawn notice steps aside for an open dropdown (it drops 4 px under the row, over the lane). Card MX3b
// review m2 (DECISIONS "MX3b review calls"): the desktop Measure menu opens upward from the pill and never covers the
// lane, so the notice stays while it is the one open (its History Keep and Save refusals show in colour); other
// dropdowns and the phone Measure sheet keep hiding it.
export const noticeUnderDropdown = ({menuOpen = false, openKey = null, measureSheet = false} = {}) =>
  Boolean(menuOpen) && !(openKey === 'measure' && !measureSheet);

// The armed border: 'measure' or ''. W7FIX2 4 (DECISIONS "No placing border", 28 Sep 2026, Jimmy: "Nothing at all"):
// placing a pin, its draft (the discard question too) and a spot move draw no border; the placing toast and the cursor
// are the only signs. Measure's dashed ring is unchanged.
export function armedKind({measuring = false, commentArmed = false, draft = false, moving = false} = {}) {
  if (commentArmed || draft || moving) return '';
  if (measuring) return 'measure';
  return '';
}

// Stack-top visual call 5: the notice fits the visible stage (the lane between the tree and the side card overlay is 168 px
// at 800). One line when it fits; else the second part drops first ('drop'); else the main line wraps ('wrap'), never
// cut. `fits(step)` says whether the notice fits with that step applied ('full', 'drop'); the steps go in order.
export const NOTICE_FIT_STEPS = Object.freeze(['full', 'drop', 'wrap']);
export function noticeFit(fits = () => true, {second = true} = {}) {
  if (fits('full')) return 'full';
  if (second && fits('drop')) return 'drop';
  return 'wrap';
}
const FIT_CLASSES = {full: [], drop: ['x-drop-second'], wrap: ['x-drop-second', 'x-wrap']};

// W7FIX2 1 (DECISIONS "Recheck 1 calls" a; visual recheck 1, Major 1): the actions never squeeze the text to nothing. At
// 800 with the side card open the lane is about 170 px and the GD&T toast's mark and "Cancel Esc" took all of it: the
// text column was 0 px and the toast a 356 px tall empty block over the model and the open view pill's list.
//   - One row while the lane holds the padding, the icon, about NOTICE_TEXT_EM of text and the actions.
//   - Else the actions wrap under the text ('stack'), while the text beside the icon keeps NOTICE_FLOOR_EM.
//   - Else (668 with the card open: a 38 px lane; PL1: 668 is a phone width now, 761 with the card open is the narrowest
//     case) the lane widens over the stage, left to the tree's side ('wide', frame.css
//     .notice-lane.x-wide), still clear of the side card and of the open view pill's column; the actions stack there too
//     when the wide lane cannot hold the row.
// Widths in px: `lane` the lane's width, `wide` the widened lane's, `icon` and `actions` their boxes (0 when hidden), `gap`
// the notice's gap, `pad` its padding and border across, `em` its font size.
export const NOTICE_TEXT_EM = 10;
export const NOTICE_FLOOR_EM = 6;
const rowFits = ({icon = 0, actions = 0, gap = 0, pad = 0, em = 13}, width) => pad + (icon ? icon + gap : 0) + NOTICE_TEXT_EM * em + (actions ? gap + actions : 0) <= width;
const floorFits = ({icon = 0, actions = 0, gap = 0, pad = 0, em = 13}, width) => pad + (icon ? icon + gap : 0) + NOTICE_FLOOR_EM * em <= width && pad + actions <= width;
export function noticeLayout({lane = Infinity, wide = lane, icon = 0, actions = 0, gap = 0, pad = 0, em = 13} = {}) {
  const measures = {icon, actions, gap, pad, em};
  if (rowFits(measures, lane)) return {wide: false, stack: false};
  // W7FIX2 review n3: no wider lane to take (a phone, or beside the Measure menu): it never reports widening.
  if (floorFits(measures, lane) || !(wide > lane)) return {wide: false, stack: actions > 0};
  return {wide: true, stack: actions > 0 && !rowFits(measures, wide)};
}

// Card 2.42 (59.8 A, Jimmy: "if space allows, try to keep the messages as one line, and just widen the toast, and only if
// space is constraint should it wrap"): the line and the host's toasts grow past the lane to fit their text on one line,
// and wrap only past that. 62.25 A: the limit runs from the lane's own left edge (clear of the tree slot) to the widened
// lane's right edge (x-wide: short of the side card and of the open view pill's column), 812 px at 1440 with the side card
// docked. A notice is centred on the lane while it fits the lane, then starts at the lane's left edge and grows right
// (frame.css .notice-lane and bottom.css .x-toast-lane: safe centring), so it never covers the tree. Pure: `normal` and
// `widened` are the lane's {left, right} as it is and widened; the answer is the widest a notice may be (px, whole), or null
// when it may not grow (no room right of the lane: 1200 with the side card open, a phone, or a lane already widened or
// beside the open Measure menu).
export function noticeGrowth({normal = null, widened = null} = {}) {
  if (!normal || !widened) return null;
  const width = normal.right - normal.left;
  const limit = widened.right - normal.left;
  if (!(width > 0) || !(limit > width)) return null;
  return Math.floor(limit);
}
// The CSS variable the lane's notices read for their widest (bottom.css; unset: the lane's own width).
export const NOTICE_MAX_VAR = '--x-notice-max';

// W7FIX2 5 (DECISIONS "Notice over the open Measure menu"): the notice never covers an open menu. The Measure menu (MX3a
// item 9) reaches 8 px under the tool row and the lane stays visible over it (MX3b review m2), so at 1440 x 900 the notice
// covered the menu's close button. While the menu is open and meets the lane, the lane moves out of the menu's column, as
// it does for the open view pill's list: into the lane's part right of the menu, its part left of it, or left of it
// widened toward the tree, the first that holds the notice on one row, else the first that keeps its text NOTICE_FLOOR_EM
// (the notice then stacks there; as item 1, stacking comes before covering the tree). With no such room beside the menu
// (800 with the card open: 102 px right of it; 668, a phone width since PL1, so now 761), the lane keeps its place and the menu's top clears the notice instead
// ('clear'): row.js stops the menu 8 px under the notice's bottom (createNoticeView's `menuTop`), so its title, Pin and
// Close stay clickable and the notice covers none of it (W7FIX2 review round: the final visual check's finding 1; this
// replaces the first 'below' fallback, which dropped the notice over the menu's body).
// Pure. Widths are page px: `lane` and `wide` the lane's {left, right} as it is and widened, `menu` the menu's {left, right,
// top, bottom, head} (head: the bottom of its title row), `laneTop` the lane's top, `measures` the notice's (noticeLayout's).
export const ASIDE_GAP = 8;
// W7FIX2 review m5: the open desktop Measure menu's box for laneAside (main.js `avoid`), or null: closed, the phone sheet,
// pinned in the dock, or not drawn. `head` is the bottom of its title row.
export function measureMenuBox(menu) {
  if (!menu || menu.hidden || menu.classList?.contains('is-sheet') || menu.closest?.('#dock-slot')) return null;
  const r = menu.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const title = menu.querySelector?.('.dd-head')?.getBoundingClientRect();
  return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, head: title?.height ? title.bottom : r.top};
}
export function laneAside({lane, wide = lane, menu = null, laneTop = 0, measures = {}, gap = ASIDE_GAP} = {}) {
  if (!lane || !menu || menu.right <= lane.left || menu.left >= lane.right || menu.bottom <= laneTop) return null;
  const spans = [
    {left: Math.max(lane.left, menu.right + gap), right: lane.right},
    {left: lane.left, right: Math.min(lane.right, menu.left - gap)},
    {left: wide.left, right: Math.min(lane.right, menu.left - gap)},
  ].filter(span => span.right - span.left > 0);
  const width = span => span.right - span.left;
  const row = spans.find(span => rowFits(measures, width(span)));
  if (row) return {place: 'aside', ...row};
  const held = spans.find(span => floorFits(measures, width(span)));
  if (held) return {place: 'aside', ...held};
  return {place: 'clear'};
}

// ---------------------------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------------------------

// Card MX3b: the coloured notices' mark, the ring with "!" (bottom.css colours it by the notice's kind).
export const NOTICE_RING = '<span class="x-notice-ring" aria-hidden="true">!</span>';

// `lane` is #notice-lane, `notice` the drawn x-notice, `armed` the border in #armed-slot,
// `dialog` the discard question (#pin-discard). `on.stop()` runs "Stop placing".
// `head(severity)` draws the draft's head for the "New issue" toast (card P1); without it the toast shows the word only.
// W7FIX2 5: `avoid()` returns the open menu the lane keeps clear of (laneAside's `menu`, page px) or null.
// W7FIX2 review m2: `watch` lists the elements whose size moves the lane (the stage, the view pill, the Measure menu, the
// side card); the lane itself is never observed, so a refit that changes its box starts no ResizeObserver loop.
// W7FIX2 review round (final check finding 1): `menuTop` is the top, in the lane's frame, that the open Measure menu must
// stop at to clear the notice (0: no limit); `onMenuTop(top)` runs when it changes, so the row places the menu again.
// W7FIX3 review M1: `onWait(on)` runs when the notice starts or stops waiting undrawn, so the lane holds its time.
// Card L3: `win`, the viewer's window (main.js), so its resize listener goes with the viewer.
// Card 2.26 (L40): `onPlace()` runs after each fit and each hidden render, so the host's toasts under the line follow it.
export function createNoticeView({lane, notice, armed, dialog, on = {}, head = null, avoid = () => null, watch = [], onMenuTop = () => {}, onWait = () => {}, onPlace = () => {}, win = globalThis}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {requestAnimationFrame, cancelAnimationFrame} = viewerTimers(win);
  const icon = notice.querySelector('.x-notice-icon');
  const main = notice.querySelector('.x-notice-main');
  const second = notice.querySelector('.x-notice-second');
  const actions = notice.querySelector('.x-notice-actions');
  let drawn = '';
  let actionsDrawn = '';
  let armedDrawn = null;

  // Call 5: one line, then without the second part, then wrapped. A part is cut when its text is wider than its box.
  const cut = element => Boolean(element) && !element.hidden && element.scrollWidth > element.clientWidth + 1;
  function applyFit(step) {
    for (const name of ['x-drop-second', 'x-wrap']) notice.classList?.toggle(name, FIT_CLASSES[step].includes(name));
    notice.dataset.fit = step;
  }
  // W7FIX2 1: the row, the stacked actions or the widened lane (noticeLayout), measured with neither applied.
  const LANE_PLACES = ['x-wide', 'x-aside'];
  // Card 2.42 (59.8): the widest the line and the toasts may grow (noticeGrowth), written only when it changes.
  let grown = null;
  function setGrowth(next) {
    if (next === grown || !lane?.style) return;
    grown = next;
    if (next === null) lane.style.removeProperty(NOTICE_MAX_VAR);
    else lane.style.setProperty(NOTICE_MAX_VAR, `${next}px`);
  }
  // With the line hidden the host's toasts still grow: the lane measured as it is and widened.
  function spread() {
    if (!lane?.classList || typeof lane.getBoundingClientRect !== 'function') return;
    if (avoid()) { setGrowth(null); return; }
    const edges = () => { const r = lane.getBoundingClientRect(); return {left: r.left, right: r.right}; };
    const normal = edges();
    lane.classList.add('x-wide');
    const widened = edges();
    lane.classList.remove('x-wide');
    setGrowth(noticeGrowth({normal, widened}));
  }
  function layout() {
    if (!lane?.classList || typeof lane.clientWidth !== 'number' || typeof getComputedStyle !== 'function') return;
    for (const name of LANE_PLACES) lane.classList.remove(name);
    notice.classList.remove('x-stack');
    const style = getComputedStyle(notice);
    const px = value => Number.parseFloat(value) || 0;
    const box = element => (!element || element.hidden ? 0 : element.getBoundingClientRect?.().width || 0);
    const measures = {icon: box(icon), actions: box(actions), gap: px(style.columnGap), em: px(style.fontSize) || 13,
      pad: px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth)};
    const edges = () => { const r = lane.getBoundingClientRect?.(); return r ? {left: r.left, right: r.right, top: r.top} : null; };
    const normal = edges();
    let width = lane.clientWidth;
    lane.classList.add('x-wide');
    let wide = lane.clientWidth;
    const widened = edges();
    lane.classList.remove('x-wide');
    // W7FIX2 5: out of an open menu's column, or (no room beside it) the menu's top clears the notice.
    const menu = normal ? avoid() : null;
    // Card 2.42 (59.8): how far the notice may grow; none while the Measure menu is open (W7FIX3: never over a menu).
    const growth = menu ? null : noticeGrowth({normal, widened});
    const aside = menu ? laneAside({lane: normal, wide: widened || normal, menu, laneTop: normal.top, measures}) : null;
    if (aside?.place === 'aside') {
      const frame = lane.offsetParent?.getBoundingClientRect?.() || {left: 0, right: normal.right};
      lane.style.setProperty('--x-aside-left', `${Math.round(aside.left - frame.left)}px`);
      lane.style.setProperty('--x-aside-right', `${Math.round(frame.right - aside.right)}px`);
      lane.classList.add('x-aside');
      width = wide = lane.clientWidth;
    }
    notice.dataset.aside = aside?.place || '';
    const plan = noticeLayout({lane: growth ?? width, wide: Math.max(wide, growth ?? 0), ...measures});
    lane.classList.toggle('x-wide', plan.wide);
    setGrowth(plan.wide ? null : growth);
    notice.classList.toggle('x-stack', plan.stack);
    notice.dataset.layout = plan.wide ? (plan.stack ? 'wide-stack' : 'wide') : plan.stack ? 'stack' : 'row';
  }
  let menuTop = 0;
  function setMenuTop(next) {
    if (next === menuTop) return;
    menuTop = next;
    onMenuTop(next);
  }
  // W7FIX3 1 (DECISIONS "Final assembly recheck follow-ups W7FIX3" 1): an open Measure menu keeps the top it opened with
  // until it closes. `held` is that top (null: no menu open). A timed notice clearing never moves the menu (at 800 it
  // jumped 45 px under the pointer); a notice arriving while the menu is open that would need more room than the menu
  // left above it waits (x-wait: not drawn; #status still says it) until the menu closes, since the lane has no room
  // beside the menu there either. Beside the menu (1200, 1440) a notice shows as before.
  let held = null;
  let waiting = false;
  function setWait(on) {
    notice.classList?.toggle?.('x-wait', on);
    if (on === waiting) return;
    waiting = on;
    onWait(on);
  }
  function release() {
    held = null;
    setWait(false);
    setMenuTop(0);
  }
  // The menu's state with no notice drawn: closed releases; open keeps (or takes, 0: the notice-free top) the top.
  function track() {
    if (!avoid()) { release(); return; }
    if (held === null) { held = 0; setMenuTop(0); }
  }
  function fit() {
    fitLine();
    onPlace();
  }
  function fitLine() {
    if (notice.hidden || !notice.classList) { spread(); track(); return; }
    layout();
    const step = noticeFit(candidate => { applyFit(candidate); return !cut(main) && (candidate !== 'full' || !cut(second)); }, {second: Boolean(second && !second.hidden)});
    applyFit(step);
    // With no room beside the open Measure menu, its top stops ASIDE_GAP under the notice's bottom (in the lane's frame).
    const frame = lane?.offsetParent?.getBoundingClientRect?.();
    const box = notice.getBoundingClientRect?.();
    const needed = notice.dataset.aside === 'clear' && frame && box ? Math.ceil(box.bottom - frame.top) + ASIDE_GAP : 0;
    if (!avoid()) { release(); return; }
    if (held === null) held = needed;
    setMenuTop(held);
    setWait(needed > held);
  }
  // W7FIX2 review m2: one refit a frame for whatever moved (a window resize, I for the side card, the view pill opened by
  // key or pointer, the Measure menu opening or growing).
  let queued = 0;
  function refit() {
    if (queued) return;
    if (typeof requestAnimationFrame !== 'function') { fit(); return; }
    queued = requestAnimationFrame(() => { queued = 0; fit(); });
  }
  const watched = (watch || []).filter(Boolean);
  // Card 2.33: the viewer's observer (viewerTimers), disconnected at dispose.
  const Observer = viewerTimers(win).ResizeObserver;
  if (typeof Observer === 'function' && watched.length) { const observer = new Observer(() => refit()); for (const element of watched) observer.observe(element); }

  // The discard question is the lab's own dialog: drawn where the lane's notice goes, one line with its two buttons.
  function placeDialog() {
    if (!dialog || dialog.hidden) return;
    const rect = lane.getBoundingClientRect();
    dialog.style.left = `${Math.round(rect.left + rect.width / 2)}px`;
    dialog.style.top = `${Math.round(rect.top)}px`;
  }
  if (dialog) {
    new MutationObserver(placeDialog).observe(dialog, {attributes: true, attributeFilter: ['hidden']});
    win.addEventListener('resize', placeDialog);
  }

  function render(view) {
    const key = JSON.stringify(view);
    if (key === drawn) return;
    drawn = key;
    const hidden = view.hidden || Boolean(view.dialog);
    notice.hidden = hidden;
    notice.dataset.kind = view.kind;
    notice.dataset.underDropdown = String(Boolean(view.underDropdown));
    // W7FIX2 1: an empty lane gives back the stage it widened over (the discard question centres on the lane).
    // W7FIX3 1: an open Measure menu keeps its top (track); a closed one gives it back.
    if (hidden) {
      // Card 2.66 (S16): a hidden notice keeps no words, so a line that ended with nothing after it (Move anchor's click or
      // Escape) leaves the lane, in the DOM too; the next line draws its parts again.
      icon.innerHTML = ''; icon.hidden = true; main.textContent = ''; second.textContent = ''; second.hidden = true;
      actions.replaceChildren?.(); actions.hidden = true; actionsDrawn = '';
      for (const name of LANE_PLACES) lane?.classList?.remove(name); spread(); setWait(false); track(); placeDialog(); onPlace(); return;
    }
    icon.innerHTML = COLOURED_KINDS.includes(view.kind) ? NOTICE_RING
      : view.mark ? `<span class="x-notice-mark">${markGlyph(view.icon)}</span>` : view.icon ? glyph(view.icon) : '';
    icon.hidden = !view.icon;
    main.textContent = view.main;
    if (view.badge) {
      const badge = document.createElement('span');
      badge.className = 'x-notice-badge';
      const face = typeof head === 'function' ? head(view.badge.severity) : null;
      if (face) badge.append(face);
      const word = document.createElement('span');
      word.className = 'x-notice-badge-text';
      word.textContent = view.badge.text;
      badge.append(word);
      main.append(badge);
    }
    second.textContent = view.second;
    second.hidden = !view.second;
    fit();
    // The buttons are built again only when they change, so focus on "Stop placing" survives the snap name changing
    // under the pointer (review F7).
    // Card AN1 (T4): the pick toast is one line, a hairline before Cancel.
    actions.classList?.toggle('xa-notice-acts', Boolean(view.divider));
    notice.classList?.toggle('xa-one-line', Boolean(view.oneLine));
    const actionsKey = JSON.stringify([view.actions, view.keycap]);
    if (actionsKey === actionsDrawn) return;
    actionsDrawn = actionsKey;
    const nodes = view.actions.map(action => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost is-frame x-notice-action';
      button.dataset.action = action.id;
      button.textContent = action.label;
      // Card L23 (E1A): Measure's Retry is held while its wait counts down.
      if (action.disabled) button.disabled = true;
      button.addEventListener('click', () => on[action.id]?.());
      return button;
    });
    if (view.keycap) {
      const key = document.createElement('kbd');
      key.className = 'kbd x-notice-key';
      key.setAttribute('aria-hidden', 'true');
      key.textContent = view.keycap;
      nodes.push(key);
    }
    actions.replaceChildren(...nodes);
    actions.hidden = nodes.length === 0;
    fit();
  }

  return {
    render,
    renderArmed(kind) {
      if (kind === armedDrawn) return;
      armedDrawn = kind;
      armed.dataset.armed = kind;
      armed.hidden = !kind;
    },
    placeDialog,
    fit,
    refit,
    get menuTop() { return menuTop; },
    get waiting() { return waiting; },
    // Card MX3b: the coloured message's fade (notice-lane.js `leave`). bottom.css fades only the two coloured kinds.
    setLeaving(on) { notice.dataset.leaving = String(Boolean(on)); },
  };
}
