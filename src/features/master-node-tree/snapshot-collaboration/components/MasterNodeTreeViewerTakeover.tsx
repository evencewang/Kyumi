import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type ReactNode,
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { CameraState, Viewer } from '@kyumi-ai/cad-engine'
// The engine's one wording for what waits for the index (AUTHORING C7), from the path that loads no engine code.
import { INDEXING_TOOLS, indexingReason } from '@kyumi-ai/cad-engine/indexing-reasons'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { appDialogOpen, appMenuOpen, isViewerTextEntry } from '@/components/viewer-pass-through-keys'
import {
  LabViewerCameraContext,
  LabViewerIndexingContext,
  LabViewerModeWordContext,
  LabViewerPinsContext,
  LabViewerReportContext,
  type LabViewerPinsPort,
} from '@/components/workspace/lab-viewer/lab-viewer-context'
import type { LabViewerIndexing } from '@/components/workspace/lab-viewer/lab-viewer-indexing'
import { useRevisionTripCamera } from '@/components/workspace/lab-viewer/use-revision-trip-camera'
import type { HostPins, HostPinsSnapshot } from '@/components/workspace/lab-viewer/host-pins'
import { useOptionalProjectPermissionContext } from '@/features/_shared'
import { backToRevisionLabel, type RevisionStop } from '@/features/cad-viewer-pins'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'
import { LabViewerKeeper } from '@/components/workspace/lab-viewer/lab-viewer-keeper'
import { KyumiIcon } from '@/design-system'
import { Dialog, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import { MNT_NARROW_QUERY, useMediaQuery } from '../../browse/browse-controller-support'
import { MasterNodeTreeViewModeToggle } from '../../side-card/components/MasterNodeTreeViewModeToggle'
import { issueRefusalLine } from '../../side-card/lib/issue-refusals'
import {
  MasterNodeTreeSideCardDraftGuardContext,
  type MasterNodeTreeSideCardBeforeLeaveGuard,
  type MasterNodeTreeSideCardDraftSubmit,
} from '../../side-card/draft-guard-context'
import { useMasterNodeTreeSideCardBeforeLeave } from '../../side-card/use-master-node-tree-side-card-draft-guard'
import type { MasterNodeTreePinGeometry } from '../../side-card/issue-collaboration'
import type { MasterNodeTreeIssueProjection } from '../../side-card/types'
import { PinPlacingForm } from './PinPlacingForm'
import {
  ViewerIssueSidecardHost,
  type ViewerIssueSidecardPanel,
} from './ViewerIssueSidecardHost'
import { ViewerIssueListContent, type ViewerLabIssueList } from './ViewerIssueListContent'
import { viewerIssueTile } from '../lib/viewer-issue-tile'
import { issueListTitleQuery } from '../../issue-detail/issue-list-options'
import { labPinFootPort, labPinLine } from '../../issue-detail/lab-pin-line'
import { useLabRaisedFrom } from '../../issue-detail/use-lab-raised-from'
import { viewerIssueListKeyPrefix } from '../../lib/revision-collaboration-query'
import { usePartRevisions } from '@/features/drafts'
import { issueCarryRevision, masterNodeTreeNodeDrafts } from '../../lib/issue-slot'
import { focusListReturn } from '../../issue-detail/issue-focus'
import {
  IssueHeadBackContext,
  type IssueHeadBack,
  type IssueHeadBackRegistration,
} from '../../issue-detail/issue-head-back'
import { ViewerIssuePublicationComposer } from './ViewerIssuePublicationComposer'
import { viewerIssueContextKey } from '../lib/viewer-issue-context'
import {
  useViewerIssuePlacementPort,
  viewerIssuePublicationGeometryMatchesTarget,
} from '../use-viewer-issue-placement-port'
import { useViewerIssuePublicationRecovery } from '../use-viewer-issue-publication-recovery'
import { useViewerIssueList, type ViewerIssueListSession } from '../use-viewer-issue-list'
import { useViewerIssueDiscussion, type ViewerIssueDiscussionSession } from '../../issue-detail/use-selected-issue'
import { useViewerPinMutations, type ViewerPinMutationController } from '../use-viewer-pin-mutations'
import { useViewerIssueMovementPort } from '../use-viewer-issue-movement-port'
import { useLabPlaceFromNode } from '../use-lab-place-from-node'
import type { IssuePinSeverityWire, IssueProjectionWire } from '@/features/_shared'
import type { MasterNodeTreeIssuePublicationRoutePort } from '../../MasterNodeTreeBrowseSurface.types'
import {
  PIN_SOURCE_MODEL_FAILED_REASON,
  PIN_SOURCE_MODEL_PROCESSING_REASON,
  pinSourceProcessingRefusal,
  type MasterNodeTreePinSource,
} from '../lib/pin-source'

import type {
  MasterNodeTreePinAsk,
  MasterNodeTreeSnapshotCollaborationPort,
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeIssuePinPlacement,
  MasterNodeTreeIssuePublicationPlacement,
  MasterNodeTreeViewerRepinSource,
  MasterNodeTreeViewerMode,
  MasterNodeTreeViewerModelUpload,
  MasterNodeTreeViewerPlacePin,
} from '../types'
import { masterNodeTreeDrawingOfNoModel, masterNodeTreeTargetHasNoModel } from '../lib/no-model'

import './viewer-takeover.css'

const noPinsSubscribe = () => () => {}

/** Place Pin in a viewer that was not opened from its node (PIN-02). */
const NO_PIN_SOURCE_REASON = 'Open this part from its project to place a pin.'
const FILE_UNAVAILABLE_FOR_PIN_REASON = 'This file is unavailable for pin placement.'

function samePinResource(left: MasterNodeTreeSnapshotTarget, right: MasterNodeTreeSnapshotTarget): boolean {
  return left.partId === right.partId && left.nodeId === right.nodeId
    && left.revisionNumber === right.revisionNumber && left.checkinId === right.checkinId
    && (left.draftId ?? null) === (right.draftId ?? null)
}

function samePinFile(left: MasterNodeTreeSnapshotTarget, right: MasterNodeTreeSnapshotTarget): boolean {
  return samePinResource(left, right) && left.fileId === right.fileId
    && left.fileVersionId === right.fileVersionId && left.mode === right.mode
}

interface MasterNodeTreeViewerTakeoverProps {
  collaboration: MasterNodeTreeSnapshotCollaborationPort
  focusId?: string
  onClose: () => void
  onFocusVisible?: (focusId: string) => void
  onIssueDraftRecoveryChange?: (draft: { issueId: string; text: string } | null) => void
  partName: string
  pinPlacement?: MasterNodeTreeIssuePinPlacement
  publicationPlacement?: MasterNodeTreeIssuePublicationPlacement
  repinSource?: MasterNodeTreeViewerRepinSource
  onRepinIssue?: (input: { issueId: string; isCurrent: () => boolean }) => Promise<boolean>
  projectName: string
  revisionLabel: string
  target: MasterNodeTreeSnapshotTarget
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  /** A panel beside the viewer that its route draws: the docked review (20-uprev F5). */
  aside?: ReactNode
  /** Composed in by the page (live presence's avatar stack), shown in the head before the separator. */
  headerAccessory?: ReactNode
  /** The no-model state's "Add a STEP file" (card 4.3b): the node's model upload, or why it is dead. */
  modelUpload?: MasterNodeTreeViewerModelUpload
  /**
   * The no-model view's move to the model that landed on its revision (62.33 A; card 4.3b), while there is one. The
   * viewer runs it through the head toggle's guard, and holds it while its panel is in use (4.3b review fix 2).
   */
  moveToModel?: (() => void) | null
  /**
   * The revision or draft on show has both a model and a drawing (R326): the
   * head carries the 3D | 2D toggle in place of its single label, and a
   * switch keeps the viewer open with the panel beside it.
   */
  onSwitchView?: (mode: MasterNodeTreeViewerMode) => void
  /**
   * The revision trip on show (card 5.11b; 39 P4A, PK9 A, PK17 A): an older revision loaded in this same viewer from
   * the opened Issue's "Open rev N". The header shows "‹ Back to Rev M" (the app's ghost button before the separator
   * and Close), which returns to rev M with the same Issue open and no turn; the model turns to the Issue's pin once
   * it is on screen, once per arrival. Null or absent: no trip.
   */
  revisionTrip?: {
    homeRevision: number
    issueId: string
    /** Rev N's model: the file version the viewer loads and turns on. */
    toFileVersionId: string
    /**
     * The carried Issue's own revision node (5.11b review fix 1; R189): it belongs to rev M, so rev N's pins and list
     * also read it under this node. Absent or null when unknown.
     */
    issueNodeId?: string | null
    /** A new value each time the trip is reached (Open rev N, the browser's Forward, a reload on rev N). */
    arrival: string
    back: () => void
    /**
     * Rev M's model, the camera the trip's entry holds for it, and how to keep a newer one there (card 5.11c; CC131,
     * 2.56): the way back opens rev M in the camera the person left it in. Absent: the new-model camera (PK9 A).
     */
    homeFileVersionId?: string
    homeCamera?: CameraState | null
    keepHomeCamera?: (camera: CameraState) => void
  } | null
  /** The Issue a revision trip carries: kept open across the revisions it moves between (PK9 A). */
  carriedIssueId?: string | null
  /** The opened Issue's "Open rev N" (5.6); absent where the screen cannot load another revision. */
  openRevision?: (input: { issueId: string } & RevisionStop) => void
  /** Why an older revision cannot be opened (its model no longer in the Part's history), or null. */
  openRevisionDisabledReason?: (stop: RevisionStop) => string | null
  /**
   * The node's Place Pin source the opener carried, and the owner its new
   * Issue publication goes to (PIN-02). The takeover registers as that
   * owner's source, as Browse does, while it shows the file.
   */
  viewerPublication?: {
    pinSource: MasterNodeTreePinSource | null
    route: MasterNodeTreeIssuePublicationRoutePort
    /** The owner holds an intent, one still waiting for its navigation included. */
    pending?: boolean
  }
}

function viewerIssueChromeInlineEndInset(
  stage: HTMLElement | null,
  panel: HTMLElement | null,
  mode: 'dock' | 'overlay' | null,
): number {
  if (mode !== 'overlay' || !stage || !panel || !stage.isConnected || !panel.isConnected) return 0
  const stageRect = stage.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()
  const verticalIntersection = Math.min(stageRect.bottom, panelRect.bottom)
    - Math.max(stageRect.top, panelRect.top)
  if (verticalIntersection <= 0) return 0
  const horizontalIntersection = Math.min(stageRect.right, panelRect.right)
    - Math.max(stageRect.left, panelRect.left)
  return Math.min(Math.max(0, stageRect.width), Math.max(0, horizontalIntersection))
}

/** The file on show as the viewer draws it; `target` below is the Issue side's (the drawing, for the no-model view). */
type ViewTargetProp = { viewTarget?: MasterNodeTreeSnapshotTarget }

export function MasterNodeTreeViewerTakeover(outer: MasterNodeTreeViewerTakeoverProps) {
  // The no-model 3D view (card 4.3b) stands on the drawing: its list, pins, publications and panel are the drawing's,
  // in 2D; only the stage and the head's toggle show 3D.
  const viewTarget = outer.target
  const target = useMemo(() => masterNodeTreeDrawingOfNoModel(viewTarget), [viewTarget])
  const props = { ...outer, target, viewTarget }
  const host = props.aside == null ? props.collaboration.viewer.issueHost : undefined
  return host && !host.renderContent
    ? <ViewerIssueDataTakeover {...props} host={host} />
    : <ViewerTakeoverShell {...props} />
}

function ViewerIssueDataTakeover(props: MasterNodeTreeViewerTakeoverProps & ViewTargetProp & {
  host: NonNullable<MasterNodeTreeSnapshotCollaborationPort['viewer']['issueHost']>
}) {
  const queryClient = useQueryClient()
  const issueList = useViewerIssueList({
    host: props.host, target: props.target, focusId: props.focusId,
    onFocusVisible: props.onFocusVisible,
    // A repin crossing files keeps its Issue; so does a revision trip (5.11b, PK9 A).
    retainSelectedIssueId: props.publicationPlacement?.kind === 'existing'
      ? props.publicationPlacement.issueId : props.carriedIssueId ?? null,
    // A reload on rev N opens the carried Issue: it is read under its own revision node (5.11b review fix 1, R189).
    focusNodeId: props.revisionTrip && props.focusId === props.revisionTrip.issueId
      ? props.revisionTrip.issueNodeId ?? null : null,
    // The trip is the same viewer: the Issues tab and the filters stay, there and on the way back (review fix 4).
    keepListState: Boolean(props.carriedIssueId),
  })
  useViewerIssuePublicationRecovery({ host: props.host, issueList, target: props.target })
  const discussion = useViewerIssueDiscussion({
    feature: props.collaboration.issues.feature,
    host: props.host,
    selected: issueList.selected,
  })
  const selectedIssueId = issueList.selected?.id ?? null
  const recoveryText = discussion.draft.text
  const canRead = props.host.canRead
  const onIssueDraftRecoveryChange = props.onIssueDraftRecoveryChange
  useLayoutEffect(() => {
    if (!canRead) return
    onIssueDraftRecoveryChange?.(selectedIssueId
      ? { issueId: selectedIssueId, text: recoveryText }
      : null)
  }, [canRead, onIssueDraftRecoveryChange, recoveryText, selectedIssueId])
  const selectedIssue = (discussion.issue ?? null) as unknown as
    import('../../side-card/issue-collaboration').MasterNodeTreeIssueProjection | null
  const repinCurrent = useRef(false)
  const source = props.repinSource
  const sourceMatches = Boolean(source
    && props.host.canRead && props.host.canWrite && discussion.canRead && discussion.canWrite
    && source.actorId === props.host.actorId
    && source.organizationId === props.host.organizationId
    && source.projectId === props.host.projectId
    && source.partId === props.target.partId
    && source.releaseNodeId === props.target.nodeId
    && source.checkinId === props.target.checkinId
    && source.revisionNumber === props.target.revisionNumber
    && source.draftId === (props.target.draftId ?? null)
    && source.choices.some((choice) => choice.enabled)
    && source.choices.some((choice) => choice.target.fileVersionId === props.target.fileVersionId)
    && (selectedIssue?.id === source.issueId
      || (props.publicationPlacement?.kind === 'existing'
        && props.publicationPlacement.issueId === source.issueId
        && (!selectedIssue || selectedIssue.id === source.issueId))))
  useLayoutEffect(() => {
    repinCurrent.current = sourceMatches
    return () => { repinCurrent.current = false }
  }, [sourceMatches])
  const selectedPin = selectedIssue
    ? issueList.issueViewport.pins.find((pin) => pin.issueId === selectedIssue.id) ?? null
    : null
  const detailKey = discussion.detailKey
  const reconcileIssue = useCallback((issue: IssueProjectionWire, kind: 'move' | 'remove' | 'repin') => {
    if (!issueList.reconcilePinMutation(issue, kind)) return false
    queryClient.setQueryData(detailKey(issue.id), issue)
    return true
  }, [detailKey, issueList, queryClient])
  const pinController = useViewerPinMutations({
    host: props.host,
    target: props.target,
    scope: issueList.issueViewport.scope,
    selectedIssue,
    selectedPin,
    feature: props.collaboration.issues.feature,
    issueWriteDisabledReason: discussion.canWrite ? null : discussion.writeDisabledReason,
    reportAccessRefusal: props.host.reportAccessRefusal,
    ...(sourceMatches && props.onRepinIssue ? {
      onRepin: async (issue) => { await props.onRepinIssue!({
        issueId: issue.id, isCurrent: () => repinCurrent.current,
      }) },
    } : {}),
    onIssueChanged: (issue, kind) => {
      reconcileIssue(issue as unknown as IssueProjectionWire, kind)
    },
  })
  // The revision a carried Issue moves to (d 9A), from the node's revisions
  // read the card has already made: the viewer makes no read of its own, and
  // with none cached its Carries tag reads "Carries forward".
  const nodeRevisions = usePartRevisions(props.host.projectId, props.target.partId, { read: false }).data
  const carryRevision = issueCarryRevision(
    masterNodeTreeNodeDrafts(nodeRevisions?.partId === props.target.partId ? nodeRevisions : null),
  )
  const projectId = props.host.projectId
  const partId = props.target.partId
  // The lab viewer's pins changed an Issue's list membership (a delete, a Remove pin, a pin placed; 5.11).
  const refreshIssueList = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: viewerIssueListKeyPrefix(projectId, partId) })
  }, [partId, projectId, queryClient])
  return <ViewerTakeoverShell {...props} carryRevision={carryRevision} issueList={issueList} discussion={discussion}
    onRepinCommitted={(issue) => reconcileIssue(issue as unknown as IssueProjectionWire, 'repin')}
    pinController={pinController} refreshIssueList={refreshIssueList} />
}

