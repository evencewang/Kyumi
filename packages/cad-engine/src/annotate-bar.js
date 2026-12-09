// The drawing bar and the Annotate dropdown's body (card AN1, build items 2 and 4; DECISIONS "AN1 annotations on pins"
// B1 D1 with W1 and C1, B2 accepted, B3 H2, B5 N1, GT1 3A "Done then Cancel", "Tooltips approved (A)"). The markup and
// its events; what the controls mean is annotate-menu.js's, and the controller (annotate-controller.js) owns the state.
//
// The bar (#annotate-bar, role toolbar, "Drawing") sits in #bars-slot above the Measure card and the pill: the tool
// button and its chevron (a split since card AE1: the glyph returns to the last tool), the Eraser button (a toggle since
// AE1) and its chevron, four ink discs and the Custom disc, the width button
// ("3 px"), the Arrow style button while Arrow is the tool, Undo, Redo, More, then Done and Cancel. Its menus open upward
// centred on their button, shifted inward at the stage's edges; an open menu keeps its button pressed and turns its
// chevron up. The slot's notice row above the bar carries "Turn to pin to draw" (B5 N1).
//
// `render(view)` draws what `view` says ({settings, session, menu, turnNeeded, ddCustomOpen, widthField, shown}); every
// control reports through `on`: change(change), menu(key), undo(), redo(), discard(), clear(), done(), cancel(), turn(),
// closeMenu(), ddCustom(), commit() (a preview left without its commit event: the stroke takes it now), syncSlot() (the
// shared #bars-slot's one owner shows or hides it once the bar and its notice row are drawn).
import {viewerTimers} from './lifecycle.js';
import {glyph} from './row-glyphs.js';
import {bindPopKeys} from './menu-keys.js';
import {clampHex, hsvForHex, hsvToHex, hueFromPoint, liveHex, pickerPlaces, stepHsv, svFromPoint} from './colour-picker.js';
import {ARROW_STYLE_LABEL, barCompact, barState, barTip, BAR_TOOLS, BOTH_ENDS_LABEL, COPY, currentColour, DROPDOWN_TOOLS, ERASER_KINDS, gridSelection, HEAD_ROWS,
  MENU_WIDTHS, NO_EDIT_RIGHTS, parseCustomWidth, showsArrowStyle, swatches, TOOL_GLYPHS, WIDTH_CHOICES, WIDTH_DESCRIPTION, WIDTH_ERROR, WIDTH_PLACEHOLDER, widthSample, widthSegment} from './annotate-menu.js';
import {INKS, WIDTH_PRESETS} from './drawing-look.js';

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const g = (name, size = 18) => glyph(name, size);
const chevron = up => `<span class="disclosure ${up ? 'is-up' : 'is-down'}" aria-hidden="true">${glyph('chev', 12)}</span>`;
const SEP = '<span class="xa-tsep" aria-hidden="true"></span>';
const tip = text => `data-tip="${esc(text)}" data-tip-pos="above"`;
// The menu's gap above the bar and its inset from the stage's edges.
export const BAR_MENU_EDGE = 8;
// A typed "1" waits this long for a second digit before it applies.
export const WIDTH_PAUSE_MS = 600;
// Card 2.50 (batch-1 F6, G5 C2): Done on this bar and on every GD&T bar (gdt-bars.js ends()): an outlined button, the word,
// then the Enter keycap (Enter is Done, 2.48), a rounded key on a --state-selected fill with no border (call 2), hidden
// from assistive tech; Done carries aria-keyshortcuts instead. No check glyph. Off is the bars' own disabled look on the
// whole button, keycap included (bottom.css .xa-xbtn:disabled). `data` is the button's data attribute.
export const DONE_KEYCAP = '↵';
export const doneButtonHTML = (data, label, {disabled = false} = {}) => `<button class="xa-xbtn xa-done" type="button" ${data}${disabled ? ' disabled' : ''} aria-keyshortcuts="Enter">`
  + `<span>${esc(label)}</span><span class="xa-key" aria-hidden="true">${DONE_KEYCAP}</span></button>`;
// Card 01a (KYU-275, 2C): the red bin after Cancel, behind a separator: a saved callout's bar (gdt-bars.js ends) and this
// bar on a pin that had drawings when the session began. Without the right to edit the file it is greyed with the reason
// (aria-disabled and the lab tooltip, tooltip.js shows it since it carries no data-reason) and does nothing.
// Card 01b (KYU-275): the reason is annotate-menu.js's one copy, passed on for the bars' importers.
export {NO_EDIT_RIGHTS};
export const CLEAR_PIN_LABEL = 'Delete all drawings on this pin';
export const binButtonHTML = (data, label, {canEdit = true} = {}) => `<button class="xa-tbb gt-bin" type="button" ${data} aria-label="${esc(label)}"`
  + `${canEdit ? '' : ' aria-disabled="true"'} data-tip="${esc(canEdit ? label : NO_EDIT_RIGHTS)}" data-tip-pos="above">${glyph('bin', 16)}</button>`;

