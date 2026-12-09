import type { PartSummary, PartTreeEdge } from '../types'

export function derivePartTreeEdges(nodes: readonly {
  id: string
  parentId: string | null
  incorporatesNodeId: string | null
  promotedCheckinId?: string | null
  checkins?: readonly { id: string }[]
}[]): PartTreeEdge[] {
  const nodeIdByCheckinId = new Map<string, string>()
  for (const node of nodes) {
    for (const checkin of node.checkins ?? []) {
      nodeIdByCheckinId.set(checkin.id, node.id)
    }
  }
  return nodes.flatMap((node) => {
    const edges: PartTreeEdge[] = []
    const promotedFromNodeId = node.promotedCheckinId
      ? nodeIdByCheckinId.get(node.promotedCheckinId) ?? null
      : null
    if (promotedFromNodeId && promotedFromNodeId !== node.id) {
      edges.push({
        id: `part-promotion:${promotedFromNodeId}:${node.id}`,
        fromNodeId: promotedFromNodeId,
        toNodeId: node.id,
        relation: 'promotion',
      })
    }
    if (node.parentId) {
      edges.push({
        id: `part-parent:${node.parentId}:${node.id}`,
        fromNodeId: node.parentId,
        toNodeId: node.id,
        relation: 'parent',
      })
    }
    if (node.incorporatesNodeId) {
      edges.push({
        id: `part-incorporates:${node.incorporatesNodeId}:${node.id}`,
        fromNodeId: node.incorporatesNodeId,
        toNodeId: node.id,
        relation: 'incorporates',
      })
    }
    return edges
  })
}

export function findPartForFile(
  parts: readonly PartSummary[],
  fileId: string | null | undefined,
): PartSummary | null {
  if (!fileId) return null
  return parts.find((part) => part.members.some((member) => member.fileId === fileId)) ?? null
}
