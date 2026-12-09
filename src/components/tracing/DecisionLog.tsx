import { useMemo, useState } from 'react'
import { ArrowDownUp, ArrowRight, Check, ChevronRight, Paperclip, Scale, Search, Users, X } from 'lucide-react'
import { DatePicker } from '@/components/ui/date-picker'
import { cn } from '@/lib/utils'
import { avatarColorFor, initialsFor, roleLabelFor } from '@/lib/author-utils'
import type { OrgRoleKey, ProjectRoleKey } from '@/types'
import {
  decisionSortDate,
  formatDate,
  outcomeTone,
  text,
  type AiDecision,
  type AiDecisionOutcome,
  type ReportEvent,
} from '@/lib/report-parsing'

const ALL_OUTCOMES: readonly AiDecisionOutcome[] = ['approved', 'rejected', 'deferred', 'changed']
const OUTCOME_LABEL: Record<AiDecisionOutcome, string> = {
  approved: 'Approved',
  rejected: 'Rejected',
  deferred: 'Deferred',
  changed: 'Changed',
}

type SortKey = 'date' | 'milestone' | 'decider' | 'outcome'

interface DecisionLogProps {
  decisions: AiDecision[]
  /** decision_log === null → the run predates decision extraction. */
  hasDecisionLog: boolean
  milestoneCodes: string[]
  eventsById: Map<string, ReportEvent>
  onEventClick?: (eventId: string) => void
}

interface PersonInvolved {
  name: string
  roleLabel: string | null
}

interface LinkedArtifact {
  key: string
  name: string
  eventId: string
}

interface DecisionRow {
  decision: AiDecision
  id: string
  sortDate: string | null
  citedEvents: ReportEvent[]
  excerpt: { author: string | null; text: string } | null
  people: PersonInvolved[]
  artifacts: LinkedArtifact[]
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
        active
          ? 'border-primary bg-accent text-primary'
          : 'border-border bg-background text-muted-foreground hover:border-border',
      )}
    >
      {active && <Check className="h-3 w-3" />}
      {children}
    </button>
  )
}

/** A bordered, labelled partition used to separate each part of an expanded
 *  decision (rationale, impact, people, artifacts…) for readability. */
function Field({
  label,
  icon,
  children,
}: {
  label: string
  icon?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="rounded-xl border border-border bg-muted px-4 py-3">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        {icon}
        {label}
      </p>
      <div className="mt-1.5 text-sm leading-relaxed text-foreground">{children}</div>
    </div>
  )
}

