import { useId } from 'react'

import { KyumiIconButton, KyumiRow } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'

import { inboxRowWords } from '../lib/inbox-copy'
import type { InboxItem } from '../types'

/**
 * The read toggle's glyph on a read item: the unread mark it puts back. It is
 * not in the shipped glyph set, which is locked, so it stays local to the
 * Inbox the way the Queue keeps its own.
 */
function InboxUnreadGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <circle cx="8" cy="8" r="3.5" />
    </svg>
  )
}

/**
 * One item (OpenSpec activity-inbox D8): the row opens its Issue, and the
 * button beside it marks it read or unread without opening it. They are two
 * controls side by side in one list item, never one nested in the other.
 *
 * A `gone` item has left the list while the list holds its places: it is
 * still drawn, so its place keeps its size, but unseen and out of reach.
 */
export function InboxRow({
  gone = false,
  item,
  now,
  onOpen,
  onToggleRead,
}: {
  gone?: boolean
  item: InboxItem
  now?: number | Date
  onOpen: (item: InboxItem) => void
  onToggleRead: (item: InboxItem) => void
}) {
  const words = inboxRowWords(item, now)
  const sentenceId = useId()
  return (
    <li
      aria-hidden={gone || undefined}
      className="k-inbox-item"
      data-gone={gone || undefined}
      data-inbox-item={item.id}
      data-read={item.read}
      inert={gone || undefined}
    >
      <KyumiRow
        aria-label={words.name}
        className="k-inbox-row"
        data-inbox-part="row"
        onClick={() => { onOpen(item) }}
      >
        {/* The unread mark's slot holds its width on a read row too, so the
            avatars stand in one column. */}
        <span aria-hidden="true" className="k-inbox-row-mark" />
        <span aria-hidden="true" className="k-inbox-row-avatar" title={words.actor}>
          {words.avatarLetters}
        </span>
        <span className="k-inbox-row-lines">
          <span className="k-inbox-row-sentence" id={sentenceId} title={words.sentence}>
            <span className="k-inbox-row-actor">{words.actor}</span>
            {` ${words.action} `}
            <span className="k-inbox-row-issue">{words.issue}</span>
          </span>
          {words.excerpt === null ? null : (
            <span className="k-inbox-row-excerpt" title={words.excerpt}>{words.excerpt}</span>
          )}
          <span className="k-inbox-row-context" title={words.context}>{words.context}</span>
        </span>
        <time aria-hidden="true" className="k-inbox-row-time" dateTime={item.createdAt}>
          {words.time}
        </time>
      </KyumiRow>
      <KyumiIconButton
        aria-describedby={sentenceId}
        className="k-inbox-row-toggle"
        data-inbox-part="toggle"
        label={words.toggleLabel}
        onClick={() => { onToggleRead(item) }}
        title={words.toggleLabel}
      >
        {item.read ? <InboxUnreadGlyph /> : <KyumiIcon name="check" />}
      </KyumiIconButton>
    </li>
  )
}
