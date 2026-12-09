// Card UX5: the keyboard shortcuts overlay O1 (DECISIONS "UI pass 2", group 4 accepted; round 3 2A; gaps round 20A;
// clickable review round 3B). It replaces the "?" table sheet.
//
// - Built from the keymap (lab-keymap.js shortcutGroups, with K1's gesture rows from mouse-scheme.js), so every later key
//   change flows in: six groups in three columns (one under 700 px), C1 headers with their A3 glyph (9 px, on the
//   baseline), keycaps right-aligned.
// - `?` and the pill's keyboard button (#pill-keys) toggle it. It opens with the search empty and nothing focused, no ring
//   (3B): the search takes focus only when clicked, and typing does not start a search.
// - While open only Escape and `?` act (main.js's keydown guard). Escape clears the search first when it has text, then
//   closes (20A); `?` closes unless it is being typed into the search. The × and a press on the scrim close it.
// - It is one surface on K1's close layer (dismiss.js, kind 'overlay'): opening it closes an open dropdown or menu; the
//   scrim press is its outside press. Closing returns focus to what had it before it opened.

import {chordCaps} from './lab-keymap.js';

// Card SC1 (DECISIONS "Shortcuts box long gesture keys SC1"): a gesture key with " + " ("Option + one-finger click-drag",
// "Command + Shift + middle-drag", "Alt + right-drag") is drawn as one chord of keycaps: each modifier its own keycap, then
// the gesture with a capital. On a Mac the modifiers take the keyboard rows' glyphs (lab-keymap.js chordCaps: ⌥ ⌘ ⇧ ⌃), on
// Windows the words (Alt, Ctrl, Shift). The key strings themselves (mouse-scheme.js gestureRows) are not changed; a key
// without " + " (the keyboard rows' caps, "Middle-drag") is null here and drawn as today.
const MODIFIER_NAMES = {Option: 'Alt', Alt: 'Alt', Command: 'Cmd', Cmd: 'Cmd', Ctrl: 'Ctrl', Control: 'Ctrl', Shift: 'Shift'};
export function gestureChordCaps(key, isMac = false) {
  const parts = String(key ?? '').split(' + ');
  if (parts.length < 2 || parts.some(part => !part)) return null;
  const gesture = parts.pop();
  const modifiers = parts.map(word => (MODIFIER_NAMES[word] ? chordCaps(MODIFIER_NAMES[word], isMac)[0] : word));
  return [...modifiers, gesture[0].toUpperCase() + gesture.slice(1)];
}

// Pure: the rows a query leaves, per group ({shown: [[bool per row] per group], groups: [bool per group], any}). The
// query matches the group name and the row label, case-insensitive; an empty query shows everything.
export function filterShortcuts(groups, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const shown = groups.map(group => group.rows.map(row => !q || `${group.name} ${row.label}`.toLowerCase().includes(q)));
  const groupShown = shown.map(rows => rows.some(Boolean));
  return {shown, groups: groupShown, any: groupShown.some(Boolean)};
}

// Card 2.66 (S23): which of `count` columns each group goes in, the groups kept in order (a stack each), so the tallest column
// is as short as it can be; `gap` is the space between two groups in one column. Ties fill the earlier columns first.
export function balanceColumns(heights = [], count = 3, gap = 0) {
  const n = heights.length;
  const sum = (from, to) => heights.slice(from, to).reduce((total, each) => total + each, 0) + Math.max(0, to - from - 1) * gap;
  let best = null;
  const walk = (from, left, cuts) => {
    if (left === 1) {
      const all = [...cuts, n];
      const tallest = Math.max(...all.map((end, index) => sum(index ? all[index - 1] : 0, end)));
      if (!best || tallest < best.tallest) best = {tallest, cuts: all};
      return;
    }
    for (let end = n; end >= from; end -= 1) walk(end, left - 1, [...cuts, end]);
  };
  walk(0, Math.max(1, count), []);
  return heights.map((_, index) => best.cuts.findIndex(end => index < end));
}

