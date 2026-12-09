/**
 * Where a version history branches — asked once, drawn along two axes.
 *
 * Three surfaces render a version history and they disagree about which way
 * time runs: the Versions rail puts one *revision* per row flowing down and
 * packs parallel branches into columns; the Product Tree's right pane puts one
 * *Part* per row with its revisions flowing across and stacks branches upward;
 * the React Flow canvas lays the same graph out freely. Three renderers is
 * correct — their axes genuinely differ. Three copies of "which node sits on
 * which branch" would not be: it is a question about the *data*, and the answer
 * has to be the same one whichever way it is later drawn.
 *
 * So this module answers it, and only it. It emits abstract slots — a lane
 * index per node, and connectors between lanes — and says nothing about pixels,
 * orientation, or what a lane looks like. Everything here is deliberately
 * generic over the node type: the kernel may not import a feature, and both
 * callers have their own node shape (`VersionNode`, `PartNode`) for reasons
 * that have nothing to do with lanes.
 *
 * If you find yourself adding a branch here to serve one renderer, that branch
 * belongs in the renderer.
 */

export type LineageRelation = 'parent' | 'incorporates' | 'promotion'

/** The minimum an edge has to say for lane packing to work. */
export interface LineageEdge {
  fromNodeId: string
  toNodeId: string
  relation: LineageRelation
}

/** The minimum a node has to say to be ordered. */
export interface LineageOrderableNode {
  id: string
  parentId: string | null
  createdAt: string
}

export interface LineageConnector {
  kind: 'enter' | 'exit'
  fromLane: number
  toLane: number
  dashed: boolean
}

export interface LineagePassThrough {
  lane: number
  dashed: boolean
}

export interface LineageLaneRow<TNode> {
  node: TNode
  lane: number
  connectors: LineageConnector[]
  passThrough: LineagePassThrough[]
}

export interface LineageLaneLayout<TNode> {
  rows: Array<LineageLaneRow<TNode>>
  laneCount: number
}

/**
 * States that end a Change without releasing it. A branch in one of them is
 * drawn dashed wherever it is drawn, which is why the set lives here rather
 * than in whichever feature happened to need it first.
 */
const ARCHIVED_CHANGE_STATES: ReadonlySet<string> = new Set([
  'request_rejected',
  'withdrawn',
  'abandoned',
  'superseded',
])

/** A Change that ended without releasing. Releases are never archived. */
export function isArchivedLineageNode(node: {
  kind: string
  state: string
  archivedAt: string | null
}): boolean {
  return node.kind === 'change'
    && (node.archivedAt !== null || ARCHIVED_CHANGE_STATES.has(node.state))
}

interface LaneState {
  expectId: string
  dashed: boolean
}

const PARENT_EDGE_PRIORITY: Record<LineageRelation, number> = {
  parent: 0,
  incorporates: 1,
  promotion: 2,
}

function firstFreeLane(lanes: Array<LaneState | null>): number {
  const free = lanes.findIndex((lane) => lane === null)
  if (free !== -1) return free
  lanes.push(null)
  return lanes.length - 1
}

/**
 * Topological newest-first order. Structural children come before their parent,
 * so lanes travel from a node toward its ancestry — which is downward on the
 * rail and leftward in the Product Tree's lanes, but is one order either way.
 */
export function lineageOrder<TNode extends LineageOrderableNode>(
  nodes: readonly TNode[],
): TNode[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const childrenByParent = new Map<string, TNode[]>()
  const incoming = new Map<string, number>()

  for (const node of nodes) {
    const hasKnownParent = node.parentId !== null && nodeById.has(node.parentId)
    incoming.set(node.id, hasKnownParent ? 1 : 0)
    if (hasKnownParent) {
      const siblings = childrenByParent.get(node.parentId!) ?? []
      siblings.push(node)
      childrenByParent.set(node.parentId!, siblings)
    }
  }

  const queue = nodes
    .filter((node) => incoming.get(node.id) === 0)
    .sort((left, right) => (
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
    ))
  const oldestFirst: TNode[] = []

  while (queue.length > 0) {
    const node = queue.shift()!
    oldestFirst.push(node)
    const children = (childrenByParent.get(node.id) ?? [])
      .sort((left, right) => (
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
      ))
    for (const child of children) {
      incoming.set(child.id, 0)
      queue.push(child)
    }
  }

  // The database rejects cycles, but a malformed projection must not hide rows.
  const placedIds = new Set(oldestFirst.map((node) => node.id))
  for (const node of nodes) {
    if (!placedIds.has(node.id)) oldestFirst.push(node)
  }

  return oldestFirst.reverse()
}

