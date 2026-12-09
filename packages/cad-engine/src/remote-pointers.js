// Live presence (add-live-presence design D12; spec live-cursors "Remote 3D pointers show where on the model others
// point"): the host's `commands.remotePointers.set(list)`, the others' pointers on this model. Each is a marker in the
// sender's colour with their name and, when it sits on a part of the model on screen, that part's name:
//
// - same model generation and a known part: the marker sits on the part's own point (part-frames.js), so it follows
//   explode; it is solid, and its face is tinted, when the GPU id buffer shows that part at the marker;
// - the point is behind other geometry, or its part is hidden: hollow, with no tint;
// - another generation, or a part this model does not have: hollow at the model point, with no tint;
// - off the canvas, under the side card, or behind the camera: an arrow at the edge of what shows points to it.
//
// The markers are DOM over the canvas, placed again after every render, so the WebGL scene is never drawn again for a
// remote pointer. Which marker is solid, and the face tint, are worked out as the pins' fading is (pin-view.js): about
// 90 ms after the view or the list last changed, never while the view moves; until then the last answer holds and the
// tints wait. A failure is reported once and never reaches the viewer.

import {faceOutlineSegments} from './highlight-look.js';
import {OCCLUSION_INTERVAL_MS, pinDepthTolerance, pinOccluded} from './pin-view.js';

/** Receivers draw at most 20 remote pointers (spec live-cursors). */
export const REMOTE_POINTER_LIMIT = 20;
/** How far inside the canvas edge an off-screen pointer's arrow sits, in CSS px. */
export const EDGE_INSET_PX = 18;
/** A face with more display triangles than this is outlined, not filled. */
export const TINT_TRIANGLE_LIMIT = 1500;
const LABEL_MAX = 64;
const DEFAULT_COLOUR = '#0d9488';
const COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const KINDS = ['face', 'edge', 'vertex'];
const SVG = 'http://www.w3.org/2000/svg';

const finitePoint = point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite);

// The host's list as drawn: at most 20, each with a key of its own and a finite model point. A bad entry is left out
// and a bad field read as absent: a colour that is not a hex colour reads as the default, an entity or a part-local
// point without a part as none.
export function normalizeRemotePointers(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const keys = new Set();
  for (const item of list) {
    if (out.length >= REMOTE_POINTER_LIMIT) break;
    if (!item || typeof item.key !== 'string' || !item.key || keys.has(item.key) || !finitePoint(item.pointMm)) continue;
    keys.add(item.key);
    const partId = typeof item.partId === 'string' && item.partId ? item.partId : null;
    const entity = partId && KINDS.includes(item.entity?.kind) && Number.isInteger(item.entity?.index) && item.entity.index >= 0
      ? {kind: item.entity.kind, index: item.entity.index} : null;
    out.push({
      key: item.key,
      label: typeof item.label === 'string' ? item.label.slice(0, LABEL_MAX) : '',
      colour: typeof item.colour === 'string' && COLOUR.test(item.colour) ? item.colour : DEFAULT_COLOUR,
      generation: typeof item.generation === 'string' && item.generation ? item.generation : null,
      partId,
      entity,
      pointLocalMm: partId && finitePoint(item.pointLocalMm) ? [...item.pointLocalMm] : null,
      pointMm: [...item.pointMm],
    });
  }
  return out;
}

// Where a pointer is in the scene: on its part's own point when the generation and the part match the model on screen
// (`onPart`), else at the model point. `frameOf(partId)`: part-frames.js.
export function resolveRemotePointer(pointer, {generation = null, frameOf = () => null} = {}) {
  if (pointer.partId && pointer.pointLocalMm && pointer.generation !== null && pointer.generation === generation) {
    const world = frameOf(pointer.partId)?.toWorld(pointer.pointLocalMm);
    if (finitePoint(world)) return {world, onPart: true};
  }
  return {world: pointer.pointMm, onPart: false};
}

