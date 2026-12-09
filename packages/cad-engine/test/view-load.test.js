// A view load (attach-cad-index-after-view tasks 1.5, 2.1 and 2.3; design Decisions 1 to 3): the build's view display, the
// final drawing with every index field null, is drawn as the real model in the state `viewing`, and nothing is read,
// resolved, saved or asked for pins, callouts, drawings or kept measurements until the index is attached.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { decodeDisplay } from '../src/display-format.js'
import { createViewerSurface } from '../src/viewer-surface.js'
import { buttonStates, clickTreeRow, datumView, earlierPin, keptRecord, otherFileBytes, OTHER_BUNDLE, pinView, pressKey, SECOND_PART, settle, strokeOf,
  twoBoxBytes, viewBytes } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { BOX_BUNDLE, BOX_PART } from './support/pick-window.js'
import { createServiceSpies, displayResponse, fixtureBytes, loadRequest, serviceCalls } from './support/services.js'
import { callsTo, standIn } from './support/three-cad-viewer-stand-in.js'
import { editDisplayHeader, viewDisplay } from './support/view-display.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(async () => {
  // A full load's own follow-up work (its face tools' capability answer) runs before the viewer goes.
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
})

// A display file's bytes in this realm's ArrayBuffer (decodeDisplay checks `instanceof ArrayBuffer`).
const bufferOf = (bytes) => { const buffer = new ArrayBuffer(bytes.byteLength); new Uint8Array(buffer).set(bytes); return buffer }
const decode = (bytes) => decodeDisplay(bufferOf(bytes))
const headerOf = (bytes) => {
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true)
  return { length, text: new TextDecoder().decode(bytes.subarray(8, 8 + length)), buffers: bytes.subarray(8 + length) }
}
// A payload as plain data: typed arrays as their type and bytes, so two payloads compare field by field.
const plain = (value) => {
  if (ArrayBuffer.isView(value)) return { type: value.constructor.name, bytes: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) }
  if (Array.isArray(value)) return value.map(plain)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  return value
}

/** The data services' calls (the display, the measuring service, kept measurements, pins, callouts), by member. */
const dataCalls = (services) => Object.fromEntries(Object.entries(serviceCalls(services))
  .filter(([member]) => /^(model|geometry|measurements|pins|annotations)\./.test(member)).map(([member, calls]) => [member, calls.length]))

/** Mounts a viewer whose model service answers `responses` in turn (bytes each). */
function mountWith(responses, overrides = {}) {
  const load = vi.fn()
  for (const bytes of responses) load.mockImplementationOnce(async () => displayResponse(bytes))
  const services = createServiceSpies({ ...overrides, model: { load } })
  mounted = mountViewer({ services })
  return mounted
}
const eventsOf = (state) => mounted.events.filter((event) => event.state === state)

async function loadView(bytes = viewBytes(), { overrides = {}, request = {} } = {}) {
  mountWith([bytes], overrides)
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest({ indexing: true, ...request }))
  await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
  await settle(60)
  return mounted
}

