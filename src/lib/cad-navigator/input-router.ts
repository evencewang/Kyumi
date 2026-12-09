import { CameraControlsImpl } from '@react-three/drei'

const { ACTION } = CameraControlsImpl
const TRACKPAD_ZOOM_SPEED_MULTIPLIER = 1.4
// Idle gap after which a wheel burst is considered finished and the locked
// pan/zoom mode is released. Matches the 2D viewer's wheel-gesture lock.
const WHEEL_GESTURE_RESET_MS = 140

type WheelGestureMode = 'pan' | 'zoom'

type WheelEventWithLegacyDelta = WheelEvent & {
  wheelDelta?: number
  wheelDeltaY?: number
}

function isDiscreteMouseWheel(event: WheelEvent): boolean {
  if (Math.abs(event.deltaX) > 0) return false

  // Discrete mouse wheels commonly expose legacy 120-step deltas even when
  // their modern deltaY is small enough to look like a trackpad scroll.
  // Treat those as zoom-only and keep the existing trackpad heuristics below.
  const legacyDelta = (event as WheelEventWithLegacyDelta).wheelDeltaY
    ?? (event as WheelEventWithLegacyDelta).wheelDelta

  return typeof legacyDelta === 'number'
    && Math.abs(legacyDelta) >= 120
    && Math.abs(legacyDelta) % 120 === 0
}

function isLikelyTrackpadScroll(event: WheelEvent): boolean {
  // Pinch-zoom is delivered as a ctrl/meta + wheel event (browser convention) → zoom.
  if (event.ctrlKey || event.metaKey) return false
  // Line/page deltas only come from mouse wheels; trackpads always scroll in pixels.
  if (event.deltaMode !== 0) return false
  // Classic notched mouse wheels expose 120-step legacy deltas → zoom. Everything
  // else left in pixel mode is a trackpad two-finger scroll → pan. The pan delta can
  // be a small *integer* (e.g. deltaY: -1), so we must NOT require a fractional
  // deltaY - that heuristic misread vertical trackpad pans as mouse-wheel zoom.
  if (isDiscreteMouseWheel(event)) return false
  return true
}

export interface InputRouterConfig {
  domElement: HTMLElement
  controls: CameraControlsImpl
}

/**
 * Routes input events to the correct handler.
 *
 * Orbit (left-drag, middle-drag, single-finger touch) is handled by
 * OrbitController via its own capture-phase listeners.
 *
 * This router configures camera-controls' dynamic action mapping for the
 * events camera-controls DOES handle: wheel, right-drag, two-finger.
 */
export class InputRouter {
  private domElement: HTMLElement
  private controls: CameraControlsImpl
  private baseDollySpeed: number

  // Locks a wheel burst to one mode so a single physical gesture can't flip
  // between pan and zoom mid-stream (the "panning also zooms" bug).
  private wheelGestureMode: WheelGestureMode | null = null
  private wheelGestureResetTimer: number | null = null

  private _onWheel: (e: WheelEvent) => void
  private _onPointerDown: (e: PointerEvent) => void
  private _onAuxClick: (e: MouseEvent) => void

  constructor(config: InputRouterConfig) {
    this.domElement = config.domElement
    this.controls = config.controls
    this.baseDollySpeed = config.controls.dollySpeed

    this._onWheel = this.handleWheel.bind(this)
    this._onPointerDown = this.handlePointerDown.bind(this)
    this._onAuxClick = this.handleAuxClick.bind(this)

    this.configureActions()

    this.domElement.addEventListener('wheel', this._onWheel, { capture: true, passive: true })
    this.domElement.addEventListener('pointerdown', this._onPointerDown, { capture: true })
    this.domElement.addEventListener('auxclick', this._onAuxClick)
  }

  /**
   * Configure camera-controls actions.
   * OrbitController owns all rotation, so rotation actions = NONE.
   */
  configureActions(): void {
    const A = ACTION
    this.controls.mouseButtons.left = A.NONE
    this.controls.mouseButtons.middle = A.NONE
    this.controls.mouseButtons.right = A.TRUCK
    this.controls.mouseButtons.wheel = A.ZOOM

    this.controls.touches.one = A.NONE
    this.controls.touches.two = A.TOUCH_ZOOM_TRUCK
    this.controls.touches.three = A.TOUCH_TRUCK
  }

  private handleWheel(event: WheelEvent): void {
    // The first event of a burst decides the mode (two-finger trackpad scroll →
    // pan, pinch / mouse wheel → zoom); the rest of the burst stays locked to it
    // until a short idle resets the lock. Blocks one gesture once the other is
    // registered, mirroring the 2D viewer.
    const mode = this.wheelGestureMode ?? (isLikelyTrackpadScroll(event) ? 'pan' : 'zoom')
    this.wheelGestureMode = mode

    if (this.wheelGestureResetTimer !== null) window.clearTimeout(this.wheelGestureResetTimer)
    this.wheelGestureResetTimer = window.setTimeout(() => {
      this.wheelGestureMode = null
      this.wheelGestureResetTimer = null
    }, WHEEL_GESTURE_RESET_MS)

    const isTrackpadZoom = event.ctrlKey || event.metaKey
    this.controls.dollySpeed = isTrackpadZoom
      ? this.baseDollySpeed * TRACKPAD_ZOOM_SPEED_MULTIPLIER
      : this.baseDollySpeed
    this.controls.mouseButtons.wheel = mode === 'pan' ? ACTION.TRUCK : ACTION.ZOOM
  }

  private handlePointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button === 1) {
      // Middle-drag pans (shift+middle dollies). Orbit lives on left-drag, so
      // OrbitController no longer claims the middle button.
      this.controls.mouseButtons.middle = event.shiftKey ? ACTION.ZOOM : ACTION.TRUCK
      event.preventDefault()
    }
  }

  private handleAuxClick(event: MouseEvent): void {
    if (event.button === 1) event.preventDefault()
  }

  dispose(): void {
    if (this.wheelGestureResetTimer !== null) {
      window.clearTimeout(this.wheelGestureResetTimer)
      this.wheelGestureResetTimer = null
    }
    this.domElement.removeEventListener('wheel', this._onWheel, true)
    this.domElement.removeEventListener('pointerdown', this._onPointerDown, true)
    this.domElement.removeEventListener('auxclick', this._onAuxClick)
  }
}
