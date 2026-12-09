import {rayTriangle} from './snapping.js';

// Section cap test (cad-v3 design D3, reviewer 2 F1). Pure geometry, no Three.js.
// Caps are drawn by stencil and are invisible to both pick paths, so a click on a cap would silently land on
// whatever is behind it. Before a click is accepted: if the cursor ray crosses an enabled cut plane inside a
// visible cap-eligible closed solid before the first eligible hit, the click is on a cap.
// Card MX2 (14A, 3A; reverses BEHAVIOUR 1.3 "caps are never selected or pinned" for these tools): Measure and Place Pin
// then pick the cap itself from its exact section (cap-profile.js, cap-picking.js). Everywhere else (no tool armed, a
// frame or total pick, exploded, wireframe, a service without section_profile_v1) the click is rejected with CAP_NOTICE.

export const CAP_NOTICE = 'That is the cut surface, not the part. Click a real face.';

const AXES = {X: 0, Y: 1, Z: 2};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

// Enabled cut planes as {key, normal, point, keeps(point)} with the same kept-side rule as pointPassesCuts.
export function enabledCutPlanes(section) {
  if (!section) return [];
  if (section.sourceMode === 'face') {
    const face = section.face;
    if (!face?.enabled || !finite3(face.originMm) || !finite3(face.normal)) return [];
    const offset = Number(face.offsetMm) || 0;
    const point = face.originMm.map((value, index) => value + offset * face.normal[index]);
    const keeps = p => {
      const signed = dot(face.normal, p.map((value, index) => value - face.originMm[index])) - offset;
      return face.flip ? signed >= -1e-8 : signed <= 1e-8;
    };
    return [{key: 'Face', normal: [...face.normal], point, keeps}];
  }
  return Object.entries(section.planes || {}).filter(([axis, plane]) => plane?.enabled && axis in AXES).map(([axis, plane]) => {
    const index = AXES[axis];
    const normal = [0, 0, 0]; normal[index] = 1;
    const point = [0, 0, 0]; point[index] = plane.coordinate;
    const keeps = p => plane.flip ? p[index] >= plane.coordinate - 1e-8 : p[index] <= plane.coordinate + 1e-8;
    return {key: axis, normal, point, keeps};
  });
}

// Where the ray crosses each enabled plane in front of its origin.
export function rayPlaneCrossings(ray, section) {
  const crossings = [];
  for (const plane of enabledCutPlanes(section)) {
    const denominator = dot(ray.direction, plane.normal);
    if (Math.abs(denominator) < 1e-12) continue;
    const t = dot(plane.normal, plane.point.map((value, index) => value - ray.origin[index])) / denominator;
    if (!(t > 0)) continue;
    crossings.push({key: plane.key, t, point: ray.origin.map((value, index) => value + t * ray.direction[index])});
  }
  return crossings.sort((a, b) => a.t - b.t);
}

// Is a point on plane `key` part of the drawn cap region? Independent cuts keep what every plane keeps, so a
// cap shows where every other plane keeps the point. Overlap removes only what every plane removes, so a cap
// shows where every other plane removes it.
export function capPointVisible(point, key, section) {
  const others = enabledCutPlanes(section).filter(plane => plane.key !== key);
  if (!others.length) return true;
  const overlap = section?.sourceMode !== 'face' && section?.mode === 'overlap';
  return overlap ? others.every(plane => !plane.keeps(point)) : others.every(plane => plane.keeps(point));
}

// How many times the ray crosses a closed triangle mesh for 0 < t < tMax. Coincident crossings (a ray through
// a shared edge or vertex) count once.
export function crossingCount({origin, direction, tMax, positions, triangles}) {
  const hits = [];
  const vertex = index => [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const hit = rayTriangle(origin, direction, vertex(triangles[t]), vertex(triangles[t + 1]), vertex(triangles[t + 2]));
    if (hit !== null && hit > 1e-9 && hit < tMax) hits.push(hit);
  }
  hits.sort((a, b) => a - b);
  let count = 0, last = -Infinity;
  const tolerance = Math.max(1e-9, Math.abs(tMax) * 1e-9);
  for (const hit of hits) { if (hit - last > tolerance) count++; last = hit; }
  return count;
}

const contains = (bounds, point, pad) => bounds && point.every((value, index) => value >= bounds.min[index] - pad && value <= bounds.max[index] + pad);

// The first cap the ray meets before `tFirst`, or null. `parts` are the visible cap-eligible closed solids:
// [{id, positions, triangles, bounds:{min,max}, offset:[x,y,z]}] with positions and bounds in the source frame
// and `offset` the explode translation (world = source + offset). An odd crossing count from the ray origin
// to the plane point means the point is inside that solid.
export function findCapHit({ray, section, tFirst = Infinity, parts = []}) {
  if (!ray || !parts.length) return null;
  for (const crossing of rayPlaneCrossings(ray, section)) {
    const margin = Number.isFinite(tFirst) ? Math.max(1e-6, Math.abs(tFirst) * 1e-7) : 0;
    if (!(crossing.t < tFirst - margin)) continue;
    if (!capPointVisible(crossing.point, crossing.key, section)) continue;
    for (const part of parts) {
      const offset = part.offset || [0, 0, 0];
      const local = crossing.point.map((value, index) => value - offset[index]);
      const pad = 1e-6 * Math.max(1, ...(part.bounds ? part.bounds.max.map((value, index) => Math.abs(value - part.bounds.min[index])) : [1]));
      if (part.bounds && !contains(part.bounds, local, pad)) continue;
      const origin = ray.origin.map((value, index) => value - offset[index]);
      if (crossingCount({origin, direction: ray.direction, tMax: crossing.t, positions: part.positions, triangles: part.triangles}) % 2 === 1) {
        return {key: crossing.key, t: crossing.t, point: crossing.point, partId: part.id};
      }
    }
  }
  return null;
}

// The ray from the camera to a point and the distance along it to the point (card F2b: is a pin behind a cap?). A
// perspective camera looks from its position; an orthographic one along its view direction, from a spot level with
// the camera. Null when the point is not finite or sits at the camera.
export function rayToPoint(point, {position, direction, orthographic = false} = {}) {
  if (!finite3(point) || !finite3(position) || !finite3(direction)) return null;
  if (orthographic) {
    const length = Math.hypot(...direction);
    if (!(length > 0)) return null;
    const view = direction.map(value => value / length);
    const along = dot(point.map((value, index) => value - position[index]), view);
    const origin = point.map((value, index) => value - view[index] * along);
    return {ray: {origin, direction: view}, tPoint: Math.abs(along)};
  }
  const offset = point.map((value, index) => value - position[index]);
  const length = Math.hypot(...offset);
  if (!(length > 0)) return null;
  return {ray: {origin: [...position], direction: offset.map(value => value / length)}, tPoint: length};
}

// A pin is behind a cap when the ray from the camera meets a cap before it reaches the pin's point.
export function pointBehindCap(point, camera, {section, parts = []} = {}) {
  const found = rayToPoint(point, camera);
  return Boolean(found && parts.length && findCapHit({ray: found.ray, section, tFirst: found.tPoint, parts}));
}

export function meshBounds(positions) {
  if (!positions || positions.length < 3) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) for (let axis = 0; axis < 3; axis++) {
    const value = positions[i + axis];
    if (value < min[axis]) min[axis] = value;
    if (value > max[axis]) max[axis] = value;
  }
  return min.every(Number.isFinite) ? {min, max} : null;
}