// The stage's span the side card leaves (wave 6 visual check, Major 1): the overlay or the rail takes --x-side-inset
// from its right edge (frame.css). `element` is the stage; without one, the page.
export function sideInset(element) {
  const view = element?.ownerDocument?.defaultView;
  const style = view?.getComputedStyle ? view.getComputedStyle(element) : element?.style;
  return Math.max(0, parseFloat(style?.getPropertyValue?.('--x-side-inset')) || 0);
}
export function uncoveredBox(element, doc = globalThis.document) {
  const box = (element || doc.documentElement).getBoundingClientRect();
  return {left: box.left, right: box.right - (element ? sideInset(element) : 0), top: box.top, bottom: box.bottom};
}

// The inward shift that keeps a menu centred on its button inside [left + edge, right - edge] (the mockup's --xa-shift).
export function menuShift({centre, width, left, right, edge = BAR_MENU_EDGE}) {
  const start = centre - width / 2, end = centre + width / 2;
  if (start < left + edge) return Math.round(left + edge - start);
  if (end > right - edge) return Math.round(right - edge - end);
  return 0;
}

// The colour picker (C1 in the dropdown, CA above the Custom disc): UX4's shade square over a hue bar, a chip, the hex
// field and the word "Custom".
function pickerHTML(colour, hsv, scope) {
  const places = pickerPlaces(hsv);
  return `<div class="xa-cp" data-picker="${scope}" style="--x-picker-hue:hsl(${Math.round(hsv[0] * 10) / 10}, 100%, 50%)">`
    + `<div class="sv" data-an-drag="sv" data-focus="${scope}-sv" role="slider" tabindex="0" aria-label="Shade: saturation and brightness" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(hsv[1] * 100)}"><i style="left:${places.dotLeft}%;top:${places.dotTop}%"></i></div>`
    + `<div class="hue" data-an-drag="hue" data-focus="${scope}-hue" role="slider" tabindex="0" aria-label="Hue" aria-valuemin="0" aria-valuemax="360" aria-valuenow="${Math.round(hsv[0])}"><i style="left:${places.knobLeft}%"></i></div>`
    + `<div class="hexrow"><span class="chip" style="background:${colour}"></span><input class="xa-inbox" data-an-in="hex" data-focus="${scope}-hex" value="${esc(colour.toUpperCase())}" maxlength="7" spellcheck="false" autocomplete="off" aria-label="${COPY.hexField}"><span class="xa-unit">${COPY.custom}</span></div></div>`;
}

