import type { Viewer } from '@kyumi-ai/cad-engine'

import { cadOpenFor, type CadOpenTracker } from '@/features/_shared'

/**
 * The display, decode and first-frame marks of a CAD open (open-importing-projects design D7), from the engine's
 * `model` events, on the open's tracker (the slot's `requested`, the host's readiness marks; cap-cad-bundle-polling D8):
 * - `displayFetched`: the `loading` event whose `loadedBytes` reach `totalBytes`; where the answer carries no byte
 *   counts (no Content-Length, or a content encoding), the display download's `responseEnd` from the browser's
 *   resource timing (`watchCadDisplayFetch`);
 * - `decoded`: `ready`, so the interval from `displayFetched` is decode plus scene build (the public event carries no
 *   decode time);
 * - `firstFrame`: a frame after `ready`, then a task, so that frame has been painted.
 * Each is recorded once per open (the tracker's rule), so a reload of the same model marks nothing again.
 *
 * A view counts as the model on screen (open-cad-view-before-index design Decision 7): the first of `viewing` and `ready`
 * marks `decoded` and `firstFrame`, with `view: true` in their detail for a view, so the open's first frame is the
 * picture's. The `ready` that follows a `viewing` in the same open marks `indexAttached`, with `fullLoad: true` when a
 * load ran between them (the full load that stands in for an attach).
 */
export function trackCadOpenMarks(viewer: Pick<Viewer, 'on'>, options: {
  /** The file version being loaded: a `loading` event names no bundle. */
  loadingFileVersion: () => string | null
  /** The file version a bundle was read for. */
  fileVersionFor: (bundleId: string) => string | null
}): () => void {
  let stopped = false
  // The open whose view is on screen, and whether a load is running over it.
  let viewed: { open: CadOpenTracker; loading: boolean } | null = null
  const stop = viewer.on('model', (event) => {
    if (event.state === 'loading') {
      if (viewed) viewed.loading = true
      const { loadedBytes, totalBytes } = event
      if (!totalBytes || loadedBytes !== totalBytes) return
      const fileVersionId = options.loadingFileVersion()
      if (fileVersionId) cadOpenFor(fileVersionId)?.mark('displayFetched')
      return
    }
    if (event.state === 'failed') {
      // A load that failed over the view left it as it was.
      if (viewed) viewed.loading = false
      return
    }
    if (event.state !== 'ready' && event.state !== 'viewing') {
      viewed = null
      return
    }
    const view = event.state === 'viewing'
    const fileVersionId = (event.bundleId ? options.fileVersionFor(event.bundleId) : null) ?? options.loadingFileVersion()
    const open = fileVersionId ? cadOpenFor(fileVersionId) : null
    const before = viewed
    viewed = view && open ? { open, loading: false } : null
    if (!open) return
    if (!view && before?.open === open) open.mark('indexAttached', before.loading ? { detail: { fullLoad: true } } : {})
    if (open.times.decoded !== undefined) return
    // No byte counts: the download's entry, if the observer has not handed it over yet.
    if (open.times.displayFetched === undefined) markFetched(resourceEntries())
    const detail = view ? { detail: { view: true } } : {}
    open.mark('decoded', detail)
    afterNextPaint(() => {
      if (!stopped) open.mark('firstFrame', detail)
    })
  })
  return () => {
    stopped = true
    stop()
  }
}

/** Runs `fn` in a task after the next frame: the frame drawn after `ready` has been painted by then. */
function afterNextPaint(fn: () => void): void {
  const task = () => { setTimeout(fn, 0) }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(task)
  else setTimeout(task, 16)
}

/** Display link paths (a fresh link signs the same object, so no query) and the file version whose open waits. */
const watchedDisplays = new Map<string, string>()
let resourceObserver: PerformanceObserver | null = null

function displayPath(url: string): string | null {
  try {
    const parsed = new URL(url, globalThis.location?.href)
    return parsed.origin + parsed.pathname
  } catch {
    return null
  }
}

function resourceEntries(): PerformanceEntryList {
  try {
    return globalThis.performance?.getEntriesByType?.('resource') ?? []
  } catch {
    return []
  }
}

function markFetched(entries: PerformanceEntryList): void {
  for (const entry of entries) {
    const path = displayPath(entry.name)
    const fileVersionId = path ? watchedDisplays.get(path) : undefined
    const open: CadOpenTracker | null = fileVersionId ? cadOpenFor(fileVersionId) : null
    const fetchedAt = (entry as PerformanceResourceTiming).responseEnd
    const requested = open?.times.requested
    // A download from before this open (an earlier open of the same model) is not this open's.
    if (!open || requested === undefined || !(fetchedAt >= requested)) continue
    open.mark('displayFetched', { at: fetchedAt })
  }
}

/**
 * The display link a ready read answered with, for its open: when the download completes, its resource timing entry
 * marks `displayFetched` unless the engine's byte counts marked it first. One observer for the page, started with the
 * first link; it sees an entry even when the resource timing buffer is full (W3C Performance Timeline). The view link of
 * a viewable answer is watched the same way: the open's first download is the one marked.
 */
export function watchCadDisplayFetch(fileVersionId: string, url: string): void {
  const path = displayPath(url)
  if (!path) return
  watchedDisplays.set(path, fileVersionId)
  if (resourceObserver || typeof PerformanceObserver !== 'function') return
  try {
    resourceObserver = new PerformanceObserver((list) => markFetched(list.getEntries()))
    resourceObserver.observe({ type: 'resource', buffered: true })
  } catch {
    resourceObserver = null
  }
}
