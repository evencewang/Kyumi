import type { RelatedFileClassification, WireFileType } from '@/features/_shared'
import type { DraftDetail } from '@/features/drafts'

import type { MasterNodeTreeNodeKind } from '../types'
import type {
  MasterNodeTreeCollaborationReader,
  MasterNodeTreeIssueBucket,
  MasterNodeTreeIssueCounts,
  MasterNodeTreeIssueProjection,
} from './issue-collaboration'
import type { MasterNodeTreeNodeDrafts } from '../lib/issue-slot'

export type {
  MasterNodeTreeCollaborationProjection,
  MasterNodeTreePinGeometry,
  MasterNodeTreeIssueAttachment,
  MasterNodeTreeIssueBucket,
  MasterNodeTreeIssueCounts,
  MasterNodeTreeIssueMessage,
  MasterNodeTreeIssueMessagePage,
  MasterNodeTreeIssuePin,
  MasterNodeTreeIssueProjection,
} from './issue-collaboration'

export type MasterNodeTreeSideCardRegion =
  | 'threads'
  | 'files'
  | 'structure'
  | 'history'
  | 'activity'

export type MasterNodeTreeRevisionRoute =
  | { kind: 'current' }
  | { kind: 'node'; nodeId: string }
  | { kind: 'snapshot'; nodeId: string; checkinId: string }

export interface MasterNodeTreeFocusOrigin {
  element?: HTMLElement | null
  focus: () => void
}

interface MasterNodeTreeLayerBase {
  focusOrigin?: MasterNodeTreeFocusOrigin | null
}

export type MasterNodeTreeSideCardLayer =
  | ({ kind: 'revision-menu' } & MasterNodeTreeLayerBase)
  | ({
      kind: 'file-detail'
      fileId: string
      fileVersionId: string
    } & MasterNodeTreeLayerBase)
  | ({
      kind: 'revision-detail'
      nodeId: string
      checkinId: string | null
    } & MasterNodeTreeLayerBase)
  | ({
      kind: 'thread-detail'
      issueId: string
      /** An opener with an explicit destination can override the Issue's default face. */
      face?: 'comments' | 'tasks'
    } & MasterNodeTreeLayerBase)
  | ({
      kind: 'file-history'
      fileId: string
      fileVersionId: string
    } & MasterNodeTreeLayerBase)

export interface MasterNodeTreeSideCardContext {
  partId: string
  occurrencePath: string | null
  revision: MasterNodeTreeRevisionRoute
  region: MasterNodeTreeSideCardRegion
  occurrencePaths: readonly string[]
  layers: readonly MasterNodeTreeSideCardLayer[]
  focusOrigin?: MasterNodeTreeFocusOrigin | null
  /**
   * The preview's 2D or 3D pick on a node with both a model and a drawing (5.19, 71.7 B). Absent is 3D. It lives here,
   * next to the region, so a viewer takeover carries it and Close restores it.
   */
  previewView?: MasterNodeTreeSideCardPreviewView
}

export type MasterNodeTreeSideCardPreviewView = '3d' | '2d'

export interface MasterNodeTreeCheckinFile {
  fileId: string
  fileVersionId: string
  role: 'drawing' | 'model'
  contentHash: string
  fileName: string
  fileType: WireFileType
  versionNumber: number
  mimeType: string
  createdAt: string
  fileDeletedAt: string | null
  /**
   * API-owned projection (#63): the persisted size and uploader identity for
   * this exact file version, straight from the check-in read — no profile
   * join, no per-row fetch. `canDownload` is projected only when the backend
   * derives download authority; a viewer without it gets no capability at
   * all (null, not a defaulted false — the control is absent, not disabled).
   */
  sizeBytes?: number | null
  uploadedBy?: string | null
  uploaderName?: string | null
  canDownload?: boolean | null
}

/** The six canonical Related classifications (#64); the wire enum is lowercase. The union lives in the shared kernel (03c-1). */
export type MasterNodeTreeRelatedClassification = RelatedFileClassification

/**
 * One active supplemental (Related) association of the exact Check-in (#64).
 * Every rendered value comes from the backend projection of the single Part
 * read — size, uploader, classification, provenance, and download capability
 * included.
 */
