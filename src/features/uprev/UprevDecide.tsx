import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react'

import { KyumiIcon } from '@/design-system'
import type { DraftStillOpen } from '@/features/drafts'

import type { UprevFileRowData } from './lib/file-rows'
import { countWord, SEND_BACK_LIMIT } from './lib/uprev-words'
import { UprevFileRow } from './UprevWindowFrame'
import type { UprevDecision } from './use-uprev-answer'
import type { IssuePinSeverityWire } from '@/features/_shared'
import { ISSUE_SEVERITY_OPTIONS } from '@/features/_shared'

/**
 * Send back's reply arrow, the prototype's own path. The design system has
 * no such glyph and the sheet is locked, so the tile draws it here on the
 * attributes KyumiIcon renders.
 */
const REPLY_ARROW = (
  <svg aria-hidden="true" className="k-icon" fill="currentColor" focusable="false" viewBox="0 0 16 16">
    <path d="M6.2 3.4 7.3 4.5 4.9 7h6.1a3 3 0 0 1 0 6H8.5v-1.6h2.5a1.4 1.4 0 0 0 0-2.8H4.9l2.4 2.4-1.1 1.1L2 8z" />
  </svg>
)

const CHOICES: readonly { value: UprevDecision; label: string; glyph: ReactNode }[] = [
  { value: 'approved', label: 'Approve', glyph: <KyumiIcon aria-hidden="true" name="check" /> },
  { value: 'sent_back', label: 'Send back', glyph: REPLY_ARROW },
]

/**
 * "Select below" and its two tiles, one radio group for the Review window
 * and the dock alike (R55; the APG pattern): a tile only picks, the foot's
 * one button commits. One tab stop, on the picked tile or else the first;
 * the arrow keys, Home and End move and pick in one step.
 */
