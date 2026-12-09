import type { PartCheckin, PartNode } from '../types'

export type PartNodeVisualStatus =
  | 'in_work'
  | 'in_review'
  | 'released'
  | 'merged'
  | 'abandoned'
  | 'obsolete'

const TERMINAL_CHANGE_STATES = new Set([
  'request_rejected',
  'withdrawn',
  'abandoned',
  'superseded',
])

export function partNodeVisualStatus(node: PartNode): PartNodeVisualStatus {
  if (node.kind === 'release') {
    return node.state === 'current' ? 'released' : 'obsolete'
  }
  if (node.state === 'in_review') return 'in_review'
  if (node.state === 'approved') return 'released'
  if (node.state === 'released') return 'merged'
  if (TERMINAL_CHANGE_STATES.has(node.state)) return 'abandoned'
  return 'in_work'
}

export function latestPartCheckin(node: PartNode): PartCheckin | null {
  return node.checkins.reduce<PartCheckin | null>(
    (latest, checkin) => (!latest || checkin.seq > latest.seq ? checkin : latest),
    null,
  )
}

export function indexedPartCheckins(nodes: readonly PartNode[]): Map<string, PartCheckin> {
  return new Map(nodes.flatMap((node) => node.checkins.map((checkin) => [checkin.id, checkin])))
}
