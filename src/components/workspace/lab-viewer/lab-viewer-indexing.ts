// The viewer host's indexing store (open-cad-view-before-index design Decisions 2 and 4; AUTHORING C6): one per viewer,
// made with the instance and released with it. It keeps what only the host knows of "view first, index after" (plan
// §15) and gives it to two readers:
// - the open loop (`openBundle`), through a port per open: the model of that file version on screen, a view (with the
//   unit it was loaded in) or a ready model, and the engine's camera of a view. The record lives here, with the viewer,
//   so it outlasts a restart of the open (the file renamed, the person's access changed);
// - the screen, through `subscribe` and `snapshot()`: one indexing state for the file version the viewer is on, from
//   `indexingState` (the `cad-bundle` slice), with Retry while it has failed. Row 32 draws it; the store has no words.

import type { CameraState, LoadRequest, Viewer } from '@kyumi-ai/cad-engine'

import {
  indexingState,
  type CadBundleIndexingPhase,
  type CadBundleIndexingState,
  type CadBundleRead,
} from '@/features/cad-bundle'

import type { BundleOnScreenPort } from './lab-viewer-open'
import type { ShownModel } from './lab-viewer-step'

/** What the screen reads of the viewer's indexing: a new object on every change, the same one between changes. */
export interface LabViewerIndexingSnapshot {
  /** The file version the viewer is on (the one it is opening or shows); null before its first open. */
  fileVersionId: string | null
  /**
   * `none`: no view of that file version is on screen (before the first view, a full load, a ready model). `indexing`:
   * its view is on screen and its index is being made. `finishing`: the index is made and is being attached, or the
   * full model loaded. `failed`: indexing failed, and the model stays.
   */
  phase: CadBundleIndexingPhase
  /** The parts whose index is made and the parts in all, the server's own; null when it sent no number. */
  done: number | null
  total: number | null
  /** The share of the index work done, from 0 to 1, never moving back within a `generation`; null for no number. */
  fraction: number | null
  /** The attempt the numbers belong to: a bar starts again when it changes. Null with no number. */
  generation: string | null
  /**
   * While `failed`, for a person who may write the file: asks for the index again. It settles when the request has
   * answered: resolved when a new conversion is queued (or nothing needed converting), and the state then reads
   * `indexing` with no number at once; rejected with the route's error when it is refused, the state staying `failed`.
   * Null in every other phase, and for a reader.
   */
  retry: (() => Promise<void>) | null
}

/** The store as the screen sees it (`useSyncExternalStore`). */
export interface LabViewerIndexing {
  subscribe(listener: () => void): () => void
  snapshot(): LabViewerIndexingSnapshot
}

export interface LabViewerIndexingStore extends LabViewerIndexing {
  /**
   * An open of `fileVersionId` starts: it becomes the file version the viewer is on, and the open loop gets its port.
   * The on-screen record is kept across opens; what the last open reported as failed is not (the new one decides
   * again), so call it once per open, never to look at the screen.
   */
  open(fileVersionId: string): BundleOnScreenPort
  /** One bundle read answered for `fileVersionId`; only the answers of the file version the viewer is on count. */
  answered(fileVersionId: string, read: CadBundleRead): void
  release(): void
}

const NOTHING: CadBundleIndexingState = indexingState(null, { viewing: false, failed: false }, null)

export function createLabViewerIndexing(viewer: Pick<Viewer, 'on' | 'commands'>, options: {
  /** The file version a bundle was read for (the host's bundle reads). */
  fileVersionFor(bundleId: string): string | null
  report?: (error: unknown) => void
}): LabViewerIndexingStore {
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const listeners = new Set<() => void>()
  // The model on screen and the file version it is of: the last `viewing` or `ready` heard. A `loading` or a `failed`
  // leaves it, as the engine leaves the model under a load; the Preparing frame clears it.
  let onScreen: { fileVersionId: string; shown: ShownModel } | null = null
  // The unit each view load was named with, by its bundle, until that view is on screen.
  const viewUnits = new Map<string, LoadRequest['units']>()
  let fileVersionId: string | null = null
  let answer: CadBundleRead | null = null
  let failed = false
  let loopRetry: (() => Promise<void>) | null = null
  let state = NOTHING
  let released = false
  // One function for the store's life, so a snapshot changes only when Retry comes or goes.
  const retry = async (): Promise<void> => { await loopRetry?.() }
  let snapshot: LabViewerIndexingSnapshot = { fileVersionId, ...state, retry: null }

  const publish = () => {
    const viewing = onScreen?.fileVersionId === fileVersionId && onScreen.shown.kind === 'view'
    state = indexingState(answer, { viewing, failed }, state)
    const next: LabViewerIndexingSnapshot = { fileVersionId, ...state, retry: state.phase === 'failed' && loopRetry ? retry : null }
    const keys = Object.keys(next) as Array<keyof LabViewerIndexingSnapshot>
    if (keys.every((key) => next[key] === snapshot[key])) return
    snapshot = next
    for (const listener of [...listeners]) {
      try { listener() } catch (error) { report(error) }
    }
  }

  let stop: (() => void) | null = null
  try {
    stop = viewer.on('model', (event) => {
      if (event.state === 'viewing' || event.state === 'ready') {
        const bundleId = event.bundleId ?? ''
        const of = bundleId ? options.fileVersionFor(bundleId) : null
        // A view's unit is the one named for its load. The view on screen heard again with no load named between keeps
        // the record's (a guard: the engine fires one `viewing` per load today, and none when it draws a view again).
        const before = onScreen?.shown
        const units = viewUnits.has(bundleId)
          ? viewUnits.get(bundleId)
          : before?.kind === 'view' && before.bundleId === bundleId ? before.units : undefined
        onScreen = !of ? null : {
          fileVersionId: of,
          shown: event.state === 'viewing'
            ? { kind: 'view', bundleId, units }
            : { kind: 'ready', bundleId },
        }
        if (event.state === 'viewing') viewUnits.delete(bundleId)
        publish()
      } else if (event.state === 'preparing') {
        onScreen = null
        publish()
      }
    })
  } catch (error) {
    report(error)
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    snapshot: () => snapshot,
    open(next) {
      if (next !== fileVersionId) {
        fileVersionId = next
        answer = null
        state = NOTHING
      }
      failed = false
      loopRetry = null
      if (!released) publish()
      const mine = () => (onScreen?.fileVersionId === next ? onScreen.shown : null)
      return {
        shown: mine,
        camera(): CameraState | null {
          if (released || mine()?.kind !== 'view') return null
          try {
            return viewer.commands.camera.get() ?? null
          } catch (error) {
            report(error)
            return null
          }
        },
        viewLoading(bundleId, units) { viewUnits.set(bundleId, units) },
        failed(flag, askAgain) {
          if (released || next !== fileVersionId) return
          failed = flag
          loopRetry = flag ? askAgain ?? null : null
          // The open left the failed state (a Retry accepted, a build running again, a new attach or load): a failed
          // answer it left behind is forgotten, so the state reads `indexing` with no number until the next answer.
          if (!flag && (answer?.status === 'failed' || answer?.status === 'unsupported')) answer = null
          publish()
        },
      }
    },
    answered(of, read) {
      if (released || of !== fileVersionId) return
      answer = read
      publish()
    },
    release() {
      if (released) return
      released = true
      try { stop?.() } catch (error) { report(error) }
      listeners.clear()
      viewUnits.clear()
      onScreen = null
      loopRetry = null
    },
  }
}
