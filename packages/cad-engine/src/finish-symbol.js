import {displayValue, normalizeFinish} from './annotation-model.js';
import {LAY_ROWS} from './gdt-glyphs.js';

// Card GT1b build 3 (G4, S1A to S3A): the surface finish symbol as SVG, pure. ISO 1302 Annex A proportions at letter height
// h 20 px: legs at 60° to the surface, the short leg 1.4h, the long 3h, the bar from the long leg's top sized to the text;
// the vee per variant (a bar closing it for material removal required, a circle in it for removal not allowed). ISO puts
// the value lines under the bar and the process above it; ASME (Y14.36) puts the value beside the vee, left of the long leg
// (Ra implied, other parameters named). The lay symbol sits at the foot, the all-around circle at the long leg's top.
// Returns {svg, width, height, attach}: `attach` is the vee's tip in the symbol's px, where the leader leaves (S3A).
// The stroke is the accepted stills' 1.3 px (the GT1 boxes' ink weight) rather than h/10 (a coordinator call, reported).

export const FINISH_H = 20;
export const FINISH_STROKE = 1.3;
const SHORT = 1.4 * FINISH_H, LONG = 3 * FINISH_H, A = Math.PI / 3;
const MONO = 'var(--font-mono), ui-monospace, monospace';
const SANS = 'var(--font-sans), system-ui, sans-serif';
const n = value => Math.round(value * 100) / 100;
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
// Text width estimate (mono 15 px is 9 px an em; sans 13 px about 7.2) so the bar fits without measuring the DOM.
const monoWidth = text => text.length * 9;
const sansWidth = text => text.length * 7.2;

// The vee's geometry for a tip at (0, 0): the short leg's top (left) and the long leg's top (right).
export const veeGeometry = () => ({shortTop: {x: n(-SHORT * Math.cos(A)), y: n(-SHORT * Math.sin(A))}, longTop: {x: n(LONG * Math.cos(A)), y: n(-LONG * Math.sin(A))}});

export function finishSymbol(value) {
  const f = normalizeFinish(value);
  if (!f) return null;
  const units = f.unit === 'uin' ? 'in' : 'mm';
  const lines = f.lines.map(line => ({param: line.param, value: line.value ? displayValue(line.value, units) : '–'}));
  const process = f.showProcess && f.process ? f.process : '';
  const {shortTop, longTop} = veeGeometry();
  const iso = f.standard === 'iso';
  const parts = [];
  const stroke = `stroke="currentColor" stroke-width="${FINISH_STROKE}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  parts.push(`<path class="fs-vee" d="M${shortTop.x} ${shortTop.y}L0 0L${longTop.x} ${longTop.y}" ${stroke}/>`);
  if (f.removal === 'required') parts.push(`<path class="fs-bar-removal" d="M${shortTop.x} ${shortTop.y}H${n(-shortTop.x)}" ${stroke}/>`);
  if (f.removal === 'prohibited') { const r = n(SHORT * 0.3); parts.push(`<circle class="fs-circle" cx="0" cy="${n(-2 * r)}" r="${r}" ${stroke}/>`); }
  let minX = shortTop.x - 2, maxX = longTop.x + 2, minY = longTop.y - 2, maxY = 3;
  const text = (x, y, value, {font = MONO, size = 15, anchor = 'start', cls = ''} = {}) => `<text${cls ? ` class="${cls}"` : ''} x="${n(x)}" y="${n(y)}" font-family="${font}" font-size="${size}" text-anchor="${anchor}" fill="currentColor">${esc(value)}</text>`;
  if (iso) {
    const words = lines.map(line => `${line.param} ${line.value}`);
    const barW = Math.max(...words.map(monoWidth), process ? sansWidth(process) : 0, 30) + 16;
    parts.push(`<path class="fs-bar" d="M${longTop.x} ${longTop.y}H${n(longTop.x + barW)}" ${stroke}/>`);
    words.forEach((word, k) => parts.push(text(longTop.x + 6, longTop.y + 17 + k * 18, word, {cls: 'fs-value'})));
    if (process) parts.push(text(longTop.x + 6, longTop.y - 6, process, {font: SANS, size: 13, cls: 'fs-process'}));
    maxX = Math.max(maxX, longTop.x + barW + 2);
    maxY = Math.max(maxY, longTop.y + 22 + (words.length - 1) * 18);
    if (process) minY = longTop.y - 22;
  } else {
    // ASME: the value (Ra implied) left of the long leg, above the vee; a second value under it; the process on a short bar.
    const words = lines.map(line => (line.param === 'Ra' ? line.value : `${line.param} ${line.value}`));
    words.forEach((word, k) => parts.push(text(shortTop.x - 4, shortTop.y - 6 + k * 16 - (words.length - 1) * 16, word, {size: 13, anchor: 'end', cls: 'fs-value'})));
    minX = Math.min(minX, shortTop.x - 6 - Math.max(...words.map(word => word.length * 7.8)));
    minY = Math.min(minY, shortTop.y - 20 - (words.length - 1) * 16);
    if (process) {
      const barW = sansWidth(process) + 10;
      parts.push(`<path class="fs-bar" d="M${longTop.x} ${longTop.y}H${n(longTop.x + barW)}" ${stroke}/>`, text(longTop.x + 4, longTop.y - 5, process, {font: SANS, size: 12, cls: 'fs-process'}));
      maxX = Math.max(maxX, longTop.x + barW + 2);
      minY = Math.min(minY, longTop.y - 20);
    }
  }
  if (f.showAllAround && f.allAround) parts.push(`<circle class="fs-around" cx="${longTop.x}" cy="${longTop.y}" r="3.5" fill="var(--x-gt-paper, #fff)" stroke="currentColor" stroke-width="${FINISH_STROKE}"/>`);
  if (f.lay) {
    const row = LAY_ROWS.find(item => item.key === f.lay);
    parts.push(text(10, -1, row.key, {font: SANS, size: 13, cls: 'fs-lay'}));
    maxX = Math.max(maxX, 24);
  }
  const pad = 4;
  const x0 = Math.floor(minX - pad), y0 = Math.floor(minY - pad), width = Math.ceil(maxX + pad - x0), height = Math.ceil(maxY + pad - y0);
  const svg = `<svg class="finish-symbol" viewBox="${x0} ${y0} ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${parts.join('')}</svg>`;
  return {svg, width, height, attach: {x: -x0, y: -y0}, geometry: {shortTop, longTop, tip: {x: 0, y: 0}}};
}
