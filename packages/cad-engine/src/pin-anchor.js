import {closestOnTriangle, faceNormalAt, fromXYZ, PIN_TOLERANCE_MM, unit} from './pin-model.js';
import {edgeSegments, tripleAt} from './snapping.js';

// Re-finding a pin's face, edge or vertex after the model was processed again (card F2b change 8; V3-R5; design D4;
// BEHAVIOUR 6). Pure: no Three.js and no DOM.
//
// The pin's saved point is the truth; the entity link is a hint. In order:
// 1. The same conversion (bundle generation): the stored entity.
// 2. The part's topology digest is unchanged: the stored entity (entity indices are stable within a digest).
// 3. Otherwise the nearest entity of the same kind in the same part within 2 × toleranceMm of the point; a face also
//    needs its normal at the point to agree with the pin's direction within about 10°. A face is looked for within
//    2 × the larger of toleranceMm and that face's display tolerance in the open model (use-measured-pick-window
//    design Decision 2, deviation 4: a measured B-spline face's drawn mesh can sit further off than a stored 0.05 mm).
// 4. Otherwise nothing: the pin stays exactly at its point, nothing highlights, and its list row says so.
// Nothing here moves or deletes a pin or writes anything back.

export const REFIND_TOLERANCE_FACTOR = 2;
export const FACE_NORMAL_AGREEMENT_DEG = 10;
const COS_AGREEMENT = Math.cos(FACE_NORMAL_AGREEMENT_DEG * Math.PI / 180);

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(isNumber);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// Nearer wins; at the same distance (two circles sharing a centre, edges meeting at an endpoint) the stored index
// wins, else the first. "The same distance" allows for the Float32 drawing mesh (card G4): a point at an exact CAD
// vertex sits up to about 1e-5 mm from each Float32 face or edge polyline meeting there, differently for each, so
// the tie is 1e-4 mm, above that rounding and far below the 2 × tolerance search radius (at least 0.002 mm).
export const TIE_MM = 1e-4;
const better = (near, index, best, prefer) => !best || near < best.distance - TIE_MM || (Math.abs(near - best.distance) <= TIE_MM && index === prefer && best.index !== prefer);

// The wording a note uses for a pin's target: a circle centre is on an edge.
export const anchorKind = anchor => ({face: 'face', edge: 'edge', centre: 'edge', vertex: 'vertex', part: 'part', cap: 'cut surface'})[anchor?.target] || 'part';
export const anchorNote = kind => `The ${kind} this pin was on changed. The pin shows where it was placed.`;

export function pointSegmentDistance(point, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const lengthSquared = dot(ab, ab);
  const t = lengthSquared > 1e-24 ? Math.max(0, Math.min(1, ((point[0] - a[0]) * ab[0] + (point[1] - a[1]) * ab[1] + (point[2] - a[2]) * ab[2]) / lengthSquared)) : 0;
  return distance(point, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
}

// The nearest face of a shape within `limit` of a point whose outward normal there agrees with `normal` (when given).
// `limit` is one distance for every face, or a function of the face index giving each face its own.
export function nearestFace(shape, point, {limit, normal = null, prefer = null} = {}) {
  const limitOf = typeof limit === 'function' ? limit : () => limit;
  const counts = shape?.triangles_per_face, triangles = shape?.triangles, vertices = shape?.vertices;
  if (!counts || !triangles || !vertices || !finite3(point)) return null;
  const vertex = index => [vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]];
  const wanted = unit(normal);
  let first = 0, best = null;
  for (let face = 0; face < counts.length; face++) {
    const count = Number(counts[face]) || 0;
    let near = Infinity;
    for (let t = first; t < first + count; t++) {
      const a = vertex(triangles[t * 3]), b = vertex(triangles[t * 3 + 1]), c = vertex(triangles[t * 3 + 2]);
      const d = distance(point, closestOnTriangle(point, a, b, c).point);
      if (d < near) near = d;
    }
    first += count;
    if (!(near <= limitOf(face)) || !better(near, face, best, prefer)) continue;
    if (wanted) {
      const there = faceNormalAt(shape, face, point);
      if (!there || dot(there, wanted) < COS_AGREEMENT) continue;
    }
    best = {index: face, distance: near};
  }
  return best;
}

export function nearestEdge(shape, point, {limit, prefer = null} = {}) {
  const counts = shape?.segments_per_edge;
  if (!counts || !finite3(point)) return null;
  let best = null;
  for (let edge = 0; edge < counts.length; edge++) {
    let near = Infinity;
    for (const [a, b] of edgeSegments(shape, edge)) near = Math.min(near, pointSegmentDistance(point, a, b));
    if (near <= limit && better(near, edge, best, prefer)) best = {index: edge, distance: near};
  }
  return best;
}

