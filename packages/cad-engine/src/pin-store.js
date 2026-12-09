import {normalizePin} from './pin-model.js';

// Lab pin store (design D4, BEHAVIOUR 10 and Q11): pins persist per model in the browser so they survive a reload
// for testing. One localStorage key per model source digest. Every read and write is wrapped: when the browser
// refuses storage, pins keep working in memory for the session and the caller is told once.

export const PIN_STORAGE_PREFIX = 'kyumi-cad-lab-pins:';
export const PIN_STORE_VERSION = 1;
export const pinStorageKey = modelKey => `${PIN_STORAGE_PREFIX}${modelKey}`;

// The model's identity for its pins: the STEP source digest, so a reconverted bundle keeps its pins.
export function modelPinKey(payload) {
  const digest = payload?.contract?.sourceDigest;
  if (typeof digest === 'string' && digest) return digest;
  return typeof payload?.bundleId === 'string' && payload.bundleId ? `bundle-${payload.bundleId}` : null;
}

// Card 2.27 (b): `persist` false (the host owns the pins, lab-services.js labKeepsInBrowser) keeps them in memory only:
// nothing is read from or written to browser storage, and there is no storage failure to report.
export function createPinStore({getStorage = () => globalThis.localStorage, onFailure = () => {}, persist = true} = {}) {
  // The session copy of every model's pins opened so far. After a storage failure it is the only copy.
  const memory = new Map();
  let key = null;
  let degraded = false;
  const fail = error => {
    const first = !degraded;
    degraded = true;
    if (first) onFailure(error);
  };
  const storage = () => {
    const found = getStorage();
    if (!found) throw new Error('Browser storage is unavailable.');
    return found;
  };
  function read(modelKey) {
    if (memory.has(modelKey)) return memory.get(modelKey);
    let pins = [];
    if (!persist) { memory.set(modelKey, pins); return pins; }
    try {
      const raw = storage().getItem(pinStorageKey(modelKey));
      if (raw) {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        pins = (Array.isArray(parsed?.pins) ? parsed.pins : []).map(normalizePin).filter(Boolean);
      }
    } catch (error) { fail(error); }
    memory.set(modelKey, pins);
    return pins;
  }
  function write() {
    if (!key) return false;
    if (!persist) return true;
    try {
      storage().setItem(pinStorageKey(key), JSON.stringify({v: PIN_STORE_VERSION, pins: memory.get(key) || []}));
      return true;
    } catch (error) { fail(error); return false; }
  }
  const copy = value => structuredClone(value);
  return {
    open(modelKey) { key = modelKey || null; return key ? copy(read(key)) : []; },
    close() { key = null; },
    list() { return key ? copy(memory.get(key) || []) : []; },
    get(id) { const pin = key ? (memory.get(key) || []).find(item => item.id === id) : null; return pin ? copy(pin) : null; },
    add(pin) {
      const clean = normalizePin(pin);
      if (!key || !clean) return null;
      memory.set(key, [...(memory.get(key) || []).filter(item => item.id !== clean.id), clean]);
      write();
      return copy(clean);
    },
    // Replace a stored pin where it is (a dragged or reset head keeps the pin's place in the list and drawing order).
    update(pin) {
      const clean = normalizePin(pin);
      if (!key || !clean) return null;
      const list = memory.get(key) || [];
      if (!list.some(item => item.id === clean.id)) return this.add(clean);
      memory.set(key, list.map(item => item.id === clean.id ? clean : item));
      write();
      return copy(clean);
    },
    remove(id) {
      if (!key) return false;
      const before = memory.get(key) || [];
      const after = before.filter(item => item.id !== id);
      if (after.length === before.length) return false;
      memory.set(key, after);
      write();
      return true;
    },
    get key() { return key; },
    // True once the browser refused a read or write: pins then live in memory only.
    get degraded() { return degraded; },
  };
}
