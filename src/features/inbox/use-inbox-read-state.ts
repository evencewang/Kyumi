import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { toast } from 'sonner'

import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import {
  heldInboxChanges,
  holdInboxChange,
  rebuildInboxKey,
  settleInboxChange,
} from '@/hooks/use-rebuild-freshness'
import { track } from '@/lib/analytics'

import {
  fetchInboxPageRuntime,
  InboxRuntimeError,
  markAllInboxReadRuntime,
  setInboxItemReadRuntime,
} from './inbox-runtime-client'
import {
  atOrBefore,
  findInboxItem,
  unreadThrough,
  withItemRead,
  withItemsRead,
  withUnreadCount,
  type InboxPlace,
} from './lib/inbox-cache'
import type {
  InboxFilter,
  InboxItem,
  InboxItemState,
  InboxPage,
  InboxReadAll,
  InboxReadAllProgress,
} from './types'
import { inboxListKey, type InboxListData } from './use-inbox'
import { inboxCountKey } from './use-inbox-count'

/**
 * The Inbox's read state (OpenSpec activity-inbox D8): read, unread and
 * mark-all-read, shown at once on the lists `useInbox` keeps and on the
 * badge's count, then settled by the server.
 *
 * Every change names the organisation of its scope, so one still out after
 * a switch is refused by the transport rather than done in the organisation
 * active by then.
 */

/** The lists a change shows itself on: both filters of its scope. */
const FILTERS: readonly InboxFilter[] = ['unread', 'all']

/** The failure every read-state change says, whatever went wrong. */
const UPDATE_FAILED = 'Couldn’t update your inbox. Try again.'

/** The person and organisation a read-state change was made in, carried with it. */
type InboxScope = { userId: string; organizationId: string }

function scopeKey({ userId, organizationId }: InboxScope) {
  return [...rebuildInboxKey(userId), organizationId] as const
}

/**
 * Applies `change` to each list of the scope the cache holds, both filters,
 * and leaves a list it does not change untouched.
 */
function updateLists(
  queryClient: QueryClient,
  scope: InboxScope,
  change: (data: InboxListData) => InboxListData,
) {
  for (const filter of FILTERS) {
    const key = inboxListKey(scope.userId, scope.organizationId, filter)
    const data = queryClient.getQueryData<InboxListData>(key)
    if (!data) continue
    const next = change(data)
    if (next !== data) queryClient.setQueryData(key, next)
  }
}

function findInLists(queryClient: QueryClient, scope: InboxScope, itemId: string): InboxItem | null {
  for (const filter of FILTERS) {
    const data = queryClient.getQueryData<InboxListData>(
      inboxListKey(scope.userId, scope.organizationId, filter),
    )
    const found = findInboxItem(data, itemId)
    if (found) return found
  }
  return null
}

function moveCount(queryClient: QueryClient, scope: InboxScope, delta: number) {
  if (delta === 0) return
  queryClient.setQueryData<number>(
    inboxCountKey(scope.userId, scope.organizationId),
    (count) => (count === undefined ? count : withUnreadCount(count, delta)),
  )
}

/**
 * The unread count the server answered a read-state change with, written
 * into the badge only when that change is the person's last one held: with
 * another still held, the count leaves out what that one shows (or what a
 * later round of a mark-all-read will read), so the badge keeps what it
 * shows and the last change to settle reads the count again.
 */
function takeAnsweredCount(queryClient: QueryClient, scope: InboxScope, unreadCount: number) {
  if (heldInboxChanges(queryClient, scope.userId) > 1) return
  queryClient.setQueryData(inboxCountKey(scope.userId, scope.organizationId), unreadCount)
}

/**
 * A mark-all-read's committed rounds, counted as the organisation they were
 * read in: one that settles after a switch is not the organisation the tab
 * shows by then.
 */
function trackMarkedAllRead(scope: InboxScope, count: number) {
  track('inbox_marked_all_read', { count }, { organizationId: scope.organizationId })
}

type ItemReadVariables = InboxScope & {
  item: InboxItem
  read: boolean
  keepalive: boolean
  /** Minted once per change, so a resend is the same operation. */
  operationId: string
}

type ItemReadContext = { previousRead: boolean; delta: number }

