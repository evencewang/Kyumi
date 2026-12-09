import {pinIcon} from './measure-tag.js';

// Card U1: the glyphs of the tool row and its dropdowns, the turn 4 1A set (stroked 1.6, 16 grid), copied from Claude
// Design's cad-kit.js (turn 4). `glyph(name, size)` returns inline SVG markup in currentColor; row.js fills every
// `[data-glyph]` slot with it. Stroked specs (SB) win over the filled set (SA), as cad-kit's A20 does.
const C = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const Rr = (x, y, w, h) => `M${x} ${y}h${w}v${h}h${-w}z`;
// A rounded rectangle (SVG <rect rx>) as a path.
const RR = (x, y, w, h, r) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
const KS = 'M1.8 5.5V1.8h3.7M10.5 1.8h3.7v3.7M14.2 10.5v3.7h-3.7M5.5 14.2H1.8v-3.7';
const EYES = 'M1.2 8C2.6 5 5.1 3.6 8 3.6S13.4 5 14.8 8C13.4 11 10.9 12.4 8 12.4S2.6 11 1.2 8z';
const SQ = Rr(2.5, 3.5, 10, 10);
const UNDO_S = ['M5.5 2.8 2.5 5.8l3 3', 'M2.8 5.8h7.2a3.4 3.4 0 0 1 0 6.8H6'];
// Card UX3: the iso cube's three faces (top, left = front, right) as outlines at 1.4, plus the face a view glyph fills.
const CUBE_TOP = 'M8 1.6 14 4.9 8 8.2 2 4.9z';
const CUBE_LEFT = 'M2 4.9 8 8.2 8 14.6 2 11.3z';
const CUBE_RIGHT = 'M8 8.2 14 4.9 14 11.3 8 14.6z';
const cube = fill => ({g: [{d: [CUBE_TOP, CUBE_LEFT, CUBE_RIGHT], w: 1.4}], ...fill});

