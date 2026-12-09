// Card GT1a build 3: the GD&T glyph library (GT1b adds the weld and surface finish half).
//
// Licence note. Every path here is drawn for Kyumi in the lab's own style, on the 16 grid, stroke 1.3 at 16 (scaled with
// the size). Seeds and checks, none copied: the characteristic and modifier geometry was seeded from the proportions of
// lini (github.com/monfa-red/lini, MIT licence) and checked against the public-domain Y14.5-2018 font (Micronus) and the
// proportions of ASME Y14.5-2018 Nonmandatory Appendix C (proportions are facts; no figure is reproduced). The CC0 and
// public-domain Wikimedia Commons GD&T SVGs were a cross-check only. Nothing is taken from the LGPL TechDraw symbol
// set. The modifier letters are drawn strokes, never a font glyph, so they sit centred in their circles in every
// browser and theme. Each glyph's seed and what was redrawn: reports/GT1a/glyph-sources.md.
//
// Pure: strings only, no DOM. `glyph(name, size)` returns inline SVG markup in currentColor.

const n = value => Number(value.toFixed(2));
const C = (x, y, r) => `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0z`;
const rad = deg => deg * Math.PI / 180;
// A line through (cx, cy) at `deg` from the horizontal (screen y up), `half` long each way.
function lineAt(cx, cy, deg, half) {
  const dx = Math.cos(rad(deg)) * half, dy = Math.sin(rad(deg)) * half;
  return `M${n(cx - dx)} ${n(cy + dy)}L${n(cx + dx)} ${n(cy - dy)}`;
}
// A filled arrowhead with its tip at (x, y), pointing along `deg`, `len` long and `w` wide.
function head(x, y, deg, len = 3.6, w = 3) {
  const ux = Math.cos(rad(deg)), uy = -Math.sin(rad(deg)), px = -uy * w / 2, py = ux * w / 2;
  const bx = x - ux * len, by = y - uy * len;
  return `M${n(x)} ${n(y)}L${n(bx + px)} ${n(by + py)}L${n(bx - px)} ${n(by - py)}Z`;
}

// ---------------------------------------------------------------------------------------------------------------
// The 14 characteristics (ASME Y14.5-2018 has 12; ISO 1101 adds concentricity and symmetry), ⌀ and the datum flag
// ---------------------------------------------------------------------------------------------------------------

// Cylindricity: a circle with two tangents at 60°.
const cylR = 3.6;
// The offset from the centre is perpendicular to the 60° line (at -30°); screen y runs down.
const cylTangent = side => { const nx = Math.cos(rad(-30)) * cylR * side, ny = Math.sin(rad(-30)) * cylR * side; return lineAt(8 + nx, 8 - ny, 60, 5.6); };
// Circular runout: one arrow at 45°, tip up right. Total runout: two arrows on a base line.
const RUN_TIP = [12.6, 3.4];

const SPECS = {
  straightness: {g: ['M2 8h12']},
  // A parallelogram with 60° sides.
  flatness: {g: [`M2 11.5L${n(2 + 7 * Math.tan(rad(30)))} 4.5H14L${n(14 - 7 * Math.tan(rad(30)))} 11.5Z`]},
  circularity: {g: [C(8, 8, 5.4)]},
  cylindricity: {g: [C(8, 8, cylR), cylTangent(1), cylTangent(-1)]},
  // 30° between the legs.
  angularity: {g: [`M2 12.5H14M2 12.5L14 ${n(12.5 - 12 * Math.tan(rad(30)))}`]},
  perpendicularity: {g: ['M2 13H14M8 13V3']},
  // Two lines at 60°.
  parallelism: {g: [lineAt(6, 8, 60, 5.6), lineAt(10, 8, 60, 5.6)]},
  position: {g: [C(8, 8, 3.9), 'M8 1.8v12.4M1.8 8h12.4']},
  lineProfile: {g: ['M2 11a6 6 0 0 1 12 0']},
  surfaceProfile: {g: ['M2 11a6 6 0 0 1 12 0Z']},
  circularRunout: {g: [`M3.4 12.6L${n(RUN_TIP[0] - 2)} ${n(RUN_TIP[1] + 2)}`], f: [head(RUN_TIP[0], RUN_TIP[1], 45)]},
  totalRunout: {g: ['M1.6 13.6h12.8', 'M3.2 13.6L8.4 5.6', 'M8.4 13.6L13.6 5.6'], f: [head(9.5, 3.9, 57), head(14.7, 3.9, 57)]},
  concentricity: {g: [C(8, 8, 5.6), C(8, 8, 2.8)]},
  symmetry: {g: ['M1.8 8h12.4', 'M4.4 5h7.2', 'M4.4 11h7.2']},
  // ⌀: a circle crossed by a stroke at 60° that runs past it.
  diameter: {g: [C(8, 8, 4.3), lineAt(8, 8, 60, 6.6)]},
  // The datum feature symbol: the letter box on a stem ending in the filled triangle.
  datumFlag: {g: ['M4.5 1.5h7v7h-7z', 'M8 8.5v3'], f: ['M5.2 14.6h5.6L8 11.4z']},
};