// A projected point ({x, y, behind} in canvas CSS px) on a canvas of `width` × `height`: a marker where it is, or, off the
// canvas or behind the camera, an arrow `inset` px inside the edge on the line from the canvas centre towards it, with
// its angle in degrees (0 points right, 90 down). Null when it cannot be placed.
export function placeOnCanvas(screen, {width, height}, inset = EDGE_INSET_PX) {
  if (!screen || !Number.isFinite(screen.x) || !Number.isFinite(screen.y) || !(width > 0) || !(height > 0)) return null;
  if (!screen.behind && screen.x >= 0 && screen.x <= width && screen.y >= 0 && screen.y <= height) return {kind: 'marker', x: screen.x, y: screen.y};
  const cx = width / 2, cy = height / 2;
  let dx = screen.x - cx, dy = screen.y - cy;
  if (dx === 0 && dy === 0) dy = 1;
  const reach = Math.min(dx ? Math.max(1, cx - inset) / Math.abs(dx) : Infinity, dy ? Math.max(1, cy - inset) / Math.abs(dy) : Infinity);
  return {kind: 'edge', x: cx + dx * reach, y: cy + dy * reach, angle: Math.atan2(dy, dx) * 180 / Math.PI};
}

// A face's display triangles as vertex index triples, in the part's own frame (the shape's arrays), cached per shape.
const trianglesCache = new WeakMap();
export function faceTriangles(shape, faceIndex) {
  const counts = shape?.triangles_per_face, triangles = shape?.triangles;
  if (!counts || !triangles || !Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= counts.length) return [];
  let byFace = trianglesCache.get(shape);
  if (!byFace) { byFace = new Map(); trianglesCache.set(shape, byFace); }
  if (byFace.has(faceIndex)) return byFace.get(faceIndex);
  let first = 0;
  for (let i = 0; i < faceIndex; i++) first += Number(counts[i]) || 0;
  const out = [];
  for (let t = first; t < first + (Number(counts[faceIndex]) || 0); t++) out.push([triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]]);
  byFace.set(faceIndex, out);
  return out;
}

const fixed = value => Math.round(value * 10) / 10;

