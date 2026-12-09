// Who raised a pin (card L1; DECISIONS "Pin head: the raiser's face in a severity ring", 25 September). The head shows
// the raiser's initials. The lab has no people, so a local "Raised as" setting stands in: a name (default "Jimmy K",
// initials "JK"). Initials only (card S1; DECISIONS "Six open calls" 4A, Jimmy: "there isnt support on avatars yet so
// just focus on initials is fine"): no photo stand-in and no photo choice; a pin saved with a photo shows its initials.
// Pure apart from the storage passed in.

export const DEFAULT_RAISER_NAME = 'Jimmy K';
export const RAISER_NAME_MAX = 60;
export const RAISER_STORAGE_KEY = 'kyumi-cad-lab-raised-as';

// The first letters of the first two words, upper case, as the app's avatar (initialsFor, src/lib/author-utils.ts);
// '?' for an empty name. Letters outside the basic plane stay whole.
export function initialsOf(name) {
  const words = typeof name === 'string' ? name.trim().split(/\s+/).filter(Boolean) : [];
  if (!words.length) return '?';
  return words.slice(0, 2).map(word => Array.from(word)[0].toUpperCase()).join('');
}

// A stored `raisedBy`, cleaned: {name, initials}, or null when it names nobody. Initials are kept as stored (at most
// three letters), else derived from the name. A stored photo (pins saved before card S1) is dropped.
export function normalizeRaiser(value) {
  if (!value || typeof value !== 'object') return null;
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, RAISER_NAME_MAX) : '';
  const stored = typeof value.initials === 'string' ? Array.from(value.initials.trim().toUpperCase()).slice(0, 3).join('') : '';
  if (!name && !stored) return null;
  return {name, initials: stored || initialsOf(name)};
}

// The setting as stored ({name}), cleaned. An empty name means the default; an old stored face choice is dropped.
export function normalizeRaiserSetting(value) {
  const name = typeof value?.name === 'string' ? value.name.trim().slice(0, RAISER_NAME_MAX) : '';
  return {name: name || DEFAULT_RAISER_NAME};
}

// The person a setting stands for, as a pin stores it.
export function raiserFromSetting(setting) {
  const {name} = normalizeRaiserSetting(setting);
  return {name, initials: initialsOf(name)};
}

// The "Raised as" setting, kept in browser storage. Every read and write is wrapped: without storage it lives for the
// session only.
export function createRaiserSetting({getStorage = () => globalThis.localStorage} = {}) {
  let setting = normalizeRaiserSetting(null);
  try {
    const raw = getStorage()?.getItem(RAISER_STORAGE_KEY);
    if (raw) setting = normalizeRaiserSetting(JSON.parse(raw));
  } catch { /* unreadable storage: the default stands */ }
  return {
    get setting() { return {...setting}; },
    get raiser() { return raiserFromSetting(setting); },
    set(next) {
      setting = normalizeRaiserSetting({...setting, ...next});
      try { getStorage()?.setItem(RAISER_STORAGE_KEY, JSON.stringify(setting)); } catch { /* kept for the session */ }
      return {...setting};
    },
  };
}

// The face a pin shows: whoever raised it, else (a pin saved before card L1, or the draft being placed) the current
// setting's person. Old pins are never rewritten.
export const shownRaiser = (pin, current) => normalizeRaiser(pin?.raisedBy) || normalizeRaiser(current) || raiserFromSetting(null);
