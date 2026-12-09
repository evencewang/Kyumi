import { useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Download } from 'lucide-react'
import { displayProjectIdentity } from '@/features/_shared'
import { cn } from '@/lib/utils'
import { csvDateStamp, downloadTextFile, toCsv } from '@/lib/export-csv'
import { BreadcrumbNav } from '@/components/layout/BreadcrumbNav'
import { filterTabs, toCategory, type FilterTab } from '@/features/activity'
import { useProject } from '@/hooks/use-projects'
import { useProjectActivity } from '@/hooks/use-activity'

function initialsFor(name: string): string {
  return name
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

function avatarColorFor(name: string): string {
  if (name === 'System') return 'bg-muted text-muted-foreground'
  if (name === 'Wei Zhang' || name === 'Mei Lin') return 'bg-orange-100 text-orange-700'
  return 'bg-kyumi-teal/10 text-kyumi-teal'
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
    return `Finalized ${title}: ${outcomeLabel(metadata.outcome)}`
  }
  if (action === 'review_input_completed') {
    const title = typeof metadata.review_title === 'string' ? metadata.review_title : 'review'
    return `Completed review input for ${title}`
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

export function ActivityLog() {
  const { projectId } = useParams()
  const [activeTab, setActiveTab] = useState<FilterTab>('All')
  const { data: project } = useProject(projectId)
  const { data: entries = [], isLoading, error } = useProjectActivity(projectId)

  const normalizedEntries = useMemo(
    () =>
      entries.map((entry) => ({
        id: entry.id,
        initials: initialsFor(entry.user_name),
        avatarColor: avatarColorFor(entry.user_name),
        name: entry.user_name,
        context: displayProjectIdentity(entry.project_name),
        action: actionCopy(entry.action, entry.metadata),
        detail: entry.action === 'review_decision_finalized' ? decisionDetail(entry.metadata) : null,
        timestamp: formatTimestamp(entry.created_at),
        createdAt: entry.created_at,
        source: entry.user_id ? 'Manual' : 'System',
        category: toCategory(entry.action, entry.entity_type),
      })),
    [entries],
  )

  const handleExport = () => {
    downloadTextFile(
      `kyumi-activity-log-${csvDateStamp()}.csv`,
      'text/csv',
      toCsv(normalizedEntries, [
        { header: 'User', value: (entry) => entry.name },
        { header: 'Action', value: (entry) => entry.action },
        { header: 'Project', value: (entry) => entry.context },
        { header: 'Category', value: (entry) => entry.category },
        { header: 'Source', value: (entry) => entry.source },
        { header: 'Timestamp', value: (entry) => entry.createdAt },
        { header: 'Detail', value: (entry) => entry.detail },
      ]),
    )
  }

  const filtered = activeTab === 'All'
    ? normalizedEntries
    : normalizedEntries.filter((entry) => entry.category === activeTab)

  return (
    <>
      <BreadcrumbNav
        items={[
          { label: 'kyumi', href: '/' },
          { label: 'Projects', href: '/projects' },
          { label: project?.name ?? 'Project', href: `/project/${projectId}` },
          { label: 'Activity Log' },
        ]}
      />

      <div className="flex-1 overflow-auto p-6">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-2xl font-semibold text-foreground">Activity Log</h1>
          <button
            onClick={handleExport}
            disabled={isLoading || normalizedEntries.length === 0}
            className="flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            Export
          </button>
        </div>

        <div className="mb-6 flex items-center gap-1 border-b border-border">
          {filterTabs.map((tab) => {
            const isActive = activeTab === tab
            const count = tab === 'All' ? normalizedEntries.length : normalizedEntries.filter((entry) => entry.category === tab).length

            return (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={cn(
                  '-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-colors',
                  isActive
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {tab}
                <span className={cn('ml-1.5 text-xs', isActive ? 'text-primary' : 'text-muted-foreground')}>
                  {count}
                </span>
              </button>
            )
          })}
        </div>

        {isLoading && (
          <div className="rounded-xl border border-border bg-background px-5 py-10 text-center text-sm text-muted-foreground">
            Loading project activity...
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-kyumi-critical bg-background px-5 py-8 text-center text-sm text-kyumi-critical-text">
            {error.message}
          </div>
        )}

        {!isLoading && !error && filtered.length === 0 ? (
          <div className="rounded-xl border border-border bg-background px-5 py-12 text-center">
            <p className="text-sm text-muted-foreground">No activity in this category</p>
          </div>
        ) : (
          <div className="space-y-0 rounded-xl border border-border bg-background">
            {filtered.map((entry, index) => (
              <div
                key={entry.id}
                className={cn(
                  'flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted',
                  index !== filtered.length - 1 && 'border-b border-border',
                )}
              >
                <div
                  className={cn(
                    'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                    entry.avatarColor,
                  )}
                >
                  {entry.initials}
                </div>

                <div className="min-w-0 flex-1">
                  <p className="text-sm">
                    <span className="font-medium text-foreground">{entry.name}</span>
                    <span className="text-muted-foreground"> &middot; {entry.context}</span>
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground">{entry.action}</p>
                  {entry.detail && (
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{entry.detail}</p>
                  )}
                </div>

                <span className="shrink-0 text-sm text-muted-foreground">{entry.timestamp}</span>

                <span
                  className={cn(
                    'shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium',
                    entry.source === 'System'
                      ? 'border-border text-muted-foreground'
                      : 'border-border text-muted-foreground',
                  )}
                >
                  {entry.source}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
