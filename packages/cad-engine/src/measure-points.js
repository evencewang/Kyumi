// Measure point picks (card F3; DECISIONS "F3 alignment", 24 September; G2 service contract, SERVICE-additions.md).
// Pure: no Three.js and no DOM. A point reference names one original entity plus the point the viewer showed; the
// service resolves it onto the B-rep before measuring, so nothing here is ever measured from the sent point.

import {commentSnapKinds} from './pin-model.js';
import {componentLabel, entityName, MEASURE_F1_KINDS, snapKindsFor, snapNotice} from './snapping.js';

export const POINT_CAPABILITY = 'point_reference_v1';
export const POINT_GATE_REASON = 'This service cannot measure from points.';
// Snap kind → the entity kind it names on the wire (G2 table): an edge end names its edge, not the vertex.
export const POINT_SNAPS = Object.freeze({vertex: 'vertex', endpoint: 'edge', centre: 'edge', midpoint: 'edge', 'on-edge': 'edge', 'on-face': 'face'});
// The G2 method labels, for Result Details and Copy.
export const METHOD_LABELS = Object.freeze({vertex: 'Vertex', endpoint: 'Edge end', centre: 'Circle centre', midpoint: 'Edge midpoint',
  'on-edge': 'Point on edge', 'on-face': 'Point on face'});
// The frame origin with Point to point on: exact points only, never a loose spot (F3 alignment 3).
export const ORIGIN_SNAPS = Object.freeze(['vertex', 'endpoint', 'centre', 'midpoint']);
export const ORIGIN_NOTICE = 'Pick a vertex, edge end, circle centre or midpoint for the origin.';

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
export const isPointRef = ref => ref?.kind === 'point';

// The wire shape, keys in the service's order. Null when anything is missing or the snap and entity disagree.
export function pointRef({generation, partId, entity, point, snap}) {
  if (typeof generation !== 'string' || !generation || typeof partId !== 'string' || !partId || !Object.hasOwn(POINT_SNAPS, snap)) return null;
  if (!entity || entity.kind !== POINT_SNAPS[snap] || !Number.isInteger(entity.index) || entity.index < 0 || !finite3(point)) return null;
  return {generation, partId, kind: 'point', entity: {kind: entity.kind, index: entity.index}, point: [...point], snap};
}

// A snap candidate (snapping.js) as a point pick. `point` is the candidate's assembled source point (explode offset
// removed); `snap` is its kind; an endpoint names its edge (`via`).
export function pointRefFromSnap({generation, partId, snap}) {
  if (!snap) return null;
  return pointRef({generation, partId, entity: snap.kind === 'endpoint' ? snap.via : snap.entity, point: snap.sourcePoint, snap: snap.kind});
}

// A click that no hover could be read for (the CPU hit path, Select Other): the spot on the face or edge under the
// cursor, or the vertex. `offset` is the part's current explode offset, subtracted so the pick is saved assembled
// (card MX1: Measure works while exploded).
export function pointRefFromHit(hit, offset = [0, 0, 0]) {
  const entity = hit?.entity;
  const snap = {face: 'on-face', edge: 'on-edge', vertex: 'vertex'}[entity?.kind];
  if (!snap || !finite3(hit.point)) return null;
  return pointRef({generation: entity.generation, partId: entity.partId, entity, point: hit.point.map((value, index) => value - (Number(offset?.[index]) || 0)), snap});
}

// Whether a pair can ask the service for an analytic angle: two edges or faces. A point has no direction (card F3), and
// neither has a vertex: the service refuses both ("Angle requires two lines, two planes, two axes, or a line and plane")
// with a 422 the console logs (card P1, checkpoint 2 gap 9).
// Card MX2: a cut edge or cut face (a G5 cap reference) measures as an edge or a planar face, angle included.
// Card TX1 item 7 (TODO 21): the pair's geometry types must be one the service answers, mirroring server/measure.py
// analytic_angle_v1: two lines, two planes, two axes (a circle or a cylinder each), or a line and a plane. `types` are
// the references' geometry types ('line', 'circle', 'plane', 'cylinder', ...), read from their descriptors; a cut face is
// a plane. An unknown type (null: no descriptor, or a cut edge) keeps today's request, so no answerable angle is lost.
export const ANGLE_AXIS_TYPES = Object.freeze(['circle', 'cylinder']);
export function angleAnswerable(types = []) {
  const [a, b] = types || [];
  if (!a || !b) return null;
  if (a === 'line' && b === 'line') return true;
  if (a === 'plane' && b === 'plane') return true;
  if (ANGLE_AXIS_TYPES.includes(a) && ANGLE_AXIS_TYPES.includes(b)) return true;
  return (a === 'line' && b === 'plane') || (a === 'plane' && b === 'line');
}
export const angleRequestable = (entities, types = []) => Array.isArray(entities) && entities.length === 2
  && entities.every(entity => !isPointRef(entity) && ['edge', 'face', 'cap-edge', 'cap-face'].includes(entity?.kind))
  && angleAnswerable(entities.map((entity, index) => entity.kind === 'cap-face' ? 'plane' : types?.[index] || null)) !== false;

