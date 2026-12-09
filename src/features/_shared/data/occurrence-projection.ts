/**
 * Pure expansion of an authorized Product Structure into exact occurrence rows.
 * Parts and Master Node Tree share this kernel so reuse, ordering, bounds, and
 * failure semantics have one owner.
 */

import {
  ROOT_OCCURRENCE_KEY,
  isOccurrenceSegment,
  occurrenceRowKey,
} from './occurrence-path'

export {
  ROOT_OCCURRENCE_KEY,
  occurrenceRowKey,
  parseOccurrencePath,
  serializeOccurrencePath,
} from './occurrence-path'

/**
 * A live draft of a node as the structure read lists it: enough for the card's
 * status, In review and Sent back (R118, R327).
 */
export interface StructureDraftState {
  id: string
  state: 'open' | 'in_review'
  /** The draft's last ask while it stands sent back, else null (R241, R327). */
  sentBackRequestId: string | null
  /**
   * The number the draft releases at, as the revisions read sends it: its own
   * chosen number (batch 03), else null ("next"). Absent on an older read.
   */
  toRevision?: number | null
}

export interface StructureReadDefinition {
  partId: string
  identityVersion: string
  kind: 'part' | 'assembly'
  name: string
  partNumber: string | null
  currentReleaseId: string | null
  revisionNumber: number | null
  hasOpenChange: boolean
  memberFileCount: number | null
  releasedAt: string | null
  archived: boolean
  unplaced: boolean
  productUsageStatus: 'in_product' | 'not_used_in_product' | 'redacted' | null
  productOccurrenceCount: number | null
  directUsageCount: number | null
  distinctParentCount: number | null
  usedInUnplacedAssembly: boolean | null
  archiveEligible: boolean
  archiveBlockerCodes: string[]
  /** The node's live drafts (20-uprev: the card's In review). */
  drafts?: readonly StructureDraftState[]
  /** Open Blockers on the node's current revision, the one the master and an unplaced node show (R118). */
  openBlockerCount?: number
  /** Open, unarchived Issues on that same revision (R125: the stage's issues blade). */
  openIssueCount?: number
  /** Which files that same revision holds (01g): the stage's Open 3D and Open 2D. */
  revisionFiles?: StructureRevisionFiles
  /** Whether the node's first revision's files may still change (R196, R239): where the menu offers "Add 2D/3D files…". */
  filesEditable?: boolean
}

/** A revision's 3D model (with where its conversion stands) and whether a 2D drawing exists (01g). */
export interface StructureRevisionFiles {
  model: 'ready' | 'converting' | 'failed' | null
  drawing: boolean
}

export interface StructureReadUsage {
  usageId: string
  quantity: number
  parentAssemblyPartId: string
  childPartId: string
  occurrenceName: string | null
  referenceDesignator: string | null
  localTransform: number[]
  sortOrder: number
  rowVersion: number
  /** The released revision this place is pinned to; null follows the latest (R249, R250). */
  pinnedReleaseNodeId: string | null
  shownReleaseNodeId: string | null
  /** The revision this place shows: its pin's, or the node's latest (R251). */
  shownRevisionNumber: number | null
  /** Open Blockers on the revision this place shows (R118). */
  openBlockerCount?: number
  /** Open, unarchived Issues on the revision this place shows (R125). */
  openIssueCount?: number
  /** Which files the revision this place shows holds (01g-8); absent from an older read. */
  shownRevisionFiles?: StructureRevisionFiles
}

export interface OccurrenceRow {
  partId: string
  usageId: string | null
  usageRowVersion: number | null
  occurrenceName: string | null
  referenceDesignator: string | null
  localTransform: number[] | null
  sortOrder: number | null
  path: string[]
  key: string
  parentKey: string | null
  depth: number
}

export type OccurrenceProjectionErrorCode =
  | 'ABSENT_ROOT'
  | 'ABSENT_DEFINITION'
  | 'INVALID_PARENT'
  | 'CYCLE'
  | 'DUPLICATE_USAGE_ID'
  | 'INVALID_USAGE_ID'
  | 'BOUNDS_EXCEEDED'

export interface OccurrenceProjectionError {
  code: OccurrenceProjectionErrorCode
}

