// The Annotate dropdown's and the drawing bar's pure parts (card AN1, build items 2 and 4; DECISIONS "AN1 annotations on
// pins" B1 D1 with W1 and C1, B2 accepted, B3 H2, "Tooltips approved (A)", builder choice 2). No DOM: the tool lists, the
// eraser rows, the arrow style rows, the session settings (tool, eraser, colour, width, arrow style) and their changes,
// the custom width's reading, the More menu's rows, the tooltips, the bar's state and the one-menu-at-a-time rule. The
// markup and the CSS that draw them come with the shared-file stage (annotate-bar.js, row.js, bottom.css, row.css).
//
// The settings are session memory (Port-facing): never stored; the dropdown and the bar edit the same record.

import {DEFAULT_HEAD, HEAD_KINDS, normalizeColour, WIDTH_MAX, WIDTH_MIN} from './drawings.js';
import {DEFAULT_INK, DEFAULT_WIDTH, INKS, WIDTH_PRESETS} from './drawing-look.js';
import {keycaps} from './row.js';

// The dropdown's Tool grid (R3-1C, B1 with the Dashed line): ten icon buttons, the Eraser in the tenth slot.
export const DROPDOWN_TOOLS = Object.freeze([
  ['select', 'Select'], ['pen', 'Pen'], ['high', 'Highlighter'], ['arrow', 'Arrow'], ['line', 'Line'], ['dash', 'Dashed line'],
  ['box', 'Box'], ['circle', 'Circle'], ['cloud', 'Cloud'], ['erase', 'Eraser'],
].map(([key, name]) => Object.freeze({key, name})));
// The bar's tool menu: the nine tools by name, no Eraser (the Eraser is its own button, B2 TB).
export const BAR_TOOLS = Object.freeze(DROPDOWN_TOOLS.filter(tool => tool.key !== 'erase'));
export const TOOL_KEYS = Object.freeze(BAR_TOOLS.map(tool => tool.key));
// Each tool's glyph in row-glyphs.js (the lab's stroke).
export const TOOL_GLYPHS = Object.freeze({select: 'drawSelect', pen: 'pen', high: 'highlighter', arrow: 'drawArrow', line: 'drawLine', dash: 'drawDash',
  box: 'drawBox', circle: 'drawCircle', cloud: 'drawCloud', erase: 'eraser'});
export const toolName = key => DROPDOWN_TOOLS.find(tool => tool.key === key)?.name || null;

// The Eraser menu (B2) and the dropdown's segmented row: Whole strokes (the default, 7A) | Partial.
export const ERASER_KINDS = Object.freeze([
  Object.freeze({key: 'whole', label: 'Whole strokes', sub: 'Touch to remove'}),
  Object.freeze({key: 'partial', label: 'Partial', sub: 'Pen and highlighter'}),
]);
export const DEFAULT_ERASER = 'whole';

// The Arrow style row (B3 H2): the five heads by name, then the Both ends switch.
export const ARROW_STYLE_LABEL = 'Arrow style';
export const HEAD_ROWS = Object.freeze([['none', 'None'], ['open', 'Open'], ['filled', 'Filled'], ['dot', 'Dot'], ['bar', 'Bar']]
  .map(([key, name]) => Object.freeze({key, name})));
export const BOTH_ENDS_LABEL = 'Both ends';

// The Width row's segmented choice (Thin | Medium | Thick | Custom) and the custom field's words.
export const WIDTH_CHOICES = Object.freeze([...WIDTH_PRESETS.map(preset => preset.name), 'Custom']);
// AW1 (DECISIONS "Custom width hint AW1"): "1-12" fits the 64 px field whole; the error line keeps "Use 1 to 12".
export const WIDTH_PLACEHOLDER = '1-12';
// SC1 review m3: the bar's Custom field also carries the range in words (aria-description), since a voice may read "1-12" as
// "one minus twelve". The field's name (COPY.customWidthField) is shared with the dropdown's width box and stays.
export const WIDTH_DESCRIPTION = 'Width from 1 to 12 px';
export const WIDTH_ERROR = 'Use 1 to 12';
export const widthLabel = width => `${width} px`;

