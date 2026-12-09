// Characterization of the engine's load path as shipped (adopt-cad-engine-source task 4.5), written before any engine
// edit: later changes (rows 18c, 23d) keep these passing or change them on purpose.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, deferred, displayResponse, loadRequest } from './support/services.js'
import { callsTo } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

const frameState = () => mounted.root.querySelector('#lab-body').dataset.frameState ?? null
const noticeText = () => mounted.viewer.test.notice.text
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

async function loadBox(services = createServiceSpies()) {
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest())
  await until(() => modelState(mounted.events) === 'ready', { what: 'the first model' })
  return mounted
}

describe('the load path as shipped', () => {
  it('a newer load aborts an older one, which never shows its model (main.js:3516-3517)', async () => {
    const first = deferred()
    const services = createServiceSpies({ model: { load: vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => displayResponse()) } })
    mounted = mountViewer({ services })
    await mounted.viewer.ready
    const older = mounted.viewer.load(loadRequest({ name: 'older.step' }))
    const olderSignal = services.model.load.mock.calls[0][1].signal
    await mounted.viewer.load(loadRequest({ name: 'newer.step' }))
    expect(olderSignal.aborted).toBe(true)
    first.resolve(displayResponse())
    await older
    await settle()

    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(mounted.events.filter((event) => event.state === 'ready').map((event) => event.name)).toEqual(['newer.step'])
    expect(mounted.viewer.test.payload.name).toBe('newer.step')
    expect(mounted.errors).toEqual([])
  })

  it('a load over a model on screen waits for the camera to rest before it swaps (main.js:3560)', async () => {
    const services = createServiceSpies()
    await loadBox(services)
    const canvas = mounted.viewer.test.viewer.getCanvas()
    // A wheel turn, with the clock held still: the turn stays 0 ms old, so the camera is never at rest (the swap waits
    // for 120 ms of wheel quiet), however slowly the test runs.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now())
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true }))
    const swap = mounted.viewer.load(loadRequest({ name: 'rebuilt.step' }))
    await settle(400)
    // The new display is read and held: the model on screen stays while the camera moves.
    expect(services.model.load).toHaveBeenCalledTimes(2)
    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(mounted.viewer.test.payload.name).toBe('box-mm.step')
    // Time moves on: the wheel has been quiet for the 400 ms that passed, so the next look swaps.
    clock.mockRestore()
    await swap
    expect(callsTo('Viewer.render')).toHaveLength(2)
    expect(mounted.viewer.test.payload.name).toBe('rebuilt.step')
    expect(mounted.events.filter((event) => event.state === 'ready').map((event) => event.name)).toEqual(['box-mm.step', 'rebuilt.step'])
    expect(mounted.errors).toEqual([])
  })

  it('showPreparing() ends a load in flight: its late answer draws nothing (main.js:3630-3641)', async () => {
    const answer = deferred()
    const services = createServiceSpies({ model: { load: vi.fn(() => answer.promise) } })
    mounted = mountViewer({ services })
    await mounted.viewer.ready
    const loading = mounted.viewer.load(loadRequest())
    const signal = services.model.load.mock.calls[0][1].signal
    mounted.viewer.showPreparing()
    expect(signal.aborted).toBe(true)
    expect(frameState()).toBe('preparing')
    expect(modelState(mounted.events)).toBe('preparing')
    answer.resolve(displayResponse())
    await loading
    await settle()

    expect(callsTo('Viewer.render')).toHaveLength(0)
    expect(frameState()).toBe('preparing')
    expect(mounted.events.map((event) => event.state)).toEqual(['loading', 'preparing'])
  })

  it('a dead button says its reason (main.js:4507-4521): Normal to with no planar face picked', async () => {
    await loadBox()
    const button = mounted.root.querySelector('#pill-normal')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    const reason = button.dataset.reason
    expect(reason).toBeTruthy()
    const moves = callsTo('Viewer.setCameraPosition').length
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true, cancelable: true }))
    await settle()
    expect(noticeText()).toBe(reason)
    expect(callsTo('Viewer.setCameraPosition')).toHaveLength(moves)
  })

  it('a failed load with no model on screen shows the failed frame with Retry (main.js:3586)', async () => {
    const services = createServiceSpies({ model: { load: vi.fn(async () => { throw new Error('The connection dropped.') }) } })
    mounted = mountViewer({ services })
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest())

    expect(frameState()).toBe('failed')
    expect(mounted.events.at(-1)).toMatchObject({ state: 'failed', name: 'box-mm.step', error: 'The connection dropped.' })
    expect(noticeText()).toBe('Could not load part: The connection dropped.')
    expect(callsTo('Viewer.render')).toHaveLength(0)
    // The lab logs the failure (main.js:3596).
    expect(mounted.errors.map(([error]) => error.message)).toEqual(['The connection dropped.'])
    // Retry fetches the display again through the same request.
    const retry = [...mounted.root.querySelectorAll('button')].find((element) => element.textContent.trim() === 'Retry')
    expect(retry).toBeTruthy()
  })
})
