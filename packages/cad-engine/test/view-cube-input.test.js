// view-cube-axes G4 (tasks 4.1 to 4.5; design.md 3; the picked page's cube-live.js): the cube's behaviour. A drag turns as a
// trackball without drift (back to the press is back to the start), 1.41x, stops 0.02 rad short of the poles and on
// release; the arrows turn 15 deg (Shift 90 deg on a chevron), hold at 60 deg/s and a hold's release adds nothing; clicks
// during the cube's glide add up; right-drags, the wheel and the empty ring do nothing; on touch an arrow never holds and
// a long press turns nothing. Then the cube as the mounted viewer runs it.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AXES, frontsFor, orientationFrame, POLE_TILT, viewFor } from '../src/camera-moves.js'
import { createViewCube, cubePose, DRAG_K, dragTurn, orbitTurn, POLE_STOP, rotateBy, turnAngle } from '../src/view-cube.js'
import { settle } from './support/indexing.js'
import { mountViewer, modelState, until } from './support/mount.js'
import { createServiceSpies, loadRequest } from './support/services.js'
import { standIn } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const DEG = Math.PI / 180
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const FRAME = orientationFrame({ up: '+Z', front: '-Y' })
const ISO = viewFor('iso', FRAME).quaternion
const FRONT = viewFor('front', FRAME).quaternion

// Timers and frames the test runs by hand, with their clock.
function manualTimers() {
  let clock = 0
  let next = 1
  const queue = new Map()
  const add = (fn, at) => { const id = next++; queue.set(id, { fn, at }); return id }
  const t = {
    now: () => clock,
    setTimeout: (fn, ms = 0) => add(fn, clock + ms),
    clearTimeout: (id) => queue.delete(id),
    requestAnimationFrame: (fn) => add(() => fn(clock), clock + 16),
    cancelAnimationFrame: (id) => queue.delete(id),
    clear: () => queue.clear(),
    advance(ms) {
      const end = clock + ms
      for (;;) {
        const due = [...queue.entries()].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        queue.delete(due[0])
        clock = due[1].at
        due[1].fn()
      }
      clock = end
    },
  }
  return t
}

// The real camera, faked: a drag or hold puts its rotation; a glide records where it goes (and gets there unless `gliding`).
function fakeCamera(start) {
  const cam = {
    q: [...start], glides: [], placed: 0, picks: [], starts: 0, ends: 0, isGliding: false, mode: 'glide',
    ready: () => true,
    quaternion: () => [...cam.q],
    gliding: () => cam.isGliding,
    motion: () => cam.mode,
    pick: (view) => { cam.picks.push(view); return true },
    turnTo(q, { glide = false } = {}) {
      if (glide) { cam.glides.push([...q]); if (!cam.isGliding) cam.q = [...q] } else { cam.q = [...q]; cam.placed++ }
      return true
    },
    start: () => { cam.starts++; return true },
    end: () => { cam.ends++ },
  }
  return cam
}

let made = []
let cleanups = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  for (const host of made) host.remove()
  made = []
})
function makeCube({ start = ISO, isMac = false, style = null, frame = null } = {}) {
  const host = document.createElement('div')
  document.body.append(host)
  made.push(host)
  const timers = manualTimers()
  const camera = fakeCamera(start)
  if (style) camera.style = () => camera.rotateStyle
  camera.rotateStyle = style
  const menus = []
  // The widget lives for its viewer's lifetime and installs window listeners. A test fixture must release its
  // own listeners as well as its DOM, otherwise hundreds of matrix cases retain all the earlier widgets.
  const listeners = []
  const add = window.addEventListener.bind(window)
  const registration = vi.spyOn(window, 'addEventListener').mockImplementation((...args) => {
    listeners.push(args)
    add(...args)
  })
  let cube
  const dispose = () => {
    try {
      cube?.endInput()
    } finally {
      for (const args of listeners) window.removeEventListener(...args)
      timers.clear()
      host.remove()
    }
  }
  cleanups.push(dispose)
  try {
    cube = createViewCube({ host, doc: document, camera, isMac, timers, now: timers.now, onMenu: (m) => menus.push(m) })
  } finally {
    registration.mockRestore()
  }
  if (frame) cube.setFrame(frame)
  cube.render(start)
  const root = host.querySelector('.vc')
  return { cube, camera, timers, menus, root, host, dispose }
}
const pointer = (type, init = {}) => new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, ...init })
const face = (root, view = 'front') => root.querySelector(`.vc-face[data-view="${view}"]`)
const arrow = (root, k) => root.querySelector(`.vc-arrows [data-arrow="${k}"] .vc-arrow-shape`)