/**
 * What the occurrence rows are built from: a usage's structure, without the
 * revision the place shows, which only the tree read carries (a saved
 * structure or a project's placements have no such field).
 */
export type StructurePlacementLink = Omit<
  StructureReadUsage,
  'pinnedReleaseNodeId' | 'shownReleaseNodeId' | 'shownRevisionNumber' | 'shownRevisionFiles'
>

export interface StructureReadInput {
  rootPartId: string
  definitions: readonly Pick<StructureReadDefinition, 'partId' | 'kind'>[]
  usages: readonly StructurePlacementLink[]
}

const MAX_OCCURRENCE_DEPTH = 64
const MAX_OCCURRENCE_ROWS = 20_000

export function occurrenceRows(
  input: StructureReadInput,
): { rows: OccurrenceRow[] } | { error: OccurrenceProjectionError } {
  const definitions = new Map(
    input.definitions.map((definition) => [definition.partId, definition]),
  )
  if (!definitions.has(input.rootPartId)) {
    return { error: { code: 'ABSENT_ROOT' } }
  }

  const childrenOf = new Map<string, StructurePlacementLink[]>()
  const seenUsageIds = new Set<string>()
  for (const usage of input.usages) {
    if (!isOccurrenceSegment(usage.usageId)) {
      return { error: { code: 'INVALID_USAGE_ID' } }
    }
    if (seenUsageIds.has(usage.usageId)) {
      return { error: { code: 'DUPLICATE_USAGE_ID' } }
    }
    seenUsageIds.add(usage.usageId)
    const parent = definitions.get(usage.parentAssemblyPartId)
    const child = definitions.get(usage.childPartId)
    if (!parent || !child) return { error: { code: 'ABSENT_DEFINITION' } }
    if (parent.kind !== 'assembly') return { error: { code: 'INVALID_PARENT' } }
    const siblings = childrenOf.get(usage.parentAssemblyPartId)
    if (siblings) siblings.push(usage)
    else childrenOf.set(usage.parentAssemblyPartId, [usage])
  }
  for (const siblings of childrenOf.values()) {
    siblings.sort(
      (left, right) =>
        left.sortOrder - right.sortOrder
        || (left.usageId < right.usageId ? -1 : left.usageId > right.usageId ? 1 : 0),
    )
  }

  const rows: OccurrenceRow[] = [{
    partId: input.rootPartId,
    usageId: null,
    usageRowVersion: null,
    occurrenceName: null,
    referenceDesignator: null,
    localTransform: null,
    sortOrder: null,
    path: [],
    key: ROOT_OCCURRENCE_KEY,
    parentKey: null,
    depth: 0,
  }]

  type Frame = {
    partId: string
    path: string[]
    key: string
    nextChild: number
  }
  const stack: Frame[] = [{
    partId: input.rootPartId,
    path: [],
    key: ROOT_OCCURRENCE_KEY,
    nextChild: 0,
  }]
  const onStack = new Set<string>([input.rootPartId])

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    const siblings = childrenOf.get(frame.partId) ?? []
    if (frame.nextChild >= siblings.length) {
      stack.pop()
      onStack.delete(frame.partId)
      continue
    }
    const usage = siblings[frame.nextChild]
    frame.nextChild += 1
    if (onStack.has(usage.childPartId)) {
      return { error: { code: 'CYCLE' } }
    }
    const path = [...frame.path, usage.usageId]
    if (path.length > MAX_OCCURRENCE_DEPTH || rows.length >= MAX_OCCURRENCE_ROWS) {
      return { error: { code: 'BOUNDS_EXCEEDED' } }
    }
    const key = occurrenceRowKey(path)
    rows.push({
      partId: usage.childPartId,
      usageId: usage.usageId,
      usageRowVersion: usage.rowVersion,
      occurrenceName: usage.occurrenceName,
      referenceDesignator: usage.referenceDesignator,
      localTransform: usage.localTransform,
      sortOrder: usage.sortOrder,
      path,
      key,
      parentKey: frame.key,
      depth: path.length,
    })
    stack.push({
      partId: usage.childPartId,
      path,
      key,
      nextChild: 0,
    })
    onStack.add(usage.childPartId)
  }

  return { rows }
}
