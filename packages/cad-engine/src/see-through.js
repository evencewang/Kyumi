import {lineLook, normalizeLineTheme} from './line-look.js';

// Global see-through and See inside (card F2b changes 5 and 6; ruling 8 "both"; Jimmy 1B and 2A; BEHAVIOUR 5 and
// 1.3; design D6). Both are view settings, never in Undo. Global see-through draws every visible part at about 40%
// visible; See inside, on an opened pin, draws every part except the pin's own part at that level and leaves the
// pin's part as it is. They combine: with global on, See inside lifts the pin's part back to its own opacity, and
// ending See inside returns to the global state. A new model turns both off.
//
// Painting never goes through the full appearance rebuild: only each part's face materials change, and only their
// opacity and depth write (face materials are always transparent materials, so no shader switch). CAD edges keep
// full strength (card F2b correction 9: at 40% they nearly vanish in dark mode). Each part's own values are recorded
// before the first change and put back exactly afterwards.
//
// Card H1 (DECISIONS "Edge highlights: picks", N1; reverses the L2 casing): a see-through part's edges are one solid
// line, ink #143642 in Light and (card MX3c, ruling 2B) pale steel #a8bcc6 in Dark, 1.25 px, with no casing (line-look.js 'see-through'). The
// part's own edge material takes that colour and width while it is see-through and gets its own back after; a theme
// switch recolours the painted parts (no geometry is built).

export const SEE_THROUGH_OPACITY = 0.4;
const OWN = Symbol('lab-own-opacity');
const EDGE_OWN = Symbol('lab-own-edges');
let edgeTheme = 'light';
const painted = new Set();
export const seeThroughEdgeLook = (theme = edgeTheme) => lineLook('see-through', {theme});

function applyEdgeLook(group) {
  const material = group?.edges?.material;
  if (!material?.color) return;
  const look = seeThroughEdgeLook();
  material.color.set(look.colour);
  material.linewidth = look.width;
}

// The edges follow the lab's Light and Dark switch. Returns whether any painted part changed.
export function setSeeThroughTheme(theme) {
  const next = normalizeLineTheme(theme);
  if (next === edgeTheme) return false;
  edgeTheme = next;
  for (const group of painted) applyEdgeLook(group);
  return painted.size > 0;
}

// Paint (`on`) or restore one part's edges. Without Three.js edges (tests, a part with no edges) it does nothing.
export function paintSeeThroughEdges(group, on) {
  const edges = group?.edges;
  const material = edges?.material;
  if (!edges || !material?.color) return false;
  if (on) {
    if (group[EDGE_OWN]) return false;
    group[EDGE_OWN] = {colour: material.color.getHex?.() ?? null, linewidth: material.linewidth};
    applyEdgeLook(group);
    painted.add(group);
    return true;
  }
  const own = group[EDGE_OWN];
  if (!own) return false;
  if (own.colour !== null && own.colour !== undefined) material.color.setHex?.(own.colour);
  if (own.linewidth !== undefined) material.linewidth = own.linewidth;
  delete group[EDGE_OWN];
  painted.delete(group);
  return true;
}
// Card MX3c: the part's own edge colour changed while it is see-through (a display mode or theme switch takes Wireframe
// in Dark to pale steel and back): the colour it gets back when see-through ends. Returns whether the part is painted.
export function setSeeThroughOwnEdgeColour(group, colour) {
  const own = group?.[EDGE_OWN];
  if (!own) return false;
  own.colour = colour;
  return true;
}
// The colour a part's edges take now: the see-through edge colour while painted, else null (its own).
export const seeThroughEdgeColour = group => group?.[EDGE_OWN] ? seeThroughEdgeLook().colour : null;
// A new model: the old model's painted parts go with it. Returns how many were painted.
export function clearSeeThroughEdges() {
  const had = painted.size;
  painted.clear();
  return had;
}

export function createSeeThroughState() {
  let global = false;
  let inside = null; // {pinId, partIds: Set}
  return {
    get global() { return global; },
    get insidePinId() { return inside?.pinId ?? null; },
    get active() { return global || Boolean(inside); },
    setGlobal(on) { const next = Boolean(on); if (next === global) return false; global = next; return true; },
    toggleGlobal() { global = !global; return global; },
    // See inside on a pin: every part except `partIds` (the pin's leaf component) goes see-through.
    startInside(pinId, partIds = []) {
      if (typeof pinId !== 'string' || !pinId) return false;
      inside = {pinId, partIds: new Set(partIds)};
      return true;
    },
    // Ends See inside (for one pin, or whichever pin has it). Returns whether it was on.
    endInside(pinId = null) {
      if (!inside || (pinId !== null && inside.pinId !== pinId)) return false;
      inside = null;
      return true;
    },
    reset() { const was = global || Boolean(inside); global = false; inside = null; return was; },
    // Does this part draw see-through now?
    seeThrough(partId) { return inside ? !inside.partIds.has(partId) : global; },
    // Changes whenever what is see-through changes (for view and click signatures).
    get key() { return `${global ? 'g' : ''}${inside ? `i:${inside.pinId}` : ''}`; },
  };
}

const faceMaterials = group => [group?.front?.material, group?.back?.material].filter(Boolean);
const record = material => material ? {opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite} : null;

// Draw one part group see-through (`on`) or put its own look back. Returns whether anything changed.
export function paintSeeThrough(group, on, {opacity = SEE_THROUGH_OPACITY} = {}) {
  if (!group) return false;
  const faces = faceMaterials(group);
  const edgesChanged = paintSeeThroughEdges(group, on);
  if (on) {
    if (!group[OWN]) group[OWN] = {faces: faces.map(record)};
    for (const material of faces) {
      material.opacity = opacity;
      material.depthWrite = false;
      if (!material.transparent) { material.transparent = true; material.needsUpdate = true; }
    }
    return true;
  }
  const own = group[OWN];
  if (!own) return edgesChanged;
  const restore = (material, saved) => {
    if (!material || !saved) return;
    material.opacity = saved.opacity;
    material.depthWrite = saved.depthWrite;
    if (material.transparent !== saved.transparent) { material.transparent = saved.transparent; material.needsUpdate = true; }
  };
  faces.forEach((material, index) => restore(material, own.faces[index]));
  delete group[OWN];
  return true;
}

// The part's own look was just written again (per-part opacity, Undo): the recorded values are out of date.
export function forgetSeeThrough(group) { if (group) delete group[OWN]; }
export const paintedSeeThrough = group => Boolean(group?.[OWN]);

// Pick-through while global see-through is on (BEHAVIOUR 1.3: "clicks always pass through to inner parts"). `hits`
// are the CPU hits under the cursor, nearest first. A click passes through see-through surfaces to the first surface
// of a part that is not see-through (See inside's pin part). When every part is see-through it passes through the
// nearest surface to the next one behind it, so a part seen through another is the one picked; with one surface
// under the cursor, that surface. Edges and vertices go with the surface they lie on.
export function passThroughHits(hits = [], {seeThrough = () => true} = {}) {
  const faces = hits.filter(hit => hit?.entity?.kind === 'face' && Number.isFinite(hit.depth));
  if (!faces.length) return hits;
  const tolerance = depth => Math.max(1e-4, Math.abs(depth) * 1e-4);
  const solid = faces.find(hit => !seeThrough(hit.entity.partId));
  if (solid) return solid === faces[0] ? hits : hits.filter(hit => hit.depth >= solid.depth - tolerance(solid.depth));
  const first = faces[0];
  const beyond = hit => hit.depth > first.depth + tolerance(first.depth);
  return faces.some(beyond) ? hits.filter(beyond) : hits;
}
