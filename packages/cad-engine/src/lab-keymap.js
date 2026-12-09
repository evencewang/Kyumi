import {anyArmed} from './armed-tools.js';
import {escapeFocusKind} from './escape-priority.js';

// The lab's keyboard map: the Onshape-based set Jimmy locked on 24 Sep 2026 (BEHAVIOUR section 9, DECISIONS
// "Shortcut set locked"). The same keys on Mac and Windows; only Undo, Redo and Full screen (card 2.60) use ⌘ on a Mac
// and Ctrl on Windows. No Ctrl or ⌘ with digits, no Ctrl+arrows, no Ctrl+Tab chords, no F-keys and no ⌘Y: browsers and the OS
// own those. three-cad-viewer's own keys are all off (viewer-keymap.js). Every shortcut resolves to an action id;
// main.js runs the same function for the action as its button does, so a key and its button share one code path
// and one Undo entry.

// Buttons whose click runs an action. main.js binds each of these to runLabAction(action). Isolate, Hide and Show all lost
// their buttons with the Model panel (card U2): their keys, the menus and the parts tree's rows run them.
// Card UX2: Measure lives only in the pill; Display and Properties are the row's icons; Snap's main half, Normal to and the
// keyboard shortcuts button (the pill) run their actions too.
export const ACTION_BUTTONS = Object.freeze({
  measure: '#pill-measure',
  // Card U3: the pill's Place Pin is the Comment button (the canvas row has no Comment).
  comment: '#pill-place',
  section: '#tool-section',
  explode: '#tool-explode',
  'snap-toggle': '#tool-snap',
  appearance: '#tool-display',
  properties: '#tool-properties',
  'normal-to': '#pill-normal',
  undo: '#undo',
  redo: '#redo',
  'shortcut-sheet': '#pill-keys',
  // Card UX5 (1C): the side card head's panel glyph collapses the card (I does the same); the rail and the phone's Issues
  // button open it (frame.js).
  'side-card': '#side-card-collapse',
  // Card UX3: the view pill (view-pill.js) holds every view command; its Normal to runs 'normal-to' too, whose home stays
  // the bottom pill's button. Space runs nothing.
  'view-front': '#view-front',
  'view-rear': '#view-back',
  'view-top': '#view-top',
  'view-bottom': '#view-bottom',
  'view-left': '#view-left',
  'view-right': '#view-right',
  'view-default': '#view-default',
  fit: '#view-fit',
  'zoom-selected': '#view-fit-selected',
  'reset-inspection': '#view-reset',
  fullscreen: '#view-fullscreen',
  projection: '#view-projection',
  'see-through': '#view-see-through',
  'zoom-in': '#view-zoom-in',
  'zoom-out': '#view-zoom-out',
  // GT1a: the Annotations list icon.
  'annotations-list': '#tool-annots',
  // Card 2.54: the Annotate and GD&T splits' main halves (their keys A and G). Keep is not here: its click is the Measure
  // card's own (measure-card.js on.keep), and a second binding would keep then unkeep on one click.
  annotate: '#tool-annotate',
  gdt: '#tool-gdt',
});