// Pure: what a key does while the overlay is open. 'clear' empties the search, 'close' closes the overlay, null leaves the
// key alone (typed into the search, or blocked by main.js's guard). Escape clears first, then closes (20A); `?` closes
// unless the search has focus with text in it (then it is a typed character).
export function overlayKeyAction({key, query = '', searchFocused = false} = {}) {
  if (key === 'Escape') return query ? 'clear' : 'close';
  if (key === '?') return searchFocused && query ? null : 'close';
  return null;
}

// The DOM glue. `scrim` holds the dialog (#shortcut-sheet); `groups()` returns shortcutGroups(isMac, gestureRows());
// `glyph(name, size)` is row-glyphs.js's; `dismiss` is K1's close layer; `onChange(open)` runs after it opens or closes.
// SC1: `isMac` picks the gesture chords' modifier caps. main.js passes its detected system (review m1); left out (tests), it
// is read as main.js reads it (the navigator's platform). Card 2.62 (B9-18): the keyboard rows' caps come drawn from
// `groups()` in the Keyboard setting's names; the gesture rows stay on the system, as the pointer does.
export function createShortcutsOverlay({doc = document, scrim, dialog, groups, glyph = () => '', dismiss = null, opener = null, fallbackFocus = () => null,
  onChange = () => {}, isMac = null}) {
  const search = dialog.querySelector('#shortcut-search');
  const closeButton = dialog.querySelector('#shortcut-sheet-close');
  const columns = dialog.querySelector('#shortcut-columns');
  const none = dialog.querySelector('#shortcut-none');
  let built = null;
  let boxes = [];
  let stacks = [];
  let layer = null;
  let returnFocus = null;

  function build() {
    const list = groups();
    const nav = doc.defaultView?.navigator || {};
    const mac = typeof isMac === 'boolean' ? isMac : /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent || '');
    const cap = text => Object.assign(doc.createElement('kbd'), {className: 'kbd', textContent: text});
    columns.replaceChildren(...list.map(group => {
      const box = doc.createElement('section');
      box.className = 'x-kgrp';
      box.setAttribute('aria-label', group.name);
      const head = doc.createElement('h3');
      head.className = 'x-kgrp-head';
      const mark = doc.createElement('span');
      mark.className = 'x-kgrp-glyph';
      mark.setAttribute('aria-hidden', 'true');
      mark.innerHTML = glyph(group.glyph, 9);
      head.append(mark, doc.createTextNode(group.name));
      box.append(head);
      for (const row of group.rows) {
        const line = doc.createElement('div');
        line.className = 'x-krow';
        const label = doc.createElement('span');
        label.className = 'x-krow-label';
        label.textContent = row.label;
        const keys = doc.createElement('span');
        keys.className = 'x-krow-keys';
        keys.append(...row.keys.map(name => {
          const caps = gestureChordCaps(name, mac);
          if (!caps) return cap(name);
          // SC1: one chord, its keycaps together on one line; a screen reader hears the whole chord in words.
          const chord = doc.createElement('span');
          chord.className = 'x-kchord';
          const words = doc.createElement('span');
          words.className = 'sr-only';
          words.textContent = name;
          chord.append(words, ...caps.map(text => { const each = cap(text); each.setAttribute('aria-hidden', 'true'); return each; }));
          return chord;
        }));
        line.append(label, keys);
        box.append(line);
      }
      return box;
    }));
    built = list;
    // Card 2.66 (S23): the groups go into three column stacks (balanceColumns), not grid rows as tall as their tallest group.
    boxes = [...columns.children];
    stacks = [0, 1, 2].map(() => Object.assign(doc.createElement('div'), {className: 'x-kcol'}));
    stacks[0].append(...boxes);
    columns.replaceChildren(...stacks);
  }

  // Card 2.66 (S23): the shown groups, in order, over the three stacks with the shortest tallest stack; a group's height is
  // its drawn height, or its rows' (24 px each, 25 px for the head) before it is drawn. A hidden group follows the shown one
  // before it, so the page keeps the groups' order; an empty stack hides.
  function balance() {
    const shown = boxes.filter(box => !box.hidden);
    const height = box => box.offsetHeight || 25 + 24 * [...box.querySelectorAll('.x-krow')].filter(line => !line.hidden).length;
    const place = balanceColumns(shown.map(height), stacks.length, 14);
    const lists = stacks.map(() => []);
    let at = 0;
    boxes.forEach(box => {
      if (!box.hidden) at = place[shown.indexOf(box)];
      lists[at].push(box);
    });
    stacks.forEach((stack, index) => { stack.replaceChildren(...lists[index]); stack.hidden = !lists[index].some(box => !box.hidden); });
  }

  function applyFilter() {
    if (!built) return;
    const result = filterShortcuts(built, search.value);
    boxes.forEach((box, index) => {
      box.hidden = !result.groups[index];
      [...box.querySelectorAll('.x-krow')].forEach((line, rowIndex) => { line.hidden = !result.shown[index][rowIndex]; });
    });
    none.hidden = result.any;
    balance();
  }

  function setHidden(hidden) {
    scrim.hidden = hidden;
    dialog.hidden = hidden;
  }

  function open() {
    if (!scrim.hidden) return;
    // Built on every open: the keymap and the gesture rows are read fresh (a later preset or platform change flows in).
    build();
    search.value = '';
    const active = doc.activeElement;
    // Closing gives focus back to what had it (the pill's button, the stage), or to the stage when nothing had it.
    returnFocus = active && active !== doc.body && typeof active.focus === 'function' ? active : fallbackFocus();
    // One surface: whatever dropdown or menu is open closes ('replaced').
    layer = dismiss?.openLayer(dialog, {kind: 'overlay', opener, onClose: ({reason}) => { layer = null; finish(reason); }}) || null;
    setHidden(false);
    // Card 2.66: filtered (and balanced) once drawn, so the groups' drawn heights count.
    applyFilter();
    // 3B: nothing focused, no ring; the search starts only when clicked. (A replaced dropdown may have moved focus.)
    doc.activeElement?.blur?.();
    onChange(true);
  }

  function finish() {
    if (scrim.hidden) return;
    setHidden(true);
    search.value = '';
    const target = returnFocus;
    returnFocus = null;
    if (target?.isConnected !== false) target?.focus?.({preventScroll: true});
    onChange(false);
  }

  function close(reason = 'program') {
    if (scrim.hidden) return;
    if (layer?.open) layer.close(reason);
    else { layer = null; finish(reason); }
  }

  function toggle(want = scrim.hidden) {
    if (want) open(); else close();
  }

  // Escape and `?` while open, before main.js's keydown (its Escape ladder would leave a focused search alone).
  function onKey(event) {
    if (scrim.hidden || event.isComposing) return;
    if (event.key === 'Tab') {
      // A modal dialog keeps focus inside: the search and the ×.
      const stops = [search, closeButton];
      const at = stops.indexOf(doc.activeElement);
      const next = at < 0 ? (event.shiftKey ? stops.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
      stops[next].focus();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const action = overlayKeyAction({key: event.key, query: search.value, searchFocused: doc.activeElement === search});
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'clear') { search.value = ''; applyFilter(); }
    else close('escape');
  }

  search.addEventListener('input', applyFilter);
  closeButton.addEventListener('click', () => close('program'));
  doc.addEventListener('keydown', onKey, true);
  // The scrim press closes through the close layer (it is outside the dialog); without one, directly.
  scrim.addEventListener('pointerdown', event => { if (event.target === scrim && !layer) close('chrome'); });
  // The press on the scrim must not move focus to the page: focus goes back to the opener (the mouse default would blur it).
  scrim.addEventListener('mousedown', event => { if (event.target === scrim) event.preventDefault(); });

  return {
    show: open, close, toggle,
    // Escape's menu rung, should it reach main.js: clear the search first, then close.
    escape() { if (scrim.hidden) return false; if (search.value) { search.value = ''; applyFilter(); } else close('escape'); return true; },
    get isOpen() { return !scrim.hidden; },
    // Card 2.62: an open sheet draws its rows again (a Keyboard setting pushed while it shows); the search and focus stay.
    refresh() { if (scrim.hidden) return; build(); applyFilter(); },
    // For checks: the query and what shows.
    get state() {
      return {open: !scrim.hidden, query: search.value, groups: boxes.filter(box => !box.hidden).map(box => box.getAttribute('aria-label')),
        rows: [...columns.querySelectorAll('.x-krow')].filter(line => !line.hidden && !line.closest('[hidden]')).map(line => line.querySelector('.x-krow-label').textContent),
        empty: !none.hidden};
    },
  };
}
