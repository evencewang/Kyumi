import { useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'

/**
 * The close ask (§2.10, H:1105-1112), inside the issue view where the status
 * foot sits. Every kind but a Note commits only with text (R121, R175), and
 * there is no "Close without an outcome": the server refuses one. The ask
 * stays open while the close runs and shows one refusal line, which the same
 * button retries (principle 13): only a refusal of a Close pressed in it,
 * never one said before it opened.
 */
export function IssueCloseAsk({
  busy,
  error,
  onCancel,
  onClose,
  onOutcomeChange,
  openTasks,
  optional,
  outcome,
}: {
  busy: boolean
  /** The view's refusal line: said in the ask once Close is pressed in it. */
  error: string | null
  onCancel: () => void
  onClose: () => void
  onOutcomeChange: (outcome: string) => void
  openTasks: number
  /** A Note closes with Close alone, so its field reads optional (R175). */
  optional: boolean
  outcome: string
}) {
  const [gap, setGap] = useState<string | null>(null)
  const [pressed, setPressed] = useState(false)
  const commit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    if (!optional && !outcome.trim()) { setGap('Add some text.'); return }
    setGap(null)
    setPressed(true)
    onClose()
  }
  const line = (pressed ? error : null) || gap
  return (
    <form
      aria-label="Closing this issue"
      className="k-mnt-side-card__close-ask"
      onKeyDown={(event: ReactKeyboardEvent<HTMLFormElement>) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }}
      onSubmit={commit}
    >
      <div className="k-mnt-side-card__close-ask-head">
        <KyumiIcon aria-hidden="true" className="k-mnt-side-card__outcome-tick" name="check" />
        <span>Closing this issue</span>
      </div>
      {openTasks > 0 ? (
        <span className="k-mnt-side-card__close-ask-scrap">
          {openTasks === 1
            ? '1 task still open · it will be scrapped'
            : `${openTasks} tasks still open · they will be scrapped`}
        </span>
      ) : null}
      <input
        // The ask opens on its field (§2.10); Cancel and Escape give the
        // focus back to Close issue.
        autoFocus
        aria-label="Outcome"
        className="k-input"
        disabled={busy}
        onChange={(event) => onOutcomeChange(event.target.value)}
        placeholder={optional ? 'How did it end? (optional)' : 'How did it end?'}
        type="text"
        value={outcome}
      />
      {line ? <p className="k-mnt-compact-dialog__error" role="alert">{line}</p> : null}
      <div className="k-mnt-side-card__close-ask-foot">
        <KyumiButton disabled={busy} onClick={onCancel} variant="ghost">Cancel</KyumiButton>
        {/* Close keeps the focus while the command is out and after it is
            refused, so the same button retries where the person left it
            (principle 13, G4 fix 5). The form ignores a dead submit. */}
        <KyumiButton
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          type="submit"
          variant="primary"
        >
          {busy ? 'Closing…' : 'Close'}
        </KyumiButton>
      </div>
    </form>
  )
}
