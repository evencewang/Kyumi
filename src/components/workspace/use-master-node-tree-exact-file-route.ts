import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  classifyMasterNodeTreeWorkspaceDestination,
  createMasterNodeTreeExactFileRouteWitness,
  masterNodeTreeDirectExactFileReturnOrigin,
  masterNodeTreeExactFileExit,
  masterNodeTreeLedgerLabel,
  masterNodeTreeNoModelTarget,
  masterNodeTreeRevisionFileLocation,
  masterNodeTreeTargetHasNoModel,
  masterNodeTreeViewerAlternate,
  resolveMasterNodeTreeExactFileDestination,
  viewerProjectAccessRefusal,
  viewerIssueContextKey,
  isDrawingPinGeometry,
  type MasterNodeTreeIssuePinPlacementRequest,
  type MasterNodeTreeIssuePublicationPlacement,
  type MasterNodeTreeIssuePublicationRoutePort,
  type MasterNodeTreePartAggregate,
  type MasterNodeTreePinAsk,
  type MasterNodeTreePinGeometry,
  type MasterNodeTreeResolvedRevision,
  type MasterNodeTreeSnapshotCollaborationPort,
  type MasterNodeTreeSnapshotTarget,
  type MasterNodeTreeViewerMode,
  type MasterNodeTreeViewerOrigin,
  type MasterNodeTreeViewerTakeover,
  type MasterNodeTreeWorkspaceLocationLike,
} from '@/features/master-node-tree'
import { nextRevisionTrip, type RevisionStop } from '@/features/cad-viewer-pins'
import type {
  PendingWorkspaceCommentTarget,
  WorkspaceLocation,
  WorkspaceRevisionTrip,
} from '@/features/workspace-navigation'

interface NavigationPort {
  location: WorkspaceLocation
  memory: {
    pendingCommentTarget: () => PendingWorkspaceCommentTarget | null
    rememberPendingCommentTarget: (target: PendingWorkspaceCommentTarget | null) => void
  }
  open: (location: WorkspaceLocation, options?: {
    replace?: boolean
    skipConfirmation?: boolean
    revisionTrip?: WorkspaceRevisionTrip
  }) => Promise<boolean>
  /** The revision trip the current history entry is (5.11b; PK17 A), or null. */
  revisionTrip?: WorkspaceRevisionTrip | null
  /** Card 5.11c: writes the trip on show back into its own entry (the camera left on rev M), the address kept. */
  keepRevisionTrip?: (trip: WorkspaceRevisionTrip) => boolean
}

type ExactFileLocation = Extract<WorkspaceLocation, { kind: 'file' }>

function sameFileLocation(left: ExactFileLocation, right: ExactFileLocation): boolean {
  return left.partId === right.partId && left.nodeId === right.nodeId && left.checkinId === right.checkinId
    && left.fileId === right.fileId && left.fileVersionId === right.fileVersionId
}

type RoutedPublicationRequest = MasterNodeTreeIssuePinPlacementRequest & {
  publication: NonNullable<MasterNodeTreeIssuePinPlacementRequest['publication']>
}

interface RoutedPublicationOwner {
  actorId: string
  organizationId: string
  projectId: string
  contextKey: string
  generation: number
  sourceId: string
  routePending: boolean
  intentId: string
  target: MasterNodeTreeSnapshotTarget
  choices: RoutedPublicationRequest['publication']['choices']
  chooserOpen: boolean
  temporaryGeometry: MasterNodeTreePinGeometry | null
  title: string
  severity: MasterNodeTreeIssuePublicationPlacement['severity']
  kind: 'new' | 'existing'
  issueId: string | null
  ask?: MasterNodeTreePinAsk
}

function samePublicationResource(
  left: MasterNodeTreeSnapshotTarget,
  right: MasterNodeTreeSnapshotTarget,
): boolean {
  return left.partId === right.partId
    && left.nodeId === right.nodeId
    && left.revisionNumber === right.revisionNumber
    && left.checkinId === right.checkinId
    && (left.draftId ?? null) === (right.draftId ?? null)
}

function samePublicationTarget(
  left: MasterNodeTreeSnapshotTarget,
  right: MasterNodeTreeSnapshotTarget,
): boolean {
  return samePublicationResource(left, right)
    && left.fileId === right.fileId
    && left.fileVersionId === right.fileVersionId
    && left.mode === right.mode
}

/** The drawing a no-model 3D view stands on (card 4.3b): the view is kept per file of the revision on show. */
function noModelViewKey(target: MasterNodeTreeSnapshotTarget): string {
  return JSON.stringify([target.partId, target.nodeId, target.checkinId, target.draftId ?? null, target.fileId,
    target.fileVersionId])
}

/**
 * The no-model 3D view on show (card 4.3b), by the drawing it stands on, and whether it was opened on the node's
 * promoted Check-in: a file put on an open first revision promotes a new Check-in of the same node (RevisionOneFiles),
 * so such a view looks for its model on the one promoted now; a historical one keeps its own.
 */
interface NoModelView {
  key: string
  promoted: boolean
}

function noModelViewOf(
  target: MasterNodeTreeSnapshotTarget,
  part: MasterNodeTreePartAggregate | null,
): NoModelView | null {
  if (!masterNodeTreeTargetHasNoModel(target)) return null
  const node = part?.id === target.partId
    ? part.nodes.find((candidate) => candidate.id === target.nodeId)
    : undefined
  return { key: noModelViewKey(target), promoted: node ? node.promotedCheckinId === target.checkinId : true }
}

