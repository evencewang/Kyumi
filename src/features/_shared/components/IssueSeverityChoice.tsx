import { useId } from 'react'

import type { IssuePinSeverityWire } from '../transport/collaboration-runtime-client'
import { ISSUE_SEVERITY_OPTIONS } from '../lib/issue-severity-options'

/** The severity mark's level for a wire value, as the side card names it. */
const SEVERITY_LEVEL: Record<IssuePinSeverityWire, 'critical' | 'major' | 'minor'> = {
  crit: 'critical',
  maj: 'major',
  min: 'minor',
}

/**
 * A human choice starts empty; DFM priority and Issue kind never choose it.
 *
 * `tone` (E3, the Issue composer and the viewer's pin form): each option
 * shows its name and a small dot in its own colour at rest, and takes its
 * tint and a 1px border in that colour once picked. `required` marks the
 * group required: the red `*` after the label while nothing is picked, and
 * `aria-required` on the group.
 */
export function IssueSeverityChoice({
  disabled = false,
  label = 'Severity',
  onChange,
  required = false,
  tone = false,
  value,
}: {
  disabled?: boolean
  label?: string
  onChange: (severity: IssuePinSeverityWire) => void
  required?: boolean
  tone?: boolean
  value: IssuePinSeverityWire | null
}) {
  const id = useId()
  return (
    <div className="k-mnt-side-card__field">
      {required ? (
        <span className="k-mnt-side-card__label-row">
          <span className="k-mnt-side-card__rail-label" id={id}>{label}</span>
          {value ? null : <span aria-hidden="true" className="k-mnt-side-card__required">*</span>}
        </span>
      ) : <span className="k-mnt-side-card__rail-label" id={id}>{label}</span>}
      <div
        aria-labelledby={id}
        aria-required={required || undefined}
        className={`k-mnt-side-card__kind-tabs${tone ? ' k-mnt-side-card__sev-tabs' : ''}`}
        data-issue-severity
        role="radiogroup"
      >
        {ISSUE_SEVERITY_OPTIONS.map(({ value: candidate, label: word }, index) => (
          <button
            aria-checked={value === candidate}
            className="k-mnt-side-card__kind-tab"
            data-sev={tone ? SEVERITY_LEVEL[candidate] : undefined}
            disabled={disabled}
            key={candidate}
            onClick={() => onChange(candidate)}
            onKeyDown={(event) => {
              const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
                : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
              if (!delta) return
              event.preventDefault()
              const next = (index + delta + ISSUE_SEVERITY_OPTIONS.length) % ISSUE_SEVERITY_OPTIONS.length
              onChange(ISSUE_SEVERITY_OPTIONS[next]!.value)
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
            }}
            role="radio"
            tabIndex={value === candidate || (!value && index === 0) ? 0 : -1}
            type="button"
          >
            {tone ? <span aria-hidden="true" className="k-mnt-side-card__sev-dot" /> : null}
            {word}
          </button>
        ))}
      </div>
    </div>
  )
}
