import {parseEntityPath} from './cad-state.js';
import {SNAP_RADIUS_PX} from './snapping.js';
import {snapMarkPath} from './mark-shapes.js';

// Fast hover (cad-v3 design D3, V3-R8). Hover reads three-cad-viewer's GPU id buffer (`viewer.idPicker`,
// pinned 5.0.7) to find the part and entity under the cursor; clicks still commit through the CPU hit path.
// The buffer is half resolution and only re-renders after a view or clip change, so a hover read on a still
// model is a small readPixels.

// A hover read at another point (a menu's press point, a GD&T spot) on the lab's shared pointer: the pointer is moved there
// for `read()` and put back afterwards, even when the read throws (main.js sweep, Minor 9: a two-finger tap's menu left
// the pointer at the tap, so the ghost pin and snap mark stayed there with no finger down).
export function readAtPoint(pointer, {x, y}, read) {
  const saved = {inside: pointer.inside, x: pointer.x, y: pointer.y, buttons: pointer.buttons};
  Object.assign(pointer, {inside: true, x, y, buttons: 0});
  try { return read(); } finally { Object.assign(pointer, saved); }
}

// Odd window size (in id-buffer pixels) that covers `radiusPx` CSS px around the cursor. The buffer is drawn at
// devicePixelRatio × 0.5, so one buffer pixel is 2 / dpr CSS px.
export function pickWindowSize(dpr = 1, radiusPx = SNAP_RADIUS_PX) {
  const scale = Math.max(0.5, Number(dpr) || 1) * 0.5;
  return 2 * Math.ceil(Math.max(0, radiusPx) * scale) + 1;
}

// {generation, partId, kind, index} from an id-buffer registry entry, or null.
export function entityFromPickInfo(info, generation) {
  const parsed = parseEntityPath(info?.path);
  return parsed ? {generation, ...parsed} : null;
}

// One hover event's id-buffer reads. Records how many reads it made and whether the buffer had to re-render.
export function createIdPick(viewer, {generation, x, y}) {
  const picker = viewer?.idPicker || null;
  const dirtyBefore = Boolean(picker?.dirty);
  let reads = 0;
  return {
    get available() { return Boolean(picker); },
    get dirtyBefore() { return dirtyBefore; },
    get reads() { return reads; },
    pick({topoFilter = null, windowSize = 1} = {}) {
      if (!picker) return null;
      reads++;
      const hit = picker.pickAt(x, y, topoFilter ? {windowSize, topoFilter} : {windowSize});
      const entity = hit ? entityFromPickInfo(hit.info, generation) : null;
      if (!entity) return null;
      return {id: hit.id, entity, info: hit.info, point: hit.point ? [hit.point.x, hit.point.y, hit.point.z] : null};
    },
  };
}

// Card F3: how many samples of each X, Y, Z legs order fall on the model, read from the GPU id buffer. One read of the
// id attachment over the samples' bounding window. It never renders the buffer (card F3 correction 2): when the view
// changed since the last render, `{stale: true}` (the choice waits for the next hover's re-render).
// `samplesByOrder`: arrays of {x, y} canvas CSS px; `covers(id)`: the id belongs to a shown part. Null when the buffer
// cannot be read. Pinned three-cad-viewer 5.0.7 internals: `pickTarget`, `dirty`, attachment 0 holds the packed id (low
// byte in R), half-DPR target, WebGL origin bottom-left.
export function countCoveredSamples(viewer, samplesByOrder = [], covers = id => id !== 0) {
  const picker = viewer?.idPicker;
  const renderer = picker?.renderer;
  if (!picker || typeof renderer?.readRenderTargetPixels !== 'function' || typeof renderer.getPixelRatio !== 'function') return null;
  const started = performance.now();
  if (picker.dirty || !picker.pickTarget) return {stale: true, rerender: false, ms: performance.now() - started};
  const rerender = false;
  const target = picker.pickTarget;
  const dpr = renderer.getPixelRatio();
  const tw = Math.floor(picker.width * dpr * 0.5), th = Math.floor(picker.height * dpr * 0.5);
  if (!target || tw < 1 || th < 1) return null;
  const texel = sample => {
    const tx = Math.floor(sample.x * dpr * 0.5), top = Math.floor(sample.y * dpr * 0.5);
    return tx < 0 || top < 0 || tx >= tw || top >= th ? null : {tx, ty: th - 1 - top};
  };
  const texels = samplesByOrder.map(samples => samples.map(texel));
  const inside = texels.flat().filter(Boolean);
  if (!inside.length) return {counts: samplesByOrder.map(() => 0), rerender, ms: performance.now() - started, window: 0};
  const x0 = Math.min(...inside.map(t => t.tx)), x1 = Math.max(...inside.map(t => t.tx));
  const y0 = Math.min(...inside.map(t => t.ty)), y1 = Math.max(...inside.map(t => t.ty));
  const width = x1 - x0 + 1, height = y1 - y0 + 1;
  const buffer = new Uint8Array(width * height * 4);
  renderer.readRenderTargetPixels(target, x0, y0, width, height, buffer, undefined, 0);
  const idAt = t => { const o = ((t.ty - y0) * width + (t.tx - x0)) * 4; return (buffer[o] | (buffer[o + 1] << 8) | (buffer[o + 2] << 16) | (buffer[o + 3] << 24)) >>> 0; };
  const counts = texels.map(list => list.filter(t => t && covers(idAt(t))).length);
  return {counts, rerender, ms: performance.now() - started, window: width * height};
}

