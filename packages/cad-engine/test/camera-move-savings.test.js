// speed-up-cad-viewer-frames: the per-frame savings while the camera moves (design Decisions 1 to 5). A model of real
// three.js objects shaped as three-cad-viewer 5.0.7 builds one (part groups with pick vertices and highlight points, a
// cut's stencil groups and cap meshes, a HighlightController), and a renderer whose render walks the scene as three's
// does, so a skipped walk shows as a matrix left as it was.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { onlyUnchangedAttributes } from '../src/comment-controller.js'
import { createCameraMoveSavings, hoverIdleDuringDrag, isCameraMoving } from '../src/camera-move-savings.js'

const worldX = (object) => new THREE.Vector3().setFromMatrixPosition(object.matrixWorld).x

function model() {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  scene.add(root)
  const groups = {}
  for (const [index, x] of [5, 10].entries()) {
    const group = new THREE.Group()
    group.isObjectGroup = true
    group.position.set(x, 0, 0)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    geometry.setAttribute('componentId', new THREE.BufferAttribute(new Uint32Array([10 * index + 1, 10 * index + 2]), 1))
    group.pickVertices = new THREE.Points(geometry)
    group.highlightPoints = new THREE.Points(geometry)
    group.highlightPoints.renderOrder = 1000
    group.add(group.pickVertices, group.highlightPoints)
    root.add(group)
    groups[`part-${index}`] = group
  }
  // A cut's unit for part 0: a stencil group under the part, and a cap under the shared PlaneMeshes group, both hidden.
  const stencil = new THREE.Group()
  stencil.visible = false
  groups['part-0'].add(stencil)
  const planeMeshes = new THREE.Group()
  planeMeshes.name = 'PlaneMeshes'
  const cap = new THREE.Mesh()
  cap.visible = false
  planeMeshes.add(cap)
  root.add(planeMeshes)
  // three-cad-viewer's HighlightController, as far as the gate reads it (three-cad-viewer.esm.js:85167-85176, :85257).
  const highlight = {
    data: new Uint8Array(32),
    _setBit(id, bit, on) {
      if (id <= 0 || id >= this.data.length) return
      this.data[id] = on ? this.data[id] | bit : this.data[id] & ~bit
    },
    clear() { this.data.fill(0) },
  }
  const viewer = {
    hasAnimationLoop: false,
    renderer: { localClippingEnabled: false, render(drawn) { drawn.updateMatrixWorld() } },
    nestedGroup: { rootGroup: root, groups, highlight },
    clipping: {
      _capUnits: [{ stencilGroups: [stencil], capMeshes: [cap] }],
      clipPlanes: [0, 1, 2].map((axis) => new THREE.Plane(new THREE.Vector3(...[0, 1, 2].map((i) => (i === axis ? -1 : 0))), 0)),
    },
  }
  return { scene, root, groups, stencil, cap, highlight, viewer }
}

function setUp() {
  const built = model()
  const state = { moving: false }
  const savings = createCameraMoveSavings({ viewer: built.viewer, moving: () => state.moving })
  savings.installModel()
  const render = () => built.viewer.renderer.render(built.scene)
  return { ...built, state, savings, render }
}

describe('the camera is moving (design Decision 1)', () => {
  it('during a moved drag, a touch move, a wheel or pinch step or a glide, never during explode or the animation', () => {
    expect(isCameraMoving()).toBe(false)
    for (const key of ['dragMoved', 'touching', 'stepping', 'gliding']) {
      expect(isCameraMoving({ [key]: true })).toBe(true)
      expect(isCameraMoving({ [key]: true, explodeHeld: true })).toBe(false)
      expect(isCameraMoving({ [key]: true, animating: true })).toBe(false)
    }
  })
})

