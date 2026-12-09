import type { Part, PartCheckin, PartNode } from '@/features/parts'

export interface ReadyNodeSnapshot {
  status: 'ready'
  source: 'saved' | 'working-copy-base'
  node: PartNode
  checkin: PartCheckin
  selectableCheckins: readonly PartCheckin[]
  canCreateComments: boolean
}

export interface UnavailableNodeSnapshot {
  status: 'unavailable'
  reason: string
}

export type NodeSnapshot = ReadyNodeSnapshot | UnavailableNodeSnapshot

const unavailable = (reason: string): UnavailableNodeSnapshot => ({
  status: 'unavailable',
  reason,
})

function findUniqueCheckin(part: Part, checkinId: string): PartCheckin | null {
  const matches = part.nodes.flatMap((node) => (
    node.checkins.filter((checkin) => checkin.id === checkinId)
  ))
  return matches.length === 1 ? matches[0]! : null
}

function promotedReleaseCheckin(part: Part, release: PartNode): PartCheckin | null {
  if (release.kind !== 'release' || !release.promotedCheckinId) return null
  return findUniqueCheckin(part, release.promotedCheckinId)
}

export function resolveNodeSnapshot(
  part: Part,
  nodeId: string,
  preferredCheckinId?: string | null,
): NodeSnapshot {
  const node = part.nodes.find((candidate) => candidate.id === nodeId)
  if (!node) return unavailable('This version node is no longer available in this Part.')

  if (node.kind === 'release') {
    const checkin = promotedReleaseCheckin(part, node)
    if (!checkin || (preferredCheckinId && preferredCheckinId !== checkin.id)) {
      return unavailable('This Release no longer has a valid saved file set.')
    }
    return {
      status: 'ready',
      source: 'saved',
      node,
      checkin,
      selectableCheckins: [checkin],
      canCreateComments: true,
    }
  }

  const selectableCheckins = [...node.checkins].sort((left, right) => (
    left.seq - right.seq
      || left.checkedInAt.localeCompare(right.checkedInAt)
      || left.id.localeCompare(right.id)
  ))
  if (selectableCheckins.length > 0) {
    const checkin = preferredCheckinId
      ? selectableCheckins.find((candidate) => candidate.id === preferredCheckinId)
      : selectableCheckins.at(-1)
    if (!checkin) return unavailable('This saved revision does not belong to this Change.')
    return {
      status: 'ready',
      source: 'saved',
      node,
      checkin,
      selectableCheckins,
      canCreateComments: true,
    }
  }

  const basedOnRelease = node.basedOnReleaseId
    ? part.nodes.find((candidate) => (
        candidate.id === node.basedOnReleaseId && candidate.kind === 'release'
      ))
    : null
  const checkin = basedOnRelease ? promotedReleaseCheckin(part, basedOnRelease) : null
  if (!checkin || (preferredCheckinId && preferredCheckinId !== checkin.id)) {
    return unavailable('This working copy no longer has a valid based-on Release snapshot.')
  }
  return {
    status: 'ready',
    source: 'working-copy-base',
    node,
    checkin,
    selectableCheckins: [],
    canCreateComments: false,
  }
}
