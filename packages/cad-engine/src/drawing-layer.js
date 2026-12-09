// The drawing layer's geometry (card AN1, build item 5, "In the scene"). Stage 1 of the card: the pure part only, with
// no Three.js and no DOM. It turns a stroke into the polylines, the head shapes and the dot a Line2 layer draws on the
// pin's plane, in the plane's own mm; the scene part (Line2 polylines in the pin part's scene group, the one pass over the
// parts from drawing-look.js (AD1), the model's clipping planes except on a Cut surface pin, the angle fade) is added on the wave 5
// head, where it meets main.js.
//
// Widths and heads are screen-constant (R3-3A, B3): a head's size is px, so it takes `unitsPerPx` (plane mm per CSS px at
// the head, from the camera) and is rebuilt when the zoom changes; the body of a stroke never depends on the zoom, so a
// recolour or a re-width swaps its material and keeps its geometry.

import {drawingsClip, drawOrder, normalizePlane, planeToPoint, rayToPlane, strokeOpacity, viewAngleDeg} from './drawings.js';
import {createDrawingMaterials, filledCut, headSize, strokeLook} from './drawing-look.js';

export const ELLIPSE_SEGMENTS = 64;
// A cloud's scallops are about 16 px long (B1); each is a half circle drawn with this many segments.
export const SCALLOP_PX = 16;
export const SCALLOP_SEGMENTS = 8;

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const finite2 = value => Array.isArray(value) && value.length >= 2 && isNumber(value[0]) && isNumber(value[1]);

// The box two corners span, as [u0, v0, u1, v1] with u0 <= u1 and v0 <= v1.
export function boxOf([a, b]) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

export function ellipsePoints([a, b], segments = ELLIPSE_SEGMENTS) {
  const [u0, v0, u1, v1] = boxOf([a, b]);
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, ru = (u1 - u0) / 2, rv = (v1 - v0) / 2;
  return Array.from({length: segments + 1}, (_, k) => {
    const angle = k / segments * 2 * Math.PI;
    return [cu + ru * Math.cos(angle), cv + rv * Math.sin(angle)];
  });
}

// A cloud: the box's four edges as outward half-circle scallops, each about `scallop` long (plane mm; the caller passes
// SCALLOP_PX times the plane's mm per px when the stroke is built), at least one per edge.
export function cloudPoints([a, b], scallop, segments = SCALLOP_SEGMENTS) {
  const [u0, v0, u1, v1] = boxOf([a, b]);
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1], [u0, v0]];
  const points = [[u0, v0]];
  for (let edge = 0; edge < 4; edge++) {
    const p = corners[edge], q = corners[edge + 1];
    const du = q[0] - p[0], dv = q[1] - p[1], length = Math.hypot(du, dv);
    if (!length) continue;
    const count = Math.max(1, Math.round(length / (scallop > 0 ? scallop : length)));
    const tu = du / length, tv = dv / length;
    // Outward: away from the box's centre.
    let nu = -tv, nv = tu;
    const mu = (p[0] + q[0]) / 2, mv = (p[1] + q[1]) / 2;
    if ((mu - cu) * nu + (mv - cv) * nv < 0) { nu = -nu; nv = -nv; }
    const chord = length / count, radius = chord / 2;
    for (let k = 0; k < count; k++) {
      const cx = p[0] + tu * (k + 0.5) * chord, cy = p[1] + tv * (k + 0.5) * chord;
      for (let s = 1; s <= segments; s++) {
        const angle = Math.PI * s / segments;
        points.push([cx - tu * radius * Math.cos(angle) + nu * radius * Math.sin(angle), cy - tv * radius * Math.cos(angle) + nv * radius * Math.sin(angle)]);
      }
    }
  }
  return points;
}