it('disposes each cube fixture with its window listeners and pending manual timers', () => {
  // Observe the real registrations beneath makeCube's narrow capture, without replacing their handlers.
  const register = window.addEventListener
  const installed = []
  window.addEventListener = function (...args) {
    installed.push(args)
    return register.apply(this, args)
  }
  let fixture
  try {
    fixture = makeCube()
  } finally {
    window.addEventListener = register
  }
  const removals = vi.spyOn(window, 'removeEventListener')
  expect(installed.length).toBeGreaterThan(0)
  const pending = vi.fn()
  fixture.timers.setTimeout(pending, 10)
  face(fixture.root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
  fixture.root.dispatchEvent(pointer('pointermove', { clientX: 150, clientY: 130 }))
  expect(fixture.cube.busy).toBe(true)

  fixture.dispose()

  expect(fixture.cube.busy).toBe(false)
  expect(fixture.host.isConnected).toBe(false)
  for (const args of installed) expect(removals).toHaveBeenCalledWith(...args)
  fixture.timers.advance(1000)
  expect(pending).not.toHaveBeenCalled()
})

describe('the drag (4.2)', () => {
  it('turns as a trackball without drift: dragging back to the press returns to the start, 1.41x', () => {
    const { root, camera, cube } = makeCube()
    const target = face(root)
    target.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 102, clientY: 100 }))
    expect(camera.placed).toBe(0) // under 3 px it is still a click
    root.dispatchEvent(pointer('pointermove', { clientX: 150, clientY: 130 }))
    expect(camera.starts).toBe(1)
    expect(cube.busy).toBe(true)
    expect(turnAngle(ISO, camera.q)).toBeCloseTo(Math.hypot(50, 30) * DRAG_K, 9)
    expect(DRAG_K).toBeCloseTo(2 * Math.PI / 800 * 1.41, 12)
    root.dispatchEvent(pointer('pointermove', { clientX: 60, clientY: 170 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 210, clientY: 40 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 100 }))
    expect(turnAngle(ISO, camera.q)).toBeLessThan(1e-6)
    window.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 100 }))
    expect(cube.busy).toBe(false)
    expect(camera.ends).toBe(1)
  })

  it('a drag the model follows: right turns it right, down tips its front down', () => {
    const { root, camera } = makeCube({ start: FRONT })
    face(root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 140, clientY: 100 }))
    // The camera moved to the model's left (the model turned right).
    expect(rotateBy(camera.q, [0, 0, 1])[0]).toBeLessThan(0)
  })

  it('stops on release anywhere: outside the window, a cancel, the window\'s blur, a lost capture, a move with no button', () => {
    for (const end of ['window-up', 'cancel', 'blur', 'buttons0', 'lost']) {
      const { root, camera, cube } = makeCube()
      face(root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
      root.dispatchEvent(pointer('pointermove', { clientX: 140, clientY: 100 }))
      const held = [...camera.q]
      if (end === 'window-up') document.dispatchEvent(pointer('pointerup', { clientX: -50, clientY: -50 }))
      if (end === 'cancel') window.dispatchEvent(pointer('pointercancel'))
      if (end === 'blur') window.dispatchEvent(new FocusEvent('blur'))
      if (end === 'buttons0') root.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 100, buttons: 0 }))
      if (end === 'lost') root.dispatchEvent(pointer('lostpointercapture'))
      expect(cube.busy, end).toBe(false)
      expect(camera.ends, end).toBe(1)
      root.dispatchEvent(pointer('pointermove', { clientX: 220, clientY: 180 }))
      expect(turnAngle(held, camera.q), end).toBeLessThan(1e-6)
    }
  })

  it('stops 0.02 rad short of the poles, and turning back stays free', () => {
    const U = FRAME.U
    const offPole = (q) => Math.acos(Math.min(1, Math.abs(dot(rotateBy(q, [0, 0, 1]), U))))
    for (const DY of [3000, -3000, 900, -900]) {
      const q = dragTurn(FRONT, 0, DY, { up: U })
      expect(offPole(q), `DY ${DY}`).toBeGreaterThanOrEqual(0.02 - 1e-9)
      expect(offPole(q), `DY ${DY}`).toBeCloseTo(0.02, 6)
    }
    // A drag that does not reach the cone is free; back from past it follows again.
    const free = dragTurn(FRONT, 0, 60, { up: U })
    expect(turnAngle(FRONT, free)).toBeCloseTo(60 * DRAG_K, 9)
    expect(turnAngle(FRONT, dragTurn(FRONT, 0, 0, { up: U }))).toBeLessThan(1e-6)
    // Without the stop the same long drag goes over the top.
    expect(offPole(dragTurn(FRONT, 0, 3000))).toBeGreaterThan(0.1)
  })

  it('a click after a drag does not pick; a plain click picks its view', () => {
    const { root, camera } = makeCube()
    const target = face(root, 'top')
    target.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 140, clientY: 100 }))
    window.dispatchEvent(pointer('pointerup', { clientX: 140, clientY: 100 }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(camera.picks).toEqual([])
    const fresh = makeCube()
    const corner = fresh.root.querySelector('.vc-corner[data-view="top-front-right"] polygon')
    corner.dispatchEvent(pointer('pointerdown', { clientX: 10, clientY: 10 }))
    corner.dispatchEvent(pointer('pointerup', { clientX: 10, clientY: 10 }))
    corner.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(fresh.camera.picks).toEqual(['top-front-right'])
  })

  it('sinks the pressed piece 1 px and lifts it on release', () => {
    const { root } = makeCube()
    const target = face(root)
    const base = target.style.transform
    target.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    expect(target.classList.contains('is-sunk')).toBe(true)
    expect(target.style.transform).toBe(`${base} translateZ(-1px)`)
    window.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 100 }))
    expect(target.classList.contains('is-sunk')).toBe(false)
    expect(target.style.transform).toBe(base)
  })

  it('tints the piece nearest the view for 700 ms while turning', () => {
    const { root, camera, cube, timers } = makeCube()
    face(root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 110, clientY: 100 }))
    cube.render(camera.q)
    expect(cube.state().near).toBe('top-front-right')
    expect(root.querySelectorAll('.is-near')).toHaveLength(1)
    window.dispatchEvent(pointer('pointerup'))
    timers.advance(699)
    expect(cube.state().near).toBe('top-front-right')
    timers.advance(2)
    expect(cube.state().near).toBe(null)
    // An orbit on the canvas (main.js passes turning) tints it too; a glide alone does not.
    cube.render(dragTurn(ISO, 5, 0), { turning: true })
    expect(cube.state().near).toBe('top-front-right')
    timers.advance(800)
    cube.render(dragTurn(ISO, 9, 0))
    expect(cube.state().near).toBe(null)
  })
})

