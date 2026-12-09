import type { PartTreeNode } from '../types'
import { parentRowKeyOf, rowKeyOf } from '../types'
import { placementDetailsLabel } from './placement-display'

export type FindAnotherUseNode = Pick<
  PartTreeNode,
  | 'id'
  | 'name'
  | 'rowKey'
  | 'parentPartId'
  | 'parentRowKey'
  | 'occurrenceName'
  | 'referenceDesignator'
>

export interface FindAnotherUseOption {
  occurrenceKey: string
  partId: string
  pathLabel: string
  placementLabel: string | null
  referenceDesignator: string | null
}

export interface FindAnotherUseProjection {
  options: FindAnotherUseOption[]
  unresolvedOccurrenceKeys: string[]
}

function segmentLabel(node: FindAnotherUseNode) {
  const placement = placementDetailsLabel(node)
  return placement ? `${node.name} · ${placement}` : node.name
}

/** Projects only exact authorized rows. Missing paths stay explicit so a stale
 * tree cannot silently substitute a sibling occurrence. */
export function findAnotherUseOptions(
  nodes: readonly FindAnotherUseNode[],
  occurrenceKeys: readonly string[],
): FindAnotherUseProjection {
  const byRowKey = new Map(nodes.map((node) => [rowKeyOf(node), node]))
  const options: FindAnotherUseOption[] = []
  const unresolvedOccurrenceKeys: string[] = []
  const seen = new Set<string>()

  for (const occurrenceKey of occurrenceKeys) {
    if (seen.has(occurrenceKey)) continue
    seen.add(occurrenceKey)
    const target = byRowKey.get(occurrenceKey)
    if (!target) {
      unresolvedOccurrenceKeys.push(occurrenceKey)
      continue
    }

    const path: string[] = []
    const visited = new Set<string>()
    let current: FindAnotherUseNode | undefined = target
    let complete = true
    while (current) {
      const currentKey = rowKeyOf(current)
      if (visited.has(currentKey)) {
        complete = false
        break
      }
      visited.add(currentKey)
      path.unshift(segmentLabel(current))
      const parentKey = parentRowKeyOf(current)
      if (parentKey === null) break
      current = byRowKey.get(parentKey)
      if (!current) complete = false
    }
    if (!complete) {
      unresolvedOccurrenceKeys.push(occurrenceKey)
      continue
    }
    options.push({
      occurrenceKey,
      partId: target.id,
      pathLabel: path.join(' / '),
      placementLabel: target.occurrenceName?.trim() || null,
      referenceDesignator: target.referenceDesignator?.trim() || null,
    })
  }

  return { options, unresolvedOccurrenceKeys }
}
