// The engine harness's three-cad-viewer stand-in (adopt-cad-engine-source, design Decision 6). A test puts it in place
// with `vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))`; the engine source imports
// it as it imports the library. jsdom has no WebGL, so the stand-in draws nothing: it builds the scene the engine reads
// (the parts' groups and the id registry, with the real three.js objects) and records every call the engine makes.
//
// Only the members the engine uses are here. When an engine change calls another member, add it here with a recorded
// call (and keep the browser check on /lab-test for what jsdom cannot show: layout, WebGL, camera motion).

import * as THREE from 'three'

/** What the stand-in saw: every recorded call, in order, and the viewers and displays made. Reset per test. */
export const standIn = { calls: [], viewers: [], displays: [] }

export function resetStandIn() {
  standIn.calls.length = 0
  standIn.viewers.length = 0
  standIn.displays.length = 0
}

/** The recorded calls to one member, for example 'Viewer.render'. */
export function callsTo(name) {
  return standIn.calls.filter((call) => call.name === name)
}

const record = (name, args = []) => {
  standIn.calls.push({ name, args })
}

/** three-cad-viewer's ObjectGroup, as far as the engine reads it: a part's faces (`front`) and edges under one group. */
class StandInGroup extends THREE.Group {
  constructor(part) {
    super()
    this.name = part.name ?? part.id
    this.isObjectGroup = true
    this.isSelected = false
    this.alpha = part.alpha ?? 1
    this.originalColor = new THREE.Color(part.color ?? '#8b9199')
    const shape = part.shape ?? {}
    const faces = new THREE.BufferGeometry()
    if (shape.vertices?.length) faces.setAttribute('position', new THREE.BufferAttribute(new Float32Array(shape.vertices), 3))
    if (shape.triangles?.length) faces.setIndex(Array.from(shape.triangles))
    this.front = new THREE.Mesh(faces, new THREE.MeshStandardMaterial({ color: this.originalColor }))
    this.back = null
    this.edgeMaterial = new THREE.LineBasicMaterial()
    this.edges = new THREE.LineSegments(new THREE.BufferGeometry(), this.edgeMaterial)
    this.add(this.front, this.edges)
  }

  setOpacity(value) { record('ObjectGroup.setOpacity', [this.name, value]); this.alpha = value }
  setTransparent(value) { record('ObjectGroup.setTransparent', [this.name, value]) }
  clearHighlights() { record('ObjectGroup.clearHighlights', [this.name]) }
}

/** The id registry the GPU picker reads: one id per face, edge and vertex, keyed by its entity path. */
class StandInRegistry {
  constructor() {
    this.byId = new Map()
  }

  add(path) {
    const id = this.byId.size + 1
    this.byId.set(id, { id, path })
    return id
  }

  get(id) { return this.byId.get(id) ?? null }
  entries() { return this.byId.values() }
}

/** The library's camera wrapper: one real three camera tests can move. */
class StandInCamera {
  constructor(ortho = true) {
    this.ortho = ortho
    this.camera = ortho ? new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 10000) : new THREE.PerspectiveCamera(50, 1, 0.1, 10000)
    this.camera.position.set(100, -100, 100)
    this.camera.up.set(0, 0, 1)
    this.target = new THREE.Vector3()
  }

  getCamera() { return this.camera }
}

export class Display {
  constructor(container, options) {
    record('Display.constructor', [options])
    this.container = container
    this.options = options
    this.tool = null
    standIn.displays.push(this)
  }

  setTool(name, on) { record('Display.setTool', [name, on]); this.tool = on ? name : null }
  dispose() { record('Display.dispose') }
}