// ---------------------------------------------------------------------------------------------------------------
// Modifiers: centred drawn circles (and the statistical box), with drawn letters
// ---------------------------------------------------------------------------------------------------------------

// Letter strokes in a 4.4 x 6 cell centred on (cx, 8).
const LETTERS = {
  M: cx => `M${n(cx - 2.3)} 11V5l2.3 3.9 2.3-3.9v6`,
  L: cx => `M${n(cx - 1.7)} 5v6h3.6`,
  P: cx => `M${n(cx - 1.8)} 11V5h2a1.75 1.75 0 0 1 0 3.5h-2`,
  U: cx => `M${n(cx - 2.1)} 5v3.8a2.1 2.1 0 0 0 4.2 0V5`,
  F: cx => `M${n(cx - 1.6)} 11V5h3.4M${n(cx - 1.6)} 8h2.7`,
  T: cx => `M${n(cx - 2.3)} 5h4.6M${n(cx)} 5v6`,
  S: cx => `M${n(cx + 1.9)} 5.8c-.5-.6-1.2-.9-2-.9-1.2 0-2 .6-2 1.5 0 2 4.1 1.1 4.1 3.2 0 .9-.9 1.5-2.1 1.5-.9 0-1.7-.3-2.2-.9`,
};
const circled = letter => ({g: [C(8, 8, 6.6)], letters: [LETTERS[letter](8)], lw: 1.2});
SPECS.modM = circled('M');
SPECS.modL = circled('L');
SPECS.modP = circled('P');
SPECS.modU = circled('U');
SPECS.modF = circled('F');
SPECS.modT = circled('T');
// ⟨ST⟩, the statistical tolerance: ST in an elongated hexagon, 24 wide.
SPECS.modST = {w: 24, g: ['M4 2.5h16l3 5.5-3 5.5H4L1 8z'], letters: [LETTERS.S(9.6), LETTERS.T(14.6)], lw: 1.2};

// ---------------------------------------------------------------------------------------------------------------
// The five type glyphs (the GD&T split and dropdown) and the list glyph
// ---------------------------------------------------------------------------------------------------------------

SPECS.typeGdt = {g: [C(8, 8, 4.2), 'M8 1.8v12.4M1.8 8h12.4']};
SPECS.typeDatum = SPECS.datumFlag;
SPECS.typeText = {g: ['M3.5 3.5h9M8 3.5v9M6 12.5h4']};
SPECS.typeFinish = {g: ['M2.5 9.5l3 4 5.5-11h4']};
SPECS.typeWeld = {g: ['M1.5 12h9M10.5 12l3.5-7'], f: ['M4 12l3-3v3z']};
SPECS.list = {g: ['M5.5 4h8M5.5 8h8M5.5 12h8'], f: [C(2.5, 4, 0.8), C(2.5, 8, 0.8), C(2.5, 12, 0.8)]};

// ---------------------------------------------------------------------------------------------------------------
// GT1b: the weld half (AWS A2.4: the 16 basic symbols, three contours, the all-around circle, the field flag, the tail) and
// the surface finish half (ISO 1302 / ASME Y14.36: the three vees and the lay symbols). Own drawings on the same rules;
// the CC0 ISO 2553 SVGs (Cdang, Wikimedia) and the public-domain WeldSymbols font were a cross-check only; nothing from the
// LGPL TechDraw set. reports/GT1b/glyph-sources.md lists each.
// ---------------------------------------------------------------------------------------------------------------

