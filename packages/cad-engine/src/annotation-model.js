import {cleanName, commentSnapKinds, fromXYZ, headOffsetOf, PIN_TOLERANCE_MM, targetText, toXYZ, unit} from './pin-model.js';
import {cleanKinds} from './snap-menu.js';
import {normalizeRaiser} from './raiser.js';
import {LAY_ROWS, modifierInfo, SYMBOL_KEYS, symbolInfo, unicodeFor, weldName, WELD_TYPES} from './gdt-glyphs.js';

// Card GT1a build 1, 7 and 8: the GT1 annotation record (GD&T frames, datum flags, text callouts; GT1b adds surface
// finish and weld), its validation, the frame grid, copy text, item names and the placing helpers. Pure: no Three.js and
// no DOM, so it runs in node tests.
//
// A record is shaped so AP242 semantic PMI can fill it later (research section 5): `semantic` is reserved and always
// null here. The anchor follows the pin's rules (pin-model.js buildPinDraft, pin-anchor.js re-finding): the saved point
// is the truth, the entity a hint. File units are Settings' Length (ruled 27 Sep, "GT1 file units").

export const ANNOTATION_VERSION = 1;
export const ANNOTATION_TYPES = Object.freeze(['gdt', 'datum', 'text', 'finish', 'weld']);
export const TYPE_LABELS = Object.freeze({gdt: 'GD&T', datum: 'Datum', text: 'Text', finish: 'Surface finish', weld: 'Weld'});
// The glyph each type shows in the split, the dropdown and the list (gdt-glyphs.js names).
export const TYPE_GLYPHS = Object.freeze({gdt: 'typeGdt', datum: 'typeDatum', text: 'typeText', finish: 'typeFinish', weld: 'typeWeld'});
export const STANDARDS = Object.freeze(['asme', 'iso']);
// Anchors are features: a face, an edge, a vertex or a circle centre (never a whole part, never a cut surface in GT1).
export const ANCHOR_TARGETS = Object.freeze(['face', 'edge', 'vertex', 'centre']);
// Leader ends. Frames keep the filled arrow (Jimmy 4A); text picks (the Arrow style row). Card 2.52 (batch-1 F4a, R3 1B,
// R4 14A): a datum picks its end from what it touches ('auto'), or keeps a chosen 'dot', 'arrow' or 'triangle' (the
// datum's Leader end rows); 'datum' is the old look (lab-era 4A), still read, as 'auto' (R4 16A).
export const LEADER_ENDS = Object.freeze(['filled', 'open', 'dot', 'bar', 'none', 'datum', 'auto', 'arrow', 'triangle']);
export const TEXT_ENDS = Object.freeze(['filled', 'open', 'dot', 'bar', 'none']);
export const DATUM_ENDS = Object.freeze(['auto', 'dot', 'arrow', 'triangle']);
// The datum's Leader end rows, in the bar's menu and the datum's right-click menu alike (batch-1 G7 a3 b2 c4; call 5): the
// word, its row glyph (row-glyphs.js), and Auto's lab tooltip.
export const DATUM_END_HEADER = 'Leader end';
export const DATUM_END_TIP = 'Dot on a face, triangle or arrow on an edge';
export const DATUM_END_ROWS = Object.freeze([['auto', 'Auto', 'endAuto'], ['dot', 'Dot', 'endDot'], ['arrow', 'Arrow', 'headFilled'], ['triangle', 'Triangle', 'endTriangle']]
  .map(([key, name, glyph]) => Object.freeze({key, name, glyph, ...(key === 'auto' ? {tip: DATUM_END_TIP} : {})})));
export const TEXT_STYLES = Object.freeze(['plain', 'basic', 'ref']);
export const TEXT_SIZES = Object.freeze(['S', 'M', 'L']);
// Text sizes in px (G3 2A: Small 12, Medium 14, Large 17).
export const TEXT_SIZE_PX = Object.freeze({S: 12, M: 14, L: 17});
export const MAX_FRAME_ROWS = 2;
export const DATUM_CELLS = 3;
export const MATERIAL_CONDITIONS = Object.freeze(['', 'M', 'L']);
export const EXTRA_MODIFIERS = Object.freeze(['P', 'U', 'F', 'T', 'ST']);
// Card 2.53 (batch-1 G12, R6 2B; call 27): a text callout holds at most 300 characters. A stored text that is longer is cut
// here when read (normalizeText), with no write on open; its next save stores it cut. G11 B: the box grows wider up to 60
// characters of its own font (the average character width of TEXT_WRAP_SAMPLE, the note G11 was picked on), plus its
// padding, then wraps. R6 11A, call 26: the bar's "n / 300" counter shows from 250 characters.
export const TEXT_MAX = 300;
export const TEXT_WRAP_CHARS = 60;
export const TEXT_WRAP_PAD = 16;
export const TEXT_WRAP_SAMPLE = 'Deburr all edges and break sharp corners 0.2 x 45° max before anodising; mask the bore';
export const TEXT_COUNTER_FROM = 250;
export const textWrapWidth = averageCharWidth => Math.round(TEXT_WRAP_CHARS * averageCharWidth + TEXT_WRAP_PAD);

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const str = (value, max = 200) => typeof value === 'string' ? value.slice(0, max) : '';
const iso = value => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// ---------------------------------------------------------------------------------------------------------------
// Symbols and datum letters
// ---------------------------------------------------------------------------------------------------------------

export const FORM_SYMBOLS = Object.freeze(SYMBOL_KEYS.filter(key => symbolInfo(key).category === 'form'));
// Orientation, position and runout usually need a datum (a warning, never blocking).
// Review Minor 9: ISO's concentricity and symmetry need a datum too.
export const DATUM_EXPECTED = Object.freeze(SYMBOL_KEYS.filter(key => ['orientation', 'runout'].includes(symbolInfo(key).category) || ['position', 'concentricity', 'symmetry'].includes(key)));
export const PROFILE_SYMBOLS = Object.freeze(['lineProfile', 'surfaceProfile']);
export const RUNOUT_SYMBOLS = Object.freeze(['circularRunout', 'totalRunout']);
export const ISO_ONLY_SYMBOLS = Object.freeze(['concentricity', 'symmetry']);
// A composite frame (one symbol spanning its rows) exists for position and profile only (ASME Y14.5 and ISO 1101).
export const COMPOSITE_SYMBOLS = Object.freeze(['position', ...PROFILE_SYMBOLS]);
export const symbolName = key => symbolInfo(key)?.name || 'GD&T';

// Datum letters: A to Z skipping I, O and Q (ASME Y14.5), then AA, AB and so on under the same rule.
export const DATUM_ALPHABET = Object.freeze([...'ABCDEFGHJKLMNPRSTUVWXYZ']);
export const DATUM_LETTER_RE = /^[A-Z]{1,2}$/;
export function datumLetterSequence() {
  return [...DATUM_ALPHABET, ...DATUM_ALPHABET.flatMap(first => DATUM_ALPHABET.map(second => first + second))];
}
export function nextDatumLetter(used = []) {
  const taken = new Set(used);
  return datumLetterSequence().find(letter => !taken.has(letter)) || null;
}
// The letters free for the letter menu's grid ("Free letters"), single letters only.
export const freeDatumLetters = (used = []) => DATUM_ALPHABET.filter(letter => !used.includes(letter));
// A typed letter ("Type one"): upper-cased and trimmed; null unless one or two letters.
// Review Minor 10: I, O and Q are never datum letters (ASME Y14.5), typed or picked.
export function cleanDatumLetter(value) {
  const letter = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return DATUM_LETTER_RE.test(letter) && !/[IOQ]/.test(letter) ? letter : null;
}
// A datum cell names one datum or a common datum ("A-B"): its letters.
export const cellLetters = cell => typeof cell === 'string' && cell ? cell.split('-').map(part => part.trim()).filter(Boolean) : [];
// A datum cell as typed, cleaned: upper case, letters and one or more hyphens between letters, else ''.
export function cleanDatumCell(value) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : '';
  return /^[A-Z]{1,2}(-[A-Z]{1,2})*$/.test(text) && !/[IOQ]/.test(text) ? text : '';
}

