// Card U1: the tool row, its settings dropdowns and the pinned card (turn 4 1I-a to 1I-d and 1L-a; turn 3 3M-a x-split,
// x-dock, x-row-reason, x-swatch, x-tooltip-now; turn 2 2A-a, 2D-a, 2G-a, 2N-a). Card UX2 redraws it to R1 (DECISIONS
// "UI pass 2", group 2 accepted, follow-up 6A, gaps round 1B, 21B, 5A):
//   - left: Section, Explode and Snap splits, Selection Mode as one button (card UX3 took View out: the view pill holds it);
//   - More, which holds what does not fit;
//   - right, icons only: Undo, Redo, a separator, Display, Properties and UX1's gear (UX3 moved See-through to the view pill).
//
// Each split's main half is the tool's own button (the ids main.js binds, so the main half does what the tool's key
// does); its tail opens the tool's menu. Card K1: which dropdown is open is not which tool is armed. The row owns the one
// open dropdown; opening one never arms or ends a tool (Measure stays armed with its picks). Section and Explode:
// the main half and the key toggle the dropdown, as the tail does. Snap: the main half turns snapping on or off, the tail
// opens the Snap menu. Display and Properties are icon buttons that open their menus (A and P open and close them, 5A).
// Selection Mode opens the modes; the pill's Select opens the same modes above the pill (S3). Measure's menu opens
// upward from the pill's chevron (4A, 6A). One dropdown shows at a time. A pinned card (the dock, under the tree) stays
// while another dropdown opens. The open dropdown is registered with the close layer (dismiss.js): an outside pointer
// down closes it; a pinned card is never registered, so it never closes on an outside click.
//
// attach-cad-index-after-view (design Decision 7): while a view is on screen (the model's index is still being made),
// main.js passes `reasons`, a reason per dropdown key whose tool waits (indexing-gates.js INDEXING_PANELS). A split with
// a reason dims its main half and its tail, an icon and the Measure chevron dim too, More's row for it is dead, and its
// dropdown does not open: each says the reason instead. With no reasons (every full load) nothing here changes.
import {glyph} from './row-glyphs.js';
import {bindMenuKeys} from './menu-keys.js';
import {chordForAction} from './lab-keymap.js';
import {allLinkText, cleanKinds, snapMark, snapMenuState, toggleAll, toggleKind} from './snap-menu.js';
import {clampHex, hsvForHex, liveHex, hsvToHex, hueFromPoint, pickerPlaces, stepHsv, svFromPoint} from './colour-picker.js';

// The left group's splits (card UX3 took View out).
export const ROW_TOOLS = Object.freeze([
  {key: 'section', label: 'Section', glyph: 'section', keys: 'S'},
  {key: 'explode', label: 'Explode', glyph: 'explode', keys: 'Shift+E'},
  // Card AN1: the Annotate split between Explode and Snap (no key, card call 2A); its main half arms Annotate.
  {key: 'annotate', label: 'Annotate', glyph: 'pen'},
  // GT1a: the GD&T split after Annotate; its label and glyph follow the current type (createToolRow's gdtType).
  {key: 'gdt', label: 'GD&T', glyph: 'typeGdt'},
  {key: 'snap', label: 'Snap', glyph: 'snap', keys: 'Shift+S'},
]);
// The left group's items in their order, Selection Mode ('mode') among them: labels drop and items move into More from
// the right of this list (21B); the first, Section, never leaves the row.
// Card AN1: Annotate after Explode (GT1 inserts gdt after annotate).
// GT1a: GD&T after Annotate.
export const ROW_ORDER = Object.freeze(['section', 'explode', 'annotate', 'gdt', 'snap', 'mode']);
// Card AN1 (11A): the splits a phone never shows, in the row or in More (drawing is desktop and tablet only).
// GT1a: the GD&T split too (phones view only).
export const PHONE_HIDDEN = Object.freeze(['annotate', 'gdt']);
// The right group in its order (UX5 stack regression, coordinator ruling A): when the left group has nothing left to move,
// these move into More from the right too (Settings, Properties, Display, then Redo, Undo), so the row never runs under the
// side card overlay (about 601 to 690 px wide with the card open; PL1: 601 to 760 are phone now, so 761 and a little wider).
// More's row opens the menu or runs the action.
// GT1a: the Annotations list icon after Redo's separator, before Display.
export const RIGHT_ORDER = Object.freeze(['undo', 'redo', 'annots', 'appearance', 'properties', 'settings']);
const RIGHT_ITEMS = Object.freeze({undo: {label: 'Undo', glyph: 'undo'}, redo: {label: 'Redo', glyph: 'redo'}, annots: {label: 'Annotations', glyph: 'list', menu: true}, appearance: {label: 'Display', glyph: 'display', menu: true},
  properties: {label: 'Properties', glyph: 'properties', menu: true}, settings: {label: 'Settings', glyph: 'settings', menu: true}});
// The dropdowns whose main half and key toggle them (they arm nothing; card K1).
export const MODE_DROPDOWNS = Object.freeze(['section', 'explode']);
// Menus whose opener is only their tail, chevron or icon: Measure's (the pill's chevron), Selection Mode, More, Snap,
// Display and Properties.
// Card UX1: Settings opens from the gear (#tool-settings), last in the right group.
// Card AN1: the Annotate dropdown opens from its tail only; opening it never arms.
// GT1a: the GD&T dropdown (its tail only; never arming) and the Annotations window (its icon only, as Display's).
export const FREE_DROPDOWNS = Object.freeze(['measure', 'selection', 'more', 'snap', 'appearance', 'properties', 'settings', 'annotate', 'gdt', 'annots']);
export const PANEL_IDS = Object.freeze({measure: 'measure-settings', section: 'section-settings', appearance: 'appearance-settings',
  explode: 'explode-settings', properties: 'properties-settings', selection: 'selection-settings', more: 'row-more-menu',
  snap: 'snap-settings', settings: 'settings-panel', annotate: 'annotate-settings', gdt: 'gdt-settings', annots: 'annotations-panel'});
// The menus right-aligned under their icon at the row's right end (5A; UX1's Settings under the gear).
// GT1a: the Annotations window right-aligned under its icon.
export const RIGHT_DROPDOWNS = Object.freeze(['appearance', 'properties', 'settings', 'annots']);
// Under this row width every left item starts icon-only (8A: the phone's row is icons only). PL1: a row width, not the
// window's phone breakpoint (isPhone() covers that), so it stays 600 and 761 and wider are unchanged.
export const NARROW_ROW = 600;
export const DROPDOWN_GAP = 8;
// The upward menus: their bottom 8 px above the pill (or the Measure card), their top at least UP_TOP under the stage.
export const UP_GAP = 8;
export const UP_TOP = 16;
// Card MX3a item 9 (Jimmy 27 Sep): the Measure menu's top stops 8 px under the tool row. The top is measured from the
// dropdown slot's top, which is the tool row's bottom (the slot fills the stage under the row; measured live), so the
// value is 8. Its own constant (builder's call, vetoable): UP_TOP is shared with the pill's modes menu and the Place Pin
// menu, which this card does not change.
export const MEASURE_UP_TOP = 8;
// The pill's modes menu (S3): its left edge 4 px left of Select, its bottom 8 px above the pill.
export const PILL_MENU_INSET = 4;
// The model colours of the Display dropdown (card UX4, M1): Original is the part's own colour (uniform colour off);
// Custom is one colour for every part, chosen with the hex field or Pick B. The Aluminum, Steel and Graphite presets went.
export const MODEL_COLOURS = Object.freeze([['original', 'Original', null], ['custom', 'Custom', null]]);
export const MODE_WORDS = Object.freeze({auto: 'Auto', component: 'Component', face: 'Face', edge: 'Edge', vertex: 'Vertex'});
// The five mode rows, drawn from this one list into Selection Mode's menu and the pill's (S3) (UX1-UX2 review, Minor 6).
export const MODE_ROWS = Object.freeze([{mode: 'auto', keys: 'V'}, {mode: 'component', keys: 'Shift+C'}, {mode: 'face', keys: 'X'},
  {mode: 'edge', keys: 'E'}, {mode: 'vertex', keys: 'Shift+V'}]);
export function modeRow(doc, {mode, keys}) {
  const row = doc.createElement('button');
  row.className = 'row row-md x-mode-row';
  row.type = 'button';
  row.setAttribute('role', 'menuitemradio');
  row.dataset.modeChoice = mode;
  row.setAttribute('aria-checked', 'false');
  row.innerHTML = `<span class="row-glyph" data-glyph="${mode}16"></span><span class="row-2l"><span class="row-label">${MODE_WORDS[mode]}</span><span class="row-sub dd-reason"></span></span><span class="menu-kbd" data-keys="${keys}"></span>`;
  return row;
}

