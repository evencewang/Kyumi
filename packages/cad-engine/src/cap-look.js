// The look of a cut surface face or edge (card MX2; visual reference alignment-2026-09-26/chosen-designs sections 1 to 3):
// a cap face, edge and vertex use the same hover, pick and snap looks as real faces, edges and vertices (highlight-look.js).
// - a hovered cap face: the 50% bright teal wash and a bright teal 2 px outline; picked in Measure: the 40% wash and a
//   middle teal 2 px outline;
// - a hovered cap edge: orange 2 px; picked in Measure: middle teal 3 px;
// - a cap vertex shows the snap mark only, as a real one (main.js placeSnapMark).
// The shapes come from G5's section profile (cap-profile.js): the faces are triangulated from their loop rings, the lines
// are the edge polylines. Drawn in 3D with depth, so a part in front of a cap hides its wash as it hides the cap; pulled a
// little toward the camera so they sit on the stencil cap, and never clipped (the service has already trimmed each cap).
//
// `viewer` is three-cad-viewer's; THREE is its runtime (window.THREE). Items are {key, role, face?, edge?}.

import {lineLook, WASH} from './line-look.js';

export const CAP_LOOK_ROLES = Object.freeze({
  'face-hover': Object.freeze({line: 'face-hover', wash: WASH.faceHover}),
  'face-measure': Object.freeze({line: 'face-measure', wash: WASH.faceMeasure}),
  'edge-hover': Object.freeze({line: 'edge-hover', wash: 0}),
  'edge-measure': Object.freeze({line: 'edge-measure', wash: 0}),
});

// The line segments (pairs of points) a look draws: every ring of a face, closed; or an edge's polyline.
export function capLookSegments(item) {
  const segments = [];
  const add = (points, closed) => {
    for (let i = 1; i < points.length; i++) segments.push([points[i - 1], points[i]]);
    if (closed && points.length > 2) segments.push([points[points.length - 1], points[0]]);
  };
  if (item?.face) for (const ring of item.face.rings || []) add(ring, true);
  else if (Array.isArray(item?.edge?.polylineMm)) add(item.edge.polylineMm, false);
  return segments;
}

// The face's triangles as flat world positions, from its rings (outer first, then holes) through `triangulate(contour2d,
// holes2d)` (THREE.ShapeUtils.triangulateShape), which returns index triples into the contour then the holes.
// `vector(x, y)` makes the 2D points the triangulator takes (THREE.Vector2: ShapeUtils calls their equals()).
export function capFaceTriangles(face, triangulate, vector = (x, y) => ({x, y})) {
  if (!face?.basis || !Array.isArray(face.rings) || !face.rings.length || typeof triangulate !== 'function') return [];
  const outerAt = Math.max(0, (face.outer || []).indexOf(true));
  const rings = face.rings.map((ring, index) => ({ring, flat: face.rings2d[index], outer: index === outerAt}));
  const outer = rings.find(item => item.outer);
  const holes = rings.filter(item => !item.outer);
  const points = [...outer.ring, ...holes.flatMap(item => item.ring)];
  const toV = flat => flat.map(([x, y]) => vector(x, y));
  let triangles = [];
  try { triangles = triangulate(toV(outer.flat), holes.map(item => toV(item.flat))) || []; } catch { triangles = []; }
  const positions = [];
  for (const triangle of triangles) for (const index of triangle) {
    const point = points[index];
    if (!point) return [];
    positions.push(point[0], point[1], point[2]);
  }
  return positions;
}

