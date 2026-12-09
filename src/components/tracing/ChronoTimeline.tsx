import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { ChevronDown, Clock3 } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  effectiveThreadTitleAt,
  formatTimestamp,
  labelFromKey,
  reviewDecisionOutcomeLabel,
  threadRenamesByThread,
  timelineTypeForEvent,
  type ReportEvent,
  type TimelineEntryType,
} from '@/lib/report-parsing'

const TYPE_DOT: Record<TimelineEntryType, string> = {
  file: 'bg-[#2563EB]',
  dfm: 'bg-[#D97706]',
  message: 'bg-[#D97706]',
  review: 'bg-[#7C3AED]',
  decision: 'bg-[#16A34A]',
  other: 'bg-[#9A9285]',
}

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'file', label: 'Files' },
  { key: 'dfm', label: 'DFM Issues' },
  { key: 'decision', label: 'Decisions' },
  { key: 'review', label: 'Reviews' },
] as const

type FilterKey = (typeof FILTERS)[number]['key']

function matchesFilter(type: TimelineEntryType, filter: FilterKey): boolean {
  if (filter === 'all') return true
  if (filter === 'dfm') return type === 'dfm' || type === 'message'
  return type === filter
}

function dayKey(event: ReportEvent): string {
  return event.eventAt ? event.eventAt.slice(0, 10) : 'undated'
}

