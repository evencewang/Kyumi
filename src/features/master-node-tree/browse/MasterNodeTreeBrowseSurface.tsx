import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { QueryClient, QueryClientContext, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { queryClientDefaults } from '@/lib/query-client'
import type { IssuePinSeverityWire } from '@/features/_shared'

import {
  clearMasterNodeTreeSelection,
} from '../lib/selection'
import { masterNodeTreeOccurrenceAnchor } from '../lib/snapshot-projection'
import { masterNodeTreeViewerAlternate } from '../navigation/exact-file'
import {
  createMasterNodeTreeViewerTakeover,
  restoreMasterNodeTreeViewerTakeover,
  type MasterNodeTreeSnapshotTarget,
  type MasterNodeTreeIssuePublicationChoice,
  type MasterNodeTreeViewerRepinSource,
  type MasterNodeTreePinAsk,
  type MasterNodeTreePinGeometry,
  type MasterNodeTreeViewerTakeover,
} from '../snapshot-collaboration'
import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeCanvasReturn,
  MasterNodeTreeCard as MasterNodeTreeCardModel,
  MasterNodeTreeSelection,
} from '../types'
import {
  masterNodeTreeCanvasCards,
  masterNodeTreeCardKey,
  masterNodeTreeOccurrenceCardKey,
} from '../lib/canvas-cards'
import { listNodeKey } from '../lib/layout'
import {
  forgetHoverPicture,
  loadHoverPicture,
  type MasterNodeTreeHoverPictureLoad,
} from './lib/hover-picture'
import { masterNodeTreeNodeKind } from '../lib/projection'
import {
  useMasterNodeTreeComparisonSession,
  type MasterNodeTreeComparisonResolution,
} from '../revision-comparison'
import {
  executeMasterNodeTreeStructureAction,
  masterNodeTreeMenuActions,
  masterNodeTreePlacementImpactNotice,
  useMasterNodeTreeDefinitionActionNotice,
  type MasterNodeTreeActionId,
  type MasterNodeTreeStructureActionContext,
} from '../structure-actions'
import type {
  MasterNodeTreeBrowseSurfaceProps,
  MasterNodeTreeIssuePinPlacementRequest,
  MasterNodeTreeIssuePublicationRoutePort,
} from '../MasterNodeTreeBrowseSurface.types'
import type { MasterNodeTreePinSource } from '../snapshot-collaboration/lib/pin-source'
import { MasterNodeTreeSideCardRuntime } from '../side-card/MasterNodeTreeSideCardRuntime'
import { selectMasterNodeTreeSideCardRegion } from '../side-card/lib/context'
import { useDraftUploads } from '../side-card/use-draft-uploads'
import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeRevisionRoute,
} from '../side-card/types'
import { MasterNodeTreeBrowseReadState } from './components/MasterNodeTreeBrowseReadState'
import { useMasterNodeTreeMirroredHover } from './use-master-node-tree-mirrored-hover'
import type {
  MasterNodeTreeCardIntentVerb,
  MasterNodeTreeCardAddComponent,
  MasterNodeTreeCardRevisionOptions,
  MasterNodeTreeCardVerbIntent,
} from './components/MasterNodeTreeCard'
import { ContextMenu, useOptionalProjectPermissionContext, type ContextMenuEntry } from '@/features/_shared'
import { appToast } from '@/features/cad-viewer-toasts'
import { KyumiIcon } from '@/design-system'
import {
  DraftStageFoot,
  DraftsWindow,
  draftPair,
  draftRowStanding,
  draftSentBack,
  draftTag,
} from '@/features/drafts'
import { useOptionalOrganization } from '@/features/org-context'
import {
  NewDraftWindow,
  UprevPendingWindow,
  UprevReviewWindow,
  UprevSendWindow,
  UprevSentBackWindow,
} from '@/features/uprev'
import {
  MasterNodeTreeHeader,
  type MasterNodeTreeHeaderTag,
  type MasterNodeTreeHeaderZone,
} from './components/MasterNodeTreeHeader'
import { MasterNodeTreeKindGlyph } from './components/MasterNodeTreeKindGlyph'
import { MasterNodeTreeOccurrenceRecovery } from './components/MasterNodeTreeOccurrenceRecovery'
import { MasterNodeTreeRail } from './components/MasterNodeTreeRail'
import { MasterNodeTreeAddComponentDialog } from './components/MasterNodeTreeAddComponentDialog'
import { announceStageMenuOpen, onOtherStageMenuOpen } from './lib/stage-menus'
import { revealRailRow } from './lib/rail-reveal'
import {
  masterNodeTreeNodeMenu,
  masterNodeTreeNodeMenuHeading,
  type MasterNodeTreeNodeMenuAction,
} from './lib/node-menu'
import { MasterNodeTreeRailViewOptions } from './components/MasterNodeTreeRailViewOptions'
import { MasterNodeTreeStage } from './components/MasterNodeTreeStage'
import { MasterNodeTreeStructureDrawer } from './components/MasterNodeTreeStructureDrawer'
import { MasterNodeTreeViewerTakeover as MasterNodeTreeViewerTakeoverSurface } from '../snapshot-collaboration/components/MasterNodeTreeViewerTakeover'
import type { MasterNodeTreeBreadcrumbItem, MasterNodeTreeRailRow } from './types'
import { useMasterNodeTreeBrowse } from './use-master-node-tree-browse'
import {
  keepMasterNodeTreeCanvasReturn,
  peekMasterNodeTreeCanvasReturnPartId,
  takeMasterNodeTreeCanvasReturn,
} from './lib/canvas-return'
import { useRailViewOptions } from './use-rail-view-options'
import { useMasterNodeTreeStageLevels } from './stage-levels/use-stage-levels'
import { MasterNodeTreeStageIssues } from './stage-levels/MasterNodeTreeStageIssues'
import { stageLevelPlacement } from './stage-levels/stage-level-place'
import { useMasterNodeTreeCanvasInteractions } from './use-master-node-tree-canvas-interactions'
import { useMasterNodeTreeSideCardContext } from './use-master-node-tree-side-card-context'
import { relinquishMatchingSideCardIssue } from './stage-side-card-handoff'
import { uprevAnswerLine, useMasterNodeTreeWorkspace } from './use-master-node-tree-workspace'
import type { WorkspacePinsPort } from './use-workspace-pins'
import { useWorkspaceDeepLinkEnd } from './use-workspace-deep-link'
import { useWorkspaceIssueDoor } from './workspace-issue-door'
import { masterNodeTreeCardStatus } from './lib/card-status'
import { useMasterNodeTreeStageKeys } from './use-stage-keys'
import { useMasterNodeTreeStageScrollLock } from './use-stage-scroll-lock'
import { useMasterNodeTreeStageWheel } from './use-stage-wheel'
import type {
  MasterNodeTreeRevisionSummariesIdentity,
  MasterNodeTreeRevisionSummaryTarget,
} from '../lib/revision-summary-query'
import {
  BrowseRevisionSummaryBoundary,
  type BrowseRevisionSummaryConnection,
} from './BrowseRevisionSummaryBoundary'

import './browse-shell.css'
import './browse-rail-tree.css'
import './browse-stage.css'
import './browse-blade.css'
import './browse-revision-hopper.css'

function selectionFromBreadcrumb(selection: MasterNodeTreeSelection) {
  return selection.occurrencePath
    ? { kind: 'occurrence' as const, value: selection.occurrencePath }
    : selection.partId
      ? { kind: 'definition' as const, value: selection.partId }
      : null
}

/**
 * A row chosen from a right-click menu that turns out not allowed (01g, TA):
 * the viewer's warning toast drops from the top, what failed, then why.
 */
function notAllowed(what: string, why: string) {
  appToast.warning(what, { description: why })
}

const STRUCTURE_FAILURES: Record<MasterNodeTreeActionId, string> = {
  'create-definition': 'Can\'t add a component',
  'use-existing': 'Can\'t add a component',
  'edit-node': 'Can\'t edit this node',
  'move-occurrence': 'Can\'t move this place',
  'use-revision': 'Can\'t change this place\'s revision',
  'remove-occurrence': 'Can\'t remove this place',
}

/**
 * Up-rev on a part whose first revision holds no model yet (03d, Jimmy 7 Oct, A+B): the verb stays, greyed but
 * focusable, with this reason after 300 ms; a press sends nothing and says the toast's line with Add model.
 */
const noModelReason = (revisionNumber: number) => `Add a model to Rev ${revisionNumber} first`
const noModelToastLine = (revisionNumber: number) => `Up-rev needs a 3D model. Add one to Rev ${revisionNumber} first.`
const NO_MODEL_TOAST_ID = 'uprev-no-model'
const NO_MODEL_TOAST_MS = 8000

const VERB_FAILURES: Partial<Record<MasterNodeTreeCardIntentVerb, string>> = {
  thread: 'Can\'t start an issue',
  'up-rev': 'Can\'t up-rev this node',
  'view-3d': 'Can\'t open the 3D model',
  'view-2d': 'Can\'t open the drawing',
}

interface ViewerTakeoverState {
  partName: string
  revisionLabel: string
  takeover: MasterNodeTreeViewerTakeover
}

interface RevisionComparisonTakeoverState {
  partName: string
  resolution: Extract<MasterNodeTreeComparisonResolution, { status: 'ready' }>
  takeover: MasterNodeTreeViewerTakeover
}

interface DefinitionSelectionIntent {
  partId: string | null
  selection: MasterNodeTreeSelection
}

function comparisonViewerTarget(
  resolution: Extract<MasterNodeTreeComparisonResolution, { status: 'ready' }>,
): MasterNodeTreeSnapshotTarget {
  const { newFile, newRevision } = resolution
  return {
    partId: newRevision.partId,
    nodeId: newRevision.nodeId,
    // Read only: nothing is raised from the comparison.
    revisionNumber: null,
    checkinId: newRevision.checkinId,
    fileId: newFile.fileId,
    fileVersionId: newFile.fileVersionId,
    fileName: newFile.fileName,
    fileType: newFile.fileType,
    versionNumber: newFile.versionNumber,
    mimeType: newFile.mimeType,
    contentHash: newFile.contentHash,
    createdAt: newFile.createdAt,
    fileDeletedAt: newFile.fileDeletedAt,
    writeAccess: {
      allowed: false,
      reason: 'Revision comparison is read only.',
    },
    mode: '2d',
  }
}