describe('the view-display helper (task 2.1; support/view-display.js)', () => {
  const box = fixtureBytes()

  it('makes a display that decodes with every index field null', () => {
    const view = decode(viewDisplay(box))
    expect(view.shapes.parts.map((part) => [part.id, part.geometryClass, part.capEligible, part.topologyDigest])).toEqual([[BOX_PART, null, null, null]])
    expect(view.snapGeometry).toEqual({ [BOX_PART]: null })
    expect(view.validation).toBeNull()
    expect(view.skippedGeometry).toEqual([])
  })

  it('keeps the drawn arrays byte for byte, and every other field, of the full display', () => {
    const full = decode(box)
    const view = decode(viewDisplay(box))
    expect(plain(view.shapes.parts[0].shape)).toEqual(plain(full.shapes.parts[0].shape))
    // Only the index fields differ.
    const strip = (payload) => {
      const copy = plain(payload)
      for (const part of copy.shapes.parts) { delete part.geometryClass; delete part.capEligible; delete part.topologyDigest }
      delete copy.snapGeometry
      delete copy.validation
      delete copy.skippedGeometry
      return copy
    }
    expect(strip(view)).toEqual(strip(full))
    expect(view.bundleId).toBe(BOX_BUNDLE)
    expect(view.generation).toBe(full.generation)
    // The file: the same buffers after a header padded with spaces to a multiple of 8 bytes, as the converter pads it.
    const made = viewDisplay(box)
    expect(made).toBeInstanceOf(Uint8Array)
    expect(Array.from(headerOf(made).buffers)).toEqual(Array.from(headerOf(new Uint8Array(box)).buffers))
    expect(headerOf(made).length % 8).toBe(0)
    expect(headerOf(made).text).toMatch(/^\{.*\} *$/s)
    expect(() => JSON.parse(headerOf(made).text)).not.toThrow()
  })

  it('keeps what the view pass knows of the skipped geometry, in order, and drops the snap entries', () => {
    const skipped = [
      { partId: BOX_PART, kind: 'edge', index: 3, reason: 'degenerate; not pickable' },
      { partId: BOX_PART, kind: 'snapGeometry', reason: 'exact snap points, directions and topology digest unavailable' },
      { kind: 'vertex', count: 2, reason: 'standalone wire/point display unsupported' },
    ]
    const full = editDisplayHeader(box, (header) => { header.payload.skippedGeometry = skipped })
    expect(decode(viewDisplay(full)).skippedGeometry).toEqual([skipped[0], skipped[2]])
    expect(decode(full).skippedGeometry).toEqual(skipped)
  })

  it('editDisplayHeader changes only the field its edit names', () => {
    const full = plain(decode(box))
    const variants = {
      'another bundle id': [(header) => { header.payload.bundleId = OTHER_BUNDLE }, (payload) => { payload.bundleId = OTHER_BUNDLE }],
      'another generation': [(header) => { header.payload.generation = 'another-generation' }, (payload) => { payload.generation = 'another-generation' }],
      'another part id': [(header) => { header.payload.shapes.parts[0].id = '/model/solid-9' }, (payload) => { payload.shapes.parts[0].id = '/model/solid-9' }],
    }
    for (const [name, [edit, expected]] of Object.entries(variants)) {
      const wanted = structuredClone(full)
      expected(wanted)
      expect(plain(decode(editDisplayHeader(box, edit))), name).toEqual(wanted)
    }
    // An edit may return another header; the source bytes are never changed.
    const before = Array.from(box)
    const renamed = editDisplayHeader(box, (header) => ({ ...header, payload: { ...header.payload, name: 'renamed' } }))
    expect(decode(renamed).name).toBe('renamed')
    expect(Array.from(box)).toEqual(before)
    expect(() => editDisplayHeader(new Uint8Array(16), (header) => header)).toThrow('Not a Kyumi CAD display file')
  })

  it('an extra part: the two-box display is the box twice, the second a repeat the decoder bakes 60 mm along x', () => {
    const two = decode(twoBoxBytes())
    expect(two.shapes.parts.map((part) => part.id)).toEqual([BOX_PART, SECOND_PART])
    const [first, second] = two.shapes.parts
    expect(second.shape.instance).toBeUndefined()
    expect(Array.from(second.shape.vertices.slice(0, 3))).toEqual([first.shape.vertices[0] + 60, first.shape.vertices[1], first.shape.vertices[2]])
    expect(second.shape.triangles).toBe(first.shape.triangles)
  })
})

describe('the instance surface (task 1.5; viewer-surface.js)', () => {
  it('reports modelviewing as model viewing with the name and bundle id, and runs both model commands on the lab', async () => {
    const bus = new EventTarget()
    const lab = { attachIndex: vi.fn(async () => 'attached'), indexingFailed: vi.fn() }
    const surface = createViewerSurface({ bus, listen: (target, type, fn) => target.addEventListener(type, fn), lab })
    const heard = []
    surface.on('model', (event) => heard.push(event))
    bus.dispatchEvent(new CustomEvent('lab:modelviewing', { detail: { payload: { name: 'box-mm.step', bundleId: BOX_BUNDLE } } }))
    bus.dispatchEvent(new CustomEvent('lab:modelloaded', { detail: { payload: { name: 'box-mm.step', bundleId: BOX_BUNDLE } } }))
    expect(heard).toEqual([
      { state: 'viewing', name: 'box-mm.step', bundleId: BOX_BUNDLE },
      { state: 'ready', name: 'box-mm.step', bundleId: BOX_BUNDLE },
    ])
    const request = { bundleId: BOX_BUNDLE, fetch: async () => displayResponse() }
    await expect(surface.commands.model.attachIndex(request)).resolves.toBe('attached')
    expect(lab.attachIndex).toHaveBeenCalledWith(request)
    surface.commands.model.indexingFailed()
    surface.commands.model.indexingFailed(false)
    expect(lab.indexingFailed.mock.calls).toEqual([[true], [false]])
    // After dispose the failed wording is no longer the host's to change.
    surface.dispose()
    surface.commands.model.indexingFailed()
    expect(lab.indexingFailed).toHaveBeenCalledTimes(2)
  })
})

