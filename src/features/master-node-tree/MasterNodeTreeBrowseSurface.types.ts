import type { ReactNode } from 'react'
import type { IssuePinSeverityWire, WireFileType } from '@/features/_shared'

import type {
  MasterNodeTreeInput,
  MasterNodeTreePresentationStorage,
  MasterNodeTreeSelection,
} from './types'
import type {
  CollaborationProjectionWire,
  ExactRevisionCollaborationInput,
} from '@/features/_shared'
import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreePartAggregate,
  MasterNodeTreePinGeometry,
  MasterNodeTreeProjectFileUploadPort,
  MasterNodeTreeRelatedAuthority,
  MasterNodeTreeResolvedRevision,
  MasterNodeTreeRevisionRoute,
  MasterNodeTreeSideCardRegion,
  MasterNodeTreeFileVersionDownloadPort,
  MasterNodeTreeSnapshotDownloadPort,
  MasterNodeTreeSlotFileUploadPort,
  MasterNodeTreeFileProcessingPort,
  MasterNodeTreeWhereUsedParent,
} from './side-card'
import type {
  MasterNodeTreeIssuePublicationChoice,
  MasterNodeTreePinAsk,
  MasterNodeTreeSnapshotCollaborationPort,
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeViewerRepinSource,
  MasterNodeTreeViewerOrigin,
} from './snapshot-collaboration'
import type { MasterNodeTreePinSource } from './snapshot-collaboration/lib/pin-source'
import type { MasterNodeTreeRenameNode, MasterNodeTreeStructureActionsPort } from './structure-actions'
import type { MasterNodeTreeHistoryComparisonInteraction } from './revision-comparison'
import type { MasterNodeTreeOccurrenceAnchor } from './lib/snapshot-projection'
import type { MasterNodeTreeCardRevisionOptions } from './browse/components/MasterNodeTreeCard'

export type MasterNodeTreeReadStatus = 'pending' | 'success' | 'error'

export interface MasterNodeTreeRevisionSummaryReadState {
  target: { partId: string; releaseNodeId: string }
  status: MasterNodeTreeReadStatus
  error: unknown
}

export interface MasterNodeTreeProjectIntakeAction {
  disabledReason?: string
  open: () => void
}

export interface MasterNodeTreeRootRevisionOption {
  id: string
  label: string
  metadata: string | null
  route: MasterNodeTreeRevisionRoute
}

export interface MasterNodeTreeRootRevisionView {
  scope: {
    partId: string
    occurrenceAnchor: MasterNodeTreeOccurrenceAnchor
  } | null
  selection: {
    partId: string
    occurrenceAnchor: MasterNodeTreeOccurrenceAnchor | null
  } | null
}

export interface MasterNodeTreeRootRevisionControl {
  activeId: string
  error: Error | null
  label: string
  targetName?: string
  onScopeChange?: (scope: MasterNodeTreeRootRevisionView['scope']) => void
  onScopeRequest?: (scope: MasterNodeTreeRootRevisionView['scope']) => boolean | Promise<boolean>
  onRetry?: () => unknown
  onSelect: (
    route: MasterNodeTreeRevisionRoute,
    view: MasterNodeTreeRootRevisionView,
  ) => boolean | Promise<boolean>
  options: readonly MasterNodeTreeRootRevisionOption[]
  status: MasterNodeTreeReadStatus
}

/**
 * Project-scoped file intake is injected by the workspace runtime so the MNT
 * stays presentation-only and never reimplements file or Part permissions.
 */
/**
 * A project still importing its STEP (R286, R292): the stage names the file,
 * and after a failed import offers the wizard's two doors.
 */
export interface MasterNodeTreeProjectImport {
  state: 'importing' | 'failed'
  fileName: string | null
  /** The file read has not answered yet: the line waits, so it is written once. */
  pending: boolean
  /**
   * A replacement or an Add later on its way, in the wizard's words:
   * "Replacing FR-100.step" or "Creating Quadcopter MK2". Null while idle.
   */
  sending: string | null
  /** One line for a refused door (R83). */
  error: string | null
  onReplaceFile: (file: File) => void
  onAddLater: () => void
}

export interface MasterNodeTreeProjectIntake {
  fileCount: number
  unassignedFileCount: number
  createOrAttach: MasterNodeTreeProjectIntakeAction
  importing?: MasterNodeTreeProjectImport
}

