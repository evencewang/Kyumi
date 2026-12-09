// view-cube-axes G2a (tasks 2a.1, 2a.3, 2a.4; design.md 2): the orientation frame and the named views. The model never
// moves: three-cad-viewer renders with Z up and every named view is placed through camera-moves.js viewFor(name, frame),
// for all 24 Up and Front pairs. Top's screen up is -F (the back at the top), Bottom's +F (the front at the top), and both
// survive the orbit controls' update and a 1 px drag (three's real OrbitControls, as three-cad-viewer's CADOrbitControls
// extends them, driven through camera-nav.js).
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { describe, expect, it } from 'vitest'

import { AXES, CUBE_VIEWS, DEFAULT_FRONT, frontsFor, orientationFrame, orientationOf, POLE_TILT, trackballTurn, turnBetweenFrames, viewFaces, viewFor } from '../src/camera-moves.js'
import { createCameraNav, turnPerPixel } from '../src/camera-nav.js'
import { normalCameraPose } from '../src/face-tools.js'
import { DEFAULT_PREFERENCES, FILE_KEYS, normalizePreferences, PERSON_RECORD_KEYS, SETTINGS_KEYS, viewerRenderOptions } from '../src/preferences.js'
import { planTurnToPin } from '../src/turn-to-pin.js'

const PAIRS = AXES.flatMap((up) => frontsFor(up).map((front) => ({ up, front })))
const NAMES = [...CUBE_VIEWS, 'iso']
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l) }
const neg = (v) => v.map((x) => -x)
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))))
const SIDES = { front: ['F', 1], back: ['F', -1], right: ['R', 1], left: ['R', -1], top: ['U', 1], bottom: ['U', -1] }

// The camera's look (its -Z) and screen up (its +Y) in model space, from a quaternion [x, y, z, w].
function axesOf(quaternion) {
  const q = new THREE.Quaternion(...quaternion)
  return { look: new THREE.Vector3(0, 0, -1).applyQuaternion(q).toArray(), up: new THREE.Vector3(0, 1, 0).applyQuaternion(q).toArray(),
    right: new THREE.Vector3(1, 0, 0).applyQuaternion(q).toArray() }
}
// The direction a name looks from (target to camera), summed from its faces' sides.
function expectedBack(name, frame) {
  const faces = viewFaces(name)
  return unit(faces.reduce((sum, face) => { const [axis, sign] = SIDES[face]; return sum.map((x, i) => x + sign * frame[axis][i]) }, [0, 0, 0]))
}
// The screen up the rules ask for: U made square to the look, or the Top and Bottom rules along +-U.
function expectedUp(back, frame) {
  const along = dot(back, frame.U)
  if (along > 1 - 1e-9) return neg(frame.F)
  if (along < -1 + 1e-9) return [...frame.F]
  return unit(frame.U.map((x, i) => x - along * back[i]))
}

describe('the orientation frame (2a.1)', () => {
  it('has 24 pairs: six Ups, four Fronts square to each', () => {
    expect(PAIRS).toHaveLength(24)
    for (const { up, front } of PAIRS) expect(orientationOf({ up, front })).toEqual({ up, front })
  })

  it('takes Right = Up x Front (+Z / -Y gives +X; +Y / +Z gives +X)', () => {
    expect(orientationFrame({ up: '+Z', front: '-Y' })).toMatchObject({ up: '+Z', front: '-Y', right: '+X', U: [0, 0, 1], F: [0, -1, 0], R: [1, 0, 0] })
    expect(orientationFrame({ up: '+Y', front: '+Z' })).toMatchObject({ right: '+X', R: [1, 0, 0] })
    for (const pair of PAIRS) {
      const f = orientationFrame(pair)
      expect(f.R.map((x) => x + 0)).toEqual(new THREE.Vector3(...f.U).cross(new THREE.Vector3(...f.F)).toArray().map((x) => x + 0))
      expect(AXES).toContain(f.right)
    }
  })

  it('cleans what it is given: unknown is +Z / -Y; a Front on Up\'s axis is that Up\'s default Front', () => {
    expect(orientationOf(null)).toEqual({ up: '+Z', front: '-Y' })
    expect(orientationOf({ up: 'Y', front: '+Z' })).toEqual({ up: '+Z', front: '-Y' })
    expect(orientationOf({ up: '+Y', front: '-Y' })).toEqual({ up: '+Y', front: '+Z' })
    expect(orientationOf({ up: '−x', front: 'nope' })).toEqual({ up: '-X', front: '+Y' })
    expect(DEFAULT_FRONT).toEqual({ '+Z': '-Y', '-Z': '+Y', '+Y': '+Z', '-Y': '-Z', '+X': '-Y', '-X': '+Y' })
  })

  it('names 26 cube targets (6 faces, 12 edges, 8 corners) and reads any face order', () => {
    expect(CUBE_VIEWS).toHaveLength(26)
    expect(CUBE_VIEWS.filter((name) => name.split('-').length === 1)).toHaveLength(6)
    expect(CUBE_VIEWS.filter((name) => name.split('-').length === 2)).toHaveLength(12)
    expect(CUBE_VIEWS.filter((name) => name.split('-').length === 3)).toHaveLength(8)
    expect(viewFaces('right-front-top')).toEqual(['top', 'front', 'right'])
    expect(viewFaces('rear')).toEqual(['back'])
    expect(viewFaces('default')).toEqual(viewFaces('iso'))
    for (const bad of ['top-bottom', 'front-front', 'up', '', 'top-front-right-left']) expect(viewFor(bad)).toBeNull()
  })
})