describe('a view load draws the model in the state viewing (task 2.3; design Decision 1)', () => {
  it('reads a display whose index fields are null, draws it once and reports viewing, never ready', async () => {
    await loadView()
    const { viewer, root, events } = mounted
    expect(events).toEqual([
      { state: 'loading', name: 'box-mm.step' },
      { state: 'viewing', name: 'box-mm.step', bundleId: BOX_BUNDLE },
    ])
    expect(eventsOf('ready')).toEqual([])
    const renders = callsTo('Viewer.render')
    expect(renders).toHaveLength(1)
    expect(renders[0].args[0].parts.map((part) => part.id)).toEqual([BOX_PART])
    expect(viewer.test.indexing).toBe('running')
    expect(viewer.test.payload.shapes.parts.map((part) => [part.geometryClass, part.capEligible, part.topologyDigest])).toEqual([[null, null, null]])
    expect(viewer.test.payload.snapGeometry).toEqual({ [BOX_PART]: null })
    // A model on screen: no frame state, the resting line of any load, and the host's camera reader answers.
    expect(root.querySelector('#lab-body').dataset.frameState).toBeUndefined()
    expect(viewer.test.notice.text).toBe('box-mm.step: 1 part, 6 faces, 12 edges (mm)')
    expect(viewer.commands.camera.get()).toMatchObject({ projection: 'orthographic' })
    expect(mounted.errors).toEqual([])
  })

  it('the request\'s flag alone decides: the same bytes without it load as a full model, ready with every field null', async () => {
    mountWith([viewBytes()])
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the model' })
    expect(mounted.viewer.test.indexing).toBeNull()
    expect(eventsOf('viewing')).toEqual([])
    // And a full display loaded as a view is a view: null fields do not mark one.
    await settle(60) // the full load's own follow-up work (its face tools) runs before the viewer goes
    mounted.unmount()
    await loadView(fixtureBytes())
    expect(mounted.viewer.test.indexing).toBe('running')
    expect(eventsOf('ready')).toEqual([])
  })

  it('starts no sidecar read: a view\'s request deviation is never fetched', async () => {
    const deviation = { fetch: vi.fn(async () => new Response('{}')) }
    await loadView(viewBytes(), { request: { deviation } })
    expect(deviation.fetch).not.toHaveBeenCalled()
    expect(mounted.viewer.test.faceToleranceMm(BOX_PART, 1)).toBe(0.05)
  })
})

describe('a view reads, resolves and writes nothing that needs the index (task 2.3; design Decisions 2 and 3)', () => {
  it('asks the host and the measuring service for nothing but the display', async () => {
    await loadView()
    await settle(150)
    expect(dataCalls(mounted.services)).toEqual({ 'model.load': 1 })
    expect(mounted.services.measurements.load).not.toHaveBeenCalled()
    expect(mounted.services.geometry.health).not.toHaveBeenCalled()
  })

  it('keeps no pin and no callout the host pushes, resolves no anchor, and an Undo asks the host to remove nothing', async () => {
    await loadView(viewBytes(twoBoxBytes()))
    const { viewer, root, services } = mounted
    const { commands, test } = viewer
    commands.pins.replace([earlierPin('issue-1'), pinView('issue-2')])
    commands.pins.upsert(pinView('issue-3'))
    commands.annotations.replace([datumView('datum-a')])
    commands.annotations.upsert(datumView('datum-b', 'B'))
    expect(test.pins).toEqual([])
    expect(test.pinAnchors).toEqual({})
    expect(test.gdt.items).toEqual([])
    expect(root.querySelectorAll('.pin-marker, .annotation-box')).toHaveLength(0)
    expect(commands.pins.targetOf('issue-1')).toBeNull()
    expect(commands.annotations.nameOf('datum-a')).toBeNull()
    // The person hides a part and takes it back: one Undo step, and nothing of the pushed callouts is sent to the host.
    clickTreeRow(root, 1)
    test.runAction('hide')
    expect(test.inspection.visibility).toEqual([[BOX_PART, false], [SECOND_PART, true]])
    test.runAction('undo')
    expect(test.inspection.visibility).toEqual([[BOX_PART, true], [SECOND_PART, true]])
    test.runAction('redo')
    await settle(60)
    expect(services.annotations.remove).not.toHaveBeenCalled()
    expect(services.annotations.save).not.toHaveBeenCalled()
    expect(dataCalls(services)).toEqual({ 'model.load': 1 })
    expect(mounted.errors).toEqual([])
  })
})

