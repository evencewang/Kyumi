import type { ReactNode, Ref } from 'react'

import type {
  CommandTransport,
  CompleteTaskCommandWire,
  IssueMessageWire,
  IssuePinSeverityWire,
  IssueProjectionWire,
  CollaborationProjectionWire,
  ExactRevisionCollaborationInput,
  IssueListFiltersInput,
  NewTaskWire,
  TaskProjectionWire,
  UpdateTaskCommandWire,
} from '@/features/_shared'
import type { UprevDecision, UprevRequest, UprevReviewState } from '@/features/uprev'
import type { ViewerIssueViewportPort } from '@/components/workspace/viewer-issue-viewport-port'
import type {
  ViewerIssuePublicationStagePort,
  ViewerIssueProviderUploadInput,
  ViewerIssuePublishInput,
} from './use-viewer-issue-publication'

import type {
  MasterNodeTreeCanvasReturn,
  MasterNodeTreePresentationCamera,
  MasterNodeTreeSelection,
} from '../types'
import type { MasterNodeTreeDrawingPin } from './use-drawing-pins'
import type { MasterNodeTreePinSource } from './lib/pin-source'
import type { MasterNodeTreeModelPin } from './use-model-pins'
import type { MasterNodeTreeComparisonResolution } from '../revision-comparison/types'
import type {
  MasterNodeTreeCheckinFile,
  MasterNodeTreeCollaborationProjection,
  MasterNodeTreeFocusOrigin,
  MasterNodeTreePinGeometry,
  MasterNodeTreeRevisionRoute,
  MasterNodeTreeSideCardPreviewView,
  MasterNodeTreeSideCardRegion,
  MasterNodeTreeIssueAttachment,
  MasterNodeTreeIssueBucket,
  MasterNodeTreeIssueMessage,
  MasterNodeTreeIssueMessagePage,
  MasterNodeTreeIssueProjection,
} from '../side-card/types'

export type MasterNodeTreeViewerMode = '2d' | '3d'

export interface MasterNodeTreeSnapshotTarget {
  partId: string
  nodeId: string
  /** The revision's number, which an Issue raised in the viewer is keyed by; null off a release. */
  revisionNumber: number | null
  /**
   * The draft shown over the revision, when one is: every raise from the
   * viewer names it, so the server refuses with `raise_on_revision` (R25, R211).
   */
  draftId?: string | null
  checkinId: string
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: MasterNodeTreeCheckinFile['fileType']
  versionNumber: number
  mimeType: string
  contentHash: string
  createdAt: string
  fileDeletedAt: string | null
  writeAccess: {
    allowed: boolean
    reason: string | null
  }
  mode: MasterNodeTreeViewerMode
  /**
   * A shown draft's own model or drawing, which no check-in holds (R263):
   * the viewer reads it as the project's file, and the check-in above is the
   * from-revision's, where an issue pinned on it lands (R212).
   */
  draftOwn?: boolean
}

/**
 * "Add a STEP file" in the no-model state (PK24 A, 49 13A, 49 14A; card 4.3b): the node's model upload while the
 * shown draft or first revision takes files and its model slot is empty, else dead with the side card's own reason
 * (frozen, locked, access), or with none while the revisions read is on its way or once the slot holds a model.
 * `busy` while that upload runs, until the landed model is read, with the model slot's own words in `line` (62.32 B).
 * `choose` takes the picked file either way: a pick that lands after the button went dead sends nothing and says the
 * side card's line (4.3b review fix 3).
 */
export type MasterNodeTreeViewerModelUpload =
  | { enabled: true; choose: (file: File) => void; busy: boolean; line: string | null }
  | { enabled: false; reason: string | null; choose?: (file: File) => void }

export interface MasterNodeTreeTargetedAction {
  enabled: boolean
  reason: string | null
  target: MasterNodeTreeSnapshotTarget | null
}

/** Exact saved revision identity for a thread, with an optional file scope. */
export interface MasterNodeTreeIssueTarget {
  partId: string
  nodeId: string
  /** The saved file set the issue was raised over; null on a revision with none. */
  checkinId: string | null
  fileId: string | null
  fileVersionId: string | null
}