// ---------------------------------------------------------------------------------------------------------------
// Values and units (9A: decimals as typed, file units; no leading zero for inch)
// ---------------------------------------------------------------------------------------------------------------

export const VALUE_RE = /^\d*\.?\d{0,4}$/;
// A tolerance value: a number above 0 with up to 4 decimals, as typed.
export const validValue = value => typeof value === 'string' && value !== '' && value !== '.' && VALUE_RE.test(value) && Number.parseFloat(value) > 0;
// Settings' Length stands in for the file's units: in means inch rules; mm, cm and m metric.
export const inchUnits = units => units === 'in';
// The value as shown: its digits as typed; under in a leading zero is dropped ("0.005" shows ".005"), under metric a
// missing one is added (".05" shows "0.05"), ASME Y14.5's decimal rules. Anything not a plain decimal shows as typed.
export function displayValue(value, units = 'mm') {
  const text = typeof value === 'string' ? value : '';
  if (!/^\d*\.\d+$|^\d+\.?$/.test(text)) return text;
  if (inchUnits(units)) return /^0+\.\d/.test(text) ? text.replace(/^0+/, '') : text;
  return text.startsWith('.') ? `0${text}` : text;
}

// ---------------------------------------------------------------------------------------------------------------
// Normalising
// ---------------------------------------------------------------------------------------------------------------

// The anchor, as a pin's (pin-model.js normalizePin), restricted to feature targets.
export function normalizeAnnotationAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object' || !ANCHOR_TARGETS.includes(anchor.target) || typeof anchor.partId !== 'string' || !anchor.partId) return null;
  const entity = anchor.entity && ['face', 'edge', 'vertex'].includes(anchor.entity.kind) && Number.isInteger(anchor.entity.index) && anchor.entity.index >= 0
    ? {kind: anchor.entity.kind, index: anchor.entity.index} : null;
  return {v: 1, frame: 'source-mm', target: anchor.target, snap: typeof anchor.snap === 'string' ? anchor.snap : null, partId: anchor.partId,
    componentId: typeof anchor.componentId === 'string' ? anchor.componentId : null, occurrenceLabel: cleanName(anchor.occurrenceLabel), entity,
    topology: typeof anchor.topology === 'string' ? anchor.topology : null, generation: typeof anchor.generation === 'string' ? anchor.generation : null,
    toleranceMm: isNumber(anchor.toleranceMm) && anchor.toleranceMm > 0 ? anchor.toleranceMm : PIN_TOLERANCE_MM};
}

// Ⓟ and Ⓤ: false (off), true (on, no value yet) or the typed value; the others on or off.
const zoneValue = value => value === true ? true : typeof value === 'string' && value.trim() ? value.trim().slice(0, 16) : false;
function normalizeExt(ext) {
  const source = ext && typeof ext === 'object' ? ext : {};
  return {P: zoneValue(source.P), U: zoneValue(source.U), F: source.F === true, T: source.T === true, ST: source.ST === true};
}
function normalizeRow(row) {
  const source = row && typeof row === 'object' ? row : {};
  const datums = Array.from({length: DATUM_CELLS}, (_, index) => cleanDatumCell(source.datums?.[index]));
  // Each datum cell's own material boundary modifier (the datum menu's "Datum modifier"), '' for none.
  const datumMods = Array.from({length: DATUM_CELLS}, (_, index) => ['M', 'L'].includes(source.datumMods?.[index]) && datums[index] ? source.datumMods[index] : '');
  return {sym: SYMBOL_KEYS.includes(source.sym) ? source.sym : '', dia: source.dia === true, val: str(source.val, 16).trim(),
    mod: MATERIAL_CONDITIONS.includes(source.mod) ? source.mod : '', ext: normalizeExt(source.ext), datums, datumMods};
}
export function normalizeGdt(value) {
  const rows = (Array.isArray(value?.rows) ? value.rows : []).slice(0, MAX_FRAME_ROWS).map(normalizeRow);
  if (!rows.length) return null;
  // Composite needs two rows and a symbol that allows it; its lower row always carries the upper row's symbol.
  const composite = value.composite === true && rows.length === 2 && COMPOSITE_SYMBOLS.includes(rows[0].sym);
  if (composite) rows[1].sym = rows[0].sym;
  return {rows, composite};
}
export function normalizeDatum(value) {
  const letter = cleanDatumLetter(value?.letter);
  return letter ? {letter} : null;
}
export function normalizeText(value) {
  if (!value || typeof value !== 'object') return null;
  return {text: str(value.text, TEXT_MAX), style: TEXT_STYLES.includes(value.style) ? value.style : 'plain', size: TEXT_SIZES.includes(value.size) ? value.size : 'M',
    bold: value.bold === true};
}
// GT1b fills the finish and weld normalisers; until then those records are refused (nothing can create them).
// ---------------------------------------------------------------------------------------------------------------
// GT1b: surface finish (ISO 1302 / ASME Y14.36; G4, S1A to S3A) and weld (AWS A2.4; G5, W1B to W4A)
// ---------------------------------------------------------------------------------------------------------------

export const FINISH_REMOVALS = Object.freeze(['any', 'required', 'prohibited']);
export const FINISH_PARAMS = Object.freeze(['Ra', 'Rz', 'Rmax', 'Rq']);
// The Roughness menu's choices for a standard: ISO has no Rmax, so it is not offered there (AN1-GT1 review2, Minor 8; a
// stored Rmax line under ISO keeps its warning).
export const finishParamsFor = standard => (standard === 'iso' ? FINISH_PARAMS.filter(param => param !== 'Rmax') : FINISH_PARAMS);
export const FINISH_PARAM_NAMES = Object.freeze({Ra: 'Average roughness', Rz: 'Mean peak to valley', Rmax: 'Largest peak to valley', Rq: 'Root mean square'});
export const FINISH_UNITS = Object.freeze(['um', 'uin']);
export const FINISH_UNIT_TEXT = Object.freeze({um: 'µm', uin: 'µin'});
export const LAY_KEYS = Object.freeze(LAY_ROWS.map(row => row.key));
export const PROCESSES = Object.freeze(['Ground', 'Milled', 'Turned', 'Polished', 'Lapped', 'Honed']);
export const MAX_FINISH_LINES = 2;
// Settings' Length stands in for the file's units (ruled 27 Sep): in gives µin and in welds; mm, cm and m give µm and mm.
export const finishUnitFor = units => inchUnits(units) ? 'uin' : 'um';
export const weldUnitsFor = units => inchUnits(units) ? 'in' : 'mm';
// A roughness value: a number above 0 (typed as the drawing shows it).
export const validRoughness = value => typeof value === 'string' && /^\d*\.?\d+$|^\d+\.$/.test(value.trim()) && Number.parseFloat(value) > 0;

