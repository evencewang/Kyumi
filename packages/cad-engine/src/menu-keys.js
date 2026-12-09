// One roving focus rule for the lab's menus (UX1-UX2 code review, Major 1; lifted from place-pin-menu.js): Up and Down
// move focus through the menu's items and wrap, Home and End go to the ends; Tab moves as usual. Used by Selection Mode,
// Snap, More, the pill's modes (S3) and the Place Pin menu.

export const ROVING_KEYS = Object.freeze(['ArrowDown', 'ArrowUp', 'Home', 'End']);

// Pure: the index focus moves to from `at` (-1: focus is not on an item) among `count` items, or -1 for another key.
export function rovingIndex(key, at, count) {
  if (!ROVING_KEYS.includes(key) || count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (at < 0) return key === 'ArrowDown' ? 0 : count - 1;
  return (at + (key === 'ArrowDown' ? 1 : -1) + count) % count;
}

// The items a menu walks by default: its menu rows (any role starting with menuitem) that show and are not disabled.
// aria-disabled rows stay in the walk (the ARIA menu pattern): they say why.
export const menuItems = menu => [...menu.querySelectorAll('[role^="menuitem"]')]
  .filter(element => !element.disabled && element.getClientRects().length > 0);

// The rows of the open bar menu inside `host` (the drawing bar, the GT1 bars): one delegated walk per host survives the
// bars' redraws (fix-round review, Minor 3).
export const popRows = host => () => [...host.querySelectorAll('.xa-pop [role^="menuitem"], .gt-pop [role^="menuitem"]')]
  .filter(element => !element.disabled && element.getClientRects().length > 0);

// W7FIX2 2 (DECISIONS "Recheck 1 calls" b): the GT1 grid menus (Modifiers, Datum letter, Contour and finish, and the
// drawing bar's Arrow heads) are tiles, not menu rows, so the row walk never reached them and the arrows turned the model.
// Pure: the tile focus moves to from `at` (-1: focus is not on a tile) among the tiles' `rects` (in DOM order): Left and
// Right step through them in order and wrap; Up and Down go to the nearest row above or below, to its tile nearest across
// (staying put at the edge); Home and End to the ends. -1 for another key.
export const GRID_KEYS = Object.freeze(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
export function gridStep(key, at, rects) {
  const count = rects?.length || 0;
  if (!GRID_KEYS.includes(key) || count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (at < 0 || at >= count) return key === 'ArrowUp' || key === 'ArrowLeft' ? count - 1 : 0;
  if (key === 'ArrowLeft' || key === 'ArrowRight') return (at + (key === 'ArrowRight' ? 1 : -1) + count) % count;
  const middle = r => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
  const [x, y] = middle(rects[at]);
  const down = key === 'ArrowDown';
  const rows = rects.map((r, index) => ({index, x: middle(r)[0], y: middle(r)[1]}))
    .filter(tile => (down ? tile.y > y + 1 : tile.y < y - 1));
  if (!rows.length) return at;
  const nearest = down ? Math.min(...rows.map(tile => tile.y)) : Math.max(...rows.map(tile => tile.y));
  const row = rows.filter(tile => Math.abs(tile.y - nearest) <= 1);
  return row.reduce((best, tile) => (Math.abs(tile.x - x) < Math.abs(best.x - x) ? tile : best)).index;
}

// W7FIX2 2: whether any dropdown or menu is open: a row dropdown or surface (`surfaces()`, frame.js surfaceOpen, which
// skips a pinned card), or any shown element with the menu role (the Measure menus, the bar menus, the context menus, a
// tree menu). W7FIX2 review m3: a menu open inside a pinned card counts (only the pinned card itself is skipped, by
// surfaceOpen; a docked panel is a .tool-settings section, never role="menu", and its row menus are hidden when closed).
// Card 2.47: a shown modal question (`role="alertdialog"` with `aria-modal`: the callout delete confirm, the pin discard
// question) counts as a menu, so neither the arrows nor 2.48's Enter reach the viewer behind it.
export function anyMenuOpen(doc = globalThis.document, {surfaces = () => false} = {}) {
  if (surfaces()) return true;
  return [...(doc?.querySelectorAll?.('[role="menu"], [role="alertdialog"][aria-modal="true"]') || [])]
    .some(element => !element.hidden && element.getClientRects().length > 0);
}
// W7FIX2 2: while one is open the arrow keys never turn the model (DECISIONS "Recheck 1 calls" b): with focus in the menu
// its own walk has them; anywhere else they do nothing. Any arrow chord (Shift's 90° turns and Ctrl+Shift's pan too).
export const ARROW_KEYS = Object.freeze(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
export const arrowsHeld = (event, menuOpen) => ARROW_KEYS.includes(event?.key) && Boolean(typeof menuOpen === 'function' ? menuOpen() : menuOpen);
// W7FIX2 review m5: main.js's guard as one call, so the tests drive what the keydown handler asks (`surfaceOpen` is
// frame.js's).
export const labArrowsHeld = (event, doc, surfaceOpen = () => false) => arrowsHeld(event, () => anyMenuOpen(doc, {surfaces: () => surfaceOpen(doc)}));

// Card UI1 review M1: a row focused with preventScroll (the walk, a keyboard open) is brought into view inside its own menu
// when that menu scrolls (the nearest edge, as scrollIntoView block 'nearest', but only the menu moves, never the page or
// the panel behind it).
export function revealRow(menu, row) {
  if (!menu || !row || !(menu.scrollHeight > menu.clientHeight + 0.5)) return;
  const box = menu.getBoundingClientRect(), r = row.getBoundingClientRect();
  const top = box.top + (menu.clientTop || 0), bottom = top + menu.clientHeight;
  if (r.top < top) menu.scrollTop -= top - r.top;
  else if (r.bottom > bottom) menu.scrollTop += r.bottom - bottom;
}

// Bind the walk on `menu`. `items()` lists the focusable items in order. The key is taken (preventDefault), so the lab's
// shortcuts never see it (the arrows would turn the model behind the menu). Returns the handler.
export function bindMenuKeys(menu, {items = () => menuItems(menu), doc = menu?.ownerDocument || globalThis.document} = {}) {
  const onKey = event => {
    // W7FIX2 2: a key a grid walk already took (bindPopKeys) is not walked again.
    if (event.defaultPrevented || !ROVING_KEYS.includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    // A text field, a slider or a select in the menu keeps its own Home, End and arrows.
    const tag = String(event.target?.tagName || '').toUpperCase();
    const type = String(event.target?.type || '').toLowerCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !['checkbox', 'button'].includes(type))) return;
    const list = items();
    const next = rovingIndex(event.key, list.indexOf(doc?.activeElement), list.length);
    if (next < 0) return;
    event.preventDefault();
    list[next].focus({preventScroll: true});
    revealRow(menu, list[next]);
  };
  menu?.addEventListener('keydown', onKey);
  return onKey;
}

// W7FIX2 2: the bar menus' keys (the drawing bar, the GT1 bars), one delegated binding per host that survives the redraws.
// A menu with tiles (Modifiers, Datum letter, Contour and finish, the Arrow heads) takes the four arrows across its
// buttons (gridStep). W7FIX2 review m4: in a menu of tiles and rows (the Arrow heads over Both ends, a datum's rows over
// its modifier tiles) the tiles and the rows are one walk, so Down from the heads reaches Both ends and Up comes back;
// from the menu's own trigger Down or Up enters at the pressed tile or checked row (the first in the menu), else the
// first button. A menu of rows only keeps the row walk (Up, Down, Home, End: bindMenuKeys over popRows).
const POP = '.xa-pop, .gt-pop';
const shows = element => !element.disabled && element.getClientRects().length > 0;
const isRow = element => String(element?.getAttribute?.('role') || '').startsWith('menuitem');
export function bindPopKeys(host, {doc = host?.ownerDocument || globalThis.document} = {}) {
  const onGrid = event => {
    if (!GRID_KEYS.includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (String(target?.tagName || '').toUpperCase() !== 'BUTTON') return;
    const inside = target.closest?.(POP);
    const pop = inside || [...(target.closest?.('.xa-anc')?.children || [])].find(child => child.matches?.(POP));
    if (!pop) return;
    const buttons = [...pop.querySelectorAll('button')].filter(shows);
    // A menu of rows only is the row walk's.
    if (!buttons.some(button => !isRow(button))) return;
    if (!inside) {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const chosen = buttons.find(button => button.getAttribute('aria-pressed') === 'true' || button.getAttribute('aria-checked') === 'true');
      (chosen || buttons[0]).focus({preventScroll: true});
      return;
    }
    const next = gridStep(event.key, buttons.indexOf(doc?.activeElement), buttons.map(button => button.getBoundingClientRect()));
    if (next < 0) return;
    event.preventDefault();
    buttons[next].focus({preventScroll: true});
  };
  host?.addEventListener('keydown', onGrid);
  bindMenuKeys(host, {items: popRows(host), doc});
  return onGrid;
}