function LoadedMasterNodeTreeBrowseSurface({
  presenceAccessory,
  childCountPreference,
  childOrders,
  projectName,
  structure,
  selection,
  onSelectionChange,
  projectIntake,
  rootRevision,
  revisionTargetsByPartId,
  presentation,
  sideCard,
  structureActions,
  onProjectFileRouteOpen,
  onViewerRouteOpen,
  publicationRoute,
  requestPinPlacement,
  onViewerReturnOriginRestored,
  viewerReturnOrigin,
  revisionInspection,
  onIssueOpened,
}: MasterNodeTreeBrowseSurfaceProps & { structure: NonNullable<MasterNodeTreeBrowseSurfaceProps['structure']> }) {
  const [publicationRouteSourceId] = useState(() => crypto.randomUUID())
  useLayoutEffect(
    () => publicationRoute?.registerSource(publicationRouteSourceId),
    [publicationRoute, publicationRouteSourceId],
  )
  const [definitionSelectionIntent, setDefinitionSelectionIntent] = useState<
    DefinitionSelectionIntent
  >(() => ({ partId: null, selection }))
  const intentMatchesSelection = definitionSelectionIntent.selection.partId
    === selection.partId
    && definitionSelectionIntent.selection.occurrencePath === selection.occurrencePath
  if (!intentMatchesSelection) {
    setDefinitionSelectionIntent({ partId: null, selection })
  }
  const definitionSelectionPartId = intentMatchesSelection
    ? definitionSelectionIntent.partId
    : null
  const handleSelectionChange = useCallback((next: MasterNodeTreeSelection) => {
    setDefinitionSelectionIntent({
      partId: next.partId && !next.occurrencePath ? next.partId : null,
      selection: next,
    })
    onSelectionChange(next)
  }, [onSelectionChange])
  // A way back from a part's viewer (01f, Jimmy 1A): the tab's kept canvas names the part as the canvas mounts, before
  // the way back's origin lands. It counts only for the address the canvas mounted on.
  const [mountedReturn] = useState(() => ({
    partId: presentation?.projectId && presentation.userId
      ? peekMasterNodeTreeCanvasReturnPartId({ projectId: presentation.projectId, userId: presentation.userId })
      : null,
    selection,
  }))
  const mountedReturnPartId = mountedReturn.selection.partId === selection.partId
    && mountedReturn.selection.occurrencePath === selection.occurrencePath
    ? mountedReturn.partId
    : null
  const controller = useMasterNodeTreeBrowse({
    childLimit: childCountPreference?.childrenPerParent,
    childOrders: childOrders?.orders,
    onChildOrderChange: childOrders?.setOrder,
    definitionSelectionPartId,
    projectName,
    structure,
    selection,
    onSelectionChange: handleSelectionChange,
    presentation,
    revisionViewReady: !revisionInspection || revisionInspection.status === 'success',
    // A saved revision's route keeps the part-only card pick (01f).
    stagePicksPlaces: !revisionInspection,
    revisionInspected: Boolean(revisionInspection),
    viewerReturnPartId: viewerReturnOrigin?.selection.partId ?? mountedReturnPartId,
    onRevisionScopeChange: rootRevision?.onScopeChange,
  })
  const stagePickFor = controller.stagePickFor
  const masterName = controller.model.cards.find(
    (card) => card.definition.partId === controller.model.rootPartId,
  )?.definition.name ?? projectName
  // Development only: the "On the stage" menu's way in until 01g's
  // right-click "Arrange child nodes" lands, from the browser console:
  // `__kyumiMnt.setListOpen('Landing Gear', true)` (a part name or id).
  // A production build folds `import.meta.env.DEV` to false and drops it.
  const setListOpenForDev = controller.actions.setListOpen
  const devCards = controller.model.cards
  useEffect(() => {
    if (!import.meta.env.DEV || typeof window === 'undefined') return undefined
    const host = window as unknown as { __kyumiMnt?: unknown }
    host.__kyumiMnt = {
      setListOpen: (nameOrPartId: string, open = true) => {
        const card = devCards.find(({ definition }) => (
          definition.partId === nameOrPartId || definition.name === nameOrPartId
        ))
        setListOpenForDev(card?.definition.partId ?? nameOrPartId, open)
        return card?.definition.partId ?? null
      },
    }
    return () => {
      delete host.__kyumiMnt
    }
  }, [devCards, setListOpenForDev])
  const scopeRequestEpoch = useRef(0)
  const railView = useRailViewOptions(presentation?.userId)
  const structureTriggerRef = useRef<HTMLButtonElement | null>(null)
  const sideCardState = useMasterNodeTreeSideCardContext({
    cards: controller.model.cards,
    createdNodeRegion: structureActions?.createdNodeRegion,
    selection: controller.selection,
    sideCard,
  })
  // Level 4's new-task draft belongs to the stage cascade, but several ways
  // out live above it: the card's revision hopper, its blade, and another
  // Issue door. Keep the one guard here so those exits can wait for Discard
  // before changing the card or handing the Issue to the side card (R24).
  const stageLevels = useMasterNodeTreeStageLevels()
  const stageLeaveGuards = useRef(new Map<string, (after: () => void) => void>())
  const registerStageLeaveGuard = useCallback((
    partId: string,
    guard: ((after: () => void) => void) | null,
  ) => {
    if (guard) stageLeaveGuards.current.set(partId, guard)
    else stageLeaveGuards.current.delete(partId)
  }, [])
  const requestStageLeave = useCallback((partId: string, after: () => void) => {
    const guard = stageLeaveGuards.current.get(partId)
    if (guard) guard(after)
    else after()
  }, [])
  // Every object the hand can move: the cards by part id, and the list nodes
  // under their own keys, which the layout homes and stores exactly as a
  // card's (owner, 11 Sep 2026).
  const draggablePositions = useMemo(() => ({
    ...controller.layout.cardPositions,
    ...Object.fromEntries(
      Object.entries(controller.layout.listNodePositions)
        .map(([parentPartId, point]) => [listNodeKey(parentPartId), point]),
    ),
  }), [controller.layout.cardPositions, controller.layout.listNodePositions])
  // A list node lifted with its menu open closes it and reopens it where it
  // lands (01f-follow, 11A).
  const openListPartIds = useMemo(() => controller.projection.listNodes
    .filter(({ open }) => open)
    .map(({ parentPartId }) => parentPartId), [controller.projection.listNodes])
  // The empty canvas's menu (01g) is opened by the stage's right-click, which
  // the canvas hand owns; the menu itself is set up below with the others.
  const canvasMenuRef = useRef<((anchor: { x: number; y: number }) => void) | null>(null)
  const openCanvasMenuFromStage = useCallback((anchor: { x: number; y: number }) => {
    canvasMenuRef.current?.(anchor)
  }, [])
  const canvas = useMasterNodeTreeCanvasInteractions({
    onOpenCanvasMenu: openCanvasMenuFromStage,
    actions: controller.actions,
    camera: controller.camera,
    cardPositions: draggablePositions,
    openListPartIds,
    onSelectionChange: handleSelectionChange,
    selection: controller.selection,
  })
  // The other two hands on the camera: the wheel and pinch on the stage
  // itself, and F wherever the key is not somebody else's (spec stage-camera).
  useMasterNodeTreeStageWheel({
    actions: controller.actions,
    stageRef: canvas.stageRef,
  })
  // The stage never scrolls itself; a focused card is brought into view by the camera (5.30).
  useMasterNodeTreeStageScrollLock({
    actions: controller.actions,
    isNarrow: controller.responsive.isNarrow,
    stageRef: canvas.stageRef,
  })
  // `/` is the same kind of hand, on the rail's search field rather than the
  // camera (spec rail-search): the Surface holds the field's ref so the key
  // and the rail are talking about one input.
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const focusSearch = useCallback(() => {
    searchInputRef.current?.focus()
  }, [])
  // The keys themselves are wired below, once the takeovers that replace the
  // stage are known (4.5a).
  const surfaceRef = useRef<HTMLElement | null>(null)
  // Pointer on a rail row glows its card; pointer on a card tints its row (01f, G2A).
  const mirrorModel = controller.model
  const cardKeyForPlace = useCallback((occurrencePath: string) => {
    const occurrence = mirrorModel.occurrences.find(
      (candidate) => candidate.occurrencePath === occurrencePath,
    )
    return occurrence ? masterNodeTreeOccurrenceCardKey(mirrorModel, occurrence) : null
  }, [mirrorModel])
  useMasterNodeTreeMirroredHover({
    surfaceRef,
    cardKeyForPlace,
    placeForCard: controller.stagePlaceFor,
  })
  const [viewerTakeover, setViewerTakeover] = useState<ViewerTakeoverState | null>(null)
  const pinPlacementResolveRef = useRef<((geometry: MasterNodeTreePinGeometry | null) => void) | null>(null)
  const [pinPlacementInitial, setPinPlacementInitial] = useState<MasterNodeTreePinGeometry | null | undefined>()
  const [pinPlacementAsk, setPinPlacementAsk] = useState<MasterNodeTreePinAsk | undefined>()
  const [pinPlacementFocus, setPinPlacementFocus] = useState<string | null>(null)
  type IssuePublicationStateBase = {
    intentId: string
    choices: readonly MasterNodeTreeIssuePublicationChoice[]
    chooserOpen: boolean
    temporaryGeometry: MasterNodeTreePinGeometry | null
    title: string
    severity: IssuePinSeverityWire | null
  }
  type IssuePublicationState = IssuePublicationStateBase & (
    | { kind: 'new'; issueId: null; ask?: never }
    | { kind: 'existing'; issueId: string; ask: MasterNodeTreePinAsk }
  )
  const [issuePublication, setIssuePublication] = useState<IssuePublicationState | null>(null)
  const [viewerRepinSource, setViewerRepinSource] = useState<MasterNodeTreeViewerRepinSource | null>(null)
  // A card verb (Share, View 3D, Issue) selects its node, then asks the side
  // card runtime to perform it once the loaded aggregate yields that node's
  // data. The intent only lives while the side card still sits on that node;
  // a verb the runtime declines keeps its reason as the card verb's title.
  const [cardVerbIntent, setCardVerbIntent] = useState<MasterNodeTreeCardVerbIntent | null>(null)
  const cardVerb = cardVerbIntent
    && sideCardState.context?.partId === cardVerbIntent.partId
    ? cardVerbIntent
    : null
  if (cardVerbIntent && !cardVerb) setCardVerbIntent(null)
  // A verb chosen from a right-click menu (01g): declined, it says so in the
  // viewer's warning toast as well as on the card's verb.
  const menuVerbRef = useRef<{ partId: string; verb: MasterNodeTreeCardIntentVerb } | null>(null)
  const requestCardVerb = useCallback((partId: string, verb: MasterNodeTreeCardIntentVerb) => {
    menuVerbRef.current = null
    setCardVerbIntent({ partId, verb, reason: null })
  }, [])
  const requestMenuVerb = useCallback((partId: string, verb: MasterNodeTreeCardIntentVerb) => {
    setCardVerbIntent({ partId, verb, reason: null })
    menuVerbRef.current = { partId, verb }
  }, [])
  const settleCardVerb = useCallback((reason: string | null) => {
    const fromMenu = menuVerbRef.current
    menuVerbRef.current = null
    const what = fromMenu ? VERB_FAILURES[fromMenu.verb] : undefined
    if (reason && what) notAllowed(what, reason)
    setCardVerbIntent((current) => current && reason ? { ...current, reason } : null)
  }, [])
  // The runtime performs the head-row verbs. The rev tag's `revisions` intent
  // is the card's own: it settles when the node's history reaches the card.
  const runtimeCardVerb = cardVerb?.reason === null && cardVerb.verb !== 'revisions'
    ? { partId: cardVerb.partId, verb: cardVerb.verb }
    : null
  // The header's verb zone (spec mnt-header): drawn from the selection alone,
  // so it appears and leaves with it. Revision is greyed while the side card
  // shows an older revision (the card's own stale rule) or a read-only
  // snapshot; a visitor, with none of the three write permissions, sees Open
  // alone. The verbs take the card verbs' path into the side card runtime.
  const permissions = useOptionalProjectPermissionContext()
  const visitor = permissions?.isReadOnly ?? false
  const permissionAccessContext = permissions && !permissions.isLoading
    ? permissions.permissions.slice().sort().join('\u001f')
    : undefined
  const accessContext = presentation?.accessContext ?? permissionAccessContext
  const summaryIdentity: MasterNodeTreeRevisionSummariesIdentity | null = presentation
    && presentation.organizationId
    && accessContext !== undefined
    ? {
        projectId: presentation.projectId,
        organizationId: presentation.organizationId,
        userId: presentation.userId,
        accessContext,
      }
    : null
  // One card per drawn part, with all its places: a part drawn once per
  // revision still has one node, one side card and one set of doors.
  const treeCards = useMemo(() => {
    const drawn = new Set(controller.projection.cards.map((card) => card.definition.partId))
    return controller.model.cards.filter((card) => drawn.has(card.definition.partId))
  }, [controller.model.cards, controller.projection.cards])
  const treeUsages = controller.model.usages
  const selectedPlace = controller.selection.occurrencePath ?? null
  const selectedUsageId = selectedPlace
    ? controller.model.occurrences.find((occurrence) => (
        occurrence.occurrencePath === selectedPlace
      ))?.usageId ?? null
    : null
  const selectedUsage = selectedUsageId
    ? structure.usages.find((usage) => usage.usageId === selectedUsageId)
    : undefined
  // A pinned place takes its number from the structure read, even while the
  // part history is still arriving (R251). The route and the pin must name
  // the same release before that number is used.
  const selectedPinNumber = selectedUsage?.pinnedReleaseNodeId
    && sideCardState.context?.partId === selectedUsage.childPartId
    && sideCardState.context.revision.kind === 'node'
    && sideCardState.context.revision.nodeId === selectedUsage.pinnedReleaseNodeId
    ? selectedUsage.shownRevisionNumber ?? null
    : null
  /**
   * The release one collapsed card can honestly speak for. A single placed
   * node keeps its pin even while unselected. Reused places must all show the
   * same release; otherwise the one card falls back to the node's latest
   * (R342). The returned number is from that same target.
   */
  const liveCardRevisionForPart = useCallback((partId: string): {
    target: MasterNodeTreeRevisionSummaryTarget
    revisionNumber: number | null
  } | null => {
    const definition = controller.definitionsByPartId[partId]
    const card = treeCards.find((candidate) => candidate.definition.partId === partId)
    if (!definition || !card) return null
    const current = definition.currentReleaseId
      ? {
          target: { partId, releaseNodeId: definition.currentReleaseId },
          revisionNumber: definition.revisionNumber,
        }
      : null
    const places = card.occurrences.filter((occurrence) => occurrence.usageId)
    if (places.length === 0) return current
    const releases = new Set<string>()
    const numbers = new Set<number>()
    for (const place of places) {
      const usage = treeUsages.find((candidate) => candidate.usageId === place.usageId)
      if (!usage) return current
      const releaseNodeId = usage.pinnedReleaseNodeId ?? definition.currentReleaseId
      if (!releaseNodeId) return current
      releases.add(releaseNodeId)
      if (usage.shownRevisionNumber !== null && usage.shownRevisionNumber !== undefined) {
        numbers.add(usage.shownRevisionNumber)
      }
    }
    if (releases.size !== 1) return current
    const releaseNodeId = [...releases][0]!
    return {
      target: { partId, releaseNodeId },
      revisionNumber: numbers.size === 1
        ? [...numbers][0]!
        : releaseNodeId === definition.currentReleaseId ? definition.revisionNumber : null,
    }
  }, [controller.definitionsByPartId, treeCards, treeUsages])
  const baseRevisionTargetForPart = useCallback((
    partId: string,
  ): MasterNodeTreeRevisionSummaryTarget | null => {
    const definition = controller.definitionsByPartId[partId]
    if (!definition) return null
    const savedReleaseNodeId = revisionTargetsByPartId?.[partId]?.releaseNodeId
    if (savedReleaseNodeId) return { partId, releaseNodeId: savedReleaseNodeId }
    return liveCardRevisionForPart(partId)?.target ?? null
  }, [controller.definitionsByPartId, liveCardRevisionForPart, revisionTargetsByPartId])
  const routedReleaseTargetForPart = useCallback((
    partId: string,
    revision: MasterNodeTreeRevisionRoute,
  ): MasterNodeTreeRevisionSummaryTarget | null => {
    const definition = controller.definitionsByPartId[partId]
    if (!definition) return null
    if (revision.kind === 'current') {
      const releaseNodeId = sideCard?.partRead.part?.id === partId
        ? sideCard.partRead.part.currentReleaseId
        : definition.currentReleaseId
      return releaseNodeId ? { partId, releaseNodeId } : null
    }
    const loadedPart = sideCard?.partRead.part?.id === partId
      ? sideCard.partRead.part
      : null
    const node = loadedPart?.nodes.find(({ id }) => id === revision.nodeId)
    return node?.kind === 'release' ? { partId, releaseNodeId: node.id } : null
  }, [controller.definitionsByPartId, sideCard])
  const reviewDock = sideCard?.snapshotCollaboration?.uprevDock
  // The Queue's landing (30-queue F4): the surface's doors, read fresh on
  // every render because the reader steps through renders. A landing is a
  // selection made off the stage, so the canvas follows it as it follows a
  // deep link (the rail's door, never the stage pick).
  const openIssueDoor = useWorkspaceIssueDoor(sideCardState.setContext)
  const openIssue = useCallback((issueId: string) => {
    const stagePartId = stageLevels.openPartIds.find(
      (partId) => stageLevels.issueOf(partId) === issueId,
    )
    if (!stagePartId) {
      openIssueDoor(issueId)
      return
    }
    requestStageLeave(stagePartId, () => {
      stageLevels.close(stagePartId, 3)
      openIssueDoor(issueId)
    })
  }, [openIssueDoor, requestStageLeave, stageLevels])
  // The pin door places through the viewer, whose placement is set up
  // below with the viewer; the door reads it when pressed (21 F9).
  const placeInViewer = useRef<NonNullable<WorkspacePinsPort['place']> | null>(null)
  const placePinInViewer = useCallback<NonNullable<WorkspacePinsPort['place']>>(
    (input) => placeInViewer.current?.(input) ?? Promise.resolve(null),
    [],
  )
  const workspace = useMasterNodeTreeWorkspace({
    projectId: presentation?.projectId ?? null,
    partId: controller.selection.partId,
    viewerId: presentation?.userId ?? null,
    reviewDock,
    landing: {
      definitionsByPartId: controller.definitionsByPartId,
      draftsPartId: controller.selection.partId,
      onRouteChange: sideCard?.onRouteChange,
      onIssueOpened,
      openIssue,
      placesFor: (partId) => controller.model.cards.find(
        (card) => card.definition.partId === partId,
      )?.occurrences.map((place) => place.occurrencePath) ?? [],
      selectedOccurrencePath: controller.selection.occurrencePath ?? null,
      selectPart: (partId) => {
        sideCardState.openDefinition(partId, null, null)
        controller.actions.selectDefinition(partId)
      },
      selectPlace: (partId, occurrencePath) => {
        sideCardState.openDefinition(partId, occurrencePath, null)
        controller.actions.selectOccurrence(occurrencePath)
      },
      sideCardPlace: {
        partId: sideCardState.context?.partId ?? null,
        occurrencePath: sideCardState.context?.occurrencePath ?? null,
        revisionNodeId: sideCardState.context && sideCardState.context.revision.kind !== 'current'
          ? sideCardState.context.revision.nodeId
          : null,
      },
    },
    pins: {
      feature: sideCard?.snapshotCollaboration?.issues.feature,
      place: !onViewerRouteOpen || requestPinPlacement ? placePinInViewer : undefined,
    },
  })
  const drafts = workspace.drafts
  const draftsNodeId = controller.selection.partId
  const draftsNode = draftsNodeId ? controller.definitionsByPartId[draftsNodeId] : undefined
  const shownDraft = drafts.shownDraft
  const revisionTargetForPart = useCallback((
    partId: string,
  ): MasterNodeTreeRevisionSummaryTarget | null => {
    if (shownDraft && draftsNodeId === partId) {
      const source = sideCard?.partRead.part?.id === partId
        ? sideCard.partRead.part.nodes.find((node) => node.kind === 'release'
          && node.revisionNumber === shownDraft.fromRevision)
        : null
      return source ? { partId, releaseNodeId: source.id } : null
    }
    const routedRevision = sideCardState.context?.partId === partId
      ? sideCardState.context.revision
      : sideCard?.revisionForPart?.(partId) ?? null
    if (!routedRevision) return baseRevisionTargetForPart(partId)
    const routedTarget = routedReleaseTargetForPart(partId, routedRevision)
    if (routedTarget) return routedTarget
    if (routedRevision.kind !== 'current'
      && selectedUsage?.childPartId === partId
      && selectedUsage.pinnedReleaseNodeId === routedRevision.nodeId) {
      return { partId, releaseNodeId: routedRevision.nodeId }
    }
    const baseTarget = baseRevisionTargetForPart(partId)
    const routedNode = routedRevision.kind === 'current'
      || sideCard?.partRead.part?.id !== partId
      ? null
      : sideCard.partRead.part.nodes.find(({ id }) => id === routedRevision.nodeId)
    if (routedNode?.kind === 'change') return baseTarget
    // While a release read is arriving, its live pin or saved snapshot may
    // already prove the same exact node. Never substitute latest for another
    // historical route, and never batch a Change as though it were a release.
    return routedRevision.kind !== 'current'
      && baseTarget?.releaseNodeId === routedRevision.nodeId ? baseTarget : null
  }, [
    shownDraft,
    draftsNodeId,
    baseRevisionTargetForPart,
    routedReleaseTargetForPart,
    selectedUsage,
    sideCard,
    sideCardState.context,
  ])
  // 49.6 (card 4.13): each card's picture on hover is the thumbnail of the revision the card shows, the same
  // revision its counts are read for. None for any card while "Picture on hover" is off (58.14 A).
  const hoverQueryClient = useQueryClient()
  const hoverPictureOn = railView.showHoverPicture
  const hoverPictureFor = useCallback((partId: string): MasterNodeTreeHoverPictureLoad | null => (
    hoverPictureOn ? () => loadHoverPicture(hoverQueryClient, revisionTargetForPart(partId)) : null
  ), [hoverPictureOn, hoverQueryClient, revisionTargetForPart])
  const forgetBrokenHoverPicture = useCallback(
    (url: string) => forgetHoverPicture(hoverQueryClient, url),
    [hoverQueryClient],
  )
  const revisionNumberForPart = useCallback((partId: string): number | null => {
    const definition = controller.definitionsByPartId[partId]
    const target = revisionTargetForPart(partId)
    if (!definition || !target) return null
    if (shownDraft && draftsNodeId === partId) return shownDraft.fromRevision
    const saved = revisionTargetsByPartId?.[partId]
    const live = liveCardRevisionForPart(partId)
    if (sideCardState.context?.partId === partId) {
      // The side card opens before the selection's address and the node's
      // read land. Until they do, the card's own place speaks for the same
      // release, so a pinned card never reads the latest in between.
      return selectedPinNumber
        ?? sideCardState.selectedRevisionNumber
        ?? (saved?.releaseNodeId === target.releaseNodeId ? saved.revisionNumber : null)
        ?? (live?.target.releaseNodeId === target.releaseNodeId ? live.revisionNumber : null)
        ?? (target.releaseNodeId === definition.currentReleaseId ? definition.revisionNumber : null)
    }
    if (saved?.releaseNodeId === target.releaseNodeId) return saved.revisionNumber
    if (live?.target.releaseNodeId === target.releaseNodeId) return live.revisionNumber
    return target.releaseNodeId === definition.currentReleaseId ? definition.revisionNumber : null
  }, [
    controller.definitionsByPartId,
    draftsNodeId,
    liveCardRevisionForPart,
    revisionTargetForPart,
    revisionTargetsByPartId,
    selectedPinNumber,
    shownDraft,
    sideCardState.context,
    sideCardState.selectedRevisionNumber,
  ])
  const selectedSummaryTarget = sideCardState.context
    ? shownDraft && draftsNodeId === sideCardState.context.partId
      ? revisionTargetForPart(sideCardState.context.partId)
      : routedReleaseTargetForPart(sideCardState.context.partId, sideCardState.context.revision)
    : null
  const drawnRevisionTargets = useMemo(() => controller.projection.cards.flatMap((card) => {
    const target = revisionTargetForPart(card.definition.partId)
    const fixed = card.shownRelease
      ? { partId: card.definition.partId, releaseNodeId: card.shownRelease.releaseNodeId }
      : null
    return [target, fixed].filter((item): item is MasterNodeTreeRevisionSummaryTarget => item !== null)
  }), [controller.projection.cards, revisionTargetForPart])
  const summaryTargets = useMemo(() => selectedSummaryTarget
    ? [...drawnRevisionTargets, selectedSummaryTarget]
    : drawnRevisionTargets, [drawnRevisionTargets, selectedSummaryTarget])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null
  // The card's status slot, from the tree read for every node (R118, R327): In
  // review while any of the node's drafts waits, Sent back while one stands
  // sent back, and Blocked, which wins,
  // counted on the place the card stands for: the selected place, else its
  // first in the tree; the node's own count on the master and an unplaced node.
  const cardPlaceFor = useCallback((partId: string) => {
    const card = treeCards.find((candidate) => candidate.definition.partId === partId)
    if (!card) return null
    const place = (partId === draftsNodeId && selectedPlace
      ? card.occurrences.find((occurrence) => occurrence.occurrencePath === selectedPlace && occurrence.usageId)
      : undefined) ?? card.occurrences.find((occurrence) => occurrence.usageId)
    const usage = place?.usageId ? treeUsages.find((candidate) => candidate.usageId === place.usageId) : undefined
    return { card, usage }
  }, [draftsNodeId, selectedPlace, treeCards, treeUsages])
  const cardStatusFor = useCallback((partId: string) => {
    const found = cardPlaceFor(partId)
    if (!found) return null
    const nodeDrafts = found.card.definition.drafts ?? []
    return masterNodeTreeCardStatus({
      draftState: nodeDrafts.some((draft) => draft.state === 'in_review') ? 'in_review'
        : nodeDrafts.length > 0 ? 'open' : null,
      sentBack: nodeDrafts.some((draft) => draftSentBack(draft)),
      openBlockerCount: found.usage
        ? found.usage.openBlockerCount ?? 0
        : found.card.definition.openBlockerCount ?? 0,
    })
  }, [cardPlaceFor])
  /** The structure count is usable only when it belongs to the exact target. */
  const openIssueCountForTarget = useCallback((
    partId: string,
    target: MasterNodeTreeRevisionSummaryTarget,
  ): number | undefined => {
    const definition = controller.definitionsByPartId[partId]
    const card = treeCards.find((candidate) => candidate.definition.partId === partId)
    if (!definition || !card) return undefined
    const counts = card.occurrences.flatMap((occurrence) => {
      if (!occurrence.usageId) return []
      const usage = treeUsages.find((candidate) => candidate.usageId === occurrence.usageId)
      const releaseNodeId = usage?.pinnedReleaseNodeId ?? definition.currentReleaseId
      return usage && releaseNodeId === target.releaseNodeId
        && usage.openIssueCount !== undefined ? [usage.openIssueCount] : []
    })
    if (counts.length > 0) return Math.max(...counts)
    return target.releaseNodeId === definition.currentReleaseId
      ? definition.openIssueCount
      : undefined
  }, [controller.definitionsByPartId, treeCards, treeUsages])
  // The card's In review is the ask's door, as the bar's is: Review for a
  // waiting approver, Pending for everyone else (G4 fix 9).
  const openAsk = workspace.openAsk
  const openCardStatus = useCallback((partId: string) => {
    const card = treeCards.find((candidate) => candidate.definition.partId === partId)
    const draft = card?.definition.drafts?.find((candidate) => candidate.state === 'in_review')
    if (draft) void openAsk(partId, draft.id)
  }, [openAsk, treeCards])
  // The up-rev window on show (20-uprev): its node's name as the card reads it.
  const uprevTarget = workspace.uprevWindow
  const uprevNode = uprevTarget ? controller.definitionsByPartId[uprevTarget.partId] : undefined
  const uprevNodeName = uprevNode?.name ?? ''
  const draftUploads = useDraftUploads({
    projectId: presentation?.projectId ?? null,
    partId: uprevTarget?.kind === 'send' ? uprevTarget.partId : null,
    partName: uprevNodeName,
    draftId: uprevTarget?.kind === 'send' ? uprevTarget.draftId : null,
    uploadSlotFile: sideCard?.uploadSlotFile,
    uploadProjectFile: sideCard?.uploadProjectFile,
    relatedAuthority: sideCard?.relatedAuthority,
  })
  // Where the node stands as the stage shows it (R78, R39): the latest
  // revision, an older one, or a draft, open or sent. A node with no
  // revision, a read-only view and a visitor have no revision verb.
  const revisionReadOnly = visitor || Boolean(sideCard?.snapshotReadOnly) || Boolean(revisionInspection)
  const clearShownDraft = drafts.clearShownDraft
  const sideCardRevision = sideCardState.context?.revision ?? null
  const sideCardPartId = sideCardState.context?.partId ?? null
  const revisionKindFor = useCallback((partId: string) => {
    const definition = controller.definitionsByPartId[partId]
    if (revisionReadOnly || !definition || definition.revisionNumber === null) return null
    if (partId === draftsNodeId) {
      if (shownDraft) return shownDraft.state === 'in_review' ? 'draft-inreview' as const : 'draft-open' as const
      if (sideCardPartId === partId && sideCardRevision && sideCardRevision.kind !== 'current'
        && (sideCardRevision.kind === 'snapshot' || sideCardRevision.nodeId !== definition.currentReleaseId)) {
        return 'older' as const
      }
    }
    return 'latest' as const
  }, [controller.definitionsByPartId, draftsNodeId, revisionReadOnly, shownDraft, sideCardPartId, sideCardRevision])
  const revisionVerbFor = useCallback((partId: string) => {
    const kind = revisionKindFor(partId)
    return kind === 'latest' || kind === 'draft-open' ? 'Up-rev' as const : null
  }, [revisionKindFor])
  // 03d: where the server refuses a start (`rev1_empty`): a part on its first revision, still open for files (no
  // draft yet), whose files hold no model at all (a failed conversion still counts). Parts only; a part on a later
  // revision with no model is not greyed. The revision number it names, or null.
  const noModelRevisionFor = useCallback((partId: string) => {
    const definition = controller.definitionsByPartId[partId]
    if (!definition || revisionKindFor(partId) !== 'latest') return null
    return definition.kind === 'part' && definition.filesEditable === true && definition.revisionFiles?.model === null
      ? definition.revisionNumber
      : null
  }, [controller.definitionsByPartId, revisionKindFor])
  const revisionVerbReasonFor = useCallback((partId: string) => {
    const revisionNumber = noModelRevisionFor(partId)
    return revisionNumber === null ? null : noModelReason(revisionNumber)
  }, [noModelRevisionFor])
  // The toast's Add model: the side card's Files region on the node's first revision (set below, once the
  // selection's own calls exist).
  const addModelRef = useRef<(partId: string) => void>(() => {})
  // Up-rev on the latest revision starts a draft, or opens the drafts window
  // when the node has some (03a); Up-rev on an open draft opens the up-rev window on the draft on show, In review its
  // ask's door: Review for a waiting approver, else Pending (20-uprev).
  const reviseDraft = drafts.revise
  const openUprevWindow = workspace.openUprevWindow
  const runRevisionVerb = useCallback((partId: string) => {
    const kind = revisionKindFor(partId)
    const noModel = kind === 'latest' ? noModelRevisionFor(partId) : null
    if (noModel !== null) {
      // 03d (B): no request; the app's own toast says why, and Add model goes to the Files region.
      appToast(noModelToastLine(noModel), {
        id: NO_MODEL_TOAST_ID,
        duration: NO_MODEL_TOAST_MS,
        action: { label: 'Add model', onClick: () => addModelRef.current(partId) },
      })
    } else if (kind === 'latest') void reviseDraft(partId)
    else if (kind === 'draft-open' && shownDraft) openUprevWindow('send', { partId, draftId: shownDraft.id })
    else if (kind === 'draft-inreview' && shownDraft) void openAsk(partId, shownDraft.id)
  }, [noModelRevisionFor, openAsk, openUprevWindow, revisionKindFor, reviseDraft, shownDraft])
  // The rev drop-down (10-drafts F3; prototype R33): the node's open drafts
  // above its releases, both from the revisions read, the releases with their
  // notes; the part read's history stands in until the read answers.
  const baseRevisionOptions = sideCardState.revisionOptions
  const revisionRecords = drafts.revisions
  const revisionsLoading = drafts.revisionsStatus === 'pending'
  const openDrafts = drafts.drafts
  const showDraft = drafts.showDraft
  const viewerId = presentation?.userId ?? null
  const routeChange = sideCard?.onRouteChange
  const selectedOccurrencePath = controller.selection.occurrencePath ?? null
  // Showing a draft drops a viewed older revision, as picking a revision
  // drops the draft: the side card reads the latest the draft starts from.
  // The side card's revision menu and "Add 2D/3D files…" (01g-7) share it.
  const showDraftOnSideCard = useCallback((draftId: string, after?: () => void) => {
    if (!draftsNodeId) return
    requestStageLeave(draftsNodeId, () => {
      const draft = openDrafts.find((candidate) => candidate.id === draftId)
      if (!draft) return
      stageLevels.close(draftsNodeId, 3)
      routeChange?.({
        partId: draftsNodeId,
        occurrencePath: selectedOccurrencePath,
        revision: { kind: 'current' },
        keepPlace: true,
      })
      showDraft(draftsNodeId, draft)
      after?.()
    })
  }, [draftsNodeId, openDrafts, requestStageLeave, routeChange, selectedOccurrencePath, showDraft, stageLevels])
  const hopperOptions = useMemo<MasterNodeTreeCardRevisionOptions | null>(() => {
    if (!baseRevisionOptions || !draftsNodeId) return baseRevisionOptions
    const currentReleaseId = controller.definitionsByPartId[draftsNodeId]?.currentReleaseId ?? null
    return {
      ...baseRevisionOptions,
      // One quiet "Loading" row until the read answers, so no row moves
      // under the pointer when it does.
      loading: revisionsLoading,
      entries: revisionsLoading ? [] : revisionRecords
        ? [...revisionRecords]
            .sort((left, right) => right.revisionNumber - left.revisionNumber)
            .map((record) => {
              const isCurrent = record.releaseNodeId === currentReleaseId
              return {
                nodeId: record.releaseNodeId,
                revisionNumber: record.revisionNumber,
                // A release with no recorded time reads no date.
                date: record.releasedAt ?? '',
                note: record.note,
                isCurrent,
                route: isCurrent
                  ? { kind: 'current' as const }
                  : { kind: 'node' as const, nodeId: record.releaseNodeId },
              }
            })
        : baseRevisionOptions.entries,
      // Every open draft, newest first.
      drafts: [...openDrafts]
        .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))
        .map((draft) => ({
          id: draft.id,
          pair: draftPair(draft),
          name: draft.name?.trim() || null,
          standing: draftRowStanding(draft, viewerId),
        })),
      shownDraftId: shownDraft?.id ?? null,
      selectRevision: (revision) => requestStageLeave(draftsNodeId, () => {
        stageLevels.close(draftsNodeId, 3)
        baseRevisionOptions.selectRevision(revision)
      }),
      selectDraft: (draftId) => showDraftOnSideCard(draftId),
    }
  }, [
    baseRevisionOptions,
    controller.definitionsByPartId,
    draftsNodeId,
    openDrafts,
    revisionRecords,
    revisionsLoading,
    requestStageLeave,
    shownDraft,
    showDraftOnSideCard,
    stageLevels,
    viewerId,
  ])
  // A place pinned to an older revision takes its number from the read, as
  // its rail row does, not from the release the side card resolves, so a pin
  // the part read cannot resolve never reads as the latest.
  // Every card reads its own place's revision, selected or not (R342): a
  // place pinned to Rev 1 used to read the node's latest until it was
  // clicked. The canvas draws one card per part, so a part used twice has one
  // card for two places: it speaks for them only while they agree, and falls
  // back to the node's latest when they do not.
  // The stage's own levels (R125): the toggle decides whether any door is
  // drawn at all, and turning it off closes every cascade at once.
  const stageIssuesOn = railView.showStageIssues
  useEffect(() => {
    if (!stageIssuesOn) stageLevels.closeAll()
  }, [stageIssuesOn, stageLevels])
  // A cascade belongs to a card on the stage. When the card goes, because the
  // branch above it was collapsed or the node was removed, or when its
  // revision will not resolve, the cascade goes with it: otherwise its state
  // outlives the card and springs back open, on an issue that may be long
  // closed, the next time the branch is opened.
  const drawnPartIds = useMemo(
    () => new Set(controller.projection.cards.map((card) => card.definition.partId)),
    [controller.projection.cards],
  )
  useEffect(() => {
    for (const partId of stageLevels.openPartIds) {
      if (!drawnPartIds.has(partId) || !revisionTargetForPart(partId)) stageLevels.close(partId, 2)
    }
  }, [drawnPartIds, revisionTargetForPart, stageLevels])
  // One Issue has one workplace (R55). When any door puts it in the side
  // card, every cascade working it returns to level 2 and keeps its list.
  const sideCardIssueId = [...(sideCardState.context?.layers ?? [])]
    .reverse()
    .find((layer) => layer.kind === 'thread-detail')
  useEffect(() => {
    if (sideCardIssueId?.kind === 'thread-detail') stageLevels.releaseIssue(sideCardIssueId.issueId)
  }, [sideCardIssueId, stageLevels])
  const zonePartId = controller.selection.partId
  const zoneDefinition = zonePartId ? controller.definitionsByPartId[zonePartId] : undefined
  const zoneRevisionKind = zonePartId ? revisionKindFor(zonePartId) : null
  // The bar's tag (R40, R41) reads what the node shows, for anyone: the
  // draft, else the revision the side card resolves against the latest; a
  // pinned place reads its pin's number as its card does.
  const zoneShownNumber = sideCardState.context?.partId === zonePartId
    ? selectedPinNumber ?? sideCardState.selectedRevisionNumber ?? zoneDefinition?.revisionNumber ?? null
    : zoneDefinition?.revisionNumber ?? null
  const zoneTag: MasterNodeTreeHeaderTag | null = !zoneDefinition ? null
    : shownDraft ? {
        kind: 'draft',
        pair: draftPair(shownDraft),
        suffix: shownDraft.state === 'in_review' ? '· In review'
          : draftSentBack(shownDraft) ? '· Sent back'
            : shownDraft.name?.trim() ? `· ${shownDraft.name.trim()}` : null,
        ...(draftSentBack(shownDraft) && zonePartId ? {
          onOpen: () => openUprevWindow('sent-back', {
            partId: zonePartId,
            draftId: shownDraft.id,
            requestId: shownDraft.sentBackRequestId ?? undefined,
          }),
        } : {}),
      }
      : zoneShownNumber === null ? null
        : zoneDefinition.revisionNumber !== null && zoneShownNumber < zoneDefinition.revisionNumber
          ? { kind: 'older', label: `Rev ${zoneShownNumber}` }
          : { kind: 'latest', label: `Rev ${zoneShownNumber}` }
  const headerZone: MasterNodeTreeHeaderZone | null = zonePartId && zoneDefinition
    ? {
        partId: zonePartId,
        kind: masterNodeTreeNodeKind(controller.model.rootPartId, zoneDefinition),
        visitor,
        revision: zoneRevisionKind === 'latest' || zoneRevisionKind === 'draft-open' ? 'Up-rev'
            : zoneRevisionKind === 'draft-inreview' ? 'In review'
              : null,
        revisionReason: revisionVerbReasonFor(zonePartId),
        revisionBusy: drafts.busy || workspace.askDoorPartId === zonePartId,
        tag: zoneTag,
        declined: cardVerb?.reason && cardVerb.verb !== 'revisions'
          ? { verb: cardVerb.verb, reason: cardVerb.reason }
          : null,
        onVerb: (verb) => requestCardVerb(zonePartId, verb),
      }
    : null
  const appliedViewerReturnOrigin = useRef<typeof viewerReturnOrigin>(null)
  const restoreCamera = controller.actions.restoreCamera
  const revealedInspection = useRef<string | null>(null)
  // A revision read swaps the structure under the stage and opens the read
  // node's branch; the camera holds through both unless the selection's
  // place moves with them, which the canvas then follows (wave 1 walk fix 1).
  useLayoutEffect(() => {
    if (!revisionInspection) revealedInspection.current = null
    if (revisionInspection?.status === 'success' && revealedInspection.current !== revisionInspection.key) {
      const row = controller.railRows.find((candidate) => candidate.definition.partId === revisionInspection.partId)
      if (row) {
        revealedInspection.current = revisionInspection.key
        if (row.hasChildren && !row.expanded) {
          controller.actions.toggleOccurrenceExpanded(row.occurrence.occurrencePath)
        }
      }
    }
  }, [controller.actions, controller.railRows, revisionInspection])
  const sideCardContext = sideCardState.context
  const setSideCardContext = sideCardState.setContext
  // "Add 2D/3D files…" where the files go into an open draft (01g-7, Jimmy
  // 2A): once the node's drafts are read, the side card shows that draft,
  // as picking it in its revision menu does, on its Files tab. The draft on
  // show already is the one its own Add 2D/3D files uses; with none on show,
  // the newest open draft.
  // The request waits for its node's selection to land; a selection that
  // moves anywhere else first lets it go.
  const [draftFilesRequest, setDraftFilesRequest] = useState<{ partId: string; from: string | null } | null>(null)
  const draftFilesPartId = draftFilesRequest?.partId ?? null
  const draftFilesFrom = draftFilesRequest?.from ?? null
  const draftsReadStatus = drafts.revisionsStatus
  useEffect(() => {
    if (!draftFilesPartId) return
    if (draftsNodeId !== draftFilesPartId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (draftsNodeId !== draftFilesFrom) setDraftFilesRequest(null)
      return
    }
    if (draftsReadStatus === 'pending') return
    setDraftFilesRequest(null)
    const showFiles = () => setSideCardContext((current) => (current && current.partId === draftFilesPartId
      ? selectMasterNodeTreeSideCardRegion(current, 'files')
      : current))
    const open = openDrafts.filter((draft) => draft.state === 'open')
    const draft = (shownDraft && open.some((candidate) => candidate.id === shownDraft.id) ? shownDraft : null)
      ?? [...open].sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0]
    if (!draft || draft.id === shownDraft?.id) {
      showFiles()
      return
    }
    showDraftOnSideCard(draft.id, showFiles)
  }, [draftFilesFrom, draftFilesPartId, draftsNodeId, draftsReadStatus, openDrafts, setSideCardContext, showDraftOnSideCard, shownDraft])
  // Card 5.22: the canvas comes back as it was left (the stage's and the rail's expansion, the rail's focus), from the
  // origin, else from the tab's copy after a reload on the viewer. It waits for a revision read to land, and it runs
  // with or without a side card, so a part someone else deleted meanwhile leaves the rest of the canvas as left.
  const restoreCanvas = controller.actions.restoreCanvas
  const appliedCanvasOrigin = useRef<typeof viewerReturnOrigin>(null)
  const pendingCanvas = useRef<{
    canvas: MasterNodeTreeCanvasReturn
    camera: MasterNodeTreeCameraTarget | null
  } | null>(null)
  // 5.31 (O1): the side card's region and focus from the tab's copy, for an origin that lost its own in a reload.
  const keptSideCard = useRef<{
    origin: NonNullable<typeof viewerReturnOrigin>
    region: NonNullable<typeof viewerReturnOrigin>['region']
    focusKey: string | null
  } | null>(null)
  const canvasRevisionReady = !revisionInspection || revisionInspection.status === 'success'
  const canvasKeeperProjectId = presentation?.projectId
  const canvasKeeperUserId = presentation?.userId
  useEffect(() => {
    if (viewerReturnOrigin && appliedCanvasOrigin.current !== viewerReturnOrigin) {
      appliedCanvasOrigin.current = viewerReturnOrigin
      const kept = canvasKeeperProjectId && canvasKeeperUserId
        ? takeMasterNodeTreeCanvasReturn(
          { projectId: canvasKeeperProjectId, userId: canvasKeeperUserId },
          viewerReturnOrigin.selection.partId,
        )
        : null
      // After a reload the origin is the route's own (no canvas, and the Files tab): the copy's region stands.
      keptSideCard.current = !viewerReturnOrigin.canvas && kept?.region
        ? { origin: viewerReturnOrigin, region: kept.region, focusKey: kept.focusKey ?? null }
        : null
      // The origin's own camera is the side card's restore below; the tab's copy brings one after a reload.
      pendingCanvas.current = viewerReturnOrigin.canvas
        ? { canvas: viewerReturnOrigin.canvas, camera: null }
        : kept && { canvas: kept.canvas, camera: viewerReturnOrigin.camera ? null : kept.camera }
    }
    const pending = pendingCanvas.current
    if (!pending || !canvasRevisionReady) return
    pendingCanvas.current = null
    restoreCanvas(pending.canvas)
    if (pending.camera) restoreCamera(pending.camera)
  }, [
    canvasKeeperProjectId,
    canvasKeeperUserId,
    canvasRevisionReady,
    restoreCamera,
    restoreCanvas,
    viewerReturnOrigin,
  ])
  useEffect(() => {
    if (!viewerReturnOrigin) {
      appliedViewerReturnOrigin.current = null
      return
    }
    if (!sideCardContext
      || appliedViewerReturnOrigin.current === viewerReturnOrigin) return
    appliedViewerReturnOrigin.current = viewerReturnOrigin
    const kept = keptSideCard.current?.origin === viewerReturnOrigin ? keptSideCard.current : null
    setSideCardContext({
      ...sideCardContext,
      revision: viewerReturnOrigin.revision,
      region: kept?.region ?? viewerReturnOrigin.region,
      previewView: viewerReturnOrigin.previewView,
      layers: [],
    })
    if (viewerReturnOrigin.camera) restoreCamera(viewerReturnOrigin.camera)
    const focusKey = kept ? kept.focusKey : viewerReturnOrigin.focusKey
    const focusOrigin = viewerReturnOrigin.focusOrigin
    queueMicrotask(() => {
      if (focusOrigin) {
        focusOrigin.focus()
      } else if (focusKey) {
        let found = false
        document.querySelectorAll<HTMLElement>('[data-mnt-focus-key]').forEach((element) => {
          if (element.dataset.mntFocusKey === focusKey) {
            element.focus()
            found = true
          }
        })
        // 4.14 review fix 1: if the picture's button (Open 3D Model, or Open 2D Drawing) is not on the page on return
        // (since 62.26 B it shows while the picture loads, and since 5.19 the return restores the 2D or 3D pick, so
        // only when the side card or its file row is not there), the switcher's pressed tab takes the focus: the view
        // the preview shows (4.14b review call 8).
        if (!found && focusKey === 'preview:picture') {
          document.querySelector<HTMLElement>('[data-mnt-focus-key^="preview:view"][aria-pressed="true"]')?.focus()
        }
      }
      onViewerReturnOriginRestored?.()
    })
  }, [
    onViewerReturnOriginRestored,
    restoreCamera,
    setSideCardContext,
    sideCardContext,
    viewerReturnOrigin,
  ])
  const [comparisonTakeover, setComparisonTakeover] = useState<
    RevisionComparisonTakeoverState | null
  >(null)
  // F, G and `/` act only on a tree the person can see (4.5a; 25.8C, 17.3A):
  // not while a viewer or a comparison takes the stage's place, and not while
  // a host draws a route over the tree and keeps it mounted under
  // `aria-hidden` (the workspace does, while a pin is placed from the node's
  // side card). On a 3D screen every letter is the lab's; the app's other
  // keys there are the pass-through list (viewer-pass-through-keys.ts).
  const stageReplaced = viewerTakeover !== null || comparisonTakeover !== null
  const stageShown = useCallback(() => (
    !stageReplaced && !surfaceRef.current?.closest('[aria-hidden="true"]')
  ), [stageReplaced])
  useMasterNodeTreeStageKeys({
    actions: controller.actions,
    isDragging: canvas.dragState !== null,
    onFocusSearch: focusSearch,
    stageShown,
  })
  const definitionActionNotice = useMasterNodeTreeDefinitionActionNotice()
  const requestDefinitionAction = definitionActionNotice.request
  const comparisonPart = sideCard?.partRead.part ?? null

  const commandStructure = sideCard?.structureActions?.structure ?? structure
  const projectActionContext = useMemo<MasterNodeTreeStructureActionContext | null>(() => (
    structureActions ? {
      projectId: structureActions.projectId,
      structure: commandStructure,
      definition: null,
      occurrencePath: null,
      revision: 'current',
    } : null
  ), [commandStructure, structureActions])
  const createAction = projectActionContext && structureActions
    ? structureActions.port.capabilities(projectActionContext).find((action) => (
        action.id === 'create-definition'
      ))
    : undefined
  // Where the stack's tiles land (R216; final-journey-walk Q2 a): under the
  // selected assembly; with a part selected, under its parent; with nothing
  // selected, under the node the rail stands on, the master or the scoped one.
  // A part picked in the graph with parents in several assemblies names no one
  // parent, so it lands as if nothing were selected. The occurrence travels
  // with it, so the new node is shown where it landed.
  const stackDestination = useMemo(() => {
    const { occurrences, rootPartId } = controller.model
    const occurrenceAt = (path: string | null | undefined) => (path
      ? occurrences.find(({ occurrencePath }) => occurrencePath === path)
      : undefined)
    const isAssembly = (partId: string) => controller.definitionsByPartId[partId]?.kind === 'assembly'
    const selectedPartId = controller.selection.partId
    const exact = occurrenceAt(controller.selection.occurrencePath)
    const places = !exact && selectedPartId
      ? occurrences.filter(({ partId }) => partId === selectedPartId)
      : []
    const parentOf = (occurrence: (typeof occurrences)[number]) => occurrenceAt(occurrence.parentOccurrencePath)
    const landing = exact
      ? isAssembly(exact.partId) ? exact : parentOf(exact)
      : places.length > 0 && selectedPartId && isAssembly(selectedPartId)
        ? places[0]
        : places.length > 0 && new Set(places.map((place) => parentOf(place)?.partId)).size === 1
          ? parentOf(places[0])
          : controller.scope
            ? occurrenceAt(controller.scope.occurrencePath)
            : undefined
    return landing
      ? { defaultParentPartId: landing.partId, occurrenceContext: landing.usagePath }
      // Nothing selected: the master is the fallback, and the create window's
      // parent starts empty (R338).
      : { defaultParentPartId: rootPartId, occurrenceContext: [] as readonly string[], parentIsFallback: true }
  }, [controller.definitionsByPartId, controller.model, controller.scope, controller.selection])
  const runCreateAction = projectActionContext && structureActions
    ? (definitionKind: 'part' | 'assembly', destination = stackDestination) => {
        controller.actions.closeStructureDrawer()
        void executeMasterNodeTreeStructureAction(
          structureActions.port,
          'create-definition',
          { ...projectActionContext, createDefinition: { definitionKind, ...destination } },
        )
      }
    : undefined
  const useExistingAction = projectActionContext && structureActions
    ? structureActions.port.capabilities(projectActionContext).find((action) => (
        action.id === 'use-existing'
      ))
    : undefined
  const runUseExistingAction = projectActionContext && structureActions
    ? (destination = stackDestination) => {
        controller.actions.closeStructureDrawer()
        void executeMasterNodeTreeStructureAction(
          structureActions.port,
          'use-existing',
          { ...projectActionContext, placeExisting: destination },
        )
      }
    : undefined
  // The card's plus (R306) names its node as the parent. A node in several
  // places opens its new place as the rail does with nothing selected: no
  // one occurrence is named.
  const occurrences = controller.model.occurrences
  const destinationUnder = useCallback((parentPartId: string) => {
    const places = occurrences.filter(({ partId }) => partId === parentPartId)
    return {
      defaultParentPartId: parentPartId,
      occurrenceContext: places.length === 1 ? places[0]!.usagePath : [] as readonly string[],
    }
  }, [occurrences])
  // The plus on master and sub-assembly cards (R306): the rail's stack for
  // one parent, greyed with the rail's reason while an older revision is
  // inspected (the rail hides its foot then). It is one object while its
  // facts hold (item 18); its presses run the latest actions.
  const cardActions = useRef({ runCreateAction, runUseExistingAction })
  useEffect(() => {
    cardActions.current = { runCreateAction, runUseExistingAction }
  })
  const plusVisible = Boolean(runCreateAction && createAction?.visible)
  const canCreate = createAction?.availability === 'enabled'
  const createReason = createAction?.disabledReason ?? null
  const useExistingVisible = Boolean(runUseExistingAction && useExistingAction?.visible)
  const canUseExisting = Boolean(useExistingAction?.visible && useExistingAction.availability === 'enabled')
  const useExistingReason = useExistingAction?.disabledReason ?? null
  const cardAddComponent = useMemo((): MasterNodeTreeCardAddComponent | null => (plusVisible
    ? {
        disabledReason: revisionInspection ? 'Historical revisions are read only.' : null,
        canCreate,
        canUseExisting,
        createReason,
        useExistingReason,
        onCreate: (parentPartId, kind) => cardActions.current.runCreateAction?.(kind, destinationUnder(parentPartId)),
        ...(useExistingVisible
          ? {
              onUseExisting: (parentPartId: string) => (
                cardActions.current.runUseExistingAction?.(destinationUnder(parentPartId))
              ),
            }
          : {}),
      }
    : null
  ), [
    canCreate,
    canUseExisting,
    createReason,
    destinationUnder,
    plusVisible,
    revisionInspection,
    useExistingReason,
    useExistingVisible,
  ])

  const openViewer = useCallback((
    target: MasterNodeTreeSnapshotTarget,
    /** The other view, when the opener knows it (a shown draft's own drawing). */
    alternate?: MasterNodeTreeSnapshotTarget | null,
    /** The node's Place Pin source, carried into the viewer (PIN-02). */
    pinSource?: MasterNodeTreePinSource | null,
  ) => {
    const originContext = sideCardState.context
    const partName = controller.model.cards.find(
      (card) => card.definition.partId === target.partId,
    )?.definition.name ?? target.fileName
    const activeElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const takeover = createMasterNodeTreeViewerTakeover({
      target,
      origin: {
        selection: controller.selection,
        revision: originContext?.revision ?? sideCard?.revision ?? { kind: 'current' },
        camera: {
          x: controller.camera.x,
          y: controller.camera.y,
          scale: controller.camera.scale,
        },
        region: originContext?.region ?? 'threads',
        previewView: originContext?.previewView,
        canvas: controller.canvasReturn,
        focusKey: activeElement?.dataset.mntFocusKey ?? null,
      },
      ...(alternate !== undefined ? { alternate } : {}),
      ...(pinSource ? { pinSource } : {}),
    })
    if (onViewerRouteOpen) {
      // The route unmounts the canvas, and a reload on the viewer loses the origin: the tab keeps the canvas (5.22).
      if (presentation) {
        keepMasterNodeTreeCanvasReturn(
          { projectId: presentation.projectId, userId: presentation.userId },
          target.partId,
          {
            canvas: controller.canvasReturn, camera: takeover.origin.camera,
            // 5.31 (O1): the side card's region too, so a reload on the viewer comes back on the same tab.
            region: takeover.origin.region, focusKey: takeover.origin.focusKey ?? null,
          },
        )
      }
      onViewerRouteOpen(takeover)
      return
    }
    setViewerTakeover({
      partName,
      revisionLabel: sideCardState.selectedRevisionLabel ?? 'Saved revision',
      takeover,
    })
    sideCard?.onOpenViewer?.(target)
  }, [
    controller.camera.scale,
    controller.camera.x,
    controller.camera.y,
    controller.canvasReturn,
    controller.model.cards,
    controller.selection,
    onViewerRouteOpen,
    presentation,
    sideCard,
    sideCardState.context,
    sideCardState.selectedRevisionLabel,
  ])

  // The viewer's other view (R326): what the opener named, else the
  // revision's other file.
  const viewerTarget = viewerTakeover?.takeover.target ?? null
  const viewerOpenedAlternate = viewerTakeover?.takeover.alternate
  const viewerPart = sideCard?.partRead.part ?? null
  const resolveViewerRevision = sideCard?.resolveRevision
  const viewerAlternate = useMemo(() => {
    if (!viewerTarget) return null
    if (viewerOpenedAlternate !== undefined) return viewerOpenedAlternate
    if (!viewerPart || viewerPart.id !== viewerTarget.partId || !resolveViewerRevision) return null
    const revision = resolveViewerRevision(viewerPart, {
      kind: 'snapshot', nodeId: viewerTarget.nodeId, checkinId: viewerTarget.checkinId,
    })
    return revision.status === 'ready' ? masterNodeTreeViewerAlternate(viewerTarget, revision.checkin.files) : null
  }, [resolveViewerRevision, viewerOpenedAlternate, viewerPart, viewerTarget])

  // A publication this Browse arms for the viewer it draws itself, with no
  // route owner: the legacy placement ends, the intent takes its place.
  const armLocalPublication = useCallback((input: MasterNodeTreeIssuePinPlacementRequest & {
    publication: NonNullable<MasterNodeTreeIssuePinPlacementRequest['publication']>
  }) => {
    pinPlacementResolveRef.current?.(null)
    pinPlacementResolveRef.current = null
    setPinPlacementInitial(undefined)
    setPinPlacementAsk(undefined)
    setPinPlacementFocus(null)
    const base = {
      intentId: crypto.randomUUID(),
      choices: input.publication.choices,
      chooserOpen: input.publication.choices.length > 1,
      temporaryGeometry: null,
      title: input.publication.kind === 'existing' ? input.publication.title : '',
      severity: input.publication.kind === 'existing'
        ? input.publication.severity : input.ask?.severity ?? null,
    }
    if (input.publication.kind === 'existing') {
      if (!input.ask) return false
      setIssuePublication({ ...base, kind: 'existing', issueId: input.publication.issueId, ask: input.ask })
    } else {
      setIssuePublication({ ...base, kind: 'new', issueId: null })
    }
    return true
  }, [])
  // The viewer Browse draws starts a new Issue itself (PIN-02): it asks this
  // Browse as it would ask a route owner, for the file already on show.
  // One intent at a time: a request never replaces the one under way.
  const viewerPublicationRoute = useMemo<MasterNodeTreeIssuePublicationRoutePort>(() => ({
    registerSource: () => () => {},
    request: (_sourceId, input) => !issuePublication && armLocalPublication(input),
  }), [armLocalPublication, issuePublication])

  const placeIssuePin = useCallback((input: MasterNodeTreeIssuePinPlacementRequest) => {
    if (input.publication) {
      if (publicationRoute) {
        if (!publicationRoute.request(publicationRouteSourceId, {
          ...input,
          publication: input.publication,
        })) return Promise.resolve(null)
        openViewer(input.target, input.alternate, input.pinSource)
        return Promise.resolve(null)
      }
      if (!armLocalPublication({ ...input, publication: input.publication })) return Promise.resolve(null)
      openViewer(input.target, input.alternate, input.pinSource)
      return Promise.resolve(null)
    }
    if (input.viewOnly) {
      setViewerRepinSource(input.repinSource ?? null)
      setIssuePublication(null)
      setPinPlacementInitial(undefined)
      setPinPlacementAsk(undefined)
      setPinPlacementFocus(input.focusIssueId ?? null)
      openViewer(input.target, input.alternate, input.pinSource)
      return Promise.resolve(null)
    }
    if (requestPinPlacement) {
      const placement = requestPinPlacement(input)
      openViewer(input.target, input.alternate, input.pinSource)
      return placement
    }
    return new Promise<MasterNodeTreePinGeometry | null>((resolve) => {
      pinPlacementResolveRef.current?.(null)
      pinPlacementResolveRef.current = resolve
      setPinPlacementInitial(input.initialGeometry)
      setPinPlacementAsk(input.ask)
      setPinPlacementFocus(input.focusIssueId ?? null)
      openViewer(input.target, input.alternate, input.pinSource)
    })
  }, [armLocalPublication, openViewer, publicationRoute, publicationRouteSourceId, requestPinPlacement])
  useLayoutEffect(() => { placeInViewer.current = placeIssuePin }, [placeIssuePin])

  const openComparison = useCallback((resolution: RevisionComparisonTakeoverState['resolution']) => {
    if (!comparisonPart) return
    if (!sideCard?.snapshotCollaboration?.viewer.renderComparison) return
    const originContext = sideCardState.context
    const target = comparisonViewerTarget(resolution)
    setComparisonTakeover({
      partName: comparisonPart.name,
      resolution,
      takeover: createMasterNodeTreeViewerTakeover({
        target,
        origin: {
          selection: controller.selection,
          revision: originContext?.revision ?? sideCard.revision,
          camera: {
            x: controller.camera.x,
            y: controller.camera.y,
            scale: controller.camera.scale,
          },
          region: 'history',
        },
      }),
    })
  }, [
    comparisonPart,
    controller.camera.scale,
    controller.camera.x,
    controller.camera.y,
    controller.selection,
    sideCard,
    sideCardState.context,
  ])
  const comparisonInteraction = useMasterNodeTreeComparisonSession({
    part: comparisonPart,
    viewerAvailable: Boolean(sideCard?.snapshotCollaboration?.viewer.renderComparison),
    onOpen: openComparison,
  })

  const inspectFileVersion = useCallback((
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin | null,
  ) => {
    if (!onProjectFileRouteOpen) return
    const originContext = sideCardState.context
    const fileDetailLayer = [...(originContext?.layers ?? [])].reverse().find(
      (layer) => layer.kind === 'file-detail',
    )
    onProjectFileRouteOpen({
      fileId,
      fileVersionId,
      origin: {
        selection: originContext
          ? {
              partId: originContext.partId,
              occurrencePath: originContext.occurrencePath,
            }
          : controller.selection,
        revision: originContext?.revision ?? sideCard?.revision ?? { kind: 'current' },
        camera: {
          x: controller.camera.x,
          y: controller.camera.y,
          scale: controller.camera.scale,
        },
        region: originContext?.region ?? 'files',
        previewView: originContext?.previewView,
        canvas: controller.canvasReturn,
        focusKey: fileDetailLayer?.kind === 'file-detail'
          ? `file:${fileDetailLayer.fileId}:${fileDetailLayer.fileVersionId}`
          : null,
        // An Activity subject open carries its own focus origin so Back
        // restores the Activity view and scroll; the file-detail layer
        // origin stays the fallback for a Version History selection.
        focusOrigin: focusOrigin ?? fileDetailLayer?.focusOrigin ?? null,
      },
    })
  }, [
    controller.camera.scale,
    controller.camera.x,
    controller.camera.y,
    controller.canvasReturn,
    controller.selection,
    onProjectFileRouteOpen,
    sideCard?.revision,
    sideCardState.context,
  ])

  const focusRailRow = controller.actions.focusRailRow
  const runtimeSideCard = useMemo(() => sideCard
    ? {
        ...sideCard,
        onOpenViewer: (target: MasterNodeTreeSnapshotTarget, pinSource?: MasterNodeTreePinSource | null) => (
          openViewer(target, undefined, pinSource)
        ),
        ...(!onViewerRouteOpen || requestPinPlacement
          ? { onPlaceIssuePin: placeIssuePin, placePin: workspace.placePin }
          : {}),
        removePin: workspace.removePin,
        onInspectFileVersion: onProjectFileRouteOpen
          ? inspectFileVersion
          : sideCard.onInspectFileVersion,
        onRevisionVerb: runRevisionVerb,
        draftTag: shownDraft ? draftTag(shownDraft) : null,
        shownDraftId: shownDraft?.id ?? null,
        // The head's rev button opens the stage card's rows (prototype revRowsFor).
        revisionOptions: hopperOptions,
        onFocusRail: focusRailRow,
        // A revision picked in the side card shows that revision, not the draft.
        onRouteChange: (input: Parameters<NonNullable<typeof sideCard.onRouteChange>>[0]) => {
          clearShownDraft()
          sideCard.onRouteChange?.(input)
        },
        revisionComparison: comparisonInteraction,
        structureActions: sideCard.structureActions ?? (structureActions
          ? { structure: commandStructure, port: structureActions.port }
          : undefined),
      }
    : undefined, [
      comparisonInteraction,
      focusRailRow,
      inspectFileVersion,
      onProjectFileRouteOpen,
      onViewerRouteOpen,
      openViewer,
      placeIssuePin,
      requestPinPlacement,
      runRevisionVerb,
      shownDraft,
      workspace.placePin,
      workspace.removePin,
      clearShownDraft,
      hopperOptions,
      sideCard,
      commandStructure,
      structureActions,
    ])

  const closeViewer = useCallback(() => {
    if (!viewerTakeover) return
    const restored = restoreMasterNodeTreeViewerTakeover(viewerTakeover.takeover)
    const restoredPartId = restored.selection.partId

    setViewerTakeover(null)
    pinPlacementResolveRef.current?.(null)
    pinPlacementResolveRef.current = null
    setPinPlacementInitial(undefined)
    setPinPlacementAsk(undefined)
    setPinPlacementFocus(null)
    setIssuePublication(null)
    setViewerRepinSource(null)
    workspace.clearViewerPinSource()
    sideCardState.setContext((current) => {
      if (!current || !restoredPartId) return null
      return {
        ...current,
        partId: restoredPartId,
        occurrencePath: restored.selection.occurrencePath,
        occurrencePaths: sideCardState.occurrencePathsFor(restoredPartId),
        revision: restored.revision,
        region: restored.region,
        layers: [],
      }
    })
    if (restoredPartId && sideCard?.onRouteChange) {
      sideCard?.onRouteChange?.({
        partId: restoredPartId,
        occurrencePath: restored.selection.occurrencePath,
        revision: restored.revision,
      })
    } else {
      handleSelectionChange(restored.selection)
    }
  }, [
    handleSelectionChange,
    sideCard,
    sideCardState,
    viewerTakeover,
    workspace,
  ])

  const closeComparison = useCallback(() => {
    if (!comparisonTakeover) return
    const restored = restoreMasterNodeTreeViewerTakeover(comparisonTakeover.takeover)
    const restoredPartId = restored.selection.partId

    setComparisonTakeover(null)
    sideCardState.setContext((current) => {
      if (!current || !restoredPartId) return null
      return {
        ...current,
        partId: restoredPartId,
        occurrencePath: restored.selection.occurrencePath,
        occurrencePaths: sideCardState.occurrencePathsFor(restoredPartId),
        revision: restored.revision,
        region: restored.region,
        layers: [],
      }
    })
    if (restoredPartId && sideCard?.onRouteChange) {
      sideCard.onRouteChange({
        partId: restoredPartId,
        occurrencePath: restored.selection.occurrencePath,
        revision: restored.revision,
      })
    } else {
      handleSelectionChange(restored.selection)
    }
  }, [
    comparisonTakeover,
    handleSelectionChange,
    sideCard,
    sideCardState,
  ])

  const chooseBreadcrumb = useCallback((item: MasterNodeTreeBreadcrumbItem) => {
    const target = selectionFromBreadcrumb(item.selection)
    if (!target) return
    // The breadcrumb ends a focused path (01g); it lays out its own view.
    controller.actions.endFocusPath({ restore: false })
    if (target.kind === 'occurrence') controller.actions.selectOccurrence(target.value)
    else controller.actions.navigateToDefinition(target.value)
  }, [controller.actions])

  // A card picked on the stage selects its place (01f): the one it is drawn
  // for. The side card opens on that same place, so the route a card opens
  // keeps its revision handling.
  // Picked on the stage, the camera stays where the hand put it.
  const selectPart = useCallback((partId: string, focusOrigin?: HTMLElement | null) => {
    if (canvas.consumeSuppressedSelection(partId)) return
    // The side card opens on the place the stage selects, so its route starts
    // at that place's pin: a pinned card's rev tag never passes through the
    // latest while the selection lands.
    sideCardState.openDefinition(partId, stagePickFor(partId), focusOrigin)
    controller.actions.selectOnStage(partId)
  }, [canvas, controller.actions, sideCardState, stagePickFor])
  // 03d: the no-model toast's Add model selects the node, if the side card has left it, and opens its Files region on
  // the first revision, the node menu's "Add 2D/3D files…" path.
  const sideCardOnPartId = sideCardState.context?.partId ?? null
  const setSideCardRegionContext = sideCardState.setContext
  useEffect(() => {
    addModelRef.current = (partId: string) => {
      if (sideCardOnPartId !== partId) selectPart(partId)
      setSideCardRegionContext((current) => (current && current.partId === partId
        ? selectMasterNodeTreeSideCardRegion(current, 'files')
        : current))
    }
  }, [selectPart, setSideCardRegionContext, sideCardOnPartId])
  // A card of one revision opens its own place the same way.
  const selectPlace = useCallback((card: MasterNodeTreeCardModel, focusOrigin?: HTMLElement | null) => {
    const cardKey = masterNodeTreeCardKey(card)
    if (canvas.consumeSuppressedSelection(cardKey)) return
    const place = controller.stagePlaceFor(cardKey)
      ?? card.occurrences.find((occurrence) => occurrence.usageId)?.occurrencePath
    if (!place) return
    sideCardState.openDefinition(card.definition.partId, place, focusOrigin)
    controller.actions.selectOccurrenceOnStage(place, cardKey)
  }, [canvas, controller, sideCardState])
  // The files a place's Open 3D / Open 2D reach (01g-8): those of the revision
  // that place shows, from its usage; the master, a place the read says
  // nothing of, or no place at all reads the node's latest revision's.
  // `older`: the place shows a revision before the node's latest.
  const placeFiles = useCallback((partId: string, occurrencePath: string | null) => {
    const definition = controller.definitionsByPartId[partId]
    const usageId = occurrencePath
      ? controller.model.occurrences.find((occurrence) => occurrence.occurrencePath === occurrencePath)?.usageId
      : null
    const usage = usageId
      ? controller.model.usages.find((candidate) => candidate.usageId === usageId && candidate.childPartId === partId)
      : undefined
    const latest = definition?.currentReleaseId ?? null
    return {
      files: usage?.shownRevisionFiles ?? definition?.revisionFiles ?? null,
      older: Boolean(usage && latest && (usage.pinnedReleaseNodeId ?? latest) !== latest),
    }
  }, [controller.definitionsByPartId, controller.model.occurrences, controller.model.usages])
  // Open 3D / Open 2D on a place (01g-8, 1A): the side card shows the
  // revision that place shows before the viewer opens, as picking it in the
  // side card's revision menu does (which also drops a draft on show). A
  // card selects its place, never only its part, so a pin the person picked
  // the latest over, or another revision viewed there, gives way to the pin.
  const selectCardToOpen = useCallback((card: MasterNodeTreeCardModel, focusOrigin?: HTMLElement | null) => {
    const byPlace = Boolean(card.shownRelease)
      || (!revisionInspection && card.occurrences.some((occurrence) => occurrence.usageId))
    if (byPlace && placeFiles(
      card.definition.partId,
      controller.stagePlaceFor(masterNodeTreeCardKey(card)),
    ).older) clearShownDraft()
    if (byPlace) selectPlace(card, focusOrigin)
    else selectPart(card.definition.partId, focusOrigin)
  }, [clearShownDraft, controller, placeFiles, revisionInspection, selectPart, selectPlace])
  const cardFilesFor = useCallback((card: MasterNodeTreeCardModel) => (
    placeFiles(card.definition.partId, controller.stagePlaceFor(masterNodeTreeCardKey(card))).files
  ), [controller, placeFiles])

  const levelsProjectId = presentation?.projectId ?? null
  const stageIssueFeature = sideCard?.snapshotCollaboration?.issues.feature
  const stageIssuesCanWork = Boolean(
    stageIssueFeature
      && sideCard?.snapshotCollaboration?.issues.canCreate
      && !sideCard.reviewEntry?.writeLockReason,
  )
  const stageIssuesReadOnlyReason = sideCard?.snapshotCollaboration?.issues.disabledReason
    ?? sideCard?.reviewEntry?.writeLockReason
    ?? 'Issue actions are unavailable in this view.'
  // Level 2, beside the card whose levels are open (R125). The join is the
  // prototype's 40, and the box hangs on the card's own join line, centred on
  // it, so the rule leaves the card's edge exactly where a branch's edge does
  // however tall the card renders.
  const renderStageLevels = useCallback(({ partId, position, joinY, cardWidth }: {
    partId: string
    position: { x: number; y: number }
    joinY: number
    cardWidth: number
  }) => {
    if (!stageIssuesOn || !stageLevels.isOpen(partId) || !levelsProjectId) return null
    const target = revisionTargetForPart(partId)
    if (!target) return null
    const definition = controller.definitionsByPartId[partId]
    // One revision, read and named from the same resolved card target.
    const shown = revisionNumberForPart(partId)
    const exactDraftsReady = drafts.draftsPartId === partId
      && drafts.revisionsStatus === 'ready'
    const draftCount = exactDraftsReady
      ? openDrafts.length
      : definition?.drafts?.length
    const stageOpenDrafts = draftCount === undefined
      ? null
      : {
          count: draftCount,
          // One draft: its own number, which may skip (batch 03); the
          // structure read's copy until the revisions read answers. No
          // draft: the next up-rev's default, the latest plus one.
          toRevision: draftCount > 1
            ? null
            : draftCount === 1 && exactDraftsReady
              ? openDrafts[0]?.toRevision ?? null
              : draftCount === 1 && typeof definition?.drafts?.[0]?.toRevision === 'number'
                ? definition.drafts[0].toRevision
                : definition?.revisionNumber === null || definition?.revisionNumber === undefined
                  ? null
                  : definition.revisionNumber + 1,
        }
    return (
      <MasterNodeTreeStageIssues
        key={`levels:${partId}`}
        onAddIssue={() => {
          // This is a direct stage action, so it cannot be swallowed by a
          // stale drag-suppression token. The runtime performs the same Issue
          // verb as the card and header, which opens the existing composer.
          sideCardState.openDefinition(partId, stagePickFor(partId), null)
          controller.actions.selectOnStage(partId)
          requestCardVerb(partId, 'thread')
        }}
        onClose={() => stageLevels.close(partId, 2)}
        onCloseIssue={() => stageLevels.close(partId, 3)}
        onOpenIssue={(issueId) => {
          // Opening here gives this Issue to level 3. Only the same Issue in
          // the side card relinquishes its workplace; another Issue, task or
          // composer remains exactly where it is (prototype B2).
          sideCardState.setContext((current) => (
            relinquishMatchingSideCardIssue(current, partId, issueId)
          ))
          stageLevels.openIssue(partId, issueId)
        }}
        onOpenComments={(issueId) => {
          // Comments have one home, the side card (R65). Select this node,
          // release level 3, then open the existing Issue door. The level-4
          // guard has already admitted this callback inside the stage box.
          sideCardState.openDefinition(partId, stagePickFor(partId), null)
          controller.actions.selectOnStage(partId)
          stageLevels.close(partId, 3)
          openIssueDoor(issueId, 'comments')
        }}
        onLeaveGuardChange={(guard) => registerStageLeaveGuard(partId, guard)}
        partId={partId}
        partName={definition?.name ?? 'this node'}
        projectId={levelsProjectId}
        releaseNodeId={target.releaseNodeId}
        revisionLabel={shown === null ? 'this rev' : `Rev ${shown}`}
        openDrafts={stageOpenDrafts}
        feature={stageIssueFeature}
        canWork={stageIssuesCanWork}
        readOnlyReason={stageIssuesReadOnlyReason}
        selectedIssueId={stageLevels.issueOf(partId)}
        shownDraft={Boolean(shownDraft && draftsNodeId === partId)}
        style={{
          ...stageLevelPlacement(position, joinY, cardWidth),
          zIndex: 10 + stageLevels.depthOf(partId),
        }}
      />
    )
  }, [
    controller.definitionsByPartId,
    controller.actions,
    drafts.draftsPartId,
    drafts.revisionsStatus,
    openDrafts,
    requestCardVerb,
    revisionNumberForPart,
    levelsProjectId,
    revisionTargetForPart,
    openIssueDoor,
    registerStageLeaveGuard,
    shownDraft,
    draftsNodeId,
    sideCardState,
    stageIssueFeature,
    stageIssuesCanWork,
    stageIssuesReadOnlyReason,
    stageIssuesOn,
    stageLevels,
    stagePickFor,
  ])

  // The structure rows of one place (R216, R252): the rail row's ⋯, and the
  // card and rail right-click menus (01g). A row chosen from a right-click
  // menu that turns out not allowed says so in the viewer's warning toast.
  const structureMenuFor = useCallback((input: {
    partId: string
    kind: MasterNodeTreeCardModel['definition']['kind']
    name: string
    occurrencePath: string | null
    reuseCount: number
    master: boolean
  }) => {
    if (!structureActions) return null
    const capturedRow = Boolean(revisionInspection && (
      input.partId === revisionInspection.partId
      || (input.occurrencePath ?? '').split('.').slice(1).some((usageId) =>
        !commandStructure.usages.some((usage) => usage.usageId === usageId))
    ))
    const occurrenceCount = sideCard?.currentWhereUsed?.status === 'ready'
      ? Math.max(1, sideCard.currentWhereUsed.occurrencePathsFor(input.partId).length)
      : input.reuseCount
    const historical = capturedRow || Boolean(sideCard?.revisionForPart?.(input.partId))
    const context: MasterNodeTreeStructureActionContext = {
      projectId: structureActions.projectId,
      structure: commandStructure,
      definition: {
        partId: input.partId,
        kind: input.kind,
        name: input.name,
        occurrenceCount,
      },
      occurrencePath: historical ? null : input.occurrencePath,
      revision: historical ? 'historical' : 'current',
    }
    return {
      actions: masterNodeTreeMenuActions('rail-row', structureActions.port.capabilities(context), {
        master: input.master,
      }),
      onAction: (action: MasterNodeTreeActionId, options?: { fromMenu?: boolean }) => {
        const execute = () => {
          void executeMasterNodeTreeStructureAction(
            structureActions.port,
            action,
            context,
          ).then((result) => {
            if (options?.fromMenu && result.status === 'unavailable') {
              notAllowed(STRUCTURE_FAILURES[action], result.reason)
            }
          })
        }
        requestDefinitionAction({
          action,
          notice: input.occurrencePath
            ? masterNodeTreePlacementImpactNotice(commandStructure, input.occurrencePath)
            : null,
          execute,
        })
      },
    }
  }, [commandStructure, requestDefinitionAction, revisionInspection, sideCard, structureActions])

  // The right-click menus (01g): a card's, a rail row's, the empty canvas's and
  // a "+N more" list node's. One at a time across the stage: opening one
  // closes the revision list and the "On the stage" menu, and theirs close it.
  type StageMenu =
    | {
      kind: 'node'
      surface: 'card' | 'rail'
      partId: string
      cardKey: string
      occurrencePath: string | null
      select: () => void
      /** Open 3D / Open 2D's pick: the place, so its revision shows first (01g-8). */
      selectToOpen: () => void
      anchor: { x: number; y: number; flipAboveY?: number }
      origin: HTMLElement
    }
    | { kind: 'canvas'; anchor: { x: number; y: number } }
    | {
      kind: 'list'
      parentPartId: string
      anchor: { x: number; y: number; flipAboveY?: number }
      origin: HTMLElement
    }
  const [stageMenu, setStageMenu] = useState<StageMenu | null>(null)
  const closeStageMenu = useCallback(() => setStageMenu(null), [])
  useEffect(() => {
    if (!stageMenu) return undefined
    const owner = {}
    const stop = onOtherStageMenuOpen(owner, () => setStageMenu(null))
    announceStageMenuOpen(owner)
    return stop
  }, [stageMenu])
  // The right-clicked card or row wears its hover look while its menu is open
  // (its own attribute: not :hover, and not the mirrored hover). The one
  // writer of data-menu-target: never rendered by React (4.5).
  useEffect(() => {
    if (!stageMenu || stageMenu.kind === 'canvas') return undefined
    const target = stageMenu.origin.closest<HTMLElement>(
      '.k-mnt-browse-card, .mnt-browse-rail-row, .k-mnt-browse-list',
    ) ?? stageMenu.origin
    target.setAttribute('data-menu-target', 'true')
    return () => target.removeAttribute('data-menu-target')
  }, [stageMenu])
  // "Arrange child nodes" hangs the "On the stage" menu under its parent's card.
  const [cardAnchoredListPartId, setCardAnchoredListPartId] = useState<string | null>(null)
  // "Add component…" from a menu: the card plus's own dialog, for that parent.
  const [menuAddComponent, setMenuAddComponent] = useState<{
    partId: string
    name: string
    meta: string | null
    origin: { current: HTMLElement | null }
  } | null>(null)
  const permissionsLoading = permissions?.isLoading ?? false
  const writeRowsShown = !revisionReadOnly && !permissionsLoading
  const canAddComponentFromMenu = plusVisible && !revisionInspection && (canCreate || canUseExisting)

  const openCardMenu = useCallback((
    card: MasterNodeTreeCardModel,
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => {
    if (!stageShown()) return
    const cardKey = masterNodeTreeCardKey(card)
    setStageMenu({
      kind: 'node',
      surface: 'card',
      partId: card.definition.partId,
      cardKey,
      occurrencePath: controller.stagePlaceFor(cardKey),
      select: () => (card.shownRelease
        ? selectPlace(card, origin)
        : selectPart(card.definition.partId, origin)),
      selectToOpen: () => selectCardToOpen(card, origin),
      anchor,
      origin,
    })
  }, [controller, selectCardToOpen, selectPart, selectPlace, stageShown])
  // A rail pick, by click or by a rail menu's Open 3D, Issue or Up-rev: off
  // the focused path it ends the focus, then the place opens as it always
  // does; on the path it just selects (01g).
  const selectRailRow = useCallback((row: MasterNodeTreeRailRow, focusOrigin?: HTMLElement | null) => {
    if (controller.focus && !controller.focus.pathOccurrencePaths.has(row.occurrence.occurrencePath)) {
      controller.actions.endFocusPath()
    }
    sideCardState.openDefinition(
      row.definition.partId,
      row.occurrence.occurrencePath,
      controller.responsive.isNarrow
        ? structureTriggerRef.current ?? focusOrigin
        : focusOrigin,
    )
    // A rail pick: the camera glides to the card (01f, G3B).
    controller.actions.selectOccurrence(row.occurrence.occurrencePath, { glide: true })
    controller.actions.closeStructureDrawer()
  }, [controller, sideCardState])
  const openRowMenu = useCallback((
    row: MasterNodeTreeRailRow,
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => {
    const occurrence = controller.model.occurrences.find(
      (candidate) => candidate.occurrencePath === row.occurrence.occurrencePath,
    )
    setStageMenu({
      kind: 'node',
      surface: 'rail',
      partId: row.definition.partId,
      cardKey: occurrence
        ? masterNodeTreeOccurrenceCardKey(controller.model, occurrence)
        : row.definition.partId,
      occurrencePath: row.occurrence.occurrencePath,
      select: () => selectRailRow(row, origin),
      selectToOpen: () => {
        if (placeFiles(row.definition.partId, row.occurrence.occurrencePath).older) clearShownDraft()
        selectRailRow(row, origin)
      },
      anchor,
      origin,
    })
  }, [clearShownDraft, controller, placeFiles, selectRailRow])
  const openListMenu = useCallback((
    node: { parentPartId: string },
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => {
    if (!stageShown()) return
    setStageMenu({ kind: 'list', parentPartId: node.parentPartId, anchor, origin })
  }, [stageShown])
  const openCanvasMenu = useCallback((anchor: { x: number; y: number }) => {
    if (!stageShown()) return
    setStageMenu({ kind: 'canvas', anchor })
  }, [stageShown])
  useLayoutEffect(() => {
    canvasMenuRef.current = openCanvasMenu
  }, [openCanvasMenu])

  // "Show in rail" and "Show on canvas" (01g): the row or card pulses once it
  // is drawn, the row scrolled in only as far as needed; nothing is selected.
  const pulse = controller.pulse
  const pulsedRequest = useRef<number | null>(null)
  const pulseRows = controller.railRows
  const pulseProjection = controller.projection
  // A pulse once started runs its 1.2 s: a rail or stage change inside it
  // does not cut it short (01g review); only leaving the surface does.
  const pulseTimers = useRef(new Map<HTMLElement, number>())
  useEffect(() => {
    const timers = pulseTimers.current
    return () => {
      timers.forEach((timer, element) => {
        window.clearTimeout(timer)
        element.removeAttribute('data-pulse')
      })
      timers.clear()
    }
  }, [])
  useEffect(() => {
    if (!pulse || pulsedRequest.current === pulse.requestKey) return
    const selector = pulse.target === 'rail'
      ? `.mnt-browse-rail-row[data-occurrence-path="${CSS.escape(pulse.key)}"]`
      : `.k-mnt-browse-card[data-part-id="${CSS.escape(pulse.key)}"]`
    // The rail drawer portals out of the surface on a narrow window.
    const element = document.querySelector<HTMLElement>(selector)
    if (!element) return
    pulsedRequest.current = pulse.requestKey
    const timers = pulseTimers.current
    const start = () => {
      window.clearTimeout(timers.get(element))
      element.removeAttribute('data-pulse')
      // Read once, so a second pulse on the same element restarts its animation.
      void element.offsetWidth
      element.setAttribute('data-pulse', 'true')
      timers.set(element, window.setTimeout(() => {
        element.removeAttribute('data-pulse')
        timers.delete(element)
      }, 1200))
    }
    // F1: the row is revealed at the nearest edge (after any growth), then pulses.
    const revealed = pulse.target === 'rail'
      ? revealRailRow(element.closest<HTMLElement>('[role="tree"]'), element, { afterGrowth: true })
      : undefined
    if (revealed) void revealed.then(() => { if (element.isConnected) start() })
    else start()
  }, [pulse, pulseProjection, pulseRows])

  // A revision switch or a saved snapshot opening ends a focused path (01g);
  // the snapshot's side card closing does not (01g review).
  const endFocusPath = controller.actions.endFocusPath
  const revisionViewKey = revisionInspection?.key ?? ''
  const snapshotOpen = Boolean(sideCard?.snapshotReadOnly)
  const lastFocusEndingView = useRef({ revisionViewKey, snapshotOpen })
  useEffect(() => {
    const last = lastFocusEndingView.current
    if (last.revisionViewKey === revisionViewKey && last.snapshotOpen === snapshotOpen) return
    lastFocusEndingView.current = { revisionViewKey, snapshotOpen }
    if (last.revisionViewKey !== revisionViewKey || (snapshotOpen && !last.snapshotOpen)) endFocusPath()
  }, [endFocusPath, revisionViewKey, snapshotOpen])
  // Escape closes one layer per press (01g): a menu, the "+N more" menu or
  // the search list, a drag and the side card each claim theirs first; the
  // focused path is the last.
  const focusOn = controller.focus !== null
  const escapeLayers = useRef({ sideCard: false, menu: false, drag: false })
  useEffect(() => {
    escapeLayers.current = {
      sideCard: Boolean(sideCard && sideCardState.context),
      menu: stageMenu !== null,
      drag: canvas.dragState !== null,
    }
  })
  useEffect(() => {
    if (!focusOn) return undefined
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const layers = escapeLayers.current
      if (layers.sideCard || layers.menu || layers.drag || !stageShown()) return
      const target = event.target
      // The rail's search field passes on an Escape its list did not take
      // (Y13): with no side card open, that one ends the path (10 Oct, 1A).
      // In the drawer the drawer is the next layer, not the path.
      const railSearch = target === searchInputRef.current
        && target instanceof HTMLElement
        && !target.closest('[role="dialog"]')
      if (!railSearch && target instanceof HTMLElement && (target.isContentEditable
        || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
        || target.closest('[role="dialog"], [role="menu"], [role="listbox"]'))) return
      event.preventDefault()
      endFocusPath()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [endFocusPath, focusOn, stageShown])
  // The chip at the stage's top centre (G1A): its name, Show all, and ×.
  const focusChip = controller.focus ? (
    <div aria-label="Focused path" className="k-mnt-focus-chip" role="status">
      <KyumiIcon className="k-mnt-focus-chip__glyph" name="path" />
      <span className="k-mnt-focus-chip__text">
        Focused path · <strong>{controller.focus.name}</strong>
      </span>
      <button className="k-mnt-focus-chip__all" onClick={() => endFocusPath()} type="button">
        Show all
      </button>
      <button
        aria-label="Leave focused path"
        className="k-mnt-focus-chip__close"
        onClick={() => endFocusPath()}
        type="button"
      >
        <KyumiIcon name="close" />
      </button>
    </div>
  ) : null

  const glyph = (name: Parameters<typeof KyumiIcon>[0]['name']) => <KyumiIcon name={name} />
  // A rail row's menu closes when its row leaves the rows (Y7): a collapse,
  // a scope or a Rev switch took it. Set while rendering, so no frame shows
  // the menu without its row.
  if (
    stageMenu?.kind === 'node'
    && stageMenu.surface === 'rail'
    && !controller.railRows.some((candidate) => candidate.occurrence.occurrencePath === stageMenu.occurrencePath)
  ) {
    setStageMenu(null)
  }
  // Collapse all, from the view menu or the canvas menu, is a swap for the
  // rail (Y15, design.md 4): the rail reads and clears this on its next
  // commit; a Collapse all that changes nothing leaves no stale flag past the
  // next frame.
  const railCollapseAllRef = useRef(false)
  const collapseAllFromRail = () => {
    railCollapseAllRef.current = true
    controller.actions.collapseAll()
    window.requestAnimationFrame(() => { railCollapseAllRef.current = false })
  }

  const stageMenuView = ((): {
    label: string
    heading: string
    headingGlyph?: ReactNode
    headingTitle?: string
    items: ContextMenuEntry[]
    anchor: { x: number; y: number; flipAboveY?: number }
    returnFocusTo: HTMLElement | null
    /** A rail row's menu holds its tree and closes on blur and resize (Y7). */
    rail?: { tree: HTMLElement | null }
  } | null => {
    if (!stageMenu) return null
    if (stageMenu.kind === 'canvas') {
      return {
        label: 'Canvas actions',
        heading: 'Canvas',
        anchor: stageMenu.anchor,
        returnFocusTo: null,
        items: [
          { id: 'fit', label: 'Fit view', glyph: glyph('fit'), keys: ['F'], onSelect: controller.actions.fitCamera },
          {
            id: 'reset',
            label: 'Reset positions',
            glyph: glyph('reset'),
            keys: ['G'],
            onSelect: controller.actions.resetDrawnPositions,
          },
          { id: 'collapse-all', label: 'Collapse all', glyph: glyph('collapse-all'), onSelect: collapseAllFromRail },
          { id: 'separator-view', separator: true },
          {
            id: 'view-settings',
            label: 'View settings…',
            glyph: glyph('view-options'),
            onSelect: () => setViewSettingsAt((current) => ({
              x: stageMenu.anchor.x,
              y: stageMenu.anchor.y,
              requestKey: (current?.requestKey ?? 0) + 1,
            })),
          },
        ],
      }
    }
    if (stageMenu.kind === 'list') {
      const node = controller.projection.listNodes.find(
        (candidate) => candidate.parentPartId === stageMenu.parentPartId,
      )
      if (!node) return null
      const heading = node.hiddenCount === 0
        ? `All ${node.childPartIds.length} child ${node.childPartIds.length === 1 ? 'node' : 'nodes'} shown`
        : `${node.hiddenCount} more child ${node.hiddenCount === 1 ? 'node' : 'nodes'}`
      return {
        label: `Actions for ${heading}`,
        heading,
        anchor: stageMenu.anchor,
        returnFocusTo: stageMenu.origin,
        items: [
          {
            id: 'arrange',
            label: 'Arrange child nodes',
            glyph: glyph('arrange'),
            onSelect: () => {
              setCardAnchoredListPartId(null)
              controller.actions.setListOpen(node.parentPartId, true)
            },
          },
          // "Show all" ticks every child of that parent, saved like the
          // person's own ticks (01f's "All").
          ...(node.hiddenCount > 0 ? [{
            id: 'show-all',
            label: 'Show all',
            glyph: glyph('eye'),
            onSelect: () => controller.actions.chooseListChildren(
              node.parentPartId,
              node.childPartIds,
              true,
              'list-node',
            ),
          }] : []),
        ],
      }
    }
    const menu = stageMenu
    const definition = controller.definitionsByPartId[menu.partId]
    if (!definition) return null
    const kind = masterNodeTreeNodeKind(controller.model.rootPartId, definition)
    const row = menu.surface === 'rail'
      ? controller.railRows.find((candidate) => candidate.occurrence.occurrencePath === menu.occurrencePath)
      : undefined
    if (menu.surface === 'rail' && !row) return null
    const hasChildren = controller.model.edges.some((edge) => edge.parentPartId === menu.cardKey)
    const stageExpanded = controller.projection.edges.some((edge) => edge.parentPartId === menu.cardKey)
      || controller.projection.listNodes.some((node) => node.parentPartId === menu.cardKey)
    const structure = structureMenuFor({
      partId: menu.partId,
      kind: definition.kind,
      name: definition.name,
      occurrencePath: menu.occurrencePath,
      reuseCount: row?.reuseCount
        ?? controller.model.occurrences.filter((occurrence) => occurrence.partId === menu.partId).length,
      master: kind === 'master',
    })
    // The files of the revision the place shows (01g-8): a card pinned to an
    // older revision reads that revision's, not the latest's.
    const place = placeFiles(menu.partId, menu.occurrencePath)
    const hasOpenDraft = Boolean(definition.drafts?.some((draft) => draft.state === 'open'))
    // Files go into a draft where the node's revision is frozen: always on a
    // place showing an older revision (01g-8, 2B).
    const filesIntoDraft = hasOpenDraft && (place.older || !definition.filesEditable)
    const entries = masterNodeTreeNodeMenu({
      kind,
      surface: menu.surface,
      writable: writeRowsShown,
      files: place.files,
      // Where files can still land: the node's open first revision, or an
      // open draft of it (the side card's own rule for its Add 2D/3D files).
      // An older revision is frozen: only an open draft takes them.
      canAddFiles: place.older ? hasOpenDraft : Boolean(definition.filesEditable) || hasOpenDraft,
      canAddComponent: canAddComponentFromMenu,
      revisionVerb: revisionVerbFor(menu.partId),
      revisionVerbReason: revisionVerbReasonFor(menu.partId),
      // Hidden on the master and on the card already focused (01g).
      canFocusPath: menu.occurrencePath !== null && controller.focus?.occurrencePath !== menu.occurrencePath,
      branch: hasChildren
        ? { expanded: menu.surface === 'rail' ? Boolean(row?.expanded) : stageExpanded }
        : null,
      canArrange: controller.projection.childMenus.some((child) => child.parentPartId === menu.cardKey),
      structure: structure?.actions ?? [],
    })
    const run = (action: MasterNodeTreeNodeMenuAction) => {
      switch (action) {
        case 'open-3d':
          menu.selectToOpen()
          requestMenuVerb(menu.partId, 'view-3d')
          return
        case 'open-2d':
          menu.selectToOpen()
          requestMenuVerb(menu.partId, 'view-2d')
          return
        case 'issue':
          menu.select()
          requestMenuVerb(menu.partId, 'thread')
          return
        case 'revise':
          menu.select()
          requestMenuVerb(menu.partId, 'up-rev')
          return
        case 'add-files':
          menu.select()
          // Files that go into an open draft: the side card opens on it (01g-7).
          if (filesIntoDraft) {
            setDraftFilesRequest({ partId: menu.partId, from: draftsNodeId })
            return
          }
          setSideCardContext((current) => (current && current.partId === menu.partId
            ? selectMasterNodeTreeSideCardRegion(current, 'files')
            : current))
          return
        case 'add-component':
          setMenuAddComponent({
            partId: menu.partId,
            name: definition.name,
            meta: [
              definition.partNumber,
              definition.revisionNumber !== null ? `Rev ${definition.revisionNumber}` : null,
            ].filter(Boolean).join(' · ') || null,
            origin: { current: menu.origin },
          })
          return
        case 'locate':
          if (!menu.occurrencePath) return
          if (menu.surface === 'card') controller.actions.showInRail(menu.occurrencePath)
          else controller.actions.showOnCanvas(menu.occurrencePath)
          return
        case 'focus-path':
          if (!menu.occurrencePath) return
          sideCardState.openDefinition(menu.partId, menu.occurrencePath, menu.origin)
          controller.actions.focusPath(menu.occurrencePath)
          return
        case 'expand':
        case 'collapse':
          if (menu.surface === 'rail' && menu.occurrencePath) {
            controller.actions.toggleOccurrenceExpanded(menu.occurrencePath)
          } else controller.actions.togglePartExpansion(menu.partId)
          return
        case 'arrange':
          setCardAnchoredListPartId(menu.cardKey)
          controller.actions.setListOpen(menu.cardKey, true)
          return
        default:
          structure?.onAction(action, { fromMenu: true })
      }
    }
    return {
      label: `Actions for ${definition.name}`,
      // The node's kind glyph and its name, titled "Part · Camera Body" (9 Oct).
      heading: definition.name,
      headingGlyph: <MasterNodeTreeKindGlyph kind={kind} />,
      headingTitle: `${masterNodeTreeNodeMenuHeading(kind)} · ${definition.name}`,
      anchor: menu.anchor,
      returnFocusTo: menu.origin,
      ...(menu.surface === 'rail'
        ? { rail: { tree: menu.origin.closest<HTMLElement>('.mnt-browse-rail__tree') } }
        : {}),
      items: entries.map((entry, index): ContextMenuEntry => (entry === 'separator'
        ? { id: `separator-${index}`, separator: true }
        : {
          id: entry.action,
          label: entry.label,
          glyph: glyph(entry.glyph),
          ...(entry.keys ? { keys: entry.keys } : {}),
          ...(entry.tone ? { tone: entry.tone } : {}),
          ...(entry.inactiveReason ? { inactiveReason: entry.inactiveReason } : {}),
          onSelect: () => run(entry.action),
        })),
    }
  })()

  // "Issues on the stage" (R125), now in the stage's View settings (01g ref 7):
  // turning it off waits for each open cascade's Discard first.
  const setShowStageIssues = useCallback((show: boolean) => {
    if (show) {
      railView.setShowStageIssues(true)
      return
    }
    const guarded = [...stageLeaveGuards.current.keys()]
    const closeAfter = (index: number) => {
      if (index >= guarded.length) {
        railView.setShowStageIssues(false)
        return
      }
      requestStageLeave(guarded[index], () => closeAfter(index + 1))
    }
    closeAfter(0)
  }, [railView, requestStageLeave])
  // The canvas menu's "View settings…" opens the header's panel at the pointer.
  const [viewSettingsAt, setViewSettingsAt] = useState<{ x: number; y: number; requestKey: number } | null>(null)

  const rail = (
    <MasterNodeTreeRail
      activeOccurrencePath={controller.focusedOccurrencePath}
      authoritativeFocus={structureActions?.authoritativeFocus}
      collapseAllRef={railCollapseAllRef}
      directedFocus={controller.railFocusRequest}
      createAction={createAction}
      useExistingAction={useExistingAction}
      density={railView.density}
      focusOccurrencePath={controller.railFocusOccurrencePath === 'o1'
        ? null
        : controller.railFocusOccurrencePath}
      revealOccurrencePath={controller.selection.occurrencePath}
      getStructureActions={structureActions ? (row) => {
        const set = structureMenuFor({
          partId: row.definition.partId,
          kind: row.definition.kind,
          name: row.definition.name,
          occurrencePath: row.occurrence.occurrencePath,
          reuseCount: row.reuseCount,
          master: row.nodeKind === 'master',
        })!
        return { actions: set.actions, onAction: (action) => set.onAction(action) }
      } : undefined}
      masterName={masterName}
      mode={controller.responsive.isNarrow ? 'drawer' : 'rail'}
      onClearScope={() => {
        const requestEpoch = ++scopeRequestEpoch.current
        const decision = rootRevision?.onScopeRequest?.(null)
        if (decision instanceof Promise) {
          void decision.then((allowed) => {
            if (allowed && requestEpoch === scopeRequestEpoch.current) controller.actions.clearScope()
          })
        } else if (decision !== false) controller.actions.clearScope()
      }}
      onCreateAction={runCreateAction ? (kind) => runCreateAction(kind) : undefined}
      onUseExistingAction={runUseExistingAction ? () => runUseExistingAction() : undefined}
      onAuthoritativeFocusHandled={structureActions?.onAuthoritativeFocusHandled}
      onRovingChange={(row) => controller.actions.focusOccurrence(
        row.occurrence.occurrencePath,
      )}
      onRowSelect={selectRailRow}
      onOpenRowMenu={openRowMenu}
      onRowToggle={(row) => controller.actions.toggleOccurrenceExpanded(
        row.occurrence.occurrencePath,
      )}
      onSearchChange={controller.actions.setSearchQuery}
      onSearchResultChoose={(result, focusOrigin) => {
        // A pick off the focused path ends the focus inside the choose (01g).
        sideCardState.openDefinition(
          result.card.definition.partId,
          result.occurrence?.occurrencePath ?? null,
          controller.responsive.isNarrow
            ? structureTriggerRef.current ?? focusOrigin
            : focusOrigin,
        )
        controller.actions.chooseSearchResult(result)
        controller.actions.closeStructureDrawer()
      }}
      onScope={(occurrencePath) => {
        const occurrence = controller.model.occurrences.find(
          (candidate) => candidate.occurrencePath === occurrencePath,
        )
        const occurrenceAnchor = masterNodeTreeOccurrenceAnchor(structure, occurrencePath)
        if (!occurrence || !occurrenceAnchor) return
        const requestEpoch = ++scopeRequestEpoch.current
        const decision = rootRevision?.onScopeRequest?.({
          partId: occurrence.partId,
          occurrenceAnchor,
        })
        if (decision instanceof Promise) {
          void decision.then((allowed) => {
            if (allowed && requestEpoch === scopeRequestEpoch.current) {
              controller.actions.scopeToOccurrence(occurrencePath)
            }
          })
        } else if (decision !== false) controller.actions.scopeToOccurrence(occurrencePath)
      }}
      projectIntake={projectIntake}
      rootRevision={rootRevision ? {
        ...rootRevision,
        onSelect: (route) => rootRevision.onSelect(route, controller.revisionView),
      } : undefined}
      rows={controller.railRows}
      scope={controller.scope}
      searchInputRef={searchInputRef}
      searchQuery={controller.search.query}
      searchResults={controller.search.results}
      showKindGlyphs={railView.showKindGlyphs}
      showRevisions={railView.showRevisions}
      subAssemblies={controller.subAssemblies}
      viewOptions={(
        <MasterNodeTreeRailViewOptions
          density={railView.density}
          onCollapseAll={collapseAllFromRail}
          onDensityChange={railView.setDensity}
          onShowKindGlyphsChange={railView.setShowKindGlyphs}
          onShowRevisionsChange={railView.setShowRevisions}
          showKindGlyphs={railView.showKindGlyphs}
          showRevisions={railView.showRevisions}
        />
      )}
    />
  )

  const renderSurface = (revisionSummaries: BrowseRevisionSummaryConnection) => {
    const selectedRevisionSummary = selectedSummaryTarget
      ? revisionSummaries.summaryFor(selectedSummaryTarget)
      : undefined
    const selectedRevisionSummaryRead = selectedSummaryTarget
      ? revisionSummaries.readStateFor(selectedSummaryTarget)
      : undefined
    // The blade and panel share the exact resolved target. Prefer the
    // structure count only when it names that release; every other card uses
    // the same exact target's batched summary count. Pending and failed reads
    // stay unknown, never zero, and never borrow another revision's count.
    // An already-open panel keeps its return door while a read is unknown.
    const stageIssueDoors = new Map<
      string,
      { open: boolean; depth: number; onToggle: () => void }
    >()
    if (stageIssuesOn) {
      for (const card of treeCards) {
        const partId = card.definition.partId
        const open = stageLevels.isOpen(partId)
        const target = revisionTargetForPart(partId)
        const structureCount = target ? openIssueCountForTarget(partId, target) : undefined
        const exactCount = target
          ? structureCount ?? revisionSummaries.summaryFor(target)?.openIssueCount
          : undefined
        if (!open && !(exactCount !== undefined && exactCount > 0)) continue
        stageIssueDoors.set(partId, {
          open,
          depth: stageLevels.depthOf(partId),
          onToggle: () => requestStageLeave(partId, () => stageLevels.toggle(partId)),
        })
      }
    }
    const stageIssuesFor = (partId: string) => stageIssueDoors.get(partId)
    return (
    <section
      aria-label={`${projectName} Master Node Tree`}
      className="k-mnt-v1-9 mnt-browse-surface"
      data-testid="master-node-tree-browse"
      ref={surfaceRef}
    >
      {comparisonTakeover
        && sideCard?.snapshotCollaboration?.viewer.renderComparison ? (
        <section
          aria-label={`${comparisonTakeover.partName} drawing comparison`}
          className="mnt-viewer-takeover"
        >
          <div className="mnt-viewer-takeover__body">
            {sideCard.snapshotCollaboration.viewer.renderComparison({
              resolution: comparisonTakeover.resolution,
              onClose: closeComparison,
            })}
          </div>
        </section>
      ) : viewerTakeover && sideCard?.snapshotCollaboration ? (
        <MasterNodeTreeViewerTakeoverSurface
          headerAccessory={presenceAccessory}
          collaboration={sideCard.snapshotCollaboration}
          focusId={pinPlacementFocus ?? undefined}
          onClose={closeViewer}
          onSwitchView={viewerAlternate ? () => {
            // The other view in place (R326): the takeover keeps its origin.
            setViewerTakeover((current) => current ? {
              ...current,
              takeover: { ...current.takeover, target: viewerAlternate, alternate: current.takeover.target },
            } : current)
          } : undefined}
          partName={viewerTakeover.partName}
          publicationPlacement={issuePublication ? {
            ...issuePublication,
            onCancel: () => setIssuePublication(null),
            onChoose: (chosen) => {
              setIssuePublication((current) => current ? {
                ...current, chooserOpen: false, temporaryGeometry: null,
              } : null)
              setViewerTakeover((current) => current ? {
                ...current,
                takeover: {
                  ...current.takeover,
                  target: chosen,
                  alternate: current.takeover.target.fileVersionId === chosen.fileVersionId
                    ? current.takeover.alternate
                    : current.takeover.target,
                },
              } : current)
            },
            onPlace: (geometry) => setIssuePublication((current) => current
              ? { ...current, temporaryGeometry: geometry }
              : null),
            onPresentationChange: (input) => setIssuePublication((current) => {
              if (!current || (current.title === input.title && current.severity === input.severity)) {
                return current
              }
              return { ...current, ...input }
            }),
            onPublished: () => setIssuePublication(null),
          } : undefined}
          repinSource={viewerRepinSource ?? undefined}
          viewerPublication={{
            pinSource: viewerTakeover.takeover.pinSource ?? null,
            route: viewerPublicationRoute,
            pending: issuePublication !== null,
          }}
          onRepinIssue={viewerRepinSource ? ({ issueId, isCurrent }) => (
            workspace.repinIssue({ issueId, isCurrent })
          ) : undefined}
          pinPlacement={pinPlacementInitial !== undefined ? {
            initialGeometry: pinPlacementInitial,
            // Stop placing disarms and stays in the viewer (smoothness 2).
            onCancel: () => {
              if (!pinPlacementAsk) {
                closeViewer()
                return
              }
              pinPlacementResolveRef.current?.(null)
              pinPlacementResolveRef.current = null
              setPinPlacementInitial(undefined)
              setPinPlacementAsk(undefined)
              setPinPlacementFocus(null)
            },
            onPlace: (geometry) => {
              pinPlacementResolveRef.current?.(geometry)
              pinPlacementResolveRef.current = null
              // The pin stays on screen where the ask placed it; a placement
              // with no ask (the composer's own) closes as before.
              if (pinPlacementAsk) {
                setPinPlacementInitial(undefined)
                setPinPlacementAsk(undefined)
                setPinPlacementFocus(null)
              } else closeViewer()
            },
            ...(pinPlacementAsk ? { ask: pinPlacementAsk } : {}),
            ...(pinPlacementFocus ? { focusIssueId: pinPlacementFocus } : {}),
          } : undefined}
          projectName={projectName}
          revisionLabel={viewerTakeover.revisionLabel}
          target={viewerTakeover.takeover.target}
        />
      ) : (
        <>
      <MasterNodeTreeHeader
        accessory={presenceAccessory}
        breadcrumb={controller.breadcrumb}
        childCountPreference={childCountPreference}
        onBreadcrumbSelect={chooseBreadcrumb}
        onHiddenBreadcrumbSelect={chooseBreadcrumb}
        onFitGraph={controller.actions.fitCamera}
        onOpenStructure={() => controller.actions.openStructureDrawer()}
        onResetCardPositions={controller.actions.resetManualPositions}
        onResetChildChoices={controller.actions.resetChildChoices}
        pictureOnHover={{ on: railView.showHoverPicture, setOn: railView.setShowHoverPicture }}
        stageIssues={{ on: railView.showStageIssues, setOn: setShowStageIssues }}
        viewSettingsAt={viewSettingsAt}
        projectName={projectName}
        showStructureTrigger={controller.responsive.isNarrow}
        structureTriggerRef={structureTriggerRef}
        zone={headerZone}
      />

      {revisionInspection && revisionInspection.status !== 'success' ? (
        <div className="mnt-revision-status" role={revisionInspection.status === 'error' ? 'alert' : 'status'}>
          <span>{revisionInspection.status === 'error'
            ? `Could not load ${revisionInspection.label}. Its saved children are unavailable.`
            : `Loading ${revisionInspection.label}…`}</span>
          {revisionInspection.status === 'error' ? (
            <KyumiButton variant="secondary" onClick={revisionInspection.onRetry}>Retry revision</KyumiButton>
          ) : null}
        </div>
      ) : null}
      {revisionInspection?.unavailableReason ? (
        <div className="mnt-revision-status" role="status">{revisionInspection.unavailableReason}</div>
      ) : null}

      <div className="mnt-browse-body">
        {!controller.responsive.isNarrow && !revisionInspection?.unavailableReason ? rail : null}
        {revisionInspection && (revisionInspection.status !== 'success' || revisionInspection.unavailableReason)
          ? null : controller.occurrenceRoute.status === 'recovery' ? (
          <MasterNodeTreeOccurrenceRecovery
            onBack={() => handleSelectionChange(clearMasterNodeTreeSelection())}
            onOccurrenceSelect={controller.actions.selectOccurrence}
            recovery={controller.occurrenceRoute}
          />
        ) : <MasterNodeTreeStage
          shareEnabled={Boolean(sideCard?.snapshotCollaboration?.share)}
          addComponent={cardAddComponent}
          allCards={masterNodeTreeCanvasCards(controller.model)}
          camera={controller.camera}
          cardSizes={canvas.cardSizes}
          cardVerbIntent={cardVerb}
          dragState={canvas.dragState}
          feedback={structureActions?.feedback}
          hoverPictureFor={hoverPictureFor}
          onHoverPictureBroken={forgetBrokenHoverPicture}
          footMessage={drafts.foot ? <DraftStageFoot message={drafts.foot} /> : null}
          snapGuides={canvas.snapGuides}
          layout={controller.layout}
          onCardPointerDown={canvas.beginDrag}
          onChooseVisibleChild={controller.actions.chooseListChild}
          onChooseVisibleChildren={controller.actions.chooseListChildren}
          childOrder={controller.childOrder}
          // A project editor arranges children; a saved revision, a snapshot
          // and a visitor read the shared order only (01f-order, 1A).
          onArrangeChildren={childOrders?.canArrange && !revisionReadOnly
            ? controller.actions.arrangeChildren
            : undefined}
          onConsumeSuppressedClick={canvas.consumeSuppressedSelection}
          onFitCamera={controller.actions.fitCamera}
          onRequestCardVerb={requestCardVerb}
          onRevisionHopperClose={revisionSummaries.onHopperClose}
          onRevisionHopperOpen={revisionSummaries.onHopperOpen}
          onCardVerbSettled={settleCardVerb}
          onSelectPart={selectPart}
          onSelectPlace={selectPlace}
          onSelectCardToOpen={selectCardToOpen}
          cardFilesFor={cardFilesFor}
          onStagePointerDown={canvas.beginPan}
          onToggleListNode={(parentPartId) => {
            setCardAnchoredListPartId(null)
            controller.actions.toggleListOpen(parentPartId)
          }}
          onSetListOpen={controller.actions.setListOpen}
          onTogglePartExpansion={controller.actions.togglePartExpansion}
          projection={controller.projection}
          projectIntake={revisionInspection ? undefined : projectIntake}
          masterName={masterName}
          revisionOptions={hopperOptions}
          revisionSummaryFor={revisionSummaries.summaryFor}
          revisionTargetForPart={revisionTargetForPart}
          revisionVerbFor={revisionVerbFor}
          revisionVerbReasonFor={revisionVerbReasonFor}
          rootPartId={controller.model.rootPartId}
          selectedPartId={controller.selection.partId}
          selectedOccurrencePath={controller.selection.occurrencePath}
          usages={controller.model.usages}
          selectedRevisionNumber={controller.selection.partId
            ? revisionNumberForPart(controller.selection.partId)
            : null}
          placeRevisionNumberFor={revisionNumberForPart}
          stageIssuesFor={stageIssuesFor}
          renderStageLevels={renderStageLevels}
          draftShownPartId={shownDraft ? draftsNodeId : null}
          draftShownPair={shownDraft ? draftPair(shownDraft) : null}
          cardStatusFor={cardStatusFor}
          onOpenCardStatus={openCardStatus}
          revisionBusyPartId={drafts.busy ? draftsNodeId : workspace.askDoorPartId}
          stageRef={canvas.stageRef}
          onZoomIn={controller.actions.zoomIn}
          onZoomOut={controller.actions.zoomOut}
          onOpenCardMenu={openCardMenu}
          onOpenListMenu={openListMenu}
          onStageContextMenu={canvas.stageContextMenu}
          contextMenuOpen={stageMenu !== null}
          focusChip={focusChip}
          cardAnchoredListPartId={cardAnchoredListPartId}
        />}
        {sideCard && sideCardState.context && !controller.responsive.isNarrow ? (
          <MasterNodeTreeSideCardRuntime
            config={runtimeSideCard!}
            context={sideCardState.context}
            mode="dock"
            onClearSelection={() => handleSelectionChange({
              partId: null,
              occurrencePath: null,
            })}
            cardVerbRequest={runtimeCardVerb}
            revisionRequest={sideCardState.revisionRequest}
            onRevisionRequestSettled={sideCardState.settleRevisionRequest}
            onCardVerbRequestSettled={settleCardVerb}
            onContextChange={sideCardState.setContext}
            onIssueLayerOpen={({ partId }, after) => requestStageLeave(partId, after)}
            revisionSummary={selectedRevisionSummary}
            revisionSummaryRead={selectedRevisionSummaryRead}
          />
        ) : null}
      </div>

      {sideCard && sideCardState.context && controller.responsive.isNarrow ? (
        <MasterNodeTreeSideCardRuntime
          config={runtimeSideCard!}
          context={sideCardState.context}
          mode="overlay"
          onClearSelection={() => handleSelectionChange({
            partId: null,
            occurrencePath: null,
          })}
          cardVerbRequest={runtimeCardVerb}
          revisionRequest={sideCardState.revisionRequest}
          onRevisionRequestSettled={sideCardState.settleRevisionRequest}
          onCardVerbRequestSettled={settleCardVerb}
          onContextChange={sideCardState.setContext}
          onIssueLayerOpen={({ partId }, after) => requestStageLeave(partId, after)}
          revisionSummary={selectedRevisionSummary}
          revisionSummaryRead={selectedRevisionSummaryRead}
        />
      ) : null}

      <MasterNodeTreeStructureDrawer
        isNarrow={controller.responsive.isNarrow}
        onClose={controller.actions.closeStructureDrawer}
        onOpen={controller.actions.openStructureDrawer}
        open={controller.responsive.structureDrawerOpen}
        rail={rail}
        triggerRef={structureTriggerRef}
      />
        </>
      )}
      {definitionActionNotice.dialog}
      {stageMenuView ? (
        <ContextMenu
          heading={stageMenuView.heading}
          headingGlyph={stageMenuView.headingGlyph}
          headingTitle={stageMenuView.headingTitle}
          lockScroll={stageMenuView.rail?.tree ?? null}
          closeOnWindowBlur={Boolean(stageMenuView.rail)}
          hideDisabled
          items={stageMenuView.items}
          key={stageMenuView.label + stageMenuView.anchor.x + stageMenuView.anchor.y}
          label={stageMenuView.label}
          onClose={closeStageMenu}
          returnFocusTo={stageMenuView.returnFocusTo}
          x={stageMenuView.anchor.x}
          y={stageMenuView.anchor.y}
          {...(stageMenuView.anchor.flipAboveY !== undefined
            ? { flipAboveY: stageMenuView.anchor.flipAboveY }
            : {})}
        />
      ) : null}
      {menuAddComponent && cardAddComponent ? (
        <MasterNodeTreeAddComponentDialog
          canCreate={cardAddComponent.canCreate}
          canUseExisting={cardAddComponent.canUseExisting}
          createReason={cardAddComponent.createReason}
          meta={menuAddComponent.meta}
          name={menuAddComponent.name}
          onClose={() => setMenuAddComponent(null)}
          onCreate={(kind) => cardAddComponent.onCreate(menuAddComponent.partId, kind)}
          onUseExisting={cardAddComponent.onUseExisting
            ? () => cardAddComponent.onUseExisting?.(menuAddComponent.partId)
            : undefined}
          returnFocus={menuAddComponent.origin}
          useExistingReason={cardAddComponent.useExistingReason}
        />
      ) : null}
      {drafts.windowOpen && draftsNodeId && draftsNode && presentation ? (
        <DraftsWindow
          drafts={drafts.drafts}
          nodeName={draftsNode.name}
          onClose={drafts.closeWindow}
          onDeleted={drafts.forgetDraft}
          onNewDraft={() => drafts.openNewDraft(draftsNodeId)}
          onOpenDraft={(draftId) => {
            const draft = drafts.drafts.find((candidate) => candidate.id === draftId)
            if (!draft) return
            drafts.closeWindow()
            drafts.showDraft(draftsNodeId, draft)
            // Each tile has its door, as the bar does (20-uprev): a sent
            // draft's opens Pending, one whose last ask came back Sent back
            // (R241), an open one Send.
            if (draft.state === 'in_review') void workspace.openAsk(draftsNodeId, draftId)
            else if (draft.sentBackRequestId) {
              workspace.openUprevWindow('sent-back', { partId: draftsNodeId, draftId, requestId: draft.sentBackRequestId })
            } else workspace.openUprevWindow('send', { partId: draftsNodeId, draftId })
          }}
          partId={draftsNodeId}
          partNumber={draftsNode.partNumber}
          projectId={presentation.projectId}
          revisionNumber={draftsNode.revisionNumber}
          viewerId={presentation.userId}
        />
      ) : null}
      {drafts.newDraftOpen && draftsNodeId && draftsNode && presentation ? (
        <NewDraftWindow
          key={draftsNodeId}
          // After Create draft: focus on the draft's card, without scrolling
          // the stage (only the camera moves it).
          landingFocus={() => canvas.stageRef.current
            ?.querySelector<HTMLElement>(`[data-part-id="${CSS.escape(draftsNodeId)}"] .k-mnt-browse-card__select`) ?? null}
          // Cancel or Escape after the drafts window's tile: that tile is
          // gone, so focus goes to the same card select, not the page.
          dismissFocus={drafts.newDraftFromTile
            ? () => canvas.stageRef.current
              ?.querySelector<HTMLElement>(`[data-part-id="${CSS.escape(draftsNodeId)}"] .k-mnt-browse-card__select`) ?? null
            : undefined}
          nodeName={draftsNode.name}
          onClose={drafts.closeNewDraft}
          onCreate={(values) => drafts.createDraft(draftsNodeId, values)}
          partId={draftsNodeId}
          partNumber={draftsNode.partNumber}
          projectId={presentation.projectId}
        />
      ) : null}
      {uprevTarget?.kind === 'send' && uprevTarget.draftId && presentation ? (
        <UprevSendWindow
          draftId={uprevTarget.draftId}
          key={uprevTarget.draftId}
          uploads={draftUploads}
          nodeName={uprevNodeName}
          onClose={workspace.closeUprevWindow}
          onLanded={(ask) => { void workspace.settleUprev(uprevTarget.partId, ask) }}
          organizationId={organizationId}
          partId={uprevTarget.partId}
          partNumber={uprevNode?.partNumber ?? null}
          projectId={presentation.projectId}
          viewerId={presentation.userId}
        />
      ) : null}
      {uprevTarget?.kind === 'pending' && presentation ? (
        <UprevPendingWindow
          draftId={uprevTarget.draftId}
          key={uprevTarget.requestId ?? uprevTarget.draftId}
          nodeName={uprevNodeName}
          onClose={workspace.closeUprevWindow}
          onWithdrawn={(ask) => { void workspace.settleUprev(uprevTarget.partId, ask) }}
          partId={uprevTarget.partId}
          partNumber={uprevNode?.partNumber ?? null}
          projectId={presentation.projectId}
          requestId={uprevTarget.requestId}
        />
      ) : null}
      {uprevTarget?.kind === 'review' && presentation ? (
        <UprevReviewWindow
          draftId={uprevTarget.draftId}
          initial={uprevTarget.resume ?? undefined}
          key={uprevTarget.requestId ?? uprevTarget.draftId}
          nodeName={uprevNodeName}
          onAnswered={(ask, landing) => {
            // An approve reads Approved in the window, the node refreshed
            // behind it; a send back, or an answer the window outlived,
            // closes and says its line on the node.
            if (landing.decision === 'approved' && !landing.closed) void workspace.refreshUprev(uprevTarget.partId, ask)
            else void workspace.settleUprev(uprevTarget.partId, ask, uprevAnswerLine(ask, landing.decision))
          }}
          onClose={workspace.closeUprevWindow}
          onViewNode={() => {
            controller.actions.selectDefinition(uprevTarget.partId)
            workspace.closeUprevWindow()
          }}
          // Open in 3D (20-uprev F5): the review docks beside the model's
          // viewer and the canvas gives way. A route that does not open, or
          // refuses, lets the dock go; the window stays as it was and says so.
          onOpenIn3D={reviewDock && onProjectFileRouteOpen ? (state, model, ask) => {
            reviewDock.dock({
              projectId: presentation.projectId,
              partId: uprevTarget.partId,
              draftId: ask.draftId,
              requestId: ask.id,
              nodeName: uprevNodeName,
              partNumber: uprevNode?.partNumber ?? null,
              fileVersionId: model.fileVersionId,
              state,
            })
            return Promise.resolve(onProjectFileRouteOpen({
              ...model,
              origin: {
                selection: controller.selection,
                revision: sideCardState.context?.revision ?? sideCard?.revision ?? { kind: 'current' },
                camera: { x: controller.camera.x, y: controller.camera.y, scale: controller.camera.scale },
                region: sideCardState.context?.region ?? 'threads',
                focusKey: null,
              },
            })).then((opened) => opened === true, () => false).then((opened) => {
              if (!opened) reviewDock.takeReturn()
              return opened
            })
          } : undefined}
          onPending={() => workspace.openUprevWindow('pending', {
            partId: uprevTarget.partId,
            draftId: uprevTarget.draftId ?? undefined,
            requestId: uprevTarget.requestId ?? undefined,
          })}
          partId={uprevTarget.partId}
          partNumber={uprevNode?.partNumber ?? null}
          projectId={presentation.projectId}
          requestId={uprevTarget.requestId}
        />
      ) : null}
      {uprevTarget?.kind === 'sent-back' && presentation ? (
        <UprevSentBackWindow
          draftId={uprevTarget.draftId}
          key={uprevTarget.requestId ?? uprevTarget.draftId}
          nodeName={uprevNodeName}
          onClose={workspace.closeUprevWindow}
          onOpenDraft={(draftId) => {
            // Open draft: the draft on show, on its Issues region (R241).
            const draft = drafts.drafts.find((candidate) => candidate.id === draftId)
            workspace.closeUprevWindow()
            if (draft) drafts.showDraft(uprevTarget.partId, draft)
            setSideCardContext((current) => (current && current.partId === uprevTarget.partId
              ? selectMasterNodeTreeSideCardRegion(current, 'threads')
              : current))
          }}
          partId={uprevTarget.partId}
          partNumber={uprevNode?.partNumber ?? null}
          projectId={presentation.projectId}
          requestId={uprevTarget.requestId}
        />
      ) : null}
    </section>
    )
  }

  return (
    <BrowseRevisionSummaryBoundary identity={summaryIdentity} stageTargets={summaryTargets}>
      {renderSurface}
    </BrowseRevisionSummaryBoundary>
  )
}

/**
 * The drafts reads are React Query's. A host that provides no client gets a
 * private one; with no project the reads stay idle and no draft is drawn.
 */
function DraftsQueryScope({ children }: { children: ReactNode }) {
  const hostClient = useContext(QueryClientContext)
  const [ownClient] = useState(() => hostClient ? null : new QueryClient({ defaultOptions: queryClientDefaults }))
  if (hostClient || !ownClient) return children
  return <QueryClientProvider client={ownClient}>{children}</QueryClientProvider>
}

export function MasterNodeTreeBrowseSurface(props: MasterNodeTreeBrowseSurfaceProps) {
  useWorkspaceDeepLinkEnd(props.status === 'error')
  if (props.status !== 'success' || !props.structure) {
    return <MasterNodeTreeBrowseReadState {...props} />
  }
  const presentationScopeKey = JSON.stringify([
    props.presentation?.userId ?? null,
    props.presentation?.projectId ?? null,
    props.presentation?.organizationId ?? null,
    props.presentation?.accessContext ?? null,
  ])
  return (
    <DraftsQueryScope>
      <LoadedMasterNodeTreeBrowseSurface
        {...props}
        key={presentationScopeKey}
        structure={props.structure}
      />
    </DraftsQueryScope>
  )
}
