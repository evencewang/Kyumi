// Card U2, the parts tree: the transparent tree top-left under the row (turn 4 1H-a, turn 3 3M-a `x-tree`, turn 2 2O-a).
// It replaces the Model panel. No ground; 28 px rows with a 16 px indent; the top assembly as its top line, open one level;
// at most 12 rows, scrolling inside past that with a fade; the whole tree folds to its top line. Rows select on click
// (and follow the model's selection), preview their part on hover, show or hide with the eye, and open the part menu
// beside the row on right-click (3J-c, `MENUS.tree`). How it looks lives in tree.css; main.js owns what the actions do.
import {viewerTimers} from './lifecycle.js';
import {occurrenceLabels, readableName, splitOccurrence} from './pin-model.js';
import {MENU_KEYS, opacityGroupItems} from './context-menus.js';
import {PHONE_QUERY} from './row.js';

export const TREE_ROW_PX = 28;
export const TREE_INDENT_PX = 16;
// Rows shown before the tree scrolls inside itself, its top line included (1H-a: the top line and eleven rows).
export const TREE_ROW_CAP = 12;
// Under this width (the frame's phone rules) the tree starts folded to its top line, so it does not cover the model, and
// folds again when the window narrows to it (it is never unfolded for the person).
// PL1: row.js's PHONE_QUERY (760 px and below).
export const TREE_PHONE_QUERY = PHONE_QUERY;
// While the list scrolls, the rows passing under a still pointer do not preview their parts: the preview waits until the
// wheel and the scroll have been quiet this long (the model's own WHEEL_QUIET_MS rule), then shows the row under it once.
export const TREE_SCROLL_QUIET_MS = 120;

// The importer's wrappers: the whole-file root, which is not an assembly anyone named.
const WRAPPER_ROOTS = new Set(['/assembly', '/model']);

// readableName and splitOccurrence live in pin-model.js (card S1: one name rule for the tree, the pins and the notices);
// they are exported here too, where the tree's callers and tests have always found them.
export {readableName, splitOccurrence};

// The top line: the top assembly, or the single part, by its own name. The importer's wrapper root is skipped when it
// holds one node; when it holds several, it is the top line under the model's name.
export function treeTop(assembly, modelName = '') {
  const root = assembly?.root;
  if (!root) return null;
  const fallback = readableName(modelName) || 'Model';
  if (WRAPPER_ROOTS.has(root.id)) {
    if (root.children.length === 1) return {node: root.children[0], name: readableName(root.children[0].name) || fallback};
    return {node: root, name: fallback};
  }
  return {node: root, name: readableName(root.name) || fallback};
}

// Every row's text: the top line's name, repeated parts with their occurrence ("Bolt M3 (4 of 8)", the pins' own
// labels, pin-model.js), and an assembly's own name.
export function treeLabels(assembly, top) {
  const leaves = occurrenceLabels(assembly);
  const labels = new Map();
  for (const [id, node] of assembly?.byId || []) labels.set(id, leaves.get(id) || readableName(node.name) || (node.children?.length ? 'Assembly' : 'Part'));
  if (top) labels.set(top.node.id, top.name);
  return labels;
}


// The longest start of `name` that fits `room` px with "…" after it (the whole name when it fits). `measure(text)` is the
// width of text in the label's font.
export function fitText(name, room, measure) {
  if (measure(name) <= room) return name;
  let low = 0, high = name.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(`${name.slice(0, mid).trimEnd()}…`) <= room) low = mid; else high = mid - 1;
  }
  return `${name.slice(0, low).trimEnd()}…`;
}

// A row's parts as the eye shows them: all shown, all hidden, or some of each.
export function rowVisibility(partIds = [], visibility = new Map()) {
  let shown = 0;
  for (const id of partIds) if (visibility.get(id) !== false) shown++;
  return shown === partIds.length ? 'shown' : shown === 0 ? 'hidden' : 'mixed';
}

// What the eye does: hide a shown row, show a hidden or partly hidden one.
export const eyeAction = state => state === 'shown' ? {visible: false, verb: 'Hide'} : {visible: true, verb: state === 'mixed' ? 'Show all of' : 'Show'};

