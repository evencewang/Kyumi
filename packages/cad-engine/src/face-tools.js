import {createGeometryClient} from './geometry-client.js';
import {DEFAULT_FRAME, poseFrom} from './camera-moves.js';

const finiteVector = value => Array.isArray(value) && value.length === 3 && value.every(number => typeof number === 'number' && Number.isFinite(number));
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);

export function originalFacePlane(ref, descriptor) {
  if (ref?.kind !== 'face' || descriptor?.geometryType !== 'plane' || descriptor?.normal?.available !== true ||
    !finiteVector(descriptor.normal.originMm) || !finiteVector(descriptor.normal.direction) || !finiteVector(descriptor.anchorMm)) return null;
  const length = Math.hypot(...descriptor.normal.direction);
  if (length < 1e-10) return null;
  return {ref:structuredClone(ref),originMm:[...descriptor.normal.originMm],anchorMm:[...descriptor.anchorMm],
    normal:descriptor.normal.direction.map(value => value / length),method:descriptor.normal.method || null};
}

export function offsetFacePlane(face, offsetMm = 0, flip = false, centre = [0,0,0]) {
  if (!face || !Number.isFinite(offsetMm)) return null;
  const point = face.originMm.map((value,index) => value + offsetMm * face.normal[index]);
  const normal = face.normal.map(value => flip ? value : -value);
  return {normal,point,constant:-dot(normal,point.map((value,index) => value - centre[index]))};
}

// Normal to: the camera on the face's normal, on the side it was, the same distance away. view-cube-axes (design.md 2):
// the up is the orientation's U (`frame`, camera-moves.js orientationFrame), with the Top and Bottom rules on a face
// square to U; the pose carries the up and the rotation (camera-moves.js poseFrom).
export function normalCameraPose(face, cameraPosition, cameraTarget, frame = DEFAULT_FRAME) {
  if (!face || !finiteVector(cameraPosition) || !finiteVector(cameraTarget)) return null;
  const witness = face.anchorMm;
  const oldDirection = cameraPosition.map((value,index) => value - cameraTarget[index]);
  const distance = Math.hypot(...oldDirection);
  if (!(distance > 0)) return null;
  const sign = dot(face.normal,cameraPosition.map((value,index) => value - witness[index])) >= 0 ? 1 : -1;
  return poseFrom(face.normal.map(value => sign * value), frame, {target:[...witness],distance});
}

export function capEligible(part) {
  return part?.geometryClass === 'closed-solid' && part.capEligible === true;
}

const sameRef = (a,b) => Boolean(a && b && ['generation','partId','kind','index'].every(key => a[key] === b[key]));
const refKey = ref => JSON.stringify([ref.generation,ref.partId,ref.kind,ref.index]);
// Card L23 (port 2.12, a lab bug fix; coordinator): a face whose descriptor read failed was asked again on every UI sync
// (the failure's own eligibility change starts the next sync), so a refusing service got an endless stream of requests.
// A failed read is now asked once more (its retry) and then stays failed, with the lab's words ("Original face
// unavailable: …"), until the selection moves to another face or the model changes.
export const FACE_READ_TRIES = 2;

// Card L4 (25.7A): `service`, the viewer's geometry service (D2 `geometry`); else the lab's own over `fetchImpl`.
export function createFaceTools({onStatus = () => {}, onEligibilityChange = () => {}, fetchImpl, service} = {}) {
  const client = createGeometryClient(service ? {service} : fetchImpl ? {fetchImpl} : {});
  let bundleId = null, epoch = 0, selected = null;
  let cache = new Map();
  const unavailable = reason => ({enabled:false,reason});
  function eligibility(ref = selected) {
    if (!ref || ref.kind !== 'face' || ref.generation !== bundleId) return unavailable('Select an original face first.');
    if (!client.supports('references')) return unavailable('Original face descriptors are unavailable from this service.');
    const cached = cache.get(refKey(ref));
    if (!cached || cached.state === 'pending') return unavailable('Checking original face geometry…');
    return cached.state === 'ready' ? {enabled:true,reason:'',plane:structuredClone(cached.plane)} : unavailable(cached.reason);
  }
  function preflight(ref = selected) {
    const state = eligibility(ref);
    if (!ref || ref.kind !== 'face' || ref.generation !== bundleId || !client.supports('references')) return Promise.resolve(state);
    const key = refKey(ref), existing = cache.get(key);
    if (existing?.state === 'ready' || existing?.state === 'unsupported') return Promise.resolve(eligibility(ref));
    if (existing?.state === 'error' && existing.tries >= FACE_READ_TRIES) return Promise.resolve(eligibility(ref));
    const tries = existing?.state === 'error' ? existing.tries : 0;
    if (existing?.state === 'pending') return existing.promise;
    const ticket = epoch, currentBundle = bundleId;
    const entry = {state:'pending'};
    cache.set(key,entry);
    entry.promise = (async () => {
      let outcome;
      try {
        const answer = await client.request({bundleId:currentBundle,operation:'references',entities:[ref]});
        const descriptor = answer.references?.[0];
        if (!sameRef(descriptor?.originalRef,ref)) throw new Error('Face descriptor identity changed.');
        const plane = originalFacePlane(ref,descriptor);
        outcome = plane ? {state:'ready',plane} : {state:'unsupported',reason:descriptor?.geometryType && descriptor.geometryType !== 'plane'
          ? `Original ${descriptor.geometryType} face is not planar.`
          : descriptor?.normal?.reason || descriptor?.reason || 'Original planar normal or bounded witness is unavailable.'};
      } catch (error) {
        outcome = {state:'error',reason:`Original face unavailable: ${error.message}`,tries:tries + 1};
      }
      if (ticket !== epoch || currentBundle !== bundleId || cache.get(key) !== entry) return unavailable('Face request superseded by a new model.');
      cache.set(key,outcome);
      onEligibilityChange(ref,eligibility(ref));
      return eligibility(ref);
    })();
    return entry.promise;
  }
  return {
    async setModel(payload) {
      epoch += 1;
      bundleId = payload?.bundleId || null;
      selected = null; cache = new Map();
      client.setCapabilities(null);
      if (bundleId) await client.loadCapabilities();
      if (selected?.generation === bundleId) void preflight(selected);
    },
    select(ref) {
      const next = ref?.kind === 'face' && ref.generation === bundleId ? structuredClone(ref) : null;
      // Card L23: another face chosen: the failed reads may be asked again when their face is chosen again.
      if (!sameRef(next, selected)) for (const [key, entry] of cache) if (entry.state === 'error') cache.delete(key);
      selected = next;
      return selected && structuredClone(selected);
    },
    eligibility,
    preflight,
    async resolve(ref = selected) {
      const startedSelected = sameRef(selected,ref);
      const result = await preflight(ref);
      if (ref?.generation !== bundleId || (startedSelected && !sameRef(selected,ref))) return null;
      if (!result.enabled) { onStatus(result.reason); return null; }
      return result.plane;
    },
    get selected() {return selected && structuredClone(selected);},
    get selectedPlane() {return eligibility(selected).plane || null;},
    get available() {return client.supports('references');},
  };
}
