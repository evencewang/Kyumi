import { useCallback, useEffect, useRef } from 'react'
import type { RefObject } from 'react'

import { ZOOM_STEP } from './browse-controller-support'
import type { MasterNodeTreeBrowseActions } from './browse-controller.types'

/*
 * The house wheel contract, copied from the two viewers that already ship it:
 *   - `src/hooks/use-drawing-gestures.ts` (2D viewer): the burst mode lock, the
 *     pinch factor `Math.exp(-deltaY * 0.03)`, and the pan sign — the camera
 *     translate moves against the delta.
 *   - `src/lib/cad-navigator/input-router.ts` (3D viewer): the mouse-notch
 *     test (line or page deltas, or a legacy 120-step delta) that separates a
 *     notched wheel from a trackpad's pixel scroll.
 * Feature slices do not import each other, so the heuristics are copied rather
 * than shared; the extraction into `features/_shared` is flagged for Evence.
 */

/** What one wheel burst is doing. The first event decides; the rest follow. */
type StageWheelMode = 'pinch' | 'notch' | 'pan'

/**
 * Idle gap after which a burst is finished and the mode lock is released. The
 * spec names 150ms; the two viewers hold their lock for 140.
 */
const WHEEL_GESTURE_RESET_MS = 150
/** The 2D viewer's pinch response: one exponential unit per 1/0.03 of delta. */
const PINCH_ZOOM_RATE = 0.03
/** Stage children that scroll on their own; a wheel over them is theirs. */
const SCROLLS_ITSELF = '.k-mnt-browse-list__menu, .k-mnt-revision-hopper, .k-mnt-stage-issues'

type WheelEventWithLegacyDelta = WheelEvent & {
  wheelDelta?: number
  wheelDeltaY?: number
}

function isDiscreteMouseWheel(event: WheelEvent): boolean {
  if (Math.abs(event.deltaX) > 0) return false

  // Discrete mouse wheels commonly expose legacy 120-step deltas even when
  // their modern deltaY is small enough to look like a trackpad scroll.
  const legacyDelta = (event as WheelEventWithLegacyDelta).wheelDeltaY
    ?? (event as WheelEventWithLegacyDelta).wheelDelta

  return typeof legacyDelta === 'number'
    && Math.abs(legacyDelta) >= 120
    && Math.abs(legacyDelta) % 120 === 0
}

/** The mode this event would start a burst in (spec stage-camera). */
function wheelMode(event: WheelEvent): StageWheelMode {
  // Browsers deliver a trackpad pinch as a ctrl (or meta) wheel event.
  if (event.ctrlKey || event.metaKey) return 'pinch'
  // Line and page deltas only come from mouse wheels; trackpads scroll in
  // pixels. A pixel-mode wheel that still carries a 120-step legacy delta is a
  // notched mouse too. Everything else is a two-finger scroll.
  if (event.deltaMode !== 0 || isDiscreteMouseWheel(event)) return 'notch'
  return 'pan'
}

/** A notch in or out: 1.2× the way the wheel turned. */
function notchFactor(deltaY: number): number {
  return deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP
}

/**
 * The stage's wheel and pinch (spec stage-camera): a notched mouse wheel and a
 * trackpad pinch zoom toward the pointer, a two-finger scroll pans, and the
 * page never scrolls under either. The listener is non-passive so every
 * handled event can be prevented.
 */
export function useMasterNodeTreeStageWheel({
  actions,
  stageRef,
}: {
  actions: Pick<MasterNodeTreeBrowseActions, 'panCameraBy' | 'zoomAbout'>
  stageRef: RefObject<HTMLElement | null>
}): void {
  const actionsRef = useRef(actions)
  const modeRef = useRef<StageWheelMode | null>(null)
  const resetTimerRef = useRef<number | null>(null)

  const handleWheel = useCallback((event: WheelEvent) => {
    const stage = stageRef.current
    if (!stage) return
    // An open list or revision menu scrolls its own rows: a wheel over it is
    // the menu's, not the camera's, the way the 2D viewer leaves its comment
    // popover alone.
    if (event.target instanceof Element && event.target.closest(SCROLLS_ITSELF)) return

    // The first event of a burst decides the mode and the rest of the burst
    // keeps it, so one physical gesture cannot flicker between pan and zoom.
    const mode = modeRef.current ?? wheelMode(event)
    modeRef.current = mode
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
    resetTimerRef.current = window.setTimeout(() => {
      modeRef.current = null
      resetTimerRef.current = null
    }, WHEEL_GESTURE_RESET_MS)

    event.preventDefault()
    if (mode === 'pan') {
      actionsRef.current.panCameraBy({ x: -event.deltaX, y: -event.deltaY })
      return
    }
    // A notch with no vertical travel (a horizontal line scroll) is no zoom.
    if (mode === 'notch' && event.deltaY === 0) return

    const bounds = stage.getBoundingClientRect()
    actionsRef.current.zoomAbout(
      mode === 'pinch' ? Math.exp(-event.deltaY * PINCH_ZOOM_RATE) : notchFactor(event.deltaY),
      { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
    )
  }, [stageRef])

  // Bound on every render against the element the ref holds now: the stage is
  // a plain ref object, and the occurrence-recovery and first-use screens each
  // swap the element it points at, which no dependency list would catch.
  useEffect(() => {
    actionsRef.current = actions
    const stage = stageRef.current
    if (!stage) return undefined
    stage.addEventListener('wheel', handleWheel, { passive: false })
    return () => stage.removeEventListener('wheel', handleWheel)
  })

  useEffect(() => () => {
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
    resetTimerRef.current = null
    modeRef.current = null
  }, [])
}