// The row menu (3J-c; turn 4 1S-c, card U5 wording): the part's name, Hide (Show when hidden), Isolate, Fit selection and
// Properties, with the model menu's keys. The ids are the model menu's, so main.js runs them the same way. Card UX4 adds
// only the opacity group (P2) after Isolate, acting on the row's parts: a part row's one part, an assembly row's every
// part (17A); `percents` are their own opacities.
export function treeMenuItems({name = 'Part', state = 'shown', isolated = false, percents = []} = {}) {
  const hidden = state === 'hidden';
  return [
    {header: true, label: name},
    hidden ? {id: 'show', label: 'Show', enabled: true} : {id: 'hide', label: 'Hide', shortcut: MENU_KEYS.hide, enabled: true},
    {id: 'isolate', label: isolated ? 'Exit isolate' : 'Isolate', shortcut: MENU_KEYS.isolate, enabled: true},
    {separator: true},
    ...opacityGroupItems({percents}),
    {separator: true},
    {id: 'zoom-selection', label: 'Fit selected', shortcut: MENU_KEYS['zoom-selection'], enabled: !hidden},
    {id: 'properties', label: 'Properties', shortcut: 'P', enabled: true},
  ];
}

// Where the row menu opens: beside the row, right of the tree, never over it. With no room on the right (a phone), under
// the tree; with no room there either, beside it, kept on screen. Rects in client px; `menu` is the menu's size.
export function treeMenuPlacement({row, tree, menu, viewport, gap = 8, margin = 8}) {
  const clamp = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));
  const right = tree.right + gap;
  if (right + menu.width + margin <= viewport.width) return {x: right, y: clamp(row.top, margin, viewport.height - menu.height - margin), side: 'right'};
  const below = tree.bottom + gap;
  if (below + menu.height + margin <= viewport.height) return {x: clamp(row.left, margin, viewport.width - menu.width - margin), y: below, side: 'below'};
  return {x: clamp(right, margin, viewport.width - menu.width - margin), y: clamp(row.top, margin, viewport.height - menu.height - margin), side: 'clamped'};
}

// The ids to open so a row shows: its ancestors under the top line (the whole-tree fold is the person's, and stays).
export function ancestorIds(assembly, id, topId) {
  const out = [];
  let node = assembly?.byId?.get(id);
  while (node && node.parentId && node.id !== topId) {
    node = assembly.byId.get(node.parentId);
    if (!node) break;
    if (node.id !== topId) out.unshift(node.id);
  }
  return out;
}

// The 16 px glyphs (cad-kit.js turn 4: chev, showAll, hide), filled with the row's text colour.
const SVG_NS = 'http://www.w3.org/2000/svg';
const EYE = 'M8 3.3c-3.15 0-5.8 1.9-7 4.7 1.2 2.8 3.85 4.7 7 4.7s5.8-1.9 7-4.7c-1.2-2.8-3.85-4.7-7-4.7zm0 1.6c2.3 0 4.35 1.25 5.3 3.1-.95 1.85-3 3.1-5.3 3.1S3.65 9.85 2.7 8C3.65 6.15 5.7 4.9 8 4.9z';
const PUPIL = 'M6.15 8a1.85 1.85 0 1 0 3.7 0a1.85 1.85 0 1 0-3.7 0z';
const GLYPHS = {
  chev: ['M6.2 3.4 5.1 4.5 8.6 8l-3.5 3.5 1.1 1.1L10.8 8z'],
  eye: [EYE, PUPIL],
  eyeShut: [EYE, PUPIL, 'M2.4 1.3 14.7 13.6l-1.1 1.1L1.3 2.4z'],
};
function glyph(name, size) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.dataset.glyph = name;
  for (const d of GLYPHS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill-rule', 'evenodd');
    svg.append(path);
  }
  return svg;
}

