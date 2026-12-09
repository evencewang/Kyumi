import { useQuery } from '@tanstack/react-query'

import { fetchDraftRuntime } from './drafts-runtime-client'
import { partWindowsKey } from './use-part-revisions'

/**
 * The draft a node shows (`GET /drafts/{id}`), keyed inside the node's
 * windows family, so every drafts event and every draft file write refetches
 * it with the revisions read (R157).
 */
function draftKey(projectId: string, partId: string, draftId: string) {
  return [...partWindowsKey(projectId, partId), 'draft', draftId] as const
}

/** The draft read's key and fetch, for a door that reads it before a window opens. */
export function draftQueryOptions(projectId: string, partId: string, draftId: string) {
  return {
    queryKey: draftKey(projectId, partId, draftId),
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchDraftRuntime(draftId, signal),
    staleTime: 30_000,
  }
}

export function useDraft(
  projectId: string | null | undefined,
  partId: string | null | undefined,
  draftId: string | null | undefined,
) {
  return useQuery({
    ...draftQueryOptions(projectId ?? '', partId ?? '', draftId ?? ''),
    enabled: Boolean(projectId && partId && draftId),
  })
}
