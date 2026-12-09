import { useCallback, useState, type ReactNode } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiEmptyState, KyumiSkeleton } from '@/components/ui/kyumi-content'
import { KyumiIcon } from '@/design-system'

import type { InboxFilter, InboxItem } from '../types'
import { useInbox } from '../use-inbox'
import { useInboxReadState } from '../use-inbox-read-state'
import { InboxList } from './InboxList'

import '../inbox.css'

/**
 * The Inbox (OpenSpec activity-inbox D8, task 5.2): an Unread/All filter,
 * Mark all read, and the items newest first. A row opens its Issue through
 * `onOpen`, which the page composes from `useInboxOpen`; the button beside
 * it marks the item read or unread. The list (`InboxList`) holds its rows'
 * places under the pointer, reads the next page when its end comes into
 * view, and offers "Show more" for anyone the observer misses.
 */

const FILTERS: ReadonlyArray<{ key: InboxFilter; label: string }> = [
  { key: 'unread', label: 'Unread' },
  { key: 'all', label: 'All' },
]

/** The list's own quiet line when it has nothing to show. */
const EMPTY_LINE: Record<InboxFilter, string> = {
  unread: 'You’re all caught up.',
  all: 'Nothing here yet. Mentions, tasks and activity on Issues you follow show up here.',
}

const SKELETON_ROWS = [0, 1, 2]

/**
 * The rows to come, shaped as an item (the row, then the toggle's slot held
 * empty) at the real row's height, so nothing moves when they land.
 */
function InboxSkeletonRows() {
  return (
    <div aria-busy="true" aria-label="Loading your inbox" className="k-inbox-list" role="status">
      {SKELETON_ROWS.map((n) => (
        <div className="k-inbox-skeleton-item" key={n}>
          <div className="k-inbox-skeleton-row">
            <span aria-hidden="true" className="k-inbox-row-mark" />
            <KyumiSkeleton className="k-inbox-skeleton-avatar" />
            <KyumiSkeleton className="k-inbox-skeleton-lines" />
            <KyumiSkeleton className="k-inbox-skeleton-time" />
          </div>
          <span aria-hidden="true" className="k-inbox-skeleton-toggle" />
        </div>
      ))}
    </div>
  )
}

export function InboxPanel({
  now,
  onOpen,
}: {
  /** The clock the rows' times are read against; tests hand their own. */
  now?: number | Date
  onOpen: (item: InboxItem) => void
}) {
  const [filter, setFilter] = useState<InboxFilter>('unread')
  const inbox = useInbox(filter)
  const { markAllRead, markingAllRead, setRead } = useInboxReadState()
  const { loadMore } = inbox
  const loadNextPage = useCallback(() => { void loadMore() }, [loadMore])
  const toggleRead = useCallback((target: InboxItem) => { setRead(target, !target.read) }, [setRead])

  const unread = inbox.unreadCount ?? 0
  const canMarkAll = unread > 0 && inbox.newestShownId !== null && !markingAllRead

  let body: ReactNode
  if (inbox.isError && inbox.items.length === 0) {
    // The failure page is for a read with nothing to show: a refetch that
    // fails while items are up keeps the items.
    body = (
      <KyumiEmptyState
        action={
          <KyumiButton
            aria-busy={inbox.isFetching || undefined}
            disabled={inbox.isFetching}
            onClick={() => { void inbox.retry() }}
            variant="primary"
          >
            Retry
          </KyumiButton>
        }
        className="k-inbox-failed"
        description="We couldn’t reach it. That is not the same as having nothing new."
        icon={<KyumiIcon name="thread" />}
        title="Couldn’t load your inbox"
      />
    )
  } else if (inbox.isPending) {
    body = <InboxSkeletonRows />
  } else {
    // Keyed by the filter, so the other view starts with its own places.
    body = (
      <InboxList
        emptyLine={EMPTY_LINE[filter]}
        fetching={inbox.isFetching}
        hasMore={inbox.hasMore}
        items={inbox.items}
        key={filter}
        label={filter === 'unread' ? 'Unread items' : 'All items'}
        loadMoreFailed={inbox.loadMoreFailed}
        now={now}
        onLoadMore={loadNextPage}
        onOpen={onOpen}
        onToggleRead={toggleRead}
      />
    )
  }

  return (
    <div className="k-inbox">
      <div className="k-inbox-toolbar">
        <div aria-label="Filter" className="k-inbox-filter" role="group">
          {FILTERS.map(({ key, label }) => {
            const count = key === 'unread' && unread > 0 ? unread : null
            return (
              <button
                aria-label={count === null ? label : `${label} ${count}`}
                aria-pressed={filter === key}
                key={key}
                onClick={() => { setFilter(key) }}
                type="button"
              >
                {label}
                {count === null ? null : <span className="k-inbox-filter-count">{count}</span>}
              </button>
            )
          })}
        </div>
        <KyumiButton
          aria-busy={markingAllRead || undefined}
          className="k-inbox-mark-all"
          disabled={!canMarkAll}
          onClick={() => {
            if (inbox.newestShownId !== null) markAllRead(inbox.newestShownId)
          }}
          variant="ghost"
        >
          Mark all read
        </KyumiButton>
      </div>
      {body}
    </div>
  )
}
