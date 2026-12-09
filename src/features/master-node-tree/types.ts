import type { OccurrenceProjectionError } from '@/features/_shared'

import type { MasterNodeTreeOccurrenceAnchor } from './lib/snapshot-projection'

export type MasterNodeTreePartKind = 'part' | 'assembly'

/** The kinds the tree, rail and card draw (R104, R217); see `masterNodeTreeNodeKind`. */
export type MasterNodeTreeNodeKind = 'master' | 'component' | 'part'

export interface MasterNodeTreeDefinition {
  partId: string
  identityVersion?: string
  kind: MasterNodeTreePartKind
  name: string
  partNumber: string | null
  currentReleaseId: string | null
  revisionNumber: number | null
  /**
   * The node's live drafts, each with its state and its sent-back ask (the
   * card's In review and Sent back, 20-uprev, R327).
   */
  drafts?: readonly {
    id: string
    state: 'open' | 'in_review'
    sentBackRequestId: string | null
    /** The draft's own number (batch 03); absent or null reads "next". */
    toRevision?: number | null
  }[]
  /** Open Blockers on the node's current revision, the master's and an unplaced node's count (R118). */
  openBlockerCount?: number
  /** Open, unarchived Issues on that same revision: the stage's blade (R125). */
  openIssueCount?: number
  /**
   * Which files the node's current revision holds (01g): the 3D model, with
   * where its conversion stands, and whether a 2D drawing exists. Absent from
   * an older read.
   */
  revisionFiles?: {
    model: 'ready' | 'converting' | 'failed' | null
    drawing: boolean
  }
  /** Whether the node's first revision's files may still change (R196, R239); absent from an older read. */
  filesEditable?: boolean
}

export interface MasterNodeTreeUsage {
  usageId: string
  quantity: number
  parentAssemblyPartId: string
  childPartId: string
  occurrenceName: string | null
  referenceDesignator: string | null
  localTransform: number[]
  sortOrder: number
  rowVersion: number
  /** The revision this place is pinned to; null follows the latest (R249). */
  pinnedReleaseNodeId?: string | null
  /** The revision this place shows (R251). */
  shownRevisionNumber?: number | null
  /** Open Blockers on the revision this place shows (R118). */
  openBlockerCount?: number
  /** Open, unarchived Issues on the revision this place shows (R125). */
  openIssueCount?: number
  /**
   * Which files the revision this place shows holds (01g-8), the same shape as
   * the definition's `revisionFiles`: a place pinned to an older revision
   * opens that revision's files. Absent from an older read.
   */
  shownRevisionFiles?: MasterNodeTreeDefinition['revisionFiles']
}

export interface MasterNodeTreePin {
  releaseNodeId: string
  quantity: number
  usageId: string
  parentAssemblyPartId: string
  childPartId: string
  childReleaseNodeId: string
  occurrenceName: string | null
  referenceDesignator: string | null
  localTransform: number[]
  sortOrder: number
  usageRowVersion: number
}

export interface MasterNodeTreeInput {
  guestScope?: boolean
  roots?: readonly {
    shareLinkId: string
    partId: string
    releaseNodeId: string | null
    draftId: string | null
  }[]
  rootPartId: string
  structureVersion: string
  definitions: readonly MasterNodeTreeDefinition[]
  usages: readonly MasterNodeTreeUsage[]
  pins: readonly MasterNodeTreePin[]
}

export interface PartDefinitionIdentity {
  kind: 'part-definition'
  partId: string
}

export interface ReleaseIdentity {
  kind: 'release'
  partId: string
  releaseNodeId: string
}

export interface CheckinIdentity {
  kind: 'checkin'
  partId: string
  checkinId: string
}

export interface UsageIdentity {
  kind: 'usage'
  usageId: string
}

export interface OccurrenceIdentity {
  kind: 'occurrence'
  occurrencePath: string
  usagePath: readonly string[]
}

export interface MasterNodeTreeOccurrence {
  partId: string
  usageId: string | null
  usagePath: readonly string[]
  occurrencePath: string
  parentOccurrencePath: string | null
  depth: number
}

