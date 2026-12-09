import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

/** The side card region's scrolling body, where the Activity list scrolls. */
export const MASTER_NODE_TREE_REGION_BODY = '.k-mnt-side-card__region-body'

/**
 * Keeps the line in view where it is when lines land above it (G6a fix 6):
 * while the person is scrolled down, a refetch that brings new lines to the
 * top moves the scroll by what landed above the first line in view, so the
 * list does not move under the pointer. At the top, new lines simply show.
 * The browser's own anchoring is off for this list (`overflow-anchor`), so
 * the two never both apply.
 */
export function useActivityScrollAnchor(entries: readonly { id: string }[] | undefined) {
  const panel = useRef<HTMLDivElement>(null)
  const held = useRef<{ id: string; top: number } | null>(null)
  const measure = useCallback(() => {
    const list = panel.current
    const scroller = list?.closest<HTMLElement>(MASTER_NODE_TREE_REGION_BODY)
    if (!list || !scroller || scroller.scrollTop <= 0) {
      held.current = null
      return
    }
    const edge = scroller.getBoundingClientRect().top
    for (const row of list.querySelectorAll<HTMLElement>('[data-activity-id]')) {
      const box = row.getBoundingClientRect()
      if (box.bottom > edge) {
        held.current = { id: row.dataset.activityId ?? '', top: box.top - edge }
        return
      }
    }
    held.current = null
  }, [])
  const drawn = entries !== undefined
  useEffect(() => {
    const scroller = panel.current?.closest<HTMLElement>(MASTER_NODE_TREE_REGION_BODY)
    if (!drawn || !scroller) return
    scroller.addEventListener('scroll', measure, { passive: true })
    return () => scroller.removeEventListener('scroll', measure)
  }, [drawn, measure])
  useLayoutEffect(() => {
    const list = panel.current
    const scroller = list?.closest<HTMLElement>(MASTER_NODE_TREE_REGION_BODY)
    const at = held.current
    if (list && scroller && at) {
      const row = list.querySelector<HTMLElement>(`[data-activity-id="${CSS.escape(at.id)}"]`)
      if (row) {
        const moved = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - at.top
        if (moved !== 0) scroller.scrollTop += moved
      }
    }
    measure()
  }, [entries, measure])
  return panel
}
