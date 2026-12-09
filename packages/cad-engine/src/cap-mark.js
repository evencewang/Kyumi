// The refused cap (card L2; Claude Design turn 4 frames 1B-d and 1D-b's cutRefuse, cad-kit.js `zig()`; 3M-a `x-mark-*`):
// while the pointer is on a cut surface that cannot be picked now (cap-test.js; card MX2: everywhere but Measure and Place
// Pin on an assembled model with the service's section profiles), its outline takes an ink zigzag rim,
// 1.6 px ink in a 4.5 px white halo, amplitude 2.6 px every 6 px. No Critical red and no teal: it only says "not this".
// Pure: no Three.js and no DOM.

import {capPointVisible, enabledCutPlanes} from './cap-test.js';

export const CAP_ZIGZAG = Object.freeze({amplitude: 2.6, step: 6, ink: 1.6, halo: 4.5});

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The cap's outline on plane `key`: where the part's closed mesh crosses the plane, kept only where the cap is drawn
// (the other planes keep it), chained into polylines. `part` is {positions, triangles, offset} as in cap-test.js; the
// points come back in world coordinates.
export function capOutline(part, key, section) {
  const plane = enabledCutPlanes(section).find(item => item.key === key);
  const positions = part?.positions, triangles = part?.triangles;
  if (!plane || !positions || !triangles) return [];
  const offset = part.offset || [0, 0, 0];
  const origin = plane.point.map((value, index) => value - offset[index]);
  const vertex = index => [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
  const segments = [];
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const corners = [vertex(triangles[t]), vertex(triangles[t + 1]), vertex(triangles[t + 2])];
    const side = corners.map(corner => dot(plane.normal, corner.map((value, index) => value - origin[index])));
    const crossings = [];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3, a = side[i], b = side[j];
      if ((a > 0 && b < 0) || (a < 0 && b > 0)) {
        const s = a / (a - b);
        crossings.push(corners[i].map((value, index) => value + (corners[j][index] - value) * s));
      } else if (a === 0 && b !== 0) crossings.push(corners[i]);
    }
    if (crossings.length !== 2) continue;
    const world = crossings.map(point => point.map((value, index) => value + offset[index]));
    const middle = world[0].map((value, index) => (value + world[1][index]) / 2);
    if (!capPointVisible(middle, key, section)) continue;
    segments.push(world);
  }
  return chainSegments(segments);
}

// Join segments that share ends into polylines (closed loops come back with their first point repeated at the end).
export function chainSegments(segments) {
  const keyOf = point => point.map(value => Math.round(value * 1e4)).join(',');
  const byEnd = new Map();
  segments.forEach((segment, index) => {
    for (const end of [0, 1]) {
      const key = keyOf(segment[end]);
      if (!byEnd.has(key)) byEnd.set(key, []);
      byEnd.get(key).push(index);
    }
  });
  const used = new Uint8Array(segments.length);
  const next = (point, from) => (byEnd.get(keyOf(point)) || []).find(index => index !== from && !used[index]);
  const lines = [];
  for (let start = 0; start < segments.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    const line = [segments[start][0], segments[start][1]];
    for (const forward of [true, false]) {
      let current = start;
      for (;;) {
        const tip = forward ? line.at(-1) : line[0];
        const found = next(tip, current);
        if (found === undefined) break;
        used[found] = 1;
        const [a, b] = segments[found];
        const other = keyOf(a) === keyOf(tip) ? b : a;
        if (forward) line.push(other); else line.unshift(other);
        current = found;
      }
    }
    lines.push(line);
  }
  return lines;
}

// A zigzag along a screen polyline: points every `step` px along it, pushed alternately `amplitude` px to either side.
// Null for a line shorter than two steps. `points` are {x, y}.
export function zigzagPath(points, {amplitude = CAP_ZIGZAG.amplitude, step = CAP_ZIGZAG.step} = {}) {
  const line = points.filter(point => point && Number.isFinite(point.x) && Number.isFinite(point.y));
  if (line.length < 2) return null;
  let total = 0;
  for (let i = 1; i < line.length; i++) total += Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
  if (total < step * 2) return null;
  const count = Math.round(total / step);
  const spacing = total / count;
  const out = [];
  let segment = 1, walked = 0;
  for (let n = 0; n <= count; n++) {
    const at = n * spacing;
    while (segment < line.length - 1 && walked + Math.hypot(line[segment].x - line[segment - 1].x, line[segment].y - line[segment - 1].y) < at) {
      walked += Math.hypot(line[segment].x - line[segment - 1].x, line[segment].y - line[segment - 1].y);
      segment++;
    }
    const a = line[segment - 1], b = line[segment];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const t = Math.min(1, Math.max(0, (at - walked) / length));
    const sign = n % 2 ? amplitude : -amplitude;
    out.push([a.x + (b.x - a.x) * t - (b.y - a.y) / length * sign, a.y + (b.y - a.y) * t + (b.x - a.x) / length * sign]);
  }
  return out.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
}
