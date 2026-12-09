import type { PartRevisionLane } from '../types'
import type { StructureReadDefinition, StructureReadUsage } from './occurrences'

/** One released revision a place can be pinned to (R249, R252, R255). */
export interface RevisionChoice {
  releaseNodeId: string
  label: string
}

/** One row of the Use existing component window (R219, R255). */
export interface ExistingComponentRow {
  definition: StructureReadDefinition
  /** "FR-112 · Rev 2 · in Frame Weldment", several parents comma separated. */
  meta: string
  /** Every parent, for the row's tooltip, since the meta line truncates. */
  parentsTitle: string | undefined
  /** Newest first; the choice lists Latest before them. */
  revisions: RevisionChoice[]
}

/** The parent and every node above it: placing any of them under the parent
 * would put a node inside itself, and the server refuses it (contract §4.1). */
function excludedPartIds(parentPartId: string, usages: readonly StructureReadUsage[]) {
  const excluded = new Set([parentPartId])
  const queue = [parentPartId]
  while (queue.length > 0) {
    const childPartId = queue.shift()!
    for (const usage of usages) {
      if (usage.childPartId !== childPartId || excluded.has(usage.parentAssemblyPartId)) continue
      excluded.add(usage.parentAssemblyPartId)
      queue.push(usage.parentAssemblyPartId)
    }
  }
  return excluded
}

/** The released revisions of one node, newest first. */
export function releasedRevisionChoices(
  partId: string,
  revisions: readonly PartRevisionLane[] | null | undefined,
): RevisionChoice[] {
  const lane = revisions?.find((candidate) => candidate.partId === partId)
  if (!lane) return []
  return lane.nodes
    .filter((node) => node.kind === 'release' && node.revisionNumber !== null && !node.archivedAt)
    .sort((left, right) => right.revisionNumber! - left.revisionNumber!)
    .map((node) => ({ releaseNodeId: node.id, label: `Rev ${node.revisionNumber}` }))
}

/**
 * The window's rows: the project's parts and components, less the parent and
 * its ancestors and nothing else, never saying so (R244; final-contradictions
 * §2 item 23), matched by name or part number.
 */
export function existingComponentRows({
  definitions,
  usages,
  revisions,
  parentPartId,
  query,
}: {
  definitions: readonly StructureReadDefinition[]
  usages: readonly StructureReadUsage[]
  revisions: readonly PartRevisionLane[] | null | undefined
  parentPartId: string
  query: string
}): ExistingComponentRow[] {
  const excluded = excludedPartIds(parentPartId, usages)
  const nameOf = new Map(definitions.map((definition) => [definition.partId, definition.name]))
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return definitions
    .filter((definition) => !definition.archived && !excluded.has(definition.partId))
    .filter((definition) => {
      if (terms.length === 0) return true
      const haystack = `${definition.name} ${definition.partNumber ?? ''}`.toLocaleLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }))
    .map((definition) => {
      const parents = [...new Set(usages
        .filter((usage) => usage.childPartId === definition.partId)
        .map((usage) => nameOf.get(usage.parentAssemblyPartId))
        .filter((name): name is string => Boolean(name)))]
      const meta = [
        definition.partNumber,
        definition.revisionNumber === null ? null : `Rev ${definition.revisionNumber}`,
        parents.length > 0 ? `in ${parents.join(', ')}` : null,
      ].filter(Boolean).join(' · ')
      return {
        definition,
        meta,
        parentsTitle: parents.length > 0 ? parents.join(', ') : undefined,
        revisions: releasedRevisionChoices(definition.partId, revisions),
      }
    })
}
