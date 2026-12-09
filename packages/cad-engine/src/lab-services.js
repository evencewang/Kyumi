// Card L4 (port 2.4, 25.7A, design D2 "ViewerServices"): the lab's own services, the defaults createViewer falls back to.
// Each reproduces what the lab page does today (browser storage, the lab API at /api, no people, no server pins), so the
// lab page runs on the same module as the app, with the app passing its own (D1 "The lab page"). Pure apart from the
// storage, fetch and window handed in; nothing here touches the DOM when imported.
import {PANEL_KEYS, patchFileSettings, patchPersonSettings, PERSON_DEFAULTS, readFileSettings, readPersonSettings} from './preferences.js';
import {createRaiserSetting} from './raiser.js';
import {normalizeTheme, readTheme, resolveTheme, saveTheme, THEME_KEY} from './theme.js';

// The page's browser storage, or null where it is blocked (every store already degrades to memory without it).
export const labStorage = () => { try { return globalThis.localStorage; } catch { return null; } };
const globalFetch = (...args) => fetch(...args);

// model: the lab API's conversion. A file goes to /api/import (the X-Filename header), no file is the sample part
// (/api/demo); the Response is the display binary the module reads with readDisplayResponse (display-format.js).
export function createLabModel({fetchImpl = globalFetch} = {}) {
  return {
    load(request = {}, {signal} = {}) {
      const {file} = request;
      return fetchImpl(file ? '/api/import' : '/api/demo', file ? {
        method: 'POST',
        headers: {'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name)},
        body: file,
        signal,
      } : {signal});
    },
  };
}

// geometry: the lab API's measuring service. health() is its capability answer; measure() posts one request and answers
// the service's JSON, with `ok` false when the service refused it (an HTTP error), so a caller reads one flag. Card L23
// (E1A): a refusal also carries its HTTP `status` and its Retry-After (`retryAfter`, the header as sent), and a body that
// is not JSON (a proxy's 503 page) still answers `ok` false.
export function createLabGeometry({fetchImpl = globalFetch} = {}) {
  const service = {
    async health({signal} = {}) {
      const response = await fetchImpl('/api/health', {signal});
      if (!response.ok) throw new Error('Health unavailable');
      return response.json();
    },
    async measure(body, {signal} = {}) {
      const response = await fetchImpl('/api/measure', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal});
      if (response.ok) return response.json();
      const answer = await response.json().catch(() => ({code: 'unavailable', error: `The measuring service answered ${response.status}.`}));
      return {...answer, ok: false, status: response.status, retryAfter: response.headers?.get?.('Retry-After') ?? null};
    },
  };
  // CC85: the lab's own measure is marked, so the viewer keeps the freeze's behaviour on the lab page (no quiet retries).
  service.measure.lab = true;
  return service;
}

// Card 2.27 (b): the pins and annotations services the lab made itself. With them the lab keeps its own pins and GD&T
// items in browser storage, as the lab page always did; a host that brings its own (the app: the server owns them) gets
// memory-only stores, so no server data stays in the browser across sessions or people.
const LAB_MADE = new WeakSet();
const labMade = service => { LAB_MADE.add(service); return service; };
// True when the lab keeps `name` ('pins' or 'annotations') in browser storage: the host left the service out or passed
// the lab's own (createLabServices). Read on the services as the host passed them, before withLabDefaults.
export const labKeepsInBrowser = (services, name) => !services?.[name] || LAB_MADE.has(services[name]);

// pins: the lab keeps its pins in browser storage itself (pin-store.js), so its service answers at once with what it was
// given; there is no other person to be stale against, and the tile's trash deletes without a question (L14: "lab
// default: no confirm, as today").
export function createLabPins() {
  return labMade({
    async move(issueId, spot, expectedVersion) { return {...spot, issueId, version: expectedVersion}; },
    async saveDrawings(issueId, change, expectedVersion) { return {issueId, version: expectedVersion, change}; },
    async requestDelete() { return true; },
  });
}

