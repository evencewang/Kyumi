// The lab owns the keyboard (ruling 7A, 23 Sep 2026). three-cad-viewer 5.0.7 binds these
// actions to single keys on its focused container (ViewerState.DISPLAY_DEFAULTS.keymap),
// including Escape -> stop, which silently un-explodes the model. Every one is unbound.
// The modifier mappings (shift, ctrl, meta, alt) are mouse modifiers, not shortcuts. Card NV1a: the lab drives the camera
// itself (camera-nav.js) and each press gets its action from mouse-scheme.js buttonsFor, so no modifier may reach the
// viewer's controls (three-cad-viewer's KeyMapper turns a ROTATE drag into a pan on its "shift", locks the turn to one
// axis on "ctrl" and "meta"). All four read an event property that never exists, so they are never down. (K1 had pointed
// logical "shift" at Ctrl for its Ctrl + right drag pan; buttonsFor names that pan now.)
export const NATIVE_VIEWER_ACTIONS = Object.freeze([
  'axes', 'axes0', 'grid', 'gridxy', 'perspective', 'transparent', 'blackedges', 'reset', 'resize',
  'iso', 'front', 'rear', 'top', 'bottom', 'left', 'right', 'explode', 'zscale', 'distance',
  'properties', 'select', 'help', 'play', 'stop', 'tree', 'clip', 'material', 'zebra', 'studio',
]);

// An empty string is never a KeyboardEvent.key, so no key reaches a native action.
export const DEAD_MODIFIER = 'xLabNoModifierKey';
export const LAB_MOUSE_MODIFIERS = Object.freeze({shift: DEAD_MODIFIER, ctrl: DEAD_MODIFIER, meta: DEAD_MODIFIER, alt: DEAD_MODIFIER});
export const LAB_VIEWER_KEYMAP = Object.freeze({...Object.fromEntries(NATIVE_VIEWER_ACTIONS.map(action => [action, ''])), ...LAB_MOUSE_MODIFIERS});