// Jimmy 21 Oct "Cube follows Rotate style": in Orbit the cube's drag spins about U and tilts about the screen's right,
// never rolling, from the whole drag since the press; in Trackball it is today's dragTurn.
describe('the drag follows the Rotate style (Orbit)', () => {
  const PAIRS = AXES.flatMap((up) => frontsFor(up).map((front) => ({ up, front })))
  const offPole = (q, U) => Math.acos(Math.min(1, Math.abs(dot(rotateBy(q, [0, 0, 1]), U))))
  // The drags of the measurement (cube-drag.mjs): from the press, each a path of client points that ends back at the press.
  const circle = Array.from({ length: 33 }, (_, i) => (i % 32 ? [40 * Math.sin(i * Math.PI / 16), 40 - 40 * Math.cos(i * Math.PI / 16)] : [0, 0]))
  const out = (dx, dy) => Array.from({ length: 13 }, (_, i) => [dx * i / 12, dy * i / 12])
  const there = (path) => [...path, ...path.slice(0, -1).reverse()]
  const DRAGS = {
    horizontal: there(out(60, 0)),
    vertical: there(out(0, 60)),
    diagonal: there(out(60, -60)),
    circular: circle,
  }

  const CASES = PAIRS.flatMap((pair) => ['iso', 'front', 'top-front-right', 'right'].flatMap((view) =>
    Object.entries(DRAGS).map(([name, path]) => ({ ...pair, view, name, path }))))

  it('covers all 24 orientation pairs, four start views and four complete drag paths', () => {
    expect(PAIRS).toHaveLength(24)
    expect(CASES).toHaveLength(24 * 4 * 4)
    expect(new Set(CASES.map(({ up, front, view, name }) => `${up}/${front} ${view} ${name}`)).size).toBe(24 * 4 * 4)
  })

  // Each full drag is independently bounded by the unchanged timeout and releases its fixture in afterEach.
  it.each(CASES)('keeps roll zero and returns exactly to the start: $up/$front $view $name', ({ up, front, view, name, path }) => {
    const pair = { up, front }
    const frame = orientationFrame(pair)
    const start = viewFor(view, frame).quaternion
    const what = `${up}/${front} ${view} ${name}`
    const { root, camera } = makeCube({ start, style: 'orbit', frame: pair })
    face(root, 'front').dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    let moved = 0
    for (const [dx, dy] of path.slice(1)) {
      root.dispatchEvent(pointer('pointermove', { clientX: 100 + dx, clientY: 100 + dy }))
      if (!camera.placed) continue
      moved++
      const q = camera.q
      // No roll: the screen's right stays square to U and the pose's camera up is U.
      expect(Math.abs(dot(rotateBy(q, [1, 0, 0]), frame.U)), what).toBeLessThan(1e-9)
      const pose = cubePose(q, { target: [0, 0, 0], distance: 1, frame })
      for (let i = 0; i < 3; i++) expect(pose.up[i], what).toBeCloseTo(frame.U[i], 9)
      expect(offPole(q, frame.U), what).toBeGreaterThanOrEqual(POLE_STOP - 1e-9)
    }
    expect(moved, what).toBeGreaterThan(0)
    // Back at the press the turn is none: the very start (whole drag since the press, nothing added up).
    expect(camera.q, what).toEqual(start)
    window.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 100 }))
  })

  it('spins about U across and tilts about the screen\'s right up and down, at 1.41x', () => {
    const U = FRAME.U
    const across = orbitTurn(ISO, 60, 0, { up: U })
    // The spin about U keeps the height over the ground and turns 60 px x DRAG_K about U.
    expect(dot(rotateBy(across, [0, 0, 1]), U)).toBeCloseTo(dot(rotateBy(ISO, [0, 0, 1]), U), 12)
    expect(turnAngle(ISO, across)).toBeCloseTo(60 * DRAG_K, 12)
    // Right turns the model right (the camera goes to the model's left), as the trackball does.
    expect(rotateBy(orbitTurn(FRONT, 40, 0, { up: U }), [0, 0, 1])[0]).toBeLessThan(0)
    // Down tips the model's front down: the camera rises by DY x DRAG_K.
    const before = offPole(ISO, U)
    expect(before - offPole(orbitTurn(ISO, 0, 50, { up: U }), U)).toBeCloseTo(50 * DRAG_K, 9)
    // In an unrolled view the vertical drag is the trackball's (both tilt about the screen's right).
    expect(turnAngle(orbitTurn(ISO, 0, 50, { up: U }), dragTurn(ISO, 0, 50, { up: U }))).toBeLessThan(1e-9)
    // From the whole drag: the end depends only on where the pointer is, not the path.
    expect(turnAngle(orbitTurn(ISO, 30, -20, { up: U }), orbitTurn(ISO, 30, -20, { up: U }))).toBe(0)
    expect(orbitTurn(ISO, 0, 0, { up: U })).toEqual(ISO)
  })

  it('stops 0.02 rad short of the poles, also while spinning, and turning back stays free', () => {
    for (const pair of PAIRS) {
      const frame = orientationFrame(pair)
      const start = viewFor('front', frame).quaternion
      for (const [DX, DY] of [[0, 3000], [0, -3000], [0, 900], [0, -900], [400, 3000], [-250, -3000]]) {
        const q = orbitTurn(start, DX, DY, { up: frame.U })
        const what = `${pair.up}/${pair.front} ${DX},${DY}`
        expect(offPole(q, frame.U), what).toBeCloseTo(POLE_STOP, 6)
        expect(Math.abs(dot(rotateBy(q, [1, 0, 0]), frame.U)), what).toBeLessThan(1e-9)
      }
      // Short of the cone the tilt is free.
      expect(turnAngle(start, orbitTurn(start, 0, 60, { up: frame.U }))).toBeCloseTo(60 * DRAG_K, 9)
    }
    // From the pole itself (Top: looking straight along U) the tilt away is free.
    const top = viewFor('top', FRAME).quaternion
    expect(offPole(orbitTurn(top, 0, -60, { up: FRAME.U }), FRAME.U)).toBeGreaterThan(0.3)
  })

  it('a cube drag in a mounted cube: the release stops it, and the style is read as each drag starts', () => {
    const { root, camera } = makeCube({ start: ISO, style: 'orbit' })
    face(root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 100 }))
    expect(turnAngle(camera.q, orbitTurn(ISO, 60, 0, { up: FRAME.U }))).toBeLessThan(1e-7)
    camera.rotateStyle = 'trackball' // a Settings change mid-drag applies from the next drag
    root.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 140 }))
    expect(turnAngle(camera.q, orbitTurn(ISO, 60, 40, { up: FRAME.U }))).toBeLessThan(1e-7)
    window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 140 }))
    const held = [...camera.q]
    root.dispatchEvent(pointer('pointermove', { clientX: 220, clientY: 180 }))
    expect(turnAngle(held, camera.q)).toBeLessThan(1e-7)
    // The next drag is the trackball's.
    face(root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 100 }))
    expect(turnAngle(camera.q, dragTurn(held, 60, 0, { up: FRAME.U }))).toBeLessThan(1e-7)
    window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 100 }))
  })

  it('Trackball (and no style given) keeps today\'s dragTurn', () => {
    for (const style of ['trackball', null]) {
      const { root, camera } = makeCube({ start: ISO, style })
      face(root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
      root.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 100 }))
      expect(turnAngle(camera.q, dragTurn(ISO, 60, 0, { up: FRAME.U })), String(style)).toBeLessThan(1e-7)
      // The trackball's horizontal drag from the iso view rolls (the measured 35 deg off U); the orbit's does not.
      expect(Math.abs(dot(rotateBy(camera.q, [1, 0, 0]), FRAME.U)), String(style)).toBeGreaterThan(0.1)
      window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 100 }))
    }
  })
})

