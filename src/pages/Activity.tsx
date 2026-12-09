import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Download } from 'lucide-react'
import { displayProjectIdentity } from '@/features/_shared'
import { InboxPanel, useInboxOpen } from '@/features/inbox'
import { cn } from '@/lib/utils'
import { csvDateStamp, downloadTextFile, toCsv } from '@/lib/export-csv'
import { useAllActivity } from '@/hooks/use-activity'

const filters = ['All', 'Files', 'Reviews', 'Decisions', 'System'] as const
type Filter = (typeof filters)[number]

function initialsFor(name: string): string {
  return name
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

function colorFor(name: string): string {
  if (name === 'System') return '#6B7280'
  if (name === 'Wei Zhang' || name === 'Mei Lin') return '#F59E0B'
  return '#0D9488'
}

function toFilter(action: string, entityType: string): Filter {
  const normalizedAction = action.toLowerCase()

  if (entityType.includes('file') || normalizedAction.includes('upload')) return 'Files'
  if (normalizedAction.includes('decision')) return 'Decisions'
  if (entityType.includes('review') || normalizedAction.includes('review')) return 'Reviews'
  if (normalizedAction.includes('resolved') || normalizedAction.includes('approved') || normalizedAction.includes('accepted')) return 'Decisions'
  return 'System'
}

function metadataText(metadata: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function outcomeLabel(value: unknown): string {
  switch (value) {
    case 'accepted':
      return 'Accepted'
    case 'modifications_requested':
      return 'Modifications requested'
    case 'rejected':
      return 'Rejected'
    default:
      return 'Decision recorded'
  }
}

function unresolvedIssueTotal(metadata: Record<string, unknown>): number | null {
  const snapshot = metadata.unresolved_issue_snapshot
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
  const total = (snapshot as Record<string, unknown>).total
  const parsed = typeof total === 'number' ? total : Number(total)
  return Number.isFinite(parsed) ? parsed : null
}

function decisionDetail(metadata: Record<string, unknown>): string | null {
  const details: string[] = []
  const submissionPackage = metadataText(metadata, ['submission_package_label', 'submission_label', 'package_label'])
  const fileName = metadataText(metadata, ['file_name'])
  const unresolvedTotal = unresolvedIssueTotal(metadata)
  const note = typeof metadata.decision_note === 'string' ? metadata.decision_note.trim() : ''

  if (submissionPackage) {
    details.push(`Submission package: ${submissionPackage}`)
  }
  if (fileName) {
    details.push(`File: ${fileName}`)
  }
  if (unresolvedTotal !== null) {
    details.push(`${unresolvedTotal} unresolved issue${unresolvedTotal === 1 ? '' : 's'} at decision time`)
  }
  if (note) {
    details.push(`Note: ${note}`)
  }

  return details.length ? details.join(' · ') : null
}

function actionCopy(action: string, metadata: Record<string, unknown>): string {
  if (action === 'review_decision_finalized') {
    const title = typeof metadata.review_title === 'string' ? metadata.review_title : 'review'
    return `finalized ${title}: ${outcomeLabel(metadata.outcome)}`
  }
  if (action === 'review_input_completed') {
    const title = typeof metadata.review_title === 'string' ? metadata.review_title : 'review'
    return `completed review input for ${title}`
  }
  return action.replaceAll('_', ' ')
}

function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value))
}

/**
 * The organization's audit log, as the page showed it before the Inbox came:
 * the category filters, Export (now at the end of their row) and the entries.
 */
