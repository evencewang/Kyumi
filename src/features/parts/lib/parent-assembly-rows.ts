import type { ManualReuseDestinationCandidate } from './manual-reuse-destination-eligibility'
import type { StructureReadDefinition, StructureReadUsage } from './occurrences'

/** One assembly in the picker's list, at the depth the project's tree gives it. */
export interface ParentAssemblyRow {
  partId: string
  name: string
  partNumber: string | null
  /** 0 for the master, one more for each assembly above it (6A-c). */
  depth: number
  eligible: boolean
  disabledReason?: string
}

/** The trigger's words: the name, and the number when the node has one. */
export function parentAssemblyLabel(row: { name: string; partNumber: string | null }): string {
  return row.partNumber ? `${row.name} · ${row.partNumber}` : row.name
}

/**
 * The project's masters and sub-assemblies in tree order, each with its depth
 * (6A-c). A node placed in several assemblies reads once, where the walk
 * reaches it first; one that is placed nowhere reads after the tree, at the
 * left, so nothing the project holds is unreachable.
 */
export function parentAssemblyRows({
  candidates,
  definitions,
  usages,
  rootPartId,
}: {
  candidates: readonly ManualReuseDestinationCandidate[]
  definitions: readonly StructureReadDefinition[]
  usages: readonly StructureReadUsage[]
  rootPartId?: string
}): ParentAssemblyRow[] {
  const byPartId = new Map(candidates.map((candidate) => [candidate.partId, candidate]))
  const numberOf = (partId: string) => (
    definitions.find((definition) => definition.partId === partId)?.partNumber ?? null
  )
  const children = new Map<string, StructureReadUsage[]>()
  for (const usage of usages) {
    const siblings = children.get(usage.parentAssemblyPartId)
    if (siblings) siblings.push(usage)
    else children.set(usage.parentAssemblyPartId, [usage])
  }
  const rows: ParentAssemblyRow[] = []
  const seen = new Set<string>()
  const row = (candidate: ManualReuseDestinationCandidate, depth: number) => {
    seen.add(candidate.partId)
    rows.push({
      partId: candidate.partId,
      name: candidate.name,
      partNumber: numberOf(candidate.partId),
      depth,
      eligible: candidate.eligible,
      disabledReason: candidate.disabledReason,
    })
  }
  const walk = (partId: string, depth: number) => {
    const here = byPartId.get(partId)
    if (!here || seen.has(partId)) return
    row(here, depth)
    const next = [...(children.get(partId) ?? [])].sort((a, b) => a.sortOrder - b.sortOrder)
    for (const usage of next) walk(usage.childPartId, depth + 1)
  }
  if (rootPartId) walk(rootPartId, 0)
  for (const candidate of candidates) {
    if (!seen.has(candidate.partId)) row(candidate, 0)
  }
  return rows
}

/** A row the query names, by its name or its number, case aside. */
export function parentAssemblyMatches(row: ParentAssemblyRow, query: string): boolean {
  if (!query) return true
  return `${row.name} ${row.partNumber ?? ''}`.toLowerCase().includes(query)
}