export interface MasterNodeTreeIssueAction {
  enabled: boolean
  reason: string | null
  target: MasterNodeTreeIssueTarget | null
}

export interface MasterNodeTreeUntargetedAction {
  enabled: boolean
  reason: string | null
}

export interface MasterNodeTreeSnapshotActions {
  compose: MasterNodeTreeIssueAction
  pin: MasterNodeTreeTargetedAction
  annotation: MasterNodeTreeTargetedAction
  markup: MasterNodeTreeTargetedAction
  view2d: MasterNodeTreeTargetedAction
  view3d: MasterNodeTreeTargetedAction
  open: MasterNodeTreeTargetedAction
}

export interface CreateMasterNodeTreeSnapshotActionsInput {
  partId: string
  revision: MasterNodeTreeRevisionRoute
  snapshot: {
    nodeId: string
    revisionNumber: number | null
    /** The draft shown over the revision, when one is. */
    draftId?: string | null
    /** Null on a release with no file set: the file-backed actions go dead. */
    checkinId: string | null
  }
  files: readonly MasterNodeTreeCheckinFile[]
  explicitFileVersionId: string | null
  canWriteIssues: boolean
  writeDisabledReason?: string
  lastViewerMode?: MasterNodeTreeViewerMode | null
}

export interface MasterNodeTreeViewerOrigin {
  selection: MasterNodeTreeSelection
  revision: MasterNodeTreeRevisionRoute
  camera: MasterNodeTreePresentationCamera | null
  region: MasterNodeTreeSideCardRegion
  /** The side card preview's 2D or 3D pick (5.19), restored on Close with the region. */
  previewView?: MasterNodeTreeSideCardPreviewView
  /** The canvas as it was left (5.22): its expansion and the structure panel's, restored on the way back. */
  canvas?: MasterNodeTreeCanvasReturn
  focusKey?: string | null
  focusOrigin?: MasterNodeTreeFocusOrigin | null
}

export interface MasterNodeTreeViewerTakeover {
  target: MasterNodeTreeSnapshotTarget
  origin: MasterNodeTreeViewerOrigin
  /**
   * The other view of what the opener shows, when it knows it (R326): a
   * shown draft's own drawing or model, which the revision's files do not
   * name. Without it the viewer reads the revision's other file.
   */
  alternate?: MasterNodeTreeSnapshotTarget | null
  /**
   * The node's Place Pin source the opener carried (PIN-02): the viewer's own
   * Place Pin starts a new Issue from it. Absent on a direct file link.
   */
  pinSource?: MasterNodeTreePinSource | null
}

/** Ordinary node-revision Issue authority. Review and guest viewers keep their
 * own adapters instead of borrowing member permissions. */
export interface MasterNodeTreeViewerIssueHost {
  kind: 'ordinary-node'
  projectId: string
  actorId: string
  organizationId: string
  canRead: boolean
  readDisabledReason: string | null
  canWrite: boolean
  writeDisabledReason: string | null
  /** Text replies and own-comment changes; never Issue edits or attachments. */
  canComment?: boolean
  canCommentOn?: (target: { partId: string; releaseNodeId: string | null; draftId?: string | null }) => boolean
  commentDisabledReason?: string | null
  /**
   * Whether the project access the gates above follow is known yet: still
   * being read, a read that failed once, or known. A host that says nothing
   * is known.
   */
  access?: 'pending' | 'failed' | 'known'
  /**
   * The identity-bound transport the reads and commands below use (bound to this host's actor and organisation): the
   * lab viewer's pins read and write through it too (card 5.11), so a pin write never goes under another identity.
   */
  transport?: CommandTransport
  /** Bound to the actor/org that created this host; never use live global auth for a stale callback. */
  readCollection?: (input: ExactRevisionCollaborationInput) => Promise<CollaborationProjectionWire>
  readIssue?: (input: { issueId: string; messageLimit?: number; attachmentLimit?: number; signal?: AbortSignal }) => Promise<IssueProjectionWire>
  /** Project-scoped server refusals suppress access and trigger an authoritative refresh. */
  reportAccessRefusal?: (
    error: unknown,
    context?: { authoritativeRead?: boolean },
  ) => boolean
  /** G8 supplies the complete exact-file collection and its presentation. */
  renderContent?: (context: MasterNodeTreeViewerIssueContext) => ReactNode
  /** Selected local-draft recovery only; protected Issue content must stay hidden. */
  renderReadLossContent?: (context: MasterNodeTreeViewerIssueContext) => ReactNode
  /** Actor/org-bound G11 publication commands. The viewer never reads live global identity here. */
  publication?: {
    /** Injectable only for focused tests; live uses the frozen runtime stage client. */
    stage?: Partial<ViewerIssuePublicationStagePort>
    uploadProvider: (input: ViewerIssueProviderUploadInput) => Promise<void>
    publish: (input: ViewerIssuePublishInput) => Promise<IssueProjectionWire>
  }
}

