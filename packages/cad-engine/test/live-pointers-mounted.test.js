// add-live-presence tasks 6.1 to 6.3 in the mounted engine (design D12; spec live-cursors): the `pointer` event as the
// host hears it, the parts' frames under explode, and `commands.remotePointers.set`. The stand-in draws nothing, so the
// canvas gets a size and the id picker a hit the test chooses.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { modelState, mountViewer, until } from './support/mount.js'
import { SECOND_PART, settle, twoBoxBytes, viewBytes } from './support/indexing.js'
import { createServiceSpies, displayResponse, loadRequest } from './support/services.js'
import { standIn } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const PART = '/model/solid-1'
const RECT = { left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON() {} }

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

/** Mounts and loads `bytes` (a full load, or a view with `indexing`), with the canvas sized and the picker under test control. */
async function open(bytes, { indexing = false } = {}) {
  const services = createServiceSpies({ model: { load: vi.fn(async () => displayResponse(bytes)) } })
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest(indexing ? { indexing: true } : {}))
  await until(() => modelState(mounted.events) === (indexing ? 'viewing' : 'ready'), { what: 'the model' })
  await settle(60)
  const library = standIn.viewers[0]
  // The canvas fills the stage, as in the app (the overlay's width is the part of the canvas the side card leaves).
  library.getCanvas().getBoundingClientRect = () => RECT
  mounted.root.querySelector('.lab-stage').getBoundingClientRect = () => RECT
  // What the id buffer shows: one entity at one scene point, or nothing.
  const picker = { path: null, point: null, reads: 0 }
  library.idPicker.pickAt = (_x, _y, options) => {
    picker.reads += 1
    if (!picker.path || (options?.topoFilter && !options.topoFilter.some((kind) => picker.path.includes(`/${kind}s/`)))) return null
    return { id: 7, info: { id: 7, path: picker.path }, point: { x: picker.point[0], y: picker.point[1], z: picker.point[2] } }
  }
  return { library, picker, canvas: library.getCanvas(), stage: mounted.root.querySelector('.lab-stage') }
}

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))
const frames = async (count = 3) => { for (let index = 0; index < count; index += 1) await frame() }
const pointerOn = (target, type, fields = {}) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 120, clientY: 80, buttons: 0, ...fields }))

describe('the pointer event', () => {
  it('reports the part, the entity and the point under the pointer, once a frame, and null once when it leaves', async () => {
    const { picker, canvas, stage } = await open(twoBoxBytes())
    const reports = []
    mounted.viewer.on('pointer', (report) => reports.push(report))
    picker.path = `${PART}/faces/faces_2`
    picker.point = [10, 20, 30]
    pointerOn(canvas, 'pointermove')
    await frames()
    expect(reports).toEqual([{ partId: PART, entity: { kind: 'face', index: 2 }, pointLocalMm: [10, 20, 30], pointMm: [10, 20, 30],
      generation: mounted.viewer.test.payload.generation }])
    // A burst of moves inside one frame: one report, where the pointer ended.
    for (const x of [1, 2, 3]) { picker.point = [x, 0, 0]; pointerOn(canvas, 'pointermove', { clientX: 120 + x }) }
    await frames()
    expect(reports.map((report) => report?.pointMm)).toEqual([[10, 20, 30], [3, 0, 0]])
    pointerOn(stage, 'pointerleave', { bubbles: false })
    await frames()
    pointerOn(stage, 'pointerleave', { bubbles: false })
    await frames()
    expect(reports.at(-1)).toBeNull()
    expect(reports).toHaveLength(3)
    expect(mounted.errors).toEqual([])
  })

  it('stays quiet while a button is held over the model, then reports once where the pointer is', async () => {
    const { picker, canvas } = await open(twoBoxBytes())
    const reports = []
    mounted.viewer.on('pointer', (report) => reports.push(report))
    picker.path = `${PART}/faces/faces_1`
    picker.point = [1, 1, 1]
    pointerOn(canvas, 'pointermove')
    await frames()
    pointerOn(canvas, 'pointerdown', { buttons: 1 })
    for (const x of [2, 3, 4]) {
      picker.point = [x, 1, 1]
      pointerOn(canvas, 'pointermove', { buttons: 1, clientX: 120 + x })
      await frames(2)
    }
    expect(reports).toHaveLength(1)
    pointerOn(canvas, 'pointerup', { buttons: 0 })
    await frames()
    expect(reports.map((report) => report.pointMm)).toEqual([[1, 1, 1], [4, 1, 1]])
  })

  it('carries the model point only while the model is a view (its index still being made)', async () => {
    const { picker, canvas } = await open(viewBytes(), { indexing: true })
    const reports = []
    mounted.viewer.on('pointer', (report) => reports.push(report))
    picker.path = `${PART}/faces/faces_0`
    picker.point = [5, 6, 7]
    pointerOn(canvas, 'pointermove')
    await frames()
    expect(reports).toEqual([{ partId: null, entity: null, pointLocalMm: null, pointMm: [5, 6, 7], generation: null }])
  })

  it('reads nothing without a handler: the id buffer is read as often as before one subscribed and after it left', async () => {
    const { picker, canvas } = await open(twoBoxBytes())
    picker.path = `${PART}/faces/faces_2`
    picker.point = [10, 20, 30]
    const readsFor = async (x) => {
      const before = picker.reads
      pointerOn(canvas, 'pointermove', { clientX: x })
      await frames()
      return picker.reads - before
    }
    const without = await readsFor(130)
    const handler = vi.fn()
    const stop = mounted.viewer.on('pointer', handler)
    await frames()
    const listening = await readsFor(140)
    stop()
    const after = await readsFor(150)
    expect(handler).toHaveBeenCalled()
    expect(listening).toBeGreaterThan(without)
    expect(after).toBe(without)
  })
})