function ViewerTakeoverShell(props: MasterNodeTreeViewerTakeoverProps & ViewTargetProp & {
  /** The revision a carried Issue moves to, when the host knows it (d 9A). */
  carryRevision?: number | null
  issueList?: ViewerIssueListSession
  discussion?: ViewerIssueDiscussionSession
  pinController?: ViewerPinMutationController
  onRepinCommitted?: (issue: MasterNodeTreeIssueProjection) => boolean
  refreshIssueList?: () => void
}) {
  const { registerBeforeLeave } = props
  const guards = useRef(new Set<MasterNodeTreeSideCardBeforeLeaveGuard>())
  const registerDraftGuard = useCallback((guard: MasterNodeTreeSideCardBeforeLeaveGuard) => {
    guards.current.add(guard)
    return () => { guards.current.delete(guard) }
  }, [])
  const confirmBeforeLeave = useCallback(async () => {
    for (const guard of guards.current) if (!(await guard())) return false
    return true
  }, [])
  useEffect(
    () => registerBeforeLeave?.(confirmBeforeLeave),
    [confirmBeforeLeave, registerBeforeLeave],
  )
  // Card 5.14: a pin's New issue form hands over its Publish, and Enter over the viewer with the lab's draft open runs
  // the latest one (2.48's `host.submitDraft`, call 16).
  const draftSubmits = useRef<MasterNodeTreeSideCardDraftSubmit[]>([])
  const registerDraftSubmit = useCallback((submit: MasterNodeTreeSideCardDraftSubmit) => {
    draftSubmits.current = [...draftSubmits.current, submit]
    return () => { draftSubmits.current = draftSubmits.current.filter((held) => held !== submit) }
  }, [])
  const submitDraft = useCallback(() => { draftSubmits.current.at(-1)?.() }, [])
  const guardContext = useMemo(() => ({
    confirmBeforeLeave,
    confirmDiscard: async () => true,
    registerDraftGuard,
    registerDraftSubmit,
  }), [confirmBeforeLeave, registerDraftGuard, registerDraftSubmit])
  return <MasterNodeTreeSideCardDraftGuardContext.Provider value={guardContext}>
    <ViewerTakeoverShellContent {...props} submitDraft={submitDraft} />
  </MasterNodeTreeSideCardDraftGuardContext.Provider>
}