// Each weld symbol in its own frame: the reference line is y 0, the symbol stands above it (negative y), about 7 units tall
// and centred on x 0. weld-symbol.js draws them below the line for the arrow side (mirrored) and above for the other side.
export const WELD_SHAPES = Object.freeze({
  fillet: {g: ['M-3.5 0V-7L3.5 0']},
  square: {g: ['M-2 0V-7M2 0V-7']},
  v: {g: ['M-4 -7L0 0L4 -7']},
  bevel: {g: ['M-2.5 0V-7M-2.5 0L3.5 -7']},
  u: {g: ['M0 0V-3', 'M-4 -7A4 4 0 0 0 4 -7']},
  j: {g: ['M-2.5 0V-7', 'M-2.5 -2.5Q2.5 -2.5 3.5 -7']},
  flarev: {g: ['M-4 -7Q-1 -3.5 -1 0M4 -7Q1 -3.5 1 0']},
  flarebevel: {g: ['M-2.5 0V-7', 'M4 -7Q0.5 -3.5 0.5 0']},
  scarf: {g: ['M-3 0L0 -7M0 0L3 -7']},
  plug: {g: ['M-4 0V-4H4V0']},
  spot: {g: [C(0, -3.5, 3.5)]},
  seam: {g: [C(0, -3.5, 3.5), 'M-6 -2H6M-6 -5H6']},
  stud: {g: [C(0, -3.5, 3.5), 'M-2.4 -5.9L2.4 -1.1M2.4 -5.9L-2.4 -1.1']},
  back: {g: ['M-4 0A4 4 0 0 1 4 0']},
  surf: {g: ['M-5 0A2.5 2.5 0 0 1 0 0A2.5 2.5 0 0 1 5 0']},
  edge: {g: ['M-3 0V-5.5M3 0V-5.5M-3 -5.5H3']},
});
// The 16 in the type menu's groups (G5 3A), with their names.
const W = (key, name) => Object.freeze({key, name});
export const WELD_GROUPS = Object.freeze([
  Object.freeze({label: 'Fillet', symbols: Object.freeze([W('fillet', 'Fillet')])}),
  Object.freeze({label: 'Grooves', symbols: Object.freeze([W('square', 'Square groove'), W('v', 'V groove'), W('bevel', 'Bevel groove'), W('u', 'U groove'),
    W('j', 'J groove'), W('flarev', 'Flare-V groove'), W('flarebevel', 'Flare-bevel groove'), W('scarf', 'Scarf')])}),
  Object.freeze({label: 'Plug and spot', symbols: Object.freeze([W('plug', 'Plug or slot'), W('spot', 'Spot'), W('seam', 'Seam'), W('stud', 'Stud')])}),
  Object.freeze({label: 'Others', symbols: Object.freeze([W('back', 'Back or backing'), W('surf', 'Surfacing'), W('edge', 'Edge')])}),
]);
export const WELD_TYPES = Object.freeze(WELD_GROUPS.flatMap(group => group.symbols.map(symbol => symbol.key)));
export const weldName = key => WELD_GROUPS.flatMap(group => group.symbols).find(symbol => symbol.key === key)?.name || 'Weld';
const weldIcon = key => ({g: WELD_SHAPES[key].g.map(d => d), tf: 'translate(8 12.5)', base: true});
for (const key of Object.keys(WELD_SHAPES)) SPECS[`weld${key[0].toUpperCase()}${key.slice(1)}`] = weldIcon(key);
// Contours (above the symbol): flush, convex, concave; the all-around circle; the field flag; the tail.
SPECS.contourFlush = {g: ['M2 8h12']};
SPECS.contourConvex = {g: ['M2 10Q8 4 14 10']};
SPECS.contourConcave = {g: ['M2 6Q8 12 14 6']};
SPECS.allAround = {g: [C(8, 8, 4.5)]};
SPECS.fieldWeld = {g: ['M5 14V2.5'], f: ['M5 2.5L12.5 5L5 7.5Z']};
SPECS.weldTail = {g: ['M2 8h6', 'M8 8l6 -5M8 8l6 5']};
// The surface finish vees (ISO 1302 Annex A shapes at 16: legs at 60°, the short leg 1.4 and the long 3 letter heights).
const VEE = 'M3.3 7.6L6 12.2L11.8 2.2';
SPECS.finishAny = {g: [VEE]};
SPECS.finishRequired = {g: [VEE, 'M3.3 7.6H8.7']};
SPECS.finishProhibited = {g: [VEE, C(6, 8.9, 1.9)]};
// The lay symbols (ISO 1302 / ASME Y14.36): = ⊥ X M C R P, drawn letters.
const cxLetter = {X: cx => `M${n(cx - 2.2)} 5L${n(cx + 2.2)} 11M${n(cx + 2.2)} 5L${n(cx - 2.2)} 11`, C: cx => `M${n(cx + 2.1)} 5.9A3 3 0 1 0 ${n(cx + 2.1)} 10.1`,
  R: cx => `M${n(cx - 1.8)} 11V5h2a1.6 1.6 0 0 1 0 3.2h-2M${n(cx + 0.2)} 8.2L${n(cx + 2)} 11`};
