import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'

import { focusSuccessor, heldSlots, sameSlots, slotsOf, type InboxSlot } from '../lib/inbox-slots'
import type { InboxItem } from '../types'
import { InboxRow } from './InboxRow'

/**
 * The Inbox's items, newest first, and the list's end (OpenSpec
 * activity-inbox D8). While the pointer is over the list, an item that
 * leaves it (marked read in the Unread view, say) keeps its place, so the
 * rows below do not slide up under the cursor and the next press lands on
 * the item it was aimed at; the places close when the pointer leaves. When
 * the item that held focus leaves, focus goes on to the next item's same
 * control, so a keyboard triage carries on where it was.
 */

/**
 * The list's end while a next page is there to read. Each one mounted asks
 * its own observer, which reports at once whether the end is already in
 * view, so a page too short to fill the view reads on until it does or ends.
 */
function InboxListEnd({ onNear }: { onNear: () => void }) {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const target = end.current
    if (!target || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onNear()
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [onNear])
  return <div aria-hidden="true" className="k-inbox-end" ref={end} />
}

/**
 * The list as it is drawn. While `hold` is on, an item that goes leaves its
 * place behind; the pointer leaving is what ends the hold, so there is no
 * timer to tune and nothing for reduced motion to answer for.
 */
function useInboxSlots(items: readonly InboxItem[], hold: boolean): readonly InboxSlot[] {
  // The served items' identity in one string, so the effect runs when the
  // list really changed and not on every render of a fresh array.
  const served = items.map((item) => item.id).join('\n')
  // The items as served, kept where the effect below can read them without
  // running again on each fresh array.
  const latest = useRef(items)
  useEffect(() => { latest.current = items })
  const [slots, setSlots] = useState<readonly InboxSlot[]>(() => slotsOf(items))
  useEffect(() => {
    setSlots((current) => {
      const next = hold ? heldSlots(current, latest.current) : slotsOf(latest.current)
      return sameSlots(current, next) ? current : next
    })
  }, [hold, served])
  // The served items take part in this render even during a hold, so a row's
  // new state shows at once; the held places still keep the items that left.
  return hold ? heldSlots(slots, items) : slotsOf(items)
}

/** Which item's control held focus: the row that opens it, or its read toggle. */
type FocusPlace = { id: string; part: string }

function focusPlaceOf(target: EventTarget | null): FocusPlace | null {
  if (!(target instanceof Element)) return null
  const control = target.closest<HTMLElement>('[data-inbox-part]')
  const item = control?.closest<HTMLElement>('[data-inbox-item]')
  const id = item?.dataset.inboxItem
  const part = control?.dataset.inboxPart
  return id && part ? { id, part } : null
}

/** The standing item `id`'s `part` control in `list`, if it is drawn. */
function controlOf(list: HTMLElement | null, id: string, part: string): HTMLElement | null {
  if (!list) return null
  for (const item of list.querySelectorAll<HTMLElement>('[data-inbox-item]')) {
    if (item.dataset.inboxItem !== id || item.dataset.gone !== undefined) continue
    return item.querySelector<HTMLElement>(`[data-inbox-part="${part}"]`)
  }
  return null
}

/**
 * Focus has nowhere to stand: the page holds it, or it is on a control
 * whose item has left (still drawn, unseen and out of reach, in its held
 * place).
 */
function focusIsLost(): boolean {
  const active = document.activeElement
  return active === null || active === document.body || active.closest('[data-gone]') !== null
}

export function InboxList({
  emptyLine,
  fetching,
  hasMore,
  items,
  label,
  loadMoreFailed,
  now,
  onLoadMore,
  onOpen,
  onToggleRead,
}: {
  /** The list's own quiet line when it has nothing to show. */
  emptyLine: string
  /** Any read of the list is out: the first page again, or the next. */
  fetching: boolean
  hasMore: boolean
  items: readonly InboxItem[]
  label: string
  loadMoreFailed: boolean
  now?: number | Date
  /** Reads the next page; the same function from render to render. */
  onLoadMore: () => void
  onOpen: (item: InboxItem) => void
  onToggleRead: (item: InboxItem) => void
}) {
  const [under, setUnder] = useState(false)
  // With nothing left there are no places to hold, and the next item to
  // arrive stands at the top rather than after the empty ones.
  const slots = useInboxSlots(items, under && items.length > 0)

  const list = useRef<HTMLUListElement>(null)
  const empty = useRef<HTMLParagraphElement>(null)
  const focused = useRef<FocusPlace | null>(null)
  // The places as the last commit drew them, where a focused item that has
  // since gone was standing.
  const drawn = useRef<readonly string[]>([])

  useLayoutEffect(() => {
    const place = focused.current
    const standing = new Set(slots.filter((slot) => !slot.gone).map((slot) => slot.id))
    if (place !== null && !standing.has(place.id) && focusIsLost()) {
      const next = focusSuccessor(drawn.current, place.id, standing)
      const control = next === null ? null : controlOf(list.current, next, place.part)
      if (control !== null) {
        // Its own focus handler records the new place.
        control.focus()
      } else {
        // No item stands to take it: the list, or the line that says it is
        // empty, holds it instead.
        focused.current = null
        const holder = list.current ?? empty.current
        holder?.focus()
      }
    }
    drawn.current = slots.map((slot) => slot.id)
  })

  const onFocus = (event: FocusEvent) => {
    focused.current = focusPlaceOf(event.target)
  }
  const onBlur = (event: FocusEvent) => {
    const next = event.relatedTarget
    if (next instanceof Node && event.currentTarget.contains(next)) return
    if (next !== null) {
      focused.current = null
      return
    }
    // Focus went nowhere. When its control left with its item, the place is
    // kept for the effect above to move focus on; when the person clicked
    // away, the control is still there and the place is forgotten.
    const left = event.target
    const place = focused.current
    queueMicrotask(() => {
      if (focused.current === place && left.isConnected && left.closest('[data-gone]') === null) {
        focused.current = null
      }
    })
  }

  return (
    <div
      className="k-inbox-rows"
      onPointerEnter={() => { setUnder(true) }}
      onPointerLeave={() => { setUnder(false) }}
    >
      {items.length === 0 ? (
        <p className="k-inbox-empty-line" ref={empty} tabIndex={-1}>{emptyLine}</p>
      ) : (
        <>
          <ul
            aria-label={label}
            className="k-inbox-list"
            onBlur={onBlur}
            onFocus={onFocus}
            ref={list}
            tabIndex={-1}
          >
            {slots.map((slot) => (
              <InboxRow
                gone={slot.gone}
                item={slot.item}
                key={slot.id}
                now={now}
                onOpen={onOpen}
                onToggleRead={onToggleRead}
              />
            ))}
          </ul>
          {hasMore ? (
            <div className="k-inbox-more">
              {/* Neither the end nor "Show more" while any read of the list is
                  out: a next page asked for then would only join it and read
                  nothing. The end, still in view, would not report again;
                  mounted after it, it reports anew, and the button waits. */}
              {fetching || loadMoreFailed ? null : <InboxListEnd onNear={onLoadMore} />}
              {loadMoreFailed ? (
                <p className="k-inbox-more-failed" role="alert">Couldn’t load more.</p>
              ) : null}
              <KyumiButton
                aria-busy={fetching || undefined}
                disabled={fetching}
                onClick={onLoadMore}
                variant="ghost"
              >
                Show more
              </KyumiButton>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
