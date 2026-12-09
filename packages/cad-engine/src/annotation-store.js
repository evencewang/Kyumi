import {normalizeAnnotation} from './annotation-model.js';
import {modelPinKey} from './pin-store.js';

// Card GT1a build 1: the GT1 annotation store, on pin-store.js's pattern. Items persist per model in the browser, one
// localStorage key per model, `kyumi-cad-lab-annotations:<modelKey>` where modelKey is the digest pins use
// (modelPinKey). Every read and write is wrapped: when the browser refuses storage, items keep working in memory for the
// session and the caller is told once.

export const ANNOTATION_STORAGE_PREFIX = 'kyumi-cad-lab-annotations:';
export const ANNOTATION_STORE_VERSION = 1;
export const annotationStorageKey = modelKey => `${ANNOTATION_STORAGE_PREFIX}${modelKey}`;
// The same model identity as pins (the STEP source digest), so a reconverted bundle keeps its annotations.
export const modelAnnotationKey = modelPinKey;

// Review Minor 8: a stored list that cannot be read is kept under a backup key before anything overwrites it. GT1b review
// Minor 2: one fixed backup key per model, written only when its text differs (reopening never piles up copies).
export const annotationBackupKey = modelKey => `${ANNOTATION_STORAGE_PREFIX}${modelKey}:unreadable`;
// The previous build's backups, one per unreadable read: `<key>:unreadable-<time>`.
const oldBackupPrefix = modelKey => `${annotationBackupKey(modelKey)}-`;

// AN1-GT1 review2, Minor 10: the previous build's timestamped backups for a model go; the oldest becomes the one backup
// when there is none yet (it may hold the user's items). Wrapped: storage without key() is left alone.
export function tidyOldBackups(storage, modelKey) {
  if (typeof storage?.key !== 'function' || !Number.isInteger(storage.length)) return 0;
  const prefix = oldBackupPrefix(modelKey);
  const old = [];
  for (let index = 0; index < storage.length; index++) { const name = storage.key(index); if (name?.startsWith(prefix)) old.push(name); }
  if (!old.length) return 0;
  old.sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)));
  if (storage.getItem(annotationBackupKey(modelKey)) === null) storage.setItem(annotationBackupKey(modelKey), storage.getItem(old[0]));
  for (const name of old) storage.removeItem(name);
  return old.length;
}
// Whether an unreadable text replaces the backup: only when there is none, or the backup holds nothing more than the
// readable list that stays (review2 Minor 10: a second unreadable text never overwrites the copy that held the items).
export const backupTakes = ({backup, raw, kept}) => backup !== raw && (backup === null || backup === kept);

// Another tab's change as a delta (AN1-GT1 review2, Minor 6): the items it added or changed (by id) and the ids it removed,
// from `before` (the list this tab's history holds now) to `after` (the store's list once the other tab's write is read).
export function annotationsDelta(before = [], after = []) {
  const was = new Map(before.map(item => [item.id, JSON.stringify(item)]));
  const now = new Set(after.map(item => item.id));
  return {set: after.filter(item => was.get(item.id) !== JSON.stringify(item)), removed: [...was.keys()].filter(id => !now.has(id))};
}
// A list with a delta applied: removed ids go, changed items are replaced in place, new ones are added at the end.
export function applyAnnotationsDelta(list = [], {set = [], removed = []} = {}) {
  const gone = new Set(removed);
  const byId = new Map(set.map(item => [item.id, item]));
  const kept = list.filter(item => !gone.has(item.id)).map(item => byId.get(item.id) || item);
  const have = new Set(kept.map(item => item.id));
  return [...kept, ...set.filter(item => !have.has(item.id))];
}
// The lab's external hook: every state in `inspection` (createInspectionState) takes the other tab's delta, so this tab's
// Undo and Redo apply only its own steps and the other tab's items survive them.
export function takeExternalAnnotations(inspection, items) {
  const delta = annotationsDelta(inspection.value.annotations || [], items);
  if (!delta.set.length && !delta.removed.length) return false;
  inspection.rebase(snapshot => (Array.isArray(snapshot?.annotations) ? {...snapshot, annotations: applyAnnotationsDelta(snapshot.annotations, delta)} : snapshot));
  return true;
}

