import {pointPassesCuts} from './selection-model.js';
import {KEPT_OVERLAY_LIMIT} from './measurement-history.js';

const KINDS = new Set(['face', 'edge', 'vertex']);
const pluralFor = kind => kind === 'vertex' ? 'vertices' : `${kind}s`;

export function topologyFeedbackEligible(ref, context = {}, {generation, visibility, section, transparentPicking = true,
  displayMode = 'shaded-with-edges', opacityFor = () => 1} = {}) {
  if (!ref || ref.generation !== generation || visibility?.get(ref.partId) === false) return false;
  if (displayMode === 'wireframe' && ref.kind === 'face') return false;
  if (!transparentPicking && Math.min(context.opacity ?? 1, opacityFor(ref.partId)) < 1) return false;
  const point = context.point;
  const boundedPoint = Array.isArray(point) && point.length === 3 && point.every(Number.isFinite);
  if (context.history && !boundedPoint) return false;
  return !boundedPoint || pointPassesCuts(point, section);
}

export function topologyPath(ref) {
  if (!ref || !KINDS.has(ref.kind) || !Number.isInteger(ref.index) || ref.index < 0 || typeof ref.partId !== 'string') return null;
  const plural = pluralFor(ref.kind);
  return `${ref.partId}/${plural}/${plural}_${ref.index}`;
}

export function committedTopologyTargets({active = [], aggregate = [], selectedFace = null, selected = [], history = [], generation} = {}) {
  const targets = [...active, ...aggregate, selectedFace, ...selected].filter(Boolean);
  for (const record of history.filter(item => item.kept).slice(0, KEPT_OVERLAY_LIMIT)) {
    if (record.generation !== generation || !Number.isFinite(record.result?.value)) continue;
    const entities = Array.isArray(record.entities) ? record.entities : [];
    for (const [index, ref] of entities.entries()) {
      if (ref.generation !== generation) continue;
      const point = entities.length === 1 ? record.result.anchor : record.result.points?.[index];
      targets.push({ref, history:true, point});
    }
  }
  return targets;
}

// `onPreviewChange()` runs after a Select Other or History preview starts, changes or ends (card L2: the preview's rim).
export function createTopologyFeedback(viewer, {eligible = () => true, onPreviewChange = null} = {}) {
  let generation = null;
  let highlight = null;
  let registry = new Map();
  let selected = new Set();
  let committed = [];
  let candidate = null;
  let history = [];
  let nativeHover = null;
  let picker = null;
  let canvas = null;
  const reassertAfterNativeLeave = () => {
    if (candidate || history.length) updatePreview();
  };

  const idFor = (ref, context) => ref?.generation === generation && eligible(ref, context)
    ? registry.get(topologyPath(ref)) || null : null;
  const previewIds = () => {
    const source = candidate ? [candidate] : history;
    return [...new Set(source.map(item => idFor(item.ref, item)).filter(Boolean))];
  };
  function applyPreview() {
    if (!highlight) return;
    const ids = previewIds();
    if (ids.length > 1 && typeof highlight._applyHover === 'function') highlight._applyHover(`lab:${ids.join(',')}`, ids);
    else highlight.setHover(ids[0] || null);
  }
  function releasePreview() {
    if (picker && nativeHover) picker.handleHover = nativeHover;
    nativeHover = null;
    picker = null;
    highlight?.setHover(null);
  }
  function updatePreview() {
    if (!highlight) return;
    const hasPreview = Boolean(candidate || history.length);
    if (!hasPreview && !nativeHover) return;
    if (hasPreview && !nativeHover) {
      picker = viewer.pickingController;
      if (picker?.handleHover) {
        nativeHover = picker.handleHover;
        // Native hover runs before every render and otherwise replaces the one
        // HOVER layer, even when the mouse has not moved.
        picker.handleHover = function (...args) {
          nativeHover.apply(this, args);
          applyPreview();
        };
      }
    } else if (!hasPreview && nativeHover) releasePreview();
    if (hasPreview) applyPreview();
    if (viewer.ready) viewer.update(true, false);
  }
  function clearModel() {
    canvas?.removeEventListener('pointerleave', reassertAfterNativeLeave);
    canvas = null;
    releasePreview();
    for (const id of selected) highlight?.setSelected(id, false);
    selected = new Set();
    committed = [];
    candidate = null;
    history = [];
    registry = new Map();
    highlight = null;
    generation = null;
  }
  return {
    setModel(payload) {
      clearModel();
      if (!payload || !viewer.ready) return;
      generation = payload.generation;
      const group = viewer.nestedGroup;
      highlight = group?.highlight || null;
      canvas = viewer.getCanvas?.() || null;
      canvas?.addEventListener('pointerleave', reassertAfterNativeLeave);
      for (const info of group?.registry?.entries() || []) {
        if (!KINDS.has(info.topo) || !Number.isInteger(info.id) || !info.path) continue;
        const plural = pluralFor(info.topo);
        if (!new RegExp(`/${plural}/${plural}_[0-9]+$`).test(info.path)) continue;
        registry.set(info.path, info.id);
      }
    },
    syncCommitted(refs) {
      if (!highlight) return;
      committed = refs.slice();
      const next = new Set(refs.map(item => item?.ref ? idFor(item.ref, item) : idFor(item, {ref:item})).filter(Boolean));
      let changed = false;
      for (const id of selected) if (!next.has(id)) { highlight.setSelected(id, false); changed = true; }
      for (const id of next) if (!selected.has(id)) { highlight.setSelected(id, true); changed = true; }
      selected = next;
      if (changed && viewer.ready) viewer.update(true, false);
    },
    setCandidate(hit) {
      if (!hit && !candidate) return;
      candidate = hit?.entity ? {ref: hit.entity, point: hit.point, opacity: hit.opacity} : null;
      updatePreview();
      onPreviewChange?.();
    },
    setHistory(record) {
      if (!record && !history.length) return;
      history = (record?.entities || []).map((ref, index) => ({ref, history: true,
        point: record.entities.length === 1 ? record?.result?.anchor : record?.result?.points?.[index]}));
      updatePreview();
      onPreviewChange?.();
    },
    refresh() { this.syncCommitted(committed); if (candidate || history.length) updatePreview(); },
    // A Select Other candidate or a History row preview owns the one hover layer while it shows.
    get hasPreview() { return Boolean(candidate || history.length); },
    // Card L2: what the lab draws its own highlight lines for. The committed refs the viewer lights, and the refs a preview
    // lights (the same eligibility as the highlight flags).
    get litRefs() {
      return committed.map(item => item?.ref ? [item.ref, item] : [item, {ref: item}]).filter(([ref, context]) => idFor(ref, context) !== null).map(([ref]) => ref);
    },
    get previewRefs() { return (candidate ? [candidate] : history).filter(item => idFor(item.ref, item) !== null).map(item => item.ref); },
    clearModel,
  };
}
