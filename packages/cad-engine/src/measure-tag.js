import {formatMeasurement} from './cad-state.js';
import {CAP_WORDS} from './snapping.js';

// The measure tag (card F4, restyled as the paper tag by card L2): the active result's tag is teal paper, a kept one
// white, both with ink type inside an ink ring and a white halo. No "·" separator anywhere.

const TAG_CAPTIONS = Object.freeze({
  length: 'Edge length',
  area: 'Face area',
  radius: 'Radius',
  diameter: 'Diameter',
  circumference: 'Circumference',
  minimum_distance: 'Distance',
  vertex_distance: 'Vertex distance',
  centre_distance: 'Centre distance',
  axis_distance: 'Axis distance',
  angle: 'Angle',
  analytic_angle: 'Angle',
  x: 'Vertex X',
  y: 'Vertex Y',
  z: 'Vertex Z',
  delta_x: 'ΔX',
  delta_y: 'ΔY',
  delta_z: 'ΔZ',
});

// A single point pick shows X, Y and Z as a vertex does (card F3); its captions name a point, not a vertex.
const POINT_CAPTIONS = Object.freeze({x: 'Point X', y: 'Point Y', z: 'Point Z'});

// The caption: the result's kind in words. An unknown result shows its own label with any separator removed.
// `point`: the result belongs to a single point pick.
export function tagCaption(result, {point = false} = {}) {
  const known = (point && POINT_CAPTIONS[result?.id]) || TAG_CAPTIONS[result?.id];
  if (known) return known;
  const text = String(result?.label || result?.id || '').replace(/\s*·\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return text || 'Result';
}

// The value line, in the chosen units and precision; a degree sign sits on its number.
export function tagValue(result, units = 'mm', precision = 'auto') {
  return formatMeasurement(result, units, precision).text.replace(/\s+°$/, '°');
}

// The paper tag (card L2; Claude Design turn 4 frame 1C-a and cad-kit.js `tag()`; turn 3 hand-off 3M-a `x-tag`; turn 3
// alignment 5 and 10, 24 September): the value on top at 15 px mono, the source underneath at 12 px, words apart by
// space, never "·" and never "±". The kind stays readable: a radius and a diameter carry R and Ø on the value, the
// coordinates and deltas their axis letter, and a kind the value cannot show (a circumference, a centre, axis or vertex
// distance) opens the source line with its name. The caption is also the tag's name for screen readers.
const VALUE_PREFIXES = Object.freeze({radius: 'R', diameter: 'Ø', x: 'X', y: 'Y', z: 'Z', delta_x: 'ΔX', delta_y: 'ΔY', delta_z: 'ΔZ'});
const SHOWN_BY_VALUE = new Set(['length', 'area', 'radius', 'diameter', 'minimum_distance', 'angle', 'analytic_angle', 'x', 'y', 'z',
  'delta_x', 'delta_y', 'delta_z']);

// Card MX3a item 4 (group 4 round 3, 4A): a single vertex or point's tag shows all three coordinates on one line, "X -15
// Y 17.5  Z 5 mm" (two spaces between the groups), each letter in its axis colour; `axes` are its x, y and z results.
// {groups: [{axis, value}], unit, text, label}; label is the screen readers' "X -15, Y 17.5, Z 5 mm".
// `local` (review m5): coordinates in the local frame read "Local X 1  Y 2  Z 3 mm".
export function tagAxes(axes, units = 'mm', precision = 'auto', {local = false} = {}) {
  const groups = axes.map((result, index) => {
    const formatted = formatMeasurement(result, units, precision);
    return {axis: 'XYZ'[index], value: formatted.unit && formatted.text.endsWith(` ${formatted.unit}`) ? formatted.text.slice(0, -formatted.unit.length - 1) : formatted.text};
  });
  const unit = formatMeasurement(axes[0], units, precision).unit || '';
  const join = separator => `${local ? 'Local ' : ''}${groups.map(group => `${group.axis} ${group.value}`).join(separator)} ${unit}`.trim();
  return {groups, unit, local, text: join('  '), label: join(', ')};
}

// The tag's value line: the value with its kind's letter or symbol in front, where the canvas gives one. `axes` (card
// MX3a item 4): a vertex's three results, read as one line.
export function tagValueLine(result, units = 'mm', precision = 'auto', {axes = null} = {}) {
  if (Array.isArray(axes) && axes.length === 3) return tagAxes(axes, units, precision).text;
  const value = tagValue(result, units, precision);
  const prefix = VALUE_PREFIXES[result?.id];
  return prefix ? `${prefix} ${value}` : value;
}

const SNAP_WORDS = Object.freeze({vertex: 'Vertex', endpoint: 'End of', centre: 'Centre of', midpoint: 'Midpoint of', 'on-edge': 'Point on', 'on-face': 'Point on'});
// A cut surface entity (card MX2) reads "Cut face 1", "Cut edge 2", "Cut vertex 3" (snapping.js CAP_WORDS).
const entityWord = entity => entity && typeof entity.kind === 'string' && Number.isInteger(entity.index) && entity.index >= 0
  ? `${CAP_WORDS[entity.kind] || `${entity.kind[0].toUpperCase()}${entity.kind.slice(1)}`} ${entity.index + 1}` : '';
const partWord = name => typeof name === 'string' && name.trim() && !name.trim().startsWith('/') ? name.trim() : 'Part';

// What a pick is called on the tag: "Edge 7", or for a point pick "Midpoint of Edge 12" ("Vertex 5" when the snap only
// repeats the entity). Empty for a whole part.
export function tagPickName(ref) {
  if (!ref) return '';
  if (ref.kind === 'point') {
    const entity = entityWord(ref.entity);
    if (!entity) return '';
    const word = SNAP_WORDS[ref.snap];
    return !word || (ref.snap === 'vertex' && ['vertex', 'cap-vertex'].includes(ref.entity?.kind)) ? entity : `${word} ${entity}`;
  }
  return ['vertex', 'edge', 'face', ...Object.keys(CAP_WORDS)].includes(ref.kind) ? entityWord(ref) : '';
}

// The source line's groups: the kind's name when the value cannot show it, the picks ("Vertex 2 to Vertex 9"), then
// the part or parts ("Bracket", "Bracket to Shaft"). `componentName(partId)` names a part.
// Card MX3b (DECISIONS "Measure card MX3" 2A, 3C, 4A, 5A): the Measure menu's Tag shows chips gate the picks
// (`pickNames`) and the parts (`partNames`), both off by default; the kind's name is never gated. With nothing to show the
// list is empty and the tag shows its value alone.
export function tagSource(result, references = [], {componentName = () => 'Part', point = false, pickNames = false, partNames = false} = {}) {
  const refs = Array.isArray(references) ? references.filter(Boolean) : [];
  const groups = [];
  if (!SHOWN_BY_VALUE.has(result?.id)) groups.push(tagCaption(result, {point}));
  const picks = pickNames ? refs.map(tagPickName).filter(Boolean) : [];
  if (picks.length) groups.push(picks.join(' to '));
  const parts = partNames ? [...new Set(refs.map(ref => partWord(componentName(ref.partId))))] : [];
  if (parts.length) groups.push(parts.join(' to '));
  return groups;
}

// The keep control: the lab pushpin, bare (turn 4 cad-kit.js `push()`): hollow means not kept, filled means kept, and
// a press on a filled one stops keeping it. A 24 px button (TURN3-REVIEW R1-30) around a 16 px pin. The one lab pushpin:
// the Measure card's Keep draws it too (card U3). Its strokes are also presentation attributes, so it draws where no
// stylesheet rule styles it; on the tag, style.css's .measure-tag-keep rules win as before.
export const pinIcon = (filled, size = 16, className = '') => `<svg${className ? ` class="${className}"` : ''} viewBox="4 0 20 30" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path d="M8 2h12M10 2v9l-4 6h16l-4-6V2${filled ? 'z' : ''}"${filled ? ' class="is-filled"' : ''} fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 17v11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`;

export const KEEP_LABELS = Object.freeze({
  keep: 'Keep on the model',
  kept: 'Kept on the model. Press to stop keeping it (it stays in History).',
});

// Builds the tag's parts once, then only changes what changed (tags are redrawn on every frame). `source` is the list
// of source groups (tagSource); `caption` names the kind for screen readers. `axes` (card MX3a item 4, tagAxes): a
// vertex's value node is three spans with the axis letters in their axis colours, and one label.
export function renderTagContent(node, {caption, value, source = [], kept = false, axes = null}) {
  let parts = node._tagParts;
  if (!parts) {
    const text = document.createElement('span');
    text.className = 'measure-tag-text';
    const captionNode = document.createElement('span');
    captionNode.className = 'sr-only measure-tag-caption';
    const valueNode = document.createElement('span');
    valueNode.className = 'measure-tag-value';
    const sourceNode = document.createElement('span');
    sourceNode.className = 'measure-tag-source';
    text.append(captionNode, valueNode, sourceNode);
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'measure-tag-keep';
    node.replaceChildren(text, control);
    parts = {captionNode, valueNode, sourceNode, control, caption: null, value: null, source: null, kept: null};
    node._tagParts = parts;
  }
  if (parts.caption !== caption) { parts.captionNode.textContent = caption; parts.caption = caption; }
  const valueKey = axes ? `axes:${axes.text}` : value;
  if (parts.value !== valueKey) {
    const {valueNode} = parts;
    if (axes) {
      // The groups apart by two spaces (kept by pre); the letters take the axis colours of the legs and the card's row.
      valueNode.replaceChildren(...axes.groups.flatMap((group, index) => {
        const span = document.createElement('span');
        span.className = 'measure-tag-axis';
        const letter = document.createElement('span');
        letter.textContent = group.axis;
        letter.style.color = `var(--x-axis-${group.axis.toLowerCase()})`;
        span.append(letter, ` ${group.value}`);
        return index ? ['  ', span] : axes.local ? ['Local ', span] : [span];
      }), ` ${axes.unit}`);
      valueNode.style.whiteSpace = 'pre';
      valueNode.setAttribute('aria-label', axes.label);
    } else {
      valueNode.textContent = value;
      // Only a node that showed a vertex's line has these to undo.
      if (parts.axes) { valueNode.style.whiteSpace = ''; valueNode.removeAttribute('aria-label'); }
    }
    parts.value = valueKey;
    parts.axes = Boolean(axes);
  }
  const sourceKey = JSON.stringify(source);
  if (parts.source !== sourceKey) {
    parts.sourceNode.replaceChildren(...source.map(group => { const span = document.createElement('span'); span.textContent = group; span.title = group; return span; }));
    parts.source = sourceKey;
  }
  if (parts.kept !== kept) {
    const label = kept ? KEEP_LABELS.kept : KEEP_LABELS.keep;
    parts.control.innerHTML = pinIcon(kept);
    parts.control.setAttribute('aria-pressed', String(kept));
    parts.control.setAttribute('aria-label', label);
    parts.control.title = label;
    node.dataset.kept = String(kept);
    parts.kept = kept;
  }
  return parts;
}
