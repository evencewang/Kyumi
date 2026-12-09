import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

export type ConfirmVariant = 'destructive' | 'default'

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: ConfirmVariant
  /**
   * An async confirm keeps the dialog open until it settles: it closes on
   * success, and on failure stays open so the same button retries.
   */
  onConfirm: () => void | Promise<void>
  onCancel?: () => void
  /** One line naming why the last confirm failed. */
  error?: string | null
  /** A Retry beside the line, for a read the confirm waits on that failed. */
  onRetry?: () => void
  /** The confirm button stays dead, as while what it acts on is still being read. */
  confirmDisabled?: boolean
  /** The confirm button's word while an async confirm runs ("Removing…"). */
  busyLabel?: string
  /**
   * Holds the description's two lines and the line's row from the first
   * frame, so what lands later moves no button.
   */
  reserveLines?: boolean
}

/**
 * Reusable destructive-confirmation modal built on the project's `Dialog`
 * primitive. Use this for *destructive* confirmations only (delete, discard,
 * remove). For informational notices use a `sonner` toast; for complex flows
 * use the `Dialog` primitive directly.
 *
 * While an async confirm runs, Cancel stays live and the confirm button reads
 * its busy word (the up-rev Withdraw confirm's rule, G3 fix): Cancel then
 * leaves the command to finish without the dialog.
 *
 * For imperative usage from event handlers, prefer `useConfirm()` from
 * `@/hooks/use-confirm` - it returns `Promise<boolean>` and reads as a
 * one-line replacement for `window.confirm`.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'default',
  onConfirm,
  onCancel,
  error,
  onRetry,
  confirmDisabled = false,
  busyLabel,
  reserveLines = false,
}: ConfirmDialogProps) {
  const isDestructive = variant === 'destructive'
  const [pending, setPending] = useState(false)

  const handleCancel = () => {
    onCancel?.()
    onOpenChange(false)
  }

  const handleConfirm = () => {
    const result = onConfirm()
    if (!(result instanceof Promise)) {
      onOpenChange(false)
      return
    }
    setPending(true)
    void result
      .then(() => onOpenChange(false), () => undefined)
      .finally(() => setPending(false))
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description || reserveLines ? (
            <DialogDescription className={cn(reserveLines && 'min-h-10')}>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        {error || reserveLines ? (
          <div className={cn('flex items-center gap-2', reserveLines && 'min-h-8')}>
            {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
            {error && onRetry ? (
              <Button onClick={onRetry} size="sm" variant="ghost">Retry</Button>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={handleCancel}>
            {cancelLabel}
          </Button>
          <Button
            aria-busy={pending || undefined}
            disabled={pending || confirmDisabled}
            onClick={handleConfirm}
            className={cn(isDestructive && 'bg-kyumi-critical text-primary-foreground hover:bg-kyumi-critical')}
          >
            {pending && busyLabel ? busyLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
