import type { ReactNode } from 'react'
import { ArrowLeft, Calendar, ChevronDown } from 'lucide-react'
import { AppHeader } from '@/components/layout/AppHeader'
import { displayChangeIdentity } from '@/features/_shared'
import { cn } from '@/lib/utils'
import type { ReviewWorkspaceBundle } from '@/types'
import {
  decisionOutcomeCopy,
  reviewStatusDotClass,
} from './lib/review-workspace-presentation'

interface ReviewWorkspaceHeaderProps {
  bundle: ReviewWorkspaceBundle
  projectIdentity: string
  reviewIdentity: string
  roleLabel: string
  roleTone: string
  roleIcon: ReactNode
  onBack: () => void
}

function formatDate(value: string | null | undefined) {
  if (!value) return 'No due date'
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value))
}

export function ReviewWorkspaceHeader({
  bundle,
  projectIdentity,
  reviewIdentity,
  roleLabel,
  roleTone,
  roleIcon,
  onBack,
}: ReviewWorkspaceHeaderProps) {
  const decisionCopy = bundle.decision ? decisionOutcomeCopy(bundle.decision.outcome) : null
  const statusLabel = decisionCopy
    ? decisionCopy.label
    : bundle.session.status === 'in_review'
      ? 'Under review'
      : bundle.session.status.replace('_', ' ')
  const statusDotClass = reviewStatusDotClass(bundle.decision?.outcome, bundle.session.status)

  return (
    <>
      <AppHeader>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-4 px-4">
          <button
            type="button"
            onClick={onBack}
            className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm font-semibold text-foreground hover:bg-muted"
            title="Back to project workspace"
          >
            <ArrowLeft className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{projectIdentity}</span>
          </button>
          <span className="shrink-0 border-b-2 border-primary px-1 py-3 text-xs font-semibold text-primary">
            Review workspace
          </span>
        </div>
      </AppHeader>

      <div className="relative z-30 flex min-h-[42px] shrink-0 items-center justify-between gap-4 border-b border-border bg-background px-4 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
          <span data-testid="review-status-dot" className={cn('h-2 w-2 shrink-0 rounded-full', statusDotClass)} />
          <span className="shrink-0 font-semibold text-[var(--k-text-secondary)]">{statusLabel}</span>
          <span className="text-muted-foreground">·</span>
          <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium', roleTone)}>
            {roleIcon}
            {roleLabel}
          </span>
          <span className="text-muted-foreground">·</span>
          <span className="truncate">{reviewIdentity}</span>
        </div>

        <details className="group relative shrink-0">
          <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md px-2 py-1.5 font-semibold text-[var(--k-text-secondary)] hover:bg-muted [&::-webkit-details-marker]:hidden">
            Details
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <div className="absolute right-0 top-[calc(100%+8px)] z-40 w-[min(360px,calc(100vw-24px))] rounded-xl border border-border bg-background p-4 text-xs shadow-xl">
            <p className="font-semibold text-foreground">
              {bundle.checkin
                ? displayChangeIdentity({
                  note: bundle.checkin.note,
                  occurredAt: bundle.checkin.checked_in_at,
                })
                : reviewIdentity}
            </p>
            <p className="mt-1 text-muted-foreground">
              {bundle.package_files.length} file{bundle.package_files.length === 1 ? '' : 's'} pinned to this review
            </p>
            <dl className="mt-4 grid gap-3">
              <div>
                <dt className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Requester</dt>
                <dd className="mt-1 text-[var(--k-text-secondary)]">
                  {bundle.participants.requester?.full_name || bundle.participants.requester?.email || 'Unknown'}
                </dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Due</dt>
                <dd className="mt-1 flex items-center gap-1.5 text-[var(--k-text-secondary)]">
                  <Calendar className="h-3.5 w-3.5 text-primary" />
                  {formatDate(bundle.session.due_at)}
                </dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Context note</dt>
                <dd className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--k-text-secondary)]">
                  {bundle.session.context_note || 'No context note provided.'}
                </dd>
              </div>
            </dl>
          </div>
        </details>
      </div>
    </>
  )
}
