import type {
  MasterNodeTreeViewerOrigin,
  MasterNodeTreeViewerTakeover,
} from '../snapshot-collaboration/types'
import type { MasterNodeTreeWorkspaceLocationLike } from './types'

type ExactFileLocation = Extract<MasterNodeTreeWorkspaceLocationLike, { kind: 'file' }>
type SnapshotLocation = Extract<MasterNodeTreeWorkspaceLocationLike, { kind: 'snapshot' }>

export interface MasterNodeTreeExactFileRouteWitness {
  takeover: MasterNodeTreeViewerTakeover
  parent: SnapshotLocation
  file: ExactFileLocation
}

function occurrence(origin: string | null): { occurrenceOrigin?: string } {
  return origin ? { occurrenceOrigin: origin } : {}
}

export function createMasterNodeTreeExactFileRouteWitness(
  takeover: MasterNodeTreeViewerTakeover,
): MasterNodeTreeExactFileRouteWitness {
  const target = takeover.target
  const routeOrigin = occurrence(takeover.origin.selection.occurrencePath)
  return {
    takeover,
    parent: {
      kind: 'snapshot', partId: target.partId, nodeId: target.nodeId,
      checkinId: target.checkinId, ...routeOrigin,
    },
    file: {
      kind: 'file', partId: target.partId, nodeId: target.nodeId,
      checkinId: target.checkinId, fileId: target.fileId,
      fileVersionId: target.fileVersionId, ...routeOrigin,
    },
  }
}

function sameFile(left: ExactFileLocation, right: ExactFileLocation): boolean {
  return left.partId === right.partId && left.nodeId === right.nodeId
    && left.checkinId === right.checkinId && left.fileId === right.fileId
    && left.fileVersionId === right.fileVersionId
}

export function masterNodeTreeExactFileExit(
  witness: MasterNodeTreeExactFileRouteWitness | null,
  current: ExactFileLocation,
): { kind: 'pop' } | { kind: 'replace'; parent: SnapshotLocation } {
  if (witness && sameFile(witness.file, current)) return { kind: 'pop' }
  return {
    kind: 'replace',
    parent: witness?.parent ?? {
      kind: 'snapshot', partId: current.partId, nodeId: current.nodeId,
      checkinId: current.checkinId, ...occurrence(current.occurrenceOrigin ?? null),
    },
  }
}

export function masterNodeTreeDirectExactFileReturnOrigin(
  current: ExactFileLocation,
): MasterNodeTreeViewerOrigin {
  return {
    selection: {
      partId: current.partId,
      occurrencePath: current.occurrenceOrigin ?? null,
    },
    revision: {
      kind: 'snapshot', nodeId: current.nodeId, checkinId: current.checkinId,
    },
    camera: null,
    region: 'files',
    focusKey: `file:${current.fileId}:${current.fileVersionId}`,
  }
}