export interface MasterNodeTreeChildCountPreferenceInteraction {
  childrenPerParent: number
  isSaving: boolean
  setChildrenPerParent: (value: number) => void
}

/**
 * The project's shared child orders (01f-order): per parent definition, its
 * child usage ids in the arranged order. Every reader sees them; only a
 * project editor (`part.move`) changes one, by dragging rows in the "On the
 * stage" menu or with "Reset to assembly order".
 */
export interface MasterNodeTreeChildOrdersInteraction {
  orders: Readonly<Record<string, readonly string[]>>
  canArrange: boolean
  /** The parent's whole new order, or null for assembly order. */
  setOrder: (parentPartId: string, usageIds: readonly string[] | null) => void
}

export interface MasterNodeTreeFileHistoryRequest {
  projectId: string
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: WireFileType
  fileCreatedAt: string
  focusOrigin: HTMLElement | null
  onSelectVersion?: (fileId: string, versionId: string) => void
}

export interface MasterNodeTreeProjectFileRouteOpen {
  fileId: string
  fileVersionId: string
  origin: MasterNodeTreeViewerOrigin
}

export interface MasterNodeTreeReviewEntryAction {
  label: string
  disabledReason: string | null
  onInvoke: () => void
}

/**
 * Review lifecycle actions are injected by the workspace composition root.
 * The MNT presents them, but does not infer review ownership or eligibility.
 */
export interface MasterNodeTreeReviewEntry {
  continueReview: MasterNodeTreeReviewEntryAction | null
  writeLockReason: string | null
}

export interface MasterNodeTreeIssuePinPlacementRequest {
  target: MasterNodeTreeSnapshotTarget
  fileVersionId: string
  initialGeometry: MasterNodeTreePinGeometry | null
  /** The drawing beside the model, for the viewer head's toggle (R326). */
  alternate?: MasterNodeTreeSnapshotTarget | null
  /** Asked in the viewer once the pin is down; the placement ends when it is placed (F9). */
  ask?: MasterNodeTreePinAsk
  /** The issue whose pin is being moved: the viewer rings it (R325). */
  focusIssueId?: string | null
  /** G11 new/existing Issue intent; geometry stays on the FE2 controller until a valid hit. */
  publication?:
    | { kind: 'new'; issueId: null; choices: readonly MasterNodeTreeIssuePublicationChoice[] }
    | {
        kind: 'existing'
        issueId: string
        choices: readonly MasterNodeTreeIssuePublicationChoice[]
        /** Canonical Issue presentation captured by the authoritative repin read. */
        title: string
        severity: IssuePinSeverityWire
      }
  /** Exact viewer-entry source for a later G12 repin; absent on direct routes. */
  repinSource?: MasterNodeTreeViewerRepinSource
  /** Opens an existing pin's exact file and bucket without arming placement. */
  viewOnly?: boolean
  /** The node's Place Pin source, carried into the viewer it opens (PIN-02). */
  pinSource?: MasterNodeTreePinSource | null
}

/**
 * A Browse instance may hand a publication to the exact-file route owner
 * only while that instance is mounted. The accepted intent then belongs to
 * the route across Browse's expected unmount.
 */
export interface MasterNodeTreeIssuePublicationRoutePort {
  registerSource: (sourceId: string) => () => void
  request: (
    sourceId: string,
    input: MasterNodeTreeIssuePinPlacementRequest & { publication: NonNullable<MasterNodeTreeIssuePinPlacementRequest['publication']> },
  ) => boolean
}

export type MasterNodeTreeSideCardPresentation =
  | { kind: 'revision' }
  | { kind: 'revisionless-root' }

