// Attaching the index to a view, and a failed indexing (attach-cad-index-after-view tasks 4.1 to 4.4; design Decisions 4,
// 5 and 8; contracts Part C, C5): commands.model.attachIndex takes the index fields from the build's final display and
// attaches them to the model on screen, with no second render and no camera move, then reports ready; an index that is
// not the view's is refused; a newer load ends an attach in flight; commands.model.indexingFailed changes the wording.
import { Blob as NodeBlob } from 'node:buffer'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { decodeDisplay, readDisplayIndex, readDisplayResponse } from '../src/display-format.js'
import { checkIndex, copyIndex, detached, INDEX_PART_FIELDS, INDEX_PAYLOAD_FIELDS, indexMismatch } from '../src/index-attach.js'
import { INDEXING_TOOLS, indexingReason } from '../src/indexing-reasons.js'
import { NON_ANALYTIC_TOLERANCE_MM } from '../src/pin-model.js'
import { BOX_DIGEST, buttonStates, clickTreeRow, datumView, earlierPin, keptRecord, menuRows, openGroundMenu, OTHER_BUNDLE, otherFileBytes, pressKey, SECOND_PART,
  settle, twoBoxBytes, viewBytes } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { BOX_BUNDLE, BOX_PART, boxBytesWithFaceTypes, boxSidecar, BSPLINE, PLANE } from './support/pick-window.js'
import { createServiceSpies, deferred, displayResponse, fixtureBytes, loadRequest, serviceCalls } from './support/services.js'
import { callsTo, standIn } from './support/three-cad-viewer-stand-in.js'
import { editDisplayHeader } from './support/view-display.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(async () => {
  // A full load's own follow-up work (its face tools' capability answer) runs before the viewer goes.
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
})

const bufferOf = (bytes) => { const buffer = new ArrayBuffer(bytes.byteLength); new Uint8Array(buffer).set(bytes); return buffer }
const why = (tool, options) => indexingReason(INDEXING_TOOLS[tool], options)
const eventsOf = (state) => mounted.events.filter((event) => event.state === state)
const states = () => mounted.events.map((event) => event.state)
const button = (id) => mounted.root.querySelector(`#${id}`)
const line = () => mounted.viewer.test.notice.text
const dataCalls = (services = mounted.services) => Object.fromEntries(Object.entries(serviceCalls(services))
  .filter(([member]) => /^(model|geometry|measurements|pins|annotations)\./.test(member)).map(([member, calls]) => [member, calls.length]))

/** Mounts a viewer and loads `full`'s view display (LoadRequest.indexing). */
async function loadView(full = fixtureBytes(), { overrides = {}, request = {} } = {}) {
  const services = createServiceSpies({ ...overrides, model: { load: vi.fn(async () => displayResponse(viewBytes(full))) } })
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest({ indexing: true, ...request }))
  await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
  await settle(60)
  return mounted
}
/** An IndexAttachRequest for `bytes`, the final display. */
const attachRequest = (bytes = fixtureBytes(), fields = {}) => ({ bundleId: BOX_BUNDLE, fetch: vi.fn(async () => displayResponse(bytes)), ...fields })
const attach = (bytes, fields) => mounted.viewer.commands.model.attachIndex(attachRequest(bytes, fields))
/** The view is still a view: dimmed, nothing copied, no ready, nothing read. */
function expectStillView({ wording = 'running' } = {}) {
  const { test } = mounted.viewer
  expect(test.indexing).toBe(wording)
  expect(eventsOf('ready')).toEqual([])
  expect(button('pill-measure').getAttribute('aria-disabled')).toBe('true')
  expect(test.payload.shapes.parts.map((part) => [part.geometryClass, part.capEligible, part.topologyDigest])).toEqual(test.payload.shapes.parts.map(() => [null, null, null]))
  expect(Object.values(test.payload.snapGeometry)).toEqual(test.payload.shapes.parts.map(() => null))
  expect(test.payload.validation).toBeNull()
  expect(mounted.services.measurements.load).not.toHaveBeenCalled()
  expect(mounted.services.geometry.health).not.toHaveBeenCalled()
}

// ---------------------------------------------------------------------------------------------------------------------
// The pure parts
// ---------------------------------------------------------------------------------------------------------------------

