// view-cube-axes G2a (tasks 2a.2, 2a.4; design.md 2): the orientation reaches the mounted engine as
// commands.orientation.set and LoadRequest.orientation; the named views (Shift+1 to Shift+7), Reset inspection and the load's
// first frame follow it; a change moves the camera only and never renders the model again; a saved camera opens as saved.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { settle } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, loadRequest } from './support/services.js'
import { callsTo, standIn } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(async () => {
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
})

async function loadBox(request = {}) {
  mounted = mountViewer({ services: createServiceSpies() })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest(request))
  await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
  await settle(120)
  // Every move jumps, so each key's view is on the camera at once.
  mounted.viewer.test.setSetting('smoothCamera', false)
  return mounted
}

const camera = () => standIn.viewers[0].camera.camera
const target = () => standIn.viewers[0].camera.target.toArray()
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l) }
const angle = (a, b) => { const [p, q] = [unit(a), unit(b)]; return Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))) }
// The camera's view on screen: where it looks from (target to camera), its look and its screen up, in model space.
function screen() {
  const c = camera()
  c.updateMatrixWorld()
  return { from: c.position.toArray().map((x, i) => x - target()[i]), look: c.getWorldDirection(new THREE.Vector3()).toArray(),
    up: new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion).toArray() }
}
function pressView(digit) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '!@#$%^&'[digit - 1], code: `Digit${digit}`, shiftKey: true, bubbles: true, cancelable: true }))
}

describe('the views follow the orientation (Done when: +Y / +Z)', () => {
  it('Shift+1 looks at the +Z side with +Y up; Shift+5 and Shift+6 follow the Top and Bottom rules; Shift+2 to Shift+4 and Shift+7 too', async () => {
    await loadBox()
    const { viewer } = mounted
    expect(viewer.commands.orientation.get()).toEqual({ up: '+Z', front: '-Y', canEdit: false, setBy: null, setAt: null })
    expect(viewer.commands.orientation.set({ up: '+Y', front: '+Z', canEdit: true })).toBe(true)
    const renders = callsTo('Viewer.render').length
    const views = {
      1: { from: [0, 0, 1], up: [0, 1, 0] }, // Front: +F
      2: { from: [0, 0, -1], up: [0, 1, 0] }, // Back: -F
      3: { from: [-1, 0, 0], up: [0, 1, 0] }, // Left: -R
      4: { from: [1, 0, 0], up: [0, 1, 0] }, // Right: +R (U x F = +X)
      5: { from: [0, 1, 0], up: [0, 0, -1] }, // Top: +U, the back at the top (-F)
      6: { from: [0, -1, 0], up: [0, 0, 1] }, // Bottom: -U, the front at the top (+F)
      7: { from: [1, 1, 1], up: null }, // Default view: F + R + U
    }
    for (const [digit, want] of Object.entries(views)) {
      pressView(Number(digit))
      await settle(20)
      const s = screen()
      expect(angle(s.from, want.from), `Shift+${digit}`).toBeLessThan(1e-4)
      if (want.up) expect(angle(s.up, want.up), `Shift+${digit}`).toBeLessThan(1e-4)
      expect(camera().up.toArray(), `Shift+${digit}`).toEqual([0, 1, 0])
    }
    // Default view keeps +Y up on screen (U made square to the look).
    expect(screen().up[1]).toBeGreaterThan(0.8)
    expect(callsTo('Viewer.render')).toHaveLength(renders)
    expect(mounted.errors).toEqual([])
  })

  it('every Up and Front: Shift+1 looks from +F with U up, and a change never renders the model again', async () => {
    await loadBox()
    const { viewer } = mounted
    const axes = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] }
    let pairs = 0
    for (const up of Object.keys(axes)) {
      for (const front of Object.keys(axes).filter((name) => name[1] !== up[1])) {
        viewer.commands.orientation.set({ up, front })
        pressView(1)
        await settle(5)
        const s = screen()
        expect(angle(s.from, axes[front]), `${up}/${front}`).toBeLessThan(1e-9)
        expect(angle(s.up, axes[up]), `${up}/${front}`).toBeLessThan(1e-9)
        pairs += 1
      }
    }
    expect(pairs).toBe(24)
    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(mounted.errors).toEqual([])
  })

  it('a change turns the camera with the frame: Front stays Front', async () => {
    await loadBox()
    const { viewer } = mounted
    pressView(1)
    await settle(20)
    expect(angle(screen().from, [0, -1, 0])).toBeLessThan(1e-9)
    viewer.commands.orientation.set({ up: '+Y', front: '+Z' })
    await settle(20)
    expect(angle(screen().from, [0, 0, 1])).toBeLessThan(1e-9)
    expect(angle(screen().up, [0, 1, 0])).toBeLessThan(1e-9)
    // Bad values read as the default pair, and a Front on Up's axis as Up's default Front.
    viewer.commands.orientation.set({ up: 'Y', front: 'Z' })
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y' })
    viewer.commands.orientation.set({ up: '-X', front: '-X' })
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '-X', front: '+Y' })
  })

  it('Reset inspection is Default view in the frame', async () => {
    await loadBox()
    const { viewer } = mounted
    viewer.commands.orientation.set({ up: '-Z', front: '+Y' })
    pressView(1)
    await settle(20)
    viewer.test.runAction('reset-inspection')
    await settle(20)
    // F + R + U with U -Z, F +Y: R = U x F = +X.
    expect(angle(screen().from, [1, 1, -1])).toBeLessThan(1e-9)
    expect(camera().up.toArray()).toEqual([0, 0, -1])
  })
})

describe('LoadRequest.orientation (2a.2)', () => {
  it('opens the first frame turned: Default view in the frame, rendered once with Z up', async () => {
    await loadBox({ orientation: { up: '+Y', front: '+Z', canEdit: false, setBy: { id: 'u2', name: 'Ben' }, setAt: '2026-10-19T09:00:00Z' } })
    const { viewer } = mounted
    expect(viewer.commands.orientation.get()).toEqual({ up: '+Y', front: '+Z', canEdit: false, setBy: { id: 'u2', name: 'Ben' }, setAt: '2026-10-19T09:00:00Z' })
    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(callsTo('Viewer.render')[0].args[2]).toMatchObject({ up: 'Z' })
    expect(camera().up.toArray()).toEqual([0, 1, 0])
    expect(angle(screen().from, [1, 1, 1])).toBeLessThan(1e-6)
  })

  it('a saved camera opens exactly as saved, its own up kept', async () => {
    const saved = { position: { x: 10, y: 20, z: 30 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, zoom: 2, projection: 'orthographic' }
    await loadBox({ camera: saved, orientation: { up: '+Y', front: '+Z' } })
    expect(camera().position.toArray()).toEqual([10, 20, 30])
    expect(camera().up.toArray()).toEqual([0, 0, 1])
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '+Y', front: '+Z' })
  })

  it('left out, keeps the orientation the viewer holds; null is the default', async () => {
    await loadBox()
    const { viewer } = mounted
    viewer.commands.orientation.set({ up: '+X', front: '-Y' })
    await viewer.load(loadRequest())
    await until(() => mounted.events.filter((event) => event.state === 'ready').length === 2, { what: 'the second load' })
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+X', front: '-Y' })
    await viewer.load(loadRequest({ orientation: null }))
    await until(() => mounted.events.filter((event) => event.state === 'ready').length === 3, { what: 'the third load' })
    expect(viewer.commands.orientation.get()).toEqual({ up: '+Z', front: '-Y', canEdit: false, setBy: null, setAt: null })
  })
})
