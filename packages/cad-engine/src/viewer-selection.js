import {candidateEligible, orderCandidates} from './selection-model.js';

const DEFAULT_CAD_EDGE_WIDTH = 1;
const baseEdgeWidths = new WeakMap();

const validWidth = value => typeof value === 'number' && Number.isFinite(value) && value > 0;

function originalIndex(counts, index) {
  if (!counts || !Number.isInteger(index) || index < 0) return null;
  let cursor = 0;
  for (let i = 0; i < counts.length; i++) {
    cursor += Number(counts[i]);
    if (index < cursor) return i;
  }
  return null;
}

// `radius`: the edge and vertex reach in CSS px (6; 12 for a finger with no tool armed, card AS1).
export function collectOriginalHits({viewer, payload, clientX, clientY, visibility, section, transparentPicking = true, displayMode = 'shaded-with-edges', filter = 'auto', radius = 6}) {
  if (!viewer?.ready || !payload?.shapes?.parts) return [];
  const THREE = globalThis.window?.THREE;
  if (!THREE?.Raycaster || !THREE?.Vector3) return [];
  const canvas = viewer.getCanvas();
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return [];
  const x = clientX - rect.left, y = clientY - rect.top;
  if (x < 0 || y < 0 || x > rect.width || y > rect.height) return [];
  const camera = viewer.camera.getCamera();
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera({x: x / rect.width * 2 - 1, y: 1 - y / rect.height * 2}, camera);
  raycaster.params.Line2 = {threshold: 12}; // broad phase; projected CSS distance is checked below
  const projectedDistance = worldPoint => {
    const projected = worldPoint.clone().project(camera);
    if (projected.z < -1 || projected.z > 1) return Infinity;
    return Math.hypot((projected.x + 1) * rect.width / 2 - x, (1 - projected.y) * rect.height / 2 - y);
  };
  const hits = [];
  for (const part of payload.shapes.parts) {
    if (visibility.get(part.id) === false) continue;
    const group = viewer.nestedGroup.groups[part.id];
    if (!group) continue;
    group.updateMatrixWorld(true);
    const material = Array.isArray(group.front?.material) ? group.front.material[0] : group.front?.material;
    const opacity = Math.min(Number(group.alpha ?? 1), Number(material?.opacity ?? 1));
    const make = (kind, index, point, depth, screenDistance = 0) => ({
      entity: {generation: payload.generation, partId: part.id, kind, index},
      point, depth, screenDistance, opacity,
    });
    if (group.front && displayMode !== 'wireframe') for (const hit of raycaster.intersectObject(group.front, false)) {
      const index = originalIndex(part.shape?.triangles_per_face, hit.faceIndex);
      if (index !== null) hits.push(make('face', index, hit.point.toArray(), hit.distance));
    }
    if (group.edges) {
      const resolution = group.edges.material?.resolution;
      const pixelScale = Math.max(1, (resolution?.x || 0) / rect.width, (resolution?.y || 0) / rect.height);
      raycaster.params.Line2.threshold = Math.max(12, 2 * radius) * pixelScale;
    }
    if (group.edges) for (const hit of raycaster.intersectObject(group.edges, false)) {
      const index = originalIndex(part.shape?.segments_per_edge, hit.faceIndex);
      const pointOnEdge = hit.pointOnLine || hit.point;
      const distancePx = projectedDistance(pointOnEdge);
      if (index !== null && distancePx <= radius) hits.push(make('edge', index, pointOnEdge.toArray(), hit.distance, distancePx));
    }
    const vertices = part.shape?.obj_vertices || [];
    for (let i = 0; i + 2 < vertices.length; i += 3) {
      const world = new THREE.Vector3(vertices[i], vertices[i + 1], vertices[i + 2]).applyMatrix4(group.matrixWorld);
      const distancePx = projectedDistance(world);
      if (distancePx <= radius) hits.push(make('vertex', i / 3, world.toArray(), raycaster.ray.origin.distanceTo(world), distancePx));
    }
  }
  return orderCandidates(hits.filter(hit => candidateEligible(hit, {visibility, section, transparentPicking, displayMode, filter})));
}

// The cursor ray as plain arrays, built exactly as collectOriginalHits builds it, so a hit's `depth` is its
// distance along this ray.
export function viewportRay({viewer, clientX, clientY}) {
  if (!viewer?.ready) return null;
  const THREE = globalThis.window?.THREE;
  if (!THREE?.Raycaster) return null;
  const rect = viewer.getCanvas().getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera({x: (clientX - rect.left) / rect.width * 2 - 1, y: 1 - (clientY - rect.top) / rect.height * 2}, viewer.camera.getCamera());
  return {origin: raycaster.ray.origin.toArray(), direction: raycaster.ray.direction.toArray()};
}

export function contextComponentIds(selected, targetId, source = 'pointer') {
  if (source === 'keyboard') return [...selected];
  return targetId && !selected.includes(targetId) ? [targetId] : [...selected];
}

export function seedObjectGroupSelectionState(groups) {
  for (const group of groups) {
    if (!group?.isObjectGroup || !group.edgeMaterial) continue;
    let width = baseEdgeWidths.get(group);
    if (!validWidth(width)) {
      width = validWidth(group.originalWidth)
        ? group.originalWidth
        : !group.isSelected && validWidth(group.edgeMaterial.linewidth)
          ? group.edgeMaterial.linewidth
          : DEFAULT_CAD_EDGE_WIDTH;
      baseEdgeWidths.set(group, width);
    }
    // three-cad-viewer 5.0.7 leaves this null for groups that have both a
    // front mesh and edges, although its selection cleanup restores from it.
    group.originalWidth = width;
  }
}

export function clearSelectedObjectGroups(groups) {
  seedObjectGroupSelectionState(groups);
  for (const group of groups) {
    if (group?.isObjectGroup && group.isSelected) group.clearHighlights();
  }
}

export function setComponentOpacity(group, opacity) {
  if (!group || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) return;
  group.setOpacity?.(opacity);
  group.setTransparent?.(opacity < 1 || Number(group.alpha ?? 1) < 1);
  if (group.edgeMaterial) {
    group.edgeMaterial.opacity = opacity;
    group.edgeMaterial.transparent = opacity < 1;
    group.edgeMaterial.depthWrite = opacity >= 1;
    group.edgeMaterial.needsUpdate = true;
  }
}