export interface MasterNodeTreeRelatedFile {
  associationId: string
  fileId: string
  fileVersionId: string
  classification: MasterNodeTreeRelatedClassification
  fileName: string
  fileType: WireFileType
  versionNumber: number
  mimeType: string
  sizeBytes: number
  uploadedBy: string | null
  uploaderName: string | null
  associatedBy: string
  associatedAt: string
  associatedOperationId: string
  fileDeletedAt: string | null
  /** Same absent-without-authority rule as the native file rows. */
  canDownload: boolean | null
}

export interface MasterNodeTreeCheckin {
  id: string
  seq: number
  note: string
  checkedInBy: string
  authorName: string | null
  checkedInAt: string
  proposedPartNumber: string | null
  files: readonly MasterNodeTreeCheckinFile[]
  /** The separate Related group (#64): active associations of this exact Check-in. */
  relatedFiles?: readonly MasterNodeTreeRelatedFile[]
  reviewSummary: Readonly<Record<string, unknown>> | null
}

export interface MasterNodeTreeHistoryNode {
  id: string
  structureSnapshotState?: 'captured' | 'unavailable' | 'initial_open' | 'not_applicable'
  kind: 'change' | 'release'
  parentId: string | null
  label: string | null
  state: string
  path: 'fast' | 'governed' | null
  basedOnReleaseId: string | null
  revisionNumber: number | null
  promotedCheckinId: string | null
  incorporatesNodeId: string | null
  releasedAt: string | null
  archivedAt: string | null
  archiveReason: string | null
  authorName: string | null
  createdAt: string
  updatedAt: string
  checkins: readonly MasterNodeTreeCheckin[]
}

/** The exact structural subset consumed from the existing Part aggregate. */
export interface MasterNodeTreePartAggregate {
  id: string
  projectId: string
  name: string
  kind: 'part' | 'assembly'
  partNumber: string | null
  currentReleaseId: string | null
  nodes: readonly MasterNodeTreeHistoryNode[]
}

export type MasterNodeTreeResolvedRevision =
  | {
      status: 'ready'
      source: 'saved' | 'working-copy-base'
      node: MasterNodeTreeHistoryNode
      checkin: MasterNodeTreeCheckin
      selectableCheckins: readonly MasterNodeTreeCheckin[]
      isCurrent: boolean
      canCreateComments?: boolean
    }
  | {
      status: 'unavailable'
      reason: string
    }
  | {
      status: 'unsupported'
      node: MasterNodeTreeHistoryNode
      isCurrent: boolean
      reason: string
    }

export type MasterNodeTreeAttemptOutcome =
  | 'accepted'
  | 'changes_requested'
  | 'rejected'
  | 'in_review'
  | 'not_reviewed'
  | 'unknown'

/**
 * One release as the revisions read records it (`GET /parts/{id}/revisions`;
 * R82, R144): who approved it, or who released it with no approval, and the
 * revision its draft came from.
 */
export interface MasterNodeTreeRevisionRecordInput {
  releaseNodeId: string
  revisionNumber: number
  note: string | null
  releasedByName: string | null
  approvedBy: readonly { name: string | null; approvedAt: string }[]
  noApproval: boolean
  fromRevision: number | null
}

/** History's record line of a release (10-drafts F6). */
export interface MasterNodeTreeHistoryRecord {
  /**
   * "Approved by Dana K · 14 Sep, Maya O · 15 Sep" or "Released by Alex C ·
   * no approval"; null on Rev 1, whose line is its creation.
   */
  line: string | null
  /** "from Rev 2": the draft's revision, when older than the release before this one. */
  fromRevision: number | null
  /** The release's note, which History reads over the promoted attempt's. */
  note: string | null
  /** The revision the draft came from, which the detail's delta starts at. */
  basisRevision: number | null
}

export interface MasterNodeTreeHistoryEntry {
  nodeId: string
  kind: 'change' | 'release'
  label: string | null
  state: string
  revisionNumber: number | null
  createdAt: string
  authorName: string | null
  archived: boolean
  archiveReason: string | null
  isCurrent: boolean
  selected: boolean
  /** The release's record, once the revisions read has it. */
  record?: MasterNodeTreeHistoryRecord | null
}

export interface MasterNodeTreeHistoryAttempt {
  nodeId: string
  checkinId: string
  seq: number
  note: string
  checkedInAt: string
  authorName: string | null
  outcome: MasterNodeTreeAttemptOutcome
  outcomeLabel: string
  archived: boolean
  selected: boolean
}

export type MasterNodeTreeRegionStatus =
  | 'pending'
  | 'ready'
  | 'empty'
  | 'unavailable'

