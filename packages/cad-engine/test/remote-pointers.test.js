// add-live-presence task 6.3 (design D12; spec live-cursors "Remote 3D pointers show where on the model others
// point"): the others' pointers over the canvas (remote-pointers.js). The pure rules first, then the controller with a
// stand-in projection, id buffer and timers the test runs by hand.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createRemotePointers,
  EDGE_INSET_PX,
  faceTriangles,
  normalizeRemotePointers,
  placeOnCanvas,
  REMOTE_POINTER_LIMIT,
  resolveRemotePointer,
} from '../src/remote-pointers.js'

const PART = '/model/solid-1'
const pointerOn = (fields = {}) => ({
  key: 'conn-1', label: 'Wei Zhang', colour: '#f59e0b', generation: 'gen-1', partId: PART,
  entity: { kind: 'face', index: 0 }, pointLocalMm: [5, 5, 0], pointMm: [5, 5, 0], ...fields,
})

describe('the list as drawn (normalizeRemotePointers)', () => {
  it('keeps at most 20, each key once, and leaves out entries with no finite model point', () => {
    const many = Array.from({ length: 25 }, (_, index) => pointerOn({ key: `c${index}` }))
    expect(normalizeRemotePointers(many)).toHaveLength(REMOTE_POINTER_LIMIT)
    expect(normalizeRemotePointers([pointerOn(), pointerOn(), pointerOn({ key: 'c2', pointMm: [1, Number.NaN, 0] }), null, { key: '' }])
      .map((pointer) => pointer.key)).toEqual(['conn-1'])
    expect(normalizeRemotePointers('not a list')).toEqual([])
  })

  it('reads a bad colour as the default, cuts long labels, and drops an entity or local point with no part', () => {
    const [pointer] = normalizeRemotePointers([pointerOn({ colour: 'red; background: url(x)', label: 'x'.repeat(100), partId: null })])
    expect(pointer.colour).toBe('#0d9488')
    expect(pointer.label).toHaveLength(64)
    expect(pointer.entity).toBeNull()
    expect(pointer.pointLocalMm).toBeNull()
  })
})

describe('where a pointer is (resolveRemotePointer)', () => {
  const frameOf = (partId) => (partId === PART ? { toWorld: (local) => [local[0], local[1], local[2] + 40] } : null)

  it('sits on the part\'s own point when the generation and the part match', () => {
    expect(resolveRemotePointer(pointerOn(), { generation: 'gen-1', frameOf })).toEqual({ world: [5, 5, 40], onPart: true })
  })

  it('is the model point when the generation differs, the part is unknown or no local point came', () => {
    expect(resolveRemotePointer(pointerOn(), { generation: 'gen-2', frameOf })).toEqual({ world: [5, 5, 0], onPart: false })
    expect(resolveRemotePointer(pointerOn({ partId: '/model/other' }), { generation: 'gen-1', frameOf })).toEqual({ world: [5, 5, 0], onPart: false })
    expect(resolveRemotePointer(pointerOn({ pointLocalMm: null }), { generation: 'gen-1', frameOf })).toEqual({ world: [5, 5, 0], onPart: false })
    expect(resolveRemotePointer(pointerOn({ generation: null }), { generation: null, frameOf })).toEqual({ world: [5, 5, 0], onPart: false })
  })
})

describe('on the canvas or at its edge (placeOnCanvas)', () => {
  const canvas = { width: 400, height: 300 }

  it('places a point on the canvas where it is', () => {
    expect(placeOnCanvas({ x: 120, y: 80, behind: false }, canvas)).toEqual({ kind: 'marker', x: 120, y: 80 })
  })

  it('puts an arrow inside the edge, pointing to a point off the canvas', () => {
    expect(placeOnCanvas({ x: 900, y: 150, behind: false }, canvas)).toEqual({ kind: 'edge', x: 400 - EDGE_INSET_PX, y: 150, angle: 0 })
    const above = placeOnCanvas({ x: 200, y: -500, behind: false }, canvas)
    expect(above).toMatchObject({ kind: 'edge', x: 200, y: EDGE_INSET_PX, angle: -90 })
  })

  it('gives a point behind the camera an arrow even where it projects inside the canvas', () => {
    expect(placeOnCanvas({ x: 100, y: 150, behind: true }, canvas)).toMatchObject({ kind: 'edge', x: EDGE_INSET_PX, y: 150, angle: 180 })
  })

  it('places nothing without a finite point or a canvas', () => {
    expect(placeOnCanvas(null, canvas)).toBeNull()
    expect(placeOnCanvas({ x: Number.NaN, y: 0 }, canvas)).toBeNull()
    expect(placeOnCanvas({ x: 1, y: 1 }, { width: 0, height: 0 })).toBeNull()
  })
})

