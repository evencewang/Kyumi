// The mount smoke test (adopt-cad-engine-source task 4.4): the engine mounts as the app mounts it and loads the box
// fixture through a fake model service, under the stand-in.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { readDisplayResponse } from '../src/index.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, displayResponse, fixtureBytes, loadRequest } from './support/services.js'
import { callsTo } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

describe('the engine on a jsdom root', () => {
  it('decodes the box fixture with readDisplayResponse', async () => {
    const data = await readDisplayResponse(displayResponse(fixtureBytes('box-mm')))
    expect(data.name).toBe('box-mm')
    expect(data.units).toBe('mm')
    expect(data.stats).toEqual({ faces: 6, edges: 12, triangles: 12 })
    expect(data.shapes.parts.map((part) => part.id)).toEqual(['/model/solid-1'])
  })

  it('loads the fixture to model ready, with no console error, and the spies record the load', async () => {
    const services = createServiceSpies()
    mounted = mountViewer({ services })
    const request = loadRequest()
    await mounted.viewer.ready
    await mounted.viewer.load(request)
    await until(() => modelState(mounted.events) === 'ready', { what: 'model ready' })

    expect(mounted.events.map((event) => event.state)).toEqual(['loading', 'ready'])
    expect(mounted.events.at(-1)).toMatchObject({ state: 'ready', name: 'box-mm.step', bundleId: expect.any(String) })
    expect(mounted.errors).toEqual([])

    // The load's calls: one model read with the host's request and an abort signal, the kept measurements once.
    expect(services.model.load).toHaveBeenCalledTimes(1)
    const [asked, options] = services.model.load.mock.calls[0]
    expect(asked).toBe(request)
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(options.signal.aborted).toBe(false)
    await until(() => services.measurements.load.mock.calls.length === 1, { what: 'the kept measurements read' })
    expect(services.measurements.save).not.toHaveBeenCalled()
    expect(services.pins.move).not.toHaveBeenCalled()
    expect(services.annotations.save).not.toHaveBeenCalled()

    // The library drew the fixture's one part, and the handle reads the model on screen.
    const renders = callsTo('Viewer.render')
    expect(renders).toHaveLength(1)
    expect(renders[0].args[0].parts.map((part) => part.id)).toEqual(['/model/solid-1'])
    expect(mounted.viewer.test.payload.name).toBe('box-mm.step')
    expect(mounted.root.querySelector('#lab-body').dataset.frameState).toBeUndefined()
    // The fixture's one part is named "Open CASCADE STEP translator 7.8 1", OpenCASCADE's placeholder: the tree's top
    // line shows the file's name instead (part-names.test.js).
    expect(mounted.root.querySelector('#tree-host .x-tree-label').textContent).toBe('box-mm.step')

    // The new model's fit (a frame later) aims the camera at the part's centre; the camera stays finite.
    await until(() => callsTo('Viewer.setCameraTarget').length > 0, { what: 'the fit' })
    const library = mounted.viewer.test.viewer
    for (const read of ['getCameraPosition', 'getCameraTarget', 'getCameraQuaternion']) expect(library[read]().every(Number.isFinite)).toBe(true)
    const [x, y, z] = library.getCameraTarget()
    expect([x, y, z].map((value) => Math.round(value * 1000) / 1000)).toEqual([12.7, 25.4, 38.1])
  })
})
