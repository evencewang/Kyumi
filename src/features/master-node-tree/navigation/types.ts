import type { MasterNodeTreeSnapshotTarget } from '../snapshot-collaboration/types'
import type {
  MasterNodeTreePartAggregate,
  MasterNodeTreeResolvedRevision,
  MasterNodeTreeRevisionRoute,
} from '../side-card/types'

export type MasterNodeTreeWorkspaceLocationLike =
  | {
      kind: 'parts'
      selectedPartId?: string
      selectedOccurrence?: string
    }
  | { kind: 'part'; partId: string; occurrenceOrigin?: string }
  | {
      kind: 'node'
      partId: string
      nodeId: string
      occurrenceOrigin?: string
    }
  | {
      kind: 'snapshot'
      partId: string
      nodeId: string
      checkinId: string
      occurrenceOrigin?: string
    }
  | {
      kind: 'file'
      partId: string
      nodeId: string
      checkinId: string
      fileId: string
      fileVersionId: string
      occurrenceOrigin?: string
    }
  | { kind: 'project-file'; fileId: string; fileVersionId: string }
  | { kind: 'project-comments' }

export interface MasterNodeTreeBrowseRouteContext {
  selection: {
    partId: string | null
    occurrencePath: string | null
  }
  revision: MasterNodeTreeRevisionRoute
}

export interface MasterNodeTreeExactFileRouteContext {
  selection: {
    partId: string
    occurrencePath: string | null
  }
  revision: {
    kind: 'snapshot'
    nodeId: string
    checkinId: string
  }
}

export interface MasterNodeTreeExactFileDestination {
  kind: 'exact-file'
  context: MasterNodeTreeExactFileRouteContext
  fileId: string
  fileVersionId: string
}

export type MasterNodeTreeWorkspaceDestination =
  | { kind: 'browse'; context: MasterNodeTreeBrowseRouteContext }
  | MasterNodeTreeExactFileDestination
  | { kind: 'project-file'; fileId: string; fileVersionId: string }
  | { kind: 'project-comments' }

export type MasterNodeTreeExactFileParent =
  | { kind: 'parts' }
  | {
      kind: 'node'
      partId: string
      nodeId: string
      occurrenceOrigin?: string
    }
  | {
      kind: 'snapshot'
      partId: string
      nodeId: string
      checkinId: string
      occurrenceOrigin?: string
      region: 'files'
    }

type ReadyNodeSnapshot = Omit<
  Extract<MasterNodeTreeResolvedRevision, { status: 'ready' }>,
  'isCurrent'
>

export type MasterNodeTreeNodeSnapshot =
  | ReadyNodeSnapshot
  | Extract<MasterNodeTreeResolvedRevision, { status: 'unavailable' }>

export interface ResolveMasterNodeTreeExactFileDestinationInput<
  TPart extends MasterNodeTreePartAggregate,
> {
  destination: MasterNodeTreeExactFileDestination
  partRead: {
    status: 'pending' | 'success' | 'error'
    part: TPart | null
  }
  resolveNodeSnapshot: (
    part: TPart,
    nodeId: string,
    preferredCheckinId?: string | null,
  ) => MasterNodeTreeNodeSnapshot
  writeAccess: MasterNodeTreeSnapshotTarget['writeAccess']
}

export type MasterNodeTreeExactFileResolution =
  | { status: 'pending' }
  | { status: 'error'; reason: string }
  | {
      status: 'ready'
      target: MasterNodeTreeSnapshotTarget
      parent: Extract<MasterNodeTreeExactFileParent, { kind: 'snapshot' }>
    }
  | {
      status: 'unavailable'
      reason: string
      parent: MasterNodeTreeExactFileParent
    }