describe('the model tree is not walked inside a render while the camera moves (design Decision 1)', () => {
  it('walks the first render after a build even while moving, then skips while moving and current', () => {
    const { groups, state, savings, render } = setUp()
    state.moving = true
    render()
    expect(worldX(groups['part-1'])).toBe(10)
    expect(savings.counts.fullWalks).toBe(1)
    groups['part-1'].position.x = 99 // nothing moves during a real camera move: this only shows the walk was skipped
    render()
    expect(worldX(groups['part-1'])).toBe(10)
    expect(savings.counts.skippedWalks).toBe(1)
  })

  it('walks every render at rest, and every walk outside a render', () => {
    const { root, groups, state, render } = setUp()
    render()
    groups['part-1'].position.x = 20
    render()
    expect(worldX(groups['part-1'])).toBe(20)
    state.moving = true
    groups['part-1'].position.x = 30
    root.updateMatrixWorld(true) // explode's own refresh, outside a render
    expect(worldX(groups['part-1'])).toBe(30)
  })

  it('reads moving() at every render, so nothing stays frozen after a move', () => {
    const { groups, state, render } = setUp()
    render()
    state.moving = true
    groups['part-1'].position.x = 40
    render()
    expect(worldX(groups['part-1'])).toBe(10)
    state.moving = false
    render()
    expect(worldX(groups['part-1'])).toBe(40)
  })

  it('walks in full on the next moving render after an object is added under any group of the model', () => {
    const { root, groups, state, savings, render } = setUp()
    render()
    state.moving = true
    const line = new THREE.Object3D() // a selection or measure line (highlight-look.js:215)
    line.position.x = 1
    groups['part-1'].add(line)
    render()
    expect(worldX(line)).toBe(11)
    render()
    expect(savings.counts.skippedWalks).toBe(1)
    const marker = new THREE.Object3D()
    marker.position.x = 3
    root.add(marker)
    render()
    expect(worldX(marker)).toBe(3)
    const inStencil = new THREE.Object3D() // under a stencil group (a group below a part)
    inStencil.position.x = 2
    root.children[0].children[2].add(inStencil)
    root.children[0].children[2].visible = true
    render()
    expect(worldX(inStencil)).toBe(7)
  })

  it('walks in full on the next moving render after invalidate()', () => {
    const { groups, state, savings, render } = setUp()
    render()
    state.moving = true
    groups['part-0'].position.x = 7
    savings.invalidate()
    render()
    expect(worldX(groups['part-0'])).toBe(7)
  })
})

describe('hidden stencils and caps skip their matrices only while no cut is active (design Decision 2)', () => {
  it('skips a hidden stencil with no cut; turning the cut on walks it in full, even while moving', () => {
    const { stencil, viewer, state, render } = setUp()
    render()
    expect(worldX(stencil)).toBe(0) // hidden, no cut: never walked
    state.moving = true
    viewer.renderer.localClippingEnabled = true
    render()
    expect(worldX(stencil)).toBe(5) // under part 0 at x = 5
  })

  it('walks a hidden stencil with a cut on, so a unit the cull shows mid-move is current', () => {
    const { stencil, groups, viewer, state, render } = setUp()
    viewer.renderer.localClippingEnabled = true
    groups['part-0'].position.x = 8 // explode with a cut on, at rest
    render()
    expect(worldX(stencil)).toBe(8)
    state.moving = true
    stencil.visible = true // the cull shows it during the move
    render()
    expect(worldX(stencil)).toBe(8)
  })

  it('walks in full on the next moving render after a cut plane moves or turns (the caps take their pose from it)', () => {
    const { stencil, groups, viewer, state, savings, render } = setUp()
    viewer.renderer.localClippingEnabled = true
    render()
    state.moving = true
    render()
    expect(savings.counts.skippedWalks).toBe(1)
    groups['part-0'].position.x = 6 // only shows whether the next render walked
    viewer.clipping.clipPlanes[0].constant = 12 // a pin's saved cut applied, or the section handle moved, mid-move
    render()
    expect(worldX(stencil)).toBe(6)
    viewer.clipping.clipPlanes[1].normal.set(0, 0, -1)
    groups['part-0'].position.x = 4
    render()
    expect(worldX(stencil)).toBe(4)
    render()
    expect(savings.counts.skippedWalks).toBe(2)
  })

  it('wraps a rebuilt set of units, and walks in full on the next render', () => {
    const { groups, viewer, state, savings, render } = setUp()
    render()
    state.moving = true
    const rebuilt = new THREE.Group()
    rebuilt.visible = false
    groups['part-1'].children.push(rebuilt) // attached without an event, as a rebuild could
    rebuilt.parent = groups['part-1']
    viewer.clipping._capUnits = [{ stencilGroups: [rebuilt], capMeshes: [] }]
    render()
    expect(savings.counts.fullWalks).toBe(2)
    viewer.renderer.localClippingEnabled = true
    render()
    expect(worldX(rebuilt)).toBe(10)
  })
})

