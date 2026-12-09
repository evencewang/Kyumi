import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiMenu, KyumiMenuItem, KyumiMenuTrigger } from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'

import { useMentionField } from '../side-card/components/MentionField'
import { bareRelativeTime, bareShortName, initials } from '../side-card/lib/collaborators'
import type { MentionPerson, MentionSeed } from '../side-card/lib/mentions'

/**
 * One post on the sheet's `.thread-item` rung: the 21px avatar, the who
 * line (the bare short name and the bare relative time the tile uses), the
 * body, then anything the caller seats under it. An edited post says so
 * after the time (p.js:4264); a person with no name reads "Someone" (R128).
 */
export function IssuePost({
  at,
  author,
  body,
  bodyContent,
  children,
  editedAt,
}: {
  at: string
  author: string | null | undefined
  body: string
  bodyContent?: ReactNode
  children?: ReactNode
  editedAt?: string | null
}) {
  const name = author?.trim() || null
  const when = bareRelativeTime(at)
  return (
    <div className="k-mnt-side-card__thread-item">
      <span aria-hidden="true" className="k-mnt-side-card__avatar k-mnt-side-card__avatar--post">
        {initials(name ?? '')}
      </span>
      <div className="k-mnt-side-card__thread-copy">
        <div className="k-mnt-side-card__thread-who">
          <span className="k-mnt-side-card__thread-name">
            {name ? bareShortName(name) : 'Someone'}
          </span>
          {when || editedAt ? (
            <span className="k-mnt-side-card__thread-meta">
              {when ? <time dateTime={at}>{when}</time> : null}
              {editedAt ? <span>{when ? ' · edited' : 'edited'}</span> : null}
            </span>
          ) : null}
        </div>
        {bodyContent ?? (body.trim() ? <div className="k-mnt-side-card__thread-body">{body}</div> : null)}
        {children}
      </div>
    </div>
  )
}

/**
 * The thread row overflow (H:1084-1088). Comment callers show it only to the
 * author while the Issue is writable (R174); the unified viewer also reuses
 * its edit-only form for the Issue's initial description.
 */
export function CommentRowMenu({
  editLabel = 'Edit comment',
  label = 'Comment actions',
  onDelete,
  onEdit,
}: {
  editLabel?: string
  label?: string
  onDelete: (() => void) | null
  onEdit: (() => void) | null
}) {
  return (
    <span className="k-mnt-side-card__reply-verbs">
      <KyumiMenu>
        <KyumiMenuTrigger
          aria-label={label}
          className="k-button k-button--ghost k-mnt-side-card__hit"
          type="button"
        >
          <KyumiIcon name="more" />
        </KyumiMenuTrigger>
        <KyumiMntMenuContent align="end" aria-label={label}>
          {onEdit ? (
            <KyumiMenuItem
              className="w-full text-left whitespace-nowrap"
              nativeButton
              onClick={onEdit}
              render={<button type="button" />}
            >
              <span>{editLabel}</span>
            </KyumiMenuItem>
          ) : null}
          {onDelete ? (
            <KyumiMenuItem
              className="k-mnt-side-card__menu-row--danger w-full text-left whitespace-nowrap"
              nativeButton
              onClick={onDelete}
              render={<button type="button" />}
            >
              <span>Delete comment</span>
            </KyumiMenuItem>
          ) : null}
        </KyumiMntMenuContent>
      </KyumiMenu>
    </span>
  )
}

/**
 * The edit in place (H:1075-1079): the body becomes a textarea holding the
 * text, with Cancel · Save right-aligned under it. Save is dead on empty or
 * unchanged text; a refusal shows one line under the field and the same
 * button retries; Escape or Cancel drops the edit, except while the save is out. The people menu opens on
 * "@" here as it does in the two composers, and the save carries the whole
 * list the text now names, starting from the comment's served mentions so
 * untouched names keep their ids (R122, R248).
 */
export function CommentEditor({
  busy,
  error,
  initialBody,
  initialRecords,
  mentionPeople,
  onCancel,
  onDirtyChange,
  onSave,
  viewerId,
}: {
  busy: boolean
  error: string | null
  initialBody: string
  initialRecords: readonly MentionSeed[]
  mentionPeople: readonly MentionPerson[] | undefined
  onCancel: () => void
  /** Told whether the text differs from the comment's, so another edit asks before dropping it. */
  onDirtyChange?: (dirty: boolean) => void
  onSave: (body: string, mentions: readonly string[]) => void
  viewerId: string | null | undefined
}) {
  const [text, setText] = useState(initialBody)
  useEffect(() => { onDirtyChange?.(text !== initialBody) }, [initialBody, onDirtyChange, text])
  const editor = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    const field = editor.current
    if (!field) return
    field.style.height = 'auto'
    // The field family's 1px edge sits outside the scroll height.
    const style = getComputedStyle(field)
    const rim = (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0)
    field.style.height = `${field.scrollHeight + rim}px`
  }, [text])
  const mention = useMentionField({
    disabled: busy,
    initialRecords,
    onChange: setText,
    people: mentionPeople,
    value: text,
    viewerId,
  })
  const [gap, setGap] = useState<string | null>(null)
  return (
    <div
      className="k-mnt-side-card__comment-edit"
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        // While its save is out, Escape does nothing (EF11).
        if (!busy) onCancel()
      }}
    >
      <div className="k-mnt-side-card__mention-anchor">
        <textarea
          // The edit opens on its own text, with the caret at its end.
          autoFocus
          aria-label="Edit comment"
          className="k-input k-mnt-side-card__compose-textarea k-mnt-side-card__comment-edit-field"
          disabled={busy}
          value={text}
          {...mention.fieldProps}
          rows={1}
          ref={(field) => { editor.current = field; mention.fieldProps.ref(field) }}
        />
        {mention.tokens}
        {mention.menu}
      </div>
      {error || gap ? (
        <p className="k-mnt-side-card__row-refusal" role="alert">{error || gap}</p>
      ) : null}
      <div className="k-mnt-side-card__comment-edit-foot">
        <KyumiButton disabled={busy} onClick={onCancel} variant="ghost">Cancel</KyumiButton>
        <KyumiButton
          // Save keeps the focus through the save and through a refusal
          // under it: the press is ignored while it is dead (G4 fix 5).
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return
            if (!text.trim()) { setGap('Add some text.'); return }
            setGap(null)
            onSave(text.trim(), mention.mentions)
          }}
          variant="primary"
        >
          {busy ? <span className="k-mnt-loading" /> : null}
          Save
        </KyumiButton>
      </div>
    </div>
  )
}
