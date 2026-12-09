// Card MX3a items 5 and 6 (DECISIONS "Measure card MX3" 13A, 16A, M4, N2; still inspection 3): the lab's own choice menu for
// Measure's Mode (on the card and in the Measure menu) and Coordinates (in the Measure menu), in place of native selects.
//
// The menu's rows come from a hidden compatibility select (#measure-mode, #measure-coordinates: sr-only and aria-hidden,
// kept for the harness, dropped in the port). The measurement controller keeps writing the select's value, its options'
// disabled state and their reasons (renderGeometryTools); a row chosen here sets the select and sends its change event,
// which the controller already listens to. So the select and the rows can never disagree.
//
// Rows are the pill modes' pattern (x-mode-menu, x-mode-row, role menuitemradio): the current row filled (s-selected) with
// a check at its right; a row the service cannot give is aria-disabled with its reason under it. Enter or Space on the
// button opens the menu with the current row focused, the arrows walk the rows (menu-keys.js), Escape closes it and
// returns focus to the button. While open the button keeps its pressed look (s-open) and aria-expanded.
//
// Two ways to close on an outside press:
//   - `layer` (the lab's close layer, dismiss.js): the card's Mode menu is a surface of its own ('menu').
//   - nested (no layer): the Measure menu's row menus live inside the Measure dropdown, which already holds the one
//     close-layer slot; a press outside the row menu closes only the row menu and leaves the dropdown open.
import {glyph} from './row-glyphs.js';
import {bindMenuKeys, revealRow} from './menu-keys.js';

// Pure: the rows a select offers. `reason` is an option's title while it is disabled (the controller writes it). Card UI1:
// a hidden option (the pin form's "Choose a kind" placeholder) is no row.
export function choiceRows(select) {
  return [...(select?.options || [])].filter(option => !option.hidden).map(option => ({value: option.value, label: option.textContent.trim(),
    checked: option.value === select.value, disabled: Boolean(option.disabled), reason: option.disabled ? option.title || '' : ''}));
}

