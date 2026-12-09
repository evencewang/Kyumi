import { useEffect, useId, useRef, useState } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import type { IssuePinSeverityWire } from '@/features/_shared'

import type { MasterNodeTreePinGeometry } from '../../side-card/issue-collaboration'
import type { MasterNodeTreeIssueProjection } from '../../side-card/types'
import { TaskFieldLabel } from '../../side-card/components/TaskFormParts'
import { PIN_SEVERITIES, pinRefusalIsFinal, pinRefusalLine } from '../lib/pin-words'
import type { MasterNodeTreePinAsk } from '../types'

import '../../side-card/side-card.css'

/**
 * What placing a pin asks once it is down, in the viewer (R168, F9): the
 * severity, Critical · Major · Minor, and for a new Finding its title and
 * required description, then
 * Place pin. Another click on the model moves the pin before it is placed;
 * Cancel lets it go and the viewer waits for a click again. A refusal says
 * its one line and the same button retries (principle 13). The compact
 * dialog, with the composer's kind tabs, field and title words.
 */
export function PinPlacingForm({
  ask,
  geometry,
  onBusyChange,
  onCancel,
  onPlaced,
  onSeverityChange,
}: {
  ask: MasterNodeTreePinAsk
  geometry: MasterNodeTreePinGeometry
  /** The command is in flight: the viewer holds Escape and the toggle while it is. */
  onBusyChange?: (busy: boolean) => void
  /** The severity as it is picked, so the spot on the view takes its colour. */
  onSeverityChange?: (severity: IssuePinSeverityWire | null) => void
  onCancel: () => void
  onPlaced: (issue?: MasterNodeTreeIssueProjection) => void
}) {
  const titleId = useId()
  const severityLabelId = useId()
  const fieldId = useId()
  const descriptionId = useId()
  const [severity, setSeverity] = useState<IssuePinSeverityWire | null>(ask.severity)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [running, setRunning] = useState(false)
  const [line, setLine] = useState<string | null>(null)
  // A refusal the same button cannot undo: the ask says it and offers Close.
  const [final, setFinal] = useState(false)
  const form = useRef<HTMLElement>(null)
  const group = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // The group takes the focus, not a severity: Enter on a focused radio
    // would pick Critical instead of placing (review, smoothness 11).
    group.current?.focus()
  }, [])
  // A radio group moves with the arrows, and only the live one is tabbed to.
  const move = (index: number, step: number) => {
    const next = PIN_SEVERITIES[(index + step + PIN_SEVERITIES.length) % PIN_SEVERITIES.length]!
    setSeverity(next.value)
    onSeverityChange?.(next.value)
    const radios = group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    radios?.[(index + step + PIN_SEVERITIES.length) % PIN_SEVERITIES.length]?.focus()
  }
  const ready = severity !== null
    && (!ask.title || (title.trim().length > 0 && body.trim().length > 0)) && !running

  const place = async () => {
    if (!ready || severity === null) return
    setRunning(true)
    onBusyChange?.(true)
    setLine(null)
    // The command owns the keyboard while it runs. Both buttons go dead under
    // it, and the browser drops a disabled button's focus to the body, where
    // the form's own Escape never sees it: the ask itself takes the focus.
    form.current?.focus()
    try {
      const issue = await ask.commit({ geometry, severity, title: title.trim(), body: body.trim() })
      if (issue) onPlaced(issue)
      else onPlaced()
    } catch (error) {
      setLine(pinRefusalLine(error))
      setFinal(pinRefusalIsFinal(error))
    } finally {
      setRunning(false)
      onBusyChange?.(false)
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="animate-popover-in-250 k-mnt-v1-9 k-mnt-compact-dialog k-dialog mnt-viewer-takeover__pin-form"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        // The form first: Escape lets the pin go and the viewer stays, but
        // not while the pin is being placed.
        event.preventDefault()
        event.stopPropagation()
        if (!running) onCancel()
      }}
      ref={form}
      role="dialog"
      tabIndex={-1}
    >
      <header className="k-mnt-compact-dialog__header">
        <h2 className="k-mnt-compact-dialog__title" id={titleId}>Place pin</h2>
      </header>
      <div className="k-mnt-compact-dialog__body">
        {/* E3: the composer's severity colours and live required marks:
            each mark shows while its field is unmet. */}
        <div className="k-mnt-side-card__field">
          <TaskFieldLabel id={severityLabelId} label="Severity" required={severity === null} />
          <div
            aria-labelledby={severityLabelId}
            aria-required="true"
            className="k-mnt-side-card__kind-tabs k-mnt-side-card__sev-tabs"
            onKeyDown={(event) => {
              const index = PIN_SEVERITIES.findIndex((option) => option.value === severity)
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault()
                move(index < 0 ? -1 : index, 1)
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault()
                move(index < 0 ? PIN_SEVERITIES.length : index, -1)
              }
            }}
            ref={group}
            role="radiogroup"
            tabIndex={severity === null ? 0 : -1}
          >
            {PIN_SEVERITIES.map((option, index) => (
              <button
                aria-checked={severity === option.value}
                className="k-mnt-side-card__kind-tab"
                data-sev={option.mark}
                disabled={running}
                key={option.value}
                onClick={() => {
                  setSeverity(option.value)
                  onSeverityChange?.(option.value)
                }}
                role="radio"
                tabIndex={severity === option.value || (severity === null && index === 0) ? 0 : -1}
                type="button"
              >
                <span aria-hidden="true" className="k-mnt-side-card__sev-dot" />
                {option.label}
              </button>
            ))}
          </div>
        </div>
        {ask.title ? (
          <>
            <div className="k-mnt-side-card__field">
              <TaskFieldLabel htmlFor={fieldId} label="Title" required={!title.trim()} />
              <input
                aria-required="true"
                className="k-input k-mnt-side-card__compose-input"
                disabled={running}
                id={fieldId}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  void place()
                }}
                placeholder="What is the issue about?"
                value={title}
              />
            </div>
            <div className="k-mnt-side-card__field">
              <TaskFieldLabel htmlFor={descriptionId} label="Description" required={!body.trim()} />
              <textarea
                aria-required="true"
                className="k-input k-mnt-side-card__compose-textarea"
                disabled={running}
                id={descriptionId}
                onChange={(event) => setBody(event.target.value)}
                placeholder="Add some detail."
                value={body}
              />
            </div>
          </>
        ) : null}
      </div>
      {line ? <p className="k-mnt-compact-dialog__error" role="alert">{line}</p> : null}
      <footer className="k-mnt-compact-dialog__footer">
        {final ? null : (
          <KyumiButton disabled={running} onClick={onCancel} variant="ghost">Cancel</KyumiButton>
        )}
        {final ? (
          <KyumiButton onClick={onCancel} variant="primary">Close</KyumiButton>
        ) : (
          <KyumiButton
            aria-busy={running || undefined}
            disabled={!ready}
            onClick={() => { void place() }}
            variant="primary"
          >
            {running ? 'Placing…' : 'Place pin'}
          </KyumiButton>
        )}
      </footer>
    </section>
  )
}