export function normalizeFinish(value) {
  if (!value || typeof value !== 'object') return null;
  const lines = (Array.isArray(value.lines) ? value.lines : []).slice(0, MAX_FINISH_LINES)
    .map(line => ({param: FINISH_PARAMS.includes(line?.param) ? line.param : 'Ra', value: str(line?.value, 16).trim()}));
  if (!lines.length) lines.push({param: 'Ra', value: ''});
  return {standard: STANDARDS.includes(value.standard) ? value.standard : 'asme', removal: FINISH_REMOVALS.includes(value.removal) ? value.removal : 'any', lines,
    unit: FINISH_UNITS.includes(value.unit) ? value.unit : 'um', process: str(value.process, 60).trim(), showProcess: value.showProcess === true,
    lay: LAY_KEYS.includes(value.lay) ? value.lay : '', allAround: value.allAround === true, showAllAround: value.showAllAround !== false};
}

// The weld type decides the fields (G5): fillet size and length-pitch; grooves depth (throat), angle and root; plug and spot
// diameter, pitch and number; the others a size.
export const WELD_KIND_OF = Object.freeze(Object.fromEntries(WELD_TYPES.map(type => [type,
  type === 'fillet' ? 'fillet' : ['square', 'v', 'bevel', 'u', 'j', 'flarev', 'flarebevel', 'scarf'].includes(type) ? 'groove' : ['plug', 'spot', 'seam', 'stud'].includes(type) ? 'spot' : 'other'])));
export const weldKind = type => WELD_KIND_OF[type] || 'other';
export const WELD_FIELDS = Object.freeze({fillet: ['size', 'lengthPitch'], groove: ['depth', 'angle', 'root'], spot: ['diameter', 'pitch', 'number'], other: ['size']});
export const WELD_FIELD_LABELS = Object.freeze({size: 'Size', lengthPitch: 'Length-pitch', depth: 'Depth (throat)', angle: 'Angle', root: 'Root', diameter: 'Diameter', pitch: 'Pitch', number: 'Number'});
export const WELD_FIELD_KEYS = Object.freeze(['size', 'lengthPitch', 'depth', 'angle', 'root', 'diameter', 'pitch', 'number']);
export const CONTOURS = Object.freeze(['none', 'flush', 'convex', 'concave']);
export const WELD_FINISHES = Object.freeze(['', 'C', 'G', 'H', 'M', 'P', 'R', 'U']);
export const WELD_UNITS = Object.freeze(['mm', 'in']);
export const TAILS = Object.freeze([['SMAW', 'Stick'], ['GMAW', 'MIG'], ['GTAW', 'TIG'], ['FCAW', 'Flux core'], ['SAW', 'Submerged arc']].map(([key, name]) => Object.freeze({key, name})));
function normalizeWeldSide(side) {
  if (!side || typeof side !== 'object') return null;
  const type = WELD_TYPES.includes(side.type) ? side.type : 'fillet';
  const fields = Object.fromEntries(WELD_FIELD_KEYS.map(key => [key, str(side.fields?.[key], 20).trim()]));
  return {type, fields, contour: CONTOURS.includes(side.contour) ? side.contour : 'none', finish: WELD_FINISHES.includes(side.finish) ? side.finish : ''};
}
export function normalizeWeld(value) {
  if (!value || typeof value !== 'object') return null;
  const arrow = normalizeWeldSide(value.arrow);
  if (!arrow) return null;
  const show = value.show && typeof value.show === 'object' ? value.show : {};
  return {standard: 'aws', arrow, other: normalizeWeldSide(value.other), same: value.same === true && Boolean(value.other), units: WELD_UNITS.includes(value.units) ? value.units : 'mm',
    allAround: value.allAround === true, fieldWeld: value.fieldWeld === true,
    show: {contour: show.contour === true, groove: show.groove !== false, stagger: show.stagger === true, tail: show.tail === true},
    // GT1b review Minor 5: a typed tail may be cleared (no tail is drawn then); only a weld without one starts on SMAW.
    tail: typeof value.tail === 'string' ? str(value.tail, 40).trim() : 'SMAW', flip: value.flip === true};
}
// The side a weld's other side shows: a copy of the arrow side while Both the same is on.
export const weldOther = weld => weld?.other ? (weld.same ? {...weld.arrow} : weld.other) : null;

export const TYPE_NORMALIZERS = {gdt: normalizeGdt, datum: normalizeDatum, text: normalizeText, finish: normalizeFinish, weld: normalizeWeld};

// A datum's Leader end choice: 'auto' | 'dot' | 'arrow' | 'triangle' ('datum' and anything unknown read as 'auto').
export const datumEndOf = record => (DATUM_ENDS.includes(record?.leader?.end) ? record.leader.end : 'auto');
// The leader: frames and finishes and welds keep their fixed end; text keeps its choice. Card 2.52: a datum keeps its
// Leader end choice (DATUM_ENDS); anything else, the old 'datum' included, reads as 'auto' with no write (R4 16A).
const FIXED_END = {gdt: 'filled', finish: 'dot', weld: 'filled'};
function normalizeLeader(type, leader) {
  if (type === 'text') return {enabled: leader?.enabled !== false, end: TEXT_ENDS.includes(leader?.end) ? leader.end : 'filled'};
  if (type === 'datum') return {enabled: true, end: datumEndOf({leader})};
  return {enabled: true, end: FIXED_END[type]};
}