export function createCapLook(viewer, {theme: startTheme = 'light'} = {}) {
  let theme = startTheme === 'dark' ? 'dark' : 'light';
  let drawn = new Map(); // key → {role, objects}
  let group = null;
  const materials = new Map();

  const THREE = () => globalThis.window?.THREE || null;
  const sourceEdges = () => Object.values(viewer.ready ? viewer.nestedGroup?.groups || {} : {}).find(item => item?.edges?.geometry?.constructor && item.edges.material?.clone)?.edges || null;

  function host() {
    if (group?.parent) return group;
    const three = THREE();
    const scene = viewer.ready ? viewer.rendered?.scene : null;
    if (!three || !scene) return null;
    group = new three.Group();
    group.name = 'LabCapLook';
    scene.add(group);
    return group;
  }

  function lineMaterial(look, edges) {
    const key = `line|${look.colour}|${look.width}`;
    if (!materials.has(key)) {
      const material = edges.material.clone();
      material.color?.set?.(look.colour);
      material.linewidth = look.width;
      material.vertexColors = false;
      material.dashed = false;
      material.transparent = false;
      material.opacity = 1;
      material.visible = true;
      material.depthTest = true;
      material.depthWrite = true;
      material.clippingPlanes = [];
      material.polygonOffset = true;
      material.polygonOffsetFactor = -4;
      material.polygonOffsetUnits = -12;
      material.needsUpdate = true;
      materials.set(key, material);
    }
    return materials.get(key);
  }

  function washMaterial(three, opacity) {
    const key = `wash|${opacity}`;
    if (!materials.has(key)) {
      materials.set(key, new three.MeshBasicMaterial({color: new three.Color(WASH.colour), transparent: true, opacity, depthWrite: false, depthTest: true,
        side: three.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6, toneMapped: false}));
    }
    return materials.get(key);
  }

  function build(item) {
    const three = THREE();
    const parent = host();
    const edges = sourceEdges();
    const spec = CAP_LOOK_ROLES[item.role];
    if (!three || !parent || !spec) return [];
    const objects = [];
    if (spec.wash > 0 && item.face) {
      const positions = capFaceTriangles(item.face, three.ShapeUtils?.triangulateShape?.bind(three.ShapeUtils), (x, y) => new three.Vector2(x, y));
      if (positions.length) {
        const geometry = new three.BufferGeometry();
        geometry.setAttribute('position', new three.Float32BufferAttribute(positions, 3));
        const mesh = new three.Mesh(geometry, washMaterial(three, spec.wash));
        mesh.name = 'LabCapWash';
        mesh.renderOrder = 1001;
        objects.push(mesh);
      }
    }
    const segments = capLookSegments(item);
    if (edges && segments.length) {
      const geometry = new edges.geometry.constructor();
      geometry.setPositions(segments.flat(2));
      const source = edges.material;
      const line = new edges.constructor(geometry, lineMaterial(lineLook(spec.line, {theme}), edges));
      line.name = 'LabCapLine';
      line.renderOrder = 1002;
      line.onBeforeRender = () => { if (line.material.resolution && source.resolution) line.material.resolution.copy(source.resolution); };
      objects.push(line);
    }
    for (const object of objects) parent.add(object);
    return objects;
  }

  function dispose(record) {
    for (const object of record.objects) { object.parent?.remove(object); object.geometry?.dispose?.(); }
  }

  return {
    // Draw exactly these items; returns whether anything changed (the caller renders).
    sync(items = []) {
      const wanted = new Map(items.filter(item => item?.key && CAP_LOOK_ROLES[item.role]).map(item => [`${item.key}|${item.role}`, item]));
      let changed = false;
      for (const [key, record] of drawn) if (!wanted.has(key)) { dispose(record); drawn.delete(key); changed = true; }
      for (const [key, item] of wanted) {
        if (drawn.has(key)) continue;
        // Nothing could be built yet (no viewer group): not stored, so the next sync tries again (MX2 review 9).
        const objects = build(item);
        if (!objects.length) continue;
        drawn.set(key, {role: item.role, objects});
        changed = true;
      }
      return changed;
    },
    setTheme(next) {
      const value = next === 'dark' ? 'dark' : 'light';
      if (value === theme) return false;
      theme = value;
      const records = [...drawn.entries()];
      for (const [, record] of records) dispose(record);
      drawn = new Map();
      return records.length > 0;
    },
    clear() {
      for (const record of drawn.values()) dispose(record);
      drawn = new Map();
      for (const material of materials.values()) material.dispose?.();
      materials.clear();
      group?.parent?.remove(group);
      group = null;
    },
    get keys() { return [...drawn.keys()]; },
    // For the live checks: what is drawn, and how.
    debug() {
      return [...drawn.entries()].map(([key, record]) => ({key, role: record.role, objects: record.objects.map(object => ({name: object.name,
        colour: object.material?.color?.getHexString?.() ?? null, width: object.material?.linewidth ?? null, opacity: object.material?.opacity ?? null}))}));
    },
  };
}