// An arrow's line and heads. `unitsPerPx`: plane mm per CSS px. A filled head shortens the line at its end (both ends
// with Both ends) by 0.8 of the head, never past the line's middle. Returns {shaft: [a, b], heads: [{kind, tip, dir, size}]}
// with `dir` the unit direction the head points and `size` its length in plane mm.
export function arrowParts([a, b], {head = 'open', both = false, width = 3, unitsPerPx = 1} = {}) {
  const du = b[0] - a[0], dv = b[1] - a[1], length = Math.hypot(du, dv);
  if (!length || head === 'none') return {shaft: [[...a], [...b]], heads: []};
  const dir = [du / length, dv / length], back = [0 - dir[0], 0 - dir[1]];
  const size = headSize(width) * unitsPerPx;
  const heads = [{kind: head, tip: [...b], dir, size}];
  if (both) heads.push({kind: head, tip: [...a], dir: back, size});
  if (head !== 'filled') return {shaft: [[...a], [...b]], heads};
  const cut = Math.min(filledCut(width) * unitsPerPx, length / (both ? 2 : 1) * 0.999);
  const end = [b[0] - dir[0] * cut, b[1] - dir[1] * cut];
  const start = both ? [a[0] + dir[0] * cut, a[1] + dir[1] * cut] : [...a];
  return {shaft: [start, end], heads};
}

// One head's shape, in plane mm: {lines, fill, dot}. Open: a chevron (base, tip, base); filled: a triangle to fill; dot:
// a disc of a third of the size at the tip; bar: a line across the tip. The half width is half the size (B3's drawing).
export function headShape({kind, tip, dir, size}) {
  const px = -dir[1] * size / 2, py = dir[0] * size / 2;
  const base = [tip[0] - dir[0] * size, tip[1] - dir[1] * size];
  if (kind === 'open') return {lines: [[[base[0] + px, base[1] + py], [...tip], [base[0] - px, base[1] - py]]], fill: null, dot: null};
  if (kind === 'filled') return {lines: [], fill: [[base[0] + px, base[1] + py], [...tip], [base[0] - px, base[1] - py]], dot: null};
  if (kind === 'dot') return {lines: [], fill: null, dot: {centre: [...tip], radius: size / 3}};
  if (kind === 'bar') return {lines: [[[tip[0] + px, tip[1] + py], [tip[0] - px, tip[1] - py]]], fill: null, dot: null};
  return {lines: [], fill: null, dot: null};
}

// A stroke's body as polylines in plane mm (the part that never depends on the zoom, except a cloud's scallop count and an
// arrow's filled cut, which take `unitsPerPx`): pen and highlighter their points; line, dashed line and arrow their two
// ends (an arrow's shaft per arrowParts); box a closed rectangle; circle the ellipse in the box; cloud its scallops.
export function strokePolylines(stroke, {unitsPerPx = 1} = {}) {
  const points = (stroke?.points || []).filter(finite2);
  if (points.length < 2) return [];
  const ends = [points[0], points[points.length - 1]];
  switch (stroke.tool) {
    case 'pen':
    case 'high': return [points.map(point => [point[0], point[1]])];
    case 'box': { const [u0, v0, u1, v1] = boxOf(ends); return [[[u0, v0], [u1, v0], [u1, v1], [u0, v1], [u0, v0]]]; }
    case 'circle': return [ellipsePoints(ends)];
    case 'cloud': return [cloudPoints(ends, SCALLOP_PX * unitsPerPx)];
    case 'arrow': return [arrowParts(ends, {head: stroke.head, both: stroke.both, width: stroke.width, unitsPerPx}).shaft];
    default: return [ends.map(point => [...point])];
  }
}

// An arrow stroke's head shapes (none for any other tool).
export function strokeHeads(stroke, {unitsPerPx = 1} = {}) {
  if (stroke?.tool !== 'arrow' || (stroke.points || []).length < 2) return [];
  const ends = [stroke.points[0], stroke.points[stroke.points.length - 1]];
  return arrowParts(ends, {head: stroke.head, both: stroke.both, width: stroke.width, unitsPerPx}).heads.map(headShape);
}