function AllActivityView() {
  const [activeFilter, setActiveFilter] = useState<Filter>('All')
  const { data: activityEntries = [], isLoading, error } = useAllActivity()

  const normalizedEntries = useMemo(
    () =>
      activityEntries.map((entry) => ({
        id: entry.id,
        user: entry.user_name,
        initials: initialsFor(entry.user_name),
        avatarColor: colorFor(entry.user_name),
        action: actionCopy(entry.action, entry.metadata),
        detail: entry.action === 'review_decision_finalized' ? decisionDetail(entry.metadata) : null,
        project: displayProjectIdentity(entry.project_name),
        timestamp: formatTimestamp(entry.created_at),
        createdAt: entry.created_at,
        category: toFilter(entry.action, entry.entity_type),
      })),
    [activityEntries],
  )

  const handleExport = () => {
    downloadTextFile(
      `kyumi-activity-${csvDateStamp()}.csv`,
      'text/csv',
      toCsv(normalizedEntries, [
        { header: 'User', value: (entry) => entry.user },
        { header: 'Action', value: (entry) => entry.action },
        { header: 'Project', value: (entry) => entry.project },
        { header: 'Category', value: (entry) => entry.category },
        { header: 'Timestamp', value: (entry) => entry.createdAt },
        { header: 'Detail', value: (entry) => entry.detail },
      ]),
    )
  }

  const filtered =
    activeFilter === 'All'
      ? normalizedEntries
      : normalizedEntries.filter((entry) => entry.category === activeFilter)

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {filters.map((filter) => (
          <button
            key={filter}
            onClick={() => setActiveFilter(filter)}
            className={cn(
              'rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
              activeFilter === filter
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground hover:bg-muted',
            )}
          >
            {filter}
            {filter !== 'All' && (
              <span className="ml-1.5 text-xs opacity-70">
                {normalizedEntries.filter((entry) => entry.category === filter).length}
              </span>
            )}
          </button>
        ))}
        <button
          onClick={handleExport}
          disabled={isLoading || normalizedEntries.length === 0}
          className="ml-auto flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          Export
        </button>
      </div>

      {isLoading && (
        <div className="rounded-xl border border-border bg-background px-5 py-10 text-center text-sm text-muted-foreground">
          Loading activity...
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-kyumi-critical bg-background px-5 py-8 text-center text-sm text-kyumi-critical-text">
          {error.message}
        </div>
      )}

      {!isLoading && !error && filtered.length === 0 && (
        <div className="rounded-xl border border-border bg-background px-5 py-10 text-center text-sm text-muted-foreground">
          No activity in this filter yet.
        </div>
      )}

      <div className="space-y-1">
        {filtered.map((entry) => (
          <div
            key={entry.id}
            className="flex items-start gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-muted"
          >
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white"
              style={{ backgroundColor: entry.avatarColor }}
            >
              {entry.initials}
            </div>
            <div className="flex-1">
              <p className="text-sm text-foreground">
                <span className="font-semibold">{entry.user}</span>{' '}
                <span className="text-muted-foreground">{entry.action}</span>
              </p>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                <span>{entry.project}</span>
                <span>·</span>
                <span>{entry.timestamp}</span>
              </div>
              {entry.detail && (
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{entry.detail}</p>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}

/** The reader's Inbox; a row opens its Issue in the workspace. */
function InboxView() {
  const navigate = useNavigate()
  const { open } = useInboxOpen(navigate)
  return <InboxPanel onOpen={open} />
}

type ActivityView = 'inbox' | 'all'

const VIEW_PARAM = 'view'

const VIEWS: ReadonlyArray<{ key: ActivityView; label: string }> = [
  { key: 'inbox', label: 'Inbox' },
  { key: 'all', label: 'All activity' },
]

const DESCRIPTION: Record<ActivityView, string> = {
  inbox: 'Issue activity addressed to you',
  all: 'Realtime activity across accessible projects',
}

/**
 * The view the address names. The Inbox is the default, so it is written as
 * no parameter; `?view=inbox`, which earlier links carry, and any value this
 * page does not know open it too.
 */
function viewFrom(params: URLSearchParams): ActivityView {
  return params.get(VIEW_PARAM) === 'all' ? 'all' : 'inbox'
}

/**
 * Hub → Activity (OpenSpec activity-inbox, "The Activity page opens on the
 * Inbox"): the reader's Inbox, or the organization's audit log as a second
 * view. The view lives in the address, so it can be linked and survives a
 * reload; switching replaces the entry rather than adding one, and keeps any
 * other parameter.
 */
export function Activity() {
  const [params, setParams] = useSearchParams()
  const view = viewFrom(params)

  const choose = (next: ActivityView) => {
    if (next === view) return
    setParams((previous) => {
      const written = new URLSearchParams(previous)
      if (next === 'inbox') written.delete(VIEW_PARAM)
      else written.set(VIEW_PARAM, next)
      return written
    }, { replace: true })
  }

  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-foreground">Activity</h1>
          <p className="mt-1 text-sm text-muted-foreground">{DESCRIPTION[view]}</p>
        </div>
        <div
          aria-label="Activity view"
          className="inline-flex flex-none gap-1 rounded-[var(--k-radius-lg)] bg-[var(--k-bg-canvas)] p-1"
          role="group"
        >
          {VIEWS.map(({ key, label }) => (
            <button
              aria-pressed={view === key}
              className={cn(
                'inline-flex h-[var(--k-control-md)] items-center rounded-full px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--k-focus-ring)]',
                view === key
                  ? 'bg-[var(--k-bg-raised)] text-[var(--k-text-primary)] shadow-[var(--k-elevation-control)]'
                  : 'text-[var(--k-text-secondary)] hover:bg-[var(--k-state-hover)] hover:text-[var(--k-text-primary)]',
              )}
              key={key}
              onClick={() => { choose(key) }}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {view === 'inbox' ? <InboxView /> : <AllActivityView />}
    </div>
  )
}
