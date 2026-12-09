export const SELECTION_FILTERS = Object.freeze(['auto', 'component', 'face', 'edge', 'vertex']);

const copy = value => structuredClone(value);

export function originalEntityKey(entity) {
  return entity ? `${entity.generation}:${entity.partId}:${entity.kind}:${entity.index}` : '';
}

export function orderCandidates(hits) {
  const ordered = hits.filter(hit => Number.isFinite(hit.depth) && hit.entity)
    .sort((a, b) => a.depth - b.depth || originalEntityKey(a.entity).localeCompare(originalEntityKey(b.entity)));
  const found = new Set();
  return ordered.filter(hit => {
    const key = originalEntityKey(hit.entity);
    if (found.has(key)) return false;
    found.add(key);
    return true;
  });
}

export function pointPassesCuts(point, settings) {
  if (settings?.sourceMode === 'face') {
    const face = settings.face;
    if (!face?.enabled || !face.originMm || !face.normal) return true;
    const signed = face.normal.reduce((sum,value,index) => sum + (point[index] - face.originMm[index]) * value, 0) - face.offsetMm;
    return face.flip ? signed >= -1e-8 : signed <= 1e-8;
  }
  const planes = Object.entries(settings?.planes || {}).filter(([, plane]) => plane.enabled);
  if (!planes.length) return true;
  const keeps = planes.map(([axis, plane]) => {
    const coordinate = point[{X: 0, Y: 1, Z: 2}[axis]];
    return plane.flip ? coordinate >= plane.coordinate - 1e-8 : coordinate <= plane.coordinate + 1e-8;
  });
  return settings.mode === 'overlap' ? keeps.some(Boolean) : keeps.every(Boolean);
}

export function candidateEligible(hit, {visibility, section, transparentPicking = true, displayMode = 'shaded-with-edges', filter = 'auto'} = {}) {
  if (!hit?.entity || visibility?.get(hit.entity.partId) === false) return false;
  if (!transparentPicking && hit.opacity < 1) return false;
  if (!pointPassesCuts(hit.point, section)) return false;
  if (displayMode === 'wireframe' && hit.entity.kind === 'face') return false;
  return filter === 'auto' || filter === 'component' || hit.entity.kind === filter;
}

// `radius` is the vertex and edge pick radius in CSS px (6; 12 for a finger with no tool, card AS1).
export function preferredCandidate(hits, {filter = 'auto', topology = false, radius = 6} = {}) {
  const ordered = orderCandidates(hits);
  if (filter === 'component') return ordered[0] || null;
  const frontFace = ordered.find(hit => hit.entity.kind === 'face');
  const surfaceHits = frontFace
    ? ordered.filter(hit => hit.entity.kind === 'face' || hit.depth <= frontFace.depth + Math.max(1e-4, frontFace.depth * 1e-4))
    : ordered;
  if (filter !== 'auto') return surfaceHits.find(hit => hit.entity.kind === filter) || null;
  if (!topology) return ordered[0] || null;
  for (const kind of ['vertex', 'edge']) {
    const near = surfaceHits.find(hit => hit.entity.kind === kind && hit.screenDistance <= radius);
    if (near) return near;
  }
  return frontFace || ordered[0] || null;
}

// Card NV1b: `tolerance` is the click's movement allowance (4 px for a mouse; a finger's tap, input-device.js TOUCH_TAP_PX).
export function resolveViewportClick({start, end, camera, previewed = false, hits = [], filter = 'auto', topology = false, radius = 6, tolerance = 4}) {
  if (!start || !end || start.id !== end.id || previewed ||
    Math.hypot(end.x - start.x, end.y - start.y) > tolerance || start.camera !== camera) return {kind: 'ignore'};
  const hit = preferredCandidate(hits, {filter, topology, radius});
  return hit ? {kind: 'pick', hit} : {kind: 'clear'};
}

// The face used by Normal-to, section From selected face and the face highlight. Derived,
// never copied: an explicit face (Section Pick face, context Normal-to) wins; the last
// measurement face counts only while it is still a measurement reference.
export function faceTargetFor({explicitFace = null, measureFace = null, entities = []} = {}) {
  if (explicitFace) return explicitFace;
  if (!measureFace) return null;
  const key = originalEntityKey(measureFace);
  return entities.some(entity => originalEntityKey(entity) === key) ? measureFace : null;
}

export function blankClickClearsSelection({framePickKind = null, aggregatePickKind = null} = {}) {
  return !framePickKind && !aggregatePickKind;
}

export function selectedPartIds(assembly, componentIds) {
  return [...new Set(componentIds.flatMap(id => assembly.byId.get(id)?.partIds || []))];
}

export function isolateVisibility(current, keepPartIds) {
  const before = new Map(current);
  const keep = new Set(keepPartIds);
  const isolated = new Map([...current].map(([id]) => [id, keep.has(id)]));
  return {before, isolated};
}

export function createSelectionModel() {
  let components = [];
  let filter = 'auto';
  let candidates = [];
  let candidatePreview = null;
  let historyPreview = null;
  return {
    get state() { return copy({components, filter, candidates, candidatePreview, historyPreview}); },
    selectComponent(id, shift = false) {
      if (!id) return this.clearComponents();
      components = shift
        ? components.includes(id) ? components.filter(item => item !== id) : [...components, id]
        : [id];
      return components.slice();
    },
    setComponents(ids) { components = [...new Set(ids)]; return components.slice(); },
    clearComponents() { components = []; return []; },
    setFilter(value) { filter = SELECTION_FILTERS.includes(value) ? value : 'auto'; this.closeCandidates(); return filter; },
    openCandidates(hits) { candidates = orderCandidates(hits); candidatePreview = null; return copy(candidates); },
    previewCandidate(entity) { candidatePreview = candidates.some(hit => originalEntityKey(hit.entity) === originalEntityKey(entity)) ? copy(entity) : null; },
    closeCandidates() { candidates = []; candidatePreview = null; },
    setHistoryPreview(entity) { historyPreview = entity ? copy(entity) : null; },
    resetModel() { components = []; candidates = []; candidatePreview = null; historyPreview = null; },
  };
}