describe('a face\'s triangles (faceTriangles)', () => {
  it('reads the face\'s run of the shape\'s triangles', () => {
    const shape = { triangles: [0, 1, 2, 1, 3, 2, 4, 5, 6], triangles_per_face: [2, 1] }
    expect(faceTriangles(shape, 0)).toEqual([[0, 1, 2], [1, 3, 2]])
    expect(faceTriangles(shape, 1)).toEqual([[4, 5, 6]])
    expect(faceTriangles(shape, 2)).toEqual([])
  })
})

// A 10 mm square face in the part's own frame, two triangles.
const SQUARE = { vertices: [0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0], triangles: [0, 1, 2, 1, 3, 2], triangles_per_face: [2] }

let stage = null
afterEach(() => {
  stage?.remove()
  stage = null
})

function controller(overrides = {}) {
  stage = document.createElement('div')
  document.body.append(stage)
  const timers = new Map()
  let nextTimer = 1
  const state = { offset: [0, 0, 0], view: 'v1', moving: false, generation: 'gen-1', shown: true }
  const pickAt = vi.fn(() => ({ partId: PART, seeThrough: false, depth: 50 }))
  const warn = vi.fn()
  const options = {
    stage, doc: document,
    ready: () => true,
    generation: () => state.generation,
    frameOf: (partId) => (partId.startsWith('/model/') ? {
      toWorld: (local) => [local[0] + state.offset[0], local[1] + state.offset[1], local[2] + state.offset[2]],
    } : null),
    shapeOf: () => SQUARE,
    partName: () => 'Bracket',
    partShown: () => state.shown,
    // A canvas 400 × 300 at (20, 10) in the stage; the scene's x and y are canvas px from (100, 100); z < -500 is behind.
    projector: () => ({ width: 400, height: 300, left: 20, top: 10, project: ([x, y, z]) => ({ x: 100 + x, y: 100 + y, behind: z < -500 }) }),
    viewKey: () => state.view,
    moving: () => state.moving,
    pickAt,
    depthOf: () => 50,
    texelWorld: () => 0.1,
    setTimer: (fn) => { const id = nextTimer++; timers.set(id, fn); return id },
    clearTimer: (id) => { timers.delete(id) },
    now: () => 0,
    warn,
    ...overrides,
  }
  const remote = createRemotePointers(options)
  return {
    remote, state, pickAt, warn,
    settle() { const due = [...timers.values()]; timers.clear(); for (const fn of due) fn() },
    get timers() { return timers.size },
    marker: (key = 'conn-1') => stage.querySelector(`.remote-pointer[data-key="${key}"]`),
    tint: (key = 'conn-1') => stage.querySelector(`.remote-pointer-faces g[data-key="${key}"]`),
  }
}