describe('the index decode (task 4.1; display-format.js)', () => {
  it('the default decode is as it was: indices widened, a repeated part baked', () => {
    for (const decoded of [decodeDisplay(bufferOf(twoBoxBytes())), decodeDisplay(bufferOf(twoBoxBytes()), {}), decodeDisplay(bufferOf(twoBoxBytes()), { drawing: true })]) {
      const [first, second] = decoded.shapes.parts
      expect(first.shape.triangles).toBeInstanceOf(Uint32Array)
      expect(second.shape.instance).toBeUndefined()
      expect(second.shape.vertices).toBeInstanceOf(Float32Array)
      expect(second.shape.vertices[0]).toBe(first.shape.vertices[0] + 60)
    }
  })

  it('the index decode equals it in every field but the drawn arrays, and bakes nothing', () => {
    const full = decodeDisplay(bufferOf(twoBoxBytes()))
    const index = decodeDisplay(bufferOf(twoBoxBytes()), { drawing: false })
    // Every field outside the parts' shapes is equal, the index fields among them.
    const outside = (payload) => ({ ...payload, shapes: { ...payload.shapes, parts: payload.shapes.parts.map(({ shape: _shape, ...part }) => part) } })
    expect(outside(index)).toEqual(outside(full))
    expect(index.snapGeometry[BOX_PART].edgeMidpoints).toBeInstanceOf(Float64Array)
    // No drawing work: the indices stay as stored, and the repeat keeps its instance with no arrays of its own.
    const [first, second] = index.shapes.parts
    expect(first.shape.triangles).toBeInstanceOf(Uint16Array)
    expect(second.shape.instance).toEqual({ of: 0, matrix: [1, 0, 0, 60, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })
    expect(second.shape.vertices).toBeUndefined()
    expect(second.shape.normals).toBeUndefined()
    expect(second.shape.edges).toBeUndefined()
    expect(() => decodeDisplay(bufferOf(new Uint8Array(32)), { drawing: false })).toThrow('Not a Kyumi CAD display file')
  })

  it('readDisplayIndex reads an answer as readDisplayResponse does: the file, gzipped or not, and an error answer\'s words', async () => {
    const plain = await readDisplayIndex(displayResponse(twoBoxBytes()))
    expect(plain.shapes.parts[1].shape.instance.of).toBe(0)
    expect(plain.bundleId).toBe(BOX_BUNDLE)
    // The stored display is raw gzip. jsdom's Blob has no stream(), which the shared gunzip reads through: Node's has.
    vi.stubGlobal('Blob', NodeBlob)
    try {
      const gzipped = await readDisplayIndex(new Response(zlib.gzipSync(twoBoxBytes()), { status: 200, headers: { 'content-type': 'application/octet-stream' } }))
      expect(gzipped.shapes.parts.map((part) => part.id)).toEqual([BOX_PART, SECOND_PART])
      expect(gzipped.shapes.parts[1].shape.vertices).toBeUndefined()
      expect((await readDisplayResponse(new Response(zlib.gzipSync(twoBoxBytes()), { status: 200 }))).shapes.parts[1].shape.vertices).toBeInstanceOf(Float32Array)
    } finally {
      vi.unstubAllGlobals()
    }
    const refused = () => new Response(JSON.stringify({ error: 'The bundle is gone.' }), { status: 404, headers: { 'content-type': 'application/json' } })
    await expect(readDisplayIndex(refused())).rejects.toThrow('The bundle is gone.')
    await expect(readDisplayResponse(refused())).rejects.toThrow('The bundle is gone.')
    await expect(readDisplayIndex(new Response(new Uint8Array(64), { status: 200 }))).rejects.toThrow('Not a Kyumi CAD display file')
    // After review round 1 the index read is readDisplayResponse with its decode option. Its published call, the answer
    // alone, is the full decode as before, and a stray second argument (an array's map passes the index) changes nothing.
    expect(readDisplayResponse.length).toBe(1)
    expect((await readDisplayResponse(displayResponse(twoBoxBytes()))).shapes.parts[1].shape.vertices).toBeInstanceOf(Float32Array)
    expect((await readDisplayResponse(displayResponse(twoBoxBytes()), 1)).shapes.parts[1].shape.vertices).toBeInstanceOf(Float32Array)
  })
})

describe('the identity check and the field copy (task 4.2; index-attach.js)', () => {
  const view = () => decodeDisplay(bufferOf(viewBytes(twoBoxBytes())))
  const index = (edit) => decodeDisplay(bufferOf(edit ? editDisplayHeader(twoBoxBytes(), edit) : twoBoxBytes()), { drawing: false })
  const mismatch = (run) => { try { run() } catch (error) { return error } return null }

  it('an IndexMismatch is an Error marked by name and by indexMismatch', () => {
    const error = indexMismatch('Not this model\'s.')
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'IndexMismatch', indexMismatch: true, message: 'Not this model\'s.' })
  })

  it('accepts the build\'s own final display, and a payload with no generation as its bundle id\'s', () => {
    expect(checkIndex(view(), index())).toBe(true)
    expect(checkIndex(view(), index((header) => { delete header.payload.generation }))).toBe(true)
    expect(checkIndex({ ...view(), generation: undefined }, index())).toBe(true)
  })

  it('refuses another bundle id, another generation, and no bundle id at all', () => {
    for (const edit of [
      (header) => { header.payload.bundleId = OTHER_BUNDLE },
      (header) => { header.payload.generation = 'another-generation' },
      (header) => { delete header.payload.bundleId },
    ]) expect(mismatch(() => checkIndex(view(), index(edit)))).toMatchObject({ name: 'IndexMismatch', indexMismatch: true })
    expect(mismatch(() => checkIndex({ ...view(), bundleId: undefined }, index((header) => { delete header.payload.bundleId })))).toMatchObject({ indexMismatch: true })
    expect(mismatch(() => checkIndex(view(), null))).toMatchObject({ indexMismatch: true })
  })

  it('compares the part ids in order: another id, an extra part, a missing part and the same parts in another order are refused', () => {
    const edits = {
      'another part id': (header) => { header.payload.shapes.parts[1].id = '/model/solid-9' },
      'an extra part': (header) => { header.payload.shapes.parts.push({ ...header.payload.shapes.parts[1], id: '/model/solid-3' }) },
      'a missing part': (header) => { header.payload.shapes.parts.pop() },
      'another order': (header) => { header.payload.shapes.parts.reverse() },
    }
    for (const [name, edit] of Object.entries(edits)) expect(mismatch(() => checkIndex(view(), index(edit))), name).toMatchObject({ name: 'IndexMismatch' })
  })

  it('copies each part\'s three fields and the payload\'s three, into the view\'s own objects', () => {
    const shown = view()
    const parts = [...shown.shapes.parts]
    const drawn = shown.shapes.parts.map((part) => part.shape.vertices)
    const given = index()
    expect(copyIndex(shown, given)).toBe(shown)
    expect(shown.shapes.parts.map((part) => [part.geometryClass, part.capEligible, part.topologyDigest])).toEqual([
      ['closed-solid', true, BOX_DIGEST], ['closed-solid', true, 'e'.repeat(64)],
    ])
    expect(shown.validation).toEqual({ isValid: true })
    expect(shown.skippedGeometry).toEqual([])
    expect(Object.keys(shown.snapGeometry)).toEqual([BOX_PART, SECOND_PART])
    // The same part objects and drawn arrays as before: every holder of them sees the fields.
    shown.shapes.parts.forEach((part, at) => { expect(part).toBe(parts[at]); expect(part.shape.vertices).toBe(drawn[at]) })
    expect(INDEX_PART_FIELDS).toEqual(['geometryClass', 'capEligible', 'topologyDigest'])
    expect(INDEX_PAYLOAD_FIELDS).toEqual(['snapGeometry', 'skippedGeometry', 'validation'])
  })

  it('copies typed arrays out of the display\'s buffer, value for value', () => {
    const shown = view()
    const given = index()
    copyIndex(shown, given)
    for (const partId of [BOX_PART, SECOND_PART]) {
      for (const [name, array] of Object.entries(given.snapGeometry[partId])) {
        const copied = shown.snapGeometry[partId][name]
        if (!ArrayBuffer.isView(array)) { expect(copied).toEqual(array); continue }
        expect(copied, name).toBeInstanceOf(array.constructor)
        expect(copied.buffer, name).not.toBe(array.buffer)
        expect(copied.byteOffset, name).toBe(0)
        expect(copied.byteLength, name).toBe(array.byteLength)
        expect(Array.from(copied), name).toEqual(Array.from(array))
      }
    }
    expect(detached({ list: [new Float64Array([1, NaN])], word: 'kept', none: null })).toEqual({ list: [new Float64Array([1, NaN])], word: 'kept', none: null })
  })

  it('a field the final display holds as null, or lacks, is null on the model', () => {
    const shown = view()
    copyIndex(shown, index((header) => {
      const payload = header.payload
      payload.shapes.parts[0].topologyDigest = null
      delete payload.shapes.parts[1].capEligible
      payload.snapGeometry[BOX_PART] = null
      delete payload.validation
      delete payload.skippedGeometry
    }))
    expect(shown.shapes.parts.map((part) => [part.capEligible, part.topologyDigest])).toEqual([[true, null], [null, 'e'.repeat(64)]])
    expect(shown.snapGeometry[BOX_PART]).toBeNull()
    expect(shown.snapGeometry[SECOND_PART]).not.toBeNull()
    expect(shown.validation).toBeNull()
    expect(shown.skippedGeometry).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// The attach
// ---------------------------------------------------------------------------------------------------------------------

describe('attaching the index never redraws the model or moves the view (task 4.3; design Decision 4 "The proof")', () => {
  it('one scene build across the view load and the attach, and the camera, the hidden part, the cut, the explode, the selection and Undo stay', async () => {
    await loadView(twoBoxBytes())
    const { viewer, root } = mounted
    const { test } = viewer
    const library = standIn.viewers[0]
    // The person's work on the view: a hidden part, a cut, an explode, a selection, and a view of their own.
    clickTreeRow(root, 1)
    test.runAction('hide')
    test.section.setState({ planes: { X: { enabled: true, coordinate: 12.7 } } })
    const range = root.querySelector('#explode-range')
    range.value = '30'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    range.dispatchEvent(new Event('change', { bubbles: true }))
    clickTreeRow(root, 2)
    library.setCameraTarget([5, 6, 7], false)
    library.setCameraPosition([105, -94, 107], false, false)
    library.setCameraZoom(2.75, false)
    await settle(60)
    const camera = () => ({ position: library.getCameraPosition(), target: library.getCameraTarget(), zoom: library.getCameraZoom(), quaternion: library.getCameraQuaternion() })
    const kept = () => ({ visibility: test.inspection.visibility, section: test.inspection.section, explode: test.effects.explodeAmount, selection: test.selection.components,
      undo: !root.querySelector('#undo').disabled, redo: !root.querySelector('#redo').disabled, hostCamera: viewer.commands.camera.get() })
    const before = { camera: camera(), kept: kept(), calls: standIn.calls.length }
    expect(before.kept).toMatchObject({ visibility: [[BOX_PART, false], [SECOND_PART, true]], explode: 30, selection: ['/assembly/2'], undo: true })
    expect(test.section.hasCuts).toBe(true)

    await attach(twoBoxBytes())

    expect(states()).toEqual(['loading', 'viewing', 'ready'])
    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(callsTo('Viewer.clear')).toHaveLength(1) // the load's own; the attach clears nothing
    expect(camera()).toEqual(before.camera)
    expect(kept()).toEqual(before.kept)
    // The library was asked for one redraw (the cut surfaces) and nothing that builds a scene, sets a view or moves a camera.
    const during = standIn.calls.slice(before.calls).map((call) => call.name)
    expect(during.filter((name) => /^Viewer\.(render|clear|setView|setCamera\w+|setOrtho|setActiveTab|setClip\w+|resetClip|setLocalClipping|setObject|initAnimation|clearAnimation|addPositionTrack|setRelativeTime)$/.test(name))).toEqual([])
    expect(during.filter((name) => name === 'Viewer.update')).toHaveLength(1)
    // Undo walks the view's own steps back, in order: the explode, the cut, then the hidden part.
    test.runAction('undo')
    expect(test.effects.explodeAmount).toBe(0)
    test.runAction('undo')
    expect(test.section.hasCuts).toBe(false)
    test.runAction('undo')
    expect(test.inspection.visibility).toEqual([[BOX_PART, true], [SECOND_PART, true]])
    expect(mounted.errors).toEqual([])
  })

  it('a cut made during the view draws its cut surfaces once the parts\' classes arrive', async () => {
    await loadView()
    const { test } = mounted.viewer
    const caps = () => standIn.viewers[0].clipping._capUnits[0].capMeshes.map((cap) => cap.material.visible)
    test.section.setState({ planes: { X: { enabled: true, coordinate: 12.7 } } })
    expect(test.capPartCount).toBe(0)
    expect(caps()).toEqual([false, false, false])
    await attach()
    expect(test.capPartCount).toBe(1)
    expect(caps()).toEqual([true, false, false])
    expect(mounted.root.querySelector('#section-note').textContent).toBe('Click a plane colour to change it.')
  })
})

describe('after the attach the model is ready and every tool works (task 4.3)', () => {
  it('ready fires once with the view\'s name and bundle id; the kept list is read once, after the host heard it', async () => {
    await loadView(fixtureBytes(), { overrides: { measurements: { load: vi.fn(async () => ({ bundleId: 'fixture-box-mm', items: [keptRecord()] })), save: vi.fn(async () => {}) } } })
    const { viewer, services } = mounted
    let keptReadsAtReady = null
    viewer.on('model', (event) => { if (event.state === 'ready') keptReadsAtReady = services.measurements.load.mock.calls.length })
    const request = attachRequest()
    await expect(viewer.commands.model.attachIndex(request)).resolves.toBeUndefined()
    expect(mounted.events).toEqual([
      { state: 'loading', name: 'box-mm.step' },
      { state: 'viewing', name: 'box-mm.step', bundleId: BOX_BUNDLE },
      { state: 'ready', name: 'box-mm.step', bundleId: BOX_BUNDLE },
    ])
    expect(request.fetch).toHaveBeenCalledTimes(1)
    expect(request.fetch.mock.calls[0][0]).toBeInstanceOf(AbortSignal)
    expect(keptReadsAtReady).toBe(0)
    await until(() => viewer.test.measurement.history.length === 1, { what: 'the kept list' })
    await settle(80)
    expect(dataCalls()).toEqual({ 'model.load': 1, 'geometry.health': 2, 'measurements.load': 1 })
    expect(viewer.test.indexing).toBeNull()
    expect(viewer.test.notice.text).toBe('box-mm.step: 1 part, 6 faces, 12 edges (mm)')
    expect(mounted.errors).toEqual([])
  })

  it('the model holds the final display\'s index fields, with no view into its buffer', async () => {
    await loadView()
    const { test } = mounted.viewer
    const part = test.payload.shapes.parts[0]
    const vertices = part.shape.vertices
    await attach()
    expect(test.payload.shapes.parts[0]).toBe(part)
    expect(part.shape.vertices).toBe(vertices)
    expect([part.geometryClass, part.capEligible, part.topologyDigest]).toEqual(['closed-solid', true, BOX_DIGEST])
    expect(test.payload.validation).toEqual({ isValid: true })
    const snap = test.payload.snapGeometry[BOX_PART]
    expect(snap.edgeMidpoints).toBeInstanceOf(Float64Array)
    expect(snap.edgeMidpoints.byteOffset).toBe(0)
    expect(snap.edgeMidpoints.buffer.byteLength).toBe(snap.edgeMidpoints.byteLength)
  })

  it('every control of Decision 7 is live again, as a full load leaves it, and each tool starts', async () => {
    // A full load's controls, to compare with.
    const full = mountViewer()
    await full.viewer.ready
    await full.viewer.load(loadRequest())
    await until(() => modelState(full.events) === 'ready', { what: 'the full model' })
    await settle(80)
    const today = buttonStates(full.root)
    full.unmount()

    await loadView()
    expect(buttonStates(mounted.root)).not.toEqual(today)
    await attach()
    await settle(80)
    const { test } = mounted.viewer
    expect(buttonStates(mounted.root)).toEqual(today)
    pressKey('m')
    expect(test.mode).toBe('measure')
    pressKey('m')
    pressKey('c')
    expect(test.commentArmed).toBe(true)
    pressKey('c')
    pressKey('p')
    expect(test.toolRow.open).toBe('properties')
    expect(mounted.root.querySelector('#properties-status')?.textContent ?? '').not.toBe('Open a model first.')
    pressKey('p')
    pressKey('Shift+G')
    expect(test.toolRow.open).toBe('annots')
    pressKey('Shift+G')
    pressKey('Shift+S')
    expect(test.snapping.enabled).toBe(false)
    pressKey('n')
    expect(line()).toBe('Select an original face first.')
    openGroundMenu(mounted.root)
    expect(menuRows(mounted.root).find(([action]) => action === 'normal-to')).toEqual(['normal-to', false, 'Right-click a face to use this'])
    expect(mounted.errors).toEqual([])
  })

  it('a pin placed on an earlier conversion, pushed at ready, is found by its digest, not looked for by distance', async () => {
    await loadView()
    const { viewer } = mounted
    // Pushed during the view it is not kept; the host pushes again on ready, as after every load.
    viewer.commands.pins.replace([earlierPin('issue-1')])
    viewer.on('model', (event) => { if (event.state === 'ready') viewer.commands.pins.replace([earlierPin('issue-1')]) })
    expect(viewer.test.pins).toEqual([])
    await attach()
    expect(viewer.test.pins.map((pin) => pin.id)).toEqual(['issue-1'])
    expect(viewer.test.pinAnchors['issue-1']).toEqual({ state: 'same-digest', entity: { kind: 'face', index: 1 }, kind: 'face', note: null })
    expect(viewer.commands.pins.markOf('issue-1')).toBeNull()
    expect(mounted.root.querySelectorAll('.pin-marker')).toHaveLength(1)
  })

  it('Undo of a hide made during the view removes no callout: one pushed at ready, and one the model already held', async () => {
    // The same file was open in full before, with a callout of the host's (the lab's store remembers it for the model).
    const services = createServiceSpies({ model: { load: vi.fn().mockImplementationOnce(async () => displayResponse(twoBoxBytes()))
      .mockImplementation(async () => displayResponse(viewBytes(twoBoxBytes()))) } })
    mounted = mountViewer({ services })
    const { viewer, root } = mounted
    await viewer.ready
    await viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the full model' })
    viewer.commands.annotations.replace([datumView('datum-a')])
    await settle(60)
    // Its rebuild shows as a view; the person hides a part on it.
    await viewer.load(loadRequest({ indexing: true }))
    await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
    expect(viewer.test.gdt.items).toEqual([])
    clickTreeRow(root, 1)
    viewer.test.runAction('hide')
    // The index attaches; at ready the host pushes its callouts, one of them new.
    const off = viewer.on('model', (event) => { if (event.state === 'ready') viewer.commands.annotations.replace([datumView('datum-a'), datumView('datum-b', 'B')]) })
    await attach(twoBoxBytes())
    off()
    expect(viewer.test.gdt.items.map((item) => item.id)).toEqual(['datum-a', 'datum-b'])
    viewer.test.runAction('undo')
    expect(viewer.test.inspection.visibility).toEqual([[BOX_PART, true], [SECOND_PART, true]])
    viewer.test.runAction('redo')
    await settle(80)
    expect(viewer.test.gdt.items.map((item) => item.id)).toEqual(['datum-a', 'datum-b'])
    expect(services.annotations.remove).not.toHaveBeenCalled()
    expect(services.annotations.save).not.toHaveBeenCalled()
    expect(mounted.errors).toEqual([])
  })

  it('the import notes take the final display\'s skipped geometry and validity answer', async () => {
    const full = editDisplayHeader(fixtureBytes(), (header) => {
      header.payload.validation = { isValid: false }
      header.payload.skippedGeometry = [
        { partId: BOX_PART, kind: 'edge', index: 3, reason: 'degenerate; not pickable' },
        { partId: BOX_PART, kind: 'snapGeometry', reason: 'exact snap points, directions and topology digest unavailable' },
      ]
    })
    await loadView(full)
    const notes = () => [...mounted.root.querySelectorAll('#import-notes li')].map((item) => item.textContent)
    expect(notes()).toEqual(['Degenerate edge, not pickable'])
    await attach(full)
    expect(notes()).toEqual(['The file failed the geometry check; some faces may be incomplete.', 'Degenerate edge, not pickable', 'A part without exact snap points'])
  })

  it('the attach\'s own deviation sidecar sets the face tolerances; without one the floors stay', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bytes = boxBytesWithFaceTypes([BSPLINE, BSPLINE, PLANE, PLANE, PLANE, PLANE])
    await loadView(bytes)
    const { test } = mounted.viewer
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    const deviation = { fetch: vi.fn(async () => new Response(JSON.stringify(boxSidecar([[0, 0.02], [1, 0.3]])), { headers: { 'content-type': 'application/json' } })) }
    // The display answers after the sidecar, as a megabyte file does after a kilobyte one.
    await mounted.viewer.commands.model.attachIndex({ bundleId: BOX_BUNDLE, deviation, fetch: async () => { await settle(40); return displayResponse(bytes) } })
    expect(deviation.fetch).toHaveBeenCalledTimes(1)
    expect(deviation.fetch.mock.calls[0][0]).toBeInstanceOf(AbortSignal)
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(0.3)
    expect(test.faceToleranceMm(BOX_PART, 2)).toBe(0.05)
    expect(warn).not.toHaveBeenCalled()
    await settle(60)
    mounted.unmount()
    await loadView(bytes)
    await attach(bytes)
    expect(mounted.viewer.test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
  })
})

describe('an index that does not belong to the model on screen is refused (task 4.3; design Decision 4)', () => {
  const refused = async (promise) => {
    const error = await promise.then(() => null, (caught) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'IndexMismatch', indexMismatch: true })
    return error
  }

  it('another bundle id on the request: refused before any fetch', async () => {
    await loadView()
    const request = attachRequest(fixtureBytes(), { bundleId: OTHER_BUNDLE })
    await refused(mounted.viewer.commands.model.attachIndex(request))
    expect(request.fetch).not.toHaveBeenCalled()
    await refused(mounted.viewer.commands.model.attachIndex(undefined))
    expectStillView()
  })

  it.each([
    ['another bundle id', (header) => { header.payload.bundleId = OTHER_BUNDLE }],
    ['another generation', (header) => { header.payload.generation = 'another-generation' }],
    ['another part id', (header) => { header.payload.shapes.parts[0].id = '/model/solid-9' }],
  ])('a final display with %s: refused, nothing copied, the view stays dimmed', async (_name, edit) => {
    await loadView()
    await refused(attach(editDisplayHeader(fixtureBytes(), edit)))
    await settle(40)
    expectStillView()
    expect(callsTo('Viewer.render')).toHaveLength(1)
  })

  it('an extra part, a missing part and parts in another order: refused', async () => {
    await loadView()
    await refused(attach(twoBoxBytes()))
    expectStillView()
    mounted.unmount()
    await loadView(twoBoxBytes())
    await refused(attach(fixtureBytes()))
    await refused(attach(editDisplayHeader(twoBoxBytes(), (header) => { header.payload.shapes.parts.reverse() })))
    expectStillView()
  })

  it('a full model on screen, no model, and a view behind the Preparing frame: refused, and nothing changes', async () => {
    mounted = mountViewer()
    const { viewer } = mounted
    await viewer.ready
    const none = attachRequest()
    await refused(viewer.commands.model.attachIndex(none))
    expect(none.fetch).not.toHaveBeenCalled()
    await viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the model' })
    await settle(80)
    const ready = attachRequest()
    await refused(viewer.commands.model.attachIndex(ready))
    expect(ready.fetch).not.toHaveBeenCalled()
    expect(states()).toEqual(['loading', 'ready'])
    expect(callsTo('Viewer.render')).toHaveLength(1)
    mounted.unmount()
    await loadView()
    mounted.viewer.showPreparing()
    await refused(attach())
    expect(states()).toEqual(['loading', 'viewing', 'preparing'])
  })

  it('a failed fetch, a refused link and an unreadable file reject with their own error, and the view stays dimmed', async () => {
    await loadView()
    const { commands } = mounted.viewer
    const failed = commands.model.attachIndex({ bundleId: BOX_BUNDLE, fetch: async () => { throw new TypeError('Failed to fetch') } })
    await expect(failed).rejects.toThrow('Failed to fetch')
    await expect(failed).rejects.not.toMatchObject({ indexMismatch: true })
    const denied = new Response(JSON.stringify({ error: 'The link expired.' }), { status: 403, headers: { 'content-type': 'application/json' } })
    await expect(commands.model.attachIndex({ bundleId: BOX_BUNDLE, fetch: async () => denied })).rejects.toThrow('The link expired.')
    await expect(commands.model.attachIndex({ bundleId: BOX_BUNDLE, fetch: async () => new Response(new Uint8Array(64)) })).rejects.toThrow('Not a Kyumi CAD display file')
    await expect(commands.model.attachIndex({ bundleId: BOX_BUNDLE })).rejects.toBeInstanceOf(TypeError)
    expectStillView()
    // A later attach of the right display still works.
    await attach()
    expect(states()).toEqual(['loading', 'viewing', 'ready'])
  })
})

describe('a newer load ends a view and an attach in flight (task 4.3; design Decision 8)', () => {
  /** Starts an attach whose display the test answers itself: {promise, answer, signal()}. */
  function attachInFlight(bytes = fixtureBytes()) {
    const answer = deferred()
    const fetch = vi.fn(() => answer.promise)
    const promise = mounted.viewer.commands.model.attachIndex({ bundleId: BOX_BUNDLE, fetch })
    return { promise, signal: () => fetch.mock.calls[0][0], answer: () => answer.resolve(displayResponse(bytes)) }
  }

  it('a load during the fetch: the attach copies nothing, reports no ready and resolves; the new model loads as usual', async () => {
    await loadView()
    const { viewer, services } = mounted
    const first = attachInFlight()
    await settle(20)
    services.model.load.mockImplementationOnce(async () => displayResponse(otherFileBytes()))
    const loading = viewer.load(loadRequest({ name: 'other.step', bundleId: OTHER_BUNDLE }))
    expect(first.signal().aborted).toBe(true)
    first.answer()
    await expect(first.promise).resolves.toBeUndefined()
    await loading
    await until(() => modelState(mounted.events) === 'ready', { what: 'the other model' })
    expect(mounted.events.filter((event) => event.state === 'ready')).toEqual([{ state: 'ready', name: 'other.step', bundleId: OTHER_BUNDLE }])
    expect(viewer.test.payload.bundleId).toBe(OTHER_BUNDLE)
    expect(viewer.test.indexing).toBeNull()
    await settle(80)
  })

  it('a view load of another file during the fetch: the first file\'s index never reaches the second file\'s view', async () => {
    await loadView()
    const { viewer, services } = mounted
    const first = attachInFlight()
    await settle(20)
    services.model.load.mockImplementationOnce(async () => displayResponse(viewBytes(otherFileBytes())))
    await viewer.load(loadRequest({ name: 'other.step', bundleId: OTHER_BUNDLE, indexing: true }))
    first.answer()
    await expect(first.promise).resolves.toBeUndefined()
    await settle(40)
    expect(states()).toEqual(['loading', 'viewing', 'loading', 'viewing'])
    expect(viewer.test.payload.bundleId).toBe(OTHER_BUNDLE)
    expectStillView()
  })

  it('showPreparing during the fetch: no ready, nothing copied, the promise resolves', async () => {
    await loadView()
    const first = attachInFlight()
    await settle(20)
    mounted.viewer.showPreparing()
    expect(first.signal().aborted).toBe(true)
    first.answer()
    await expect(first.promise).resolves.toBeUndefined()
    await settle(40)
    expect(states()).toEqual(['loading', 'viewing', 'preparing'])
    expect(mounted.viewer.test.indexing).toBe('running')
    expect(mounted.viewer.test.payload.validation).toBeNull()
    expect(mounted.services.measurements.load).not.toHaveBeenCalled()
  })

  it('dispose during the fetch: the promise resolves and nothing runs afterwards', async () => {
    await loadView()
    const { events, services } = mounted
    const first = attachInFlight()
    await settle(20)
    mounted.unmount()
    mounted = null
    expect(first.signal().aborted).toBe(true)
    first.answer()
    await expect(first.promise).resolves.toBeUndefined()
    await settle(40)
    expect(events.map((event) => event.state)).toEqual(['loading', 'viewing'])
    expect(services.measurements.load).not.toHaveBeenCalled()
  })

  it('a second attach during the first one\'s fetch: the first resolves with nothing, the second attaches, ready fires once', async () => {
    await loadView()
    const first = attachInFlight()
    await settle(20)
    const second = attach()
    expect(first.signal().aborted).toBe(true)
    first.answer()
    await expect(first.promise).resolves.toBeUndefined()
    await second
    await settle(60)
    expect(states()).toEqual(['loading', 'viewing', 'ready'])
    expect(mounted.services.measurements.load).toHaveBeenCalledTimes(1)
    expect(mounted.viewer.test.indexing).toBeNull()
  })

  it('a fetch that rejects after the attach was overtaken ends without an error', async () => {
    await loadView()
    const answer = deferred()
    const promise = mounted.viewer.commands.model.attachIndex({ bundleId: BOX_BUNDLE, fetch: () => answer.promise })
    await settle(20)
    mounted.viewer.showPreparing()
    answer.reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))
    await expect(promise).resolves.toBeUndefined()
  })

  it('a full load over a view fires ready, reads the kept list and leaves no control dimmed', async () => {
    await loadView()
    const { viewer, services } = mounted
    services.model.load.mockImplementationOnce(async () => displayResponse())
    await viewer.load(loadRequest({ camera: viewer.commands.camera.get() }))
    await until(() => modelState(mounted.events) === 'ready', { what: 'the full model' })
    await settle(80)
    expect(states()).toEqual(['loading', 'viewing', 'loading', 'ready'])
    expect(viewer.test.indexing).toBeNull()
    expect(services.measurements.load).toHaveBeenCalledTimes(1)
    expect(button('pill-measure').getAttribute('aria-disabled')).toBeNull()
    expect(callsTo('Viewer.render')).toHaveLength(2)
  })

  it('a load that fails over a view leaves the view and its wording as they were', async () => {
    await loadView()
    const { viewer, services } = mounted
    viewer.commands.model.indexingFailed()
    services.model.load.mockImplementationOnce(async () => { throw new Error('The connection dropped.') })
    await viewer.load(loadRequest())
    expect(states()).toEqual(['loading', 'viewing', 'loading', 'failed'])
    expectStillView({ wording: 'failed' })
    expect(viewer.test.payload.bundleId).toBe(BOX_BUNDLE)
    expect(mounted.errors.map(([error]) => error.message)).toEqual(['The connection dropped.'])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// A failed indexing
// ---------------------------------------------------------------------------------------------------------------------

describe('a failed indexing changes the reason and keeps the model (task 4.4; design Decision 5)', () => {
  const DIMMED = { 'pill-measure': 'measure', 'pill-measure-menu': 'measure', 'tool-snap': 'snapping', 'tool-snap-settings': 'snapping', 'pill-place': 'placePin',
    'pill-place-menu': 'placePin', 'tool-gdt': 'gdt', 'tool-gdt-settings': 'gdt', 'tool-annotate': 'annotate', 'tool-annotate-settings': 'annotate',
    'pill-normal': 'normalTo', 'view-normal': 'normalTo', 'view-sheet-normal': 'normalTo', 'tool-properties': 'properties', 'tool-annots': 'annotations' }
  const KEYS = [['m', 'measure'], ['k', 'measure'], ['Shift+S', 'snapping'], ['c', 'placePin'], ['g', 'gdt'], ['a', 'annotate'], ['n', 'normalTo'], ['p', 'properties'],
    ['Shift+G', 'annotations'], [']', 'pins'], ['[', 'pins']]
  function expectWording(options) {
    for (const [id, tool] of Object.entries(DIMMED)) {
      expect(button(id).dataset.reason, id).toBe(why(tool, options))
      expect(button(id).getAttribute('aria-description'), id).toBe(why(tool, options))
    }
    for (const id of ['section-from-selected', 'section-pick-face']) expect(button(id).title, id).toBe(why('faceSection', options))
    expect(mounted.root.querySelector('#section-note').textContent).toBe(why('cutSurfaces', options))
    for (const [chord, tool] of KEYS) { pressKey(chord); expect(line(), chord).toBe(why(tool, options)) }
    clickTreeRow(mounted.root)
    openGroundMenu(mounted.root)
    const rows = Object.fromEntries(menuRows(mounted.root).map(([action, enabled, reason]) => [action, [enabled, reason]]))
    expect(rows.measure).toEqual([false, why('measure', options)])
    expect(rows.comment).toEqual([false, why('placePin', options)])
    expect(rows['normal-to']).toEqual([false, why('normalTo', options)])
    mounted.viewer.commands.escape()
  }

  it('every button, key and menu item says the failed sentence; indexingFailed(false) puts the waiting one back', async () => {
    await loadView()
    const { viewer } = mounted
    const before = { payload: viewer.test.payload, camera: viewer.commands.camera.get(), renders: callsTo('Viewer.render').length, events: states() }
    expectWording({ failed: false })
    viewer.commands.model.indexingFailed()
    expect(viewer.test.indexing).toBe('failed')
    expect(why('measure', { failed: true })).toBe('Measure needs the index, and indexing failed.')
    expectWording({ failed: true })
    viewer.commands.model.indexingFailed(false)
    expect(viewer.test.indexing).toBe('running')
    expectWording({ failed: false })
    viewer.commands.model.indexingFailed(true)
    expectWording({ failed: true })
    // No model event, and the model, its camera and its scene are as they were.
    expect(states()).toEqual(before.events)
    expect(viewer.test.payload).toBe(before.payload)
    expect(viewer.commands.camera.get()).toEqual(before.camera)
    expect(callsTo('Viewer.render')).toHaveLength(before.renders)
    expect(dataCalls()).toEqual({ 'model.load': 1 })
    expect(mounted.errors).toEqual([])
  })

  it('closes an open right-click menu, whose rows carried the other wording, and a shown reason follows', async () => {
    await loadView()
    const { viewer, root } = mounted
    openGroundMenu(root)
    expect(viewer.test.dismiss.open).toBe('menu')
    button('tool-properties').dispatchEvent(new Event('pointerenter'))
    expect(root.querySelector('.row-tooltip-now').textContent).toBe(why('properties'))
    viewer.commands.model.indexingFailed()
    expect(viewer.test.dismiss.open).toBeNull()
    expect(root.querySelector('.row-tooltip-now').textContent).toBe(why('properties', { failed: true }))
  })

  it('the attach works from the failed wording, and from the waiting wording after a retry', async () => {
    await loadView()
    mounted.viewer.commands.model.indexingFailed()
    await attach()
    expect(states()).toEqual(['loading', 'viewing', 'ready'])
    expect(mounted.viewer.test.indexing).toBeNull()
    expect(button('pill-measure').getAttribute('aria-disabled')).toBeNull()
    await settle(80)
    mounted.unmount()
    await loadView()
    mounted.viewer.commands.model.indexingFailed()
    mounted.viewer.commands.model.indexingFailed(false)
    await attach()
    expect(states()).toEqual(['loading', 'viewing', 'ready'])
  })

  it('without a view on screen it does nothing: no model, a full model, and after the attach', async () => {
    mounted = mountViewer()
    const { viewer } = mounted
    await viewer.ready
    viewer.commands.model.indexingFailed()
    expect(viewer.test.indexing).toBeNull()
    await viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the model' })
    await settle(80)
    const today = buttonStates(mounted.root)
    viewer.commands.model.indexingFailed()
    viewer.commands.model.indexingFailed(false)
    expect(viewer.test.indexing).toBeNull()
    expect(buttonStates(mounted.root)).toEqual(today)
    expect(states()).toEqual(['loading', 'ready'])
  })
})
