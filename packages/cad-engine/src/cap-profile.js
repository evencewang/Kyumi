// Pickable cut surfaces (card MX2; DECISIONS "New requests before the cards" 14A, "Final alignment round" 3A, "Plan
// review settled" 5; plan review conflict 12, gaps 16 to 18 and 23). Pure: no Three.js and no DOM.
//
// A cap is drawn by stencil, so the viewer knows nothing about its shape. G5's `section_profile_v1` gives each cut part's
// exact section: faces with their loops (edges with a drawing polyline) and vertices, indexed per cut signature. Here:
// - which parts to ask for (visible cap-eligible parts whose bounds meet an enabled plane), one request in flight, the
//   latest cut winning, asked only when the cut settles (never on hover);
// - the answer indexed for hit tests: each face mapped to the lab's own plane key by its normal and offset (the answer's
//   `planeIndex` counts the canonical order, not the lab's);
// - the cap face under a point, and its snap candidates (vertices, edge ends, midpoints, arc centres, points on its edges
//   and on the face), which become G5 cap references. Measure never reads the drawn polylines: the service resolves every
//   cap reference from its cut signature.

import {CAP_ANCHORS, capRef, sectionCut} from './geometry-client.js';

// How long the cut must stay unchanged before its profiles are asked for.
export const CAP_SETTLE_MS = 180;
// G5 takes 1 to 64 parts per request; more are asked for in turn, one request in flight.
export const CAP_REQUEST_PARTS = 64;
// A cap pick while the answer is still on its way.
export const CAP_LOADING_NOTICE = 'Reading the cut surface. Click again in a moment.';
// A cap whose section could not be read (a failed request, or section-failed): a click asks again (MX2 review 4).
export const CAP_FAILED_NOTICE = 'Could not read the cut surface. Click again.';
// The plain entity kind each cap kind stands for.
export const CAP_BASE_KINDS = Object.freeze({'cap-face': 'face', 'cap-edge': 'edge', 'cap-vertex': 'vertex'});
const isCapKind = kind => Object.hasOwn(CAP_BASE_KINDS, kind ?? '');
// A reference's plain kind: a cap kind stands for its face, edge or vertex; a point on a cap for its entity's.
export const baseKind = kind => CAP_BASE_KINDS[kind] || kind;
// Is this pick (an entity reference, or a point reference) on a cut surface?
export const onCap = ref => isCapKind(ref?.kind) || (ref?.kind === 'point' && isCapKind(ref?.entity?.kind));

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(isNumber);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = length(a); return l > 1e-12 ? a.map(value => value / l) : null; };

// ---------------------------------------------------------------------------------------------------------------
// The cut: the lab's planes beside the wire cut
// ---------------------------------------------------------------------------------------------------------------

// The wire cut (geometry-client.js sectionCut) and, in the same order, the lab's key for each plane ('X', 'Y', 'Z' or
// 'Face', as cap-test.js enabledCutPlanes names them). Null when nothing is cut.
export function labCut(section) {
  const cut = sectionCut(section);
  if (!cut) return null;
  const keys = cut.source === 'face' ? ['Face']
    : ['X', 'Y', 'Z'].filter(axis => section.planes?.[axis]?.enabled && Number.isFinite(section.planes[axis].coordinate));
  return keys.length === cut.planes.length ? {cut, keys, key: JSON.stringify(cut)} : null;
}

// The lab key of each plane of the answer's canonical cut, by normal and offset (the canonical order is sorted, so
// `planeIndex` never counts the lab's order; G5 review, MX2 risks). Null for a plane that matches none.
export function planeKeysFor(canonical, local) {
  const planes = Array.isArray(canonical?.planes) ? canonical.planes : [];
  return planes.map(plane => {
    const normal = finite3(plane?.normal) ? unit(plane.normal) : null;
    if (!normal || !isNumber(plane.offsetMm)) return null;
    const at = (local?.cut?.planes || []).findIndex(mine => {
      const own = unit(mine.normal);
      if (!own || dot(own, normal) < 1 - 1e-9) return false;
      const offset = mine.offsetMm / length(mine.normal);
      return Math.abs(offset - plane.offsetMm) <= 1e-6 * Math.max(1, Math.abs(offset));
    });
    return at >= 0 ? local.keys[at] : null;
  });
}

