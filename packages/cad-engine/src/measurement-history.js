import {entityKey} from './cad-state.js';

export const MEASUREMENT_HISTORY_LIMIT = 50;
// TX1 review 2 m1 (text-changes.md rows 60 and 69): one wording for Save result's tooltip and its refusal.
export const historyFullReason = (limit = MEASUREMENT_HISTORY_LIMIT) => `History is full (${limit}). Remove one to save.`;
// Card TX1 item 14 (27 Sep ruling 3): up to 10 tags can be kept (Settings' Kept tags, 1 to 10, default 10). The overlay
// draws every kept tag up to this most; the setting only refuses new keeps.
export const KEPT_OVERLAY_LIMIT = 10;
// One refusal line (turn 4 1C-a; TURN3-REVIEW R1-30), with the count of kept tags in figures ("1 tag is kept." for one).
// Review m5 (coordinator call, vetoable): with the limit lowered in Settings (under 10) and the kept tags at or over it,
// removing one may not be enough, so the line names the limit instead.
export const keptLimitReason = (count, limit = KEPT_OVERLAY_LIMIT) => `${count} ${count === 1 ? 'tag is' : 'tags are'} kept. `
  + (limit < KEPT_OVERLAY_LIMIT && count >= limit ? `The limit is ${limit}.` : 'Remove one to keep this.');
export const KEPT_LIMIT_REASON = keptLimitReason(KEPT_OVERLAY_LIMIT);
// A new keep is refused while the kept tags reach the limit; a limit lowered below them removes nothing.
export const keepRefused = (keptCount, limit = KEPT_OVERLAY_LIMIT) => keptCount >= Math.max(1, Math.min(KEPT_OVERLAY_LIMIT, limit));

const copy = value => structuredClone(value);
// A point pick's key includes its snap and point (card F3), so de-duplication never merges two snaps on one edge.
const refKey = entity => entityKey(entity);

// Card MX3a item 4: a single vertex's (or point's) X, Y and Z are one measurement, whichever axis is chosen.
const VERTEX_AXES = new Set(['x', 'y', 'z']);
const sameKind = (a, b) => a === b || (VERTEX_AXES.has(a) && VERTEX_AXES.has(b));

// The same measurement: model, references in order and result kind (card F4 change 7 keeps the active result without
// saving it twice). A total (card MX3a item 4) is the same when its refs and its mode (the result id) are.
export function sameMeasurement(record, {bundleId, generation, entities = [], result} = {}) {
  return Boolean(record && result && record.bundleId === bundleId && record.generation === generation && sameKind(record.result?.id, result.id)
    && record.entities?.length === entities.length && record.entities.every((entity, index) => refKey(entity) === refKey(entities[index])));
}