describe('the arrows (4.3)', () => {
  const click = (root, k, init = {}) => {
    arrow(root, k).dispatchEvent(pointer('pointerdown', init))
    arrow(root, k).dispatchEvent(pointer('pointerup', init))
  }

  it('a chevron turns 15 deg, 90 deg with Shift at the press; a turn arrow rolls 15 deg', () => {
    for (const [k, init, deg] of [['e', {}, 15], ['n', { shiftKey: true }, 90], ['l', {}, 15], ['r', { shiftKey: true }, 15]]) {
      const { root, camera } = makeCube()
      click(root, k, init)
      expect(camera.glides, k).toHaveLength(1)
      expect(turnAngle(ISO, camera.glides[0]) / DEG, k).toBeCloseTo(deg, 6)
    }
    // A roll turns about the view direction: the camera stays where it is.
    const { root, camera } = makeCube()
    click(root, 'l')
    const back = (q) => rotateBy(q, [0, 0, 1])
    expect(dot(back(ISO), back(camera.glides[0]))).toBeCloseTo(1, 9)
  })

  it('Shift is read at the press, not the release', () => {
    const { root, camera } = makeCube()
    arrow(root, 'e').dispatchEvent(pointer('pointerdown', { shiftKey: false }))
    arrow(root, 'e').dispatchEvent(pointer('pointerup', { shiftKey: true }))
    expect(turnAngle(ISO, camera.glides[0]) / DEG).toBeCloseTo(15, 6)
  })

  it('three clicks during a glide make 45 deg (each adds onto the pending target)', () => {
    const { root, camera } = makeCube()
    camera.isGliding = true
    click(root, 'e')
    click(root, 'e')
    click(root, 'e')
    expect(camera.glides).toHaveLength(3)
    expect(turnAngle(ISO, camera.glides[2]) / DEG).toBeCloseTo(45, 6)
    // Once the glide is over the next click starts from where the camera is.
    camera.isGliding = false
    click(root, 'e')
    expect(turnAngle(ISO, camera.glides[3]) / DEG).toBeCloseTo(15, 6)
  })

  it('under reduced motion the fade runs on a plain wrapper round the cube, never on the 3D cube itself', () => {
    const calls = []
    const had = Object.prototype.hasOwnProperty.call(Element.prototype, 'animate')
    const real = Element.prototype.animate
    Element.prototype.animate = function (frames, options) { calls.push({ el: this, frames, options }); return {} }
    try {
      const { root, camera } = makeCube()
      camera.mode = 'reduced'
      click(root, 'e')
      face(root).dispatchEvent(new MouseEvent('click', { bubbles: true }))
      const wrap = root.querySelector('.vc-fade')
      expect(wrap.parentElement.classList.contains('vc-box')).toBe(true)
      expect(wrap.querySelector(':scope > .vc-cube')).not.toBe(null)
      expect(calls).toHaveLength(2)
      for (const call of calls) {
        expect(call.el).toBe(wrap)
        expect(call.frames).toEqual([{ opacity: 0.35 }, { opacity: 1 }])
        expect(call.options).toEqual({ duration: 120, easing: 'ease-out' })
      }
      expect(root.querySelector('.vc-cube').style.opacity).toBe('')
      // With glides (or jumps) there is no fade.
      camera.mode = 'glide'
      click(root, 'e')
      expect(calls).toHaveLength(2)
    } finally {
      if (had) Element.prototype.animate = real
      else delete Element.prototype.animate
    }
  })

  it('held 300 ms it turns at 60 deg/s; the release adds 0 deg', () => {
    const { root, camera, timers, cube } = makeCube()
    arrow(root, 'e').dispatchEvent(pointer('pointerdown'))
    timers.advance(299)
    expect(camera.placed).toBe(0)
    timers.advance(1)
    expect(cube.busy).toBe(true)
    timers.advance(1000)
    expect(turnAngle(ISO, camera.q) / DEG).toBeCloseTo(60, 0)
    const held = [...camera.q]
    arrow(root, 'e').dispatchEvent(pointer('pointerup'))
    timers.advance(500)
    expect(camera.glides).toHaveLength(0)
    expect(turnAngle(held, camera.q)).toBeLessThan(1e-6)
    expect(cube.busy).toBe(false)
    expect(camera.ends).toBe(1)
  })

  it('a hold ends when the pointer leaves the arrow, or is released elsewhere, and turns nothing more', () => {
    for (const how of ['leave', 'elsewhere']) {
      const { root, camera, timers } = makeCube()
      arrow(root, 'n').dispatchEvent(pointer('pointerdown'))
      timers.advance(600)
      if (how === 'leave') arrow(root, 'n').dispatchEvent(pointer('pointerout', { relatedTarget: document.body }))
      else document.body.dispatchEvent(pointer('pointerup'))
      const held = [...camera.q]
      timers.advance(500)
      expect(turnAngle(held, camera.q), how).toBeLessThan(1e-6)
      expect(camera.glides, how).toHaveLength(0)
    }
  })

  it('takes the left button only', () => {
    const { root, camera, timers } = makeCube()
    click(root, 'e', { button: 2, buttons: 2 })
    arrow(root, 'e').dispatchEvent(pointer('pointerdown', { button: 1, buttons: 4 }))
    timers.advance(1000)
    expect(camera.glides).toHaveLength(0)
    expect(camera.placed).toBe(0)
  })

  it('on touch an arrow never holds, and a press of 500 ms or more turns nothing', () => {
    const { root, camera, timers, menus } = makeCube()
    arrow(root, 's').dispatchEvent(pointer('pointerdown', { pointerType: 'touch' }))
    timers.advance(499)
    arrow(root, 's').dispatchEvent(pointer('pointerup', { pointerType: 'touch' }))
    expect(camera.placed).toBe(0)
    expect(camera.glides).toHaveLength(1)
    arrow(root, 's').dispatchEvent(pointer('pointerdown', { pointerType: 'touch' }))
    timers.advance(1500)
    arrow(root, 's').dispatchEvent(pointer('pointerup', { pointerType: 'touch' }))
    expect(camera.placed).toBe(0)
    expect(camera.glides).toHaveLength(1)
    expect(menus.map((m) => m.how)).toEqual(['long-press'])
  })
})

