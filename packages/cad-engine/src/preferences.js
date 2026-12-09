import {DEFAULT_MOUSE_SCHEME, normalizeMouseScheme} from './mouse-scheme.js';
import {DEFAULT_INPUT_DEVICE, normalizeInputDevice} from './input-device.js';
import {DEFAULT_TREE_GROUND, treeGroundOf} from './tree-ground.js';

export const PREFERENCES_KEY = 'kyumi-cad-lab-preferences';
export const SECTION_COLOURS = Object.freeze({
  blue: '#2f6fed',
  green: '#2f8f68',
  red: '#c34b55',
  amber: '#c68022',
  purple: '#7957b8',
});
export const DEFAULT_PREFERENCES = Object.freeze({
  // Card NV1a: the Mouse preset (mouse-scheme.js MOUSE_SCHEMES), Onshape by default.
  mouseScheme: DEFAULT_MOUSE_SCHEME,
  // Card NV1b: the Input row (input-device.js INPUT_DEVICES: Auto, Mouse, Trackpad), Auto by default.
  inputDevice: DEFAULT_INPUT_DEVICE,
  units: 'mm',
  // Card U6: the canvas axis colours (turn 4 1I-b, x-plane): X blue, Y green, Z amber.
  planeColours: Object.freeze({X: 'blue', Y: 'green', Z: 'amber'}),
  precision: 'auto',
  displayMode: 'shaded-with-edges',
  reverseZoom: false,
  // Card UX1: shown as "Zoom towards" (Cursor | Centre; 'fit-target' is Centre). Cursor by default, for zoom in and zoom
  // out alike (DECISIONS "UI pass 2 cards against NV1 and AS1" 1).
  pivotChoice: 'cursor',
  transparentPicking: true,
  // Card UX1 (Settings SR1): Rotate style, Open in and Smooth camera moves (9A: on by default). view-cube-axes: Up axis is
  // no longer a person's setting; Up and Front are the file revision's (commands.orientation, LoadRequest.orientation).
  rotateStyle: 'orbit',
  openIn: 'ortho',
  smoothCamera: true,
  // Card TX1 item 13 (27 Sep rulings 1 and 2): Orbit speed and Zoom speed, a 5-step slider each, stored as the step's
  // index (0 to 4, SPEED_STEPS); the middle is today's speed.
  orbitSpeed: 2,
  zoomSpeed: 2,
  // Card TX1 item 14 (27 Sep ruling 3): how many Measure tags can be kept, 1 to 10 (default 10).
  keptLimit: 10,
  // Card AN1 (R3-8A, V1): Display's Drawings choice, With pin | All | None. A Display choice, not a Settings row, so it
  // stays out of SETTINGS_KEYS and Reset to defaults leaves it alone (as displayMode).
  drawingsShown: 'with-pin',
  // GT1a (G6 DA, card call 7A): Display's GD&T and Callouts rows (Show | Hide) and the GD&T dropdown's Standard. Flat keys
  // outside SETTINGS_KEYS (G6 C: Settings says nothing about annotations). Card L21 (R2-6A): Reset puts the Standard back
  // (a personal setting, PERSON_RECORD_KEYS); the two Display rows are the file's and stay.
  gdtShown: true,
  calloutsShown: true,
  gdtStandard: 'asme',
  // Card 2.61 (batch-2 R1 6A, R3 9A; B9-15): the Measure mode the card last showed by the person's choice, a person setting
  // stored as gdtStandard is (no Settings row, PERSON_RECORD_KEYS; Reset puts back Inspect A/B). The words are the API's
  // (3.11h) and the Measure menu's values.
  measureMode: 'inspect',
  // Card TR1: Display's Tree row (Transparent | Background), Transparent by default (tree-ground.js).
  treeGround: DEFAULT_TREE_GROUND,
  // Card 2.62 (batch-2 R3 6, R4 1A to 4A; B9-1): Settings' Keyboard row (Mac | Windows), 'auto' by default as Input's
  // inputDevice is: the detected system (keyboardIsMac). It picks every key label and the Undo, Redo and Full screen chords;
  // the pointer stays detected (B9-17). A Settings row, so Reset to defaults puts back 'auto'.
  keyboard: 'auto',
  // view-cube-axes G3 (design.md 3): the view cube's Navigation arrows and X, Y, Z arrows (on), and its Size slider's value,
  // -1 to 1 in steps of 0.05 (50% at the left end, 100% in the middle, 150% at the right end; view-cube.js cubeBox).
  // Person settings; Cube Settings (G5) changes them and Reset to defaults puts them back. A host's settings service keeps
  // only the keys it knows (index.d.ts PersonSettings, the API's CadViewerSettingsPatch), so until those carry them a host
  // viewer keeps them for the session.
  cubeArrows: true,
  cubeAxes: true,
  cubeSize: 0,
});
// Card UX1: the rows of the Settings menu, which Reset to defaults puts back (card L21: with the other personal settings,
// PERSON_RECORD_KEYS).
export const SETTINGS_KEYS = Object.freeze(['mouseScheme', 'inputDevice', 'pivotChoice', 'rotateStyle', 'reverseZoom', 'transparentPicking', 'units', 'precision', 'openIn', 'smoothCamera',
  'orbitSpeed', 'zoomSpeed', 'keptLimit', 'keyboard', 'cubeArrows', 'cubeAxes', 'cubeSize']);