// Does a box {min, max} meet a plane {normal, point}? Its corners lie on both sides, or one lies on it.
export function boundsMeetPlane(bounds, plane, pad = 0) {
  if (!bounds || !finite3(bounds.min) || !finite3(bounds.max) || !plane) return false;
  let low = Infinity, high = -Infinity;
  for (let corner = 0; corner < 8; corner++) {
    const point = [0, 1, 2].map(axis => (corner >> axis) & 1 ? bounds.max[axis] : bounds.min[axis]);
    const side = dot(plane.normal, sub(point, plane.point));
    low = Math.min(low, side); high = Math.max(high, side);
  }
  return low <= pad && high >= -pad;
}

// The parts to ask for: of `parts` (cap-test.js capParts: visible, cap-eligible, caps drawn), those whose box meets an
// enabled plane. `planes` are cap-test.js enabledCutPlanes. Sorted, so one cut asks for one set.
export function partsMeetingCut(parts = [], planes = []) {
  return parts.filter(part => planes.some(plane => {
    const size = part.bounds ? Math.max(1, ...part.bounds.max.map((value, index) => Math.abs(value - part.bounds.min[index]))) : 1;
    return boundsMeetPlane(part.bounds, plane, size * 1e-6);
  })).map(part => part.id).sort();
}

// ---------------------------------------------------------------------------------------------------------------
// Indexing an answer
// ---------------------------------------------------------------------------------------------------------------

// A loop's edges joined end to end into one ring of points (the answer orders a loop's edges by midpoint, not by how they
// connect). Each edge's polyline runs from its start to its end; a closed edge is a ring by itself. The last point is not
// repeated. Edges that do not join are appended as they come (a ring is never dropped).
export function loopRing(loop, tolerance = 1e-6) {
  const edges = (loop?.edges || []).filter(edge => Array.isArray(edge?.polylineMm) && edge.polylineMm.length >= 2 && edge.polylineMm.every(finite3));
  if (!edges.length) return [];
  const same = (a, b) => length(sub(a, b)) <= tolerance * Math.max(1, length(a));
  const used = new Array(edges.length).fill(false);
  const ring = [...edges[0].polylineMm.map(point => [...point])];
  used[0] = true;
  for (let step = 1; step < edges.length; step++) {
    const tip = ring[ring.length - 1];
    let found = -1, reversed = false;
    for (let i = 0; i < edges.length && found < 0; i++) {
      if (used[i]) continue;
      const line = edges[i].polylineMm;
      if (same(line[0], tip)) found = i;
      else if (same(line[line.length - 1], tip)) { found = i; reversed = true; }
    }
    if (found < 0) found = used.indexOf(false);
    used[found] = true;
    const line = edges[found].polylineMm.map(point => [...point]);
    if (reversed) line.reverse();
    ring.push(...(same(line[0], ring[ring.length - 1]) ? line.slice(1) : line));
  }
  if (ring.length > 1 && same(ring[0], ring[ring.length - 1])) ring.pop();
  return ring;
}

// Two axes in the plane with this normal, for 2D tests.
export function planeBasis(normal) {
  const n = unit(normal);
  if (!n) return null;
  const helper = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(n, helper));
  return {n, u, v: cross(n, u)};
}
const to2d = (point, basis) => [dot(point, basis.u), dot(point, basis.v)];

// One answered part, indexed: every face with its lab plane key, its rings (outer first) and its 2D rings for the hit
// test. `planeKeys` from planeKeysFor. Faces on a plane the lab does not know are dropped.
export function indexProfilePart(part, planeKeys = []) {
  if (!part?.available || !Array.isArray(part.faces)) return {partId: part?.partId ?? null, available: false, reason: part?.reason || 'unavailable', faces: []};
  const faces = [];
  for (const face of part.faces) {
    const planeKey = planeKeys[face?.planeIndex] ?? null;
    const basis = finite3(face?.normal) ? planeBasis(face.normal) : null;
    if (!planeKey || !basis || !Number.isInteger(face.index)) continue;
    const loops = Array.isArray(face.loops) ? face.loops : [];
    const ringed = loops.map(loop => ({outer: loop?.outer === true, points: loopRing(loop)})).filter(ring => ring.points.length >= 3);
    const rings = ringed.map(ring => ring.points);
    const vertices = (face.vertices || []).filter(vertex => Number.isInteger(vertex?.index) && finite3(vertex.pointMm));
    const edges = loops.flatMap(loop => loop.edges || []).filter(edge => Number.isInteger(edge?.index));
    faces.push({index: face.index, planeKey, normal: basis.n, basis, centroidMm: finite3(face.centroidMm) ? [...face.centroidMm] : null,
      areaMm2: face.areaMm2, loops, rings, outer: ringed.map(ring => ring.outer), rings2d: rings.map(ring => ring.map(point => to2d(point, basis))), edges, vertices});
  }
  return {partId: part.partId, available: true, faces};
}

