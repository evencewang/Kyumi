import {EXACT_GEOMETRY_LINE, formatMeasurement, precisionLine} from './cad-state.js';
import {createGeometryClient} from './geometry-client.js';
import {selectedPartIds} from './selection-model.js';

const copy = value => structuredClone(value);
const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const BOUNDS_EDGES = [[0,1],[0,2],[0,4],[1,3],[1,5],[2,3],[2,6],[3,7],[4,5],[4,6],[5,7],[6,7]];

export function propertyScope(assembly, componentIds) {
  if (!componentIds.length) return {type:'model'};
  return {type:'parts',partIds:selectedPartIds(assembly,componentIds).sort()};
}

// Card TX1 (27 Sep ruling 4): the file's import notes (the skipped geometry, and a failed validation first) for Properties'
// folded last row "Import notes (n)"; the row shows only when there is at least one.
// Wave 7 visual check, Minor 5: identical notes are one line with their count in brackets, in plain words and sentence case
// ("Degenerate edges, not pickable (273)"; the Drone had 273 identical lines). A note that carries its own count (445
// loose edges) adds it. n in the row's title counts the lines.
export const VALIDATION_NOTE = 'The file failed the geometry check; some faces may be incomplete.';
const KIND_NOUNS = Object.freeze({edge: ['edge', 'edges'], face: ['face', 'faces'], vertex: ['point', 'points'], appearance: ['part', 'parts'], snapGeometry: ['part', 'parts']});
// The service's reasons (server/convert.py) in plain words, per kind: [one, many].
const NOTE_WORDS = Object.freeze({
  'degenerate; not pickable': (one, many) => [`Degenerate ${one}, not pickable`, `Degenerate ${many}, not pickable`],
  'standalone wire/point display unsupported': (one, many) => [`Loose ${one}, not shown`, `Loose ${many}, not shown`],
  'mixed per-face opacity retained as metadata; rendered opaque': (one, many) => [`A ${one} with mixed face opacity, drawn opaque`, `${many[0].toUpperCase()}${many.slice(1)} with mixed face opacity, drawn opaque`],
  'exact snap points, directions and topology digest unavailable': (one, many) => [`A ${one} without exact snap points`, `${many[0].toUpperCase()}${many.slice(1)} without exact snap points`],
});
const sentence = text => { const plain = String(text).trim().replace(/;\s*/g, ', '); return plain ? plain[0].toUpperCase() + plain.slice(1) : plain; };
export function importNoteLines(payload) {
  const groups = new Map();
  for (const entry of payload?.skippedGeometry || []) {
    const reason = typeof entry === 'string' ? entry : entry?.reason || String(entry);
    const kind = typeof entry === 'string' ? '' : entry?.kind || '';
    const key = `${kind}\u0000${reason}`;
    const count = Number.isInteger(entry?.count) && entry.count > 0 ? entry.count : 1;
    const group = groups.get(key);
    if (group) group.count += count; else groups.set(key, {kind, reason, count});
  }
  const lines = [...groups.values()].map(({kind, reason, count}) => {
    const words = NOTE_WORDS[reason], nouns = KIND_NOUNS[kind];
    const [one, many] = words && nouns ? words(...nouns) : [sentence(reason), sentence(reason)];
    return count > 1 ? `${many} (${count})` : one;
  });
  if (payload?.validation?.isValid === false) lines.unshift(VALIDATION_NOTE);
  return lines;
}
export function renderImportNotes(host, lines) {
  if (!host) return;
  host.hidden = lines.length === 0;
  if (!lines.length) host.open = false;
  const count = host.querySelector('#import-notes-count');
  if (count) count.textContent = String(lines.length);
  host.querySelector('ul').replaceChildren(...lines.map(line => {
    const item = document.createElement('li');
    item.textContent = line;
    return item;
  }));
}

// Wave 7 visual check, Minor 6 (TX1 text-changes row 70): the load notice once a model is on screen, "camera-mount.step: 1
// part, 57 faces, 165 edges (mm)", each count singular or plural.
const counted = (count, one, many) => `${new Intl.NumberFormat().format(count)} ${count === 1 ? one : many}`;
export function modelSummary(data) {
  const parts = data?.shapes?.parts?.length || 0, faces = Number(data?.stats?.faces) || 0, edges = Number(data?.stats?.edges) || 0;
  return `${data?.name}: ${counted(parts, 'part', 'parts')}, ${counted(faces, 'face', 'faces')}, ${counted(edges, 'edge', 'edges')} (${data?.units || 'mm'})`;
}