// Card TX1 item 13: the five speed steps, Slow to Fast (0.5x to 2x, even steps on a log scale); index 2 is 1x.
export const SPEED_STEPS = Object.freeze([0.5, 0.71, 1, 1.41, 2]);
export const speedFactor = index => SPEED_STEPS[Number.isInteger(index) && index >= 0 && index < SPEED_STEPS.length ? index : 2];
// Card TX1 item 14: Kept tags, 1 to 10.
export const KEPT_LIMIT_MAX = 10;
const keptLimitOf = value => { const limit = Number(value); return Number.isInteger(limit) && limit >= 1 && limit <= KEPT_LIMIT_MAX ? limit : KEPT_LIMIT_MAX; };
// view-cube-axes G3: the cube's Size slider, -1 to 1 on its 0.05 steps; anything else is the middle (100%).
const cubeSizeOf = value => (typeof value === 'number' && Number.isFinite(value) && value >= -1 && value <= 1 ? Math.round(value * 20) / 20 + 0 : 0);
const speedIndex = value => { const index = Number(value); return Number.isInteger(index) && index >= 0 && index < SPEED_STEPS.length ? index : 2; };

export const PRECISIONS = Object.freeze(['auto', '0', '1', '2', '3', '4', '6']);
// Card 2.61: Inspect A/B, Total edge length, Total face area.
export const MEASURE_MODES = Object.freeze(['inspect', 'aggregate_length', 'aggregate_area']);
// Card 2.62 (B9-1): the Keyboard row's three words; 'auto' is the detected system.
export const KEYBOARDS = Object.freeze(['auto', 'mac', 'windows']);
// Card 2.62 (B9-17): the keys a label or chord takes: 'mac' is the Mac's, 'windows' the Windows', 'auto' the detected
// system's (`detectedMac`, main.js's isMac). main.js's macKeys() answers this for the current setting.
export const keyboardIsMac = (keyboard, detectedMac) => (keyboard === 'mac' ? true : keyboard === 'windows' ? false : Boolean(detectedMac));

const validUnits = new Set(['mm', 'cm', 'm', 'in']);
const validColours = new Set(Object.keys(SECTION_COLOURS));

export const displayModeHasEdges = mode => mode !== 'shaded';

