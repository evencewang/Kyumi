import {faceTargetFor, orderCandidates, originalEntityKey, SELECTION_FILTERS} from './selection-model.js';
import {committedTopologyTargets} from './topology-feedback.js';

// One selection state model (cad-v3 design D1). Each layer has one owner and its own clear rules:
// - Selection Mode memory: one setting per tool, session only (D2). Reload starts every tool on Auto.
// - Resting selection: components or entities, set by clicks with no tool armed. Section Pick face and
//   context Normal-to make their face the resting selection (the old "explicit face").
// - Tool refs: Measure A/B stay inside measurement.js; they are read here, never copied. The pin draft lives with
//   Comment in main.js.
// - Opened pin: a saved pin opened from the model or the list. It belongs to the selection rung of Escape.
// - Pending pick: the Section face pick lives here; Measure slots and total mode stay in measurement.js.
// - Preview: Select Other candidates, history row preview and hover. Never touched by Clear.
// - Derived: face target and highlight set are computed from the layers above, never stored.

export const SELECTION_MODES = SELECTION_FILTERS;
export const SELECTION_TOOLS = Object.freeze(['none', 'measure', 'comment', 'sectionPick', 'framePick']);
export const MODE_ONLY_LABELS = Object.freeze({component: 'Components only', face: 'Faces only', edge: 'Edges only', vertex: 'Vertices only'});
export const TOOL_LABELS = Object.freeze({none: 'Select', measure: 'Measure', comment: 'Place Pin', sectionPick: 'Section pick face', framePick: 'Frame pick'});

const EDITABLE_TOOLS = new Set(['none', 'measure', 'comment']);
const ENTITY_KINDS = new Set(['face', 'edge', 'vertex']);
const copy = value => structuredClone(value);
const defaultModes = () => ({none: 'auto', measure: 'auto', comment: 'auto', sectionPick: 'face', framePick: 'auto'});

// Which tool's setting is in force. Section Pick face and frame picks force their kind for as long as they
// are armed; total length and total area picks force edges and faces inside Measure. Forced kinds are
// never written to a tool's own setting, so the tool's setting returns unchanged afterwards.
export function activeSelectionTool({sectionPickArmed = false, framePickKind = null, aggregatePickKind = null, measuring = false, commentArmed = false} = {}) {
  if (sectionPickArmed) return {tool: 'sectionPick', forced: 'face'};
  if (framePickKind) return {tool: 'framePick', forced: framePickKind};
  if (measuring && aggregatePickKind) return {tool: 'measure', forced: aggregatePickKind};
  if (commentArmed) return {tool: 'comment', forced: null};
  if (measuring) return {tool: 'measure', forced: null};
  return {tool: 'none', forced: null};
}

// What a viewport click does under a tool and setting (BEHAVIOUR 1.1). `target` is what the click commits:
// a component, an entity for the resting selection, a Measure reference, or the forced pick.
export function clickRule(tool, mode, forced = null) {
  if (forced) return {filter: forced, topology: true, target: 'forced'};
  if (mode === 'component') return {filter: 'component', topology: false, target: 'component'};
  // Card AS1 (DECISIONS "Mouse presets and single-part Auto" follow-up 5): with no tool, Auto picks the face, edge or
  // vertex under the pointer, as Measure's Auto does, in every file (SolidWorks, Onshape, Fusion). The whole part comes
  // from its tree row, Component mode or the menu's Select part.
  if (tool === 'none') return {filter: mode, topology: true, target: 'entity'};
  if (tool === 'measure') return {filter: mode, topology: true, target: 'measure'};
  if (tool === 'comment') return {filter: mode, topology: true, target: 'comment', faceFirst: mode === 'auto'};
  return {filter: mode, topology: true, target: 'entity'};
}

export function modeLabel({mode = 'auto', forced = null} = {}) {
  const kind = forced || mode;
  return kind === 'auto' ? '' : MODE_ONLY_LABELS[kind] || '';
}

export const sameEntity = (a, b) => Boolean(a && b) && originalEntityKey(a) === originalEntityKey(b);

export function restingFace(resting) {
  const entities = resting?.entities || [];
  return !resting?.components?.length && entities.length === 1 && entities[0]?.kind === 'face' ? entities[0] : null;
}

// Measure's A/B face: B when it is a face, else A. Faces used only as total-area picks or frame normals are not
// Measure references, so they never count.
export function measureFaceOf(entities = []) {
  return [...entities].reverse().find(entity => entity?.kind === 'face') || null;
}

// Face for Normal to and Section from face: the resting selection's face, else Measure's A/B face.
export function derivedFaceTarget({resting, measureEntities = []} = {}) {
  return faceTargetFor({explicitFace: restingFace(resting), measureFace: measureFaceOf(measureEntities), entities: measureEntities});
}

// Components the component-level actions (Hide, Isolate, Fit selection, Properties, opacity) act on. An entity
// selection acts on the leaf component that owns each entity.
export function selectionComponentIds(resting, partToComponent) {
  if (resting?.components?.length) return [...resting.components];
  const ids = (resting?.entities || []).map(entity => partToComponent?.get(entity.partId)).filter(Boolean);
  return [...new Set(ids)];
}

