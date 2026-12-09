import { parseOccurrencePath } from '@/features/_shared'
import type { MasterNodeTreeDefinition, MasterNodeTreeUsage } from '../../types'

/** The exact selected usage's quantity and parent context. */
export interface MasterNodeTreePlacementCount {
  count: number
  parentName: string
}

export function masterNodeTreePlacementCounts(
  usages: readonly MasterNodeTreeUsage[],
  definitions: readonly MasterNodeTreeDefinition[],
  rootPartId: string,
  masterName: string,
  selectedPartId: string | null,
  selectedOccurrencePath: string | null,
): ReadonlyMap<string, MasterNodeTreePlacementCount> {
  const path = selectedOccurrencePath && parseOccurrencePath(selectedOccurrencePath)
  if (!path?.length || !selectedPartId) return new Map()
  let parentPartId = rootPartId
  let selected: MasterNodeTreeUsage | undefined
  for (const usageId of path) {
    selected = usages.find((usage) => usage.usageId === usageId && usage.parentAssemblyPartId === parentPartId)
    if (!selected) return new Map()
    parentPartId = selected.childPartId
  }
  if (!selected || selected.childPartId !== selectedPartId || selected.quantity <= 1) return new Map()
  const parentName = selected.parentAssemblyPartId === rootPartId
    ? masterName
    : definitions.find((definition) => definition.partId === selected.parentAssemblyPartId)?.name
  return parentName ? new Map([[selectedPartId, { count: selected.quantity, parentName }]]) : new Map()
}

export function masterNodeTreePlacementLabel(
  placement: MasterNodeTreePlacementCount,
): string {
  return `Quantity ${placement.count} under ${placement.parentName}`
}
