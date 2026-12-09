import {chooseSnap, edgeCircle, edgeMidpoint, edgeSegments, ENTITY_SNAP_KINDS, tripleAt, vertexPoint} from './snapping.js';
import {normalizeRaiser} from './raiser.js';
import {emptyDrawings, normalizeDrawings} from './drawings.js';

// Lab pins (cad-v3 design D4, BEHAVIOUR sections 3 and 4). Pure: no Three.js and no DOM, so it runs in node tests.
//
// A pin's saved point is the truth; the anchor is a hint used to highlight (and, in F2b, to re-find). Points are
// in the part's source millimetre frame, assembled: the explode offset is subtracted before saving. The stored
// shape mirrors the app's viewport port (position, normal and labelOffset as {x, y, z} / {x, y}) plus the
// proposed `anchor`.

// Severity: critical, major or minor, and nothing else (Jimmy, port DECISIONS round 7 5A and round 8 3A, relayed to
// card L1; supersedes F2a correction 8's "Not rated"). A new draft has none until one is chosen, and Save needs one. A
// stored pin with no or an unknown severity (saved before card L1) shows and lists as Major: mapped on read, the stored
// record is never rewritten.
export const PIN_SEVERITIES = Object.freeze(['critical', 'major', 'minor']);
export const SEVERITY_LABELS = Object.freeze({critical: 'Critical', major: 'Major', minor: 'Minor'});
export const LEGACY_SEVERITY = 'major';
export const CHOOSE_SEVERITY = 'Choose a severity';
export const severityOf = value => PIN_SEVERITIES.includes(value) ? value : null;
export const shownSeverity = value => severityOf(value) || LEGACY_SEVERITY;
export const severityLabel = value => SEVERITY_LABELS[shownSeverity(value)];

// Kind (card U4; DECISIONS "The lab gets the new UI before the freeze", follow-up "Add a Kind picker"): Blocker, Finding,
// Question or Note, beside Severity, with nothing chosen at first, so Save needs one. A stored pin with no or an unknown
// kind (saved before card U4) reads as Finding: mapped on read, the stored record is never rewritten.
export const PIN_KINDS = Object.freeze(['blocker', 'finding', 'question', 'note']);
export const KIND_LABELS = Object.freeze({blocker: 'Blocker', finding: 'Finding', question: 'Question', note: 'Note'});
export const LEGACY_KIND = 'finding';
export const CHOOSE_KIND = 'Choose a kind';
export const kindOf = value => PIN_KINDS.includes(value) ? value : null;
export const shownKind = value => kindOf(value) || LEGACY_KIND;
export const kindLabel = value => KIND_LABELS[shownKind(value)];
// A dragged head's 3D offset from its spot, in mm in the part's own frame (card PN1, gap 12), or null for a head at rest.
// A pin saved before card PN1 has only the screen `labelOffset`: that is read as at rest and never rewritten.
export const headOffsetOf = pin => {
  const offset = pin?.headOffset3d;
  return offset && [offset.x, offset.y, offset.z].every(value => typeof value === 'number' && Number.isFinite(value)) && (offset.x || offset.y || offset.z)
    ? {x: offset.x, y: offset.y, z: offset.z} : null;
};
// A pin head at its automatic rest position, floating off its spot: no dragged 3D offset (card PN1; U4's Reset head).
export const headAtRest = pin => !headOffsetOf(pin);
export const PROJECTIONS = Object.freeze(['orthographic', 'perspective']);
// Card MX2 (3A, gap 23): 'cap', a pin on a cut surface, "Cut surface" (its anchor keeps the cap face reference and the
// pin keeps its cut). PN3's Attached to filter lists every target here.
export const PIN_TARGETS = Object.freeze(['face', 'edge', 'vertex', 'centre', 'part', 'cap']);
export const TARGET_LABELS = Object.freeze({face: 'Face', edge: 'Edge', vertex: 'Vertex', centre: 'Centre', part: 'Part', cap: 'Cut surface'});

