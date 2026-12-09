import * as THREE from 'three'
import type { CameraControls as CameraControlsImpl } from '@react-three/drei'

import { rollFreeUp } from './roll-policy'

const ORBIT_SPEED = 4.0
// Dragging the small gizmo cube feels sluggish at a 1:1 mapping vs. dragging the model,
// so external (gizmo) orbit input gets a slightly higher sensitivity. Model drag is unscaled.
export const EXTERNAL_ORBIT_SENSITIVITY = 1.25

const _qAzimuth = new THREE.Quaternion()
const _qElevation = new THREE.Quaternion()
const _axisX = new THREE.Vector3()
const _offset = new THREE.Vector3()
const _currentUp = new THREE.Vector3()
const _projectedUp = new THREE.Vector3()
const _viewDir = new THREE.Vector3()
const _worldY = new THREE.Vector3(0, 1, 0)

function projectUpToViewPlane(viewDir: THREE.Vector3, referenceUp: THREE.Vector3): THREE.Vector3 {
  _projectedUp.copy(referenceUp).addScaledVector(viewDir, -referenceUp.dot(viewDir))
  if (_projectedUp.lengthSq() < 1e-10) {
    return rollFreeUp(viewDir, referenceUp)
  }
  return _projectedUp.normalize()
}

export interface OrbitControllerConfig {
  camera: THREE.Camera
  domElement: HTMLElement
  controls: CameraControlsImpl
  invalidate: () => void
  onOrbitStart?: () => void
  onOrbitEnd?: () => void
}

/**
 * Quaternion-based orbit controller.
 *
 * Decomposes pointer drag into azimuth (around world Y) and elevation
 * (around camera-local X). Applies as two sequential quaternion rotations
 * per frame, rotating both the camera offset and camera.up continuously so the
 * current visible camera basis is always the start point for the next move.
 *
 * camera-controls is NEVER used for rotation. This controller captures
 * pointer events in the capture phase and stops propagation so
 * camera-controls doesn't see them.
 *
 * At drag end, syncs back to camera-controls via setLookAt + updateCameraUp
 * so pan/zoom/fit continue to work.
 */
export class OrbitController {
  private camera: THREE.Camera
  private domElement: HTMLElement
  private controls: CameraControlsImpl
  private invalidate: () => void
  private onOrbitStart?: () => void
  private onOrbitEnd?: () => void

  private activePointerId: number | null = null
  private lastPointerPos = { x: 0, y: 0 }
  private pendingOrbitDelta = { x: 0, y: 0 }
  private pendingOrbitFrameId: number | null = null
  private _disposed = false
  private _enabled = true
  private _externalOrbitActive = false
  private _orbitEventActive = false

  // Bound handlers for add/removeEventListener identity
  private _onPointerDown: (e: PointerEvent) => void
  private _onPointerMove: (e: PointerEvent) => void
  private _onPointerUp: (e: PointerEvent) => void
  private _onPointerCancel: (e: PointerEvent) => void
  private _onLostCapture: (e: PointerEvent) => void

  constructor(config: OrbitControllerConfig) {
    this.camera = config.camera
    this.domElement = config.domElement
    this.controls = config.controls
    this.invalidate = config.invalidate
    this.onOrbitStart = config.onOrbitStart
    this.onOrbitEnd = config.onOrbitEnd

    this._onPointerDown = this.handlePointerDown.bind(this)
    this._onPointerMove = this.handlePointerMove.bind(this)
    this._onPointerUp = this.handlePointerUp.bind(this)
    this._onPointerCancel = this.handlePointerUp.bind(this)
    this._onLostCapture = this.handleLostCapture.bind(this)

    this.domElement.addEventListener('pointerdown', this._onPointerDown, { capture: true })
    this.domElement.addEventListener('pointermove', this._onPointerMove, { capture: true })
    this.domElement.addEventListener('pointerup', this._onPointerUp, { capture: true })
    this.domElement.addEventListener('pointercancel', this._onPointerCancel, { capture: true })
    this.domElement.addEventListener('lostpointercapture', this._onLostCapture, { capture: true })
  }

