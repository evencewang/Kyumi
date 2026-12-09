export type VisibilityState = 'visible' | 'hidden'

export interface VisibilityPort {
  state: () => VisibilityState
  subscribe: (listener: () => void) => () => void
}

/** Browser visibility with a permanently-visible fallback for SSR and tests. */
export const documentVisibilityPort: VisibilityPort = {
  state: () => (
    typeof document === 'undefined' || document.visibilityState !== 'hidden'
      ? 'visible'
      : 'hidden'
  ),
  subscribe: (listener) => {
    if (typeof document === 'undefined') return () => undefined
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
  },
}