const SPECS = {
  measure: {g: [{d: ['M2.3 10.6 10.6 2.3l3.1 3.1-8.3 8.3z', 'M5.2 7.7l1.3 1.3M7.2 5.7l1.3 1.3M9.2 3.7l1.3 1.3']}]},
  section: {g: [{d: ['M3 5.5 8 3l5 2.5v5L8 13l-5-2.5z', 'M1.2 8h13.6']}]},
  explode: {g: [{d: ['M5.5 5.5h5v5h-5z', 'M3.5 3.5 1.5 1.5M12.5 3.5l2-2M3.5 12.5l-2 2M12.5 12.5l2 2']}]},
  display: {g: [{d: [C(8, 8, 6), 'M5.4 8a2.6 6 0 1 0 5.2 0a2.6 6 0 1 0-5.2 0', 'M2 8h12']}]},
  view: {g: [{d: ['M1.8 4.8h8.4v6.4H1.8z', 'M10.2 7 14.2 5v6l-4-2']}]},
  properties: {f: [Rr(7.2, 7, 1.6, 4.6), C(8, 4.9, 1)], g: [{d: [C(8, 8, 6.2)]}]},
  home: {f: ['M8 1.3 15 7.1l-1 1.2-1-.85V14.3H9.7V9.6H6.3v4.7H3V7.45l-1 .85L1 7.1z']},
  fit: {g: [{d: [KS, 'M5.6 5.6h4.8v4.8H5.6z']}]},
  zoomSel: {f: [C(8, 8, 2.2)], g: [{d: [KS]}]},
  undo: {g: [{d: UNDO_S}]},
  redo: {g: [{d: UNDO_S}], tf: 'translate(16 0) scale(-1 1)'},
  normal: {g: [{d: ['M1.6 12.6 5 10.2h9.4L11 12.6z', 'M8 8.6V2.4M5.8 4.6 8 2.4l2.2 2.2']}]},
  persp: {g: [{d: ['M2 13.8 6.2 2.2M14 13.8 9.8 2.2M1.4 13.8h13.2M6.2 2.2h3.6']}]},
  iso: {f: [C(8, 8, 1.6)], g: [{d: ['M8 8v6.4M8 8 2.4 4.8M8 8l5.6-3.2']}, {d: ['M8 1.6 13.6 4.8v6.4L8 14.4 2.4 11.2V4.8z'], w: 1, dash: '1.6 1.8'}]},
  auto: {g: [{d: ['M3.4 1.8v10.6l2.9-2.8 1.8 4.2 1.8-.8-1.8-4.1h4z']}]},
  component: {g: [{d: ['M2.6 4 8 1.6 13.4 4v8L8 14.4 2.6 12z']}]},
  face: {f: ['M4.5 5.5h6v6h-6z'], g: [{d: [SQ], w: 1.2}]},
  edge: {g: [{d: [SQ], w: 1.1}, {d: ['M2.5 13.5h10'], w: 3}]},
  vertex: {f: [C(12.5, 3.5, 2.3)], g: [{d: [SQ], w: 1.1}]},
  flip: {g: [{d: ['M8 1.2v13.6', 'M5.5 3.5H1.8M3.6 1.8 1.8 3.5l1.8 1.7', 'M10.5 12.5h3.7M12.4 10.8l1.8 1.7-1.8 1.7']}]},
  cutsOff: {g: [{d: [Rr(2.5, 2.5, 11, 11), 'M1 8h14'], w: 1.4}, {d: ['M2.2 2.2 13.8 13.8'], w: 1.8}]},
  pin: {f: ['M8 .8a4.3 4.3 0 0 0-4.3 4.3c0 2.9 4.3 6.8 4.3 6.8s4.3-3.9 4.3-6.8A4.3 4.3 0 0 0 8 .8zm0 2.6a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z', 'M8 11.5 15 13.6 8 15.7 1 13.6z']},
  // Card UX2: Snap N1 (a target: a circle, four ticks and the centre point it lands on), drawn in the lab's stroke.
  snap: {f: [C(8, 8, 1.8)], g: [{d: [C(8, 8, 5), 'M8 .8v2.6M8 12.6v2.6M.8 8h2.6M12.6 8h2.6']}]},
  // Card UX2: the keyboard (pick K1), for the pill's shortcuts button.
  keyboard: {g: [{d: ['M2.8 3.8h10.4a1.6 1.6 0 0 1 1.6 1.6v5.2a1.6 1.6 0 0 1-1.6 1.6H2.8a1.6 1.6 0 0 1-1.6-1.6V5.4a1.6 1.6 0 0 1 1.6-1.6z'], w: 1.4},
    {d: ['M4 6.6h.01M6.7 6.6h.01M9.3 6.6h.01M12 6.6h.01M4 9.4h.01M12 9.4h.01M6.2 9.4h3.6'], w: 1.8}]},
  seeThrough: {g: [{d: [Rr(1.8, 1.8, 12.4, 12.4)], w: 1.2, dash: '2 1.8'}, {d: ['M8 4.6 11 6.3v3.4L8 11.4 5 9.7V6.3z'], w: 1.4}]},
  showAll: {f: [C(8, 8, 2)], g: [{d: [EYES]}]},
  hide: {f: [C(8, 8, 2)], g: [{d: [EYES, 'M2.2 2.2 13.8 13.8']}]},
  isolate: {f: ['M5.2 5.2h5.6v5.6H5.2z'], g: [{d: ['M1.8 1.8h12.4v12.4H1.8z'], w: 1.2, dash: '2 2'}]},
  fullscreen: {g: [{d: ['M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4']}]},
  resetView: {g: [{d: ['M3 8a5 5 0 1 0 1.5-3.5', 'M2.6 2.2v3.3h3.3']}, {d: ['M6.5 6.5h3v3h-3z'], w: 1.3}]},
  settings: {f: ['M6.9.9h2.2l.35 1.85 1.35.55 1.55-1.05 1.55 1.55-1.05 1.55.55 1.35 1.85.35v2.2l-1.85.35-.55 1.35 1.05 1.55-1.55 1.55-1.55-1.05-1.35.55-.35 1.85H6.9l-.35-1.85-1.35-.55-1.55 1.05-1.55-1.55 1.05-1.55-.55-1.35L.75 9.1V6.9l1.85-.35.55-1.35L2.1 3.65 3.65 2.1 5.2 3.15l1.35-.55zM8 5.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z']},
  close: {f: ['M4.4 3.3 8 6.9l3.6-3.6 1.1 1.1L9.1 8l3.6 3.6-1.1 1.1L8 9.1l-3.6 3.6-1.1-1.1L6.9 8 3.3 4.4z']},
  check: {f: ['M6.2 11.35 2.9 8.05l1.15-1.15L6.2 9.05l5.75-5.75 1.15 1.15z']},
  chev: {f: ['M6.2 3.4 5.1 4.5 8.6 8l-3.5 3.5 1.1 1.1L10.8 8z']},
  more: {f: [C(3.4, 8, 1.45), C(8, 8, 1.45), C(12.6, 8, 1.45)]},
  // Card UX3 (group 3 accepted, V1): the view pill's glyphs, new, in the lab's stroke. The six views are an iso cube with the
  // viewed face filled, faint (35%) when that face is hidden from the iso corner; Default is the cube with a dot (it
  // replaces Home); Names is a caption under a box (pick D); Ortho is Persp. with its sides parallel; zoom in and out;
  // the pill's collapse chevron.
  viewFront: cube({f: [CUBE_LEFT]}),
  viewBack: cube({fo: ['M2 4.9 8 1.6 8 8 2 11.3z']}),
  viewTop: cube({f: [CUBE_TOP]}),
  viewBottom: cube({fo: ['M2 11.3 8 8 14 11.3 8 14.6z']}),
  viewLeft: cube({fo: ['M8 1.6 14 4.9 14 11.3 8 8z']}),
  viewRight: cube({f: [CUBE_RIGHT]}),
  viewDefault: cube({f: [C(8, 8.2, 1.7)]}),
  viewNames: {g: [{d: ['M4.7 2h6.6a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 1-1.2 1.2H4.7a1.2 1.2 0 0 1-1.2-1.2V3.2A1.2 1.2 0 0 1 4.7 2z'], w: 1.5}, {d: ['M4 12.5h8']}]},
  ortho: {g: [{d: ['M3.2 13.8V2.2M12.8 13.8V2.2M1.4 13.8h13.2M3.2 2.2h9.6']}]},
  zoomIn: {g: [{d: ['M8 3v10M3 8h10']}]},
  zoomOut: {g: [{d: ['M3 8h10']}]},
  chevDown: {g: [{d: ['M4.5 6 8 9.5 11.5 6']}]},
  // Card AN1 (B1 A1 and the accepted bar): the pen (Annotate's glyph), the nine drawing tools, the two erasers and the
  // five arrowheads, drawn in the lab's stroke from the accepted mockup's set.
  pen: {g: [{d: ['M10.5 2.5l3 3L6 13H3v-3z', 'M9 4l3 3']}]},
  drawSelect: {g: [{d: ['M3 2.5l9 4.5-4 1.2-1.5 4.3z']}]},
  highlighter: {g: [{d: ['M9 2.5l4.5 4.5-4.5 4.5H5v-4z']}, {d: ['M2.5 14h11'], w: 3, o: 0.45}]},
  drawArrow: {g: [{d: ['M3 13 13 3M7 3h6v6']}]},
  drawLine: {g: [{d: ['M3 13 13 3']}]},
  drawDash: {g: [{d: ['M3 13l2-2M7 9l2-2M11 5l2-2']}]},
  drawBox: {g: [{d: ['M3.5 3.5h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z']}]},
  drawCircle: {g: [{d: [C(8, 8, 5.5)]}]},
  drawCloud: {g: [{d: ['M4 12a2 2 0 0 1-.5-3.9 2.5 2.5 0 0 1 4-2.6 2.5 2.5 0 0 1 4.6 1A2 2 0 0 1 12 12z']}]},
  eraser: {g: [{d: ['M6 13.5h7.5M3 10l6-6.5 4 4-6 6H5z', 'M6 7l4 4']}]},
  eraserPart: {g: [{d: ['M6 13.5h7.5M3 10l6-6.5 4 4-6 6H5z']}, {d: ['M9 11l2 2'], dash: '1.5 1.5'}]},
  headNone: {g: [{d: ['M2.5 8H12']}]},
  headOpen: {g: [{d: ['M2.5 8h11M10 5l3.5 3L10 11']}]},
  headFilled: {f: ['M9.5 4.8 14 8l-4.5 3.2z'], g: [{d: ['M2.5 8H10']}]},
  headDot: {f: [C(12, 8, 2)], g: [{d: ['M2.5 8h8']}]},
  headBar: {g: [{d: ['M2.5 8h11M13.5 4.5v7']}]},
  // Card 2.52 (batch-1 G7 a3): the datum's Leader end rows, as the picked still draws them: Auto a dot and arrow pair, Dot a
  // short line ending in a filled dot, Triangle a line ending in the datum triangle (Arrow is headFilled).
  endAuto: {f: [C(11.4, 4.5, 2.2), 'M8.4 8.8 13.8 11.5 8.4 14.2z'], g: [{d: ['M1.8 4.5h7.2', 'M1.8 11.5h6.8']}]},
  endDot: {f: [C(11.8, 8, 2.5)], g: [{d: ['M2.5 8H9.4']}]},
  endTriangle: {f: ['M9.6 8 14 4.2v7.6z'], g: [{d: ['M2.5 8H9.6']}]},
  bin: {g: [{d: ['M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5']}]},
  // GT1a: the five type glyphs of the GD&T split and dropdown (GD&T's position mark, the datum flag, T, the finish vee, the
  // weld line) and the Annotations list glyph, in the lab's stroke (the same drawings as gdt-glyphs.js's type glyphs).
  typeGdt: {g: [{d: [C(8, 8, 4.2), 'M8 1.6v12.8M1.6 8h12.8']}]},
  typeDatum: {f: ['M5.2 14.6h5.6L8 11.4z'], g: [{d: ['M4.5 1.5h7v7h-7z', 'M8 8.5v3']}]},
  typeText: {g: [{d: ['M3.5 3.5h9M8 3.5v9M6 12.5h4']}]},
  typeFinish: {g: [{d: ['M2.5 9.5l3 4 5.5-11h4']}]},
  typeWeld: {f: ['M4 12l3-3v3z'], g: [{d: ['M1.5 12h9M10.5 12l3.5-7']}]},
  list: {f: [C(2.5, 4, 0.9), C(2.5, 8, 0.9), C(2.5, 12, 0.9)], g: [{d: ['M5.5 4h8M5.5 8h8M5.5 12h8']}]},
  // view-cube-axes G5a (picked/live/final.js EXTRA, at its 1.4 stroke): Cube Settings' Navigation arrows (N1, four
  // outlined arrowheads), Up axis (an arrow up off a ground line) and Size (Y1, a small box in the corner of a big one;
  // named cubeSize, as glyph() reads a trailing number as the size). Front reuses viewFront.
  navArrows: {g: [{d: ['M5.4 4.2 8 .6 10.6 4.2zM11.8 5.4 15.4 8 11.8 10.6zM10.6 11.8 8 15.4 5.4 11.8zM4.2 10.6 .6 8 4.2 5.4z'], w: 1.4}]},
  upAxis: {g: [{d: ['M8 12.6V3.2M5.2 6 8 3.2 10.8 6', 'M3 13.2h10'], w: 1.4}]},
  cubeSize: {g: [{d: [RR(2.5, 2.5, 11, 11, 1.6), RR(2.5, 8, 5.5, 5.5, 1)], w: 1.4}]},
  // view-cube-axes G5a: the axis dot of the Up axis and Front lists, an 8 px dot in the viewer's axis colour (menu.css
  // .x-axisdot), drawn in its own colour so it needs no rule of its own.
  axisX: {f: [C(8, 8, 4)], c: 'var(--x-axis-x)'},
  axisY: {f: [C(8, 8, 4)], c: 'var(--x-axis-y)'},
  axisZ: {f: [C(8, 8, 4)], c: 'var(--x-axis-z)'},
};

