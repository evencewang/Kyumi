// Snapping engine (cad-v3 V3-R2, design D3). Pure: no Three.js and no DOM, so it runs in node tests.
//
// Given the entities the GPU id buffer found near the cursor, the part's display shape and G1 snap data
// (display.json snapGeometry[partId]), it lists snap candidates and picks the best one within 6 CSS px in
// the order vertex or endpoint, circle centre, midpoint, on the edge line, on the face.
//
// G1 data rules (G1 review, restated for the binary display in G4): endpoints come from edgeVertices into the exact
// obj_vertices points, never the display polyline ends; the exact arrays (obj_vertices and the flat snapGeometry
// arrays) are plain numbers or Float64Array, never Float32; a null triple (null or NaN) means unavailable and never
// becomes (0,0,0); only true circles (edgeCircles) have a centre. The drawing arrays (mesh vertices and normals, edge
// polylines) may be Float32Array: on-edge and on-face points come from them and can move by about 1e-5 mm, well inside
// the service's projection onto the B-rep.

export const SNAP_RADIUS_PX = 6;
// Card H1: `part` is the whole-part kind (its snap mark is the hexagon, mark-shapes.js). No candidate is ever made for it
// here: a hover on a whole part is the component hover, which shows the hexagon without a snap. It ranks last, so the
// priorities of the others are unchanged, and the kinds a tool snaps to are still the entity kinds.
export const ENTITY_SNAP_KINDS = Object.freeze(['vertex', 'endpoint', 'centre', 'midpoint', 'on-edge', 'on-face']);
export const SNAP_KINDS = Object.freeze([...ENTITY_SNAP_KINDS, 'part']);
export const SNAP_KIND_LABELS = Object.freeze({vertex: 'Vertex', endpoint: 'Endpoint', centre: 'Centre', midpoint: 'Midpoint', 'on-edge': 'On edge', 'on-face': 'On face',
  part: 'Whole part'});
const RANK = Object.freeze({vertex: 0, endpoint: 0, centre: 1, midpoint: 2, 'on-edge': 3, 'on-face': 4, part: 5});

// In card F1 Measure shows marks for vertices (and edge endpoints, which are vertices), edges and faces only.
// Midpoint, centre and on-face spot commits arrive with G2/F3 (Measure) and F2 (Comment).
export const MEASURE_F1_KINDS = Object.freeze(['vertex', 'endpoint', 'on-edge', 'on-face']);

const KINDS_BY_MODE = Object.freeze({
  auto: ENTITY_SNAP_KINDS,
  face: ['on-face'],
  edge: ['endpoint', 'centre', 'midpoint', 'on-edge'],
  vertex: ['vertex', 'endpoint'],
  component: [],
});

// The snap kinds a Selection Mode allows, narrowed to the kinds a tool can use.
export function snapKindsFor(mode = 'auto', allowed = ENTITY_SNAP_KINDS) {
  return (KINDS_BY_MODE[mode] || []).filter(kind => allowed.includes(kind));
}

export function snappingActive({enabled = true, altKey = false} = {}) {
  return Boolean(enabled) && !altKey;
}

const ZERO = Object.freeze([0, 0, 0]);
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const isZero = offset => !offset || (offset[0] === 0 && offset[1] === 0 && offset[2] === 0);
// World = source + explode offset. With no offset the exact source numbers are returned untouched.
const toWorld = (point, offset) => isZero(offset) ? [...point] : add(point, offset);

// One triple from a flat array, or null when any value is missing, null or not finite.
export function tripleAt(flat, index) {
  if (!flat || typeof flat.length !== 'number' || !Number.isInteger(index) || index < 0) return null;
  const base = index * 3;
  if (base + 2 >= flat.length) return null;
  const triple = [flat[base], flat[base + 1], flat[base + 2]];
  return triple.every(isNumber) ? triple : null;
}

export function vertexPoint(shape, vertexIndex) {
  return tripleAt(shape?.obj_vertices, vertexIndex);
}

