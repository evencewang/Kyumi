/**
 * Adapt the normalized authorized Product Structure read into the exact
 * shape the Product Tree already renders (change 4).
 *
 * One `PartTreeNode` per OCCURRENCE: `id` stays the canonical Part ID
 * (definition data, lane histories, and invalidation stay keyed by it), and
 * `rowKey`/`parentRowKey`/`usageId`/`usageRowVersion` carry the row's
 * occurrence identity. Definition-global state (name, revision, drift,
 * lock…) is copied onto every occurrence of the definition, which is the
 * point: the same Part shows the same truth wherever it is used.
 *
 * A projection failure is carried as an explicit error, never a partial
 * tree — the caller renders "Product Structure could not be displayed" and
 * enables no structural action from it.
 */

import type { OccurrenceProjectionError, StructureReadDefinition } from './occurrences'
import { occurrenceRows } from './occurrences'
import type { ProductStructureRead } from '../part-runtime-client'
import type { PartTreeNode, ProjectTree } from '../types'

export interface OccurrenceProjectTree extends ProjectTree {
  structureVersion: string
  projectionError: OccurrenceProjectionError | null
}

function occurrenceNode(
  definition: StructureReadDefinition,
  row: {
    usageId: string | null
    usageRowVersion: number | null
    occurrenceName: string | null
    referenceDesignator: string | null
    localTransform: number[] | null
    sortOrder: number | null
    key: string
    parentKey: string | null
    depth: number
  },
  parentPartId: string | null,
): PartTreeNode {
  return {
    id: definition.partId,
    identityVersion: definition.identityVersion,
    parentPartId,
    kind: definition.kind,
    name: definition.name,
    partNumber: definition.partNumber,
    depth: row.depth,
    currentReleaseId: definition.currentReleaseId,
    revisionNumber: definition.revisionNumber,
    releasedAt: definition.releasedAt,
    hasOpenChange: definition.hasOpenChange,
    memberFileCount: definition.memberFileCount,
    rowKey: row.key,
    parentRowKey: row.parentKey,
    usageId: row.usageId,
    usageRowVersion: row.usageRowVersion,
    occurrenceName: row.occurrenceName,
    referenceDesignator: row.referenceDesignator,
    localTransform: row.localTransform,
    sortOrder: row.sortOrder,
    archiveEligible: definition.archiveEligible,
    archiveBlockerCodes: definition.archiveBlockerCodes,
  }
}

export function productStructureTree(
  read: ProductStructureRead,
): OccurrenceProjectTree {
  const result = occurrenceRows({
    rootPartId: read.rootPartId,
    definitions: read.definitions,
    usages: read.usages,
  })
  if ('error' in result) {
    return {
      nodes: [],
      revisions: read.revisions,
      structureVersion: read.structureVersion,
      projectionError: result.error,
    }
  }
  const definitions = new Map(
    read.definitions.map((definition) => [definition.partId, definition]),
  )
  const partIdByKey = new Map<string, string>()
  const nodes: PartTreeNode[] = []
  for (const row of result.rows) {
    // Recorded before the guard: a skipped row must not orphan its children
    // into looking like roots. (The guard itself is unreachable — the kernel
    // validated every endpoint — but a self-defeating guard is worse than
    // none.)
    partIdByKey.set(row.key, row.partId)
    const definition = definitions.get(row.partId)
    if (!definition) continue
    nodes.push(
      occurrenceNode(
        definition,
        row,
        row.parentKey === null
          ? null
          : partIdByKey.get(row.parentKey) ?? null,
      ),
    )
  }
  return {
    nodes,
    revisions: read.revisions,
    structureVersion: read.structureVersion,
    projectionError: null,
  }
}