export function normalizePreferences(value) {
  const source = value && typeof value === 'object' ? value : {};
  const colours = source.planeColours && typeof source.planeColours === 'object' ? source.planeColours : {};
  return {
    mouseScheme: normalizeMouseScheme(source.mouseScheme),
    inputDevice: normalizeInputDevice(source.inputDevice),
    units: validUnits.has(source.units) ? source.units : DEFAULT_PREFERENCES.units,
    precision: PRECISIONS.includes(String(source.precision)) ? String(source.precision) : DEFAULT_PREFERENCES.precision,
    displayMode: ['shaded-with-edges', 'shaded', 'wireframe'].includes(source.displayMode) ? source.displayMode : DEFAULT_PREFERENCES.displayMode,
    reverseZoom: typeof source.reverseZoom === 'boolean' ? source.reverseZoom : DEFAULT_PREFERENCES.reverseZoom,
    pivotChoice: ['fit-target', 'cursor'].includes(source.pivotChoice) ? source.pivotChoice : DEFAULT_PREFERENCES.pivotChoice,
    transparentPicking: typeof source.transparentPicking === 'boolean' ? source.transparentPicking : DEFAULT_PREFERENCES.transparentPicking,
    rotateStyle: ['orbit', 'trackball'].includes(source.rotateStyle) ? source.rotateStyle : DEFAULT_PREFERENCES.rotateStyle,
    openIn: ['ortho', 'perspective'].includes(source.openIn) ? source.openIn : DEFAULT_PREFERENCES.openIn,
    smoothCamera: typeof source.smoothCamera === 'boolean' ? source.smoothCamera : DEFAULT_PREFERENCES.smoothCamera,
    orbitSpeed: speedIndex(source.orbitSpeed ?? DEFAULT_PREFERENCES.orbitSpeed),
    zoomSpeed: speedIndex(source.zoomSpeed ?? DEFAULT_PREFERENCES.zoomSpeed),
    keptLimit: keptLimitOf(source.keptLimit ?? DEFAULT_PREFERENCES.keptLimit),
    drawingsShown: ['with-pin', 'all', 'none'].includes(source.drawingsShown) ? source.drawingsShown : DEFAULT_PREFERENCES.drawingsShown,
    gdtShown: typeof source.gdtShown === 'boolean' ? source.gdtShown : DEFAULT_PREFERENCES.gdtShown,
    calloutsShown: typeof source.calloutsShown === 'boolean' ? source.calloutsShown : DEFAULT_PREFERENCES.calloutsShown,
    gdtStandard: ['asme', 'iso'].includes(source.gdtStandard) ? source.gdtStandard : DEFAULT_PREFERENCES.gdtStandard,
    measureMode: MEASURE_MODES.includes(source.measureMode) ? source.measureMode : DEFAULT_PREFERENCES.measureMode,
    treeGround: treeGroundOf(source.treeGround),
    keyboard: KEYBOARDS.includes(source.keyboard) ? source.keyboard : DEFAULT_PREFERENCES.keyboard,
    cubeArrows: typeof source.cubeArrows === 'boolean' ? source.cubeArrows : DEFAULT_PREFERENCES.cubeArrows,
    cubeAxes: typeof source.cubeAxes === 'boolean' ? source.cubeAxes : DEFAULT_PREFERENCES.cubeAxes,
    cubeSize: cubeSizeOf(source.cubeSize ?? DEFAULT_PREFERENCES.cubeSize),
    planeColours: Object.fromEntries(['X', 'Y', 'Z'].map(axis => [
      axis,
      validColours.has(colours[axis]) ? colours[axis] : DEFAULT_PREFERENCES.planeColours[axis],
    ])),
  };
}

// Card U6: the record carries planeColoursV from U6 on. A record without it was saved when all three planes defaulted
// to blue, so an all-blue set there is the old default and reads as the axis colours; a marked record keeps any choice,
// all blue included.
export const PLANE_COLOURS_VERSION = 2;
export function migratePlaneColours(record) {
  if (!record || typeof record !== 'object' || record.planeColoursV === PLANE_COLOURS_VERSION) return record;
  const colours = record.planeColours;
  const oldDefault = colours && typeof colours === 'object' && ['X', 'Y', 'Z'].every(axis => colours[axis] === 'blue');
  return oldDefault ? {...record, planeColours: undefined} : record;
}