/** One complete filtered exact-file collection supplies both tiles and pins. */
export interface MasterNodeTreeViewerPins {
  drawingPins: readonly MasterNodeTreeDrawingPin[]
  modelPins: readonly MasterNodeTreeModelPin[]
  selectedIssueId: string | null
  /** Select an ordinary pin in the unified Issue sidecard. */
  onIssuePinSelect?: (issueId: string) => void
  /** FE3's scoped current-page renderer, present only for an ordinary exact viewer. */
  issueViewport?: ViewerIssueViewportPort
  /**
   * The node viewer's Place Pin tool and its `C` (PIN-02): it starts the new
   * Issue placement, never the legacy comment tool. `onStart` is absent while
   * the tool is unavailable, and `disabledReason` then says why.
   */
  placePin?: MasterNodeTreeViewerPlacePin
  /**
   * The viewer says whether the file on show is ready to take a pin, by its
   * own processing state, so a source taken before that was known can catch
   * up (PIN-02).
   */
  onShownFileReady?: (report: { fileVersionId: string; ready: boolean; failed?: boolean }) => void
}

export interface MasterNodeTreeViewerPlacePin {
  /** An Issue placement is under way on this viewer. */
  active: boolean
  disabledReason: string | null
  onStart?: () => void
  /** The toolbar control, where the focus returns after Stop placing. */
  controlRef?: Ref<HTMLSpanElement>
}

export interface MasterNodeTreeViewerIssueContext {
  contextKey: string
  operationEpoch: number
  actorId: string
  organizationId: string
  projectId: string
  partId: string
  releaseNodeId: string
  revisionNumber: number | null
  checkinId: string
  draftId: string | null
  fileVersionId: string
  dimension: MasterNodeTreeViewerMode
  selectedIssueId: string | null
  canRead: boolean
  canWrite: boolean
  writeDisabledReason: string | null
  /** Text replies and own-comment changes; never Issue edits or attachments. */
  canComment?: boolean
  commentDisabledReason?: string | null
  /** A captured async result may commit only while its exact scope survives. */
  isCurrent: (issueId?: string | null) => boolean
  selectIssue: (issueId: string | null) => boolean
  /** Local lifecycle preflight; the server still authorizes every command. */
  issueWriteDisabledReason: (
    issue: IssueProjectionWire,
    action: 'reply' | 'field' | 'pin' | 'task',
  ) => string | null
}

/**
 * What placing a pin asks once it is put down (R168, F9): its severity and,
 * for a new Finding, its title and description, in the viewer. `commit` runs the command and
 * throws the refusal, which the form says beside the same button.
 */
export interface MasterNodeTreePinAsk {
  /** A new Finding asks its title; a pin moved on an issue does not. */
  title: boolean
  /** The severity to start from: the issue's own when its pin moves, else none. */
  severity: IssuePinSeverityWire | null
  commit: (input: {
    geometry: MasterNodeTreePinGeometry
    severity: IssuePinSeverityWire
    title: string
    body: string
  }) => Promise<void | MasterNodeTreeIssueProjection>
}