// A polyline in plane mm to the part frame's flat [x, y, z, ...] positions (what LineGeometry.setPositions takes).
export function planePositions(plane, polyline) {
  const clean = normalizePlane(plane);
  if (!clean) return [];
  return polyline.flatMap(uv => planeToPoint(clean, uv) || []);
}

// The screen projector a stroke's hit tests take: plane mm to CSS px through `toScreen(partFramePoint)`.
export const planeProjector = (plane, toScreen) => uv => {
  const point = planeToPoint(plane, uv);
  return point ? toScreen(point) : null;
};
// And its inverse: CSS px to plane mm through `rayAt(screen)` = {origin, direction} in the part frame.
export const planeUnprojector = (plane, rayAt) => screen => {
  const ray = rayAt(screen);
  return ray ? rayToPlane(plane, ray.origin, ray.direction) : null;
};

// Plane mm per CSS px at a plane point: the screen distance between the point and one mm along the plane's right.
export function unitsPerPxAt(plane, uv, toScreen) {
  const project = planeProjector(plane, toScreen);
  const a = project(uv), b = project([uv[0] + 1, uv[1]]);
  if (!finite2(a) || !finite2(b)) return null;
  const px = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return px > 1e-9 ? 1 / px : null;
}

// The clipping planes a pin's strokes take: the model's, except on a Cut surface pin (MX2), whose plane lies on the cut.
export const strokeClipping = (pin, modelPlanes = []) => drawingsClip(pin) ? modelPlanes : [];

// ---------------------------------------------------------------------------------------------------------------------
// The mount (Three.js): strokes in the scene
// ---------------------------------------------------------------------------------------------------------------------
// One group per pin with a drawing to show, at its part's explode offset (the part frame's origin in the scene), so an
// exploded part carries its drawing as it carries the pin's head. The groups sit in the lab's own scene group, not in the
// viewer's part groups, so the viewer's alpha, visibility and picking walks never touch a stroke; the offset is set on
// every sync, which runs on each explode change. Each stroke draws once (drawing-look.js PASSES, AD1), with the depth test
// off, at full strength (the highlighter at its 40%), over the parts in front of it; B5's 50% behind pass is gone for
// drawings. The fat lines are the viewer's
// own LineSegments2 with a clone of the edge material, screen-constant (px), as the Measure lines. Heads and dots are small
// meshes on the plane. Clipping: the model's section planes, read from the edge material just before each draw, except a
// Cut surface pin's strokes (strokeClipping). A recolour or re-width takes another cached material; a stroke's geometry is
// built again only when its points, tool or arrow style change, or, for the zoom-dependent parts (heads, a cloud's
// scallops, a dashed line's dashes), when the zoom moves by more than ZOOM_REBUILD.
//
// One strength along a stroke (AD1): a fat line is one quad per segment with round ends, so a translucent stroke (the
// highlighter's 40%, a faded drawing, the selection outline) would blend twice where its segments meet and read darker at
// every joint of a freehand stroke. A translucent look therefore draws each pixel once: its material passes the stencil
// only where the stencil is not yet the stroke's own ref and writes that ref (STENCIL_ONCE: not-equal, replace). Each
// stroke takes its own ref (1 to 255) for the frame, shared by all its objects (body, head lines, fill), and the Select
// outline takes one of its own; the ref is set on the shared material in each object's onBeforeRender, which three reads
// when it draws. So a stroke's parts blend once in any draw order, and another translucent stroke over it has another
// ref and blends over it in full. The stencil is cleared once per frame, before the first translucent stroke (the
// viewer's clipping caps use it in the opaque pass, which is done by then, and may leave values behind), and again only
// when the 255 refs run out in a frame (createStencilRefs). A look at full strength needs none of this.

