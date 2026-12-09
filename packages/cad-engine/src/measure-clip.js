// Card MF1 (DECISIONS "Distance line on zoom", 27 Sep 2026): a dimension line is scene geometry. It is trimmed at the
// camera's near plane and at the view edge, never dropped because one end cannot be projected or because its tag has
// no room. These helpers are pure so the trimming can be tested without a viewer.

// How far in front of the near plane a trimmed end sits (a fraction of the near distance, at least 1e-6 world units),
// so its projection stays finite.
export const NEAR_EPSILON = 1e-3;

// A world point's depth in front of the camera (view-space -z), from the camera's matrixWorldInverse. Null when the
// camera carries no view matrix (test doubles): the caller then projects without trimming.
export function viewDepth(camera, point) {
  const e = camera?.matrixWorldInverse?.elements;
  if (!e || e.length !== 16 || !Array.isArray(point) || point.length !== 3) return null;
  const [x, y, z] = point.map(Number);
  const depth = -(e[2] * x + e[6] * y + e[10] * z + e[14]);
  return Number.isFinite(depth) ? depth : null;
}

// The smallest depth a drawn end may have: just in front of the near plane.
export function minDepthFor(camera) {
  const near = Number(camera?.near);
  if (!Number.isFinite(near)) return null;
  return near + Math.max(Math.abs(near) * NEAR_EPSILON, 1e-6);
}

// The world segment a → b trimmed to depth >= minDepth. Null when the whole segment is behind that plane. `trimmed`
// says which ends were moved (a moved end is not a real end: it has no end dot).
export function trimSegment(a, b, depthA, depthB, minDepth) {
  const inA = depthA >= minDepth, inB = depthB >= minDepth;
  if (inA && inB) return {a, b, trimmed:[false, false]};
  if (!inA && !inB) return null;
  const t = (minDepth - depthA) / (depthB - depthA);
  const cut = a.map((value, index) => value + t * (b[index] - value));
  return inA ? {a, b:cut, trimmed:[false, true]} : {a:cut, b, trimmed:[true, false]};
}

// A screen segment clipped to a rectangle (Liang-Barsky). Null when it misses the rectangle. `clipped` says which ends
// were moved.
export function clipToRect(from, to, {x, y, width, height}) {
  const dx = to.x - from.x, dy = to.y - from.y;
  let low = 0, high = 1;
  for (const [p, q] of [[-dx, from.x - x], [dx, x + width - from.x], [-dy, from.y - y], [dy, y + height - from.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > high) return null; if (t > low) low = t; }
    else { if (t < low) return null; if (t < high) high = t; }
  }
  if (low > high) return null;
  return {from:low > 0 ? {x:from.x + low * dx, y:from.y + low * dy} : from, to:high < 1 ? {x:from.x + high * dx, y:from.y + high * dy} : to, clipped:[low > 0, high < 1]};
}

// Is a screen point inside a rectangle (edges included)?
export const insideRect = (point, {x, y, width, height}) => Boolean(point) && point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;
