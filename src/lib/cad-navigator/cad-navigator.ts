import * as THREE from 'three'
import type { CameraControls as CameraControlsImpl } from '@react-three/drei'

import type { CadNavigatorConfig, CameraState, ViewId } from './types'
import { OrbitController } from './orbit-controller'
import { InputRouter } from './input-router'
import { nearestQuarterTurnUp, preventRoll } from './roll-policy'
import { getViewPreset, nearestFace, defaultIsoViewId, nearestViewDirection } from './view-presets'

const PULLBACK = 1.15
const HOME_FRAME_PADDING = 1.8
const MIN_VIEW_TRANSITION_MS = 360
const MAX_VIEW_TRANSITION_MS = 900
const FIT_TRANSITION_MS = 300
// Zoom-out floor: the model shrinks to ~2% of its fitted size (a dot) before clamping.
const ORTHO_MIN_ZOOM_FACTOR = 0.02
const ORTHO_MAX_ZOOM_FACTOR = 16
const PERSPECTIVE_MIN_DISTANCE_FACTOR = 0.25
const PERSPECTIVE_MAX_DISTANCE_FACTOR = 4

const _lookAtMatrix = new THREE.Matrix4()
const _currentQuat = new THREE.Quaternion()
const _boxCorner = new THREE.Vector3()
const _cameraBack = new THREE.Vector3(0, 0, 1)
const _cameraUp = new THREE.Vector3(0, 1, 0)
const _homeRight = new THREE.Vector3()
const _homeUp = new THREE.Vector3()

function isVerticalFaceView(direction: THREE.Vector3): boolean {
  return Math.abs(direction.y) > 0.99
}

function easeInOutCubic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function lookAtQuaternion(position: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  _lookAtMatrix.lookAt(position, target, up)
  return new THREE.Quaternion().setFromRotationMatrix(_lookAtMatrix)
}

function viewTransitionDuration(
  startDirection: THREE.Vector3,
  endDirection: THREE.Vector3,
  startTarget: THREE.Vector3,
  endTarget: THREE.Vector3,
  startRadius: number,
  endRadius: number,
): number {
  const angleT = startDirection.angleTo(endDirection) / Math.PI
  const targetT = THREE.MathUtils.clamp(
    startTarget.distanceTo(endTarget) / Math.max(startRadius, endRadius, 0.01),
    0,
    1,
  )
  return THREE.MathUtils.lerp(MIN_VIEW_TRANSITION_MS, MAX_VIEW_TRANSITION_MS, Math.max(angleT, targetT))
}

export interface CameraBasis {
  target: THREE.Vector3
  up: THREE.Vector3
  right: THREE.Vector3
}

/**
 * CAD-quality navigation layer.
 *
 * Owns all orbit rotation (quaternion-based, unclamped, roll-free).
 * Delegates pan/zoom/fit/transitions to camera-controls.
 * Exposes a clean API so the rest of the app never touches camera-controls.
 */
export class CadNavigator {
  private camera: THREE.Camera
  private controls: CameraControlsImpl
  private invalidate: () => void
  private onOrbitStart?: () => void
  private onOrbitEnd?: () => void

  private orbit: OrbitController
  private inputRouter: InputRouter | null
  private restCallbacks: Array<() => void> = []
  private _disposed = false
  private _origUpdate: ((delta: number) => boolean) | null = null
  private _viewAnimationFrame: number | null = null
  private _fitAnimationFrame: number | null = null
  private _viewTransitionResolve: (() => void) | null = null
  private _fitTransitionResolve: (() => void) | null = null
  private _pinPlacementActive = false
  private _navigationEnabled: boolean

