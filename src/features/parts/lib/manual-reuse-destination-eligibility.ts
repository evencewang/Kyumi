import type { StructureReadDefinition, StructureReadUsage } from './occurrences'

export interface ManualReuseDestinationCandidate {
  partId: string
  name: string
  eligible: boolean
  disabledReason?: string
}

export type ManualReuseDestinationCandidatesByDefinitionId = Record<
  string,
  ManualReuseDestinationCandidate[]
>

/** Authorized, live Assembly definitions available to a newly created item. */
export function manualReuseDestinations(
  definitions: readonly StructureReadDefinition[],
): ManualReuseDestinationCandidate[] {
  return definitions
    .filter((definition) => definition.kind === 'assembly' && !definition.archived)
    .map((definition) => ({
      partId: definition.partId,
      name: definition.name,
      eligible: true,
    }))
}

/**
 * Project authorized Product Structure facts into picker eligibility.
 *
 * This is a client affordance only. It never fills authorization gaps and the
 * command preview remains responsible for revalidating the live graph. The
 * descendant walk is definition-scoped because placing an Assembly beneath
 * anything it already contains would form a cycle in every occurrence.
 */
export function manualReuseDestinationCandidatesByDefinitionId({
  rootPartId,
  definitions,
  usages,
}: {
  rootPartId: string
  definitions: readonly StructureReadDefinition[]
  usages: readonly StructureReadUsage[]
}): ManualReuseDestinationCandidatesByDefinitionId {
  const liveDefinitions = definitions.filter((definition) => !definition.archived)
  const destinations = manualReuseDestinations(definitions)
  const childrenByParent = new Map<string, string[]>()

  for (const usage of usages) {
    const children = childrenByParent.get(usage.parentAssemblyPartId)
    if (children) children.push(usage.childPartId)
    else childrenByParent.set(usage.parentAssemblyPartId, [usage.childPartId])
  }

  const descendantsOf = (partId: string) => {
    const descendants = new Set<string>()
    const pending = [...(childrenByParent.get(partId) ?? [])]
    while (pending.length > 0) {
      const childPartId = pending.pop()!
      if (descendants.has(childPartId)) continue
      descendants.add(childPartId)
      pending.push(...(childrenByParent.get(childPartId) ?? []))
    }
    return descendants
  }

  return Object.fromEntries(liveDefinitions.map((definition) => {
    const selectedIsRoot = definition.partId === rootPartId
    const descendants = definition.kind === 'assembly'
      ? descendantsOf(definition.partId)
      : new Set<string>()
    const candidates = destinations.map((destination): ManualReuseDestinationCandidate => {
      if (selectedIsRoot) {
        return {
          ...destination,
          eligible: false,
          disabledReason: 'The product root cannot be placed inside another Assembly.',
        }
      }
      if (destination.partId === definition.partId) {
        return {
          ...destination,
          eligible: false,
          disabledReason: 'An Assembly cannot be placed inside itself.',
        }
      }
      if (descendants.has(destination.partId)) {
        return {
          ...destination,
          eligible: false,
          disabledReason: 'That placement would create a cycle.',
        }
      }
      return destination
    })
    return [definition.partId, candidates]
  }))
}
