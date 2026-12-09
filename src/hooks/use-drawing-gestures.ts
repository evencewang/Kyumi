import { useCallback, useEffect, useRef, useState } from 'react'

interface UseDrawingGesturesOptions {
  zoom: number
  setZoom: (fn: (prev: number) => number) => void
  panX?: number
  panY?: number
  setPan: (fn: (prev: { x: number; y: number }) => { x: number; y: number }) => void
  leftDragPan?: boolean
  minZoom?: number
  maxZoom?: number
}

const isInsideCommentPopover = (target: EventTarget | null) => {
  const element = target as HTMLElement | null
  return !!element?.closest('[data-kyumi-popover="true"]')
}

type WheelGestureMode = 'pinch' | 'pan'

/**
 * P0 2D CAD gesture contract:
 * - Wheel / trackpad pinch zooms toward the cursor within stable bounds.
 * - Two-finger trackpad scroll pans the sheet.
 * - Middle mouse drag or Space+left-drag pans without placing annotations.
 */
export function useDrawingGestures({
  zoom,
  setZoom,
  panX = 0,
  panY = 0,
  setPan,
  leftDragPan = false,
  minZoom = 25,
  maxZoom = 300,
}: UseDrawingGesturesOptions) {
  // Callback ref: listeners get attached when the element actually mounts,
  // even if the consumer conditionally renders the container after the hook
  // runs. A plain useRef would be null during early-return loading states and
  // the effect would never re-fire.
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const containerRef = useCallback((node: HTMLDivElement | null) => {
    setContainer(node)
  }, [])

  const zoomRef = useRef(zoom)
  const panRef = useRef({ x: panX, y: panY })
  const lastPinchDistRef = useRef<number | null>(null)
  const wheelGestureModeRef = useRef<WheelGestureMode | null>(null)
  const wheelGestureResetTimerRef = useRef<number | null>(null)
  const pointerInsideRef = useRef(false)
  const spacePressedRef = useRef(false)
  const panDragRef = useRef<{
    pointerId: number
    lastX: number
    lastY: number
    moved: boolean
  } | null>(null)
  const suppressNextClickRef = useRef(false)

  useEffect(() => {
    zoomRef.current = zoom
    panRef.current = { x: panX, y: panY }
  }, [zoom, panX, panY])

  const clampZoom = useCallback(
    (value: number) => Math.round(Math.max(minZoom, Math.min(maxZoom, value))),
    [maxZoom, minZoom],
  )

  const setPanValue = useCallback(
    (nextPan: { x: number; y: number }) => {
      panRef.current = nextPan
      setPan(() => nextPan)
    },
    [setPan],
  )

  const zoomTowardPoint = useCallback(
    (clientX: number, clientY: number, nextZoomValue: number) => {
      if (!container) return

      const previousZoom = zoomRef.current
      const nextZoom = clampZoom(nextZoomValue)
      if (nextZoom === previousZoom) return

      const rect = container.getBoundingClientRect()
      const focalX = clientX - rect.left - rect.width / 2
      const focalY = clientY - rect.top - rect.height / 2
      const ratio = nextZoom / previousZoom
      const currentPan = panRef.current
      const nextPan = {
        x: focalX - (focalX - currentPan.x) * ratio,
        y: focalY - (focalY - currentPan.y) * ratio,
      }

      zoomRef.current = nextZoom
      setZoom(() => nextZoom)
      setPanValue(nextPan)
    },
    [clampZoom, container, setPanValue, setZoom],
  )

  const handleWheel = useCallback(
    (e: WheelEvent) => {
      if (isInsideCommentPopover(e.target)) return

      // Browser trackpad pinch gestures are delivered as ctrl+wheel events.
      // Lock each wheel burst to one mode so the same physical gesture cannot
      // flicker between zoom and pan.
      const gestureMode = wheelGestureModeRef.current ?? (e.ctrlKey ? 'pinch' : 'pan')
      wheelGestureModeRef.current = gestureMode
      if (wheelGestureResetTimerRef.current !== null) {
        window.clearTimeout(wheelGestureResetTimerRef.current)
      }
      wheelGestureResetTimerRef.current = window.setTimeout(() => {
        wheelGestureModeRef.current = null
        wheelGestureResetTimerRef.current = null
      }, 140)

      if (gestureMode === 'pinch') {
        e.preventDefault()
        const factor = Math.exp(-e.deltaY * 0.03)
        zoomTowardPoint(e.clientX, e.clientY, zoomRef.current * factor)
        return
      }

      // Non-pinch wheel/trackpad input is always pan-only. This avoids vertical
      // two-finger scroll bursts being misclassified as mouse-wheel zoom.
      e.preventDefault()
      setPanValue({
        x: panRef.current.x - e.deltaX,
        y: panRef.current.y - e.deltaY,
      })
    },
    [setPanValue, zoomTowardPoint]
  )

  // Touch events for mobile pinch-to-zoom
  const handleTouchMove = useCallback(
    (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        lastPinchDistRef.current = null
        return
      }

      e.preventDefault()
      const dx = e.touches[0].clientX - e.touches[1].clientX
      const dy = e.touches[0].clientY - e.touches[1].clientY
      const dist = Math.sqrt(dx * dx + dy * dy)
      const centerX = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const centerY = (e.touches[0].clientY + e.touches[1].clientY) / 2

      if (lastPinchDistRef.current !== null && lastPinchDistRef.current > 0) {
        zoomTowardPoint(centerX, centerY, zoomRef.current * (dist / lastPinchDistRef.current))
      }

      lastPinchDistRef.current = dist
    },
    [zoomTowardPoint]
  )

  const handleTouchEnd = useCallback(() => {
    lastPinchDistRef.current = null
  }, [])

  useEffect(() => {
    if (!container) return

    const isEditableTarget = (target: EventTarget | null) => {
      const element = target as HTMLElement | null
      return !!element?.closest('input, textarea, select, button, [contenteditable="true"]')
    }

    const startPan = (event: PointerEvent) => {
      if (isInsideCommentPopover(event.target)) return

      const isMiddlePan = event.pointerType === 'mouse' && event.button === 1
      const isSpacePan = event.button === 0 && spacePressedRef.current
      const isLeftDragPan = event.button === 0 && leftDragPan
      if ((!isMiddlePan && !isSpacePan && !isLeftDragPan) || isEditableTarget(event.target)) return

      event.preventDefault()
      event.stopPropagation()
      panDragRef.current = {
        pointerId: event.pointerId,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
      }
      container.style.cursor = 'grabbing'
      try {
        container.setPointerCapture(event.pointerId)
      } catch {
        // Pointer capture can fail if the event target is detached mid-gesture.
      }
    }

    const movePan = (event: PointerEvent) => {
      const drag = panDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return

      event.preventDefault()
      event.stopPropagation()
      const dx = event.clientX - drag.lastX
      const dy = event.clientY - drag.lastY
      if (dx !== 0 || dy !== 0) {
        drag.moved = drag.moved || Math.hypot(dx, dy) > 2
        drag.lastX = event.clientX
        drag.lastY = event.clientY
        setPanValue({ x: panRef.current.x + dx, y: panRef.current.y + dy })
      }
    }

    const endPan = (event: PointerEvent) => {
      const drag = panDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return

      suppressNextClickRef.current = drag.moved
      if (drag.moved) {
        window.setTimeout(() => {
          suppressNextClickRef.current = false
        }, 0)
      }
      panDragRef.current = null
      container.style.cursor = spacePressedRef.current ? 'grab' : ''
      try {
        container.releasePointerCapture(event.pointerId)
      } catch {
        // Ignore browsers that release capture automatically.
      }
    }

    const suppressClickAfterPan = (event: MouseEvent) => {
      if (!suppressNextClickRef.current) return
      event.preventDefault()
      event.stopPropagation()
      suppressNextClickRef.current = false
    }

    const preventMiddleAuxClick = (event: MouseEvent) => {
      if (event.button !== 1) return
      event.preventDefault()
    }

    const markPointerInside = () => {
      pointerInsideRef.current = true
      if (!panDragRef.current && spacePressedRef.current) container.style.cursor = 'grab'
    }

    const markPointerOutside = () => {
      pointerInsideRef.current = false
      if (!panDragRef.current && spacePressedRef.current) container.style.cursor = ''
    }

    container.addEventListener('pointerenter', markPointerInside)
    container.addEventListener('pointerleave', markPointerOutside)
    container.addEventListener('pointerdown', startPan, true)
    container.addEventListener('pointermove', movePan, true)
    container.addEventListener('pointerup', endPan, true)
    container.addEventListener('pointercancel', endPan, true)
    container.addEventListener('click', suppressClickAfterPan, true)
    container.addEventListener('auxclick', preventMiddleAuxClick)

    return () => {
      container.removeEventListener('pointerdown', startPan, true)
      container.removeEventListener('pointerenter', markPointerInside)
      container.removeEventListener('pointerleave', markPointerOutside)
      container.removeEventListener('pointermove', movePan, true)
      container.removeEventListener('pointerup', endPan, true)
      container.removeEventListener('pointercancel', endPan, true)
      container.removeEventListener('click', suppressClickAfterPan, true)
      container.removeEventListener('auxclick', preventMiddleAuxClick)
      panDragRef.current = null
      pointerInsideRef.current = false
      suppressNextClickRef.current = false
      container.style.cursor = ''
    }
  }, [container, leftDragPan, setPanValue])

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      const element = target as HTMLElement | null
      return !!element?.closest('input, textarea, select, button, [contenteditable="true"]')
    }

    const hasDrawingFocus = () => {
      if (!container) return false
      const activeElement = document.activeElement
      return pointerInsideRef.current || (!!activeElement && container.contains(activeElement))
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || isEditableTarget(event.target)) return
      if (!hasDrawingFocus()) return
      spacePressedRef.current = true
      if (container && !panDragRef.current) container.style.cursor = 'grab'
      event.preventDefault()
    }

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return
      spacePressedRef.current = false
      if (container && !panDragRef.current) container.style.cursor = ''
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      spacePressedRef.current = false
    }
  }, [container])

  useEffect(() => {
    if (!container) return

    // Use passive: false so we can preventDefault on wheel events
    container.addEventListener('wheel', handleWheel, { passive: false })
    container.addEventListener('touchmove', handleTouchMove, { passive: false })
    container.addEventListener('touchend', handleTouchEnd)

    return () => {
      container.removeEventListener('wheel', handleWheel)
      container.removeEventListener('touchmove', handleTouchMove)
      container.removeEventListener('touchend', handleTouchEnd)
      if (wheelGestureResetTimerRef.current !== null) {
        window.clearTimeout(wheelGestureResetTimerRef.current)
        wheelGestureResetTimerRef.current = null
      }
      wheelGestureModeRef.current = null
    }
  }, [container, handleWheel, handleTouchMove, handleTouchEnd])

  return { containerRef, container }
}
