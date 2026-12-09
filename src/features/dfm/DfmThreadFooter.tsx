import { useRef } from 'react'
import { Check, Mic, Move, Paperclip, Ruler } from 'lucide-react'
import { DisabledReasonTooltip, GdtIcon } from '@/features/_shared'
import { cn } from '@/lib/utils'
import type { DfmItem } from '@/types'

type ThreadAction = 'resolve' | 'reopen'

interface DfmThreadFooterProps {
  shape: DfmItem['shape']
  readOnly: boolean
  readOnlyMessage: string
  isResolved: boolean
  anyPending: boolean
  attachmentPending: boolean
  canReposition: boolean
  repositionDisabledReason?: string
  onAttachFiles: (files: FileList | null) => void
  onReposition?: () => void
  onAction: (action: ThreadAction) => void
  /** Opens the GD&T symbol picker (2D). Absent renders a disabled placeholder. */
  onGdtClick?: () => void
}

export function DfmThreadFooter({
  shape,
  readOnly,
  readOnlyMessage,
  isResolved,
  anyPending,
  attachmentPending,
  canReposition,
  repositionDisabledReason,
  onAttachFiles,
  onReposition,
  onAction,
  onGdtClick,
}: DfmThreadFooterProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const writeDisabledReason = readOnly ? readOnlyMessage : undefined
  const actionsDisabled = anyPending || readOnly
  const moveDisabled = readOnly || !canReposition
  let moveDisabledReason: string | undefined
  if (readOnly) moveDisabledReason = readOnlyMessage
  else if (!canReposition) moveDisabledReason = repositionDisabledReason

  return (
    <div className="flex shrink-0 items-center justify-between border-t border-border px-3 py-2.5">
      <div className="flex items-center gap-1.5">
        <DisabledReasonTooltip reason={writeDisabledReason}>
          <button
            type="button"
            aria-label="Attach files"
            title={readOnly ? undefined : 'Attach files'}
            disabled={readOnly || attachmentPending}
            onClick={() => {
              if (!readOnly) fileInputRef.current?.click()
            }}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Paperclip className="h-4 w-4" />
          </button>
        </DisabledReasonTooltip>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => {
            onAttachFiles(event.target.files)
            event.target.value = ''
          }}
        />
        <button
          type="button"
          disabled
          aria-label="Measure"
          title="Measure distances (coming soon)"
          className="flex h-8 w-8 cursor-not-allowed items-center justify-center rounded-lg border border-border bg-background text-muted-foreground"
        >
          <Ruler className="h-4 w-4" />
        </button>
        <DisabledReasonTooltip reason={writeDisabledReason}>
          <button
            type="button"
            aria-label="GD&T"
            title={
              readOnly
                ? undefined
                : onGdtClick
                  ? 'Place a GD&T feature control frame'
                  : 'GD&T (coming soon in 3D)'
            }
            disabled={readOnly || !onGdtClick}
            onClick={() => {
              if (!readOnly) onGdtClick?.()
            }}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <GdtIcon className="h-[17px] w-[17px]" />
          </button>
        </DisabledReasonTooltip>
        <button
          type="button"
          disabled
          aria-label="Voice note"
          title="Voice notes (coming soon)"
          className="flex h-8 w-8 cursor-not-allowed items-center justify-center rounded-lg border border-border bg-background text-muted-foreground"
        >
          <Mic className="h-4 w-4" />
        </button>
        {shape !== 'gdt' && onReposition && (
          <DisabledReasonTooltip reason={moveDisabledReason}>
            <button
              type="button"
              aria-label="Reposition"
              title={moveDisabled ? undefined : 'Move this pin to a new spot on the part'}
              disabled={moveDisabled}
              onClick={() => {
                if (!moveDisabled) onReposition()
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Move className="h-4 w-4" />
            </button>
          </DisabledReasonTooltip>
        )}
      </div>
      <div className="flex items-center gap-2">
        {isResolved ? (
          <DisabledReasonTooltip reason={writeDisabledReason}>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => onAction('reopen')}
              className={cn(
                'rounded-[9px] border border-kyumi-critical bg-kyumi-critical-bg px-4 py-2 text-[13px] font-semibold text-kyumi-critical-text transition-colors hover:bg-kyumi-critical-bg',
                actionsDisabled && 'cursor-not-allowed opacity-60',
              )}
            >
              Reopen
            </button>
          </DisabledReasonTooltip>
        ) : (
          <DisabledReasonTooltip reason={writeDisabledReason}>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => onAction('resolve')}
              className={cn(
                'flex items-center gap-1.5 rounded-[9px] bg-primary px-4 py-2 text-[13px] font-semibold text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)]',
                actionsDisabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <Check className="h-3.5 w-3.5" />
              Resolve
            </button>
          </DisabledReasonTooltip>
        )}
      </div>
    </div>
  )
}