describe('the box (4.4)', () => {
  it('a right-drag never turns; its release, however far, is the menu\'s hook', () => {
    const { root, camera, menus } = makeCube()
    face(root).dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100, button: 2, buttons: 2 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 200, clientY: 180, buttons: 2 }))
    window.dispatchEvent(pointer('pointerup', { clientX: 400, clientY: 400, button: 2 }))
    expect(camera.placed).toBe(0)
    expect(camera.starts).toBe(0)
    // G5b: with the element that had focus when the press began, so Escape gives it back.
    expect(menus).toEqual([{ x: 400, y: 400, how: 'right-click', focus: document.body }])
  })

  it('a Mac Ctrl+click is the menu\'s, never a pick or a drag', () => {
    const { root, camera, menus } = makeCube({ isMac: true })
    const target = face(root)
    target.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100, ctrlKey: true }))
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 100, ctrlKey: true }))
    window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 100, ctrlKey: true }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    expect(camera.placed).toBe(0)
    expect(camera.picks).toEqual([])
    expect(menus.map((m) => m.how)).toEqual(['ctrl-click'])
  })

  it('the wheel does nothing (its default is kept from the page)', () => {
    const { root } = makeCube()
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 })
    root.dispatchEvent(wheel)
    expect(wheel.defaultPrevented).toBe(true)
    const pinch = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 10, ctrlKey: true })
    root.dispatchEvent(pinch)
    expect(pinch.defaultPrevented).toBe(true)
  })

  it('a left drag in the empty ring does nothing', () => {
    const { root, camera } = makeCube()
    const box = root.querySelector('.vc-box')
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 300, right: 300, bottom: 300 })
    box.dispatchEvent(pointer('pointerdown', { clientX: 10, clientY: 150 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 60, clientY: 150 }))
    expect(camera.starts).toBe(0)
    window.dispatchEvent(pointer('pointerup'))
    // Inside the slot the same drag turns.
    box.dispatchEvent(pointer('pointerdown', { clientX: 60, clientY: 150 }))
    root.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 150 }))
    expect(camera.starts).toBe(1)
  })

  it('a touch long-press in the box swallows its click', () => {
    const { root, camera, timers, menus } = makeCube()
    const target = face(root)
    target.dispatchEvent(pointer('pointerdown', { pointerType: 'touch', clientX: 100, clientY: 100 }))
    timers.advance(500)
    window.dispatchEvent(pointer('pointerup', { pointerType: 'touch' }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(camera.picks).toEqual([])
    expect(menus.map((m) => m.how)).toEqual(['long-press'])
    // An 8 px move cancels it.
    target.dispatchEvent(pointer('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 100 }))
    root.dispatchEvent(pointer('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 109, clientY: 100 }))
    timers.advance(600)
    expect(menus).toHaveLength(1)
  })

  it('checkpoint 4 fix 2: the long-press\'s own release never acts on a control that opened under the finger', () => {
    const { root, timers, menus } = makeCube()
    // The Size slider of the sheet that the long-press opens under the finger.
    const slider = document.createElement('input')
    slider.type = 'range'
    document.body.append(slider)
    made.push(slider)
    const seen = []
    for (const type of ['mousedown', 'mouseup', 'click', 'mouseover', 'contextmenu']) slider.addEventListener(type, () => seen.push(type))
    face(root).dispatchEvent(pointer('pointerdown', { pointerType: 'touch', clientX: 100, clientY: 100 }))
    timers.advance(500)
    expect(menus.map((m) => m.how)).toEqual(['long-press'])
    // The browser's long-press menu event, then the release and its mouse events and click, land on the slider.
    const events = ['contextmenu', 'mouseover', 'mousedown', 'mouseup', 'click'].map((type) => new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 }))
    slider.dispatchEvent(events[0])
    window.dispatchEvent(pointer('pointerup', { pointerType: 'touch' }))
    for (const event of events.slice(1)) slider.dispatchEvent(event)
    timers.advance(399)
    slider.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    expect(seen).toEqual([])
    expect(events.every((event) => event.defaultPrevented)).toBe(true)
    // Once the release has passed, the slider is the person's again.
    timers.advance(1)
    slider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 }))
    expect(seen).toEqual(['mousedown'])
    // A new press ends it at once.
    seen.length = 0
    face(root).dispatchEvent(pointer('pointerdown', { pointerType: 'touch', pointerId: 3, clientX: 100, clientY: 100 }))
    timers.advance(500)
    window.dispatchEvent(pointer('pointerup', { pointerType: 'touch', pointerId: 3 }))
    slider.dispatchEvent(pointer('pointerdown', { pointerType: 'touch', pointerId: 4 }))
    slider.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    expect(seen).toEqual(['click'])
  })

  it('a two-finger pinch in the box turns nothing: a second touch cancels the drag, and nothing turns until all are up', () => {
    const touch = (type, id, x, y = 100) => pointer(type, { pointerType: 'touch', pointerId: id, clientX: x, clientY: y })
    const { root, camera, cube, timers, menus } = makeCube()
    // The first finger lands and drags before the second: the drag is undone when the second lands.
    face(root).dispatchEvent(touch('pointerdown', 1, 100))
    root.dispatchEvent(touch('pointermove', 1, 130))
    expect(turnAngle(ISO, camera.q)).toBeGreaterThan(0.1)
    face(root).dispatchEvent(touch('pointerdown', 2, 160))
    expect(turnAngle(ISO, camera.q)).toBeLessThan(1e-9)
    expect(cube.busy).toBe(false)
    expect(camera.ends).toBe(1)
    // The pinch spreads: nothing turns, no long press, no pick; a third finger on an arrow turns nothing.
    root.dispatchEvent(touch('pointermove', 1, 60))
    root.dispatchEvent(touch('pointermove', 2, 220))
    arrow(root, 'e').dispatchEvent(touch('pointerdown', 3, 0))
    timers.advance(600)
    arrow(root, 'e').dispatchEvent(touch('pointerup', 3, 0))
    window.dispatchEvent(touch('pointerup', 1, 60))
    root.dispatchEvent(touch('pointermove', 2, 240))
    window.dispatchEvent(touch('pointerup', 2, 240))
    face(root).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(turnAngle(ISO, camera.q)).toBeLessThan(1e-9)
    expect(camera.glides).toEqual([])
    expect(camera.picks).toEqual([])
    expect(menus).toEqual([])
    // Two fingers landing together: nothing starts at all.
    face(root).dispatchEvent(touch('pointerdown', 4, 100))
    face(root).dispatchEvent(touch('pointerdown', 5, 140))
    root.dispatchEvent(touch('pointermove', 4, 40))
    root.dispatchEvent(touch('pointermove', 5, 200))
    window.dispatchEvent(touch('pointerup', 4, 40))
    window.dispatchEvent(touch('pointerup', 5, 200))
    expect(camera.starts).toBe(1)
    expect(turnAngle(ISO, camera.q)).toBeLessThan(1e-9)
    // Once every touch is up the cube answers again.
    timers.advance(1)
    face(root).dispatchEvent(touch('pointerdown', 6, 100))
    root.dispatchEvent(touch('pointermove', 6, 140))
    expect(turnAngle(ISO, camera.q)).toBeGreaterThan(0.1)
  })
})