// A stored or drafted record, checked field by field. Anything it does not know is dropped; a record with no id, type,
// anchor or position, or whose type's content is malformed, is refused (null).
export function normalizeAnnotation(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id) return null;
  const type = ANNOTATION_TYPES.includes(value.type) ? value.type : null;
  const anchor = normalizeAnnotationAnchor(value.anchor);
  const position = fromXYZ(value.position);
  if (!type || !anchor || !position) return null;
  const content = TYPE_NORMALIZERS[type](value[type]);
  if (!content) return null;
  const normal = unit(fromXYZ(value.normal));
  const createdAt = iso(value.createdAt) || new Date(0).toISOString();
  return {
    id: value.id, v: ANNOTATION_VERSION, type, anchor,
    position: toXYZ(position), normal: normal ? toXYZ(normal) : null,
    boxOffset3d: headOffsetOf({headOffset3d: value.boxOffset3d}),
    leader: normalizeLeader(type, value.leader),
    standard: STANDARDS.includes(value.standard) ? value.standard : 'asme',
    gdt: type === 'gdt' ? content : null, datum: type === 'datum' ? content : null, text: type === 'text' ? content : null,
    finish: type === 'finish' ? content : null, weld: type === 'weld' ? content : null,
    raisedBy: normalizeRaiser(value.raisedBy), createdAt, updatedAt: iso(value.updatedAt) || createdAt, semantic: null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// New items and frame rows
// ---------------------------------------------------------------------------------------------------------------

export const emptyRow = (sym = 'position') => normalizeRow({sym, dia: sym === 'position'});
// A new item's content (the bar's first state): a position frame with ⌀, the next free datum letter, an empty text.
export function newContent(type, {usedLetters = [], standard = 'asme', units = 'mm'} = {}) {
  if (type === 'gdt') return {rows: [emptyRow('position')], composite: false};
  if (type === 'datum') return {letter: nextDatumLetter(usedLetters) || 'A'};
  if (type === 'text') return {text: '', style: 'plain', size: 'M', bold: false};
  // GT1b: a new finish takes the dropdown's Standard (the file's standard until the port reads it) and Length's unit; a new
  // weld Length's units.
  if (type === 'finish') return normalizeFinish({standard, removal: 'required', lines: [{param: 'Ra', value: ''}], unit: finishUnitFor(units), showProcess: false, showAllAround: true});
  if (type === 'weld') return normalizeWeld({arrow: {type: 'fillet'}, units: weldUnitsFor(units)});
  return null;
}

// A new item from a placed spot (a pin draft from buildPinDraft: position, normal, anchor). The content, the leader and
// the standard come from the bar; `standard` defaults to the dropdown's (gdtStandard).
export function buildAnnotation({id, type, spot, content, leader = null, standard = 'asme', raisedBy = null, now = new Date()} = {}) {
  if (!spot) return null;
  const at = (now instanceof Date ? now : new Date(now)).toISOString();
  return normalizeAnnotation({id, type, anchor: spot.anchor, position: spot.position, normal: spot.normal, boxOffset3d: null, leader, standard,
    [type]: content, raisedBy, createdAt: at, updatedAt: at});
}
// An edit's Done: the new content (and leader for text) on the same record, updatedAt moved.
export function editedAnnotation(record, {content, leader = record?.leader, standard = record?.standard} = {}, now = new Date()) {
  if (!record) return null;
  return normalizeAnnotation({...record, [record.type]: content, leader, standard, updatedAt: (now instanceof Date ? now : new Date(now)).toISOString()});
}
// A re-snapped anchor (the anchor handle's release): the spot's point, normal and anchor; the box keeps its offset.
export function reanchoredAnnotation(record, spot, now = new Date()) {
  if (!record || !spot) return null;
  return normalizeAnnotation({...record, anchor: spot.anchor, position: spot.position, normal: spot.normal,
    updatedAt: (now instanceof Date ? now : new Date(now)).toISOString()});
}
// A box drag's release stores the offset; Reset position clears it (null: the home spot returns).
export const withBoxOffset = (record, offset) => record ? normalizeAnnotation({...record, boxOffset3d: offset || null}) : null;

// + Row: row 2 copies row 1's symbol, ⌀, material condition and first two datums. On position or profile it makes a
// composite frame (row 2's symbol locked); on any other symbol a second single segment (its symbol cell free).
export function addFrameRow(gdt) {
  const clean = normalizeGdt(gdt);
  if (!clean || clean.rows.length >= MAX_FRAME_ROWS) return clean;
  const top = clean.rows[0];
  const row = normalizeRow({sym: top.sym, dia: top.dia, mod: top.mod, datums: [top.datums[0], top.datums[1], ''], datumMods: [top.datumMods[0], top.datumMods[1], '']});
  return normalizeGdt({rows: [top, row], composite: COMPOSITE_SYMBOLS.includes(top.sym)});
}
export function removeFrameRow(gdt, index) {
  const clean = normalizeGdt(gdt);
  if (!clean || clean.rows.length < 2 || !(index >= 1 && index < clean.rows.length)) return clean;
  return normalizeGdt({rows: clean.rows.filter((_, at) => at !== index), composite: false});
}
// The symbol menu's choice. Row 1 on a composite frame takes row 2 with it (or ends the composite when the new symbol
// cannot be composite: row 2 keeps the same symbol as a single segment). Row 2 of a composite frame is locked.
export function setRowSymbol(gdt, index, sym) {
  const clean = normalizeGdt(gdt);
  if (!clean || !SYMBOL_KEYS.includes(sym) || !clean.rows[index]) return clean;
  if (index > 0 && clean.composite) return clean;
  const rows = clean.rows.map((row, at) => at === index ? {...row, sym} : row);
  let composite = clean.composite;
  if (index === 0 && composite) {
    if (COMPOSITE_SYMBOLS.includes(sym)) rows[1] = {...rows[1], sym};
    else { composite = false; rows[1] = {...rows[1], sym}; }
  }
  return normalizeGdt({rows, composite});
}
// Row 2's symbol cell is locked on a composite frame.
export const rowSymbolLocked = (gdt, index) => index > 0 && gdt?.composite === true;
// E2: with two rows, the rows not being edited sit at 40% in the frame and on their bars.
export const EDIT_DIM_OPACITY = 0.4;
export const rowDimmed = (rowCount, index, editRow) => rowCount > 1 && editRow != null && index !== editRow;

// ---------------------------------------------------------------------------------------------------------------
// Validation (round 2 2A: only a symbol and a value present, a valid value, and a form symbol without datums block)
// ---------------------------------------------------------------------------------------------------------------

export const VALUE_MESSAGE = 'Use up to 4 decimals, more than 0';
export const formDatumMessage = (sym, letter) => `${symbolName(sym)} can't have a datum. Remove ${letter} to save.`;
export const needsDatumWarning = sym => `${symbolName(sym)} usually needs a datum.`;
export const sizeFeatureWarning = mod => `${modifierInfo(mod).unicode} needs a feature of size. Check this is a hole or pin.`;
export const PROJECTED_HEIGHT_WARNING = 'Ⓟ needs a projected height.';
export const UNEQUAL_WARNING = 'Ⓤ is for profile only.';
export const runoutModifierWarning = (sym, mods) => `${symbolName(sym)} can't take ${mods.join(', ')}.`;
export const missingDatumWarning = letter => `No datum ${letter} on this model.`;
export const ASME_WITHDRAWN_WARNING = 'Not in ASME Y14.5-2018.';
export const datumTakenMessage = letter => `Datum ${letter} is already on this model.`;
// Review Minor 9: the ASME Y14.5 and ISO 1101 rules the frame builder warns about (never blocking).
export const modifierMisuseWarning = (mod, sym) => `${modifierInfo(mod).unicode} does not apply to ${symbolName(sym).toLowerCase()}.`;
export const diameterMisuseWarning = sym => `⌀ does not apply to ${symbolName(sym).toLowerCase()}.`;
export const PROJECTED_MISUSE_WARNING = 'Ⓟ is for position and orientation only.';
export const COMPOSITE_DATUMS_WARNING = 'Row 2 datums must come from row 1.';
// GT1b review Minor 11 (ASME Y14.5): a composite frame's lower segment repeats its datums in the upper
// segment's order of precedence.
export const COMPOSITE_ORDER_WARNING = 'Row 2 datums must keep row 1\'s order.';
export const repeatedDatumWarning = letter => `Datum ${letter} is named twice.`;
// ⌀ (a cylindrical zone) fits straightness of an axis, orientation, position and concentricity; Ⓜ and Ⓛ fit features of
// size, so not the surface form symbols or profile; Ⓟ fits position and orientation.
export const DIAMETER_SYMBOLS = Object.freeze(['straightness', 'angularity', 'perpendicularity', 'parallelism', 'position', 'concentricity']);
export const NO_MATERIAL_SYMBOLS = Object.freeze(['flatness', 'circularity', 'cylindricity', 'lineProfile', 'surfaceProfile']);
export const PROJECTED_SYMBOLS = Object.freeze(['position', 'angularity', 'perpendicularity', 'parallelism']);
export const FINISH_VALUE_WARNING = 'Use a number above 0 for each value.';
// GT1b review Minor 8 (a warning, never blocks): ISO 1302 and ISO 21920 have no Rmax (Rz is the ISO parameter). AN1-GT1
// review2 Minor 8 (coordinator call): no µin warning, since a finish's unit is the file's by ruling (S2A, "GT1 file units")
// and the bar has no unit control, so the user could never clear it.
export const ISO_RMAX_WARNING = 'ISO 1302 has no Rmax. Use Rz.';

// A row's effective symbol: a composite frame's lower row reads the upper row's.
const rowSymbol = (gdt, index) => gdt.composite ? gdt.rows[0].sym : gdt.rows[index].sym;

// `context`: the datum letters on the model (datum flags, other than the one being edited) and whether the anchor is a
// feature of size (a cylinder face; a circle centre always is). Returns {block, message, warnings}: `block` disables
// Done, `message` is the blocking line (null when Done is simply not ready), `warnings` the inline lines.
export function validate(record, {datumLetters = [], featureOfSize = null} = {}) {
  const result = (block, message = null, warnings = []) => ({block, message, warnings: [...new Set(warnings)]});
  if (!record) return result(true);
  // Card 2.53 (R4 18A, R6 3B): an empty text no longer blocks Done; Done then removes a new one quietly, or asks before
  // deleting a saved one (gdt-controller.js done).
  if (record.type === 'text') return result(false);
  if (record.type === 'datum') {
    const letter = cleanDatumLetter(record.datum?.letter);
    if (!letter) return result(true);
    return datumLetters.includes(letter) ? result(true, datumTakenMessage(letter)) : result(false);
  }
  // GT1b: a finish needs one value line with a number; a weld needs a type (the rest are never blocking).
  if (record.type === 'finish') {
    const finish = normalizeFinish(record.finish);
    if (!finish || !finish.lines.some(line => validRoughness(line.value))) return result(true);
    const bad = finish.lines.find(line => line.value && !validRoughness(line.value));
    const iso = (record.standard || finish.standard) === 'iso';
    return result(false, null, [bad ? FINISH_VALUE_WARNING : null, iso && finish.lines.some(line => line.param === 'Rmax') ? ISO_RMAX_WARNING : null].filter(Boolean));
  }
  if (record.type === 'weld') { const weld = normalizeWeld(record.weld); return result(!weld || !WELD_TYPES.includes(weld.arrow.type)); }
  if (record.type !== 'gdt') return result(true);
  const gdt = normalizeGdt(record.gdt);
  if (!gdt) return result(true);
  const sizeFeature = featureOfSize ?? record.anchor?.target === 'centre';
  const warnings = [];
  for (let index = 0; index < gdt.rows.length; index++) {
    const row = gdt.rows[index], sym = rowSymbol(gdt, index);
    if (!sym || !row.val) return result(true, null, warnings);
    if (!validValue(row.val)) return result(true, VALUE_MESSAGE, warnings);
    const named = row.datums.filter(Boolean);
    if (FORM_SYMBOLS.includes(sym) && named.length) return result(true, formDatumMessage(sym, named[0]), warnings);
    // A composite frame's lower segment may name no datum (it refines the pattern's own location).
    if (DATUM_EXPECTED.includes(sym) && !named.length && !(gdt.composite && index > 0)) warnings.push(needsDatumWarning(sym));
    if (row.mod && !sizeFeature && !RUNOUT_SYMBOLS.includes(sym)) warnings.push(sizeFeatureWarning(row.mod));
    if (row.ext.P === true) warnings.push(PROJECTED_HEIGHT_WARNING);
    if (row.dia && !DIAMETER_SYMBOLS.includes(sym)) warnings.push(diameterMisuseWarning(sym));
    // GT1b review Minor 12: flatness of a feature of size (its derived median plane, ASME Y14.5) takes Ⓜ or Ⓛ.
    if (row.mod && NO_MATERIAL_SYMBOLS.includes(sym) && !(sym === 'flatness' && sizeFeature)) warnings.push(modifierMisuseWarning(row.mod, sym));
    if (row.ext.P && !PROJECTED_SYMBOLS.includes(sym) && !RUNOUT_SYMBOLS.includes(sym)) warnings.push(PROJECTED_MISUSE_WARNING);
    const letters = named.flatMap(cellLetters);
    const repeated = letters.find((letter, at) => letters.indexOf(letter) !== at);
    if (repeated) warnings.push(repeatedDatumWarning(repeated));
    if (gdt.composite && index > 0 && named.some(cell => !gdt.rows[0].datums.includes(cell))) warnings.push(COMPOSITE_DATUMS_WARNING);
    if (gdt.composite && index > 0) {
      const ranks = named.map(cell => gdt.rows[0].datums.indexOf(cell)).filter(rank => rank >= 0);
      if (ranks.some((rank, at) => at > 0 && rank < ranks[at - 1])) warnings.push(COMPOSITE_ORDER_WARNING);
    }
    if (row.ext.U && !PROFILE_SYMBOLS.includes(sym)) warnings.push(UNEQUAL_WARNING);
    if (RUNOUT_SYMBOLS.includes(sym)) {
      const mods = [row.mod && modifierInfo(row.mod).unicode, row.ext.P && 'Ⓟ'].filter(Boolean);
      if (mods.length) warnings.push(runoutModifierWarning(sym, mods));
    }
    for (const letter of named.flatMap(cellLetters)) if (!datumLetters.includes(letter)) warnings.push(missingDatumWarning(letter));
    if (ISO_ONLY_SYMBOLS.includes(sym) && record.standard !== 'iso') warnings.push(ASME_WITHDRAWN_WARNING);
  }
  return result(false, null, warnings);
}
// Done is enabled when nothing blocks.
export const doneEnabled = (record, context) => !validate(record, context).block;

// ---------------------------------------------------------------------------------------------------------------
// The frame grid (G2 two-row rules)
// ---------------------------------------------------------------------------------------------------------------

// A row's datum cells as drawn: up to its last named datum (the outline steps; no empty trailing cell). A composite
// frame's lower row lists its datums in the upper row's order, left-aligned (letters the upper row lacks follow).
function drawnDatums(gdt, index) {
  const row = gdt.rows[index];
  const cells = row.datums.map((cell, at) => ({cell, mod: row.datumMods[at]}));
  if (gdt.composite && index > 0) {
    const order = gdt.rows[0].datums;
    const named = cells.filter(entry => entry.cell);
    const rank = entry => { const at = order.indexOf(entry.cell); return at < 0 ? DATUM_CELLS + named.indexOf(entry) : at; };
    return named.sort((a, b) => rank(a) - rank(b));
  }
  let last = 0;
  cells.forEach((entry, at) => { if (entry.cell) last = at + 1; });
  return cells.slice(0, last);
}

// The value cell's parts in frame order: ⌀, the value (leading zero by units), the material condition, then Ⓟ with its
// height, Ⓤ with its value, Ⓕ, Ⓣ, ⟨ST⟩. Glyph parts name gdt-glyphs.js glyphs.
export function valueParts(row, units = 'mm') {
  const parts = [];
  if (row.dia) parts.push({glyph: 'diameter'});
  parts.push({text: displayValue(row.val, units)});
  if (row.mod) parts.push({glyph: modifierInfo(row.mod).glyph});
  for (const key of EXTRA_MODIFIERS) {
    const on = row.ext?.[key];
    if (!on) continue;
    parts.push({glyph: modifierInfo(key).glyph});
    if (typeof on === 'string') parts.push({text: displayValue(on, units)});
  }
  return parts;
}

// One CSS grid with shared columns: the symbol, the value, then as many datum columns as the most any row draws. Each
// column is as wide as its widest cell (auto); datum columns are equal (1fr in a shrink-to-fit grid) and at least
// --x-frame-cell-min; rows share the same height and their 1 px borders. A composite frame's one symbol cell spans its
// rows; single segments repeat the symbol per row. Cells carry 1-based grid lines.
export function frameGrid(gdtValue, {units = 'mm'} = {}) {
  const gdt = normalizeGdt(gdtValue);
  if (!gdt) return null;
  const datumRows = gdt.rows.map((_, index) => drawnDatums(gdt, index));
  const datumColumns = Math.max(0, ...datumRows.map(list => list.length));
  const cells = [];
  gdt.rows.forEach((row, index) => {
    const line = index + 1;
    if (!gdt.composite || index === 0) cells.push({kind: 'symbol', row: line, rowSpan: gdt.composite ? gdt.rows.length : 1, column: 1, sym: rowSymbol(gdt, index), source: index});
    cells.push({kind: 'value', row: line, rowSpan: 1, column: 2, parts: valueParts(row, units), source: index});
    datumRows[index].forEach((entry, at) => cells.push({kind: 'datum', row: line, rowSpan: 1, column: 3 + at, text: entry.cell,
      mod: entry.mod ? modifierInfo(entry.mod).glyph : null, source: index}));
  });
  return {rows: gdt.rows.length, columns: 2 + datumColumns, datumColumns, composite: gdt.composite, cells,
    template: `auto auto${datumColumns ? ` repeat(${datumColumns}, minmax(var(--x-frame-cell-min), 1fr))` : ''}`};
}

// ---------------------------------------------------------------------------------------------------------------
// Words: copy text, names, issue titles, the list's feature line
// ---------------------------------------------------------------------------------------------------------------

const modText = key => modifierInfo(key)?.unicode || '';
// One frame row as characters: "⌖ ⌀0.10 Ⓜ | A | B" (a gap between named datums keeps its cell: "A |  | C").
export function frameRowText(row, sym, units = 'mm') {
  const extras = EXTRA_MODIFIERS.filter(key => row.ext?.[key]).map(key => modText(key) + (typeof row.ext[key] === 'string' ? displayValue(row.ext[key], units) : ''));
  const value = [`${row.dia ? '⌀' : ''}${displayValue(row.val, units)}`, row.mod ? modText(row.mod) : '', ...extras].filter(Boolean).join(' ');
  let last = 0;
  row.datums.forEach((cell, at) => { if (cell) last = at + 1; });
  const datums = row.datums.slice(0, last).map((cell, at) => cell ? `${cell}${row.datumMods[at] ? ` ${modText(row.datumMods[at])}` : ''}` : '');
  return [[unicodeFor(sym) || '', value].filter(Boolean).join(' '), ...datums].join(' | ');
}
// GT1b: a finish "Ra 1.6, Ground, Lay X" (the process when shown); a weld side "Fillet 6, 50-150" (the type's name, its main
// size and its length-pitch or pitch); both sides "Arrow side Fillet 6; other side Fillet 6".
export function finishText(value) {
  const finish = normalizeFinish(value);
  if (!finish) return '';
  const lines = finish.lines.filter(line => line.value).map(line => `${line.param} ${displayValue(line.value, finish.unit === 'uin' ? 'in' : 'mm')}`);
  return [...lines, finish.showProcess && finish.process, finish.lay && `Lay ${finish.lay}`].filter(Boolean).join(', ');
}
export function weldSideText(side, units = 'mm') {
  if (!side) return '';
  const kind = weldKind(side.type), f = side.fields || {};
  const main = kind === 'groove' ? f.depth : kind === 'spot' ? f.diameter : f.size;
  const second = kind === 'fillet' ? f.lengthPitch : kind === 'spot' ? f.pitch : ''; // GT1b review Minor 6: the kind's own fields only
  const first = [weldName(side.type), main && displayValue(main, units)].filter(Boolean).join(' ');
  return second ? `${first}, ${second}` : first;
}
export function weldText(value) {
  const weld = normalizeWeld(value);
  if (!weld) return '';
  const other = weldOther(weld);
  return other ? `Arrow side ${weldSideText(weld.arrow, weld.units)}; other side ${weldSideText(other, weld.units)}` : weldSideText(weld.arrow, weld.units);
}
// Copy text: a frame one line per row; a datum "Datum A"; text as typed, a reference in parentheses.
export function copyText(record, {units = 'mm'} = {}) {
  if (!record) return '';
  if (record.type === 'gdt') { const gdt = normalizeGdt(record.gdt); return gdt ? gdt.rows.map((row, index) => frameRowText(row, rowSymbol(gdt, index), units)).join('\n') : ''; }
  if (record.type === 'datum') return `Datum ${record.datum?.letter || ''}`;
  if (record.type === 'text') { const text = record.text?.text || ''; return record.text?.style === 'ref' ? `(${text})` : text; }
  if (record.type === 'finish') return finishText(record.finish);
  if (record.type === 'weld') return weldText(record.weld);
  return '';
}
// The item's name (the right-click menu's header, the box tooltip): "Position frame", "Datum A", "Text".
export function itemName(record) {
  if (record?.type === 'gdt') return `${symbolName(record.gdt?.rows?.[0]?.sym)} frame`;
  if (record?.type === 'datum') return `Datum ${record.datum?.letter || ''}`;
  return TYPE_LABELS[record?.type] || 'Annotation';
}
// The box tooltip (12A: "added by" shown): "Position frame, added by Jimmy K".
export const boxTooltip = record => record?.raisedBy?.name ? `${itemName(record)}, added by ${record.raisedBy.name}` : itemName(record);
// Raise issue's title (N2A): "Position ⌀0.10 Ⓜ | A | B", "Datum A", 'Text "Deburr all edges"'. A frame names row 1.
export function issueTitle(record, {units = 'mm'} = {}) {
  if (record?.type === 'gdt') {
    const row = normalizeGdt(record.gdt)?.rows[0];
    return row ? `${symbolName(row.sym)} ${frameRowText(row, '', units)}` : 'GD&T';
  }
  if (record?.type === 'datum') return itemName(record);
  if (record?.type === 'text') return `Text "${record.text?.text || ''}"`;
  // GT1b: "Surface finish Ra 1.6, Ground", "Weld Fillet 6, 50-150".
  if (record?.type === 'finish' || record?.type === 'weld') return `${itemName(record)} ${copyText(record, {units})}`.trim();
  return itemName(record);
}
// Card 2.47 (CC140; batch-1 R4 10A, call 10): a callout's name as the "Raised from" line and batch 8's words show it, from
// the callout as data (an AnnotationView): Raise issue's title with Settings' Length ("Datum A", "Position ⌀0.10 Ⓜ | A | B",
// 'Text "Deburr all edges"'). Null for anything that is not a callout. The package exports it, so a host can name a
// callout it holds as data (5.13's "Raised from {name} on rev {N}"); the viewer's own `annotations.nameOf(id)` uses it.
export function calloutName(item, {units = 'mm'} = {}) {
  if (!item || typeof item !== 'object' || !ANNOTATION_TYPES.includes(item.type)) return null;
  return issueTitle(item, {units});
}
// Card 2.53 review fix 5 (call 15): a callout's name in the delete questions. A text longer than one line (G11's 60
// characters) is named by its first 60 and "…" inside the quotes, as the list rows and "Raised from" keep a name to one
// line; the other types, and a shorter text, keep calloutName's words.
export function questionName(item, {units = 'mm', max = TEXT_WRAP_CHARS} = {}) {
  const name = calloutName(item, {units});
  if (name === null || item.type !== 'text') return name;
  const words = String(item.text?.text || '');
  return words.length > max ? `Text "${words.slice(0, max).trimEnd()}…"` : name;
}
// The feature an item sits on, as the pin's target text: "Face 4, Base plate".
export const featureText = record => targetText(record);

// Deleting a datum named by frames: "Datum A is used by 2 frames" ("1 frame"), or null when none name it.
export function datumUseCount(records = [], letter) {
  return records.filter(record => record?.type === 'gdt' && (record.gdt?.rows || []).some(row => (row.datums || []).some(cell => cellLetters(cell).includes(letter)))).length;
}
export const datumInUseMessage = (letter, count) => count > 0 ? `Datum ${letter} is used by ${plural(count, 'frame')}` : null;
// The datum letters placed on the model (for the frames' datum menu and validation), in list order.
export const datumLettersOf = (records = [], exceptId = null) => records.filter(record => record?.type === 'datum' && record.id !== exceptId).map(record => record.datum.letter);

// Wave 7 visual check, Minor 8: an item is drawn only while its anchor part is shown (a Map of part id to shown, as main.js
// keeps it; a part missing from it counts as shown), as a pin on a hidden part hides with it (pin-visibility.js 'part').
export const anchorPartShown = (record, visibility) => !record?.anchor?.partId || visibility?.get?.(record.anchor.partId) !== false;

// ---------------------------------------------------------------------------------------------------------------
// Placing helpers: the leader end and the home spot
// ---------------------------------------------------------------------------------------------------------------

// The leader's end as drawn: 'filled' | 'open' | 'dot' | 'bar' | 'none' | 'datum-filled' | 'datum-open', or null when
// the item draws no leader (a text with its leader off). The datum triangle is filled under ASME and open under ISO (R4
// 15A; call 22).
export function leaderEndFor(record) {
  return leaderFormFor(record)?.end ?? null;
}
// Card 2.52 (batch-1 F4a; G2 C, R6 8A, R6 9A, R4 14A; the datum research): how a leader is drawn, {end, elbow}. `elbow`
// is null for a leader straight from the box to the anchor, or the datum triangle ('datum-filled' | 'datum-open') that
// stands on a flat elbow between the leader and the box. A datum's Auto: on an edge, a vertex or a hole's centre with the
// box at its first spot (boxOffset3d null), the triangle on the feature and a short line to the box; with the box dragged
// away, the filled arrow on the feature, the leader, the elbow and the triangle; on a face, dragged or not, the dot, the
// leader, the elbow and the triangle. Dot and Arrow draw the elbow form with that end; Triangle the triangle on the anchor.
export function leaderFormFor(record) {
  if (!record) return null;
  if (record.type === 'datum') {
    const triangle = record.standard === 'iso' ? 'datum-open' : 'datum-filled';
    const choice = datumEndOf(record);
    const onFace = record.anchor?.target === 'face';
    const end = choice === 'dot' ? 'dot' : choice === 'arrow' ? 'filled' : choice === 'triangle' ? triangle
      : onFace ? 'dot' : record.boxOffset3d ? 'filled' : triangle;
    return {end, elbow: end === triangle ? null : triangle};
  }
  if (record.type === 'text') return record.leader?.enabled === false ? null : {end: TEXT_ENDS.includes(record.leader?.end) ? record.leader.end : 'filled', elbow: null};
  return {end: FIXED_END[record.type] || 'filled', elbow: null};
}

// The home spot (option A): the box up and right of the anchor, about 60 px along a 45° leader, flipped to up-left,
// down-right, then down-left when it would leave the stage or cover another annotation's box, a pin head or a Measure
// tag. `anchor` is the anchor's screen point, `size` the box's, `bounds` the stage's, `blocked` rects to stay clear of.
// `port` is where the leader leaves the box for a corner: the near corner by default; a datum flag leaves from its
// bottom or top middle ('middle'). Returns the box rect with its corner name. Not stored: an undragged box re-homes.
export const HOME_DISTANCE_PX = 60;
export const HOME_CORNERS = Object.freeze(['up-right', 'up-left', 'down-right', 'down-left']);
// Wave 6 visual check, Major 2: a box meeting chrome slides this far clear of it, at most NUDGE_MAX_PX from its corner.
export const NUDGE_GAP_PX = 4;
export const NUDGE_MAX_PX = 120;
// GT1b: `attach` ({x, y} in the box) puts that point (a weld's arrow end, a finish's vee tip) exactly at the spot, on
// every corner (review Major 3: the leader then never crosses the box). The corners where the box's body lies away from
// the anchor are tried first (a weld whose arrow end is on the left of its line: the right corners; a finish, whose tip
// is at its bottom: the up corners), in HOME_CORNERS order among equals; a body within 15% of the attach point on an axis
// counts as facing either way on that axis. A corner whose box would leave the stage (a weld near the right edge, a finish
// near the top) is slid inside it: a facing corner slid in wins over a corner that sends the leader across the box, and an
// exact corner over a slid one that faces as well; no box covers its anchor while another place exists (AN1-GT1 review2,
// Major 2). The rect says `clamped` then.
// Wave 6 visual check, Major 2: `walls` are the chrome (the view pill open or at rest, the side card overlay and rail, the
// tree, the pill...), kept apart from `blocked` (other boxes, pin heads, tags): with every corner blocked, the spot is the
// least covered one, and never one under chrome while a spot clear of it exists. `bounds` is the stage the side card leaves.
export function homeSpot({anchor, size, bounds, blocked = [], walls = [], distance = HOME_DISTANCE_PX, port = 'corner', padding = 8, attach = null} = {}) {
  const step = distance / Math.SQRT2;
  const place = corner => {
    const right = corner.endsWith('right'), up = corner.startsWith('up');
    const px = anchor.x + (right ? step : -step), py = anchor.y + (up ? -step : step);
    if (attach) return {corner, x: px - attach.x, y: py - attach.y, width: size.width, height: size.height};
    const x = port === 'middle' ? px - size.width / 2 : right ? px : px - size.width;
    const y = up ? py - size.height : py;
    return {corner, x, y, width: size.width, height: size.height};
  };
  const facing = corner => {
    if (!attach) return 0;
    const bodyX = size.width / 2 - attach.x, bodyY = size.height / 2 - attach.y;
    const right = corner.endsWith('right'), up = corner.startsWith('up');
    const awayX = Math.abs(bodyX) < size.width * 0.15 || (right ? bodyX > 0 : bodyX < 0);
    const awayY = Math.abs(bodyY) < size.height * 0.15 || (up ? bodyY < 0 : bodyY > 0);
    return (awayX ? 0 : 1) + (awayY ? 0 : 1);
  };
  // Wave 6 visual check, Minor 3: the tip faces the anchor. A box whose attach point sits at its top or bottom (a finish's
  // vee tip) only takes the corners where its body lies away from the anchor on that axis (a down corner put the body over
  // the leader); the stage's edge slides it inside rather than flipping it.
  const bodyY = attach ? size.height / 2 - attach.y : 0;
  const tipped = attach && Math.abs(bodyY) >= size.height * 0.15;
  const corners = [...HOME_CORNERS].filter(corner => !tipped || (corner.startsWith('up') ? bodyY < 0 : bodyY > 0)).sort((a, b) => facing(a) - facing(b));
  const inside = rect => !bounds || (rect.x >= padding && rect.y >= padding && rect.x + rect.width <= bounds.width - padding && rect.y + rect.height <= bounds.height - padding);
  const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const area = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const covering = (rect, list) => list.reduce((sum, other) => sum + area(rect, other), 0);
  const free = rect => !blocked.some(other => overlaps(rect, other)) && !walls.some(other => overlaps(rect, other));
  // AN1-GT1 review2, Major 2: a box never covers its own anchor while another place exists.
  const clear = rect => !(anchor.x >= rect.x && anchor.x <= rect.x + rect.width && anchor.y >= rect.y && anchor.y <= rect.y + rect.height);
  // Kept inside the stage: the corner's box slid in on each axis (a weld's box near the right edge, a finish's near the top,
  // where no corner puts the attach point on the spot and stays in view). The leader still runs from the attach point.
  const clamp = rect => {
    if (!bounds) return rect;
    const x = Math.max(padding, Math.min(rect.x, bounds.width - padding - rect.width));
    const y = Math.max(padding, Math.min(rect.y, bounds.height - padding - rect.height));
    return x === rect.x && y === rect.y ? rect : {...rect, x, y, clamped: true};
  };
  // Each corner on its spot when that fits the stage, else slid inside; ranked by facing, then exact before slid, then the
  // HOME_CORNERS order (a plain box still flips to an exact corner before sliding).
  // A corner slid inside the stage over its own anchor (a finish at the top-right corner: both up corners clamp onto it)
  // slides on sideways until the anchor is outside it, keeping its side of the anchor (fix-round review, Minor 2).
  const sideways = rect => {
    if (!rect.clamped || clear(rect)) return rect;
    const moves = [anchor.x + NUDGE_GAP_PX, anchor.x - rect.width - NUDGE_GAP_PX].map(x => clamp({...rect, x})).filter(clear)
      .sort((a, b) => Math.abs(a.x - rect.x) - Math.abs(b.x - rect.x));
    return moves[0] ? {...moves[0], clamped: true} : rect;
  };
  const spots = corners.map(place).map(rect => (inside(rect) ? rect : sideways(clamp(rect))))
    .sort((a, b) => facing(a.corner) - facing(b.corner) || Number(Boolean(a.clamped)) - Number(Boolean(b.clamped)));
  const first = spots.find(rect => free(rect) && clear(rect));
  if (first) return first;
  // A corner that meets chrome, or (wave 6 visual check, Minor 3) another box or a pin head, slides just clear of it (left,
  // right, above or below what it meets, inside the stage): the smallest such move that leaves the box clear of every wall
  // and of its anchor, and of everything else when it can. Marked `nudged`.
  const hitsWall = rect => walls.some(other => overlaps(rect, other));
  const movesOf = (rect, wall) => [
    {...rect, x: wall.x - rect.width - NUDGE_GAP_PX}, {...rect, x: wall.x + wall.width + NUDGE_GAP_PX},
    {...rect, y: wall.y - rect.height - NUDGE_GAP_PX}, {...rect, y: wall.y + wall.height + NUDGE_GAP_PX},
  ].map(moved => ({...moved, nudged: true, move: Math.abs(moved.x - rect.x) + Math.abs(moved.y - rect.y)}));
  const obstacles = [...walls, ...blocked];
  const nudges = spots.filter(rect => !free(rect))
    .flatMap(rect => obstacles.filter(other => overlaps(rect, other)).flatMap(other => movesOf(rect, other)))
    .filter(moved => moved.move <= NUDGE_MAX_PX && inside(moved) && !hitsWall(moved) && clear(moved))
    .sort((a, b) => Number(!free(a)) - Number(!free(b)) || covering(a, blocked) - covering(b, blocked) || a.move - b.move);
  if (nudges[0] && free(nudges[0])) return nudges[0];
  // Wave 7 visual check, Minor 9: when every corner and every one-wall slide still meets chrome (at 800 with the side card
  // and the view pill open, a 182 px weld has 106 px between the tree and the pill), the box looks for a place clear of
  // every wall: it slides on both axes (up to NUDGE_MAX_PX from its corner; boxes may cover each other), else takes the
  // nearest place clear of the chrome, before it settles under chrome. Candidates line up with the walls' edges and the
  // stage's. Among the slides, a tipped box (a finish) keeps its tip toward the anchor where such a place exists.
  const tipOk = rect => !tipped || (bodyY < 0 ? rect.y + attach.y <= anchor.y + 0.5 : rect.y + attach.y >= anchor.y - 0.5);
  const scan = bounds && walls.length && ![...spots, ...nudges].some(rect => !hitsWall(rect)) ? scanned() : [];
  function scanned() {
    const xs = new Set([padding, bounds.width - padding - size.width, ...spots.map(rect => rect.x),
      ...walls.flatMap(wall => [wall.x - size.width - NUDGE_GAP_PX, wall.x + wall.width + NUDGE_GAP_PX])]);
    const ys = new Set([padding, bounds.height - padding - size.height, ...spots.map(rect => rect.y),
      ...walls.flatMap(wall => [wall.y - size.height - NUDGE_GAP_PX, wall.y + wall.height + NUDGE_GAP_PX])]);
    const out = [];
    for (const x of xs) for (const y of ys) {
      const rect = {x, y, width: size.width, height: size.height};
      if (!inside(rect) || !clear(rect)) continue;
      const from = spots.map(spot => ({spot, move: Math.hypot(x - spot.x, y - spot.y)})).sort((a, b) => a.move - b.move)[0];
      out.push({...rect, corner: from.spot.corner, nudged: true, move: from.move});
    }
    return out;
  }
  const away = scan.filter(rect => !hitsWall(rect)).map(rect => ({rect, tip: tipOk(rect), near: rect.move <= NUDGE_MAX_PX, soft: covering(rect, blocked)}))
    // Review Minor 1: a slide (within NUDGE_MAX_PX) first, the tip rule choosing among those; near ones by least covered
    // then shortest move, far ones (the nearest place clear of the chrome) by shortest move then least covered.
    .sort((a, b) => Number(!a.near) - Number(!b.near) || Number(!a.tip) - Number(!b.tip)
      || (a.near ? a.soft - b.soft || a.rect.move - b.rect.move : a.rect.move - b.rect.move || a.soft - b.soft));
  if (away[0]) return away[0].rect;
  // Least covered: never under a hard wall (the view pill, open or at rest) while a place clear of it exists; then clear of
  // chrome first, then clear of the anchor, then the least chrome, then the least of the rest.
  const hard = walls.filter(wall => wall.hard);
  const ranked = [...spots, ...nudges, ...scan].map((rect, index) => ({rect, index, hard: covering(rect, hard), wall: covering(rect, walls), soft: covering(rect, blocked), clear: clear(rect)}))
    .sort((a, b) => Number(a.hard > 0) - Number(b.hard > 0) || Number(a.wall > 0) - Number(b.wall > 0) || Number(!a.clear) - Number(!b.clear) || a.wall - b.wall || a.soft - b.soft || a.index - b.index);
  return ranked[0].rect;
}

// ---------------------------------------------------------------------------------------------------------------
// Stage 2 helpers: the placing kinds, the typed zone height, a curved face
// ---------------------------------------------------------------------------------------------------------------

// Placing (card item 5, fit review Major 5): Auto's kinds with snapping on, narrowed by the Snap menu's chosen kinds only
// while Snap is on, whatever Selection Mode says (Component mode or Snap off never leave the toast stuck or edges
// unpickable). Wireframe drops faces as Auto does.
export function placingSnapKinds({snapOn = true, chosen = null, wireframe = false} = {}) {
  const base = commentSnapKinds('auto', {snapping: true, wireframe});
  if (!snapOn || !chosen) return base;
  const keep = cleanKinds(chosen);
  return base.filter(kind => keep.includes(kind));
}

// Ⓟ's height as typed in the modifiers menu: empty keeps Ⓟ on with no height (the warning shows), else the height.
export const zoneFromTyped = value => { const text = typeof value === 'string' ? value.trim() : ''; return text ? text.slice(0, 16) : true; };

// A curved face (a cylinder, cone or sphere: the lab's stand-in for a feature of size, since it has no feature recognition):
// its triangles' normals spread by more than `limitDeg`. Pure, on the part's display shape.
export function faceCurved(shape, faceIndex, {limitDeg = 10} = {}) {
  const counts = shape?.triangles_per_face, triangles = shape?.triangles, vertices = shape?.vertices;
  if (!counts || !triangles || !vertices || !Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= counts.length) return false;
  let first = 0;
  for (let face = 0; face < faceIndex; face++) first += Number(counts[face]) || 0;
  const count = Number(counts[faceIndex]) || 0;
  const vertex = index => [vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]];
  const cosLimit = Math.cos(limitDeg * Math.PI / 180);
  let reference = null;
  for (let t = first; t < first + count; t++) {
    const a = vertex(triangles[t * 3]), b = vertex(triangles[t * 3 + 1]), c = vertex(triangles[t * 3 + 2]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = unit([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
    if (!normal) continue;
    if (!reference) { reference = normal; continue; }
    if (normal[0] * reference[0] + normal[1] * reference[1] + normal[2] * reference[2] < cosLimit) return true;
  }
  return false;
}