describe('viewFor: every named view for all 24 pairs (2a.1, 2a.4)', () => {
  it('looks from the sum of the faces\' sides, with up U, and the Top and Bottom rules along +-U', () => {
    let checked = 0
    for (const pair of PAIRS) {
      const frame = orientationFrame(pair)
      for (const name of NAMES) {
        const target = [3, -2, 7]
        const pose = viewFor(name, frame, { target, distance: 50 })
        const back = expectedBack(name, frame)
        const where = `${pair.up}/${pair.front} ${name}`
        expect(pose.up, where).toEqual(frame.U)
        expect(pose.target, where).toEqual(target)
        expect(Math.hypot(...pose.position.map((x, i) => x - target[i])), where).toBeCloseTo(50, 9)
        expect(angle(pose.position.map((x, i) => x - target[i]), back), where).toBeLessThan(2 * POLE_TILT)
        const { look, up, right } = axesOf(pose.quaternion)
        expect(angle(look, neg(back)), where).toBeLessThan(2 * POLE_TILT)
        expect(angle(up, expectedUp(back, frame)), where).toBeLessThan(2 * POLE_TILT)
        expect(angle(pose.screenUp, expectedUp(back, frame)), where).toBeLessThan(1e-12)
        expect(angle(pose.right, right), where).toBeLessThan(2 * POLE_TILT)
        // The rotation is the one three's look-at gives from the position with up U (so the controls keep it).
        const camera = new THREE.PerspectiveCamera()
        camera.position.set(...pose.position)
        camera.up.set(...frame.U)
        camera.lookAt(...target)
        expect(Math.abs(camera.quaternion.dot(new THREE.Quaternion(...pose.quaternion))), where).toBeCloseTo(1, 9)
        checked += 1
      }
    }
    expect(checked).toBe(24 * 27)
  })

  it('reads as the face says: Front on the +F side with U up and R to the right; Top shows the back at the top, Bottom the front', () => {
    for (const pair of PAIRS) {
      const f = orientationFrame(pair)
      const front = axesOf(viewFor('front', f).quaternion)
      expect(angle(front.look, neg(f.F))).toBeLessThan(1e-12)
      expect(angle(front.up, f.U)).toBeLessThan(1e-12)
      expect(angle(front.right, f.R)).toBeLessThan(1e-12)
      expect(angle(axesOf(viewFor('back', f).quaternion).right, neg(f.R))).toBeLessThan(1e-12)
      expect(angle(axesOf(viewFor('top', f).quaternion).up, neg(f.F))).toBeLessThan(2 * POLE_TILT)
      expect(angle(axesOf(viewFor('bottom', f).quaternion).up, f.F)).toBeLessThan(2 * POLE_TILT)
      expect(angle(viewFor('iso', f).direction, unit(f.F.map((x, i) => x + f.R[i] + f.U[i])))).toBeLessThan(1e-12)
    }
  })

  // three-cad-viewer 5.0.7's presets (three-cad-viewer.esm.js defaultDirections): z_up is +Z / -Y, y_up is +Y / +Z.
  it('matches three-cad-viewer\'s own presets for +Z / -Y and +Y / +Z', () => {
    const presets = {
      '+Z/-Y': { up: [0, 0, 1], iso: [1, -1, 1], front: [0, -1, 0], rear: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1] },
      '+Y/+Z': { up: [0, 1, 0], iso: [1, 1, 1], front: [0, 0, 1], rear: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0], bottom: [0, -1, 0] },
    }
    for (const [key, preset] of Object.entries(presets)) {
      const [up, front] = key.split('/')
      const frame = orientationFrame({ up, front })
      for (const name of ['iso', 'front', 'rear', 'left', 'right', 'top', 'bottom']) {
        const pose = viewFor(name, frame, { distance: 10 })
        // presetCamera: the position from the preset's direction, then the look-at with the camera's up (three perturbs a
        // look along the up by +Z, or +X with Z up), then the preset's own rotation where it has one (z_up's Top and Bottom).
        const camera = new THREE.OrthographicCamera()
        camera.up.set(...preset.up)
        camera.position.set(...unit(preset[name]).map((x) => x * 10))
        camera.lookAt(0, 0, 0)
        if (key === '+Z/-Y' && name === 'top') camera.quaternion.set(0, 0, 0, 1)
        if (key === '+Z/-Y' && name === 'bottom') camera.quaternion.set(1, 0, 0, 0)
        expect(angle(pose.direction, preset[name]), `${key} ${name}`).toBeLessThan(1e-12)
        expect(Math.abs(camera.quaternion.dot(new THREE.Quaternion(...pose.quaternion))), `${key} ${name}`).toBeCloseTo(1, 4)
      }
    }
  })
})

