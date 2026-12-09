// Card AS1 item 6: Fit selection frames the selected features (faces, edges, vertices), not their whole parts, as
// SolidWorks' Zoom to Selection does. The frame is never smaller than about 10% of the owning part's bounding-box
// diagonal (the largest owner when there are several), so a vertex or a short edge never zooms in to nothing.

export const FEATURE_FRAME_MIN_FRACTION = 0.1;

const triple = (flat, index) => {
  const base = index * 3;
  if (!flat || base + 2 >= flat.length) return null;
  const point = [Number(flat[base]), Number(flat[base + 1]), Number(flat[base + 2])];
  return point.every(Number.isFinite) ? point : null;
};

// The display points of one entity of a shape, in the part's frame plus `offset` (the explode move): a face's triangle
// corners, an edge's polyline ends, a vertex's point. Empty when the shape does not hold the entity.
export function entityPoints(shape, entity, offset = [0, 0, 0]) {
  if (!shape || !entity || !Number.isInteger(entity.index) || entity.index < 0) return [];
  const shift = point => point.map((value, axis) => value + (Number(offset?.[axis]) || 0));
  const points = [];
  if (entity.kind === 'face') {
    const counts = shape.triangles_per_face, triangles = shape.triangles, vertices = shape.vertices;
    if (!counts || !triangles || !vertices || entity.index >= counts.length) return [];
    let first = 0;
    for (let face = 0; face < entity.index; face++) first += Number(counts[face]) || 0;
    const count = Number(counts[entity.index]) || 0;
    for (let t = first * 3; t < (first + count) * 3 && t < triangles.length; t++) {
      const point = triple(vertices, Number(triangles[t]));
      if (point) points.push(shift(point));
    }
  } else if (entity.kind === 'edge') {
    const counts = shape.segments_per_edge, edges = shape.edges;
    if (!counts || !edges || entity.index >= counts.length) return [];
    let first = 0;
    for (let edge = 0; edge < entity.index; edge++) first += Number(counts[edge]) || 0;
    const count = Number(counts[entity.index]) || 0;
    for (let segment = first; segment < first + count; segment++) {
      for (const end of [segment * 2, segment * 2 + 1]) {
        const point = triple(edges, end);
        if (point) points.push(shift(point));
      }
    }
  } else if (entity.kind === 'vertex') {
    const point = triple(shape.obj_vertices, entity.index);
    if (point) points.push(shift(point));
  }
  return points;
}

// The axis-aligned box of some points, or null.
export function pointsBox(points = []) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const point of points || []) for (let axis = 0; axis < 3; axis++) {
    min[axis] = Math.min(min[axis], point[axis]);
    max[axis] = Math.max(max[axis], point[axis]);
  }
  return min.every(Number.isFinite) && max.every(Number.isFinite) ? {min, max} : null;
}

export const boxDiagonal = box => box ? Math.hypot(...box.max.map((value, axis) => value - box.min[axis])) : 0;

// The box Fit selection frames for features: their own box, grown about its centre (each axis by the same amount) until
// its diagonal reaches `minFraction` of `ownerDiagonal`. Null with no points.
export function featureFrameBox(points, {ownerDiagonal = 0, minFraction = FEATURE_FRAME_MIN_FRACTION} = {}) {
  const box = pointsBox(points);
  if (!box) return null;
  const want = Math.max(0, Number(ownerDiagonal) || 0) * minFraction;
  const have = boxDiagonal(box);
  if (!(want > have)) return box;
  // Grow every axis by `pad` on each side: diagonal(pad) = |span + 2 pad| = want, solved for pad.
  const span = box.max.map((value, axis) => value - box.min[axis]);
  const sum = span.reduce((total, value) => total + value, 0);
  const squares = span.reduce((total, value) => total + value * value, 0);
  // 12 pad² + 4 sum pad + (squares - want²) = 0
  const pad = (-4 * sum + Math.sqrt(16 * sum * sum - 48 * (squares - want * want))) / 24;
  return {min: box.min.map(value => value - pad), max: box.max.map(value => value + pad)};
}