export const scopeText = count => `Scope: ${count} selected part occurrence${count === 1 ? '' : 's'}`;

export function parseDensity(raw) {
  // Card 2.36: a saved or pushed density ({value, unit: 'kg/m3'}, FileSettings.density) reads as its number.
  const text = String(raw && typeof raw === 'object' ? raw.value ?? '' : raw ?? '').trim();
  if (!text) return {value:null,error:''};
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? {value:{value,unit:'kg/m3'},error:''}
    : {value:null,error:'Density must be a positive finite number in kg/m³.'};
}

// The centroid (card L2; turn 4 1B-d and 1D-c, cad-kit.js `cog()`): the engineering centre-of-gravity symbol, a 6 px ring
// with two opposite quarters filled, in ink on a white disc to 7.5, so it never passes for the circle-centre snap.
export const CENTROID_MARK = Object.freeze({halo: 7.5, ring: 6, ringWidth: 1.5, quarters: 'M0 0V-6A6 6 0 0 1 6 0ZM0 0V6A6 6 0 0 1-6 0Z'});
function centroidMark([x, y]) {
  const ns = 'http://www.w3.org/2000/svg';
  const group = document.createElementNS(ns, 'g');
  group.setAttribute('class', 'centroid-mark');
  group.setAttribute('transform', `translate(${x} ${y})`);
  const halo = document.createElementNS(ns, 'circle');
  halo.setAttribute('class', 'centroid-halo'); halo.setAttribute('r', String(CENTROID_MARK.halo));
  const quarters = document.createElementNS(ns, 'path');
  quarters.setAttribute('class', 'centroid-quarters'); quarters.setAttribute('d', CENTROID_MARK.quarters);
  const ring = document.createElementNS(ns, 'circle');
  ring.setAttribute('class', 'centroid-ring'); ring.setAttribute('r', String(CENTROID_MARK.ring));
  group.append(halo, quarters, ring);
  return group;
}

export function boundsSegments({min,max}) {
  if (!vector(min) || !vector(max) || min.some((value,index) => value > max[index])) return [];
  const corners = Array.from({length:8},(_,index) => [index & 1 ? max[0] : min[0],index & 2 ? max[1] : min[1],index & 4 ? max[2] : min[2]]);
  return BOUNDS_EDGES.map(([a,b]) => [corners[a],corners[b]]);
}

// Wave 7 visual check, Minor 3, and its review m2 (DECISIONS "Wave 7 fix review calls"): each coordinate keeps its own
// display precision, as Measure's values do (Auto per value; formatMeasurement rounds half away from zero and never shows
// -0); only kernel noise relative to the set reads 0: a value below the set's largest times COORDINATE_NOISE, so a
// kernel's -0.0000001 beside 85 mm reads 0 mm and 22.5 stays 22.5.
export const COORDINATE_NOISE = 1e-6;
export function coordinateTexts(values, units = 'mm', precision = 'auto') {
  const largest = Math.max(0, ...values.map(value => Math.abs(value)));
  return values.map(value => formatMeasurement({value: Math.abs(value) < largest * COORDINATE_NOISE ? 0 : value, unit: 'mm'}, units, precision).text);
}

// W7FIX2 3 (DECISIONS "Recheck 1 calls" c; visual recheck 1, Minor 3): Properties names parts by count or by their tree
// name, never by raw id. The service's per-part reasons (server/properties.py) in plain words, with the part's tree name
// from `partName(id)` ("Деталь (5 of 23)"); a reason with no part keeps its words.
const PART_REASONS = Object.freeze({
  'has invalid original topology': 'has invalid geometry',
  'has no closed solid': 'is not a closed solid',
  'has an open shell': 'has an open surface',
  'includes open surface geometry': 'has open surfaces',
  'is not a coherently oriented closed solid': 'has faces that do not form one solid',
  'has no valid positive physical volume': 'has no volume',
});
// W7FIX2 review M1: a reason may wrap the per-part one ("Volume unavailable: Part {id} ...", server/properties.py's
// Mass): the wrapper is put in plain words before it ("No volume, as Деталь (5 of 23) has invalid geometry."), an
// unknown wrapper keeps its words and its colon; the id never shows.
const REASON_WRAPPERS = Object.freeze({'Volume unavailable': 'No volume, as'});
export function plainReason(reason, partName = () => '') {
  const text = String(reason || '').trim();
  const match = /^(?:(.+?): )?Part (\S+) (.+?)\.?$/.exec(text);
  if (!match) return text;
  const wrapper = match[1] ? REASON_WRAPPERS[match[1]] : null;
  const name = String(partName(match[2]) || '').trim() || (wrapper ? 'a part' : 'A part');
  const clause = `${name} ${PART_REASONS[match[3]] || match[3]}.`;
  if (!match[1]) return clause;
  return wrapper ? `${wrapper} ${clause}` : `${match[1]}: ${clause}`;
}
// "285 parts", or the one part's tree name.
export const partsText = (partIds, partName = () => '') => {
  const count = partIds?.length || 0;
  const one = count === 1 ? String(partName(partIds[0]) || '').trim() : '';
  return one || `${new Intl.NumberFormat().format(count)} ${count === 1 ? 'part' : 'parts'}`;
};