  get enabled(): boolean { return this._enabled }
  set enabled(value: boolean) { this._enabled = value }

  get isDragging(): boolean { return this.activePointerId !== null || this._externalOrbitActive }

  /**
   * Marks an external controller (the viewport gizmo) as actively driving the orbit.
   * Reported through `isDragging` so CadNavigator's camera-controls update patch stays
   * suppressed for the duration - otherwise camera-controls keeps damping the camera back
   * toward its own spherical pose while we write the camera directly, and the view rolls.
   * Mirrors how a pointer drag on the canvas suppresses camera-controls.
   */
  beginExternalOrbit(): void { this._externalOrbitActive = true }
  endExternalOrbit(): void { this._externalOrbitActive = false }

  private beginOrbitEvent(): void {
    if (this._orbitEventActive) return
    this._orbitEventActive = true
    this.onOrbitStart?.()
  }

  private endOrbitEvent(): void {
    if (!this._orbitEventActive) return
    this._orbitEventActive = false
    this.onOrbitEnd?.()
  }

  orbitByPointerDelta(dx: number, dy: number): void {
    // Only the gizmo reaches orbit through here (the model drag calls queueOrbitDelta
    // directly), so the sensitivity bump applies to the cube alone.
    this.queueOrbitDelta(dx * EXTERNAL_ORBIT_SENSITIVITY, dy * EXTERNAL_ORBIT_SENSITIVITY)
  }

  private queueOrbitDelta(dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return
    this.pendingOrbitDelta.x += dx
    this.pendingOrbitDelta.y += dy
    if (this.pendingOrbitFrameId !== null) return

    this.pendingOrbitFrameId = window.requestAnimationFrame(() => {
      this.pendingOrbitFrameId = null
      this.flushPendingOrbit()
    })
  }

  private flushPendingOrbit(): void {
    if (this.pendingOrbitFrameId !== null) {
      window.cancelAnimationFrame(this.pendingOrbitFrameId)
      this.pendingOrbitFrameId = null
    }
    const dx = this.pendingOrbitDelta.x
    const dy = this.pendingOrbitDelta.y
    this.pendingOrbitDelta = { x: 0, y: 0 }
    if (dx === 0 && dy === 0) return

    const w = this.domElement.clientWidth
    const h = this.domElement.clientHeight
    if (w < 1 || h < 1) return

    const target = this.controls.getTarget(new THREE.Vector3(), false)
    this.applyOrbit(dx, dy, w, h, target)
  }

  private shouldHandleOrbit(e: PointerEvent): boolean {
    if (!this._enabled) return false

    if (e.pointerType === 'touch') {
      // Single-finger touch → orbit (we own touch orbit too)
      return e.isPrimary
    }

    // Left button: orbit (unless pin placement - handled by setPinPlacementActive)
    if (e.button === 0) return true

    // Middle button pans (camera-controls TRUCK via InputRouter), not orbit.

    return false
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.activePointerId !== null) return
    if (!this.shouldHandleOrbit(e)) return

    try {
      this.domElement.setPointerCapture(e.pointerId)
    } catch {
      return
    }

    this.activePointerId = e.pointerId
    this.lastPointerPos = { x: e.clientX, y: e.clientY }