describe('highlight points are drawn only while a corner of their part is lit (design Decision 3)', () => {
  it('shows a part\'s points while one of its corners carries a bit, and hides them when none does', () => {
    const { groups, highlight, savings } = setUp()
    const points = (name) => groups[name].highlightPoints.visible
    expect([points('part-0'), points('part-1')]).toEqual([false, false])
    highlight._setBit(11, 1, true) // hover a corner of part 1
    expect([points('part-0'), points('part-1')]).toEqual([false, true])
    highlight._setBit(12, 2, true) // select another corner of part 1
    highlight._setBit(11, 1, false)
    expect(points('part-1')).toBe(true)
    highlight._setBit(12, 2, false)
    expect(points('part-1')).toBe(false)
    highlight._setBit(1, 2, true)
    expect(savings.litParts).toBe(1)
    highlight.clear()
    expect([points('part-0'), points('part-1')]).toEqual([false, false])
    expect(groups['part-0'].pickVertices.visible).toBe(true) // the pick layer is never touched
  })

  it('counts corners lit before the gate from the highlight state', () => {
    const built = model()
    built.highlight.data[2] = 2 // a corner of part 0, selected earlier in the same build
    const savings = createCameraMoveSavings({ viewer: built.viewer })
    savings.installModel()
    expect(built.groups['part-0'].highlightPoints.visible).toBe(true)
    built.highlight._setBit(2, 2, false)
    expect(built.groups['part-0'].highlightPoints.visible).toBe(false)
  })
})

describe('the pins\' relayout observer and the drag hover (design Decisions 4 and 5)', () => {
  it('skips a batch only when every record left its attribute\'s presence as it was', () => {
    const shown = document.createElement('div')
    const hidden = document.createElement('div')
    hidden.setAttribute('hidden', '')
    const record = (target, oldValue) => ({ type: 'attributes', attributeName: 'hidden', target, oldValue })
    expect(onlyUnchangedAttributes([record(hidden, ''), record(shown, null)])).toBe(true)
    expect(onlyUnchangedAttributes([record(hidden, null)])).toBe(false) // it was just hidden
    expect(onlyUnchangedAttributes([record(shown, '')])).toBe(false) // it was just shown
    expect(onlyUnchangedAttributes([record(hidden, ''), { type: 'childList', target: shown }])).toBe(false)
  })

  it('reads the records a real observer gives', async () => {
    // Writing `hidden = true` on a hidden element queues a record (setAttribute always does): the engine's no-op writes.
    // Writing `hidden = false` on a shown one queues none.
    const element = document.createElement('div')
    element.hidden = true
    document.body.append(element)
    const batches = []
    const observer = new MutationObserver((records) => batches.push(onlyUnchangedAttributes(records)))
    observer.observe(element, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true })
    for (const value of [true, false, false, true, true]) {
      element.hidden = value
      await Promise.resolve()
    }
    observer.disconnect()
    element.remove()
    expect(batches).toEqual([true, false, false, true])
  })

  it('has nothing to clear only during a live drag with nothing hovered and no row previewed', () => {
    expect(hoverIdleDuringDrag({ dragging: true })).toBe(true)
    expect(hoverIdleDuringDrag({ dragging: false })).toBe(false)
    expect(hoverIdleDuringDrag({ dragging: true, hovered: true })).toBe(false)
    expect(hoverIdleDuringDrag({ dragging: true, previewing: true })).toBe(false)
  })
})