// A cut surface pin's cap reference (card MX2): the cap face of G5's section_profile_v1 answer for its cut signature, with
// its anchor (the face centroid, as returned). Null when anything is missing.
export function normalizeCapAnchor(value) {
  if (!value || value.kind !== 'cap-face' || !Number.isInteger(value.index) || value.index < 0 || typeof value.cutSignature !== 'string'
    || !value.cutSignature || !finite3(value.centroidMm)) return null;
  return {kind: 'cap-face', index: value.index, cutSignature: value.cutSignature, centroidMm: [...value.centroidMm]};
}
// On-edge and on-face points are within the display tolerance (BEHAVIOUR 2, lab 0.05 mm).
export const PIN_TOLERANCE_MM = 0.05;
// The measured pick window (use-measured-pick-window design Decision 1; plan S3.3). A face's display tolerance is half its
// query window: PIN_TOLERANCE_MM on an analytic face (GeomAbs 0-4: plane, cylinder, cone, sphere, torus), the larger of
// PIN_TOLERANCE_MM and its measured drawn-mesh deviation where the model's deviation sidecar names the face, and
// NON_ANALYTIC_TOLERANCE_MM on any other non-analytic face (GeomAbs 5-10): half the query's non-analytic floor, the shared
// window contract's onFaceToleranceMm.nonAnalytic (0.2 mm; restapi fix-non-analytic-pick-window), which JavaScript cannot
// ask the converter for (test/fixtures/window-contract.json keeps the two in step).
export const NON_ANALYTIC_TOLERANCE_MM = 0.1;
export const isNonAnalyticFaceType = type => Number.isInteger(type) && type >= 5 && type <= 10;
// The face tolerances of one loaded model: `parts` its display parts ({id, shape: {face_types}}), `measured` its
// checked sidecar (Map partId -> Map face index -> deviation mm; deviation-sidecar.js) or null. Held with the model and
// replaced by the next load: never stored, never shared between models.
export function faceTolerances(parts = [], measured = null) {
  const types = new Map((parts || []).map(part => [part?.id, part?.shape?.face_types || null]));
  const capByPart = new Map();
  const faceToleranceMm = (partId, face) => {
    const deviation = measured?.get(partId)?.get(face);
    if (isNumber(deviation)) return Math.max(PIN_TOLERANCE_MM, deviation);
    const faceTypes = types.get(partId);
    return faceTypes && Number.isInteger(face) && face >= 0 && face < faceTypes.length && isNonAnalyticFaceType(faceTypes[face])
      ? NON_ANALYTIC_TOLERANCE_MM : PIN_TOLERANCE_MM;
  };
  // A cut surface's tolerance (design Decision 2): its cap face names no source face, so the largest of the part's faces.
  const partCapToleranceMm = partId => {
    if (capByPart.has(partId)) return capByPart.get(partId);
    let largest = PIN_TOLERANCE_MM;
    const count = types.get(partId)?.length || 0;
    for (let face = 0; face < count; face++) largest = Math.max(largest, faceToleranceMm(partId, face));
    capByPart.set(partId, largest);
    return largest;
  };
  return {faceToleranceMm, partCapToleranceMm};
}
export const PIN_TITLE_MAX = 120;
// Card 2.46 (batch-1 R6 13A): the GD&T callout a pin's issue was raised from, on the pin (nothing is written to the
// callout): a non-empty string, else none. A pin with none carries no `calloutId` key at all.
export const calloutIdOf = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(isNumber);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// A unit vector, or null. G1 directions are already unit: they are kept bit for bit.
export function unit(vector) {
  if (!finite3(vector)) return null;
  const length = Math.hypot(...vector);
  if (!(length > 1e-9)) return null;
  return Math.abs(length - 1) < 1e-12 ? [...vector] : scale(vector, 1 / length);
}

export const toXYZ = point => ({x: point[0], y: point[1], z: point[2]});
export const fromXYZ = value => value && [value.x, value.y, value.z].every(isNumber) ? [value.x, value.y, value.z] : null;

// ---------------------------------------------------------------------------------------------------------------
// Comment picking (BEHAVIOUR 1.1 and 2)
// ---------------------------------------------------------------------------------------------------------------

// Snap kinds Comment's Selection Mode allows. Auto is face first: with snapping on, a vertex or endpoint, circle
// centre, midpoint or on-edge point within 6 px wins over the face (Q1); with snapping off only the face counts.
// Wireframe has no faces, so Auto falls back to edges and vertices. Every kind commits for Comment.
export function commentSnapKinds(mode = 'auto', {snapping = true, wireframe = false} = {}) {
  if (mode === 'face') return wireframe ? [] : ['on-face'];
  if (mode === 'edge') return snapping ? ['endpoint', 'centre', 'midpoint', 'on-edge'] : ['on-edge'];
  if (mode === 'vertex') return ['vertex', 'endpoint'];
  if (mode !== 'auto') return [];
  if (wireframe) return snapping ? ENTITY_SNAP_KINDS.filter(kind => kind !== 'on-face') : ['vertex', 'endpoint', 'on-edge'];
  return snapping ? [...ENTITY_SNAP_KINDS] : ['on-face'];
}

// What a chosen snap pins (BEHAVIOUR table 3). An endpoint pins its vertex, except with the Edge setting, where it
// stays a point on the edge. A circle centre pins the circular edge's centre.
export function commentTarget(snap, mode = 'auto') {
  if (!snap?.entity || !Number.isInteger(snap.entity.index)) return null;
  const edge = snap.via?.kind === 'edge' ? snap.via : snap.entity;
  switch (snap.kind) {
    case 'vertex': return {target: 'vertex', snap: 'vertex', entity: {kind: 'vertex', index: snap.entity.index}};
    case 'endpoint': return mode === 'edge'
      ? {target: 'edge', snap: 'endpoint', entity: {kind: 'edge', index: edge.index}}
      : {target: 'vertex', snap: 'endpoint', entity: {kind: 'vertex', index: snap.entity.index}};
    case 'centre': return {target: 'centre', snap: 'centre', entity: {kind: 'edge', index: snap.entity.index}};
    case 'midpoint':
    case 'on-edge': return {target: 'edge', snap: snap.kind, entity: {kind: 'edge', index: snap.entity.index}};
    case 'on-face': return {target: 'face', snap: 'on-face', entity: {kind: 'face', index: snap.entity.index}};
    default: return null;
  }
}

