import type { MasterNodeTreeInput, MasterNodeTreeUsage } from '../types'

/** Per parent definition, its child usage ids in the arranged order (01f-order). */
export type MasterNodeTreeChildOrderMap = Readonly<Record<string, readonly string[]>>

/**
 * The order's one toast ("Order changed", "Order reset"): a new change
 * replaces the last one's Undo, and a change the server refuses takes it away.
 */
export const CHILD_ORDER_TOAST_ID = 'mnt-child-order'

function assemblyCompare(left: MasterNodeTreeUsage, right: MasterNodeTreeUsage): number {
  return left.sortOrder - right.sortOrder
    || (left.usageId < right.usageId ? -1 : left.usageId > right.usageId ? 1 : 0)
}

/**
 * The structure with each ordered parent's usages ranked in its shared order
 * (01f-order, 3A): the model, the rail, the canvas, the list node and the
 * default first N all follow it with no other change. Usages a stored order
 * does not name go after it in assembly order; ids it names that are no
 * longer under that parent are dropped. Unordered parents, and the structure
 * itself when nothing is ordered, are returned as they are. Only `sortOrder`
 * is rewritten: usage ids, and so occurrence paths, selection and links, stay.
 */
export function withChildOrder(
  structure: MasterNodeTreeInput,
  orders: MasterNodeTreeChildOrderMap | undefined,
): MasterNodeTreeInput {
  if (!orders) return structure
  const ordered = new Set(Object.keys(orders).filter((parentPartId) => orders[parentPartId]!.length > 0))
  if (ordered.size === 0) return structure
  const siblingsByParent = new Map<string, MasterNodeTreeUsage[]>()
  for (const usage of structure.usages) {
    if (!ordered.has(usage.parentAssemblyPartId)) continue
    const siblings = siblingsByParent.get(usage.parentAssemblyPartId) ?? []
    siblings.push(usage)
    siblingsByParent.set(usage.parentAssemblyPartId, siblings)
  }
  if (siblingsByParent.size === 0) return structure
  const rankByUsageId = new Map<string, number>()
  for (const [parentPartId, siblings] of siblingsByParent) {
    const position = new Map(orders[parentPartId]!.map((usageId, index) => [usageId, index]))
    const inOrder = siblings.filter(({ usageId }) => position.has(usageId))
      .sort((left, right) => position.get(left.usageId)! - position.get(right.usageId)!)
    const after = siblings.filter(({ usageId }) => !position.has(usageId)).sort(assemblyCompare)
    ;[...inOrder, ...after].forEach(({ usageId }, rank) => rankByUsageId.set(usageId, rank))
  }
  return {
    ...structure,
    usages: structure.usages.map((usage) => {
      const rank = rankByUsageId.get(usage.usageId)
      return rank === undefined || rank === usage.sortOrder ? usage : { ...usage, sortOrder: rank }
    }),
  }
}

/**
 * Each usage's place among its siblings in assembly order (the structure's
 * own `sortOrder`, ties by usage id), for the menu's "Assembly order" sort
 * while a shared order is in force.
 */
export function assemblyRanks(structure: MasterNodeTreeInput): ReadonlyMap<string, number> {
  const siblingsByParent = new Map<string, MasterNodeTreeUsage[]>()
  for (const usage of structure.usages) {
    const siblings = siblingsByParent.get(usage.parentAssemblyPartId) ?? []
    siblings.push(usage)
    siblingsByParent.set(usage.parentAssemblyPartId, siblings)
  }
  const ranks = new Map<string, number>()
  for (const siblings of siblingsByParent.values()) {
    siblings.sort(assemblyCompare).forEach(({ usageId }, rank) => ranks.set(usageId, rank))
  }
  return ranks
}
