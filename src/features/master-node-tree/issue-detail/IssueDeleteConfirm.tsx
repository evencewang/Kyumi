import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'

import { FOCUSABLE } from './issue-focus'

/**
 * What goes with the Issue: "Its 3 replies and 2 tasks go with it.", each
 * part only when there is one, and nothing when neither is.
 */
function goesWith(replies: number, tasks: number): string | null {
  const parts = [
    replies ? `${replies} ${replies === 1 ? 'reply' : 'replies'}` : null,
    tasks ? `${tasks} ${tasks === 1 ? 'task' : 'tasks'}` : null,
  ].filter(Boolean)
  if (!parts.length) return null
  const single = parts.length === 1 && (replies || tasks) === 1
  return `Its ${parts.join(' and ')} ${single ? 'goes' : 'go'} with it.`
}

/**
 * Delete's confirm on both cards (group D answer 8): a small window centred
 * over the dimmed card (the card's scoped dim, side-card.css), "Delete this
 * issue?" with what goes with it, Cancel and Delete issue. It opens on
 * Cancel and the focus stays inside it, a press on the dim included, while
 * the card makes the rest of its view inert; Escape or Cancel closes it,
 * and the card gives the focus back to the Issue's "…". While the delete
 * runs it stays open and busy, with Delete issue keeping the focus; a
 * refusal of a press made in it is one line in it, and the same button
 * retries (principle 13). A refusal said before it opened is not its own.
 */
export function IssueDeleteConfirm({ busy, cancelRef: givenCancelRef, error, onCancel, onDelete, replies, tasks }: {
  busy: boolean
  /** The window's Cancel, where the "…" hands the focus as Delete… closes it. */
  cancelRef?: RefObject<HTMLButtonElement | null>
  /** The view's refusal line: said in the window once Delete issue is pressed in it. */
  error: string | null
  onCancel: () => void
  onDelete: () => void
  /** The human replies the Issue holds. */
  replies: number
  /** Its tasks, of every state. */
  tasks: number
}) {
  const titleId = useId()
  const lineId = useId()
  const windowRef = useRef<HTMLDivElement>(null)
  const ownCancelRef = useRef<HTMLButtonElement>(null)
  const cancelRef = givenCancelRef ?? ownCancelRef
  const [pressed, setPressed] = useState(false)
  useLayoutEffect(() => { cancelRef.current?.focus() }, [cancelRef])
  // A press on the dim moves no focus: it stays in the window.
  const keepFocus = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!windowRef.current?.contains(event.target as Node)) event.preventDefault()
  }
  const hold = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // Escape closes the window alone, never the card under it.
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onCancel()
      return
    }
    if (event.key !== 'Tab') return
    const stops = [...(windowRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
    if (stops.length === 0) return
    const at = stops.indexOf(document.activeElement as HTMLElement)
    const next = event.shiftKey
      ? at <= 0 ? stops.at(-1) : stops[at - 1]
      : at === -1 || at === stops.length - 1 ? stops[0] : stops[at + 1]
    event.preventDefault()
    next?.focus()
  }
  const line = goesWith(replies, tasks)
  const shownError = pressed ? error : null
  return <div className="k-mnt-side-card__guard-backdrop" onKeyDown={hold} onMouseDown={keepFocus}>
    <div aria-describedby={lineId} aria-labelledby={titleId} aria-modal="true"
      className="k-mnt-side-card__guard" ref={windowRef} role="alertdialog">
      <h4 id={titleId}>Delete this issue?</h4>
      <p id={lineId}>{line ? `${line} ` : ''}This can’t be undone.</p>
      {shownError ? <p className="k-mnt-side-card__row-refusal" role="alert">{shownError}</p> : null}
      <div className="k-mnt-side-card__guard-actions">
        <KyumiButton disabled={busy} onClick={onCancel} ref={cancelRef} variant="ghost">Cancel</KyumiButton>
        {/* The pressed button keeps the focus while the delete runs and after
            a refusal, so the retry is the same press (G4 fix 5). */}
        <KyumiButton aria-busy={busy || undefined} aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return
            setPressed(true)
            onDelete()
          }} variant="danger">
          {busy ? 'Deleting…' : 'Delete issue'}
        </KyumiButton>
      </div>
    </div>
  </div>
}