    e.preventDefault()
    e.stopPropagation()
  }

  private handlePointerMove(e: PointerEvent): void {
    if (e.pointerId !== this.activePointerId) return

    const w = this.domElement.clientWidth
    const h = this.domElement.clientHeight
    if (w < 1 || h < 1) return

    const dx = e.clientX - this.lastPointerPos.x
    const dy = e.clientY - this.lastPointerPos.y
    this.lastPointerPos = { x: e.clientX, y: e.clientY }

    if (dx === 0 && dy === 0) return

    this.beginOrbitEvent()
    this.queueOrbitDelta(dx, dy)

    e.stopPropagation()
  }

  private applyOrbit(dx: number, dy: number, viewWidth: number, viewHeight: number, target: THREE.Vector3): void {
    const azimuthAngle = -(dx / viewWidth) * Math.PI * ORBIT_SPEED
    const elevationAngle = -(dy / viewHeight) * Math.PI * ORBIT_SPEED

    _offset.subVectors(this.camera.position, target)

    _currentUp.copy(this.camera.up)
    if (_currentUp.lengthSq() < 1e-10) {
      _currentUp.copy(_worldY)
    }
    _currentUp.normalize()

    // Azimuth: rotate around world Y
    _qAzimuth.setFromAxisAngle(_worldY, azimuthAngle)
    _offset.applyQuaternion(_qAzimuth)
    _currentUp.applyQuaternion(_qAzimuth).normalize()

    // Elevation: rotate around camera-local X
    _viewDir.copy(_offset).negate().normalize()
    _currentUp.copy(projectUpToViewPlane(_viewDir, _currentUp))
    _axisX.crossVectors(_viewDir, _currentUp)

    if (_axisX.lengthSq() > 1e-10) {
      _axisX.normalize()
      _qElevation.setFromAxisAngle(_axisX, elevationAngle)
      _offset.applyQuaternion(_qElevation)
      _currentUp.applyQuaternion(_qElevation).normalize()
    }

    this.camera.position.copy(target).add(_offset)
    _viewDir.subVectors(target, this.camera.position).normalize()
    this.camera.up.copy(projectUpToViewPlane(_viewDir, _currentUp))
    this.camera.lookAt(target)

    // Do NOT sync to camera-controls here. setLookAt converts to spherical
    // coordinates which degenerate at the poles (gimbal lock → seizure).
    // camera-controls.update() is skipped during orbit via CadNavigator's
    // monkey-patch, so it won't overwrite our position.

    this.invalidate()
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.pointerId !== this.activePointerId) return
    this.endDrag(e.pointerId)
  }

  private handleLostCapture(e: PointerEvent): void {
    if (e.pointerId !== this.activePointerId) return
    this.endDrag(e.pointerId)
  }

  private endDrag(pointerId: number): void {
    this.activePointerId = null
    this.flushPendingOrbit()

    if (this.domElement.hasPointerCapture(pointerId)) {
      try { this.domElement.releasePointerCapture(pointerId) } catch { /* noop */ }
    }

    try {
      this.syncToControls()
    } finally {
      this.endOrbitEvent()
    }
  }

  /**
   * Sync current camera position/orientation back to camera-controls
   * so its internal spherical state matches. Required for subsequent
   * pan, zoom, fitToBox, and camera state saves.
   */
  syncToControls(targetOverride?: THREE.Vector3, zoomOverride?: number): void {
    // The orbit interaction is concluding: let camera-controls resume so the sync below
    // (and the update(0) that flushes it) actually applies.
    this._externalOrbitActive = false
    this.flushPendingOrbit()
    const target = targetOverride?.clone() ?? this.controls.getTarget(new THREE.Vector3(), false)
    this.controls.updateCameraUp()
    void this.controls.setLookAt(
      this.camera.position.x, this.camera.position.y, this.camera.position.z,
      target.x, target.y, target.z,
      false,
    )
    if (typeof zoomOverride === 'number') {
      void this.controls.zoomTo(zoomOverride, false)
    }
    this.controls.update(0)
    this.invalidate()
  }

  dispose(): void {
    if (this._disposed) return
    this._disposed = true

    if (this.activePointerId !== null) {
      this.endDrag(this.activePointerId)
    }
    if (this.pendingOrbitFrameId !== null) {
      window.cancelAnimationFrame(this.pendingOrbitFrameId)
      this.pendingOrbitFrameId = null
    }
    this.pendingOrbitDelta = { x: 0, y: 0 }

    this.domElement.removeEventListener('pointerdown', this._onPointerDown, true)
    this.domElement.removeEventListener('pointermove', this._onPointerMove, true)
    this.domElement.removeEventListener('pointerup', this._onPointerUp, true)
    this.domElement.removeEventListener('pointercancel', this._onPointerCancel, true)
    this.domElement.removeEventListener('lostpointercapture', this._onLostCapture, true)
  }
}
