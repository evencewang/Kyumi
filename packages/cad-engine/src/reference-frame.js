import {canonicalRef} from './geometry-client.js';
import {isPointRef, originAccepts} from './measure-points.js';

const kinds = {origin:'vertex',normal:'face',xDirection:'edge'};
// The origin may be a point pick (card F3 change 4: an exact point with Point to point on); normal and X direction stay
// original refs. A committed point origin stays valid whatever the switch says later.
const slotRef = (slot, ref) => canonicalRef(ref, {points: slot === 'origin'});
const slotKind = (slot, ref) => slot === 'origin' && isPointRef(ref) ? 'vertex' : ref?.kind;
const copy = value => structuredClone(value);
const vector = value => Array.isArray(value) && value.length === 3 && value.every(component => typeof component === 'number' && Number.isFinite(component));
const direction = value => vector(value) && Math.hypot(...value) > 1e-10;
const dot = (a,b) => a.reduce((sum,value,index) => sum + value * b[index],0);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unitAxes = frame => [frame.xAxis,frame.yAxis,frame.zAxis].every(axis => direction(axis) && Math.abs(Math.hypot(...axis)-1) < 1e-6) &&
  Math.abs(dot(frame.xAxis,frame.yAxis)) < 1e-6 && Math.abs(dot(frame.xAxis,frame.zAxis)) < 1e-6 &&
  Math.abs(dot(frame.yAxis,frame.zAxis)) < 1e-6 && dot(cross(frame.xAxis,frame.yAxis),frame.zAxis) > 1-1e-6;
const matchingRefs = (a,b) => Object.keys(kinds).every(slot => {
  const first = slotRef(slot,a?.[slot]), second = slotRef(slot,b?.[slot]);
  return first && second && JSON.stringify(first) === JSON.stringify(second);
});

export function validFrame(frame, refs) {
  return Boolean(frame && vector(frame.originMm) && unitAxes(frame) &&
    frame.method === 'original-planar-frame' && matchingRefs(frame.frameRefs,refs));
}

export function createReferenceFrame() {
  let pending = {origin:null,normal:null,xDirection:null};
  let committed = null;
  return {
    get pending() { return copy(pending); },
    get current() { return copy(committed); },
    get frameRefs() { return Object.values(pending).every(Boolean) ? copy(pending) : null; },
    // `pointToPoint`: the Measure switch. Off, the origin takes a vertex as before; on, also an exact point pick.
    setRef(slot, entity, {pointToPoint = false} = {}) {
      if (!Object.hasOwn(kinds,slot)) return false;
      if (slot === 'origin' && !originAccepts(entity, {pointToPoint})) return false;
      const ref = slotRef(slot,entity);
      if (!ref || slotKind(slot,ref) !== kinds[slot]) return false;
      pending = {...pending,[slot]:ref};
      return true;
    },
    commit(frame, requestedRefs) {
      if (!validFrame(frame,requestedRefs) || !matchingRefs(requestedRefs,pending)) return false;
      committed = copy(frame);
      return true;
    },
    clear() { pending = {origin:null,normal:null,xDirection:null}; committed = null; },
    snapshot() { return copy({pending,committed}); },
    restore(saved) {
      if (!saved) return false;
      const next = saved.pending;
      if (!next || Object.entries(kinds).some(([slot,kind]) => next[slot] && slotKind(slot,slotRef(slot,next[slot])) !== kind)) return false;
      if (saved.committed && !validFrame(saved.committed,saved.committed.frameRefs)) return false;
      pending = copy(next); committed = copy(saved.committed || null);
      return true;
    },
  };
}
