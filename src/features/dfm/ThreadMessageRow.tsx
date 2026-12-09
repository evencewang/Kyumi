import type { LucideIcon } from 'lucide-react'
import { CheckCircle2, MessageSquareText, RotateCcw } from 'lucide-react'
import { compactRelativeTime, absoluteTimestamp } from '@/lib/format-time'
import type { DfmComment } from '@/types'

interface ThreadMessageRowProps {
  message: DfmComment
}

const DECISION_ICONS: Record<string, LucideIcon> = {
  accepted: CheckCircle2,
  resolved: CheckCircle2,
  reopened: RotateCcw,
}

function inferDecisionType(body: string): string | null {
  const lower = body.toLowerCase()
  if (lower.includes('accepted') || lower.includes('accept')) return 'accepted'
  if (lower.includes('resolved') || lower.includes('resolve')) return 'resolved'
  if (lower.includes('reopened') || lower.includes('reopen')) return 'reopened'
  return null
}

export function ThreadMessageRow({ message }: ThreadMessageRowProps) {
  const relTime = compactRelativeTime(message.timestamp)
  const absTime = absoluteTimestamp(message.timestamp)

  if (message.isSystem) {
    const decisionType = inferDecisionType(message.body)
    const Icon: LucideIcon = (decisionType ? DECISION_ICONS[decisionType] : undefined) ?? MessageSquareText

    return (
      <div className="flex items-start gap-2 border-b border-border px-3.5 py-2.5">
        <Icon className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
        <div className="flex flex-1 flex-col gap-0.5">
          <span className="text-[11px] italic leading-relaxed text-muted-foreground">{message.body}</span>
          {relTime && (
            <time
              dateTime={message.timestamp}
              title={absTime}
              className="text-[10px] text-muted-foreground"
            >
              {relTime}
            </time>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex gap-2 border-b border-border px-3.5 py-2.5">
      <div
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[8px] font-semibold text-white"
        style={{ backgroundColor: message.authorColor }}
        title={message.authorName}
      >
        {message.authorInitials}
      </div>
      <div className="flex flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold text-foreground">{message.authorName}</span>
          {message.authorRoleLabel && (
            <span className="rounded bg-muted px-1 py-px text-[9px] font-medium text-muted-foreground">
              {message.authorRoleLabel}
            </span>
          )}
          {relTime && (
            <time
              dateTime={message.timestamp}
              title={absTime}
              className="text-[10px] text-muted-foreground"
            >
              {relTime}
            </time>
          )}
        </div>
        <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--k-text-secondary)]">{message.body}</p>
      </div>
    </div>
  )
}
