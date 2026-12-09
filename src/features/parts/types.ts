import type { RevisionTag, WireFileType } from '@/features/_shared'

export type PartMemberRole = 'drawing' | 'model'
export type PartNodeKind = 'change' | 'release'
export type PartChangePath = 'fast' | 'governed'
export type PartKind = 'part' | 'assembly'

export interface PartMember {
  fileId: string
  role: PartMemberRole
  fileName: string
  fileType: WireFileType
  currentVersionId: string | null
  addedBy: string | null
  addedAt: string
}

export interface PartCheckinFile {
  fileId: string
  fileVersionId: string
  role: PartMemberRole
  contentHash: string
  fileName: string
  fileType: WireFileType
  versionNumber: number
  mimeType: string
  createdAt: string
  fileDeletedAt: string | null
}

export interface PartCheckinReviewSummary {
  id?: string
  status?: string
  [key: string]: unknown
}

export interface PartCheckin {
  id: string
  seq: number
  note: string
  checkedInBy: string
  authorName: string | null
  checkedInAt: string
  proposedPartNumber: string | null
  tags?: RevisionTag[]
  files: PartCheckinFile[]
  reviewSummary: PartCheckinReviewSummary | null
}

/**
 * Why a Release exists — how its content was produced, not who approved it.
 *
 * One list, because the runtime client set-checks the wire value against the
 * same vocabulary this type names. They were two literals and drifted the
 * moment a fourth reason shipped: `structural` had a writer, a CHECK
 * constraint, and no reader anywhere that would accept it.
 */
export const PART_RELEASE_REASONS = [
  'baseline',
  'checkin',
  'freeze',
  'structural',
] as const

export type PartReleaseReason = typeof PART_RELEASE_REASONS[number]

/** One child of an Assembly, frozen at the revision that revision pinned. */
export interface PartPinnedChild {
  childPartId: string
  childName: string
  childKind: PartKind
  childPartNumber: string | null
  childReleaseNodeId: string
  childRevisionNumber: number | null
  /** Set when the child has since left the live composition. The pin is
   *  history, so the row still renders — marked as no longer current. */
  childDeletedAt: string | null
  /** Immutable placement identity and metadata for normalized Assembly
   *  history. Optional because legacy revision pins predate Usage rows. */
  usageId?: string | null
  occurrenceName?: string | null
  referenceDesignator?: string | null
  localTransform?: number[] | null
  sortOrder?: number | null
  usageRowVersion?: number | null
}

export interface PartNode {
  id: string
  structureSnapshotState?: 'captured' | 'unavailable' | 'initial_open' | 'not_applicable'
  kind: PartNodeKind
  parentId: string | null
  label: string | null
  state: string
  path: PartChangePath | null
  basedOnReleaseId: string | null
  revisionNumber: number | null
  releaseReason: PartReleaseReason | null
  /** An Assembly revision's content, where a leaf revision's is its fileset.
   *  Empty on leaves and on an Assembly's Revision 1. */
  pinnedChildren: PartPinnedChild[]
  promotedCheckinId: string | null
  incorporatesNodeId: string | null
  releasedAt: string | null
  releasedBy: string | null
  archivedAt: string | null
  archiveReason: string | null
  createdBy: string | null
  authorName: string | null
  createdAt: string
  updatedAt: string
  checkins: PartCheckin[]
}

export interface PartCurrentRelease {
  id: string
  label: string | null
  revisionNumber: number
  state: string
  releasedAt: string
  releasedBy: string | null
  // Null on an Assembly: its Revision 1 is an empty pin set, not a promoted
  // check-in. `PartNode` has always allowed this; this one did not, so the
  // parser rejected the whole response the moment an Assembly had a revision.
  promotedCheckinId: string | null
}

export interface PartSummary {
  id: string
  projectId: string
  /** Decimal identity guard from the served definition; absent on local fixtures. */
  identityVersion?: string
  name: string
  kind: PartKind
  parentPartId: string | null
  partNumber: string | null
  currentReleaseId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  members: PartMember[]
}

export interface Part extends PartSummary {
  currentRelease: PartCurrentRelease | null
  nodes: PartNode[]
}

export interface PartTreeEdge {
  id: string
  fromNodeId: string
  toNodeId: string
  relation: 'parent' | 'incorporates' | 'promotion'
}

export interface PartCommandIdentity {
  operationId: string
  idempotencyKey: string
}

export interface PartMembershipCandidate {
  id: string
  name: string
  fileType: WireFileType
  /** The version a new node's Rev 1 takes when this file is its one file. */
  currentVersionId?: string | null
}