describe('a view load removes the previous model\'s pins, callouts, drawings and kept measurements (task 2.3; design Decision 3)', () => {
  // A ready model with two pushed pins (one open, one with a drawing), a pushed callout and a kept list in History.
  async function readyWithWork(next) {
    mountWith([fixtureBytes(), next], { measurements: { load: vi.fn(async () => ({ bundleId: 'fixture-box-mm', items: [keptRecord()] })), save: vi.fn(async () => {}) } })
    const { viewer } = mounted
    await viewer.ready
    await viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the first model' })
    viewer.commands.pins.replace([pinView('issue-1'), earlierPin('issue-2', { drawings: { v: 1, strokes: [strokeOf()] } })])
    viewer.commands.annotations.replace([datumView('datum-a')])
    viewer.commands.pins.open('issue-1')
    await until(() => viewer.test.measurement.history.length === 1, { what: 'the kept list' })
    await settle(60)
    return mounted
  }
  // What a model's work leaves in the engine's state and in the DOM.
  const work = () => {
    const { viewer, root } = mounted
    const { test, commands } = viewer
    const count = (selector) => root.querySelectorAll(selector).length
    return {
      pins: test.pins.map((pin) => pin.id), anchors: Object.keys(test.pinAnchors), openPin: test.openPinId, markers: test.pinOverlay.markers.length,
      heads: count('.pin-marker'), listRows: count('#pin-list .pin-row'), marks: [commands.pins.markOf('issue-1'), commands.pins.markOf('issue-2')],
      targets: [commands.pins.targetOf('issue-1'), commands.pins.targetOf('issue-2')],
      callouts: test.gdt.items.map((item) => item.id), calloutBoxes: count('.annotation-box'), calloutRows: count('#annotations-list [data-annotation-id], #annotations-list li'),
      // A drawing is its pin's strokes, and the drawing layer's records once it is drawn. (The stand-in's edge geometry has
      // no Line2 members, so a drawn stroke's scene objects are checked in the browser, not here.)
      strokes: test.pins.reduce((sum, pin) => sum + (pin.drawings?.strokes?.length ?? 0), 0), drawings: test.annotate.layer.length,
      // History and its kept records (a kept record is a kept tag on the model), in the state and in History's list.
      history: test.measurement.history.length, kept: test.measurement.history.filter((record) => record.kept).length,
      historyRows: root.querySelector('#measurement-history-list').childElementCount, historyCount: root.querySelector('#measurement-history-count').textContent,
      keptTagsShown: count('#dimension-overlay:not([hidden]) .measure-tag:not([hidden])'),
      undo: [test.inspection.annotations.length, Object.keys(test.inspection.drawings).length],
    }
  }
  const GONE = { pins: [], anchors: [], openPin: null, markers: 0, heads: 0, listRows: 0, marks: [null, null], targets: [null, null], callouts: [], calloutBoxes: 0,
    calloutRows: 0, strokes: 0, drawings: 0, history: 0, kept: 0, historyRows: 0, historyCount: '0/50', keptTagsShown: 0, undo: [0, 0] }

  it('before the load the first model holds them', async () => {
    await readyWithWork(viewBytes(otherFileBytes()))
    expect(work()).toMatchObject({ pins: ['issue-1', 'issue-2'], anchors: ['issue-1', 'issue-2'], openPin: 'issue-1', markers: 2, heads: 2, listRows: 2,
      targets: ['Face 2, Part', 'Face 2, Part'], callouts: ['datum-a'], calloutBoxes: 1, strokes: 1, history: 1, kept: 1, historyRows: 1, historyCount: '1/50', undo: [1, 0] })
  })

  it('a view load of another file leaves none of them, in the state or the DOM, and saves no kept list', async () => {
    await readyWithWork(viewBytes(otherFileBytes()))
    const { viewer, services } = mounted
    await viewer.load(loadRequest({ name: 'other.step', bundleId: OTHER_BUNDLE, indexing: true }))
    await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
    await settle(150)
    expect(viewer.test.payload.bundleId).toBe(OTHER_BUNDLE)
    expect(work()).toEqual(GONE)
    // Nothing is saved for either model: not the first one's kept list, nor a pin, drawing or callout.
    expect(services.measurements.save).not.toHaveBeenCalled()
    expect(services.measurements.load).toHaveBeenCalledTimes(1)
    expect(dataCalls(services)).toEqual({ 'model.load': 2, 'geometry.health': 2, 'measurements.load': 1 })
    expect(mounted.errors).toEqual([])
  })

  it('exactly as a full load of that file leaves it, before the host answers or pushes', async () => {
    await readyWithWork(otherFileBytes())
    const { viewer, services } = mounted
    // The second model's kept list never answers, as before the host does.
    services.measurements.load.mockImplementation(() => new Promise(() => {}))
    await viewer.load(loadRequest({ name: 'other.step', bundleId: OTHER_BUNDLE }))
    await until(() => eventsOf('ready').length === 2, { what: 'the second model' })
    await settle(150)
    expect(work()).toEqual(GONE)
    expect(services.measurements.save).not.toHaveBeenCalled()
  })

  it('closes an open and a pinned panel of a waiting tool, and leaves the others', async () => {
    mountWith([fixtureBytes(), viewBytes(otherFileBytes())])
    const { viewer } = mounted
    await viewer.ready
    await viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the first model' })
    viewer.test.openDropdown('properties')
    mounted.root.querySelector('[data-dd-pin="properties"]').click()
    viewer.test.openDropdown('annots')
    expect(viewer.test.toolRow).toMatchObject({ open: 'annots', docked: 'properties' })
    await viewer.load(loadRequest({ name: 'other.step', bundleId: OTHER_BUNDLE, indexing: true }))
    await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
    expect(viewer.test.toolRow).toMatchObject({ open: null, docked: null })
    // A panel that needs no index stays where it was through a view load.
    viewer.test.openDropdown('section')
    mounted.root.querySelector('[data-dd-pin="section"]').click()
    expect(viewer.test.toolRow).toMatchObject({ docked: 'section' })
    mounted.services.model.load.mockImplementationOnce(async () => displayResponse(viewBytes()))
    await viewer.load(loadRequest({ indexing: true }))
    await until(() => eventsOf('viewing').length === 2, { what: 'the second view' })
    expect(viewer.test.toolRow).toMatchObject({ docked: 'section' })
  })

  // After review round 1: closing a panel hands the focus back to its opener (row.js close, focusBack), and a dimmed
  // opener says its reason on focus, so the closed card's reason showed with no pointer near it.
  it('a pinned panel closed by a view load shows no reason: the focus does not go to its dimmed opener', async () => {
    // The reference: the same view on a viewer where no panel was ever pinned.
    await loadView(viewBytes(otherFileBytes()), { request: { name: 'other.step', bundleId: OTHER_BUNDLE } })
    const reference = buttonStates(mounted.root)
    mounted.unmount()
    mountWith([fixtureBytes(), viewBytes(otherFileBytes())])
    const { viewer, root } = mounted
    await viewer.ready
    await viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the first model' })
    viewer.test.openDropdown('properties')
    root.querySelector('[data-dd-pin="properties"]').click()
    expect(viewer.test.toolRow).toMatchObject({ open: null, docked: 'properties' })
    await viewer.load(loadRequest({ name: 'other.step', bundleId: OTHER_BUNDLE, indexing: true }))
    await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
    await settle(60)
    expect(viewer.test.toolRow).toMatchObject({ open: null, docked: null })
    expect(root.querySelector('.row-tooltip-now').hidden).toBe(true)
    expect(root.ownerDocument.activeElement).not.toBe(root.querySelector('#tool-properties'))
    // Every control is as on that view with nothing pinned: the table's controls dimmed with their reasons, and no other.
    expect(buttonStates(root)).toEqual(reference)
    expect(mounted.errors).toEqual([])
  })
})

