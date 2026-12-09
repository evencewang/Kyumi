// view-cube-axes G3 (tasks 3.3; design.md 3): the view cube's look. Piece count and names per frame, the Front view
// shows Front (text upright) for all 24 Up and Front pairs, the Size and its caps, the person settings, and the cube as
// the mounted viewer draws it.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AXES, CUBE_VIEWS, frontsFor, orientationFrame, viewFor } from '../src/camera-moves.js'
import { DEFAULT_PREFERENCES, normalizePreferences, PERSON_RECORD_KEYS, resetSettings, SETTINGS_KEYS } from '../src/preferences.js'
import { BOX_PX, cubeBox, cubeMatrix, cubePieces, PHONE_BOX_PX, pillRoom, sizeWant, viewRows } from '../src/view-cube.js'
import { settle } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, loadRequest } from './support/services.js'
import { standIn } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const PAIRS = AXES.flatMap((up) => frontsFor(up).map((front) => ({ up, front })))
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const LABELS = { front: 'Front', back: 'Back', right: 'Right', left: 'Left', top: 'Top', bottom: 'Bottom' }

describe('the 26 pieces (3.1)', () => {
  it('has 6 faces, 12 edges and 8 corners for every pair, each a different named view', () => {
    expect(PAIRS).toHaveLength(24)
    for (const pair of PAIRS) {
      const pieces = cubePieces(pair)
      expect(pieces).toHaveLength(26)
      expect(pieces.filter((p) => p.kind === 'face')).toHaveLength(6)
      expect(pieces.filter((p) => p.kind === 'edge')).toHaveLength(12)
      expect(pieces.filter((p) => p.kind === 'corner')).toHaveLength(8)
      expect(new Set(pieces.map((p) => p.view)).size).toBe(26)
      expect([...pieces.map((p) => p.view)].sort()).toEqual([...CUBE_VIEWS].sort())
    }
  })

  it('names the faces by the frame: +F Front, -F Back, +U Top, -U Bottom, +R Right, -R Left', () => {
    for (const pair of PAIRS) {
      const { U, F, R } = orientationFrame(pair)
      const z = (v) => v.map((x) => x + 0)
      const sides = { Front: z(F), Back: z(F.map((v) => -v)), Top: z(U), Bottom: z(U.map((v) => -v)), Right: z(R), Left: z(R.map((v) => -v)) }
      for (const face of cubePieces(pair).filter((p) => p.kind === 'face')) {
        expect(face.dir, `${pair.up}/${pair.front} ${face.label}`).toEqual(sides[face.label])
        expect(face.label).toBe(LABELS[face.view])
      }
    }
  })

  it('the default frame names the mockup\'s faces, edges and corners', () => {
    const named = Object.fromEntries(cubePieces({ up: '+Z', front: '-Y' }).map((p) => [p.dir.join(','), p.view]))
    expect(named['0,-1,0']).toBe('front')
    expect(named['0,0,1']).toBe('top')
    expect(named['1,-1,0']).toBe('front-right')
    expect(named['1,-1,1']).toBe('top-front-right')
    expect(named['-1,1,-1']).toBe('bottom-back-left')
  })
})

describe('each face\'s view shows that face, its text upright (3.3: Front view shows Front, all 24 pairs)', () => {
  it('Front and the five other faces, for every pair', () => {
    for (const pair of PAIRS) {
      const frame = orientationFrame(pair)
      const faces = cubePieces(pair).filter((p) => p.kind === 'face')
      for (const name of Object.keys(LABELS)) {
        const rows = viewRows(viewFor(name, frame).quaternion)
        // The face towards the camera (view +z) is the one named, and its text reads left to right, top to bottom.
        const shown = faces.reduce((best, face) => (dot(rows[2], face.dir) > dot(rows[2], best.dir) ? face : best))
        const what = `${pair.up}/${pair.front} ${name}`
        expect(shown.label, what).toBe(LABELS[name])
        expect(dot(rows[2], shown.dir), what).toBeCloseTo(1, 6)
        expect(dot(rows[0], shown.u), what).toBeCloseTo(1, 6)
        expect(dot(rows[1], shown.v), what).toBeCloseTo(-1, 6)
      }
    }
  })

  it('the CSS matrix turns the shown face\'s normal towards the viewer', () => {
    for (const pair of PAIRS) {
      const m = cubeMatrix(viewFor('front', orientationFrame(pair)).quaternion)
      const front = cubePieces(pair).find((p) => p.label === 'Front')
      const n = [front.dir[0], -front.dir[1], front.dir[2]] // model -> CSS
      // matrix3d is column-major: z' = m[2] x + m[6] y + m[10] z.
      expect(m[2] * n[0] + m[6] * n[1] + m[10] * n[2], `${pair.up}/${pair.front}`).toBeCloseTo(1, 6)
    }
  })
})

