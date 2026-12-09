import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { ChevronDown, Mic, Paperclip, Ruler, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { DEFAULT_DFM_PRIORITY, priorityColor, priorityLabel } from '@/components/workspace/constants'
import {
  GdtIcon,
  THREAD_BODY_MAX_LENGTH,
  THREAD_TITLE_MAX_LENGTH,
  validateThreadAttachmentFiles,
} from '@/features/_shared'
import { createPinCreationFormValues, type PinCreationFormValues } from './lib/pin-creation-form'
import { DfmPriorityMenu } from './DfmComposerMenus'
import type { IssuePriority } from '@/types'
import { IssueSeverityChoice } from '@/features/_shared'

export type { PinCreationFormValues } from './lib/pin-creation-form'

interface PinCreationFormProps {
  onSubmit: (values: PinCreationFormValues) => void
  onCancel: () => void
  /** Controlled workspace draft. Omit to use the form's internal adapter. */
  values?: PinCreationFormValues
  onChange?: (values: PinCreationFormValues) => void
  defaultPriority?: IssuePriority
  isSubmitting?: boolean
  className?: string
  variant?: 'standalone' | 'popover'
  /** Omit auxiliary tools when the host only supports anchored comments. */
  auxiliaryTools?: boolean
  /**
   * When provided (2D only), the GD&T button swaps the footer for the injected
   * symbol picker (gdt slice owns it); `close` returns the footer to normal.
   * Absent (the 3D viewer), the button renders as a disabled placeholder.
   */
  renderGdtPicker?: (close: () => void) => ReactNode
  /** Reports the real rendered lifetime to the feature state owner. */
  onHostMountChange?: (mounted: boolean) => void
}

type ComposerMenu = 'priority'

/**
 * "Tightened bar" DFM item composer: meta bar (priority),
 * inline document-style body, footer toolbar. Hosted inside CommentPopover at
 * every creation site — the popover owns positioning and Escape-to-cancel.
 */
export function PinCreationForm({
  onSubmit,
  onCancel,
  values: controlledValues,
  onChange,
  defaultPriority = DEFAULT_DFM_PRIORITY,
  isSubmitting = false,
  className,
  variant = 'standalone',
  auxiliaryTools = true,
  renderGdtPicker,
  onHostMountChange,
}: PinCreationFormProps) {
  const [gdtPickerOpen, setGdtPickerOpen] = useState(false)
  const [internalValues, setInternalValues] = useState<PinCreationFormValues>(
    () => createPinCreationFormValues(defaultPriority),
  )
  const [openMenu, setOpenMenu] = useState<ComposerMenu | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const values = controlledValues ?? internalValues
  const { title, priority, severity, description, attachments } = values
  const [severityGap, setSeverityGap] = useState(false)

  useEffect(() => {
    onHostMountChange?.(true)
    return () => onHostMountChange?.(false)
  }, [onHostMountChange])

  const updateValues = (
    updater: (current: PinCreationFormValues) => PinCreationFormValues,
  ) => {
    const next = updater(values)
    if (controlledValues === undefined) setInternalValues(next)
    onChange?.(next)
  }

  const canSubmit = title.trim().length > 0
    && title.length <= THREAD_TITLE_MAX_LENGTH
    && description.length <= THREAD_BODY_MAX_LENGTH
    && !isSubmitting

  const toggleMenu = (menu: ComposerMenu) => (event: ReactMouseEvent) => {
    event.stopPropagation()
    setOpenMenu((current) => (current === menu ? null : menu))
  }

  // Escape inside an open menu closes just the menu; stopping propagation keeps
  // the host popover (which cancels the whole draft on Escape) out of it.
  const handleMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Escape' && openMenu) {
      event.stopPropagation()
      setOpenMenu(null)
    }
  }

  const stageFiles = (files: FileList | null) => {
    if (!files?.length) return
    const nextFiles = Array.from(files)
    const validationError = validateThreadAttachmentFiles(nextFiles, attachments.length)
    if (validationError) {
      toast.error(validationError)
      return
    }
    updateValues((current) => ({
      ...current,
      attachments: [...current.attachments, ...nextFiles],
    }))
  }

  return (
    <form
      className={cn(
        variant === 'popover'
          ? 'w-full'
          : 'w-[440px] max-w-[90vw] rounded-2xl border border-border bg-background shadow-lg',
        className,
      )}
      onClick={() => setOpenMenu(null)}
      onKeyDown={handleMenuKeyDown}
      onSubmit={(event) => {
        event.preventDefault()
        if (!canSubmit) return
        if (!severity) { setSeverityGap(true); return }
        onSubmit({
          title: title.trim(),
          priority,
          severity,
          description: description.trim(),
          attachments,
        })
      }}
    >
      {/* Meta bar: priority (tags went with 21-issues-tasks: the wire has none) */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
        <span className="relative ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={isSubmitting}
            aria-label="Priority"
            aria-expanded={openMenu === 'priority'}
            onClick={toggleMenu('priority')}
            className="flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs font-semibold text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: priorityColor[priority] }} />
            {priorityLabel[priority]}
            <ChevronDown className="h-3 w-3 text-muted-foreground" />
          </button>
          {openMenu === 'priority' && (
            <DfmPriorityMenu
              priority={priority}
              onSelect={(value) => {
                updateValues((current) => ({ ...current, priority: value }))
                setOpenMenu(null)
              }}
            />
          )}
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            aria-label="Close"
            className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      </div>

      <div className="h-px bg-muted" />

      <div className="px-3 py-2">
        <IssueSeverityChoice disabled={isSubmitting} onChange={(next) => {
          updateValues((current) => ({ ...current, severity: next }))
          setSeverityGap(false)
        }} value={severity} />
        {severityGap && !severity ? <p role="alert">Pick a severity.</p> : null}
      </div>

      {/* Inline document-style body */}
      <div className="px-4 py-3">
        <input
          type="text"
          value={title}
          onChange={(event) => updateValues((current) => ({ ...current, title: event.target.value }))}
          maxLength={THREAD_TITLE_MAX_LENGTH}
          placeholder="Add a title…"
          aria-label="Title"
          autoFocus
          data-autofocus
          disabled={isSubmitting}
          className="w-full bg-transparent text-[15px] font-semibold text-foreground placeholder-[#9CA3AF] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        />
        <textarea
          value={description}
          onChange={(event) => updateValues((current) => ({ ...current, description: event.target.value }))}
          maxLength={THREAD_BODY_MAX_LENGTH}
          placeholder="Describe the DFM concern…"
          aria-label="Description"
          rows={3}
          disabled={isSubmitting}
          className="mt-1 w-full resize-none bg-transparent text-[13px] leading-relaxed text-[var(--k-text-secondary)] placeholder-[#9CA3AF] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        />
      </div>

      {/* Staged attachments */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-4 pb-2">
          {attachments.map((file, index) => (
            <span
              key={`${file.name}-${index}`}
              className="flex items-center gap-1.5 rounded-full border border-border bg-muted py-0.5 pl-2 pr-1 text-[11px] font-medium text-muted-foreground"
            >
              <Paperclip className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />
              <span className="max-w-40 truncate">{file.name}</span>
              <button
                type="button"
                disabled={isSubmitting}
                aria-label={`Remove ${file.name}`}
                onClick={() => updateValues((current) => ({
                  ...current,
                  attachments: current.attachments.filter((_, i) => i !== index),
                }))}
                className="flex h-[15px] w-[15px] items-center justify-center rounded-full text-muted-foreground hover:text-kyumi-critical-text disabled:cursor-not-allowed"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Footer: the GD&T button swaps the toolbar row for the injected symbol
          picker; the hidden file input stays mounted so staged attachments
          survive the swap. */}
      {auxiliaryTools && <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          stageFiles(event.target.files)
          event.target.value = ''
        }}
      />}
      {gdtPickerOpen && renderGdtPicker ? (
        renderGdtPicker(() => setGdtPickerOpen(false))
      ) : (
      <div className="flex items-center justify-between border-t border-border px-3 py-2.5">
        {auxiliaryTools && <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isSubmitting}
            aria-label="Attach files"
            title="Attach files"
            onClick={() => fileInputRef.current?.click()}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Paperclip className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled
            aria-label="Measure"
            title="Measure distances (coming soon)"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Ruler className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={isSubmitting || !renderGdtPicker}
            aria-label="GD&T"
            title={renderGdtPicker ? 'Place a GD&T feature control frame' : 'GD&T (coming soon in 3D)'}
            onClick={() => setGdtPickerOpen(true)}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <GdtIcon className="h-[17px] w-[17px]" />
          </button>
          <button
            type="button"
            disabled
            aria-label="Voice note"
            title="Voice notes (coming soon)"
            className="flex h-8 w-8 cursor-not-allowed items-center justify-center rounded-lg border border-border bg-background text-muted-foreground"
          >
            <Mic className="h-4 w-4" />
          </button>
        </div>}
        <button
          type="submit"
          disabled={!canSubmit}
          className="rounded-[10px] bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSubmitting ? 'Creating…' : 'Create'}
        </button>
      </div>
      )}
    </form>
  )
}