// A three-cad-viewer stand-in around a real three camera and three's OrbitControls, for camera-nav.js.
function orbitRig(frame, { ortho = true } = {}) {
  const camera = ortho ? new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 10000) : new THREE.PerspectiveCamera(22, 1, 0.1, 10000)
  camera.position.set(100, -100, 100)
  camera.up.set(0, 0, 1)
  const controls = new OrbitControls(camera)
  const canvas = { getBoundingClientRect: () => ({ width: 800, height: 800, left: 0, top: 0 }), clientWidth: 800, clientHeight: 800 }
  const viewer = { camera: { getCamera: () => camera }, controls: { controls }, getCanvas: () => canvas }
  const nav = createCameraNav({ viewer, modelUp: () => [...frame.U] })
  return { camera, controls, nav }
}
const screenOf = (camera) => {
  camera.updateMatrixWorld()
  return { look: camera.getWorldDirection(new THREE.Vector3()).toArray(), up: new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).toArray() }
}

describe('Top and Bottom survive the orbit controls\' update and a 1 px drag, all 24 pairs (2a.4)', () => {
  const k = turnPerPixel(800)
  for (const name of ['top', 'bottom']) {
    it(`${name}`, () => {
      for (const pair of PAIRS) {
        const frame = orientationFrame(pair)
        const target = [5, 6, 7]
        const wantLook = name === 'top' ? neg(frame.U) : [...frame.U]
        const wantUp = name === 'top' ? neg(frame.F) : [...frame.F]
        const where = `${pair.up}/${pair.front} ${name}`
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [0, -1], [-1, 1]]) {
          const { camera, controls, nav } = orbitRig(frame)
          expect(nav.place(viewFor(name, frame, { target, distance: 120 })), where).toBe(true)
          controls.update()
          controls.update()
          let s = screenOf(camera)
          expect(angle(s.look, wantLook), where).toBeLessThan(1e-4)
          expect(angle(s.up, wantUp), where).toBeLessThan(1e-4)
          if (dx || dy) {
            nav.orbit(target, dx, dy)
            controls.update()
            s = screenOf(camera)
            // One pixel turns the view at most one pixel's angle (per axis); it never flips or spins.
            expect(angle(s.up, wantUp), `${where} drag ${dx},${dy}`).toBeLessThan(2 * k)
            expect(angle(s.look, wantLook), `${where} drag ${dx},${dy}`).toBeLessThan(2 * k)
          }
        }
      }
    })
  }

  it('every named view stays as placed after the update (24 pairs, perspective too)', () => {
    for (const ortho of [true, false]) {
      for (const pair of PAIRS) {
        const frame = orientationFrame(pair)
        for (const name of NAMES) {
          const { camera, controls, nav } = orbitRig(frame, { ortho })
          const pose = viewFor(name, frame, { target: [1, 2, 3], distance: 80 })
          nav.place(pose)
          controls.update()
          const s = screenOf(camera)
          const back = expectedBack(name, frame)
          expect(angle(s.look, neg(back)), `${pair.up}/${pair.front} ${name}`).toBeLessThan(1e-4)
          expect(angle(s.up, expectedUp(back, frame)), `${pair.up}/${pair.front} ${name}`).toBeLessThan(1e-4)
          expect(camera.up.toArray()).toEqual(frame.U)
        }
      }
    }
  })
})

