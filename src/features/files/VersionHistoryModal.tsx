import { useMemo } from 'react'
import { FileText, History, MessageSquare, X } from 'lucide-react'
import {
  KyumiDialog,
  KyumiDialogContent,
  KyumiDialogDescription,
  KyumiDialogTitle,
} from '@/components/ui/kyumi-overlays'
import { cn } from '@/lib/utils'
import { ReadErrorState, resolveVersionDisplay } from '@/features/_shared'
import { formatFileSize } from '@/hooks/use-files'
import { useVersionDisplayMap } from '@/hooks/use-version-display'
import type { DfmItem, FileRecord } from '@/types'

type VersionHistoryFile = Pick<
  FileRecord,
  | 'id'
  | 'project_id'
  | 'name'
  | 'file_type'
  | 'current_version_id'
  | 'created_at'
  | 'versions'
>

interface VersionHistoryModalProps {
  file: VersionHistoryFile
  initialVersionId?: string | null
  activeVersionId?: string | null
  reviewPackageVersionIds?: Set<string> | null
  dfmItems: DfmItem[]
  onSelectVersion?: (fileId: string, versionId: string) => void
  versionsLoading?: boolean
  versionsError?: unknown
  versionsRetrying?: boolean
  onRetryVersions?: () => void
  commentsLoading?: boolean
  commentsError?: unknown
  commentsRetrying?: boolean
  onRetryComments?: () => void
  onClose: () => void
}

function formatTimestamp(value: string | null | undefined) {
  if (!value) return 'Not recorded'
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value))
}

function authorLabel(uploadedBy: string | null | undefined) {
  if (!uploadedBy) return 'Author unknown'
  if (uploadedBy.includes('@')) return `By ${uploadedBy}`
  return 'By teammate'
}

function sortedVersions(file: VersionHistoryFile) {
  return [...(file.versions ?? [])].sort((a, b) => b.version_number - a.version_number)
}

function VersionMetaBadge({ children }: { children: string }) {
  return <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">{children}</span>
}