// annotations: kept in browser storage by the lab itself (annotation-store.js); the service accepts.
export function createLabAnnotations() {
  return labMade({
    async save(item) { return {...item}; },
    async remove() {},
  });
}

// measurements: the lab keeps its measurement history for the session only (measurement-history.js); nothing is loaded.
export function createLabMeasurements() {
  return {
    async load() { return {bundleId: null, items: []}; },
    async save() {},
  };
}

// settings: the lab's stores (preferences.js), read synchronously. Card L22 (port 2.11; R4-5A, 21.5A): two records, the
// person's (the record's person keys and the lab's own keys for the Measure switches, tag chips, line colour, snap and
// view pill) and the file's (Display and Up axis; the lab keeps no per-file store, so they are the same stored record);
// a patch writes only the fields it names. The panel states (parts tree, side card) are not kept: the lab page answers
// their defaults, so every model and every reload opens them as the freeze did (frame.js: "The state is per session"; the
// tree opens for each new model, tree.js); a host's service keeps them for the person (21.5A).
export function createLabSettings({storage = labStorage()} = {}) {
  const panels = Object.fromEntries(PANEL_KEYS.map(key => [key, PERSON_DEFAULTS[key]]));
  return {
    person: () => ({...readPersonSettings(storage), ...panels}),
    file: () => readFileSettings(storage),
    patch: fields => patchPersonSettings(storage, fields),
    patchFile: fields => patchFileSettings(storage, fields),
  };
}

// orientation (view-cube-axes G2b): the lab page keeps Up and Front in memory, for this viewer only; a save answers nothing,
// so the viewer keeps what it shows (the person, now). Marked as the lab's own: the viewer then knows the orientation from the
// start and lets the person change it (a host's service is greyed until the host says it).
export function createLabOrientation() {
  return labMade({save: async () => undefined});
}

// theme: the lab page's Light, Dark or System choice (theme.js, stored), resolved against the system. The lab page owns
// its theme like the app does: it writes the dark class and colour scheme on <html> (as the early script in index.html
// does before the first frame), so the module only reads current() and hears subscribe(). `choice()` and `choose()` are
// the lab's own Theme row (options.ownThemeRow); another tab's choice and the system's change arrive too.
export function createLabTheme({storage = labStorage(), win = globalThis, doc = globalThis.document} = {}) {
  const dark = win.matchMedia?.('(prefers-color-scheme: dark)');
  let choice = readTheme(storage);
  let current = resolveTheme(choice, dark?.matches);
  const listeners = new Set();
  const paint = () => {
    const root = doc?.documentElement;
    if (!root) return;
    root.classList.toggle('dark', current === 'dark');
    root.style.colorScheme = current;
  };
  // The page starts painted as the lab page always started: the early script in index.html set the class before the first
  // frame; the colour scheme (native controls, scrollbars) is set here, as main.js's first applyTheme did.
  paint();
  const settle = (next, {persist = false} = {}) => {
    choice = normalizeTheme(next);
    if (persist) saveTheme(storage, choice);
    const was = current;
    current = resolveTheme(choice, dark?.matches);
    paint();
    for (const listener of [...listeners]) listener(current, {choice, changed: was !== current});
  };
  // The page is listened to only while someone listens here (a viewer disposed takes its subscription with it).
  const onSystem = () => { if (choice === 'system') settle('system'); };
  const onStorage = event => { if (event.key === THEME_KEY || event.key === null) settle(event.newValue); };
  const watch = on => {
    const verb = on ? 'addEventListener' : 'removeEventListener';
    dark?.[verb]?.('change', onSystem);
    win[verb]?.('storage', onStorage);
  };
  // Unwatched, the stored choice and the system are read afresh (another tab or the system may have changed them).
  const fresh = () => { if (!listeners.size) { choice = readTheme(storage); current = resolveTheme(choice, dark?.matches); } };
  return {
    current: () => { fresh(); return current; },
    subscribe(listener) {
      fresh();
      if (!listeners.size) watch(true);
      listeners.add(listener);
      return () => { if (listeners.delete(listener) && !listeners.size) watch(false); };
    },
    choice: () => { fresh(); return choice; },
    choose: (next, {persist = true} = {}) => settle(next, {persist}),
  };
}

