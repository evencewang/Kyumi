// Card UI1 item B2 (DECISIONS 28 Sep 2026: Jimmy picked B2 from the UI1 boards; "Lab menus approved"): a vertex's mark is a
// small dot, 8 px across in a 1.5 px white rim (mark-shapes.js LIT_VERTEX), in place of H1's 13 px rounded square:
//   - chosen: bright teal (a resting selection, an opened pin's vertex); picked in Measure: middle teal;
//   - hovered: the hover orange of the theme, in place of the viewer's own small hover point. A hover that snaps
//     (Measure, Place Pin) keeps its hollow snap square instead, and a vertex already lit keeps its own dot.
// Pure helpers; main.js places the dots (placeSelectionMarks, placeVertexHoverMark).
import {LIT_VERTEX} from './mark-shapes.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const VERTEX_DOT_ROLES = Object.freeze(['selected', 'measure', 'hover']);

// One dot at (x, y) in the host's pixels; `role` picks its colour (style.css .lit-vertex[data-role]).
export function vertexDot(doc, {x, y, role = 'selected'}) {
  const dot = doc.createElementNS(SVG_NS, 'circle');
  dot.setAttribute('class', 'lit-vertex');
  dot.setAttribute('data-role', VERTEX_DOT_ROLES.includes(role) ? role : 'selected');
  dot.setAttribute('cx', String(x));
  dot.setAttribute('cy', String(y));
  dot.setAttribute('r', String(LIT_VERTEX.radius));
  return dot;
}

// The vertex the hover dot marks, or null: a hovered vertex that shows no snap mark and is not already lit. `key(ref)` is
// the topology path (topology-feedback.js topologyPath). Review m5: none while a Select Other or History preview owns the
// hover layer (`preview`), and none for a hover from another load (`generation`, the current payload's).
export function hoverDotVertex(target, litRefs = [], key = ref => JSON.stringify(ref), {preview = false, generation} = {}) {
  const entity = target?.kind === 'entity' && !target.showMark && !preview ? target.entity : null;
  if (entity?.kind !== 'vertex') return null;
  if (generation !== undefined && entity.generation !== generation) return null;
  const path = key(entity);
  return litRefs.some(ref => ref?.kind === 'vertex' && key(ref) === path) ? null : entity;
}

// Whether a two-pick measurement's end `index` sits on a picked vertex, whose dot (middle teal) marks it: that end draws no
// end dot of its own, which would all but cover the 8 px dot (MX3d review note: nor its line colour over the teal). The
// dot draws above the Measure lines (style.css .selection-marks, review m2).
// Review m1: whether a vertex's dot is drawn: it is in the lit list of this load (`generation`) and its part is shown. The
// same list and filters placeSelectionMarks uses, less the screen.
export function vertexDotDrawn(ref, litRefs = [], key = r => JSON.stringify(r), {generation, isShown = () => true} = {}) {
  if (ref?.kind !== 'vertex' || !isShown(ref.partId)) return false;
  const path = key(ref);
  return litRefs.some(entity => entity?.kind === 'vertex' && entity.generation === generation && key(entity) === path);
}

// Review m1: `shown(ref)` says whether that vertex's dot is really drawn (main.js vertexDotShown); an end whose vertex has
// no dot (a see-through part it cannot pick, a hidden part) keeps its end dot.
export function endOnLitVertex(refs = [], index = 0, shown = () => false) {
  return refs.length === 2 && refs[index]?.kind === 'vertex' && Boolean(shown(refs[index]));
}

// The ids the viewer's own hover flag lights (L2 correction V3; UI1): none for an edge (the lab's hover line) or a vertex
// (the lab's hover dot, or the snap square).
export function nativeHoverIds(target) {
  const kind = target?.kind === 'entity' ? target.entity?.kind : null;
  if (kind === 'edge' || kind === 'vertex') return [];
  return target?.ids || [];
}