export const ZOOM_REBUILD = 0.03;
// Draw order: the selection outline under the stroke, the highlighter under the other strokes; above the model's own
// lines and the lab's highlights (1000 to 1002), under the pins and callouts (HTML over the canvas).
export const RENDER_ORDER = Object.freeze({outline: 1003, high: 1004, stroke: 1005});
export const SELECT_OUTLINE = Object.freeze({extra: 6, opacity: 0.35});

const zoomDependent = stroke => stroke.tool === 'arrow' || stroke.tool === 'cloud' || stroke.tool === 'dash';
// three.js's NotEqualStencilFunc, ReplaceStencilOp and KeepStencilOp (the constants' values, when THREE is not at hand).
export const STENCIL_ONCE = Object.freeze({ref: 1, refs: 255, func: 517, pass: 7681, keep: 7680});
// The stencil settings of a look: each pixel once for a translucent look (AD1), none at full strength.
export function stencilOnce(material, look, three = null) {
  const once = look.opacity < 1;
  material.stencilWrite = once;
  if (!once) return material;
  material.stencilRef = STENCIL_ONCE.ref;
  material.stencilFuncMask = 0xff;
  material.stencilWriteMask = 0xff;
  material.stencilFunc = three?.NotEqualStencilFunc ?? STENCIL_ONCE.func;
  material.stencilZPass = three?.ReplaceStencilOp ?? STENCIL_ONCE.pass;
  material.stencilZFail = three?.ReplaceStencilOp ?? STENCIL_ONCE.pass;
  material.stencilFail = three?.KeepStencilOp ?? STENCIL_ONCE.keep;
  return material;
}

// Per-frame stencil refs for translucent strokes (AD1 review, Minor 1 and 2). `refFor(owner, renderer)` gives the owner (a
// stroke, or a stroke's outline) its ref for this frame: the first call in a frame (renderer.info.render.frame) clears
// the stencil and starts again at 1; an owner keeps its ref for the rest of the frame; when 255 refs are used the stencil
// is cleared again and the refs start over (an owner whose parts straddle that wrap may blend once more where they meet).
export function createStencilRefs({refs = STENCIL_ONCE.refs} = {}) {
  const state = {frame: undefined, epoch: 0, next: 0, clears: 0};
  const clear = renderer => { state.epoch++; state.next = 0; state.clears++; renderer?.clearStencil?.(); };
  return {
    refFor(owner, renderer) {
      const frame = renderer?.info?.render?.frame;
      if (frame !== state.frame) { state.frame = frame; clear(renderer); }
      if (owner.epoch !== state.epoch) {
        if (state.next >= refs) clear(renderer);
        owner.epoch = state.epoch;
        owner.ref = ++state.next;
      }
      return owner.ref;
    },
    get clears() { return state.clears; },
  };
}

