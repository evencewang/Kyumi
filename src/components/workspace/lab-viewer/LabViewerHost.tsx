// The lab viewer on the node viewer (card 4.1a; 24.1B, 15.2A, 25.9A, CC15): the lab's own module, mounted by
// `createViewer` into the stage's 3D host. This file is the lazy chunk: WorkspaceViewerStage imports it with
// `lazy()`, so the module and its stylesheet load only when a model is shown. One three.js copy, the app's: the
// engine's Vite plugin (packages/cad-engine) takes three-cad-viewer's inlined copy out, so the console shows no
// "Multiple instances of Three.js" warning.

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { QueryClientContext } from '@tanstack/react-query'
import { useParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  createViewer,
  renderIssueList,
  renderToast,
  withLabDefaults,
  type CameraState,
  type LoadRequest,
  type PartialViewerServices,
  type Viewer,
} from '@kyumi-ai/cad-engine'
import '@kyumi-ai/cad-engine/cad-engine.css'
import '@kyumi-ai/cad-engine/cad-engine-additions.css'
// Restyle A (32.4, card 4.9): the lab's markup drawn with the app's buttons, menus, tabs, fields and switches, on the
// lab's colour values; raised one class (`.kcv.kcv`) and imported after the module sheet so it wins over the scoped lab
// rules as on the boards (CC44). Dark follows the app's `.dark` (14.4) and draws the checked tick dark (CC8, X3).
import '@kyumi-ai/cad-engine/restyle-a.css'

import { cadOpenFor, useOptionalProjectPermissionContext, type CommandTransport } from '@/features/_shared'
import {
  readCadBundle,
  retryCadBundle,
  viewerCadBundleReads,
  type CadBundleRead,
  type CadBundleWatchAnswer,
} from '@/features/cad-bundle'
import { isExpectedOrientationFailure } from '@/features/cad-orientation'
import { createCadGeometryService } from '@/features/cad-viewer-geometry'
import { createViewerToasts, registerViewerToasts } from '@/features/cad-viewer-toasts'
import { labTestRequested, publishLabTestHandle } from '@/features/lab-test'
import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { ConfirmContext } from '@/hooks/use-confirm'
import { useProfile } from '@/hooks/use-profile'

import { CAD_VIEWER_FILE_DEFAULTS } from '@/features/cad-viewer-settings'
import { createHostAnnotations, type HostAnnotations } from './host-annotations'
import { createHostMeasurements, type HostMeasurements } from './host-measurements'
import { createHostPins, type HostPins } from './host-pins'
import { createLabViewerCameraReader, type LabViewerCameraReader } from './lab-viewer-camera'
import { createMemberNames } from './member-names'
import {
  LabViewerModeWordContext,
  useLabViewerCameraPort,
  useLabViewerIndexingReport,
  useLabViewerPinsPort,
  useLabViewerReport,
} from './lab-viewer-context'
import { createLabViewerIndexing, type LabViewerIndexing, type LabViewerIndexingStore } from './lab-viewer-indexing'
import { LabViewerIndexingStrip } from './lab-viewer-indexing-strip'
import { openBundle } from './lab-viewer-open'
import { trackCadOpenMarks, watchCadDisplayFetch } from './lab-viewer-open-marks'
import { createLabViewerReload, type LabViewerOpen } from './lab-viewer-reload-guard'
import { GDT_DISCARD_QUESTION, hostServices, loadUnitsFor, overService } from './lab-viewer-services'
import { offeredView } from './lab-viewer-step'
import { useLabViewerPresence } from './use-lab-viewer-presence'
import { warmCadQueries } from './lab-viewer-warm-up'
import { reportOrientationFailure, SETTINGS_NOT_SAVED_LINE, useLabViewerSettings } from './use-lab-viewer-settings'