// Distinct vertex indices at an edge's oriented ends (-1 means no vertex there; a closed edge repeats one).
export function edgeEndpointIndices(snap, edgeIndex) {
  const flat = snap?.edgeVertices;
  if (!flat || !Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex * 2 + 1 >= flat.length) return [];
  const ends = [flat[edgeIndex * 2], flat[edgeIndex * 2 + 1]].filter(value => Number.isInteger(value) && value >= 0);
  return [...new Set(ends)];
}

export function edgeMidpoint(snap, edgeIndex) {
  return tripleAt(snap?.edgeMidpoints, edgeIndex);
}

export function edgeCircle(snap, edgeIndex) {
  const circle = (snap?.edgeCircles || []).find(entry => entry?.edge === edgeIndex);
  if (!circle || !Array.isArray(circle.centre) || !circle.centre.every(isNumber)) return null;
  return {edge: edgeIndex, centre: [...circle.centre], axis: Array.isArray(circle.axis) && circle.axis.every(isNumber) ? [...circle.axis] : null,
    radius: isNumber(circle.radius) ? circle.radius : null};
}

const rangeCache = new WeakMap();
function prefixRanges(shape, key) {
  let byKey = rangeCache.get(shape);
  if (!byKey) { byKey = {}; rangeCache.set(shape, byKey); }
  if (!byKey[key]) {
    const counts = shape?.[key] || [];
    const starts = new Array(counts.length);
    let cursor = 0;
    for (let i = 0; i < counts.length; i++) { starts[i] = cursor; cursor += Number(counts[i]) || 0; }
    byKey[key] = starts;
  }
  return byKey[key];
}

// Display polyline of one edge: segment endpoints in the part's source frame.
export function edgeSegments(shape, edgeIndex) {
  const counts = shape?.segments_per_edge;
  const edges = shape?.edges;
  if (!counts || !edges || !Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= counts.length) return [];
  const start = prefixRanges(shape, 'segments_per_edge')[edgeIndex];
  const segments = [];
  for (let s = 0; s < Number(counts[edgeIndex]); s++) {
    const base = (start + s) * 6;
    if (base + 5 >= edges.length) break;
    segments.push([[edges[base], edges[base + 1], edges[base + 2]], [edges[base + 3], edges[base + 4], edges[base + 5]]]);
  }
  return segments;
}

// Keep only what a cut leaves (card F2b): `keep(worldPoint)` is false on the cut-away side. A segment crossing the
// cut is trimmed to its kept part (bisection on the segment parameter), so t is moved to the kept end nearest it.
function keptParameter(t, at, keep) {
  if (!keep || keep(at(t))) return t;
  const ends = [0, 1].filter(end => keep(at(end)));
  if (!ends.length) return null;
  const end = ends.sort((p, q) => Math.abs(p - t) - Math.abs(q - t))[0];
  let inside = end, outside = t;
  for (let i = 0; i < 24; i++) { const mid = (inside + outside) / 2; if (keep(at(mid))) inside = mid; else outside = mid; }
  return inside;
}

// Closest point on the edge's display polyline to the cursor, measured on screen. The 3D point lies on the
// drawn edge (within display tolerance); with a perspective camera the screen parameter is an approximation.
export function nearestOnEdge({shape, edgeIndex, cursor, project, offset = ZERO, keep = null}) {
  let best = null;
  for (const [a, b] of edgeSegments(shape, edgeIndex)) {
    const wa = toWorld(a, offset), wb = toWorld(b, offset);
    const pa = project(wa), pb = project(wb);
    if (!pa || !pb) continue;
    const dx = pb.x - pa.x, dy = pb.y - pa.y;
    const lengthSquared = dx * dx + dy * dy;
    const raw = lengthSquared > 1e-12 ? Math.min(1, Math.max(0, ((cursor.x - pa.x) * dx + (cursor.y - pa.y) * dy) / lengthSquared)) : 0;
    const t = keptParameter(raw, u => [wa[0] + u * (wb[0] - wa[0]), wa[1] + u * (wb[1] - wa[1]), wa[2] + u * (wb[2] - wa[2])], keep);
    if (t === null) continue;
    const x = pa.x + t * dx, y = pa.y + t * dy;
    const distancePx = Math.hypot(cursor.x - x, cursor.y - y);
    if (!best || distancePx < best.distancePx) {
      const source = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
      best = {sourcePoint: source, point: toWorld(source, offset), distancePx, depth: pa.depth + t * (pb.depth - pa.depth)};
    }
  }
  return best;
}

