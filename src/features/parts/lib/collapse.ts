import type { PartTreeNode } from '../types'
import { parentRowKeyOf, rowKeyOf } from '../types'

/**
 * Which rows a set of collapsed Assemblies hides.
 *
 * The server returns the tree flat, depth-first, with a `depth` per row — the
 * panel indents rather than recurses. Collapsing therefore cannot be "don't
 * render this node's children", because the node has no children in hand; it is
 * "drop every row whose chain of parents passes through a collapsed one".
 *
 * Walking parents per row would be quadratic and, worse, wrong at the first
 * gap: a hidden row's own children have to stay hidden even though their direct
 * parent is not itself collapsed. Depth-first order means a single pass works —
 * once a subtree is being skipped, every following row deeper than its root
 * belongs to it.
 *
 * Collapse state is keyed by the occurrence ROW identity (`rowKeyOf`), so
 * folding one occurrence of a reused Assembly must not fold its siblings.
 */
export function visibleTreeNodes(
  nodes: readonly PartTreeNode[],
  collapsedRowKeys: ReadonlySet<string>,
): PartTreeNode[] {
  if (collapsedRowKeys.size === 0) return [...nodes]
  const visible: PartTreeNode[] = []
  // The depth below which rows are being skipped, or null when nothing is.
  let skipBelowDepth: number | null = null
  for (const node of nodes) {
    if (skipBelowDepth !== null && node.depth > skipBelowDepth) continue
    skipBelowDepth = null
    visible.push(node)
    if (collapsedRowKeys.has(rowKeyOf(node))) skipBelowDepth = node.depth
  }
  return visible
}

/**
 * How many direct children each ROW has, over the whole tree the server sent.
 *
 * One walk, three questions that have to agree: whether a row gets a chevron,
 * what its contents count says, and whether Remove may be offered — the backend
 * refuses a delete on an Assembly that still holds children. They were two
 * walks answering the same thing, with the chevron reading one and Remove the
 * other.
 *
 * Deliberately counted over every node rather than the rows currently visible:
 * collapsing a branch hides children without emptying it, and a count that fell
 * to nothing the moment you folded a row would be reporting the fold.
 *
 * Keyed by row identity: a reused Assembly's occurrences each count their own
 * expansion (which is the same number — the definition's children — but the
 * lookup must resolve per row). Legacy rows key by Part ID as before.
 */
export function childCountsByPartId(
  nodes: readonly PartTreeNode[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const node of nodes) {
    const parentKey = parentRowKeyOf(node)
    if (parentKey === null) continue
    counts.set(parentKey, (counts.get(parentKey) ?? 0) + 1)
  }
  return counts
}