/**
 * Git-style lane packing over `lineageOrder`'d nodes. Structural ancestry keeps
 * the trunk in one lane; an incorporation or promoted check-in opens the second
 * parent lane that rejoins the Change a Release came from.
 *
 * `isArchived` is injected rather than read off the node, because "archived"
 * is a *product* judgement about a node's state and the kernel is not where
 * that vocabulary lives. `isArchivedLineageNode` above is the shared answer for
 * anything shaped like our nodes; a caller may pass its own.
 */
export function layoutLineageLanes<TNode extends { id: string }>(
  orderedNodes: readonly TNode[],
  edges: readonly LineageEdge[],
  isArchived: (node: TNode) => boolean,
): LineageLaneLayout<TNode> {
  const nodeById = new Map(orderedNodes.map((node) => [node.id, node]))
  const parentEdgesByChild = new Map<string, LineageEdge[]>()
  for (const edge of edges) {
    if (!nodeById.has(edge.fromNodeId) || !nodeById.has(edge.toNodeId)) continue
    const parentEdges = parentEdgesByChild.get(edge.toNodeId) ?? []
    parentEdges.push(edge)
    parentEdgesByChild.set(edge.toNodeId, parentEdges)
  }
  for (const [childId, parentEdges] of parentEdgesByChild) {
    const seenParents = new Set<string>()
    parentEdgesByChild.set(
      childId,
      parentEdges
        .sort((left, right) => (
          PARENT_EDGE_PRIORITY[left.relation] - PARENT_EDGE_PRIORITY[right.relation]
          || left.fromNodeId.localeCompare(right.fromNodeId)
        ))
        .filter((edge) => {
          if (seenParents.has(edge.fromNodeId)) return false
          seenParents.add(edge.fromNodeId)
          return true
        }),
    )
  }

  const lanes: Array<LaneState | null> = []
  const rows: Array<LineageLaneRow<TNode>> = []
  let laneCount = 1

  for (const node of orderedNodes) {
    const connectors: LineageConnector[] = []
    const waiting: number[] = []
    lanes.forEach((state, lane) => {
      if (state?.expectId === node.id) waiting.push(lane)
    })

    const passThrough: LineagePassThrough[] = []
    lanes.forEach((state, lane) => {
      if (state && state.expectId !== node.id) {
        passThrough.push({ lane, dashed: state.dashed })
      }
    })

    const lane = waiting.length > 0 ? Math.min(...waiting) : firstFreeLane(lanes)
    for (const waitingLane of waiting) {
      connectors.push({
        kind: 'enter',
        fromLane: waitingLane,
        toLane: lane,
        dashed: lanes[waitingLane]!.dashed,
      })
      lanes[waitingLane] = null
    }

    const parentEdges = parentEdgesByChild.get(node.id) ?? []
    parentEdges.forEach((parentEdge, index) => {
      const parent = nodeById.get(parentEdge.fromNodeId)!
      const dashed = isArchived(node) || isArchived(parent)
      const existing = lanes.findIndex((state) => state?.expectId === parent.id)
      if (existing !== -1) {
        connectors.push({ kind: 'exit', fromLane: lane, toLane: existing, dashed })
      } else if (index === 0 && lanes[lane] === null) {
        lanes[lane] = { expectId: parent.id, dashed }
        connectors.push({ kind: 'exit', fromLane: lane, toLane: lane, dashed })
      } else {
        const next = firstFreeLane(lanes)
        lanes[next] = { expectId: parent.id, dashed }
        connectors.push({ kind: 'exit', fromLane: lane, toLane: next, dashed })
      }
    })

    const columnsUsed = [
      lane,
      ...connectors.map((connector) => Math.max(connector.fromLane, connector.toLane)),
      ...passThrough.map((pass) => pass.lane),
    ]
    laneCount = Math.max(laneCount, Math.max(...columnsUsed) + 1)
    rows.push({ node, lane, connectors, passThrough })
  }

  return { rows, laneCount }
}