// The Comment pick from the snap candidates under the cursor: the best allowed kind within 6 px, and its target.
export function resolveCommentPick(candidates = [], {mode = 'auto', snapping = true, wireframe = false} = {}) {
  const best = chooseSnap(candidates, {kinds: commentSnapKinds(mode, {snapping, wireframe})});
  const target = best && commentTarget(best, mode);
  return target ? {...target, candidate: best} : null;
}

// The standard point a resting edge click records (table 3: the edge line, or its endpoint or midpoint).
export function restingEdgeSnapKinds({snapping = true} = {}) {
  return snapping ? ['endpoint', 'midpoint', 'on-edge'] : ['on-edge'];
}

// Select first (BEHAVIOUR 4.2): with one resting target and no tool armed, C drops the draft at that target's
// standard point; otherwise C arms Comment and waits for a click. `entityAnchor(entity)` and `componentAnchor(id)`
// return where the selection was clicked ({sourcePoint, snap} / {partId, sourcePoint, faceIndex}), or null.
export function selectFirstRequest({resting, componentAnchor = () => null, entityAnchor = () => null, toolArmed = false, shapeOf = () => null, snapOf = () => null} = {}) {
  const components = resting?.components || [], entities = resting?.entities || [];
  const count = components.length + entities.length;
  if (toolArmed) return {kind: 'arm', reason: 'tool'};
  if (count === 0) return {kind: 'arm', reason: 'empty'};
  if (count > 1) return {kind: 'arm', reason: 'several'};
  if (components.length === 1) {
    const anchor = componentAnchor(components[0]);
    if (!anchor || !finite3(anchor.sourcePoint) || typeof anchor.partId !== 'string') return {kind: 'arm', reason: 'no-point'};
    return {kind: 'draft', target: 'part', snap: null, partId: anchor.partId, entity: null,
      faceIndex: Number.isInteger(anchor.faceIndex) ? anchor.faceIndex : null, sourcePoint: [...anchor.sourcePoint]};
  }
  const entity = entities[0];
  const at = entityAnchor(entity) || {};
  const base = {kind: 'draft', partId: entity.partId, entity: {kind: entity.kind, index: entity.index}};
  if (entity.kind === 'vertex') {
    const point = vertexPoint(shapeOf(entity.partId), entity.index);
    return point ? {...base, target: 'vertex', snap: 'vertex', faceIndex: null, sourcePoint: point} : {kind: 'arm', reason: 'no-point'};
  }
  if (entity.kind === 'edge') {
    if (finite3(at.sourcePoint)) return {...base, target: 'edge', snap: at.snap || 'on-edge', faceIndex: null, sourcePoint: [...at.sourcePoint]};
    const midpoint = edgeMidpoint(snapOf(entity.partId), entity.index);
    return midpoint ? {...base, target: 'edge', snap: 'midpoint', faceIndex: null, sourcePoint: midpoint} : {kind: 'arm', reason: 'no-point'};
  }
  if (entity.kind === 'face' && finite3(at.sourcePoint)) {
    return {...base, target: 'face', snap: 'on-face', faceIndex: entity.index, sourcePoint: [...at.sourcePoint]};
  }
  return {kind: 'arm', reason: 'no-point'};
}

// Only one of Measure and Comment is armed (BEHAVIOUR 0 and 1.3). Arming one disarms the other; Measure's results
// stay. `action` is what the user did; the result is who is armed afterwards.
export function armedAfter({measure = false, comment = false} = {}, action) {
  switch (action) {
    case 'measure': return {measure: !measure, comment: false};
    case 'comment': return {measure: false, comment: !comment};
    case 'save':
    case 'select':
    case 'close-comments': return {measure: false, comment: false};
    case 'other-inspector': return {measure: false, comment: false};
    default: return {measure: Boolean(measure) && !comment, comment: Boolean(comment)};
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Direction (BEHAVIOUR table 3)
// ---------------------------------------------------------------------------------------------------------------

export function closestOnTriangle(p, a, b, c) {
  // Ericson, Real-Time Collision Detection 5.1.5. Returns barycentric weights and the point.
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return {weights: [1, 0, 0], point: a};
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return {weights: [0, 1, 0], point: b};
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return {weights: [1 - v, v, 0], point: add(a, scale(ab, v))}; }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return {weights: [0, 0, 1], point: c};
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return {weights: [1 - w, 0, w], point: add(a, scale(ac, w))}; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return {weights: [0, 1 - w, w], point: add(b, scale(sub(c, b), w))};
  }
  const denominator = 1 / (va + vb + vc), v = vb * denominator, w = vc * denominator;
  return {weights: [1 - v - w, v, w], point: add(a, add(scale(ab, v), scale(ac, w)))};
}

