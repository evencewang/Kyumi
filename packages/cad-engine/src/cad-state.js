export const MODES = Object.freeze(['view', 'measure', 'explode', 'section']);

export function nextMode(current, requested) {
  if (!MODES.includes(requested)) return 'view';
  return current === requested ? 'view' : requested;
}

export function parseEntityPath(path) {
  if (typeof path !== 'string') return null;
  const match = path.match(/^(.*)\/(faces|edges|vertices)\/(?:faces|edges|vertices)_(\d+)$/);
  if (!match) return null;
  return {
    partId: match[1],
    kind: {faces: 'face', edges: 'edge', vertices: 'vertex'}[match[2]],
    index: Number(match[3]),
  };
}

// A pick's key. A point pick's key includes its snap and its point, so two snaps on one edge are two picks (card F3,
// review lab-fit F6); an entity reference keeps partId:kind:index. A cut surface pick (card MX2) adds its cut signature:
// the same index on another cut is another entity.
const cutOf = entity => typeof entity?.cutSignature === 'string' ? `:${entity.cutSignature}` : '';
export const entityKey = entity => !entity ? '' : entity.kind === 'point'
  ? `${entity.partId}:point:${entity.entity?.kind}:${entity.entity?.index}:${entity.snap}:${Array.isArray(entity.point) ? entity.point.join(',') : ''}${cutOf(entity.entity)}`
  : `${entity.partId}:${entity.kind}:${entity.index}${cutOf(entity)}`;

// Measure clicks (F1 ruling "A then B", 24 Sep 2026): a plain click sets A, the next plain click sets B, a third
// plain click starts a new pair. Clicking A again while it is alone keeps it. Card MX1 (DECISIONS "Measure pick flow
// and cursor: APPLY", 26 Sep 2026): plain clicks only; the Shift path (Shift set, replaced or removed B) is gone.
export function updateMeasurementSelection(current, entity) {
  if (!entity) return current.slice();
  if (current.length !== 1) return [entity];
  return entityKey(entity) === entityKey(current[0]) ? current.slice() : [current[0], entity];
}

export function replaceMeasurementSlot(current, entity, slot) {
  if (!entity || (slot !== 'A' && slot !== 'B')) return current.slice();
  if (slot === 'A') return [entity, ...current.slice(1, 2)];
  if (!current[0]) return current.slice();
  return [current[0], entity];
}

export function buildAssemblyIndex(assemblyTree, parts = []) {
  const byId = new Map();
  const partToComponent = new Map();
  const partIds = new Set(parts.map(part => part.id));
  const fallbackRoot = {
    id: '/model',
    name: 'Model',
    children: parts.map(part => ({id: part.componentId || part.id, name: part.name, partIds: [part.id]})),
    partIds: parts.map(part => part.id),
  };
  const root = assemblyTree || fallbackRoot;
  function visit(node, parentId = null) {
    const children = Array.isArray(node.children) ? node.children : [];
    const explicit = Array.isArray(node.partIds) ? node.partIds.filter(id => partIds.has(id)) : [];
    const childEntries = children.map(child => visit(child, node.id));
    const descendants = new Set(explicit);
    for (const child of childEntries) for (const id of child.partIds) descendants.add(id);
    const entry = {...node, parentId, children: childEntries, partIds: [...descendants]};
    byId.set(entry.id, entry);
    for (const id of entry.partIds) {
      if (!partToComponent.has(id) || children.length === 0) partToComponent.set(id, entry.id);
    }
    return entry;
  }
  const normalizedRoot = visit(root);
  for (const part of parts) {
    if (part.componentId && byId.has(part.componentId)) partToComponent.set(part.id, part.componentId);
    else if (!partToComponent.has(part.id)) partToComponent.set(part.id, normalizedRoot.id);
  }
  return {root: normalizedRoot, byId, partToComponent};
}

export function partIdFromEntityPath(path, partIds) {
  let winner = null;
  for (const id of partIds) {
    if ((path === id || path.startsWith(`${id}/`)) && (!winner || id.length > winner.length)) winner = id;
  }
  return winner;
}

export const LENGTH_UNIT_FACTORS = Object.freeze({mm: 1, cm: .1, m: .001, in: 1 / 25.4});

