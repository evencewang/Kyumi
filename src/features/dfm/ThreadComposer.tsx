import { Send, Loader2, AlertCircle, Mic } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DisabledReasonTooltip, THREAD_BODY_MAX_LENGTH } from '@/features/_shared'
import { dfmReplyDraftKey, useDfmReplyDraftStore } from './dfm-reply-draft-store'

interface ThreadComposerProps {
  onSend: (text: string, operationId: string) => Promise<void>
  isPending?: boolean
  placeholder?: string
  /** The field's name for assistive tech. */
  ariaLabel?: string
  disabled?: boolean
  disabledReason?: string
  ownerUserId: string
  projectId?: string
  quickReviewItemId?: string
  showVoiceControl?: boolean
  threadId: string
}

export function ThreadComposer({
  onSend,
  isPending = false,
  placeholder = 'Reply...',
  ariaLabel = 'Reply to thread',
  disabled = false,
  disabledReason,
  ownerUserId,
  projectId,
  quickReviewItemId,
  showVoiceControl = true,
  threadId,
}: ThreadComposerProps) {
  const identity = { ownerUserId, projectId, quickReviewItemId, threadId }
  const draftKey = dfmReplyDraftKey(identity)
  const draft = useDfmReplyDraftStore((state) => state.drafts[draftKey])
  const text = draft?.text ?? ''
  const error = draft?.error ?? null
  const sending = draft?.sending ?? false

  const blocked = disabled || isPending || sending
  const canSend = text.trim().length > 0 && !blocked
  const permissionReason = disabled ? disabledReason : undefined

  const handleSend = async () => {
    const trimmed = text.trim()
    if (!trimmed || blocked) return
    const store = useDfmReplyDraftStore.getState()
    if (trimmed.length > THREAD_BODY_MAX_LENGTH) {
      store.setError(
        draftKey,
        identity,
        `Replies must be ${THREAD_BODY_MAX_LENGTH.toLocaleString()} characters or fewer.`,
      )
      return
    }
    const operation = store.beginSend(draftKey)
    if (!operation) return
    try {
      await onSend(trimmed, operation.operationId)
      useDfmReplyDraftStore.getState().completeSend(draftKey, operation.operationId)
    } catch (err) {
      useDfmReplyDraftStore.getState().failSend(
        draftKey,
        operation.operationId,
        err instanceof Error ? err.message : 'Send failed: try again.',
      )
    }
  }

  return (
    <div>
      <div className="flex items-center gap-2 border-t border-border px-3.5 py-2.5">
        <DisabledReasonTooltip reason={permissionReason} className="flex-1">
          <input
            type="text"
            aria-label={ariaLabel}
            placeholder={placeholder}
            value={text}
            maxLength={THREAD_BODY_MAX_LENGTH}
            readOnly={disabled}
            disabled={isPending || sending}
            aria-disabled={disabled || undefined}
            title={permissionReason}
            onChange={(e) => {
              if (disabled) return
              useDfmReplyDraftStore.getState().setText(draftKey, identity, e.target.value)
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleSend() }}
            className={cn(
              'w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none',
              blocked && 'cursor-not-allowed opacity-60',
            )}
          />
        </DisabledReasonTooltip>
        {/* Voice-to-text placeholder (Comment Box - Voice mockup) - disabled until
            the voice feature lands. */}
        {showVoiceControl && <button
          type="button"
          disabled
          aria-label="Voice reply"
          title="Voice reply (coming soon)"
          className="flex h-6 w-6 shrink-0 cursor-not-allowed items-center justify-center rounded-md bg-muted text-muted-foreground"
        >
          <Mic className="h-3 w-3" />
        </button>}
        <DisabledReasonTooltip reason={permissionReason}>
          <button
            type="button"
            onClick={() => { void handleSend() }}
            disabled={!canSend}
            aria-disabled={!canSend || undefined}
            aria-label="Send reply"
            title={permissionReason}
            className={cn(
              'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
              canSend
                ? 'bg-primary text-primary-foreground hover:bg-[var(--k-accent-hover)]'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {isPending || sending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Send className="h-3 w-3" />
            )}
          </button>
        </DisabledReasonTooltip>
      </div>
      {error && (
        <div className="flex items-center gap-1 px-3.5 pb-1.5 text-[10px] text-kyumi-critical-text">
          <AlertCircle className="h-3 w-3 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}