export function formatProperty(name, slot, units = 'mm', precision = 'auto', {partName} = {}) {
  if (!slot || slot.available !== true) return `Unavailable: ${slot?.reason ? plainReason(slot.reason, partName) : 'The service did not provide this property.'}`;
  if (name === 'bounds') {
    if (!slot.value || !vector(slot.value.min) || !vector(slot.value.max) || !vector(slot.value.size) ||
      slot.value.min.some((value,index) => value > slot.value.max[index]) || slot.value.size.some(value => value < 0)) return 'Unavailable: Invalid service bounds.';
    // The noise rule reads the whole box (its largest value).
    const texts = coordinateTexts([...slot.value.size,...slot.value.min,...slot.value.max],units,precision);
    return ['Size','Min','Max'].map((label,index) => `${label}: ${texts.slice(index * 3,index * 3 + 3).join(' × ')}`).join('\n'); // One line each (card S1; style.css .property-row span is pre-line).
  }
  if (name === 'centroid') {
    if (!vector(slot.value)) return 'Unavailable: Invalid service centroid.';
    return `World XYZ: ${coordinateTexts(slot.value,units,precision).join(', ')}`;
  }
  if (typeof slot.value !== 'number' || !Number.isFinite(slot.value) || !slot.unit) return 'Unavailable: Invalid service value.';
  return formatMeasurement(slot,units,precision).text;
}

// Properties' Result Details (wave 7 visual check, Minor 3; TX1 rows 33, 34, 65): only lines with something to say, in
// plain words. No calculation hash, no cache state, no method slugs; a line or clause whose value is unavailable is left
// out. The frame reads World for the assembled model's world frame (another frame name is a service slug: left out).
export const FRAME_NAMES = Object.freeze({'assembled-world': 'World'});
export const STATUS_NAMES = Object.freeze({complete: 'Complete', partial: 'Partial'});
export function detailLines(answer, {name = '', labels = {}, units = 'mm', precision = 'auto', partName} = {}) {
  const lines = [];
  if (name) lines.push(`Source: ${name}`);
  // W7FIX2 3: a count ("Calculated on: 285 parts") or the one part's tree name, never the raw ids.
  if (answer.partIds?.length) lines.push(`Calculated on: ${partsText(answer.partIds, partName)}`);
  if (FRAME_NAMES[answer.frame]) lines.push(`Frame: ${FRAME_NAMES[answer.frame]}`);
  if (answer.aggregation === 'sum_without_union') lines.push('Aggregation: Sum without union');
  if (STATUS_NAMES[answer.status]) lines.push(`Status: ${STATUS_NAMES[answer.status]}`);
  // A tolerance keeps its own significant digits (Auto) in the chosen units: at a set number of decimals it would read 0.
  for (const [key,label] of Object.entries(labels)) {
    const tolerance = answer.properties?.[key]?.toleranceMm;
    if (Number.isFinite(tolerance)) lines.push(`${label} geometric tolerance: ${formatMeasurement({value:tolerance,unit:'mm'},units,'auto').text}`);
  }
  // Card TX1 item 15 (27 Sep, row 34): as Measure's Details.
  lines.push(precisionLine(precision), EXACT_GEOMETRY_LINE);
  return lines;
}