SPECS.layParallel = {g: ['M4 6.5h8M4 9.5h8']};
SPECS.layPerpendicular = {g: ['M4 12h8M8 12V4']};
SPECS.layCrossed = {g: [cxLetter.X(8)]};
SPECS.layMulti = {letters: [LETTERS.M(8)]};
SPECS.layCircular = {letters: [cxLetter.C(8)]};
SPECS.layRadial = {letters: [cxLetter.R(8)]};
SPECS.layParticulate = {letters: [LETTERS.P(8)]};
export const LAY_ROWS = Object.freeze([['', 'None', null], ['=', 'Parallel to the view', 'layParallel'], ['⊥', 'Perpendicular', 'layPerpendicular'],
  ['X', 'Crossed', 'layCrossed'], ['M', 'Multidirectional', 'layMulti'], ['C', 'Circular', 'layCircular'], ['R', 'Radial', 'layRadial'], ['P', 'Particulate', 'layParticulate']]
  .map(([key, name, glyphName]) => Object.freeze({key, name, glyph: glyphName})));
export const FINISH_TYPES = Object.freeze([['any', 'Any process', 'finishAny'], ['required', 'Material removal required', 'finishRequired'],
  ['prohibited', 'Material removal not allowed', 'finishProhibited']].map(([key, name, glyphName]) => Object.freeze({key, name, glyph: glyphName})));

// ---------------------------------------------------------------------------------------------------------------
// Names, groups, Unicode
// ---------------------------------------------------------------------------------------------------------------

export const GLYPH_NAMES = Object.freeze(Object.keys(SPECS));

// The 14 characteristics in their menu groups (the symbol menu's order), each with its name, its need (the symbol
// menu's title shows it in brackets) and its category. `iso` marks the two ISO 1101 symbols ASME Y14.5-2018 withdrew.
const S = (key, name, need, category, iso = false) => Object.freeze({key, name, need, category, iso});
export const SYMBOLS = Object.freeze([
  S('straightness', 'Straightness', 'no datum', 'form'),
  S('flatness', 'Flatness', 'no datum', 'form'),
  S('circularity', 'Circularity', 'no datum', 'form'),
  S('cylindricity', 'Cylindricity', 'no datum', 'form'),
  S('angularity', 'Angularity', 'needs a datum and a basic angle', 'orientation'),
  S('perpendicularity', 'Perpendicularity', 'needs at least one datum', 'orientation'),
  S('parallelism', 'Parallelism', 'needs at least one datum', 'orientation'),
  S('position', 'Position', 'needs at least one datum', 'location'),
  S('concentricity', 'Concentricity', 'needs a datum axis', 'location', true),
  S('symmetry', 'Symmetry', 'needs at least one datum', 'location', true),
  S('lineProfile', 'Line profile', 'datums optional', 'profile'),
  S('surfaceProfile', 'Surface profile', 'datums optional', 'profile'),
  S('circularRunout', 'Circular runout', 'needs a datum axis', 'runout'),
  S('totalRunout', 'Total runout', 'needs a datum axis', 'runout'),
]);
export const SYMBOL_KEYS = Object.freeze(SYMBOLS.map(symbol => symbol.key));
export const symbolInfo = key => SYMBOLS.find(symbol => symbol.key === key) || null;
const GROUP_ORDER = [['form', 'Form'], ['orientation', 'Orientation'], ['location', 'Location'], ['profile', 'Profile'], ['runout', 'Runout']];
// Every group with every symbol (ISO 1101's set). The menu under ASME uses symbolGroups('asme'), which drops the two.
export const SYMBOL_GROUPS = Object.freeze(GROUP_ORDER.map(([category, label]) => Object.freeze({category, label,
  symbols: Object.freeze(SYMBOLS.filter(symbol => symbol.category === category))})));
