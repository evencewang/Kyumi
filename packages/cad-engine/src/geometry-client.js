import {createLabGeometry} from './lab-services.js';
import {POINT_SNAPS, pointRef} from './measure-points.js';

const copy = value => structuredClone(value);

export function normalizeCapabilities(health) {
  const capabilities = health?.capabilities;
  if (!Array.isArray(capabilities?.contractVersions) || !capabilities.contractVersions.includes(1)) return new Set();
  return new Set(Array.isArray(capabilities.operations) ? capabilities.operations.filter(value => typeof value === 'string') : []);
}

// Cut surface ("cap") references, card G5 (`section_profile_v1`): one face, edge or vertex of a part's section on a
// cut, by its index in the section_profile_v1 answer for that cut signature. The kind of original entity each stands for.
export const CAP_KINDS = Object.freeze({'cap-face': 'face', 'cap-edge': 'edge', 'cap-vertex': 'vertex'});
// Every cap reference carries its entity's anchor exactly as section_profile_v1 returned it (a face's centroidMm, an
// edge's midpointMm, a vertex's pointMm). The service answers `stale` when the recomputed entity's anchor has moved.
export const CAP_ANCHORS = Object.freeze({'cap-face': 'centroidMm', 'cap-edge': 'midpointMm', 'cap-vertex': 'pointMm'});
// Operations whose `entities` accept cap references (G5): inspect and angle. Frames, references and aggregates refuse them.
export const CAP_OPERATIONS = Object.freeze(['inspect', 'angle']);
export const SECTION_PROFILE = 'section_profile_v1';

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const capSignature = value => typeof value === 'string' && value.length > 0;

export function isCapRef(ref) {
  return Object.hasOwn(CAP_KINDS, ref?.kind ?? '') || (ref?.kind === 'point' && Object.hasOwn(CAP_KINDS, ref?.entity?.kind ?? ''));
}

// A cap reference in its canonical form, or null. A point on a cap is a point reference whose entity is a cap entity
// {kind, index, cutSignature}; the snap must suit the entity it stands for (on-face for a cap face, and so on).
export function capRef(ref, {points = false} = {}) {
  if (!ref || typeof ref.generation !== 'string' || !ref.generation || typeof ref.partId !== 'string' || !ref.partId) return null;
  if (ref.kind === 'point') {
    const entity = ref.entity;
    if (!points || !Object.hasOwn(CAP_KINDS, entity?.kind ?? '') || !Number.isInteger(entity.index) || entity.index < 0 ||
      !capSignature(entity.cutSignature) || !finite3(entity[CAP_ANCHORS[entity.kind]]) ||
      POINT_SNAPS[ref.snap] !== CAP_KINDS[entity.kind] || !finite3(ref.point)) return null;
    const anchor = CAP_ANCHORS[entity.kind];
    return {generation:ref.generation,partId:ref.partId,kind:'point',
      entity:{kind:entity.kind,index:entity.index,cutSignature:entity.cutSignature,[anchor]:[...entity[anchor]]},point:[...ref.point],snap:ref.snap};
  }
  if (!Object.hasOwn(CAP_KINDS, ref.kind) || !Number.isInteger(ref.index) || ref.index < 0 || !capSignature(ref.cutSignature) ||
    !finite3(ref[CAP_ANCHORS[ref.kind]])) return null;
  const anchor = CAP_ANCHORS[ref.kind];
  return {generation:ref.generation,partId:ref.partId,kind:ref.kind,index:ref.index,cutSignature:ref.cutSignature,[anchor]:[...ref[anchor]]};
}

