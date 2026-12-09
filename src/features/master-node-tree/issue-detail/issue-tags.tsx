import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'

import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiMenu, KyumiMenuItem, KyumiMenuTrigger } from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'

import { severityLevel } from './issue-tag-options'

export function SeverityMark({ severity }: { severity: string | null | undefined }) {
  return <span aria-hidden="true"
    className={`k-mnt-side-card__severity-mark k-mnt-side-card__severity-mark--${severityLevel(severity)}`} />
}

/**
 * The pick-with-check menu: the choices under a trigger, the current one
 * carrying the check. A pick saves at once; picking the current one again
 * saves nothing. The rows are dead while `busy`. The Issue's tags and the
 * list's Pins menu take it.
 */
export function IssuePickMenu({ busy, name, onPick, options, trigger, value }: {
  busy: boolean
  name: string
  onPick: (value: string) => void
  options: readonly { value: string; label: string; lead: ReactNode }[]
  /** The menu's trigger element. */
  trigger: ReactNode
  value?: string | null
}) {
  return <KyumiMenu>
    {trigger}
    <KyumiMntMenuContent align="start" aria-label={name}>
      {options.map((option) => <KyumiMenuItem
        aria-current={option.value === value ? 'true' : undefined}
        className="mnt-viewer-issue-list__tag-item w-full text-left whitespace-nowrap"
        disabled={busy}
        key={option.value}
        nativeButton
        onClick={() => { if (!busy && option.value !== value) onPick(option.value) }}
        render={<button type="button" />}
      >
        {option.lead}<span>{option.label}</span>
        {option.value === value ? <KyumiIcon className="mnt-viewer-issue-list__tag-check" name="check" /> : null}
      </KyumiMenuItem>)}
    </KyumiMntMenuContent>
  </KyumiMenu>
}

/**
 * The Carries tag after Status (a3 3A, a4 2A, d 9A): while the Issue is
 * marked to move at the next release, an arrow and "Carries to Rev N" when
 * that revision's number is known (the tile slot's number, R38), else
 * "Carries forward". Read only on both cards.
 */
export function CarriesTag({ revision }: { revision: number | null }) {
  return <span className="mnt-viewer-issue-list__tag" data-tone="carry">
    <ArrowRight aria-hidden="true" className="mnt-viewer-issue-list__tag-glyph" />
    <span className="mnt-viewer-issue-list__tag-label">
      {revision !== null ? `Carries to Rev ${revision}` : 'Carries forward'}
    </span>
  </span>
}

/**
 * One tag of the Issue's tags row: its glyph or mark, the label, and while
 * it can change a chevron that opens its menu. A pick saves at once; the
 * current choice carries the check, and picking it again saves nothing.
 * The rows are dead while the discussion is busy. A tag that cannot change
 * shows no chevron and opens nothing. A label too long for the row (a
 * legacy kind's raw value) ends in an ellipsis inside the pill; its name
 * keeps the whole value.
 */
export function IssueTag({ busy, editable, label, lead, name, onPick, options, tone, value }: {
  busy: boolean
  editable: boolean
  label: string
  lead: ReactNode
  name: string
  onPick?: (value: string) => void
  options?: readonly { value: string; label: string; lead: ReactNode }[]
  tone: string
  value?: string | null
}) {
  if (!editable || !onPick || !options) {
    return <span className="mnt-viewer-issue-list__tag" data-tone={tone}>
      <span className="sr-only">{name}: </span>
      {lead}<span className="mnt-viewer-issue-list__tag-label">{label}</span>
    </span>
  }
  return <IssuePickMenu busy={busy} name={name} onPick={onPick} options={options} value={value}
    trigger={<KyumiMenuTrigger aria-label={`${name}: ${label}`} className="mnt-viewer-issue-list__tag" data-tone={tone}
      type="button">
      {lead}<span className="mnt-viewer-issue-list__tag-label">{label}</span>
      <KyumiIcon className="mnt-viewer-issue-list__caret" name="chevron" />
    </KyumiMenuTrigger>} />
}