// Shift+1 to Shift+7, matched by physical key (event.code Digit1..7) so every keyboard layout works. Card UX3 (5A): Shift+7
// is Default, the iso view fitted to the model (action view-default); view-iso is gone.
export const STANDARD_VIEW_KEYS = Object.freeze({1: 'front', 2: 'rear', 3: 'left', 4: 'right', 5: 'top', 6: 'bottom', 7: 'default'});
const ARROWS = Object.freeze({ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down'});

// The whole map as canonical chords: [Ctrl+][Cmd+][Alt+][Shift+]Key, where Key is an upper-case letter, DigitN,
// an arrow key name, Space, Tab, "?", "]" or "[". `repeat` lets a held key repeat (navigation only). `platform` limits a
// chord to 'mac' or 'windows'.
// Card UX5 (20A): every entry also carries the shortcuts overlay's `group` and `label`; entries that share one row there
// (the four arrows, the three pans, the digit views, Zoom in and out, Windows' two Redo chords) share a `row` key (the
// action when none is given). SHORTCUT_LAYOUT orders the rows; shortcutGroups builds the overlay from both.
const VIEW_ROW = Object.freeze({1: 'views-front', 2: 'views-front', 3: 'views-front', 4: 'views-right', 5: 'views-right', 6: 'views-right', 7: 'view-default'});
const VIEW_LABEL = Object.freeze({'views-front': 'Front, Back, Left', 'views-right': 'Right, Top, Bottom', 'view-default': 'Default view'});
export const LAB_SHORTCUTS = Object.freeze([
  ...Object.entries(ARROWS).flatMap(([key, direction]) => [
    {chord: key, action: 'rotate-15', arg: direction, repeat: true, group: 'Move the view', label: 'Turn 15°'},
    {chord: `Shift+${key}`, action: 'rotate-90', arg: direction, group: 'Move the view', label: 'Turn 90°'},
    {chord: `Ctrl+Shift+${key}`, action: 'pan', arg: direction, repeat: true, group: 'Move the view', label: 'Pan'},
  ]),
  {chord: 'Shift+Z', action: 'zoom-in', repeat: true, group: 'View', label: 'Zoom in, out', row: 'zoom'},
  {chord: 'Z', action: 'zoom-out', repeat: true, group: 'View', label: 'Zoom in, out', row: 'zoom'},
  {chord: 'F', action: 'fit', group: 'View', label: 'Fit all'},
  // "Fit selected", as UX3's view pill names it.
  {chord: 'Shift+F', action: 'zoom-selected', group: 'View', label: 'Fit selected'},
  ...Object.entries(STANDARD_VIEW_KEYS).map(([digit, view]) => ({chord: `Shift+Digit${digit}`, action: `view-${view}`, arg: view, group: 'View',
    label: VIEW_LABEL[VIEW_ROW[digit]], row: VIEW_ROW[digit]})),
  {chord: 'N', action: 'normal-to', group: 'View', label: 'Normal to'},
  // Card 2.60 (batch-2 MC 1B, R3 6b B; B9-4): the lab's full screen mode, ⌘⇧F on a Mac and Ctrl+Shift+F on Windows, as Undo
  // and Redo take a platform each; one sheet row (SHORTCUT_LAYOUT, last in View). In a text field it does nothing, as
  // every chord (resolveShortcut); main.js calls preventDefault() once it resolves.
  {chord: 'Cmd+Shift+F', action: 'fullscreen', platform: 'mac', group: 'View', label: 'Full screen', row: 'fullscreen'},
  {chord: 'Ctrl+Shift+F', action: 'fullscreen', platform: 'windows', group: 'View', label: 'Full screen', row: 'fullscreen'},
  // B9-5, the ⌃⇧F fallback: Firefox on a Mac binds ⌘⇧F to its own full screen (and Chrome to its toolbar in full screen), so
  // ⌃⇧F also works on a Mac, under the same row; the sheet and the tooltip show ⌘⇧F only (the row's first chord).
  {chord: 'Ctrl+Shift+F', action: 'fullscreen', platform: 'mac', group: 'View', label: 'Full screen', row: 'fullscreen'},
  {chord: 'V', action: 'select-tool', group: 'Select', label: 'Select'},
  {chord: 'Shift+C', action: 'mode-component', group: 'Select', label: 'Component'},
  {chord: 'X', action: 'mode-face', group: 'Select', label: 'Face'},
  {chord: 'E', action: 'mode-edge', group: 'Select', label: 'Edge'},
  {chord: 'Shift+V', action: 'mode-vertex', group: 'Select', label: 'Vertex'},
  {chord: 'Y', action: 'hide-pointer-or-selection', group: 'Show and hide', label: 'Hide'},
  {chord: 'Shift+Y', action: 'show-all', group: 'Show and hide', label: 'Show all'},
  {chord: 'Tab', action: 'hide-under-pointer', pointerAlias: true, group: 'Show and hide', label: 'Hide under pointer'},
  {chord: 'Shift+Tab', action: 'show-under-pointer', pointerAlias: true, group: 'Show and hide', label: 'Show under pointer'},
  {chord: 'Shift+I', action: 'isolate', group: 'Show and hide', label: 'Isolate'},
  {chord: 'T', action: 'see-through', group: 'Show and hide', label: 'See-through'},
  // Card UX4 (15B, 23A): per-part opacity on the selection, beside T's global see-through (BEHAVIOUR 9 addition).
  {chord: 'Shift+T', action: 'make-transparent', group: 'Show and hide', label: 'Make transparent'},
  {chord: 'M', action: 'measure', group: 'Tools', label: 'Measure'},
  // Card 2.54 (batch-1 F1, R1 1, R2 1A; the row words are call 30, PK3 provisional): K keeps the live measurement (the
  // Measure card's Keep), A arms Annotate, G arms the GD&T split's current type; Display moved from A to D.
  {chord: 'K', action: 'keep', group: 'Tools', label: 'Keep measurement'},
  {chord: 'C', action: 'comment', group: 'Tools', label: 'Place Pin'},
  {chord: 'S', action: 'section', group: 'Tools', label: 'Section'},
  {chord: 'Shift+E', action: 'explode', group: 'Tools', label: 'Explode'},
  {chord: 'A', action: 'annotate', group: 'Tools', label: 'Annotate'},
  {chord: 'G', action: 'gdt', group: 'Tools', label: 'GD&T'},
  {chord: 'P', action: 'properties', group: 'Tools', label: 'Properties'},
  {chord: 'D', action: 'appearance', group: 'Tools', label: 'Display'},
  {chord: 'Shift+S', action: 'snap-toggle', group: 'Tools', label: 'Snap on or off'},
  {chord: 'Cmd+Z', action: 'undo', platform: 'mac', group: 'Pins and edit', label: 'Undo'},
  {chord: 'Cmd+Shift+Z', action: 'redo', platform: 'mac', group: 'Pins and edit', label: 'Redo'},
  {chord: 'Ctrl+Z', action: 'undo', platform: 'windows', group: 'Pins and edit', label: 'Undo'},
  {chord: 'Ctrl+Y', action: 'redo', platform: 'windows', group: 'Pins and edit', label: 'Redo'},
  {chord: 'Ctrl+Shift+Z', action: 'redo', platform: 'windows', group: 'Pins and edit', label: 'Redo'},
  {chord: '?', action: 'shortcut-sheet', group: 'Pins and edit', label: 'This list'},
  // Card PN1 (DECISIONS "Final alignment round" 1A, gap 20): next and previous pin. N stays Normal to.
  {chord: ']', action: 'next-pin', group: 'Pins and edit', label: 'Next pin'},
  {chord: '[', action: 'previous-pin', group: 'Pins and edit', label: 'Previous pin'},
  // Card UX5 (clickable review round 1C, the coordinator's pick): I opens or collapses the side card; Shift+I stays Isolate.
  {chord: 'I', action: 'side-card', group: 'Pins and edit', label: 'Side card, open or collapse'},
  // GT1a: Shift+G opens or closes the Annotations list window.
  {chord: 'Shift+G', action: 'annotations-list', group: 'Pins and edit', label: 'Annotations list'},
]);

// Card 2.54 (batch-1 R4 2B, R4 3B, R6 7A, call 29): A and G from the keyboard only arm, and only when no other tool is on.
// A does nothing while Annotate is on; G does nothing while GD&T is placing or a bar is open (Enter's Done finishes them,
// 2.48). Either does nothing while Measure, Place Pin (armed, a draft or a spot move), a callout's Move anchor, Annotate (for
// G), GD&T or an open bar (for A) is on. Section, a Section face pick, Explode and the panels do not block. `tools` is
// main.js's armedTools() reading; `placeDraft` a pin draft open; `gdtBar` a GD&T bar open (a new item's, an edit's or a frame
// kept aside). The buttons keep their own toggling: this is for `source === 'key'` only.
export const ARMING_KEYS = Object.freeze({annotate: 'annotate', gdt: 'gdt'});
export function armingKeyBlocked(action, {tools = {}, placeDraft = false, gdtBar = false} = {}) {
  const self = Object.hasOwn(ARMING_KEYS, action) ? ARMING_KEYS[action] : null;
  if (!self) return false;
  if (tools[self] || gdtBar || placeDraft) return true;
  return anyArmed(tools, {except: [self, 'sectionPick']});
}

// Keys held back for features that are not built yet: they do nothing today. T (see-through) arrived with card F2b.
export const RESERVED_KEYS = Object.freeze([]);

const tables = {};
function tableFor(isMac) {
  const platform = isMac ? 'mac' : 'windows';
  if (!tables[platform]) tables[platform] = new Map(LAB_SHORTCUTS.filter(entry => !entry.platform || entry.platform === platform).map(entry => [entry.chord, entry]));
  return tables[platform];
}
export const shortcutTable = isMac => new Map(tableFor(isMac));
// Card 2.67 (R5-3): the chord the table binds to an action ('appearance' is D), for a key hint that names its action
// (a menu's foot, `data-keys-action`), so a hint cannot drift from the key again; null when no key runs it.
export const chordForAction = (action, isMac = false) => [...tableFor(isMac).values()].find(entry => entry.action === action)?.chord ?? null;

// The canonical chord for a keydown, or null for a key the lab never binds.
export function chordOf(event) {
  const key = event?.key;
  if (typeof key !== 'string' || !key) return null;
  const ctrl = Boolean(event.ctrlKey), meta = Boolean(event.metaKey), alt = Boolean(event.altKey), shift = Boolean(event.shiftKey);
  // "?" is matched as typed: it needs Shift on some layouts and not on others.
  if (key === '?') return ctrl || meta || alt ? null : '?';
  // ] and [ as typed (event.key), with no modifier at all (card PN1). Port 2.16e (R4-8A fix 5; keys spec "`]` and `[`
  // SHALL also work on keyboards that need AltGr for them"): on a layout where the bracket takes AltGr (Windows reports it
  // as Ctrl+Alt, Linux as AltGraph) or Option (a Mac layout's AltGr), the typed bracket counts too, Shift or not. Cmd, and
  // Ctrl without Alt, stay the browser's (Cmd+[ is Back).
  if (key === ']' || key === '[') {
    if (!ctrl && !meta && !alt && !shift) return key;
    const altGraph = Boolean(event.getModifierState?.('AltGraph')) || (ctrl && alt);
    return !meta && (altGraph || (alt && !ctrl)) ? key : null;
  }
  let name = null;
  if (/^Digit[0-9]$/.test(event.code || '')) name = event.code;
  else if (key in ARROWS) name = key;
  else if (key === ' ' || key === 'Spacebar') name = 'Space';
  else if (key === 'Tab') name = 'Tab';
  else if (key.length === 1 && /[a-z]/i.test(key)) name = key.toUpperCase();
  else if (/^F[0-9]{1,2}$/.test(key)) name = key;
  if (!name) return null;
  return `${ctrl ? 'Ctrl+' : ''}${meta ? 'Cmd+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${name}`;
}

// A menu or any menu row (menuitem, menuitemradio, menuitemcheckbox: UX1-UX2 code review, Major 1).
const isMenuRole = role => role === 'menu' || String(role || '').startsWith('menuitem');

// A focused control: Tab then moves focus as usual, never hides.
export function isControl(target) {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = String(target.tagName || '').toUpperCase();
  const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') : null;
  return ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A', 'SUMMARY'].includes(tag) || isMenuRole(role);
}

// What the focused element does natively with a key, so the lab does not take it away. Text entry keeps every
// key (escapeFocusKind). A select keeps letters (type-ahead), Space and arrows; a range, radio or menu item keeps
// arrows; a button, checkbox, summary or link keeps Space unless the pointer is over the model (so a toolbar
// button left focused after a click is not pressed again). A chord with Ctrl or Cmd is never the control's own
// key, so a focused control never blocks Undo, Redo or keyboard pan.
// Card 2.23 (the 4.5a review, rung 2): `panel` (the host's keyScope answered 'panel': focus is in its issue panel), where
// an ARIA radio (the bucket tabs, role="radio" buttons) keeps its arrows as the lab's own radios do, so ↑ and ↓ on a tab
// never turn the model (Space stays as for any button). The lab's own controls are unchanged (the lab page is 'viewer').
export function focusKeepsKey(target, key, {ctrlKey = false, metaKey = false, pointerOverModel = false, panel = false} = {}) {
  if (!target) return false;
  if (escapeFocusKind(target) === 'text-entry') return true;
  if (ctrlKey || metaKey) return false;
  const tag = String(target.tagName || '').toUpperCase();
  const type = String(target.type || '').toLowerCase();
  const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') : null;
  const arrow = key in ARROWS;
  // A dropdown marked data-lab-shortcuts (Selection Mode) keeps only its arrows and Space; letters stay shortcuts.
  const labShortcuts = typeof target.getAttribute === 'function' && target.getAttribute('data-lab-shortcuts') !== null;
  if (tag === 'SELECT') return arrow || key === ' ' || (key.length === 1 && !labShortcuts);
  if (isMenuRole(role)) return arrow || key === ' ' || key === 'Enter';
  if (tag === 'INPUT' && (type === 'range' || type === 'radio')) return arrow || key === ' ';
  if (panel && role === 'radio' && arrow) return true;
  if (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A' || (tag === 'INPUT' && (type === 'checkbox' || type === 'button' || type === 'color'))) return key === ' ' && !pointerOverModel;
  return false;
}

// Resolve a keydown to {action, arg?} or null. Tab and Shift+Tab act only while the pointer is over the model, no
// control has focus, and there is a part (a hidden one for Shift+Tab) under the pointer: `partUnderPointer()` and
// `hiddenPartUnderPointer()` return a part id or null. Otherwise Tab moves focus normally.
// Card 2.23 (L44): `keyScope`, the host's answer for this key ('viewer', 'panel' or 'none'); 'none' resolves nothing.
export function resolveShortcut(event, {pointerOverModel = false, isMac = false, partUnderPointer = () => null, hiddenPartUnderPointer = () => null, keyScope = 'viewer'} = {}) {
  if (!event || event.defaultPrevented || event.isComposing || keyScope === 'none') return null;
  if (escapeFocusKind(event.target) === 'text-entry') return null;
  const chord = chordOf(event);
  const entry = chord ? tableFor(isMac).get(chord) : null;
  if (!entry) return null;
  if (event.repeat && !entry.repeat) return null;
  if (entry.pointerAlias) {
    if (!pointerOverModel || isControl(event.target)) return null;
    const partId = entry.action === 'show-under-pointer' ? hiddenPartUnderPointer() : partUnderPointer();
    return partId ? {action: entry.action, arg: partId} : null;
  }
  if (focusKeepsKey(event.target, event.key, {ctrlKey: event.ctrlKey, metaKey: event.metaKey, pointerOverModel, panel: keyScope === 'panel'})) return null;
  return entry.arg === undefined ? {action: entry.action} : {action: entry.action, arg: entry.arg};
}

// Card 2.60 fix round: an auto-repeat of a bound chord with ⌘ or Ctrl that resolveShortcut leaves (the entry does not repeat).
// main.js prevents its default, so a held ⌘⇧F runs the mode once and never reaches the browser's own ⌘⇧F. A text field, an
// input method composing and an event already handled keep theirs.
export function heldChordRepeat(event, {isMac = false} = {}) {
  if (!event?.repeat || event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey)) return false;
  if (escapeFocusKind(event.target) === 'text-entry') return false;
  const chord = chordOf(event);
  return Boolean(chord && tableFor(isMac).has(chord));
}

// Card UX5 (O1, 20A): the shortcuts overlay, built from LAB_SHORTCUTS so a later key cannot be left out. The six groups in
// order, each with its A3 glyph (row-glyphs.js, drawn at 9 px) and its rows in order: a row key from LAB_SHORTCUTS, or a
// static row for what is not a bound key (Alt held, Escape), or the mouse gestures, which the caller passes in (K1's
// mouse-scheme.js gestureRows(), so NV1's presets change them without touching this). A row whose chords are all shown
// as one keycap each ('each': ← → ↑ ↓, ⇧1 ⇧2 ⇧3, ⇧Z Z) or by its first chord only ('first': ⇧ ←, ⌃ ⇧ ←, Windows' Redo
// Ctrl Y). Space is free (6C) and not listed.
export const SHORTCUT_LAYOUT = Object.freeze([
  // Card 2.54: Keep measurement after Measure, Annotate and GD&T after Explode (the tool row's order), Display on D.
  {name: 'Tools', glyph: 'measure', rows: ['measure', 'keep', 'comment', 'section', 'explode', 'annotate', 'gdt', 'appearance', 'properties',
    'snap-toggle', {label: 'Pause snapping', keys: ['Alt']}]},
  {name: 'Select', glyph: 'auto', rows: ['select-tool', 'mode-component', 'mode-face', 'mode-edge', 'mode-vertex', {label: 'Step back', keys: ['Esc']}]},
  {name: 'Show and hide', glyph: 'hide', rows: ['hide-pointer-or-selection', 'show-all', 'hide-under-pointer', 'show-under-pointer', 'isolate', 'see-through',
    'make-transparent']},
  // Card 2.60 (R1 4C, B9-4): Full screen last, after Zoom in, out; its first chord only (⌘ ⇧ F, Ctrl Shift F).
  {name: 'View', glyph: 'view', rows: ['fit', 'zoom-selected', 'normal-to', 'views-front', 'views-right', {row: 'view-default', caps: 'each'}, 'zoom',
    {row: 'fullscreen', caps: 'first'}]},
  {name: 'Move the view', glyph: 'iso', rows: ['rotate-15', {row: 'rotate-90', caps: 'first'}, {row: 'pan', caps: 'first'}, {gestures: true}]},
  {name: 'Pins and edit', glyph: 'pin', rows: ['side-card', 'next-pin', 'previous-pin', 'annotations-list', 'undo', {row: 'redo', caps: 'first'}, 'shortcut-sheet']},
]);

// The overlay's keycaps for one chord: Mac ⌘ ⇧ ⌥ ⌃, Windows Ctrl Shift Alt; arrows as arrows, DigitN as its digit.
const CAP_NAMES = {mac: {Shift: '⇧', Cmd: '⌘', Alt: '⌥', Ctrl: '⌃'}, windows: {Shift: 'Shift', Cmd: 'Ctrl', Alt: 'Alt', Ctrl: 'Ctrl'}};
const KEY_CAPS = {ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓'};
export function chordCaps(chord, isMac = false) {
  const names = CAP_NAMES[isMac ? 'mac' : 'windows'];
  return String(chord || '').split('+').filter(Boolean).map(part => names[part] || KEY_CAPS[part] || part.replace(/^Digit/, ''));
}

// Card 2.8d (L19, 39 P3A; design D2 `options.extraShortcutGroups`): the host's own groups, drawn after the lab's six in the
// same markup. A group is {name, glyph, rows}; a row is {label, chords} (keys the viewer already binds: their keycaps are
// drawn from the chords, and the lab's row that holds them leaves its group, so every bound chord stays in one row) or
// {label, keys} (a static row: keycaps only, moving nothing, as "Pause snapping"). The app passes ISSUES_SHORTCUT_GROUP.
// Pins board 2, P3A: I, ] and [ move out of "Pins and edit" into "Issues and tasks", in the app's words; C is added as a
// static row, since "Place Pin" keeps C under Tools on the board.
export const ISSUES_SHORTCUT_GROUP = Object.freeze({name: 'Issues and tasks', glyph: 'pin', rows: Object.freeze([
  Object.freeze({label: 'Issues panel, open or collapse', chords: Object.freeze(['I'])}),
  Object.freeze({label: 'Next issue', chords: Object.freeze([']'])}),
  Object.freeze({label: 'Previous issue', chords: Object.freeze(['['])}),
  Object.freeze({label: 'New issue on a pin', keys: Object.freeze(['C'])}),
])});

// One extra group as the sheet draws it, for this system.
function extraGroup(group, isMac) {
  const rows = (Array.isArray(group?.rows) ? group.rows : []).filter(row => typeof row?.label === 'string' && row.label).map(row => {
    const chords = Array.isArray(row.chords) ? row.chords.filter(chord => typeof chord === 'string' && chord) : [];
    const keys = Array.isArray(row.keys) ? row.keys.map(String) : chords.length === 1 ? chordCaps(chords[0], isMac) : chords.map(chord => chordCaps(chord, isMac).join(isMac ? '' : '+'));
    return {label: row.label, keys, chords};
  });
  return {name: String(group?.name || ''), glyph: group?.glyph || '', rows};
}

// [{name, glyph, rows: [{label, keys, chords}]}]: `keys` is the list of keycaps drawn right-aligned (each one .kbd),
// `chords` the bound chords the row stands for (none for a static or gesture row). `gestures` are {label, keys} rows.
// Card 2.8d: `extra` is the host's options.extraShortcutGroups (none on the lab page, whose sheet is unchanged).
export function shortcutGroups(isMac = false, gestures = [], extra = []) {
  const added = (Array.isArray(extra) ? extra : []).map(group => extraGroup(group, isMac)).filter(group => group.name && group.rows.length);
  const taken = new Set(added.flatMap(group => group.rows.flatMap(row => row.chords)));
  const lab = labGroups(isMac, gestures).map(group => ({...group, rows: group.rows.filter(row => !row.chords.length || !row.chords.every(chord => taken.has(chord)))}));
  return [...lab.filter(group => group.rows.length), ...added];
}

function labGroups(isMac, gestures) {
  const platform = isMac ? 'mac' : 'windows';
  const entries = LAB_SHORTCUTS.filter(entry => !entry.platform || entry.platform === platform);
  const rowOf = entry => entry.row || entry.action;
  return SHORTCUT_LAYOUT.map(group => ({name: group.name, glyph: group.glyph, rows: group.rows.flatMap(spec => {
    if (spec.gestures) return gestures.map(row => ({label: row.label, keys: [...row.keys], chords: []}));
    // SC1 review (coordinator call): a static row's keys through the lab's keycaps, so Pause snapping reads ⌥ on a Mac, as the
    // Snap menu's "Hold ⌥" (row.js) and the gesture chords; Windows keeps Alt, and Esc stays Esc.
    if (spec.label) return [{label: spec.label, keys: spec.keys.map(key => chordCaps(key, isMac).join('')), chords: []}];
    const key = typeof spec === 'string' ? spec : spec.row;
    const members = entries.filter(entry => rowOf(entry) === key);
    if (!members.length) return [];
    const chords = members.map(entry => entry.chord);
    const keys = spec.caps === 'first' || (chords.length === 1 && spec.caps !== 'each') ? chordCaps(chords[0], isMac) : chords.map(chord => chordCaps(chord, isMac).join(isMac ? '' : '+'));
    return [{label: members[0].label, keys, chords}];
  })}));
}