function svg(spec, size) {
  const parts = [];
  for (const d of spec.f || []) parts.push(`<path d="${d}" fill-rule="evenodd"/>`);
  // Card UX3: a faint fill (a view's hidden face), 35%.
  for (const d of spec.fo || []) parts.push(`<path d="${d}" opacity=".35"/>`);
  for (const g of spec.g || []) {
    parts.push(`<g fill="none" stroke="currentColor" stroke-width="${g.w || 1.6}" stroke-linecap="round" stroke-linejoin="round"${g.dash ? ` stroke-dasharray="${g.dash}"` : ''}${g.o ? ` opacity="${g.o}"` : ''}>${g.d.map(d => `<path d="${d}"/>`).join('')}</g>`);
  }
  const body = spec.tf ? `<g transform="${spec.tf}">${parts.join('')}</g>` : parts.join('');
  // G5a: a glyph with its own colour (the axis dots) draws in it rather than the row's ink.
  const colour = spec.c ? ` style="color: ${spec.c}"` : '';
  return `<svg class="ic" viewBox="0 0 16 16" width="${size}" height="${size}" fill="currentColor" aria-hidden="true" focusable="false"${colour}>${body}</svg>`;
}

// The pushpin, hollow (pin this card) and filled (pinned): the lab's one pushpin, measure-tag.js pinIcon, in both of its
// jobs (turn 4 ruling; card S1 removed this file's copy).
const pushpin = (filled, size) => pinIcon(filled, size, 'ic');

export const GLYPH_NAMES = Object.freeze([...Object.keys(SPECS), 'pushOpen', 'pushFill']);

// `name` is a SPECS key, or pushOpen / pushFill; a trailing number sets the size ("chev12"), else 16.
export function glyph(name, size) {
  const match = /^([A-Za-z]+?)(\d+)?$/.exec(String(name || ''));
  if (!match) return '';
  const key = match[1];
  const px = size || Number(match[2]) || 16;
  if (key === 'pushOpen' || key === 'pushFill') return pushpin(key === 'pushFill', px);
  return SPECS[key] ? svg(SPECS[key], px) : '';
}