// Card L21 (port 2.11; 21.2C, 21.3A, R4-5A, design D9): the file's own choices in this record, kept per person per file
// (FileSettings): the whole Display menu (its Tree row included). Reset to defaults leaves them alone. view-cube-axes: Up
// axis left this record (an `upAxis` read from a service is ignored).
export const FILE_KEYS = Object.freeze(['displayMode', 'drawingsShown', 'gdtShown', 'calloutsShown', 'treeGround']);
// The person's keys in this record (PersonSettings): the Settings rows, the GD&T Standard (it stays in the
// GD&T dropdown, 21.1A), the Measure mode (card 2.61, B9-15) and the section plane colours.
export const PERSON_RECORD_KEYS = Object.freeze([...SETTINGS_KEYS.filter(key => !FILE_KEYS.includes(key)), 'gdtStandard', 'measureMode', 'planeColours']);
// Card UX1: Reset to defaults. Card L21 (port 2.11; R2-6A, 25 R8B "Reset covers every saved setting", 21.7A): every
// personal setting goes back to its default, the Settings rows, the GD&T Standard and the plane colours here (the Measure
// switches, tag chips, line colour, snap, view pill and panel states in their own homes, PERSON_DEFAULTS; card 2.61: the
// Measure mode here, back to Inspect A/B); the file's own
// Display (the Tree row included, which card TR1 used to reset) is kept.
export function resetSettings(preferences) {
  const current = normalizePreferences(preferences);
  return normalizePreferences({...current, ...Object.fromEntries(PERSON_RECORD_KEYS.map(key => [key, DEFAULT_PREFERENCES[key]]))});
}

// Card UX1: the three-cad-viewer render options the Settings rows feed: the projection a model opens in and the controls.
// view-cube-axes (design.md 2): the model never moves, so the viewer renders with Z up always; the orientation places the
// camera (camera-moves.js viewFor). Trackball runs without holroyd: three-cad-viewer 5.0.7 turns a holroyd trackball only
// from a left press; card NV1a does the Holroyd turn itself (camera-nav.js) for every button.
export function viewerRenderOptions({ortho = true, rotateStyle = 'orbit'} = {}) {
  const trackball = rotateStyle === 'trackball';
  return {
    ortho: Boolean(ortho),
    up: 'Z',
    axes: false,
    axes0: false,
    grid: [false, false, false],
    collapse: 1,
    control: trackball ? 'trackball' : 'orbit',
    ...(trackball ? {holroyd: false} : {}),
    externalMeasurementBackend: true,
  };
}

export function readPreferences(storage) {
  try {
    const raw = storage?.getItem(PREFERENCES_KEY);
    return normalizePreferences(migratePlaneColours(raw ? JSON.parse(raw) : null));
  } catch {
    return normalizePreferences(null);
  }
}

// Card 2.25 (L46, R3-6A, 21.1A, PK18 A): the open file's length unit and author standard (LoadRequest `units` 'mm' | 'in'
// and `standard` 'ASME' | 'ISO', read from the STEP header) are the starting values where the lab's built-in mm and ASME
// stood. Only a field the person has not set (`person`, the host's personal settings, services.settings.person()) takes
// the file's value, or the built-in one when the file names none; the person's Length and Standard win. Returns the
// fields to show for this file ({} when the person set both).
export function fileStartingValues(person, request) {
  const chosen = key => person?.[key] !== undefined && person?.[key] !== null;
  const units = validUnits.has(request?.units) ? request.units : DEFAULT_PREFERENCES.units;
  const standard = String(request?.standard ?? '').toLowerCase();
  const starts = {};
  if (!chosen('units')) starts.units = units;
  if (!chosen('gdtStandard')) starts.gdtStandard = standard === 'asme' || standard === 'iso' ? standard : DEFAULT_PREFERENCES.gdtStandard;
  return starts;
}