// The kinds a Measure click can pick (card F3 change 1). Point to point uses Comment's rule; Component keeps today's
// Measure behaviour (no snap kinds: the whole part). Off, Measure keeps F1's kinds.
export function measureSnapKinds(mode = 'auto', {pointToPoint = false, snapping = true, wireframe = false} = {}) {
  if (!pointToPoint || mode === 'component') return snapKindsFor(mode, MEASURE_F1_KINDS);
  return commentSnapKinds(mode, {snapping, wireframe});
}

// The frame origin's kinds: a vertex (and an edge end, which is a vertex) as today; with Point to point on, also a circle
// centre and an edge midpoint when snapping is on (they are snaps; the vertex rule ignores the toggle, as Comment's).
export function originSnapKinds({pointToPoint = false, snapping = true} = {}) {
  if (!pointToPoint) return snapKindsFor('vertex', MEASURE_F1_KINDS);
  return snapping ? [...ORIGIN_SNAPS] : ['vertex', 'endpoint'];
}

// What the origin slot accepts: a vertex, as today; with Point to point on, also an exact point pick.
export function originAccepts(ref, {pointToPoint = false} = {}) {
  if (isPointRef(ref)) return pointToPoint && ORIGIN_SNAPS.includes(ref.snap) && Boolean(pointRef(ref));
  return ref?.kind === 'vertex';
}

// "{Kind}, {Entity N}, {Part}" (the snap notice form), or "{Entity N}, {Part}" for an entity reference.
export function referenceLabel(ref, componentName) {
  if (!ref) return '';
  if (isPointRef(ref)) return snapNotice({kind: ref.snap, entity: ref.entity}, componentName);
  // A cut surface entity (card MX2): "Cut edge 2, Tube".
  if (!['vertex', 'edge', 'face', 'cap-vertex', 'cap-edge', 'cap-face'].includes(ref.kind) || !Number.isInteger(ref.index)) return componentLabel(componentName);
  return `${entityName(ref)}, ${componentLabel(componentName)}`;
}

// A resolution's label, named from what the service resolved (the frame status names the origin this way).
export function resolutionLabel(resolution, componentName) {
  const entity = resolution?.entity;
  if (!entity || !Object.hasOwn(POINT_SNAPS, resolution.snap) || !Number.isInteger(entity.index)) return '';
  return snapNotice({kind: resolution.snap, entity: {kind: entity.kind, index: entity.index}}, componentName);
}

// The resolved point of a pick, from the service answer's entity (never the sent point).
export function resolvedPoint(resolution) {
  return finite3(resolution?.pointMm) ? [...resolution.pointMm] : null;
}

const TRUE_GEOMETRY = Object.freeze({vertex: 'vertex', edge: 'edge', face: 'face', 'cap-vertex': 'cut surface', 'cap-edge': 'cut surface', 'cap-face': 'cut surface'});
// "Moved 0.012 mm onto the true face": how far the pick moved onto the true geometry. `format(mm)` gives the text.
export function movedText(resolution, format = value => `${value} mm`) {
  const distance = resolution?.projectionDistanceMm;
  if (typeof distance !== 'number' || !Number.isFinite(distance)) return '';
  return `Moved ${format(distance)} onto the true ${TRUE_GEOMETRY[resolution.entity?.kind] || 'geometry'}`;
}

// What a refused inspect does to the picks (G2 errors, mapped by code plus reason). A refusal the service raised while
// resolving a point names its entity: that pick is dropped (when A and B both sit on that entity, the latest pick);
// beyond tolerance also re-arms its slot. Stale and every other refusal leave the picks as today (null).
export function pointRefusal(error, entities = [], lastSlot = null) {
  if (!error || error.code === 'stale' || !error.entity) return null;
  const {partId, kind, index} = error.entity;
  const matches = entities.map((ref, slot) => isPointRef(ref) && ref.partId === partId && ref.entity.kind === kind && ref.entity.index === index ? slot : -1)
    .filter(slot => slot >= 0);
  if (!matches.length) return null;
  const latest = lastSlot === 'A' ? 0 : lastSlot === 'B' ? 1 : null;
  const slot = matches.length > 1 && matches.includes(latest) ? latest : matches.at(-1);
  return {slot: slot === 0 ? 'A' : 'B', rearm: error.code === 'invalid' && error.reason === 'beyond-tolerance', message: error.message || 'The picked point was refused. Pick again.'};
}