describe('the markers (createRemotePointers)', () => {
  it('draws a marker in the sender\'s colour with their name and the part, solid with its face tinted once the view is still', () => {
    const view = controller()
    view.remote.set([pointerOn()])
    const marker = view.marker()
    expect(marker.hidden).toBe(false)
    expect(marker.style.left).toBe('125px')
    expect(marker.style.top).toBe('115px')
    expect(marker.style.getPropertyValue('--remote-pointer-colour')).toBe('#f59e0b')
    expect(marker.querySelector('.remote-pointer-name').textContent).toBe('Wei Zhang')
    expect(marker.querySelector('.remote-pointer-part').textContent).toBe('Bracket')
    expect(marker.closest('.remote-pointers').getAttribute('aria-hidden')).toBe('true')
    // Hollow until the settled pass has seen the part there.
    expect(marker.dataset.state).toBe('hollow')
    view.settle()
    expect(view.pickAt).toHaveBeenCalledWith(105, 105)
    expect(marker.dataset.state).toBe('solid')
    const tint = view.tint()
    expect(tint.querySelector('[data-role=fill]').getAttribute('d')).toBe('M100 100L110 100L100 110ZM110 100L110 110L100 110Z')
    expect(tint.querySelector('[data-role=edge]').getAttribute('d')).not.toBe('')
  })

  it('is hollow with no tint when other geometry hides the point, or its part is hidden', () => {
    const view = controller()
    view.pickAt.mockReturnValue({ partId: '/model/solid-2', seeThrough: false, depth: 20 })
    view.remote.set([pointerOn()])
    view.settle()
    expect(view.marker().dataset.state).toBe('hollow')
    expect(view.tint()).toBeNull()
    // The same part nearer the camera than the point by more than the tolerance (the near wall of a bore) hides it too.
    view.pickAt.mockReturnValue({ partId: PART, seeThrough: false, depth: 20 })
    view.remote.set([pointerOn({ pointLocalMm: [6, 5, 0] })])
    view.settle()
    expect(view.marker().dataset.state).toBe('hollow')
    view.pickAt.mockReturnValue({ partId: PART, seeThrough: false, depth: 50 })
    view.state.shown = false
    view.remote.set([pointerOn({ pointLocalMm: [7, 5, 0] })])
    view.settle()
    expect(view.marker().dataset.state).toBe('hollow')
  })

  it('is solid over an empty pixel, behind a see-through part, or beside a neighbour at the same depth (the pins\' rule)', () => {
    for (const picked of [null, { partId: '/model/solid-2', seeThrough: true, depth: 10 }, { partId: '/model/solid-2', seeThrough: false, depth: 50 }]) {
      const view = controller()
      view.pickAt.mockReturnValue(picked)
      view.remote.set([pointerOn({ entity: { kind: 'edge', index: 2 } })])
      view.settle()
      expect(view.marker().dataset.state, JSON.stringify(picked)).toBe('solid')
      view.remote.dispose()
      stage.remove()
    }
  })

  it('reads the id buffer again only for a pointer that moved, or after the view changed', () => {
    const view = controller()
    view.remote.set([pointerOn(), pointerOn({ key: 'conn-2', label: 'Ana' })])
    view.settle()
    expect(view.pickAt).toHaveBeenCalledTimes(2)
    view.remote.set([pointerOn({ pointLocalMm: [6, 5, 0] }), pointerOn({ key: 'conn-2', label: 'Ana' })])
    view.settle()
    expect(view.pickAt).toHaveBeenCalledTimes(3)
    view.state.view = 'v2'
    view.remote.place()
    view.settle()
    expect(view.pickAt).toHaveBeenCalledTimes(5)
  })

  it('places another generation\'s pointer hollow at the model point, with no part, no tint and no id-buffer read', () => {
    const view = controller()
    view.state.offset = [0, 0, 40]
    view.remote.set([pointerOn({ generation: 'gen-0', pointLocalMm: [5, 5, 0], pointMm: [30, 40, 0] })])
    view.settle()
    const marker = view.marker()
    expect(marker.style.left).toBe('150px')
    expect(marker.style.top).toBe('150px')
    expect(marker.dataset.state).toBe('hollow')
    expect(marker.querySelector('.remote-pointer-part').textContent).toBe('')
    expect(view.pickAt).not.toHaveBeenCalled()
    expect(view.tint()).toBeNull()
  })

  it('follows the part when it moves (explode), placed again after a render', () => {
    const view = controller()
    view.remote.set([pointerOn()])
    view.state.offset = [30, -20, 0]
    view.remote.place()
    expect(view.marker().style.left).toBe('155px')
    expect(view.marker().style.top).toBe('95px')
  })

  it('points from the canvas edge to a pointer off the canvas', () => {
    const view = controller()
    view.remote.set([pointerOn({ pointLocalMm: [800, 50, 0] })])
    const marker = view.marker()
    expect(marker.dataset.state).toBe('edge')
    expect(marker.style.left).toBe(`${20 + 400 - EDGE_INSET_PX}px`)
    expect(marker.style.getPropertyValue('--remote-pointer-angle')).toBe('0deg')
    expect(marker.dataset.side).toBe('left')
  })

  it('drops the tints when the view moves and asks again only once it is still', () => {
    const view = controller()
    view.remote.set([pointerOn()])
    view.settle()
    expect(view.tint()).not.toBeNull()
    view.state.view = 'v2'
    view.state.moving = true
    view.remote.place()
    expect(view.tint()).toBeNull()
    // The solid look holds while the view moves; the pass waits.
    expect(view.marker().dataset.state).toBe('solid')
    view.pickAt.mockClear()
    view.settle()
    expect(view.pickAt).not.toHaveBeenCalled()
    expect(view.timers).toBe(1)
    view.state.moving = false
    view.settle()
    expect(view.pickAt).toHaveBeenCalledTimes(1)
    expect(view.tint()).not.toBeNull()
  })

  it('drops a tint at once when its pointer moves to another face, and the solid look when it moves to another part', () => {
    const view = controller()
    view.remote.set([pointerOn()])
    view.settle()
    view.remote.set([pointerOn({ entity: { kind: 'face', index: 3 } })])
    expect(view.tint()).toBeNull()
    expect(view.marker().dataset.state).toBe('solid')
    view.remote.set([pointerOn({ partId: '/model/solid-2' })])
    expect(view.marker().dataset.state).toBe('hollow')
  })

  it('removes markers that leave the list, and hides the overlay for an empty one', () => {
    const view = controller()
    view.remote.set([pointerOn(), pointerOn({ key: 'conn-2', label: 'Ana' })])
    expect(stage.querySelectorAll('.remote-pointer')).toHaveLength(2)
    view.remote.set([pointerOn({ key: 'conn-2', label: 'Ana' })])
    expect(view.marker('conn-1')).toBeNull()
    view.remote.set([])
    expect(stage.querySelector('.remote-pointers').hidden).toBe(true)
  })

  it('catches a failure to draw, says so once, and hides the overlay', () => {
    const view = controller({ projector: () => { throw new Error('no camera') } })
    expect(() => view.remote.set([pointerOn()])).not.toThrow()
    expect(() => view.remote.place()).not.toThrow()
    expect(view.warn).toHaveBeenCalledTimes(1)
    expect(stage.querySelector('.remote-pointers').hidden).toBe(true)
  })

  it('draws nothing after dispose', () => {
    const view = controller()
    view.remote.set([pointerOn()])
    view.remote.dispose()
    expect(stage.querySelector('.remote-pointers')).toBeNull()
    view.remote.set([pointerOn()])
    expect(stage.querySelector('.remote-pointers')).toBeNull()
  })
})

describe('the overlay\'s rules (cad-engine-additions.css)', () => {
  const sheet = fs.readFileSync(path.join(__dirname, '..', 'cad-engine-additions.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = sheet.split('}').map((rule) => rule.split('{')).filter(([selectors]) => /\.remote-pointer/.test(selectors ?? ''))

  it('are scoped under .kcv, take no pointer, and colour every mark from the sender\'s colour', () => {
    expect(rules.length).toBeGreaterThanOrEqual(10)
    for (const [selectors] of rules) for (const selector of selectors.split(',')) expect(selector.trim(), selector).toMatch(/^\.kcv \.remote-pointer/)
    const body = (selector) => rules.find(([selectors]) => selectors.trim() === selector)?.[1] ?? ''
    expect(body('.kcv .remote-pointers')).toMatch(/pointer-events: none/)
    expect(body('.kcv .remote-pointers')).toMatch(/z-index: var\(--x-z-marks\)/)
    for (const selector of ['.kcv .remote-pointer-glyph', '.kcv .remote-pointer-label', '.kcv .remote-pointer-faces path[data-role=fill]',
      '.kcv .remote-pointer-faces path[data-role=edge]']) expect(body(selector), selector).toContain('var(--remote-pointer-colour)')
  })
})
