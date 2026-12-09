import { useEffect, useRef } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiSkeleton } from '@/components/ui/kyumi-content'

import { MASTER_NODE_TREE_REGION_BODY } from '../use-activity-scroll-anchor'

/**
 * A read still out: the sheet's skeleton, shaped as the rows to come (the
 * line and the time line), so nothing grows when they land.
 */
export function ActivityLoadingRows({ count }: { count: number }) {
  return (
    <div aria-busy="true" aria-label="Loading activity" className="k-mnt-side-card__activity-loading" role="status">
      {Array.from({ length: count }, (_, index) => (
        <div className="k-mnt-side-card__activity-row" key={index}>
          <span className="k-mnt-side-card__activity-entry">
            <KyumiSkeleton className="k-mnt-side-card__activity-skeleton-line" />
            <KyumiSkeleton className="k-mnt-side-card__activity-skeleton-meta" />
          </span>
        </div>
      ))}
    </div>
  )
}

/** A later page's failure: its one line, and Retry reads it again. */
function ActivityFailure({ line, onRetry }: { line: string; onRetry: () => void }) {
  return (
    <div className="k-mnt-side-card__activity-retry" role="alert">
      <span>{line}</span>
      <KyumiButton onClick={onRetry} variant="ghost">Retry</KyumiButton>
    </div>
  )
}

/**
 * The list's end (21 F12, G6a fix 5): 14 rows a page, and the next page reads
 * when the end comes within a region's height of view, so it is usually in
 * before the person reaches it; a loading row stands there while it is out,
 * and its line with Retry when it fails. The one trigger is this observer.
 * A list too short to fill the region reads on until it fills it or ends.
 * `quiet` leaves the loading to rows already drawn above.
 */
export function ActivityPager({
  error,
  hasMore,
  loading,
  onLoadMore,
  quiet = false,
}: {
  error: string | null
  hasMore: boolean
  loading: boolean
  onLoadMore: () => void
  quiet?: boolean
}) {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const target = end.current
    if (!target || typeof IntersectionObserver === 'undefined') return
    // A new observer after each page reports at once whether the end is
    // still near, so a short page reads the next without a scroll.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onLoadMore()
    }, { root: target.closest<HTMLElement>(MASTER_NODE_TREE_REGION_BODY), rootMargin: '0px 0px 100% 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [error, hasMore, loading, onLoadMore])

  if (error) return <ActivityFailure line={error} onRetry={onLoadMore} />
  if (loading) return quiet ? null : <ActivityLoadingRows count={1} />
  return hasMore ? <div aria-hidden="true" className="k-mnt-side-card__activity-end" ref={end} /> : null
}