// `onExternalChange` runs when another tab wrote this model's items (a storage event); the store has taken them by then.
// Card 2.27 (b): `persist` false (the host owns the annotations, lab-services.js labKeepsInBrowser) keeps them in memory
// only: no browser storage read, write, backup or tidy, and no other tab's storage event to hear.
export function createAnnotationStore({getStorage = () => globalThis.localStorage, onFailure = () => {}, onExternalChange = () => {}, events = globalThis, persist = true} = {}) {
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
    let items = [];
    if (!persist) { memory.set(modelKey, items); return items; }
    try {
      const raw = storage().getItem(annotationStorageKey(modelKey));
      if (raw) {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        items = (Array.isArray(parsed?.items) ? parsed.items : []).map(normalizeAnnotation).filter(Boolean);
        const whole = Array.isArray(parsed?.items) && items.length === parsed.items.length;
        if (!whole) {
          try {
            const kept = JSON.stringify({v: ANNOTATION_STORE_VERSION, items});
            if (backupTakes({backup: storage().getItem(annotationBackupKey(modelKey)), raw, kept})) storage().setItem(annotationBackupKey(modelKey), raw);
          } catch (error) { fail(error); }
        }
      }
    } catch (error) { fail(error); }
    memory.set(modelKey, items);
    return items;
  }
  function write() {
    if (!key) return false;
    if (!persist) return true;
    try {
      storage().setItem(annotationStorageKey(key), JSON.stringify({v: ANNOTATION_STORE_VERSION, items: memory.get(key) || []}));
      return true;
    } catch (error) { fail(error); return false; }
  }
  const copy = value => structuredClone(value);
  // Another tab wrote the open model's key: read it again (the other tab's list wins; this tab's writes come after it).
  if (persist) events?.addEventListener?.('storage', event => {
    if (!key || event.key !== annotationStorageKey(key)) return;
    memory.delete(key);
    read(key);
    onExternalChange();
  });
  return {
    open(modelKey) {
      key = modelKey || null;
      if (key && persist) { try { tidyOldBackups(storage(), key); } catch { /* storage off: nothing to tidy */ } }
      return key ? copy(read(key)) : [];
    },
    close() { key = null; },
    list() { return key ? copy(memory.get(key) || []) : []; },
    get(id) { const item = key ? (memory.get(key) || []).find(entry => entry.id === id) : null; return item ? copy(item) : null; },
    add(item) {
      const clean = normalizeAnnotation(item);
      if (!key || !clean) return null;
      memory.set(key, [...(memory.get(key) || []).filter(entry => entry.id !== clean.id), clean]);
      write();
      return copy(clean);
    },
    // Replace a stored item where it is (an edit or a drag keeps its place in the list and the drawing order).
    update(item) {
      const clean = normalizeAnnotation(item);
      if (!key || !clean) return null;
      const list = memory.get(key) || [];
      if (!list.some(entry => entry.id === clean.id)) return this.add(clean);
      memory.set(key, list.map(entry => entry.id === clean.id ? clean : entry));
      write();
      return copy(clean);
    },
    remove(id) {
      if (!key) return false;
      const before = memory.get(key) || [];
      const after = before.filter(entry => entry.id !== id);
      if (after.length === before.length) return false;
      memory.set(key, after);
      write();
      return true;
    },
    // Undo and Redo (card item 11): the snapshot's item list written back as it was, by id (items it lacks are removed,
    // the others added or updated), in the snapshot's order, with one write. Malformed entries are dropped.
    restore(items) {
      if (!key) return [];
      const seen = new Set();
      const clean = (Array.isArray(items) ? items : []).map(normalizeAnnotation).filter(item => item && !seen.has(item.id) && seen.add(item.id));
      memory.set(key, clean);
      write();
      return copy(clean);
    },
    get key() { return key; },
    // True once the browser refused a read or write: items then live in memory only.
    get degraded() { return degraded; },
  };
}