export function createMeasurementHistory(limit = MEASUREMENT_HISTORY_LIMIT, {keptLimit = () => KEPT_OVERLAY_LIMIT, onChange = () => {}} = {}) {
  let records = [];
  // Card 2.10a: each change the person makes (save, keep, remove, clear) is told, so a host can keep the list; a new model
  // and a restore are not changes of theirs.
  const changed = outcome => { if (outcome === undefined || outcome === true || outcome?.ok) { try { onChange(); } catch (error) { console.error(error); } } return outcome; };
  const keptCount = () => records.filter(item => item.kept).length;
  const refusal = () => ({ok:false, reason:keptLimitReason(keptCount(), Math.max(1, Math.min(KEPT_OVERLAY_LIMIT, keptLimit())))});
  let nextId = 1;
  let previewId = null;
  // Card TX1 item 8 (review M1, m6): every keep takes the next number (keptSeq); it never restarts, not even for a new
  // model (ids do), so "kept since Measure went off" is keptSeq above the number at that moment, and a record kept again
  // later counts as new.
  let keepSeq = 0;
  // 2.10a review fix 6: the record added, with no change told (save tells it; saveAndKeep tells its one change once).
  function add({bundleId, generation, entities, result, frame = null, method = null, toleranceMm = null, notes = [], resolutions = null, cut = null, axes = null, coordinates = null}) {
    if (records.length >= limit) return {ok:false, reason:historyFullReason(limit)};
    if (!result || typeof result.value !== 'number' || !Number.isFinite(result.value)) return {ok:false, reason:'Choose an available result first.'};
    const record = copy({id:nextId++, bundleId, generation, entities, result, frame, method, toleranceMm, notes, kept:false,
      ...(Array.isArray(resolutions) && resolutions.some(Boolean) ? {resolutions} : {}), ...(cut ? {cut} : {}),
      ...(Array.isArray(axes) && axes.length === 3 ? {axes, ...(coordinates === 'local' ? {coordinates} : {})} : {})});
    records = [...records, record];
    return {ok:true, record:copy(record)};
  }
  return {
    get records() { return copy(records); },
    get preview() { return copy(records.find(record => record.id === previewId) || null); },
    get kept() { return copy(records.filter(record => record.kept).slice(0, KEPT_OVERLAY_LIMIT)); },
    get full() { return records.length >= limit; },
    // `resolutions` (card F3): for each point pick, the service's resolution (method, resolved point, distance moved,
    // tolerance), else null. Records saved without it (entity picks only) load as before.
    // `cut` (card MX2, gap 16): a result on a cut surface keeps the cut that made it (pin-model.js saved-cut form).
    // `axes` (card MX3a item 4, coordinator call 1): a single vertex's or point's X, Y and Z results; `result` stays its X,
    // so the numeric rule holds and older records load unchanged. A total (item 4) is a plain record: its result's id is
    // the mode (aggregate_length, aggregate_area) and its entities the total's refs.
    // `coordinates: 'local'` (review m5): a vertex kept in Local keeps its local coordinates, and says so.
    save(input) { return changed(add(input)); },
    keep(id, next) {
      const record = records.find(item => item.id === id);
      if (!record) return {ok:false, reason:'History record is unavailable.'};
      if (next && !record.kept && keepRefused(keptCount(), keptLimit())) return refusal();
      records = records.map(item => item.id === id ? {...item, kept:Boolean(next), ...(next && !item.kept ? {keptSeq:++keepSeq} : {})} : item);
      return changed({ok:true});
    },
    // Save result and Keep in one step (the keep control on the tag). A matching record is kept instead of saved again;
    // with three kept already nothing is saved.
    saveAndKeep(input) {
      const existing = records.find(record => sameMeasurement(record, input));
      if (existing?.kept) return {ok:true, record:copy(existing), saved:false};
      if (keepRefused(keptCount(), keptLimit())) return refusal();
      let id = existing?.id;
      if (!existing) {
        const saved = add(input); // 2.10a review fix 6: one change for the click, told below
        if (!saved.ok) return saved;
        id = saved.record.id;
      }
      records = records.map(item => item.id === id ? {...item, kept:true, keptSeq:++keepSeq} : item);
      return changed({ok:true, record:copy(records.find(item => item.id === id)), saved:!existing});
    },
    remove(id) { const before = records.length; records = records.filter(item => item.id !== id); if (previewId === id) previewId = null; return changed(records.length !== before); },
    clear() { const had = records.length > 0; records = []; previewId = null; if (had) changed(); },
    // Card 2.10a (6.3b): the host's kept list for this model, in its order, each record a new id here; kept ones stay kept
    // (in order, up to the kept limit), the list up to its limit. Not a change of the person's.
    restore(list = []) {
      let kept = 0;
      records = (Array.isArray(list) ? list : []).filter(record => record && typeof record.result?.value === 'number' && Number.isFinite(record.result.value)).slice(0, limit)
        .map(record => { const keep = Boolean(record.kept) && kept < KEPT_OVERLAY_LIMIT; if (keep) kept += 1;
          return copy({...record, id: nextId++, kept: keep, ...(keep ? {keptSeq: ++keepSeq} : {})}); });
      previewId = null;
      return records.length;
    },
    setPreview(id) { previewId = records.some(record => record.id === id) ? id : null; return this.preview; },
    newModel() { records = []; nextId = 1; previewId = null; },
  };
}