// Which dropdown shows under the row: the open one, unless that card is pinned (card K1: never the armed tool).
export function openDropdown({open = null, docked = null} = {}) {
  return open && open !== docked ? open : null;
}

// Does the panel for `key` show, and where: 'dock', 'dropdown' or null.
export function panelPlace(key, state) {
  if (state.docked === key) return 'dock';
  return openDropdown(state) === key ? 'dropdown' : null;
}

// The row's fitting steps (card UX2, 21B and 7A), tried in turn until the row fits: the left group's labels drop one at a
// time from the right; then More appears and items move into it one at a time from the right. The first item (Section)
// never leaves. Under NARROW_ROW every item starts icon-only (8A). The right group is always icons; `right` (RIGHT_ORDER)
// moves into More from the right after the left items, only when the row still does not fit.
export function* overflowSteps({order = ROW_ORDER, narrow = false, right = []} = {}) {
  const labelled = new Set(narrow ? [] : order);
  const hidden = new Set();
  const step = () => ({labelled: new Set(labelled), hidden: new Set(hidden)});
  yield step();
  const fromRight = [...order].reverse();
  for (const key of fromRight) if (labelled.has(key)) { labelled.delete(key); yield step(); }
  for (const key of fromRight.slice(0, -1)) { hidden.add(key); yield step(); }
  for (const key of [...right].reverse()) { hidden.add(key); yield step(); }
}

// The upward menu's place (the Measure menu from the pill, 4A and 6A; card MX3a item 9, 6B), in the slot's frame: always
// bottom-aligned, centred over the whole button (`anchor`: its main half and chevron as one, {left, right}), its bottom
// UP_GAP above `floor` (the pill's top, or the Measure card's when it shows); when it does not fit, its top stops `top`
// under the slot's top (MEASURE_UP_TOP for the Measure menu: 8 px under the tool row) and it scrolls inside (`maxHeight`),
// the card staying where it is. Kept DROPDOWN_GAP inside the slot.
export function upwardPlace({anchor, floor, width, slotWidth, slotHeight, gap = UP_GAP, top = UP_TOP, edge = DROPDOWN_GAP}) {
  const centre = (anchor.left + anchor.right) / 2;
  const left = Math.round(Math.max(edge, Math.min(centre - width / 2, slotWidth - width - edge)));
  const bottom = Math.round(slotHeight - floor + gap);
  const maxHeight = Math.max(0, Math.floor(floor - gap - top));
  return {left, bottom, maxHeight};
}

// Card TX1 item 12 (27 Sep ruling 2): the Measure menu's layout by the window's width. At PHONE_MAX px and below (the
// lab's phone rule, as isPhone() and K1's phone sheets) it is a bottom sheet at most half the screen tall; above, the
// desktop menu opening upward from the pill.
// PL1 (DECISIONS "Phone layout up to 760", 28 Sep 2026): the phone layout runs up to and including 760 px (was 600), so
// 601 to 760 get it as built; 761 and wider are unchanged. The one source of truth: main.js, frame.js, tree.js and
// view-pill.js read PHONE_QUERY, and every CSS phone rule is @media(max-width:760px) (the not-phone rules are
// `not all and (max-width:760px)`, so a fractional width over 760 is desktop in CSS as in JS), matched to this number by
// tests/pl1.test.js.
export const PHONE_MAX = 760;
// TX1 review 2 m4: the one media query the phone rules read, the same as the CSS's @media(max-width:760px).
export const PHONE_QUERY = `(max-width: ${PHONE_MAX}px)`;
// PL1: the width checks the phone rules make, for code and tests that hold a number rather than a media query.
export const isPhoneWidth = width => Number.isFinite(width) && width <= PHONE_MAX;
// x-slider: the accent fill runs to the value. One helper for a person's input (the row's input listener) and a value set
// in code (TX1 review m9: main.js's Settings sync, as Reset and a reload set the speed sliders).
export function renderRangeFill(range) {
  const min = Number(range.min || 0), max = Number(range.max || 100), value = Number(range.value);
  const fill = `${max > min ? Math.round(((value - min) / (max - min)) * 1000) / 10 : 0}%`;
  if (range.style.getPropertyValue('--x-fill') !== fill) range.style.setProperty('--x-fill', fill);
}
// The sheets the phone Measure sheet stacks on: presses in them leave it open (TX1 item 12 stacking).
export const MEASURE_SHEET_PARTS = Object.freeze(['#view-sheet', '#side-card']);
export const measureMenuLayout = width => isPhoneWidth(width) ? 'sheet' : 'dropdown';

// The pill's modes menu (S3), in the stage's frame: its left edge PILL_MENU_INSET left of Select, its bottom UP_GAP above
// the pill; kept DROPDOWN_GAP inside the stage.
export function pillMenuPlace({select, pillTop, width, stageWidth, stageHeight, inset = PILL_MENU_INSET, gap = UP_GAP, edge = DROPDOWN_GAP}) {
  const left = Math.round(Math.max(edge, Math.min(select.left - inset, stageWidth - width - edge)));
  return {left, bottom: Math.round(stageHeight - pillTop + gap), maxHeight: Math.max(0, Math.floor(pillTop - gap - UP_TOP))};
}

// A dropdown's left edge in its slot: under its anchor (right-aligned for an anchor at the row's right end), kept
// DROPDOWN_GAP inside the slot.
// Wave 3 visual call 4 (card UX3): `maxRight`, when given, is the right edge the dropdown must not pass (the open view
// pill's left edge less 8 px); it wins over the anchor, never over the slot's left gap.
export function dropdownLeft({anchorLeft, anchorRight, width, slotWidth, alignRight = false, gap = DROPDOWN_GAP, maxRight = Infinity}) {
  const wanted = alignRight ? anchorRight - width : anchorLeft;
  const right = Math.min(slotWidth - gap, Number.isFinite(maxRight) ? maxRight : Infinity);
  return Math.round(Math.max(gap, Math.min(wanted, right - width)));
}
// The room a dropdown keeps from the open view pill (wave 3 visual call 4).
export const VIEW_PILL_GAP = 8;

// The chosen Model colour tab for the lab's uniform colour switch: Original with it off, Custom with it on.
export function swatchFor({uniform = false} = {}) {
  return uniform ? 'custom' : 'original';
}

// Which left items and icons the row shows as on (the held tint): cuts on, exploded, snapping on, a Properties helper
// shown. Display has no on state; their opener shows when their menu is open. Measure lives in the pill.
// Card AN1: Annotate armed (the pick toast or a session) shows the selected look.
// GT1a: GD&T placing or a GD&T bar open lights the split; the Annotations window open or docked lights its icon.
export function litTools({hasCuts = false, exploded = false, snapping = false, helpers = false, annotating = false, gdt = false, annots = false} = {}) {
  return [hasCuts && 'section', exploded && 'explode', annotating && 'annotate', gdt && 'gdt', snapping && 'snap', annots && 'annots', helpers && 'properties'].filter(Boolean);
}

// Card 2.60 (B9-4): a Mac's Control is ⌃, as the sheet's keycaps (lab-keymap.js CAP_NAMES), so every modifier reads one way.
const KEY_NAMES = {mac: {Shift: '⇧', Cmd: '⌘', Alt: '⌥', Ctrl: '⌃'}, windows: {Shift: 'Shift', Cmd: 'Ctrl', Alt: 'Alt', Ctrl: 'Ctrl'}};
// Keycaps for a chord such as "Shift+E" (3M-a x-kbd: Mac ⌘ ⇧ ⌥, Windows Ctrl Shift Alt).
// Card 2.60 fix round: a chord in ARIA's key names for aria-keyshortcuts (Alt, Control, Shift, Meta): Cmd is Meta on a Mac and
// Control on Windows, as the chord runs there; Ctrl is Control.
export function ariaChord(chord, isMac = false) {
  return String(chord || '').split('+').filter(Boolean).map(key => (key === 'Cmd' ? (isMac ? 'Meta' : 'Control') : key === 'Ctrl' ? 'Control' : key)).join('+');
}
export function keycaps(chord, isMac = false) {
  const names = KEY_NAMES[isMac ? 'mac' : 'windows'];
  return String(chord || '').split('+').filter(Boolean).map(key => names[key] || key);
}

// Card 2.62 (B9-17): `isMac` is a boolean or a getter (main.js's macKeys(), the Keyboard setting).
const macOf = isMac => Boolean(typeof isMac === 'function' ? isMac() : isMac);

