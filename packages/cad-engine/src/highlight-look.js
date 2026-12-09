// Geometry highlights on the model (card L2, restyled by card H1; DECISIONS 26 Sep 2026 "Edge highlights: picks",
// "Highlights: last three picks", "Highlights and marks: final alignment answers" 1B and 2, "Final alignment round" 2A).
// Every line takes its colour and width from line-look.js: one solid line, no white casing, no dashes.
//
// - an edge or circle rim: hovered orange 2 px; selected bright teal 3 px; picked in Measure middle teal 3 px. Hovering a
//   selected or Measure-picked edge keeps its colour and grows it to 4 px (no orange over a selection);
// - a part: hovered, an orange 2 px rim and no wash; selected, a bright teal 2.5 px rim over a 30% bright teal wash;
// - a face: hovered, a 50% bright teal wash and a bright teal 2 px outline; selected or picked in Measure, a 40% wash
//   and a middle teal 2 px outline;
// - the Select Other and History previews: the orange hover outline at 2 px, drawn over the part, with no wash;
// - a lit vertex is a mark (main.js placeSelectionMarks, mark-shapes.js LIT_VERTEX).
//
// three-cad-viewer 5.0.7 draws highlight flags in its shader by replacing the face colour. The face materials are
// patched here to mix the bright teal wash in instead, and the rims are lab lines added to each part's group (so they
// ride with explode and follow the cuts). Rims follow the part's CAD edges (a part) or the outline of the face's
// display triangles (a face). Lines share one cached material per colour, width and theme (line-look.js): a change of
// role or theme swaps a line's material and keeps its geometry. Pure helpers first, then the controller.

import {createLineMaterials, lineLook, normalizeLineTheme, WASH} from './line-look.js';

// The face's outline: the edges of its display triangles that belong to one triangle only, keyed by position so a seam
// (the same points listed twice) cancels out. Segments are [[x, y, z], [x, y, z]] in the part's source frame.
const outlineCache = new WeakMap();
export function faceOutlineSegments(shape, faceIndex) {
  const counts = shape?.triangles_per_face, triangles = shape?.triangles, vertices = shape?.vertices;
  if (!counts || !triangles || !vertices || !Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= counts.length) return [];
  let byFace = outlineCache.get(shape);
  if (!byFace) { byFace = new Map(); outlineCache.set(shape, byFace); }
  if (byFace.has(faceIndex)) return byFace.get(faceIndex);
  let first = 0;
  for (let i = 0; i < faceIndex; i++) first += Number(counts[i]) || 0;
  const point = index => [vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]];
  const key = p => p.map(value => Math.round(value * 1e5)).join(',');
  const seen = new Map();
  for (let t = first; t < first + (Number(counts[faceIndex]) || 0); t++) {
    const corners = [triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]].map(point);
    for (let side = 0; side < 3; side++) {
      const a = corners[side], b = corners[(side + 1) % 3];
      const ka = key(a), kb = key(b);
      if (ka === kb) continue;
      const edgeKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(edgeKey)) seen.delete(edgeKey);
      else seen.set(edgeKey, [a, b]);
    }
  }
  const segments = [...seen.values()];
  byFace.set(faceIndex, segments);
  return segments;
}

// The wash a whole part takes: 30% while its component is selected, else none. A lit face adds its own 40% on top.
export const partWash = componentSelected => componentSelected ? WASH.partSelected : 0;
// The hover layer's wash: 50% on a hovered face; none on a hovered part (an orange rim only, gap 1) and none while a
// Select Other or History preview owns the layer (gap 4).
export const hoverWash = ({hoverKind = null, preview = false} = {}) => !preview && hoverKind === 'face' ? WASH.faceHover : 0;

// The GLSL the viewer injects to colour flagged faces, and what the lab puts in its place (a wash, not a swap). The
// part's own wash goes in first, right after the base colour.
export const FACE_OVERRIDES = Object.freeze([
  ['#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb = mix(diffuseColor.rgb, labWashColor, labPartWash);'],
  ['diffuseColor.rgb = uHighlightSelectedColor;', 'diffuseColor.rgb = mix(diffuseColor.rgb, labWashColor, labSelectedWash);'],
  ['diffuseColor.rgb = uHighlightHoverColor;', 'diffuseColor.rgb = mix(diffuseColor.rgb, labWashColor, labHoverWash);'],
]);
export function washFragment(source) {
  let out = source;
  for (const [from, to] of FACE_OVERRIDES) {
    if (!out.includes(from)) return null;
    out = out.replace(from, to);
  }
  return `uniform vec3 labWashColor;\nuniform float labSelectedWash;\nuniform float labHoverWash;\nuniform float labPartWash;\n${out}`;
}