// The picker's starting colour before a custom one exists (the mockup's; the Custom swatch shows the rainbow until then).
export const CUSTOM_START = '#7b3fbf';
export const CUSTOM_RAINBOW = 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)';

// The words the controller shows (TX1 judges them all).
export const COPY = Object.freeze({
  annotate: 'Annotate',
  annotateSettings: 'Annotate settings',
  pickPin: 'Pick a pin to annotate',
  cancel: 'Cancel',
  escKey: 'Esc',
  turnToDraw: 'Turn to pin to draw',
  turnToPin: 'Turn to pin',
  done: 'Done',
  clearAll: 'Clear all drawings on this pin',
  toolbar: 'Drawing',
  hexField: 'Hex colour',
  customWidth: 'Custom width',
  customWidthField: 'Custom width in px',
  custom: 'Custom',
  // Card AE1 (ruling 1): the two splits' chevrons (AE1 review, Nit 2: the Eraser's moved here from the markup).
  toolKind: 'Tool kind',
  eraserKind: 'Eraser kind',
});
// Card AE1 (ruling 1): the tool split's glyph names the tool it returns to: "Tool: Pen".
export const toolLabel = key => `Tool: ${toolName(key) || toolName(DEFAULT_SETTINGS.tool)}`;

// Names-only tooltips ("Tooltips approved (A)"); Undo and Redo name their chord through the lab's keycaps.
export const BAR_TIPS = Object.freeze({tool: 'Tool', eraser: 'Eraser', custom: 'Custom colour', width: 'Line width', head: 'Arrow style',
  undo: 'Undo', redo: 'Redo', more: 'More'});
export const BAR_TIP_KEYS = Object.freeze({undo: 'Cmd+Z', redo: 'Cmd+Shift+Z'});
// "Undo (⌘Z)", "Redo (⌘⇧Z)" on a Mac; "Undo (Ctrl+Z)", "Redo (Ctrl+Shift+Z)" on Windows.
export function barTip(key, isMac = false) {
  const name = BAR_TIPS[key] || null;
  if (!name || !BAR_TIP_KEYS[key]) return name;
  const caps = keycaps(BAR_TIP_KEYS[key], isMac);
  return `${name} (${isMac ? caps.join('') : caps.join('+')})`;
}

// Card 01b (KYU-275): the one reason every control greyed without the right to edit the file shows as its tooltip (the
// list's Edit and Delete, the bars' bins, the item menu's Delete, this menu's Discard and Clear rows).
export const NO_EDIT_RIGHTS = 'Only people who can edit this file can do this';

// "Discard 1 stroke", "Discard 3 strokes" (R4-3A, MA).
export const discardLabel = count => `Discard ${count} stroke${count === 1 ? '' : 's'}`;
// The More menu (B2 MA): Discard n strokes (disabled at 0), Clear all drawings on this pin (disabled with none).
// Compact (coordinator ruling, 27 Sep: the bottom slot narrower than the bar): Undo and Redo move into it first, with their
// keys, as the row's items move into More; their shortcuts keep working.
// Card 01b (KYU-275, 2A): `canEdit` false (no right to edit the file) locks Discard and Clear: greyed with the reason as
// their tooltip (`locked`, aria-disabled, never `disabled`, so the tooltip shows) and doing nothing. Undo and Redo stay.
export function moreRows({sessionCount = 0, pinCount = 0, compact = false, canUndo = false, canRedo = false, isMac = false, canEdit = true} = {}) {
  const keys = key => keycaps(BAR_TIP_KEYS[key], isMac).join(isMac ? '' : '+');
  const locked = canEdit === false;
  const clearing = (row, off) => (locked ? {...row, disabled: false, locked: true, tip: NO_EDIT_RIGHTS} : {...row, disabled: off});
  return [
    ...(compact ? [{key: 'undo', label: BAR_TIPS.undo, keys: keys('undo'), disabled: !canUndo}, {key: 'redo', label: BAR_TIPS.redo, keys: keys('redo'), disabled: !canRedo}] : []),
    clearing({key: 'discard', label: discardLabel(sessionCount)}, !(sessionCount > 0)),
    clearing({key: 'clear', label: COPY.clearAll}, !(pinCount > 0)),
  ];
}