function barHTML(view) {
  const {settings, session = {}, menu = null, widthField = ''} = view;
  const state = barState(settings, session, menu);
  const open = key => menu === key;
  const pop = (key, body) => open(key) ? `<div class="xa-pop" data-menu="${key}" role="menu" style="width:${MENU_WIDTHS[key]}px">${body}</div>` : '';
  const toolMenu = BAR_TOOLS.map(tool => `<button class="xa-rw${!settings.erasing && tool.key === settings.tool ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${!settings.erasing && tool.key === settings.tool}" data-an="tool" data-v="${tool.key}">${g(TOOL_GLYPHS[tool.key], 16)}${tool.name}</button>`).join('');
  const eraserMenu = ERASER_KINDS.map(kind => `<button class="xa-rw${settings.eraser === kind.key ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${settings.eraser === kind.key}" data-an="eraser" data-v="${kind.key}">${g(kind.key === 'partial' ? 'eraserPart' : 'eraser', 16)}${kind.label}<span class="k">${kind.sub}</span></button>`).join('');
  const parsed = parseCustomWidth(widthField);
  const widthRows = WIDTH_PRESETS.map(preset => `<button class="xa-rw${!settings.customWidth && settings.width === preset.width ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${!settings.customWidth && settings.width === preset.width}" data-an="width" data-v="${preset.width}"><i class="xa-wline" style="height:${preset.width}px"></i>${preset.name}<span class="k">${preset.width} px</span></button>`).join('')
    + `<div class="xa-rw xa-custom${settings.customWidth && parsed.state !== 'bad' ? ' on' : ''}"><span>${COPY.custom}</span><span class="xa-custom-field"><input class="xa-inbox${parsed.state === 'bad' ? ' is-bad' : ''}" data-an-in="width" data-focus="bar-width" value="${esc(widthField)}" placeholder="${WIDTH_PLACEHOLDER}" inputmode="numeric" aria-label="${COPY.customWidthField}" aria-description="${WIDTH_DESCRIPTION}" aria-invalid="${parsed.state === 'bad'}"><span class="xa-unit">px</span></span></div>`
    + (parsed.state === 'bad' ? `<div class="xa-werr" role="alert">${WIDTH_ERROR}</div>` : settings.customWidth ? `<div class="xa-wbar" style="height:${settings.width}px;background:${currentColour(settings)}"></div>` : '');
  const headRow = (scope, extra = '') => `${extra}<div class="xa-lb">${ARROW_STYLE_LABEL}</div><div class="xa-heads" role="group" aria-label="${ARROW_STYLE_LABEL}">${HEAD_ROWS.map(head => `<button class="${head.key === settings.head ? 'on' : ''}" type="button" data-an="head" data-v="${head.key}" aria-label="${head.name}" aria-pressed="${head.key === settings.head}" ${tip(head.name)}>${g(`head${head.key[0].toUpperCase()}${head.key.slice(1)}`, 18)}</button>`).join('')}</div>`
    + `<button class="xa-rw" type="button" role="menuitemcheckbox" aria-checked="${settings.both}" data-an="both"><span>${BOTH_ENDS_LABEL}</span><span class="xa-swt${settings.both ? ' on' : ''}" aria-hidden="true"><i></i></span></button>`;
  const rowGlyph = {discard: 'bin', clear: 'close', undo: 'undo', redo: 'redo'};
  const moreMenu = state.more.map((row, index) => `${index && state.compact && row.key === 'discard' ? '<span class="xa-msep" aria-hidden="true"></span>' : ''}<button class="xa-rw" type="button" role="menuitem" data-an="${row.key}" ${row.disabled ? 'disabled' : ''}${row.locked ? ` aria-disabled="true" ${tip(row.tip)}` : ''}>${g(rowGlyph[row.key], 16)}${esc(row.label)}${row.keys ? `<span class="k">${esc(row.keys)}</span>` : ''}</button>`).join('');
  const custom = state.customOn ? settings.custom : null;
  const headGlyph = `head${settings.head[0].toUpperCase()}${settings.head.slice(1)}`;
  // Card AE1 (ruling 1): the tool is a split like the Eraser's: the glyph returns to the last tool, the chevron opens the menu.
  return `<span class="xa-anc xa-split2"><button class="xa-tbb${state.toolPressed ? ' on' : ''}" type="button" data-an="tool" data-v="${settings.tool}" aria-pressed="${state.drawing}" aria-label="${esc(state.toolLabel)}" ${tip(barTip('tool'))}>${g(TOOL_GLYPHS[settings.tool])}</button><button class="xa-tbb xa-chev${state.toolPressed ? ' on' : ''}" type="button" data-an="menu" data-m="tool" aria-haspopup="menu" aria-expanded="${open('tool')}" aria-label="${COPY.toolKind}">${chevron(open('tool'))}</button>${pop('tool', toolMenu)}</span>`
    + `<span class="xa-anc xa-split2"><button class="xa-tbb${state.eraserPressed ? ' on' : ''}" type="button" data-an="erase" aria-pressed="${settings.erasing}" aria-label="${barTip('eraser')}" ${tip(barTip('eraser'))}>${g(state.eraserGlyph)}</button><button class="xa-tbb xa-chev${state.eraserPressed ? ' on' : ''}" type="button" data-an="menu" data-m="eraser" aria-haspopup="menu" aria-expanded="${open('eraser')}" aria-label="${COPY.eraserKind}">${chevron(open('eraser'))}</button>${pop('eraser', eraserMenu)}</span>${SEP}`
    + INKS.map(ink => `<button class="xa-cd${state.inkOn === ink.colour ? ' on' : ''}" type="button" data-an="colour" data-v="${ink.colour}" style="background:${ink.colour}" aria-label="${ink.name}" aria-pressed="${state.inkOn === ink.colour}" ${tip(ink.name)}></button>`).join('')
    + `<span class="xa-anc"><button class="xa-cd xa-cd-custom${state.customOn ? ' on' : ''}${custom ? '' : ' is-rainbow'}" type="button" data-an="custom" style="${custom ? `background:${custom}` : ''}" aria-label="${barTip('custom')}" aria-pressed="${state.customOn}" aria-expanded="${open('colour')}" ${tip(barTip('custom'))}></button>${pop('colour', pickerHTML(settings.custom || currentColour(settings), view.hsv, 'bar'))}</span>${SEP}`
    + `<span class="xa-anc"><button class="xa-tbb xa-wide xa-wtight${open('width') ? ' on' : ''}" type="button" data-an="menu" data-m="width" aria-haspopup="menu" aria-expanded="${open('width')}" aria-label="${barTip('width')}, ${state.width}" ${tip(barTip('width'))}>${state.width}${chevron(open('width'))}</button>${pop('width', widthRows)}</span>`
    + (state.arrowStyle ? `<span class="xa-anc"><button class="xa-tbb xa-wide${open('head') ? ' on' : ''}" type="button" data-an="menu" data-m="head" aria-haspopup="menu" aria-expanded="${open('head')}" aria-label="${barTip('head')}" ${tip(barTip('head'))}>${g(headGlyph)}${chevron(open('head'))}</button>${pop('head', headRow('bar'))}</span>` : '')
    + SEP
    + (state.compact ? '' : `<button class="xa-tbb" type="button" data-an="undo" ${state.undoDisabled ? 'disabled' : ''} aria-label="Undo" ${tip(barTip('undo', view.isMac))}>${g('undo')}</button>`
    + `<button class="xa-tbb" type="button" data-an="redo" ${state.redoDisabled ? 'disabled' : ''} aria-label="Redo" ${tip(barTip('redo', view.isMac))}>${g('redo')}</button>`)
    + `<span class="xa-anc"><button class="xa-tbb${open('more') ? ' on' : ''}" type="button" data-an="menu" data-m="more" aria-haspopup="menu" aria-expanded="${open('more')}" aria-label="${barTip('more')}" ${tip(barTip('more'))}>${g('more')}</button>${pop('more', moreMenu)}</span>${SEP}`
    + `${doneButtonHTML('data-an="done"', COPY.done)}<button class="xa-xbtn xa-cancel" type="button" data-an="cancel">${COPY.cancel}</button>`
    // Card 01a (KYU-275, round 5 3A): reopened drawings get the bin, which clears this pin (the More menu's Clear).
    + (session.hadDrawings ? `${SEP}${binButtonHTML('data-an="clear"', CLEAR_PIN_LABEL, {canEdit: session.canEdit !== false})}` : '');
}