// Registry lookups for hover highlight: entity path to id, and each part's face ids (a component hover tints
// every face of every part in the leaf component, like three-cad-viewer's solid hover).
export function indexRegistry(registry) {
  const byPath = new Map();
  const facesByPart = new Map();
  for (const info of registry?.entries?.() || []) {
    if (!info?.path || !Number.isInteger(info.id)) continue;
    byPath.set(info.path, info.id);
    const entity = parseEntityPath(info.path);
    if (entity?.kind === 'face') {
      if (!facesByPart.has(entity.partId)) facesByPart.set(entity.partId, []);
      facesByPart.get(entity.partId).push(info.id);
    }
  }
  return {byPath, facesByPart};
}

export function timingSummary(values = []) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return {count: 0};
  const at = fraction => sorted[Math.min(sorted.length - 1, Math.floor(fraction * (sorted.length - 1) + 0.5))];
  const round = value => Math.round(value * 1000) / 1000;
  return {count: sorted.length, min: round(sorted[0]), median: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1)),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length)};
}

export function createTimingLog(limit = 2000) {
  let entries = [];
  return {
    push(entry) { entries.push(entry); if (entries.length > limit) entries = entries.slice(-limit); },
    clear() { entries = []; },
    get entries() { return entries.map(entry => ({...entry})); },
    summary(key = 'totalMs', filter = () => true) { return timingSummary(entries.filter(filter).map(entry => entry[key])); },
  };
}

// Snap marks (card H1, group 1: the AutoCAD object snap set from mark-shapes.js): hollow ink 1.6 px in a 4.5 px white
// halo, one shape per kind, drawn in a 25 px box centred on the point (the hexagon of a whole part is the largest). A
// vertex or an edge end is a square, a midpoint a triangle, a circle centre a circle, a point on an edge an hourglass, a
// point on a face a plus, a whole part a hexagon. One set for every hover that snaps (Measure and Place Pin).
export function createSnapMark(host) {
  const path = host?.querySelector('path[data-mark]');
  const halo = host?.querySelector('path[data-halo]');
  let visible = false;
  return {
    show({kind, x, y}) {
      const d = snapMarkPath(kind);
      if (!host || !d) return;
      for (const element of [path, halo]) if (element && element.getAttribute('d') !== d) element.setAttribute('d', d);
      host.dataset.kind = kind;
      host.style.left = `${x}px`;
      host.style.top = `${y}px`;
      host.hidden = false;
      visible = true;
    },
    hide() { if (host) { host.hidden = true; delete host.dataset.kind; } visible = false; },
    get visible() { return visible; },
    get kind() { return visible ? host?.dataset.kind || null : null; },
  };
}

// A click commits exactly what the hover showed at the press (F2a correction 11) when the pointer stayed within the
// click threshold and neither the camera, the tool and its Selection Mode nor the scene changed between press and
// release. Otherwise the CPU hit path decides. `press` is {target, x, y, camera, tool, scene}; the release passes the
// same keys read at release. A null target means the hover showed nothing there.
export const CLICK_MOVE_PX = 4;
// Card NV1b: `tolerance` widens the threshold for a finger's tap (input-device.js TOUCH_TAP_PX).
export function pressHoverForClick(press, {x, y, camera, tool, scene, tolerance = CLICK_MOVE_PX} = {}) {
  if (!press || press.camera !== camera || press.tool !== tool || press.scene !== scene) return null;
  if (!(Math.hypot(x - press.x, y - press.y) <= tolerance)) return null;
  return press;
}