type ReadAllVariables = InboxScope & {
  throughId: string
  /** Where `throughId` sat in the list, when the list still held it. */
  through: InboxPlace | null
}

type ReadAllContext = { flipped: string[]; delta: number }

/** A mark-all-read's answer, and whether any round of it was committed. */
type ReadAllAnswer = InboxReadAll & { committed: boolean }

/**
 * `error`, carrying what rounds before it committed, so the caller keeps what
 * they read rather than putting it back.
 */
function withCommitted(error: unknown, committed: InboxReadAllProgress | null): unknown {
  if (committed === null || !(error instanceof InboxRuntimeError)) return error
  return new InboxRuntimeError(
    error.message,
    error.code,
    error.status,
    error.details,
    error.certainty,
    {
      marked: committed.marked + (error.partial?.marked ?? 0),
      unreadCount: error.partial?.unreadCount ?? committed.unreadCount,
    },
  )
}

/**
 * Mark-all-read up to `throughId`, and, when the server no longer sees that
 * item (its Issue went, or access to its project), once more with the newest
 * unread item that is not newer than it (decision Q6), so a mention that
 * arrived since stays unread. With nothing left at or before it, there is
 * nothing to read. A second failure, or a list too long to tell, stands, and
 * still carries what the first call's committed rounds read.
 *
 * Every call, the fresh page's read included, names the organisation the
 * change was made in. Once another is active the transport refuses each one
 * (`organization_context_conflict`, with no status): that is never the 404
 * this retries on, so nothing is read or marked in the organisation now
 * shown.
 */
async function markAllReadOnce(
  organizationId: string,
  throughId: string,
  through: InboxPlace | null,
): Promise<ReadAllAnswer> {
  try {
    return { ...(await markAllInboxReadRuntime(organizationId, throughId)), committed: true }
  } catch (error) {
    // Only the server's own 404 for the item; a refusal the transport gave has no status.
    if (!(error instanceof InboxRuntimeError) || error.status !== 404) throw error
    const earlier = error.partial
    let page: InboxPage
    try {
      page = await fetchInboxPageRuntime(organizationId, 'unread', null)
    } catch (pageError) {
      throw withCommitted(pageError, earlier)
    }
    const next = through === null
      ? page.items[0]
      : page.items.find((item) => atOrBefore(item, through))
    if (!next) {
      if (page.nextCursor !== null) throw error
      return {
        marked: earlier?.marked ?? 0,
        unreadCount: page.unreadCount,
        more: false,
        committed: earlier !== null,
      }
    }
    try {
      const answer = await markAllInboxReadRuntime(organizationId, next.id)
      return { ...answer, marked: answer.marked + (earlier?.marked ?? 0), committed: true }
    } catch (retryError) {
      throw withCommitted(retryError, earlier && { marked: earlier.marked, unreadCount: page.unreadCount })
    }
  }
}

/**
 * Read, unread and mark-all-read, each shown at once on every list of the
 * caller's Inbox in the active organisation and on the badge, then settled
 * by the server: the badge takes the server's count, and the family is read
 * again. A change that fails is put back and says so, except what a
 * mark-all-read's committed rounds read, which stays read.
 *
 * The settling lives in the mutations' own options, never in `mutate`'s, so
 * it still runs after the component that started it unmounts: opening an
 * item navigates away from the Inbox.
 *
 * A read whose answer never arrived (the request may have reached the
 * server) is sent once more under the same operation id, so the server
 * answers the first one rather than doing it twice.
 *
 * Each change is held with the freshness hook from the moment it shows
 * itself until it settles (`holdInboxChange`, `settleInboxChange`):
 * meanwhile an `inbox.changed.v1`, its own rounds' included, leaves the
 * lists and the badge as it shows them. While two are out at once (a row
 * toggled during a mark-all-read), the one that answers first takes neither
 * the server's count nor a read: both would show the other mid-way. The last
 * to settle takes its count and reads the family again for both.
 */