// Outward face normal at a point on one face (source frame), from the display triangles nearest the point. The
// triangle winding is outward (OCCT face orientation); per-vertex normals, when the shape has them, are
// interpolated for curved faces and kept on the winding's side.
export function faceNormalAt(shape, faceIndex, point) {
  const counts = shape?.triangles_per_face, triangles = shape?.triangles, vertices = shape?.vertices;
  if (!counts || !triangles || !vertices || !finite3(point) || !Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= counts.length) return null;
  let first = 0;
  for (let i = 0; i < faceIndex; i++) first += Number(counts[i]) || 0;
  const vertex = index => [vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]];
  let best = null;
  for (let t = first; t < first + Number(counts[faceIndex]); t++) {
    const ids = [triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]];
    const [a, b, c] = ids.map(vertex);
    const geometric = cross(sub(b, a), sub(c, a));
    if (!(Math.hypot(...geometric) > 1e-18)) continue;
    const closest = closestOnTriangle(point, a, b, c);
    const distance = Math.hypot(...sub(point, closest.point));
    if (!best || distance < best.distance) best = {distance, ids, weights: closest.weights, geometric};
  }
  if (!best) return null;
  const geometric = unit(best.geometric);
  const normals = shape.normals;
  if (normals && normals.length === vertices.length) {
    const blended = best.ids.reduce((sum, id, corner) => add(sum, scale([normals[id * 3], normals[id * 3 + 1], normals[id * 3 + 2]], best.weights[corner])), [0, 0, 0]);
    const smooth = unit(blended);
    if (smooth) return dot(smooth, geometric) < 0 ? scale(smooth, -1) : smooth;
  }
  return geometric;
}

// The pin's direction, used for "is it facing me" and for flying to it. Face and whole part: the face normal at the
// point. Edge and vertex: G1's direction, else towards the camera at placement. Centre: the circle axis on the
// camera's side. Returns {direction, fallback} so a caller can tell the camera fallback apart.
// A cut surface pin (card MX2) points along its cap's normal, out of the kept material (`capNormal`).
export function pinDirection({target, entity = null, faceIndex = null, shape = null, snap = null, sourcePoint = null, towardsCamera = [0, 0, 1], capNormal = null} = {}) {
  let direction = null;
  if (target === 'cap') direction = unit(capNormal);
  else if (target === 'face' || target === 'part') direction = Number.isInteger(faceIndex) ? faceNormalAt(shape, faceIndex, sourcePoint) : null;
  else if (target === 'edge') direction = unit(tripleAt(snap?.edgeDirections, entity?.index));
  else if (target === 'vertex') direction = unit(tripleAt(snap?.vertexDirections, entity?.index));
  else if (target === 'centre') {
    const axis = unit(edgeCircle(snap, entity?.index)?.axis || null);
    const towards = unit(towardsCamera);
    if (axis) direction = towards && dot(axis, towards) < 0 ? scale(axis, -1) : axis;
  }
  if (direction) return {direction, fallback: false};
  return {direction: unit(towardsCamera) || [0, 0, 1], fallback: true};
}

// ---------------------------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------------------------

// OpenCASCADE's STEP writer names a product that has no name "Open CASCADE STEP translator <version> <number>" ("... 7.9 1",
// "... 7.9 11.2"). It names the program, not the part, so it reads as no name.
const EXPORTER_PLACEHOLDER = /^open cascade step translator\b/i;

// A name a person can read: not empty, not an internal id, not a name the file lost ("??????"), not an exporter's
// placeholder. (Moved here from tree.js by card S1, so the tree, the pins and main.js share one rule; tree.js re-exports
// it.)
export const readableName = name => {
  const text = typeof name === 'string' ? name.trim() : '';
  return text && !text.startsWith('/') && !/^[?\s]+$/.test(text) && !EXPORTER_PLACEHOLDER.test(text) ? text : '';
};

// A row name's occurrence suffix, kept whole when the name is cut: "Bolt M3 (4 of 8)" → "Bolt M3" and "(4 of 8)".
export function splitOccurrence(text = '') {
  const match = /^(.*\S)\s(\(\d+ of \d+\))$/.exec(text);
  return match ? {name: match[1], occurrence: match[2]} : {name: text, occurrence: ''};
}

// A component's name for people: readable, else "Part", keeping an occurrence suffix, so a pin saved as
// "?????? (1 of 2)" before card S1 reads "Part (1 of 2)".
export const cleanName = name => {
  const {name: base, occurrence} = splitOccurrence(typeof name === 'string' ? name.trim() : '');
  const readable = readableName(base) || 'Part';
  return occurrence ? `${readable} ${occurrence}` : readable;
};

// Leaf components named for people (BEHAVIOUR 3): a repeated definition names which occurrence, for example
// "Bolt M3 (4 of 8)", in tree order. Never an internal id.
export function occurrenceLabels(assembly) {
  const leaves = [];
  const visit = node => {
    if (!node) return;
    if (!node.children?.length) { if (node.partIds?.length) leaves.push(node); return; }
    for (const child of node.children) visit(child);
  };
  visit(assembly?.root);
  const groups = new Map();
  for (const leaf of leaves) {
    const key = leaf.definitionName || leaf.name || leaf.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(leaf);
  }
  const labels = new Map();
  for (const members of groups.values()) {
    members.forEach((leaf, index) => labels.set(leaf.id, members.length > 1 ? `${cleanName(leaf.name)} (${index + 1} of ${members.length})` : cleanName(leaf.name)));
  }
  return labels;
}

