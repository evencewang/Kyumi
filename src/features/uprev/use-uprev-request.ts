import { useQuery } from '@tanstack/react-query'

import { partWindowsKey } from '@/features/drafts'

import { fetchUprevRequestRuntime } from './uprev-runtime-client'

/**
 * One ask with its read-back (`GET /uprev-requests/{id}`), keyed inside the
 * node's windows family, so the freshness hook refetches it on
 * `uprev.changed.v1` and `draft.changed.v1` with the drafts reads (R157).
 */
function uprevRequestKey(projectId: string, partId: string, requestId: string) {
  return [...partWindowsKey(projectId, partId), 'uprev-request', requestId] as const
}

/** The request read's key and fetch, for a door that reads it before a window opens. */
export function uprevRequestQueryOptions(projectId: string, partId: string, requestId: string) {
  return {
    queryKey: uprevRequestKey(projectId, partId, requestId),
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchUprevRequestRuntime(requestId, signal),
    staleTime: 30_000,
  }
}

export function useUprevRequest(
  projectId: string | null | undefined,
  partId: string | null | undefined,
  requestId: string | null | undefined,
) {
  return useQuery({
    ...uprevRequestQueryOptions(projectId ?? '', partId ?? '', requestId ?? ''),
    enabled: Boolean(projectId && partId && requestId),
  })
}