export interface MasterNodeTreeCard {
  definition: MasterNodeTreeDefinition
  nodeKind: MasterNodeTreeNodeKind
  occurrences: readonly MasterNodeTreeOccurrence[]
  usedInCount: number
  /**
   * The canvas's key for a card that is not the part's own: a part placed at
   * more than one revision draws one card per revision (see `canvasCards`).
   * Absent, the key is the part id.
   */
  canvasKey?: string
  /** The one release every place on this card shows, when the part is split by revision. */
  shownRelease?: { releaseNodeId: string; revisionNumber: number | null }
}

export interface MasterNodeTreeModel {
  rootPartId: string
  structureVersion: string
  /** One card per Part definition: the rail, search and side card read these. */
  cards: readonly MasterNodeTreeCard[]
  /**
   * What the canvas draws: `cards`, except that a node with no working
   * children (never the master) whose places show more than one revision
   * draws one card per revision. Absent, the canvas draws `cards`.
   */
  canvasCards?: readonly MasterNodeTreeCard[]
  /** The canvas key of every occurrence on a revision card, by occurrence path. */
  canvasKeyByOccurrencePath?: Readonly<Record<string, string>>
  occurrences: readonly MasterNodeTreeOccurrence[]
  /** Edges between canvas keys: a revision card's edge names its canvas key as the child. */
  edges: readonly MasterNodeTreeCardEdge[]
  usages: readonly MasterNodeTreeUsage[]
  pins: readonly MasterNodeTreePin[]
  projectionError: OccurrenceProjectionError | null
}

export interface MasterNodeTreeSelection {
  partId: string | null
  occurrencePath: string | null
  /** An explicit definition pick, not an occurrence-less legacy deep link. */
  definitionSelectionIntent?: true
}

export interface MasterNodeTreeProjectionState {
  expandedPartIds: readonly string[]
  collapsedPartIds: readonly string[]
  expandedListPartIds: readonly string[]
  chosenChildPartIdsByParent: Readonly<Record<string, readonly string[]>>
  /**
   * The child an opened path added to each parent past its shown children, for
   * this visit only (01f 2A); never stored, dropped by a pick in that list node.
   */
  extraChildPartIdsByParent: Readonly<Record<string, readonly string[]>>
  scopePartId: string | null
  /**
   * "Show focused path" (01g): each parent on the way from the master to the
   * focused place draws only these children (the child on the way, plus what
   * the visit adds), whatever its stored picks say. Absent while not focused.
   */
  chainChildPartIdsByParent?: Readonly<Record<string, readonly string[]>>
}

export interface MasterNodeTreeCardEdge {
  parentPartId: string
  childPartId: string
  usageIds: readonly string[]
  occurrencePaths: readonly string[]
}

export interface MasterNodeTreeListNode {
  parentPartId: string
  /** Every child of the parent, drawn or not, in assembly order. */
  childPartIds: readonly string[]
  hiddenPartIds: readonly string[]
  hiddenCount: number
  selectedPartIds: readonly string[]
  open: boolean
}

export interface MasterNodeTreeProjection {
  cards: readonly MasterNodeTreeCard[]
  edges: readonly MasterNodeTreeCardEdge[]
  /** The list nodes drawn: past the child limit, or with a child hidden. */
  listNodes: readonly MasterNodeTreeListNode[]
  /**
   * The "On the stage" menu's data for every drawn, expanded parent with
   * children, list node or not (01f-follow right-click): a parent with no
   * list node opens its menu under its own card.
   */
  childMenus: readonly MasterNodeTreeListNode[]
}

export interface MasterNodeTreeProjectionOptions {
  childLimit?: number
}

export interface MasterNodeTreePoint {
  x: number
  y: number
}