export interface MasterNodeTreeFilesRegionModel {
  status: MasterNodeTreeRegionStatus
  items: readonly MasterNodeTreeCheckinFile[]
  /** The separate Related group (#64); never part of the native `items`. */
  related?: readonly MasterNodeTreeRelatedFile[]
  reason: string | null
  /**
   * The draft the node shows (R263): the region reads its rows in place of
   * the revision's, and the from-revision's model and drawing it keeps.
   */
  draft?: MasterNodeTreeDraftFilesModel | null
  /**
   * `files_editable` on the revisions read for the shown revision (R239):
   * false once frozen, null while it is not known, so nothing is greyed on a
   * guess (principle 13).
   */
  editable?: boolean | null
  /**
   * Processing of the shown model and drawing, by file version (R166): the
   * tile reads it; a failure blocks nothing and offers Retry.
   */
  processing?: MasterNodeTreeFilesProcessing | null
}

export interface MasterNodeTreeFilesProcessing {
  statuses: ReadonlyMap<string, string>
  /** Starts the client made: on their way (Retry holds), or failed with their one line. */
  kickoffs?: ReadonlyMap<string, { status: 'retrying' } | { status: 'failed'; line: string }>
  retry: (file: { fileVersionId: string; fileType: WireFileType }) => void
}

export interface MasterNodeTreeDraftFilesModel {
  status: 'pending' | 'unavailable' | 'ready'
  draft: DraftDetail | null
  retry: (() => unknown) | null
}

export interface MasterNodeTreeIssuesRegionModel {
  status: MasterNodeTreeRegionStatus
  bucket?: MasterNodeTreeIssueBucket
  counts?: MasterNodeTreeIssueCounts
  items: readonly MasterNodeTreeIssueProjection[]
  reason: string | null
  /**
   * The node's live drafts, which a carried tile's slot reads (R38): one
   * draft names its target; none names the latest known release plus one;
   * several read "next". Absent while the revisions read has not answered.
   */
  openDrafts?: MasterNodeTreeNodeDrafts | null
}

/**
 * One place of the node (R190): the parent it sits in, named as the rail
 * names it. The parent gets no signal of the revision the place shows (R251).
 */
export interface MasterNodeTreeWhereUsedParent {
  usageId: string
  /** Every row of this place in the tree; the first opens it. */
  occurrencePaths: readonly string[]
  parentPartId: string
  parentName: string
  parentPartNumber: string | null
  parentKind: MasterNodeTreeNodeKind
}

export interface MasterNodeTreeStructureRegionModel {
  occurrencePaths: readonly string[]
  /**
   * Each place with its parent, when the host can name it
   * (`currentWhereUsed.whereUsedFor`). Absent, the region draws one row per
   * path instead of one per place.
   */
  parents?: readonly MasterNodeTreeWhereUsedParent[]
  selectedOccurrencePath: string | null
  currentStatus?: 'pending' | 'ready' | 'unavailable'
}

export interface MasterNodeTreeHistoryRegionModel {
  entries: readonly MasterNodeTreeHistoryEntry[]
  attempts: readonly MasterNodeTreeHistoryAttempt[]
  selectedNodeId: string | null
  selectedCheckinId: string | null
  positiveFeedbackTotal: number | null
  /**
   * Where the revisions read stands (R82, R144): a release's detail holds its
   * "from" and its record line while it is on its way, and guesses neither
   * when it failed. Absent where no read is made.
   */
  recordsStatus?: MasterNodeTreeRevisionRecordsStatus
  /**
   * The number the node was born at, the lowest the revisions read holds: a
   * node may be born past Rev 1 (R336), so nothing derives it from 1. Absent
   * until that read lands, where 1 is the only safe guess.
   */
  firstRevisionNumber?: number | null
}

export type MasterNodeTreeRevisionRecordsStatus = 'pending' | 'ready' | 'error'

/** The Activity feed filters (#62): the read is one set-based page per filter. */
export type MasterNodeTreeActivityFilter = 'all' | 'threads' | 'files'

/** A resolving subject link: thread or file only. Revision/deleted entries stay inert. */
export type MasterNodeTreeActivitySubjectLink =
  | { kind: 'thread'; issueId: string }
  | { kind: 'file'; fileId: string; fileVersionId: string }

/**
 * The authorized Activity display semantics (#62): one variant per canonical
 * action surface the app draws, from the backend's `RevisionActivityItemV1`
 * semantic union. Display fields are nullable: an unauthorized or unresolved
 * subject keeps its variant with null fields — and never carry identity.
 * Semantics are additive and independent of the navigation subject/link.
 */