// The controller. `stage`: the element the overlay goes in (over the canvas). `doc`: the viewer's document. The model
// on screen: `ready()`, `generation()`, `frameOf(partId)`, `shapeOf(partId)`, `partName(partId)`, `partShown(partId)`.
// The view: `projector()` ({width, height, left, top, project(point) -> {x, y, behind} | null}; left and top place the
// canvas in the stage, width and height are the canvas a person sees, less what the side card covers), `viewKey(shown)`
// (changes with anything the occlusion reads; `shown` is this draw's projector), `moving()`, and the id buffer's
// `pickAt(x, y)` ({partId, seeThrough, depth} of the face shown at a canvas point, or null) with `depthOf(point)`,
// `texelWorld(point)` and `depthFloor()` for the depth test the pins use.
export function createRemotePointers({stage, doc, ready, generation, frameOf, shapeOf, partName, partShown, projector, viewKey, moving,
  pickAt, depthOf, texelWorld, depthFloor = () => 0, setTimer = setTimeout, clearTimer = clearTimeout, now = () => performance.now(),
  warn = (...args) => console.warn(...args)}) {
  let pointers = [];
  let layer = null;
  let faces = null;
  const marks = new Map();
  const tints = new Map();
  // Per pointer: whether the last settled pass saw it on its part, and what that pass checked (the view and the point),
  // so a pass reads the id buffer again only for a pointer that moved or after the view changed.
  const solid = new Map();
  const checked = new Map();
  let lastView = null;
  let timer = 0;
  let lastRun = -Infinity;
  let failed = false;
  let disposed = false;

  function guard(run) {
    try { run(); } catch (error) {
      if (!failed) { failed = true; warn('Remote pointers could not be drawn.', error); }
      try { if (layer) layer.hidden = true; } catch { /* the overlay is gone with the viewer */ }
    }
  }

  function ensureLayer() {
    if (layer) return layer;
    layer = doc.createElement('div');
    layer.className = 'remote-pointers';
    layer.setAttribute('aria-hidden', 'true');
    layer.hidden = true;
    faces = doc.createElementNS(SVG, 'svg');
    faces.setAttribute('class', 'remote-pointer-faces');
    layer.append(faces);
    stage.append(layer);
    return layer;
  }

  function markFor(pointer) {
    let mark = marks.get(pointer.key);
    if (!mark) {
      const root = doc.createElement('div');
      root.className = 'remote-pointer';
      root.setAttribute('data-key', pointer.key);
      const glyph = doc.createElement('span');
      glyph.className = 'remote-pointer-glyph';
      const label = doc.createElement('span');
      label.className = 'remote-pointer-label';
      const name = doc.createElement('span');
      name.className = 'remote-pointer-name';
      const part = doc.createElement('span');
      part.className = 'remote-pointer-part';
      label.append(name, part);
      root.append(glyph, label);
      layer.append(root);
      mark = {root, name, part};
      marks.set(pointer.key, mark);
    }
    return mark;
  }

  function dropMark(key) {
    marks.get(key)?.root.remove();
    marks.delete(key);
    dropTint(key);
    solid.delete(key);
    checked.delete(key);
  }

  function dropTint(key) {
    tints.get(key)?.group.remove();
    tints.delete(key);
  }

  const set = (element, name, value) => { if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value); };
  const attr = (element, name, value) => { if (element.getAttribute(name) !== value) element.setAttribute(name, value); };
  const text = (element, value) => { if (element.textContent !== value) element.textContent = value; };

  // Every marker where its pointer is now: after each render, and when the list changes.
  function draw() {
    if (!pointers.length || !ready()) {
      if (layer) layer.hidden = true;
      return;
    }
    ensureLayer();
    const shown = projector();
    const view = viewKey(shown);
    if (view !== lastView) {
      // The view moved: the tints no longer lie on their faces, and which markers are seen is asked again once it settles.
      lastView = view;
      for (const key of [...tints.keys()]) dropTint(key);
      request(OCCLUSION_INTERVAL_MS, {restart: true});
    }
    attr(faces, 'width', String(Math.max(0, shown.width)));
    attr(faces, 'height', String(Math.max(0, shown.height)));
    set(faces, 'left', `${shown.left}px`);
    set(faces, 'top', `${shown.top}px`);
    const gen = generation();
    for (const pointer of pointers) {
      const mark = markFor(pointer);
      const at = resolveRemotePointer(pointer, {generation: gen, frameOf});
      const place = placeOnCanvas(shown.project(at.world), shown);
      if (!place) { mark.root.hidden = true; continue; }
      mark.root.hidden = false;
      const state = place.kind === 'edge' ? 'edge' : at.onPart && solid.get(pointer.key) === true ? 'solid' : 'hollow';
      attr(mark.root, 'data-state', state);
      // A label that would run off the right or bottom edge goes on the marker's left or above it.
      attr(mark.root, 'data-side', place.x > shown.width - 140 ? 'left' : 'right');
      attr(mark.root, 'data-vside', place.y > shown.height - 36 ? 'up' : 'down');
      set(mark.root, 'left', `${fixed(shown.left + place.x)}px`);
      set(mark.root, 'top', `${fixed(shown.top + place.y)}px`);
      set(mark.root, '--remote-pointer-colour', pointer.colour);
      set(mark.root, '--remote-pointer-angle', `${fixed(place.angle ?? 0)}deg`);
      text(mark.name, pointer.label);
      text(mark.part, at.onPart ? partName(pointer.partId) || '' : '');
    }
    layer.hidden = false;
  }

  // The settled pass: which markers the id buffer shows on their part, and the tint of each one's face.
  function settle() {
    timer = 0;
    if (!pointers.length || !ready()) return;
    if (moving()) { request(OCCLUSION_INTERVAL_MS); return; }
    lastRun = now();
    const shown = projector();
    const gen = generation();
    for (const pointer of pointers) {
      const at = resolveRemotePointer(pointer, {generation: gen, frameOf});
      const shownPart = at.onPart && partShown(pointer.partId);
      const check = `${lastView}|${shownPart}|${pointer.entity?.kind}:${pointer.entity?.index}|${at.world.map(fixed).join(',')}`;
      if (checked.get(pointer.key) === check) continue;
      checked.set(pointer.key, check);
      let seen = false;
      if (shownPart) {
        const place = placeOnCanvas(shown.project(at.world), shown);
        // The pins' rule (pin-view.js pinOccluded): what the id buffer shows nearer the camera than the point hides it; a
        // see-through part, an empty pixel (an edge on a silhouette) and the point's own surface do not.
        if (place?.kind === 'marker') seen = !pinOccluded({picked: pickAt(place.x, place.y), pinPartId: pointer.partId, pinDepth: depthOf(at.world),
          depthTolerance: pinDepthTolerance({texelWorld: texelWorld(at.world), target: pointer.entity?.kind || 'face', floor: depthFloor()})});
      }
      solid.set(pointer.key, seen);
      if (seen && pointer.entity?.kind === 'face') tint(pointer, shown);
      else dropTint(pointer.key);
    }
    draw();
  }

  // The face under a seen pointer, filled (or outlined when it has many triangles), projected for the settled view.
  function tint(pointer, shown) {
    const face = `${generation()}|${pointer.partId}|${pointer.entity.index}`;
    const drawn = tints.get(pointer.key);
    if (drawn?.face === face && drawn.view === lastView) return;
    const shape = shapeOf(pointer.partId);
    const frame = frameOf(pointer.partId);
    if (!shape || !frame) { dropTint(pointer.key); return; }
    const vertices = shape.vertices;
    const projected = new Map();
    const screenOf = index => {
      if (!projected.has(index)) {
        const world = frame.toWorld([vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]]);
        const screen = world ? shown.project(world) : null;
        projected.set(index, screen && !screen.behind ? `${fixed(screen.x)} ${fixed(screen.y)}` : null);
      }
      return projected.get(index);
    };
    const triangles = faceTriangles(shape, pointer.entity.index);
    let fill = '';
    if (vertices && triangles.length <= TINT_TRIANGLE_LIMIT) {
      for (const corners of triangles) {
        const [a, b, c] = corners.map(screenOf);
        if (a && b && c) fill += `M${a}L${b}L${c}Z`;
      }
    }
    let edge = '';
    for (const [from, to] of faceOutlineSegments(shape, pointer.entity.index)) {
      const a = frame.toWorld(from), b = frame.toWorld(to);
      const sa = a ? shown.project(a) : null, sb = b ? shown.project(b) : null;
      if (sa && sb && !sa.behind && !sb.behind) edge += `M${fixed(sa.x)} ${fixed(sa.y)}L${fixed(sb.x)} ${fixed(sb.y)}`;
    }
    let entry = drawn;
    if (!entry) {
      const group = doc.createElementNS(SVG, 'g');
      const fillPath = doc.createElementNS(SVG, 'path');
      fillPath.setAttribute('data-role', 'fill');
      const edgePath = doc.createElementNS(SVG, 'path');
      edgePath.setAttribute('data-role', 'edge');
      group.append(fillPath, edgePath);
      faces.append(group);
      entry = {group, fillPath, edgePath};
      tints.set(pointer.key, entry);
    }
    entry.face = face;
    entry.view = lastView;
    attr(entry.group, 'data-key', pointer.key);
    set(entry.group, '--remote-pointer-colour', pointer.colour);
    attr(entry.fillPath, 'd', fill);
    attr(entry.edgePath, 'd', edge);
  }

  // The settled pass after `wait` ms. A view change starts the wait again (`restart`), so the pass runs once the view has
  // been still for the whole wait; a list change keeps a pass already due, so a moving pointer is checked about every
  // 90 ms.
  function request(wait, {restart = false} = {}) {
    if (disposed) return;
    if (timer && !restart) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => guard(settle), Math.max(0, wait));
  }

  return {
    // The others' pointers now (index.d.ts RemotePointer); [] clears them.
    set(list) {
      guard(() => {
        if (disposed) return;
        const next = normalizeRemotePointers(list);
        const keys = new Set(next.map(pointer => pointer.key));
        for (const key of [...marks.keys()]) if (!keys.has(key)) dropMark(key);
        const before = new Map(pointers.map(pointer => [pointer.key, pointer]));
        pointers = next;
        for (const pointer of next) {
          // Another face, part or model: the old tint is wrong at once, and on another part or model so is the old
          // answer to "seen there" (hollow until the settled pass says). The pass draws the new tint.
          const was = before.get(pointer.key);
          if (!was) continue;
          const otherPart = was.partId !== pointer.partId || was.generation !== pointer.generation;
          if (otherPart) { solid.delete(pointer.key); checked.delete(pointer.key); }
          if (otherPart || was.entity?.index !== pointer.entity?.index || was.entity?.kind !== pointer.entity?.kind) dropTint(pointer.key);
        }
        draw();
        if (pointers.length) request(OCCLUSION_INTERVAL_MS - (now() - lastRun));
      });
    },
    // After every render: the markers follow the camera, explode and the canvas.
    place() {
      if (pointers.length) guard(draw);
    },
    get count() { return pointers.length; },
    dispose() {
      disposed = true;
      if (timer) clearTimer(timer);
      timer = 0;
      pointers = [];
      layer?.remove();
      layer = null;
      marks.clear();
      tints.clear();
      solid.clear();
      checked.clear();
    },
  };
}