// The custom width field: {state: 'empty' | 'bad' | 'ok', value}. A whole number from 1 to 12, spaces and a trailing "px"
// allowed ("7", "7 px"); anything else is bad and changes nothing.
export function parseCustomWidth(text) {
  const clean = String(text ?? '').trim();
  if (!clean) return {state: 'empty', value: null};
  const match = /^(\d+)\s*(px)?$/i.exec(clean);
  const value = match ? Number(match[1]) : NaN;
  return Number.isInteger(value) && value >= WIDTH_MIN && value <= WIDTH_MAX ? {state: 'ok', value} : {state: 'bad', value: null};
}

// The session settings. `erasing`: the Eraser is on (the bar's Eraser pressed, or Eraser in the grid).
export const DEFAULT_SETTINGS = Object.freeze({tool: 'pen', erasing: false, eraser: DEFAULT_ERASER, colour: DEFAULT_INK, custom: null, customOn: false,
  width: DEFAULT_WIDTH, customWidth: false, head: DEFAULT_HEAD, both: false});

export const currentColour = settings => settings.customOn && settings.custom ? settings.custom : settings.colour;
// The dropdown's Tool grid selection: the Eraser while erasing, else the tool.
export const gridSelection = settings => settings.erasing ? 'erase' : settings.tool;
// The Width row's segment: Custom while a custom width is set, else the preset (Medium when none matches).
export function widthSegment(settings) {
  if (settings.customWidth) return WIDTH_CHOICES.length - 1;
  const index = WIDTH_PRESETS.findIndex(preset => preset.width === settings.width);
  return index >= 0 ? index : WIDTH_PRESETS.findIndex(preset => preset.width === DEFAULT_WIDTH);
}
// The Arrow style row and bar button show only while Arrow is the tool.
export const showsArrowStyle = settings => settings.tool === 'arrow';
// The width sample (W1): the current colour and width, dashed while the Dashed line is the tool.
export const widthSample = settings => ({colour: currentColour(settings), width: settings.width, dashed: settings.tool === 'dash'});

// One change to the settings; the same record comes back when nothing changes.
//   {type: 'tool', tool}           a tool from the bar menu or the grid; 'erase' in the grid turns the Eraser on; a tool
//                                  turns it off (B2: "a click on a tool sets it and leaves eraser mode")
//   {type: 'erase'}                the bar's Eraser button: the Eraser on, in its current kind; pressed again, off, back
//                                  to the last tool (card AE1, ruling 2: the tool never changes while erasing)
//   {type: 'eraser', kind}         a kind from the Eraser menu (the Eraser on) or the dropdown's row (the kind only)
//   {type: 'colour', colour}       an ink disc: the custom colour off
//   {type: 'custom', colour?}      the Custom disc (with the picker's colour when given): the custom colour on
//   {type: 'width', width}         a preset (Thin, Medium, Thick)
//   {type: 'custom-width', width?} the Custom segment, the slider or a valid typed width
//   {type: 'head', head}, {type: 'both', both?}
// Colour, width and arrow style never change `erasing` (DECISIONS "AE1 change", Jimmy): picked while erasing, they are
// remembered for the next stroke, and a width still sizes the eraser.
export function changeSettings(settings, change = {}) {
  const next = {...settings};
  switch (change.type) {
    case 'tool':
      if (change.tool === 'erase') next.erasing = true;
      else if (TOOL_KEYS.includes(change.tool)) { next.tool = change.tool; next.erasing = false; }
      break;
    case 'erase': next.erasing = !settings.erasing; break;
    case 'eraser':
      if (ERASER_KINDS.some(kind => kind.key === change.kind)) {
        next.eraser = change.kind;
        if (change.enter !== false) next.erasing = true;
      }
      break;
    case 'colour': {
      const colour = normalizeColour(change.colour);
      if (colour) { next.colour = colour; next.customOn = false; }
      break;
    }
    case 'custom': {
      const colour = change.colour === undefined ? next.custom || CUSTOM_START : normalizeColour(change.colour);
      if (colour) { next.custom = colour; next.customOn = true; }
      break;
    }
    case 'width':
      if (WIDTH_PRESETS.some(preset => preset.width === change.width)) { next.width = change.width; next.customWidth = false; }
      break;
    case 'custom-width': {
      const width = change.width === undefined ? settings.width : change.width;
      if (Number.isInteger(width) && width >= WIDTH_MIN && width <= WIDTH_MAX) { next.width = width; next.customWidth = true; }
      break;
    }
    case 'head': if (HEAD_KINDS.includes(change.head)) next.head = change.head; break;
    case 'both': next.both = change.both === undefined ? !settings.both : change.both === true; break;
    default: break;
  }
  const same = Object.keys(next).every(key => next[key] === settings[key]);
  return same ? settings : Object.freeze(next);
}