// What should be lit, as keyed line entries. `hover` is the hover target ({kind: 'component', partIds} or {kind,
// entity}); `components` the part ids of selected components; `committed` the lit entity refs; `measured` those of them
// picked in Measure (and kept Measure records); `preview` the previewed refs (Select Other, History). A key names the
// geometry only (a part's edges, a face outline, an edge), so a change of role (hovered, selected, picked) keeps the line
// and swaps its look. Each entry: {key, kind, partId, index, role, hovered, overlay}.
const refKey = ref => `${ref.kind}:${ref.partId}:${ref.index}`;
export function highlightEntries({hover = null, components = [], committed = [], measured = [], preview = []} = {}) {
  const entries = new Map();
  const add = entry => { if (!entries.has(entry.key)) entries.set(entry.key, {hovered: false, overlay: false, ...entry}); };
  const inMeasure = new Set(measured.filter(ref => ref && ['face', 'edge'].includes(ref.kind)).map(refKey));
  for (const partId of components) add({key: `part:${partId}`, kind: 'part', partId, index: null, role: 'part-selected'});
  for (const ref of committed) {
    if (ref?.kind !== 'face' && ref?.kind !== 'edge') continue;
    const picked = inMeasure.has(refKey(ref));
    const role = ref.kind === 'face' ? (picked ? 'face-measure' : 'face-selected') : (picked ? 'edge-measure' : 'edge-selected');
    add({key: `${ref.kind}:${ref.partId}:${ref.index}`, kind: ref.kind, partId: ref.partId, index: ref.index, role});
  }
  // Hover: a line already lit keeps its look (no orange over a selection, gap 3); a lit edge grows to 4 px.
  const hoverOn = (key, entry) => {
    const lit = entries.get(key);
    if (lit) { if (lit.kind === 'edge') entries.set(key, {...lit, hovered: true}); return; }
    add(entry);
  };
  if (hover?.kind === 'component') {
    for (const partId of hover.partIds || []) hoverOn(`part:${partId}`, {key: `part:${partId}`, kind: 'part', partId, index: null, role: 'part-hover'});
  } else if ((hover?.kind === 'face' || hover?.kind === 'edge') && hover.entity) {
    const ref = hover.entity;
    const key = `${hover.kind}:${ref.partId}:${ref.index}`;
    hoverOn(key, {key, kind: hover.kind, partId: ref.partId, index: ref.index, role: `${hover.kind}-hover`});
  }
  for (const ref of preview) {
    if (!ref || !['face', 'edge', 'part'].includes(ref.kind)) continue;
    const index = ref.kind === 'part' ? null : ref.index;
    add({key: `preview:${ref.kind}:${ref.partId}:${index}`, kind: ref.kind, partId: ref.partId, index, role: 'preview', overlay: true});
  }
  return entries;
}

// The line look of an entry in a theme (line-look.js).
export const entryLook = (entry, theme = 'light') => lineLook(entry.role, {theme, hovered: entry.hovered});

// ---------------------------------------------------------------------------------------------------------------
// The controller (Three.js through the viewer's own objects; no import of three)
// ---------------------------------------------------------------------------------------------------------------

