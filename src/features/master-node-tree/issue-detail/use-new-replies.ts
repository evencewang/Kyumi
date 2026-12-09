import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import type { MasterNodeTreeIssueMessage } from '../side-card/issue-collaboration'

/**
 * Whether a reply's row lies below the visible part of the scroller that
 * holds it. The one place the chip reads layout (scroll metrics and row
 * boxes), so a test stubs the boxes as it stubs any layout.
 */
export type ReplyBelowView = (scroller: HTMLElement, row: HTMLElement) => boolean

const replyBelowView: ReplyBelowView = (scroller, row) => (
  row.getBoundingClientRect().top >= scroller.getBoundingClientRect().bottom
)

/** A reply's row in the scroller, by its `data-comment-id`. */
export function replyRow(scroller: HTMLElement | null | undefined, id: string): HTMLElement | null {
  return [...(scroller?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? [])]
    .find((row) => row.dataset.commentId === id) ?? null
}

/**
 * The new-reply chip's reading (spec "The new-reply chip", coordinator
 * defaults). The card calls it above its Comments and Tasks faces, so a face
 * switch keeps what it knows. The replies on show when this selection's own
 * first read lands are the baseline, never a cached value or an own reply
 * shown before it. After that, a reply by someone else that lands below the
 * visible part of the replies, or while the rows are off the page (the Tasks
 * face), is new; one that lands in view, or is the reader's own, is not, and
 * nothing scrolls for it. The chip counts the new ones; pressing it brings the
 * first into view and gives it the focus. It goes once that reply is in view,
 * by the press, by the reader's own scroll or on the way back to the rows, and
 * when the Issue changes.
 */
export function useNewReplies({
  actorId, messages, onReached, probe = replyBelowView, ready, rowsShown, scrollRef, selection,
}: {
  actorId: string
  /** The replies on show, or undefined while they are not. */
  messages: readonly MasterNodeTreeIssueMessage[] | undefined
  /**
   * The reader reached the new replies (the chip pressed, or its first reply
   * in view): the card posts its read again (G5c). Never for a new selection.
   */
  onReached?: () => void
  probe?: ReplyBelowView
  /** This selection's own first reply read is in `messages`. */
  ready: boolean
  /** The reply rows are on the page (the Comments face). */
  rowsShown: boolean
  /** The scroller the reply rows sit in. */
  scrollRef: RefObject<HTMLElement | null>
  /** The open Issue's selection: a new one starts over. */
  selection: string
}) {
  const known = useRef<{ selection: string; ids: Set<string> } | null>(null)
  const [unseen, setUnseen] = useState<{ selection: string; ids: readonly string[] }>({ selection, ids: [] })
  const onReachedRef = useRef(onReached)
  useLayoutEffect(() => { onReachedRef.current = onReached })
  // The replies already reached this selection: the card hears each once,
  // however many scroll events reach it before the chip goes (EF12).
  const reached = useRef<{ selection: string; ids: Set<string> }>({ selection, ids: new Set() })
  const reach = useCallback((ids: readonly string[]) => {
    if (reached.current.selection !== selection) reached.current = { selection, ids: new Set() }
    const fresh = ids.filter((id) => !reached.current.ids.has(id))
    if (fresh.length === 0) return
    for (const id of fresh) reached.current.ids.add(id)
    onReachedRef.current?.()
  }, [selection])
  useLayoutEffect(() => {
    if (!messages || !ready) return
    // The replies this selection's own read opens on are its baseline; the
    // chip's state is read for this selection only, so a new one starts empty.
    if (known.current?.selection !== selection) {
      known.current = { selection, ids: new Set(messages.map((message) => message.id)) }
      return
    }
    const seen = known.current.ids
    const arrived = messages.filter((message) => !seen.has(message.id))
    if (arrived.length === 0) return
    for (const message of arrived) seen.add(message.id)
    const scroller = scrollRef.current
    const others = arrived.filter((message) => message.message_type !== 'system' && message.author_id !== actorId)
    const below = others.filter((message) => {
      // Off the Comments face, no reply is in view.
      if (!rowsShown) return true
      const row = replyRow(scroller, message.id)
      return Boolean(scroller && row && probe(scroller, row))
    }).map((message) => message.id)
    // Someone else's reply that lands in view on Comments is reached as it
    // lands: the card posts its read once for them (EF6, Jimmy's 4A).
    const inView = others.map((message) => message.id).filter((id) => !below.includes(id))
    if (inView.length > 0) reach(inView)
    if (below.length === 0) return
    setUnseen((current) => ({
      selection,
      ids: [...(current.selection === selection ? current.ids : []), ...below],
    }))
  }, [actorId, messages, probe, reach, ready, rowsShown, scrollRef, selection])

  // The new replies still on show, in the list's order.
  const shownIds = new Set((messages ?? []).map((message) => message.id))
  const pending = unseen.selection === selection ? unseen.ids.filter((id) => shownIds.has(id)) : []
  const first = (messages ?? []).find((message) => pending.includes(message.id))?.id ?? null
  const pendingNow = useRef<readonly string[]>(pending)
  useLayoutEffect(() => { pendingNow.current = pending })
  // The new replies reached: the chip goes, and the card hears it once.
  const clear = useCallback(() => {
    setUnseen({ selection, ids: [] })
    reach(pendingNow.current)
  }, [reach, selection])

  // Back on the rows, or with a new first one: a first new reply already in
  // view is reached.
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!rowsShown || !first || !scroller) return
    const row = replyRow(scroller, first)
    if (!row || probe(scroller, row)) return
    // The rows' layout is known only once they are on the page; reading it
    // here, before paint, takes the chip away without a frame of it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUnseen((current) => current.selection === selection ? { selection, ids: [] } : current)
    reach(pendingNow.current)
  }, [first, probe, reach, rowsShown, scrollRef, selection])

  useEffect(() => {
    const scroller = scrollRef.current
    if (!rowsShown || !scroller || !first) return
    const check = () => {
      const row = replyRow(scroller, first)
      if (row && !probe(scroller, row)) clear()
    }
    scroller.addEventListener('scroll', check, { passive: true })
    return () => scroller.removeEventListener('scroll', check)
  }, [clear, first, probe, rowsShown, scrollRef])

  const reveal = useCallback(() => {
    if (!first) return
    const row = replyRow(scrollRef.current, first)
    clear()
    if (!row) return
    // A smooth scroll down to it, unless the person asks for less motion.
    const still = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    row.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' })
    row.focus({ preventScroll: true })
  }, [clear, first, scrollRef])

  return { count: pending.length, reveal }
}

export type NewReplies = ReturnType<typeof useNewReplies>
