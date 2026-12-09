import {displayValue, normalizeWeld, WELD_FIELDS, weldKind, weldOther} from './annotation-model.js';
import {WELD_SHAPES} from './gdt-glyphs.js';

// Card GT1b build 4 (G5, W1B to W4A): the AWS A2.4 weld symbol as SVG, pure. The reference line (150 px); the arrow side's
// symbol below it and the other side's above (mirrored); each side's size (or depth, or diameter) left of its symbol and
// its length-pitch (or pitch and number) right; a groove's angle and root when shown; the contour and finish letter beyond
// the symbol when shown; the all-around circle and the field flag at the arrow end; the tail with its text at the other
// end. Flip arrow end moves the arrow end (with the circle and the flag) to the right. Stagger offsets the other side's
// symbol along the line. Returns {svg, width, height, attach}: `attach` is the reference line's arrow end, where the arrow
// line (the leader, W4A, a filled head on the joint) leaves.

export const WELD_LINE = 150;
export const WELD_SCALE = 1.9;
export const WELD_STROKE = 1.4;
export const STAGGER_PX = 14;
const MONO = 'var(--font-mono), ui-monospace, monospace';
const n = value => Math.round(value * 100) / 100;
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
const CONTOUR_PATH = {flush: w => `M${-w} 0H${w}`, convex: w => `M${-w} 2Q0 -4 ${w} 2`, concave: w => `M${-w} -2Q0 4 ${w} -2`};

export function weldSymbol(value) {
  const w = normalizeWeld(value);
  if (!w) return null;
  const X = 12, Y = 0, L = WELD_LINE;
  const ax = w.flip ? X + L : X, tx = w.flip ? X : X + L, dir = w.flip ? -1 : 1;
  const parts = [];
  const stroke = `stroke="currentColor" stroke-width="${WELD_STROKE}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  let minX = 0, maxX = X + L + 12, minY = -14, maxY = 14;
  const text = (x, y, value, anchor = 'start', cls = 'ws-text') => `<text class="${cls}" x="${n(x)}" y="${n(y)}" font-family="${MONO}" font-size="12" text-anchor="${anchor}" fill="currentColor">${esc(value)}</text>`;
  parts.push(`<path class="ws-line" d="M${X} ${Y}H${X + L}" ${stroke}/>`);
  const shown = v => (v ? displayValue(v, w.units) : '');
  const side = (s, below, offset = 0) => {
    const k = weldKind(s.type), f = s.fields, sy = below ? 1 : -1;
    const sx = X + L / 2 + offset;
    const shape = WELD_SHAPES[s.type].g.map(d => `<path d="${d}"/>`).join('');
    const out = [`<g class="ws-symbol ws-${below ? 'arrow' : 'other'}" transform="translate(${n(sx)} ${Y}) scale(${WELD_SCALE} ${n(-sy * WELD_SCALE)})" stroke="currentColor" stroke-width="${n(WELD_STROKE / WELD_SCALE)}" fill="none" stroke-linecap="round" stroke-linejoin="round">${shape}</g>`];
    const ty = below ? Y + 17 : Y - 7;
    // GT1b review Minor 6: only the kind's own fields print (a back, surfacing or edge weld keeps no hidden length-pitch).
    const has = key => WELD_FIELDS[k].includes(key) ? f[key] : '';
    const left = shown(has('depth') || has('diameter') || has('size'));
    const right = [has('lengthPitch'), has('pitch'), has('number') && `(${has('number')})`].filter(Boolean).join(' ');
    if (left) out.push(text(sx - 12, ty, left, 'end', 'ws-size'));
    if (right) out.push(text(sx + 12, ty, right, 'start', 'ws-length'));
    let reach = 16;
    if (k === 'groove' && w.show.groove) {
      if (f.angle) { out.push(text(sx, below ? Y + 30 : Y - 20, `${f.angle}°`, 'middle', 'ws-angle')); reach = 32; }
      // The root opening sits inside the groove symbol, clear of the line.
      if (f.root) out.push(text(sx, below ? Y + 12 : Y - 3, shown(f.root), 'middle', 'ws-root'));
    }
    if (w.show.contour && s.contour !== 'none') {
      const cy = below ? Y + reach + 6 : Y - reach - 6;
      out.push(`<path class="ws-contour" d="${CONTOUR_PATH[s.contour](8)}" transform="translate(${n(sx)} ${n(cy)})" ${stroke}/>`);
      reach += 12;
      // GT1b review Minor 7 (AWS A2.4): the finish letter sits beyond the contour, centred on it, further from the line.
      if (s.finish) { out.push(text(sx, below ? cy + 16 : cy - 8, s.finish, 'middle', 'ws-finish')); reach += 14; }
    }
    if (below) maxY = Math.max(maxY, Y + reach + 4); else minY = Math.min(minY, Y - reach - 4);
    return `<g class="ws-side ws-side-${below ? 'arrow' : 'other'}">${out.join('')}</g>`;
  };
  parts.push(side(w.arrow, true));
  const other = weldOther(w);
  if (other) parts.push(side(other, false, w.show.stagger ? STAGGER_PX : 0));
  if (w.allAround) parts.push(`<circle class="ws-around" cx="${ax}" cy="${Y}" r="5" ${stroke}/>`);
  if (w.fieldWeld) {
    parts.push(`<path class="ws-field" d="M${ax} ${Y}V${Y - 22}" ${stroke}/><path class="ws-flag" d="M${ax} ${Y - 22}L${ax + 12 * dir} ${Y - 18}L${ax} ${Y - 14}Z" fill="currentColor"/>`);
    minY = Math.min(minY, Y - 26);
  }
  if (w.show.tail && w.tail) {
    parts.push(`<path class="ws-tail" d="M${tx} ${Y}l${8 * dir} -8M${tx} ${Y}l${8 * dir} 8" ${stroke}/>`, text(tx + 12 * dir, Y + 4, w.tail, w.flip ? 'end' : 'start', 'ws-tail-text'));
    const reach = 14 + w.tail.length * 7.4;
    if (w.flip) minX = Math.min(minX, X - reach); else maxX = Math.max(maxX, X + L + reach);
  }
  const pad = 4;
  const x0 = Math.floor(minX - pad), y0 = Math.floor(minY - pad), width = Math.ceil(maxX + pad - x0), height = Math.ceil(maxY + pad - y0);
  const svg = `<svg class="weld-symbol" viewBox="${x0} ${y0} ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${parts.join('')}</svg>`;
  return {svg, width, height, attach: {x: ax - x0, y: Y - y0}};
}
