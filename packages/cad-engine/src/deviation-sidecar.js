import {isNonAnalyticFaceType} from './pin-model.js';

// The deviation sidecar a host's load request may carry (use-measured-pick-window design Decision 3; plan S3.3; the
// server half is restapi deliver-cad-deviation-sidecar): each non-analytic face's measured drawn-mesh deviation, fetched
// beside the display under the load's signal. The model never waits for it: it applies only when it is in by the time
// the model is shown and is valid for that model; otherwise the floors apply (pin-model.js faceTolerances), the reason
// is logged once on the console, nothing is shown to the person and the load never fails for it. No Three.js, no DOM.

// Every reader's rules (the shared window contract's `sidecar`, test/fixtures/window-contract.json, pins these three).
export const DEVIATION_ALGORITHM = 'kyumi-deviation-v1';
export const DEVIATION_MAX_BYTES = 1024 * 1024;
export const DEVIATION_MAX_MM = 50;
const SIDECAR_KEYS = ['bundleId', 'generation', 'algorithm', 'faces'];
const ENTRY_KEYS = ['partId', 'face', 'deviationMm'];

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasKeys = (value, keys) => keys.every(key => Object.hasOwn(value, key));
const ignored = reason => ({table: null, reason});

// A parsed sidecar checked against the decoded display `payload`: {table: Map partId -> Map face -> mm, reason: null},
// or {table: null, reason} when any rule fails, which ignores the whole sidecar. The rules are every reader's (the four
// keys, extra keys ignored; the payload's bundle id and generation; the algorithm; parts that exist, face indexes in
// range, no face twice; finite values from 0 to 50 mm) plus the engine's own: a named face is non-analytic.
export function checkDeviationSidecar(value, payload) {
  if (!isRecord(value) || !hasKeys(value, SIDECAR_KEYS)) return ignored('invalid');
  const bundleId = payload?.bundleId;
  const generation = payload?.generation ?? bundleId;
  if (typeof value.bundleId !== 'string' || value.bundleId !== bundleId || value.generation !== generation) return ignored('mismatch');
  if (value.algorithm !== DEVIATION_ALGORITHM) return ignored('algorithm');
  if (!Array.isArray(value.faces)) return ignored('invalid');
  const faceTypes = new Map((payload?.shapes?.parts || []).map(part => [part?.id, part?.shape?.face_types || null]));
  const table = new Map();
  for (const entry of value.faces) {
    if (!isRecord(entry) || !hasKeys(entry, ENTRY_KEYS)) return ignored('invalid');
    const {partId, face, deviationMm} = entry;
    if (typeof partId !== 'string' || !faceTypes.has(partId)) return ignored('unknown_part');
    const types = faceTypes.get(partId);
    if (!Number.isInteger(face) || face < 0 || face >= (types?.length || 0)) return ignored('face_range');
    if (typeof deviationMm !== 'number' || !Number.isFinite(deviationMm) || deviationMm < 0 || deviationMm > DEVIATION_MAX_MM) return ignored('value');
    if (table.get(partId)?.has(face)) return ignored('duplicate');
    if (!isNonAnalyticFaceType(types[face])) return ignored('analytic');
    if (!table.has(partId)) table.set(partId, new Map());
    table.get(partId).set(face, deviationMm);
  }
  return {table, reason: null};
}

const refusal = reason => Object.assign(new Error(reason), {sidecarReason: reason});

// The body as JSON, read to at most DEVIATION_MAX_BYTES: a Content-Length above it is refused before reading, and the
// bytes are counted as they arrive.
export async function readDeviationBody(response) {
  if (!response || typeof response !== 'object') throw refusal('failed');
  const cancel = () => { try { void response.body?.cancel?.()?.catch?.(() => {}); } catch { /* nothing to free */ } };
  if (!response.ok) { cancel(); throw refusal(`refused (HTTP ${response.status})`); }
  const declared = Number(response.headers?.get?.('content-length') ?? 0);
  if (declared > DEVIATION_MAX_BYTES) { cancel(); throw refusal('too_large'); }
  let bytes;
  if (typeof response.body?.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > DEVIATION_MAX_BYTES) { void reader.cancel().catch(() => {}); throw refusal('too_large'); }
      chunks.push(value);
    }
    bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  } else {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > DEVIATION_MAX_BYTES) throw refusal('too_large');
    bytes = new Uint8Array(buffer);
  }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw refusal('invalid'); }
}

const logIgnored = reason => console.warn(`The deviation sidecar was ignored (${reason}); picks and pins keep the floor tolerances.`);

// The load's sidecar read, started now beside the display: `request` is the host's LoadRequest, whose `deviation`
// ({fetch(signal)}, index.d.ts) is read once here; `loadSignal` the load's signal, which stops the read too. Null without
// a sidecar. `take(payload)`, at the moment the model is shown, answers the checked table, or null (logged once) when it
// is not in yet (it is then stopped: nothing applies later), failed or is not valid for `payload`. `abort()` stops a read
// still running (the load ended).
export function startDeviationRead(request, loadSignal = null) {
  let fetchSidecar = null;
  try {
    const source = request?.deviation;
    fetchSidecar = typeof source?.fetch === 'function' ? source.fetch.bind(source) : null;
  } catch {
    fetchSidecar = null; // A host getter that throws: no sidecar, as with none given.
  }
  if (!fetchSidecar) return null;
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (loadSignal?.aborted) controller.abort();
  else loadSignal?.addEventListener?.('abort', stop, {once: true});
  const state = {settled: false, value: undefined, reason: null};
  const done = Promise.resolve()
    .then(() => fetchSidecar(controller.signal))
    .then(response => readDeviationBody(response))
    .then(value => { state.value = value; },
      error => { state.reason = controller.signal.aborted ? 'aborted' : error?.sidecarReason || 'failed'; })
    .finally(() => {
      state.settled = true;
      loadSignal?.removeEventListener?.('abort', stop);
    });
  let taken = false;
  return {
    done,
    take(payload) {
      if (taken) return null;
      taken = true;
      if (!state.settled) {
        controller.abort();
        logIgnored('not in when the model was shown');
        return null;
      }
      if (state.reason) { logIgnored(state.reason); return null; }
      const {table, reason} = checkDeviationSidecar(state.value, payload);
      if (!table) logIgnored(reason);
      return table;
    },
    abort() { controller.abort(); },
  };
}
