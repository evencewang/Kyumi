import { MessageSquare } from 'lucide-react'
import {
  DisabledReasonTooltip,
  THREAD_BODY_MAX_LENGTH,
} from '@/features/_shared'
import { EditableTitle } from '@/components/workspace/EditableTitle'
import {
  priorityBadge,
  priorityDot,
  priorityLabel,
} from '@/components/workspace/constants'
import { cn } from '@/lib/utils'
import type { DfmComment, DfmItem } from '@/types'
import { ThreadMessageRow } from './ThreadMessageRow'

interface ReviewFeedbackPanelProps {
  items: DfmItem[]
  carriedInCount: number
  selectedItemId: string | null
  canRenameItem: (item: DfmItem) => boolean
  onRenameItem: (item: DfmItem, nextTitle: string) => void | Promise<void>
  onSelectItem: (item: DfmItem, selected: boolean) => void
  canModifyFeedback: boolean
  writeDisabledReason: string
  statusUpdatePending: boolean
  onStatusChange: (item: DfmItem, status: 'open' | 'resolved') => void
  commentDraft: string
  onCommentDraftChange: (value: string) => void
  onAddComment: () => void
  addCommentPending: boolean
  onRetryPendingItem: (tempId: string) => void
  onDismissPendingItem: (tempId: string) => void
}

function rootCommentFor(item: DfmItem): DfmComment | null {
  return item.rootComment ?? (item.description ? {
    id: `${item.id}:root`,
    authorName: 'Unknown',
    authorInitials: '?',
    authorColor: '#6B7280',
    body: item.description,
    timestamp: item.createdAt ?? item.updatedAt ?? new Date().toISOString(),
    messageType: 'comment',
  } : null)
}

export function ReviewFeedbackPanel({
  items,
  carriedInCount,
  selectedItemId,
  canRenameItem,
  onRenameItem,
  onSelectItem,
  canModifyFeedback,
  writeDisabledReason,
  statusUpdatePending,
  onStatusChange,
  commentDraft,
  onCommentDraftChange,
  onAddComment,
  addCommentPending,
  onRetryPendingItem,
  onDismissPendingItem,
}: ReviewFeedbackPanelProps) {
  return (
    <>
      <div className="border-b border-border px-5 py-4">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-semibold text-foreground">Review feedback</h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {items.length} item{items.length === 1 ? '' : 's'} in this review round
          {carriedInCount > 0 ? ` · ${carriedInCount} carried in` : ''}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {items.length === 0 ? (
          <div className="px-5 py-8 text-sm text-muted-foreground">
            No feedback has been added to this review session yet.
          </div>
        ) : items.map((item) => {
          const selected = selectedItemId === item.id
          return (
            <div key={item.id} className="border-b border-border px-4 py-3">
              <button
                type="button"
                onClick={() => onSelectItem(item, selected)}
                className="flex w-full items-start gap-2 text-left"
              >
                <span className={cn('mt-1 h-2.5 w-2.5 shrink-0 rounded-full', priorityDot[item.priority])} />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-muted-foreground">{item.code}</span>
                  <EditableTitle
                    value={item.title}
                    canEdit={canRenameItem(item)}
                    onCommit={(next) => onRenameItem(item, next)}
                    ariaLabel="Comment title"
                    displayClassName="mt-0.5 block text-sm font-medium text-foreground"
                    inputClassName="mt-0.5 block w-full min-w-0 rounded border border-primary bg-background px-1 py-0.5 text-sm font-medium text-foreground outline-none"
                  />
                </span>
                <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-semibold', priorityBadge[item.priority])}>
                  {priorityLabel[item.priority]}
                </span>
              </button>

              {selected && (
                <div className="mt-3 space-y-3 pl-4">
                  {item._pendingStatus === 'failed' ? (
                    <div className="rounded-lg border border-kyumi-critical bg-kyumi-critical-bg px-3 py-2 text-xs text-kyumi-critical-text">
                      <p>{item._pendingError ?? 'This review feedback could not be saved.'}</p>
                      {item._tempId && (
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            onClick={() => onRetryPendingItem(item._tempId!)}
                            className="rounded-md bg-kyumi-critical px-2 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90"
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            onClick={() => onDismissPendingItem(item._tempId!)}
                            className="rounded-md border border-kyumi-critical bg-background px-2 py-1 text-[11px] font-semibold text-kyumi-critical-text hover:bg-kyumi-critical-bg"
                          >
                            Dismiss
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="overflow-hidden rounded-lg border border-border bg-background">
                        {(() => {
                          const rootComment = rootCommentFor(item)
                          return rootComment ? <ThreadMessageRow message={rootComment} /> : null
                        })()}
                        {item.comments.map((comment) => (
                          <ThreadMessageRow key={comment.id} message={comment} />
                        ))}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {(['open', 'resolved'] as const).map((status) => (
                          <DisabledReasonTooltip key={status} reason={!canModifyFeedback ? writeDisabledReason : undefined}>
                            <button
                              type="button"
                              disabled={!canModifyFeedback || statusUpdatePending}
                              aria-disabled={(!canModifyFeedback || statusUpdatePending) || undefined}
                              onClick={() => onStatusChange(item, status)}
                              className={cn(
                                'rounded-full px-2.5 py-1 text-[11px] font-semibold capitalize',
                                item.status === status ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-border',
                                !canModifyFeedback && 'cursor-not-allowed opacity-60',
                              )}
                            >
                              {status.replace('_', ' ')}
                            </button>
                          </DisabledReasonTooltip>
                        ))}
                      </div>

                      <div className="space-y-2">
                        <div className="flex gap-2">
                          <DisabledReasonTooltip reason={!canModifyFeedback ? writeDisabledReason : undefined} className="flex-1">
                            <input
                              type="text"
                              value={commentDraft}
                              maxLength={THREAD_BODY_MAX_LENGTH}
                              onChange={(event) => {
                                if (canModifyFeedback) onCommentDraftChange(event.target.value)
                              }}
                              readOnly={!canModifyFeedback}
                              aria-disabled={!canModifyFeedback || undefined}
                              placeholder="Add a session comment"
                              className={cn(
                                'min-w-0 flex-1 rounded-lg border border-border px-3 py-1.5 text-xs focus:border-primary focus:outline-none',
                                !canModifyFeedback && 'cursor-not-allowed bg-muted text-muted-foreground',
                              )}
                            />
                          </DisabledReasonTooltip>
                          <DisabledReasonTooltip reason={!canModifyFeedback ? writeDisabledReason : undefined}>
                            <button
                              type="button"
                              onClick={onAddComment}
                              disabled={!canModifyFeedback || !commentDraft.trim() || addCommentPending}
                              aria-disabled={(!canModifyFeedback || !commentDraft.trim() || addCommentPending) || undefined}
                              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Add
                            </button>
                          </DisabledReasonTooltip>
                        </div>
                        {!canModifyFeedback && (
                          <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">{writeDisabledReason}</p>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
