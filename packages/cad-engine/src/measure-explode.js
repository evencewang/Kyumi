// Card MX1: Measure while exploded (DECISIONS "New requests before the cards" 13A, "Highlights and marks: final
// alignment answers" 9A, plan review gaps 24 and 25). Pure: no Three.js and no DOM.
//
// Picks and results stay assembled: the service is asked with assembled references only, so every value is the true
// assembled value. Only drawing moves: each witness point is drawn at its assembled point plus the explode offset of
// the part it lies on, so the distance line spans the exploded witnesses and a tag rides its part.

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
const offsetOf = (partOffset, ref) => {
  const offset = ref?.partId && typeof partOffset === 'function' ? partOffset(ref.partId) : null;
  return finite3(offset) ? offset : [0, 0, 0];
};
const isZero = offset => offset.every(value => value === 0);
const shift = (point, offset) => finite3(point) ? point.map((value, index) => value + offset[index]) : point;

// Which pick each of a result's points lies on: a pair result names A's witness first and B's second. A delta's second
// point mixes A and B (A's point with one of B's coordinates), so it rides A with its first: the drawn delta keeps its
// assembled length and axis. A single pick owns all its points.
export function pointOwners(result, refs = []) {
  const points = Array.isArray(result?.points) ? result.points : [];
  if (refs.length !== 2 || result?.kind === 'delta' || /^delta_/.test(String(result?.id || ''))) return points.map(() => 0);
  return points.map((_, index) => index === 0 ? 0 : 1);
}

// The result as drawn now: its points, its pair witness and its anchor moved by their parts' explode offsets. The same
// object when nothing is exploded, so the assembled path costs nothing.
export function drawnResult(result, refs = [], partOffset = null) {
  if (!result || !refs.length) return result;
  const offsets = refs.slice(0, 2).map(ref => offsetOf(partOffset, ref));
  if (offsets.every(isZero)) return result;
  const drawn = {...result};
  if (Array.isArray(result.points)) {
    const owners = pointOwners(result, refs);
    drawn.points = result.points.map((point, index) => shift(point, offsets[owners[index]] || offsets[0]));
  }
  if (Array.isArray(result.pairWitness) && offsets.length === 2) drawn.pairWitness = result.pairWitness.map((point, index) => shift(point, offsets[index ? 1 : 0]));
  // A single pick's anchor rides its part; a pair's (the angle's synthetic midpoint) rides the middle of the two.
  if (finite3(result.anchor)) drawn.anchor = shift(result.anchor, offsets.length === 2 ? offsets[0].map((value, index) => (value + offsets[1][index]) / 2) : offsets[0]);
  return drawn;
}

// A point pick's mark: its assembled (resolved or sent) point plus its part's offset.
export function drawnPoint(point, ref, partOffset = null) {
  if (!finite3(point)) return point;
  const offset = offsetOf(partOffset, ref);
  return isZero(offset) ? point : shift(point, offset);
}

// The kept point pair's ends (checkpoint 2 defect 10): both picks points, and a two-point result.
export function keptPointPairEnds(record) {
  const refs = record?.entities || [];
  const points = record?.result?.points;
  if (refs.length !== 2 || !refs.every(ref => ref?.kind === 'point') || !Array.isArray(points) || !finite3(points[0]) || !finite3(points[1])) return null;
  return [points[0], points[1]];
}

// The Details line while exploded (13A): only a length is "distance"; an angle or an area is unchanged by the explode.
export const ASSEMBLED_LINE = 'Assembled distance';
export const assembledLine = (result, exploded) => Boolean(exploded && result && result.unit === 'mm' && Number.isFinite(result.value));