// The tree's DOM glue. `onSelect(id, {toggle})`, `onVisibility(id, visible)`, `onPreview(id | null)` and
// `onMenu(id, {row, tree, focusTarget})` run main.js's actions; `sync` repaints the rows from the lab's state.
export function createPartsTree({host, onSelect = () => {}, onVisibility = () => {}, onPreview = () => {}, onMenu = () => {},
  phone = globalThis.matchMedia?.(TREE_PHONE_QUERY),
  // Card L22 (port 2.11; 21.5A): the whole-tree fold is a panel state of the person's: a new model opens the tree as
  // `startsOpen()` says (the lab's default, open), and the person's own fold or unfold off a phone is reported to
  // `onFold(open)`.
  startsOpen = () => true, onFold = () => {},
  // Card L3: the viewer's window and document (main.js), so the resize and font listeners go with the viewer.
  win = globalThis, doc = globalThis.document}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {setTimeout, clearTimeout} = viewerTimers(win);
  const root = document.createElement('div');
  root.className = 'x-tree';
  root.id = 'parts-tree';
  root.hidden = true;
  const top = document.createElement('div');
  top.className = 'x-tree-top';
  const list = document.createElement('ul');
  list.className = 'x-tree-list';
  list.id = 'parts-tree-list';
  list.setAttribute('role', 'group');
  root.append(top, list);
  host.prepend(root);

  let model = null; // {assembly, top, labels}
  let rows = new Map(); // id → {node, item, row, eye, label, group, state}
  let selected = [];
  let focusId = null;
  let hoverId = null;
  let lastSyncMs = 0;
  let lastScrollAt = -Infinity;
  let quietTimer = 0;
  let pointerAt = null;
  let previewChanges = 0;

  const topId = () => model?.top.node.id;
  const folded = () => root.dataset.folded === 'true';

  function buildRow(node, depth) {
    const item = document.createElement(depth === 0 ? 'div' : 'li');
    item.className = 'x-tree-item';
    item.setAttribute('role', 'treeitem');
    item.setAttribute('aria-level', String(depth + 1));
    item.setAttribute('aria-selected', 'false');
    item.tabIndex = -1;
    item.dataset.componentId = node.id;
    const row = document.createElement('div');
    row.className = 'x-tree-row';
    row.style.setProperty('--x-tree-depth', String(depth));
    const chev = document.createElement('span');
    chev.className = 'x-tree-chev';
    chev.append(glyph('chev', 12));
    const label = document.createElement('span');
    label.className = 'x-tree-label';
    const text = model.labels.get(node.id) || 'Part';
    // A long name is cut, but its occurrence ("(4 of 8)") always shows: it tells repeated parts apart.
    const {name, occurrence} = splitOccurrence(text);
    const nameSpan = document.createElement('span');
    nameSpan.className = 'x-tree-name';
    nameSpan.textContent = name;
    label.append(nameSpan);
    if (occurrence) {
      const count = document.createElement('span');
      count.className = 'x-tree-occurrence';
      count.textContent = ` ${occurrence}`;
      label.append(count);
    }
    label.title = text;
    // The row's name for assistive tech is the whole name, never the cut one (recheck N2).
    item.setAttribute('aria-label', text);
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'x-tree-eye';
    eye.tabIndex = -1;
    eye.append(glyph('eye', 16), glyph('eyeShut', 16));
    row.append(chev, label, eye);
    item.append(row);
    const entry = {node, item, row, eye, label, chev, nameSpan, name, occurrence, group: null, state: 'shown', depth};
    rows.set(node.id, entry);
    if (node.children.length) {
      chev.dataset.toggle = '';
      item.setAttribute('aria-expanded', 'false');
      if (depth > 0) {
        const group = document.createElement('ul');
        group.className = 'x-tree-group';
        group.setAttribute('role', 'group');
        group.hidden = true;
        for (const child of node.children) group.append(buildRow(child, depth + 1));
        item.append(group);
        entry.group = group;
      }
    } else chev.dataset.leaf = '';
    return item;
  }

  function setOpen(id, open, {quiet = false} = {}) {
    const entry = rows.get(id);
    if (!entry || !entry.node.children.length) return;
    entry.item.setAttribute('aria-expanded', String(open));
    if (id === topId()) {
      const was = !folded();
      root.dataset.folded = String(!open);
      list.hidden = !open;
      // A phone's fold is the frame's (V3), not the person's panel state, as the side card's phone sheet (frame.js).
      if (!quiet && !phone?.matches && was !== Boolean(open)) onFold(Boolean(open));
    } else if (entry.group) entry.group.hidden = !open;
    syncMore();
  }
  const isOpen = id => rows.get(id)?.item.getAttribute('aria-expanded') === 'true';

  // The fade at the bottom says there is more below (1H-a, big assembly).
  function syncMore() {
    const more = !list.hidden && list.scrollTop + list.clientHeight < list.scrollHeight - 1;
    if ((root.dataset.more === 'true') !== more) root.dataset.more = String(more);
  }

  // Rows a person can reach with the arrow keys: shown rows, in order.
  function shownRows() {
    const out = [];
    for (const entry of rows.values()) {
      if (entry.item.closest('[hidden]')) continue;
      out.push(entry);
    }
    return out;
  }

  function setFocus(id, {focus = true} = {}) {
    const next = rows.get(id) ? id : topId();
    for (const [rowId, entry] of rows) entry.item.tabIndex = rowId === next ? 0 : -1;
    focusId = next;
    if (focus) { rows.get(next)?.item.focus({preventScroll: true}); reveal(next, {open: false}); }
  }

  // Scroll a row into the list's view, opening its folded branches first (never the whole-tree fold).
  function reveal(id, {open = true} = {}) {
    const entry = rows.get(id);
    if (!entry || !model) return;
    if (open) for (const ancestor of ancestorIds(model.assembly, id, topId())) if (!isOpen(ancestor)) setOpen(ancestor, true);
    if (id === topId() || list.hidden || entry.item.closest('[hidden]')) return;
    // Clear of the fade: with more rows below, the last row's height fades out, so a revealed row stops one row above it.
    const listRect = list.getBoundingClientRect(), rowRect = entry.row.getBoundingClientRect();
    const fade = list.scrollHeight - list.clientHeight - list.scrollTop > 1 ? TREE_ROW_PX : 0;
    if (rowRect.top < listRect.top) list.scrollTop -= listRect.top - rowRect.top;
    else if (rowRect.bottom > listRect.bottom - fade) list.scrollTop += rowRect.bottom - (listRect.bottom - fade);
    syncMore();
  }

  function entryFrom(target) {
    const item = target?.closest?.('.x-tree-item');
    return item && root.contains(item) ? rows.get(item.dataset.componentId) || null : null;
  }

  root.addEventListener('click', event => {
    const entry = entryFrom(event.target);
    if (!entry) return;
    if (event.target.closest('.x-tree-eye')) {
      event.stopPropagation();
      onVisibility(entry.node.id, eyeAction(entry.state).visible);
      return;
    }
    if (event.target.closest('.x-tree-chev[data-toggle]')) {
      event.stopPropagation();
      setOpen(entry.node.id, !isOpen(entry.node.id));
      return;
    }
    setFocus(entry.node.id, {focus: false});
    onSelect(entry.node.id, {toggle: event.shiftKey || event.metaKey || event.ctrlKey});
  });
  root.addEventListener('contextmenu', event => {
    const entry = entryFrom(event.target);
    if (!entry) return;
    event.preventDefault();
    event.stopPropagation();
    setFocus(entry.node.id, {focus: false});
    onMenu(entry.node.id, {row: entry.row.getBoundingClientRect(), tree: root.getBoundingClientRect(), focusTarget: entry.item});
  });
  // Hover previews the part on the model (main.js shows only its shown parts, so a hidden row previews nothing). While the
  // list scrolls the preview holds, and once it is quiet the row then under the pointer previews once.
  function hoverTo(id) {
    if (id === hoverId) return;
    hoverId = id;
    onPreview(id);
    previewChanges++;
  }
  const scrolling = () => performance.now() - lastScrollAt < TREE_SCROLL_QUIET_MS;
  root.addEventListener('pointermove', event => { pointerAt = {x: event.clientX, y: event.clientY}; }, {passive: true});
  root.addEventListener('pointerover', event => {
    pointerAt = {x: event.clientX, y: event.clientY};
    if (scrolling()) return;
    hoverTo(entryFrom(event.target)?.node.id ?? null);
  });
  root.addEventListener('pointerleave', () => { pointerAt = null; clearTimeout(quietTimer); hoverTo(null); });
  function scrolled() {
    lastScrollAt = performance.now();
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (!pointerAt) return;
      const under = document.elementFromPoint(pointerAt.x, pointerAt.y);
      hoverTo(root.contains(under) ? entryFrom(under)?.node.id ?? null : null);
    }, TREE_SCROLL_QUIET_MS);
  }
  list.addEventListener('wheel', scrolled, {passive: true});
  list.addEventListener('scroll', () => { scrolled(); syncMore(); }, {passive: true});
  root.addEventListener('keydown', event => {
    const entry = entryFrom(event.target);
    if (!entry || event.target !== entry.item || event.altKey || event.ctrlKey || event.metaKey) return;
    const shown = shownRows();
    const index = shown.indexOf(entry);
    const id = entry.node.id;
    let handled = true;
    if (event.key === 'ArrowDown') setFocus(shown[Math.min(shown.length - 1, index + 1)]?.node.id);
    else if (event.key === 'ArrowUp') setFocus(shown[Math.max(0, index - 1)]?.node.id);
    else if (event.key === 'Home') setFocus(shown[0]?.node.id);
    else if (event.key === 'End') setFocus(shown.at(-1)?.node.id);
    else if (event.key === 'ArrowRight') {
      if (entry.node.children.length && !isOpen(id)) setOpen(id, true);
      else if (entry.node.children.length) setFocus(shown[index + 1]?.node.id);
    } else if (event.key === 'ArrowLeft') {
      if (entry.node.children.length && isOpen(id)) setOpen(id, false);
      else if (id !== topId()) setFocus(entry.node.parentId && rows.has(entry.node.parentId) ? entry.node.parentId : topId());
    } else if (event.key === 'Enter' || event.key === ' ') onSelect(id, {toggle: event.shiftKey});
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      onMenu(id, {row: entry.row.getBoundingClientRect(), tree: root.getBoundingClientRect(), focusTarget: entry.item});
    } else handled = false;
    // The tree's own keys stop here, so the arrows do not also turn the model; letter keys (Y, Shift+I) still reach it.
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  });
  win.addEventListener('resize', syncMore);
  // Narrowing to a phone folds the tree once (V3); widening leaves it as the person left it.
  phone?.addEventListener?.('change', () => { if (phone.matches && model?.top.node.children.length && !folded()) setOpen(topId(), false); });
  // Names are cut to their room again when the tree's width changes, or once the web font has loaded.
  // The list is observed too: a classic scrollbar takes its width when a branch opens (recheck N1).
  // Card 2.33: the viewer's observer (viewerTimers), disconnected at dispose.
  const Observer = viewerTimers(win).ResizeObserver;
  if (typeof Observer === 'function') { const watch = new Observer(() => fitNames()); watch.observe(root); watch.observe(list); }
  const refit = () => { fitNames.force = true; fitNames(); };
  doc.fonts?.ready?.then(refit);
  doc.fonts?.addEventListener?.('loadingdone', refit);

  // A long name with an occurrence is cut in text, not by CSS, so the "…" sits right before the count (V4: an ellipsis
  // stops at a glyph edge and its box keeps the rest of its width, leaving a gap). The room is the label's width, which
  // follows from the list's inner width (without its scrollbar, recheck N1) and the row's depth; text is measured with the
  // label's own font on a canvas.
  let measureContext = null;
  let fittedWidth = 0;
  function fitNames() {
    if (!model || root.hidden) return;
    const width = list.clientWidth;
    if (!width || width === fittedWidth && !fitNames.force) return;
    fitNames.force = false;
    fittedWidth = width;
    const sample = [...rows.values()].find(entry => entry.occurrence && entry.depth > 0);
    if (!sample) return;
    const style = getComputedStyle(sample.label);
    measureContext ||= document.createElement('canvas').getContext('2d');
    if (!measureContext) return;
    measureContext.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const measure = text => measureContext.measureText(text).width;
    const rowStyle = getComputedStyle(sample.row);
    const gap = parseFloat(rowStyle.columnGap) || 6, right = parseFloat(rowStyle.paddingRight) || 6;
    // The chevron (12) and the eye (20) keep their room even when unseen (tree.css); the row may be folded away, unmeasured.
    const fixed = 12 + 20 + 2 * gap + right;
    for (const entry of rows.values()) {
      if (!entry.occurrence) continue;
      const room = width - (4 + entry.depth * TREE_INDENT_PX) - fixed - measure(` ${entry.occurrence}`) - 1;
      entry.nameSpan.textContent = fitText(entry.name, room, measure);
    }
  }

  function paint(entry) {
    const {state} = entry;
    if (entry.item.dataset.state !== state) entry.item.dataset.state = state;
    const name = entry.label.title;
    const {verb} = eyeAction(state);
    const text = `${verb} ${name}`;
    if (entry.eye.getAttribute('aria-label') !== text) { entry.eye.setAttribute('aria-label', text); entry.eye.title = text; }
  }

  return {
    element: root,
    // A new model: the rows are built again, the top level open (folded on a phone), nothing selected.
    setModel({assembly, modelName = ''} = {}) {
      rows = new Map();
      selected = [];
      hoverId = null;
      top.replaceChildren();
      list.replaceChildren();
      const head = treeTop(assembly, modelName);
      model = head ? {assembly, top: head, labels: treeLabels(assembly, head)} : null;
      root.hidden = !model;
      if (!model) return;
      root.dataset.single = String(!head.node.children.length);
      root.setAttribute('role', 'tree');
      root.setAttribute('aria-label', 'Parts');
      const topItem = buildRow(head.node, 0);
      // The top line's rows scroll under it, in a list of their own that the top line owns.
      if (head.node.children.length) topItem.setAttribute('aria-owns', list.id);
      top.append(topItem);
      for (const child of head.node.children) list.append(buildRow(child, 1));
      list.hidden = true;
      root.dataset.folded = 'true';
      if (head.node.children.length) setOpen(head.node.id, !phone?.matches && startsOpen() !== false, {quiet: true});
      list.scrollTop = 0;
      setFocus(head.node.id, {focus: false});
      syncMore();
      fitNames.force = true;
      fitNames();
    },
    // The lab's state: the selected components (the model's selection), each part's visibility and whether Isolate is
    // on. A newly selected row is revealed, so the tree follows a pick on the model.
    sync({selected: next = [], visibility = new Map(), isolated = false} = {}) {
      if (!model) return;
      const started = performance.now();
      const chosen = new Set(next);
      for (const entry of rows.values()) {
        entry.state = rowVisibility(entry.node.partIds, visibility);
        const on = chosen.has(entry.node.id);
        if ((entry.item.getAttribute('aria-selected') === 'true') !== on) entry.item.setAttribute('aria-selected', String(on));
        paint(entry);
      }
      if (root.dataset.isolated !== String(Boolean(isolated))) root.dataset.isolated = String(Boolean(isolated));
      const added = next.filter(id => !selected.includes(id) && rows.has(id));
      selected = next.slice();
      if (added.length) {
        reveal(added.at(-1));
        if (!root.contains(document.activeElement)) setFocus(added.at(-1), {focus: false});
      }
      syncMore();
      lastSyncMs = performance.now() - started;
    },
    // For checks, read only.
    get state() {
      return {
        top: model ? {id: topId(), name: model.top.name, single: !model.top.node.children.length} : null,
        folded: folded(), rows: rows.size, shownRows: model ? shownRows().length : 0, selected: selected.slice(), focusId, hoverId,
        more: root.dataset.more === 'true', lastSyncMs, previewChanges,
      };
    },
    // Card L21 (port 2.11): Reset to defaults puts the whole-tree fold back to the lab's default (open; folded on a phone).
    setTreeOpen(open) { if (model?.top.node.children.length) setOpen(topId(), Boolean(open) && !phone?.matches, {quiet: true}); },
    // The row under the pointer (its part may be hidden), or null.
    get hoverId() { return hoverId; },
    rowElement: id => rows.get(id)?.item || null,
  };
}
