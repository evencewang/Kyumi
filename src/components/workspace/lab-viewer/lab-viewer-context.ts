import { createContext, useContext } from 'react'
import type { CameraState, Viewer } from '@kyumi-ai/cad-engine'

import type { CommandTransport } from '@/features/_shared'
import type { CadIssueListRuntime, CadPinsRuntime } from '@/features/cad-viewer-pins'

import type { HostPins } from './host-pins'
import type { LabViewerIndexing } from './lab-viewer-indexing'

/**
 * The lab viewer's instance, told to the screen around the stage (card 4.4): the node viewer's takeover draws the
 * app's issue content into the viewer's side card slot (`slots.sideCardBody`) and sets its head through
 * `commands.sideCard.setHead` (32.3, 14.1). The host reports the instance once created and null once disposed.
 */
export const LabViewerReportContext = createContext<((viewer: Viewer | null) => void) | null>(null)

export function useLabViewerReport() {
  return useContext(LabViewerReportContext)
}

/**
 * The lab's mode word from `host.setMode` ("View", "Measure", "Place Pin", …), told to the screen around the stage
 * (card 4.1b): the header writes "Rev N · " + the word in its status spot (39 F1A, CC4, CC14).
 */
export const LabViewerModeWordContext = createContext<((word: string) => void) | null>(null)

/**
 * Whose pins the lab viewer shows (the pin wiring, card 5.11; D7): the file on show's project, node, revision and
 * draft, the signed-in person and whether they may write the file (31.8A), and the identity-bound transport the Issue
 * UI uses. The host asks once per file version it loads; null keeps the viewer's pins in memory only (a screen with no
 * server pins).
 */
export interface LabViewerPinScope {
  fileVersionId: string
  projectId: string
  organizationId: string
  actorId: string
  /** Write access to the file: a writer moves any open Issue's pin (31.8A). */
  canWrite: boolean
  /** The node's threads.write capability, separate from files.write and threads.comment. */
  canCreateIssue?: boolean
  partId: string | null
  releaseNodeId: string | null
  draftId: string | null
  revisionNumber: number | null
  /**
   * On a revision trip, the carried Issue's own revision node when it is not this file's (5.11b review fix 1; R189):
   * the pins and the list's pinned set also read it on this model.
   */
  issueReleaseNodeId?: string | null
  transport?: CommandTransport
}

/**
 * The screen around the stage and the lab viewer's pins (card 5.11): the host reads the scope of each file version it
 * loads and hands the screen its pins (the list, the draft, the pin actions) once created, null once disposed. Read
 * through a ref by the host, so a new object never remounts the viewer.
 */
export interface LabViewerPinsPort {
  scope(fileVersionId: string): LabViewerPinScope | null
  onPins(pins: HostPins | null): void
  /** Stand-ins for the pin and list routes (the lab test page's `?pins=app` server); the app's routes otherwise. */
  runtimes?: {
    pins(scope: LabViewerPinScope): CadPinsRuntime
    list(scope: LabViewerPinScope): CadIssueListRuntime
  }
}

export const LabViewerPinsContext = createContext<LabViewerPinsPort | null>(null)

export function useLabViewerPinsPort() {
  return useContext(LabViewerPinsContext)
}

/**
 * The viewer's indexing state, told to the screen around the stage (open-cad-view-before-index design Decision 4): the
 * host hands its indexing store once the viewer is made, as it hands its pins, and null once the viewer is disposed. The
 * screen reads it with `subscribe` and `snapshot()` (`useSyncExternalStore`): the file version the viewer is on, the
 * phase (`none`, `indexing`, `finishing`, `failed`), the server's numbers and, while failed, a writer's `retry`. Read
 * through a ref by the host, so a new callback never remounts the viewer.
 */
export const LabViewerIndexingContext = createContext<((indexing: LabViewerIndexing | null) => void) | null>(null)

export function useLabViewerIndexingReport() {
  return useContext(LabViewerIndexingContext)
}

/**
 * The camera across a revision trip (card 5.11c; CC131, PK9 A, 2.56): the screen around the stage reads the camera of
 * the model the person leaves, and names the camera the next model opens in. The host hands its reader once the
 * viewer is made (null once disposed), and asks `cameraFor` once each time the viewer moves to another file version
 * (never for its first model): null opens that model in the new-model camera (iso, fit). Read through a ref by the
 * host, so a new object never remounts the viewer.
 */
export interface LabViewerCameraPort {
  cameraFor(fileVersionId: string): CameraState | null
  /** `read(fileVersionId)`: that model's camera while it is the model on screen, else null (2.56's `camera.get()`). */
  onReader(read: ((fileVersionId: string) => CameraState | null) | null): void
}

export const LabViewerCameraContext = createContext<LabViewerCameraPort | null>(null)

export function useLabViewerCameraPort() {
  return useContext(LabViewerCameraContext)
}