export interface MasterNodeTreeSideCardRuntime {
  projectId: string
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  partRead: {
    part: MasterNodeTreePartAggregate | null
    status: MasterNodeTreeReadStatus
    error: Error | null
    refetch?: () => unknown
  }
  presentation?: MasterNodeTreeSideCardPresentation
  revision: MasterNodeTreeRevisionRoute
  snapshotReadOnly?: boolean
  sharedNodeAccess?: boolean
  /** Project activity is unavailable when access is limited to shared nodes. */
  canReadActivity?: boolean
  shareOccurrencePath?: (partId: string, displayedPath: readonly string[]) => string[] | null
  shareInspectionRoot?: { partId: string; releaseNodeId: string } | null
  revisionNavigation?: {
    label: string | null
    parentLabel: string | null
    onViewPartHistory: (() => void) | null
    onReturnToParent: (() => void) | null
  } | null
  revisionSelectionLocked?: boolean
  revisionForPart?: (partId: string) => MasterNodeTreeRevisionRoute | null
  /**
   * The revision a place opens at: its pin, when that is not the latest
   * (R251). Null opens the latest.
   */
  placeRevision?: (partId: string, occurrencePath: string | null) => MasterNodeTreeRevisionRoute | null
  /**
   * The side card's "Focus in graph" also moves the keyboard to the place's
   * rail row: an explicit "go to the tree" action (01f review).
   */
  onFocusRail?: (occurrencePath: string) => void
  currentWhereUsed?: {
    status: 'pending' | 'ready' | 'unavailable'
    occurrencePathsFor: (partId: string) => readonly string[]
    /** Each current occurrence of the part with the assembly it sits under (Where used, 2A-b). */
    whereUsedFor?: (partId: string) => readonly MasterNodeTreeWhereUsedParent[]
    onOpenOccurrence: (partId: string, occurrencePath: string) => void
  }
  resolveRevision: (
    part: MasterNodeTreePartAggregate,
    revision: MasterNodeTreeRevisionRoute,
  ) => MasterNodeTreeResolvedRevision
  readExactRevisionCollaboration: (
    input: ExactRevisionCollaborationInput,
  ) => Promise<CollaborationProjectionWire>
  snapshotCollaboration?: MasterNodeTreeSnapshotCollaborationPort
  reviewEntry?: MasterNodeTreeReviewEntry
  revisionComparison?: MasterNodeTreeHistoryComparisonInteraction
  structureActions?: {
    structure: MasterNodeTreeInput
    port: MasterNodeTreeStructureActionsPort
    /** Renames a node from the side card head (01a). */
    rename?: MasterNodeTreeRenameNode
  }
  /** The node's Place Pin source travels with the viewer it opens (PIN-02). */
  onOpenViewer?: (target: MasterNodeTreeSnapshotTarget, pinSource?: MasterNodeTreePinSource | null) => void
  /**
   * The bar's and the card's revision verb (R78), run once the guard for an
   * unsaved issue has let it through: the host starts a draft or opens the
   * drafts window.
   */
  onRevisionVerb?: (partId: string) => void
  /**
   * The draft the node shows, in the tag's full form ("Draft 2 › 3 ·
   * lighter gusset"), read by the side card head in place of its revision.
   */
  draftTag?: string | null
  /** The same draft's id: the Files region reads its rows (R263). */
  shownDraftId?: string | null
  /**
   * The stage card's drop-down rows (10-drafts F3), which the side card
   * head's rev button opens too, drafts above revisions.
   */
  revisionOptions?: MasterNodeTreeCardRevisionOptions | null
  onPlaceIssuePin?: (input: MasterNodeTreeIssuePinPlacementRequest) => Promise<MasterNodeTreePinGeometry | null>
  /**
   * The workspace's pin door (F9): the viewer opens on the source's model and
   * asks severity and title for a new Finding, or moves the named issue's pin.
   */
  placePin?: (input: { issueId?: string; source: MasterNodeTreePinSource; viewOnly?: boolean }) => Promise<void>
  /** Frees the issue's pin (`DELETE /issues/{id}/pin`); throws the refusal. */
  removePin?: (issueId: string) => Promise<void>
  /**
   * The existing project-file inspection route. The optional third argument
   * carries the caller's focus origin (an Activity subject open) so Back
   * restores the Activity view, scroll, Part, and revision.
   */
  onInspectFileVersion?: (
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin | null,
  ) => void
  onRouteChange?: (input: {
    partId: string
    occurrencePath: string | null
    revision: MasterNodeTreeRevisionRoute
    /**
     * A release picked in the rev drop-down: the node is viewed at it where it
     * is, and the address stays the place, so an assembly's older revision
     * never opens the saved structure (principle 7; 10-drafts F3).
     */
    keepPlace?: boolean
  }) => void
  onOpenFileHistory?: (
    request: MasterNodeTreeFileHistoryRequest,
    onReturn: () => void,
  ) => void
  /**
   * The exact existing snapshot download-grant flow (#77), injected by the
   * page: the grant endpoint is Related-association-aware, so one port serves
   * native and Related file versions of the selected Check-in alike.
   */
  snapshotDownload?: MasterNodeTreeSnapshotDownloadPort
  /** A draft's own file (R263), which no Check-in holds. */
  fileVersionDownload?: MasterNodeTreeFileVersionDownloadPort
  /** A file's versions, the read Version History uses; its count opens the door (R72). */
  readFileVersions?: (fileId: string) => Promise<readonly unknown[]>
  /** The 2D/3D slots' upload (11-files F2): a new file, or a new version of the slot's. */
  uploadSlotFile?: MasterNodeTreeSlotFileUploadPort
  /** Processing of the shown model and drawing (R166): its status read and its retry. */
  fileProcessing?: MasterNodeTreeFileProcessingPort
  /**
   * The existing project-file upload capability (#64), injected by the page.
   * Its completion exposes the uploaded file version so the side card can
   * classify and associate it; upload itself stays outside the MNT feature.
   */
  uploadProjectFile?: MasterNodeTreeProjectFileUploadPort
  /**
   * The Related presentation authority (#64), projected by the composition
   * root from the backend-owned effective permissions (files.write AND
   * part.edit_members to upload/associate; part.edit_members to remove).
   * Absent fails closed. The backend remains the actual authority.
   */
  relatedAuthority?: MasterNodeTreeRelatedAuthority
}