export function savePreferences(storage, preferences) {
  const normalized = normalizePreferences(preferences);
  try { storage?.setItem(PREFERENCES_KEY, JSON.stringify({...normalized, planeColoursV: PLANE_COLOURS_VERSION})); } catch { /* Keep the in-memory preference. */ }
  return normalized;
}

// The one snap toggle shared by Measure and Comment (BEHAVIOUR 2): on by default, kept across reloads. Stored
// under its own key so the display preference record keeps its shape.
export const SNAPPING_KEY = 'kyumi-cad-lab-snapping';

export function readSnapping(storage) {
  try {
    const raw = storage?.getItem(SNAPPING_KEY);
    return raw === 'off' ? false : true;
  } catch {
    return true;
  }
}

export function saveSnapping(storage, enabled) {
  try { storage?.setItem(SNAPPING_KEY, enabled ? 'on' : 'off'); } catch { /* Keep the in-memory toggle. */ }
  return Boolean(enabled);
}

// Card UX2 (gaps round 3B): the kinds the Snap menu keeps on, remembered under their own key; all six on by default. A
// JSON list of ENTITY_SNAP_KINDS names; an unreadable value falls back to all on, an empty list stays empty.
export const SNAP_KINDS_KEY = 'kyumi-cad-lab-snap-kinds';
import {ENTITY_SNAP_KINDS} from './snapping.js';

export function readSnapKinds(storage) {
  try {
    const raw = storage?.getItem(SNAP_KINDS_KEY);
    const list = raw == null ? null : JSON.parse(raw);
    if (!Array.isArray(list)) return [...ENTITY_SNAP_KINDS];
    return ENTITY_SNAP_KINDS.filter(kind => list.includes(kind));
  } catch {
    return [...ENTITY_SNAP_KINDS];
  }
}

export function saveSnapKinds(storage, kinds) {
  const list = ENTITY_SNAP_KINDS.filter(kind => Array.isArray(kinds) && kinds.includes(kind));
  try { storage?.setItem(SNAP_KINDS_KEY, JSON.stringify(list)); } catch { /* Keep the in-memory kinds. */ }
  return list;
}

// The X, Y, Z legs switch in Measure settings (card F3 change 5): off by default, kept across reloads like Units. Its
// own key, so the display preference record keeps its shape. Point to point is not stored: it is off after every reload.
export const LEGS_KEY = 'kyumi-cad-lab-measure-legs';

export function readLegs(storage) {
  try {
    return storage?.getItem(LEGS_KEY) === 'on';
  } catch {
    return false;
  }
}

export function saveLegs(storage, enabled) {
  try { storage?.setItem(LEGS_KEY, enabled ? 'on' : 'off'); } catch { /* Keep the in-memory switch. */ }
  return Boolean(enabled);
}

// Card MX1: the Measure cursor's two switches, remembered like the legs switch. Card L20 (port 2.11; 21.4A, 25 R7A): on by
// default, changed once here for the lab and the app: unset reads on, only a stored 'off' is off.
export const MEASURE_CURSOR_KEYS = Object.freeze({running: 'kyumi-cad-lab-measure-running-distance', trace: 'kyumi-cad-lab-measure-trace-line'});
export function readMeasureCursor(storage) {
  const read = key => { try { return storage?.getItem(key) !== 'off'; } catch { return true; } };
  return {running: read(MEASURE_CURSOR_KEYS.running), trace: read(MEASURE_CURSOR_KEYS.trace)};
}
export function saveMeasureCursor(storage, name, enabled) {
  if (!Object.hasOwn(MEASURE_CURSOR_KEYS, name)) return false;
  try { storage?.setItem(MEASURE_CURSOR_KEYS[name], enabled ? 'on' : 'off'); } catch { /* Keep the in-memory switch. */ }
  return Boolean(enabled);
}

