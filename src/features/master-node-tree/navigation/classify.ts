import type {
  MasterNodeTreeBrowseRouteContext,
  MasterNodeTreeWorkspaceDestination,
  MasterNodeTreeWorkspaceLocationLike,
} from './types'

function occurrencePath(location: { occurrenceOrigin?: string }): string | null {
  return location.occurrenceOrigin ?? null
}

function browseContext(
  location: Exclude<
    MasterNodeTreeWorkspaceLocationLike,
    { kind: 'file' | 'project-file' | 'project-comments' }
  >,
): MasterNodeTreeBrowseRouteContext {
  switch (location.kind) {
    case 'parts':
      return {
        selection: {
          partId: location.selectedPartId ?? null,
          occurrencePath: location.selectedOccurrence ?? null,
        },
        revision: { kind: 'current' },
      }
    case 'part':
      return {
        selection: {
          partId: location.partId,
          occurrencePath: occurrencePath(location),
        },
        revision: { kind: 'current' },
      }
    case 'node':
      return {
        selection: {
          partId: location.partId,
          occurrencePath: occurrencePath(location),
        },
        revision: { kind: 'node', nodeId: location.nodeId },
      }
    case 'snapshot':
      return {
        selection: {
          partId: location.partId,
          occurrencePath: occurrencePath(location),
        },
        revision: {
          kind: 'snapshot',
          nodeId: location.nodeId,
          checkinId: location.checkinId,
        },
      }
  }
}

export function classifyMasterNodeTreeWorkspaceDestination(
  location: MasterNodeTreeWorkspaceLocationLike,
): MasterNodeTreeWorkspaceDestination {
  if (location.kind === 'project-file') {
    return {
      kind: 'project-file',
      fileId: location.fileId,
      fileVersionId: location.fileVersionId,
    }
  }
  if (location.kind === 'project-comments') return { kind: 'project-comments' }
  if (location.kind === 'file') {
    return {
      kind: 'exact-file',
      context: {
        selection: {
          partId: location.partId,
          occurrencePath: occurrencePath(location),
        },
        revision: {
          kind: 'snapshot',
          nodeId: location.nodeId,
          checkinId: location.checkinId,
        },
      },
      fileId: location.fileId,
      fileVersionId: location.fileVersionId,
    }
  }
  return { kind: 'browse', context: browseContext(location) }
}