describe('the parts\' frames under explode (task 6.2)', () => {
  it('puts a part-local point back on the part where explode moved it, and reports the moved point in both frames', async () => {
    const { library, picker, canvas } = await open(twoBoxBytes())
    const group = library.nestedGroup.groups[SECOND_PART]
    // The second box sits 60 mm along x; explode moves its group (view-effects.js), here 40 mm up.
    const local = [65, 5, 5]
    expect(mounted.viewer.test.partFrame(SECOND_PART).toWorld(local)).toEqual(local)
    group.position.set(0, 0, 40)
    library.nestedGroup.rootGroup.updateMatrixWorld(true)
    const frameNow = mounted.viewer.test.partFrame(SECOND_PART)
    expect(frameNow.toWorld(local)).toEqual([65, 5, 45])
    expect(frameNow.toLocal([65, 5, 45])).toEqual(local)
    expect(frameNow.toModel([65, 5, 45])).toEqual(local)
    // The pointer on the moved part reports the same point as before the explode.
    const reports = []
    mounted.viewer.on('pointer', (report) => reports.push(report))
    picker.path = `${SECOND_PART}/faces/faces_3`
    picker.point = [65, 5, 45]
    pointerOn(canvas, 'pointermove')
    await frames()
    expect(reports[0]).toMatchObject({ partId: SECOND_PART, pointLocalMm: local, pointMm: local })
  })

  it('draws a remote pointer on the moved part, and at the model point for another generation', async () => {
    const { library, picker } = await open(twoBoxBytes())
    const THREE = mounted.viewer.test.THREE
    const camera = library.camera.getCamera()
    const at = (point) => {
      camera.updateMatrixWorld()
      const projected = new THREE.Vector3(...point).project(camera)
      return [Math.round((projected.x + 1) * RECT.width / 2 * 10) / 10, Math.round((1 - projected.y) * RECT.height / 2 * 10) / 10]
    }
    const placed = (key) => {
      const marker = mounted.root.querySelector(`.remote-pointer[data-key="${key}"]`)
      return [Number.parseFloat(marker.style.left), Number.parseFloat(marker.style.top)]
    }
    const generation = mounted.viewer.test.payload.generation
    const remote = (fields) => ({ key: 'conn-1', label: 'Wei Zhang', colour: '#f59e0b', generation, partId: SECOND_PART,
      entity: { kind: 'face', index: 3 }, pointLocalMm: [65, 5, 5], pointMm: [65, 5, 5], ...fields })
    library.nestedGroup.groups[SECOND_PART].position.set(0, 0, 40)
    library.nestedGroup.rootGroup.updateMatrixWorld(true)
    mounted.viewer.commands.remotePointers.set([remote(), remote({ key: 'conn-2', label: 'Ana', generation: 'another-generation' })])
    expect(placed('conn-1')).toEqual(at([65, 5, 45]))
    expect(placed('conn-2')).toEqual(at([65, 5, 5]))
    const label = mounted.root.querySelector('.remote-pointer[data-key="conn-1"] .remote-pointer-label')
    expect(label.textContent).toContain('Wei Zhang')
    expect(label.querySelector('.remote-pointer-part').textContent).toBe('Second box')
    // The settled pass reads the id buffer at the marker: the moved part shows there, so it is solid; the other is not read.
    picker.path = `${SECOND_PART}/faces/faces_3`
    picker.point = [65, 5, 45]
    await until(() => mounted.root.querySelector('.remote-pointer[data-key="conn-1"]').dataset.state === 'solid', { what: 'the solid marker' })
    expect(mounted.root.querySelector('.remote-pointer[data-key="conn-2"]').dataset.state).toBe('hollow')
    expect(mounted.root.querySelector('.remote-pointer-faces g[data-key="conn-1"] [data-role=fill]').getAttribute('d')).toMatch(/^M/)
    mounted.viewer.commands.remotePointers.set([])
    expect(mounted.root.querySelector('.remote-pointers').hidden).toBe(true)
    expect(mounted.errors).toEqual([])
  })

  it('takes a list after dispose without drawing or throwing', async () => {
    await open(twoBoxBytes())
    const { viewer, root } = mounted
    mounted.unmount()
    mounted = null
    expect(() => viewer.commands.remotePointers.set([{ key: 'k', label: 'x', colour: '#000', pointMm: [0, 0, 0] }])).not.toThrow()
    expect(root.querySelector('.remote-pointers')).toBeNull()
  })
})
