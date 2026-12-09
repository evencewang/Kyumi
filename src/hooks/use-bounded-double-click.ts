import { useCallback, useEffect, useRef } from 'react'

const DEFAULT_DOUBLE_CLICK_DELAY_MS = 500
const DEFAULT_DOUBLE_CLICK_DISTANCE_PX = 8

interface ClickPoint {
  clientX: number
  clientY: number
}

interface PendingClick<TPayload> {
  payload: TPayload
  point: ClickPoint
  timestamp: number
}

interface BoundedDoubleClickOptions {
  delayMs?: number
  distancePx?: number
}

export function useBoundedDoubleClick<TPayload>(
  onDoubleClick: (payload: TPayload) => void,
  options: BoundedDoubleClickOptions = {},
) {
  const delayMs = options.delayMs ?? DEFAULT_DOUBLE_CLICK_DELAY_MS
  const distancePx = options.distancePx ?? DEFAULT_DOUBLE_CLICK_DISTANCE_PX
  const pendingClickRef = useRef<PendingClick<TPayload> | null>(null)
  const timeoutRef = useRef<number | null>(null)

  const reset = useCallback(() => {
    pendingClickRef.current = null
    if (timeoutRef.current) {
      window.clearTimeout(timeoutRef.current)
      timeoutRef.current = null
    }
  }, [])

  const registerClick = useCallback((payload: TPayload, point: ClickPoint) => {
    const previous = pendingClickRef.current
    const now = performance.now()

    if (previous) {
      const elapsed = now - previous.timestamp
      const distance = Math.hypot(
        point.clientX - previous.point.clientX,
        point.clientY - previous.point.clientY,
      )

      if (elapsed <= delayMs && distance <= distancePx) {
        const firstPayload = previous.payload
        reset()
        onDoubleClick(firstPayload)
        return true
      }
    }

    reset()
    pendingClickRef.current = { payload, point, timestamp: now }
    timeoutRef.current = window.setTimeout(reset, delayMs)
    return false
  }, [delayMs, distancePx, onDoubleClick, reset])

  useEffect(() => reset, [reset])

  return { registerClick, reset }
}
