import { useLayoutEffect, useRef, type RefObject } from 'react'

import type { MasterNodeTreeIssueMessage } from '../side-card/issue-collaboration'

/**
 * The replies shown when Reply was pressed: the own reply that lands after
 * them is brought into view, since the box sits outside the scroller.
 * Returns the mark Reply sets as it is pressed.
 */
export function useOwnReplyReveal({ actorId, messages, scrollRef }: {
  actorId: string
  messages: readonly MasterNodeTreeIssueMessage[] | undefined
  scrollRef: RefObject<HTMLElement | null>
}) {
  const revealOwnReplyAfter = useRef<ReadonlySet<string> | null>(null)
  useLayoutEffect(() => {
    const before = revealOwnReplyAfter.current
    if (!before || !messages) return
    const own = messages.find((message) => !before.has(message.id)
      && message.message_type !== 'system' && message.author_id === actorId)
    if (!own) return
    revealOwnReplyAfter.current = null
    const row = [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? [])]
      .find((item) => item.dataset.commentId === own.id)
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [actorId, messages, scrollRef])
  return () => {
    revealOwnReplyAfter.current = new Set((messages ?? []).map((message) => message.id))
  }
}