// Even-odd point in polygon over every ring (holes included).
export function insideRings(point2d, rings2d = []) {
  let inside = false;
  const [x, y] = point2d;
  for (const ring of rings2d) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// Distance from a 2D point to the nearest ring segment.
function ringDistance(point2d, rings2d) {
  let best = Infinity;
  for (const ring of rings2d) for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((point2d[0] - a[0]) * dx + (point2d[1] - a[1]) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(point2d[0] - a[0] - t * dx, point2d[1] - a[1] - t * dy));
  }
  return best;
}

// The face of an indexed part on plane `planeKey` that holds a world point, or null. The cap test (cap-test.js) crosses
// the drawing mesh, whose section can sit up to a drawing tolerance off the exact outline: a point just outside every
// face still takes the nearest face within `tolerance` mm.
export function capFaceAt(indexed, planeKey, point, {tolerance = 0.05} = {}) {
  if (!indexed?.available || !finite3(point)) return null;
  let near = null;
  for (const face of indexed.faces) {
    if (face.planeKey !== planeKey) continue;
    // The point must lie on the face's own plane (MX2 review 8), within the same drawing tolerance.
    if (face.centroidMm && Math.abs(dot(face.normal, sub(point, face.centroidMm))) > tolerance + 1e-6 * Math.max(1, length(point))) continue;
    const at = to2d(point, face.basis);
    if (insideRings(at, face.rings2d)) return face;
    const distance = ringDistance(at, face.rings2d);
    if (distance <= tolerance && (!near || distance < near.distance)) near = {face, distance};
  }
  return near?.face || null;
}

// ---------------------------------------------------------------------------------------------------------------
// Snaps and references on a cap
// ---------------------------------------------------------------------------------------------------------------

// A cap entity with its anchor exactly as the answer gave it (G5: the service answers `stale` when it has moved).
export function capEntity(kind, item) {
  const anchor = CAP_ANCHORS[kind];
  if (!anchor || !Number.isInteger(item?.index) || !finite3(item[anchor])) return null;
  return {kind, index: item.index, [anchor]: [...item[anchor]]};
}

// The cap vertex at a point (an edge's start or end).
const vertexAt = (face, point) => face.vertices.find(vertex => length(sub(vertex.pointMm, point)) <= 1e-6 * Math.max(1, length(point))) || null;

// The nearest point of a polyline to the cursor, measured on screen.
function nearestOnPolyline(points, cursor, project) {
  let best = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const pa = project(a), pb = project(b);
    if (!pa || !pb) continue;
    const dx = pb.x - pa.x, dy = pb.y - pa.y, l2 = dx * dx + dy * dy;
    const t = l2 > 1e-12 ? Math.min(1, Math.max(0, ((cursor.x - pa.x) * dx + (cursor.y - pa.y) * dy) / l2)) : 0;
    const x = pa.x + t * dx, y = pa.y + t * dy;
    const distancePx = Math.hypot(cursor.x - x, cursor.y - y);
    if (!best || distancePx < best.distancePx) best = {point: a.map((value, index) => value + t * (b[index] - value)), distancePx, depth: pa.depth + t * (pb.depth - pa.depth)};
  }
  return best;
}