function validAnswer(answer, bundleId, scope) {
  if (answer?.bundleId !== bundleId || answer.generation !== bundleId || answer.operation !== 'properties' ||
    !['complete','partial'].includes(answer.status) || answer.aggregation !== 'sum_without_union' ||
    !Number.isInteger(answer.bodyCount) || answer.bodyCount < 0 || !answer.properties || answer.scope?.type !== scope.type ||
    !Array.isArray(answer.partIds) || new Set(answer.partIds).size !== answer.partIds.length || answer.bodyCount !== answer.partIds.length) return false;
  if (scope.type === 'parts') {
    const expected = scope.partIds;
    const actual = answer.scope.partIds;
    if (!Array.isArray(actual) || actual.length !== expected.length || new Set(actual).size !== expected.length ||
      actual.some(id => !expected.includes(id)) || answer.partIds.length !== expected.length ||
      answer.partIds.some(id => !expected.includes(id))) return false;
  }
  return true;
}

// Port 2.16d (R4-8A fix 4): the status line's plain words (were "Open a model to read original CAD properties.",
// "Checking original properties capability…" and "Original CAD properties are unavailable: the service does not advertise
// properties.").
export const STATUS_TEXT = Object.freeze({
  noModel: 'Open a model to see its properties.',
  checking: 'Checking the service…',
  unavailable: 'Properties are not available from this service.',
});