// Card AS1 item 8: the file's leaf components (distinct partToComponent values), counted once per load. A multi-body
// single product, an assembly with one instance and the demo cylinder all count as one.
export function leafComponentCount(partToComponent) {
  return new Set(partToComponent ? partToComponent.values() : []).size;
}

// Card AS1 (coordinator call): the vertex and edge pick radius with no tool armed. A finger gets 12 px, a mouse keeps 6.
// Measure and Place Pin keep their own radius.
export const MOUSE_PICK_RADIUS_PX = 6;
export const TOUCH_PICK_RADIUS_PX = 12;
export const pickRadiusFor = ({tool = 'none', pointerType = 'mouse'} = {}) =>
  tool === 'none' && pointerType === 'touch' ? TOUCH_PICK_RADIUS_PX : MOUSE_PICK_RADIUS_PX;

// Measure acting on the selection: one entity becomes A, two become A and B (BEHAVIOUR 1.1). A larger entity
// selection seeds the first two, in selection order.
export function measureSeed(resting) {
  return resting?.components?.length ? [] : (resting?.entities || []).slice(0, 2).map(copy);
}

// `pinRefs` are what an opened pin highlights (pin-model.js pinHighlightRefs): the same committed list, no second path.
// Card TX1 item 8 (TODO 22): the kept records whose faces and edges may still light. A record kept when Measure was last
// turned off is dark from then on: its tag stays, its geometry carries no Measure teal, and turning Measure on again does
// not relight it. Records kept since still light while they are kept. `dark` is the keep number (measurement-history.js
// keptSeq) at that moment, not a list of ids (review M1: ids restart with each model; m6: a record unkept and kept again
// counts as kept since).
export function litHistory(history = [], dark = 0) {
  return (history || []).filter(record => !(record?.kept && (record.keptSeq ?? 0) <= dark));
}
// TX1 review 2 m3: with Measure off no kept record lights, including one kept while it was off (History's Keep from the
// chevron menu); when Measure comes back, a record kept while it was off lights (its keep number is above `dark`).
export const litKeptHistory = (history = [], {measuring = false, dark = 0} = {}) => litHistory(history, measuring ? dark : Infinity);
// The keep number that goes dark when Measure turns off: every record kept at that moment.
export const darkenKept = (history = [], dark = 0) => Math.max(dark, ...(history || []).filter(record => record?.kept).map(record => record.keptSeq ?? 0));

export function highlightTargets({resting, measureEntities = [], aggregateRefs = [], history = [], generation, pinRefs = []} = {}) {
  return committedTopologyTargets({active: measureEntities, aggregate: aggregateRefs, selected: [...(resting?.entities || []), ...pinRefs], history, generation});
}

const finitePoint = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function hasRestingSelection(resting) {
  return Boolean(resting?.components?.length || resting?.entities?.length);
}