// "Edge 12, Bracket" style: a comma, never "·" (card S1; turn 4 "Pinned on Edge 12, Bracket"). Card P1: the target carries
// its entity number ("Face 3", "Edge 12"; a circle centre "Centre of Edge 5"); an old pin saved without one keeps the kind
// word ("Face, Bracket").
export function targetName(anchor) {
  const label = TARGET_LABELS[anchor?.target] || 'Point';
  const entity = anchor?.entity;
  if (!entity || !['vertex', 'edge', 'face'].includes(entity.kind) || !Number.isInteger(entity.index) || entity.index < 0) return label;
  const name = `${entity.kind[0].toUpperCase()}${entity.kind.slice(1)} ${entity.index + 1}`;
  if (entity.kind === anchor.target) return name;
  return anchor.target === 'centre' ? `Centre of ${name}` : label;
}
// Card L27 (port 2.16a; R4-8A fix 1, lab TODO 16): with the anchor's entity as re-found in the open model (pin-anchor.js
// resolvePinAnchor: the stored one on the same conversion or topology, the nearest one after a reconversion), the text
// names that entity's number, not the saved one; `resolution` null or absent keeps the saved entity (a draft, a pin not yet
// resolved); a pin whose entity was not found again names the kind only ("Face, Bracket"), as an old pin saved without one.
export const targetText = (pin, resolution = null) => {
  const anchor = resolution && resolution.state !== 'cap-pending' ? {...pin?.anchor, entity: resolution.entity ?? null} : pin?.anchor;
  return `${targetName(anchor)}, ${cleanName(pin?.anchor?.occurrenceLabel)}`;
};
// Card IT1 item 4 (Jimmy, 28 Sep: "just a simple edge or face"): the issue tile names only the kind of feature, with its
// article, never a number, a part or an occurrence ("Major question on a vertex"). Anything else is "a point".
export const FEATURE_WORDS = Object.freeze({face: 'a face', edge: 'an edge', vertex: 'a vertex', centre: 'a centre point', cap: 'a cut surface', part: 'a part'});
export const featureWord = anchor => Object.hasOwn(FEATURE_WORDS, anchor?.target ?? '') ? FEATURE_WORDS[anchor.target] : 'a point';

// ---------------------------------------------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------------------------------------------

// The camera at placement (F2a correction 5), like the app port's cameraState: position, target and up in world mm,
// zoom, and the projection it was taken in. Anything malformed is dropped (the list then flies by the direction).
export function normalizeCameraState(value) {
  if (!value || typeof value !== 'object') return null;
  const position = fromXYZ(value.position), target = fromXYZ(value.target);
  if (!position || !target || !(Math.hypot(...sub(position, target)) > 0)) return null;
  const up = unit(fromXYZ(value.up));
  return {position: toXYZ(position), target: toXYZ(target), up: up ? toXYZ(up) : null,
    zoom: isNumber(value.zoom) && value.zoom > 0 ? value.zoom : null, projection: PROJECTIONS.includes(value.projection) ? value.projection : null};
}

// ---------------------------------------------------------------------------------------------------------------
// Saved cut (card F2b; BEHAVIOUR 5, Q5): a pin placed on a cut model keeps the whole section state, so opening it
// later can bring that cut back. Only what decides the cut is kept: the source (XYZ planes or a face plane), the
// plane mode, and per plane whether it is on, where it is and which side it keeps; for a face plane, the face, its
// plane, offset and side. Colours, the helper toggle and the active axis are view preferences, not the cut.
// ---------------------------------------------------------------------------------------------------------------

export const CUT_AXES = Object.freeze(['X', 'Y', 'Z']);
const faceRefOf = ref => ref && typeof ref.partId === 'string' && Number.isInteger(ref.index) && ref.index >= 0
  ? {generation: typeof ref.generation === 'string' ? ref.generation : null, partId: ref.partId, kind: 'face', index: ref.index} : null;

// A section state (section-controls.js `state`) or a stored saved cut, cleaned; null when no plane cuts.
export function normalizeSavedCut(value) {
  if (!value || typeof value !== 'object') return null;
  const sourceMode = value.sourceMode === 'face' ? 'face' : 'xyz';
  const mode = value.mode === 'overlap' ? 'overlap' : 'independent';
  const planes = Object.fromEntries(CUT_AXES.map(axis => {
    const plane = value.planes?.[axis] || {};
    return [axis, {enabled: plane.enabled === true && isNumber(plane.coordinate), coordinate: isNumber(plane.coordinate) ? plane.coordinate : 0, flip: plane.flip === true}];
  }));
  const face = value.face;
  const faceOk = face && face.enabled === true && finite3(face.originMm) && unit(face.normal) && isNumber(face.offsetMm ?? 0);
  const cleanFace = faceOk ? {enabled: true, ref: faceRefOf(face.ref), originMm: [...face.originMm], anchorMm: finite3(face.anchorMm) ? [...face.anchorMm] : [...face.originMm],
    normal: unit(face.normal), offsetMm: isNumber(face.offsetMm) ? face.offsetMm : 0, flip: face.flip === true} : null;
  const cuts = sourceMode === 'face' ? Boolean(cleanFace) : CUT_AXES.some(axis => planes[axis].enabled);
  if (!cuts) return null;
  return {v: 1, sourceMode, mode, planes, face: cleanFace};
}