// Every snap the hovered cap face offers, in the snapping engine's candidate form (snapping.js), so chooseSnap ranks
// them with the real ones: its vertices, edge ends (the vertex, through its edge), edge midpoints, true circles' centres,
// the point on each edge nearest the cursor, and `hit` on the face itself. A cap is never exploded, so the source point
// is the world point.
export function capSnapCandidates({face, hit, cursor, project}) {
  if (!face || !cursor || typeof project !== 'function') return [];
  const candidates = [];
  const point = (kind, at, entity, via = null, measured = null) => {
    if (!finite3(at) || !entity) return;
    const screen = measured || project(at);
    if (!screen) return;
    candidates.push({kind, entity, ...(via ? {via} : {}), sourcePoint: [...at], point: [...at], depth: screen.depth,
      distancePx: measured ? measured.distancePx : Math.hypot(screen.x - cursor.x, screen.y - cursor.y)});
  };
  for (const vertex of face.vertices) point('vertex', vertex.pointMm, capEntity('cap-vertex', vertex));
  for (const edge of face.edges) {
    const entity = capEntity('cap-edge', edge);
    if (!entity) continue;
    for (const end of [edge.startMm, edge.endMm].filter(finite3)) {
      const vertex = vertexAt(face, end);
      if (vertex) point('endpoint', vertex.pointMm, capEntity('cap-vertex', vertex), entity);
    }
    if (edge.geometryType === 'circle' && finite3(edge.centreMm)) point('centre', edge.centreMm, entity);
    point('midpoint', edge.midpointMm, entity);
    const polyline = Array.isArray(edge.polylineMm) ? edge.polylineMm.filter(finite3) : [];
    const on = polyline.length >= 2 ? nearestOnPolyline(polyline, cursor, project) : null;
    if (on) point('on-edge', on.point, entity, null, on);
  }
  if (finite3(hit)) point('on-face', hit, capEntity('cap-face', face));
  // A vertex and an edge end at one point rank the same; the vertex comes first, so it wins where both are allowed and
  // the edge end where only edges are (Selection Mode Edge).
  return candidates;
}

// The measured (or pinned) reference for a chosen snap. `entityMode` (Measure without Point to point) picks the entity
// the snap names; otherwise a point on the cap (G5 point references). Null when the service would refuse it.
export function capPickRef(snap, {generation, partId, cutSignature, entityMode = false, edgeMode = false} = {}) {
  if (!snap?.entity) return null;
  if (entityMode) {
    const entity = edgeMode && snap.via ? snap.via : snap.entity;
    return capRef({generation, partId, ...entity, cutSignature});
  }
  const entity = snap.kind === 'endpoint' ? snap.via : snap.entity;
  if (!entity) return null;
  return capRef({generation, partId, kind: 'point', entity: {...entity, cutSignature}, point: snap.sourcePoint, snap: snap.kind}, {points: true});
}

// The wire cut a cut signature names (G5: the signature is the canonical cut as JSON), for asking again on a saved cut.
export function cutFromSignature(signature) {
  let parsed = null;
  try { parsed = JSON.parse(signature); } catch { return null; }
  if (!parsed || !['planes', 'face'].includes(parsed.source) || !Array.isArray(parsed.planes)) return null;
  return {source: parsed.source, planes: parsed.planes.map(plane => ({normal: plane.normal, offsetMm: plane.offsetMm, trims: plane.trims || []}))};
}

