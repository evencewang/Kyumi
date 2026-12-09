import type { CameraState, LoadRequest } from '@kyumi-ai/cad-engine'

import type { CadBundleRead } from '@/features/cad-bundle'

import { loadRequestFor } from './lab-viewer-services'

/**
 * The viewer's reload of a superseded model (cap-cad-bundle-polling design D5; plan §3 re-key rule 5, §4 item 5): a
 * measure refused because the model was superseded reads the bundle again and loads the newer one in its place, at
 * most once per superseded bundle and three times per file version in ten minutes, so a mixed-version rollout can never
 * loop reloads. Past the cap nothing new shows: the engine's own line for the refused measure stands (D63, the user's
 * steer). The guard is pure, its clock injected.
 */

export const RELOADS_PER_WINDOW = 3
export const RELOAD_WINDOW_MS = 10 * 60_000

export interface LabViewerReloadGuard {
  /** Whether a reload of `fileVersionId` away from `staleBundleId` may start now; an allowed one is counted. */
  allow(fileVersionId: string, staleBundleId: string): boolean
}

export function createLabViewerReloadGuard({
  now = () => Date.now(),
  limit = RELOADS_PER_WINDOW,
  windowMs = RELOAD_WINDOW_MS,
}: { now?: () => number; limit?: number; windowMs?: number } = {}): LabViewerReloadGuard {
  const reloaded = new Set<string>()
  const recent = new Map<string, number[]>()
  return {
    allow(fileVersionId, staleBundleId) {
      const key = `${fileVersionId}\n${staleBundleId}`
      if (reloaded.has(key)) return false
      const at = now()
      const times = (recent.get(fileVersionId) ?? []).filter((time) => at - time < windowMs)
      recent.set(fileVersionId, times)
      if (times.length >= limit) return false
      reloaded.add(key)
      times.push(at)
      return true
    },
  }
}

/** The open of the file version the viewer is on, as the host keeps it. */
export interface LabViewerOpen {
  fileVersionId: string
  signal: AbortSignal
  /** A read of the bundle now: the shared watch's, joining one in flight, or a stand-in's. */
  reread(signal: AbortSignal): Promise<CadBundleRead>
  /** The viewer's own queueing read, for a refused display link. */
  readFresh(signal?: AbortSignal): Promise<CadBundleRead>
}

/**
 * The reload, given by its superseded bundle id: the measuring service's `onSuperseded`, and the reload
 * carry-kept-measurements-forward's `onBehind` asks for (row 3), with the bundle on screen.
 */
export function createLabViewerReload(ports: {
  open(): LabViewerOpen | null
  /** The file version a bundle was read for. */
  fileVersionFor(bundleId: string): string | null
  /** Loads into the viewer: the engine keeps the model on screen until the camera rests, then swaps the new one in. */
  load(request: LoadRequest): Promise<void> | undefined
  fileName(): string
  /** The camera of that file version's model on screen, so the newer model opens where the person is. */
  camera(fileVersionId: string): CameraState | null
  guard?: LabViewerReloadGuard
}): (staleBundleId: string) => void {
  const guard = ports.guard ?? createLabViewerReloadGuard()
  return (staleBundleId) => {
    const open = ports.open()
    const target = ports.fileVersionFor(staleBundleId)
    // Only a model of the file version the viewer is on, while its open runs.
    if (!open || open.signal.aborted || target !== open.fileVersionId) return
    if (!guard.allow(target, staleBundleId)) return
    open.reread(open.signal).then((answer) => {
      // The same bundle again, or nothing to show: nothing loads.
      if (open.signal.aborted || !answer.display || !answer.bundleDigest || answer.bundleDigest === staleBundleId) return
      return ports.load(loadRequestFor({
        fileName: ports.fileName(), read: answer, readBundle: open.readFresh, camera: ports.camera(target),
      }))
    }).catch((error: unknown) => {
      if (!open.signal.aborted) console.error(error)
    })
  }
}
