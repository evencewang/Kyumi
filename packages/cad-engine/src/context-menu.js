import {viewerTimers} from './lifecycle.js';
import {clampPercent, isBlockRow, isOpacityRow, isSwitchRow, menuGlyph, menuPlacement, submenuPlacement} from './context-menus.js';
import {glyph} from './row-glyphs.js';
import {keycaps} from './row.js';
import {kindGlyph, kindGlyphMarkup} from './comments-panel.js';

// The right-click menus' view (card B1, restyled by card U5 to turn 4 1S-a, 1S-b and 1S-d): the system .panel.menu with
// .row.row-md rows, each with its glyph, its label and its boxed keys (.kbd, Shift as ⇧ on a Mac), .menu-sep between
// groups, a .menu-label title (a pin's issue title, a tree row's name), and a disabled row that keeps its reason on a
// second line at full ink (x-row-reason). Select Other opens a submenu beside its row (1S-a).
//
// An item is {id, label, shortcut?, enabled, reason?, checked?, radio?, tip?, count?, submenu?} (card 2.52: `radio` rows are
// menuitemradio with a check on the chosen one; `tip` is the row's lab tooltip, beside it); {separator: true},
// {header: true, label} and {chips: [{id, label, severity?, kind?}]} (menu C's issue facts, card PN1; a chip with a kind
// draws its glyph, card 2.49) are not actions. A `submenu` item calls onSubmenu(item) for {label, items} when it opens and
// onSubmenuClose(item) when it closes; its rows preview on hover or focus (onPreview) and run through onAction.
//
// Card K1: an open menu registers with the close layer (dismiss.js) with its submenu as part of it, so a pointer down
// outside both closes both (a press on the model is consumed for picking), and opening a dropdown closes the menu.
// Escape on the menu rung closes it through the same layer, with focus back to where it was.
//
// Card UX4: the Opacity row ({row: OPACITY_ROW, value, mixed, average}, P2b; known by that kind only, never by an
// `opacity` field, which pick hits carry too): the label "Opacity" with a small number field
// (0 to 100, then "%") at its right, over a full-width slider. When the targets' values differ the field is empty and
// the slider sits faint at their average (x-mixed). Both report through onOpacity({phase, item, value}): 'begin' when a
// drag or an edit starts, 'input' for each new value, 'commit' when it ends (the slider's release or change, the
// field's change or blur), 'cancel' for a cancelled pointer or Escape mid-drag. The menu stays open while they are used;
// Up and Down move between the menu's rows (the field and the slider are rows), Left and Right change the value, each
// step applied (stack regression ruling); Enter commits and keeps focus where it is. A slider drag holds the pointer
// (setPointerCapture on its press), so the drag goes on past the menu's edge and its release lands on the slider: the
// press began inside the menu, so the close layer never sees an outside press. An item with `keepOpen` (Make
// transparent) runs without closing the menu; refreshOpacity() then draws the row again from its `read()`.
//
// Card AS1: a row runs as onAction(item, modifiers), `modifiers` being the click's or the key's {shiftKey, altKey,
// ctrlKey, metaKey} (menuModifiers), so Shift on a row (Shift + click, Shift+Enter) can change what it does (Select part
// adds the part). Enter on a focused row runs it here with the key's modifiers; Space keeps the button's own click.
//
// view-cube-axes G5a (design.md 3, Menu; the kinds are described in context-menus.js): a value before the submenu chevron
// (`valueText`), the switch row (SWITCH_ROW), the block row (BLOCK_ROW, reporting through onRange) and the axis-dot
// glyphs, each row with a spoken name where its text has an axis in it ("minus Y"). show(items, {sheet}) opens the menu
// as a phone bottom sheet (the viewer's sheet pattern, #measure-settings.is-sheet): full width along the bottom of
// `sheet` (a client rect, or the window for `true`), round top corners. Placement and focus are otherwise unchanged.

// The modifiers a row's action receives, from a click or a key event.
export const menuModifiers = event => ({shiftKey: Boolean(event?.shiftKey), altKey: Boolean(event?.altKey), ctrlKey: Boolean(event?.ctrlKey),
  metaKey: Boolean(event?.metaKey)});

// The two glyphs the tool row has no use for, from cad-kit (turn 4): pan (Move spot) and the stroked See inside.
const EXTRA_GLYPHS = {
  pan: '<path d="M8 .9 10.7 3.6H8.9v3.5h3.5V5.3L15.1 8l-2.7 2.7V8.9H8.9v3.5h1.8L8 15.1l-2.7-2.7h1.8V8.9H3.6v1.8L.9 8l2.7-2.7v1.8h3.5V3.6H5.3z" fill-rule="evenodd"/>',
  seeInside: '<path d="M5.6 8a2.4 2.4 0 1 0 4.8 0a2.4 2.4 0 1 0-4.8 0z" fill-rule="evenodd"/><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="2 1.8"><path d="M1.8 1.8h12.4v12.4H1.8z"/></g>',
};
export function menuGlyphMarkup(name) {
  if (EXTRA_GLYPHS[name]) return `<svg class="ic" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true" focusable="false">${EXTRA_GLYPHS[name]}</svg>`;
  return name ? glyph(name) : '';
}