// Card UX3: the view pill's two remembered choices, each its own key like the legs switch. Names show the first time the
// pill opens and stay on until turned off, which is then remembered (clickable review 4A). The open state is one key for
// the desktop pill and the phone view sheet (gaps 10A, clickable review 8A); closed until first opened.
export const VIEW_NAMES_KEY = 'kyumi-cad-lab-view-names';
export const VIEW_PILL_OPEN_KEY = 'kyumi-cad-lab-view-pill-open';

export function readViewNames(storage) {
  try { return storage?.getItem(VIEW_NAMES_KEY) !== 'off'; } catch { return true; }
}
export function saveViewNames(storage, enabled) {
  try { storage?.setItem(VIEW_NAMES_KEY, enabled ? 'on' : 'off'); } catch { /* Keep the in-memory choice. */ }
  return Boolean(enabled);
}
export function readViewPillOpen(storage) {
  try { return storage?.getItem(VIEW_PILL_OPEN_KEY) === 'open'; } catch { return false; }
}
export function saveViewPillOpen(storage, open) {
  try { storage?.setItem(VIEW_PILL_OPEN_KEY, open ? 'open' : 'closed'); } catch { /* Keep the in-memory state. */ }
  return Boolean(open);
}

// Card MX3b (DECISIONS "Measure card MX3" 2A, 3C, 4A): the Measure menu's Tag shows chips, Pick names and Part names, both
// off by default and remembered, each its own key like the legs switch (not in SETTINGS_KEYS: Reset to defaults leaves
// them). 'on' or 'off'; unset reads off.
export const TAG_SHOWS_KEYS = Object.freeze({pickNames: 'kyumi-cad-lab-measure-tag-pick-names', partNames: 'kyumi-cad-lab-measure-tag-part-names'});
export function readTagShows(storage) {
  const read = key => { try { return storage?.getItem(key) === 'on'; } catch { return false; } };
  return {pickNames: read(TAG_SHOWS_KEYS.pickNames), partNames: read(TAG_SHOWS_KEYS.partNames)};
}
export function saveTagShows(storage, name, enabled) {
  if (!Object.hasOwn(TAG_SHOWS_KEYS, name)) return false;
  try { storage?.setItem(TAG_SHOWS_KEYS[name], enabled ? 'on' : 'off'); } catch { /* Keep the in-memory chip. */ }
  return Boolean(enabled);
}

// Card MX3b (DECISIONS "Trace line colour" 1 and 2, "MX3 review round" 1 and 2): the trace line's colour, one of five
// (two standard, then three high contrast), remembered under its own key (not in SETTINGS_KEYS). Unset reads null: the
// colour then follows the theme (measure-cursor.js resolveTraceColour); once picked it applies in both themes.
export const TRACE_COLOURS = Object.freeze(['ink', 'teal', 'orange', 'magenta', 'yellow']);
export const TRACE_COLOUR_KEY = 'kyumi-cad-lab-measure-trace-colour';
export function readTraceColour(storage) {
  try {
    const value = storage?.getItem(TRACE_COLOUR_KEY);
    return TRACE_COLOURS.includes(value) ? value : null;
  } catch {
    return null;
  }
}
export function saveTraceColour(storage, name) {
  if (!TRACE_COLOURS.includes(name)) return null;
  try { storage?.setItem(TRACE_COLOUR_KEY, name); } catch { /* Keep the in-memory colour. */ }
  return name;
}