export const symbolGroups = (standard = 'asme') => SYMBOL_GROUPS.map(group => ({...group,
  symbols: group.symbols.filter(symbol => standard === 'iso' || !symbol.iso)}));

// The modifiers, in frame order after the value (the material condition first).
const M = (key, name, label, glyphName, unicode) => Object.freeze({key, name, label, glyph: glyphName, unicode});
export const MODIFIERS = Object.freeze([
  M('M', 'MMC', 'Maximum material condition', 'modM', 'Ⓜ'),
  M('L', 'LMC', 'Least material condition', 'modL', 'Ⓛ'),
  M('P', 'Projected', 'Projected tolerance zone', 'modP', 'Ⓟ'),
  M('U', 'Unequal', 'Unequally disposed profile', 'modU', 'Ⓤ'),
  M('F', 'Free state', 'Free state', 'modF', 'Ⓕ'),
  M('T', 'Tangent plane', 'Tangent plane', 'modT', 'Ⓣ'),
  M('ST', 'Statistical', 'Statistical tolerance', 'modST', '⟨ST⟩'),
]);
export const modifierInfo = key => MODIFIERS.find(modifier => modifier.key === key) || null;

// The Unicode string of a glyph, for its accessible name and Copy text; null where Unicode has no code point (the
// datum flag, the type glyphs other than GD&T's ⌖, the list glyph).
const UNICODE = Object.freeze({
  straightness: '⏤', flatness: '⏥', circularity: '○', cylindricity: '⌭', angularity: '∠', perpendicularity: '⟂', parallelism: '∥',
  position: '⌖', lineProfile: '⌒', surfaceProfile: '⌓', circularRunout: '↗', totalRunout: '⌰', concentricity: '◎', symmetry: '⌯',
  diameter: '⌀', typeGdt: '⌖',
  // GT1b: the finish vee and the lay symbols that have code points.
  finishAny: '√', layParallel: '=', layPerpendicular: '⊥', layCrossed: 'X', layMulti: 'M', layCircular: 'C', layRadial: 'R', layParticulate: 'P', allAround: '○',
  ...Object.fromEntries(MODIFIERS.map(modifier => [modifier.glyph, modifier.unicode])),
});
export const unicodeFor = name => UNICODE[name] ?? null;

// ---------------------------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------------------------

export const GLYPH_STROKE = 1.3;

function svg(spec, size) {
  const vw = spec.w || 16;
  const width = n(size * vw / 16);
  const parts = [];
  // GT1b: a weld symbol's icon shows the reference line faintly under it.
  if (spec.base) parts.push(`<path d="M1 12.5h14" fill="none" stroke="currentColor" stroke-width="${GLYPH_STROKE}" stroke-opacity=".35"/>`);
  const open = spec.tf ? `<g transform="${spec.tf}">` : '', close = spec.tf ? '</g>' : '';
  parts.push(open);
  for (const d of spec.f || []) parts.push(`<path d="${d}" fill="currentColor" stroke="none"/>`);
  if (spec.g?.length) parts.push(`<g fill="none" stroke="currentColor" stroke-width="${spec.lw || GLYPH_STROKE}" stroke-linecap="round" stroke-linejoin="round">${spec.g.map(d => `<path d="${d}"/>`).join('')}</g>`);
  if (spec.letters?.length) parts.push(`<g fill="none" stroke="currentColor" stroke-width="${GLYPH_STROKE}" stroke-linecap="round" stroke-linejoin="round">${spec.letters.map(d => `<path d="${d}"/>`).join('')}</g>`);
  parts.push(close);
  return `<svg class="ic gdt-gl" viewBox="0 0 ${vw} 16" width="${width}" height="${size}" aria-hidden="true" focusable="false">${parts.join('')}</svg>`;
}

// `name` is one of GLYPH_NAMES; `size` the height in px (16 by default). An unknown name gives ''.
export function glyph(name, size = 16) {
  const spec = Object.hasOwn(SPECS, name) ? SPECS[name] : null;
  return spec ? svg(spec, Number(size) > 0 ? Number(size) : 16) : '';
}
// The glyph's width at a size (⟨ST⟩ is 1.5 times as wide as it is tall).
export const glyphWidth = (name, size = 16) => Object.hasOwn(SPECS, name) ? n(size * (SPECS[name].w || 16) / 16) : 0;