export function createSelectionState() {
  let modes = defaultModes();
  let components = [];
  let entities = [];
  // Where each selected item was clicked, for Comment's select first (BEHAVIOUR 4.2). Kept beside the selection so
  // the entity refs every other consumer (Measure, the service, Undo) sees keep their shape.
  let componentAnchors = new Map(); // componentId → {partId, sourcePoint, faceIndex}
  let entityAnchors = new Map(); // entity key → {sourcePoint, snap}
  let openPinId = null;
  let sectionPickArmed = false;
  let candidates = [];
  let candidatePreview = null;
  let historyPreview = null;
  let hover = null;
  return {
    get state() {
      return copy({modes, components, entities, sectionPickArmed, candidates, candidatePreview, historyPreview, hover, openPinId});
    },
    get resting() { return copy({components, entities}); },
    get sectionPickArmed() { return sectionPickArmed; },
    get modes() { return copy(modes); },

    // Selection Mode memory.
    modeFor(tool) { return modes[tool] || 'auto'; },
    setMode(tool, value) {
      if (!EDITABLE_TOOLS.has(tool) || !SELECTION_MODES.includes(value)) return null;
      modes = {...modes, [tool]: value};
      this.closeCandidates();
      return value;
    },
    // Wireframe removes Face: every stored Face setting returns to Auto, not only the active one.
    replaceMode(from, to = 'auto') {
      const changed = [];
      for (const tool of EDITABLE_TOOLS) if (modes[tool] === from) { modes = {...modes, [tool]: to}; changed.push(tool); }
      return changed;
    },
    resetModes() { modes = defaultModes(); },

    // Resting selection. A click records where it landed, so Comment can pin the selection (BEHAVIOUR 4.2).
    selectComponent(id, toggle = false, anchor = null) {
      if (!id) return this.clearResting();
      entities = [];
      components = toggle
        ? components.includes(id) ? components.filter(item => item !== id) : [...components, id]
        : [id];
      if (!toggle) componentAnchors = new Map();
      for (const key of [...componentAnchors.keys()]) if (!components.includes(key)) componentAnchors.delete(key);
      if (components.includes(id) && anchor && typeof anchor.partId === 'string' && finitePoint(anchor.sourcePoint)) {
        componentAnchors.set(id, {partId: anchor.partId, sourcePoint: [...anchor.sourcePoint], faceIndex: Number.isInteger(anchor.faceIndex) ? anchor.faceIndex : null});
      }
      return components.slice();
    },
    componentAnchor(id) { return components.includes(id) && componentAnchors.has(id) ? copy(componentAnchors.get(id)) : null; },
    entityAnchor(entity) {
      const key = originalEntityKey(entity);
      return entity && entities.some(item => originalEntityKey(item) === key) && entityAnchors.has(key) ? copy(entityAnchors.get(key)) : null;
    },
    setComponents(ids = []) { entities = []; entityAnchors = new Map(); components = [...new Set(ids)]; componentAnchors = new Map(); return components.slice(); },
    // `at` is where the click landed: {sourcePoint, snap}.
    selectEntity(entity, toggle = false, at = null) {
      if (!entity || !ENTITY_KINDS.has(entity.kind)) return entities.map(copy);
      const next = {generation: entity.generation, partId: entity.partId, kind: entity.kind, index: entity.index};
      components = [];
      componentAnchors = new Map();
      if (!toggle) { entities = [next]; entityAnchors = new Map(); }
      else entities = entities.some(item => sameEntity(item, next)) ? entities.filter(item => !sameEntity(item, next)) : [...entities, next];
      const key = originalEntityKey(next);
      if (entities.some(item => sameEntity(item, next)) && at && finitePoint(at.sourcePoint)) {
        entityAnchors.set(key, {sourcePoint: [...at.sourcePoint], snap: typeof at.snap === 'string' ? at.snap : null});
      } else if (!entities.some(item => sameEntity(item, next))) entityAnchors.delete(key);
      return entities.map(copy);
    },
    setEntities(list = []) {
      components = [];
      componentAnchors = new Map();
      entityAnchors = new Map();
      entities = [];
      for (const entity of list) if (entity && ENTITY_KINDS.has(entity.kind) && !entities.some(item => sameEntity(item, entity))) entities.push(copy(entity));
      return entities.map(copy);
    },
    clearResting() { components = []; entities = []; componentAnchors = new Map(); entityAnchors = new Map(); return []; },
    // The resting selection with where each pick landed, taken before a same-model re-render and put back after it (UX1-UX2
    // review, Minor 2: an Up axis or Rotate style change keeps the selection, and Comment can still pin it).
    keepResting() { return copy({components, entities, componentAnchors: [...componentAnchors], entityAnchors: [...entityAnchors]}); },
    restoreResting(kept) {
      const value = kept && typeof kept === 'object' ? copy(kept) : {};
      components = Array.isArray(value.components) ? value.components : [];
      entities = Array.isArray(value.entities) ? value.entities.filter(entity => entity && ENTITY_KINDS.has(entity.kind)) : [];
      componentAnchors = new Map((value.componentAnchors || []).filter(([id]) => components.includes(id)));
      entityAnchors = new Map((value.entityAnchors || []).filter(([key]) => entities.some(entity => originalEntityKey(entity) === key)));
      return copy({components, entities});
    },
    // A part hidden now leaves the selection: entities on it, and components whose parts are all hidden.
    // Selecting an already hidden component from the tree stays allowed (only a hide transition drops it).
    dropHiddenParts(hiddenPartIds, {isHidden = () => false, componentPartIds = () => []} = {}) {
      const hidden = new Set(hiddenPartIds);
      const beforeCount = components.length + entities.length;
      entities = entities.filter(entity => !hidden.has(entity.partId));
      components = components.filter(id => {
        const partIds = componentPartIds(id);
        if (!partIds.some(partId => hidden.has(partId))) return true;
        return !partIds.every(partId => hidden.has(partId) || isHidden(partId));
      });
      return components.length + entities.length !== beforeCount;
    },

    // Opened pin (the selection rung of Escape closes it).
    openPin(id) { openPinId = typeof id === 'string' && id ? id : null; return openPinId; },
    closePin() { const was = openPinId; openPinId = null; return was; },
    get openPinId() { return openPinId; },

    // Pending pick owned here.
    armSectionPick() { sectionPickArmed = true; },
    disarmSectionPick() { const was = sectionPickArmed; sectionPickArmed = false; return was; },

    // Preview layer.
    openCandidates(hits) { candidates = orderCandidates(hits); candidatePreview = null; return copy(candidates); },
    previewCandidate(entity) { candidatePreview = candidates.some(hit => originalEntityKey(hit.entity) === originalEntityKey(entity)) ? copy(entity) : null; },
    closeCandidates() { candidates = []; candidatePreview = null; },
    setHistoryPreview(entity) { historyPreview = entity ? copy(entity) : null; },
    setHover(target) { hover = target ? copy(target) : null; },

    // A new file clears the selection, the pending pick and every preview. Selection Mode memory is reset
    // separately (resetModes), so a caller decides whether a load keeps it.
    resetModel() {
      components = []; entities = []; componentAnchors = new Map(); entityAnchors = new Map(); openPinId = null; sectionPickArmed = false;
      candidates = []; candidatePreview = null; historyPreview = null; hover = null;
    },
  };
}