describe('the pose for a rotation (4.1)', () => {
  it('keeps the frame\'s Up for an unrolled view, sits off the pole along Up, takes the screen up when rolled', () => {
    const target = [1, 2, 3]
    const iso = cubePose(ISO, { target, distance: 10, frame: FRAME })
    expect(iso.up).toEqual([0, 0, 1])
    expect(iso.position.map((v, i) => (v - target[i]) / 10)).toEqual(rotateBy(ISO, [0, 0, 1]).map((v) => expect.closeTo(v, 12)))
    // Front turned up 90 deg looks straight down Up: the camera sits POLE_TILT towards the screen's down.
    const top = dragTurn(FRONT, 0, 90 * DEG / DRAG_K)
    const pose = cubePose(top, { target: [0, 0, 0], distance: 1, frame: FRAME })
    expect(pose.up).toEqual([0, 0, 1])
    expect(Math.acos(pose.position[2])).toBeCloseTo(POLE_TILT, 9)
    const rolled = cubePose(dragTurn(ISO, 40, 40), { target: [0, 0, 0], distance: 1, frame: FRAME })
    expect(rolled.up).toEqual(rotateBy(rolled.quaternion, [0, 1, 0]).map((v) => expect.closeTo(v, 12)))
  })
})

describe('the mounted cube (4.1, 4.2, 4.4)', () => {
  let mounted = null
  afterEach(async () => {
    if (mounted) await settle(60)
    mounted?.unmount()
    mounted = null
  })
  async function loadBox() {
    mounted = mountViewer({ services: createServiceSpies() })
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest({}))
    await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
    await settle(120)
    mounted.viewer.test.setSetting('smoothCamera', false)
    return mounted
  }
  const stand = () => standIn.viewers[0]

  it('a corner\'s click goes to its view (viewFor) and fits the model; the shown face does not turn', async () => {
    const { root, viewer } = await loadBox()
    root.querySelector('#cube .vc-corner[data-view="top-front-right"] polygon').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle(20)
    expect(turnAngle(stand().getCameraQuaternion(), viewFor('top-front-right', viewer.test.frame).quaternion)).toBeLessThan(1e-6)
    root.querySelector('#cube .vc-face[data-view="front"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle(20)
    const front = stand().getCameraQuaternion()
    expect(turnAngle(front, viewFor('front', viewer.test.frame).quaternion)).toBeLessThan(1e-6)
    root.querySelector('#cube .vc-face[data-view="front"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle(20)
    expect(turnAngle(front, stand().getCameraQuaternion())).toBeLessThan(1e-6)
    expect(mounted.errors).toEqual([])
  })

  it('a drag turns the real camera, the camera is not at rest meanwhile, and the release stops it', async () => {
    const { root, viewer } = await loadBox()
    const box = root.querySelector('#cube .vc')
    const before = stand().getCameraQuaternion()
    const target = root.querySelector('#cube .vc-face[data-view="front"]')
    target.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    box.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 100 }))
    expect(viewer.test.cameraResting()).toBe(false)
    expect(turnAngle(before, stand().getCameraQuaternion())).toBeGreaterThan(0.1)
    window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 100 }))
    const after = stand().getCameraQuaternion()
    box.dispatchEvent(pointer('pointermove', { clientX: 260, clientY: 100 }))
    expect(turnAngle(after, stand().getCameraQuaternion())).toBeLessThan(1e-6)
    expect(mounted.errors).toEqual([])
  })

  it('follows the Rotate style live: Orbit keeps the camera up on U after a drag, Trackball turns as today', async () => {
    const { root, viewer } = await loadBox()
    const box = root.querySelector('#cube .vc')
    const target = root.querySelector('#cube .vc-face[data-view="front"]')
    const drag = (dx) => {
      target.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
      box.dispatchEvent(pointer('pointermove', { clientX: 100 + dx, clientY: 100 }))
      window.dispatchEvent(pointer('pointerup', { clientX: 100 + dx, clientY: 100 }))
    }
    const U = viewer.test.frame.U
    const before = stand().getCameraQuaternion()
    drag(60)
    expect(turnAngle(stand().getCameraQuaternion(), orbitTurn(before, 60, 0, { up: U }))).toBeLessThan(1e-6)
    expect(viewer.test.settings.rendered.rotateStyle).toBe('orbit')
    const up = standIn.viewers.at(-1).camera.camera.up.toArray()
    for (let i = 0; i < 3; i++) expect(up[i]).toBeCloseTo(U[i], 9)
    viewer.test.setSetting('rotateStyle', 'trackball')
    await until(() => viewer.test.settings.rendered.rotateStyle === 'trackball', { what: 'the trackball' })
    await settle(120)
    const now = () => standIn.viewers.at(-1).getCameraQuaternion()
    const from = now()
    drag(60)
    expect(turnAngle(now(), dragTurn(from, 60, 0, { up: U }))).toBeLessThan(1e-6)
    expect(mounted.errors).toEqual([])
  })

  it('the cube\'s glides ease out from the start over 250 ms (1 - (1 - t)^3); the view buttons keep easing in and out', async () => {
    const { root, viewer } = await loadBox()
    viewer.test.setSetting('smoothCamera', true)
    const easeOut = (t) => 1 - (1 - t) ** 3
    const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
    // A chevron's click: each drawn frame's share of the 15 deg turn follows the ease-out curve of its time.
    const from = stand().getCameraQuaternion()
    const chevron = root.querySelector('#cube .vc-arrows [data-arrow="e"] .vc-arrow-shape')
    chevron.dispatchEvent(pointer('pointerdown'))
    chevron.dispatchEvent(pointer('pointerup'))
    const samples = []
    await until(() => {
      const glide = viewer.test.viewGlide
      const t = glide.frames.at(-1)?.t
      if (Number.isFinite(t)) samples.push([t, turnAngle(from, stand().getCameraQuaternion())])
      return !glide.running && glide.frames.length > 0
    }, { step: 1, what: 'the cube\'s glide' })
    const total = turnAngle(from, stand().getCameraQuaternion())
    expect(total / DEG).toBeCloseTo(15, 4)
    const mid = samples.filter(([t]) => t > 0.05 && t < 0.95)
    expect(mid.length).toBeGreaterThan(0)
    for (const [t, angle] of mid) expect(angle / total).toBeCloseTo(easeOut(t), 3)
    // A view button's glide from rest (Top) eases in and out (the shared easing).
    await settle(20)
    const before = stand().getCameraQuaternion()
    const pill = []
    viewer.test.runAction('view-top')
    await until(() => {
      const glide = viewer.test.viewGlide
      const t = glide.frames.at(-1)?.t
      if (Number.isFinite(t)) pill.push([t, turnAngle(before, stand().getCameraQuaternion())])
      return !glide.running && glide.frames.length > 0
    }, { step: 1, what: 'the view glide' })
    const pillTotal = turnAngle(before, stand().getCameraQuaternion())
    const pillMid = pill.filter(([t]) => t > 0.05 && t < 0.95)
    expect(pillTotal).toBeGreaterThan(0.1)
    expect(pillMid.length).toBeGreaterThan(0)
    for (const [t, angle] of pillMid) expect(angle / pillTotal).toBeCloseTo(easeInOut(t), 3)
    expect(mounted.errors).toEqual([])
  })

  it('the wheel over the cube never zooms, and a right press there is never the stage\'s menu press', async () => {
    const { root, viewer } = await loadBox()
    const zoom = stand().getCameraZoom()
    const box = root.querySelector('#cube .vc')
    box.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -300 }))
    await settle(20)
    expect(stand().getCameraZoom()).toBe(zoom)
    const target = root.querySelector('#cube .vc-face[data-view="front"]')
    target.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100, button: 2, buttons: 2 }))
    window.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 100, button: 2 }))
    await settle(20)
    // G5b: the release opens Cube Settings (the cube's own menu), never the stage's menu.
    expect(viewer.test.dismiss.open).toBe('menu')
    expect(root.querySelector('#selection-context-menu').getAttribute('aria-label')).toBe('Cube Settings')
    expect(mounted.errors).toEqual([])
  })
})