export interface MasterNodeTreeIssuePinPlacement {
  initialGeometry: MasterNodeTreePinGeometry | null
  onPlace: (geometry: MasterNodeTreePinGeometry) => void
  onCancel: () => void
  /** Asked in the viewer after the pin is put down; the placement ends once it is placed. */
  ask?: MasterNodeTreePinAsk
  /** The spot put down while the ask is open: the viewer draws it as its draft pin. */
  held?: MasterNodeTreePinGeometry | null
  /** The issue whose pin is being moved: its pin wears the ring (R325). */
  focusIssueId?: string | null
  /** The severity the ask holds, so the spot takes its colour as it is picked. */
  heldSeverity?: IssuePinSeverityWire | null
  /** The bucket the region shows, so the layer and the tiles agree. */
  issueBucket?: 'open' | 'closed' | 'archived' | null
}

/** One exact file row in the FE2-owned Place Pin chooser. */
export interface MasterNodeTreeIssuePublicationChoice {
  target: MasterNodeTreeSnapshotTarget
  enabled: boolean
  disabledReason: string | null
}

/**
 * G11's host/controller boundary. G11C supplies geometry through the strict
 * 2D/3D viewport port. Nothing in this shape is forwarded to the legacy
 * placement prop.
 */
interface MasterNodeTreeIssuePublicationPlacementBase {
  /** One armed publication intent; stale viewport callbacks cannot act on a later intent. */
  intentId: string
  choices: readonly MasterNodeTreeIssuePublicationChoice[]
  chooserOpen: boolean
  temporaryGeometry: MasterNodeTreePinGeometry | null
  /**
   * A pin placed in the 3D viewer (card 5.3): About's target line; the form then locks About to the file and asks the
   * discard question only once something is typed. Absent for every other placement.
   */
  targetLine?: string | null
  title: string
  severity: IssuePinSeverityWire | null
  onChoose: (target: MasterNodeTreeSnapshotTarget) => void
  onCancel: () => void
  onPlace: (geometry: MasterNodeTreePinGeometry) => void
  onPresentationChange: (input: { title: string; severity: IssuePinSeverityWire | null }) => void
  onPublished?: (issue: IssueProjectionWire) => void
}

export type MasterNodeTreeIssuePublicationPlacement = MasterNodeTreeIssuePublicationPlacementBase & (
  | { kind: 'new'; issueId: null; ask?: never }
  | { kind: 'existing'; issueId: string; ask: MasterNodeTreePinAsk }
)

/** Exact G11 chooser source retained only for the Issue that opened this viewer. */
export interface MasterNodeTreeViewerRepinSource {
  issueId: string
  actorId: string
  organizationId: string
  projectId: string
  partId: string
  releaseNodeId: string
  checkinId: string
  revisionNumber: number
  draftId: string | null
  choices: readonly MasterNodeTreeIssuePublicationChoice[]
}

/**
 * The list's search, Kind, Severity and Sort on the bucket read (LIST-02).
 * The server answers them, `matching_counts` included; a read that sends
 * none is the default list.
 */
export type MasterNodeTreeIssueListQuery = Pick<
  IssueListFiltersInput,
  'kinds' | 'severities' | 'titleQuery' | 'sort'
>

