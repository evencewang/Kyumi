// Active time by key (OpenSpec changes add-product-analytics D4, refine-product-analytics D4).
// Framework-free and generic over one string key, which the caller builds (the surface and page):
// the clock, visibility, timers, input target and sender are injected, so tests drive it with fakes.
//
// Time counts while the page is visible and there was keyboard, pointer, wheel or touch input in
// the last IDLE_MS. Nothing ticks: each input is a timestamp write, and the time is added up only
// when it is settled (a key change, hiding, the flush timer, a reset or page hide).

export const IDLE_MS = 3 * 60 * 1000
export const FLUSH_MS = 5 * 60 * 1000

// Capture phase on window: the CAD viewer's orbit and measure controls stop propagation, and a
// bubbling listener would miss exactly the 3D viewer's input.
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart'] as const
const LISTENER_OPTIONS: AddEventListenerOptions = { capture: true, passive: true }

export interface ActiveTimeDeps<K extends string> {
  now: () => number
  isVisible: () => boolean
  onVisibilityChange: (listener: () => void) => () => void
  input: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>
  setInterval: (callback: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
  /** One call per key with at least a whole second; `unloading` when the page is going. */
  send: (key: K, seconds: number, unloading: boolean) => void
}

export interface ActiveTimeTracker<K extends string> {
  setKey: (key: K) => void
  /** Settle and send what has been counted (before an identity reset, for one). */
  flush: (unloading?: boolean) => void
  stop: () => void
}

export function createActiveTimeTracker<K extends string>(
  initialKey: K,
  deps: ActiveTimeDeps<K>,
): ActiveTimeTracker<K> {
  let key = initialKey
  let lastInputAt = Number.NEGATIVE_INFINITY
  let countedFrom = deps.now()
  let visible = deps.isVisible()
  const pending = new Map<K, number>()

  // Credit the current key with the active part of [countedFrom, now], then start again at now.
  function settle(now: number): void {
    if (visible) {
      const end = Math.min(now, lastInputAt + IDLE_MS)
      if (end > countedFrom) pending.set(key, (pending.get(key) ?? 0) + end - countedFrom)
    }
    countedFrom = now
  }

  function flush(unloading = false): void {
    settle(deps.now())
    for (const [counted, ms] of pending) {
      const seconds = Math.floor(ms / 1000)
      if (seconds < 1) continue
      pending.set(counted, ms - seconds * 1000)
      deps.send(counted, seconds, unloading)
    }
  }

  const onInput = () => {
    const now = deps.now()
    if (now - lastInputAt > IDLE_MS) settle(now) // back from idle: count from this input
    lastInputAt = now
  }

  const onVisibility = () => {
    const nowVisible = deps.isVisible()
    if (nowVisible === visible) return
    if (nowVisible) {
      visible = true
      countedFrom = deps.now() // time in another tab is never credited
    } else {
      settle(deps.now())
      visible = false
      flush(true) // the main flush: a closing tab hides first
    }
  }

  const onPageHide = () => flush(true)

  for (const type of INPUT_EVENTS) deps.input.addEventListener(type, onInput, LISTENER_OPTIONS)
  deps.input.addEventListener('pagehide', onPageHide)
  const stopVisibility = deps.onVisibilityChange(onVisibility)
  const timer = deps.setInterval(() => flush(false), FLUSH_MS)

  return {
    setKey(next) {
      if (next === key) return
      settle(deps.now())
      key = next
    },
    flush,
    stop() {
      flush(false)
      for (const type of INPUT_EVENTS) deps.input.removeEventListener(type, onInput, LISTENER_OPTIONS)
      deps.input.removeEventListener('pagehide', onPageHide)
      stopVisibility()
      deps.clearInterval(timer)
    },
  }
}