  constructor(config: CadNavigatorConfig) {
    this.camera = config.camera
    this.controls = config.controls
    this.invalidate = config.invalidate
    this.onOrbitStart = config.onOrbitStart
    this.onOrbitEnd = config.onOrbitEnd
    this._navigationEnabled = config.navigationEnabled ?? true

    this.orbit = new OrbitController({
      camera: config.camera,
      domElement: config.domElement,
      controls: config.controls,
      invalidate: config.invalidate,
      onOrbitStart: this.onOrbitStart,
      onOrbitEnd: this.onOrbitEnd,
    })
    this.orbit.enabled = this._navigationEnabled

    this.inputRouter = this._navigationEnabled
      ? new InputRouter({
          domElement: config.domElement,
          controls: config.controls,
        })
      : null

    if (config.onRest) {
      this.restCallbacks.push(config.onRest)
    }

    // Cap per-frame delta to prevent snap after idle (demand frameloop).
    // Skip entirely during orbit - camera-controls' spherical coordinates
    // degenerate at the poles, so it must not touch the camera while
    // OrbitController owns rotation via quaternions.
    this._origUpdate = config.controls.update.bind(config.controls) as (delta: number) => boolean
    const origUpdate = this._origUpdate
    const orbit = this.orbit
    config.controls.update = (delta: number) => {
      if (orbit.isDragging || this._viewAnimationFrame !== null || this._fitAnimationFrame !== null) return false
      return origUpdate(Math.min(delta, 1 / 30))
    }

    config.camera.up.set(0, 1, 0)
  }

  // --- Views ---

  async setView(viewId: ViewId, animate = true, referenceBasis?: CameraBasis | null): Promise<void> {
    const preset = getViewPreset(viewId)
    const target = this.getTarget()
    const radius = this.getRadius()

    const pos = preset.direction.clone().multiplyScalar(radius).add(target)
    const up = referenceBasis && isVerticalFaceView(preset.direction)
      ? nearestQuarterTurnUp(preset.direction.clone().negate(), referenceBasis.up, referenceBasis.right)
      : preset.up

    await this.transitionToPose(pos, up, target, animate)
  }

  private transitionToPose(
    endPosition: THREE.Vector3,
    endUp: THREE.Vector3,
    target: THREE.Vector3,
    animate: boolean,
  ): Promise<void> {
    this.cancelViewTransition()
    this.cancelFitTransition()

    const startTarget = this.getTarget()
    const startPosition = this.camera.position.clone()
    const startDirection = startPosition.clone().sub(startTarget).normalize()
    const endDirection = endPosition.clone().sub(target).normalize()
    const startRadius = Math.max(startPosition.distanceTo(startTarget), 0.01)
    const endRadius = Math.max(endPosition.distanceTo(target), 0.01)
    const startQuaternion = this.camera.quaternion.clone()
    const endQuaternion = lookAtQuaternion(endPosition, target, endUp)
    const duration = viewTransitionDuration(
      startDirection,
      endDirection,
      startTarget,
      target,
      startRadius,
      endRadius,
    )

    const finish = () => {
      this.camera.position.copy(endPosition)
      this.camera.up.copy(endUp)
      this.camera.lookAt(target)
      this.orbit.syncToControls(target)
      this.invalidate()
      for (const cb of this.restCallbacks) cb()
    }

    if (!animate) {
      finish()
      return Promise.resolve()
    }

    const startTime = performance.now()

    return new Promise((resolve) => {
      this._viewTransitionResolve = resolve

      const tick = (now: number) => {
        const t = easeInOutCubic(Math.min(1, (now - startTime) / duration))

        _currentQuat.copy(startQuaternion).slerp(endQuaternion, t)
        const direction = _cameraBack.clone().applyQuaternion(_currentQuat).normalize()
        const currentTarget = startTarget.clone().lerp(target, t)
        this.camera.position.copy(currentTarget).addScaledVector(
          direction,
          THREE.MathUtils.lerp(startRadius, endRadius, t),
        )
        this.camera.quaternion.copy(_currentQuat)
        this.camera.up.copy(_cameraUp).applyQuaternion(_currentQuat).normalize()
        this.invalidate()

        if (t < 1) {
          this._viewAnimationFrame = window.requestAnimationFrame(tick)
          return
        }

        this._viewAnimationFrame = null
        finish()
        this._viewTransitionResolve = null
        resolve()
      }

      this._viewAnimationFrame = window.requestAnimationFrame(tick)
    })
  }