export type MasterNodeTreeActivitySemantic =
  | { type: 'revision_created'; revisionLabel: string | null; note: string | null }
  | { type: 'revision_released'; revisionLabel: string | null; note: string | null }
  | { type: 'file_added'; fileName: string | null }
  | { type: 'file_replaced'; previousFileName: string | null; fileName: string | null }
  | { type: 'file_deleted'; fileName: string | null }
  | { type: 'file_removed'; fileName: string | null }
  | { type: 'thread_opened'; issueTitle: string | null }
  | { type: 'thread_closed'; issueTitle: string | null; outcome: string | null }
  | { type: 'thread_reopened'; issueTitle: string | null }
  | { type: 'thread_commented'; issueTitle: string | null }
  | { type: 'thread_archived'; issueTitle: string | null }
  | { type: 'thread_restored'; issueTitle: string | null }
  | { type: 'uprev_withdrawn'; draftLabel: string | null }
  | { type: 'related_added'; fileName: string | null }
  | { type: 'related_removed'; fileName: string | null }
  /** A kind this app does not know yet (a newer server): drawn by who and the subject alone. */
  | { type: 'other'; subjectLabel: string | null }

export interface MasterNodeTreeActivityEntry {
  id: string
  action: string
  kind: 'revision' | 'file' | 'thread' | 'uprev'
  actorName: string
  createdAt: string
  /** The readable subject's display name; null when the entry must stay inert. */
  subjectLabel: string | null
  /** Open-intent for the exact subject, or null for inert entries. */
  link: MasterNodeTreeActivitySubjectLink | null
  /** Authorized display semantics; independent of `subjectLabel`/`link`. */
  semantic: MasterNodeTreeActivitySemantic
  /** What the line's time line says before the time: a shown draft's own lines carry its tag. */
  meta?: string | null
}

/**
 * The headless Activity feed contract (#62) for the Regions UI: filter,
 * entries, and the approved per-filter empty copy. It carries no badges,
 * unread marks, or visible counts — `nextCursor` is backend-internal paging
 * metadata that must never render as a feed counter.
 */
export interface MasterNodeTreeActivityFeed {
  status: MasterNodeTreeRegionStatus
  filter: MasterNodeTreeActivityFilter
  entries: readonly MasterNodeTreeActivityEntry[]
  emptyCopy: string
  reason: string | null
  nextCursor: string | null
}

export interface MasterNodeTreeActivityRegionModel {
  /** Null while the runtime can enrich this neutral model with a feed. */
  reason: string | null
  /** Activity feed (#62), populated by the side-card runtime. */
  feed?: MasterNodeTreeActivityFeed
}

export interface MasterNodeTreeSideCardViewModel {
  status: 'closed' | 'pending' | 'error' | 'unavailable' | 'ready'
  context: MasterNodeTreeSideCardContext | null
  part: {
    id: string
    name: string
    kind: 'part' | 'assembly'
    partNumber: string | null
  } | null
  revision: MasterNodeTreeResolvedRevision
  isHistorical: boolean
  readOnly: boolean
  sharedNodeAccess?: boolean
  readOnlyReason: string
  partRead: {
    status: 'pending' | 'success' | 'error'
    error: string | null
    retry: (() => unknown) | null
  }
  activeRegion: MasterNodeTreeSideCardRegion
  topLayer: MasterNodeTreeSideCardLayer | null
  issues: MasterNodeTreeIssuesRegionModel
  files: MasterNodeTreeFilesRegionModel
  structure: MasterNodeTreeStructureRegionModel
  history: MasterNodeTreeHistoryRegionModel
  activity: MasterNodeTreeActivityRegionModel
}

export interface BuildMasterNodeTreeSideCardViewModelInput {
  context: MasterNodeTreeSideCardContext | null
  part: MasterNodeTreePartAggregate | null
  /** The revisions read's records, joined to History by release node. */
  revisionRecords?: readonly MasterNodeTreeRevisionRecordInput[] | null
  revisionRecordsStatus?: MasterNodeTreeRevisionRecordsStatus
  resolvedRevision?: MasterNodeTreeResolvedRevision | null
  collaboration?: MasterNodeTreeCollaborationReader | null
}

export interface MasterNodeTreeSideCardStructureIntent {
  partId: string
  region: 'structure'
  occurrencePaths: readonly string[]
}