function dropdownHTML(view) {
  const {settings} = view;
  const selected = gridSelection(settings);
  const custom = settings.customOn && settings.custom ? settings.custom : null;
  const seg = (name, labels, active, label) => `<div class="segmented dd-seg xa-dd-seg" role="group" aria-label="${label}" data-seg="${name}">${labels.map((text, index) => `<button class="tab is-sm${index === active ? ' s-active' : ''}" type="button" data-i="${index}" aria-pressed="${index === active}">${text}</button>`).join('')}</div>`;
  const sample = widthSample(settings);
  const heads = `<div class="segmented dd-seg xa-dd-seg" role="group" aria-label="${ARROW_STYLE_LABEL}" data-seg="head">${HEAD_ROWS.map((head, index) => `<button class="tab is-sm${head.key === settings.head ? ' s-active' : ''}" type="button" data-i="${index}" aria-pressed="${head.key === settings.head}" aria-label="${head.name}" data-tip="${head.name}" data-tip-pos="below">${g(`head${head.key[0].toUpperCase()}${head.key.slice(1)}`, 14)}</button>`).join('')}</div>`;
  return `<span class="dd-label">Tool</span><div class="xa-tg" role="group" aria-label="Tool">${DROPDOWN_TOOLS.map(tool => `<button class="${tool.key === selected ? 'on' : ''}" type="button" data-an="tool" data-v="${tool.key}" aria-label="${tool.name}" aria-pressed="${tool.key === selected}" data-tip="${tool.name}" data-tip-pos="below">${g(TOOL_GLYPHS[tool.key])}</button>`).join('')}</div>`
    + `<span class="dd-label">Colour</span><div class="xa-sws" role="group" aria-label="Colour">${swatches(settings).map(swatch => swatch.key === 'custom'
      ? `<button class="${swatch.on ? 'on ' : ''}${custom ? '' : 'is-rainbow'}" type="button" data-an="ddcustom" style="${custom ? `background:${custom}` : ''}" aria-label="${swatch.name}" aria-pressed="${swatch.on}" aria-expanded="${Boolean(view.ddCustomOpen)}" data-tip="${swatch.name}" data-tip-pos="below"></button>`
      : `<button class="${swatch.on ? 'on' : ''}" type="button" data-an="colour" data-v="${swatch.colour}" style="background:${swatch.colour}" aria-label="${swatch.name}" aria-pressed="${swatch.on}" data-tip="${swatch.name}" data-tip-pos="below"></button>`).join('')}</div>`
    + (view.ddCustomOpen ? pickerHTML(settings.custom || currentColour(settings), view.hsv, 'dd') : '')
    + `<span class="dd-label">Width</span>${seg('width', WIDTH_CHOICES, widthSegment(settings), 'Width')}`
    + (settings.customWidth ? `<div class="xa-wslide"><input type="range" min="1" max="12" step="1" value="${settings.width}" data-an-in="wslide" data-focus="dd-slide" aria-label="${COPY.customWidth}"><input class="xa-inbox" data-an-in="wbox" data-focus="dd-wbox" value="${settings.width} px" inputmode="numeric" aria-label="${COPY.customWidthField}"></div><div class="xa-sample" style="${sample.dashed ? `height:0;border-top:${sample.width}px dashed ${sample.colour}` : `height:${sample.width}px;background:${sample.colour}`}"></div>` : '')
    + `<span class="dd-label">Eraser</span>${seg('eraser', ERASER_KINDS.map(kind => kind.label), settings.eraser === 'partial' ? 1 : 0, 'Eraser')}`
    + (showsArrowStyle(settings) ? `<span class="dd-label">${ARROW_STYLE_LABEL}</span>${heads}<label class="xa-ddrow"><span>${BOTH_ENDS_LABEL}</span><input class="x-switch" type="checkbox" data-an-in="both" ${settings.both ? 'checked' : ''}></label>` : '');
}

// Card L16 (2.10a): 39 M6A's words for a drawing's save (messages board 1, picked.js SAVE).
export const SAVE_WORDS = Object.freeze({saving: 'Saving…', failed: 'Not saved', retry: 'Retry'});