// One string per cut, so two cuts compare by what they remove: disabled planes, and the mode with fewer than two
// planes, change nothing.
const roundMm = value => Math.round(value * 1e6) / 1e6;
export function cutKey(value) {
  const cut = normalizeSavedCut(value);
  if (!cut) return 'none';
  if (cut.sourceMode === 'face') {
    const face = cut.face;
    return JSON.stringify(['face', face.originMm.map(roundMm), face.normal.map(roundMm), roundMm(face.offsetMm), face.flip]);
  }
  const enabled = CUT_AXES.filter(axis => cut.planes[axis].enabled);
  return JSON.stringify(['xyz', enabled.length > 1 ? cut.mode : 'independent', enabled.map(axis => [axis, roundMm(cut.planes[axis].coordinate), cut.planes[axis].flip])]);
}
export const cutsDiffer = (a, b) => cutKey(a) !== cutKey(b);
// A cut surface pin (card MX2, coordinator call: SolidWorks and Onshape hide annotations whose section is not active) is
// hidden by the cut while the current cut (`cut`, a section state or null) is not the cut it sits on. It counts in "n pins
// hidden by the cut", never in the Place Pin menu's "n of m shown".
export const capPinOffCut = (pin, cut) => pin?.anchor?.target === 'cap' && cutsDiffer(pin.savedCut, cut);

// The section state that restores a saved cut on top of the current one: the cut's planes, mode, source and face;
// the current colours, helper toggle and (when it still cuts) active axis stay.
export function mergeSavedCut(current, savedCut) {
  const cut = normalizeSavedCut(savedCut);
  if (!current || !cut) return null;
  const planes = Object.fromEntries(CUT_AXES.map(axis => [axis, {...(current.planes?.[axis] || {}), enabled: cut.planes[axis].enabled,
    coordinate: cut.planes[axis].coordinate, flip: cut.planes[axis].flip}]));
  const enabled = CUT_AXES.filter(axis => planes[axis].enabled);
  const activeAxis = enabled.includes(current.activeAxis) ? current.activeAxis : enabled[0] || current.activeAxis || 'X';
  const face = cut.face ? {...cut.face, ref: cut.face.ref, sourceHidden: false}
    : {enabled: false, ref: null, originMm: null, anchorMm: null, normal: null, offsetMm: 0, flip: false, sourceHidden: false};
  return {...current, activeAxis, mode: cut.mode, sourceMode: cut.sourceMode, face, planes};
}

// A draft pin: the saved point (source mm, assembled), direction, label offset, camera and anchor (design D4), plus
// the cut it was placed under (F2b). A new draft has no severity until the compose box gets one (card L1).
// A cut surface pin (card MX2) needs its cap face (`cap`) and the cut it sits on.
export function buildPinDraft({target, snap = null, entity = null, partId, componentId = null, occurrenceLabel = 'Part', sourcePoint,
  direction, generation = null, topology = null, toleranceMm = PIN_TOLERANCE_MM, severity = null, cameraState = null, savedCut = null, cap = null} = {}) {
  if (!PIN_TARGETS.includes(target) || typeof partId !== 'string' || !finite3(sourcePoint)) return null;
  const capAnchor = target === 'cap' ? normalizeCapAnchor(cap) : null;
  if (target === 'cap' && (!capAnchor || !normalizeSavedCut(savedCut))) return null;
  const normal = unit(direction);
  return {
    severity: severityOf(severity),
    position: toXYZ(sourcePoint),
    normal: normal ? toXYZ(normal) : null,
    labelOffset: {x: 0, y: 0},
    headOffset3d: null,
    cameraState: normalizeCameraState(cameraState),
    anchor: {v: 1, frame: 'source-mm', target, snap: snap || null, partId, componentId: componentId || null,
      occurrenceLabel: cleanName(occurrenceLabel), entity: target === 'part' || target === 'cap' || !entity ? null : {kind: entity.kind, index: entity.index},
      topology: typeof topology === 'string' ? topology : null, generation: generation || null, toleranceMm, ...(capAnchor ? {cap: capAnchor} : {})},
    savedCut: normalizeSavedCut(savedCut),
  };
}

// Save: the compose fields complete the draft. A title, a kind (card U4) and a severity are required. `raisedBy` is who
// raised it (the "Raised as" setting at the moment of saving, card L1).
export function finalizePin(draft, {title = '', kind = null, severity = null, description = ''} = {}, {id, now = new Date(), raisedBy = null} = {}) {
  const cleanTitle = String(title || '').trim().slice(0, PIN_TITLE_MAX);
  if (!draft || !cleanTitle || !kindOf(kind) || !severityOf(severity) || typeof id !== 'string' || !id) return null;
  return normalizePin({id, title: cleanTitle, kind: kindOf(kind), severity: severityOf(severity), description: String(description || '').trim(),
    createdAt: (now instanceof Date ? now : new Date(now)).toISOString(), position: draft.position, normal: draft.normal,
    labelOffset: draft.labelOffset, headOffset3d: draft.headOffset3d ?? null, cameraState: draft.cameraState, anchor: draft.anchor, savedCut: draft.savedCut, raisedBy,
    drawings: emptyDrawings(), calloutId: draft.calloutId});
}