// Möller–Trumbore, double sided. Returns the ray parameter or null.
export function rayTriangle(origin, direction, a, b, c, epsilon = 1e-12) {
  const edge1 = sub(b, a), edge2 = sub(c, a);
  const p = cross(direction, edge2);
  const determinant = dot(edge1, p);
  if (Math.abs(determinant) < epsilon) return null;
  const inverse = 1 / determinant;
  const s = sub(origin, a);
  const u = dot(s, p) * inverse;
  if (u < 0 || u > 1) return null;
  const q = cross(s, edge1);
  const v = dot(direction, q) * inverse;
  if (v < 0 || u + v > 1) return null;
  return dot(edge2, q) * inverse;
}

// Where the cursor ray meets one face's display triangles (source frame), nearest first. With `keep`, the nearest hit a
// cut leaves (a concave face such as a bore is met twice; its near side may be cut away).
export function rayFaceHit({shape, faceIndex, ray, offset = ZERO, keep = null}) {
  const counts = shape?.triangles_per_face, triangles = shape?.triangles, vertices = shape?.vertices;
  if (!ray || !counts || !triangles || !vertices || !Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= counts.length) return null;
  const origin = isZero(offset) ? ray.origin : sub(ray.origin, offset);
  const first = prefixRanges(shape, 'triangles_per_face')[faceIndex];
  const vertex = index => [vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]];
  let best = null;
  const kept = hit => !keep || keep(toWorld([origin[0] + hit * ray.direction[0], origin[1] + hit * ray.direction[1], origin[2] + hit * ray.direction[2]], offset));
  for (let t = first; t < first + Number(counts[faceIndex]); t++) {
    const hit = rayTriangle(origin, ray.direction, vertex(triangles[t * 3]), vertex(triangles[t * 3 + 1]), vertex(triangles[t * 3 + 2]));
    if (hit !== null && hit >= 0 && (best === null || hit < best) && kept(hit)) best = hit;
  }
  if (best === null) return null;
  const source = [origin[0] + best * ray.direction[0], origin[1] + best * ray.direction[1], origin[2] + best * ray.direction[2]];
  return {sourcePoint: source, point: toWorld(source, offset), t: best};
}

function pointCandidate(kind, source, {cursor, project, offset, entity, via, keep = null}) {
  if (!source) return null;
  const point = toWorld(source, offset);
  if (keep && !keep(point)) return null;
  const screen = project(point);
  if (!screen) return null;
  return {kind, entity, ...(via ? {via} : {}), sourcePoint: [...source], point, depth: screen.depth,
    distancePx: Math.hypot(screen.x - cursor.x, screen.y - cursor.y)};
}