export function createDrawingLayer(viewer, {partOffset = () => [0, 0, 0], accent = () => '#00c4b3'} = {}) {
  const THREE = () => globalThis.window?.THREE || null;
  const sourceEdges = () => Object.values(viewer.ready ? viewer.nestedGroup?.groups || {} : {}).find(item => item?.edges?.geometry?.constructor && item.edges.material?.clone)?.edges || null;
  let root = null;
  const pins = new Map(); // pinId → {group, strokes: Map(strokeId → record)}
  const stencilRefs = createStencilRefs();
  let live = null; // the stroke being drawn: {pinId, record}
  let lastItems = [];
  let lastSelected = null;
  const fillCache = new Map();
  const makeLine = clip => look => {
    const edges = sourceEdges();
    if (!edges) return null;
    const material = edges.material.clone();
    material.color?.set?.(look.colour);
    material.linewidth = look.width;
    material.vertexColors = false;
    material.dashed = look.dashed;
    if (look.dashed) { material.dashSize = look.dashSize; material.gapSize = look.gapSize; material.dashScale = 1; }
    material.transparent = true;
    material.opacity = look.opacity;
    material.visible = true;
    material.depthTest = look.depthTest;
    material.depthWrite = false;
    // Pulled toward the camera so a stroke lying on a face does not flicker into it.
    material.polygonOffset = true;
    material.polygonOffsetFactor = -8;
    material.polygonOffsetUnits = -48;
    material.clippingPlanes = [];
    stencilOnce(material, look, THREE());
    material.userData = {...material.userData, labDrawing: {clip}};
    material.needsUpdate = true;
    return material;
  };
  const lines = {clip: createDrawingMaterials(makeLine(true)), free: createDrawingMaterials(makeLine(false))};
  function fillMaterial(three, look, clip) {
    const key = `${look.colour}|${look.opacity}|${clip}`;
    if (!fillCache.has(key)) {
      fillCache.set(key, stencilOnce(new three.MeshBasicMaterial({color: new three.Color(look.colour), transparent: true, opacity: look.opacity, depthTest: look.depthTest,
        depthWrite: false, side: three.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -12, toneMapped: false}), look, three));
    }
    return fillCache.get(key);
  }

  // The lab's group in the viewer's current scene (a new model makes a new scene: the group moves to it).
  function host() {
    const three = THREE();
    const scene = viewer.ready ? viewer.rendered?.scene : null;
    if (!three || !scene) return null;
    if (root) { if (root.parent !== scene) scene.add(root); return root; }
    root = new three.Group();
    root.name = 'LabDrawings';
    scene.add(root);
    return root;
  }

  // The camera's facts for this pass: the direction to the viewer at a point, and plane mm per px at a point.
  function viewFacts() {
    const three = THREE();
    const camera = viewer.ready ? viewer.camera?.getCamera?.() : null;
    const canvas = viewer.ready ? viewer.getCanvas?.() : null;
    if (!three || !camera || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const vector = new three.Vector3();
    const toScreen = point => {
      vector.set(point[0], point[1], point[2]).project(camera);
      if (!Number.isFinite(vector.x) || vector.z < -1 || vector.z > 1) return null;
      return [(vector.x + 1) * rect.width / 2, (1 - vector.y) * rect.height / 2];
    };
    const forward = camera.getWorldDirection(new three.Vector3()).toArray();
    const position = camera.position.toArray();
    const towardViewer = point => camera.isOrthographicCamera ? forward.map(value => -value) : position.map((value, index) => value - point[index]);
    return {toScreen, towardViewer};
  }

  function planeWorld(plane, offset) {
    return {origin: {x: plane.origin.x + offset[0], y: plane.origin.y + offset[1], z: plane.origin.z + offset[2]}, normal: plane.normal, up: plane.up};
  }

  // Segment pairs for LineSegments2 from polylines in plane mm.
  function segmentPositions(plane, polylines) {
    const out = [];
    for (const polyline of polylines) {
      const points = polyline.map(uv => planeToPoint(plane, uv));
      for (let index = 1; index < points.length; index++) if (points[index - 1] && points[index]) out.push(...points[index - 1], ...points[index]);
    }
    return out;
  }

  function disposeRecord(record) {
    for (const object of record.objects) { object.parent?.remove(object); object.geometry?.dispose?.(); }
    record.objects = [];
  }

  // Build a stroke's objects: its body and heads, in its one pass (and the outline when selected).
  function build(record, {parent, unitsPerPx}) {
    const three = THREE();
    const edges = sourceEdges();
    if (!three || !edges) return false;
    const {stroke, clip} = record;
    const plane = stroke.plane;
    const cache = clip ? lines.clip : lines.free;
    const body = segmentPositions(plane, strokePolylines(stroke, {unitsPerPx}));
    const heads = strokeHeads(stroke, {unitsPerPx});
    const headLines = segmentPositions(plane, heads.flatMap(head => head.lines));
    const objects = [];
    // The stroke's stencil owner, shared by its body, head lines and fill; the outline has its own (AD1 review, Minor 1).
    const strokeOwner = {epoch: -1, ref: 0}, ringOwner = {epoch: -1, ref: 0};
    const addLine = (positions, look, order, name) => {
      if (!positions.length) return;
      const geometry = new edges.geometry.constructor();
      geometry.setPositions(positions);
      const material = cache.get(look);
      if (!material) return;
      const line = new edges.constructor(geometry, material);
      if (look.dashed) line.computeLineDistances?.();
      line.name = name;
      line.renderOrder = order;
      line.userData.pass = look.pass;
      line.userData.role = name;
      const owner = name === 'LabStrokeOutline' ? ringOwner : strokeOwner;
      line.userData.stencil = owner;
      line.onBeforeRender = renderer => {
        if (line.material.stencilWrite) line.material.stencilRef = stencilRefs.refFor(owner, renderer);
        const source = sourceEdges()?.material;
        if (!source) return;
        if (line.material.resolution && source.resolution) line.material.resolution.copy(source.resolution);
        line.material.clippingPlanes = clip ? source.clippingPlanes || [] : [];
        line.material.clipIntersection = clip ? source.clipIntersection : false;
        // Dashes are px on screen (2.4w on, 2w off): the distances are plane mm, so they scale by px per mm now.
        if (line.material.dashed) { line.material.dashScale = 1 / (record.unitsPerPx || 1); line.material.uniformsNeedUpdate = true; }
      };
      parent.add(line);
      objects.push(line);
    };
    const addFill = (triangles, look, order, name) => {
      if (!triangles.length) return;
      const geometry = new three.BufferGeometry();
      geometry.setAttribute('position', new three.Float32BufferAttribute(triangles, 3));
      const mesh = new three.Mesh(geometry, fillMaterial(three, look, clip));
      mesh.name = name;
      mesh.renderOrder = order;
      mesh.userData.pass = look.pass;
      mesh.userData.role = name;
      mesh.userData.stencil = strokeOwner;
      mesh.onBeforeRender = renderer => {
        if (mesh.material.stencilWrite) mesh.material.stencilRef = stencilRefs.refFor(strokeOwner, renderer);
        const source = sourceEdges()?.material;
        mesh.material.clippingPlanes = clip && source ? source.clippingPlanes || [] : [];
      };
      parent.add(mesh);
      objects.push(mesh);
    };
    const high = stroke.tool === 'high';
    const look = strokeLook(stroke, {opacity: record.opacity});
    const order = high ? RENDER_ORDER.high : RENDER_ORDER.stroke;
    addLine(body, look, order, 'LabStroke');
    if (headLines.length) addLine(headLines, {...look, dashed: false, dashSize: 0, gapSize: 0}, order, 'LabStrokeHead');
    const triangles = [];
    for (const head of heads) {
      if (head.fill) triangles.push(...head.fill.flatMap(uv => planeToPoint(plane, uv)));
      if (head.dot) {
        const {centre, radius} = head.dot, steps = 16;
        for (let k = 0; k < steps; k++) {
          const a = k / steps * 2 * Math.PI, b = (k + 1) / steps * 2 * Math.PI;
          triangles.push(...planeToPoint(plane, centre), ...planeToPoint(plane, [centre[0] + radius * Math.cos(a), centre[1] + radius * Math.sin(a)]),
            ...planeToPoint(plane, [centre[0] + radius * Math.cos(b), centre[1] + radius * Math.sin(b)]));
        }
      }
    }
    addFill(triangles, look, order, 'LabStrokeFill');
    if (record.selected) {
      const ring = {...strokeLook(stroke, {opacity: 1}), colour: String(accent() || '#00c4b3').toLowerCase(), opacity: SELECT_OUTLINE.opacity, dashed: false, dashSize: 0, gapSize: 0};
      ring.width += SELECT_OUTLINE.extra;
      addLine(body, ring, RENDER_ORDER.outline, 'LabStrokeOutline');
    }
    record.objects = objects;
    record.builtAt = unitsPerPx;
    return true;
  }

  // Swap a stroke's materials for a new opacity (the edge-on gate or the drawing's fade), keeping its geometry.
  function retint(record) {
    const three = THREE();
    const cache = record.clip ? lines.clip : lines.free;
    for (const object of record.objects) {
      if (object.userData.role === 'LabStrokeOutline') continue;
      const look = strokeLook(record.stroke, {opacity: record.opacity});
      if (object.userData.role === 'LabStrokeFill') object.material = fillMaterial(three, look, record.clip);
      else object.material = cache.get(object.userData.role === 'LabStrokeHead' ? {...look, dashed: false, dashSize: 0, gapSize: 0} : look) || object.material;
    }
  }

  const keyOf = stroke => JSON.stringify([stroke.tool, stroke.points, stroke.head, stroke.both, stroke.plane, stroke.colour, stroke.width]);

  function syncPin(item, facts, parent) {
    const offset = partOffset(item.partId) || [0, 0, 0];
    parent.position.set(offset[0], offset[1], offset[2]);
    parent.visible = item.opacity > 0;
    let entry = pins.get(item.pinId);
    const wanted = new Set();
    let changed = false;
    for (const stroke of drawOrder(item.strokes)) {
      wanted.add(stroke.id);
      const world = planeWorld(stroke.plane, offset);
      const angle = facts ? viewAngleDeg(world, facts.towardViewer([world.origin.x, world.origin.y, world.origin.z])) : 0;
      const opacity = strokeOpacity(item.opacity, angle);
      const origin = stroke.points[0] || [0, 0];
      const unitsPerPx = facts ? unitsPerPxAt(world, origin, facts.toScreen) || 1 : 1;
      const selected = stroke.id === item.selectedId;
      let record = entry.strokes.get(stroke.id);
      // The same stroke object as last time has the same key (review Minor 4: no JSON per stroke per frame).
      const key = record && record.stroke === stroke ? record.key : keyOf(stroke);
      const rezoom = record && zoomDependent(stroke) && Math.abs(unitsPerPx / (record.builtAt || unitsPerPx) - 1) > ZOOM_REBUILD;
      if (!record || record.stale || record.key !== key || record.clip !== item.clip || record.selected !== selected || rezoom) {
        if (record) disposeRecord(record);
        record = {stroke, key, clip: item.clip, opacity, selected, unitsPerPx, objects: []};
        if (!build(record, {parent, unitsPerPx})) { entry.strokes.delete(stroke.id); continue; }
        entry.strokes.set(stroke.id, record);
        changed = true;
      } else if (record.opacity !== opacity) {
        record.opacity = opacity;
        retint(record);
        changed = true;
      }
      record.stroke = stroke;
      record.unitsPerPx = unitsPerPx;
      for (const object of record.objects) object.visible = opacity > 0;
    }
    for (const [id, record] of entry.strokes) if (!wanted.has(id)) { disposeRecord(record); entry.strokes.delete(id); changed = true; }
    return changed;
  }

  // Draw exactly these pins' strokes. items: [{pinId, partId, clip, opacity, strokes, selectedId}]; `live`: the stroke being
  // drawn, {pinId, partId, clip, stroke} or null. Returns whether anything changed (the caller renders).
  function sync(items = [], {live: liveStroke = null} = {}) {
    lastItems = items;
    const parentRoot = host();
    const three = THREE();
    if (!parentRoot || !three) return false;
    const facts = viewFacts();
    let changed = false;
    const wanted = new Set();
    for (const item of items) {
      wanted.add(item.pinId);
      if (!pins.has(item.pinId)) {
        const group = new three.Group();
        group.name = `LabDrawing:${item.pinId}`;
        parentRoot.add(group);
        pins.set(item.pinId, {group, strokes: new Map()});
        changed = true;
      }
      if (syncPin(item, facts, pins.get(item.pinId).group)) changed = true;
    }
    for (const [pinId, entry] of pins) {
      if (wanted.has(pinId)) continue;
      for (const record of entry.strokes.values()) disposeRecord(record);
      entry.group.parent?.remove(entry.group);
      pins.delete(pinId);
      changed = true;
    }
    changed = syncLive(liveStroke, facts, parentRoot, three) || changed;
    return changed;
  }

  function syncLive(next, facts, parentRoot, three) {
    if (!next) {
      if (!live) return false;
      disposeRecord(live.record);
      live.group.parent?.remove(live.group);
      live = null;
      return true;
    }
    if (!live) {
      const group = new three.Group();
      group.name = 'LabDrawingLive';
      parentRoot.add(group);
      live = {group, record: {objects: []}};
    }
    live.next = next;
    const offset = partOffset(next.partId) || [0, 0, 0];
    live.group.position.set(offset[0], offset[1], offset[2]);
    const key = keyOf(next.stroke);
    if (live.record.key === key) return false;
    disposeRecord(live.record);
    const world = planeWorld(next.stroke.plane, offset);
    const unitsPerPx = facts ? unitsPerPxAt(world, next.stroke.points[0] || [0, 0], facts.toScreen) || 1 : 1;
    live.record = {stroke: next.stroke, key, clip: next.clip, opacity: 1, selected: false, unitsPerPx, objects: []};
    build(live.record, {parent: live.group, unitsPerPx});
    return true;
  }

  return {
    sync,
    // A theme switch: the inks are the same in both themes, so only the selection outline's accent changes.
    themeChanged() {
      let changed = false;
      // Marked stale, not re-keyed: the key is reused for the same stroke object (AN1-GT1 review2, Minor 1).
      for (const entry of pins.values()) for (const record of entry.strokes.values()) if (record.selected) { record.stale = true; changed = true; }
      return changed ? sync(lastItems) : false;
    },
    clear() {
      for (const entry of pins.values()) { for (const record of entry.strokes.values()) disposeRecord(record); entry.group.parent?.remove(entry.group); }
      pins.clear();
      if (live) { disposeRecord(live.record); live.group.parent?.remove(live.group); live = null; }
      lines.clip.dispose();
      lines.free.dispose();
      for (const material of fillCache.values()) material.dispose?.();
      fillCache.clear();
      root?.parent?.remove(root);
      root = null;
      lastItems = [];
    },
    // For the live checks: each pin's group and each stroke's objects, passes, opacity and clipping.
    debug() {
      return [...pins.entries()].map(([pinId, entry]) => ({pinId, visible: entry.group.visible, position: entry.group.position.toArray(),
        strokes: [...entry.strokes.values()].map(record => ({id: record.stroke.id, tool: record.stroke.tool, opacity: record.opacity, clip: record.clip, selected: record.selected,
          objects: record.objects.map(object => ({name: object.name, pass: object.userData.pass, visible: object.visible, order: object.renderOrder,
            colour: object.material?.color?.getHexString?.() ?? null, width: object.material?.linewidth ?? null, opacity: object.material?.opacity ?? null,
            depthTest: object.material?.depthTest ?? null, dashed: Boolean(object.material?.dashed), clipping: object.material?.clippingPlanes?.length ?? 0,
            once: Boolean(object.material?.stencilWrite), ref: object.material?.stencilWrite ? object.userData.stencil?.ref ?? null : null}))}))}));
    },
    get materialCount() { return lines.clip.size + lines.free.size + fillCache.size; },
    // Stencil clears so far (once per frame with a translucent stroke, and at each 255-ref wrap).
    get stencilClears() { return stencilRefs.clears; },
    get strokeCount() { let count = 0; for (const entry of pins.values()) count += entry.strokes.size; return count; },
  };
}