// `shapeFor(partId)` gives the part's shape (vertices, triangles, edges); `edgeSegments(shape, index)` an edge's
// segments; `isShown(partId)` whether the part is shown, read live by every line so a hidden part never keeps a rim and
// a shown-again one gets it back; `theme` the lab's Light or Dark at start (setTheme follows the switch).
export function createHighlightLook(viewer, {shapeFor = () => null, edgeSegments = () => [], isShown = () => true, theme: startTheme = 'light'} = {}) {
  const lines = new Map(); // key → {entry, group, look, line, geometry, shared}
  let hoverUniform = null;
  let washColour = null;
  let faceWash = null;
  let componentParts = new Set();
  let theme = normalizeLineTheme(startTheme);
  // The source a material is cloned from: any part's edge material (every part's is the viewer's same LineMaterial).
  let source = null;

  const groupFor = partId => viewer.ready ? viewer.nestedGroup?.groups?.[partId] || null : null;
  const faceMaterials = group => [group?.front?.material, group?.back?.material].filter(Boolean);

  // Patch a face material once: the viewer's own colour swap becomes a bright teal wash.
  function washMaterial(material) {
    // Only the materials the viewer patches for highlight carry the colour swap (the back faces do not).
    if (!material || material.userData?.labWash || material.userData?.highlightPatched !== true) return;
    const ColourClass = material.color?.constructor;
    if (!ColourClass) return;
    washColour ||= {value: new ColourClass(WASH.colour)};
    hoverUniform ||= {value: 0};
    faceWash ||= {value: WASH.faceSelected};
    const own = {value: 0};
    const previous = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey;
    material.onBeforeCompile = function (shader, renderer) {
      previous?.call(this, shader, renderer);
      const fragment = washFragment(shader.fragmentShader);
      if (!fragment) return;
      shader.fragmentShader = fragment;
      shader.uniforms.labWashColor = washColour;
      shader.uniforms.labSelectedWash = faceWash;
      shader.uniforms.labPartWash = own;
      shader.uniforms.labHoverWash = hoverUniform;
    };
    material.customProgramCacheKey = function () { return `${previousKey ? previousKey.call(this) : ''}:lab-wash`; };
    material.userData = {...material.userData, labWash: own};
    material.needsUpdate = true;
  }

  // One material per colour, width and theme (line-look.js), cloned from the viewer's edge material so it is the same
  // fat-line material the edges draw with. Solid: no dashes. An overlay (a preview) draws over the part, in the faces'
  // transparent pass and after them, with no depth test; the others are pulled a little toward the camera so a rim never
  // sinks into its face (the lab's earlier selected-edge lines did the same).
  const materials = createLineMaterials((look, {overlay}) => {
    if (!source?.clone) return null;
    const material = source.clone();
    material.color?.set?.(look.colour);
    material.linewidth = look.width;
    material.vertexColors = false;
    material.dashed = false;
    material.transparent = overlay;
    material.opacity = 1;
    material.visible = true;
    material.depthTest = !overlay;
    material.depthWrite = !overlay;
    material.polygonOffset = true;
    material.polygonOffsetFactor = -3;
    material.polygonOffsetUnits = -8;
    material.needsUpdate = true;
    return material;
  });

  function lineFrom(group, entry, positions) {
    const edges = group?.edges;
    const sourceMaterial = edges?.material || group?.edgeMaterial;
    if (!edges?.geometry?.constructor || !sourceMaterial?.clone) return null;
    source ||= sourceMaterial;
    const look = entryLook(entry, theme);
    const material = materials.get(look, {overlay: entry.overlay});
    if (!material) return null;
    const shared = positions === 'shared';
    const geometry = shared ? edges.geometry : new edges.geometry.constructor();
    if (!shared) {
      if (typeof geometry.setPositions !== 'function' || !positions.length) { geometry.dispose?.(); return null; }
      geometry.setPositions(positions);
    }
    const line = new edges.constructor(geometry, material);
    line.name = 'LabHighlight';
    line.renderOrder = entry.overlay ? 1002 : 1000;
    // Never the edge material's own flag (CAD edges may be switched off): the part's shown state, read live, on the line
    // itself, since the material is shared by every part.
    Object.defineProperty(line, 'visible', {configurable: true, get: () => isShown(entry.partId) !== false, set: () => {}});
    const baseBeforeRender = line.onBeforeRender;
    line.onBeforeRender = function (...args) {
      // The shared material takes this part's cuts and the canvas size just before this line draws. Every part has the
      // same clip planes today (the cuts are global), so sharing is safe; per-part clipping would need one material per
      // plane set, or the planes of one part would carry over to the next line drawn with the same material.
      const drawn = line.material;
      drawn.clippingPlanes = sourceMaterial.clippingPlanes;
      drawn.clipIntersection = sourceMaterial.clipIntersection;
      if (drawn.resolution && sourceMaterial.resolution) drawn.resolution.copy(sourceMaterial.resolution);
      return baseBeforeRender?.apply(this, args);
    };
    group.add(line);
    return {line, geometry, shared, look};
  }

  function positionsFor(entry) {
    if (entry.kind === 'part') return 'shared';
    const shape = shapeFor(entry.partId);
    const segments = entry.kind === 'face' ? faceOutlineSegments(shape, entry.index) : edgeSegments(shape, entry.index);
    return segments.length ? segments.flat(2) : [];
  }

  function build(entry) {
    const group = groupFor(entry.partId);
    if (!group) return null;
    const positions = positionsFor(entry);
    if (positions !== 'shared' && !positions.length) return null;
    return lineFrom(group, entry, positions);
  }

  function dispose(record) {
    if (!record.object) return;
    const {line, geometry, shared} = record.object;
    line.parent?.remove(line);
    if (!shared) geometry.dispose?.();
  }

  // Give a drawn line the look of its entry now (a role or theme change): the cached material, never new geometry.
  function restyle(record) {
    if (!record.object) return false;
    const look = entryLook(record.entry, theme);
    const current = record.object.look;
    if (current.colour === look.colour && current.width === look.width && current.theme === look.theme) return false;
    const material = materials.get(look, {overlay: record.entry.overlay});
    if (!material) return false;
    record.object.line.material = material;
    record.object.look = look;
    return true;
  }

  return {
    // Patch every part's face materials (idempotent) and set each part's selected wash.
    syncMaterials(components = []) {
      if (!viewer.ready) return false;
      componentParts = new Set(components);
      let changed = false;
      for (const [partId, group] of Object.entries(viewer.nestedGroup?.groups || {})) {
        for (const material of faceMaterials(group)) {
          washMaterial(material);
          const own = material.userData?.labWash;
          const wash = partWash(componentParts.has(partId));
          if (own && own.value !== wash) { own.value = wash; changed = true; }
        }
      }
      return changed;
    },
    // The hover layer's wash (hoverWash): 50% on a hovered face, else none.
    setHoverWash(value) {
      hoverUniform ||= {value: 0};
      const next = Number(value) || 0;
      if (hoverUniform.value === next) return false;
      hoverUniform.value = next;
      return true;
    },
    // Rebuild only the lines whose geometry is new or gone, and restyle the ones whose role changed. Returns whether
    // anything changed.
    sync(state) {
      if (!viewer.ready) return false;
      const wanted = highlightEntries(state);
      let changed = false;
      for (const [key, record] of lines) {
        const entry = wanted.get(key);
        if (entry && groupFor(entry.partId) === record.group) {
          // A line that could not be built (no segments) stays a record without a line, so it is not retried every sync.
          record.entry = entry;
          if (restyle(record)) changed = true;
          continue;
        }
        dispose(record); lines.delete(key); changed = true;
      }
      for (const [key, entry] of wanted) {
        if (lines.has(key)) continue;
        const object = build(entry);
        lines.set(key, {entry, group: groupFor(entry.partId), object});
        if (object) changed = true;
      }
      return changed;
    },
    // Light or Dark: every drawn line swaps to that theme's material. Returns whether any line changed.
    setTheme(next) {
      const value = normalizeLineTheme(next);
      if (value === theme) return false;
      theme = value;
      let changed = false;
      for (const record of lines.values()) if (restyle(record)) changed = true;
      return changed;
    },
    get theme() { return theme; },
    get keys() { return [...lines.keys()]; },
    // How many materials the lines share (one per colour, width and theme), for the live checks.
    get materialCount() { return materials.size; },
    // Line objects per key, for the live checks.
    debug() {
      return [...lines.entries()].map(([key, record]) => ({key, role: record.entry.role, hovered: record.entry.hovered, lines: record.object ? 1 : 0,
        colour: record.object?.look.colour ?? null, width: record.object?.look.width ?? null, theme: record.object?.look.theme ?? null,
        dashed: Boolean(record.object?.line.material.dashed), visible: record.object ? record.object.line.visible : false}));
    },
    clear() {
      for (const record of lines.values()) dispose(record);
      lines.clear();
      materials.dispose();
      source = null;
      componentParts = new Set();
    },
  };
}