  private cancelViewTransition(): void {
    if (this._viewAnimationFrame !== null) {
      window.cancelAnimationFrame(this._viewAnimationFrame)
    }
    this._viewAnimationFrame = null
    const resolve = this._viewTransitionResolve
    this._viewTransitionResolve = null
    resolve?.()
  }

  private cancelFitTransition(): void {
    if (this._fitAnimationFrame !== null) {
      window.cancelAnimationFrame(this._fitAnimationFrame)
    }
    this._fitAnimationFrame = null
    const resolve = this._fitTransitionResolve
    this._fitTransitionResolve = null
    resolve?.()
  }

  async snapToNearestFace(animate = true): Promise<void> {
    const target = this.getTarget()
    const face = nearestFace(this.camera.position, target)
    await this.setView(face, animate, this.captureCameraBasis())
  }

  // --- Fit / Frame ---

  private applyZoomLimitsForBounds(
    box: THREE.Box3,
    fittedZoom?: number,
    fittedDistance?: number,
  ): void {
    if (this.camera instanceof THREE.OrthographicCamera && fittedZoom && Number.isFinite(fittedZoom) && fittedZoom > 0) {
      this.controls.minZoom = Math.max(0.001, fittedZoom * ORTHO_MIN_ZOOM_FACTOR)
      this.controls.maxZoom = Math.max(this.controls.minZoom * 1.01, fittedZoom * ORTHO_MAX_ZOOM_FACTOR)
      this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom, this.controls.minZoom, this.controls.maxZoom)
      this.camera.updateProjectionMatrix()
      return
    }

    if (!(this.camera instanceof THREE.PerspectiveCamera)) return

    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const baseDistance = fittedDistance && Number.isFinite(fittedDistance) && fittedDistance > 0
      ? fittedDistance
      : sphere.radius * PULLBACK
    if (!Number.isFinite(baseDistance) || baseDistance <= 0) return