export function useInboxReadState() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const organization = useOptionalOrganization()
  const userId = user?.id
  const organizationId = organization?.activeOrganization?.id

  const hold = useCallback((scope: InboxScope) => {
    holdInboxChange(queryClient, scope.userId)
  }, [queryClient])

  const settle = useCallback((scope: InboxScope) => (
    settleInboxChange(queryClient, scope.userId)
  ), [queryClient])

  const itemMutation = useMutation<InboxItemState, Error, ItemReadVariables, ItemReadContext>({
    // The organisation the change was made in, not whichever is active by a resend.
    mutationFn: (variables) => setInboxItemReadRuntime(
      variables.organizationId,
      variables.item.id,
      variables.read,
      { keepalive: variables.keepalive, operationId: variables.operationId },
    ),
    retry: (failures, error) => (
      failures < 1 && error instanceof InboxRuntimeError && error.certainty === 'uncertain'
    ),
    retryDelay: 500,
    onMutate: async (variables) => {
      hold(variables)
      await queryClient.cancelQueries({ queryKey: scopeKey(variables) })
      const previousRead = findInLists(queryClient, variables, variables.item.id)?.read
        ?? variables.item.read
      updateLists(queryClient, variables, (data) => withItemRead(data, variables.item.id, variables.read))
      const delta = previousRead === variables.read ? 0 : variables.read ? -1 : 1
      moveCount(queryClient, variables, delta)
      return { previousRead, delta }
    },
    onError: (_error, variables, context) => {
      if (context) {
        updateLists(queryClient, variables, (data) => (
          withItemRead(data, variables.item.id, context.previousRead)
        ))
        moveCount(queryClient, variables, -context.delta)
      }
      toast.error(UPDATE_FAILED)
    },
    onSuccess: (state, variables) => {
      takeAnsweredCount(queryClient, variables, state.unreadCount)
    },
    onSettled: (_state, _error, variables) => settle(variables),
  })

  const allMutation = useMutation<ReadAllAnswer, Error, ReadAllVariables, ReadAllContext>({
    mutationFn: (variables) => (
      markAllReadOnce(variables.organizationId, variables.throughId, variables.through)
    ),
    onMutate: async (variables) => {
      hold(variables)
      await queryClient.cancelQueries({ queryKey: scopeKey(variables) })
      const flipped = new Set<string>()
      const { through } = variables
      if (through) {
        updateLists(queryClient, variables, (data) => {
          const ids = unreadThrough(data, through)
          for (const id of ids) flipped.add(id)
          return withItemsRead(data, new Set(ids), true)
        })
      }
      const delta = -flipped.size
      moveCount(queryClient, variables, delta)
      return { flipped: [...flipped], delta }
    },
    onError: (error, variables, context) => {
      const committed = error instanceof InboxRuntimeError ? error.partial : null
      if (committed) {
        // Earlier rounds read what they read: nothing is put back, the badge
        // takes their count (unless another change is still held), and the
        // settling read shows what is left.
        takeAnsweredCount(queryClient, variables, committed.unreadCount)
        if (committed.marked > 0) trackMarkedAllRead(variables, committed.marked)
      } else if (context) {
        const flipped = new Set(context.flipped)
        updateLists(queryClient, variables, (data) => withItemsRead(data, flipped, false))
        moveCount(queryClient, variables, -context.delta)
      }
      toast.error(UPDATE_FAILED)
    },
    onSuccess: (answer, variables) => {
      takeAnsweredCount(queryClient, variables, answer.unreadCount)
      if (answer.committed) trackMarkedAllRead(variables, answer.marked)
    },
    onSettled: (_answer, _error, variables) => settle(variables),
  })

  const { mutate: mutateItem } = itemMutation
  const setRead = useCallback((
    item: InboxItem,
    read: boolean,
    options: { keepalive?: boolean } = {},
  ) => {
    if (!userId || !organizationId) return
    mutateItem({
      userId,
      organizationId,
      item,
      read,
      keepalive: options.keepalive ?? false,
      operationId: crypto.randomUUID(),
    })
  }, [mutateItem, organizationId, userId])

  const { mutate: mutateAll } = allMutation
  const markAllRead = useCallback((throughId: string) => {
    if (!userId || !organizationId) return
    const scope = { userId, organizationId }
    const found = findInLists(queryClient, scope, throughId)
    mutateAll({
      ...scope,
      throughId,
      through: found ? { id: found.id, createdAt: found.createdAt } : null,
    })
  }, [mutateAll, organizationId, queryClient, userId])

  return {
    setRead,
    markAllRead,
    /** A mark-all-read is out, every round of it. */
    markingAllRead: allMutation.isPending,
  }
}