export function lengthFromMillimetres(value, units = 'mm') {
  return Number(value) * (LENGTH_UNIT_FACTORS[units] || 1);
}

export function lengthToMillimetres(value, units = 'mm') {
  return Number(value) / (LENGTH_UNIT_FACTORS[units] || 1);
}

export function convertedMeasurement(result, units = 'mm') {
  const unit = result.unit === 'mm2' ? 'mm²' : result.unit === 'mm3' ? 'mm³' : result.unit === 'deg' ? '°' : result.unit;
  const value = Number(result.value);
  if (unit !== 'mm' && unit !== 'mm²' && unit !== 'mm³') return {value, unit};
  const outputUnits = Object.hasOwn(LENGTH_UNIT_FACTORS, units) ? units : 'mm';
  const factor = LENGTH_UNIT_FACTORS[outputUnits];
  return {
    value: value * (unit === 'mm²' ? factor ** 2 : unit === 'mm³' ? factor ** 3 : factor),
    unit: unit === 'mm²' ? `${outputUnits}²` : unit === 'mm³' ? `${outputUnits}³` : outputUnits,
  };
}

export function automaticPrecision(value) {
  const magnitude = Math.abs(Number(value));
  if (!Number.isFinite(magnitude) || magnitude === 0) return 0;
  if (magnitude >= 1000) return 0;
  if (magnitude >= 100) return 1;
  if (magnitude >= 10) return 2;
  if (magnitude >= 1) return 3;
  return Math.min(8, Math.max(3, Math.ceil(-Math.log10(magnitude)) + 2));
}

// Kernel noise (card F3 correction): a value below 1e-9 in its source unit (mm, mm², mm³ or degrees) reads as 0 wherever
// it is shown: the strip, tags, Copy, History, local rows. Only the text changes; legs, the guard and saved records keep
// the raw number.
export const DISPLAY_ZERO = 1e-9;

// Card TX1 item 15 (27 Sep): the two lines Measure's and Properties' Details carry again (text-changes rows 22, 34).
export const EXACT_GEOMETRY_LINE = 'Measured on the exact CAD geometry';
export function precisionLine(precision = 'auto') {
  const n = String(precision);
  return `Display precision: ${n === 'auto' ? 'Auto' : `${n} ${n === '1' ? 'decimal' : 'decimals'}`}`;
}

export function formatMeasurement(result, units = 'mm', precision = 'auto') {
  const shown = Math.abs(Number(result?.value)) < DISPLAY_ZERO ? {...result, value: 0} : result;
  const converted = convertedMeasurement(shown, units);
  const automatic = precision === 'auto';
  const digits = automatic
    ? automaticPrecision(converted.value)
    : Math.max(0, Math.min(8, Number(precision) || 0));
  if (!automatic && Math.abs(converted.value) < .5 * 10 ** -digits) converted.value = 0;
  if (Object.is(converted.value, -0)) converted.value = 0;
  const scientific = automatic && converted.value !== 0 && Math.abs(converted.value) < 1e-8;
  return {
    ...converted,
    text: `${new Intl.NumberFormat(undefined, scientific ? {
      notation: 'scientific',
      maximumSignificantDigits: 3,
    } : {
      minimumFractionDigits: automatic ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(converted.value)} ${converted.unit || ''}`.trim(),
  };
}

// `references`: the picks the result was measured from. Between two point picks the minimum distance is simply the
// distance (card F3).
export function measurementResultLabel(result, references = null) {
  if (result?.id === 'minimum_distance') return references?.length === 2 && references.every(ref => ref?.kind === 'point') ? 'Distance' : 'Bounded minimum distance';
  if (/^delta_[xyz]$/.test(result?.id || '')) return `Signed ${result.id.at(-1).toUpperCase()} witness delta`;
  return result?.label || result?.id || 'Unavailable result';
}

export function measurementAnchor(result) {
  if (Array.isArray(result?.anchor) && result.anchor.length === 3) return result.anchor.map(Number);
  if (Array.isArray(result?.points) && result.points.length >= 2) {
    const a = result.points[0], b = result.points[1];
    if (a?.length === 3 && b?.length === 3) return a.map((value, index) => (Number(value) + Number(b[index])) / 2);
  }
  return null;
}