function dayHeading(key: string): string {
  if (key === 'undated') return 'Undated events'
  return new Date(`${key}T00:00:00`).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

export interface ChronoTimelineHandle {
  scrollToEvent: (eventId: string) => void
}

export const ChronoTimeline = forwardRef<ChronoTimelineHandle, { events: ReportEvent[] }>(
  function ChronoTimeline({ events }, ref) {
    const [filter, setFilter] = useState<FilterKey>('all')
    const [expanded, setExpanded] = useState(false)
    const [flashedId, setFlashedId] = useState<string | null>(null)
    const eventRefs = useRef(new Map<string, HTMLDivElement>())
    const flashTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    useImperativeHandle(ref, () => ({
      scrollToEvent: (eventId: string) => {
        // The timeline can be collapsed; expand it (and clear any active filter)
        // so the target row is mounted before we try to scroll to it.
        setExpanded(true)
        setFilter('all')
        // Wait one frame so the expand + filter reset re-render the target row first.
        requestAnimationFrame(() => {
          const node = eventRefs.current.get(eventId)
          if (!node) return
          node.scrollIntoView({ behavior: 'smooth', block: 'center' })
          setFlashedId(eventId)
          if (flashTimeoutRef.current) clearTimeout(flashTimeoutRef.current)
          flashTimeoutRef.current = setTimeout(() => setFlashedId(null), 2000)
        })
      },
    }), [])

    const typed = useMemo(
      () => events.map((event) => ({ event, type: timelineTypeForEvent(event) })),
      [events],
    )

    // A review decision's headline is its result (Accepted / Modifications
    // requested / Rejected), not the reviewer's note - the note belongs in the
    // body. The deterministic outcome lives in metadata, so this also corrects
    // reports generated before the backend summary fix.
    const titleByEvent = useMemo(() => {
      const map = new Map<string, string>()
      for (const event of events) {
        if (event.eventType === 'review_decision_recorded') {
          const outcome = typeof event.metadata.outcome === 'string' ? event.metadata.outcome : null
          map.set(event.eventId, reviewDecisionOutcomeLabel(outcome) ?? event.summary)
        } else {
          map.set(event.eventId, event.summary)
        }
      }
      return map
    }, [events])

    // A thread's title changes over time, so label each event with the title it
    // had at that event's moment (not the thread's latest name) by replaying the
    // rename history. Rename events themselves are shown as old → new below.
    const displayTitleByEvent = useMemo(() => {
      const renames = threadRenamesByThread(events)
      const map = new Map<string, string | null>()
      for (const event of events) {
        map.set(
          event.eventId,
          effectiveThreadTitleAt(event.threadId ? renames.get(event.threadId) : undefined, event.eventAt, event.issueTitle),
        )
      }
      return map
    }, [events])

    const counts = useMemo(() => {
      const result = {} as Record<FilterKey, number>
      for (const { key } of FILTERS) {
        result[key] = typed.filter(({ type }) => matchesFilter(type, key)).length
      }
      return result
    }, [typed])

    const groups = useMemo(() => {
      const filtered = typed.filter(({ type }) => matchesFilter(type, filter))
      const byDay: { day: string; entries: typeof filtered }[] = []
      for (const entry of filtered) {
        const key = dayKey(entry.event)
        const group = byDay.find((candidate) => candidate.day === key)
        if (group) group.entries.push(entry)
        else byDay.push({ day: key, entries: [entry] })
      }
      return byDay
    }, [typed, filter])

    return (
      <section aria-label="Chronological timeline" className="rounded-2xl border border-border bg-background p-6">
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          aria-controls="chrono-timeline-body"
          className="flex w-full items-center gap-2 text-left"
        >
          <Clock3 className="h-5 w-5 shrink-0 text-primary" />
          <h2 className="text-lg font-semibold tracking-tight text-foreground">Chronological timeline</h2>
          <ChevronDown
            aria-hidden
            className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-180')}
          />
          <span className="ml-auto text-xs font-medium text-muted-foreground">
            {expanded ? 'Hide' : `Show ${events.length} ${events.length === 1 ? 'event' : 'events'}`}
          </span>
        </button>

        {expanded && (
          <div id="chrono-timeline-body">
            <div role="tablist" aria-label="Filter timeline" className="mt-4 flex flex-wrap gap-1.5">
              {FILTERS.map(({ key, label }) => (
                <button
                  key={key}
                  role="tab"
                  aria-selected={filter === key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    filter === key
                      ? 'border-primary bg-accent text-primary'
                      : 'border-border text-muted-foreground hover:border-border',
                  )}
                >
                  {label}
                  <span className="rounded-full bg-muted px-1.5 text-[10px] font-semibold text-foreground">{counts[key]}</span>
                </button>
              ))}
            </div>

            <div className="mt-4 space-y-5">
              {groups.length === 0 && (
                <p className="rounded-xl border border-dashed border-border bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
                  No events match this filter.
                </p>
              )}
              {groups.map((group) => (
                <div key={group.day}>
                  <p className="sticky top-0 z-10 bg-background py-1 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                    {dayHeading(group.day)}
                  </p>
                  <div className="mt-2 space-y-3 border-l-2 border-primary pl-4">
                    {group.entries.map(({ event, type }) => (
                      <div
                        key={event.eventId}
                        ref={(node) => {
                          if (node) eventRefs.current.set(event.eventId, node)
                          else eventRefs.current.delete(event.eventId)
                        }}
                        className={cn(
                          'relative rounded-lg px-3 py-2 transition-colors',
                          flashedId === event.eventId ? 'bg-accent ring-1 ring-ring' : 'hover:bg-muted',
                        )}
                      >
                        <span aria-hidden className={cn('absolute -left-[23px] top-3 h-2.5 w-2.5 rounded-full ring-2 ring-white', TYPE_DOT[type])} />
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                          <p className="text-sm font-semibold text-foreground">{titleByEvent.get(event.eventId) ?? event.summary}</p>
                          {event.actorDisplayName && (
                            <span className="text-xs text-muted-foreground">{event.actorDisplayName}</span>
                          )}
                        </div>
                        {event.eventType === 'thread_title_renamed' && event.oldTitle && event.newTitle ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            <span className="text-muted-foreground line-through">{event.oldTitle}</span>
                            <span aria-hidden> → </span>
                            <span className="font-medium text-foreground">{event.newTitle}</span>
                            {event.fileName && <span className="text-muted-foreground"> · {event.fileName}</span>}
                          </p>
                        ) : displayTitleByEvent.get(event.eventId) ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            on {displayTitleByEvent.get(event.eventId)}{event.isGdt ? ' · GD&T' : ''}
                            {event.fileName && <span className="text-muted-foreground"> · {event.fileName}</span>}
                          </p>
                        ) : null}
                        <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                          {labelFromKey(event.eventType)} · {formatTimestamp(event.eventAt)}
                        </p>
                        {event.bodyExcerpt && (
                          <p className="mt-1.5 rounded-lg border-l-2 border-border bg-muted px-3 py-1.5 text-xs leading-relaxed text-foreground">
                            {event.bodyExcerpt}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    )
  },
)