// Every candidate the hovered entities offer. `hovers` are id-buffer results for one part, for example the
// best entity in a 6 px window, the nearest edge and the face under the cursor: [{kind, index, point?}].
// `project(worldPoint)` returns {x, y, depth} in canvas CSS px (depth = view distance) or null off screen.
// `keep(worldPoint)`, while a cut is on, is false on the cut-away side: nothing there is offered (card F2b).
export function snapCandidates({hovers = [], shape, snap, cursor, project, ray = null, offset = ZERO, depthTolerance = 0, keep = null} = {}) {
  const candidates = [];
  const push = candidate => { if (candidate) candidates.push(candidate); };
  const context = {cursor, project, offset, keep};
  let surfaceDepth = null;
  for (const hover of hovers) {
    if (!hover || !Number.isInteger(hover.index)) continue;
    if (hover.kind === 'vertex') {
      push(pointCandidate('vertex', vertexPoint(shape, hover.index), {...context, entity: {kind: 'vertex', index: hover.index}}));
    } else if (hover.kind === 'edge') {
      const edge = {kind: 'edge', index: hover.index};
      for (const vertexIndex of edgeEndpointIndices(snap, hover.index)) {
        push(pointCandidate('endpoint', vertexPoint(shape, vertexIndex), {...context, entity: {kind: 'vertex', index: vertexIndex}, via: edge}));
      }
      push(pointCandidate('centre', edgeCircle(snap, hover.index)?.centre || null, {...context, entity: edge}));
      push(pointCandidate('midpoint', edgeMidpoint(snap, hover.index), {...context, entity: edge}));
      const on = nearestOnEdge({shape, edgeIndex: hover.index, cursor, project, offset, keep});
      if (on) candidates.push({kind: 'on-edge', entity: edge, ...on});
    } else if (hover.kind === 'face') {
      const face = {kind: 'face', index: hover.index};
      const hit = rayFaceHit({shape, faceIndex: hover.index, ray, offset, keep});
      const idPoint = Array.isArray(hover.point) && hover.point.every(isNumber) && (!keep || keep(hover.point)) ? [...hover.point] : null;
      const world = hit?.point || idPoint;
      const screen = world ? project(world) : null;
      if (screen) {
        surfaceDepth = surfaceDepth === null ? screen.depth : Math.min(surfaceDepth, screen.depth);
        candidates.push({kind: 'on-face', entity: face, sourcePoint: hit?.sourcePoint || sub(world, offset || ZERO), point: world,
          depth: screen.depth, distancePx: Math.hypot(screen.x - cursor.x, screen.y - cursor.y)});
      }
    }
  }
  // Circle centres of the part near the cursor, for example the middle of a hole, unless they sit behind the
  // surface under the cursor.
  if (surfaceDepth !== null) {
    for (const circle of snap?.edgeCircles || []) {
      if (candidates.some(item => item.kind === 'centre' && item.entity.index === circle?.edge)) continue;
      const centre = edgeCircle(snap, circle?.edge);
      const candidate = centre && pointCandidate('centre', centre.centre, {...context, entity: {kind: 'edge', index: centre.edge}});
      if (candidate && candidate.depth <= surfaceDepth + depthTolerance) candidates.push(candidate);
    }
  }
  return candidates;
}

// The best candidate within the radius, by kind priority then screen distance.
export function chooseSnap(candidates = [], {kinds = ENTITY_SNAP_KINDS, radius = SNAP_RADIUS_PX} = {}) {
  let best = null;
  for (const candidate of candidates) {
    if (!kinds.includes(candidate.kind) || !(candidate.distancePx <= radius)) continue;
    if (!best || RANK[candidate.kind] < RANK[best.kind] || (RANK[candidate.kind] === RANK[best.kind] && candidate.distancePx < best.distancePx)) best = candidate;
  }
  return best;
}

// A cut surface entity (card MX2, G5 cap references) is named for what it is: "Cut face 1", "Cut edge 2", "Cut vertex 3".
// The one copy of these words (NV1b-MX2 stack-top review, Minor 12): measure-tag.js reads them from here; this module
// imports nothing.
export const CAP_WORDS = Object.freeze({'cap-face': 'Cut face', 'cap-edge': 'Cut edge', 'cap-vertex': 'Cut vertex'});
export const entityName = entity => CAP_WORDS[entity.kind] ? `${CAP_WORDS[entity.kind]} ${entity.index + 1}`
  : `${entity.kind[0].toUpperCase()}${entity.kind.slice(1)} ${entity.index + 1}`;
export const componentLabel = name => typeof name === 'string' && name.trim() && !name.trim().startsWith('/') ? name.trim() : 'Part';

// Notice line text, for example "Midpoint, Edge 12, Bracket", or "Vertex 5, Bracket" when the kind would only repeat
// the entity's own name. Commas, never "·" (Jimmy, 24 Sep; Claude Design turn 3 frame 3F-b). Uses the component name,
// never an internal id. Measure's A/B chips and selection line use the same form for their point picks (card F3).
export function snapNotice(snap, componentName) {
  if (!snap) return '';
  const entity = snap.via || snap.entity;
  const kind = SNAP_KIND_LABELS[snap.kind];
  const repeated = kind.toLowerCase() === entity.kind.replace(/^cap-/, '');
  return `${repeated ? '' : `${kind}, `}${entityName(entity)}, ${componentLabel(componentName)}`;
}