export interface LabViewerHostProps {
  /** The model's file version: the bundle read's key (design D5). */
  fileVersionId: string
  /** The file's name, the model's name until the display says its own. */
  fileName: string
  /**
   * Stand-in for the bundle read (tests, the lab test page): the host then loops on it with the fallback backoff,
   * outside the shared readiness watch. The app passes none: its reads go through the watch (cap-cad-bundle-polling D3).
   */
  readBundle?: (fileVersionId: string, signal?: AbortSignal) => Promise<CadBundleRead>
  /** Stand-in transport for the app's bundle reads and the shared watch (tests). */
  bundleTransport?: CommandTransport
  /** Stand-in for the Retry route (tests); the app's otherwise. */
  retryBundle?: (fileVersionId: string, signal?: AbortSignal) => Promise<void>
  /** Whether this person may Retry a failed conversion; files.write in the project by default (3.7, CC24, 29.4A). */
  canRetry?: boolean
  /**
   * The lab test page's stand-ins (card 4.8b, CC82 a): services over the host's own, member by member. Read once per
   * mount, like the test flag. The app passes none.
   */
  serviceOverrides?: PartialViewerServices
  /** The lab test page: the instance once mounted, null before it is disposed. The app passes none. */
  onViewer?: (viewer: Viewer | null) => void
  /** Stand-in for the settings API (tests); the app's otherwise (card 4.2). */
  settingsTransport?: CommandTransport
  /**
   * The viewer's Close and Back guard (7.3b, PK12 A): while a GD&T bar is open they ask "Discard this change?" first.
   * The host that draws Close passes its registry (the takeover's `registerBeforeLeave`).
   */
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  /** Kept and hidden under 2D (4.6, C10, 39 F4A): the viewer takes no keys. */
  hidden?: boolean
}

/** The settings service, telling `onLength` after a save that changes Settings' Length (5.13). */
function withLengthWatch<T extends { patch(fields: { units?: unknown }): void }>(service: T, onLength: () => void): T {
  return {
    ...service,
    patch: (fields: Parameters<T['patch']>[0]) => {
      service.patch(fields)
      if (fields && 'units' in fields) onLength()
    },
  }
}