describe('Size (3.2)', () => {
  it('runs 50% at the left end, 100% in the middle, 150% at the right end, even steps per half', () => {
    expect(sizeWant(-1)).toBe(0.5)
    expect(sizeWant(-0.5)).toBe(0.75)
    expect(sizeWant(0)).toBe(1)
    expect(sizeWant(0.5)).toBe(1.25)
    expect(sizeWant(1)).toBe(1.5)
    expect(sizeWant(3)).toBe(1.5)
    expect(sizeWant('x')).toBe(1)
  })

  it('a 1920 x 1080 stage draws a 89, 177 and 266 px box (the spec\'s ends)', () => {
    expect(BOX_PX).toBe(177)
    for (const [value, box] of [[-1, 89], [0, 177], [1, 266]]) {
      expect(cubeBox({ value, stageHeight: 982, room: 600 }).box).toBe(box)
    }
  })

  it('caps the drawn size at 30% of the stage height and at the pill\'s room, never under 50%', () => {
    // 30% of 600 is 180 px: 150% fits at 102%.
    const byHeight = cubeBox({ value: 1, stageHeight: 600 })
    expect(byHeight).toMatchObject({ want: 1.5, box: 180 })
    expect(Math.round(byHeight.k * 100)).toBe(102)
    // The room before the pill lifts.
    expect(cubeBox({ value: 1, stageHeight: 2000, room: 200 }).box).toBe(200)
    expect(cubeBox({ value: 0, stageHeight: 2000, room: 200 }).box).toBe(177)
    // The floor: a tiny stage still draws 50%.
    expect(cubeBox({ value: 0, stageHeight: 100, room: 10 })).toMatchObject({ cap: 0.5, k: 0.5, box: 89 })
  })

  it('checkpoint 4 fix 3: a box stopped by the room never rounds past it', () => {
    // 237.6 px of room: 238 would leave the slot 0.4 px short of the pill.
    expect(cubeBox({ value: 1, stageHeight: 2000, room: 237.6 }).box).toBe(237)
    expect(cubeBox({ value: 1, stageHeight: 2000, room: 237 }).box).toBe(237)
  })

  it('a phone draws 83 px times the size, capped by height only', () => {
    expect(PHONE_BOX_PX).toBe(83)
    expect(cubeBox({ value: 0, phone: true, stageHeight: 700 }).box).toBe(83)
    expect(cubeBox({ value: 1, phone: true, stageHeight: 700 }).box).toBe(125)
    expect(cubeBox({ value: -1, phone: true, stageHeight: 700 }).box).toBe(42)
  })

  it('the pill\'s room keeps the bottom slot at least the pill wide', () => {
    // The slot's right follows the cube's side: the slot is container - 2 (2 inset + box).
    const both = pillRoom({ container: 1500, inset: 12, pillWidth: 500 })
    expect(both).toBe(476)
    expect(1500 - 2 * (24 + both)).toBe(500)
    // The view pill's column keeps the right further in (400 px): only the left follows the cube.
    const left = pillRoom({ container: 1500, inset: 12, pillWidth: 500, rightOther: 400 })
    expect(1500 - (24 + left) - Math.max(24 + left, 400)).toBe(500)
    expect(pillRoom({ container: 1500, inset: 12, pillWidth: 0 })).toBe(Infinity)
    expect(pillRoom({ container: Number.NaN, inset: 12, pillWidth: 500 })).toBe(Infinity)
  })
})

describe('person settings cubeArrows, cubeAxes and cubeSize (3.2)', () => {
  it('are Settings keys with their defaults, cleaned, and Reset puts them back', () => {
    for (const key of ['cubeArrows', 'cubeAxes', 'cubeSize']) {
      expect(SETTINGS_KEYS).toContain(key)
      expect(PERSON_RECORD_KEYS).toContain(key)
    }
    expect(DEFAULT_PREFERENCES).toMatchObject({ cubeArrows: true, cubeAxes: true, cubeSize: 0 })
    expect(normalizePreferences({})).toMatchObject({ cubeArrows: true, cubeAxes: true, cubeSize: 0 })
    expect(normalizePreferences({ cubeArrows: false, cubeAxes: false, cubeSize: -0.5 })).toMatchObject({ cubeArrows: false, cubeAxes: false, cubeSize: -0.5 })
    expect(normalizePreferences({ cubeArrows: 'no', cubeSize: 2 })).toMatchObject({ cubeArrows: true, cubeSize: 0 })
    expect(normalizePreferences({ cubeSize: 0.333 }).cubeSize).toBe(0.35)
    expect(normalizePreferences({ cubeSize: '1' }).cubeSize).toBe(0)
    expect(resetSettings({ cubeArrows: false, cubeAxes: false, cubeSize: 1 })).toMatchObject({ cubeArrows: true, cubeAxes: true, cubeSize: 0 })
  })
})

