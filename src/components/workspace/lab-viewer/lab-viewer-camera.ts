// The camera of the model on screen (card 5.11c; CC131, 2.56): which file version's model the viewer shows, and its
// camera through the package's `commands.camera.get()`, so the screen can bring a person back to the view they left
// on rev M. One per viewer, made with the instance and released with it.

import type { CameraState, Viewer } from '@kyumi-ai/cad-engine'

export interface LabViewerCameraReader {
  /** The camera of `fileVersionId`'s model while it is the model on screen; null otherwise, or when the read fails. */
  read(fileVersionId: string): CameraState | null
  /** The file version whose model is on screen (its `ready` or `viewing` heard), or null. */
  shown(): string | null
  release(): void
}

/**
 * The model on screen is the last one whose `ready` was heard: a `loading` over it keeps it on screen (E2A), so its
 * camera is still the one read; Preparing and a failed load show no model (`get()` answers null then too, 2.56 fix 1).
 * A view (`viewing`: the model drawn while its index is still made, open-cad-view-before-index design Decision 3) is a
 * model on screen too, so a revision trip that leaves one keeps its camera for the way back.
 */
export function createLabViewerCameraReader(viewer: Pick<Viewer, 'on' | 'commands'>, options: {
  fileVersionFor(bundleId: string): string | null
  report?: (error: unknown) => void
}): LabViewerCameraReader {
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  let onScreen: string | null = null
  let released = false
  let stop: (() => void) | null = null
  try {
    stop = viewer.on('model', (event) => {
      if (event.state === 'ready' || event.state === 'viewing') onScreen = event.bundleId ? options.fileVersionFor(event.bundleId) : null
      else if (event.state === 'preparing' || event.state === 'failed') onScreen = null
    })
  } catch (error) {
    report(error)
  }
  return {
    read(fileVersionId) {
      if (released || !fileVersionId || onScreen !== fileVersionId) return null
      try {
        return viewer.commands.camera.get() ?? null
      } catch (error) {
        report(error)
        return null
      }
    },
    shown: () => (released ? null : onScreen),
    release() {
      if (released) return
      released = true
      onScreen = null
      try { stop?.() } catch (error) { report(error) }
    },
  }
}