// The cut on the wire (G5) from the section controller's state (`section.state`), or null when nothing is cut.
// Every plane is sent as the half-space it keeps: {normal, offsetMm} keeps dot(normal, p) <= offsetMm, so the normal
// points out of the kept material. `trims` are the half-spaces its cap must lie inside: the other planes' kept sides in
// the independent mode, their removed sides in Overlap region (cap-test.js capPointVisible). The service never reads
// the mode. From face is one plane (its offset and flip), with no trims.
export function sectionCut(section) {
  if (!section) return null;
  const keep = (normal, offset, flip) => flip ? {normal:normal.map(value => -value + 0),offsetMm:-offset + 0} : {normal:[...normal],offsetMm:offset};
  if (section.sourceMode === 'face') {
    const face = section.face;
    if (!face?.enabled || !finite3(face.originMm) || !finite3(face.normal)) return null;
    const length = Math.hypot(...face.normal);
    if (!(length > 0)) return null;
    // The offset is millimetres along the unit face normal.
    const normal = face.normal.map(value => value / length + 0);
    const offset = Number(face.offsetMm) || 0;
    const along = normal.reduce((sum, value, index) => sum + value * face.originMm[index], 0) + offset;
    const plane = keep(normal, along, Boolean(face.flip));
    return {source:'face',planes:[{...plane,trims:[]}]};
  }
  const kept = ['X','Y','Z'].map((axis, index) => [axis, index, section.planes?.[axis]])
    .filter(([, , plane]) => plane?.enabled && Number.isFinite(plane.coordinate))
    .map(([, index, plane]) => { const normal = [0,0,0]; normal[index] = 1; return keep(normal, plane.coordinate, Boolean(plane.flip)); });
  if (!kept.length) return null;
  const overlap = section.mode === 'overlap';
  const removed = half => ({normal:half.normal.map(value => -value + 0),offsetMm:-half.offsetMm + 0});
  return {source:'planes',planes:kept.map((plane, index) => ({...plane,
    trims:kept.filter((_, other) => other !== index).map(half => overlap ? removed(half) : {...half,normal:[...half.normal]})}))};
}

function validCut(cut) {
  const half = item => item && finite3(item.normal) && item.normal.some(value => value !== 0) && Number.isFinite(item.offsetMm);
  return cut && ['planes','face'].includes(cut.source) && Array.isArray(cut.planes) && cut.planes.length >= 1 && cut.planes.length <= 3 &&
    (cut.source !== 'face' || cut.planes.length === 1) &&
    cut.planes.every(plane => half(plane) && (plane.trims ?? []).length <= 3 && (plane.trims ?? []).every(half) && (cut.source !== 'face' || !(plane.trims ?? []).length));
}

// An original reference in its canonical form. A point reference (card F3, G2 `point_reference_v1`) is canonical only
// where the caller allows it: `inspect` and a frame origin. Everywhere else it is refused (null). A cap reference (G5) is
// canonical only where `caps` allows it.
export function canonicalRef(ref, {points = false, caps = false} = {}) {
  if (isCapRef(ref)) return caps ? capRef(ref, {points}) : null;
  if (ref?.kind === 'point') return points ? pointRef(ref) : null;
  if (!ref || typeof ref.generation !== 'string' || typeof ref.partId !== 'string' ||
    !['vertex','edge','face'].includes(ref.kind) || !Number.isInteger(ref.index) || ref.index < 0) return null;
  return {generation:ref.generation,partId:ref.partId,kind:ref.kind,index:ref.index};
}

// Operations that accept point references in `entities` (G2): only inspect. `references`, `angle` and the aggregates
// refuse them, so they are never sent there.
export const POINT_OPERATIONS = Object.freeze(['inspect']);