export function nearestVertex(shape, point, {limit, prefer = null} = {}) {
  const flat = shape?.obj_vertices;
  if (!flat || !finite3(point)) return null;
  let best = null;
  for (let index = 0; index * 3 + 2 < flat.length; index++) {
    const at = tripleAt(flat, index);
    if (!at) continue;
    const near = distance(point, at);
    if (near <= limit && better(near, index, best, prefer)) best = {index, distance: near};
  }
  return best;
}

// A circle centre pin re-finds the circular edge whose centre is nearest its point.
export function nearestCircle(snap, point, {limit, prefer = null} = {}) {
  let best = null;
  for (const circle of snap?.edgeCircles || []) {
    if (!Number.isInteger(circle?.edge) || !finite3(circle.centre)) continue;
    const near = distance(point, circle.centre);
    if (near <= limit && better(near, circle.edge, best, prefer)) best = {index: circle.edge, distance: near};
  }
  return best;
}

// The decision table. `part` is the pin's part in the open model ({topologyDigest, shape}) or null when the model has
// no such part; `snap` its snap geometry; `faceTolerance` (face index -> mm) its faces' display tolerances in the open
// model (pin-model.js faceTolerances), none for the stored tolerance alone. Returns {state, entity, kind, note}:
//   current      same conversion, stored entity
//   same-digest  unchanged topology, stored entity
//   refound      nearest entity of the same kind within tolerance
//   missing      nothing found: no highlight, the note
//   part-missing the part itself is gone: no highlight, the note
export function resolvePinAnchor(pin, {generation = null, part = null, snap = null, faceTolerance = null} = {}) {
  const anchor = pin?.anchor;
  const kind = anchorKind(anchor);
  const result = (state, entity = null) => ({state, entity: entity ? {kind: entity.kind, index: entity.index} : null, kind,
    note: state === 'missing' || state === 'part-missing' ? anchorNote(kind) : null});
  if (!anchor) return result('missing');
  if (!part) return result('part-missing');
  if (anchor.target === 'part') return result('current');
  // A cut surface pin (card MX2): the same conversion is current; after reprocessing its cap is looked for again on its
  // saved cut by the service (capRefind), so it waits ('cap-pending') with no note until that answers.
  if (anchor.target === 'cap') return result(anchor.generation && generation && anchor.generation === generation ? 'current' : 'cap-pending');
  if (anchor.generation && generation && anchor.generation === generation) return result('current', anchor.entity);
  if (anchor.entity && typeof anchor.topology === 'string' && anchor.topology && part.topologyDigest === anchor.topology) return result('same-digest', anchor.entity);
  const point = fromXYZ(pin.position);
  const stored = isNumber(anchor.toleranceMm) && anchor.toleranceMm > 0 ? anchor.toleranceMm : PIN_TOLERANCE_MM;
  const limit = REFIND_TOLERANCE_FACTOR * stored;
  // Face pins: each candidate face within 2 × max(stored, that face's display tolerance), never less than today's.
  const faceLimit = typeof faceTolerance === 'function'
    ? face => { const own = faceTolerance(face); return REFIND_TOLERANCE_FACTOR * (isNumber(own) ? Math.max(stored, own) : stored); }
    : limit;
  const shape = part.shape;
  const prefer = Number.isInteger(anchor.entity?.index) ? anchor.entity.index : null;
  let found = null, entityKind = null;
  if (anchor.target === 'face') { found = nearestFace(shape, point, {limit: faceLimit, normal: fromXYZ(pin.normal), prefer}); entityKind = 'face'; }
  else if (anchor.target === 'edge') { found = nearestEdge(shape, point, {limit, prefer}); entityKind = 'edge'; }
  else if (anchor.target === 'centre') { found = nearestCircle(snap, point, {limit, prefer}); entityKind = 'edge'; }
  else if (anchor.target === 'vertex') { found = nearestVertex(shape, point, {limit, prefer}); entityKind = 'vertex'; }
  return found ? result('refound', {kind: entityKind, index: found.index}) : result('missing');
}

// Re-find a cut surface pin after reprocessing (card MX2): `answer` is the section_profile_v1 answer for the pin's part on its
// saved cut, in the reprocessed model. Its cap face is found again when a face's centroid sits where the saved one was
// (G5 anchors: within 1e-6 mm); otherwise the reference is stale and the pin stays where it was, with the anchor note.
export const CAP_ANCHOR_MM = 1e-6;
export function capRefind(pin, answer) {
  const saved = pin?.anchor?.cap;
  const kind = anchorKind(pin?.anchor);
  const missing = {state: 'missing', entity: null, kind, note: anchorNote(kind)};
  if (!saved || !finite3(saved.centroidMm) || !answer) return missing;
  const part = (answer.parts || []).find(item => item?.partId === pin.anchor.partId);
  const face = (part?.faces || []).find(item => finite3(item?.centroidMm) && distance(item.centroidMm, saved.centroidMm) <= CAP_ANCHOR_MM);
  return face ? {state: 'refound', entity: null, kind, note: null, cap: {...saved, index: face.index, cutSignature: answer.cutSignature || saved.cutSignature}} : missing;
}
