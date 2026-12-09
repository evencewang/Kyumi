import { childCountsByPartId, visibleTreeNodes } from './collapse'
import type { PartTreeNode } from '../types'
import { parentRowKeyOf, rowKeyOf } from '../types'

function rowsWithLineage(nodes: readonly PartTreeNode[]): Array<{
  node: PartTreeNode
  pathLast: readonly boolean[]
}> {
  const isLastChild: boolean[] = new Array(nodes.length)
  const seenParents = new Set<string | null>()
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const parent = parentRowKeyOf(nodes[index])
    isLastChild[index] = !seenParents.has(parent)
    seenParents.add(parent)
  }

  const lineage: boolean[] = []
  return nodes.map((node, index) => {
    lineage.length = node.depth
    lineage[node.depth] = isLastChild[index]
    return { node, pathLast: [...lineage] }
  })
}

/**
 * One occurrence-aware row projected from the authorized Product Structure.
 * The row identity is retained as the compatibility input for existing
 * structure-action controllers while MNT owns the visible hierarchy.
 */
/**
 * The DOM id of a containment-tree row, derived from the ROW identity.
 *
 * The workspace remembers it as the focus origin when a row opens its Versions,
 * so Back lands on the row you left from rather than on the pane's heading. It
 * belonged to the flat Parts list this pane replaced; written here so the two
 * ends of that handshake cannot drift apart into a `getElementById` that
 * quietly returns null.
 *
 * Each occurrence of a reused Part gets its own id (the serialized path is
 * DOM-id-safe by construction).
 */
export function partTreeRowId(rowKey: string) {
  return `workspace-part-${rowKey}`
}

export interface PartTreeRowModel {
  node: PartTreeNode
  /** THE unique occurrence-row identity. */
  rowKey: string
  /** Parent row's identity; null only on the root. */
  parentRowKey: string | null
  /** Which ancestor branches are still open at this row. */
  pathLast: readonly boolean[]
  /**
   * Direct children in the tree the server sent, **including** any a collapsed
   * branch is currently hiding. A count that fell to nothing when you folded a
   * row would be reporting the fold.
   */
  childCount: number
  /** 1-based position among this row's siblings, for `aria-posinset`. */
  posInSet: number
  /** How many siblings this row has, for `aria-setsize`. */
  setSize: number
}

/**
 * The visible rows, in render order.
 *
 * `setSize`/`posInSet` count *visible* siblings, which is the same as all of
 * them: collapsing removes a subtree whole, so a row is either on screen with
 * every sibling beside it or not on screen at all. What the server's own
 * visibility filter withheld stays withheld — the numbers only ever describe
 * rows this person could reach.
 *
 * Sibling grouping runs on ROW parentage: two occurrences of one reused
 * Assembly each count their own children as a separate sibling set, which is
 * what a screen reader must announce.
 */
export function partTreeRows(
  nodes: readonly PartTreeNode[],
  collapsedRowKeys: ReadonlySet<string>,
): PartTreeRowModel[] {
  const childCounts = childCountsByPartId(nodes)
  const rows = rowsWithLineage(visibleTreeNodes(nodes, collapsedRowKeys))

  const siblingTotals = new Map<string | null, number>()
  for (const row of rows) {
    const parent = parentRowKeyOf(row.node)
    siblingTotals.set(parent, (siblingTotals.get(parent) ?? 0) + 1)
  }

  const siblingSeen = new Map<string | null, number>()
  return rows.map((row) => {
    const parent = parentRowKeyOf(row.node)
    const posInSet = (siblingSeen.get(parent) ?? 0) + 1
    siblingSeen.set(parent, posInSet)
    return {
      node: row.node,
      rowKey: rowKeyOf(row.node),
      parentRowKey: parent,
      pathLast: row.pathLast,
      childCount: childCounts.get(rowKeyOf(row.node)) ?? 0,
      posInSet,
      setSize: siblingTotals.get(parent) ?? 1,
    }
  })
}