// host: the lab page's frame. setMode writes the header's mode line, the lab page has no Close, its own discard question
// is the module's (options.ownDiscardQuestion), the raiser is the "Raised as" setting, keys always reach the viewer,
// and full screen is the browser's, of the whole page.
// Card 03a (KYU-230, supersedes 2.60's own mode and its fullscreenTop / fullscreenTarget): toggleFullScreen() leaves the
// browser's full screen, or enters it on the page's root and locks Escape where the browser can (Chromium: a short Esc
// stays the viewer's, a held Esc leaves). A refused request does nothing.
export function createLabHost({storage = labStorage(), doc = globalThis.document} = {}) {
  const raiser = createRaiserSetting({getStorage: () => storage});
  return {
    setMode(word) { const line = doc?.querySelector?.('#mode-status'); if (line) line.textContent = `${word}, local preview`; },
    close() {},
    async askDiscard() { return false; },
    // Card 2.34: marked as the lab's own, so the module keeps its "Raised as" setting on the lab page.
    user: Object.assign(() => { const {name, initials} = raiser.raiser; return {id: 'lab', name, initials}; }, {labDefault: true}),
    keyScope: () => 'viewer',
    toggleFullScreen() {
      void (async () => {
        try {
          if (doc?.fullscreenElement) { await doc.exitFullscreen(); return; }
          await doc?.documentElement?.requestFullscreen?.();
          if (doc?.fullscreenElement) await globalThis.navigator?.keyboard?.lock?.(['Escape']);
        } catch { /* refused: nothing changes */ }
      })();
    },
  };
}

// The options a host that says nothing gets: the lab's own chrome and questions, no phone, no test handle.
export const LAB_OPTIONS = Object.freeze({labChrome: true, ownDiscardQuestion: true, ownPinForm: true, ownThemeRow: true, phone: false, test: false});

// Every service with its lab default; `overrides` replaces whole services or single members.
export function createLabServices({storage = labStorage(), fetchImpl = globalFetch, win = globalThis, doc = globalThis.document, options = {}} = {}) {
  return {
    model: createLabModel({fetchImpl}),
    geometry: createLabGeometry({fetchImpl}),
    pins: createLabPins(),
    annotations: createLabAnnotations(),
    measurements: createLabMeasurements(),
    settings: createLabSettings({storage}),
    orientation: createLabOrientation(),
    theme: createLabTheme({storage, win, doc}),
    host: createLabHost({storage, doc}),
    options: {...LAB_OPTIONS, ...options},
  };
}

// What createViewer runs on: the host's services, member by member, over the lab's defaults. A lab default is made only
// for a service the host left out or left a member out of (the lab theme listens to the page, so it is never made when
// the host brings a whole theme service).
const MEMBERS = {
  model: ['load'], geometry: ['health', 'measure'], pins: ['move', 'saveDrawings', 'requestDelete'], annotations: ['save', 'remove'],
  measurements: ['load', 'save'], settings: ['person', 'file', 'patch', 'patchFile'], orientation: ['save'], theme: ['current', 'subscribe'],
  host: ['setMode', 'close', 'askDiscard', 'user', 'keyScope', 'toggleFullScreen'],
};
const MAKERS = {model: createLabModel, geometry: createLabGeometry, pins: createLabPins, annotations: createLabAnnotations,
  measurements: createLabMeasurements, settings: createLabSettings, orientation: createLabOrientation, theme: createLabTheme, host: createLabHost};
export function withLabDefaults(services = {}, context = {}) {
  const merged = {};
  for (const [name, members] of Object.entries(MEMBERS)) {
    const given = services[name];
    merged[name] = given && members.every(member => typeof given[member] === 'function') ? given : {...MAKERS[name](context), ...given};
  }
  merged.options = {...LAB_OPTIONS, ...services.options};
  return merged;
}
