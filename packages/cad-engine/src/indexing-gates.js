// What waits for the index while a view is on screen (attach-cad-index-after-view, design Decisions 6 and 7; contracts
// Part C, C7): the viewer's actions, right-click menu items and tool-row panels, each by the key of its label in
// indexing-reasons.js (INDEXING_TOOLS). main.js reads the three maps through one flag: an action here says its reason and
// does nothing (runLabAction), a menu item here is drawn dimmed with it (showMenu), and a panel here does not open
// (row.js). Internal: no package path leads to this module, so the engine's action and menu ids are never published.
// Pure.

// Action ids (main.js LAB_ACTIONS; their buttons and keys are lab-keymap.js ACTION_BUTTONS and LAB_SHORTCUTS).
export const INDEXING_ACTIONS = Object.freeze({
  // Measure (M), and Keep on its card (K).
  measure: 'measure',
  keep: 'measure',
  // Snap's main half (Shift+S).
  'snap-toggle': 'snapping',
  // Place Pin (C; also commands.pins.startPlace).
  comment: 'placePin',
  gdt: 'gdt',
  annotate: 'annotate',
  // Normal to (N; the pill's, the view pill's and the view sheet's).
  'normal-to': 'normalTo',
  properties: 'properties',
  // The Annotations list (Shift+G), and stepping through pins (] and [; also commands.pins.next and prev).
  'annotations-list': 'annotations',
  'next-pin': 'pins',
  'previous-pin': 'pins',
});

// Right-click menu item ids (context-menus.js geometryMenuItems and groundMenuItems; tree.js treeMenuItems).
export const INDEXING_MENU_ITEMS = Object.freeze({
  measure: 'measure',
  comment: 'placePin',
  'normal-to': 'normalTo',
  properties: 'properties',
});

// Tool-row dropdown keys (row.js PANEL_IDS): the Measure menu (the pill's chevron), the Snap menu, the Annotate and GD&T
// dropdowns, Properties and the Annotations list.
export const INDEXING_PANELS = Object.freeze({
  measure: 'measure',
  snap: 'snapping',
  annotate: 'annotate',
  gdt: 'gdt',
  properties: 'properties',
  annots: 'annotations',
});
