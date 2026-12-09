// The engine harness's host services (adopt-cad-engine-source, design Decision 6): every service the viewer asks of its
// host is a spy, so a test can assert a call and its arguments as well as "not called". The geometry service's two
// members are the geometry client's requests (Measure, Inspect, the cut surface profiles all go through them).
//
// Defaults answer as a host with no measuring service on the page does (the app's /lab-test page): health refused,
// measure "unavailable". A test overrides any member: createServiceSpies({model: {load: ...}}).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { vi } from 'vitest'

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures')

/** A fixture display file's bytes (test/fixtures/<name>.kcb). */
export function fixtureBytes(name = 'box-mm') {
  return fs.readFileSync(path.join(FIXTURES, `${name}.kcb`))
}

/** The display answer the model service resolves with, as the app's signed link answers. */
export function displayResponse(bytes = fixtureBytes()) {
  return new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/vnd.kyumi.cad-display' } })
}

/** A LoadRequest (index.d.ts) for the fixture. */
export function loadRequest(fields = {}) {
  return { name: 'box-mm.step', bundleId: 'fixture-box-mm', units: 'mm', standard: 'ASME', ...fields }
}

/** One deferred answer the test settles itself: {promise, resolve, reject}. */
export function deferred() {
  let resolve
  let reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const merge = (base, overrides = {}) => ({ ...base, ...overrides })

/** The viewer's services, each member a spy. `overrides` replaces members per service: {model: {load}, host: {...}}. */
export function createServiceSpies(overrides = {}) {
  const services = {
    model: merge({ load: vi.fn(async () => displayResponse()) }, overrides.model),
    geometry: merge({
      health: vi.fn(async () => { throw new Error('Health unavailable') }),
      measure: vi.fn(async () => ({ ok: false, code: 'unavailable', error: 'Health unavailable' })),
    }, overrides.geometry),
    pins: merge({
      move: vi.fn(async (issueId, spot, expectedVersion) => ({ issueId, ...spot, version: `${expectedVersion}+1` })),
      saveDrawings: vi.fn(async (issueId, _change, expectedVersion) => ({ issueId, version: `${expectedVersion}+1` })),
      saveHead: vi.fn(async (issueId, headOffset3d, expectedVersion) => ({ issueId, headOffset3d, version: `${expectedVersion}+1` })),
      requestDelete: vi.fn(async () => false),
    }, overrides.pins),
    annotations: merge({
      save: vi.fn(async (item) => ({ ...item, version: 'saved-1' })),
      remove: vi.fn(async () => {}),
    }, overrides.annotations),
    measurements: merge({
      load: vi.fn(async () => ({ bundleId: null, items: [] })),
      save: vi.fn(async () => {}),
    }, overrides.measurements),
    settings: merge({
      person: vi.fn(() => ({})),
      file: vi.fn(() => ({})),
      patch: vi.fn(),
      patchFile: vi.fn(),
    }, overrides.settings),
    theme: merge({
      current: vi.fn(() => 'light'),
      subscribe: vi.fn(() => () => {}),
    }, overrides.theme),
    host: merge({
      setMode: vi.fn(),
      close: vi.fn(),
      askDiscard: vi.fn(async () => false),
      user: vi.fn(() => ({ id: 'person-1', name: 'Test Person', initials: 'TP' })),
      keyScope: vi.fn(() => 'viewer'),
      toggleFullScreen: vi.fn(),
    }, overrides.host),
    // As the app mounts it (LabViewerHost): the host's chrome, forms and questions; the test handle on.
    options: merge({ labChrome: false, ownDiscardQuestion: false, ownPinForm: false, ownThemeRow: false, phone: false, test: true }, overrides.options),
  }
  return services
}

/** Every spy's calls, by "service.member", for a test that asserts what a step asked (or that it asked nothing). */
export function serviceCalls(services) {
  const out = {}
  for (const [service, members] of Object.entries(services)) {
    if (service === 'options') continue
    for (const [member, fn] of Object.entries(members)) if (vi.isMockFunction(fn) && fn.mock.calls.length) out[`${service}.${member}`] = fn.mock.calls
  }
  return out
}