// Card 2.62 (B9-17): `isMac` is a boolean or a getter (main.js's macKeys(), the Keyboard setting), read at each draw, so the
// Undo and Redo tips and More's keys follow a change (main.js redraws an open bar, annotate.refreshBar()).
const macOf = isMac => Boolean(typeof isMac === 'function' ? isMac() : isMac);

export function createAnnotateBar({doc = document, slot, notice, bar, dropdownBody, stage, isMac = false, on = {}}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(doc);
  let view = null;
  let dragging = false;
  // The Custom width slider held by a pointer: its value previews, and the bars are not redrawn (that would replace the
  // slider under the pointer); the release commits (review2 Major 1).
  let sliding = null;
  let barKey = '';
  let ddKey = '';
  let noticeKey = '';
  let widthTimer = 0;

  // Keep the focused field (by data-focus) and its caret across a redraw.
  // W7FIX2 2 (visual recheck 1, Minor 2): and a focused button, by its data-an key (keyOf), as GT1's morphing bars keep it:
  // a menu opened from its trigger (mouse or keyboard) redrew the bar, focus fell to the page and the arrows turned the
  // model behind the menu. A row gone with its closed menu hands focus to that menu's trigger.
  function redraw(host, html) {
    const active = doc.activeElement;
    const inside = Boolean(active && active !== host && host.contains(active));
    const key = inside ? active.dataset?.focus : null;
    const control = inside && !key && active.dataset?.an !== undefined ? keyOf(active) : null;
    const anchor = control ? active.closest?.('.xa-anc') : null;
    const trigger = anchor ? anchor.querySelector('[data-an="menu"]') || anchor.querySelector('[data-an]') : null;
    const opener = trigger ? keyOf(trigger) : null;
    const caret = key && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    host.innerHTML = html;
    if (control) {
      const controls = [...host.querySelectorAll('[data-an]')];
      const again = controls.find(element => keyOf(element) === control) || (opener && controls.find(element => keyOf(element) === opener));
      if (again && doc.activeElement !== again) again.focus({preventScroll: true});
      return;
    }
    if (!key) return;
    const again = host.querySelector(`[data-focus="${key}"]`);
    if (!again) return;
    again.focus({preventScroll: true});
    if (caret && typeof again.setSelectionRange === 'function') { try { again.setSelectionRange(...caret); } catch { /* a range input */ } }
  }

  // The open menu, centred on its button, kept BAR_MENU_EDGE inside the stage the side card leaves.
  function placeMenus() {
    const menu = bar.querySelector('.xa-pop');
    if (!menu) return;
    const anchor = menu.parentElement.querySelector('button');
    const box = uncoveredBox(stage, doc);
    const rect = anchor.getBoundingClientRect();
    const centre = menu.parentElement.classList.contains('xa-split2') ? menu.parentElement.getBoundingClientRect() : rect;
    menu.style.setProperty('--xa-shift', `${menuShift({centre: (centre.left + centre.right) / 2, width: menu.offsetWidth, left: box.left, right: box.right})}px`);
  }

  // Compact (coordinator ruling): the full bar's width is measured while it is full; narrower than the slot, Undo, Redo and
  // More fold into one overflow menu; wide enough again, they come back.
  let compact = false;
  let fullWidth = 0;
  function fitCompact() {
    if (bar.hidden) return false;
    const room = slot.clientWidth;
    if (!compact) fullWidth = bar.scrollWidth;
    const next = barCompact({fullWidth, slotWidth: room});
    if (next === compact) return false;
    compact = next;
    return true;
  }

  // A redraw can blur a focused field, and its change event renders again from inside this render: that render waits and
  // runs once this one is done, with the latest view.
  let rendering = false;
  let again = null;
  function render(next) {
    if (rendering) { again = next; return; }
    rendering = true;
    try { draw(next); } finally { rendering = false; }
    if (again) { const latest = again; again = null; render(latest); }
  }
  function draw(next) {
    const mac = macOf(isMac);
    view = {...next, isMac: mac, session: {...next.session, compact, isMac: mac}};
    const shown = Boolean(view.shown);
    const turn = shown && view.turnNeeded;
    // Card L16 (2.10a, 39 M6A; messages board 1): a host drawing's save in the same row, "Saving…" (a white line) or
    // "Not saved" with Retry (the MX3b red with its mark), the markup of capture/lab-stage4.mjs. The turn toast wins.
    const save = shown && !turn ? view.save?.state || null : null;
    const noticeHtml = save === 'saving' ? `<div class="x-notice xa-one-line" data-kind="message" role="status"><span class="x-notice-text xa-notice-text"><span class="x-notice-main">${SAVE_WORDS.saving}</span></span></div>`
      : save === 'failed' ? `<div class="x-notice xa-one-line" data-kind="error" role="status"><span class="x-notice-icon" aria-hidden="true"><span class="x-notice-ring" aria-hidden="true">!</span></span><span class="x-notice-text xa-notice-text"><span class="x-notice-main">${SAVE_WORDS.failed}</span></span><span class="x-notice-actions xa-notice-acts"><button class="btn btn-ghost is-frame x-notice-action" type="button" data-an="retry-save">${SAVE_WORDS.retry}</button></span></div>`
      : turn ? `<div class="x-notice" data-kind="placing" role="status"><span class="x-notice-icon"><span class="x-notice-mark">${glyph('pin', 16)}</span></span><span class="x-notice-text xa-notice-text"><span class="x-notice-main">${COPY.turnToDraw}</span></span><span class="x-notice-actions xa-notice-acts"><button class="btn btn-ghost is-frame x-notice-action" type="button" data-an="turn">${COPY.turnToPin}</button></span></div>` : '';
    if (noticeHtml !== noticeKey) { noticeKey = noticeHtml; notice.innerHTML = noticeHtml; }
    notice.hidden = !turn && !save;
    bar.hidden = !shown;
    if (shown && !dragging && !sliding) {
      const html = barHTML(view);
      if (html !== barKey) { barKey = html; redraw(bar, html); }
      if (fitCompact()) {
        bar.classList.toggle('is-compact', compact);
        view = {...view, session: {...view.session, compact}};
        barKey = barHTML(view);
        redraw(bar, barKey);
      }
      placeMenus();
    } else if (!shown && barKey) { barKey = ''; bar.innerHTML = ''; }
    // The slot is shared with GT1's bars: the lab's one owner decides it (main.js sweep, Minor 18); alone, the bar does.
    if (on.syncSlot) on.syncSlot(); else slot.hidden = !shown;
    if (dropdownBody && !dragging && !sliding) {
      const html = dropdownHTML(view);
      if (html !== ddKey) { ddKey = html; redraw(dropdownBody, html); }
    }
  }

  const change = value => on.change?.(value);
  // The control a press began on. A press outside an open bar menu closes it, and the close redraws the bar, so the
  // control under the press is gone before the release and the browser sends no click for it (wave 6 fix round, live
  // proof: a press on the Custom disc with the width menu open did nothing). The release on the new copy of that control
  // acts for it; a click the browser still sends to the bar itself then is not a second one.
  let pressed = null;
  // The control a release acted for: the click of that same press (if the browser sends one) is not a second action.
  let acted = null;
  // Card AE1: a row in an open menu is not the bar button of the same action (the tool split's glyph and the tool menu's
  // row of that tool are both data-an="tool" data-v="pen"): the redraw keeps focus on the row, and hands it to the
  // menu's trigger once the menu closes.
  const keyOf = element => [...['an', 'v', 'm'].map(name => element?.dataset?.[name] ?? ''), element?.closest?.('.xa-pop') ? 'pop' : ''].join('|');
  function onPress(event) {
    const button = event.target?.closest?.('[data-an]');
    pressed = button ? {host: event.currentTarget, key: keyOf(button), element: button} : null;
    acted = null;
  }
  function pressedCopy(event) {
    if (!pressed || pressed.host !== event.currentTarget || !Number.isFinite(event.clientX)) return null;
    const copy = [...event.currentTarget.querySelectorAll('[data-an]')].find(element => keyOf(element) === pressed.key);
    const r = copy?.getBoundingClientRect();
    return r && event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom ? copy : null;
  }
  function onRelease(event) {
    if (!pressed || pressed.element.isConnected || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const copy = pressedCopy(event);
    pressed = null;
    if (!copy) return;
    acted = keyOf(copy);
    act(copy);
  }
  function onClick(event) {
    const button = event.target.closest?.('[data-an]');
    pressed = null;
    // The click of the press whose release already acted for its replaced control; any new press acts again (a quick
    // second Undo is two Undos; fix-round review, Minor 4).
    const same = button && acted !== null && keyOf(button) === acted;
    acted = null;
    if (!button || same) return;
    act(button);
  }
  function act(button) {
    if (!button || button.disabled) return;
    if (button.getAttribute('aria-disabled') === 'true') return; // Card 01a: the bin without edit rights (01b: More's Discard and Clear)
    const {an, v, m} = button.dataset;
    // Read before a change redraws the bar (the button is replaced).
    const inBar = bar.contains(button);
    switch (an) {
      case 'menu': on.menu?.(m); break;
      // The tool menu's rows, the dropdown's grid and (card AE1) the tool split's glyph: its data-v is the last tool.
      case 'tool': change({type: 'tool', tool: v}); if (inBar) on.closeMenu?.(); break;
      // Card AE1 (ruling 2): the Eraser toggles; like the tool glyph it closes an open bar menu, so an Eraser turned off with
      // its own menu open never keeps the pressed look (AE1 review, Minor 1).
      case 'erase': change({type: 'erase'}); if (inBar) on.closeMenu?.(); break;
      case 'eraser': change({type: 'eraser', kind: v}); on.closeMenu?.(); break;
      case 'colour': change({type: 'colour', colour: v}); break;
      case 'custom': change({type: 'custom'}); on.menu?.('colour'); break;
      case 'ddcustom': change({type: 'custom'}); on.ddCustom?.(); break;
      case 'width': change({type: 'width', width: Number(v)}); on.closeMenu?.(); break;
      case 'head': change({type: 'head', head: v}); break;
      case 'both': change({type: 'both'}); break;
      case 'undo': if (inBar && button.closest('.xa-pop')) on.closeMenu?.(); on.undo?.(); break;
      case 'redo': if (inBar && button.closest('.xa-pop')) on.closeMenu?.(); on.redo?.(); break;
      case 'discard': on.closeMenu?.(); on.discard?.(); break;
      case 'clear': on.closeMenu?.(); on.clear?.(); break;
      case 'done': on.done?.(); break;
      case 'cancel': on.cancel?.(); break;
      case 'turn': on.turn?.(); break;
      case 'retry-save': on.retrySave?.(); break; // Card L16 (M6A)
      default: break;
    }
  }
  function onSegment(event) {
    const button = event.target.closest?.('[data-seg] .tab');
    if (!button) return;
    const index = Number(button.dataset.i);
    const name = button.parentElement.dataset.seg;
    if (name === 'width') change(index < WIDTH_PRESETS.length ? {type: 'width', width: WIDTH_PRESETS[index].width} : {type: 'custom-width'});
    else if (name === 'eraser') change({type: 'eraser', kind: ERASER_KINDS[index].key, enter: false});
    else if (name === 'head') change({type: 'head', head: HEAD_ROWS[index].key});
  }
  function onInput(event) {
    const input = event.target;
    const kind = input.dataset?.anIn;
    if (!kind) return;
    if (kind === 'width') {
      on.widthField?.(input.value);
      clearTimeout(widthTimer);
      const parsed = parseCustomWidth(input.value);
      // "1" may still become 10, 11 or 12: it applies when typing pauses (or on Enter), so "13" never applies 1 on its way.
      // Typing previews; a selected stroke takes the width on Enter or when the field commits (review Minor 6).
      if (parsed.state === 'ok' && parsed.value === 1 && /^\s*1\s*$/.test(input.value)) widthTimer = setTimeout(() => change({type: 'custom-width', width: 1, preview: true}), WIDTH_PAUSE_MS);
      else if (parsed.state === 'ok') change({type: 'custom-width', width: parsed.value, preview: true});
    // The slider previews only while a pointer holds it; a key on it commits each step (the key's change event would go to
    // the slider the redraw replaced).
    } else if (kind === 'wslide') change({type: 'custom-width', width: Number(input.value), preview: Boolean(sliding)});
    else if (kind === 'hex') {
      const {hex, bad} = liveHex(input.value);
      input.classList.toggle('is-bad', bad);
      if (hex) change({type: 'custom', colour: hex, preview: true});
    }
  }
  function onChange(event) {
    const input = event.target;
    const kind = input.dataset?.anIn;
    if (kind === 'both') change({type: 'both', both: input.checked});
    else if (kind === 'wslide') { if (!sliding) change({type: 'custom-width', width: Number(input.value)}); }

    else if (kind === 'wbox') {
      const parsed = parseCustomWidth(input.value);
      if (parsed.state === 'ok') change({type: 'custom-width', width: parsed.value});
      else input.value = `${view?.settings.width ?? ''} px`;
    } else if (kind === 'hex') {
      const hex = clampHex(input.value);
      if (hex) change({type: 'custom', colour: hex});
      input.classList.remove('is-bad');
    }
  }
  function onKey(event) {
    const input = event.target;
    // Enter in the width menu's field closes the menu (B2 WA); in the dropdown's box it commits.
    if (event.key === 'Enter' && input.dataset?.anIn === 'width') {
      event.preventDefault();
      clearTimeout(widthTimer);
      const parsed = parseCustomWidth(input.value);
      if (parsed.state === 'ok') change({type: 'custom-width', width: parsed.value});
      on.closeMenu?.();
      return;
    }
    if (event.key === 'Enter' && (input.dataset?.anIn === 'wbox' || input.dataset?.anIn === 'hex')) { event.preventDefault(); input.blur(); return; }
    const drag = input.dataset?.anDrag;
    if (!drag || !view) return;
    const next = stepHsv(view.hsv, drag === 'hue' ? 'hue' : 'shade', event.key, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    // Held keys preview; the key's release commits once (review Minor 6).
    change({type: 'custom', colour: hsvToHex(next), hsv: next, preview: true});
  }
  function onKeyUp(event) {
    if (!event.target.dataset?.anDrag || !view || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) return;
    change({type: 'custom', colour: hsvToHex(view.hsv), hsv: view.hsv});
  }
  // The slider's release (anywhere: the pointer may leave it) commits its value once and lets the bars redraw.
  function endSlide() {
    const range = sliding;
    if (!range) return;
    sliding = null;
    for (const type of ['pointerup', 'pointercancel']) doc.defaultView?.removeEventListener?.(type, endSlide, true);
    change({type: 'custom-width', width: Number(range.value)});
  }
  // A text field left (Tab, a click elsewhere) commits a previewed value, whether or not its change event arrives. A focus
  // lost to the bar's own redraw is not a leave.
  function onFocusOut(event) {
    if (rendering || !['hex', 'width', 'wbox'].includes(event.target?.dataset?.anIn)) return;
    on.commit?.();
  }
  // A drag on the shade square or the hue bar holds the pointer; the picker updates in place until the release.
  function onPointerDown(event) {
    const range = event.target?.closest?.('[data-an-in="wslide"]');
    if (range && !(event.pointerType === 'mouse' && event.button !== 0)) {
      sliding = range;
      for (const type of ['pointerup', 'pointercancel']) doc.defaultView?.addEventListener?.(type, endSlide, true);
      return;
    }
    const area = event.target.closest?.('[data-an-drag]');
    if (!area || !view || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    try { area.setPointerCapture?.(event.pointerId); } catch { /* a synthetic press */ }
    dragging = true;
    let hsv = view.hsv;
    const picker = area.closest('.xa-cp');
    const move = at => {
      if (at.type === 'pointermove' && at.buttons === 0) { end(); return; }
      const rect = area.getBoundingClientRect();
      const x = (at.clientX - rect.left) / (rect.width || 1), y = (at.clientY - rect.top) / (rect.height || 1);
      hsv = area.dataset.anDrag === 'hue' ? hueFromPoint(hsv, x) : svFromPoint(hsv, x, y);
      const hex = hsvToHex(hsv), places = pickerPlaces(hsv);
      picker.style.setProperty('--x-picker-hue', `hsl(${Math.round(hsv[0] * 10) / 10}, 100%, 50%)`);
      const dot = picker.querySelector('.sv i'), knob = picker.querySelector('.hue i');
      dot.style.left = `${places.dotLeft}%`; dot.style.top = `${places.dotTop}%`; knob.style.left = `${places.knobLeft}%`;
      picker.querySelector('.chip').style.background = hex;
      const field = picker.querySelector('input');
      if (field !== doc.activeElement) field.value = hex;
      for (const disc of doc.querySelectorAll('[data-an="custom"], [data-an="ddcustom"]')) { disc.style.background = hex; disc.classList.remove('is-rainbow'); }
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      area.removeEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) area.removeEventListener(type, end);
      change({type: 'custom', colour: hsvToHex(hsv), hsv});
    };
    move(event);
    area.addEventListener('pointermove', move);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) area.addEventListener(type, end);
  }
  for (const host of [bar, notice, dropdownBody].filter(Boolean)) {
    host.addEventListener('click', onClick);
    host.addEventListener('input', onInput);
    host.addEventListener('change', onChange);
    host.addEventListener('keydown', onKey);
    host.addEventListener('keyup', onKeyUp);
    host.addEventListener('pointerdown', onPress, true);
    // Fix-round review, Minor 3: Up, Down, Home and End walk the open bar menu's rows (every menuitem keeps its arrows).
    // W7FIX2 2: and the arrows walk a menu's tiles (the Arrow heads).
    if (host === bar) bindPopKeys(host, {doc});
    host.addEventListener('pointerup', onRelease);
    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('focusout', onFocusOut);
  }
  dropdownBody?.addEventListener('click', onSegment);
  // Fix-round review, Minor 4: a press that ends off the bar (released on the stage) is forgotten, and a slider drag lost
  // to a window switch ends (the bars redraw again).
  for (const type of ['pointerup', 'pointercancel']) doc.defaultView?.addEventListener?.(type, () => { pressed = null; });
  doc.defaultView?.addEventListener?.('blur', () => endSlide());
  doc.defaultView?.addEventListener?.('resize', () => placeMenus());
  // The slot's width changes with the window, the side card and the lift: the compact choice follows.
  // W7FIX3 2: on the next frame, never inside the observer (a redraw that folds the bar resizes the observed slot).
  let resized = 0;
  const redrawSoon = () => { if (resized) return; resized = doc.defaultView?.requestAnimationFrame?.(() => { resized = 0; if (view && !dragging) render(view); }) || 0; if (!resized && view && !dragging) render(view); };
  // Card 2.33: the viewer's observer (viewerTimers), disconnected at dispose.
  const Observer = viewerTimers(doc).ResizeObserver;
  if (typeof Observer === 'function') new Observer(redrawSoon).observe(slot);

  // W7FIX3 regression fix (an1-b "16 bars · 761"): the fold against the slot as it is now, drawn at once. syncBarsSlot
  // runs it once the slot shows (the draw measured the bar inside the hidden slot: 0 px, so it never folded) and before
  // the lift, so the bar folds first and the slot lifts only when even the folded bar does not fit (AN1's order).
  function fit() {
    if (!view?.shown || dragging || sliding || bar.hidden) return;
    if (!fitCompact()) return;
    bar.classList.toggle('is-compact', compact);
    view = {...view, session: {...view.session, compact}};
    barKey = barHTML(view);
    redraw(bar, barKey);
    placeMenus();
  }

  return {
    render,
    fit,
    placeMenus,
    get dragging() { return dragging || Boolean(sliding); },
    // The open menu's element (the close layer's surface), and the button that opened it.
    get openMenu() { return bar.querySelector('.xa-pop'); },
    get compact() { return compact; },
    get openMenuButton() { return bar.querySelector('.xa-pop')?.parentElement.querySelector('button') || null; },
    hsvFor: (hex, previous) => hsvForHex(hex, previous),
  };
}