function DecisionCard({
  row,
  expanded,
  onToggle,
  onEventClick,
}: {
  row: DecisionRow
  expanded: boolean
  onToggle: () => void
  onEventClick?: (eventId: string) => void
}) {
  const { decision } = row
  return (
    <article className={cn('rounded-xl border bg-background transition-colors', expanded ? 'border-border' : 'border-border')}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <ChevronRight className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
          <Scale className="h-4.5 w-4.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-foreground">{decision.title}</span>
            {decision.change && (
              <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {decision.change.from_value} <ArrowRight className="h-2.5 w-2.5" /> {decision.change.to_value}
              </span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{decision.rationale}</span>
        </span>
        <span className="hidden shrink-0 items-center gap-1.5 sm:flex">
          {decision.milestone_code && (
            <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase text-foreground">
              {decision.milestone_code}
            </span>
          )}
          <span className={cn('rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase', outcomeTone[decision.outcome])}>
            {OUTCOME_LABEL[decision.outcome]}
          </span>
        </span>
        <span className="hidden shrink-0 text-right md:block">
          <span className="block font-mono text-[11px] text-muted-foreground">{row.sortDate ? formatDate(row.sortDate) : '-'}</span>
          {decision.decider_hint && (
            <span className="mt-0.5 flex items-center justify-end gap-1.5">
              <span
                aria-hidden
                className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-semibold text-white"
                style={{ backgroundColor: avatarColorFor(decision.decider_hint) }}
              >
                {initialsFor(decision.decider_hint)}
              </span>
              <span className="text-xs text-foreground">{decision.decider_hint}</span>
            </span>
          )}
        </span>
      </button>

      {expanded && (
        <div className="space-y-2.5 border-t border-border px-5 py-4">
          <Field label="Rationale">
            <p>{decision.rationale}</p>
          </Field>

          <Field label="Impact - who and what is affected">
            <p>{decision.impact}</p>
          </Field>

          {decision.key_takeaways.length > 0 && (
            <Field label="Key takeaways">
              <ul className="list-disc space-y-1 pl-4">
                {decision.key_takeaways.map((takeaway, index) => (
                  <li key={index}>{takeaway}</li>
                ))}
              </ul>
            </Field>
          )}

          {(row.people.length > 0 || row.artifacts.length > 0) && (
            <div className="grid gap-2.5 md:grid-cols-2">
              {row.people.length > 0 && (
                <Field label="People involved" icon={<Users className="h-3 w-3" />}>
                  <div className="flex flex-wrap gap-1.5">
                    {row.people.map((person) => (
                      <span
                        key={person.name}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background py-0.5 pl-0.5 pr-2.5"
                      >
                        <span
                          aria-hidden
                          className="flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                          style={{ backgroundColor: avatarColorFor(person.name) }}
                        >
                          {initialsFor(person.name)}
                        </span>
                        <span className="text-xs font-medium text-foreground">{person.name}</span>
                        {person.roleLabel && <span className="text-[10px] text-muted-foreground">· {person.roleLabel}</span>}
                      </span>
                    ))}
                  </div>
                </Field>
              )}
              {row.artifacts.length > 0 && (
                <Field label="Linked artifacts" icon={<Paperclip className="h-3 w-3" />}>
                  <div className="flex flex-wrap gap-1.5">
                    {row.artifacts.map((artifact) => (
                      <button
                        key={artifact.key}
                        type="button"
                        onClick={() => onEventClick?.(artifact.eventId)}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:border-primary hover:text-primary"
                      >
                        <Paperclip className="h-3 w-3 shrink-0 text-muted-foreground" />
                        <span className="truncate">{artifact.name}</span>
                      </button>
                    ))}
                  </div>
                </Field>
              )}
            </div>
          )}

          {row.citedEvents.length > 0 && (
            <Field label="Source events">
              <div className="flex flex-wrap gap-1.5">
                {row.citedEvents.map((event) => (
                  <button
                    key={event.eventId}
                    type="button"
                    onClick={() => onEventClick?.(event.eventId)}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:border-primary hover:text-primary"
                  >
                    <span className="truncate">{event.issueTitle ?? event.summary}</span>
                  </button>
                ))}
              </div>
            </Field>
          )}

          {row.excerpt && (
            <blockquote className="rounded-xl border-l-2 border-primary bg-muted px-4 py-3 text-sm leading-relaxed text-foreground">
              {row.excerpt.author && <span className="mb-1 block text-xs font-semibold text-primary">{row.excerpt.author}</span>}
              {row.excerpt.text}
            </blockquote>
          )}

          <p className="text-[11px] text-muted-foreground">AI-extracted from the project record · non-authoritative - verify against the cited events.</p>
        </div>
      )}
    </article>
  )
}

export function DecisionLog({ decisions, hasDecisionLog, milestoneCodes, eventsById, onEventClick }: DecisionLogProps) {
  const [milestones, setMilestones] = useState<Set<string>>(new Set())
  const [outcomes, setOutcomes] = useState<Set<AiDecisionOutcome>>(new Set())
  const [decider, setDecider] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' })
  const [openIds, setOpenIds] = useState<Set<string>>(new Set())

  // File names live on upload/revision events; thread and review events only
  // carry the file id. Cross-reference so an artifact cited by any event type
  // resolves to a human-readable name.
  const fileNamesById = useMemo(() => {
    const map = new Map<string, string>()
    for (const event of eventsById.values()) {
      const name = text(event.metadata.file_name)
      if (!name) continue
      if (event.fileId && !map.has(event.fileId)) map.set(event.fileId, name)
      if (event.fileVersionId && !map.has(event.fileVersionId)) map.set(event.fileVersionId, name)
    }
    return map
  }, [eventsById])

  const rows = useMemo<DecisionRow[]>(() => decisions.map((decision, index) => {
    const citedEvents = decision.event_ids
      .map((id) => eventsById.get(id))
      .filter((event): event is ReportEvent => !!event)
    const excerptEvent = citedEvents.find((event) => !!event.bodyExcerpt)

    // Blast radius + linked artifacts are derived from the decision's own cited
    // events - grounded in the deterministic payload, never AI-invented.
    const people: PersonInvolved[] = []
    const seenPeople = new Set<string>()
    for (const event of citedEvents) {
      const name = event.actorDisplayName
      if (!name || seenPeople.has(name.toLowerCase())) continue
      seenPeople.add(name.toLowerCase())
      people.push({
        name,
        roleLabel: roleLabelFor(
          event.actorProjectRoleKey as ProjectRoleKey | null,
          event.actorOrgRoleKey as OrgRoleKey | null,
        ) ?? null,
      })
    }

    const artifacts: LinkedArtifact[] = []
    const seenArtifacts = new Set<string>()
    for (const event of citedEvents) {
      const fileKey = event.fileId ?? event.fileVersionId
      if (!fileKey || seenArtifacts.has(fileKey)) continue
      const name = (event.fileId ? fileNamesById.get(event.fileId) : undefined)
        ?? (event.fileVersionId ? fileNamesById.get(event.fileVersionId) : undefined)
        ?? text(event.metadata.file_name)
      if (!name) continue
      seenArtifacts.add(fileKey)
      artifacts.push({ key: fileKey, name, eventId: event.eventId })
    }

    return {
      decision,
      id: `decision-${index}`,
      sortDate: decisionSortDate(decision, eventsById),
      citedEvents,
      excerpt: excerptEvent?.bodyExcerpt
        ? { author: excerptEvent.actorDisplayName, text: excerptEvent.bodyExcerpt }
        : null,
      people,
      artifacts,
    }
  }), [decisions, eventsById, fileNamesById])

  const deciders = useMemo(() => {
    const names = new Set<string>()
    for (const row of rows) {
      if (row.decision.decider_hint) names.add(row.decision.decider_hint)
    }
    return Array.from(names).sort()
  }, [rows])

  const filtered = useMemo(() => {
    const matches = rows.filter((row) => {
      const { decision } = row
      if (milestones.size > 0 && (
        !decision.milestone_code || !milestones.has(decision.milestone_code)
      )) return false
      if (outcomes.size > 0 && !outcomes.has(decision.outcome)) return false
      if (decider !== 'all' && decision.decider_hint !== decider) return false
      const dateKey = row.sortDate?.slice(0, 10) ?? null
      if (from && (!dateKey || dateKey < from)) return false
      if (to && (!dateKey || dateKey > to)) return false
      if (query.trim()) {
        const haystack = `${decision.title} ${decision.rationale} ${decision.impact} ${decision.key_takeaways.join(' ')}`.toLowerCase()
        if (!haystack.includes(query.trim().toLowerCase())) return false
      }
      return true
    })

    const dir = sort.dir === 'asc' ? 1 : -1
    return [...matches].sort((a, b) => {
      let left: string | number = ''
      let right: string | number = ''
      if (sort.key === 'date') {
        left = a.sortDate ?? ''
        right = b.sortDate ?? ''
      } else if (sort.key === 'milestone') {
        left = milestoneCodes.indexOf(a.decision.milestone_code ?? '')
        right = milestoneCodes.indexOf(b.decision.milestone_code ?? '')
      } else if (sort.key === 'decider') {
        left = a.decision.decider_hint ?? ''
        right = b.decision.decider_hint ?? ''
      } else {
        left = a.decision.outcome
        right = b.decision.outcome
      }
      if (left < right) return -dir
      if (left > right) return dir
      return 0
    })
  }, [rows, milestones, outcomes, decider, from, to, query, sort, milestoneCodes])

  const activeFilterCount = milestones.size + outcomes.size
    + (decider !== 'all' ? 1 : 0) + (from ? 1 : 0) + (to ? 1 : 0) + (query ? 1 : 0)

  const clearAll = () => {
    setMilestones(new Set())
    setOutcomes(new Set())
    setDecider('all')
    setFrom('')
    setTo('')
    setQuery('')
  }

  const toggleInSet = <T,>(value: T, current: Set<T>, setter: (next: Set<T>) => void) => {
    const next = new Set(current)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    setter(next)
  }

  const setSortKey = (key: SortKey) =>
    setSort((prev) => ({ key, dir: prev.key === key && prev.dir === 'desc' ? 'asc' : 'desc' }))

  if (!hasDecisionLog) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-muted px-5 py-8 text-center">
        <Scale className="mx-auto h-7 w-7 text-muted-foreground" />
        <p className="mt-2 text-sm font-medium text-foreground">This report predates decision extraction.</p>
        <p className="mt-1 text-xs text-muted-foreground">Regenerate the report to build the engineering decision log.</p>
      </div>
    )
  }

  return (
    <div>
      <div className="rounded-xl border border-border bg-muted p-4">
        <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search decision titles and rationale…"
            className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="text-muted-foreground hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Milestone</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {milestoneCodes.map((code) => (
                <FilterChip key={code} active={milestones.has(code)} onClick={() => toggleInSet(code, milestones, setMilestones)}>
                  {code}
                </FilterChip>
              ))}
            </div>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Outcome</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {ALL_OUTCOMES.map((outcome) => (
                <FilterChip key={outcome} active={outcomes.has(outcome)} onClick={() => toggleInSet(outcome, outcomes, setOutcomes)}>
                  {OUTCOME_LABEL[outcome]}
                </FilterChip>
              ))}
            </div>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Decider</p>
            <select
              value={decider}
              onChange={(event) => setDecider(event.target.value)}
              aria-label="Filter by decider"
              className="mt-1.5 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
            >
              <option value="all">Anyone</option>
              {deciders.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Date range</p>
            <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
              <DatePicker
                value={from}
                onChange={setFrom}
                placeholder="From"
                aria-label="From date"
                className="mt-0 border-border px-2.5 py-1.5 text-foreground"
              />
              <span className="text-muted-foreground">–</span>
              <DatePicker
                value={to}
                onChange={setTo}
                placeholder="To"
                aria-label="To date"
                className="mt-0 border-border px-2.5 py-1.5 text-foreground"
              />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <div className="flex items-center gap-3">
          <span className="text-foreground" data-testid="decision-count"><strong>{filtered.length}</strong> decision{filtered.length === 1 ? '' : 's'}</span>
          {activeFilterCount > 0 && (
            <button type="button" onClick={clearAll} className="text-xs font-medium text-primary hover:text-primary">
              Clear {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'}
            </button>
          )}
        </div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <ArrowDownUp className="h-3.5 w-3.5" />
          <span>Sort:</span>
          {(['date', 'milestone', 'decider', 'outcome'] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setSortKey(key)}
              className={cn(
                'rounded-md px-2 py-1 font-medium capitalize',
                sort.key === key ? 'bg-muted text-foreground' : 'hover:text-foreground',
              )}
            >
              {key}{sort.key === key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-muted px-5 py-8 text-center">
            <Scale className="mx-auto h-7 w-7 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium text-foreground">
              {decisions.length === 0
                ? 'No engineering decisions traced in this record yet.'
                : 'No decisions match these filters.'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {decisions.length === 0
                ? 'Decisions appear here as DFM issues and reviews settle changes.'
                : 'Try clearing filters or adjusting your search.'}
            </p>
          </div>
        ) : filtered.map((row) => (
          <DecisionCard
            key={row.id}
            row={row}
            expanded={openIds.has(row.id)}
            onToggle={() => toggleInSet(row.id, openIds, setOpenIds)}
            onEventClick={onEventClick}
          />
        ))}
      </div>
    </div>
  )
}