// `button` opens `menu`; `select` is the compatibility select; `choose(value, apply)` may wrap the choice (main.js arms
// Measure first), `apply()` sets the select and sends its change. `layer` is the lab's close layer, or null for a nested menu.
// `onOpen()` runs once the rows are drawn and the menu shows, before focus moves (card UI1 places its menus there).
// `onOutsidePress(event)` runs when a press outside a nested menu has closed it (card UI1 review m4: main.js consumes a
// press on the model, so putting the menu away never picks).
export function createChoiceMenu({doc = globalThis.document, button, menu, select, layer = null, key = 'measure-choice', choose = (value, apply) => apply(),
  onOpen = null, onOutsidePress = null} = {}) {
  let handle = null;
  let open = false;
  const offs = [];
  const on = (target, type, fn, options) => { target.addEventListener(type, fn, options); offs.push(() => target.removeEventListener(type, fn, options)); };

  function renderRows() {
    menu.replaceChildren(...choiceRows(select).map(row => {
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = `row row-md x-mode-row${row.checked ? ' s-selected' : ''}`;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(row.checked));
      item.dataset.value = row.value;
      if (row.disabled) item.setAttribute('aria-disabled', 'true');
      item.innerHTML = `<span class="row-2l"><span class="row-label"></span><span class="row-sub dd-reason"></span></span>${row.checked ? `<span class="x-choice-check">${glyph('check', 14)}</span>` : ''}`;
      item.querySelector('.row-label').textContent = row.label;
      item.querySelector('.dd-reason').textContent = row.reason;
      return item;
    }));
  }

  const rowsOf = () => [...menu.querySelectorAll('[role="menuitemradio"]')];
  const enabledRows = () => rowsOf().filter(row => row.getAttribute('aria-disabled') !== 'true');
  // Card UI1 review M1: focus a row and bring it into view inside the menu.
  function focusRow(row) {
    if (!row) return;
    row.focus({preventScroll: true});
    revealRow(menu, row);
  }

  // `keyboard`: focus moves in, to the current row (or the first); `last` (Up on a closed button, the ARIA menu button
  // pattern, card UI1 review m9): to the last row.
  function show({keyboard = false, last = false} = {}) {
    if (open || button.disabled) return;
    renderRows();
    open = true;
    menu.hidden = false;
    button.classList.add('s-open');
    button.setAttribute('aria-expanded', 'true');
    if (layer) handle = layer.openLayer(menu, {kind: 'menu', key, opener: () => [button], onClose: ({reason}) => { handle = null; hide(); if (reason === 'escape') button.focus({preventScroll: true}); }});
    onOpen?.();
    if (!keyboard) return;
    const rows = enabledRows();
    focusRow(last ? rows.at(-1) : menu.querySelector('[aria-checked="true"]:not([aria-disabled="true"])') || rows[0] || rowsOf()[0]);
  }

  function hide() {
    if (!open) return;
    open = false;
    menu.hidden = true;
    button.classList.remove('s-open');
    button.setAttribute('aria-expanded', 'false');
  }

  // The one closing path: through the close layer when it holds the menu, else directly.
  function close(reason = 'program') {
    if (!open) return false;
    if (handle?.open) handle.close(reason);
    else { handle = null; hide(); if (reason === 'escape') button.focus({preventScroll: true}); }
    return true;
  }

  on(button, 'click', event => { if (open) close('opener'); else show({keyboard: event.detail === 0}); });
  on(menu, 'click', event => {
    const item = event.target.closest?.('[role="menuitemradio"]');
    if (!item || item.getAttribute('aria-disabled') === 'true') return;
    // Review m2: focus inside the menu (a keyboard choice, or the row a mouse press focused) goes back to the button, never
    // to the page when the row hides.
    const refocus = event.detail === 0 || menu.contains(doc.activeElement);
    close('chosen');
    if (refocus) button.focus({preventScroll: true});
    const value = item.dataset.value;
    if (value === select.value) return;
    choose(value, () => {
      select.value = value;
      select.dispatchEvent(new Event('change', {bubbles: true}));
    });
  });
  const walk = bindMenuKeys(menu, {doc});
  offs.push(() => menu.removeEventListener('keydown', walk));
  // Card UI1 review m9: typeahead, as the native selects had: a letter or digit moves focus to the next row whose name
  // starts with it (wrapping), and is kept from the lab's shortcuts.
  on(menu, 'keydown', event => {
    if (event.key?.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || !/\S/.test(event.key)) return;
    const rows = enabledRows();
    const letter = event.key.toLowerCase();
    const at = rows.indexOf(doc.activeElement);
    const order = [...rows.slice(at + 1), ...rows.slice(0, at + 1)];
    const found = order.find(row => row.querySelector('.row-label')?.textContent.trim().toLowerCase().startsWith(letter));
    if (!found) return;
    event.preventDefault();
    event.stopPropagation();
    focusRow(found);
  });
  // Escape closes this menu first (and only this menu): the lab's Escape ladder never sees it while the menu is open. Review
  // m1: a menu that no longer shows (its Measure menu closed around it) takes no Escape; it just resets.
  on(doc, 'keydown', event => {
    if (!open || event.key !== 'Escape') return;
    if (!menu.getClientRects().length) { close('gone'); return; }
    event.preventDefault();
    event.stopPropagation();
    close('escape');
  }, true);
  // Review m1: focus leaving the button and the menu (Tab, or a click that moves focus) closes it, as the ARIA menu pattern.
  // Read where focus went once it has moved (a focusout's relatedTarget is empty when focus goes nowhere).
  const inside = node => Boolean(node) && (menu.contains(node) || button.contains(node));
  const leave = event => {
    if (!open || inside(event.relatedTarget)) return;
    queueMicrotask(() => { if (open && !inside(doc.activeElement)) close('blur'); });
  };
  on(menu, 'focusout', leave);
  on(button, 'focusout', leave);
  // A nested menu closes on a press outside it (its button toggles it through its own click).
  if (!layer) on(doc, 'pointerdown', event => {
    if (!open || menu.contains(event.target) || button.contains(event.target)) return;
    close('outside');
    onOutsidePress?.(event);
  }, true);

  return {open: show, close, renderRows,
    get isOpen() { return open; },
    // Open and drawn: no hidden ancestor, in the page (card UI1 review m3).
    get shown() { return open && menu.getClientRects().length > 0; },
    destroy() { close('program'); for (const off of offs.splice(0)) off(); }};
}

// Card UI1 (recheck 1 call b; review m3): while a choice menu is open and shown, the arrows never turn the model. A menu
// that is open but no longer shown (its panel or sheet went away around it) closes instead of holding the keys.
export function menusHoldArrows(menus, event) {
  if (!/^Arrow/.test(event?.key || '')) return false;
  let held = false;
  for (const menu of menus) {
    if (!menu?.isOpen) continue;
    if (menu.shown) held = true;
    else menu.close('gone');
  }
  return held;
}

// The label a menu button shows: its glyph (the card's Measure glyph), the current choice's name and a chevron (up on the
// card, down in the Measure menu; a CSS rule turns the menu's up while open).
export function choiceButtonHtml({measureGlyph = false, up = false} = {}) {
  return `${measureGlyph ? `<span class="x-choice-glyph">${glyph('measure', 16)}</span>` : ''}<span class="x-choice-name"></span><span class="x-choice-chev${up ? ' is-up' : ''}">${glyph('chevDown', 12)}</span>`;
}

// Write a menu button's name (and its accessible name) only when it changed.
export function renderChoiceButton(button, {name, label}) {
  if (!button) return;
  if (!button.querySelector?.('.x-choice-name')) return;
  const nameNode = button.querySelector('.x-choice-name');
  if (nameNode.textContent !== name) nameNode.textContent = name;
  if (label && button.getAttribute?.('aria-label') !== label) button.setAttribute?.('aria-label', label);
}
