import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef } from 'react'

import { issueListCursorRefused } from '@/features/_shared'

import {
  issueListWireFilters,
  type IssueListFilters,
  type IssueListWireFilters,
} from '../issue-detail/issue-list-options'
import type {
  MasterNodeTreeCollaborationReader,
  MasterNodeTreeIssueBucket,
} from '../side-card/issue-collaboration'
import { masterNodeTreeIssuePagesReader } from './issue-pages'
import { masterNodeTreeRevisionCollaborationQueryKey } from './revision-collaboration-query'

/** The explicit wire page used by every MNT Issue-list reader. */
const MASTER_NODE_TREE_ISSUE_PAGE = 50

type ReadIssueBucket = (input: {
  projectId: string
  partId: string
  releaseNodeId: string
  issueBucket: MasterNodeTreeIssueBucket
  pinScope?: 'all' | 'pinned' | 'unpinned'
  cursor?: string | null
  issueLimit?: number
  signal?: AbortSignal
} & IssueListWireFilters) => Promise<MasterNodeTreeCollaborationReader>

/**
 * Whether two list keys read one collection: the same revision prefix and
 * the same pin scope. The bucket (the part after the prefix) and the
 * filters (the one JSON part) may differ.
 */
function sameIssueCollection(
  previous: readonly unknown[],
  next: readonly unknown[],
  prefixLength: number,
): boolean {
  if (previous.length <= prefixLength || next.length <= prefixLength) return false
  for (let index = 0; index < prefixLength; index += 1) {
    if (previous[index] !== next[index]) return false
  }
  const pinScope = (key: readonly unknown[]) => key.slice(prefixLength + 1)
    .find((part) => part === 'pinned' || part === 'unpinned') ?? 'all'
  return pinScope(previous) === pinScope(next)
}

/**
 * One paged Issue bucket, shared by the side card and the stage mirror.
 *
 * Both readers consequently own the same cache entry, cursor recovery and
 * repeated-id fold. A live invalidation re-reads the first page and holds the
 * later pages in place; an explicit page walk or command refresh reads the
 * requested pages from the server.
 *
 * The list's search, Kind, Severity and Sort (LIST-02) are the server's to
 * answer. Like a pin scope, they join the key only when they narrow or order
 * the list, so the default list (and the stage mirror, which reads it) keeps
 * its key. Unlike a pin scope, a change of them holds the last rows on show
 * until the answer lands, as a bucket switch does.
 */
export function useMasterNodeTreeIssuePages({
  projectId,
  partId,
  releaseNodeId,
  issueBucket,
  pinScope = 'all',
  filters,
  readBucket,
  enabled = true,
  walkAll = false,
}: {
  projectId: string
  partId: string
  releaseNodeId: string | null
  issueBucket: MasterNodeTreeIssueBucket
  pinScope?: 'all' | 'pinned' | 'unpinned'
  /** The list's search, filters and Sort; absent or default reads the default list. */
  filters?: IssueListFilters | null
  readBucket?: ReadIssueBucket | null
  enabled?: boolean
  /** The stage has no pager, so it follows every cursor before drawing. */
  walkAll?: boolean
}) {
  const queryClient = useQueryClient()
  const collaborationQueryKey = masterNodeTreeRevisionCollaborationQueryKey(
    projectId,
    partId,
    releaseNodeId ?? 'unavailable',
  )
  const wireFilters = issueListWireFilters(filters)
  // One string for the filters, a part of the key a pin scope can never be.
  const filterKey = wireFilters ? JSON.stringify(wireFilters) : null
  const queryKey = [
    ...collaborationQueryKey,
    issueBucket,
    ...(pinScope === 'all' ? [] : [pinScope]),
    ...(filterKey === null ? [] : [filterKey]),
  ] as const
  const cursorRefused = useRef(false)
  const readingNextPage = useRef(false)
  const readingEveryPage = useRef(false)

  const pages = useInfiniteQuery<MasterNodeTreeCollaborationReader>({
    queryKey,
    enabled: enabled && Boolean(releaseNodeId) && Boolean(readBucket),
    initialPageParam: null,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    queryFn: async ({ pageParam, signal }) => {
      if (!releaseNodeId || !readBucket) {
        throw new Error('A saved revision is required to read issues.')
      }
      const cursor = typeof pageParam === 'string' ? pageParam : null
      if (cursor && !readingNextPage.current && !readingEveryPage.current) {
        const held = queryClient.getQueryData<
          InfiniteData<MasterNodeTreeCollaborationReader, string | null>
        >(queryKey)
        const heldIndex = held?.pageParams.findIndex((param) => param === cursor) ?? -1
        if (held && heldIndex >= 0) return held.pages[heldIndex]
      }
      try {
        return await readBucket({
          projectId,
          partId,
          releaseNodeId,
          issueBucket,
          ...(pinScope === 'all' ? {} : { pinScope }),
          ...wireFilters,
          cursor,
          issueLimit: MASTER_NODE_TREE_ISSUE_PAGE,
          signal,
        })
      } catch (error) {
        if (cursor && issueListCursorRefused(error)) cursorRefused.current = true
        throw error
      }
    },
    // A bucket switch, or a change of search, Kind, Severity or Sort, holds
    // the same revision's rows while its answer loads (CF2): the exact
    // collaboration prefix and the pin scope must still match. A pin scope
    // is another collection, so its rows never stand in.
    placeholderData: (previousData, previousQuery) => releaseNodeId && previousQuery
      && sameIssueCollection(previousQuery.queryKey, queryKey, collaborationQueryKey.length)
      ? previousData : undefined,
    staleTime: 30_000,
  })

  const reader = useMemo(
    () => pages.data ? masterNodeTreeIssuePagesReader(pages.data.pages) : undefined,
    [pages.data],
  )
  const queryKeyRef = useRef<readonly unknown[]>(queryKey)
  useEffect(() => { queryKeyRef.current = queryKey })
  useEffect(() => {
    if (!pages.isError || !cursorRefused.current) return
    cursorRefused.current = false
    void queryClient.resetQueries({ queryKey: queryKeyRef.current, exact: true })
  }, [pages.isError, queryClient])

  const loadMore = useCallback(async () => {
    if (!pages.hasNextPage || pages.isFetchingNextPage) return
    readingNextPage.current = true
    try {
      await pages.fetchNextPage({ cancelRefetch: false })
    } finally {
      readingNextPage.current = false
    }
  }, [pages])

  useEffect(() => {
    if (!walkAll || !enabled || pages.isError
      || !pages.hasNextPage || pages.isFetchingNextPage) return
    void loadMore()
  }, [
    enabled,
    loadMore,
    pages.data?.pages.length,
    pages.hasNextPage,
    pages.isError,
    pages.isFetchingNextPage,
    walkAll,
  ])

  const refetchEveryPage = useCallback(async () => {
    readingEveryPage.current = true
    try {
      return await pages.refetch()
    } finally {
      readingEveryPage.current = false
    }
  }, [pages])

  return {
    pages,
    queryKey,
    reader,
    loadMore,
    refetchEveryPage,
  }
}