export function createToolRow({doc = document, runAction = () => {}, getMode = () => null, dismiss = null,
  onLayout = () => {}, onDockChange = () => {}, onOpenChange = () => {}, onOverflowChange = () => {}, isMac = false, phone = globalThis.matchMedia?.(PHONE_QUERY),
  getSnap = () => ({on: true, kinds: []}), onSnapKinds = () => {}, Observer = globalThis.ResizeObserver, viewPillRect = () => null,
  gdtType = () => ({label: 'GD&T', glyph: 'typeGdt'}), measureTop = () => 0}) {
  const $ = selector => doc.querySelector(selector);
  const row = $('#tool-row');
  const slot = $('#dropdown-slot');
  const dock = $('#dock-slot');
  const more = $('#tool-row-more');
  const moreCount = $('#tool-row-more-count');
  const moreMenu = $('#row-more-menu');
  const modeButton = $('#selection-mode-button');
  const modeSelect = $('#selection-filter');
  const displayButton = $('#tool-display');
  const propertiesButton = $('#tool-properties');
  const measureChevron = $('#pill-measure-menu');
  const pillMenu = $('#selection-pill-menu');
  const pillSelect = $('#pill-select');
  const gear = $('#tool-settings');
  const splits = new Map(ROW_TOOLS.map(tool => [tool.key, row.querySelector(`.x-split[data-tool="${tool.key}"]`)]));
  // The left group's items in ROW_ORDER: the splits and the Selection Mode button.
  const items = new Map(ROW_ORDER.map(key => [key, key === 'mode' ? modeButton : splits.get(key)]));
  const panels = new Map(Object.entries(PANEL_IDS).map(([key, id]) => [key, $(`#${id}`)]));
  // The icons at the row's right end that open a menu.
  // GT1a: the Annotations list icon opens its window as Display's icon does.
  const icons = new Map([['annots', $('#tool-annots')], ['appearance', displayButton], ['properties', propertiesButton], ['settings', gear]].filter(([, element]) => element));
  // The right group's items, which move into More last (RIGHT_ORDER), and the separator between Redo and Display.
  const rightItems = new Map([['undo', $('#undo')], ['redo', $('#redo')], ...icons].filter(([, element]) => element));
  const rightSep = row.querySelector(':scope > .x-sep');
  const tooltip = doc.createElement('div');
  tooltip.className = 'tooltip row-tooltip-now';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  (doc.root || doc.body).append(tooltip); // Card L5: in the viewer's box (main.js's scoped document), not the page's body

  let open = null;
  let docked = null;
  let lastDocked = null;
  let lastOpen = null;
  // The close layer's handle for the open dropdown, and which key it holds.
  let layer = null;
  let layerKey = null;
  // The pill's modes menu (S3) has its own handle on the same layer.
  let pillLayer = null;
  let pillOpen = false;
  let facts = {mode: null, measuring: false, hasCuts: false, exploded: false, helpers: false, explodeReason: '', reasons: {}};
  // The reason the tool behind a dropdown key waits for the index, or ''; and the reasons More's rows were last drawn with.
  const waitingReason = key => facts.reasons?.[key] || '';
  let moreReasons = '{}';
  let hiddenTools = new Set();
  let fitKey = '';
  const isPhone = () => Boolean(phone?.matches);
  const state = () => ({open, docked});
  const snapNow = () => { const snap = getSnap() || {}; return {on: Boolean(snap.on), kinds: cleanKinds(snap.kinds)}; };

  // Card 2.67 (R5-3): a key hint that names its action (a menu's foot) takes its chord from the shortcut table.
  doc.querySelectorAll('[data-keys-action]').forEach(element => { element.dataset.keys = chordForAction(element.dataset.keysAction) ?? ''; });
  // The mode rows, before the glyphs and keycaps are filled.
  for (const menu of [panels.get('selection'), pillMenu]) menu?.append(...MODE_ROWS.map(spec => modeRow(doc, spec)));
  // Glyphs once; keycaps now and again at each render() when the Keyboard setting changed (card 2.62: every [data-keys] and
  // the Snap menu's "Hold ⌥" chip, in the setting's names).
  const fillGlyph = element => { element.innerHTML = glyph(element.dataset.glyph); };
  doc.querySelectorAll('[data-glyph]').forEach(fillGlyph);
  let capsMac = null;
  function drawKeycaps() {
    const mac = macOf(isMac);
    if (mac === capsMac) return;
    capsMac = mac;
    const capsFor = chord => keycaps(chord, mac).map(name => {
      const cap = doc.createElement('span');
      cap.className = 'kbd';
      cap.textContent = name;
      return cap;
    });
    doc.querySelectorAll('[data-keys]').forEach(element => {
      element.replaceChildren(...capsFor(!mac && element.dataset.keysWin ? element.dataset.keysWin : element.dataset.keys));
    });
    // The "Hold Alt" chip through the lab's keycaps: "Hold ⌥" on a Mac, as the shortcuts overlay draws Alt (DECISIONS, the
    // Hold Alt chip on a Mac, coordinator call; UX1-UX2 review, Minor 10).
    const holdKey = $('#snap-hold-key');
    if (holdKey) holdKey.textContent = `Hold ${keycaps('Alt', mac).join('')}`;
  }
  drawKeycaps();

  // ---- the tooltip for a dead control (x-tooltip-now): no dwell, 8 under its control (8 above one in the pill) ----
  function showReason(control) {
    const reason = control?.dataset.reason;
    if (!reason || control.getAttribute('aria-disabled') !== 'true') { tooltip.hidden = true; return; }
    showText(control, reason);
  }
  // The control the reason tooltip shows for, so a reason that clears while it shows takes it away.
  let reasonFor = null;
  function showText(control, reason) {
    reasonFor = control;
    tooltip.textContent = reason;
    tooltip.hidden = false;
    const rect = control.getBoundingClientRect();
    const width = tooltip.offsetWidth;
    const viewport = doc.documentElement.clientWidth;
    tooltip.style.left = `${Math.round(Math.max(DROPDOWN_GAP, Math.min(rect.left, viewport - width - DROPDOWN_GAP)))}px`;
    const above = control.dataset.tipPos === 'above';
    // Card UX3: the view pill's dead commands say why to their left, as their hover text shows.
    if (control.dataset.tipPos === 'left') {
      tooltip.style.left = `${Math.round(Math.max(DROPDOWN_GAP, rect.left - width - DROPDOWN_GAP))}px`;
      tooltip.style.top = `${Math.round(rect.top + rect.height / 2 - tooltip.offsetHeight / 2)}px`;
      return;
    }
    tooltip.style.top = `${Math.round(above ? rect.top - tooltip.offsetHeight - DROPDOWN_GAP : rect.bottom + DROPDOWN_GAP)}px`;
  }
  const hideReason = () => { tooltip.hidden = true; reasonFor = null; };
  // A control that can be dead with a reason (aria-disabled and data-reason) says why on hover and focus.
  // `mark: false` (a control that waits for the index): the listeners are remembered here, not on the element, so the
  // control carries no attribute a full load's markup lacks.
  const unmarked = new WeakSet();
  function attachReason(control, {mark = true} = {}) {
    if (!control || control.dataset.reasonAttached || unmarked.has(control)) return;
    if (mark) control.dataset.reasonAttached = 'true'; else unmarked.add(control);
    control.addEventListener('pointerenter', () => showReason(control));
    control.addEventListener('pointerleave', hideReason);
    control.addEventListener('focus', () => showReason(control));
    control.addEventListener('blur', hideReason);
  }
  // attach-cad-index-after-view: a control that waits for the index is dead with the reason (aria-disabled, data-reason
  // and aria-description), and says it on hover and focus; once the reason clears no attribute stays and a tooltip shown
  // for it goes. Only a control this put the reason on is ever cleared, so a full load touches nothing.
  const waitingControls = new Set();
  function setWaiting(control, reason) {
    if (!control) return;
    if (reason) {
      waitingControls.add(control);
      attachReason(control, {mark: false});
      control.setAttribute('aria-disabled', 'true');
      control.dataset.reason = reason;
      control.setAttribute('aria-description', reason);
      if (reasonFor === control && tooltip.textContent !== reason) showReason(control);
    } else if (waitingControls.delete(control)) {
      control.removeAttribute('aria-disabled');
      delete control.dataset.reason;
      control.removeAttribute('aria-description');
      if (reasonFor === control) hideReason();
    }
  }
  for (const control of [...splits.values()].map(split => split.querySelector('.split-main')).concat(modeButton)) attachReason(control);
  pillSelect?.addEventListener('pointerleave', hideReason);
  // A dead main half does nothing but say why (its key still runs, as before: the key path gives its own reason).
  for (const split of splits.values()) {
    split.addEventListener('click', event => {
      const main = split.querySelector('.split-main');
      if (main.getAttribute('aria-disabled') === 'true' && main.contains(event.target)) {
        event.stopPropagation();
        event.preventDefault();
        showReason(main);
      }
    }, true);
  }

  // ---- opening and closing ----
  // After any change: render, tell main.js when the pinned card changed (a pinned Section or Properties card keeps
  // working, card U1 correction F3), and place marks against the new covers.
  function changed() {
    render();
    if (docked !== lastDocked) { lastDocked = docked; onDockChange(docked); }
    const shown = openDropdown(state());
    if (shown !== lastOpen) { lastOpen = shown; onOpenChange(shown); }
    onLayout();
  }

  // The control a dropdown drops from: its tail, the mode button, its icon, the pill's chevron, or More when its item
  // sits in More.
  const itemOf = key => key === 'selection' ? 'mode' : key;
  function anchorOf(key) {
    if (key === 'more' || hiddenTools.has(itemOf(key))) return more;
    if (key === 'selection') return modeButton;
    if (key === 'measure') return measureChevron;
    if (icons.has(key)) return icons.get(key);
    return splits.get(key)?.querySelector('.split-tail') || null;
  }
  // Keyboard: opening from a tail moves focus into the dropdown (its first control below the header), closing returns
  // it to the tail (card U1 correction 5).
  // A menu of choices (Selection Mode) focuses its checked row, as the pill's modes do (UX1-UX2 code review, Major 1).
  function focusInto(key) {
    const panel = panels.get(key);
    if (!panel || panel.hidden) return;
    const checked = panel.querySelector('[role="menuitemradio"][aria-checked="true"]');
    if (checked && !checked.disabled && checked.getClientRects().length > 0) { checked.focus({preventScroll: true}); return; }
    const target = [...panel.querySelectorAll('button, input, select, textarea, summary, [tabindex]')]
      .find(element => !element.closest('.dd-head') && !element.disabled && element.tabIndex >= 0 && element.getClientRects().length > 0);
    (target || panel.querySelector('.dd-close'))?.focus({preventScroll: true});
  }
  function focusBack(key, panel) {
    const active = doc.activeElement;
    if (active && active !== doc.body && !panel?.contains(active)) return;
    anchorOf(key)?.focus({preventScroll: true});
  }

  // What opened the dropdown for `key`, for the close layer's toggle rule: a Section or Explode main half and tail
  // (both toggle it), the Snap tail, the Selection Mode button, the Display, Properties or Settings icon, Measure's chevron on the
  // pill, or More for its own menu. A dropdown opened through More does not count More as its opener: a press on More
  // closes it (chrome) and opens the More menu, so another item in More is one click away.
  function openerOf(key) {
    if (key === 'selection') return modeButton;
    if (key === 'more') return more;
    if (key === 'measure') return [measureChevron].filter(Boolean);
    if (icons.has(key)) return [icons.get(key)].filter(Boolean);
    // Not the split as a whole: Section's × (turn cuts off) is chrome, so it closes the dropdown and then does its job.
    if (MODE_DROPDOWNS.includes(key)) return [...(splits.get(key)?.querySelectorAll('.split-main, .split-tail') || [])];
    // Snap's main half turns snapping on or off: chrome, so it closes the menu and does its job.
    return [splits.get(key)?.querySelector('.split-tail')].filter(Boolean);
  }

  // Keep the close layer in step with the open dropdown: register it when one opens, drop it when it closes by its own
  // path (its tail, ×, Escape, pinning). The layer closes it on an outside pointer down (reason 'model', 'chrome',
  // 'opener' or 'replaced'); focus then stays where the pointer went. Escape returns focus to the opener.
  function syncLayer() {
    if (!dismiss) return;
    const shown = openDropdown(state());
    if (shown === layerKey && (!shown || layer?.open)) return;
    if (layerKey && layer?.open) layer.release();
    layer = null;
    layerKey = shown;
    if (!shown) return;
    const panel = panels.get(shown);
    // Section's drag handle on the model belongs to its dropdown: dragging the plane keeps the dropdown open. Card TX1 item
    // 12 (stacking): the phone Measure sheet's lower sheet (the view sheet or the Issues sheet) belongs to it too, so a
    // press there leaves the Measure sheet open.
    layer = dismiss.openLayer(panel, {kind: 'dropdown', key: shown, opener: () => openerOf(shown),
      parts: () => (shown === 'section' ? [doc.querySelector('#section-drag-handle')]
        : shown === 'measure' && panel.classList.contains('is-sheet') ? MEASURE_SHEET_PARTS.map(sel => doc.querySelector(sel)) : []).filter(Boolean),
      onClose: ({reason}) => {
        layer = null;
        layerKey = null;
        if (open !== shown) return;
        open = null;
        hideReason();
        changed();
        if (reason === 'escape') focusBack(shown, panel);
      }});
  }

  function toggle(key, {keyboard = false} = {}) {
    hideReason();
    // A pinned card is already open: its tail or key leaves it where it is.
    if (docked === key) { if (open) open = null; changed(); return; }
    // Selection Mode disabled (a pick forces its mode): the menu does not open and the reason shows.
    if (key === 'selection' && modeSelect.disabled && open !== key) { showReason(modeButton); return; }
    // A tool that waits for the index: its dropdown does not open and its opener says why.
    if (waitingReason(key) && open !== key) { showReason(anchorOf(key)); return; }
    // Card AN1 (11A): the Annotate dropdown cannot open on a phone.
    if (isPhone() && PHONE_HIDDEN.includes(key) && open !== key) return;
    open = open === key ? null : key;
    changed();
    if (keyboard && openDropdown(state()) === key) focusInto(key);
  }

  function close(key) {
    hideReason();
    const panel = panels.get(key);
    if (docked === key) docked = null;
    if (open === key) open = null;
    changed();
    // attach-cad-index-after-view (review round 1): the panel of a tool that waits for the index is closed by the view
    // load, not by a person, and its opener is dead: the focus stays where it is, or the opener would say its reason
    // with no pointer near it.
    if (waitingReason(key)) return;
    focusBack(key, panel);
  }

  function pin(key) {
    if (isPhone()) return;
    if (docked === key) { unpin(key); return; }
    docked = key;
    if (open === key) open = null;
    changed();
  }

  // Unpinning puts the card back under its button.
  function unpin(key) {
    docked = null;
    open = key;
    changed();
  }

  // Card AN1: while a bar shows in #bars-slot (above the Measure card and the pill), the upward menus stop above it.
  function barsTop() {
    const bars = doc.querySelector('#bars-slot');
    return bars && !bars.hidden && bars.getClientRects().length ? bars.getBoundingClientRect().top : Infinity;
  }

  // ---- the pill's modes menu (S3): above the pill, on the close layer ----
  function placePillMenu() {
    const stage = pillMenu.offsetParent || pillMenu.parentElement;
    const pill = doc.querySelector('#pill');
    if (!stage || !pill || !pillSelect) return;
    const stageRect = stage.getBoundingClientRect();
    const select = pillSelect.getBoundingClientRect();
    // Wave 2 visual 3: above the Measure card when it shows (the Measure menu's rule), never over it.
    const card = doc.querySelector('#measurement-strip');
    // Card AN1: a shown bar (above the card) is the floor then.
    const cardTop = Math.min(card && !card.hidden && card.getClientRects().length ? card.getBoundingClientRect().top : Infinity, barsTop());
    const place = pillMenuPlace({select: {left: select.left - stageRect.left}, pillTop: Math.min(pill.getBoundingClientRect().top, cardTop) - stageRect.top,
      width: pillMenu.offsetWidth, stageWidth: stageRect.width, stageHeight: stageRect.height});
    pillMenu.style.left = `${place.left}px`;
    pillMenu.style.bottom = `${place.bottom}px`;
    pillMenu.style.maxHeight = `${place.maxHeight}px`;
  }
  function openPillModes({keyboard = false} = {}) {
    if (!pillMenu) return false;
    // Selection Mode disabled (a pick forces its mode): the menu does not open; the reason shows by Select.
    if (modeSelect.disabled) { if (pillSelect) showText(pillSelect, modeSelect.title); return false; }
    if (pillOpen) return true;
    hideReason();
    // One surface at a time: an open dropdown closes first ('replaced' on the layer).
    pillOpen = true;
    pillMenu.hidden = false;
    pillSelect?.setAttribute('aria-expanded', 'true');
    renderModeButton();
    placePillMenu();
    if (dismiss) {
      pillLayer = dismiss.openLayer(pillMenu, {kind: 'menu', key: 'selection-pill', opener: () => [pillSelect].filter(Boolean),
        onClose: ({reason}) => { pillLayer = null; hidePillModes(); if (reason === 'escape') pillSelect?.focus({preventScroll: true}); }});
    }
    if (keyboard) pillMenu.querySelector('[aria-checked="true"]')?.focus({preventScroll: true});
    onLayout();
    return true;
  }
  function hidePillModes() {
    if (!pillMenu || !pillOpen) return;
    pillOpen = false;
    pillMenu.hidden = true;
    pillSelect?.setAttribute('aria-expanded', 'false');
    onLayout();
  }
  function closePillModes(reason = 'program') {
    if (pillLayer?.open) { pillLayer.close(reason); return; }
    hidePillModes();
  }

  // Escape on the menu rung: the open dropdown or the pill's modes close; focus goes back to the opener.
  function escape() {
    if (pillOpen) { closePillModes('escape'); return true; }
    const shown = openDropdown(state());
    if (!shown) return false;
    if (layer?.open) return layer.close('escape');
    const panel = panels.get(shown);
    open = null;
    changed();
    focusBack(shown, panel);
    return true;
  }

  // Up, Down, Home and End walk the rows of Selection Mode, Snap, More and the pill's modes (UX1-UX2 code review, Major 1).
  for (const menu of [panels.get('selection'), panels.get('snap'), moreMenu, pillMenu]) if (menu) bindMenuKeys(menu, {doc});

  // A click with no pointer (detail 0) came from Enter or Space.
  for (const [key, split] of splits) split.querySelector('.split-tail').addEventListener('click', event => toggle(key, {keyboard: event.detail === 0}));
  more.addEventListener('click', event => { if (open !== 'more') renderMoreMenu(); toggle('more', {keyboard: event.detail === 0}); });
  modeButton.addEventListener('click', event => toggle('selection', {keyboard: event.detail === 0}));
  measureChevron?.addEventListener('click', event => toggle('measure', {keyboard: event.detail === 0}));
  // Card UX1: the gear opens Settings.
  gear?.addEventListener('click', event => toggle('settings', {keyboard: event.detail === 0}));
  moreMenu.addEventListener('click', event => {
    // Undo and Redo in More run their action (a dead one does nothing); More closes. Waves 1 to 5 review, Minor 4: dead or
    // not is read from their row button now (a Cmd+Z while More is open changes it), and from the keyboard focus goes back
    // to More, not to the page.
    const action = event.target.closest('[data-more-action]');
    if (action) {
      const key = action.dataset.moreAction;
      if (rightItems.get(key)?.disabled) { action.setAttribute('aria-disabled', 'true'); return; }
      open = null; changed();
      runAction(key);
      if (event.detail === 0) more.focus({preventScroll: true});
      return;
    }
    const item = event.target.closest('[data-more-tool]');
    if (!item) return;
    // A waiting tool's row is dead: it says why and More stays open.
    if (item.getAttribute('aria-disabled') === 'true') { if (item.dataset.reason) showText(item, item.dataset.reason); return; }
    open = null;
    toggle(item.dataset.moreTool, {keyboard: event.detail === 0});
  });
  // Measure's pick buttons (A, B and the frame's Origin, Normal and X direction) arm Measure first when it is off, as M
  // would, then arm their slot (card U1 correction 4). If Measure did not arm (a pin draft question), the click stops.
  panels.get('measure').addEventListener('click', event => {
    if (!event.target.closest?.('#frame-origin, #frame-normal, #frame-xDirection') || getMode() === 'measure') return;
    runAction('measure');
    if (getMode() !== 'measure') { event.stopPropagation(); event.preventDefault(); }
  }, true);
  doc.querySelectorAll('[data-dd-pin]').forEach(button => button.addEventListener('click', () => pin(button.dataset.ddPin)));
  doc.querySelectorAll('[data-dd-close]').forEach(button => button.addEventListener('click', () => close(button.dataset.ddClose)));
  // A phone has no dock: a pinned card becomes the open dropdown (a phone sheet on the close layer).
  phone?.addEventListener?.('change', () => { if (isPhone() && docked) { open = docked; docked = null; } changed(); });

  // ---- controls inside the menus that drive the lab's own controls ----
  const fire = (element, type = 'change') => element.dispatchEvent(new Event(type, {bubbles: true}));
  // Both modes menus (the row's and the pill's): a row sets the mode and closes its menu.
  doc.querySelectorAll('[data-mode-choice]').forEach(button => button.addEventListener('click', () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    const inPill = Boolean(pillMenu?.contains(button));
    if (modeSelect.value !== button.dataset.modeChoice) {
      modeSelect.value = button.dataset.modeChoice;
      fire(modeSelect);
    }
    if (inPill) closePillModes();
    else if (open === 'selection') { open = null; changed(); }
    render();
  }));

  // The Snap menu: the switch, "All off" / "All on" and one checkbox per kind (snap-menu.js). The menu stays open.
  const snapSwitch = $('#snap-switch');
  // The "Hold Alt" chip: drawKeycaps() above.
  const snapAll = $('#snap-all');
  const snapKinds = $('#snap-kinds');
  snapKinds?.replaceChildren(...snapMenuState({snapOn: true}).rows.map(({kind, label}) => {
    const item = doc.createElement('button');
    item.type = 'button';
    item.className = 'row x-snap-kind';
    item.setAttribute('role', 'menuitemcheckbox');
    item.dataset.snapKind = kind;
    item.innerHTML = `<span class="x-check" aria-hidden="true">${glyph('check', 12)}</span><span class="x-snap-mark">${snapMark(kind)}</span><span class="row-label"></span>`;
    item.querySelector('.row-label').textContent = label;
    return item;
  }));
  snapSwitch?.addEventListener('click', () => { runAction('snap-toggle'); render(); });
  snapAll?.addEventListener('click', () => {
    const snap = snapNow();
    if (!snap.on) return;
    onSnapKinds(toggleAll(snap.kinds));
    render();
  });
  snapKinds?.addEventListener('click', event => {
    const item = event.target.closest('[data-snap-kind]');
    if (!item) return;
    const snap = snapNow();
    const next = toggleKind(snap.kinds, item.dataset.snapKind, {snapOn: snap.on});
    if (next.join() !== snap.kinds.join()) onSnapKinds(next);
    render();
  });

  const displayMode = $('#display-mode');
  doc.querySelectorAll('[data-display-choice]').forEach(button => button.addEventListener('click', () => {
    if (displayMode.value === button.dataset.displayChoice) return;
    displayMode.value = button.dataset.displayChoice;
    fire(displayMode);
    render();
  }));
  // Card UX4: Model colour M1 with E1 and Pick B. #uniform-colour (on for Custom) and #uniform-colour-value (the custom
  // colour, '#RRGGBB') hold the state main.js recolours from and the inspection snapshot reads. An edit fires 'input' on
  // the value for every new colour (main.js recolours at most once a frame and opens one Undo step) and 'change' when it
  // ends: a drag's release, the hex field's change, a key on the picker. No browser colour picker ever opens.
  const appearancePanel = panels.get('appearance');
  const uniform = $('#uniform-colour');
  const uniformValue = $('#uniform-colour-value');
  const customPanel = $('#custom-colour-panel');
  const customChip = $('#custom-colour-chip');
  const hexField = $('#custom-colour-hex');
  const pickButton = $('#custom-colour-pick');
  const picker = $('#custom-colour-picker');
  const shade = $('#custom-colour-sv');
  const hueBar = $('#custom-colour-hue');
  // The custom colour (session memory; it starts at the lab's --canvas-part, which main.js writes into the value), whether
  // Custom has been chosen yet (its dot is hatched until then), the picker's open state and its HSV.
  let customColour = clampHex(uniformValue.value) || '#8B9199';
  let customUsed = false;
  let pickOpen = false;
  let hsv = hsvForHex(customColour, null);
  function paintColour() {
    appearancePanel.style.setProperty('--x-custom-colour', customColour);
    customChip.classList.toggle('is-set', customUsed);
    if (doc.activeElement !== hexField && hexField.value !== customColour) hexField.value = customColour;
    if (doc.activeElement !== hexField) hexField.classList.remove('is-bad');
    shade.style.setProperty('--x-picker-hue', `hsl(${Math.round(hsv[0] * 10) / 10}, 100%, 50%)`);
    const places = pickerPlaces(hsv);
    const dot = shade.firstElementChild;
    dot.style.left = `${places.dotLeft}%`;
    dot.style.top = `${places.dotTop}%`;
    hueBar.firstElementChild.style.left = `${places.knobLeft}%`;
    shade.setAttribute('aria-valuenow', String(Math.round(hsv[1] * 100)));
    shade.setAttribute('aria-valuetext', `Saturation ${Math.round(hsv[1] * 100)}%, brightness ${Math.round(hsv[2] * 100)}%, ${customColour}`);
    hueBar.setAttribute('aria-valuenow', String(Math.round(hsv[0])));
    hueBar.setAttribute('aria-valuetext', `Hue ${Math.round(hsv[0])} degrees, ${customColour}`);
  }
  // A new custom colour from the hex field, the picker or its keys: the dots, the field and the picker follow at once.
  function setCustom(hex, next = null) {
    hsv = next || hsvForHex(hex, hsv);
    const changed = hex !== customColour || clampHex(uniformValue.value) !== hex || !uniform.checked;
    customColour = hex;
    customUsed = true;
    if (changed) {
      uniformValue.value = hex;
      uniform.checked = true;
      fire(uniformValue, 'input');
    }
    paintColour();
    return changed;
  }
  const endColourEdit = () => fire(uniformValue, 'change');
  doc.querySelectorAll('[data-swatch]').forEach(button => button.addEventListener('click', () => {
    const choice = button.dataset.swatch;
    if (choice === swatchFor({uniform: uniform.checked})) return;
    if (choice === 'original') { uniform.checked = false; pickOpen = false; }
    else { uniformValue.value = customColour; uniform.checked = true; customUsed = true; }
    fire(uniform);
    render();
  }));
  // E1: the hex field. Six digits apply at once; three (#FFF) apply when the field commits, so a six-digit hex being typed
  // never flashes its three-digit start (UX4 stack-top review, Minor 7). The red ring shows while the text cannot be a
  // colour and nothing changes; leaving the field (or Enter) puts the current colour back and ends the edit, one Undo step
  // per typed value. An edit that applied a colour always ends, even when the text went back to what it was and the
  // browser sends no change (Minor 6: the Undo step stayed open).
  let hexEditing = false;
  const endHexEdit = () => {
    const hex = clampHex(hexField.value);
    if (hex && setCustom(hex)) hexEditing = true;
    if (!hexEditing) return;
    hexEditing = false;
    endColourEdit();
  };
  hexField.addEventListener('input', () => {
    const {hex, bad} = liveHex(hexField.value);
    hexField.classList.toggle('is-bad', bad);
    if (hex && setCustom(hex)) hexEditing = true;
  });
  hexField.addEventListener('change', endHexEdit);
  hexField.addEventListener('blur', () => { endHexEdit(); hexField.classList.remove('is-bad'); paintColour(); });
  hexField.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); hexField.blur(); }
  });
  // Pick B: Pick opens the picker inside the Custom panel; Pick again closes it. The hex field stays editable either way.
  pickButton.addEventListener('click', () => { pickOpen = !pickOpen; render(); });
  // A drag on the square or the bar holds the pointer (setPointerCapture), so it keeps working past their edges and
  // past the menu's; the press began inside the menu, so the close layer never closes it.
  function dragOn(element, toHsv) {
    element.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      element.focus?.({preventScroll: true});
      try { element.setPointerCapture?.(event.pointerId); } catch { /* a synthetic press has no pointer to hold */ }
      let done = false;
      const owner = element.ownerDocument || doc;
      const move = at => {
        // A move with no button held means the release was missed (the pointer was not held: capture failed, a synthetic
        // press): the drag ends instead of recolouring on hover (UX4 stack-top review, Minor 9).
        if (at.type === 'pointermove' && at.buttons === 0) { end(); return; }
        const rect = element.getBoundingClientRect();
        const next = toHsv(hsv, (at.clientX - rect.left) / (rect.width || 1), (at.clientY - rect.top) / (rect.height || 1));
        setCustom(hsvToHex(next), next);
      };
      const end = () => {
        if (done) return;
        done = true;
        for (const type of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) element.removeEventListener(type, type === 'pointermove' ? move : end);
        for (const type of ['pointerup', 'pointercancel']) owner.removeEventListener?.(type, end, true);
        endColourEdit();
      };
      move(event);
      element.addEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) element.addEventListener(type, end);
      // A release anywhere ends it too, when the pointer could not be held.
      for (const type of ['pointerup', 'pointercancel']) owner.addEventListener?.(type, end, true);
    });
    // Arrows move the dot or the knob by 1%, Shift+arrows by 10%; each press is one step. They never reach the lab's keys.
    element.addEventListener('keydown', event => {
      const next = stepHsv(hsv, element === hueBar ? 'hue' : 'shade', event.key, event.shiftKey);
      if (!next) return;
      event.preventDefault();
      event.stopPropagation();
      setCustom(hsvToHex(next), next);
      endColourEdit();
    });
  }
  dragOn(shade, (current, x, y) => svFromPoint(current, x, y));
  dragOn(hueBar, (current, x) => hueFromPoint(current, x));

  // ---- the row: states, labels, overflow ----
  function renderSplits(lit) {
    for (const [key, split] of splits) {
      const main = split.querySelector('.split-main');
      const tail = split.querySelector('.split-tail');
      const shown = panelPlace(key, state()) === 'dropdown';
      split.classList.toggle('is-on', lit.includes(key) && key !== 'snap');
      split.classList.toggle('x-snap-on', key === 'snap' && lit.includes('snap'));
      split.classList.toggle('is-open', shown);
      tail.classList.toggle('s-open', shown);
      tail.setAttribute('aria-expanded', String(shown));
      const clear = key === 'section' && facts.hasCuts;
      split.classList.toggle('has-clear', clear);
      const label = split.querySelector('.split-label');
      // GT1a: the GD&T split reads the current type (its label, glyph and tooltip).
      const current = key === 'gdt' ? gdtType() : null;
      const text = clear ? 'Cuts on' : current ? current.label : ROW_TOOLS.find(tool => tool.key === key).label;
      if (label.textContent !== text) label.textContent = text;
      if (current) {
        const icon = split.querySelector('.split-glyph');
        if (icon && icon.dataset.glyph !== `${current.glyph}20`) { icon.dataset.glyph = `${current.glyph}20`; fillGlyph(icon); }
        if (main.dataset.tip !== current.label) { main.dataset.tip = current.label; main.setAttribute('aria-label', current.label); }
        main.setAttribute('aria-pressed', String(lit.includes('gdt')));
      }
      if (key === 'snap') main.setAttribute('aria-pressed', String(lit.includes('snap')));
      if (key === 'annotate') main.setAttribute('aria-pressed', String(lit.includes('annotate')));
      // A tool that waits for the index is dead with that reason, main half and tail; Explode keeps its own.
      const waits = waitingReason(key);
      const reason = waits || (key === 'explode' ? facts.explodeReason : '');
      if (reason) { main.setAttribute('aria-disabled', 'true'); main.dataset.reason = reason; }
      else { main.removeAttribute('aria-disabled'); delete main.dataset.reason; }
      split.classList.toggle('is-disabled', Boolean(reason));
      if (waits) {
        waitingControls.add(main);
        main.setAttribute('aria-description', waits);
        if (reasonFor === main && tooltip.textContent !== waits) showReason(main);
      } else if (waitingControls.delete(main)) {
        main.removeAttribute('aria-description');
        if (reasonFor === main) { if (reason) showReason(main); else hideReason(); }
      }
      setWaiting(tail, waits);
    }
    // Display and Properties: their icon shows open while their menu is; Properties lit while a helper shows.
    for (const [key, icon] of icons) {
      if (!icon) continue;
      const shown = panelPlace(key, state()) === 'dropdown';
      icon.classList.toggle('s-open', shown);
      icon.setAttribute('aria-expanded', String(shown));
      icon.classList.toggle('is-lit', lit.includes(key));
      setWaiting(icon, waitingReason(key));
    }
    if (measureChevron) {
      const shown = panelPlace('measure', state()) === 'dropdown';
      measureChevron.classList.toggle('s-open', shown);
      measureChevron.setAttribute('aria-expanded', String(shown));
      setWaiting(measureChevron, waitingReason('measure'));
    }
  }

  // Card AN1 (11A): on a phone the Annotate split stays hidden whatever the step says, and More leaves it out.
  function applyStep(step) {
    const phoneHidden = isPhone() ? new Set(PHONE_HIDDEN) : new Set();
    for (const [key, item] of items) {
      item.hidden = step.hidden.has(key) || phoneHidden.has(key);
      item.classList.toggle('is-icon', !step.labelled.has(key));
    }
    for (const [key, item] of rightItems) item.hidden = step.hidden.has(key);
    if (rightSep) rightSep.hidden = ['undo', 'redo'].every(key => step.hidden.has(key)) || ['annots', 'appearance', 'properties', 'settings'].every(key => step.hidden.has(key));
    const inMore = [...step.hidden].filter(key => !phoneHidden.has(key));
    more.hidden = inMore.length === 0;
    moreCount.textContent = String(inMore.length);
    hiddenTools = step.hidden;
  }

  // More's rows: the glyph, the name ("Selection Mode: Auto", "Snap", "Explode") and a right chevron; each opens that
  // item's menu anchored to More.
  function renderMoreMenu() {
    const word = MODE_WORDS[modeSelect.value] || 'Auto';
    const leftRows = ROW_ORDER.filter(key => hiddenTools.has(key) && !(isPhone() && PHONE_HIDDEN.includes(key))).map(key => {
      const tool = ROW_TOOLS.find(item => item.key === key);
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'row';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('aria-haspopup', 'true');
      item.dataset.moreTool = key === 'mode' ? 'selection' : key;
      // GT1a: More's GD&T row reads the current type's name with its glyph.
      const current = key === 'gdt' ? gdtType() : null;
      const icon = key === 'mode' ? `${modeSelect.value in MODE_WORDS ? modeSelect.value : 'auto'}` : current ? current.glyph : tool.glyph;
      item.innerHTML = `<span class="row-glyph">${glyph(icon)}</span><span class="row-label"></span><span class="disclosure is-right">${glyph('chev', 12)}</span>`;
      item.querySelector('.row-label').textContent = key === 'mode' ? `Selection Mode: ${word}` : current ? current.label : tool.label;
      return waitingRow(item, waitingReason(item.dataset.moreTool));
    });
    // The right group's rows, in the row's order: a menu opens under More, Undo and Redo run (dead while their button is).
    const rightRows = RIGHT_ORDER.filter(key => hiddenTools.has(key)).map(key => {
      const spec = RIGHT_ITEMS[key];
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'row';
      item.setAttribute('role', 'menuitem');
      if (spec.menu) { item.setAttribute('aria-haspopup', 'true'); item.dataset.moreTool = key; }
      else {
        item.dataset.moreAction = key;
        if (rightItems.get(key)?.disabled) item.setAttribute('aria-disabled', 'true');
      }
      item.innerHTML = `<span class="row-glyph">${glyph(spec.glyph)}</span><span class="row-label"></span>${spec.menu ? `<span class="disclosure is-right">${glyph('chev', 12)}</span>` : ''}`;
      item.querySelector('.row-label').textContent = spec.label;
      return spec.menu ? waitingRow(item, waitingReason(key)) : item;
    });
    moreMenu.replaceChildren(...leftRows, ...rightRows);
    moreReasons = JSON.stringify(facts.reasons || {});
  }
  // attach-cad-index-after-view: More's row for a tool that waits for the index is dead with the reason (it says it on
  // hover, focus and a press; the click above opens nothing).
  function waitingRow(item, reason) {
    if (!reason) return item;
    item.setAttribute('aria-disabled', 'true');
    item.dataset.reason = reason;
    item.setAttribute('aria-description', reason);
    attachReason(item, {mark: false});
    return item;
  }

  function fit() {
    const width = row.clientWidth;
    // Wave 2 visual 6: the phone start is the pill's test (PHONE_QUERY), so labels never come back at exactly the phone
    // width (PL1: 760). NARROW_ROW is the row's own width, not the phone breakpoint: it stays 600 (PL1 kept).
    const narrow = isPhone() || width < NARROW_ROW;
    // The Selection Mode word and "Cuts on" change the left group's width (card U1 correction F2).
    // GT1a: the GD&T split's label changes width with the type ("GD&T", "Surface finish"): the row refits.
    const key = [width, narrow, facts.hasCuts, modeSelect.value, gdtType().label].join('|');
    if (key === fitKey || !width) return;
    fitKey = key;
    const hiddenBefore = [...hiddenTools].join();
    row.classList.toggle('is-narrow', narrow);
    for (const step of overflowSteps({order: ROW_ORDER, narrow, right: RIGHT_ORDER})) {
      applyStep(step);
      if (row.scrollWidth <= row.clientWidth + 0.5) break;
    }
    renderMoreMenu();
    // Fix-round review, Minor 6: items that moved into or out of More (the window narrowed) end a hover tooltip.
    if ([...hiddenTools].join() !== hiddenBefore) onOverflowChange();
    if (open === 'more' && more.hidden) open = null;
    if (isPhone() && PHONE_HIDDEN.includes(open)) open = null;
  }

  function renderModeButton() {
    const value = modeSelect.value;
    const word = MODE_WORDS[value] || 'Auto';
    const wordElement = $('#selection-mode-word');
    if (wordElement.textContent !== word) {
      wordElement.textContent = word;
      const icon = $('#selection-mode-glyph');
      icon.dataset.glyph = `${value in MODE_WORDS ? value : 'auto'}20`;
      fillGlyph(icon);
      if (hiddenTools.has('mode')) renderMoreMenu();
    }
    const reason = modeSelect.disabled ? modeSelect.title : '';
    if (reason) { modeButton.setAttribute('aria-disabled', 'true'); modeButton.dataset.reason = reason; }
    else { modeButton.removeAttribute('aria-disabled'); delete modeButton.dataset.reason; }
    modeButton.setAttribute('aria-label', `Selection Mode: ${word}`);
    const shown = panelPlace('selection', state()) === 'dropdown';
    modeButton.classList.toggle('s-open', shown);
    modeButton.setAttribute('aria-expanded', String(shown));
    for (const button of doc.querySelectorAll('[data-mode-choice]')) {
      const option = modeSelect.querySelector(`option[value="${button.dataset.modeChoice}"]`);
      const chosen = value === button.dataset.modeChoice;
      const why = modeSelect.disabled ? modeSelect.title : option?.disabled ? option.title : '';
      button.setAttribute('aria-checked', String(chosen));
      button.classList.toggle('s-selected', chosen);
      if (why) button.setAttribute('aria-disabled', 'true'); else button.removeAttribute('aria-disabled');
      const sub = button.querySelector('.dd-reason');
      if (sub && sub.textContent !== why) sub.textContent = why;
    }
  }

  // The Snap switch, the "Snap to" link and the kinds: dimmed while Snap is off, keeping their ticks.
  function renderSnapMenu() {
    const snap = snapNow();
    const view = snapMenuState({snapOn: snap.on, chosen: snap.kinds});
    snapSwitch?.setAttribute('aria-checked', String(view.snapOn));
    snapSwitch?.classList.toggle('s-on', view.snapOn);
    if (snapAll) {
      if (snapAll.textContent !== view.link) snapAll.textContent = view.link;
      snapAll.disabled = view.dim;
      snapAll.closest('.row')?.classList.toggle('x-dim', view.dim);
    }
    for (const {kind, checked} of view.rows) {
      const item = snapKinds?.querySelector(`[data-snap-kind="${kind}"]`);
      if (!item) continue;
      item.setAttribute('aria-checked', String(checked));
      item.classList.toggle('is-checked', checked);
      item.classList.toggle('x-dim', view.dim);
      if (view.dim) item.setAttribute('aria-disabled', 'true'); else item.removeAttribute('aria-disabled');
    }
  }

  function renderDisplay() {
    for (const button of doc.querySelectorAll('[data-display-choice]')) {
      const chosen = displayMode.value === button.dataset.displayChoice;
      button.classList.toggle('s-active', chosen);
      button.setAttribute('aria-pressed', String(chosen));
    }
    // Model colour (card UX4): the tab, the Custom panel and the picker follow the lab's state (Undo included).
    const chosen = swatchFor({uniform: uniform.checked});
    const value = clampHex(uniformValue.value);
    if (chosen === 'custom') {
      customUsed = true;
      if (value && value !== customColour) { customColour = value; hsv = hsvForHex(value, hsv); }
    } else if (!customUsed && value && value !== customColour) {
      // Until Custom is chosen, the custom colour follows the lab's --canvas-part (main.js writes it on every model).
      customColour = value;
      hsv = hsvForHex(value, hsv);
    }
    for (const button of doc.querySelectorAll('[data-swatch]')) {
      const on = button.dataset.swatch === chosen;
      button.classList.toggle('s-active', on);
      button.setAttribute('aria-pressed', String(on));
    }
    if (chosen !== 'custom') pickOpen = false;
    customPanel.hidden = chosen !== 'custom';
    picker.hidden = !pickOpen;
    pickButton.classList.toggle('s-selected', pickOpen);
    pickButton.setAttribute('aria-pressed', String(pickOpen));
    pickButton.setAttribute('aria-expanded', String(pickOpen));
    paintColour();
  }

  const renderFill = renderRangeFill;
  const ranges = () => [...panels.values()].flatMap(panel => [...panel.querySelectorAll('input[type=range]')]);
  doc.addEventListener('input', event => { if (event.target?.matches?.('.tool-settings input[type=range]')) renderFill(event.target); }, true);

  // Disabled rows keep their reason at full ink under the label (x-row-reason).
  function renderReasons() {
    for (const wrapper of doc.querySelectorAll('.dd-cmd')) {
      const button = wrapper.querySelector('button');
      const reason = wrapper.querySelector('.dd-reason');
      const text = button.disabled ? (button.title || '') : '';
      if (reason.textContent !== text) reason.textContent = text;
      wrapper.classList.toggle('is-disabled', button.disabled);
    }
    const range = $('#explode-range');
    const explodeReason = $('#explode-reason');
    const text = range.disabled ? range.title : '';
    if (explodeReason.textContent !== text) explodeReason.textContent = text;
  }

  // Panels: each goes to the dock, under its button, or hides. The dock is emptied first, so a card replaced by
  // another goes back to the dropdown slot before the new one moves in.
  function placePanels() {
    const now = state();
    for (const [key, panel] of panels) if (panel.parentElement === dock && docked !== key) slot.append(panel);
    if (docked && panels.get(docked).parentElement !== dock) dock.replaceChildren(panels.get(docked));
    if (!docked && dock.childNodes.length) dock.replaceChildren();
    for (const [key, panel] of panels) {
      const place = panelPlace(key, now);
      if (panel.hidden !== !place) panel.hidden = !place;
      panel.classList.toggle('is-docked', place === 'dock');
      const pinButton = panel.querySelector('[data-dd-pin]');
      if (pinButton) {
        const pinned = place === 'dock';
        if (pinButton.getAttribute('aria-pressed') !== String(pinned)) {
          pinButton.setAttribute('aria-pressed', String(pinned));
          pinButton.dataset.tip = pinned ? 'Unpin' : 'Pin to the side';
          pinButton.setAttribute('aria-label', `${pinned ? 'Unpin' : 'Pin'} ${panel.getAttribute('aria-label') || 'settings'}`);
          const icon = pinButton.firstElementChild;
          icon.dataset.glyph = pinned ? 'pushFill' : 'pushOpen';
          fillGlyph(icon);
        }
      }
    }
    more.classList.toggle('s-open', open === 'more');
    more.setAttribute('aria-expanded', String(open === 'more'));
  }

  // The open dropdown drops under its opener (under More when its item is in More), kept inside the slot: Section,
  // Explode, Snap and Selection Mode under their left edge; Display and Properties right-aligned under their icon. The
  // Measure menu opens upward from the pill instead, bottom-aligned (card MX3a item 9), centred over the whole Measure
  // button, 8 px above the Measure card when it shows, never over it; past 8 px under the tool row it scrolls inside itself.
  function positionOpen() {
    const shown = openDropdown(state());
    for (const [key, panel] of panels) if (key !== shown && panel.classList.contains('is-up')) {
      panel.classList.remove('is-up');
      for (const name of ['bottom', 'max-height']) panel.style.removeProperty(name);
    }
    // Card TX1 item 12: the phone Measure sheet, full width at the stage's foot; the pill and the Measure card ride above
    // it (--x-msheet-h, as above the view sheet).
    const measurePanel = panels.get('measure');
    // Review m8 and review 2 m4: the tested rule, fed by the same media query the CSS uses (innerWidth is rounded and can
    // disagree with the query at a fractional zoom width).
    const sheet = shown === 'measure' && measureMenuLayout(isPhone() ? PHONE_MAX : Infinity) === 'sheet';
    if (measurePanel && measurePanel.classList.contains('is-sheet') !== sheet) {
      measurePanel.classList.toggle('is-sheet', sheet);
      if (sheet) for (const name of ['left', 'bottom', 'max-height']) measurePanel.style.removeProperty(name);
    }
    const stageHost = slot.parentElement;
    const sheetHeight = sheet ? `${Math.round(measurePanel.offsetHeight)}px` : '0px';
    if (stageHost?.style && stageHost.style.getPropertyValue('--x-msheet-h') !== sheetHeight) stageHost.style.setProperty('--x-msheet-h', sheetHeight);
    if (!shown || sheet) return;
    const panel = panels.get(shown);
    const slotRect = slot.getBoundingClientRect();
    if (shown === 'measure' && !hiddenTools.has('measure')) {
      const split = doc.querySelector('#pill-measure-split') || measureChevron;
      const pill = doc.querySelector('#pill');
      const card = doc.querySelector('#measurement-strip');
      if (split && pill) {
        const anchor = split.getBoundingClientRect();
        const cardShown = card && !card.hidden && card.getClientRects().length > 0;
        const floor = Math.min(pill.getBoundingClientRect().top, cardShown ? card.getBoundingClientRect().top : Infinity, barsTop()) - slotRect.top;
        const place = upwardPlace({anchor: {left: anchor.left - slotRect.left, right: anchor.right - slotRect.left}, floor,
          // W7FIX2 review round (final check finding 1): with no room for the notice beside the menu, its top clears the
          // notice (`measureTop()`, the slot's frame; 0 when the notice sits beside the menu or shows nothing).
          width: panel.offsetWidth, slotWidth: slotRect.width, slotHeight: slotRect.height, top: Math.max(MEASURE_UP_TOP, Math.ceil(Number(measureTop()) || 0))});
        panel.classList.add('is-up');
        panel.style.left = `${place.left}px`;
        panel.style.bottom = `${place.bottom}px`;
        panel.style.maxHeight = `${place.maxHeight}px`;
        return;
      }
    }
    const inMore = shown === 'more' || hiddenTools.has(itemOf(shown));
    const anchor = inMore ? more : shown === 'selection' ? modeButton : icons.get(shown) || splits.get(shown) || anchorOf(shown);
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    // Wave 3 visual call 4: while the view pill is open, a dropdown that reaches down beside it ends 8 px left of it.
    const pill = viewPillRect();
    const panelTop = panel.getBoundingClientRect().top;
    const maxRight = pill && panelTop + panel.offsetHeight > pill.top ? pill.left - slotRect.left - VIEW_PILL_GAP : Infinity;
    const left = dropdownLeft({anchorLeft: rect.left - slotRect.left, anchorRight: rect.right - slotRect.left, width: panel.offsetWidth,
      slotWidth: slotRect.width, alignRight: !inMore && RIGHT_DROPDOWNS.includes(shown), maxRight});
    const value = `${left}px`;
    if (panel.style.left !== value) panel.style.left = value;
  }

  function render() {
    drawKeycaps();
    const lit = litTools({...facts, snapping: snapNow().on, annots: Boolean(panelPlace('annots', state()))});
    renderSplits(lit);
    renderModeButton();
    fit();
    // More's rows are drawn when the row refits or More opens: they are drawn again when the waiting tools changed.
    if (JSON.stringify(facts.reasons || {}) !== moreReasons) renderMoreMenu();
    placePanels();
    renderSnapMenu();
    renderDisplay();
    renderReasons();
    ranges().forEach(renderFill);
    positionOpen();
    if (pillOpen) placePillMenu();
    syncLayer();
  }

  // main.js calls this at the end of every inspection sync. The armed tool never opens or closes a dropdown (card K1).
  function sync(next = {}) {
    facts = {...facts, ...next};
    render();
  }

  if (typeof Observer === 'function') {
    // W7FIX3 review m2: the row folds and relabels on the next frame, never inside the observer (a relabel resizes the
    // observed Selection Mode button; a fold, the row's own content).
    let queued = 0;
    const frame = doc.defaultView?.requestAnimationFrame?.bind(doc.defaultView);
    const observer = new Observer(() => {
      if (!frame) { fitKey = ''; render(); return; }
      if (!queued) queued = frame(() => { queued = 0; fitKey = ''; render(); });
    });
    observer.observe(row);
    observer.observe(slot);
    // Card TX1 item 12: the Measure sheet's height follows its folded rows (Details, History), so the pill rides with it.
    if (panels.get('measure')) new Observer(() => { if (panels.get('measure').classList.contains('is-sheet')) positionOpen(); }).observe(panels.get('measure'));
    observer.observe(modeButton);
  }
  render();
  // Labels change width once the web fonts arrive: fit again then.
  doc.fonts?.ready?.then(() => { fitKey = ''; render(); });

  return {
    sync,
    render,
    escape,
    toggle,
    close,
    pin,
    unpin,
    attachReason,
    showReason,
    // attach-cad-index-after-view: a control outside the row that waits for the index (the pill's Measure and Place Pin).
    setWaiting,
    // The pill's Select: right-click, Ctrl+click on a Mac or a long press opens the modes above the pill (S3).
    openPillModes,
    closePillModes,
    get pillModesOpen() { return pillOpen; },
    // W7FIX2 review round: place the open dropdown again (the notice's height changed under the Measure menu).
    placeOpen: () => positionOpen(),
    // Open a dropdown (the tree row's Properties opens Properties; harnesses open Measure's menu).
    open(key) { if (openDropdown(state()) !== key && docked !== key) toggle(key); },
    get menuOpen() { return openDropdown(state()) !== null; },
    get docked() { return docked; },
    // The open dropdown's key (never a pinned card).
    get openKey() { return openDropdown(state()); },
    // Is this tool's settings card showing, as the open dropdown or as the pinned card?
    shows(key) { return docked === key || openDropdown(state()) === key; },
    get state() {
      return {open: openDropdown(state()), docked, hidden: [...hiddenTools], lit: litTools({...facts, snapping: snapNow().on}),
        narrow: row.classList.contains('is-narrow'), pillModes: pillOpen,
        labelled: ROW_ORDER.filter(key => !items.get(key).classList.contains('is-icon') && !items.get(key).hidden)};
    },
  };
}