export function UprevDecideTiles({
  decision,
  disabled,
  focusOnArrival = false,
  onPick,
}: {
  decision: UprevDecision | null
  disabled: boolean
  /** Arriving on Decide, focus lands on the group, off the button that brought it. */
  focusOnArrival?: boolean
  /** A pick by pointer may send focus on to the field; a pick by key keeps it in the group. */
  onPick: (decision: UprevDecision, via: 'pointer' | 'key') => void
}) {
  const labelId = useId()
  const tiles = useRef<(HTMLButtonElement | null)[]>([])
  const picked = CHOICES.findIndex((choice) => choice.value === decision)
  const stop = picked < 0 ? 0 : picked
  // Only on arrival: later picks move focus themselves. A frame later, so
  // the dialog's own focus keeper, which catches the button that left, has
  // spoken first.
  const arrival = useRef(focusOnArrival ? stop : -1)
  useEffect(() => {
    if (arrival.current < 0) return
    const frame = requestAnimationFrame(() => tiles.current[arrival.current]?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = CHOICES.length - 1
    const to = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0
          : event.key === 'End' ? last
            : null
    if (to === null) return
    event.preventDefault()
    onPick(CHOICES[to]!.value, 'key')
    tiles.current[to]?.focus()
  }
  return (
    <div className="k-mnt-uprev-dialog__field">
      <span className="k-mnt-uprev-dialog__label" id={labelId}>Select below</span>
      <div aria-labelledby={labelId} className="k-uprev-window__choices" role="radiogroup">
        {CHOICES.map((choice, index) => (
          <button
            aria-checked={decision === choice.value}
            className="k-uprev-window__tile k-uprev-window__choice"
            data-picked={decision === choice.value || undefined}
            disabled={disabled}
            key={choice.value}
            onClick={(event) => onPick(choice.value, event.detail === 0 ? 'key' : 'pointer')}
            onKeyDown={(event) => move(event, index)}
            ref={(element) => { tiles.current[index] = element }}
            role="radio"
            tabIndex={index === stop ? 0 : -1}
            type="button"
          >
            <span className="k-uprev-window__tile-head">
              {choice.glyph}
              <span className="k-uprev-window__tile-title">{choice.label}</span>
              <span aria-hidden="true" className="k-uprev-window__radio" />
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** The empty send-back field's line, the prototype's own. */
const SEND_BACK_PLACEHOLDER = 'The rib fillet is under the FEA minimum…'

/** "What has to change?", shown with Send back; a returned line takes its caret at the end. */
export function UprevAnswerField({
  autoFocus,
  disabled,
  onText,
  text,
}: {
  /** Send back picked by pointer, or a return with its line: the field takes focus. */
  autoFocus: boolean
  disabled: boolean
  onText: (text: string) => void
  text: string
}) {
  const id = useId()
  const placed = useRef(false)
  return (
    <div className="k-mnt-uprev-dialog__field">
      <label className="k-mnt-uprev-dialog__label" htmlFor={id}>What has to change?</label>
      <textarea
        autoFocus={autoFocus && !disabled}
        className="k-mnt-uprev-dialog__textarea k-uprev-window__reply"
        disabled={disabled}
        id={id}
        maxLength={SEND_BACK_LIMIT}
        onChange={(event) => onText(event.target.value)}
        placeholder={SEND_BACK_PLACEHOLDER}
        onFocus={(event) => {
          if (placed.current) return
          placed.current = true
          const end = event.currentTarget.value.length
          event.currentTarget.setSelectionRange(end, end)
        }}
        value={text}
      />
    </div>
  )
}

/** Send-back creates a human Blocker, so its Issue assessment is a separate choice. */
export function UprevSeverityField({
  disabled,
  onPick,
  value,
}: {
  disabled: boolean
  onPick: (severity: IssuePinSeverityWire) => void
  value: IssuePinSeverityWire | null
}) {
  const id = useId()
  const tiles = useRef<(HTMLButtonElement | null)[]>([])
  const picked = ISSUE_SEVERITY_OPTIONS.findIndex((choice) => choice.value === value)
  const stop = picked < 0 ? 0 : picked
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = ISSUE_SEVERITY_OPTIONS.length - 1
    const to = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0
          : event.key === 'End' ? last
            : null
    if (to === null) return
    event.preventDefault()
    onPick(ISSUE_SEVERITY_OPTIONS[to]!.value)
    tiles.current[to]?.focus()
  }
  return (
    <div className="k-mnt-uprev-dialog__field">
      <span className="k-mnt-uprev-dialog__label" id={id}>Severity</span>
      <div aria-labelledby={id} className="k-uprev-window__choices" role="radiogroup">
        {ISSUE_SEVERITY_OPTIONS.map(({ value: candidate, label }, index) => (
          <button
            aria-checked={value === candidate}
            className="k-uprev-window__tile k-uprev-window__choice"
            data-picked={value === candidate || undefined}
            disabled={disabled}
            key={candidate}
            onClick={() => onPick(candidate)}
            onKeyDown={(event) => move(event, index)}
            ref={(element) => { tiles.current[index] = element }}
            role="radio"
            tabIndex={index === stop ? 0 : -1}
            type="button"
          >{label}</button>
        ))}
      </div>
    </div>
  )
}

/** "Still open" with its issue and task chips; nothing at zero (R72). */
export function UprevStillOpenChips({ stillOpen }: { stillOpen: DraftStillOpen }) {
  if (stillOpen.issues === 0 && stillOpen.tasks === 0) return null
  return (
    <div className="k-mnt-uprev-dialog__field">
      <span className="k-mnt-uprev-dialog__label">Still open</span>
      <div className="k-uprev-window__chips">
        {stillOpen.issues > 0 ? (
          <span className="k-uprev-window__chip">
            <KyumiIcon aria-hidden="true" name="thread" />
            {countWord(stillOpen.issues, 'issue')}
          </span>
        ) : null}
        {stillOpen.tasks > 0 ? (
          <span className="k-uprev-window__chip">
            <KyumiIcon aria-hidden="true" name="recent" />
            {countWord(stillOpen.tasks, 'task')}
          </span>
        ) : null}
      </div>
    </div>
  )
}

/**
 * The Approved state (spec "Approve, and the last answer releases"; the
 * prototype's 6A-c, 6B-c): "Rev 3 approved", who it still waits on, then
 * the Files rows as the Send step writes them, pushed to the foot of the body.
 * The dock fills `under` with its "Revision Update" note, which the window
 * keeps above the approved line instead (R338).
 */
export function UprevApprovedBody({
  files,
  revision,
  under,
  waitingOn,
}: {
  files: readonly UprevFileRowData[]
  revision: number
  under?: ReactNode
  waitingOn: string | null
}) {
  return (
    <>
      <p className="k-uprev-window__approved" role="status">
        <KyumiIcon aria-hidden="true" name="check" />
        Rev {revision} approved
      </p>
      {waitingOn ? <p className="k-uprev-window__text">{waitingOn}</p> : null}
      {under}
      {files.length > 0 ? (
        <div className="k-mnt-uprev-dialog__field k-uprev-window__foot-field">
          <span className="k-mnt-uprev-dialog__label">Files</span>
          <div className="k-uprev-window__rows">
            {files.map((file) => <UprevFileRow key={file.key} meta={file.meta} name={file.name} />)}
          </div>
        </div>
      ) : null}
    </>
  )
}
