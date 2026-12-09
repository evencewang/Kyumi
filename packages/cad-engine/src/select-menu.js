// Card UI1 (DECISIONS 28 Sep 2026 "Lab menus for every dropdown" and "Lab menus approved"): every native dropdown is the
// lab's own choice menu, the same component as MX3a's Mode and Coordinates rows (measure-mode-menu.js createChoiceMenu,
// the .x-mode-row rows): Settings Mouse, Decimals and Kept tags; Section's Overlap; the pin form's Kind and Severity.
//
// The markup is index.html's: a button (the sheet's .select field: the value and a trailing chevron), the menu, and the
// select, which stays in the page sr-only and aria-hidden for the harness (dropped in the port). The select stays the
// one source of truth: its owners keep writing its value and options, a row chosen here sets it and sends its change,
// and the button follows every write (a value set in code, a change, a refill), so the two can never disagree.
//
// Two homes (`variant`):
//   - 'row' (a Settings row): the button keeps the row's 26 px framed look; the menu fits its longest row, never
//     narrower than the button nor SELECT_MENU_MIN (so the slim number menus sit comfortably around "10"), and lines
//     up with the button's right edge;
//   - 'field' (a form: Overlap, Kind, Severity): the button is full width; the menu takes the button's width.
// The menu opens 4 px under the button (the Measure rows' gap) and above it when the space below is short, stays inside
// its panel or sheet (8 px in) and scrolls inside past it, and floats over the panel's own scroll (never clipped by it). The rows are 30 tall, 32 at
// phone widths (row.css).
import {choiceRows, createChoiceMenu} from './measure-mode-menu.js';
import {revealRow} from './menu-keys.js';

export const SELECT_MENU_GAP = 4;
export const SELECT_MENU_EDGE = 8;
export const SELECT_MENU_MIN = 64;

// Pure: the text a button shows for a select (its chosen option's label; the placeholder option's text while nothing
// is chosen) and whether that is the placeholder.
export function selectButtonState(select) {
  const options = [...(select?.options || [])];
  const value = String(select?.value ?? '');
  const option = options.find(item => item.value === value) || null;
  return {text: String(option?.textContent ?? '').trim(), placeholder: !option || value === ''};
}

// Pure: where the menu goes. `button` is the button's rect, `menu` the menu's natural {width, height}, `viewport`
// {width, height}; `bounds` {top, right, bottom, left} (default the viewport) is the area it must stay inside: the visible
// part of its panel or sheet (review round, visual-final finding 2). Returns {top, left, width, maxHeight, above}.
export function selectMenuPlace({button, menu, viewport, bounds = null, variant = 'row', gap = SELECT_MENU_GAP, edge = SELECT_MENU_EDGE, min = SELECT_MENU_MIN}) {
  const box = bounds || {top: 0, left: 0, right: viewport.width, bottom: viewport.height};
  const width = variant === 'field' ? button.width : Math.max(menu.width, button.width, min);
  const below = box.bottom - (button.top + button.height) - gap - edge;
  const aboveRoom = button.top - box.top - gap - edge;
  const above = menu.height > below && aboveRoom > below;
  const room = Math.max(0, above ? aboveRoom : below);
  const height = Math.min(menu.height, room);
  const top = above ? button.top - gap - height : button.top + button.height + gap;
  const wanted = variant === 'field' ? button.left : button.left + button.width - width;
  const left = Math.max(box.left + edge, Math.min(wanted, box.right - edge - width));
  return {top, left, width: variant === 'field' ? button.width : Math.max(width, 0), maxHeight: room, above};
}

// The area a menu stays inside: the visible part (inside the viewport) of the panel or sheet around its button.
export const MENU_HOSTS = '.tool-settings, .side-issues';
export function menuBounds(doc, button, hosts = MENU_HOSTS) {
  const view = doc.documentElement, win = doc.defaultView || globalThis;
  const box = {top: 0, left: 0, right: view?.clientWidth || win.innerWidth || 0, bottom: view?.clientHeight || win.innerHeight || 0};
  const host = button.closest?.(hosts)?.getBoundingClientRect?.();
  if (!host || !(host.bottom > host.top)) return box;
  return {top: Math.max(box.top, host.top), left: Math.max(box.left, host.left), right: Math.min(box.right, host.right), bottom: Math.min(box.bottom, host.bottom)};
}