export default function LabViewerHost({
  fileVersionId, fileName, readBundle: standInRead, bundleTransport, retryBundle = retryCadBundle, canRetry,
  serviceOverrides, onViewer,
  settingsTransport,
  registerBeforeLeave,
  hidden = false,
}: LabViewerHostProps) {
  const permissions = useOptionalProjectPermissionContext()
  const writer = canRetry ?? Boolean(permissions?.can('files.write'))
  // Card 01a (KYU-275): the viewer reads the edit right live (host.canEdit), so a permission that arrives later counts.
  const writerRef = useRef(writer)
  writerRef.current = writer
  const rootRef = useRef<HTMLDivElement>(null)
  const [viewer, setViewer] = useState<Viewer | null>(null)
  const { user } = useAuth()
  const { profile } = useProfile()
  // The raiser is read when a pin is placed, so it follows the signed-in person without a remount.
  const raiser = useRef({ id: '', name: '' })
  raiser.current = {
    id: user?.id ?? '',
    name: profile?.full_name?.trim() || user?.email?.split('@')[0] || '',
  }
  const test = labTestRequested()
  // Kept measurements and History on the server, per file version (6.3b); one per viewer, like the instance.
  const measurements = useRef<HostMeasurements | null>(null)
  // GD&T and the other annotations on the server, per file version (7.3b); one per viewer, like the instance.
  const annotations = useRef<HostAnnotations | null>(null)
  const routeProjectId = useParams().projectId ?? ''
  const activeOrganizationId = useOptionalOrganization()?.activeOrganizationId ?? ''
  const projectId = useRef(routeProjectId)
  projectId.current = routeProjectId
  const organizationId = useRef(activeOrganizationId)
  organizationId.current = activeOrganizationId
  // The app's page-wide confirm, when the page has one (PK12 A); the test page and tests may have none.
  const confirmFn = useContext(ConfirmContext)
  const confirm = useRef(confirmFn)
  confirm.current = confirmFn
  // What unsaved work the viewer holds (the lab's `dirty` event), for Close and Back.
  const dirtyKind = useRef<string | null>(null)
  const overrides = useRef(serviceOverrides)
  const heard = useRef(onViewer)
  useEffect(() => { heard.current = onViewer }, [onViewer])
  // The screen around the stage hears the instance (4.4); read through a ref so a new callback never remounts it.
  const report = useLabViewerReport()
  const reportRef = useRef(report)
  reportRef.current = report
  // Whose pins the viewer shows (5.11): the screen around the stage says, per file version; read through a ref.
  const pinsPort = useLabViewerPinsPort()
  const pinsPortRef = useRef(pinsPort)
  pinsPortRef.current = pinsPort
  const pins = useRef<HostPins | null>(null)
  // The camera across a revision trip (5.11c; CC131, 2.56): the screen reads the camera of the model it leaves, and
  // names the camera the next file version opens in; read through a ref.
  const cameraPort = useLabViewerCameraPort()
  const cameraPortRef = useRef(cameraPort)
  cameraPortRef.current = cameraPort
  const cameraReader = useRef<LabViewerCameraReader | null>(null)
  // The viewer's indexing store (open-cad-view-before-index design Decision 4): the model on screen for the open loop,
  // and one indexing state for the screen around the stage, which hears the store through its context; read through a
  // ref. One per viewer, like the instance.
  const indexing = useRef<LabViewerIndexingStore | null>(null)
  const indexingReport = useLabViewerIndexingReport()
  const indexingReportRef = useRef(indexingReport)
  indexingReportRef.current = indexingReport
  // The indexing strip (show-cad-indexing-progress design Decision 1; AUTHORING C6): the viewer's status strip slot,
  // above its navigation pill, and the store the strip reads, held with the viewer. A viewer with no such slot has no strip.
  const [strip, setStrip] = useState<{ slot: HTMLElement; indexing: LabViewerIndexing } | null>(null)
  // The camera the file version being loaded opens in, asked once when the viewer moved to it; kept until its model is
  // on screen, so a load started again for the same file (a re-run, a Retry) still opens there.
  const switchCamera = useRef<{ fileVersionId: string; camera: CameraState } | null>(null)
  const fileNameRef = useRef(fileName)
  fileNameRef.current = fileName
  // The mode word goes to the header (4.1b); the package calls host.setMode (2.8a).
  const onModeWord = useContext(LabViewerModeWordContext)
  const modeWordRef = useRef(onModeWord)
  modeWordRef.current = onModeWord
  // The file version shown, for the measuring service fixed at creation (6.2): the viewer loads the next model in place.
  const shownFileVersion = useRef<string | null>(null)
  // The file version each bundle was read for: a measure goes to the model it was made on, which stays on screen while
  // the next one loads or after it fails (6.2 review fix 2).
  const bundleFileVersions = useRef(new Map<string, string>())
  // The bundles whose read listed the `references` operation: the warm-up query asks only for those (open-importing-
  // projects D9).
  const measurableBundles = useRef(new Set<string>())
  // Card 4.2: the person's and the file's settings, read before the viewer is made (27.7A); the viewer waits for them.
  // The lab test page brings its own settings stand-in (4.8b): then nothing is read and nothing waits.
  const viewerRef = useRef<Viewer | null>(null)
  // L5 (5.12; 49 7A, 4.2's `onError`): a failed settings save is said by the open viewer's toasts, set with them.
  const settingsNotSaved = useRef<(() => void) | null>(null)
  // A Length change pushed from another tab or browser (5.13 review fix 2): the "Raised from" line reads again, as for
  // the lab's own save. Set with the viewer, read at each push.
  const lengthPushed = useRef<(() => void) | null>(null)
  // Each file version's own length unit (its STEP header, `loadUnitsFor`), which the lab shows where the person has set
  // no Length (L46): another revision's callout is named in it too (5.13 review fix 3).
  const fileUnits = useRef(new Map<string, LoadRequest['units']>())
  // The open of the file version shown, for the reload of a superseded model (cap-cad-bundle-polling D5).
  const currentOpen = useRef<LabViewerOpen | null>(null)
  // The bundle the server serves now, for a kept list tagged with another bundle than the one on screen
  // (carry-kept-measurements-forward D5): one fresh read that queues nothing and is never held (no `wait`), never the
  // watch's cached answer, which may still name the model on screen. Read through a ref. Its bundle counts as served only
  // on an answer that links a display: a viewable answer names its view's bundle (open-cad-view-before-index Decision 1).
  const servedRead = (fileVersionId: string, signal: AbortSignal) => (standInRead
    ? standInRead(fileVersionId, signal)
    : readCadBundle(fileVersionId, signal, bundleTransport, { queue: false }))
  const readServed = useRef(servedRead)
  readServed.current = servedRead
  // Review fix 3 (C1): the file version of the model on screen (set by the `model` handler below); a live orientation
  // change is followed only by that model.
  const onScreenFileVersion = useRef<string | null>(null)
  const settings = useLabViewerSettings({
    fileVersionId, userId: user?.id ?? null, viewerRef, onScreenFileVersion, transport: settingsTransport, enabled: !overrides.current?.settings,
    onSaveError: () => settingsNotSaved.current?.(),
    onPersonApplied: (fields) => { if ('units' in fields) lengthPushed.current?.() },
  })
  const hiddenRef = useRef(hidden)
  hiddenRef.current = hidden

  // One instance per open viewer, disposed when the viewer closes (25.9A read by R2-4A); the next model loads into it.
  // StrictMode's second mount disposes the first cleanly. A layout effect, so `dispose()` runs while the box is still
  // in the page: React removes a closed viewer's DOM before it runs passive cleanups, and the library's orbit controls
  // take their document key listener off through the canvas's root node, which a detached canvas no longer reaches
  // (measured: one listener and the whole model left behind per close).
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root || !settings) return
    // App toasts drop into the viewer's toast lane (5.8; 40.1A to 40.6A), drawn by the package's `renderToast` (2.26);
    // the app's own toast wherever there is no lane.
    const toasts = createViewerToasts({
      // Parked under 2D (4.6) the viewer shows no toasts: the app's own take them.
      lane: () => (hiddenRef.current ? null : viewerRef.current?.slots.toastLane ?? null),
      render: renderToast,
      fallback: ({ text, type, actions, duration }) => {
        const action = actions?.[0]
        const options = {
          ...(action ? { action: { label: action.label, onClick: () => action.run() } } : {}),
          ...(duration ? { duration } : {}),
        }
        if (type === 'error') toast.error(text, options)
        else if (type === 'warning') toast.warning(text, options)
        else if (type === 'success') toast.success(text, options)
        else toast(text, options)
      },
    })
    // The app's toast calls go through this viewer's lane while it is open and shown (CC102, `appToast`).
    const unregisterToasts = registerViewerToasts(toasts)
    // L5 (5.12): "Could not save your settings. …" in red in the lane (a failure, 39 M3B), one at a time: a newer failure
    // takes the last one's place, as a new line takes the lab's line.
    let hideNotSaved: (() => void) | null = null
    const sayNotSaved = () => {
      try { hideNotSaved?.() } catch (error) { (globalThis.reportError ?? console.error)(error) }
      hideNotSaved = toasts.show({ text: SETTINGS_NOT_SAVED_LINE, type: 'error' })
    }
    settingsNotSaved.current = sayNotSaved
    // The opened Issue's "Raised from" line reads the callout's name again when the callouts or Settings' Length change
    // (5.13); the pins are made next, so the annotations tell them through this.
    let pinsMade: HostPins | null = null
    const calloutsChanged = () => { pinsMade?.calloutsChanged() }
    lengthPushed.current = calloutsChanged
    // Who changed a GD&T item or moved a pin, by the organisation's members (CC96; 5.29, S13): one read per viewer, for
    // both services, made as the viewer opens so a line naming someone never waits for it (S17).
    const names = createMemberNames(() => organizationId.current)
    names.warm()
    // The guarded reload of a model superseded since it loaded (cap-cad-bundle-polling D5; plan §3 re-key rule 5): the
    // measuring service's `onSuperseded`, and the reload carry-kept-measurements-forward's `onBehind` asks for (row 3).
    const reloadSuperseded = createLabViewerReload({
      open: () => currentOpen.current,
      fileVersionFor: (bundleId) => bundleFileVersions.current.get(bundleId) ?? null,
      load: (request) => viewerRef.current?.load(request),
      fileName: () => fileNameRef.current,
      camera: (fileVersionId) => cameraReader.current?.read(fileVersionId) ?? null,
    })
    // Bound to the person the viewer opened for (CC89). A kept list made on a newer bundle than the model on screen is
    // held, and the newer model loads through the superseded reload (carry-kept-measurements-forward D5).
    const kept = createHostMeasurements({
      userId: () => raiser.current.id,
      servedBundleId: (fileVersionId, signal) => readServed.current(fileVersionId, signal)
        .then((read) => (read.display ? read.bundleDigest : null)),
      onBehind: reloadSuperseded,
    })
    measurements.current = kept
    // The settings the viewer runs on: the host's, or the test page's stand-in over them (4.8b).
    const viewerSettings = overrides.current?.settings ?? settings.service?.settings ?? null
    // The test page brings its own in-memory annotations (4.8b): then the server's are not read at all.
    const marks = overrides.current?.annotations ? null : createHostAnnotations({
      userId: () => raiser.current.id,
      projectId: () => projectId.current,
      organizationId: () => organizationId.current,
      // The model on screen decides whose items draw and take the saves (7.3b review fix 1).
      fileVersionFor: (bundleId) => bundleFileVersions.current.get(bundleId) ?? null,
      nameOf: names,
      // Another person's GD&T save (R3-10A) is said on the lab's own line through `changedBy` (4.12a, 2.10a); only a
      // package without it leaves the notice here, an app toast in the viewer's lane (5.8b), no type and so no icon.
      onNotice: (text) => { toasts.show({ text }) },
      onCalloutsChanged: calloutsChanged,
    })
    annotations.current = marks
    // The pins (5.11): the list, the Place Pin draft and its discard questions, and, where the screen says whose pins
    // these are (the node viewer's takeover), the server's pins service. A screen with none (the lab test page brings
    // its own stand-ins) keeps the pins in memory.
    const hostPins = createHostPins({
      render: renderIssueList,
      confirm: () => confirm.current,
      gdtQuestion: { ...GDT_DISCARD_QUESTION, variant: 'destructive' },
      // A refused fold Place Pin as a failure, red (63.37 B), in the viewer's lane (5.5); the delete line is the lab's
      // own (5.12).
      onNotice: (text, type) => { toasts.show({ text, ...(type ? { type } : {}) }) },
      fileName: () => fileNameRef.current,
      fileVersionFor: (bundleId) => bundleFileVersions.current.get(bundleId) ?? null,
      // The screen's stand-ins for the routes, when it brings them (the lab test page's `?pins=app`).
      pinsRuntime: (scope) => pinsPortRef.current?.runtimes?.pins(scope),
      listRuntime: (scope) => pinsPortRef.current?.runtimes?.list(scope),
      // The Length the viewer shows, for another revision's callout named from its data (5.13; the lab's `calloutName`):
      // the person's, else the shown file's own unit (L46, as the lab's `preferences.units`), else mm.
      units: () => {
        const person = viewerSettings && typeof viewerSettings.person === 'function' ? viewerSettings.person() : null
        const shown = shownFileVersion.current
        return person?.units ?? (shown ? fileUnits.current.get(shown) : undefined) ?? null
      },
      // M5A's line and "Undo skipped" name the mover from the members, posted on the Issue or not (5.29, S13).
      nameOf: names,
      // While the file the viewer is on waits for its index, a press that needs a pin says the engine's sentence
      // (show-cad-indexing-progress design Decision 4); the store is made below, with the instance.
      indexingPhase: () => indexing.current?.snapshot().phase ?? 'none',
    })
    pins.current = hostPins
    pinsMade = hostPins
    // Fixed at createViewer, before the screen may know whose pins these are (its access read can answer later): the
    // host's pins answer from the first frame; with no scope yet they hold none.
    const serverPins = !overrides.current?.pins
    const geometry = createCadGeometryService({
      fileVersionId: () => shownFileVersion.current,
      fileVersionFor: (bundleId) => bundleFileVersions.current.get(bundleId) ?? null,
      userId: () => raiser.current.id,
      onSuperseded: reloadSuperseded,
    })
    // The lab test page's stand-ins lie over the host's own (its in-memory measurements included); the app has none.
    const instance = createViewer(root, withLabDefaults(overService({
      ...hostServices({
        user: { get id() { return raiser.current.id }, get name() { return raiser.current.name } },
        test,
        measurements: kept.service,
        onModeWord: (word) => modeWordRef.current?.(word),
        hidden: () => hiddenRef.current,
        geometry,
        ...(marks ? { annotations: marks.service } : {}),
        ...(serverPins ? { pins: hostPins.services } : {}),
        // One discard question per kind, the app's (C8): the New issue form's, the spot move's, the GD&T bar's.
        askDiscard: (kind) => hostPins.draft.askDiscard(kind),
        // Enter over the viewer with the draft open runs the form's Publish (2.48's `host.submitDraft`, 5.14).
        submitDraft: () => hostPins.draft.submit(),
        canEdit: () => writerRef.current,
        canCreateIssue: () => {
          if (!shownFileVersion.current) return false
          const scope = pinsPortRef.current?.scope(shownFileVersion.current)
          return scope?.canCreateIssue ?? scope?.canWrite ?? false
        },
      }),
      // The app's settings are the package's own PersonSettings and FileSettings (56.2 A), checked in the runtime client.
      // A Length change renames a frame, so the "Raised from" line reads again (5.13).
      ...(settings.service ? { settings: withLengthWatch(settings.service.settings, calloutsChanged) } : {}),
      // view-cube-axes G2b (design.md 2): the file revision's Up and Front, saved for everyone on the file. The open file's
      // orientation service at the time of the save (a revision trip moves it to the next file version).
      // Review fix 2: a refused save the viewer turns back and says in red is logged, not reported (the viewer reports
      // only a rejection without `expected: true`).
      ...(settings.orientation ? {
        orientation: {
          save: (pair) => settings.orientation!.save(pair).catch((error: unknown) => {
            if (isExpectedOrientationFailure(error)) reportOrientationFailure(error)
            throw error
          }),
        },
      } : {}),
    }, overrides.current)))
    marks?.attach(instance)
    hostPins.attach(instance)
    const reader = createLabViewerCameraReader(instance, {
      fileVersionFor: (bundleId) => bundleFileVersions.current.get(bundleId) ?? null,
    })
    cameraReader.current = reader
    const indexingStore = createLabViewerIndexing(instance, {
      fileVersionFor: (bundleId) => bundleFileVersions.current.get(bundleId) ?? null,
    })
    indexing.current = indexingStore
    // A model on screen: the kept measurements are saved under its bundle from now on, never under one a read merely
    // named (cap-cad-bundle-polling D6; the engine reads the kept list in a microtask after `ready`), and the camera a
    // switch named is spent. A view is on screen too, so it spends the camera; the kept list needs the index, so its
    // tag waits for `ready` (open-cad-view-before-index design Decision 3).
    const stopCamera = instance.on('model', (event) => {
      if ((event.state !== 'ready' && event.state !== 'viewing') || !event.bundleId) return
      const shown = bundleFileVersions.current.get(event.bundleId)
      if (shown && event.state === 'ready') kept.setBundleId(shown, event.bundleId)
      if (switchCamera.current?.fileVersionId === shown) {
        switchCamera.current = null
      }
    })
    // view-cube-axes G2b: a model on screen shows its file version's orientation as the service holds it now. A live change
    // that landed while its load was on the way (the load read the orientation as it started) is put right here.
    const stopOrientation = instance.on('model', (event) => {
      if ((event.state !== 'ready' && event.state !== 'viewing') || !event.bundleId) return
      onScreenFileVersion.current = bundleFileVersions.current.get(event.bundleId) ?? null
      const held = settings.orientation
      if (!held || onScreenFileVersion.current !== held.fileVersionId) return
      const want = held.current()
      const shown = instance.commands.orientation?.get()
      if (shown && (shown.up !== want.up || shown.front !== want.front || shown.canEdit !== want.canEdit)) instance.commands.orientation.set(want)
    })
    const stopDirty = instance.on('dirty', (event) => { dirtyKind.current = event.dirty ? event.kind : null })
    // The open's display, decode and first-frame marks (open-importing-projects D7), and the warm-up query once a model
    // is on screen (D9); a test page that brings its own measuring service gets none.
    const stopOpenMarks = trackCadOpenMarks(instance, {
      loadingFileVersion: () => shownFileVersion.current,
      fileVersionFor: (bundleId) => bundleFileVersions.current.get(bundleId) ?? null,
    })
    const stopWarmUp = overrides.current?.geometry ? null : warmCadQueries(instance, {
      measurable: (bundleId) => measurableBundles.current.has(bundleId),
      warm: (bundleId) => geometry.warm(bundleId),
    })
    const unpublish = publishLabTestHandle(instance.test)
    viewerRef.current = instance
    setViewer(instance)
    heard.current?.(instance)
    reportRef.current?.(instance)
    try { indexingReportRef.current?.(indexingStore) } catch (error) { (globalThis.reportError ?? console.error)(error) }
    const statusSlot: HTMLElement | null = instance.slots.statusStrip ?? null
    setStrip(statusSlot ? { slot: statusSlot, indexing: indexingStore } : null)
    return () => {
      setStrip(null)
      if (settingsNotSaved.current === sayNotSaved) settingsNotSaved.current = null
      if (lengthPushed.current === calloutsChanged) lengthPushed.current = null
      unregisterToasts()
      try { pinsPortRef.current?.onPins(null) } catch (error) { (globalThis.reportError ?? console.error)(error) }
      try { indexingReportRef.current?.(null) } catch (error) { (globalThis.reportError ?? console.error)(error) }
      reportRef.current?.(null)
      heard.current?.(null)
      unpublish()
      viewerRef.current = null
      // A package dispose that throws is reported and the rest of the cleanup still runs (checklist 1, 4.0b review).
      try {
        instance.dispose()
      } catch (error) {
        ;(globalThis.reportError ?? console.error)(error)
      }
      kept.dispose()
      if (measurements.current === kept) measurements.current = null
      stopDirty()
      stopOrientation()
      stopCamera()
      stopOpenMarks()
      stopWarmUp?.()
      reader.release()
      if (cameraReader.current === reader) cameraReader.current = null
      indexingStore.release()
      if (indexing.current === indexingStore) indexing.current = null
      switchCamera.current = null
      marks?.dispose()
      if (annotations.current === marks) annotations.current = null
      hostPins.dispose()
      if (pins.current === hostPins) pins.current = null
      dirtyKind.current = null
      setViewer(null)
    }
  }, [settings, test])

  // The shared readiness watch drives the app's own reads (cap-cad-bundle-polling D3); a stand-in read loops on its own.
  const queryClient = useContext(QueryClientContext) ?? null
  const watchClient = standInRead ? null : queryClient
  // What each answer tells the viewer: the file version a bundle was read for, the file's own unit (L46), whether its
  // bundle offers measuring (the warm-up, open-importing-projects D9), and the open's readiness marks (D8) with the
  // display's size for its timing summary and its link for the display mark (D7). The kept measurements follow the
  // model on screen instead (the `model` handler, D6). An answer that offers a view marks when it was offered and
  // watches the view's download, and every answer goes to the indexing store (open-cad-view-before-index Decisions 4, 7).
  const noted = useCallback(<T extends CadBundleRead>(answer: T): T => {
    if (answer.bundleDigest) bundleFileVersions.current.set(answer.bundleDigest, fileVersionId)
    if (answer.bundleDigest && answer.operations?.includes('references')) measurableBundles.current.add(answer.bundleDigest)
    fileUnits.current.set(fileVersionId, loadUnitsFor(answer.lengthUnit ?? null))
    indexing.current?.answered(fileVersionId, answer)
    const open = cadOpenFor(fileVersionId)
    const view = offeredView(answer)
    if (open && view) {
      open.mark('viewDetected', {
        at: (answer as Partial<CadBundleWatchAnswer>).receivedAt, detail: { viewBytes: view.byteLength },
      })
      if (open.times.displayFetched === undefined) watchCadDisplayFetch(fileVersionId, view.url)
    }
    if (open && answer.status === 'ready' && open.times.readyDetected === undefined) {
      open.mark('readyDetected', { at: (answer as Partial<CadBundleWatchAnswer>).receivedAt })
      open.mark('readAnswered', {
        detail: {
          ...(answer.waitedMs === undefined ? {} : { waitedMs: answer.waitedMs }),
          ...(answer.readyAgeMs === undefined ? {} : { readyAgeMs: answer.readyAgeMs }),
          ...(answer.display ? { displayBytes: answer.display.byteLength } : {}),
        },
      })
    }
    if (open && answer.display && open.times.displayFetched === undefined) {
      watchCadDisplayFetch(fileVersionId, answer.display.url)
    }
    return answer
  }, [fileVersionId])
  const retry = useCallback(
    (signal: AbortSignal) => retryBundle(fileVersionId, signal),
    [fileVersionId, retryBundle],
  )

  // The first `model: loading` is this load's: a host's viewer loads nothing on mount (2.21).
  useEffect(() => {
    if (!viewer || !settings) return
    const previous = shownFileVersion.current
    shownFileVersion.current = fileVersionId
    // Card 5.11c: moving to another file version in this viewer (a revision trip and its way back), the screen may
    // name the camera it opens in; a viewer's first model never asks (PK9 A: the new-model camera).
    if (previous !== null && previous !== fileVersionId) {
      let camera: CameraState | null = null
      try {
        camera = cameraPortRef.current?.cameraFor(fileVersionId) ?? null
      } catch (error) {
        ;(globalThis.reportError ?? console.error)(error)
      }
      switchCamera.current = camera ? { fileVersionId, camera } : null
    } else if (switchCamera.current?.fileVersionId !== fileVersionId) {
      switchCamera.current = null
    }
    const camera = switchCamera.current?.camera ?? null
    measurements.current?.open(fileVersionId)
    annotations.current?.open(fileVersionId)

    const controller = new AbortController()
    // The model of this file version on screen, for the open below (open-cad-view-before-index design Decision 2): the
    // store keeps it with the viewer, so a view and its unit outlast a restart of this effect.
    const onScreen = indexing.current?.open(fileVersionId)
    // This open's reads (D3): the viewer's own queueing read until one is answered, then the shared watch; or the
    // stand-in's read on the fallback backoff.
    const reads = watchClient ? viewerCadBundleReads(watchClient, fileVersionId, { transport: bundleTransport }) : null
    const readOwn = (signal?: AbortSignal) => (standInRead
      ? standInRead(fileVersionId, signal)
      : readCadBundle(fileVersionId, signal, bundleTransport))
    const readFresh = (signal?: AbortSignal) => (reads ? reads.fresh(signal) : readOwn(signal)).then(noted)
    currentOpen.current = {
      fileVersionId, signal: controller.signal, readFresh,
      reread: (signal) => (reads ? reads.refetch() : readOwn(signal)).then(noted),
    }
    // Card 4.2: another file version in the same viewer loads with its own Display and density (D9). The lab
    // reads its preferences once, at createViewer, so the next file's Display is pushed (quietly, never saved back):
    // every file key, the file's saved value or the lab's default.
    const service = settings.service
    const switching = service !== null && service.fileVersionId !== fileVersionId
    // view-cube-axes G2b (design.md 2): every load carries the file version's orientation as the service holds it when the
    // load starts (`LoadRequest.orientation`), so the model opens turned; another file version's is read first.
    const orientation = settings.orientation
    const loader = orientation ? {
      load: (request: LoadRequest) => viewer.load({ ...request, orientation: orientation.current() }),
      showPreparing: () => viewer.showPreparing(),
      commands: viewer.commands,
    } : viewer
    Promise.all([service?.openFile(fileVersionId, controller.signal), orientation?.openFile(fileVersionId, controller.signal)])
      .then(([fields]) => {
        if (switching && fields && !controller.signal.aborted) {
          viewer.commands.settings.applyFile({ ...CAD_VIEWER_FILE_DEFAULTS, ...fields })
        }
      })
      .then(() => openBundle(loader, {
        fileName, signal: controller.signal, readFresh,
        readBundle: (signal) => (reads ? reads.read(signal) : readOwn(signal)).then(noted),
        // The watch has already retried a failed read twice, so its failure shows at once (D4).
        ...(reads ? { wait: reads.wait, quietFailures: 0 } : {}),
        ...(writer ? { retry } : {}),
        ...(camera ? { camera } : {}),
        ...(onScreen ? { onScreen } : {}),
      }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error(error)
      })
      .finally(() => reads?.stop())
    return () => {
      controller.abort()
      reads?.stop()
      if (currentOpen.current?.signal === controller.signal) currentOpen.current = null
    }
  }, [bundleTransport, fileName, fileVersionId, noted, retry, settings, standInRead, viewer, watchClient, writer])

  // The file's pins and list (5.11), whenever the file or its scope changes (the screen gives a new port then); the
  // service's pins go to the viewer once this file's model is ready. The test page brings its own stand-ins.
  useLayoutEffect(() => {
    const hostPins = pins.current
    if (!viewer || !hostPins || overrides.current?.pins) return
    let scope = null
    try { scope = pinsPort?.scope(fileVersionId) ?? null } catch (error) { (globalThis.reportError ?? console.error)(error) }
    hostPins.open(scope && scope.fileVersionId === fileVersionId ? scope : null)
    viewer.commands.pins.refreshAccess?.()
  }, [fileVersionId, pinsPort, viewer])
  // The screen hears the pins while it gives a scope (a new port: told again).
  useEffect(() => {
    const hostPins = pins.current
    if (!viewer || !hostPins || !pinsPort || overrides.current?.pins) return
    try { pinsPort.onPins(hostPins) } catch (error) { (globalThis.reportError ?? console.error)(error) }
    return () => {
      try { pinsPort.onPins(null) } catch (error) { (globalThis.reportError ?? console.error)(error) }
    }
  }, [pinsPort, viewer])

  // The screen reads the camera of the model it leaves (5.11c) while it gives a port (a new port: told again).
  useEffect(() => {
    if (!viewer || !cameraPort) return
    const read = (fileVersionId: string) => cameraReader.current?.read(fileVersionId) ?? null
    try { cameraPort.onReader(read) } catch (error) { (globalThis.reportError ?? console.error)(error) }
    return () => {
      try { cameraPort.onReader(null) } catch (error) { (globalThis.reportError ?? console.error)(error) }
    }
  }, [cameraPort, viewer])

  // Live presence (add-live-presence D12): the others' pointers on this model, and this tab's pointer while someone
  // else shares it.
  useLabViewerPresence(viewer, { fileVersionId, hidden })

  // Close and Back with an open GD&T bar ask first (PK12 A); drawings never ask (strokes save as drawn, 28.2A).
  useEffect(() => {
    if (!registerBeforeLeave) return
    return registerBeforeLeave(async () => {
      if (dirtyKind.current !== 'gdt') return true
      if (!confirm.current) return false
      // A confirm that fails keeps the viewer and its bar (checklist 1).
      try {
        return await confirm.current({ ...GDT_DISCARD_QUESTION, variant: 'destructive' })
      } catch (error) {
        ;(globalThis.reportError ?? console.error)(error)
        return false
      }
    })
  }, [registerBeforeLeave])

  // The box takes the stage's room as the lab page's own root does (`.lab-viewer-root`: a flex column under its
  // header), so the lab's body stretches to the box's width and its side card docks inside it. The indexing strip is
  // drawn into the viewer's own slot above its navigation pill, and only while it shows: the slot is empty otherwise.
  return (
    <>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-lab-viewer-host=""
        data-testid="viewer-3d-host"
        ref={rootRef}
      />
      {strip ? createPortal(<LabViewerIndexingStrip indexing={strip.indexing} />, strip.slot) : null}
    </>
  )
}
