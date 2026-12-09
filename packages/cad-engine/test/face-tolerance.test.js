// One face-tolerance rule and its consumers (use-measured-pick-window design Decisions 1 and 2, tasks 1.2 and 2.2 to
// 2.5): the rule against the shared window contract (restapi deliver-cad-deviation-sidecar's
// tests/fixtures/cad-measured-pick-window/window-contract.json, copied byte for byte), then every consumer: new pins and
// GD&T callouts (spotAt), the stored defaults, the callout match, the re-find and the cut-surface click.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildAnnotation, normalizeAnnotationAnchor } from '../src/annotation-model.js'
import { createCapPicking } from '../src/cap-picking.js'
import { pinSitsOnAnchor } from '../src/comment-controller.js'
import { resolvePinAnchor } from '../src/pin-anchor.js'
import { faceTolerances, NON_ANALYTIC_TOLERANCE_MM, normalizePin, PIN_TOLERANCE_MM } from '../src/pin-model.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { BOX_PART, BSPLINE, boxBytesWithFaceTypes, boxSidecar, CYLINDER, oldPin, openPart, PLANE, triangleShape } from './support/pick-window.js'
import { createServiceSpies, displayResponse, loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const CONTRACT_FILE = path.join(__dirname, 'fixtures', 'window-contract.json')
// The sha256 restapi deliver-cad-deviation-sidecar task 7.5 records for its window-contract.json.
const CONTRACT_SHA256 = 'a4db377e27009578dbf2e002216327352403573b4195dfe32ff44d27da5ce9a3'
const contractBytes = () => fs.readFileSync(CONTRACT_FILE)
const contract = () => JSON.parse(contractBytes().toString('utf8'))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

// The box with faces 0 and 1 retyped as B-spline faces, face 1 measured at 0.3 mm by a valid sidecar; faces 2 to 5 planar.
async function loadMeasuredBox({ faces = [[1, 0.3]] } = {}) {
  const bytes = boxBytesWithFaceTypes([BSPLINE, BSPLINE, PLANE, PLANE, PLANE, CYLINDER])
  // The display takes a moment, as a real one does (the sidecar is a few kilobytes), so the sidecar is in when it shows.
  const services = createServiceSpies({ model: { load: vi.fn(async () => { await settle(40); return displayResponse(bytes) }) } })
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  const deviation = { fetch: vi.fn(async () => new Response(JSON.stringify(boxSidecar(faces)), { headers: { 'content-type': 'application/json' } })) }
  await mounted.viewer.load(loadRequest({ deviation }))
  await until(() => modelState(mounted.events) === 'ready', { what: 'the measured box' })
  return mounted.viewer.test
}

describe('the shared window contract (task 1.2)', () => {
  it('is restapi\'s file byte for byte: its sha256 is pinned, and a one-byte change misses the pin', () => {
    const bytes = contractBytes()
    expect(sha256(bytes)).toBe(CONTRACT_SHA256)
    const changed = Buffer.from(bytes)
    // "nonAnalytic": 0.2 -> 0.3: one byte.
    changed[changed.indexOf('0.2') + 2] = '3'.charCodeAt(0)
    expect(changed.equals(bytes)).toBe(false)
    expect(sha256(changed)).not.toBe(CONTRACT_SHA256)
  })

  it('gives the engine\'s display tolerances as half the query windows', () => {
    const { onFaceToleranceMm, measuredWindow } = contract()
    expect(2 * PIN_TOLERANCE_MM).toBe(onFaceToleranceMm.analytic)
    expect(2 * NON_ANALYTIC_TOLERANCE_MM).toBe(onFaceToleranceMm.nonAnalytic)
    for (const d of [0, 0.02, 0.07, 0.3]) {
      const measured = faceTolerances([{ id: 'p', shape: { face_types: [BSPLINE] } }], new Map([['p', new Map([[0, d]])]]))
      expect(measured.faceToleranceMm('p', 0)).toBe(Math.max(0.05, d))
      expect(2 * measured.faceToleranceMm('p', 0)).toBe(Math.max(measuredWindow.floorMm, measuredWindow.factor * d))
    }
  })
})

describe('one face-tolerance rule (task 2.2, Decision 1)', () => {
  const parts = [
    { id: 'mixed', shape: { face_types: [PLANE, BSPLINE, BSPLINE, 5, 10, 4, CYLINDER] } },
    { id: 'analytic', shape: { face_types: [PLANE, CYLINDER, 2, 3, 4] } },
    { id: 'unmeasured', shape: { face_types: [PLANE, BSPLINE] } },
  ]
  const measured = new Map([['mixed', new Map([[1, 0.3], [2, 0.02]])]])
  const tolerances = faceTolerances(parts, measured)

  it('a measured face takes max(0.05, d); an unmeasured non-analytic face half the floor; an analytic face 0.05 mm', () => {
    expect(tolerances.faceToleranceMm('mixed', 1)).toBe(0.3)
    expect(tolerances.faceToleranceMm('mixed', 2)).toBe(0.05)
    for (const face of [3, 4]) expect(tolerances.faceToleranceMm('mixed', face)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    for (const face of [0, 5, 6]) expect(tolerances.faceToleranceMm('mixed', face)).toBe(0.05)
    expect(NON_ANALYTIC_TOLERANCE_MM).toBe(0.1)
    // Nothing known: the display tolerance.
    expect(tolerances.faceToleranceMm('nope', 0)).toBe(0.05)
    expect(tolerances.faceToleranceMm('mixed', 99)).toBe(0.05)
    expect(faceTolerances().faceToleranceMm('mixed', 1)).toBe(0.05)
  })

  it('without a sidecar every non-analytic face keeps half the floor', () => {
    const floors = faceTolerances(parts, null)
    expect(floors.faceToleranceMm('mixed', 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(floors.faceToleranceMm('mixed', 0)).toBe(0.05)
  })

  it('a part\'s cut-surface tolerance is the largest of its faces', () => {
    expect(tolerances.partCapToleranceMm('mixed')).toBe(0.3)
    expect(tolerances.partCapToleranceMm('analytic')).toBe(0.05)
    expect(tolerances.partCapToleranceMm('unmeasured')).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(tolerances.partCapToleranceMm('nope')).toBe(0.05)
  })
})

describe('pins and callouts on a face record that face\'s tolerance (task 2.3)', () => {
  const at = { partId: BOX_PART, sourcePoint: [25.4, 25.4, 38.1] }
  const facePick = (index) => ({ ...at, target: 'face', snap: 'on-face', entity: { kind: 'face', index }, faceIndex: index })

  it('spotAt: a measured B-spline face its value, an unmeasured one half the floor, a planar one 0.05 mm, a cut surface the part\'s largest', async () => {
    const test = await loadMeasuredBox()
    expect(test.spotFor(facePick(1)).anchor.toleranceMm).toBe(0.3)
    expect(test.spotFor(facePick(0)).anchor.toleranceMm).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(test.spotFor(facePick(2)).anchor.toleranceMm).toBe(0.05)
    expect(test.spotFor(facePick(5)).anchor.toleranceMm).toBe(0.05)
    for (const pick of [
      { ...at, target: 'edge', snap: 'on-edge', entity: { kind: 'edge', index: 0 } },
      { ...at, target: 'vertex', snap: 'vertex', entity: { kind: 'vertex', index: 0 } },
      { ...at, target: 'centre', snap: 'centre', entity: { kind: 'edge', index: 0 } },
      { ...at, target: 'part', snap: null, entity: null },
    ]) expect(test.spotFor(pick).anchor.toleranceMm, pick.target).toBe(0.05)
    test.section.setState({ planes: { X: { enabled: true, coordinate: 12.7 } } })
    const cap = { ...at, sourcePoint: [12.7, 25.4, 38.1], target: 'cap', snap: 'on-face', entity: null, capNormal: [1, 0, 0],
      cap: { kind: 'cap-face', index: 0, cutSignature: 'cut-1', centroidMm: [12.7, 25.4, 38.1] } }
    expect(test.spotFor(cap).anchor).toMatchObject({ target: 'cap', toleranceMm: 0.3 })
    // A GD&T callout takes its anchor from the same spot (gdt-controller.js lab.spotFor).
    const callout = buildAnnotation({ id: 'callout-1', type: 'text', spot: test.spotFor(facePick(1)), content: { text: 'Flat' } })
    expect(callout.anchor.toleranceMm).toBe(0.3)
    const planarCallout = buildAnnotation({ id: 'callout-2', type: 'text', spot: test.spotFor(facePick(2)), content: { text: 'Flat' } })
    expect(planarCallout.anchor.toleranceMm).toBe(0.05)
  })

  it('keeps the stored defaults: a pin or callout stored without a tolerance reads 0.05 mm', () => {
    const anchor = { v: 1, frame: 'source-mm', target: 'face', partId: BOX_PART, entity: { kind: 'face', index: 1 } }
    expect(normalizePin({ id: 'pin-1', title: 'Old pin', position: { x: 0, y: 0, z: 0 }, anchor }).anchor.toleranceMm).toBe(0.05)
    expect(normalizeAnnotationAnchor(anchor).toleranceMm).toBe(0.05)
    // A stored value is the pin's record, whatever the face's tolerance is now.
    expect(normalizePin({ id: 'pin-2', title: 'New pin', position: { x: 0, y: 0, z: 0 }, anchor: { ...anchor, toleranceMm: 0.3 } }).anchor.toleranceMm).toBe(0.3)
  })

  it('a pin 0.06 mm from its callout\'s anchor on a measured face does not sit on it (pinSitsOnAnchor stays 0.05 mm)', () => {
    const anchor = { partId: BOX_PART, target: 'face', entity: { kind: 'face', index: 1 }, toleranceMm: 0.3 }
    const record = { anchor, position: { x: 25.4, y: 25.4, z: 38.1 } }
    const pin = (y) => ({ anchor, position: { x: 25.4, y, z: 38.1 } })
    expect(pinSitsOnAnchor(pin(25.44), record)).toBe(true)
    expect(pinSitsOnAnchor(pin(25.46), record)).toBe(false)
  })
})

describe('face pins are re-found within the larger of the stored and the face tolerance (task 2.4)', () => {
  const bspline = openPart(triangleShape([BSPLINE]))
  const measured = () => 0.3
  const resolve = (pin, faceTolerance = measured, part = bspline) => resolvePinAnchor(pin, { generation: 'new', part, faceTolerance })

  it('an old 0.05 mm pin is found 0.5 mm from a 0.3 mm face and not 0.7 mm from it', () => {
    expect(resolve(oldPin({ position: [0, 0, 0.5], toleranceMm: 0.05 }))).toMatchObject({ state: 'refound', entity: { kind: 'face', index: 0 } })
    expect(resolve(oldPin({ position: [0, 0, 0.7], toleranceMm: 0.05 })).state).toBe('missing')
    // Without the face's value (no sidecar, an analytic face), the stored radius as before.
    expect(resolve(oldPin({ position: [0, 0, 0.5], toleranceMm: 0.05 }), () => 0.05).state).toBe('missing')
    expect(resolve(oldPin({ position: [0, 0, 0.09], toleranceMm: 0.05 }), null).state).toBe('refound')
    expect(resolve(oldPin({ position: [0, 0, 0.11], toleranceMm: 0.05 }), null).state).toBe('missing')
    // The larger of the two: a stored 0.3 mm keeps its radius on a 0.05 mm face; an unusable face value keeps the stored.
    expect(resolve(oldPin({ position: [0, 0, 0.55], toleranceMm: 0.3 }), () => 0.05).state).toBe('refound')
    expect(resolve(oldPin({ position: [0, 0, 0.5], toleranceMm: 0.05 }), () => Number.NaN).state).toBe('missing')
  })

  it('the same pin is refused where the face\'s normal differs from its direction by more than 10 degrees', () => {
    const tilt = (degrees) => [Math.sin(degrees * Math.PI / 180), 0, Math.cos(degrees * Math.PI / 180)]
    expect(resolve(oldPin({ position: [0, 0, 0.5], normal: tilt(5), toleranceMm: 0.05 })).state).toBe('refound')
    expect(resolve(oldPin({ position: [0, 0, 0.5], normal: tilt(15), toleranceMm: 0.05 })).state).toBe('missing')
  })

  it('an edge pin stays limited to 2 x its stored 0.05 mm', () => {
    const edge = (y) => resolve(oldPin({ target: 'edge', position: [0, y, 0], toleranceMm: 0.05 })).state
    expect(edge(-10.09)).toBe('refound')
    expect(edge(-10.11)).toBe('missing')
    const vertex = (x) => resolve(oldPin({ target: 'vertex', position: [x, -10, 0], toleranceMm: 0.05 })).state
    expect(vertex(-10.11)).toBe('missing')
  })

  it('in the viewer: the open model\'s measured face re-finds an old pin 0.5 mm off it, not one 0.7 mm off', async () => {
    const test = await loadMeasuredBox()
    const view = (issueId, x) => ({
      issueId, version: 'v1', kind: 'finding', severity: 'major', title: issueId, raiser: null, status: 'open', revision: 1, canMove: true,
      position: { x, y: 25.4, z: 38.1 }, normal: { x: 1, y: 0, z: 0 },
      anchor: { v: 1, frame: 'source-mm', target: 'face', snap: 'on-face', partId: BOX_PART, componentId: null, occurrenceLabel: 'Part',
        entity: { kind: 'face', index: 3 }, topology: 'old-digest', generation: 'old-generation', toleranceMm: 0.05 },
    })
    mounted.viewer.commands.pins.replace([view('near', 25.9), view('far', 26.1)])
    await until(() => test.pinAnchors.near && test.pinAnchors.far, { what: 'both re-finds' })
    expect(test.pinAnchors.near).toMatchObject({ state: 'refound', entity: { kind: 'face', index: 1 } })
    expect(test.pinAnchors.far.state).toBe('missing')
  })
})

describe('cut-surface clicks use the largest tolerance of the part\'s faces (task 2.5)', () => {
  // A cap picker over one cut (X = 0) whose profiles answer the square cap face, as main.js wires it.
  async function capPicker(capToleranceMm) {
    const section = { sourceMode: 'xyz', planes: { X: { enabled: true, coordinate: 0 } } }
    const answer = { cut: { planes: [{ normal: [1, 0, 0], offsetMm: 0 }] }, cutSignature: 'cut-1',
      parts: [{ partId: 'p', available: true, faces: [{ index: 0, planeIndex: 0, normal: [1, 0, 0], centroidMm: [0, 5, 5], areaMm2: 100,
        vertices: [], loops: [{ outer: true, edges: [{ index: 0, polylineMm: [[0, 0, 0], [0, 10, 0], [0, 10, 10], [0, 0, 10], [0, 0, 0]] }] }] }] }] }
    const lab = {
      geometryClient: { supports: () => true, request: vi.fn(async () => answer) },
      loaded: () => true, payload: () => ({ bundleId: 'bundle-1', generation: 'bundle-1' }), sectionState: () => section,
      dragging: () => false, parts: () => [{ id: 'p', bounds: { min: [-1, -1, -1], max: [1, 11, 11] } }], exploded: () => false,
      wireframe: () => false, pickContext: () => ({ tool: 'comment', topology: true }), componentName: () => 'Part',
      ...(capToleranceMm ? { capToleranceMm } : {}),
    }
    const picking = createCapPicking(lab, { setTimer: (run) => { run(); return 1 }, clearTimer: () => {} })
    picking.sync()
    await until(() => picking.partState('p') === 'ready', { what: 'the profiles' })
    return (point) => picking.stateAt({ partId: 'p', key: 'X', point }, { tool: 'comment', topology: true })
  }

  it('a click 0.2 mm outside the outline is taken on a part whose largest tolerance is 0.3 mm', async () => {
    const stateAt = await capPicker(() => 0.3)
    expect(stateAt([0, 10.2, 5])).toBe('ready')
    expect(stateAt([0, 10.4, 5])).toBe('refused')
  })

  it('and refused on an all-analytic part (0.05 mm), as without the part\'s tolerances', async () => {
    const analytic = faceTolerances([{ id: 'p', shape: { face_types: [PLANE, CYLINDER] } }])
    expect(await capPicker(analytic.partCapToleranceMm).then((stateAt) => stateAt([0, 10.2, 5]))).toBe('refused')
    const none = await capPicker(null)
    expect(none([0, 10.2, 5])).toBe('refused')
    expect(none([0, 10.04, 5])).toBe('ready')
  })
})
