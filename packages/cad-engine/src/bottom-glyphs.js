// Card U3: the glyphs the pill, the Measure card, the notice lane and the placing toast draw, copied from the Claude Design
// turn 4 set (cad-kit.js, 1A-a: the stroke set where it has one, else the filled set) at 16 on a 16 grid, currentColor.
// Plain SVG strings, so the pure modules and the tests need no DOM.

const C = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const Rr = (x, y, w, h) => `M${x} ${y}h${w}v${h}h${-w}z`;

// {f: filled paths, g: [{d: stroked paths, w: width, dash}]} → an SVG string (cad-kit.js mk()).
function svg({f = [], g = []}, size = 16) {
  const filled = f.map(d => `<path d="${d}" fill-rule="evenodd"/>`).join('');
  const stroked = g.map(({d, w = 1.6, dash}) => `<g fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''}>${d.map(p => `<path d="${p}"/>`).join('')}</g>`).join('');
  return `<svg class="u3-glyph" viewBox="0 0 16 16" width="${size}" height="${size}" fill="currentColor" aria-hidden="true" focusable="false">${filled}${stroked}</svg>`;
}

const SPECS = Object.freeze({
  orbit: {f: ['M8 1.2a6.8 6.8 0 1 0 0 13.6A6.8 6.8 0 0 0 8 1.2zm0 1.7a5.1 5.1 0 1 1 0 10.2A5.1 5.1 0 0 1 8 2.9z'], g: [{d: ['M1.2 8a6.8 2.3 0 1 0 13.6 0a6.8 2.3 0 1 0-13.6 0'], w: 1.5}]},
  select: {g: [{d: ['M3.4 1.8v10.6l2.9-2.8 1.8 4.2 1.8-.8-1.8-4.1h4z']}]},
  pan: {f: ['M8 .9 10.7 3.6H8.9v3.5h3.5V5.3L15.1 8l-2.7 2.7V8.9H8.9v3.5h1.8L8 15.1l-2.7-2.7h1.8V8.9H3.6v1.8L.9 8l2.7-2.7v1.8h3.5V3.6H5.3z']},
  measure: {g: [{d: ['M2.3 10.6 10.6 2.3l3.1 3.1-8.3 8.3z', 'M5.2 7.7l1.3 1.3M7.2 5.7l1.3 1.3M9.2 3.7l1.3 1.3']}]},
  pin: {f: ['M8 .8a4.3 4.3 0 0 0-4.3 4.3c0 2.9 4.3 6.8 4.3 6.8s4.3-3.9 4.3-6.8A4.3 4.3 0 0 0 8 .8zm0 2.6a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z', 'M8 11.5 15 13.6 8 15.7 1 13.6z']},
  // The pill's split chevrons (card PN3's spec, adopted by card UX2): pointing up, as their menus open upward.
  chevUp: {f: ['M3.4 9.8 4.5 10.9 8 7.4l3.5 3.5 1.1-1.1L8 5.2z']},
  copy: {g: [{d: ['M5.2 5.2h9v9h-9z', 'M10.8 3V1.8h-9v9H3']}]},
  // The Measure dropdown button: the properties glyph (an i in a circle), as the canvas card draws it.
  info: {f: [Rr(7.2, 7, 1.6, 4.6), C(8, 4.9, 1)], g: [{d: [C(8, 8, 6.2)]}]},
  close: {f: ['M4.4 3.3 8 6.9l3.6-3.6 1.1 1.1L9.1 8l3.6 3.6-1.1 1.1L8 9.1l-3.6 3.6-1.1-1.1L6.9 8 3.3 4.4z']},
  section: {g: [{d: ['M3 5.5 8 3l5 2.5v5L8 13l-5-2.5z', 'M1.2 8h13.6']}]},
  // Card UX2: Snap N1, as the row's.
  snap: {f: [C(8, 8, 1.8)], g: [{d: [C(8, 8, 5), 'M8 .8v2.6M8 12.6v2.6M.8 8h2.6M12.6 8h2.6']}]},
  seeThrough: {g: [{d: [Rr(1.8, 1.8, 12.4, 12.4)], w: 1.2, dash: '2 1.8'}, {d: ['M8 4.6 11 6.3v3.4L8 11.4 5 9.7V6.3z'], w: 1.4}]},
});

export const GLYPH_NAMES = Object.freeze(Object.keys(SPECS));
export const glyph = (name, size = 16) => SPECS[name] ? svg(SPECS[name], size) : '';