/** "Open rev N" whose model the Part no longer names (43.1A rung 3: the exact-file route's words for such a file). */
const REVISION_FILE_UNAVAILABLE = 'This File Version is no longer available in this saved revision.'

function publicationGeometryMatches(
  target: MasterNodeTreeSnapshotTarget,
  geometry: MasterNodeTreePinGeometry | null,
): boolean {
  return geometry === null || (geometry.fileVersionId === target.fileVersionId
    && isDrawingPinGeometry(geometry) === (target.mode === '2d'))
}

export function useMasterNodeTreeExactFileRoute({
  collaboration, navigation, partRead, resolveRevision, snapshotReadOnly = false,
}: {
  collaboration: MasterNodeTreeSnapshotCollaborationPort
  navigation: NavigationPort
  snapshotReadOnly?: boolean
  partRead: {
    status: 'pending' | 'success' | 'error'
    part: MasterNodeTreePartAggregate | null
    error?: unknown
    refetch?: () => unknown
  }
  resolveRevision: (
    part: MasterNodeTreePartAggregate,
    revision: { kind: 'snapshot'; nodeId: string; checkinId: string },
  ) => MasterNodeTreeResolvedRevision
}) {
  const navigate = useNavigate()
  const [witness, setWitness] = useState<ReturnType<
    typeof createMasterNodeTreeExactFileRouteWitness
  > | null>(null)
  const [returnOrigin, setReturnOrigin] = useState<MasterNodeTreeViewerOrigin | null>(null)
  // The no-model 3D view (PK24 A, 49 13A; card 4.3b): the route names the drawing's file, and this says its 3D view
  // shows, by the drawing it stands on. The opener sets it (a 3D target on a drawing), the head's toggle flips it.
  const [noModelView, setNoModelView] = useState<NoModelView | null>(null)
  const partRef = useRef(partRead.part)
  useLayoutEffect(() => { partRef.current = partRead.part })
  const [pinPlacementInitial, setPinPlacementInitial] = useState<MasterNodeTreePinGeometry | null | undefined>()
  const [pinAsk, setPinAsk] = useState<MasterNodeTreePinAsk | undefined>()
  // The issue whose pin is being moved: the viewer rings it (R325).
  const [pinFocusIssueId, setPinFocusIssueId] = useState<string | null>(null)
  const pinPlacementResolve = useRef<((geometry: MasterNodeTreePinGeometry | null) => void) | null>(null)
  const publicationSources = useRef(new Set<string>())
  const publicationGeneration = useRef(0)
  const publicationOwnerRef = useRef<RoutedPublicationOwner | null>(null)
  const [publicationOwner, setPublicationOwner] = useState<RoutedPublicationOwner | null>(null)
  const pendingReturnOrigin = useRef<MasterNodeTreeViewerOrigin | null>(null)
  // Close from a trip whose home does not pop: the home it goes back to first (5.11b review fix 3).
  const closingToHome = useRef<ExactFileLocation | null>(null)
  const activeFile = useRef<Extract<WorkspaceLocation, { kind: 'file' }> | null>(null)
  const destination = classifyMasterNodeTreeWorkspaceDestination(
    navigation.location as MasterNodeTreeWorkspaceLocationLike,
  )
  const pendingTarget = destination.kind === 'exact-file'
    ? navigation.memory.pendingCommentTarget()
    : null
  const pendingFocusId = destination.kind === 'exact-file'
    && pendingTarget?.fileVersionId === destination.fileVersionId
    && pendingTarget.snapshotScope?.partId === destination.context.selection.partId
    && pendingTarget.snapshotScope.checkinId === destination.context.revision.checkinId
    ? pendingTarget.focusId
    : undefined
  // On a revision trip its Issue opens (a reload on rev N finds it again; 5.11b; the trip is read below).
  const tripIssueId = destination.kind === 'exact-file' && navigation.location.kind === 'file'
    && navigation.revisionTrip?.home.partId === destination.context.selection.partId
    ? navigation.revisionTrip.issueId : undefined
  const focusId = pendingFocusId ?? tripIssueId
  const draftRecoveryScopeKey = useMemo(() => {
    if (destination.kind !== 'exact-file') return null
    const host = collaboration.viewer.issueHost
    if (!host?.actorId || !host.organizationId || !host.projectId) return null
    return JSON.stringify([
      host.actorId,
      host.organizationId,
      host.projectId,
      destination.context.selection.partId,
      destination.fileId,
      destination.fileVersionId,
    ])
  }, [collaboration.viewer.issueHost, destination])
  // The revision trip (card 5.11b; 39 P4A, PK17 A): the history entry "Open rev N" pushed, while it is on show.
  const trip = destination.kind === 'exact-file' && navigation.location.kind === 'file'
    && navigation.revisionTrip?.home.partId === destination.context.selection.partId
    ? navigation.revisionTrip
    : null
  // The viewer's own scope: the revision, not the file (card 4.6; C10, 39 F4A). The head's 3D | 2D toggle moves to the
  // other file of the same revision, and the viewer, the kept lab viewer and the panel beside it stay mounted; another
  // revision, node, project or person opens a new one. The draft recovery keeps its per-file key above. On a revision
  // trip the viewer keeps the scope of the revision the trip started from, so rev N loads in the same viewer (the kept
  // lab viewer, its panel and the open Issue) and the way back does too (5.11b).
  const viewerScopeKey = useMemo(() => {
    if (destination.kind !== 'exact-file') return null
    const host = collaboration.viewer.issueHost
    if (!host?.actorId || !host.organizationId || !host.projectId) return null
    return JSON.stringify([
      host.actorId,
      host.organizationId,
      host.projectId,
      destination.context.selection.partId,
      trip?.home.nodeId ?? destination.context.revision.nodeId,
      trip?.home.checkinId ?? destination.context.revision.checkinId,
    ])
  }, [collaboration.viewer.issueHost, destination, trip?.home.checkinId, trip?.home.nodeId])
  const readLoss = partRead.status === 'error'
    && viewerProjectAccessRefusal(partRead.error) === 'read'
    && draftRecoveryScopeKey
    ? {
        scopeKey: draftRecoveryScopeKey,
        reason: 'This file is unavailable.',
      }
    : null
  const fileResolution = useMemo(() => {
    if (destination.kind !== 'exact-file') return null
    const writeAccess = collaboration.issues.canCreate
      ? { allowed: true, reason: null }
      : { allowed: false, reason: collaboration.issues.disabledReason }
    if (snapshotReadOnly) {
      writeAccess.allowed = false
      writeAccess.reason = 'Saved assembly snapshots are read only.'
    }
    const resolved = resolveMasterNodeTreeExactFileDestination({
      destination,
      partRead,
      resolveNodeSnapshot: (part, nodeId, checkinId) => {
        const resolved = resolveRevision(part, {
          kind: 'snapshot', nodeId, checkinId: checkinId ?? '',
        })
        if (resolved.status !== 'ready') {
          return { status: 'unavailable', reason: resolved.reason }
        }
        return {
          status: 'ready', source: resolved.source, node: resolved.node,
          checkin: resolved.checkin, selectableCheckins: resolved.selectableCheckins,
        }
      },
      writeAccess,
    })
    const opened = witness?.takeover.target
    // A shown draft's own model or drawing, which the revision's files do not
    // name: the opener's target stands while it is the file on show (F9).
    if (resolved.status === 'unavailable' && resolved.parent.kind === 'snapshot' && opened?.draftOwn
      && opened.partId === destination.context.selection.partId
      && opened.checkinId === destination.context.revision.checkinId
      && opened.fileId === destination.fileId
      && opened.fileVersionId === destination.fileVersionId) {
      return { status: 'ready' as const, target: opened, parent: resolved.parent }
    }
    // A publication opened from the live draft keeps that draft target when
    // the saved revision happens to name the same file version. The live
    // owner is the extra authority that a direct exact-file URL does not carry.
    const host = collaboration.viewer.issueHost
    const exactOpenedDraft = Boolean(opened?.draftOwn
      && opened.partId === destination.context.selection.partId
      && opened.nodeId === destination.context.revision.nodeId
      && opened.checkinId === destination.context.revision.checkinId
      && opened.fileId === destination.fileId
      && opened.fileVersionId === destination.fileVersionId)
    const publicationOwnsOpenedDraft = Boolean(exactOpenedDraft && opened && publicationOwner
      && host?.canRead && host.canWrite
      && publicationOwner.actorId === host.actorId
      && publicationOwner.organizationId === host.organizationId
      && publicationOwner.projectId === host.projectId
      && samePublicationTarget(publicationOwner.target, opened)
      && publicationOwner.contextKey === viewerIssueContextKey(host, opened))
    if (opened && resolved.status === 'ready' && resolved.parent.kind === 'snapshot'
      && exactOpenedDraft && publicationOwnsOpenedDraft) {
      return { status: 'ready' as const, target: opened, parent: resolved.parent }
    }
    return resolved
  }, [collaboration.issues.canCreate, collaboration.issues.disabledReason, collaboration.viewer.issueHost, destination, partRead, publicationOwner, resolveRevision, snapshotReadOnly, witness])
  // The drawing's file on show in its no-model 3D view (card 4.3b).
  const resolution = useMemo(() => (
    fileResolution?.status === 'ready' && fileResolution.target.mode === '2d'
      && fileResolution.target.fileType !== 'cad' && noModelView?.key === noModelViewKey(fileResolution.target)
      ? { ...fileResolution, target: masterNodeTreeNoModelTarget(fileResolution.target) }
      : fileResolution
  ), [fileResolution, noModelView])
  // The other view of what is on show (R326): the opener's, while the file on
  // show is still the one it opened (a shown draft's own file, which the
  // revision's files do not name), else the revision's other file.
  const alternate = useMemo((): MasterNodeTreeSnapshotTarget | null => {
    if (resolution?.status !== 'ready' || navigation.location.kind !== 'file') return null
    const opened = witness && witness.file.fileVersionId === navigation.location.fileVersionId
      && witness.takeover.alternate !== undefined
      ? witness.takeover.alternate
      : undefined
    if (opened !== undefined) return opened
    const part = partRead.part
    if (!part) return null
    const revision = resolveRevision(part, {
      kind: 'snapshot', nodeId: resolution.target.nodeId, checkinId: resolution.target.checkinId,
    })
    return revision.status === 'ready'
      ? masterNodeTreeViewerAlternate(resolution.target, revision.checkin.files)
      : null
  }, [navigation.location, partRead.part, resolution, resolveRevision, witness])
  const routeActive = destination.kind === 'exact-file'
  const issueHostRef = useRef(collaboration.viewer.issueHost)
  const routeTargetRef = useRef<MasterNodeTreeSnapshotTarget | null>(null)
  const routeActiveRef = useRef(routeActive)
  useLayoutEffect(() => {
    issueHostRef.current = collaboration.viewer.issueHost
    routeTargetRef.current = resolution?.status === 'ready' ? resolution.target : null
    routeActiveRef.current = routeActive
    const current = publicationOwnerRef.current
    const host = collaboration.viewer.issueHost
    const authorityLost = Boolean(current && (!host
      || host.actorId !== current.actorId
      || host.organizationId !== current.organizationId
      || host.projectId !== current.projectId
      || !host.canRead || !host.canWrite))
    const settledTargetLost = Boolean(current && !current.routePending && routeActive
      && resolution?.status === 'ready' && host
      && (!samePublicationTarget(current.target, resolution.target)
        || current.contextKey !== viewerIssueContextKey(host, resolution.target)))
    if (current && (authorityLost || settledTargetLost)) {
      publicationOwnerRef.current = null
      queueMicrotask(() => setPublicationOwner((latest) => (
        latest?.generation === current.generation ? null : latest
      )))
    }
    return () => {
      issueHostRef.current = undefined
      routeTargetRef.current = null
      routeActiveRef.current = false
    }
  }, [collaboration.viewer.issueHost, resolution, routeActive])
  const wasRouteActive = useRef(routeActive)
  const setPublication = useCallback((next: RoutedPublicationOwner | null) => {
    publicationOwnerRef.current = next
    setPublicationOwner(next)
  }, [])

  const registerPublicationSource = useCallback((sourceId: string) => {
    publicationSources.current.add(sourceId)
    return () => { publicationSources.current.delete(sourceId) }
  }, [])

  const requestPublication = useCallback((sourceId: string, input: RoutedPublicationRequest) => {
    const host = collaboration.viewer.issueHost
    const choices = input.publication.choices
    // One intent at a time: a request never replaces the owner in flight,
    // one still waiting for its navigation included.
    if (publicationOwnerRef.current) return false
    if (!publicationSources.current.has(sourceId) || !host?.canRead || !host.canWrite
      || host.projectId.length === 0 || input.fileVersionId !== input.target.fileVersionId
      || !publicationGeometryMatches(input.target, input.initialGeometry)
      || !choices.some((choice) => choice.enabled && samePublicationTarget(choice.target, input.target))
      || choices.some((choice) => !samePublicationResource(choice.target, input.target))
      || (input.publication.kind === 'existing' && !input.ask)) return false
    const generation = ++publicationGeneration.current
    // A request for the file the route already shows (the viewer's own Place
    // Pin, PIN-02) has no navigation left to wait for.
    const liveTarget = routeTargetRef.current
    const shownAlready = Boolean(routeActiveRef.current && liveTarget
      && samePublicationTarget(liveTarget, input.target))
    const next: RoutedPublicationOwner = {
      actorId: host.actorId,
      organizationId: host.organizationId,
      projectId: host.projectId,
      contextKey: viewerIssueContextKey(host, input.target),
      generation,
      sourceId,
      routePending: !shownAlready,
      intentId: crypto.randomUUID(),
      target: input.target,
      choices,
      chooserOpen: choices.length > 1,
      temporaryGeometry: input.initialGeometry,
      title: input.publication.kind === 'existing' ? input.publication.title : '',
      severity: input.publication.kind === 'existing'
        ? input.publication.severity
        : input.ask?.severity ?? null,
      kind: input.publication.kind,
      issueId: input.publication.issueId,
      ...(input.ask ? { ask: input.ask } : {}),
    }
    setPublication(next)
    return true
  }, [collaboration.viewer.issueHost, setPublication])

  const publicationRoute = useMemo<MasterNodeTreeIssuePublicationRoutePort>(() => ({
    registerSource: registerPublicationSource,
    request: requestPublication,
  }), [registerPublicationSource, requestPublication])
  const settlePinPlacement = useCallback((
    geometry: MasterNodeTreePinGeometry | null,
    clear = true,
  ) => {
    pinPlacementResolve.current?.(geometry)
    pinPlacementResolve.current = null
    if (clear) {
      setPinPlacementInitial(undefined)
      setPinAsk(undefined)
      setPinFocusIssueId(null)
    }
  }, [])

  useEffect(() => {
    const wasActive = wasRouteActive.current
    if (routeActive && navigation.location.kind === 'file') {
      activeFile.current = navigation.location
    } else if (wasActive && !routeActive) {
      queueMicrotask(() => settlePinPlacement(null))
      queueMicrotask(() => setNoModelView(null))
      const publicationAtExit = publicationOwnerRef.current
      queueMicrotask(() => {
        if (publicationOwnerRef.current?.generation === publicationAtExit?.generation) {
          setPublication(null)
        }
      })
      const previousFile = activeFile.current
      const exit = previousFile
        ? masterNodeTreeExactFileExit(witness, previousFile)
        : null
      const nextReturnOrigin = pendingReturnOrigin.current
        ?? (exit?.kind === 'pop'
          ? witness?.takeover.origin ?? null
          : previousFile
            ? masterNodeTreeDirectExactFileReturnOrigin(previousFile)
            : null)
      queueMicrotask(() => setReturnOrigin(nextReturnOrigin))
      pendingReturnOrigin.current = null
      // Close or Back leaves the file: its carried Place Pin source goes, so
      // browser Forward cannot bring a stale one back (PIN-02).
      queueMicrotask(() => setWitness((current) => current?.takeover.pinSource
        ? { ...current, takeover: { ...current.takeover, pinSource: null } }
        : current))
    }
    wasRouteActive.current = routeActive
  }, [navigation.location, routeActive, setPublication, settlePinPlacement, witness])

  const requestPinPlacement = useCallback((input: {
    initialGeometry: MasterNodeTreePinGeometry | null
    /** Asked in the viewer once the pin is down: severity and title (F9). */
    ask?: MasterNodeTreePinAsk
    focusIssueId?: string | null
  }) => new Promise<MasterNodeTreePinGeometry | null>((resolve) => {
    pinPlacementResolve.current?.(null)
    pinPlacementResolve.current = resolve
    setPinPlacementInitial(input.initialGeometry)
    setPinAsk(input.ask)
    setPinFocusIssueId(input.focusIssueId ?? null)
  }), [])

  const open = useCallback(async (takeover: MasterNodeTreeViewerTakeover) => {
    const routedPublication = publicationOwnerRef.current
    const publicationAtOpen = routedPublication
      && samePublicationTarget(routedPublication.target, takeover.target)
      ? routedPublication
      : null
    const next = createMasterNodeTreeExactFileRouteWitness(takeover)
    if (snapshotReadOnly) {
      // Saved placements stay in the local return context, not live route origins.
      delete next.parent.occurrenceOrigin
      delete next.file.occurrenceOrigin
    }
    pendingReturnOrigin.current = null
    setReturnOrigin(null)
    const skipConfirmation = pinPlacementResolve.current !== null || publicationAtOpen !== null
    if (!await navigation.open(next.parent, { skipConfirmation })) {
      settlePinPlacement(null)
      if (publicationOwnerRef.current?.generation === publicationAtOpen?.generation) {
        setPublication(null)
      }
      return
    }
    if (publicationAtOpen
      && publicationOwnerRef.current?.generation !== publicationAtOpen.generation) return
    setWitness(next)
    setNoModelView(noModelViewOf(takeover.target, partRef.current))
    if (!await navigation.open(next.file, { skipConfirmation })) {
      setWitness(null)
      setNoModelView(null)
      settlePinPlacement(null)
      if (publicationOwnerRef.current?.generation === publicationAtOpen?.generation) {
        setPublication(null)
      }
      return
    }
    if (publicationAtOpen && publicationOwnerRef.current?.generation === publicationAtOpen.generation) {
      setPublication({ ...publicationOwnerRef.current, routePending: false })
    }
  }, [navigation, setPublication, settlePinPlacement, snapshotReadOnly])

  const close = useCallback(() => {
    if (navigation.location.kind !== 'file') return
    setPublication(null)
    settlePinPlacement(null, false)
    // On a revision trip Close leaves as it would from the revision the trip started from (5.11b): the trip's entry
    // and that file's go together. When that file itself does not pop (opened by a direct link, or after a reload: no
    // witness), the trip's entry goes first (it always sits right above its home: a trip from a trip and the head's
    // toggle replace it), then Close runs again from the home (5.11b review fix 3).
    const from = trip?.home ?? navigation.location
    const exit = masterNodeTreeExactFileExit(witness, from)
    if (trip && exit.kind !== 'pop') {
      closingToHome.current = trip.home
      navigate(-1)
      return
    }
    pendingReturnOrigin.current = exit.kind === 'pop'
      ? witness?.takeover.origin ?? masterNodeTreeDirectExactFileReturnOrigin(from)
      : masterNodeTreeDirectExactFileReturnOrigin(from)
    if (exit.kind === 'pop') navigate(trip ? -2 : -1)
    else void navigation.open(exit.parent, {
      replace: true,
      skipConfirmation: true,
    })
  }, [navigate, navigation, setPublication, settlePinPlacement, trip, witness])
  // Close from a trip, second half: once the home shows with no trip, leave from there.
  useEffect(() => {
    const home = closingToHome.current
    if (!home || trip || navigation.location.kind !== 'file' || !sameFileLocation(home, navigation.location)) return
    closingToHome.current = null
    queueMicrotask(close)
  }, [close, navigation.location, trip])

  // The revision trip (card 5.11b; 39 P4A, 28.7A, PK9 A, PK16 A, PK17 A). "Open rev N" pushes rev N's model as a new
  // history entry that names the trip (a trip from a trip replaces it and keeps the first home, 5.6); the viewer keeps
  // its scope, so rev N loads in the same viewer with the Issue still open. "‹ Back to Rev M" is the browser's Back:
  // rev M reloads in the same viewer with the same Issue open and no turn; Forward takes the trip again.
  const shownTarget = resolution?.status === 'ready' ? resolution.target : null
  const revisionFile = useCallback((stop: RevisionStop) => {
    const part = partRead.part
    if (!part || !shownTarget || part.id !== shownTarget.partId) return null
    return masterNodeTreeRevisionFileLocation(part, { fileVersionId: stop.fileVersionId, revisionNumber: stop.revision })
  }, [partRead.part, shownTarget])
  const openRevision = useCallback(async (
    input: { issueId: string } & RevisionStop,
    options?: { skipConfirmation?: boolean },
  ) => {
    const here = navigation.location
    const shown = shownTarget
    const file = revisionFile(input)
    if (here.kind !== 'file' || !shown || shown.revisionNumber === null || !file) return false
    const { trip: next, replace } = nextRevisionTrip({
      id: crypto.randomUUID(),
      issueId: input.issueId,
      to: input,
      current: trip,
      here: { home: here, revision: shown.revisionNumber },
    })
    return navigation.open({
      ...file,
      ...(here.occurrenceOrigin ? { occurrenceOrigin: here.occurrenceOrigin } : {}),
    }, {
      replace,
      ...(options?.skipConfirmation ? { skipConfirmation: true } : {}),
      revisionTrip: next,
    })
  }, [navigation, revisionFile, shownTarget, trip])
  // Card 5.11c (CC131, 2.56): the viewer reads the camera rev M was left in on each arrival and keeps it in the trip's
  // entry; "‹ Back to Rev M" and the browser's Back open rev M in it (both are the same history step).
  const keepRevisionTrip = navigation.keepRevisionTrip
  const revisionTrip = useMemo(() => (trip ? {
    homeRevision: trip.homeRevision,
    issueId: trip.issueId,
    toFileVersionId: trip.toFileVersionId,
    issueNodeId: trip.issueNodeId,
    arrival: trip.id,
    back: () => navigate(-1),
    homeFileVersionId: trip.home.fileVersionId,
    homeCamera: trip.homeCamera ?? null,
    ...(keepRevisionTrip ? {
      keepHomeCamera: (camera: NonNullable<WorkspaceRevisionTrip['homeCamera']>) => {
        keepRevisionTrip({ ...trip, homeCamera: camera })
      },
    } : {}),
  } : null), [keepRevisionTrip, navigate, trip])
  const revisionUnavailableReason = useCallback(
    (stop: RevisionStop) => (revisionFile(stop) ? null : REVISION_FILE_UNAVAILABLE),
    [revisionFile],
  )
  // The Issue a trip carries stays open on its way back too (the entry left has no trip): while the route shows the
  // file the last trip started from.
  const [lastTrip, setLastTrip] = useState<WorkspaceRevisionTrip | null>(null)
  if (trip && trip !== lastTrip) setLastTrip(trip)
  const carriedIssueId = trip?.issueId ?? (lastTrip && navigation.location.kind === 'file'
    && sameFileLocation(lastTrip.home, navigation.location) ? lastTrip.issueId : null)

  // The head's 3D | 2D toggle: the other view replaces this one in place, the
  // viewer and the panel beside it stay, and a pin being placed carries on
  // on the view that shows (R326). The witness follows the file, so Close
  // still returns to the node.
  const switchView = useCallback((mode: MasterNodeTreeViewerMode) => {
    if (publicationOwnerRef.current) return
    if (!alternate || alternate.mode !== mode || resolution?.status !== 'ready'
      || navigation.location.kind !== 'file') return
    // The drawing and its no-model 3D view are one file: the view flips in place, with no navigation (card 4.3b).
    if (alternate.fileVersionId === resolution.target.fileVersionId) {
      setNoModelView(noModelViewOf(alternate, partRef.current))
      if (witness) {
        setWitness({ ...witness, takeover: { ...witness.takeover, target: alternate, alternate: resolution.target } })
      }
      return
    }
    setNoModelView(null)
    const takeover = {
      target: alternate,
      origin: witness?.takeover.origin ?? masterNodeTreeDirectExactFileReturnOrigin(navigation.location),
      alternate: resolution.target,
      ...(witness?.takeover.pinSource ? { pinSource: witness.takeover.pinSource } : {}),
    }
    const next = createMasterNodeTreeExactFileRouteWitness(takeover)
    // A revision trip's other view is still that trip (5.11b): its way back stays.
    void navigation.open(next.file, {
      replace: true, skipConfirmation: true, ...(trip ? { revisionTrip: trip } : {}),
    }).then((moved) => {
      // On a trip the witness stays the home's, so Close still pops both entries (5.11b review fix 3).
      if (moved && witness && !trip) setWitness({ ...next, parent: witness.parent })
    })
  }, [alternate, navigation, resolution, trip, witness])

  // The model swaps in by itself (4.3's C14, 30.3A, 62.33 A; card 4.3b): once the revision on show holds a model, its
  // no-model 3D view moves to that model in place, as the head's toggle would, and the lab viewer takes it from there.
  // The route only finds it; the viewer runs the move through the toggle's guard and holds it while its panel is in
  // use (4.3b review fix 2). `holdsModel` says the node's own slot is filled, whichever Check-in is on show, so "Add a
  // STEP file" never uploads over it (fix 1). A draft's slot is the draft's: its read decides, and the view stays.
  const noModelSlot = useMemo(() => {
    if (resolution?.status !== 'ready' || !masterNodeTreeTargetHasNoModel(resolution.target)
      || navigation.location.kind !== 'file' || !noModelView || resolution.target.draftId) return null
    const part = partRead.part
    if (!part || part.id !== resolution.target.partId) return null
    const shown = resolution.target
    const node = part.nodes.find((candidate) => candidate.id === shown.nodeId)
    const modelOn = (checkinId: string) => {
      const revision = resolveRevision(part, { kind: 'snapshot', nodeId: shown.nodeId, checkinId })
      if (revision.status !== 'ready') return null
      const drawing = { ...shown, checkinId: revision.checkin.id, mode: '2d' as const }
      const model = masterNodeTreeViewerAlternate(drawing, revision.checkin.files)
      return model && model.mode === '3d' && model.fileType === 'cad' ? { model, drawing } : null
    }
    const current = modelOn(node?.promotedCheckinId ?? shown.checkinId)
    return {
      viewKey: noModelView.key,
      holdsModel: current !== null,
      landed: noModelView.promoted ? current : modelOn(shown.checkinId),
    }
  }, [navigation.location.kind, noModelView, partRead.part, resolution, resolveRevision])
  const swappedModel = useRef<string | null>(null)
  const moveLatest = useRef({ noModelSlot, witness, location: navigation.location, trip })
  useLayoutEffect(() => { moveLatest.current = { noModelSlot, witness, location: navigation.location, trip } })
  const landedModelId = noModelSlot?.landed?.model.fileVersionId ?? null
  const landedViewKey = landedModelId ? noModelSlot?.viewKey ?? null : null
  /** Moves the no-model view to its landed model, if that view and that model are still the ones on show. */
  const moveToModel = useMemo(() => (landedModelId && landedViewKey ? () => {
    const { noModelSlot: slot, witness: shownWitness, location, trip: shownTrip } = moveLatest.current
    const landed = slot?.landed
    // Re-read at the move: a 2D press, a Close or another model since the guard asked leaves the view where it is.
    if (!slot || !landed || slot.viewKey !== landedViewKey || landed.model.fileVersionId !== landedModelId
      || location.kind !== 'file' || publicationOwnerRef.current || swappedModel.current === landedModelId) return
    swappedModel.current = landedModelId
    const takeover = {
      target: landed.model,
      origin: shownWitness?.takeover.origin ?? masterNodeTreeDirectExactFileReturnOrigin(location),
      alternate: landed.drawing,
      ...(shownWitness?.takeover.pinSource ? { pinSource: shownWitness.takeover.pinSource } : {}),
    }
    const next = createMasterNodeTreeExactFileRouteWitness(takeover)
    // The viewer's guard has already run (the toggle's), so the navigation does not ask again.
    // A trip's entry keeps its trip, and its home's witness (5.11b review fix 3).
    void navigation.open(next.file, {
      replace: true, skipConfirmation: true, ...(shownTrip ? { revisionTrip: shownTrip } : {}),
    }).then((moved) => {
      if (!moved) {
        swappedModel.current = null
        return
      }
      setNoModelView(null)
      if (shownWitness && !shownTrip) setWitness({ ...next, parent: shownWitness.parent })
    })
  } : null), [landedModelId, landedViewKey, navigation])

  const recover = useCallback(() => {
    if (!resolution || resolution.status !== 'unavailable') return
    const parent = resolution.parent
    pendingReturnOrigin.current = navigation.location.kind === 'file'
      && parent.kind === 'snapshot'
      ? masterNodeTreeDirectExactFileReturnOrigin(navigation.location)
      : null
    if (parent.kind !== 'snapshot') {
      void navigation.open(parent, { replace: true })
      return
    }
    void navigation.open({
      kind: 'snapshot', partId: parent.partId, nodeId: parent.nodeId,
      checkinId: parent.checkinId,
      ...(parent.occurrenceOrigin ? { occurrenceOrigin: parent.occurrenceOrigin } : {}),
    }, { replace: true })
  }, [navigation, resolution])

  const consumeFocus = useCallback((visibleFocusId: string) => {
    if (destination.kind !== 'exact-file') return
    const current = navigation.memory.pendingCommentTarget()
    if (current?.focusId !== visibleFocusId
      || current.fileVersionId !== destination.fileVersionId
      || current.snapshotScope?.partId !== destination.context.selection.partId
      || current.snapshotScope.checkinId !== destination.context.revision.checkinId) return
    navigation.memory.rememberPendingCommentTarget(null)
  }, [destination, navigation.memory])

  const retry = useCallback(() => partRead.refetch?.(), [partRead])

  const consumeReturnOrigin = useCallback(() => {
    setReturnOrigin(null)
  }, [])

  const pinPlacement = pinPlacementInitial !== undefined ? {
    initialGeometry: pinPlacementInitial,
    // Stop placing disarms and stays in the viewer, as the app's own
    // placement banners do (review, smoothness 2); Close is the way out. A
    // placement with no ask (the composer's own) still ends the door.
    onCancel: () => {
      if (pinAsk === undefined) close()
      else settlePinPlacement(null)
    },
    onPlace: (geometry: MasterNodeTreePinGeometry) => {
      // A pin that lands leaves the viewer open on the pin it just made
      // (review, smoothness 1): the placement ends, Close is the way out. An
      // ask-less placement (the composer's own) still returns and closes.
      const asked = pinAsk !== undefined
      settlePinPlacement(geometry, asked)
      if (!asked) close()
    },
    ...(pinAsk ? { ask: pinAsk } : {}),
    ...(pinFocusIssueId ? { focusIssueId: pinFocusIssueId } : {}),
  } : undefined

  const publicationPlacement = useMemo<MasterNodeTreeIssuePublicationPlacement | undefined>(() => {
    const owner = publicationOwner
    const host = collaboration.viewer.issueHost
    if (!owner || owner.routePending || !routeActive || resolution?.status !== 'ready'
      || !host || !host.canRead || !host.canWrite
      || host.actorId !== owner.actorId || host.organizationId !== owner.organizationId
      || host.projectId !== owner.projectId
      || !samePublicationTarget(owner.target, resolution.target)
      || owner.contextKey !== viewerIssueContextKey(host, resolution.target)) return undefined
    const capture = {
      generation: owner.generation,
      intentId: owner.intentId,
      contextKey: owner.contextKey,
    }
    const current = (requireVisible = true) => {
      const candidate = publicationOwnerRef.current
      const liveHost = issueHostRef.current
      const liveTarget = routeTargetRef.current
      if (!candidate || candidate.generation !== capture.generation
        || candidate.intentId !== capture.intentId
        || !liveHost || !liveHost.canRead || !liveHost.canWrite
        || liveHost.actorId !== candidate.actorId
        || liveHost.organizationId !== candidate.organizationId
        || liveHost.projectId !== candidate.projectId) return null
      if (requireVisible && (!routeActiveRef.current || candidate.routePending || !liveTarget
        || !samePublicationTarget(candidate.target, liveTarget)
        || viewerIssueContextKey(liveHost, liveTarget) !== candidate.contextKey)) return null
      return candidate
    }
    const cancel = () => {
      if (!current()) return
      setPublication(null)
    }
    const choose = (target: MasterNodeTreeSnapshotTarget) => {
      const active = current()
      const liveHost = issueHostRef.current
      if (!active || !liveHost) return
      const choice = active.choices.find((candidate) => candidate.enabled
        && samePublicationTarget(candidate.target, target))
      if (!choice || !samePublicationResource(choice.target, active.target)) return
      if (samePublicationTarget(choice.target, active.target)) {
        setPublication({ ...active, chooserOpen: false })
        return
      }
      const nextOwner: RoutedPublicationOwner = {
        ...active,
        routePending: true,
        target: choice.target,
        contextKey: viewerIssueContextKey(liveHost, choice.target),
        chooserOpen: false,
        temporaryGeometry: null,
      }
      setPublication(nextOwner)
      if (navigation.location.kind !== 'file') {
        setPublication(null)
        return
      }
      const takeover = {
        target: choice.target,
        origin: witness?.takeover.origin
          ?? masterNodeTreeDirectExactFileReturnOrigin(navigation.location),
        alternate: active.target,
        ...(witness?.takeover.pinSource ? { pinSource: witness.takeover.pinSource } : {}),
      }
      const nextWitness = createMasterNodeTreeExactFileRouteWitness(takeover)
      // A trip's entry keeps its trip ("‹ Back to Rev M"), and its home's witness (5.11b review fix 3).
      void navigation.open(nextWitness.file, {
        replace: true, skipConfirmation: true, ...(trip ? { revisionTrip: trip } : {}),
      }).then((moved) => {
        const latest = publicationOwnerRef.current
        if (!latest || latest.generation !== capture.generation
          || latest.intentId !== capture.intentId
          || !samePublicationTarget(latest.target, choice.target)) return
        const latestHost = issueHostRef.current
        if (!moved || !latestHost || latestHost.actorId !== latest.actorId
          || latestHost.organizationId !== latest.organizationId
          || latestHost.projectId !== latest.projectId
          || !latestHost.canRead || !latestHost.canWrite) {
          setPublication(null)
          return
        }
        if (!trip) {
          setWitness((previous) => previous
            ? { ...nextWitness, parent: previous.parent }
            : nextWitness)
        }
        setPublication({ ...latest, routePending: false })
      })
    }
    const base = {
      intentId: owner.intentId,
      choices: owner.choices,
      chooserOpen: owner.chooserOpen,
      temporaryGeometry: owner.temporaryGeometry,
      title: owner.title,
      severity: owner.severity,
      onChoose: choose,
      onCancel: cancel,
      onPlace: (geometry: MasterNodeTreePinGeometry) => {
        const active = current()
        if (!active || !publicationGeometryMatches(active.target, geometry)) return
        setPublication({ ...active, temporaryGeometry: geometry })
      },
      onPresentationChange: (input: {
        title: string
        severity: MasterNodeTreeIssuePublicationPlacement['severity']
      }) => {
        const active = current()
        if (!active) return
        setPublication({ ...active, ...input })
      },
      onPublished: () => {
        if (!current()) return
        setPublication(null)
      },
    }
    return owner.kind === 'existing'
      ? { ...base, kind: 'existing', issueId: owner.issueId!, ask: owner.ask! }
      : { ...base, kind: 'new', issueId: null }
  }, [collaboration.viewer.issueHost, navigation, publicationOwner, resolution, routeActive, setPublication, trip,
    witness])

  // The header's revision (39 F1A, CC4; "Rev 2 · View" on a revision trip, pins board 3): the release's own label in
  // the ledger's spelling; null for anything else (the screen keeps its own word).
  const revisionLabel = useMemo(() => {
    if (resolution?.status !== 'ready' || resolution.target.draftOwn) return null
    const part = partRead.part
    if (!part || part.id !== resolution.target.partId) return null
    const revision = resolveRevision(part, {
      kind: 'snapshot', nodeId: resolution.target.nodeId, checkinId: resolution.target.checkinId,
    })
    return revision.status === 'ready' && revision.node.kind === 'release'
      ? masterNodeTreeLedgerLabel(revision.node) : null
  }, [partRead.part, resolution, resolveRevision])

  // The node's Place Pin source the opener carried into this file (PIN-02);
  // a direct file link carries none.
  const pinSource = routeActive && navigation.location.kind === 'file' && witness
    && masterNodeTreeExactFileExit(witness, navigation.location).kind === 'pop'
    ? witness.takeover.pinSource ?? null
    : null

  return {
    active: routeActive, alternate, close, consumeFocus, consumeReturnOrigin, focusId, open,
    /** Card 5.11b: the revision trip on show, its carried Issue, "Open rev N", and the header's revision. */
    revisionTrip, carriedIssueId, openRevision, revisionLabel,
    /** Why "Open rev N" cannot go: its model is no longer in the Part's history (the app's file words), or null. */
    revisionUnavailableReason,
    draftRecoveryScopeKey, pinPlacement, pinSource, publicationPlacement, publicationRoute, readLoss, viewerScopeKey,
    /** A publication intent is under way, one waiting for its navigation included. */
    publicationPending: publicationOwner !== null,
    recover, requestPinPlacement, resolution, retry, returnOrigin,
    switchView: alternate ? switchView : undefined,
    /** Card 4.3b: the no-model view's move to its landed model, for the viewer to run past its guard. */
    moveToModel,
    /** Card 4.3b: the node's own model slot is filled (a first revision's), so the view takes no second model. */
    noModelHoldsModel: noModelSlot?.holdsModel ?? false,
  }
}
