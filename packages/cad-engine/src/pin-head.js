import {headGeometry} from './marks.js';

// The pin head as SVG (card L1): a white halo disc, the raiser's face, the severity ring and the ink outline, drawn
// from marks.js headGeometry. The same head draws on the model (pin-view.js) and, smaller, in the Comments list
// (comments-panel.js). Colours come from style.css (viewer-only locals keyed by data-severity and is-draft).

const SVG = 'http://www.w3.org/2000/svg';
const svgElement = (name, attributes = {}) => {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
};
const round = value => Math.round(value * 1000) / 1000;

// A head `size` px square around its centre (drawing units map 1:1 unless `scale` shrinks it, as in the list).
export function createPinHead({className = 'pin-head', size = 42, scale = 1} = {}) {
  const half = size / 2;
  const head = svgElement('svg', {class: className, viewBox: `${-half} ${-half} ${size} ${size}`, width: round(size * scale), height: round(size * scale), 'aria-hidden': 'true'});
  head.append(svgElement('circle', {class: 'pin-head-halo'}), svgElement('g', {class: 'pin-head-face'}), svgElement('circle', {class: 'pin-head-ring'}),
    svgElement('circle', {class: 'pin-head-outline'}));
  setHeadGeometry(head);
  return head;
}

// Radii and widths for a closed or opened head. The opened marker is scaled 1.15 by CSS; its outline and halo are drawn
// thinner here so they land at 2.4 and 2 px on screen.
export function setHeadGeometry(head, {open = false} = {}) {
  const geometry = headGeometry({open});
  const [halo, , ring, outline] = head.children;
  halo.setAttribute('r', round(geometry.haloRadius));
  ring.setAttribute('r', round(geometry.ringRadius));
  ring.setAttribute('stroke-width', round(geometry.ringWidth));
  outline.setAttribute('r', round(geometry.outlineRadius));
  outline.setAttribute('stroke-width', round(geometry.outlineWidth));
  head.dataset.open = String(Boolean(open));
  return geometry;
}

// The face: the raiser's initials on the avatar disc with the 1 px inner ring (turn 4, 1B-a). Initials only (card S1,
// DECISIONS "Six open calls" 4A): a raiser stored with a photo shows initials too. Rebuilt only when the initials change.
export function setHeadFace(head, raiser) {
  const initials = raiser?.initials || '?';
  const key = `initials:${initials}`;
  if (head._faceKey === key) return false;
  head._faceKey = key;
  const face = head.children[1];
  const {faceRadius, faceRing} = headGeometry();
  const text = svgElement('text', {class: 'pin-face-initials', x: 0, y: 0.5, 'text-anchor': 'middle', 'dominant-baseline': 'central'});
  text.textContent = initials;
  face.replaceChildren(svgElement('circle', {class: 'pin-face-ground', r: faceRadius}), text, svgElement('circle', {class: 'pin-face-ring', r: faceRing}));
  head.dataset.face = 'initials';
  return true;
}