// Card L22 (port 2.11; R4-5A, 21.1A, 21.5A, 27.7A, design D2 "ViewerServices" and D9): the settings service's two records.
// PersonSettings are the person's everywhere: the record's person keys (PERSON_RECORD_KEYS) and the settings below, each
// kept by the lab in its own key; FileSettings are the file's (FILE_KEYS). The field names are the service's (the API's
// CadViewerSettingsPatch, card 3.10). The defaults are the lab's; Reset to defaults puts every person field back to them.
// The panel states (parts tree, side card; the view pill's open state is viewPillOpen) have no lab key: the lab page keeps
// them for the session, as at the freeze (frame.js), and a host's service keeps them for the person (21.5A).
export const PERSON_DEFAULTS = Object.freeze({
  legs: false,
  runningDistance: true,
  traceLine: true,
  // null: no colour picked, the line follows the theme (measure-cursor.js resolveTraceColour).
  lineColour: null,
  tagPickNames: false,
  tagPartNames: false,
  snapping: true,
  snapKinds: Object.freeze([...ENTITY_SNAP_KINDS]),
  viewNames: true,
  viewPillOpen: false,
  partsTreeOpen: true,
  sideCardOpen: true,
});
export const PANEL_KEYS = Object.freeze(['partsTreeOpen', 'sideCardOpen']);
const pick = (record, keys) => Object.fromEntries(keys.map(key => [key, record[key]]));
const onOff = on => (on ? 'on' : 'off');
// Each person field the lab keeps in a key of its own: the key, how the value is written and how it is read back (the
// read rules of readLegs, readMeasureCursor, readTagShows, readTraceColour, readSnapping, readSnapKinds, readViewNames and
// readViewPillOpen above).
export const PERSON_FIELD_KEYS = Object.freeze({
  legs: [LEGS_KEY, onOff, raw => raw === 'on'],
  runningDistance: [MEASURE_CURSOR_KEYS.running, onOff, raw => raw !== 'off'],
  traceLine: [MEASURE_CURSOR_KEYS.trace, onOff, raw => raw !== 'off'],
  lineColour: [TRACE_COLOUR_KEY, name => (TRACE_COLOURS.includes(name) ? name : null), raw => (TRACE_COLOURS.includes(raw) ? raw : null)],
  tagPickNames: [TAG_SHOWS_KEYS.pickNames, onOff, raw => raw === 'on'],
  tagPartNames: [TAG_SHOWS_KEYS.partNames, onOff, raw => raw === 'on'],
  snapping: [SNAPPING_KEY, onOff, raw => raw !== 'off'],
  snapKinds: [SNAP_KINDS_KEY, kinds => JSON.stringify(ENTITY_SNAP_KINDS.filter(kind => Array.isArray(kinds) && kinds.includes(kind))), raw => {
    try { const list = raw == null ? null : JSON.parse(raw); return Array.isArray(list) ? ENTITY_SNAP_KINDS.filter(kind => list.includes(kind)) : [...ENTITY_SNAP_KINDS]; } catch { return [...ENTITY_SNAP_KINDS]; }
  }],
  viewNames: [VIEW_NAMES_KEY, onOff, raw => raw !== 'off'],
  viewPillOpen: [VIEW_PILL_OPEN_KEY, open => (open ? 'open' : 'closed'), raw => raw === 'open'],
});

