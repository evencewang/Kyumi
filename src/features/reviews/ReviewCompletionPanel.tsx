import { CheckCircle2, FileText, Users } from 'lucide-react'
import {
  DisabledReasonTooltip,
  displayChangeIdentity,
} from '@/features/_shared'
import { cn } from '@/lib/utils'
import type {
  ReviewDecisionOutcome,
  ReviewWorkspaceBundle,
} from '@/types'
import { decisionOutcomeCopy } from './lib/review-workspace-presentation'

interface ReviewCompletionPanelProps {
  bundle: ReviewWorkspaceBundle
  reviewIdentity: string
  currentReviewerCompletedAt: string | null
  canCompleteReview: boolean
  completeReviewPending: boolean
  completeReviewDisabledReason?: string
  onCompleteReview: () => void
  canFinalizeDecision: boolean
  finalizeDecisionPending: boolean
  finalizeDecisionDisabledReason?: string
  onFinalizeDecision: (outcome: ReviewDecisionOutcome) => void
  unresolvedTotal: number
  canAddFeedback: boolean
  onViewDecisionTracing: () => void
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

const decisionActions: Array<{
  outcome: ReviewDecisionOutcome
  label: string
  className: string
}> = [
  {
    outcome: 'accepted',
    label: 'Accept',
    className: 'border-kyumi-teal bg-kyumi-teal text-white hover:opacity-90',
  },
  {
    outcome: 'modifications_requested',
    label: 'Request modification',
    className: 'border-kyumi-warning bg-kyumi-warning-bg text-kyumi-warning-text hover:bg-kyumi-warning-bg',
  },
  {
    outcome: 'rejected',
    label: 'Reject',
    className: 'border-kyumi-critical bg-background text-kyumi-critical-text hover:bg-kyumi-critical-bg',
  },
]

export function ReviewCompletionPanel({
  bundle,
  reviewIdentity,
  currentReviewerCompletedAt,
  canCompleteReview,
  completeReviewPending,
  completeReviewDisabledReason,
  onCompleteReview,
  canFinalizeDecision,
  finalizeDecisionPending,
  finalizeDecisionDisabledReason,
  onFinalizeDecision,
  unresolvedTotal,
  canAddFeedback,
  onViewDecisionTracing,
}: ReviewCompletionPanelProps) {
  const decision = bundle.decision
  const decisionCopy = decision ? decisionOutcomeCopy(decision.outcome) : null
  const reviewerCount = bundle.participants.reviewers.length
  const completedReviewerCount = bundle.participants.reviewers.filter((reviewer) => !!reviewer.completed_at).length
  const currentReviewerCompleted = bundle.capabilities.review_role === 'assigned_reviewer' && !!currentReviewerCompletedAt
  const packageFileCount = bundle.package_files.length

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <section className="border-b border-border px-5 py-4">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-semibold text-foreground">Participants</h2>
        </div>
        <div className="mt-4 space-y-4 text-xs">
          <div>
            <p className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Assigned reviewers</p>
            <div className="mt-2 space-y-2">
              {bundle.participants.reviewers.length === 0 ? (
                <p className="text-muted-foreground">No assigned reviewers.</p>
              ) : bundle.participants.reviewers.map((reviewer) => (
                <div key={reviewer.user_id} className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-[var(--k-text-secondary)]">{reviewer.full_name || reviewer.email}</p>
                  </div>
                  <span className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                    reviewer.completed_at ? 'bg-kyumi-resolved-bg text-kyumi-resolved' : 'bg-kyumi-warning-bg text-kyumi-warning-text',
                  )}>
                    {reviewer.completed_at ? 'Complete' : 'Pending'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <p className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Observers</p>
            <div className="mt-2 space-y-2">
              {bundle.participants.watchers.length === 0 ? (
                <p className="text-muted-foreground">No observers added.</p>
              ) : bundle.participants.watchers.map((watcher) => (
                <div key={watcher.user_id} className="rounded-lg bg-[var(--k-sev-info-bg)] px-3 py-2.5 text-[var(--k-sev-info-rim)]">
                  <p className="font-semibold">{watcher.full_name || watcher.email}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="px-5 py-4">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-semibold text-foreground">
            {decision ? 'Completed' : 'Complete design review'}
          </h2>
        </div>

        {decision && decisionCopy ? (
          <div className="mt-4 space-y-3 text-xs">
            <div className={cn('rounded-xl border px-4 py-3', decisionCopy.tone)}>
              <p className="text-2xl font-semibold tracking-[-0.03em]">{decisionCopy.label}</p>
              <p className="mt-1 leading-relaxed">{decisionCopy.nextStep}</p>
            </div>
            <dl className="space-y-2">
              <div>
                <dt className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Decision note</dt>
                <dd className="mt-1 whitespace-pre-wrap text-[var(--k-text-secondary)]">{decision.decision_note}</dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Decided by</dt>
                <dd className="mt-1 text-[var(--k-text-secondary)]">
                  {decision.decided_by_user?.full_name || decision.decided_by_user?.email || 'Unknown'} · {formatTimestamp(decision.decided_at)}
                </dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-[0.14em] text-muted-foreground">Reviewed revision</dt>
                <dd className="mt-1 text-[var(--k-text-secondary)]">
                  {bundle.checkin
                    ? displayChangeIdentity({ note: bundle.checkin.note, occurredAt: bundle.checkin.checked_in_at })
                    : reviewIdentity} · {packageFileCount} {packageFileCount === 1 ? 'file' : 'files'}
                </dd>
              </div>
            </dl>
            <div className="rounded-xl bg-muted px-3 py-2 text-muted-foreground">
              <p className="font-semibold text-[var(--k-text-secondary)]">Unresolved snapshot</p>
              <p className="mt-1">{decision.unresolved_issue_snapshot.total} unresolved at decision time</p>
              {decision.unresolved_issue_snapshot.total > 0 && (
                <p className={cn(
                  'mt-1 font-semibold',
                  decision.unresolved_issue_acknowledged ? 'text-primary' : 'text-kyumi-warning-text',
                )}>
                  {decision.unresolved_issue_acknowledged
                    ? 'Unresolved issues acknowledged'
                    : 'Unresolved issues were not acknowledged'}
                </p>
              )}
            </div>
            <div className="rounded-xl border border-primary bg-accent px-3 py-3 text-primary">
              <div className="flex items-start gap-2">
                <FileText className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div>
                  <p className="font-semibold text-primary">Decision Tracing</p>
                  <p className="mt-1 text-[11px]">This review's events and decision are traced in the project's Engineering Decision Tracing report.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onViewDecisionTracing}
                className="mt-3 w-full rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-[var(--k-accent-hover)]"
              >
                View Decision Tracing
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3 text-xs">
            <div className="rounded-xl bg-muted px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-[var(--k-text-secondary)]">Reviewer completion</span>
                <span className="text-muted-foreground">{completedReviewerCount}/{reviewerCount} complete</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: reviewerCount > 0 ? `${Math.round((completedReviewerCount / reviewerCount) * 100)}%` : '0%' }}
                />
              </div>
            </div>

            {currentReviewerCompleted ? (
              <div className="rounded-xl border border-kyumi-resolved bg-kyumi-resolved-bg px-3 py-2 text-kyumi-resolved">
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="h-4 w-4" />
                  Your review is complete
                </div>
                <p className="mt-1 leading-relaxed">
                  Your reviewer assignment is complete. This session is read-only for you while the decision owner records the outcome.
                </p>
                <p className="mt-1 text-[11px] opacity-80">Completed {formatTimestamp(currentReviewerCompletedAt)}</p>
              </div>
            ) : bundle.capabilities.review_role === 'assigned_reviewer' && (
              <DisabledReasonTooltip reason={completeReviewDisabledReason} className="w-full">
                <button
                  type="button"
                  onClick={onCompleteReview}
                  disabled={!canCompleteReview || completeReviewPending}
                  aria-disabled={(!canCompleteReview || completeReviewPending) || undefined}
                  className="w-full rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {completeReviewPending ? 'Completing...' : 'Complete my review'}
                </button>
              </DisabledReasonTooltip>
            )}

            {(bundle.capabilities.can_manage_review || bundle.capabilities.decision_owner_reason) && (
              <div className="space-y-2.5">
                <p className="leading-relaxed text-muted-foreground">
                  Choose the final outcome. You will confirm it once before it is recorded.
                </p>
                <div className="grid gap-2">
                  {decisionActions.map((action) => (
                    <DisabledReasonTooltip
                      key={action.outcome}
                      reason={finalizeDecisionDisabledReason}
                      className="w-full"
                    >
                      <button
                        type="button"
                        onClick={() => onFinalizeDecision(action.outcome)}
                        disabled={!canFinalizeDecision || finalizeDecisionPending}
                        aria-disabled={(!canFinalizeDecision || finalizeDecisionPending) || undefined}
                        className={cn(
                          'w-full rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:border-border disabled:bg-background disabled:text-muted-foreground',
                          action.className,
                        )}
                      >
                        {finalizeDecisionPending ? 'Recording outcome...' : action.label}
                      </button>
                    </DisabledReasonTooltip>
                  ))}
                </div>
                {bundle.capabilities.decision_owner_reason && !canFinalizeDecision && (
                  <p className="rounded-lg bg-muted px-3 py-2 text-muted-foreground">
                    {bundle.capabilities.decision_owner_reason}
                  </p>
                )}
              </div>
            )}

            {unresolvedTotal > 0 && (
              <div className="rounded-xl border border-kyumi-warning bg-kyumi-warning-bg px-3 py-2 text-kyumi-warning-text">
                The confirmation will acknowledge {unresolvedTotal} unresolved issue{unresolvedTotal === 1 ? '' : 's'}.
              </div>
            )}
          </div>
        )}

        {!canAddFeedback && (
          <div className="mt-4 rounded-xl border border-kyumi-warning bg-kyumi-warning-bg p-3 text-xs text-kyumi-warning-text">
            {bundle.capabilities.read_only_reason}
          </div>
        )}
      </section>
    </div>
  )
}
