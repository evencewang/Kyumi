import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'

import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { rebuildInboxKey } from '@/hooks/use-rebuild-freshness'

import { fetchInboxPageRuntime, InboxRuntimeError } from './inbox-runtime-client'
import { inboxItems, withFirstPageOnly } from './lib/inbox-cache'
import type { InboxFilter, InboxPage } from './types'
import { inboxCountKey, useInboxCount } from './use-inbox-count'

/**
 * The Inbox list (OpenSpec activity-inbox D8). Its read state, which shows
 * itself on these lists before the server answers, is
 * `useInboxReadState`'s.
 *
 * The list is keyed inside the signed-in person's Inbox family, beside the
 * badge's count, so the freshness hook's `inbox.changed.v1` branch refetches
 * both, and under the active organisation, so a switch reads again. Each
 * filter is its own list. The list subscribes to nothing of its own and
 * never polls; it reads again when the page mounts.
 *
 * Every read names the organisation of its key, so one still out after a
 * switch is refused by the transport rather than answered by the
 * organisation active by then.
 */

/** One filter's list as the cache holds it, page by page. */
export type InboxListData = InfiniteData<InboxPage, string | null>

export function inboxListKey(userId: string, organizationId: string, filter: InboxFilter) {
  return [...rebuildInboxKey(userId), organizationId, filter] as const
}

/**
 * One filter's list of the caller's items in the active organisation, newest
 * first, page by page. The first page's unread count, read in the same
 * snapshot as its items, is written into the badge's count.
 *
 * `newestShownId` is the newest item the list shows: the bound a
 * mark-all-read sends, so an item that arrives meanwhile stays unread.
 *
 * A next page whose cursor the server refuses starts the list again from the
 * top, with nothing said; any other failed next page leaves the cursor where
 * it is, so the same "Show more" retries.
 */
export function useInbox(filter: InboxFilter) {
  const { user } = useAuth()
  const organization = useOptionalOrganization()
  const queryClient = useQueryClient()
  const userId = user?.id ?? ''
  const organizationId = organization?.activeOrganization?.id ?? ''
  const query = useInfiniteQuery({
    queryKey: inboxListKey(userId, organizationId, filter),
    queryFn: async ({ pageParam, signal }) => {
      const page = await fetchInboxPageRuntime(organizationId, filter, pageParam, signal)
      if (pageParam === null) {
        queryClient.setQueryData(inboxCountKey(userId, organizationId), page.unreadCount)
      }
      return page
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(userId) && Boolean(organizationId),
    staleTime: 0,
  })
  const count = useInboxCount()
  const items = useMemo(() => inboxItems(query.data), [query.data])

  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query
  const loadMore = useCallback(async () => {
    if (!hasNextPage || isFetchingNextPage) return
    // The list the cursor belongs to, even if the person or organisation
    // changes while the page is out.
    const queryKey = inboxListKey(userId, organizationId, filter)
    const result = await fetchNextPage({ cancelRefetch: false })
    if (!result.isFetchNextPageError) return
    if (!(result.error instanceof InboxRuntimeError) || result.error.code !== 'validation_error') return
    queryClient.setQueryData<InboxListData>(queryKey, (data) => (data ? withFirstPageOnly(data) : data))
    await queryClient.refetchQueries({ queryKey, exact: true, type: 'active' })
  }, [fetchNextPage, filter, hasNextPage, isFetchingNextPage, organizationId, queryClient, userId])

  // React Query clears the error the moment a retry starts, so a list with
  // nothing to show would fall back to its skeleton under the button just
  // pressed. The failure stands while the retry runs (the Queue's latch).
  const [retrying, setRetrying] = useState(false)
  const retry = useCallback(async () => {
    setRetrying(true)
    try {
      // The whole family, so the rail's badge comes back with the list.
      await queryClient.invalidateQueries({ queryKey: rebuildInboxKey(userId) })
    } finally {
      setRetrying(false)
    }
  }, [queryClient, userId])

  const failed = query.isError && !query.isFetchNextPageError
  return {
    items,
    /** The badge's count, which the read-state changes move before the server answers. */
    unreadCount: count.data ?? null,
    newestShownId: items[0]?.id ?? null,
    hasMore: hasNextPage,
    loadMore,
    loadingMore: isFetchingNextPage,
    /** The last next page failed; the list above it stands. */
    loadMoreFailed: query.isFetchNextPageError,
    isPending: query.isPending,
    isFetching: query.isFetching,
    isError: failed || (retrying && query.isPending),
    retry,
  }
}