// The lab's stores as the two records (lab-services.js createLabSettings). A read never throws; a blocked store reads the
// defaults, as each read above does.
export function readPersonSettings(storage) {
  const person = pick(readPreferences(storage), PERSON_RECORD_KEYS);
  for (const [field, [key, , read]] of Object.entries(PERSON_FIELD_KEYS)) {
    let raw = null;
    try { raw = storage?.getItem(key) ?? null; } catch { raw = null; }
    person[field] = read(raw);
  }
  return person;
}
export const readFileSettings = storage => pick(readPreferences(storage), FILE_KEYS);
// A patch writes only the fields it names (R4-5A "saved field by field"): the record's keys over the stored record (another
// tab's other fields stay), each other field to its own key; lineColour null forgets the pick.
export function patchPersonSettings(storage, fields = {}) {
  const recordFields = pick(fields, PERSON_RECORD_KEYS.filter(key => Object.hasOwn(fields, key)));
  if (Object.keys(recordFields).length) savePreferences(storage, {...readPreferences(storage), ...recordFields});
  for (const [field, [key, write]] of Object.entries(PERSON_FIELD_KEYS)) {
    if (!Object.hasOwn(fields, field)) continue;
    const value = write(fields[field]);
    try { if (value === null) storage?.removeItem(key); else storage?.setItem(key, value); } catch { /* Keep the in-memory setting. */ }
  }
}
export function patchFileSettings(storage, fields = {}) {
  const fileFields = pick(fields, FILE_KEYS.filter(key => Object.hasOwn(fields, key)));
  if (Object.keys(fileFields).length) savePreferences(storage, {...readPreferences(storage), ...fileFields});
}

// The viewer's stores speak the lab's keys (every read and save function above); settingsStorage(settings) is a Storage
// that answers those keys from the settings service and writes them back to it field by field, so every store line in the
// viewer stays as it was (as the scoped lookups of card L2 keep every lookup line). The record's key reads the person's
// and the file's records together; a write sends only the fields that changed since the record the viewer last read or
// wrote (so a field another tab changed meanwhile is not sent back), the file's to patchFile, the rest to patch.
// `held()` true (a live push is being shown): a write only updates what the viewer knows, nothing goes to the service.
export function settingsStorage(settings, {held = () => false} = {}) {
  const record = () => ({...pick(settings.person(), PERSON_RECORD_KEYS), ...pick(settings.file(), FILE_KEYS)});
  const fieldOf = key => Object.entries(PERSON_FIELD_KEYS).find(([, [fieldKey]]) => fieldKey === key);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  let known = null;
  return {
    getItem(key) {
      if (key === PREFERENCES_KEY) { known = normalizePreferences(record()); return JSON.stringify({...known, planeColoursV: PLANE_COLOURS_VERSION}); }
      const entry = fieldOf(key);
      if (!entry) return null;
      const [field, [, write]] = entry;
      return write(settings.person()[field] ?? PERSON_DEFAULTS[field]);
    },
    setItem(key, value) {
      if (key === PREFERENCES_KEY) {
        const before = known || normalizePreferences(record());
        const next = normalizePreferences(JSON.parse(value));
        known = next;
        if (held()) return;
        const changed = Object.keys(next).filter(name => !same(next[name], before[name]));
        const person = changed.filter(name => PERSON_RECORD_KEYS.includes(name));
        const file = changed.filter(name => FILE_KEYS.includes(name));
        if (person.length) settings.patch(pick(next, person));
        if (file.length) settings.patchFile(pick(next, file));
        return;
      }
      const entry = fieldOf(key);
      if (!entry || held()) return;
      const [field, [, , read]] = entry;
      const next = read(String(value));
      if (!same(next, settings.person()[field])) settings.patch({[field]: next});
    },
    removeItem(key) {
      const entry = fieldOf(key);
      if (entry && !held() && settings.person()[entry[0]] != null) settings.patch({[entry[0]]: PERSON_DEFAULTS[entry[0]]});
    },
  };
}

// Card L22 (the round 46 checklist, 1): a host's settings service that throws never takes the viewer down: a read that
// throws answers nothing (every field reads the lab's default), a save that throws is dropped (the change stays on screen);
// either is reported.
export function guardSettings(settings, {report = error => (globalThis.reportError || console.error)(error)} = {}) {
  const guard = (run, fallback) => { try { return run(); } catch (error) { report(error); return fallback; } };
  return {
    person: () => guard(() => settings.person() || {}, {}),
    file: () => guard(() => settings.file() || {}, {}),
    patch: fields => guard(() => { settings.patch(fields); }),
    patchFile: fields => guard(() => { settings.patchFile(fields); }),
  };
}
