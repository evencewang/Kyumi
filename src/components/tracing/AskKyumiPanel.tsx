import { useState } from 'react'
import { AlertCircle, Loader2, SendHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { KyumiAiIcon } from '@/components/ui/KyumiAiIcon'
import { useAskReport } from '@/hooks/use-dfm-reports'
import {
  DisabledReasonTooltip,
  PermissionButton,
  projectPermissionErrorMessage,
  type ProjectPermissionKey,
} from '@/features/_shared'
import type { AskReportTurn } from '@/lib/report-api'
import type { ReportEvent } from '@/lib/report-parsing'

const MAX_QUESTION_LENGTH = 2000
const MAX_HISTORY_TURNS = 6

interface ConversationEntry {
  role: 'user' | 'assistant'
  content: string
  citedEvents?: ReportEvent[]
}

interface AskKyumiPanelProps {
  reportRunId: string
  eventsById: Map<string, ReportEvent>
  onEventClick?: (eventId: string) => void
  askPermission: ProjectPermissionKey
  canAsk: boolean
  askDisabledReason?: string
}

export function AskKyumiPanel({
  reportRunId,
  eventsById,
  onEventClick,
  askPermission,
  canAsk,
  askDisabledReason,
}: AskKyumiPanelProps) {
  const [conversation, setConversation] = useState<ConversationEntry[]>([])
  const [question, setQuestion] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const askReport = useAskReport()

  const submit = async () => {
    const trimmed = question.trim()
    if (!canAsk) {
      setErrorMessage(askDisabledReason ?? 'You do not have permission to ask about this report.')
      return
    }
    if (!trimmed || askReport.isPending) return
    setErrorMessage(null)

    // History stays client-side; only the most recent turns ride along.
    const history: AskReportTurn[] = conversation
      .slice(-MAX_HISTORY_TURNS)
      .map(({ role, content }) => ({ role, content }))

    try {
      const answer = await askReport.mutateAsync({ reportRunId, question: trimmed, history })
      const citedEvents = answer.cited_event_ids
        .map((id) => eventsById.get(id))
        .filter((event): event is ReportEvent => !!event)
      setConversation((prev) => [
        ...prev,
        { role: 'user', content: trimmed },
        { role: 'assistant', content: answer.answer, citedEvents },
      ])
      setQuestion('')
    } catch (error) {
      // Keep the typed question so the user can retry.
      setErrorMessage(projectPermissionErrorMessage(error, askPermission, 'Kyumi AI could not answer right now.', askDisabledReason))
    }
  }

  return (
    <section aria-label="Ask Kyumi AI" className="rounded-2xl border border-border bg-background p-6">
      <div className="flex items-center gap-2">
        <KyumiAiIcon className="h-5 w-5" />
        <h2 className="text-lg font-semibold tracking-tight text-foreground">Ask Kyumi AI</h2>
      </div>
      <p className="mt-0.5 text-sm text-muted-foreground">
        Ask about the engineering decisions in this record - when a change happened, who was impacted, what the takeaways were.
      </p>

      {conversation.length > 0 && (
        <div className="clean-scroll mt-4 max-h-80 space-y-3 overflow-y-auto" data-testid="ask-conversation">
          {conversation.map((entry, index) => (
            <div
              key={index}
              className={cn(
                'rounded-xl px-4 py-3 text-sm leading-relaxed',
                entry.role === 'user'
                  ? 'ml-8 bg-accent text-primary'
                  : 'mr-8 border border-border bg-muted text-foreground',
              )}
            >
              <p className="whitespace-pre-wrap">{entry.content}</p>
              {entry.role === 'assistant' && entry.citedEvents && entry.citedEvents.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {entry.citedEvents.map((event) => (
                    <button
                      key={event.eventId}
                      type="button"
                      onClick={() => onEventClick?.(event.eventId)}
                      className="inline-flex max-w-full items-center rounded-lg border border-border bg-background px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary"
                    >
                      <span className="truncate">{event.issueTitle ?? event.summary}</span>
                    </button>
                  ))}
                </div>
              )}
              {entry.role === 'assistant' && (
                <p className="mt-2 text-[10px] uppercase tracking-wide text-muted-foreground">AI-assisted · non-authoritative</p>
              )}
            </div>
          ))}
        </div>
      )}

      {errorMessage && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-kyumi-critical bg-kyumi-critical-bg px-4 py-3 text-sm text-kyumi-critical-text" role="alert">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{errorMessage}</p>
        </div>
      )}

      <form
        className="mt-4 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <DisabledReasonTooltip reason={!canAsk ? askDisabledReason : undefined} className="w-full">
          <textarea
            value={question}
            onChange={(event) => {
              if (canAsk) setQuestion(event.target.value.slice(0, MAX_QUESTION_LENGTH))
            }}
            onKeyDown={(event) => {
              if (!canAsk) return
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void submit()
              }
            }}
            rows={2}
            placeholder="e.g. When did the radius change occur, and who was impacted?"
            aria-label="Ask Kyumi AI a question"
            aria-disabled={!canAsk || undefined}
            readOnly={!canAsk}
            disabled={askReport.isPending}
            className={cn(
              'min-h-[44px] w-full resize-y rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-primary disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground',
              !canAsk && 'cursor-not-allowed bg-muted text-muted-foreground',
            )}
          />
        </DisabledReasonTooltip>
        <PermissionButton
          type="submit"
          permission={askPermission}
          disabled={!question.trim() || askReport.isPending || !canAsk}
          aria-label="Send question"
          disabledReason={!canAsk ? askDisabledReason : undefined}
          deniedReason={askDisabledReason}
          className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {askReport.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizontal className="h-4 w-4" />}
          Ask
        </PermissionButton>
      </form>
    </section>
  )
}
