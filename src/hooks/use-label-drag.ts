import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { LabelOffset } from '@/types'

interface UseLabelDragOptions {
  containerRef: RefObject<HTMLElement | null>
  labelOffset: LabelOffset
  disabled?: boolean
  thresholdPx?: number
  onChange?: (offset: LabelOffset) => void
  onCommit?: (offset: LabelOffset) => void
  /** Optional unified-viewer boundary. Legacy callers omit it and keep pointercancel-as-end. */
  onStart?: () => void
  /** When present, pointer cancellation clears the gesture without committing. */
  onCancel?: () => void
  /** Changing an opt-in gesture identity cancels any in-flight drag and its stale listeners. */
  gestureKey?: string
}

interface DragState {
  gestureKey?: string
  pointerId: number
  startX: number
  startY: number
  startOffset: LabelOffset
  latestOffset: LabelOffset
  rect: DOMRect
  moved: boolean
  onChange?: (offset: LabelOffset) => void
  onCommit?: (offset: LabelOffset) => void
  onCancel?: () => void
}

export function useLabelDrag({
  containerRef,
  labelOffset,
  disabled = false,
  thresholdPx = 3,
  onChange,
  onCommit,
  onStart,
  onCancel,
  gestureKey,
}: UseLabelDragOptions) {
  const dragRef = useRef<DragState | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const suppressNextClickRef = useRef(false)
  const [draggingState, setDraggingState] = useState<{ key?: string; active: boolean }>({
    key: gestureKey,
    active: false,
  })

  const clearWindowListeners = useCallback(() => {
    cleanupRef.current?.()
    cleanupRef.current = null
  }, [])

  const clearActiveDrag = useCallback(() => {
    const drag = dragRef.current
    dragRef.current = null
    clearWindowListeners()
    drag?.onCancel?.()
    return drag
  }, [clearWindowListeners])

  const cancelActiveDrag = useCallback(() => {
    const drag = clearActiveDrag()
    setDraggingState({ key: drag?.gestureKey ?? gestureKey, active: false })
  }, [clearActiveDrag, gestureKey])

  useEffect(() => () => {
    dragRef.current = null
    clearWindowListeners()
  }, [clearWindowListeners])

  const previousGestureKeyRef = useRef(gestureKey)
  useEffect(() => {
    if (previousGestureKeyRef.current === gestureKey) return
    previousGestureKeyRef.current = gestureKey
    clearActiveDrag()
  }, [clearActiveDrag, gestureKey])

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (disabled) return
    if (gestureKey !== undefined && event.button !== 0) return

    const container = containerRef.current
    if (!container) return

    const rect = container.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    event.stopPropagation()
    // Tear down any listeners from a prior drag that never received pointerup
    // (e.g. an overlapping touch) so they can't leak or fire stale callbacks.
    clearWindowListeners()
    dragRef.current = {
      gestureKey,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffset: labelOffset,
      latestOffset: labelOffset,
      rect,
      moved: false,
      onChange,
      onCommit,
      onCancel,
    }
    suppressNextClickRef.current = false
    onStart?.()

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || moveEvent.pointerId !== drag.pointerId) return

      const deltaX = moveEvent.clientX - drag.startX
      const deltaY = moveEvent.clientY - drag.startY
      const movedPastThreshold = Math.hypot(deltaX, deltaY) >= thresholdPx
      if (!drag.moved && !movedPastThreshold) return

      drag.moved = true
      suppressNextClickRef.current = true
      setDraggingState({ key: drag.gestureKey, active: true })
      moveEvent.preventDefault()

      const nextOffset = {
        x: drag.startOffset.x + (deltaX / drag.rect.width) * 100,
        y: drag.startOffset.y + (deltaY / drag.rect.height) * 100,
      }
      drag.latestOffset = nextOffset
      drag.onChange?.(nextOffset)
    }

    const handlePointerUp = (upEvent: PointerEvent) => {
      const drag = dragRef.current
      if (drag && upEvent.pointerId !== drag.pointerId) return
      dragRef.current = null
      setDraggingState({ key: drag?.gestureKey, active: false })
      clearWindowListeners()

      if (drag?.moved) drag.onCommit?.(drag.latestOffset)
    }

    const handlePointerCancel = (cancelEvent: PointerEvent) => {
      const drag = dragRef.current
      if (drag && cancelEvent.pointerId !== drag.pointerId) return
      if (!drag?.onCancel) {
        handlePointerUp(cancelEvent)
        return
      }
      cancelActiveDrag()
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    cleanupRef.current = () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
    }
  }, [cancelActiveDrag, clearWindowListeners, containerRef, disabled, gestureKey, labelOffset, onCancel, onChange, onCommit, onStart, thresholdPx])

  const consumeClickSuppression = useCallback(() => {
    const shouldSuppress = suppressNextClickRef.current
    suppressNextClickRef.current = false
    return shouldSuppress
  }, [])

  return {
    handlePointerDown,
    consumeClickSuppression,
    isDragging: draggingState.active && draggingState.key === gestureKey,
  }
}
