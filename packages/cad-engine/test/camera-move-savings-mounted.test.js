// speed-up-cad-viewer-frames: the savings wired into the engine as the app mounts it (code review M1). A model load
// installs them; a render after it walks in full; a wheel step renders with its walk skipped once the tree is current;
// the next load installs them on the new model, whose load view walks it in full once before it reports ready. The
// stand-in's viewer renders nothing, so this test gives its renderer a render that walks the scene and renders on its
// controls' change, as three-cad-viewer's does.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { modelState, mountViewer, until } from './support/mount.js'
import { loadRequest } from './support/services.js'
import { standIn } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

async function load(name = 'box.step') {
  await mounted.viewer.load(loadRequest({ name }))
  await until(() => mounted.viewer.test.payload?.name === name && modelState(mounted.events) === 'ready', { what: name })
}

describe('the savings in the mounted engine', () => {
  it('installs on each model, walks in full first, and skips the walk in a wheel step\'s render', async () => {
    mounted = mountViewer()
    await mounted.viewer.ready
    const library = standIn.viewers[0]
    library.renderer.render = function (scene) { scene.updateMatrixWorld() }
    // three-cad-viewer renders on its controls' change (the engine's camera steps dispatch it, camera-nav.js:56).
    library.controls.controls.addEventListener('change', () => { if (library.rendered) library.renderer.render(library.rendered.scene) })
    await load()
    // The new-model fit a frame later (main.js showModel) runs now, so it cannot put the camera back after the wheel
    // steps below: the second load then always finds the camera away from its new-model view.
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const savings = mounted.viewer.test.cameraMoveSavings
    const firstRoot = library.nestedGroup.rootGroup
    expect(firstRoot.cameraMoveSavings).toBe(true)
    library.renderer.render(library.rendered.scene)
    expect(savings.current).toBe(true)
    const full = savings.counts.fullWalks
    const skipped = savings.counts.skippedWalks

    const canvas = library.getCanvas()
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true }))
    expect(savings.counts.skippedWalks).toBeGreaterThan(skipped)
    expect(savings.counts.fullWalks).toBe(full)
    library.renderer.render(library.rendered.scene) // at rest again: walked
    expect(savings.counts.fullWalks).toBe(full + 1)

    // While the explode slider is held, parts move: a wheel step's render walks in full (code review H1).
    const range = document.querySelector('#explode-range')
    range.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    const before = { full: savings.counts.fullWalks, skipped: savings.counts.skippedWalks }
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true }))
    expect(savings.counts.skippedWalks).toBe(before.skipped)
    expect(savings.counts.fullWalks).toBeGreaterThan(before.full)
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    range.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))

    // The second load installs the savings on the new model (its tree not current), then puts the new-model view on the
    // camera (main.js showModel, placeView 'iso'). The camera was moved, so that write fires the controls' change and the
    // viewer draws the new model once, before the model reports ready: the one full walk of the new tree. With the
    // library this frame is drawn either way (the place's viewer.update; before view-cube-axes, setView 'iso'), so the
    // new model is current when it reports ready. (The test once read false here: the stand-in's setView drew nothing,
    // and the first model's fit, when its frame came in time, had put the camera back so the place moved nothing.)
    const walksBefore = savings.counts.fullWalks
    await load('second.step')
    expect(library.nestedGroup.rootGroup).not.toBe(firstRoot)
    expect(library.nestedGroup.rootGroup.cameraMoveSavings).toBe(true)
    expect(savings.counts.fullWalks).toBe(walksBefore + 1)
    expect(savings.current).toBe(true)
    // Nothing of the engine's own (the cube, a refit, an orientation turn) writes the camera after ready. The new model's
    // fit a frame later goes through the viewer's setters, which the stand-in does not draw.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(savings.counts.fullWalks).toBe(walksBefore + 1)
    expect(mounted.errors).toEqual([])
  })
})

describe('the pins\' relayout observer in the mounted engine', () => {
  it('watches every cover\'s `hidden` with its old value, so a real show is never taken for a no-op write', async () => {
    // Without attributeOldValue every record's oldValue is null, and a cover shown (attribute gone) would read as a
    // write that changed nothing (code review H1).
    const observed = []
    const observe = MutationObserver.prototype.observe
    const spy = vi.spyOn(MutationObserver.prototype, 'observe').mockImplementation(function (target, options) {
      observed.push({ observer: this, target, options })
      return observe.call(this, target, options)
    })
    try {
      mounted = mountViewer()
      await mounted.viewer.ready
    } finally {
      spy.mockRestore()
    }
    // The relayout observer is the one that watches the dimension overlay's subtree (comment-controller.js).
    const relayout = observed.find(({ target, options }) => target.id === 'dimension-overlay' && options?.subtree)?.observer
    expect(relayout).toBeTruthy()
    const watched = observed.filter(({ observer }) => observer === relayout)
    expect(watched.map(({ target }) => target.id).sort()).toEqual(['dimension-overlay', 'measurement-strip', 'side-card', 'side-card-fab'])
    for (const { target, options } of watched) expect(options.attributeOldValue, target.id).toBe(true)
  })
})