// The cap face reference a pin keeps (card MX2 port note: a "Cut surface" pin carries its cap face and cut signature).
export function capFaceRef(face, {cutSignature} = {}) {
  const entity = capEntity('cap-face', face);
  return entity && typeof cutSignature === 'string' && cutSignature ? {...entity, cutSignature} : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The profile store: ask on settle, one request in flight, the latest cut wins
// ---------------------------------------------------------------------------------------------------------------

// `onUpdate()` runs after each batch settles (answered, failed or dropped), so profiles that waited behind another request
// (a pin's re-find, `exclusive`) still reach the hover and the looks (NV1b-MX2 stack-top review, Minor 4).
// `request({bundleId, cut, partIds})` resolves with the service answer (geometry-client.js request). Only the latest
// wanted cut is kept: its answers are indexed per part, everything else is dropped. A part the service could not section
// (`section-failed`) or a request that failed is not kept, so the next settle asks again.
export function createCapProfiles({request, now = () => Date.now(), onUpdate = () => {}} = {}) {
  let wanted = null;            // {bundleId, generation, local, partIds, key}
  let current = null;           // {key, bundleId, local, signature, parts: Map partId → indexed}
  let inFlight = null;          // the promise of the request running now
  let failed = new Set();
  const log = [];

  const keyOf = input => JSON.stringify([input.bundleId, input.local?.key || '', input.partIds]);

  function drop() {
    wanted = null;
    current = null;
    failed = new Set();
  }

  // The cut settled: ask for what is not known yet. Returns the promise of the work started (or running).
  function settle({bundleId, generation, local, partIds = []}) {
    if (!bundleId || !local || !partIds.length) { drop(); return Promise.resolve(); }
    const next = {bundleId, generation, local, partIds: [...new Set(partIds)].sort()};
    next.key = keyOf(next);
    const cutKey = `${bundleId}|${local.key}`;
    if (!current || current.cutKey !== cutKey) current = {cutKey, bundleId, local, signature: null, parts: new Map()};
    // Every settle asks again for what failed before (section-failed is retryable, G5).
    failed = new Set();
    wanted = next;
    return pump();
  }

  function missing() {
    if (!wanted || !current) return [];
    return wanted.partIds.filter(id => !current.parts.has(id) && !failed.has(id));
  }

  function pump() {
    if (inFlight) return inFlight;
    const ask = missing();
    if (!ask.length) return Promise.resolve();
    const job = wanted;
    const target = current;
    const batch = ask.slice(0, CAP_REQUEST_PARTS);
    const started = now();
    // The answer's size is read from the network log in live checks, never measured here (MX2 review 10).
    const entry = {at: started, bundleId: job.bundleId, cut: job.local.key, parts: batch.length, ms: null, ok: null};
    log.push(entry);
    if (log.length > 200) log.shift();
    inFlight = (async () => {
      try {
        const answer = await request({bundleId: job.bundleId, cut: job.local.cut, partIds: batch});
        entry.ms = now() - started;
        entry.ok = true;
        // A later cut replaced this one while it ran: its answer is dropped.
        if (current !== target) throw Object.assign(new Error('replaced'), {replaced: true});
        const keys = planeKeysFor(answer.cut, job.local);
        target.signature = typeof answer.cutSignature === 'string' ? answer.cutSignature : null;
        const answered = new Set();
        for (const part of answer.parts || []) {
          answered.add(part.partId);
          // section-failed is retryable (G5): not kept, asked again on the next settle.
          if (!part.available && part.reason === 'section-failed') { failed.add(part.partId); continue; }
          target.parts.set(part.partId, indexProfilePart(part, keys));
        }
        for (const id of batch) if (!answered.has(id)) failed.add(id);
      } catch (error) {
        if (error?.replaced) entry.dropped = true;
        else {
          entry.ms = now() - started;
          entry.ok = false;
          entry.error = error?.code || error?.message || 'failed';
          if (current === target) for (const id of batch) failed.add(id);
        }
      } finally {
        inFlight = null;
      }
      try { onUpdate(); } catch { /* the caller's own */ }
      await pump();
    })();
    return inFlight;
  }

  // Any other request to the service for caps (a pin's re-find) takes its turn behind the one in flight, and the
  // profiles wait behind it: one request in flight at a time (MX2 review 11).
  async function exclusive(task) {
    while (inFlight) { try { await inFlight; } catch { /* its own owner reports it */ } }
    const running = (async () => task())();
    inFlight = running.then(() => {}, () => {});
    try { return await running; } finally { inFlight = null; void pump(); }
  }

  return {
    settle,
    drop,
    exclusive,
    // The indexed part for the current cut, or null.
    part(partId) { return current?.parts.get(partId) || null; },
    // 'ready', 'pending' (asked for, or about to be), 'failed', or 'none' (not wanted on this cut).
    state(partId) {
      if (current?.parts.has(partId)) return 'ready';
      if (failed.has(partId)) return 'failed';
      if (wanted?.partIds.includes(partId)) return 'pending';
      return 'none';
    },
    // Ask again for what failed (a click on a cap that could not be read; never a hover).
    retry() { if (!failed.size || !wanted) return Promise.resolve(); failed = new Set(); return pump(); },
    get signature() { return current?.signature || null; },
    get cutKey() { return current?.local?.key || null; },
    get busy() { return Boolean(inFlight); },
    get log() { return log.map(item => ({...item})); },
  };
}