export interface MasterNodeTreeIssueFeaturePort {
  identity: {
    ownerKey: string
    organizationId: string
  }
  readBucket: (input: {
    projectId: string
    partId: string
    /** The shown revision's release node: its Issues, carried ones included. */
    releaseNodeId: string
    issueBucket: MasterNodeTreeIssueBucket
    pinScope?: 'all' | 'pinned' | 'unpinned'
    /** The previous page's `next_cursor`; absent reads the first page. */
    cursor?: string | null
    /** The page size on the wire (`thread_limit`); absent takes the server's. */
    issueLimit?: number
    signal?: AbortSignal
  } & MasterNodeTreeIssueListQuery) => Promise<MasterNodeTreeCollaborationProjection>
  /**
   * One Issue by its id (`GET /issues/{id}`): the bucket finder names a row
   * past the first page, and a moved pin starts from the version and the
   * severity this read answers (F9). `messageLimit` and `attachmentLimit`
   * keep a read that wants neither small; the server takes 1 to 200 and
   * refuses 0.
   */
  readIssue?: (input: {
    issueId: string
    messageLimit?: number
    attachmentLimit?: number
    signal?: AbortSignal
  }) => Promise<MasterNodeTreeIssueProjection>
  /**
   * One page of an Issue's comments, oldest first (contract §4.5). `cursor`
   * is the previous page's `nextCursor`; absent reads the first page.
   */
  readMessages: (input: {
    issueId: string
    cursor?: string | null
    limit?: number
    signal?: AbortSignal
  }) => Promise<MasterNodeTreeIssueMessagePage>
  createIssue: (input: {
    projectId: string
    partId: string
    nodeId: string
    /** The revision the Issue is raised on (`POST /parts/{id}/revisions/{n}/issues`). */
    revisionNumber: number
    /** The shown draft, sent so the server can answer `raise_on_revision`. */
    draftId?: string | null
    fileId: string | null
    fileVersionId: string | null
    title: string
    body: string
    severity: IssuePinSeverityWire
    issueType?: IssueProjectionWire['thread_type']
    /** The people the body names (contract §4.5). */
    mentions?: readonly string[]
    /**
     * "+ Task" from the region foot: the raise births a Finding titled with
     * the task, `born_as_task` true (R124, contract §4.5).
     */
    task?: NewTaskWire
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  updateSeverity?: (input: {
    projectId: string
    issueId: string
    severity: IssuePinSeverityWire
    expectedVersion: string
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  /** Version-checked Issue field edit. Omitted fields stay untouched on the wire. */
  updateFields?: (input: {
    projectId: string
    issueId: string
    field: 'title' | 'body' | 'thread_type' | 'severity'
    value: string
    expectedVersion: string
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  /** A new task on the Issue (R60, R124); absent until a host wires it. */
  createTask?: (input: {
    projectId: string
    issueId: string
    command: NewTaskWire
    operationId: string
  }) => Promise<TaskProjectionWire>
  /** An open task's change; only an open task changes (409 `task_not_open`). */
  updateTask?: (input: {
    projectId: string
    taskId: string
    command: UpdateTaskCommandWire
    operationId: string
  }) => Promise<TaskProjectionWire>
  /** The completion; a Verify carries its result, value and conditions. */
  completeTask?: (input: {
    projectId: string
    taskId: string
    command?: CompleteTaskCommandWire
    operationId: string
  }) => Promise<TaskProjectionWire>
  /** The scrap: no body, no confirm. */
  scrapTask?: (input: {
    projectId: string
    taskId: string
    operationId: string
  }) => Promise<TaskProjectionWire>
  /** The reopen, naming a new owner only when the old one left (R172). */
  reopenTask?: (input: {
    projectId: string
    taskId: string
    ownerId?: string | null
    operationId: string
  }) => Promise<TaskProjectionWire>
  reply: (input: {
    projectId: string
    issueId: string
    body: string
    /** The people the text names (contract §4.5). */
    mentions?: readonly string[]
    operationId: string
  }) => Promise<MasterNodeTreeIssueMessage>
  /**
   * A comment's author edits it in place (R174); `mentions` is the whole
   * list the new text names, so the server adds and clears rows from it.
   */
  editComment?: (input: {
    projectId: string
    issueId: string
    commentId: string
    body: string
    mentions: readonly string[]
    expectedVersion: string
    operationId: string
  }) => Promise<MasterNodeTreeIssueMessage>
  /**
   * A comment's author deletes it (R174); no confirm, and a 404 reads as done.
   * `keepalive`: the DELETE must still arrive if the page goes right after it
   * leaves (a reload inside the Undo window, A16-1).
   */
  deleteComment?: (input: {
    projectId: string
    issueId: string
    commentId: string
    operationId: string
    keepalive?: boolean
  }) => Promise<void>
  /**
   * The caller opened the Issue's Comments face (`POST /me/reads`, R123,
   * R171). It answers the read's own clock and how many of the caller's
   * mentions it cleared; the Inbox learns of the read from its own event, so
   * the card ignores the count. Absent on a host that does not record reads.
   */
  recordRead?: (input: {
    projectId: string
    issueId: string
    operationId: string
  }) => Promise<{ threadId: string; lastReadAt: string; mentionsCleared: number }>
  setStatus: (input: {
    projectId: string
    issueId: string
    status: 'open' | 'resolved'
    statusMessage?: string
    expectedVersion: string | null
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  /**
   * Carry forward, or Unmark (`POST /issues/{id}/carry {on}`, R38, R189):
   * the open Issue on a released revision moves to the next revision at
   * release. No `expectedVersion` travels: a carry is not a content edit.
   * Absent on a host that does not mark.
   */
  carry?: (input: {
    projectId: string
    issueId: string
    on: boolean
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  /**
   * Follow or Following (`PUT /issues/{id}/follow {following}`,
   * activity-inbox D4): the caller's own choice of Inbox items for the
   * Issue's comments, closes and reopens. Any reader may choose; it is not a
   * content edit, so no `expectedVersion` travels. The answer carries the
   * caller's new `following`. Absent on a host that does not follow.
   */
  setFollowing?: (input: {
    projectId: string
    issueId: string
    following: boolean
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  archive: (input: {
    projectId: string
    issueId: string
    expectedVersion: string | null
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  restore: (input: {
    projectId: string
    issueId: string
    expectedVersion: string | null
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  /**
   * Deletes the Issue with its comments, tasks, pin and mentions (R127,
   * R128). `DELETE /issues/{id}` takes no body, so no `expectedVersion`
   * travels; it answers a receipt, not a projection.
   */
  delete: (input: {
    projectId: string
    issueId: string
    operationId: string
  }) => Promise<void>
  uploadImage: (input: {
    projectId: string
    issueId: string
    messageId: string | null
    operationId: string
    file: File
    /** Aborts the transfer when the surface that started it leaves (code 17). */
    signal?: AbortSignal
  }) => Promise<MasterNodeTreeIssueAttachment>
  removeImageIntent: (input: {
    projectId: string
    issueId: string
    messageId: string | null
    operationId: string
    attachmentId?: string
  }) => Promise<void>
  getImageUrl: (attachmentId: string) => Promise<string>
  putPin: (input: {
    projectId: string
    issueId: string
    geometry: MasterNodeTreePinGeometry
    /** The pin's severity (R168); its picker is F9's. */
    severity: IssuePinSeverityWire
    /** The shown draft, when the pin sits on its model. */
    draftId?: string | null
    expectedVersion: string | null
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  deletePin: (input: {
    projectId: string
    issueId: string
    expectedVersion: string | null
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
  /** A pin with its Finding in one command (`POST /parts/{id}/revisions/{n}/pins`, F9). */
  placePin?: (input: {
    partId: string
    revisionNumber: number
    geometry: MasterNodeTreePinGeometry
    severity: IssuePinSeverityWire
    title: string
    body: string
    draftId?: string | null
    operationId: string
  }) => Promise<MasterNodeTreeIssueProjection>
}

/** An approver's review docked in the viewer's side panel (20-uprev F5, R152). */
export interface MasterNodeTreeDockedReview {
  projectId: string
  partId: string
  draftId: string | null
  requestId: string
  nodeName: string
  partNumber: string | null
  /** The model the viewer opened: the dock is drawn on that file's route alone. */
  fileVersionId: string
  /** Where the Review window was left: the step, the pick and the text. */
  state: UprevReviewState
}

/** An answer given in the dock, for the canvas to settle and say. */
export interface MasterNodeTreeReviewAnswered {
  kind: 'answered'
  partId: string
  ask: UprevRequest
  decision: UprevDecision
  /** The dock read Approved, so the answer has already said it landed. */
  shown: boolean
}

/** What the canvas finds when the viewer gives way: the review to reopen, or an answer to settle. */
export type MasterNodeTreeReviewReturn =
  | { kind: 'review'; review: MasterNodeTreeDockedReview }
  | MasterNodeTreeReviewAnswered

export interface MasterNodeTreeSnapshotCollaborationPort {
  share?: {
    open: (target: {
      partId: string
      releaseNodeId: string | null
      draftId: string | null
      occurrencePath: readonly string[]
      structureMode: 'live' | 'historical'
      contextRootPartId?: string
      contextReleaseNodeId?: string
      name: string
    }) => void
  }
  issues: {
    canComment?: boolean
    commentDisabledReason?: string | null
    canCreate: boolean
    disabledReason: string | null
    create: (input: {
      projectId: string
      partId: string
      nodeId: string
      revisionNumber: number
      draftId?: string | null
      fileId: string | null
      fileVersionId: string | null
      title: string
      body: string
      severity: IssuePinSeverityWire
      /** The command's `thread_type`; the command's default applies when absent. */
      issueType?: IssueProjectionWire['thread_type']
      /** The people the body names (contract §4.5). */
      mentions?: readonly string[]
      /**
       * The identity the caller holds across its retries, so a retry is the
       * same command (contract §4.5). The port mints one for a caller that
       * passes none.
       */
      operationId?: string
    }) => Promise<void>
    readMessages: (
      issueId: string,
      signal?: AbortSignal,
    ) => Promise<readonly IssueMessageWire[]>
    reply: (input: {
      projectId: string
      issueId: string
      body: string
      /** The people the text names (contract §4.5). */
      mentions?: readonly string[]
      /** The caller's own identity across retries; the port mints one when absent. */
      operationId?: string
    }) => Promise<void>
    archive: (input: {
      projectId: string
      issueId: string
      /** The caller's own identity across retries; the port mints one when absent. */
      operationId?: string
    }) => Promise<void>
    /** Additive collaboration contract; absent until generated/host wiring lands. */
    feature?: MasterNodeTreeIssueFeaturePort
  }
  viewer: {
    lastMode: MasterNodeTreeViewerMode | null
    issueHost?: MasterNodeTreeViewerIssueHost
    render: (input: {
      target: MasterNodeTreeSnapshotTarget
      viewerPins?: MasterNodeTreeViewerPins
      focusId?: string
      onClose: () => void
      onFocusVisible?: (focusId: string) => void
      pinPlacement?: MasterNodeTreeIssuePinPlacement
      registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
      /** The no-model state's "Add a STEP file" (card 4.3b); absent, the button is dead. */
      modelUpload?: MasterNodeTreeViewerModelUpload
    }) => ReactNode
    renderComparison?: (input: {
      resolution: Extract<MasterNodeTreeComparisonResolution, { status: 'ready' }>
      onClose: () => void
    }) => ReactNode
  }
  /**
   * Open in 3D's docked review (20-uprev F5): the canvas docks it before the
   * file route opens, the route surfaces draw it beside the viewer, and the
   * canvas takes it back on its return. Absent where no host wires it.
   */
  uprevDock?: {
    docked: MasterNodeTreeDockedReview | null
    dock: (review: MasterNodeTreeDockedReview) => void
    /** The return, once: the review with its latest state, or the answer that landed. Clears the dock. */
    takeReturn: () => MasterNodeTreeReviewReturn | null
    /**
     * The dock, on the route of the file it opened and no other, or that
     * file's pair once the head's 3D | 2D toggle switched to it (R326);
     * `onLeave` is that route's own way back to the canvas.
     */
    renderDock: (input: {
      onLeave: () => void
      fileVersionId: string
      alternateFileVersionId?: string | null
    }) => ReactNode
    /** While the canvas is up it hears an answer that lands after the viewer was left. */
    listen: (heard: (answered: MasterNodeTreeReviewAnswered) => void) => () => void
  }
}