function ViewerTakeoverShellContent({
  headerAccessory,
  collaboration,
  focusId,
  onClose,
  onFocusVisible,
  partName,
  pinPlacement,
  publicationPlacement,
  projectName,
  revisionLabel,
  target,
  viewTarget = target,
  modelUpload,
  moveToModel = null,
  registerBeforeLeave,
  aside,
  onSwitchView,
  viewerPublication,
  issueList,
  discussion,
  pinController,
  onRepinCommitted,
  refreshIssueList,
  carryRevision = null,
  revisionTrip = null,
  openRevision,
  openRevisionDisabledReason,
  submitDraft,
}: MasterNodeTreeViewerTakeoverProps & ViewTargetProp & {
  carryRevision?: number | null
  issueList?: ViewerIssueListSession
  discussion?: ViewerIssueDiscussionSession
  pinController?: ViewerPinMutationController
  onRepinCommitted?: (issue: MasterNodeTreeIssueProjection) => boolean
  refreshIssueList?: () => void
  /** Enter over the viewer with the lab's draft open: the pin's New issue form's Publish (5.14). */
  submitDraft?: () => void
}) {
  const confirmBeforeLeave = useMasterNodeTreeSideCardBeforeLeave()
  const runAfterGuard = useCallback((action: () => void) => {
    void confirmBeforeLeave().then((allowed) => { if (allowed) action() })
  }, [confirmBeforeLeave])
  const issueHost = aside == null ? collaboration.viewer.issueHost : undefined
  const issueCanWrite = issueHost?.canWrite
  const canCreateIssue = Boolean(issueHost?.canRead && issueHost.canWrite && collaboration.issues.canCreate)
  const accessiblePinPlacement = issueCanWrite === false ? undefined : pinPlacement
  // A pin that asks its severity and title (F9): the click holds the spot
  // and the form asks; another click moves it; Place pin ends the placement.
  // The spot belongs to the ask it was put down for.
  const ask = accessiblePinPlacement?.ask
  const [held, setHeld] = useState<{ ask: MasterNodeTreePinAsk; geometry: MasterNodeTreePinGeometry } | null>(null)
  // The pin's command is in flight: nothing the viewer offers may interrupt it.
  const [placing, setPlacing] = useState(false)
  // The severity the ask holds, so the spot on the view takes its colour.
  const [heldSeverity, setHeldSeverity] = useState<IssuePinSeverityWire | null>(null)
  const [sidecardOpen, setSidecardOpen] = useState(true)
  // Card 4.4: on a 3D screen the lab viewer's own side card is the frame, and the Issue content is drawn in its body
  // (32.3, 14.1). Its open state is the lab's (the glyph, the rail, I; 21.5A); the app follows it.
  const [labViewer, setLabViewer] = useState<Viewer | null>(null)
  // No module mounts with no model (39 F3A): the app's own panel and its Sidecard button stay (PK23 A).
  const noModel = masterNodeTreeTargetHasNoModel(viewTarget)
  const labCard = target.mode === '3d' ? labViewer : null
  const labCardRef = useRef<Viewer | null>(null)
  useLayoutEffect(() => { labCardRef.current = labCard })
  const labViewerRef = useRef<Viewer | null>(null)
  useLayoutEffect(() => { labViewerRef.current = labViewer })
  // The pin wiring (5.11): the lab viewer's pins, its 3D list and the Place Pin draft, told by the host once made.
  // Only where this screen draws the Issue content (its issue list) on a 3D screen.
  const [hostPins, setHostPins] = useState<HostPins | null>(null)
  const labPins = labCard && issueList ? hostPins : null
  const pinsSnapshot: HostPinsSnapshot | null = useSyncExternalStore(
    labPins ? labPins.subscribe : noPinsSubscribe,
    () => labPins?.snapshot() ?? null,
    () => null,
  )
  const filePermissions = useOptionalProjectPermissionContext()
  // Write access to the file: a writer moves any open Issue's pin (31.8A); the server decides in the end.
  const canWriteFile = Boolean(filePermissions?.can('files.write'))
  const hasIssueList = Boolean(issueList)
  // On a revision trip the carried Issue belongs to rev M (R189): rev N's pins and list also read its own node.
  const issueReleaseNodeId = revisionTrip?.issueNodeId && revisionTrip.issueNodeId !== target.nodeId
    ? revisionTrip.issueNodeId : null
  const pinsHostKey = issueHost && hasIssueList && issueHost.canRead
    ? JSON.stringify([issueHost.projectId, issueHost.organizationId, issueHost.actorId, target.partId, target.nodeId,
        target.draftOwn ? target.draftId ?? null : null, target.revisionNumber, canWriteFile, issueReleaseNodeId, canCreateIssue])
    : null
  const pinsTransport = issueHost?.transport
  // Card 5.11c: the camera rev M was left in, read on each arrival of the trip and given back on the way home.
  const cameraPort = useRevisionTripCamera(revisionTrip ? {
    arrival: revisionTrip.arrival,
    homeFileVersionId: revisionTrip.homeFileVersionId ?? '',
    homeCamera: revisionTrip.homeCamera ?? null,
    ...(revisionTrip.keepHomeCamera ? { keepHomeCamera: revisionTrip.keepHomeCamera } : {}),
  } : null)
  // Whose pins these are, per file version the viewer loads (the kept viewer keeps its 3D file under 2D). A new port
  // when any of it changes, so the host opens the file's pins again.
  const pinsPort = useMemo<LabViewerPinsPort | null>(() => {
    if (!pinsHostKey) return null
    const [projectId, organizationId, actorId, partId, releaseNodeId, draftId, revisionNumber, canWrite, carriedNode, canCreate] =
      JSON.parse(pinsHostKey) as [string, string, string, string, string, string | null, number | null, boolean,
        string | null, boolean]
    return {
      scope: (fileVersionId) => ({
        fileVersionId, projectId, organizationId, actorId, canWrite, canCreateIssue: canCreate, partId, releaseNodeId, draftId, revisionNumber,
        ...(carriedNode ? { issueReleaseNodeId: carriedNode } : {}),
        ...(pinsTransport ? { transport: pinsTransport } : {}),
      }),
      onPins: setHostPins,
    }
  }, [pinsHostKey, pinsTransport])
  // Pins removed here (menu C's Remove pin): their Issue stays open, now with no pin on this file (47.5).
  const [removedHere, setRemovedHere] = useState<ReadonlySet<string>>(() => new Set())
  // Card 4.1b: the header's status spot (39 F1A, CC4, CC14): "Rev N · " + the lab's mode word from host.setMode,
  // "View" while the model prepares, loads or failed, nothing in 2D or with no model (no lab viewer mounted). The
  // header hears the viewer whenever it exists, kept under 2D too (4.6), and only hides the word there.
  const [modeWord, setModeWord] = useState<{ viewer: Viewer; word: string } | null>(null)
  // The lab's model state belongs to the file version it loads (4.7b review). The kept viewer loads the next file
  // version in place, and only emits `preparing` or `loading` for it after the file's settings and bundle reads, so
  // until then (and for a late `ready` or `failed` of the old load) the state of the file on show is unknown: not
  // ready, not failed. The load's file version is the last 3D target's: the kept host loads nothing under 2D, so 3D
  // to 2D and back on the same version keeps its state.
  const [modelState, setModelState] = useState<{ viewer: Viewer; fileVersionId: string; state: string } | null>(null)
  const labFileVersionRef = useRef(target.mode === '3d' ? target.fileVersionId : null)
  useLayoutEffect(() => { if (target.mode === '3d') labFileVersionRef.current = target.fileVersionId })
  const reportModeWord = useCallback((word: string) => {
    const viewer = labViewerRef.current
    if (viewer) setModeWord({ viewer, word })
  }, [])
  useEffect(() => {
    if (!labViewer) return
    // A new viewer's first load is the file on show when it arrived, so its first event counts whatever the state.
    const firstFileVersionId = labFileVersionRef.current
    return labViewer.on('model', ({ state }) => {
      const fileVersionId = labFileVersionRef.current
      if (fileVersionId === null) return
      setModelState((current) => {
        const known = current?.viewer === labViewer ? current : null
        // A load starts: its state belongs to the file version the viewer now loads. The lab repeats `loading` with
        // byte counts (2.16c), so the same state for the same version keeps the object (no re-render per chunk).
        if (state === 'preparing' || state === 'loading') {
          if (known?.fileVersionId === fileVersionId && known.state === state) return known
          return { viewer: labViewer, fileVersionId, state }
        }
        // A load ends: it is the started load's, whichever file shows now (an old load's late end stays with it).
        if (known) return known.state === state ? known : { ...known, state }
        return fileVersionId === firstFileVersionId ? { viewer: labViewer, fileVersionId, state } : current
      })
    })
  }, [labViewer])
  const currentState = modelState?.viewer === labViewer && modelState?.fileVersionId === target.fileVersionId
    ? modelState.state : null
  // The index of the file on show (show-cad-indexing-progress design Decision 4; AUTHORING C7): the viewer's host hands
  // its indexing store once per viewer (the setter is stable, and the provider sits above the kept viewer). While the
  // file on show is a view whose index is being made, or has failed, the controls here that need a pin act on nothing
  // and say the viewer engine's own sentence: `indexWaits` is null when nothing waits, else whether indexing failed.
  const [indexing, setIndexing] = useState<LabViewerIndexing | null>(null)
  const indexingSnapshot = useSyncExternalStore(
    indexing ? indexing.subscribe : noPinsSubscribe,
    () => indexing?.snapshot() ?? null,
    () => null,
  )
  const indexingPhase = labCard && indexingSnapshot?.fileVersionId === target.fileVersionId ? indexingSnapshot.phase : 'none'
  const indexWaits = useMemo(
    () => (indexingPhase === 'none' ? null : { failed: indexingPhase === 'failed' }),
    [indexingPhase],
  )
  const currentWord = modeWord?.viewer === labViewer ? modeWord?.word ?? null : null
  // The mode word only once the file on show is in; "View" while it prepares, loads, failed or is not known yet.
  const statusWord = !labCard ? null : currentState === 'ready' && currentWord ? currentWord : 'View'
  /** Shows the Issue content: the lab card on a 3D screen, the app's own sidecard otherwise. */
  const openSidecard = useCallback(() => {
    if (labCardRef.current) labCardRef.current.commands.sideCard.open()
    else setSidecardOpen(true)
  }, [])
  // Folded for an armed placement (overlay mode): still mounted, hidden and
  // inert, so its local edits survive; a manual collapse unmounts it.
  const [foldedIntent, setFoldedIntent] = useState<string | null>(null)
  const sidecardShown = sidecardOpen && foldedIntent === null
  const sidecardButton = useRef<HTMLButtonElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [sidecardPanel, setSidecardPanel] = useState<ViewerIssueSidecardPanel | null>(null)
  const [chromeInlineEndInset, setChromeInlineEndInset] = useState(0)
  const measurementGeneration = useRef(0)
  const reportSidecardPanel = useCallback((panel: ViewerIssueSidecardPanel | null) => {
    const measured = panel?.mode === 'overlay' ? panel : null
    setSidecardPanel((current) => (
      current?.element === measured?.element && current?.mode === measured?.mode ? current : measured
    ))
  }, [])
  const publicationViewport = useViewerIssuePlacementPort({
    confirmBeforeLeave,
    host: issueHost,
    issueList,
    onSelectionVisible: openSidecard,
    placement: publicationPlacement,
    target,
  })
  const issueViewport = useViewerIssueMovementPort({
    base: publicationViewport.issueViewport ?? issueList?.issueViewport ?? null,
    controller: pinController,
  })
  const publicationComposer = publicationPlacement?.kind === 'new'
    && publicationViewport.publicationArmed
    && publicationViewport.cancelPublication
    && issueHost && issueList && publicationPlacement?.temporaryGeometry
    && viewerIssuePublicationGeometryMatchesTarget(target, publicationPlacement.temporaryGeometry)
    ? <ViewerIssuePublicationComposer
        host={issueHost}
        issueList={issueList}
        onLeave={onClose}
        placement={{ ...publicationPlacement, onCancel: publicationViewport.cancelPublication }}
        target={target}
      />
    : null
  const repinForm = publicationPlacement?.kind === 'existing'
    && publicationViewport.publicationArmed
    && publicationPlacement.temporaryGeometry
    && viewerIssuePublicationGeometryMatchesTarget(target, publicationPlacement.temporaryGeometry)
    ? <PinPlacingForm
        ask={publicationPlacement.ask}
        geometry={publicationPlacement.temporaryGeometry}
        onBusyChange={setPlacing}
        onCancel={publicationPlacement.onCancel}
        onPlaced={(issue) => {
          if (issue && onRepinCommitted?.(issue)) pinController?.clearRemoved()
          publicationPlacement.onCancel()
        }}
      />
    : null
  // Place Pin on 3D (5.3; 39 P1A): a placing click's draft opens the app's New issue form in the card, About locked
  // with the target line; Publish goes through the app's publication (POST .../pins), the pin takes the draft's place
  // with the lab's "Pin saved" line and the card returns to the list (the new tile where the server's order puts it,
  // 58.7); Cancel ends the draft; the form's own discard question answers the lab's Escape (C8).
  const draftSession = pinsSnapshot?.draft ?? null
  useLayoutEffect(() => {
    if (!canCreateIssue) {
      hostPins?.draft.cancel()
      labViewer?.commands.pins.stopPlace?.()
    }
  }, [canCreateIssue, hostPins, labViewer])
  const labComposer = canCreateIssue && labPins && draftSession && issueHost && issueList
    ? <ViewerIssuePublicationComposer
        host={issueHost}
        issueList={issueList}
        key={`lab-draft-${draftSession.id}`}
        onLeave={onClose}
        placement={{
          kind: 'new',
          issueId: null,
          intentId: `lab-draft-${draftSession.id}`,
          choices: [],
          chooserOpen: false,
          temporaryGeometry: draftSession.geometry,
          targetLine: draftSession.targetLine,
          title: draftSession.title,
          severity: null,
          onChoose: () => {},
          onCancel: () => labPins.draft.cancel(draftSession.id),
          onPlace: () => {},
          onPresentationChange: (values) => labPins.draft.present(values),
          onPublished: (issue) => {
            labPins.published(issue, draftSession.id)
            // Back to the list (P1A cell A4): the new issue is not opened; the lab's line says it was saved.
            issueList.selectIssue(null)
          },
        }}
        target={target}
      />
    : null
  // The opened Issue's pin line on 3D (D7; lab-pin-line.ts): "Pinned on this model" with the lab's own Pin actions,
  // Move spot and Reset head (2.37; the app's Move marker, Move anchor and Remove pin are not offered, menu C keeps
  // Remove pin); "Pinned on rev N" with "Open rev N", the revision trip (5.11b); "No pin on this file" with Place Pin,
  // which arms the lab's placing for the Issue (5.7, 39 R6A).
  const openIssueId = issueList?.selected?.id ?? null
  // The opened Issue's "Raised from {name}" line (5.13; batch-1 R6 13A): the callout its pin names, as the lab names it;
  // on another revision's model "… on rev N" (R4 12A), read from that revision's callouts once per opened Issue.
  const raisedFromIssue = openIssueId
    ? ((discussion?.issue?.id === openIssueId ? discussion.issue : issueList?.selected) ?? null) as unknown as
      IssueProjectionWire | null
    : null
  const raisedFrom = useLabRaisedFrom({
    host: labPins,
    issue: raisedFromIssue,
    listFileVersionId: pinsSnapshot?.fileVersionId ?? null,
    shownFileVersionId: pinsSnapshot?.shownFileVersionId ?? null,
    revisionOf: (issueId) => pinsSnapshot?.list?.revisionStopOf(issueId) ?? null,
    calloutsVersion: pinsSnapshot?.calloutsVersion ?? 0,
  })
  // A pin off this model (card 5.2b; 49 8A, PK21 A): the lab list's "On 2D" Issue reads "Pinned on the drawing", a fold
  // Issue where its pin is ("Pinned on the draft model"), with no Place Pin. The "On 2D" one takes View pin, the head's
  // 3D | 2D toggle to this revision's drawing (R326; the Issue stays open, CC95), turned to its pin there, as the
  // canvas's View pin opens the viewer at the pin (`CanvasIssuePinLine`); not while a pin is being placed, and not on a
  // draft's own file, whose other view is the draft's drawing, not the revision's (3.11e A2). The set and the Issue's
  // pin fields come from the same list read (5.2b review fix 1), so another person's change updates the line.
  const pinLine = labPins && openIssueId ? labPinLine({
    host: labPins,
    issueId: openIssueId,
    list: pinsSnapshot?.list ?? null,
    listFileVersionId: pinsSnapshot?.fileVersionId ?? null,
    shownFileVersionId: pinsSnapshot?.shownFileVersionId ?? null,
    removedHere: removedHere.has(openIssueId),
    selected: issueList?.selected ?? null,
  }) : null
  const viewDrawingPin = pinLine?.kind === 'offModel' && pinLine.set === 'onDrawing' && openIssueId && onSwitchView
    && viewTarget.mode === '3d' && !target.draftOwn && !placing
    ? () => runAfterGuard(() => {
        issueList?.focusPinOnSwitch?.(openIssueId)
        publicationViewport.cancelPublication?.()
        onSwitchView('2d')
      })
    : undefined
  const runOpenRevision = useCallback((issueId: string, stop: RevisionStop) => {
    if (!openRevision) return
    runAfterGuard(() => openRevision({ issueId, ...stop }))
  }, [openRevision, runAfterGuard])
  // An Issue of another revision (a trip's carried Issue on rev N) takes no pin on this revision's file: the API
  // refuses it (422), so no Place Pin (PK21 A; 5.11b review fix 1).
  const placeOffered = !(issueList?.selected?.release_node_id && !target.draftId
    && issueList.selected.release_node_id !== target.nodeId)
  const labFootController = labPins && pinController && openIssueId ? labPinFootPort(pinController, pinLine, {
    host: labPins,
    issueId: openIssueId,
    placeDisabledReason: pinController.placeDisabledReason ?? null,
    placeOffered,
    ...(viewDrawingPin ? { viewOffModelPin: viewDrawingPin } : {}),
    ...(openRevision ? { openRevision: (stop: RevisionStop) => runOpenRevision(openIssueId, stop) } : {}),
    ...(openRevisionDisabledReason ? { openRevisionDisabledReason } : {}),
  }) : pinController
  // While the model on show waits for its index, the opened Issue reads the engine's sentence for "The pin" in place
  // of its pin line and its Pin actions (design Decision 4): where the pin is cannot be known, and nothing can act on it.
  const footController = labPins && labFootController && indexWaits
    ? { ...labFootController, waitingReason: indexingReason(INDEXING_TOOLS.pin, indexWaits) }
    : labFootController
  const labList = useMemo<ViewerLabIssueList | null>(
    () => (labPins ? { mount: labPins.mountList, state: pinsSnapshot?.list ?? null, retry: labPins.retry } : null),
    [labPins, pinsSnapshot],
  )
  // On 3D the lab's list is the list (5.11 review fix 3): an opened Issue is outside the current filters only when the
  // lab list's sets, as read, do not hold it (a fold tile, a rev N tile, an Issue whose pin was just removed are all
  // in them). The app's own list reads only the pinned set here, so its judgement does not apply.
  const labListState = pinsSnapshot?.list ?? null
  const listSession = useMemo(() => {
    if (!issueList || !labPins) return issueList
    const selected = issueList.selected
    const selectedExcluded = Boolean(selected && labListState?.read && !labListState.loading
      && !labListState.has(selected.id))
    return selectedExcluded === issueList.selectedExcluded ? issueList : { ...issueList, selectedExcluded }
  }, [issueList, labPins, labListState])
  // The opened Issue's "…" Delete on 3D goes the tile trash's way (5.12; R4-3A, 59.2 A): the page's one confirm with
  // the images (CC98), then the lab's own delete path and its line "Issue deleted: {title}." (L15).
  const labDelete = labPins ? labPins.deleteIssue : undefined
  const panelHost = issueHost && issueList
    ? {
        ...issueHost,
        renderContent: () => labComposer ?? publicationComposer
          ?? <ViewerIssueListContent carryRevision={carryRevision} noModel={noModel} session={listSession ?? issueList}
            discussion={discussion} labList={labList} onDeleteIssue={labDelete} pinController={footController}
            raisedFrom={raisedFrom} />,
        ...(issueList.selected && discussion ? {
          renderReadLossContent: () => <ViewerIssueListContent carryRevision={carryRevision} noModel={noModel}
            session={listSession ?? issueList} discussion={discussion} labList={labList} onDeleteIssue={labDelete}
            pinController={footController} raisedFrom={raisedFrom} />,
        } : {}),
      }
    : issueHost
  // The lab card's head (L11; 40.7A, 39 X1A, CC3): "Issues" with the chip at the open tab's count, hidden at zero;
  // "‹ Issues" with no chip while an Issue or the New issue form is open. Its Back is the content's own Back (hidden
  // under the lab head, CC1 and CC2), so the app's discard questions ask as they do today.
  const composing = Boolean(publicationComposer || labComposer)
  const selectedIssueId = issueList?.selected?.id ?? null
  // The head's chip is the open tab's count of every Issue in it (39 X1A): the lab list's on 3D.
  const bucketCount = labPins
    ? pinsSnapshot?.list?.headCount ?? null
    : issueList?.counts ? issueList.counts[issueList.bucket] : null
  const listRef = useRef(issueList)
  useLayoutEffect(() => { listRef.current = issueList })
  // Where the focus goes after the head's Back (4.4 review): the lab's Back goes with the Issue face, so once the
  // list is back the tile of the Issue just left takes the focus, as the app's own card does. A Keep in the discard
  // question leaves the Issue open and the focus in it. Card 5.36 (CC212, 2.19 smoke C19-1): `closePin` once the
  // leave from an opened Issue is allowed, so the lab's pin closes when the list is back.
  const headBackReturn = useRef<{ issueId: string | null; from: Element | null; closePin?: boolean } | null>(null)
  // The content's own back (5.8b): the open Issue's, or the New issue form's, registered through IssueHeadBackContext.
  const contentBack = useRef<IssueHeadBackRegistration | null>(null)
  const issueHeadBack = useMemo<IssueHeadBack>(() => ({
    register(registration) {
      contentBack.current = registration
      return () => { if (contentBack.current === registration) contentBack.current = null }
    },
    headBack: Boolean(labCard),
    // The lab head's Back (`#side-card-back`, the lab's own id in its side card).
    focusHeadBack() {
      labCard?.slots.sideCardBody.closest('#side-card')?.querySelector<HTMLElement>('#side-card-back')?.focus()
    },
  }), [labCard])
  useLayoutEffect(() => {
    if (!labCard) return
    if (composing || selectedIssueId) {
      if (headBackReturn.current && headBackReturn.current.issueId !== selectedIssueId) headBackReturn.current = null
      labCard.commands.sideCard.setHead({
        title: 'Issues',
        count: null,
        back: () => {
          const from = document.activeElement
          headBackReturn.current = { issueId: composing ? null : selectedIssueId, from }
          // The lab's Back goes with the Issue face: blur it first, so the list's own focus return finds the page and
          // puts the focus on the tile just left (4.4 review).
          if (from instanceof HTMLElement && !labCard.slots.sideCardBody.contains(from)) from.blur()
          const own = contentBack.current
          const run = own?.back ?? (() => listRef.current?.selectIssue(null))
          // Card 5.36 (CC212, C19-1): leaving an opened Issue (not the New issue form) also closes the lab's pin,
          // through the contract's `pins.close()` (lab 2.71), which the app's own back never did: the marker, the
          // tile and the lit part stayed selected until Escape. It runs once the Issue has really left (the list
          // effect below), so a Keep in the Issue's own "Discard this comment draft?" closes nothing either.
          // Marked before the back runs, in case the list comes back at once.
          const back = () => {
            if (!composing && selectedIssueId && headBackReturn.current) headBackReturn.current.closePin = true
            run()
          }
          // The New issue form asks its own guard; an Issue goes through the app's guarded path (the discard
          // questions of what the card holds). A Keep leaves the Issue open and the focus back on the head's Back.
          if (own?.guarded) {
            back()
            return
          }
          void confirmBeforeLeave().then((allowed) => {
            if (allowed) back()
            else if (from instanceof HTMLElement && from.isConnected) from.focus()
          })
        },
      })
      return
    }
    // Zero hides the chip and the rail's bubble; null keeps the lab's last count, so only while none is known yet.
    labCard.commands.sideCard.setHead({ title: 'Issues', count: bucketCount ?? null })
    const pending = headBackReturn.current
    headBackReturn.current = null
    if (!pending) return
    // Card 5.36: the Issue left by the head's Back: the lab's pin closes with it ("Pin closed.", pinclose).
    if (pending.closePin) labCard.commands.pins.close()
    const active = document.activeElement
    if (active && active !== document.body && active !== pending.from) return
    const list = labCard.slots.sideCardBody.querySelector<HTMLElement>('.mnt-viewer-issue-list')
    const tile = viewerIssueTile(list, pending.issueId)
    focusListReturn(tile, list, active instanceof HTMLElement ? active : null)
  }, [bucketCount, composing, confirmBeforeLeave, labCard, selectedIssueId])
  const issueHostKey = issueHost
    ? JSON.stringify(issueList ? [
        issueHost.actorId, issueHost.organizationId, issueHost.projectId,
        target.partId, target.nodeId, target.revisionNumber, target.checkinId,
        target.draftId ?? null, issueList.issueViewport.scope.operationEpoch,
        issueHost.canRead, issueHost.canWrite,
      ] : [viewerIssueContextKey(issueHost, target), issueHost.canRead, issueHost.canWrite])
    : null
  const targetViewKey = issueHost ? viewerIssueContextKey(issueHost, target) : null
  useLayoutEffect(() => {
    const generation = ++measurementGeneration.current
    const stage = stageRef.current
    const panel = sidecardPanel?.element ?? null
    const mode = sidecardPanel?.mode ?? null
    const update = () => {
      if (measurementGeneration.current !== generation) return
      const next = sidecardShown
        ? viewerIssueChromeInlineEndInset(stage, panel, mode) : 0
      setChromeInlineEndInset((current) => current === next ? current : next)
    }
    update()
    if (!sidecardShown || mode !== 'overlay' || !stage || !panel
      || !stage.isConnected || !panel.isConnected) {
      return () => {
        if (measurementGeneration.current === generation) measurementGeneration.current += 1
      }
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    const updateAfterTransform = (event: TransitionEvent) => {
      if (event.target !== panel || event.propertyName !== 'transform') return
      update()
    }
    observer?.observe(stage)
    observer?.observe(panel)
    panel.addEventListener('transitionend', updateAfterTransform)
    panel.addEventListener('transitioncancel', updateAfterTransform)
    window.addEventListener('resize', update)
    return () => {
      if (measurementGeneration.current === generation) measurementGeneration.current += 1
      observer?.disconnect()
      panel.removeEventListener('transitionend', updateAfterTransform)
      panel.removeEventListener('transitioncancel', updateAfterTransform)
      window.removeEventListener('resize', update)
      setChromeInlineEndInset(0)
    }
  }, [sidecardShown, sidecardPanel, targetViewKey])
  const stageStyle = {
    '--viewer-issue-chrome-inline-end-inset': `${chromeInlineEndInset}px`,
  } as CSSProperties
  // The revision trip's arrival (5.11b): once rev N's model is on screen with the Issue's pin, the model turns to it,
  // once per arrival; the way back (no trip) turns nothing (PK9 A) and cancels a turn still waiting.
  // Each arrival is handed to the host once (5.11b review fix 2): the head's 2D and back on a trip (`labPins` is null
  // in 2D) neither turns again nor reopens the Issue (F4A, CC95); Back, then Forward, is a new hand-over.
  const tripArrival = revisionTrip
    ? JSON.stringify([revisionTrip.arrival, revisionTrip.issueId, revisionTrip.toFileVersionId]) : null
  const handedArrival = useRef<{ pins: HostPins; arrival: string } | null>(null)
  useEffect(() => {
    if (!labPins) return
    if (!tripArrival) {
      if (!handedArrival.current) return
      handedArrival.current = null
      labPins.turnOnArrival(null)
      return
    }
    const handed = handedArrival.current
    if (handed?.pins === labPins && handed.arrival === tripArrival) return
    handedArrival.current = { pins: labPins, arrival: tripArrival }
    const [, issueId, fileVersionId] = JSON.parse(tripArrival) as [string, string, string]
    labPins.turnOnArrival({ issueId, fileVersionId })
  }, [labPins, tripArrival])
  const requestViewerClose = useCallback(() => runAfterGuard(onClose), [onClose, runAfterGuard])
  // The lab's list and pins drive the app's Issue content (5.11): a tile or a pin head opens its Issue in the card,
  // through the discard questions of what the card holds. A tile click turns to the pin too, and the lab says so with
  // its own `pinopen`: one opening, one question.
  const openingIssue = useRef<string | null>(null)
  const openIssue = useCallback((issue: IssueProjectionWire) => {
    if (openingIssue.current === issue.id || listRef.current?.selected?.id === issue.id) return
    openingIssue.current = issue.id
    queueMicrotask(() => { if (openingIssue.current === issue.id) openingIssue.current = null })
    runAfterGuard(() => listRef.current?.selectIssue(issue))
  }, [runAfterGuard])
  const refreshAppList = useCallback(() => { refreshIssueList?.() }, [refreshIssueList])
  useLayoutEffect(() => {
    if (!labPins) return
    labPins.setHandlers({
      onOpenIssue: (issue) => { if (issue) openIssue(issue) },
      onIssueDeleted: (issueId) => {
        if (listRef.current?.selected?.id === issueId) listRef.current.selectIssue(null)
        refreshAppList()
      },
      // A refused delete from the tile's trash or the "…" (5.12): the screen hears a lost access first, as the card's
      // own delete told it (5.12 review fix 2); its confirm has closed, so the app's own words say why in a toast, as a
      // refused Archive does (DF15), in the viewer's lane (5.8).
      onDeleteRefused: (_issueId, error) => {
        try {
          issueHost?.reportAccessRefusal?.(error)
        } catch (reason) {
          (globalThis.reportError ?? console.error)(reason)
        }
        toast.error(issueRefusalLine(error, 'delete'))
      },
      onPinRemoved: (issueId) => {
        setRemovedHere((current) => new Set(current).add(issueId))
        refreshAppList()
      },
      onPinPlaced: (issueId) => {
        setRemovedHere((current) => {
          if (!current.has(issueId)) return current
          const next = new Set(current)
          next.delete(issueId)
          return next
        })
        refreshAppList()
      },
      // The New issue form's own discard question (C8): the card's guards, the form's among them.
      askDraftDiscard: () => confirmBeforeLeave(),
      // Enter over the viewer with the draft open (2.48's `host.submitDraft`, call 16): the form's own Publish (5.14).
      submitDraft: () => submitDraft?.(),
    })
  })
  useEffect(() => {
    if (!labCard || !labPins) return
    return labCard.on('pinopen', ({ issueId }) => {
      const issue = labPins.issueOf(issueId) ?? listRef.current?.issues.find((candidate) => candidate.id === issueId)
      if (issue) openIssue(issue)
    })
  }, [labCard, labPins, openIssue])
  // The node side card's "Place Pin" (card 5.11c; 5.7's 39 R7A): the viewer opens ready to place, through the lab's
  // placing for that Issue (the fold's Place Pin path); the save or Escape ends it, and the app's intent with it.
  const nodePlace = useLabPlaceFromNode({
    viewer: labCard,
    pins: labPins,
    target: viewTarget,
    publication: publicationPlacement,
    placement: accessiblePinPlacement,
    openIssueId,
    pinLine,
    placeOffered,
    placeDisabledReason: pinController?.placeDisabledReason ?? null,
    openIssue,
    findIssue: (issueId) => labPins?.issueOf(issueId)
      ?? listRef.current?.issues.find((candidate) => candidate.id === issueId) ?? null,
    listState: pinsSnapshot?.list ?? null,
  })
  const cancelNodePlace = nodePlace.cancelPending
  // The app's tabs and filters drive the lab's list (D7, 14.1): the bucket, and the search, Kind and Severity as read
  // (the title once typing pauses). The list keeps the server's order (58.7).
  const listBucket = issueList?.bucket ?? null
  const listTitle = issueList ? issueListTitleQuery(issueList.readFilters) : ''
  const listKinds = issueList?.readFilters.kinds.join(',') ?? ''
  const listSeverities = issueList?.readFilters.severities.join(',') ?? ''
  useEffect(() => {
    if (!labPins || !listBucket) return
    labPins.setBucket(listBucket)
    labPins.setQuery({
      ...(listTitle ? { titleQuery: listTitle } : {}),
      kinds: (listKinds ? listKinds.split(',') : []) as NonNullable<Parameters<HostPins['setQuery']>[0]['kinds']>,
      severities: (listSeverities ? listSeverities.split(',') : []) as NonNullable<Parameters<HostPins['setQuery']>[0]['severities']>,
    })
  }, [labPins, listBucket, listKinds, listSeverities, listTitle])
  const dismissSidecard = () => runAfterGuard(() => {
    setSidecardOpen(false)
    sidecardButton.current?.focus()
    queueMicrotask(() => sidecardButton.current?.focus())
  })
  // The spot belongs to the ask it was put down for and to the view it sits
  // on: the head's toggle drops it, so a pin lands only where it is shown
  // (review, parity 2, code 7).
  const heldGeometry = held && held.ask === ask && held.geometry.fileVersionId === target.fileVersionId
    ? held.geometry
    : null
  const viewerPlacement = accessiblePinPlacement && ask
    ? {
        ...accessiblePinPlacement,
        held: heldGeometry,
        heldSeverity,
        onPlace: (geometry: MasterNodeTreePinGeometry) => setHeld({ ask, geometry }),
      }
    : accessiblePinPlacement
  const holding = heldGeometry !== null
  // The model that landed on the no-model view's revision swaps in by itself (62.33 A), as the head's toggle would:
  // through its guard, and only while the panel is not in use, so nothing typed or half-placed changes target under
  // the person (4.3b review fix 2). An open Issue (its reply, title or outcome), the New issue form, or a pin being
  // placed holds it; back on the list, it moves. A 2D press meanwhile drops it (the route re-reads the view).
  const publicationArmed = Boolean(publicationViewport.publicationArmed)
  const modelMoveHeld = composing || selectedIssueId !== null || holding || placing || publicationArmed
  useEffect(() => {
    if (!noModel || !moveToModel || modelMoveHeld) return
    runAfterGuard(moveToModel)
  }, [modelMoveHeld, moveToModel, noModel, runAfterGuard])
  // Escape stops an Issue placement not yet put down (PIN-02); the key
  // listener reads the latest one.
  const cancelPublication = publicationViewport.cancelPublication ?? publicationPlacement?.onCancel
  const stopPlacing = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    stopPlacing.current = publicationPlacement && !publicationPlacement.temporaryGeometry && cancelPublication
      ? () => runAfterGuard(cancelPublication)
      // The node's Place Pin not yet handed to the lab (5.11c): Escape ends it.
      : cancelNodePlace
  })
  // The viewer's own Place Pin (PIN-02): a new Issue on the file on show,
  // through the node's source the opener carried and the same chooser.
  const [publicationSourceId] = useState(() => crypto.randomUUID())
  const carriedPinSource = viewerPublication?.pinSource ?? null
  const pinSource = carriedPinSource && carriedPinSource.choices.length > 0
    && carriedPinSource.choices.every((choice) => samePinResource(choice.target, target))
    ? carriedPinSource
    : null
  const publicationRoute = viewerPublication?.route
  const registerPublicationSource = Boolean(pinSource && publicationRoute)
  useLayoutEffect(() => (
    registerPublicationSource ? publicationRoute?.registerSource(publicationSourceId) : undefined
  ), [publicationRoute, publicationSourceId, registerPublicationSource])
  // The file on show as the viewer's own processing reads it: the source was
  // taken when the viewer opened and may not have known the model was ready.
  type ShownFileReport = { fileVersionId: string; ready: boolean; failed?: boolean }
  const [shownFileReport, setShownFileReport] = useState<ShownFileReport | null>(null)
  const reportShownFile = useCallback((report: ShownFileReport) => {
    setShownFileReport((current) => current?.fileVersionId === report.fileVersionId
      && current.ready === report.ready && Boolean(current.failed) === Boolean(report.failed)
      ? current : report)
  }, [])
  // A model in the lab viewer is read by the lab's own model state (4.7b): ready once the model is in, failed on a
  // failed conversion; drawings keep the viewer's own processing read.
  const labShownReport: ShownFileReport | null = labCard ? {
    fileVersionId: target.fileVersionId, ready: currentState === 'ready', failed: currentState === 'failed',
  } : null
  const shownReport = labShownReport
    ?? (shownFileReport?.fileVersionId === target.fileVersionId ? shownFileReport : null)
  const shownFileReady = shownReport?.ready ?? null
  const sourceChoice = pinSource?.choices.find((choice) => samePinFile(choice.target, target)) ?? null
  // Only a file the source lists as still processing yields to the viewer's
  // ready file. A file the source refuses for another reason, or leaves out
  // on purpose (a draft's revision fallback model, a draft with no drawing),
  // stays refused.
  const waitsForProcessing = Boolean(sourceChoice && !sourceChoice.enabled
    && pinSourceProcessingRefusal(sourceChoice.disabledReason))
  const shownChoice = sourceChoice?.enabled
    ? sourceChoice
    : sourceChoice && waitsForProcessing && shownFileReady
      ? { target: sourceChoice.target, enabled: true, disabledReason: null }
      : null
  const requestChoices = pinSource && sourceChoice && shownChoice
    ? pinSource.choices.map((choice) => choice === sourceChoice ? shownChoice : choice)
    : []
  const placePinDisabledReason = issueHost && (!issueHost.canRead || !issueHost.canWrite)
    ? issueHost.writeDisabledReason ?? issueHost.readDisabledReason ?? 'Issue changes are unavailable.'
    : !carriedPinSource || !publicationRoute
      ? NO_PIN_SOURCE_REASON
      : !pinSource || !sourceChoice
        ? FILE_UNAVAILABLE_FOR_PIN_REASON
        : shownChoice
          ? null
          // The viewer's own read wins for the file on show: a failed display
          // reads as the side card words it, one still running as processing.
          // A model on show that waits for its index reads the engine's
          // sentence for Place Pin, the failed one after a failed indexing.
          : waitsForProcessing && shownReport
            ? indexWaits ? indexingReason(INDEXING_TOOLS.placePin, indexWaits)
              : shownReport.failed ? PIN_SOURCE_MODEL_FAILED_REASON : PIN_SOURCE_MODEL_PROCESSING_REASON
            : sourceChoice.disabledReason ?? FILE_UNAVAILABLE_FOR_PIN_REASON
  const intentUnderWay = Boolean(publicationPlacement || viewerPublication?.pending)
  // Where the focus goes back when a placement stops before a pin is put
  // down: the control that started it, else the toolbar's Place Pin.
  const placePinControl = useRef<HTMLSpanElement>(null)
  const placementStarter = useRef<HTMLElement | null>(null)
  const placePin: MasterNodeTreeViewerPlacePin = {
    active: intentUnderWay,
    disabledReason: placePinDisabledReason,
    controlRef: placePinControl,
    ...(placePinDisabledReason === null && pinSource && publicationRoute ? {
      onStart: () => {
        // One intent at a time: a placement, a moving pin or a command in
        // flight keeps the viewer as it is.
        if (intentUnderWay || accessiblePinPlacement || pinController?.movement
          || holding || placing) return
        const starter = document.activeElement
        placementStarter.current = starter instanceof HTMLElement && starter !== document.body ? starter : null
        publicationRoute.request(publicationSourceId, {
          target,
          alternate: requestChoices.find((choice) => !samePinFile(choice.target, target))?.target ?? null,
          fileVersionId: target.fileVersionId,
          initialGeometry: null,
          publication: { kind: 'new', issueId: null, choices: requestChoices },
          pinSource,
        })
      },
    } : {}),
  }
  // Overlay mode (narrow): the sidecard steps aside while an Issue placement
  // is armed, so the placement chrome has the whole viewport, and comes back
  // when the pin is placed or placing stops (Jimmy, 23 Sep 2026). Collapse
  // keeps the selection. Dock mode is unchanged.
  const narrow = useMediaQuery(MNT_NARROW_QUERY)
  // The lab card is its own non-modal overlay under 1280 (39 F8A): nothing folds it for a placement.
  const overlayMode = narrow && Boolean(issueHost) && !labCard
  const armedIntent = publicationViewport.publicationArmed && publicationPlacement
    ? publicationPlacement.intentId : null
  const temporaryGeometry = publicationPlacement?.temporaryGeometry ?? null
  const placementKind = publicationPlacement?.kind ?? null
  // Stop placing, Escape or the chooser's Cancel end an intent with no pin
  // put down and take their control away: the focus goes back to where the
  // placement started, not to the page.
  const endingIntent = useRef<{ intentId: string; held: boolean } | null>(null)
  const publicationIntentId = publicationPlacement?.intentId ?? null
  useEffect(() => {
    if (publicationIntentId) {
      endingIntent.current = { intentId: publicationIntentId, held: Boolean(temporaryGeometry) }
      return
    }
    const ended = endingIntent.current
    endingIntent.current = null
    if (!ended || ended.held) return
    const starter = placementStarter.current
    placementStarter.current = null
    const focused = document.activeElement
    if (focused && focused !== document.body && focused.isConnected) return
    const usable = (element: HTMLElement | null | undefined): element is HTMLElement => Boolean(element
      && element.isConnected && !element.closest('[inert],[hidden]')
      && !(element instanceof HTMLButtonElement && element.disabled))
    const toolbarPlacePin = placePinControl.current?.querySelector('button')
    const next = [starter, toolbarPlacePin, sidecardButton.current].find(usable)
    next?.focus()
  }, [publicationIntentId, temporaryGeometry])
  // The intent last folded for: a sidecard reopened by hand stays open.
  const lastFoldedIntent = useRef<string | null>(null)
  useEffect(() => {
    if (foldedIntent && foldedIntent !== armedIntent) {
      // Placed, stopped or cancelled: the sidecard comes back as it was.
      queueMicrotask(() => setFoldedIntent((current) => current === foldedIntent ? null : current))
      return
    }
    if (!armedIntent || !overlayMode || !sidecardOpen || foldedIntent || temporaryGeometry
      || lastFoldedIntent.current === armedIntent) return
    lastFoldedIntent.current = armedIntent
    const panel = document.getElementById('mnt-viewer-issue-sidecard')
    const focusInside = Boolean(panel && document.activeElement && panel.contains(document.activeElement))
    queueMicrotask(() => {
      setFoldedIntent(armedIntent)
      if (focusInside) sidecardButton.current?.focus()
    })
  }, [armedIntent, foldedIntent, overlayMode, sidecardOpen, temporaryGeometry])
  useEffect(() => {
    // The pin put down: a new Issue's composer shows in the sidecard. In
    // overlay mode an existing Issue's form sits on the stage, so its
    // sidecard waits for the placement to end, when the Issue shows.
    if (temporaryGeometry && !(overlayMode && placementKind === 'existing')) {
      queueMicrotask(() => {
        setFoldedIntent(null)
        openSidecard()
      })
    }
  }, [openSidecard, overlayMode, placementKind, temporaryGeometry])
  useEffect(() => {
    if (issueCanWrite !== false) return
    queueMicrotask(() => {
      setHeld(null)
      setHeldSeverity(null)
      setPlacing(false)
    })
  }, [issueCanWrite])
  // Escape on the viewer (card 4.5b; 18.2B, 19.2A, R1 C12, CC61): one listener, in the capture phase so it runs
  // ahead of the panel's own. An open app dialog or a field keeps its Escape (19.1B). Otherwise the lab's ladder takes
  // the first rung through `commands.escape()`; only when it has nothing left does the app act: a spot put down, or
  // its command in flight, then an Issue placement not yet put down (PIN-02). The event is stopped whenever a rung is
  // taken, so the lab's own key listener never takes a second one (CC61). At the bottom nothing happens: Escape never
  // closes the viewer; Close in the header is the only way out (18.2B, 19.5A).
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (appDialogOpen()) return
      const inside = event.target instanceof Element ? event.target : null
      if (isViewerTextEntry(inside)) return
      // An open app menu (the panel's Filter menu) closes on its own Escape, a menu rung ahead of the ladder.
      if (inside?.closest('[role="menu"], [role="listbox"]') || appMenuOpen()) return
      const taken = () => {
        event.preventDefault()
        event.stopPropagation()
      }
      const viewer = labCardRef.current
      // A held Escape takes one rung, not the whole ladder (the lab's rule): its repeats go nowhere on a 3D screen.
      if (viewer && event.repeat) {
        taken()
        return
      }
      if (viewer && viewer.commands.escape()) {
        taken()
        return
      }
      if (holding || placing) {
        // The ask holds its own Escape when the keyboard is inside it.
        if (inside?.closest('.mnt-viewer-takeover__pin-form')) return
        taken()
        // While the pin is being placed the ask owns Escape, whatever has focus: the answer lands and is said.
        // Otherwise the pin put down goes first, and the viewer waits for a click again.
        if (!placing) setHeld(null)
        return
      }
      if (stopPlacing.current) {
        taken()
        stopPlacing.current()
      }
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [holding, placing])

  return (
    <IssueHeadBackContext.Provider value={issueHeadBack}>
    <section
      aria-label={`${partName} ${revisionLabel} viewer`}
      className="mnt-viewer-takeover"
    >
      <header className="mnt-viewer-takeover__header">
        <nav aria-label="Viewer breadcrumb" className="mnt-viewer-takeover__breadcrumb">
          <button onClick={requestViewerClose} type="button">{projectName}</button>
          <span aria-hidden="true">›</span>
          <button onClick={requestViewerClose} type="button">{partName}</button>
        </nav>
        <span className="mnt-viewer-takeover__revision">{revisionLabel}</span>
        {statusWord ? <>
          <span aria-hidden="true" className="mnt-viewer-takeover__revision">·</span>
          <span className="mnt-viewer-takeover__revision mnt-viewer-takeover__status" role="status">{statusWord}</span>
        </> : null}
        {onSwitchView ? (
          <MasterNodeTreeViewModeToggle
            className="mnt-viewer-takeover__mode-toggle"
            disabled={placing}
            mode={viewTarget.mode}
            onSwitch={(mode) => runAfterGuard(() => {
              publicationViewport.cancelPublication?.()
              onSwitchView(mode)
            })}
          />
        ) : (
          <span className="mnt-viewer-takeover__mode" role="img">
            {viewTarget.mode.toUpperCase()}
          </span>
        )}
        {/* The revision trip's way back (5.11b; 39 P4A, pins board 3): the app's ghost button before the separator. */}
        {revisionTrip ? (
          <KyumiButton
            className="mnt-viewer-takeover__revision-back"
            onClick={() => runAfterGuard(revisionTrip.back)}
            type="button"
            variant="ghost"
          >
            {backToRevisionLabel(revisionTrip.homeRevision)}
          </KyumiButton>
        ) : null}
        {headerAccessory ? <div className="mnt-viewer-takeover__presence flex items-center">{headerAccessory}</div> : null}
        <span aria-hidden="true" className="mnt-viewer-takeover__separator" />
        {/* The lab card has its own glyph, rail and I (32.3): the Sidecard button goes on a 3D screen. The app's own
            2D panel keeps it until it has a way of its own to come back (4.1b question). */}
        {issueHost && !labCard ? (
          <KyumiButton
            aria-controls={sidecardShown ? 'mnt-viewer-issue-sidecard' : undefined}
            aria-expanded={sidecardShown}
            onClick={() => {
              if (sidecardShown) dismissSidecard()
              else if (foldedIntent) setFoldedIntent(null)
              else setSidecardOpen(true)
            }}
            ref={sidecardButton}
            type="button"
            variant="ghost"
          >
            Sidecard
          </KyumiButton>
        ) : null}
        <KyumiButton
          aria-label="Close viewer"
          autoFocus
          className="mnt-viewer-takeover__close"
          onClick={requestViewerClose}
          variant="ghost"
        >
          <KyumiIcon name="close" />
          Close
        </KyumiButton>
      </header>
      <div className="mnt-viewer-takeover__body">
        <div className="mnt-viewer-takeover__stage" ref={stageRef} style={stageStyle}>
          <LabViewerReportContext.Provider value={setLabViewer}>
          <LabViewerIndexingContext.Provider value={setIndexing}>
          <LabViewerModeWordContext.Provider value={reportModeWord}>
          <LabViewerPinsContext.Provider value={pinsPort}>
          <LabViewerCameraContext.Provider value={cameraPort}>
          <LabViewerKeeper>
          {collaboration.viewer.render({
            target: viewTarget,
            ...(noModel && modelUpload ? { modelUpload } : {}),
            ...(issueList ? {
              viewerPins: {
                ...issueList.pins,
                selectedIssueId: issueList.selected?.id ?? null,
                onIssuePinSelect: (issueId: string) => {
                  const issue = issueList.issues.find((candidate) => candidate.id === issueId)
                  if (!issue) return
                  runAfterGuard(() => {
                    issueList.selectIssue(issue)
                    openSidecard()
                  })
                },
                ...(issueViewport ? { issueViewport } : {}),
                placePin,
                onShownFileReady: reportShownFile,
              },
            } : {}),
            focusId,
            onClose: requestViewerClose,
            onFocusVisible,
            pinPlacement: viewerPlacement,
            registerBeforeLeave,
          })}
          </LabViewerKeeper>
          </LabViewerCameraContext.Provider>
          </LabViewerPinsContext.Provider>
          </LabViewerModeWordContext.Provider>
          </LabViewerIndexingContext.Provider>
          </LabViewerReportContext.Provider>
          {accessiblePinPlacement && ask && heldGeometry ? (
            <PinPlacingForm
              ask={ask}
              geometry={heldGeometry}
              onBusyChange={setPlacing}
              onCancel={() => {
                setHeld(null)
                setHeldSeverity(null)
              }}
              onPlaced={() => {
                // The pin lands and stays on screen: the ask goes, the layer
                // draws the new pin, and Close is the way out (smoothness 1).
                setHeld(null)
                setHeldSeverity(null)
                accessiblePinPlacement.onPlace(heldGeometry)
              }}
              onSeverityChange={setHeldSeverity}
            />
          ) : null}
          {repinForm}
        </div>
        {aside}
        {issueHost && issueHostKey ? (
          <ViewerIssueSidecardHost
            focusId={focusId}
            host={panelHost!}
            key={issueHostKey}
            labSlot={labCard?.slots.sideCardBody ?? null}
            narrow={narrow}
            onDismiss={dismissSidecard}
            onPanelChange={reportSidecardPanel}
            folded={foldedIntent !== null}
            open={sidecardOpen}
            operationEpoch={issueList?.issueViewport.scope.operationEpoch}
            target={target}
          />
        ) : null}
      </div>
      <Dialog
        onOpenChange={(open) => { if (!open) publicationPlacement?.onCancel() }}
        open={Boolean(publicationPlacement?.chooserOpen)}
      >
        <KyumiMntDialogContent className="k-mnt-compact-dialog" showCloseButton={false}>
          <DialogTitle>Place pin</DialogTitle>
          <DialogDescription>Choose the exact file for this Issue pin.</DialogDescription>
          <div role="list">
            {publicationPlacement?.choices.map((choice) => <button
              disabled={!choice.enabled}
              key={choice.target.fileVersionId}
              onClick={() => publicationPlacement.onChoose(choice.target)}
              title={choice.disabledReason ?? undefined}
              type="button"
            >
              {choice.target.mode === '3d' ? 'Model' : 'Drawing'} · {choice.target.fileName}
              {!choice.enabled && choice.disabledReason ? ` — ${choice.disabledReason}` : ''}
            </button>)}
          </div>
          <KyumiButton onClick={publicationPlacement?.onCancel} variant="ghost">Cancel</KyumiButton>
        </KyumiMntDialogContent>
      </Dialog>
    </section>
    </IssueHeadBackContext.Provider>
  )
}