export class Viewer {
  constructor(display, options, notifyCallback) {
    record('Viewer.constructor', [options])
    this.display = display
    this.options = options
    this.notifyCallback = notifyCallback
    this.ready = false
    this.canvas = document.createElement('canvas')
    display.container?.append?.(this.canvas)
    this.camera = new StandInCamera(options?.ortho !== false)
    // The library's controls wrapper and, inside it, three's orbit controls (the engine drives the camera itself).
    const orbit = Object.assign(new THREE.EventDispatcher(), {
      enabled: true,
      target: this.camera.target,
      domElement: this.canvas,
      update: () => record('OrbitControls.update'),
    })
    this.controls = {
      controls: orbit,
      target: this.camera.target,
      update: () => record('Controls.update'),
      rotateUp: (angle) => record('Controls.rotateUp', [angle]),
      rotateLeft: (angle) => record('Controls.rotateLeft', [angle]),
    }
    this.renderer = {
      properties: { get: () => ({}) },
      setRenderTarget: (target) => record('Renderer.setRenderTarget', [target]),
      setClearColor: (colour, alpha) => record('Renderer.setClearColor', [colour, alpha]),
      clear: () => record('Renderer.clear'),
      compile: () => record('Renderer.compile'),
    }
    this.pickingController = { hoverPreselectActive: () => true }
    // The GPU id picker. jsdom draws nothing, so nothing is ever under a point: `pickAt` answers null (the pins' and the
    // callouts' occlusion checks read it once they hold a pin or a callout).
    this.idPicker = {
      registry: null,
      dirty: false,
      setDirty: () => { this.idPicker.dirty = true },
      pickAt: (x, y, options) => { record('IdPicker.pickAt', [x, y, options]); return null },
    }
    const state = new Map([['activeTab', 'tree'], ['activeTool', null]])
    this.state = { get: (key) => state.get(key), set: (key, value) => state.set(key, value) }
    this.rendered = null
    this.nestedGroup = null
    this.onAfterRender = null
    this.lastObject = null
    this.hasAnimationLoop = false
    this.animation = { mixer: null }
    this.clipping = {
      clipPlanes: [],
      center: new THREE.Vector3(),
      _capUnits: [],
      setVisible: (on) => record('Clipping.setVisible', [on]),
      setConstant: (index, value) => record('Clipping.setConstant', [index, value]),
      reverseClipPlanes: (on) => record('Clipping.reverseClipPlanes', [on]),
    }
    this.cadTools = { selectObject: (...args) => record('CadTools.selectObject', args) }
    // As the library's Viewer does (three-cad-viewer.esm.js:110464): the engine reads three.js from here.
    window.THREE = THREE
    standIn.viewers.push(this)
  }

  getCanvas() { return this.canvas }

  render(shapes, states, options) {
    record('Viewer.render', [shapes, states, options])
    const scene = new THREE.Scene()
    const groups = {}
    const registry = new StandInRegistry()
    const root = new THREE.Group()
    for (const part of shapes.parts ?? []) {
      const group = new StandInGroup(part)
      groups[part.id] = group
      root.add(group)
      const counts = { faces: part.shape?.face_types?.length ?? 0, edges: part.shape?.edge_types?.length ?? 0, vertices: (part.shape?.obj_vertices?.length ?? 0) / 3 }
      for (const [kind, count] of Object.entries(counts)) for (let index = 0; index < count; index += 1) registry.add(`${part.id}/${kind}/${kind}_${index}`)
    }
    scene.add(root)
    // The library's cut surfaces, as far as the engine styles them (view-effects.js styleNativeSection): one unit per
    // part with a cap mesh per clip plane, whose material the engine shows only for a part that may draw a cut surface.
    this.clipping._capUnits = Object.values(groups).map((solid) => ({
      solid,
      stencilGroups: [],
      capMeshes: [0, 1, 2].map((index) => ({ index, material: new THREE.MeshBasicMaterial() })),
    }))
    this.rendered = { scene, camera: this.camera }
    const uniform = () => ({ value: new THREE.Color() })
    const highlight = {
      hoverKey: '',
      uniforms: { uHighlightSelectedColor: uniform(), uHighlightHoverColor: uniform() },
      setHover: (id) => { record('Highlight.setHover', [id]); highlight.hoverKey = id == null ? '' : `i${id}` },
      _applyHover: (key, ids) => { record('Highlight.applyHover', [key, ids]); highlight.hoverKey = key },
    }
    this.nestedGroup = { groups, registry, rootGroup: root, highlight }
    this.idPicker.registry = registry
    this.ready = true
  }