describe('what needs only the drawing works on a view (task 2.3; design Decision 3)', () => {
  it('hide, isolate, a cut by axis, explode and selection take effect, and the host reads the camera', async () => {
    await loadView(viewBytes(twoBoxBytes()))
    const { viewer, root } = mounted
    const { test } = viewer
    // Selection, from the parts tree.
    clickTreeRow(root, 2)
    expect(test.selection.components).toEqual(['/assembly/2'])
    // Hide (Y's action on the selection), then Undo.
    test.runAction('hide')
    expect(test.inspection.visibility).toEqual([[BOX_PART, true], [SECOND_PART, false]])
    test.runAction('undo')
    // Isolate, and out of it.
    clickTreeRow(root, 1)
    test.runAction('isolate')
    expect(test.inspection.visibility).toEqual([[BOX_PART, true], [SECOND_PART, false]])
    test.runAction('isolate')
    expect(test.inspection.visibility).toEqual([[BOX_PART, true], [SECOND_PART, true]])
    // A cut by an axis plane: the planes cut, the cut surfaces stay unfilled (no part may draw one yet).
    test.section.setState({ planes: { X: { enabled: true, coordinate: 12.7 } } })
    expect(test.section.hasCuts).toBe(true)
    expect(test.capPartCount).toBe(0)
    expect(standIn.viewers[0].clipping._capUnits.flatMap((unit) => unit.capMeshes.map((cap) => cap.material.visible))).toEqual(Array(6).fill(false))
    // Explode.
    const range = root.querySelector('#explode-range')
    range.value = '40'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    range.dispatchEvent(new Event('change', { bubbles: true }))
    expect(test.effects.explodeAmount).toBe(40)
    // Views, fit, the projection and see-through are the view pill's own actions.
    for (const action of ['view-front', 'fit', 'projection', 'see-through', 'section', 'explode', 'appearance']) expect(test.runAction(action), action).not.toBe(false)
    expect(viewer.commands.camera.get()).toMatchObject({ projection: 'perspective' })
    await settle(60)
    expect(dataCalls(mounted.services)).toEqual({ 'model.load': 1 })
    expect(mounted.errors).toEqual([])
  })

  it('an orientation change moves the camera only: no second render, it stays a view, keeps the person\'s work and asks nothing (view-cube-axes)', async () => {
    await loadView(viewBytes(twoBoxBytes()))
    const { viewer, root, services } = mounted
    const { test } = viewer
    clickTreeRow(root, 1)
    test.runAction('hide')
    test.section.setState({ planes: { X: { enabled: true, coordinate: 12.7 } } })
    viewer.commands.pins.replace([pinView('issue-1')])
    // Up axis is no longer a setting: the old key does nothing.
    test.setSetting('upAxis', 'Y')
    expect(test.settings).not.toHaveProperty('upAxis')
    // The camera glides into the new frame (Smooth camera moves is on).
    const glided = new Promise((resolve) => { const off = test.on('viewglide', () => { off(); resolve() }) })
    expect(viewer.commands.orientation.set({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'u1', name: 'Ada' }, setAt: '2026-10-20T10:00:00Z' })).toBe(true)
    await glided
    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(callsTo('Viewer.clear')).toHaveLength(1)
    expect(viewer.commands.orientation.get()).toEqual({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'u1', name: 'Ada' }, setAt: '2026-10-20T10:00:00Z' })
    // The camera turned into the new frame: up is +Y.
    expect(standIn.viewers[0].camera.camera.up.toArray()).toEqual([0, 1, 0])
    expect(test.indexing).toBe('running')
    expect(mounted.events.map((event) => event.state)).toEqual(['loading', 'viewing'])
    expect(test.inspection.visibility).toEqual([[BOX_PART, false], [SECOND_PART, true]])
    expect(test.section.hasCuts).toBe(true)
    expect(test.pins).toEqual([])
    expect(test.gdt.storageKey).toBeNull()
    expect(dataCalls(services)).toEqual({ 'model.load': 1 })
    // The same value again changes nothing.
    expect(viewer.commands.orientation.set({ up: '+Y', front: '+Z' })).toBe(false)
    expect(callsTo('Viewer.render')).toHaveLength(1)
    // The keys of the tools that work still run on the view.
    pressKey('Shift+Y')
    expect(test.inspection.visibility).toEqual([[BOX_PART, true], [SECOND_PART, true]])
    expect(mounted.errors).toEqual([])
  })
})