describe('the mounted cube (3.1, 3.2)', () => {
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
  // The stand-in draws nothing, so the frame's after-render hook (which drives the cube) runs here after each move.
  const drawn = () => standIn.viewers[0].onAfterRender?.()
  const pressView = (digit) => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '!@#$%^&'[digit - 1], code: `Digit${digit}`, shiftKey: true, bubbles: true, cancelable: true })); drawn() }
  const cubeTransform = (root) => root.querySelector('#cube .vc-cube').style.transform.match(/matrix3d\((.*)\)/)[1].split(',').map(Number)

  it('draws 26 pieces in #cube, aria-hidden and out of the tab order, with X Y Z, the arrows and the 177 px box', async () => {
    const { root, viewer } = await loadBox()
    drawn()
    const cube = root.querySelector('#cube .vc')
    expect(cube.getAttribute('aria-hidden')).toBe('true')
    // Review fix 7 (C5): the cube's aside is no empty landmark.
    expect(root.querySelector('#cube').getAttribute('aria-hidden')).toBe('true')
    expect(root.querySelector('#cube').hasAttribute('aria-label')).toBe(false)
    expect(cube.querySelectorAll('.vc-piece')).toHaveLength(26)
    expect(cube.querySelectorAll('.vc-corner svg polygon')).toHaveLength(16)
    expect([...cube.querySelectorAll('.vc-face .vc-label')].map((el) => el.textContent).sort()).toEqual(['Back', 'Bottom', 'Front', 'Left', 'Right', 'Top'])
    expect(cube.querySelectorAll('button, [tabindex], a, input')).toHaveLength(0)
    expect(cube.querySelectorAll('.vc-arrows [data-arrow]')).toHaveLength(6)
    expect(cube.querySelectorAll('.vc-triad .vc-axis')).toHaveLength(3)
    expect(root.querySelector('#cube .vc-box').style.transform).toBe('scale(0.59)')
    expect(root.style.getPropertyValue('--x-cube-w')).toBe('177px')
    expect(root.style.getPropertyValue('--x-cube-h')).toBe('177px')
    expect(viewer.test.cube).toMatchObject({ box: 177, arrows: true, axes: true, up: '+Z', front: '-Y', size: { want: 1, k: 1, box: 177 } })
    expect(mounted.errors).toEqual([])
  })

  it('follows the camera: after Shift+1 the Front face looks at the viewer, for a turned frame too', async () => {
    const { root, viewer } = await loadBox()
    for (const pair of [{ up: '+Z', front: '-Y' }, { up: '+Y', front: '+Z' }, { up: '-X', front: '+Z' }]) {
      viewer.commands.orientation.set(pair)
      pressView(1)
      await settle(20)
      drawn()
      const front = root.querySelector('#cube .vc-face[data-view="front"]')
      expect(front.textContent).toBe('Front')
      const d = front.dataset.dir.split(',').map(Number)
      const m = cubeTransform(root)
      expect(m[2] * d[0] - m[6] * d[1] + m[10] * d[2], `${pair.up}/${pair.front}`).toBeCloseTo(1, 3)
    }
    expect(viewer.test.cube).toMatchObject({ up: '-X', front: '+Z' })
  })

  // Review fix 9: each face's text, as drawn (the face's own matrix3d inside the cube's), is upright on screen in that
  // face's named view, for all 24 pairs (Top: screen up -F; Bottom: +F; the sides: U); so in the frame's default view the
  // cube reads the same for every pair.
  it('draws each face\'s text upright in its named view, and the default view alike, for all 24 pairs', async () => {
    const { root, viewer } = await loadBox()
    const faceMatrix = (el) => el.style.transform.match(/matrix3d\((.*)\)/)[1].split(',').map(Number)
    // A face's local direction (CSS px, y down) on screen under the cube's matrix (column-major), as [x, y] (y down).
    const onScreen = (cube, face, local) => {
      const w = [0, 1, 2].map((i) => face[i] * local[0] + face[4 + i] * local[1] + face[8 + i] * local[2])
      return [cube[0] * w[0] + cube[4] * w[1] + cube[8] * w[2], cube[1] * w[0] + cube[5] * w[1] + cube[9] * w[2]]
    }
    const angle = ([x, y]) => Math.round(Math.atan2(x, -y) * 180 / Math.PI) + 0 // never -0
    let reference = null
    for (const pair of PAIRS) {
      viewer.commands.orientation.set(pair)
      const frame = orientationFrame(pair)
      const faces = [...root.querySelectorAll('#cube .vc-face')]
      expect(faces).toHaveLength(6)
      const atDefault = {}
      for (const el of faces) {
        const what = `${pair.up}/${pair.front} ${el.dataset.view}`
        expect(el.querySelector('.vc-label').textContent, what).toBe(LABELS[el.dataset.view])
        const face = faceMatrix(el)
        const own = cubeMatrix(viewFor(el.dataset.view, frame).quaternion)
        const up = onScreen(own, face, [0, -1, 0])
        const right = onScreen(own, face, [1, 0, 0])
        expect(up[0], what).toBeCloseTo(0, 6)
        expect(up[1], what).toBeCloseTo(-1, 6)
        expect(right[0], what).toBeCloseTo(1, 6)
        expect(right[1], what).toBeCloseTo(0, 6)
        atDefault[el.dataset.view] = angle(onScreen(cubeMatrix(viewFor('iso', frame).quaternion), face, [0, -1, 0]))
      }
      reference ??= atDefault
      expect(atDefault, `${pair.up}/${pair.front} default view`).toEqual(reference)
    }
    expect(reference).toMatchObject({ front: 0, right: 0, top: 60 })
    expect(mounted.errors).toEqual([])
  })

  it('takes Navigation arrows, X Y Z and Size from the person\'s settings', async () => {
    const { root, viewer } = await loadBox()
    viewer.test.setSetting('cubeArrows', false)
    expect(root.querySelectorAll('#cube .vc-arrows [data-arrow]')).toHaveLength(0)
    viewer.test.setSetting('cubeAxes', false)
    await settle(20)
    pressView(7)
    await settle(20)
    expect(root.querySelectorAll('#cube .vc-triad .vc-axis')).toHaveLength(0)
    viewer.test.setSetting('cubeArrows', true)
    viewer.test.setSetting('cubeAxes', true)
    pressView(1)
    await settle(20)
    expect(root.querySelectorAll('#cube .vc-arrows [data-arrow]')).toHaveLength(6)
    expect(root.querySelectorAll('#cube .vc-triad .vc-axis').length).toBeGreaterThan(0)
    viewer.test.setSetting('cubeSize', 1)
    expect(root.style.getPropertyValue('--x-cube-w')).toBe('266px')
    expect(root.querySelector('#cube .vc-box').style.transform).toBe('scale(0.8867)')
    viewer.test.setSetting('cubeSize', -1)
    expect(root.style.getPropertyValue('--x-cube-h')).toBe('89px')
    viewer.test.resetSettings()
    expect(viewer.test.settings).toMatchObject({ cubeArrows: true, cubeAxes: true, cubeSize: 0 })
    // The shadow's dark take follows the viewer's theme; a phone (760 px and below) hides the arrows (.is-phone).
    viewer.test.setTheme('dark')
    expect(root.querySelector('#cube .vc').classList.contains('is-dark')).toBe(true)
    viewer.test.setTheme('light')
    expect(root.querySelector('#cube .vc').classList.contains('is-dark')).toBe(false)
    expect(root.querySelector('#cube .vc').classList.contains('is-phone')).toBe(false)
    expect(root.style.getPropertyValue('--x-cube-w')).toBe('177px')
    expect(mounted.errors).toEqual([])
  })

  // Checkpoint 4 fix 3 and 4: the room is measured against the pill's compact layout and the slot's right without the cube,
  // so the cap never depends on the box drawn. A stand-in layout: a 854 px stage, 12 px insets, the pill 330 px compact (its
  // container 540 px or less) and 530 px wide; the slot's left (and right, unless `other` is further in) follows the cube.
  function standInLayout(root, { container = 854, other = 0 } = {}) {
    const slot = root.querySelector('#bottom-slot')
    const pill = root.querySelector('#pill')
    const box = () => parseFloat(root.style.getPropertyValue('--x-cube-w')) || 177
    const side = () => (slot.style.getPropertyValue('--x-bottom-side') === '0px' ? 0 : 24 + box())
    const right = () => Math.max(side(), other)
    const width = () => (slot.style.width ? parseFloat(slot.style.width) : container - side() - right())
    Object.defineProperty(slot, 'clientWidth', { configurable: true, get: width })
    Object.defineProperty(pill, 'scrollWidth', { configurable: true, get: () => (width() <= 540 ? 330 : 530) })
    const real = window.getComputedStyle
    const fake = (element, pseudo) => {
      if (element === slot) return { left: `${side()}px`, right: `${right()}px`, getPropertyValue: () => '' }
      if (element === root) return { getPropertyValue: (name) => (name === '--x-stage-inset' ? '12px' : real.call(window, element, pseudo).getPropertyValue(name)) }
      return real.call(window, element, pseudo)
    }
    vi.stubGlobal('getComputedStyle', fake)
    return { slot, pill, width, restore: () => vi.unstubAllGlobals() }
  }

  it('checkpoint 4 fix 3: the Size cap reads the pill\'s compact width, so the cube never flips and the pill never lifts', async () => {
    const { root, viewer } = await loadBox()
    const layout = standInLayout(root)
    try {
      const boxes = []
      viewer.test.setSetting('cubeSize', 1)
      // Run the fit again and again, as the stage's and the pill's resizes do each frame: one box, the slot as wide as the pill.
      const range = () => root.querySelector('#selection-context-menu .context-block-range')
      for (let i = 0; i < 12; i++) { viewer.test.setSetting('cubeSize', i % 2 ? 0.95 : 1); boxes.push(viewer.test.cube.box) }
      viewer.test.setSetting('cubeSize', 1)
      boxes.push(viewer.test.cube.box)
      // (854 - 48 - 330) / 2 = 238: 150% fits at 134%.
      expect(viewer.test.cube.size.cap).toBeCloseTo(238 / 177, 6)
      expect(new Set(boxes.filter((b, i) => i % 2 === 0))).toEqual(new Set([238]))
      expect(layout.width()).toBe(330)
      expect(root.querySelector('.lab-stage').classList.contains('x-lift')).toBe(false)
      expect(range()).toBeNull()
      // The slot's inline style is as it was (the measure puts it back).
      expect(layout.slot.getAttribute('style')).toBeNull()
      expect(mounted.errors).toEqual([])
    } finally {
      layout.restore()
    }
  })

  it('checkpoint 4 fix 4: one slider jump from 50% to 150% settles the box and X Y Z at once', async () => {
    const { root, viewer } = await loadBox()
    const layout = standInLayout(root, { container: 1100, other: 300 })
    try {
      viewer.test.setSetting('cubeSize', -1)
      expect(viewer.test.cube.box).toBe(89)
      const cube = root.querySelector('#cube .vc')
      cube.querySelector('.vc-face').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 2, buttons: 2, clientX: 30, clientY: 40 }))
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 2, clientX: 30, clientY: 40 }))
      const range = root.querySelector('#selection-context-menu .context-block-range')
      range.value = '1'
      range.dispatchEvent(new Event('input', { bubbles: true }))
      // The view pill's column holds the right at 300 px: room 1100 - 24 - 300 - 330 = 446, so 150% (266 px) fits.
      expect(viewer.test.cube.box).toBe(266)
      expect(root.style.getPropertyValue('--x-cube-w')).toBe('266px')
      expect(root.querySelector('#cube .vc-box').style.transform).toBe('scale(0.8867)')
      expect(root.querySelector('#selection-context-menu .context-block-value').textContent).toBe('150%')
      // A narrower stage: the right still held by the column, the cap from the compact pill, at once.
      layout.restore()
      const narrow = standInLayout(root, { container: 820, other: 300 })
      range.value = '0.95'
      range.dispatchEvent(new Event('input', { bubbles: true }))
      range.value = '1'
      range.dispatchEvent(new Event('input', { bubbles: true }))
      // 820 - 24 - 300 - 330 = 166 px: 150% fits at 94%.
      expect(viewer.test.cube.box).toBe(166)
      expect(root.querySelector('#selection-context-menu .context-block-value').textContent).toBe('150% (fits at 94%)')
      narrow.restore()
    } finally {
      layout.restore()
    }
  })

  it('a face\'s click still runs its view command', async () => {
    const { root } = await loadBox()
    pressView(7)
    await settle(20)
    root.querySelector('#cube .vc-face[data-view="top"]').click()
    await settle(20)
    drawn()
    const m = cubeTransform(root)
    // Top (+Z) towards the viewer.
    expect(m[10]).toBeCloseTo(1, 3)
  })
})
