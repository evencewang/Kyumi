// The viewer's open loop (card 4.1a; cap-cad-bundle-polling; open-cad-view-before-index design Decisions 2, 5 and 9):
// one file version, read until its model is on screen. It lived in lab-viewer-services.ts and moved here unchanged before
// "view first, index after" (plan §15) was added to it.

import type { CameraState, LoadRequest, Viewer } from '@kyumi-ai/cad-engine'

import { transientCadBundleError, type CadBundleRead } from '@/features/cad-bundle'

import { accessLostError, bundleStep, loadRequestFor } from './lab-viewer-services'
import { viewerStep, type ShownModel, type ViewerStep } from './lab-viewer-step'

/** How often a failed conversion is read again while the viewer is open (CC90). */
export const FAILED_RECHECK_MS = 60_000

/**
 * The quiet backoff between bundle reads while the server converts (R3-8A): 2, 3, 4, then every 5 seconds
 * (cap-cad-bundle-polling 3.2, D60's 3–5 s cap). The host's shared watch paces its own reads; this is the fallback
 * wait where no watch drives the loop, and the longest wait for the watch's next answer where one does.
 */
export function preparingDelayMs(attempt: number): number {
  return [2_000, 3_000, 4_000][attempt] ?? 5_000
}

interface BundleViewer {
  load(request: LoadRequest): Promise<void>
  showPreparing(): void
  /** The engine's view commands (attach-cad-index-after-view), which only an open with an on-screen port calls. */
  commands?: { model: Pick<Viewer['commands']['model'], 'attachIndex' | 'indexingFailed'> }
}

/**
 * What the loop reads and says of the screen (open-cad-view-before-index design Decision 2). The record is the host's
 * (its indexing store keeps it with the viewer), not the loop's: the host starts a new loop over the same model when
 * the file's name or the person's access changes, and that loop must find the view, and the unit it was loaded in,
 * as the last one left them.
 */
export interface BundleOnScreenPort {
  /** The model of this file version on screen: a view, with the unit it was loaded in, or a ready model; else null. */
  shown(): ShownModel | null
  /** The engine's camera while a view of this file version is on screen, also under a failed load's line; else null. */
  camera(): CameraState | null
  /** A view load is about to start: the unit its request carries, which the record takes at that bundle's `viewing`. */
  viewLoading(bundleId: string, units: LoadRequest['units']): void
  /**
   * The index is reported as failed, with Retry where the person may ask for one; or no longer (a Retry accepted, a
   * build running again, a new attach or load). `retry` settles when the Retry request has answered.
   */
  failed(flag: boolean, retry?: () => Promise<void>): void
}

/** A signed link without its signature: one stored object under every fresh link. */
function linkPath(url: string): string {
  const query = url.indexOf('?')
  return query < 0 ? url : url.slice(0, query)
}

/**
 * Opens one file version in the viewer and keeps it current until `signal` aborts (a file change, a close):
 * - converting on the server: Preparing, with a quiet re-read on the backoff until ready or failed (30.3A: the model
 *   appears by itself);
 * - ready: `load`;
 * - failed: `load` rejects with the marked error (CC65), with Retry for a writer: Retry queues a conversion (3.7),
 *   then Preparing again (CC71) and the re-reads carry on; a Retry refused shows the failed line again;
 * - a read that fails: its line through `load`; one that may answer later (no answer, 5xx) is read again on the
 *   backoff and the model loads when it does (the way back the 4.1a review asked for); a refusal (403, 404) stays, a
 *   lost access read as the yellow access line (`accessLostError`, 5.12), the re-read after a refused Retry too;
 * - after a Preparing answer, a read that may answer later keeps the spinner until the third failure in a row
 *   (cap-cad-bundle-polling D4), so a deploy's dropped reads draw no red line.
 * A late answer after the abort draws nothing.
 *
 * With the host's on-screen port (`onScreen`; open-cad-view-before-index design Decisions 2 and 5), `viewerStep` decides
 * each answer against the model on screen, and the list above still holds wherever no view is offered or shown:
 * - converting, with a view offered: the view loads as a model whose index is not ready (`LoadRequest.indexing`), in the
 *   answer's unit, and the reads carry on; a view that does not load is dropped quietly (Preparing again when nothing
 *   else is on screen) and not asked for again in this open;
 * - served, over that view: the index is attached to the model on screen when the answer says the view equals the final
 *   drawing and the unit is the view's; otherwise, and when the engine refuses the attach or it ends without `ready`,
 *   one full load in the camera on screen;
 * - failed, or that full load failed, over a view: the model stays, the engine and the port are told (once), and the
 *   answer is read again every minute or after Retry, which asks for a new conversion only when the build failed and
 *   never shows Preparing;
 * - a read that fails over a view: quiet when it may answer later; a refusal shows its line over the model, reports the
 *   index as failed and ends the loop.
 * The Preparing frame is never put over a view, and a view never replaces a ready model. The loop ends when a ready
 * model is on screen, where the list above ends it with no view on screen, or at the abort.
 */