// Stack regression ruling (coordinator): keys that leave the Opacity row's field and slider to the menu (row to row), and
// the field's value steps (the slider's own keys step it natively).
const MENU_KEYS_THROUGH = new Set(['ArrowUp', 'ArrowDown']);
const VALUE_STEPS = Object.freeze({ArrowLeft: -1, ArrowRight: 1, PageDown: -10, PageUp: 10});

// G5a: an axis written with its sign ("+Z", "−Y", "-X", "+Z (default)") as it is said: "plus Z", "minus Y".
export const spokenAxis = text => String(text ?? '').replace(/(^|[\s(])([+\-\u2212])([XYZ])(?![A-Za-z0-9])/g,
  (match, before, sign, axis) => `${before}${sign === '+' ? 'plus' : 'minus'} ${axis}`);
const AXIS_GLYPH = /^axis[XYZ]$/;

// G5a: the phone sheet's place, full width along the bottom of `bounds` (client px; the window when there is none).
export function sheetPlacement({bounds = null, viewport}) {
  const box = bounds && Number.isFinite(bounds.left) ? bounds : {left: 0, right: viewport.width, bottom: viewport.height};
  return {x: box.left, width: box.right - box.left, bottom: Math.max(0, viewport.height - box.bottom), side: 'sheet'};
}

// Card 2.62 (B9-17): `isMac` is a boolean or a getter (main.js's macKeys(), the Keyboard setting), read as the keycaps are
// drawn at open.
const macOf = isMac => Boolean(typeof isMac === 'function' ? isMac() : isMac);

export function createContextMenu({host, onAction, onPreview, onClose, onSubmenu, onSubmenuClose, onOpacity = () => {}, onRange = () => {},
  isMac = false, avoid = () => [], dismiss = null, doc: viewerDoc = null}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(viewerDoc || host.ownerDocument);
  // Card L3: the viewer's document (main.js), so its listeners go with the viewer.
  const doc = viewerDoc || host.ownerDocument || globalThis.document;
  // The close layer's handle while the menu is open.
  let layer = null;
  let returnFocus = null;
  let open = false;
  let rows = [];
  // G5a: the switch and block rows drawn now ({item, element}), so updateItem can draw one again.
  let kinds = [];
  // G5a: the phone sheet's bounds while the menu is open as a sheet (true for the window), else null.
  let sheet = null;
  // The submenu is its own layer beside the menu (the menu scrolls, so it cannot hold it).
  let sub = null;
  let subFor = null;
  let subTimer = 0;
  let pointAt = null;
  // How the menu was opened (card U5, 1S-a draws no row lit): from the keyboard the first row takes focus; from a pointer
  // the menu itself does, so no row shows a focus fill until an arrow key moves into the rows.
  let lastInput = 'keyboard';
  doc.addEventListener?.('keydown', () => { lastInput = 'keyboard'; }, true);
  doc.addEventListener?.('pointerdown', () => { lastInput = 'pointer'; }, true);
  host.setAttribute('tabindex', '-1');
  let lastPlace = null;
  const SUB_ID = 'selection-context-submenu';

  const subHost = () => {
    if (sub) return sub;
    sub = doc.createElement('div');
    sub.className = 'selection-context-menu context-submenu panel menu';
    sub.setAttribute('role', 'menu');
    sub.id = SUB_ID;
    sub.hidden = true;
    sub.addEventListener?.('keydown', onSubKey);
    sub.addEventListener?.('mouseenter', () => { clearTimeout(subTimer); subTimer = 0; });
    // Checkpoint 4 fix 1: on the sheet, a pointer's click acts on the list only after a press that began on it (a key's
    // click, detail 0, always does).
    sub.addEventListener?.('pointerdown', () => { subPressed = true; }, true);
    sub.addEventListener?.('click', event => {
      if (!sheet || !subFor || subPressed || !(event.detail > 0)) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    (host.parentNode || doc.body)?.append?.(sub);
    return sub;
  };

  function closeSubmenu({focus = false} = {}) {
    clearTimeout(subTimer); subTimer = 0;
    if (!subFor) return;
    const item = subFor;
    subFor = null;
    sub.hidden = true;
    sub.replaceChildren();
    const button = rowButton(item);
    button?.setAttribute('aria-expanded', 'false');
    button?.classList?.remove('s-selected');
    onPreview?.(null);
    onSubmenuClose?.(item);
    if (focus) button?.focus?.();
  }

  // `reason` 'escape' (the menu's Escape, the layer's Escape rung) discards what the Opacity row has not applied; any other
  // close keeps it (waves 1 to 5 review, Minor 9 and the Escape during a slider drag).
  function close({focus = true, reason = 'program'} = {}) {
    if (!open) return;
    layer?.release();
    layer = null;
    closeSubmenu();
    open = false;
    // An edit still open in the Opacity row ends with the menu: one Undo step, or none after Escape.
    if (opacityRow) { const row = opacityRow; opacityRow = null; row.settle(reason); }
    host.hidden = true;
    host.replaceChildren();
    rows = [];
    kinds = [];
    sheet = null;
    onPreview?.(null);
    onClose?.();
    if (focus) returnFocus?.focus?.();
    returnFocus = null;
  }

  const rowButton = item => rows.find(entry => entry.item === item)?.button || null;

  function keys(shortcut) {
    const box = doc.createElement('span');
    box.className = 'menu-kbd';
    // Enter shows as ↵ (menu C's Open issue, card PN1).
    box.append(...keycaps(shortcut, macOf(isMac)).map(name => Object.assign(doc.createElement('span'), {className: 'kbd', textContent: name === 'Enter' ? '↵' : name})));
    return box;
  }

  function span(className, text) {
    const element = doc.createElement('span');
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  // One row: glyph, label, then its count and chevron (a submenu), its keys, or its meta ("2 of 3", "On"). A disabled
  // row dims its glyph, label and keys and keeps its reason under the label, undimmed.
  function renderRow(item, {inSub = false} = {}) {
    const button = doc.createElement('button');
    button.type = 'button';
    // Card 2.52: a `radio` row (a datum's Leader end rows) is a menuitemradio with its check, the chosen one of a group.
    button.setAttribute('role', item.radio ? 'menuitemradio' : item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem');
    const disabled = item.enabled === false;
    // A disabled row with no reason (menu C's Reset head at rest) keeps the plain row height (card PN1 live check).
    button.className = `row row-md context-action${disabled ? ' is-disabled' : ''}${disabled && !item.reason ? ' no-reason' : ''}`;
    if (item.id) button.setAttribute('data-action', item.id);
    // Card 2.47 review fix 3: a row that says more than its label (the mark's list: severity and kind in words).
    if (item.ariaLabel) button.setAttribute('aria-label', item.ariaLabel);
    const icon = span('row-glyph');
    icon.innerHTML = menuGlyphMarkup(menuGlyph(item));
    // Card 2.47 (G10 A): a linked issue's row in the mark's list draws its kind glyph in its severity colour, as a tile
    // does (kindGlyph, so the Question bubble of 2.49 follows).
    if (item.issue) icon.replaceChildren(kindGlyph(item.issue.kind, {severity: item.issue.severity}));
    const label = span('row-label context-label', item.label);
    if (disabled && item.reason) {
      const pair = span('row-2l');
      pair.append(label, span('row-sub context-reason', item.reason));
      button.append(icon, pair);
    } else button.append(icon, label);
    // G5a: the row's value ("+Z") before its submenu chevron, in the row's meta ink; and a spoken name for a row whose
    // text holds an axis ("Up axis, plus Z"; an axis-dot row's "minus Y"), the reason kept in it. A row's own ariaLabel wins.
    if (item.valueText !== undefined && item.valueText !== null && item.valueText !== '') button.append(span('row-meta row-value', String(item.valueText)));
    if (!item.ariaLabel && (button.querySelector('.row-value') || AXIS_GLYPH.test(item.glyph || ''))) {
      const name = [spokenAxis(item.label), ...(button.querySelector('.row-value') ? [spokenAxis(item.valueText)] : []), ...(disabled && item.reason ? [item.reason] : [])];
      button.setAttribute('aria-label', name.join(', '));
    }
    if (item.submenu) {
      if (item.count) button.append(span('count', String(item.count)));
      const chev = span('disclosure in-slot');
      chev.innerHTML = glyph('chev', 12);
      button.append(chev);
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-controls', SUB_ID);
      button.setAttribute('aria-expanded', 'false');
    }
    if (item.shortcut) { button.append(keys(item.shortcut)); button.setAttribute('aria-keyshortcuts', item.shortcut); }
    if (item.meta) button.append(span('row-meta', item.meta));
    if (item.radio) {
      button.setAttribute('aria-checked', String(Boolean(item.checked)));
      button.classList.toggle('is-checked', Boolean(item.checked));
      if (item.checked) { const check = span('row-check'); check.setAttribute('aria-hidden', 'true'); check.innerHTML = glyph('check', 16); button.append(check); }
    } else if (item.checked !== undefined) {
      button.setAttribute('aria-checked', String(Boolean(item.checked)));
      if (item.checked) button.append(span('row-meta', 'On'));
    }
    // Card 2.52 (call 5): a row's lab tooltip beside it (Auto's words), never the browser's title. Fix round (review fix 2):
    // on keyboard focus too (data-tip-focus, as menu C's cut spot), and the same words as the row's description, so its name
    // stays the label.
    if (item.tip) { button.dataset.tip = item.tip; button.dataset.tipPos = 'right'; button.dataset.tipFocus = ''; button.setAttribute('aria-description', item.tip); }
    // The reason is the row's own second line, so it is read once, as part of the row's name.
    button.setAttribute('aria-disabled', String(disabled));
    // Hover: a candidate previews; in the menu, Select Other opens its submenu and another row closes it after a
    // short grace, so a pointer crossing a row on its way into the submenu keeps it.
    button.addEventListener('mouseenter', () => {
      if (item.entity) onPreview?.(item);
      // Checkpoint 4 fix 1: on the phone sheet a list opens only on its row's tap (a tap's own mouseenter opened it, and
      // the same tap's click then landed on the list).
      if (inSub || sheet) return;
      if (item.submenu && !disabled) { clearTimeout(subTimer); subTimer = 0; if (subFor !== item) openSubmenu(item); }
      else leaveSubmenu();
    });
    if (item.entity) {
      button.addEventListener('focus', () => onPreview?.(item));
      button.addEventListener('mouseleave', () => onPreview?.(null));
    }
    const run = event => {
      if (disabled) return;
      // A click or tap never closes the submenu (a tap sends mouseenter, which opened it, then click): it opens it, or
      // moves focus into it when it is open (code review 1).
      if (item.submenu) { enterSubmenu(item); return; }
      const modifiers = menuModifiers(event);
      if (item.keepOpen) { onAction(item, modifiers); refreshOpacity(); return; }
      close();
      onAction(item, modifiers);
    };
    button.addEventListener('click', run);
    // Card AS1: Enter (Shift+Enter included) runs the row with the key's modifiers; the browser's own click from Enter
    // would not carry Shift everywhere.
    button.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      run(event);
    });
    return button;
  }

  // Another row under the pointer closes the open submenu after a short grace (Select Other, Up axis, Front).
  function leaveSubmenu() {
    if (subFor && !subTimer) subTimer = setTimeout(() => { subTimer = 0; closeSubmenu({focus: Boolean(sub?.contains?.(doc.activeElement))}); }, 250);
  }

  // G5a: the switch row (SWITCH_ROW; Projection's Ortho | Persp., picked/live/final.js M3): glyph, label, then the
  // viewer's segmented control at the row's end. Its segments are menuitemradio buttons in a group named by the row; a
  // press on another one runs onAction({...item, value}) and the menu stays open. Left and Right move between them.
  function renderSwitch(item, {inSub = false} = {}) {
    const disabled = item.enabled === false;
    const box = doc.createElement('div');
    box.className = `context-switch${disabled ? ' is-disabled' : ''}`;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', spokenAxis(item.label));
    if (item.id) box.dataset.action = item.id;
    const icon = span('row-glyph');
    icon.innerHTML = menuGlyphMarkup(menuGlyph(item));
    const control = doc.createElement('div');
    control.className = 'segmented context-segments';
    let selected = item.selected;
    const paint = () => {
      for (const button of control.children) {
        const on = button.dataset.value === String(selected);
        button.setAttribute('aria-checked', String(on));
        button.classList.toggle('s-active', on);
      }
    };
    control.append(...(item.segments || []).map(segment => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'tab is-sm context-segment';
      button.setAttribute('role', 'menuitemradio');
      button.dataset.value = String(segment.value);
      button.textContent = segment.label;
      if (spokenAxis(segment.label) !== segment.label) button.setAttribute('aria-label', spokenAxis(segment.label));
      button.setAttribute('aria-disabled', String(disabled));
      const choose = event => {
        if (disabled || String(selected) === String(segment.value)) return;
        selected = segment.value;
        paint();
        onAction({...item, selected, value: segment.value}, menuModifiers(event));
      };
      button.addEventListener('click', choose);
      button.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); choose(event); return; }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        // Left and Right stay in the switch (the menu's own Right opens a submenu); Up and Down leave it, row to row.
        event.preventDefault();
        event.stopPropagation();
        const next = event.key === 'ArrowRight' ? button.nextElementSibling : button.previousElementSibling;
        next?.focus?.();
      });
      return button;
    }));
    paint();
    box.append(icon, span('row-label context-label', item.label), control);
    if (!inSub) box.addEventListener('mouseenter', () => { if (!sheet) leaveSubmenu(); });
    return box;
  }

  // G5a: the block row (BLOCK_ROW; the Size block, picked/live/final.js Z1 + Y1): a title line (glyph, label, the value's
  // text and note, Reset at its end), then the slider on its own row spanning the block, drawn as Settings' sliders
  // (.tool-settings range). The slider and Reset report through onRange: 'input' for each value, 'commit' when an edit
  // ends (the slider's release or change, Enter, Reset, a double-click on the slider with `resetValue`). The menu stays
  // open; Up and Down move on to the next row, Left and Right step the slider.
  function renderBlock(item, {inSub = false} = {}) {
    const disabled = item.enabled === false;
    const min = Number(item.min ?? 0), max = Number(item.max ?? 100), step = item.step ?? 1;
    const hasReset = item.resetValue !== undefined && item.resetValue !== null;
    const textOf = (field, value) => String((typeof field === 'function' ? field(value) : field) ?? '');
    const box = doc.createElement('div');
    box.className = `context-block${disabled ? ' is-disabled' : ''}`;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', item.label);
    if (item.id) box.dataset.action = item.id;
    const top = doc.createElement('div');
    top.className = 'context-block-top';
    const icon = span('row-glyph');
    icon.innerHTML = menuGlyphMarkup(menuGlyph(item));
    const valueText = span('context-block-value');
    const note = span('context-block-note');
    top.append(icon, span('context-block-label', item.label), valueText, note);
    let reset = null;
    if (hasReset) {
      reset = doc.createElement('button');
      reset.type = 'button';
      reset.className = 'context-block-reset';
      reset.textContent = item.resetLabel || 'Reset';
      top.append(reset);
    }
    const range = doc.createElement('input');
    range.type = 'range';
    range.className = 'context-block-range';
    range.min = String(min); range.max = String(max); range.step = String(step);
    range.setAttribute('aria-label', item.rangeLabel || item.label);
    range.disabled = disabled;
    box.append(top, range);
    const paint = value => {
      const text = textOf(item.text ?? (v => v), value), more = textOf(item.note, value);
      valueText.textContent = text;
      note.textContent = more;
      note.hidden = !more;
      range.setAttribute('aria-valuetext', more ? `${text}, ${more}` : text);
      range.style.setProperty('--x-fill', `${max > min ? ((value - min) / (max - min)) * 100 : 0}%`);
      if (reset) reset.disabled = disabled || Number(value) === Number(item.resetValue);
    };
    let editing = false;
    const input = value => { editing = true; paint(value); onRange({phase: 'input', item, value}); };
    const commit = () => { if (!editing) return; editing = false; onRange({phase: 'commit', item, value: Number(range.value)}); };
    const toReset = () => {
      if (disabled || !hasReset) return;
      range.value = String(item.resetValue);
      input(Number(range.value));
      commit();
    };
    range.addEventListener('pointerdown', event => { try { range.setPointerCapture?.(event.pointerId); } catch { /* a synthetic press */ } });
    range.addEventListener('input', () => input(Number(range.value)));
    range.addEventListener('change', commit);
    range.addEventListener('pointerup', commit);
    range.addEventListener('lostpointercapture', commit);
    range.addEventListener('dblclick', toReset);
    range.addEventListener('keydown', event => {
      if (MENU_KEYS_THROUGH.has(event.key)) { event.preventDefault(); return; }
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit(); return; }
      if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
    });
    reset?.addEventListener('click', event => { event.stopPropagation(); toReset(); });
    reset?.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); toReset(); } });
    range.value = String(item.value ?? item.resetValue ?? min);
    paint(Number(range.value));
    if (!inSub) box.addEventListener('mouseenter', () => { if (!sheet) leaveSubmenu(); });
    return box;
  }

  // The Opacity row (card UX4, P2b). `opacityRow` holds its controls while the menu is open.
  let opacityRow = null;
  function paintOpacity(view, {field = true} = {}) {
    if (!opacityRow) return;
    const {input, range} = opacityRow;
    const value = view.value ?? null;
    range.value = String(value ?? view.average ?? 100);
    if (view.mixed) range.classList.add('x-mixed'); else range.classList.remove('x-mixed');
    range.setAttribute('aria-valuetext', value === null ? `Mixed, average ${view.average}%` : `${value}%`);
    if (field && doc.activeElement !== input) input.value = value === null ? '' : String(value);
  }
  function renderOpacity(item) {
    const box = doc.createElement('div');
    box.className = 'x-opstack';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Opacity');
    const line = doc.createElement('div');
    line.className = 'x-opline';
    const label = span('x-oplabel', item.label || 'Opacity');
    const pct = doc.createElement('label');
    pct.className = 'x-pct';
    const input = doc.createElement('input');
    input.type = 'number';
    input.min = '0'; input.max = '100'; input.step = '1';
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('aria-label', 'Opacity in percent');
    input.className = 'x-pct-input';
    pct.append(input, span('x-pct-unit', '%'));
    line.append(label, pct);
    const range = doc.createElement('input');
    range.type = 'range';
    range.min = '0'; range.max = '100'; range.step = '1';
    range.className = 'x-op-range';
    range.setAttribute('aria-label', 'Opacity');
    box.append(line, range);
    let editing = false;
    // Set once the menu has closed: a blur or a lost capture the removal sends afterwards changes nothing.
    let closed = false;
    const begin = () => { if (!editing) { editing = true; onOpacity({phase: 'begin', item}); } };
    const commit = () => { if (closed || !editing) return; editing = false; onOpacity({phase: 'commit', item}); };
    const set = (value, from) => {
      begin();
      if (from !== 'range') range.value = String(value);
      range.classList.remove('x-mixed');
      range.setAttribute('aria-valuetext', `${value}%`);
      if (from !== 'field' && doc.activeElement !== input) input.value = String(value);
      onOpacity({phase: 'input', item, value});
    };
    // The slider: its press holds the pointer, so a drag goes on past the menu's edge.
    range.addEventListener('pointerdown', event => {
      try { range.setPointerCapture?.(event.pointerId); } catch { /* a synthetic press has no pointer to hold */ }
      begin();
    });
    range.addEventListener('input', () => set(Math.round(Number(range.value)), 'range'));
    range.addEventListener('change', commit);
    range.addEventListener('pointerup', commit);
    range.addEventListener('lostpointercapture', commit);
    range.addEventListener('pointercancel', () => { if (!editing) return; editing = false; onOpacity({phase: 'cancel', item}); });
    // Stack regression ruling (coordinator): Up and Down move between the menu's rows, the slider being one; Left, Right,
    // Page Up, Page Down, Home and End change its value (each key one step, the slider's own change); Enter commits.
    // Escape still closes the menu.
    range.addEventListener('keydown', event => {
      if (MENU_KEYS_THROUGH.has(event.key)) { event.preventDefault(); return; }
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit(); return; }
      if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
    });
    // The field: a number applies to every target at once when it is committed (Enter, leaving the field, a Left or Right
    // step), never digit by digit, so typing 45 never shows the parts at 4% first (UX4 stack-top review, Major 3). While
    // typing, the slider previews the number. Enter keeps focus on it; leaving it puts the common value (or empty)
    // back. Its keys are its own (digits, arrows), never the menu's or the lab's shortcuts.
    const preview = value => {
      range.value = String(value);
      range.classList.remove('x-mixed');
      range.setAttribute('aria-valuetext', `${value}%`);
    };
    // Only a value the person typed or stepped is applied: walking through the field with Up and Down applies nothing.
    let fieldDirty = false;
    input.addEventListener('input', () => {
      fieldDirty = true;
      const value = clampPercent(input.value);
      if (value !== null) preview(value);
    });
    // Enter, the change and leaving the field each commit the typed number once, whichever the browser runs first.
    let fieldApplied = null;
    const commitField = () => {
      if (closed) return;
      const value = clampPercent(input.value);
      if (fieldDirty && value !== null && value !== fieldApplied) { fieldApplied = value; set(value, 'field'); }
      fieldDirty = false;
      commit();
    };
    input.addEventListener('focus', () => { fieldApplied = null; });
    input.addEventListener('change', commitField);
    input.addEventListener('blur', () => { commitField(); fieldApplied = null; paintOpacity(opacityRow?.item?.read?.() || opacityRow?.item || item); });
    // Stack regression ruling: in the field, Up and Down move between the menu's rows (leaving the field commits what it
    // holds); Left and Right step the value by 1, Page Up and Page Down by 10, each step applied at once (waves 1 to 5
    // review, Minor 7).
    // Waves 1 to 5 review, Minor 8: Enter commits and keeps focus on the field, so Up and Down go on from it.
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commitField(); input.select?.(); return; }
      if (MENU_KEYS_THROUGH.has(event.key)) { event.preventDefault(); return; }
      const by = VALUE_STEPS[event.key];
      if (by) {
        event.preventDefault();
        event.stopPropagation();
        const from = clampPercent(input.value) ?? Math.round(Number(range.value));
        const value = Math.max(0, Math.min(100, from + by));
        input.value = String(value);
        fieldDirty = true;
        preview(value);
        // Waves 1 to 5 review, Minor 7 (the ruling: "Left and Right change the value"): each step applies, one Undo step
        // per press, as the slider's own keys do.
        commitField();
        return;
      }
      if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
    });
    // The menu closing: Escape cancels a slider drag in progress and drops a typed value not yet applied; any other close
    // applies a typed value and ends the edit (one Undo step).
    const settle = reason => {
      if (reason === 'escape') {
        fieldDirty = false;
        if (editing) { editing = false; onOpacity({phase: 'cancel', item}); }
      } else {
        commitField();
        onOpacity({phase: 'close', item});
      }
      closed = true;
    };
    opacityRow = {item, input, range, settle};
    paintOpacity(item);
    return box;
  }
  // Draw the Opacity row again from its targets (after Make transparent, or a change made elsewhere).
  function refreshOpacity() {
    if (!open || !opacityRow) return;
    const view = opacityRow.item.read?.();
    if (view) paintOpacity(view);
  }

  function renderInto(target, items, options) {
    const out = [];
    target.replaceChildren(...items.map(item => {
      if (isOpacityRow(item)) return renderOpacity(item);
      if (isSwitchRow(item) || isBlockRow(item)) {
        const element = isSwitchRow(item) ? renderSwitch(item, options) : renderBlock(item, options);
        if (target === host) kinds.push({item, element});
        return element;
      }
      if (item.separator) {
        const line = doc.createElement('div');
        line.className = 'menu-sep context-separator';
        line.setAttribute('role', 'separator');
        return line;
      }
      if (item.header) {
        const title = span('menu-label context-header', item.label);
        title.setAttribute('role', 'presentation');
        title.title = item.label;
        return title;
      }
      if (item.chips) {
        // Menu C's facts under the title: severity (in its colours), kind and spot, as quiet chips.
        const line = doc.createElement('div');
        line.className = 'context-chips';
        line.setAttribute('role', 'presentation');
        line.append(...item.chips.map(chip => {
          const element = span(`badge context-chip`, chip.label);
          element.dataset.chip = chip.id;
          if (chip.severity) element.dataset.severity = chip.severity;
          // Card 2.49 (batch-1 R6 10A, call 17): the kind chip draws the kind's glyph at 12 px before its word, in the
          // chip's neutral ink, as the opened issue's Kind chip does. The glyph is aria-hidden; the word stays the label.
          if (chip.kind) {
            const mark = span('pin-kind-glyph');
            mark.dataset.kind = chip.kind;
            mark.setAttribute('aria-hidden', 'true');
            mark.innerHTML = kindGlyphMarkup(chip.kind);
            element.replaceChildren(mark, span('context-chip-label', chip.label));
          }
          // Card 2.38 (58.5 C): the spot's full text is the lab's own tooltip (tipCutSpot), not the browser's title.
          if (chip.id !== 'spot') element.title = chip.label;
          return element;
        }));
        return line;
      }
      const button = renderRow(item, options);
      out.push({item, button});
      return button;
    }));
    return out;
  }

  // A label cut short keeps its full text as its tooltip.
  const titleCutLabels = target => {
    for (const label of target.querySelectorAll('.context-label')) if (label.scrollWidth > label.clientWidth + 0.5) label.title = label.textContent;
  };

  // Card 2.38 (49.8, 58.1, 58.5 C): in menu C a spot chip cut with "…" shows its full text in the lab's tooltip
  // (tooltip.js), over the spot line itself, 600 ms after the pointer enters and at once on keyboard focus; so the cut
  // chip joins the Tab order and shows the menu's focus ring. A spot that fits has no tooltip (as a label that fits).
  const tipCutSpot = target => {
    for (const chip of target.querySelectorAll('.context-chip')) {
      if (chip.dataset.chip !== 'spot' || !(chip.scrollWidth > chip.clientWidth + 0.5)) continue;
      chip.dataset.tip = chip.textContent;
      chip.dataset.tipPos = 'over';
      chip.dataset.tipFocus = '';
      chip.setAttribute('tabindex', '0');
    }
  };

  const viewport = () => ({width: globalThis.window?.innerWidth || 0, height: globalThis.window?.innerHeight || 0});
  const rectOf = element => element?.getBoundingClientRect?.() || null;

  // Checkpoint 4 fix 1: on the phone sheet a list takes the sheet's place, over its rows, as a sheet of its own with a back
  // row (the chevron and the list's name) at its top instead of the heading. A tap acts on it only when the press began on
  // it after it opened: the tap that opened it (its release, its click) never picks a row. The keyboard is unchanged.
  let subPressed = false;
  const SHEET_SUB_STYLES = ['bottom', 'width', 'min-height'];
  function renderBack(item, label) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'row row-md context-action context-back';
    button.setAttribute('role', 'menuitem');
    button.setAttribute('aria-label', `Back, ${spokenAxis(label)}`);
    const icon = span('row-glyph context-back-glyph');
    icon.innerHTML = glyph('chev');
    button.append(icon, span('row-label context-label', label));
    const back = () => closeSubmenu({focus: true});
    button.addEventListener('click', back);
    button.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      back();
    });
    return button;
  }

  function openSubmenu(item, {focus = false} = {}) {
    if (subFor) closeSubmenu();
    const content = onSubmenu?.(item);
    if (!content?.items?.length || !open) return;
    const layer = subHost();
    subFor = item;
    subPressed = false;
    layer.classList.toggle('is-sheet', Boolean(sheet));
    if (!sheet) for (const name of SHEET_SUB_STYLES) layer.style.removeProperty?.(name);
    layer.setAttribute('aria-label', content.label || item.label);
    const heading = content.heading && !sheet ? [{header: true, label: content.heading}] : [];
    const entries = renderInto(layer, [...heading, ...content.items], {inSub: true});
    if (sheet) layer.prepend(renderBack(item, content.heading || content.label || item.label));
    layer.hidden = false;
    titleCutLabels(layer);
    const button = rowButton(item);
    button?.setAttribute('aria-expanded', 'true');
    button?.classList?.add('s-selected');
    placeSubmenu();
    if (focus) (sheet ? focusables(layer)[0] : entries[0]?.button)?.focus?.();
  }

  // Place the open submenu beside its row (again after the menu moved or a row changed height); on the phone sheet, over
  // the sheet, at its place and at least its height.
  function placeSubmenu() {
    if (!subFor || !sub) return;
    if (sheet) {
      sub.style.left = host.style.left;
      sub.style.top = 'auto';
      sub.style.bottom = host.style.bottom;
      sub.style.width = host.style.width;
      sub.style.minHeight = `${host.offsetHeight}px`;
      sub.dataset.side = 'sheet';
      return;
    }
    const menuRect = rectOf(host), rowRect = rectOf(rowButton(subFor));
    if (!menuRect || !rowRect) return;
    const place = submenuPlacement({menu: menuRect, row: rowRect, sub: {width: sub.offsetWidth, height: sub.offsetHeight}, viewport: viewport(),
      preview: pointAt, avoid: avoid()});
    sub.style.left = `${place.x}px`;
    sub.style.top = `${place.y}px`;
    sub.dataset.side = place.side;
  }

  // Open the submenu with its first row focused, or, when it is open, focus its first row.
  function enterSubmenu(item) {
    if (subFor !== item) { openSubmenu(item, {focus: true}); return; }
    clearTimeout(subTimer); subTimer = 0;
    focusables(sub)[0]?.focus?.();
  }

  // Items are buttons, plus a separator and a header, which are never focused or run. `x`, `y` is the point it opens
  // at (menuPlacement flips it near the edges and the pill); `place` overrides it (the pin menu, the tree row menu).
  // G5a: `sheet` (true, or a client rect such as the stage's) opens it as the phone bottom sheet instead.
  function show(items, {x, y, focusTarget, place = null, sheet: asSheet = false} = {}) {
    if (open) close({focus: false});
    open = true;
    sheet = asSheet ? asSheet : null;
    host.classList.toggle('is-sheet', Boolean(sheet));
    if (!sheet) for (const name of ['bottom', 'width']) host.style.removeProperty?.(name);
    returnFocus = focusTarget || doc.activeElement;
    pointAt = Number.isFinite(x) && Number.isFinite(y) ? {x, y} : null;
    const header = items.find(item => item.header);
    host.setAttribute('aria-label', header ? header.label : 'CAD context actions');
    // Card 2.38 (49.8): menu C (the one with the issue's chips) is fixed at 250 px; its title wraps (menu.css).
    if (items.some(item => item.chips)) host.classList.add('is-pin-menu'); else host.classList.remove('is-pin-menu');
    // Card 2.47 (G10 A): the mark's issue list is at the menus' 250 px too.
    if (items.some(item => item.issue)) host.classList.add('is-issue-list'); else host.classList.remove('is-issue-list');
    rows = renderInto(host, items);
    host.hidden = false;
    titleCutLabels(host);
    tipCutSpot(host);
    position(place);
    // The menu and its submenu are one surface on the close layer; a pointer close leaves focus where the pointer went.
    layer = dismiss?.openLayer(host, {kind: 'menu', parts: () => (sub && !sub.hidden ? [sub] : []),
      onClose: ({reason}) => { layer = null; close({focus: reason === 'escape', reason}); }}) || null;
    if (lastInput === 'keyboard') (rows.find(entry => entry.item.enabled !== false) || rows[0])?.button?.focus?.();
    else host.focus?.();
  }

  // Place (or place again) the open menu: at its point, flipping near the edges, or where `place(size)` says.
  // `keep`: placed again, a menu at a point keeps the side it opened on while it fits.
  function position(place = null, {keep = false} = {}) {
    if (!open) return null;
    if (sheet) {
      // The phone sheet: full width along the bottom of its bounds, its height capped by the sheet rule (menu CSS).
      const at = sheetPlacement({bounds: sheet === true ? null : (typeof sheet === 'function' ? sheet() : sheet), viewport: viewport()});
      host.style.left = `${at.x}px`;
      host.style.top = 'auto';
      host.style.bottom = `${at.bottom}px`;
      host.style.width = `${at.width}px`;
      host.dataset.side = at.side;
      return at;
    }
    const size = {width: host.offsetWidth, height: host.offsetHeight};
    lastPlace = place;
    const at = place ? place(size) : menuPlacement({x: pointAt?.x ?? 8, y: pointAt?.y ?? 8, menu: size, viewport: viewport(), avoid: avoid(),
      keep: keep ? host.dataset.side || '' : ''});
    host.style.left = `${at.x}px`;
    host.style.top = `${at.y}px`;
    host.dataset.side = at.side || '';
    return at;
  }

  // Settle one row after the menu opened (Normal to, once its face has been checked).
  function updateItem(item) {
    // G5a: a switch or block row is drawn again from its item (a value changed elsewhere); focus stays on its control.
    const kind = kinds.find(entry => entry.item === item);
    if (kind && open) {
      const focused = kind.element.contains?.(doc.activeElement) ? [...kind.element.querySelectorAll('button, input')].indexOf(doc.activeElement) : -1;
      const next = isSwitchRow(item) ? renderSwitch(item) : renderBlock(item);
      kind.element.replaceWith?.(next);
      kind.element = next;
      if (focused >= 0) next.querySelectorAll('button, input')[focused]?.focus?.();
      return;
    }
    const entry = rows.find(row => row.item === item);
    if (!entry || !open) return;
    const next = renderRow(item);
    entry.button.replaceWith?.(next);
    if (doc.activeElement === entry.button) next.focus?.();
    entry.button = next;
    // The row may change height (a reason line comes or goes): place the menu again the same way, on the side it opened
    // on while it fits (code review 3, U5 visual check 1), and the open submenu beside its row.
    position(lastPlace, {keep: true});
    placeSubmenu();
  }

  // The rows, then the Opacity row's number field and slider as rows of their own (stack regression ruling; UX4 stack-top
  // review, Minor 8: the arrows skipped the field). Up and Down walk them; Tab goes on as usual, Escape closes.
  // G5a: the switch's segments and the block's Reset are buttons, its slider is a row too; a disabled control (a Reset
  // at its value, a dead slider) is skipped. No earlier row is ever `disabled` (they use aria-disabled).
  const focusables = target => [...target.querySelectorAll('button, .x-opstack .x-pct-input, .x-opstack .x-op-range, .context-block-range')]
    .filter(element => !element.disabled);
  function step(target, event) {
    const buttons = focusables(target);
    if (!buttons.length) return;
    event.preventDefault();
    if (event.key === 'Home' || event.key === 'End') { buttons[event.key === 'Home' ? 0 : buttons.length - 1].focus(); return; }
    const by = event.key === 'ArrowDown' ? 1 : -1;
    const at = buttons.indexOf(doc.activeElement);
    // From the menu itself (opened by a pointer): down goes to the first row, up to the last.
    const next = at < 0 ? (by > 0 ? 0 : buttons.length - 1) : (at + by + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  host.addEventListener('keydown', event => {
    // Escape closes an open submenu first (one step per press), then the menu.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (subFor) closeSubmenu({focus: true}); else close({reason: 'escape'}); return; }
    // Enter with no row focused (a menu opened by the pointer) runs the row whose key is Enter (menu C's Open issue).
    if (event.key === 'Enter' && doc.activeElement === host) {
      const entry = rows.find(row => row.item.shortcut === 'Enter' && row.item.enabled !== false);
      if (entry) { event.preventDefault(); event.stopPropagation(); close(); onAction(entry.item, menuModifiers(event)); }
      return;
    }
    if (event.key === 'ArrowRight') {
      const entry = rows.find(row => row.button === doc.activeElement);
      if (entry?.item.submenu && entry.item.enabled !== false) { event.preventDefault(); enterSubmenu(entry.item); }
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) step(host, event);
  });

  // In the submenu: arrows move, arrow left or Escape closes it and goes back to its row.
  function onSubKey(event) {
    if (event.key === 'Escape' || event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); closeSubmenu({focus: true}); return; }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) step(sub, event);
  }

  return {show, close, closeSubmenu, updateItem, position, refreshOpacity,
    get opacityTargets() { return opacityRow ? opacityRow.item : null; },
    get open() { return open; },
    get submenuOpen() { return Boolean(subFor); },
    get submenu() { return subFor ? sub : null; }};
}