export function uniqueOriginalRefs(refs) {
  const seen = new Set();
  return refs.map(canonicalRef).filter(ref => {
    if (!ref) return false;
    const key = JSON.stringify(ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function geometryRequest({bundleId, operation, entities, frameRefs, scope, density, cut, partIds}) {
  const base = {contractVersion:1,bundleId,generation:bundleId,operation};
  if (operation === SECTION_PROFILE) {
    // G5: the cut surface of 1 to 64 parts on one cut. Only visible cap-eligible parts should be sent.
    const ids = Array.isArray(partIds) ? [...new Set(partIds)] : [];
    if (!ids.length || ids.length > 64 || ids.some(id => typeof id !== 'string' || !id)) throw new Error('Invalid section part scope.');
    if (!validCut(cut)) throw new Error('Invalid section cut.');
    base.cut = {source:cut.source,planes:cut.planes.map(plane => ({normal:[...plane.normal],offsetMm:plane.offsetMm,
      trims:(plane.trims ?? []).map(trim => ({normal:[...trim.normal],offsetMm:trim.offsetMm}))}))};
    base.partIds = ids;
    return base;
  }
  if (entities) {
    const points = POINT_OPERATIONS.includes(operation);
    const caps = CAP_OPERATIONS.includes(operation);
    base.entities = entities.map(ref => canonicalRef(ref, {points, caps}));
    if (!base.entities.length || base.entities.length > 64 || base.entities.some(ref => !ref || ref.generation !== bundleId)) throw new Error('Invalid original reference scope.');
  }
  if (frameRefs) {
    // The origin may be a point (any snap the service resolves); normal and X direction stay original refs.
    base.frameRefs = Object.fromEntries(['origin','normal','xDirection'].map(key => [key,canonicalRef(frameRefs[key],{points:key === 'origin'})]));
    if (Object.values(base.frameRefs).some(ref => !ref || ref.generation !== bundleId)) throw new Error('Invalid original frame references.');
  }
  if (scope) {
    if (scope.type === 'model') base.scope = {type:'model'};
    else if (scope.type === 'parts' && Array.isArray(scope.partIds)) {
      const partIds = [...new Set(scope.partIds)];
      if (!partIds.length || partIds.length > 64 || partIds.some(id => typeof id !== 'string' || !id)) throw new Error('Invalid property part scope.');
      base.scope = {type:'parts',partIds};
    } else throw new Error('Invalid property scope.');
  }
  if (density !== undefined && density !== null) {
    if (typeof density.value !== 'number' || !Number.isFinite(density.value) || density.value <= 0 || density.unit !== 'kg/m3')
      throw new Error('Density must be a positive finite value in kg/m³.');
    base.density = {value:density.value,unit:'kg/m3'};
  }
  return base;
}

// Card L4 (25.7A): the requests go through a geometry service (D2 `geometry`: health, measure); the lab's own over
// `fetchImpl` by default (lab-services.js), the app's when it passes one.
export function createGeometryClient({fetchImpl = (...args) => fetch(...args), service = createLabGeometry({fetchImpl})} = {}) {
  let operations = new Set();
  let capabilityEpoch = 0;
  return {
    get operations() { return new Set(operations); },
    supports(operation) { return operations.has(operation); },
    setCapabilities(health) { capabilityEpoch += 1; operations = normalizeCapabilities(health); return new Set(operations); },
    async loadCapabilities(signal) {
      const ticket = ++capabilityEpoch;
      try {
        const next = normalizeCapabilities(await service.health({signal}));
        if (ticket === capabilityEpoch) operations = next;
      } catch { if (ticket === capabilityEpoch) operations = new Set(); }
      return new Set(operations);
    },
    async request(input,{signal} = {}) {
      if (!operations.has(input.operation) && !(input.operation === 'angle' && operations.has('angle_v1')))
        throw Object.assign(new Error(`${input.operation} is unavailable from this service.`),{code:'unavailable'});
      // Cut surface references need a service that can recompute the section (G5).
      if ((input.entities || []).some(isCapRef) && !operations.has(SECTION_PROFILE))
        throw Object.assign(new Error('Cut surface measuring is unavailable from this service.'),{code:'unavailable'});
      const answer = await service.measure(geometryRequest(input),{signal});
      // Card 2.35: the answer's reason goes with it, so a ruled refusal (too complex) is drawn in its own colour.
      if (!answer.ok) throw Object.assign(new Error(answer.error || `${input.operation} unavailable`),{code:answer.code || 'unavailable', ...(typeof answer.reason === 'string' ? {reason: answer.reason} : {})});
      return copy(answer);
    },
  };
}
