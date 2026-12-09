// Characterization of the engine's pick and pin tolerances as shipped (use-measured-pick-window task 1.1), written
// before the change against the unedited source. The box fixture's six faces are all planar, so the change keeps every
// case here as it is: on analytic geometry nothing moves.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { capFaceAt } from '../src/cap-profile.js'
import { pinSitsOnAnchor } from '../src/comment-controller.js'
import { resolvePinAnchor } from '../src/pin-anchor.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { BOX_PART, oldPin, openPart, squareCap } from './support/pick-window.js'
import { loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

async function loadBox() {
  mounted = mountViewer()
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest())
  await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
  return mounted.viewer.test
}

describe('the pick and pin tolerances as shipped', () => {
  it('spotAt stores 0.05 mm on face, edge, vertex, centre, part and cut-surface targets (comment-controller.js:553-564)', async () => {
    const test = await loadBox()
    const at = { partId: BOX_PART, sourcePoint: [25.4, 25.4, 38.1] }
    const picks = [
      { ...at, target: 'face', snap: 'on-face', entity: { kind: 'face', index: 1 }, faceIndex: 1 },
      { ...at, target: 'edge', snap: 'on-edge', entity: { kind: 'edge', index: 0 } },
      { ...at, target: 'vertex', snap: 'vertex', entity: { kind: 'vertex', index: 0 } },
      { ...at, target: 'centre', snap: 'centre', entity: { kind: 'edge', index: 0 } },
      { ...at, target: 'part', snap: null, entity: null },
    ]
    for (const pick of picks) expect(test.spotFor(pick)?.anchor.toleranceMm, pick.target).toBe(0.05)
    // A cut-surface pin needs a cut on (buildPinDraft).
    test.section.setState({ planes: { X: { enabled: true, coordinate: 12.7 } } })
    const cap = { ...at, sourcePoint: [12.7, 25.4, 38.1], target: 'cap', snap: 'on-face', entity: null, capNormal: [1, 0, 0],
      cap: { kind: 'cap-face', index: 0, cutSignature: 'cut-1', centroidMm: [12.7, 25.4, 38.1] } }
    expect(test.spotFor(cap)?.anchor).toMatchObject({ target: 'cap', toleranceMm: 0.05 })
  })

  it('resolvePinAnchor looks within 2 x the stored tolerance, 0.05 mm when none is stored (pin-anchor.js:110-133)', () => {
    const at = (z, toleranceMm) => resolvePinAnchor(oldPin({ position: [0, 0, z], toleranceMm }), { generation: 'new', part: openPart() }).state
    expect(at(0.09, 0.05)).toBe('refound')
    expect(at(0.11, 0.05)).toBe('missing')
    expect(at(0.09, undefined)).toBe('refound')
    expect(at(0.11, undefined)).toBe('missing')
    expect(at(0.59, 0.3)).toBe('refound')
    expect(at(0.61, 0.3)).toBe('missing')
    // Edges and vertices: the same radius.
    const edge = (y) => resolvePinAnchor(oldPin({ target: 'edge', position: [0, y, 0] }), { generation: 'new', part: openPart() }).state
    expect(edge(-10.09)).toBe('refound')
    expect(edge(-10.11)).toBe('missing')
    const vertex = (x) => resolvePinAnchor(oldPin({ target: 'vertex', position: [x, -10, 0] }), { generation: 'new', part: openPart() }).state
    expect(vertex(-10.09)).toBe('refound')
    expect(vertex(-10.11)).toBe('missing')
  })

  it('capFaceAt takes a point within 0.05 mm of a cap outline and refuses one 0.06 mm away (cap-profile.js:180-196)', () => {
    const indexed = squareCap()
    expect(capFaceAt(indexed, 'X', [0, 5, 5])?.index).toBe(0)
    expect(capFaceAt(indexed, 'X', [0, 10.04, 5])?.index).toBe(0)
    expect(capFaceAt(indexed, 'X', [0, 10.06, 5])).toBeNull()
    // Off the face's plane: the same tolerance.
    expect(capFaceAt(indexed, 'X', [0.04, 5, 5])?.index).toBe(0)
    expect(capFaceAt(indexed, 'X', [0.06, 5, 5])).toBeNull()
  })

  it('pinSitsOnAnchor decides within 0.05 mm (comment-controller.js:95-102)', () => {
    const record = { anchor: { partId: 'p', target: 'face', entity: { kind: 'face', index: 0 } }, position: { x: 0, y: 0, z: 0 } }
    const pin = (x) => ({ anchor: { partId: 'p', target: 'face', entity: { kind: 'face', index: 0 } }, position: { x, y: 0, z: 0 } })
    expect(pinSitsOnAnchor(pin(0.04), record)).toBe(true)
    expect(pinSitsOnAnchor(pin(0.06), record)).toBe(false)
  })
})