export async function openBundle(viewer: BundleViewer, options: {
  fileName: string
  readBundle: (signal?: AbortSignal) => Promise<CadBundleRead>
  /**
   * The viewer's own direct read (cap-cad-bundle-polling D3): the re-read for a refused display link and the read after
   * a Retry, queued or refused, never a cached answer (which would hand back the link just refused, or the failed answer
   * the Retry replaced; after a refused Retry the server's answer decides the words, 5.12). `readBundle` by default.
   */
  readFresh?: (signal?: AbortSignal) => Promise<CadBundleRead>
  signal: AbortSignal
  /** A writer's Retry of a failed conversion; absent for a reader (no Retry, 29.4A). */
  retry?: (signal: AbortSignal) => Promise<void>
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  /**
   * Failures in a row after a Preparing answer that keep the spinner before the line shows (D4: the line at the third):
   * 2 by default. The host's shared watch has already retried its reads twice when it fails, so it passes 0.
   */
  quietFailures?: number
  fetchImpl?: typeof fetch
  /**
   * The camera the model opens in (card 5.11c; CC131, 2.56): every load this call makes carries it, the one after a
   * writer's Retry and a re-read included, so the model still opens where the person left it. A load over a view on
   * screen (`onScreen`) carries the engine's camera of that view instead, so the model does not jump.
   */
  camera?: CameraState | null
  /** The host's on-screen record and indexing state (design Decision 2); without it `view` is ignored, as before. */
  onScreen?: BundleOnScreenPort
}): Promise<void> {
  const wait = options.wait ?? waitFor
  const readFresh = options.readFresh ?? options.readBundle
  const quietFailures = options.quietFailures ?? 2
  const { signal } = options
  let waits = 0
  let preparingShown = false
  let readFailedShown = false
  // Failures in a row ridden out under the Preparing frame (D4).
  let failures = 0
  // The read after a Retry, queued or refused, is the viewer's own (`readFresh`) until one answers.
  let freshNext = false
  // The failed line shown, and its Retry's answer: one per line, so a line that is still failed is never redrawn.
  let failedShown = false
  let asked: Promise<'queued' | 'refused'> | null = null
  const port = options.onScreen ?? null
  const model = viewer.commands?.model ?? null
  // The failed-after-view state as this loop left the engine and the port (design Decision 5). Unknown while a view this
  // loop did not load is on screen (the open restarted over it): the first answer over it sets both.
  let indexFailed: boolean | null = port?.shown()?.kind === 'view' ? null : false
  // Whether that state's Retry asks for a new conversion (the build failed) or only reads again (a load failed).
  let convertOnRetry = false
  let indexAsked: Promise<'queued' | 'refused'> | null = null
  // Views that did not load in this open, by their link without its signature: not asked for again.
  const lostViews = new Set<string>()
  // A model that replaces a view opens in the camera on screen, the engine's own; any other load in the open's own.
  const request = (read: CadBundleRead | Error, extra: { retry?: () => Promise<void>; view?: boolean } = {}) => loadRequestFor({
    fileName: options.fileName, read, readBundle: readFresh, fetchImpl: options.fetchImpl,
    camera: port?.camera() ?? options.camera ?? null, ...extra,
  })
  const load = (read: CadBundleRead | Error, retry?: () => Promise<void>) => viewer.load(request(read, { retry }))
  /** Leaves the failed-after-view state: the port and the engine's wording return to waiting. */
  const leaveFailed = () => {
    if (indexFailed === false) return
    indexFailed = false
    indexAsked = null
    port?.failed(false)
    model?.indexingFailed(false)
  }
  /** Enters it, telling the engine once per entry: the model stays, and no failed line is loaded over it. */
  const enterFailed = () => {
    if (indexFailed === true) return
    indexFailed = true
    model?.indexingFailed()
  }
  /**
   * The failed-after-view state: reports the index as failed, with a writer's Retry, and waits for the minute or that
   * Retry; the loop then reads again and the table decides again.
   */
  const waitFailed = async (convert: boolean): Promise<void> => {
    enterFailed()
    convertOnRetry = convert
    if (!indexAsked) {
      let settle: (answer: 'queued' | 'refused') => void = () => {}
      indexAsked = new Promise((resolve) => { settle = resolve })
      const retry = options.retry
      port?.failed(true, retry ? async () => {
        // A Retry on a closed viewer, or on a file no longer shown, asks nothing.
        if (signal.aborted) return
        if (convertOnRetry) {
          try {
            await retry(signal)
          } catch (error) {
            if (signal.aborted) return
            // Refused or unanswered: the state stays, and the loop's own read decides what is said.
            settle('refused')
            throw error
          }
          if (signal.aborted) return
        }
        // Accepted, or nothing to convert: the state is left at once, before the next read answers.
        leaveFailed()
        settle('queued')
      } : undefined)
    }
    const child = new AbortController()
    const stop = () => child.abort()
    signal.addEventListener('abort', stop, { once: true })
    const answer = await Promise.race([
      wait(FAILED_RECHECK_MS, child.signal).then(() => 'recheck' as const),
      indexAsked,
    ])
    child.abort()
    signal.removeEventListener('abort', stop)
    if (signal.aborted || answer === 'recheck') return
    // The read after a Retry, queued or refused, is the viewer's own, as after the failed line's Retry.
    indexAsked = null
    freshNext = true
    if (answer === 'queued') waits = 0
  }
  while (!signal.aborted) {
    let read: CadBundleRead | Error
    try {
      read = await (freshNext ? readFresh : options.readBundle)(signal)
    } catch (error) {
      if (signal.aborted) return
      read = error instanceof Error ? error : new Error(String(error))
    }
    if (signal.aborted) return
    if (read instanceof Error && port?.shown()?.kind === 'view') {
      // Over a view (design Decision 2, failure 4): a read that may answer later draws nothing and is read again on the
      // backoff; a refusal shows its line over the model, reports the index as failed and ends the loop.
      if (transientCadBundleError(read) && !accessLostError(read)) {
        await wait(preparingDelayMs(waits), signal)
        waits += 1
        continue
      }
      await load(read)
      if (signal.aborted) return
      enterFailed()
      port.failed(true)
      return
    }
    if (read instanceof Error) {
      // D4: under the Preparing frame a read that may answer later stays quiet until the third failure in a row; a lost
      // access, and a failure before any answer, show at once.
      if (preparingShown && failures < quietFailures && transientCadBundleError(read) && !accessLostError(read)) {
        failures += 1
        await wait(preparingDelayMs(waits), signal)
        waits += 1
        continue
      }
      // A lost access always shows its words, even after an earlier failed read (5.12 review fix 1).
      if (!readFailedShown || accessLostError(read)) await load(read)
      readFailedShown = true
      preparingShown = false
      failedShown = false
      asked = null
      if (!transientCadBundleError(read)) return
      await wait(preparingDelayMs(waits), signal)
      waits += 1
      continue
    }
    failures = 0
    freshNext = false
    readFailedShown = false
    if (read.status !== 'failed') {
      failedShown = false
      asked = null
    }
    const shown = port?.shown() ?? null
    let step: ViewerStep = port ? viewerStep(read, shown) : bundleStep(read)
    // A view that did not load in this open is not asked for again: its answer is taken as one that offers none.
    if (step === 'view' && lostViews.has(linkPath(read.view?.url ?? ''))) step = viewerStep({ ...read, view: null }, shown)
    if (step === 'indexing-failed') {
      // The build failed after its view (design Decision 5): the model stays.
      await waitFailed(read.status === 'failed')
      continue
    }
    // Any other step leaves that state: a build running again, a new attach or load.
    leaveFailed()
    if (step === 'wait') {
      // The model on screen stays (a view while its index is made, or a ready model offered a view), and nothing is drawn.
      await wait(preparingDelayMs(waits), signal)
      waits += 1
      continue
    }
    if (step === 'view' && port) {
      const view = request(read, { view: true })
      port.viewLoading(view.bundleId, view.units)
      // The load takes the Preparing frame away.
      preparingShown = false
      await viewer.load(view)
      if (signal.aborted) return
      const now = port.shown()
      if (now?.kind !== 'view' || now.bundleId !== view.bundleId) {
        // The view did not load (failure 1): quiet, and never asked for again. With nothing else of this file on screen
        // the Preparing frame comes back; a model on screen stays under the engine's own line.
        lostViews.add(linkPath(read.view?.url ?? ''))
        if (!now) {
          viewer.showPreparing()
          preparingShown = true
        }
      }
      continue
    }
    if (step === 'attach' && port && model) {
      const full = request(read)
      try {
        await model.attachIndex({ bundleId: full.bundleId, fetch: full.fetch, deviation: full.deviation })
      } catch (error) {
        if (signal.aborted) return
        // Refused (an IndexMismatch) or not fetched: the full load below answers it.
        console.warn('The index was not attached to the model on screen; loading the full model.', error)
      }
      if (signal.aborted) return
      // The engine's `ready` says the index is attached, never the promise: an attach overtaken by another load
      // resolves with nothing.
      if (port.shown()?.kind === 'ready') return
    }
    if ((step === 'attach' || step === 'reload') && port) {
      // One full load in the camera on screen (C6).
      await load(read)
      if (signal.aborted) return
      if (port.shown()?.kind !== 'view') return
      // The view is still on screen (failure 3): the load failed. Nothing needs converting, so Retry only reads again.
      await waitFailed(false)
      continue
    }
    if (step === 'preparing') {
      if (!preparingShown) viewer.showPreparing()
      preparingShown = true
      await wait(preparingDelayMs(waits), signal)
      waits += 1
      continue
    }
    if (read.status !== 'failed') {
      await load(read)
      return
    }
    // Failed (CC65): the red line, with Retry for a writer (29.4A). Re-read every minute while the viewer is open, for
    // readers and writers alike, so a Retry made elsewhere shows by itself (CC90, 30.3A); a failed row that is not
    // stale is never queued by the read (D5), so the re-read starts nothing.
    if (!failedShown) {
      failedShown = true
      preparingShown = false
      let settle: (answer: 'queued' | 'refused') => void = () => {}
      asked = new Promise((resolve) => { settle = resolve })
      const retry = options.retry
      load(read, retry ? async () => {
        // A Retry on a closed viewer, or on a file no longer shown, asks nothing.
        if (signal.aborted) return
        try {
          await retry(signal)
        } catch (error) {
          if (signal.aborted) return
          // Refused or unanswered: the loop reads again and shows the failed line with Retry once more.
          settle('refused')
          throw error
        }
        if (signal.aborted) return
        viewer.showPreparing()
        settle('queued')
      } : undefined).catch((error: unknown) => {
        if (!signal.aborted) console.error(error)
      })
    }
    const child = new AbortController()
    const stop = () => child.abort()
    signal.addEventListener('abort', stop, { once: true })
    const answer = await Promise.race([
      wait(FAILED_RECHECK_MS, child.signal).then(() => 'recheck' as const),
      asked!,
    ])
    child.abort()
    signal.removeEventListener('abort', stop)
    if (signal.aborted) return
    if (answer === 'queued') {
      // CC71: the host has already called showPreparing.
      preparingShown = true
      failedShown = false
      asked = null
      waits = 0
      freshNext = true
    } else if (answer === 'refused') {
      failedShown = false
      asked = null
      // The read after a refused Retry decides the words (5.12): the viewer's own read, as before, so a lost access
      // shows at once rather than the watch's cached failed answer.
      freshNext = true
    }
  }
}

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}
