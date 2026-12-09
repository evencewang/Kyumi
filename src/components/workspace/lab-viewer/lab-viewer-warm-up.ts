import type { Viewer } from '@kyumi-ai/cad-engine'

/** Bundles warmed in this page: one warm-up query per bundle per page. */
const warmed = new Set<string>()

/**
 * The warm-up query (open-importing-projects design D9; D59: a first measurement paid a 536 ms cold fetch of the
 * bundle's retained pack): once a model is on screen and the browser is idle, `warm` sends one background geometry
 * query for its bundle, so the query service holds the pack before the person measures. Once per bundle per page, and
 * only for a bundle whose read lists the `references` operation (measuring on). The answer and any error are ignored,
 * never retried and never shown. Only the signed-in viewer host calls this; its geometry service sends nothing without
 * a session.
 */
export function warmCadQueries(viewer: Pick<Viewer, 'on'>, options: {
  /** Whether the read of this bundle listed `references`. */
  measurable: (bundleId: string) => boolean
  warm: (bundleId: string) => Promise<unknown>
}): () => void {
  let stopped = false
  const stop = viewer.on('model', (event) => {
    if (event.state !== 'ready' || !event.bundleId) return
    const bundleId = event.bundleId
    if (warmed.has(bundleId) || !options.measurable(bundleId)) return
    warmed.add(bundleId)
    whenIdle(() => {
      // A viewer closed before the idle moment leaves the bundle for the next open.
      if (stopped) {
        warmed.delete(bundleId)
        return
      }
      try {
        options.warm(bundleId).catch(() => {})
      } catch {
        // Ignored, like the answer.
      }
    })
  })
  return () => {
    stopped = true
    stop()
  }
}

function whenIdle(fn: () => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: 2_000 })
  else setTimeout(fn, 1_000)
}