/** One row of the containment tree, already ordered depth-first by the server. */
export interface PartTreeNode {
  id: string
  /** Decimal identity guard of the live shared definition. */
  identityVersion?: string
  parentPartId: string | null
  kind: PartKind
  name: string
  partNumber: string | null
  depth: number
  currentReleaseId: string | null
  revisionNumber: number | null
  releasedAt: string | null
  /** The served row's in-flight flag for this node (`has_open_change`). */
  hasOpenChange: boolean
  /**
   * Live files this Part groups, counted exactly as the Members panel lists
   * them. Always 0 on an Assembly, which contains Parts rather than files.
   *
   * `null` when the server did not send it — a browser deployed ahead of the
   * API that grew the field. Deliberately not folded into 0: the row would then
   * read "No files" on every Part in the project, which is a confident lie
   * rather than a missing number. Rejecting the response instead would be
   * worse still — the whole tree becomes an error box over one absent count.
   *
   * Only the server can answer it: `/projects/{id}/parts` omits memberless
   * leaves, so a count taken from there under-reports.
   *
   * An Assembly's *child* count is the opposite case and is derived on the
   * client, by `childCountsByPartId` — over **this whole read**, not over the
   * rows currently rendered. Two different reasons, and both matter: this read
   * already withholds branches a file-scoped collaborator cannot see, so a
   * separate server-side count would print a number they can never reconcile;
   * and counting the rendered rows instead would make a collapsed Assembly
   * report the fold rather than its contents.
   */
  memberFileCount: number | null
  /**
   * Occurrence identity. `rowKey` is THE unique row identity (the serialized
   * occurrence path); `id` stays the canonical Part ID and is non-unique once
   * a definition is placed twice. Every Product Tree producer must provide
   * both row identities so an incomplete projection cannot collapse reuse.
   */
  rowKey: string
  parentRowKey: string | null
  /** The direct placement this row expands — null on the root. Structural
   *  commands address this, never the Part ID. */
  usageId?: string | null
  /** Expected usage version for structural commands from this row. */
  usageRowVersion?: number | null
  /** Placement-only metadata. Null on the root; absent on legacy rows. */
  occurrenceName?: string | null
  referenceDesignator?: string | null
  localTransform?: number[] | null
  sortOrder?: number | null
  archiveEligible?: boolean
  archiveBlockerCodes?: string[]
}

/**
 * The unique visible-row identity. Every piece of row state — React keys,
 * DOM ids, selection, collapse, focus, menus — keys on THIS, never on
 * `node.id` directly.
 */
export function rowKeyOf(node: Pick<PartTreeNode, 'rowKey'>): string {
  return node.rowKey
}

/** The parent occurrence row's identity; null only on the root. */
export function parentRowKeyOf(
  node: Pick<PartTreeNode, 'parentRowKey'>,
): string | null {
  return node.parentRowKey
}

/**
 * What a version lane needs from a node, and nothing else.
 *
 * The narrow twin of `PartNode`, which carries every check-in's file list, the
 * pinned children and the author, roughly 19 KB per Part
 * against this shape's 2.8 KB, which is what makes fetching every visible
 * Part's history in one request viable.
 *
 * `PartNode` satisfies this structurally, so `laneGeometry` keeps working on
 * either. `checkins` is an object list rather than an id list on purpose: see
 * `derivePartTreeEdges`, whose `checkins?` is optional, so a rename to
 * `checkinIds` would leave it undefined and silently drop every promotion edge.
 */
export interface PartLaneNode {
  id: string
  structureSnapshotState?: 'captured' | 'unavailable' | 'initial_open' | 'not_applicable'
  kind: PartNodeKind
  parentId: string | null
  label: string | null
  state: string
  revisionNumber: number | null
  incorporatesNodeId: string | null
  promotedCheckinId: string | null
  archivedAt: string | null
  /** Not metadata: the lane orders by it. */
  createdAt: string
  checkins: { id: string }[]
}

/** One visible Part's version graph, as the folded tree read returns it. */
export interface PartRevisionLane {
  partId: string
  nodes: PartLaneNode[]
}

export interface ProjectTree {
  nodes: PartTreeNode[]
  /**
   * Present only when the caller asked for `include=revisions`. Ordered as
   * `nodes` is, and never naming a row `nodes` does not hold.
   *
   * Three states, and the lane pane distinguishes all three. `null` means
   * nobody asked. An entry with `nodes: []` means that Part has nothing to
   * draw yet — an empty lane, which is the right picture. A row in `nodes`
   * with **no** entry means the server could not produce that history, which
   * renders as an error rather than as a spinner that never resolves; the
   * server reserves omission for exactly that case, so the two never blur.
   */
  revisions: PartRevisionLane[] | null
}

export interface StructuralApprover {
  userId: string
  name: string
  email: string | null
  roleKey: string
}