export interface MasterNodeTreeBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export interface MasterNodeTreeLayoutOptions {
  originX: number
  originY: number
  columnGap: number
  /** Row pitch by drawn-children count: two (2a-E2), three (2a-E3), four or more (5B-a). */
  rowPitch: { readonly two: number; readonly three: number; readonly many: number }
  cardWidth: number
  cardHeight: number
  listNodeWidth: number
  listNodeHeight: number
  /**
   * Parents in the order the user opened them. Their groups are placed in
   * this order: a part drawn under two open parents goes to the first, and a
   * group a hand move lands on cards placed before it yields to them.
   */
  expandedPartIds?: readonly string[]
  /** Hand moves, as offsets from each card's home; a parent's carries its subtree. */
  manualOffsets?: Readonly<Record<string, MasterNodeTreePoint>>
}

export interface MasterNodeTreeLayout {
  cardPositions: Readonly<Record<string, MasterNodeTreePoint>>
  /** Where each card sits with its own offset zeroed: the home a hand move is measured from. */
  cardHomes: Readonly<Record<string, MasterNodeTreePoint>>
  listNodePositions: Readonly<Record<string, MasterNodeTreePoint>>
  /** Each list node's slot with its own offset zeroed, keyed by parent part id. */
  listNodeHomes: Readonly<Record<string, MasterNodeTreePoint>>
  cardWidth: number
  cardHeight: number
  listNodeWidth: number
  listNodeHeight: number
  bounds: MasterNodeTreeBounds
}

export interface MasterNodeTreeViewport {
  width: number
  height: number
}

export interface MasterNodeTreeCameraOptions {
  /** The margin a fit keeps on each side of the graph. */
  padding: number
  /** The scale range a fit lands in: it never magnifies past the ceiling. */
  minScale: number
  maxScale: number
  /** The scale range the hand (wheel, pinch, buttons) may reach. */
  minHandScale: number
  maxHandScale: number
}

/** The camera: one explicit value, set at open and by the user's hand, never by a toggle. */
export interface MasterNodeTreeCameraTarget extends MasterNodeTreePoint {
  scale: number
}


export type MasterNodeTreePresentationCamera = MasterNodeTreeCameraTarget

export interface MasterNodeTreePresentationState {
  version: 1
  structureVersion: string
  expandedPartIds: readonly string[]
  /** Parts closed by hand that would otherwise draw their children (the root); absent in older records. */
  collapsedPartIds?: readonly string[]
  expandedOccurrencePaths: readonly string[]
  expandedListPartIds: readonly string[]
  chosenChildPartIdsByParent: Readonly<Record<string, readonly string[]>>
  /** Hand moves as offsets from each card's home, so a branch travels with its parent. */
  manualOffsets: Readonly<Record<string, MasterNodeTreePoint>>
  camera: MasterNodeTreePresentationCamera | null
}

/**
 * The canvas as it was left for a viewer (card 5.22): this visit's expansion on the stage and in the structure panel,
 * and the panel's focus. A trip to a part's viewer and back is the same
 * visit, so the way back brings it with the camera. Plain data, so a reload on the viewer can keep it.
 */
export interface MasterNodeTreeCanvasReturn {
  expandedPartIds: readonly string[]
  collapsedPartIds: readonly string[]
  expandedListPartIds: readonly string[]
  /** The structure panel's open rows. */
  expandedOccurrencePaths: readonly string[]
  /** The structure panel's focus (its scope), by its anchor; null for the whole tree. */
  scopeAnchor: MasterNodeTreeOccurrenceAnchor | null
  /** Whether the selected card was drawn when left; a card folded away on purpose stays folded (4E-b). */
  selectionShown: boolean
  /**
   * A focused path left for the viewer (01g): its place, and the camera and
   * hand moves from before it. The expansion above is the view from before the
   * focus, which leaving it after the way back brings back. In memory only: a
   * reload ends it.
   */
  focus?: {
    anchor: MasterNodeTreeOccurrenceAnchor
    camera: MasterNodeTreeCameraTarget
    manualOffsets?: Readonly<Record<string, MasterNodeTreePoint>>
  }
}

export interface MasterNodeTreePresentationContext {
  structureVersion: string
  validPartIds: readonly string[]
  validOccurrencePaths: readonly string[]
}

export interface MasterNodeTreePresentationStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}