  clear() { record('Viewer.clear'); this.ready = false; this.rendered = null; this.nestedGroup = null; this.clipping._capUnits = [] }
  update(...args) { record('Viewer.update', args) }
  setTheme(theme) { record('Viewer.setTheme', [theme]); return theme }
  setEdgeColor(colour) { record('Viewer.setEdgeColor', [colour]) }
  setView(view) { record('Viewer.setView', [view]) }
  setObject(path, state, index, ...rest) { record('Viewer.setObject', [path, state, index, ...rest]) }
  setOrtho(ortho, notify) { record('Viewer.setOrtho', [ortho, notify]) }
  setAxes(on) { record('Viewer.setAxes', [on]) }
  removeLastBbox() { record('Viewer.removeLastBbox') }
  resizeCadView(width, treeWidth, height) { record('Viewer.resizeCadView', [width, treeWidth, height]) }
  dispose() { record('Viewer.dispose') }

  // The camera: real three values a test can move (setCamera* and the getters read the one camera).
  getCameraPosition() { return this.camera.camera.position.toArray() }
  getCameraTarget() { return this.camera.target.toArray() }
  getCameraZoom() { return this.camera.camera.zoom }
  getCameraQuaternion() { return this.camera.camera.quaternion.toArray() }
  setCameraPosition(position, ...rest) {
    record('Viewer.setCameraPosition', [position, ...rest])
    this.camera.camera.position.fromArray(position)
    this.camera.camera.lookAt(this.camera.target)
  }
  setCameraTarget(target, ...rest) {
    record('Viewer.setCameraTarget', [target, ...rest])
    // As the library does (three-cad-viewer.esm.js:111677-111700): a Vector3 or an [x, y, z] tuple, and the camera moves
    // with its target by the same offset, so its direction and zoom stay.
    const next = Array.isArray(target) ? new THREE.Vector3(...target) : target.clone()
    const camera = this.camera.camera
    const offset = camera.position.clone().sub(this.camera.target)
    camera.position.copy(next).add(offset)
    camera.updateWorldMatrix(true, false)
    this.camera.target.copy(next)
  }
  setCameraZoom(zoom, ...rest) {
    record('Viewer.setCameraZoom', [zoom, ...rest])
    this.camera.camera.zoom = zoom
    this.camera.camera.updateProjectionMatrix()
  }

  // The section and explode effects (view-effects.js) drive these; nothing is drawn.
  setActiveTab(tab, notify) { record('Viewer.setActiveTab', [tab, notify]); this.state.set('activeTab', tab) }
  setLocalClipping(on) { record('Viewer.setLocalClipping', [on]) }
  setClipPlaneHelpers(on, notify) { record('Viewer.setClipPlaneHelpers', [on, notify]) }
  resetClip() { record('Viewer.resetClip') }
  setClipIntersection(on, notify) { record('Viewer.setClipIntersection', [on, notify]) }
  setClipNormal(index, normal, constant, notify) { record('Viewer.setClipNormal', [index, normal, constant, notify]) }
  setClipObjectColorCaps(on, notify) { record('Viewer.setClipObjectColorCaps', [on, notify]) }
  hasAnimation() { return false }
  clearAnimation() { record('Viewer.clearAnimation') }
  addPositionTrack(id, times, values) { record('Viewer.addPositionTrack', [id, times, values]) }
  initAnimation(duration, speed, label, repeat) { record('Viewer.initAnimation', [duration, speed, label, repeat]) }
  setRelativeTime(fraction) { record('Viewer.setRelativeTime', [fraction]) }
  toggleAnimationLoop(on) { record('Viewer.toggleAnimationLoop', [on]) }
}