// Move spot (card F2b change 7; the app's onAnchorCommit): the pin takes the new spot's point, direction, anchor, cut
// and camera from a fresh draft built at the new spot. Its id, words, severity, date and dragged head offset stay (a
// dragged head keeps its 3D offset from the new spot). Card AN1 (S3A): its drawings are carried unchanged; each stroke
// keeps its own plane, so a new position never moves a drawing. Card 2.46: its `calloutId` is carried too (the spread).
export function movedPin(pin, spot) {
  if (!pin || !spot || !fromXYZ(spot.position) || !spot.anchor) return null;
  return normalizePin({...pin, position: spot.position, normal: spot.normal, anchor: spot.anchor, savedCut: spot.savedCut ?? null,
    cameraState: spot.cameraState ?? null, labelOffset: pin.labelOffset, headOffset3d: pin.headOffset3d ?? null, drawings: pin.drawings});
}

// A stored pin, checked field by field; anything malformed is dropped rather than drawn at (0, 0, 0).
// Card 2.27 (CC51, D7 "anchor: object or null"): a pin with no lab anchor at all (the app's pins placed before the port)
// is kept with `anchor: null`, which pin-anchor.js resolvePinAnchor reads as the lab's "missing" state: drawn where it was
// placed, no highlight, the note. An anchor that is there but malformed is still dropped, as the lab always did.
export function normalizePin(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id) return null;
  const title = typeof value.title === 'string' ? value.title.trim() : '';
  const position = fromXYZ(value.position);
  const anchor = value.anchor || null;
  if (!title || !position) return null;
  if (anchor && (typeof anchor !== 'object' || !PIN_TARGETS.includes(anchor.target) || typeof anchor.partId !== 'string')) return null;
  // A cut surface pin without its cap reference or its cut cannot be put back on its cut: dropped as malformed.
  const capAnchor = anchor?.target === 'cap' ? normalizeCapAnchor(anchor.cap) : null;
  if (anchor?.target === 'cap' && (!capAnchor || !normalizeSavedCut(value.savedCut))) return null;
  const normal = unit(fromXYZ(value.normal));
  const offset = value.labelOffset && isNumber(value.labelOffset.x) && isNumber(value.labelOffset.y) ? {x: value.labelOffset.x, y: value.labelOffset.y} : {x: 0, y: 0};
  const entity = anchor?.entity && ['face', 'edge', 'vertex'].includes(anchor.entity.kind) && Number.isInteger(anchor.entity.index) && anchor.entity.index >= 0
    ? {kind: anchor.entity.kind, index: anchor.entity.index} : null;
  return {
    id: value.id,
    title,
    // Null on a pin saved before card U4, which reads as Finding (shownKind).
    kind: kindOf(value.kind),
    severity: severityOf(value.severity),
    description: typeof value.description === 'string' ? value.description : '',
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString(),
    position: toXYZ(position),
    normal: normal ? toXYZ(normal) : null,
    // Kept as stored (a pin saved before card PN1 may carry a screen offset); only read to know nothing, never drawn.
    labelOffset: offset,
    // Card PN1: the dragged head's 3D offset, or null at rest.
    headOffset3d: headOffsetOf(value),
    cameraState: normalizeCameraState(value.cameraState),
    anchor: anchor && {v: 1, frame: 'source-mm', target: anchor.target, snap: typeof anchor.snap === 'string' ? anchor.snap : null, partId: anchor.partId,
      componentId: typeof anchor.componentId === 'string' ? anchor.componentId : null, occurrenceLabel: cleanName(anchor.occurrenceLabel),
      entity: anchor.target === 'part' || anchor.target === 'cap' ? null : entity, topology: typeof anchor.topology === 'string' ? anchor.topology : null,
      generation: typeof anchor.generation === 'string' ? anchor.generation : null,
      toleranceMm: isNumber(anchor.toleranceMm) && anchor.toleranceMm > 0 ? anchor.toleranceMm : PIN_TOLERANCE_MM, ...(capAnchor ? {cap: capAnchor} : {})},
    savedCut: normalizeSavedCut(value.savedCut),
    // Who raised it (card L1); null on a pin saved before that, which shows the current "Raised as" face.
    raisedBy: normalizeRaiser(value.raisedBy),
    // Card AN1: the pin's drawings ({v: 1, strokes}); none on a pin saved before AN1.
    drawings: normalizeDrawings(value.drawings),
    // Card 2.46 (batch-1 R6 13A): the callout it was raised from, only when there is one (other pins keep their shape).
    ...(calloutIdOf(value.calloutId) ? {calloutId: calloutIdOf(value.calloutId)} : {}),
  };
}