// The bar's state for a session: which buttons read what, which are pressed and which are off.
//   session: {canUndo, canRedo, sessionCount, pinCount}; open: the open bar menu's key or null.
// Card AE1 (ruling 1): the tool button is a split like the Eraser's, and both halves share one pressed state, as the
// Eraser's do: `toolPressed` while drawing or while its menu is open; the glyph's aria-pressed is `drawing`.
export function barState(settings, session = {}, open = null) {
  return {
    tool: settings.tool,
    toolLabel: toolLabel(settings.tool),
    drawing: !settings.erasing,
    toolPressed: !settings.erasing || open === 'tool',
    eraserPressed: settings.erasing || open === 'eraser',
    eraserGlyph: settings.eraser === 'partial' ? 'eraserPart' : 'eraser',
    colour: currentColour(settings),
    inkOn: settings.customOn ? null : settings.colour,
    customOn: Boolean(settings.customOn && settings.custom),
    customFill: settings.custom || CUSTOM_RAINBOW,
    width: widthLabel(settings.width),
    arrowStyle: showsArrowStyle(settings),
    head: settings.head,
    undoDisabled: !session.canUndo,
    redoDisabled: !session.canRedo,
    more: moreRows({...session, compact: Boolean(session.compact)}),
    compact: Boolean(session.compact),
    open,
  };
}

// Compact when the bar at full width is wider than the bottom slot (coordinator ruling, 27 Sep, for 601 to 668 px; PL1:
// those are phone widths now, with no bar, so it serves any narrow slot); it goes back to full width once the full bar fits.
export const barCompact = ({fullWidth = 0, slotWidth = Infinity} = {}) => fullWidth > slotWidth + 0.5;

// The bar's menus, one at a time (B2): the tool, the eraser, the custom colour, the width, the arrow style, More.
export const BAR_MENUS = Object.freeze(['tool', 'eraser', 'colour', 'width', 'head', 'more']);
// Pressing a menu's button opens it, or closes it when it is the open one; another menu's button swaps.
export const toggleMenu = (open, key) => !BAR_MENUS.includes(key) || open === key ? null : key;
// Menu widths from the mockup (px): tool 190, eraser 280, colour 220, width 200, arrow style 220, More 260.
export const MENU_WIDTHS = Object.freeze({tool: 190, eraser: 280, colour: 220, width: 200, head: 220, more: 260});

// The ink discs in the bar and the swatches in the dropdown: the four inks, then Custom.
export const swatches = settings => [
  ...INKS.map(ink => ({key: ink.key, name: ink.name, colour: ink.colour, on: !settings.customOn && settings.colour === ink.colour})),
  {key: 'custom', name: BAR_TIPS.custom, colour: settings.custom || null, on: Boolean(settings.customOn && settings.custom)},
];