// Card UX1 (11A, 14A): units() and precision() read the one stored setting (Settings); the caller renders again when it
// changes. There is no units control here any more.
// W7FIX2 3: `partName(id)` is the part's tree name (main.js partOccurrenceName).
// Card L2 (port 2.2, 27.6A): `doc`, the viewer's own lookups (main.js passes its root-scoped document); the page by default.
// Card 2.36 (R4-5A, density per file version): `onDensityChange(density)` hears the person's own density change (the
// field), {value, unit} or null when cleared; a density set in code (setModel's start, a pushed setDensity) is not heard.
// view-cube-axes G2b (KYU-302 S2A): `orientation()` answers the first result row, {label, text} (the text's second line on
// its own line: `.property-row span` is pre-line), or null for none.
export function createPropertiesController({viewer,stage,client = createGeometryClient(),units = () => 'mm',precision = () => 'auto',projectWorld,onHelperChange,onDensityChange = null,partName,orientation = null,doc = globalThis.document} = {}) {
  const document = doc;
  const status = document.querySelector('#properties-status');
  const scopeHost = document.querySelector('#properties-scope');
  const countHost = document.querySelector('#properties-count');
  const resultHost = document.querySelector('#properties-results');
  const detailsHost = document.querySelector('#properties-details-content');
  const densityInput = document.querySelector('#properties-density');
  const boundsControl = document.querySelector('#properties-show-bounds');
  const centroidControl = document.querySelector('#properties-show-centroid');
  const overlay = document.querySelector('#properties-overlay');
  const graphic = overlay.querySelector('svg');
  let model = null, scope = {type:'model'}, density = null, densityError = '';
  let answer = null, error = '', queriedKey = null, pendingKey = null;
  let capabilityLoaded = false, capabilityPromise = null, capabilityEpoch = 0, epoch = 0;
  let serviceTail = Promise.resolve();
  let inspectorOpen = false, showBounds = false, showCentroid = false;
  const needed = () => inspectorOpen || showBounds || showCentroid;
  const key = () => JSON.stringify({bundleId:model?.bundleId,scope,density});
  // Port 2.16d (R4-8A fix 4): the status in plain words, as TX1 row 32 ("Not available from this service") and wave 7
  // row 71 ("Calculating properties…") did for the rest of the menu; no "original CAD", "capability" or "advertise".
  const renderStatus = () => !model ? STATUS_TEXT.noModel
    : densityError || (!capabilityLoaded ? STATUS_TEXT.checking
      : !client.supports('properties') ? STATUS_TEXT.unavailable
        : error || (answer ? (answer.status === 'partial' ? 'Partial result. Some properties are unavailable.' : '')
          : pendingKey ? 'Calculating properties…' : 'Select Properties to calculate original CAD geometry.'));

  function project(point) {
    if (projectWorld) return projectWorld(point);
    if (!viewer?.ready || !globalThis.window?.THREE) return null;
    const canvasRect = viewer.getCanvas().getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const projected = new window.THREE.Vector3(...point).project(viewer.camera.getCamera());
    if (projected.z < -1 || projected.z > 1) return null;
    return [canvasRect.left-stageRect.left+(projected.x+1)*canvasRect.width/2,
      canvasRect.top-stageRect.top+(1-projected.y)*canvasRect.height/2];
  }

  function refreshHelpers() {
    graphic.replaceChildren();
    const bounds = answer?.properties?.bounds, centroid = answer?.properties?.centroid;
    if (showBounds && bounds?.available === true) for (const [start,end] of boundsSegments(bounds.value)) {
      const a = project(start), b = project(end);
      if (!a || !b) continue;
      const line = document.createElementNS('http://www.w3.org/2000/svg','line');
      for (const [name,value] of [['x1',a[0]],['y1',a[1]],['x2',b[0]],['y2',b[1]]]) line.setAttribute(name,String(value));
      graphic.append(line);
    }
    if (showCentroid && centroid?.available === true && vector(centroid.value)) {
      const point = project(centroid.value);
      if (point) graphic.append(centroidMark(point));
    }
    overlay.hidden = graphic.children.length === 0;
  }

  function render() {
    status.textContent = renderStatus();
    // Card P1 (S1 call f): "1 selected part occurrence", "2 selected part occurrences".
    scopeHost.textContent = scope.type === 'model' ? 'Scope: whole model' : scopeText(scope.partIds.length);
    countHost.textContent = answer ? `Parts: ${answer.bodyCount}, sum without union` : 'Parts: unavailable, sum without union';
    for (const [control,enabled,name] of [[boundsControl,showBounds,'bounds'],[centroidControl,showCentroid,'centroid']]) {
      control.checked = enabled;
      // Card TX1 (gap 31): no reason before a model is open (the fix is obvious); the service's refusals stay.
      const reason = !model ? '' : capabilityLoaded && !client.supports('properties') ? 'Not available from this service'
        : answer && answer.properties?.[name]?.available !== true ? plainReason(answer.properties?.[name]?.reason, partName) || 'Original geometry unavailable' : '';
      control.disabled = !model || Boolean(reason);
      control.title = reason;
      control.setAttribute('aria-description',reason);
    }
    resultHost.replaceChildren();
    const first = orientation?.();
    if (first) {
      const row = document.createElement('div'); row.className = 'property-row'; row.dataset.row = 'orientation';
      const heading = document.createElement('strong'); heading.textContent = first.label;
      const value = document.createElement('span'); value.textContent = first.text;
      row.append(heading,value); resultHost.append(row);
    }
    const labels = {bounds:'Overall dimensions',area:'Surface area',volume:'Volume',centroid:'Centroid',mass:'Mass'};
    for (const [name,label] of Object.entries(labels)) {
      const row = document.createElement('div'); row.className = 'property-row';
      const heading = document.createElement('strong'); heading.textContent = label;
      const value = document.createElement('span'); value.textContent = answer ? formatProperty(name,answer.properties?.[name],units(),precision(),{partName}) : 'Unavailable until calculated.';
      row.append(heading,value); resultHost.append(row);
    }
    const lines = answer ? detailLines(answer,{name:model?.name,labels,units:units(),precision:precision(),partName}) : ['No original property result.'];
    detailsHost.replaceChildren(...lines.map(text => { const row = document.createElement('div'); row.textContent = text; return row; }));
    refreshHelpers();
  }

  function invalidate() { epoch += 1; answer = null; error = ''; queriedKey = null; pendingKey = null; refreshHelpers(); }

  function reconcileHelpers() {
    if (!answer) return;
    if (showBounds && answer.properties?.bounds?.available !== true) showBounds = false;
    if (showCentroid && answer.properties?.centroid?.available !== true) showCentroid = false;
    onHelperChange?.();
  }

  function runProperty(work,stillCurrent) {
    const queued = serviceTail.then(() => stillCurrent() ? work() : null);
    serviceTail = queued.then(() => {}, () => {});
    return queued;
  }

  async function ensureCapability() {
    if (capabilityLoaded) return;
    if (capabilityPromise) return capabilityPromise;
    const ticket = ++capabilityEpoch;
    capabilityPromise = client.loadCapabilities().then(() => {
      if (ticket !== capabilityEpoch) return;
      capabilityLoaded = true; capabilityPromise = null; render();
      if (needed()) query();
    });
    return capabilityPromise;
  }

  async function query() {
    if (!model || !needed() || densityError) { render(); return; }
    if (!capabilityLoaded) { void ensureCapability(); render(); return; }
    if (!client.supports('properties')) { render(); return; }
    if (scope.type === 'parts' && (!scope.partIds.length || scope.partIds.length > 64)) {
      error = scope.partIds.length ? 'Select at most 64 part occurrences.' : 'Selected components contain no original parts.';
      render(); return;
    }
    const requestKey = key();
    if (requestKey === queriedKey || requestKey === pendingKey) { render(); return; }
    const ticket = ++epoch, bundleId = model.bundleId, requestedScope = copy(scope);
    pendingKey = requestKey; error = ''; render();
    try {
      const received = await runProperty(() => client.request({bundleId,operation:'properties',scope:requestedScope,density}),
        () => ticket === epoch && requestKey === key() && needed());
      if (!received) return;
      if (ticket !== epoch || requestKey !== key()) return;
      if (!validAnswer(received,bundleId,requestedScope)) throw new Error('Service returned properties for a different or invalid scope.');
      answer = received; queriedKey = requestKey;
      reconcileHelpers();
    } catch (failure) {
      if (ticket !== epoch) return;
      error = `Original properties unavailable: ${failure.message}`;
    } finally {
      if (ticket === epoch) { pendingKey = null; render(); }
    }
  }

  // Card 2.36: `density`, the file's saved density to start from (settings.file().density); none starts empty, as the lab.
  function setModel(next, {density: start = null} = {}) {
    capabilityEpoch += 1; capabilityPromise = null; capabilityLoaded = false;
    const parsed = next ? parseDensity(start) : parseDensity('');
    model = next; scope = {type:'model'}; density = parsed.error ? null : parsed.value; densityError = '';
    densityInput.value = density ? String(density.value) : '';
    showBounds = false; showCentroid = false; invalidate(); render();
    onHelperChange?.();
  }

  function setScope(nextAssembly, componentIds) {
    const next = propertyScope(nextAssembly,componentIds);
    if (JSON.stringify(next) === JSON.stringify(scope)) return false;
    scope = next; invalidate(); render();
    onHelperChange?.();
    if (needed()) void query();
    return true;
  }

  function setDensity(raw) {
    // Card 2.36: a density set in code (a push, anything but the field's text) shows in the field too; a malformed one is
    // taken as none, quietly, as setModel does (CC57: a push shows no error line where the person did nothing).
    const typed = typeof raw === 'string';
    let parsed = parseDensity(raw);
    if (!typed && parsed.error) parsed = {value: null, error: ''};
    if (!typed) { const text = parsed.value ? String(parsed.value.value) : ''; if (densityInput.value !== text) densityInput.value = text; }
    if (JSON.stringify(parsed.value) === JSON.stringify(density) && parsed.error === densityError) return false;
    density = parsed.value; densityError = parsed.error; invalidate(); render();
    onHelperChange?.();
    if (needed() && !densityError) void query();
    return true;
  }

  function setInspectorOpen(next) { inspectorOpen = Boolean(next); if (inspectorOpen) void query(); else render(); }
  function setHelper(kind,next) {
    if (!['bounds','centroid'].includes(kind) || !model || (capabilityLoaded && !client.supports('properties'))) return false;
    if (next && answer && answer.properties?.[kind]?.available !== true) { render(); return false; }
    if (kind === 'bounds') showBounds = Boolean(next); else showCentroid = Boolean(next);
    render(); onHelperChange?.(); if (needed() && !answer) void query();
    return true;
  }

  // Card 2.36: the person's change is saved for this file (not a typing error, which keeps the saved value).
  densityInput.addEventListener('change',event => { if (setDensity(event.target.value) && !densityError) onDensityChange?.(copy(density)); });
  boundsControl.addEventListener('change',event => setHelper('bounds',event.target.checked));
  centroidControl.addEventListener('change',event => setHelper('centroid',event.target.checked));
  render();
  return {setModel,setScope,setDensity,setInspectorOpen,setHelper,refreshHelpers,render,setCapabilities(health) {
    capabilityEpoch += 1; capabilityPromise = null; capabilityLoaded = true; client.setCapabilities(health); render(); if (needed()) void query();
  },get result() {return copy(answer)},get scope() {return copy(scope)},get density() {return copy(density)},
    get helpers() {return {bounds:showBounds,centroid:showCentroid}},
    get visibleHelpers() {return {bounds:showBounds && answer?.properties?.bounds?.available === true,
      centroid:showCentroid && answer?.properties?.centroid?.available === true}}};
}
