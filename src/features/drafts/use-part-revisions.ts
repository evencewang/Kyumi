import { useQuery } from '@tanstack/react-query'

import { fetchPartRevisionsRuntime } from './drafts-runtime-client'

/**
 * The node's revisions read (`GET /parts/{id}/revisions`), keyed under the
 * family the freshness hook refetches on `draft.changed.v1`
 * (`['rebuild-windows', project, part]`, R157), so nothing here subscribes on
 * its own. The key is written out rather than imported: the hook that owns it
 * imports the tree.
 */
function partRevisionsKey(projectId: string, partId: string) {
  return ['rebuild-windows', projectId, partId, 'revisions'] as const
}

/** The family every drafts command refreshes: the revisions read and the windows. */
export function partWindowsKey(projectId: string, partId: string) {
  return ['rebuild-windows', projectId, partId] as const
}

export function usePartRevisions(projectId: string | null | undefined, partId: string | null | undefined,
  { read = true }: {
    /** False reads only what the cache holds, as a surface that makes no read of its own. */
    read?: boolean
  } = {}) {
  return useQuery({
    queryKey: partRevisionsKey(projectId ?? '', partId ?? ''),
    queryFn: ({ signal }) => fetchPartRevisionsRuntime(partId!, signal),
    enabled: read && Boolean(projectId && partId),
    // The freshness hook refetches it on every drafts event (R157).
    staleTime: 30_000,
  })
}