describe('a live orientation change turns the camera with the frame (2a.2)', () => {
  it('a named view in the old frame becomes the same named view in the new one, for all 24 pairs', () => {
    const from = orientationFrame(null)
    for (const pair of PAIRS) {
      const to = orientationFrame(pair)
      for (const name of NAMES) {
        const start = viewFor(name, from, { target: [1, 1, 1], distance: 30 })
        const turned = turnBetweenFrames(start, from, to)
        const want = viewFor(name, to, { target: [1, 1, 1], distance: 30 })
        const where = `${pair.up}/${pair.front} ${name}`
        expect(angle(turned.direction, want.direction), where).toBeLessThan(2 * POLE_TILT)
        expect(angle(turned.screenUp, want.screenUp), where).toBeLessThan(1e-4)
        expect(turned.up, where).toEqual(to.U)
        expect(turned.target).toEqual([1, 1, 1])
        expect(Math.hypot(...turned.position.map((x, i) => x - 1))).toBeCloseTo(30, 9)
      }
    }
    expect(turnBetweenFrames({ position: [1, 1, 1], target: [1, 1, 1] }, from, from)).toBeNull()
  })
})

describe('the frame\'s U reaches Normal to, turn to pin and the trackball arrows (2a.3)', () => {
  it('Normal to takes up U, and the Top and Bottom rules on a face square to U', () => {
    const frame = orientationFrame({ up: '+Y', front: '+Z' })
    const face = (normal) => ({ normal, anchorMm: [0, 0, 0] })
    const side = normalCameraPose(face([1, 0, 0]), [10, 0, 0], [0, 0, 0], frame)
    expect(side.up).toEqual([0, 1, 0])
    expect(angle(axesOf(side.quaternion).up, [0, 1, 0])).toBeLessThan(1e-12)
    const top = normalCameraPose(face([0, 1, 0]), [0, 10, 0], [0, 0, 0], frame)
    expect(angle(axesOf(top.quaternion).up, [0, 0, -1])).toBeLessThan(1e-4)
    const bottom = normalCameraPose(face([0, 1, 0]), [0, -10, 0], [0, 0, 0], frame)
    expect(angle(axesOf(bottom.quaternion).look, [0, 1, 0])).toBeLessThan(1e-4)
    expect(angle(axesOf(bottom.quaternion).up, [0, 0, 1])).toBeLessThan(1e-4)
    // The default frame is Z up, as before.
    expect(normalCameraPose(face([1, 0, 0]), [10, 0, 0], [0, 0, 0]).up).toEqual([0, 0, 1])
  })

  it('turn to pin and the trackball arrows use U when the camera gives no up', () => {
    const plan = planTurnToPin({ point: [0, 0, 0], direction: [1, 0, 0], camera: { position: [0, 0, 10], target: [0, 0, 0], orthographic: true, zoom: 1, frustumHeight: 100 },
      viewport: { width: 800, height: 600 }, modelUp: [0, 1, 0] })
    expect(plan.to).toBeTruthy()
    const yUp = trackballTurn({ position: [0, 0, 10], target: [0, 0, 0] }, 'right', 90, [0, 1, 0])
    expect(yUp.up.map((x) => Math.round(x * 1e9) / 1e9 + 0)).toEqual([0, 1, 0])
    const zUp = trackballTurn({ position: [10, 0, 0], target: [0, 0, 0] }, 'right', 90)
    expect(zUp.up.map((x) => Math.round(x * 1e9) / 1e9 + 0)).toEqual([0, 0, 1])
  })
})

describe('Up axis left the settings (2a.3)', () => {
  it('is in no settings key list, the normaliser drops it, and the viewer always renders with Z up', () => {
    expect(SETTINGS_KEYS).not.toContain('upAxis')
    expect(FILE_KEYS).not.toContain('upAxis')
    expect(PERSON_RECORD_KEYS).not.toContain('upAxis')
    expect(DEFAULT_PREFERENCES).not.toHaveProperty('upAxis')
    expect(normalizePreferences({ upAxis: 'Y' })).not.toHaveProperty('upAxis')
    expect(viewerRenderOptions({ upAxis: 'Y' }).up).toBe('Z')
    expect(viewerRenderOptions({ rotateStyle: 'trackball' })).toMatchObject({ up: 'Z', control: 'trackball' })
  })
})