export interface MasterNodeTreeBrowseSurfaceProps {
  /**
   * Composed in by the page (live presence's avatar stack): shown in the tree's header and in the viewer
   * takeover's header. The tree never imports the presence feature.
   */
  presenceAccessory?: ReactNode
  childCountPreference?: MasterNodeTreeChildCountPreferenceInteraction
  /** The shared child orders (01f-order); absent, every parent keeps its assembly order. */
  childOrders?: MasterNodeTreeChildOrdersInteraction
  projectName: string
  status: MasterNodeTreeReadStatus
  structure: MasterNodeTreeInput | null
  revisionInspection?: {
    key: string
    partId: string
    label: string
    status: MasterNodeTreeReadStatus
    unavailableReason?: string | null
    error?: Error | null
    onRetry: () => void
  } | null
  selection: MasterNodeTreeSelection
  error?: Error | null
  onRetry?: () => void
  onSelectionChange: (selection: MasterNodeTreeSelection) => void
  projectIntake?: MasterNodeTreeProjectIntake
  rootRevision?: MasterNodeTreeRootRevisionControl
  /** Exact saved display revisions keyed by Part; live current-release identity stays on definitions. */
  revisionTargetsByPartId?: Readonly<Record<string, {
    releaseNodeId: string
    revisionNumber: number | null
  }>>
  structureActions?: {
    authoritativeFocus?: { rowKey: string; requestKey: number } | null
    /**
     * The region a node just born opens its side card on (R338: its files),
     * taken once by its own key.
     */
    createdNodeRegion?: {
      partId: string
      region: MasterNodeTreeSideCardRegion
      requestKey: number
    } | null
    feedback?: { id: number; message: string } | null
    onAuthoritativeFocusHandled?: (requestKey: number) => void
    projectId: string
    port: MasterNodeTreeStructureActionsPort
  }
  sideCard?: MasterNodeTreeSideCardRuntime
  /**
   * The Queue's landing opened an Issue (30-queue F4, R171): its mention
   * clears here, injected so the MNT never cross-imports the Queue.
   */
  onIssueOpened?: ((ids: { threadId: string; mentionId: string | null }) => void) | undefined
  onViewerRouteOpen?: (takeover: import('./snapshot-collaboration').MasterNodeTreeViewerTakeover) => void
  requestPinPlacement?: NonNullable<MasterNodeTreeSideCardRuntime['onPlaceIssuePin']>
  publicationRoute?: MasterNodeTreeIssuePublicationRoutePort
  /** Resolves false when the route did not open (a guard held the canvas). */
  onProjectFileRouteOpen?: (input: MasterNodeTreeProjectFileRouteOpen) => void | Promise<boolean>
  onViewerReturnOriginRestored?: () => void
  viewerReturnOrigin?: import('./snapshot-collaboration').MasterNodeTreeViewerOrigin | null
  presentation?: {
    accessContext?: string
    organizationId?: string
    projectId: string
    storage?: MasterNodeTreePresentationStorage
    userId: string
  }
}