export function VersionHistoryModal({
  file,
  initialVersionId,
  activeVersionId,
  reviewPackageVersionIds,
  dfmItems,
  onSelectVersion,
  versionsLoading = false,
  versionsError,
  versionsRetrying = false,
  onRetryVersions,
  commentsLoading = false,
  commentsError,
  commentsRetrying = false,
  onRetryComments,
  onClose,
}: VersionHistoryModalProps) {
  const versions = useMemo(() => sortedVersions(file), [file])
  const highlightedVersionId = initialVersionId ?? activeVersionId ?? file.current_version_id ?? versions[0]?.id ?? null
  // Version-identity contract: headings show the pinning node label ("Rev B") when one
  // exists, else the neutral save identity — never the raw save counter.
  const versionDisplayMap = useVersionDisplayMap(file.project_id).data

  return (
    <KyumiDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <KyumiDialogContent
        aria-modal="true"
        className="workspace-mockup-dialog flex h-[min(720px,90vh)] w-full max-w-3xl flex-col gap-0 overflow-hidden rounded-2xl border border-border bg-background p-0 shadow-[0_24px_70px_-18px_rgba(20,15,10,0.28)] ring-0 sm:max-w-3xl"
        overlayClassName="bg-[oklch(0.18_0.012_75)]/30 backdrop-blur-[1.5px]"
        showCloseButton={false}
      >
        <div className="flex items-start justify-between gap-4 border-b border-border bg-background px-6 py-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-blue-600" />
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Version history</p>
            </div>
            <KyumiDialogTitle className="mt-2 truncate text-xl font-semibold tracking-tight text-foreground">
              {file.name}
            </KyumiDialogTitle>
            <KyumiDialogDescription className="mt-1 text-sm text-muted-foreground">
              All file revisions, human notes, and attached comments for this lineage.
            </KyumiDialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              aria-label="Close version history"
              onClick={onClose}
              className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="clean-scroll flex-1 overflow-auto bg-muted px-5 py-4">
          {versionsError && onRetryVersions ? (
            <div className={versions.length > 0 ? 'mb-4' : undefined}>
              <ReadErrorState
                title="Could not load version history"
                error={versionsError}
                retrying={versionsRetrying}
                onRetry={onRetryVersions}
              />
            </div>
          ) : null}
          {commentsError && onRetryComments ? (
            <div className={versions.length > 0 ? 'mb-4' : undefined}>
              <ReadErrorState
                title="Could not load comments"
                error={commentsError}
                retrying={commentsRetrying}
                onRetry={onRetryComments}
              />
            </div>
          ) : null}
          {commentsLoading ? (
            <div
              className={versions.length > 0 ? 'mb-4 rounded-xl border border-border bg-background px-4 py-3 text-sm font-medium text-muted-foreground' : undefined}
              role="status"
              aria-live="polite"
            >
              Loading comments…
            </div>
          ) : null}
          {versionsLoading && versions.length === 0 ? (
            <div
              className="rounded-2xl border border-border bg-background px-6 py-12 text-center text-sm font-medium text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              Loading version history…
            </div>
          ) : versionsError && versions.length === 0 ? null : (
            <div className="overflow-hidden rounded-2xl border border-border bg-background">
              {versions.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <FileText className="mx-auto h-8 w-8 text-muted-foreground" />
                  <p className="mt-3 text-sm font-medium text-muted-foreground">No versions recorded for this file.</p>
                </div>
              ) : versions.map((version) => {
                const versionItems = dfmItems.filter((item) => item.file_version_id === version.id)
                const isHighlighted = version.id === highlightedVersionId
                const inReviewPackage = reviewPackageVersionIds?.has(version.id) ?? false
                const display = resolveVersionDisplay(version.id, versionDisplayMap, version)

                return (
                  <article key={version.id} className={cn(
                    'flex gap-3 border-b border-border px-5 py-4 last:border-b-0',
                    isHighlighted && 'bg-[var(--k-sev-info-bg)]/50',
                  )}>
                  <div className="flex shrink-0 flex-col items-center pt-1.5">
                    <span className={cn('h-3 w-3 rounded-full border-2', isHighlighted ? 'border-blue-600 bg-blue-600' : 'border-border bg-background')} />
                    <span className="mt-1 w-px flex-1 bg-border" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-[15px] font-semibold text-foreground">{display.label}</h3>
                        {version.id === file.current_version_id && <VersionMetaBadge>Latest</VersionMetaBadge>}
                        {inReviewPackage && <VersionMetaBadge>Review package</VersionMetaBadge>}
                        {isHighlighted && <VersionMetaBadge>Viewing</VersionMetaBadge>}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Uploaded {formatTimestamp(version.created_at)} · {formatFileSize(version.file_size_bytes)} · {version.mime_type || file.file_type.toUpperCase()}
                        </p>
                      </div>
                      {onSelectVersion ? (
                        <button
                          type="button"
                          onClick={() => onSelectVersion(file.id, version.id)}
                          className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:border-[var(--k-sev-info)] hover:text-[var(--k-sev-info-rim)]"
                        >
                          Inspect version
                        </button>
                      ) : null}
                    </div>

                    <div className="mt-3 flex items-start gap-2">
                      <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Human note & activity</p>
                        <p className="mt-1 text-sm leading-relaxed text-foreground">
                          {version.change_summary || `No change note from ${authorLabel(version.uploaded_by).replace(/^By /, '')}.`}
                        </p>
                      {commentsLoading || commentsError ? null : versionItems.length === 0 ? (
                          <p className="mt-1 text-xs text-muted-foreground">No comments are attached to this revision yet.</p>
                      ) : (
                          <ul className="mt-2 space-y-1.5">
                            {versionItems.slice(0, 3).map((item) => (
                              <li key={item.id} className="rounded-lg bg-muted px-3 py-2">
                                <p className="truncate text-xs font-medium text-foreground">{item.title}</p>
                                <p className="mt-0.5 text-[11px] text-muted-foreground">
                                {item.status} · {item.priority} priority · {item.commentCount} comment{item.commentCount === 1 ? '' : 's'}
                              </p>
                            </li>
                          ))}
                        </ul>
                      )}
                      </div>
                    </div>
                  </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      </KyumiDialogContent>
    </KyumiDialog>
  )
}