// Place `menu` (fixed) on `button`: below it, or above when short; kept inside its panel or sheet; its own scroll kept
// (review M1). `isOpen()` says whether it shows; while it does, a scroll of the panel or page and a resize move it with
// its button. Used by the six select menus and the Measure menu's Mode and Coordinates rows.
export function createMenuPlacer({doc = globalThis.document, button, menu, variant = 'row', isOpen = () => !menu.hidden} = {}) {
  function place() {
    if (menu.hidden) return;
    const view = doc.documentElement, win = doc.defaultView || globalThis;
    const viewport = {width: view?.clientWidth || win.innerWidth || 0, height: view?.clientHeight || win.innerHeight || 0};
    const style = menu.style;
    // Review M1: measuring lifts the height cap, which would clamp the scroll to the top; keep it across.
    const scrolled = menu.scrollTop || 0;
    style.position = 'fixed'; style.right = 'auto'; style.bottom = 'auto';
    style.width = ''; style.minWidth = ''; style.maxWidth = ''; style.maxHeight = ''; style.top = '0px'; style.left = '0px';
    const b = button.getBoundingClientRect();
    const natural = menu.getBoundingClientRect();
    const spot = selectMenuPlace({button: b, menu: {width: natural.width, height: natural.height}, viewport, bounds: menuBounds(doc, button), variant});
    style.width = `${spot.width}px`; style.minWidth = `${spot.width}px`; style.maxWidth = `${spot.width}px`;
    style.maxHeight = `${spot.maxHeight}px`;
    // Measured at top 0, left 0, the menu sits at the origin `fixed` resolves against: the page, or an ancestor with a
    // transform (none of these has one today; a translate only), whose offset comes off.
    style.top = `${spot.top - natural.top}px`; style.left = `${spot.left - natural.left}px`;
    menu.scrollTop = scrolled;
    menu.classList.toggle('is-above', spot.above);
    menu.classList.toggle('is-below', !spot.above);
  }
  // The menu's own scroll is not a reason to move it (review M1).
  const follow = event => { if (!isOpen() || (event?.target && menu.contains?.(event.target))) return; place(); };
  doc.addEventListener?.('scroll', follow, true);
  doc.defaultView?.addEventListener?.('resize', follow);
  return {place, destroy() { doc.removeEventListener?.('scroll', follow, true); doc.defaultView?.removeEventListener?.('resize', follow); }};
}

// Watch `select.value` for writes in code (a select's value setter sends no event): an instance accessor over the one the
// element already has: the DOM's, a plain value (the tests), or an accessor already on the instance, which it chains
// (card UI1 review m8). Returns the undo, which puts back what was there.
function watchValue(select, onWrite) {
  const own = Object.getOwnPropertyDescriptor(select, 'value');
  if (own && 'value' in own) {
    let current = own.value;
    Object.defineProperty(select, 'value', {configurable: true, enumerable: true, get: () => current, set(value) { current = value; onWrite(); }});
    return () => Object.defineProperty(select, 'value', {...own, value: current});
  }
  let found = own || null;
  for (let proto = Object.getPrototypeOf(select); !found && proto; proto = Object.getPrototypeOf(proto)) found = Object.getOwnPropertyDescriptor(proto, 'value');
  if (!found?.get || !found?.set) return () => {};
  Object.defineProperty(select, 'value', {configurable: true, get() { return found.get.call(this); }, set(value) { found.set.call(this, value); onWrite(); }});
  return () => { if (own) Object.defineProperty(select, 'value', own); else delete select.value; };
}

// One menu per select: a second createSelectMenu on the same select (a hot reload, a test) replaces the first cleanly.
const bySelect = new WeakMap();

// `onOutsidePress(event)`: a press outside the open menu closed it (main.js consumes one on the model, review m4).
export function createSelectMenu({doc = globalThis.document, button, menu, select, variant = 'row', choose, onOutsidePress = null} = {}) {
  if (!button || !menu || !select) return null;
  bySelect.get(select)?.destroy();
  const offs = [];
  const on = (target, type, fn, options) => { if (!target?.addEventListener) return; target.addEventListener(type, fn, options); offs.push(() => target.removeEventListener(type, fn, options)); };
  const valueNode = () => button.querySelector?.('.select-value');
  function sync() {
    const {text, placeholder} = selectButtonState(select);
    const node = valueNode();
    if (node && node.textContent !== text) node.textContent = text;
    button.classList.toggle('is-placeholder', placeholder);
    // Review m9: a disabled select disables its button.
    if (button.disabled !== Boolean(select.disabled)) button.disabled = Boolean(select.disabled);
  }
  offs.push(watchValue(select, sync));
  on(select, 'change', sync);
  // A refill (the pin form's pickers) replaces the options; `disabled` set in code: caught here.
  const Observer = doc.defaultView?.MutationObserver || globalThis.MutationObserver;
  if (typeof Observer === 'function' && typeof select.nodeType === 'number') {
    const observer = new Observer(sync);
    observer.observe(select, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled']});
    offs.push(() => observer.disconnect());
  }

  let choice = null;
  const placer = createMenuPlacer({doc, button, menu, variant, isOpen: () => Boolean(choice?.isOpen)});
  offs.push(() => placer.destroy());
  const place = placer.place;

  choice = createChoiceMenu({doc, button, menu, select, choose, onOpen: place, onOutsidePress});
  // Down or Up on the button (the ARIA menu button): Down opens on the current row, Up on the last (review m9); on an open
  // menu either moves into it, on the current row.
  on(button, 'keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (!choice.isOpen) { choice.open({keyboard: true, last: event.key === 'ArrowUp'}); return; }
    const row = menu.querySelector('[aria-checked="true"]') || menu.querySelector('[role="menuitemradio"]');
    if (row) { row.focus({preventScroll: true}); revealRow(menu, row); }
  });
  sync();
  const control = {open: choice.open, close: choice.close, renderRows: choice.renderRows, sync, place, rows: () => choiceRows(select),
    get isOpen() { return choice.isOpen; },
    get shown() { return choice.shown; },
    // Review m8: every listener off, the observer disconnected and the select's value property put back.
    destroy() { choice.destroy(); for (const off of offs.splice(0).reverse()) off(); if (bySelect.get(select) === control) bySelect.delete(select); }};
  bySelect.set(select, control);
  return control;
}
