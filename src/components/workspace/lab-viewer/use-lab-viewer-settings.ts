import { useEffect, useMemo, useRef, useState } from 'react'
import type { Viewer } from '@kyumi-ai/cad-engine'

import {
  createSupabaseTransportAuthPort,
  runProjectEventStream,
  type CommandTransport,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import {
  createCadViewerSettingsService,
  loadCadViewerSettings,
  type CadViewerSettingsChange,
  type CadViewerSettingsService,
} from '@/features/cad-viewer-settings'
import {
  createCadOrientationService,
  isExpectedOrientationFailure,
  loadCadOrientation,
  type CadOrientationChange,
  type CadOrientationService,
} from '@/features/cad-orientation'
import { useOptionalOrganization } from '@/features/org-context'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * 49 7A L5 (round 47's words, approved as shown; 58.10 A): a settings save that failed. The value stays for this viewer
 * (the lab applied it already), only the save is lost. Said in red in the viewer's lane, as the app's other failures.
 */
export const SETTINGS_NOT_SAVED_LINE = 'Could not save your settings. They apply until you close this viewer.' // PK3 provisional

/**
 * The lab viewer's settings (card 4.2; 27.7A, R4-5A, 21.6B, D9): read once before the viewer is made, so its first
 * frame already has the person's mouse preset and the file's Display; then the settings service the viewer runs on
 * (`services.settings`). A change from another tab or browser reaches the open viewer quietly through
 * `commands.settings.apply` / `applyFile` (CC57) and is never saved back. The service goes with the host.
 *
 * `viewerRef` is the host's open viewer (made after `service` exists). The organisation stream's
 * `cad_viewer_settings.changed.v1` brings another browser's changes; same-browser tabs hear each other directly.
 *
 * view-cube-axes G2b (design.md 2): the file revision's orientation is read with the settings (the slot's prefetch), so
 * the first frame opens turned (`orientation`, the host's `LoadRequest.orientation` and `services.orientation`). The
 * stream's `cad_orientation.changed.v1` (another person, or this person in another tab) reaches the open viewer through
 * `commands.orientation.follow`, which turns it at rest and says who changed it.
 */
/**
 * Review fix 2: an orientation read or save that failed the way the viewer already shows (Up axis and Front greyed, or the
 * change turned back with its red line) is only logged; a fault (a malformed answer, a bug) is still reported.
 */
export function reportOrientationFailure(error: unknown): void {
  if (isExpectedOrientationFailure(error)) console.warn('Up and Front could not be read or saved.', error)
  else (globalThis.reportError ?? console.error)(error)
}

export function useLabViewerSettings({
  fileVersionId,
  userId,
  viewerRef,
  onScreenFileVersion,
  transport,
  enabled = true,
  onSaveError,
  onPersonApplied,
}: {
  fileVersionId: string
  userId: string | null
  viewerRef: { readonly current: Viewer | null }
  /**
   * Review fix 3 (C1): the file version of the model on screen (the host's, from the bundle each `model` event names), or
   * null before the first. A live change is followed only by that model; during a revision trip the old model stays on
   * screen until the next one is ready, and the next one opens with the service's orientation then.
   */
  onScreenFileVersion?: { readonly current: string | null }
  transport?: CommandTransport
  /** False when the host brings its own settings (the lab test page): nothing is read, nothing waits. */
  enabled?: boolean
  /**
   * A settings save failed, or a value could not be saved (5.12, 4.2's `onError`, 49 7A L5): the host says
   * `SETTINGS_NOT_SAVED_LINE`. Read at each failure. Every failure is still reported.
   */
  onSaveError?: (error: unknown) => void
  /**
   * A person change pushed from another tab or browser, once applied to the open viewer (5.13 review fix 2): the host
   * hears a Length change here, as it hears the lab's own save. Read at each push.
   */
  onPersonApplied?: (fields: CadViewerSettingsChange['fields']) => void
}): { service: CadViewerSettingsService | null; orientation: CadOrientationService | null } | null {
  const [made, setMade] = useState<{ service: CadViewerSettingsService; orientation: CadOrientationService } | null>(null)
  // The first file version only: the service is made once per host; a later file version is opened by the load.
  const firstFileVersion = useRef(fileVersionId)
  const saveFailed = useRef(onSaveError)
  useEffect(() => { saveFailed.current = onSaveError }, [onSaveError])
  const personApplied = useRef(onPersonApplied)
  useEffect(() => { personApplied.current = onPersonApplied }, [onPersonApplied])

  useEffect(() => {
    if (!enabled || !userId) return undefined
    const controller = new AbortController()
    let made: CadViewerSettingsService | null = null
    let orientation: CadOrientationService | null = null
    const follow = (change: CadOrientationChange) => {
      const viewer = viewerRef.current
      // Only the model of that file version follows: during a revision trip the service already holds the next file
      // version while the old model is still on screen, and the next model opens with the service's orientation (its load
      // carries it, and the host's `model` handler puts right one that changed while it loaded).
      if (!viewer || change.fileVersionId !== orientation?.fileVersionId) return
      if (onScreenFileVersion && onScreenFileVersion.current !== change.fileVersionId) return
      void viewer.commands.orientation?.follow(change.orientation, { byName: change.byName, ...(change.quiet ? { quiet: true } : {}) })
        ?.catch((error: unknown) => (globalThis.reportError ?? console.error)(error))
    }
    const apply = (change: CadViewerSettingsChange) => {
      const viewer = viewerRef.current
      if (!viewer) return
      if (change.scope !== 'person') {
        viewer.commands.settings.applyFile(change.fields)
        return
      }
      viewer.commands.settings.apply(change.fields)
      try { personApplied.current?.(change.fields) } catch (error) { (globalThis.reportError ?? console.error)(error) }
    }
    // The read the slot started with the viewer's code is taken when it is this person's and file's (D6).
    Promise.all([
      loadCadViewerSettings({ fileVersionId: firstFileVersion.current, signal: controller.signal, transport, userId }),
      loadCadOrientation({ fileVersionId: firstFileVersion.current, signal: controller.signal, transport, userId }),
    ]).then(
      ([load, orientationLoad]) => {
        if (controller.signal.aborted) return
        for (const error of load.errors) (globalThis.reportError ?? console.error)(error)
        if (orientationLoad.error) reportOrientationFailure(orientationLoad.error)
        orientation = createCadOrientationService({
          initial: orientationLoad, fileVersionId: firstFileVersion.current, userId, transport, onRemoteChange: follow,
          onError: reportOrientationFailure,
        })
        made = createCadViewerSettingsService({
          initial: load, userId, fileVersionId: firstFileVersion.current, transport, onRemoteChange: apply,
          onError: (error, detail) => {
            ;(globalThis.reportError ?? console.error)(error)
            if (!detail.save || controller.signal.aborted) return
            try { saveFailed.current?.(error) } catch (reason) { (globalThis.reportError ?? console.error)(reason) }
          },
        })
        setMade({ service: made, orientation })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) (globalThis.reportError ?? console.error)(error)
      },
    )
    return () => {
      controller.abort()
      made?.dispose()
      orientation?.dispose()
      setMade(null)
    }
  }, [enabled, onScreenFileVersion, transport, userId, viewerRef])

  // Another browser's changes, on the organisation stream every consumer in the page shares.
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null
  useEffect(() => {
    if (!made || !userId || !organizationId) return undefined
    const { service, orientation } = made
    const controller = new AbortController()
    const quiet = () => Promise.resolve()
    const both = (settings: Promise<void>, file: Promise<void>) => Promise.all([settings, file]).then(() => undefined)
    void runProjectEventStream({
      baseUrl: getBackendApiBaseUrl(),
      userId,
      auth,
      organizationId,
      signal: controller.signal,
      handlers: {
        // A subscriber that joins a running stream reconciles (the shared stream's rule; use-part-freshness.ts), so a
        // change made between the settings read and this subscription, or during a reconnect that did not resume, lands.
        onReady: (_cursor: string, meta?: { resumed: boolean }) => (meta?.resumed ? Promise.resolve()
          : both(service.reconcile(), orientation.reconcile())),
        onEvent: (event: DomainEventEnvelopeV1) => both(service.handleDomainEvent(event), orientation.handleDomainEvent(event)),
        onGap: (event: DomainEventEnvelopeV1) => both(service.handleDomainEvent(event), orientation.handleDomainEvent(event)),
        onResyncRequired: () => both(service.reconcile(), orientation.reconcile()),
        onAccessRevoked: quiet,
      },
    })
    return () => controller.abort()
  }, [auth, organizationId, made, userId])

  // The host's cue: null while the settings are on their way (the app waits for a signed-in person, so a session that
  // is still restoring never opens a viewer on the lab's defaults); `{service: null}` only when the host brings its own
  // settings (the lab test page, 4.8b), which then stand.
  const ready = useMemo(() => (enabled ? (made ? { service: made.service, orientation: made.orientation } : null)
    : { service: null, orientation: null }), [enabled, made])
  return ready
}
