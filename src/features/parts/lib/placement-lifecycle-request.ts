import type { PlacementLifecycleRequest } from '../PlacementLifecycleDialog'
import type { PartMenuActionId } from './part-menu-items'
import type { PartTreeRowModel } from './tree-rows'
import type { ManualReuseDestinationCandidatesByDefinitionId } from './manual-reuse-destination-eligibility'
import { parseOccurrencePath } from './occurrences'
import type { StructureReadDefinition } from './occurrences'
import { rowKeyOf, type PartTreeNode } from '../types'

export type PlacementLifecycleAction = Extract<
  PartMenuActionId,
  'move-to-assembly' | 'remove-from-assembly'
>

export type PlacementLifecycleRequestProjection =
  | { request: PlacementLifecycleRequest; error?: undefined }
  | { request?: undefined; error: string }

/**
 * Projects an exact occurrence row and one authorized Product Structure read
 * into the controlled lifecycle dialog contract. No Part-ID search is allowed
 * to substitute another occurrence, and server preview remains final authority.
 */
export function placementLifecycleRequest({
  action,
  target,
  nodes,
  definitions,
  destinationCandidatesByDefinitionId,
}: {
  action: PlacementLifecycleAction
  target: PartTreeRowModel
  nodes: readonly PartTreeNode[]
  definitions: readonly StructureReadDefinition[]
  destinationCandidatesByDefinitionId: Readonly<ManualReuseDestinationCandidatesByDefinitionId>
}): PlacementLifecycleRequestProjection {
  const usageId = target.node.usageId
  const usageRowVersion = target.node.usageRowVersion
  const occurrencePath = parseOccurrencePath(target.rowKey)
  if (!usageId
    || !usageRowVersion
    || !occurrencePath
    || occurrencePath.at(-1) !== usageId
    || !target.parentRowKey
    || !target.node.parentPartId) {
    return { error: 'That place moved. Refresh and try again.' }
  }

  const parent = nodes.find((node) => rowKeyOf(node) === target.parentRowKey)
  if (!parent || parent.id !== target.node.parentPartId || parent.kind !== 'assembly') {
    return { error: 'That place moved. Refresh and try again.' }
  }

  const lifecycleTarget = {
    partId: target.node.id,
    partName: target.node.name,
    partKind: target.node.kind,
    parentPartId: parent.id,
    parentName: parent.name,
    usageId,
    usageRowVersion,
    occurrencePath,
  }

  switch (action) {
    case 'remove-from-assembly': {
      const otherPlaces = new Set(nodes
        .filter((node) => node.id === target.node.id && node.usageId && node.usageId !== usageId)
        .map((node) => node.usageId)).size
      return { request: { kind: action, target: lifecycleTarget, otherPlaces } }
    }
    case 'move-to-assembly': {
      const definitionById = new Map(definitions.map((definition) => [
        definition.partId,
        definition,
      ]))
      const shallowestOccurrenceByPartId = new Map<string, PartTreeNode>()
      for (const node of nodes) {
        if (node.kind !== 'assembly') continue
        const current = shallowestOccurrenceByPartId.get(node.id)
        if (!current || node.depth < current.depth) {
          shallowestOccurrenceByPartId.set(node.id, node)
        }
      }
      // The master and every component, less the node and everything under
      // it, which the server refuses (R77, R248); the parent it sits in now
      // stays, marked by the dialog. The master first, then by name, each
      // with the components it sits in.
      const nameOf = (partId: string) => definitionById.get(partId)?.name
      const destinations = (destinationCandidatesByDefinitionId[target.node.id] ?? [])
        .filter((candidate) => candidate.eligible)
        .map((candidate) => {
          const definition = definitionById.get(candidate.partId)
          const occurrence = shallowestOccurrenceByPartId.get(candidate.partId)
          const isRoot = occurrence?.depth === 0 && occurrence.parentPartId === null
          const parentNames = [...new Set(nodes
            .filter((node) => node.id === candidate.partId && node.parentPartId)
            .map((node) => nameOf(node.parentPartId!))
            .filter((name): name is string => Boolean(name)))]
          return {
            partId: candidate.partId,
            name: candidate.name,
            parentNames,
            ...(definition?.partNumber ? { partNumber: definition.partNumber } : {}),
            ...(isRoot ? { isRoot: true } : {}),
          }
        })
        .sort((left, right) => (
          Number(Boolean(right.isRoot)) - Number(Boolean(left.isRoot))
          || left.name.localeCompare(right.name, undefined, { numeric: true })
        ))
      return { request: { kind: action, target: lifecycleTarget, destinations } }
    }
  }
}
