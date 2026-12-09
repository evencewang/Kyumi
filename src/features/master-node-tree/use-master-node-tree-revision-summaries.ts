import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { notifyManager, useQuery, useQueryClient } from '@tanstack/react-query'

import { fetchRevisionSummaries } from '@/features/_shared'

import {
  chunkMasterNodeTreeRevisionSummaryTargets,
  mapMasterNodeTreeRevisionSummariesByTarget,
  masterNodeTreeRevisionSummaryTargetId,
  masterNodeTreeRevisionSummariesKeyPrefix,
  masterNodeTreeRevisionSummariesQueryKey,
  masterNodeTreeRevisionSummariesSnapshot,
  MASTER_NODE_TREE_REVISION_SUMMARIES_STALE_TIME_MS,
  type MasterNodeTreeRevisionSummariesByTarget,
  type MasterNodeTreeRevisionSummariesIdentity,
  type MasterNodeTreeRevisionSummary,
  type MasterNodeTreeRevisionSummaryTarget,
} from './lib/revision-summary-query'

/**
 * One batch transport for revision summaries. The default binding is the
 * read-only `fetchRevisionSummaries` adapter in the shared collaboration
 * transport, typed off the generated OpenAPI schema; its camelCase result
 * is structurally compatible with the master-node-tree summary domain.
 */
export type MasterNodeTreeRevisionSummariesFetcher = (input: {
  projectId: string
  targets: readonly MasterNodeTreeRevisionSummaryTarget[]
  signal?: AbortSignal
}) => Promise<readonly MasterNodeTreeRevisionSummary[]>

const EMPTY_SUMMARIES: MasterNodeTreeRevisionSummariesByTarget = new Map()

/**
 * The one batch pipeline both revision-summary call paths share: canonical
 * (sorted, deduplicated) targets, one fetcher call per <=100-target chunk in
 * chunk order under `Promise.all` (concurrent, all-or-error), flattened and
 * keyed by target id. No default fetcher — each caller passes its own binding
 * (the hook its injected fetcher, the Boundary the shared transport), and the
 * caller's AbortSignal is forwarded unchanged.
 */
export async function fetchMasterNodeTreeRevisionSummariesByTarget({
  projectId,
  targets,
  fetcher,
  signal,
}: {
  projectId: string
  targets: readonly MasterNodeTreeRevisionSummaryTarget[]
  fetcher: MasterNodeTreeRevisionSummariesFetcher
  signal?: AbortSignal
}): Promise<MasterNodeTreeRevisionSummariesByTarget> {
  const chunks = chunkMasterNodeTreeRevisionSummaryTargets(targets)
  const pages = await Promise.all(chunks.map((chunk) => fetcher({
    projectId,
    targets: chunk,
    signal,
  })))
  return mapMasterNodeTreeRevisionSummariesByTarget(pages.flat())
}

/**
 * Loads the authoritative revision summaries for one exact target set as a
 * single TanStack Query entry: canonical (sorted, deduplicated) targets, one
 * request per <=100-target chunk, 30s staleTime. The query key embeds the
 * organization, user, and access context plus the canonical target ids, so
 * visibility contexts never share entries. Failures surface as query errors
 * — never as zero counts.
 */
export function useMasterNodeTreeRevisionSummaries({
  projectId,
  organizationId,
  userId,
  accessContext,
  targets,
  fetcher = fetchRevisionSummaries,
}: {
  projectId: string | undefined
  organizationId: string | undefined
  userId: string | undefined
  accessContext: string
  targets: readonly MasterNodeTreeRevisionSummaryTarget[]
  fetcher?: MasterNodeTreeRevisionSummariesFetcher
}): {
  status: 'pending' | 'error' | 'success'
  isPending: boolean
  error: unknown
  summariesByTarget: MasterNodeTreeRevisionSummariesByTarget
  summaryFor: (target: MasterNodeTreeRevisionSummaryTarget) => MasterNodeTreeRevisionSummary | undefined
} {
  const queryClient = useQueryClient()
  const identity: MasterNodeTreeRevisionSummariesIdentity = useMemo(
    () => ({ projectId: projectId ?? '', organizationId, userId, accessContext }),
    [projectId, organizationId, userId, accessContext],
  )
  const enabled = Boolean(projectId && organizationId && userId)
    && targets.length > 0

  const query = useQuery({
    queryKey: masterNodeTreeRevisionSummariesQueryKey(identity, targets),
    enabled,
    staleTime: MASTER_NODE_TREE_REVISION_SUMMARIES_STALE_TIME_MS,
    queryFn: ({ signal }) => fetchMasterNodeTreeRevisionSummariesByTarget({
      projectId: projectId!,
      targets,
      fetcher,
      signal,
    }),
  })

  // Re-read the identity's cached union whenever a summary entry under this
  // exact identity changes, so a consumer opened before another entry landed
  // (hopper open before the stage batch resolved) still sees fresh unions.
  // The snapshot is the memoized union Map itself — the lib guarantees a
  // stable identity per cache version — so React's external-store
  // subscription drives the re-render and no signal memo is needed.
  const cachedUnion = useSyncExternalStore(
    useCallback((onStoreChange: () => void) => {
      // Mirror the library's own hooks (useBaseQuery): route notifications
      // through notifyManager.batchCalls so a cache event fired during
      // another component's render — observer setOptions, query build —
      // schedules the update instead of setting state mid-render.
      const notify = notifyManager.batchCalls(onStoreChange)
      const prefix = masterNodeTreeRevisionSummariesKeyPrefix(identity)
      const cache = queryClient.getQueryCache()
      return cache.subscribe((event) => {
        if (event.query.queryKey.length >= prefix.length
          && prefix.every((element, index) => event.query.queryKey[index] === element)) {
          notify()
        }
      })
    }, [identity, queryClient]),
    useCallback(() => masterNodeTreeRevisionSummariesSnapshot(queryClient, identity), [
      queryClient,
      identity,
    ]),
    useCallback(() => masterNodeTreeRevisionSummariesSnapshot(queryClient, identity), [
      queryClient,
      identity,
    ]),
  )

  const summaryFor = useCallback(
    (target: MasterNodeTreeRevisionSummaryTarget) => (
      cachedUnion.get(masterNodeTreeRevisionSummaryTargetId(target))
    ),
    [cachedUnion],
  )

  // A denied refetch leaves TanStack's retained data in query.data; the hook
  // must not present it (a failed summary is an honest absence, never zeros
  // and never the pre-failure aggregate).
  const summariesByTarget = query.status === 'error'
    ? EMPTY_SUMMARIES
    : query.data ?? EMPTY_SUMMARIES

  return {
    status: query.status,
    isPending: query.isPending,
    error: query.error,
    summariesByTarget,
    summaryFor,
  }
}