// The edge's direction at a pin's spot (card L1: the edge foot is a bar laid along the edge), in the part's source
// frame: the display polyline segment of the edge nearest the point. G1's edgeDirections cannot give it: those are the
// averaged normals of the faces meeting at the edge, across the edge rather than along it. Null without the polyline.
export function edgeTangentAt(shape, edgeIndex, point) {
  if (!finite3(point)) return null;
  let best = null;
  for (const [a, b] of edgeSegments(shape, edgeIndex)) {
    const ab = sub(b, a), lengthSquared = dot(ab, ab);
    if (!(lengthSquared > 1e-18)) continue;
    const t = Math.min(1, Math.max(0, dot(sub(point, a), ab) / lengthSquared));
    const distance = Math.hypot(...sub(point, add(a, scale(ab, t))));
    if (!best || distance < best.distance) best = {distance, direction: ab};
  }
  return best ? unit(best.direction) : null;
}

// World display point: the saved (assembled) point plus the part's current explode offset (design D5).
export function pinDisplayPoint(pin, offset = [0, 0, 0]) {
  const position = fromXYZ(pin?.position);
  if (!position) return null;
  return finite3(offset) && (offset[0] || offset[1] || offset[2]) ? add(position, offset) : position;
}

// What opening a pin highlights, as committed-highlight refs (BEHAVIOUR table 3): the face, the edge (a circle
// centre highlights its circular edge), the vertex, or every face of every solid in the part's leaf component
// (its edges in wireframe, where faces are not drawn). `resolved` is the pin's anchor in the open model
// (pin-anchor.js resolvePinAnchor): the stored entity, the one re-found near the point, or none (no highlight).
// Without it only a pin from this very conversion highlights.
export function pinHighlightRefs(pin, {generation, partIdsOf = () => [], faceCount = () => 0, edgeCount = () => 0, wireframe = false, resolved = undefined} = {}) {
  const anchor = pin?.anchor;
  if (!anchor || !generation) return [];
  if (resolved === undefined && anchor.generation !== generation) return [];
  if (resolved && resolved.state === 'part-missing') return [];
  if (anchor.target === 'part') {
    const partIds = anchor.componentId ? partIdsOf(anchor.componentId) : [];
    const kind = wireframe ? 'edge' : 'face';
    return (partIds.length ? partIds : [anchor.partId]).flatMap(partId => Array.from({length: (wireframe ? edgeCount : faceCount)(partId) || 0},
      (_, index) => ({generation, partId, kind, index})));
  }
  const entity = resolved === undefined ? anchor.entity : resolved?.entity;
  if (!entity) return [];
  return [{generation, partId: anchor.partId, kind: entity.kind, index: entity.index}];
}

// ---------------------------------------------------------------------------------------------------------------
// Cuts, hidden parts and opening a pin (card F2b changes 2 to 4)
// ---------------------------------------------------------------------------------------------------------------

export const CUT_HIDDEN_MARKER = 'Hidden by cut';
export const PART_HIDDEN_MARKER = 'Part hidden';
// The list badge of a pin the user hid (card PN1; the list reads the visibility model).
export const USER_HIDDEN_MARKER = 'Pin hidden';
export const SECTION_RESTORED_NOTE = 'Section restored for this pin.';
export const SECTION_HIDES_NOTE = 'The current section hides this pin.';
export const SECTION_UNRESTORABLE_NOTE = 'This pin\'s saved section could not be restored.';

// Can the section controls take this saved cut back? A face-plane cut needs its face (section-controls.js drops a
// face plane without one).
export const savedCutRestorable = cut => Boolean(cut) && (cut.sourceMode !== 'face' || Boolean(cut.face?.ref));
export const cutHiddenNotice = count => count > 0 ? `${count} pin${count === 1 ? '' : 's'} hidden by the cut.` : 'No pins hidden by the cut.';


// What opening a pin changes in the model first (Q3, Q5): the hidden solids of its leaf component come back, and a
// saved cut that differs from the current one replaces it. The explode amount is never restored. `cutHidden(cut)`
// tells whether the pin's point is hidden under a cut state (the current one when no restore happens), so the
// opener can say "The current section hides this pin." when a cut still hides it. A saved cut the section controls
// cannot take back is left alone and said so (nothing restored, nothing recorded).
export function pinRevealPlan({pin, partIds = [], isHidden = () => false, currentCut = null, cutHidden = () => false} = {}) {
  if (!pin) return {showPartIds: [], cut: null, notes: []};
  const showPartIds = [...new Set(partIds.length ? partIds : [pin.anchor?.partId].filter(Boolean))].filter(id => isHidden(id));
  const saved = normalizeSavedCut(pin.savedCut);
  const differs = Boolean(saved) && cutsDiffer(saved, currentCut);
  const cut = differs && savedCutRestorable(saved) ? saved : null;
  const notes = [];
  if (cut) notes.push(SECTION_RESTORED_NOTE);
  else if (differs) notes.push(SECTION_UNRESTORABLE_NOTE);
  if (cutHidden(cut || currentCut)) notes.push(SECTION_HIDES_NOTE);
  return {showPartIds, cut, notes};
}

// Apply a reveal plan as one Undo step: every change first, then one record. Returns whether anything changed.
export function applyPinReveal(plan, {showParts = () => {}, setCut = () => {}, record = () => {}} = {}) {
  let changed = false;
  if (plan?.showPartIds?.length) { showParts(plan.showPartIds); changed = true; }
  if (plan?.cut) { setCut(plan.cut); changed = true; }
  if (changed) record();
  return changed;
}