    this.controls.minDistance = Math.max(0.01, baseDistance * PERSPECTIVE_MIN_DISTANCE_FACTOR)
    this.controls.maxDistance = Math.max(this.controls.minDistance * 1.01, baseDistance * PERSPECTIVE_MAX_DISTANCE_FACTOR)
  }

  fitToScene(scene: THREE.Object3D, animate = true, targetOverride?: THREE.Vector3): Promise<void> {
    const box = new THREE.Box3().setFromObject(scene)
    if (box.isEmpty()) return Promise.resolve()

    if (this.camera instanceof THREE.OrthographicCamera) {
      return this.fitOrthoToBoxPreserveView(box, animate, targetOverride)
    }

    if (!(this.camera instanceof THREE.PerspectiveCamera)) return Promise.resolve()

    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const target = targetOverride?.clone() ?? sphere.center
    const direction = new THREE.Vector3().subVectors(this.camera.position, this.getTarget()).normalize()
    const fov = THREE.MathUtils.degToRad(this.camera.fov)
    const aspect = this.camera.aspect || 1
    const distanceY = sphere.radius / Math.sin(fov / 2)
    const distanceX = sphere.radius / Math.sin(Math.atan(Math.tan(fov / 2) * aspect))
    const distance = Math.max(distanceX, distanceY) * PULLBACK
    this.applyZoomLimitsForBounds(box, undefined, distance)
    const position = target.clone().addScaledVector(direction, distance)
    return this.transitionToPose(position, this.camera.up.clone(), target, animate)
  }

  private fitOrthoToBoxPreserveView(
    box: THREE.Box3,
    animate: boolean,
    targetOverride?: THREE.Vector3,
  ): Promise<void> {
    this.cancelFitTransition()

    const camera = this.camera as THREE.OrthographicCamera
    const startTarget = this.getTarget()
    const endTarget = targetOverride?.clone() ?? box.getCenter(new THREE.Vector3())
    const direction = new THREE.Vector3().subVectors(camera.position, startTarget).normalize()
    const radius = Math.max(camera.position.distanceTo(startTarget), 0.01)
    const startPosition = camera.position.clone()
    const endPosition = endTarget.clone().addScaledVector(direction, radius)
    const startZoom = camera.zoom

    camera.position.copy(endPosition)
    camera.lookAt(endTarget)
    camera.updateMatrixWorld(true)

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          _boxCorner.set(x, y, z)
          camera.worldToLocal(_boxCorner)
          minX = Math.min(minX, _boxCorner.x)
          minY = Math.min(minY, _boxCorner.y)
          maxX = Math.max(maxX, _boxCorner.x)
          maxY = Math.max(maxY, _boxCorner.y)
        }
      }
    }

    const width = Math.max(Math.abs(minX), Math.abs(maxX), 1e-6) * 2
    const height = Math.max(Math.abs(minY), Math.abs(maxY), 1e-6) * 2
    const viewW = camera.right - camera.left
    const viewH = camera.top - camera.bottom
    const endZoom = Math.min(viewW / width, viewH / height) / PULLBACK

    camera.position.copy(startPosition)
    camera.lookAt(startTarget)
    camera.zoom = startZoom
    camera.updateProjectionMatrix()

    const finish = () => {
      camera.position.copy(endPosition)
      camera.lookAt(endTarget)
      camera.zoom = endZoom

      const sphere = box.getBoundingSphere(new THREE.Sphere())
      if (sphere.radius > 0) {
        const clipRange = sphere.radius * 10
        camera.near = -clipRange
        camera.far = clipRange
      }

      this.applyZoomLimitsForBounds(box, endZoom)

      camera.updateProjectionMatrix()
      this.orbit.syncToControls(endTarget, endZoom)
      this.invalidate()
      for (const cb of this.restCallbacks) cb()
    }

    if (!animate) {
      finish()
      return Promise.resolve()
    }

    const startTime = performance.now()
    return new Promise((resolve) => {
      this._fitTransitionResolve = resolve

      const tick = (now: number) => {
        const t = easeInOutCubic(Math.min(1, (now - startTime) / FIT_TRANSITION_MS))
        const target = startTarget.clone().lerp(endTarget, t)
        camera.position.lerpVectors(startPosition, endPosition, t)
        camera.lookAt(target)
        camera.zoom = THREE.MathUtils.lerp(startZoom, endZoom, t)
        camera.updateProjectionMatrix()
        this.invalidate()

        if (t < 1) {
          this._fitAnimationFrame = window.requestAnimationFrame(tick)
          return
        }

        this._fitAnimationFrame = null
        finish()
        this._fitTransitionResolve = null
        resolve()
      }

      this._fitAnimationFrame = window.requestAnimationFrame(tick)
    })
  }

  /**
   * Snap to nearest face, wait for transition, then fit to scene.
   * This is the F-key behavior.
   */
  async snapAndFit(scene: THREE.Object3D): Promise<void> {
    await this.snapToNearestFace(true)
    await this.fitToScene(scene, true)
  }

  frameHome(
    scene: THREE.Object3D,
    {
      animate = true,
      fitProjectedBounds = false,
      padding = HOME_FRAME_PADDING,
    }: { animate?: boolean; fitProjectedBounds?: boolean; padding?: number } = {},
  ): void {
    scene.updateWorldMatrix(true, true)
    const box = new THREE.Box3().setFromObject(scene)
    const center = box.getCenter(new THREE.Vector3())
    const dims = box.getSize(new THREE.Vector3())
    const maxDim = Math.max(dims.x, dims.y, dims.z)
    if (maxDim <= 0) return

    const preset = getViewPreset(defaultIsoViewId())
    this.camera.up.copy(preset.up)
    this.controls.updateCameraUp()

    if (this.camera instanceof THREE.OrthographicCamera) {
      const dist = maxDim * 3
      const viewW = this.camera.right - this.camera.left
      const viewH = this.camera.top - this.camera.bottom
      if (viewW <= 0 || viewH <= 0) return

      let targetZoom = Math.min(viewW, viewH) / (maxDim * padding)
      if (fitProjectedBounds) {
        _homeRight.crossVectors(preset.up, preset.direction).normalize()
        _homeUp.crossVectors(preset.direction, _homeRight).normalize()
        const projectedWidth = Math.max(
          Math.abs(_homeRight.x) * dims.x
            + Math.abs(_homeRight.y) * dims.y
            + Math.abs(_homeRight.z) * dims.z,
          1e-6,
        )
        const projectedHeight = Math.max(
          Math.abs(_homeUp.x) * dims.x
            + Math.abs(_homeUp.y) * dims.y
            + Math.abs(_homeUp.z) * dims.z,
          1e-6,
        )
        targetZoom = Math.min(viewW / projectedWidth, viewH / projectedHeight) / padding
      }
      this.applyZoomLimitsForBounds(box, targetZoom)

      const sphere = box.getBoundingSphere(new THREE.Sphere())
      if (sphere.radius > 0) {
        const clipRange = sphere.radius * 10
        this.camera.near = -clipRange
        this.camera.far = clipRange
        this.camera.updateProjectionMatrix()
      }

      void this.controls.setLookAt(
        center.x + dist * preset.direction.x,
        center.y + dist * preset.direction.y,
        center.z + dist * preset.direction.z,
        center.x, center.y, center.z,
        false,
      )
      if (animate) {
        void this.controls.zoomTo(targetZoom / PULLBACK, false)
        void this.controls.zoomTo(targetZoom, true)
      } else {
        void this.controls.zoomTo(targetZoom, false)
      }
      this.invalidate()
      return
    }

    if (!(this.camera instanceof THREE.PerspectiveCamera)) return

    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const fov = THREE.MathUtils.degToRad(this.camera.fov)
    const aspect = this.camera.aspect || 1
    const distanceY = sphere.radius / Math.sin(fov / 2)
    const distanceX = sphere.radius / Math.sin(Math.atan(Math.tan(fov / 2) * aspect))
    const dist = Math.max(distanceX, distanceY) * PULLBACK
    this.applyZoomLimitsForBounds(box, undefined, dist)
    this.camera.zoom = 1
    this.camera.updateProjectionMatrix()

    void this.controls.setLookAt(
      center.x + dist * preset.direction.x,
      center.y + dist * preset.direction.y,
      center.z + dist * preset.direction.z,
      center.x, center.y, center.z,
      false,
    )
    this.invalidate()
  }

  // --- Camera state ---

  getCameraState(): CameraState {
    const target = this.getTarget()
    const baseState = {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [target.x, target.y, target.z],
      up: [this.camera.up.x, this.camera.up.y, this.camera.up.z],
    } satisfies Pick<CameraState, 'position' | 'target' | 'up'>

    if (this.camera instanceof THREE.OrthographicCamera) {
      return {
        ...baseState,
        zoom: this.camera.zoom,
        projection: 'ortho',
      }
    }

    if (this.camera instanceof THREE.PerspectiveCamera) {
      return {
        ...baseState,
        zoom: this.camera.zoom,
        fov: this.camera.fov,
        projection: 'perspective',
      }
    }

    return {
      ...baseState,
      zoom: 1,
    }
  }

  setCameraState(state: CameraState, animate = true): void {
    const { position, target, zoom } = state

    if (state.up) {
      this.camera.up.set(state.up[0], state.up[1], state.up[2])
    }
    if (this.camera instanceof THREE.PerspectiveCamera && typeof state.fov === 'number') {
      this.camera.fov = state.fov
      this.camera.updateProjectionMatrix()
    }
    this.controls.updateCameraUp()
    this.controls.normalizeRotations()

    if (animate && typeof zoom === 'number') {
      void this.controls.setLookAt(
        position[0], position[1], position[2],
        target[0], target[1], target[2],
        false,
      )
      void this.controls.zoomTo(zoom / PULLBACK, false)
      void this.controls.zoomTo(zoom, true)
    } else {
      void this.controls.setLookAt(
        position[0], position[1], position[2],
        target[0], target[1], target[2],
        animate,
      )
      if (typeof zoom === 'number') {
        void this.controls.zoomTo(zoom, animate)
      }
    }
    this.invalidate()
  }

  async flyTo(position: THREE.Vector3, target: THREE.Vector3, animate = true): Promise<void> {
    preventRoll(this.camera, target)
    this.controls.updateCameraUp()
    this.controls.normalizeRotations()
    await this.controls.setLookAt(
      position.x, position.y, position.z,
      target.x, target.y, target.z,
      animate,
    )
    this.invalidate()
  }

  async flyToView(viewId: ViewId, target: THREE.Vector3, radius: number, animate = true): Promise<void> {
    const preset = getViewPreset(viewId)
    const safeRadius = Math.max(radius, 0.01)
    const position = target.clone().addScaledVector(preset.direction, safeRadius)

    await this.transitionToPose(position, preset.up, target, animate)
  }

  // --- Events ---

  onRest(callback: () => void): () => void {
    this.restCallbacks.push(callback)
    return () => {
      this.restCallbacks = this.restCallbacks.filter(cb => cb !== callback)
    }
  }

  /** Called by the R3F CameraControls onRest prop. */
  handleRest(): void {
    for (const cb of this.restCallbacks) cb()
  }

  // --- Accessors ---

  getTarget(): THREE.Vector3 {
    return this.controls.getTarget(new THREE.Vector3(), false)
  }

  getRadius(): number {
    const target = this.getTarget()
    return Math.max(this.camera.position.distanceTo(target), 0.01)
  }

  // --- Pin placement ---

  setPinPlacementActive(active: boolean): void {
    this._pinPlacementActive = active
    this.orbit.enabled = this._navigationEnabled && !active
  }

  // --- Gizmo integration ---

  /** Pause orbit during gizmo-initiated animations. */
  suspendOrbit(): void {
    this.orbit.enabled = false
    // The gizmo now owns the orbit and writes the camera directly via orbitByPointerDelta;
    // mark it active so camera-controls' per-frame update stays suppressed (otherwise it
    // fights the gizmo and the view rolls instead of rotating).
    this.orbit.beginExternalOrbit()
    this.onOrbitStart?.()
  }

  resumeOrbit(): void {
    this.orbit.endExternalOrbit()
    this.orbit.enabled = this._navigationEnabled && !this._pinPlacementActive
    this.onOrbitEnd?.()
  }

  /** After gizmo moves the camera, remove roll and sync orbit state. */
  syncFromCamera(referenceBasis?: CameraBasis | null): void {
    const target = referenceBasis?.target.clone() ?? this.getTarget()
    if (referenceBasis) {
      const radius = Math.max(this.camera.position.distanceTo(target), 0.01)
      const cameraDirection = nearestViewDirection(new THREE.Vector3().subVectors(this.camera.position, target))
      this.camera.position.copy(target).addScaledVector(cameraDirection, radius)

      const viewDir = cameraDirection.negate()
      this.camera.up.copy(nearestQuarterTurnUp(viewDir, referenceBasis.up, referenceBasis.right))
    } else {
      preventRoll(this.camera, target)
    }
    this.camera.lookAt(target)
    this.orbit.syncToControls(target)
  }

  orbitByPointerDelta(dx: number, dy: number): void {
    this.orbit.orbitByPointerDelta(dx, dy)
  }

  syncOrbitToControls(): void {
    this.orbit.syncToControls(this.getTarget())
  }

  captureCameraBasis(): CameraBasis {
    const target = this.getTarget()
    const viewDir = new THREE.Vector3().subVectors(target, this.camera.position).normalize()
    const up = this.camera.up.clone().normalize()
    const right = new THREE.Vector3().crossVectors(viewDir, up)

    if (right.lengthSq() < 1e-10) {
      const fallbackUp = new THREE.Vector3(0, 1, 0)
      right.crossVectors(viewDir, fallbackUp)
      if (right.lengthSq() < 1e-10) right.set(1, 0, 0)
    }

    return { target: target.clone(), up, right: right.normalize() }
  }

  /** Force a render frame (for use after external state changes). */
  requestFrame(): void {
    this.invalidate()
  }

  // --- Lifecycle ---

  dispose(): void {
    if (this._disposed) return
    this._disposed = true
    this.cancelViewTransition()
    this.cancelFitTransition()
    this.orbit.dispose()
    this.inputRouter?.dispose()
    this.restCallbacks = []
    if (this._origUpdate) {
      this.controls.update = this._origUpdate
      this._origUpdate = null
    }
  }
}

export type { CadNavigatorConfig, CameraState, ViewId }
