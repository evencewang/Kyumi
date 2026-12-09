import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from '@/hooks/use-confirm'

interface QueueEntry {
  options: ConfirmOptions
  resolve: (value: boolean) => void
}

/** A confirm's own read (5.31, R5-6): what it names, read while it is open. */
interface Loaded {
  entry: QueueEntry
  status: 'loading' | 'ready' | 'failed'
  description?: string
}

/**
 * App-root provider that hosts a single `ConfirmDialog` and exposes the
 * imperative `useConfirm()` hook. Concurrent calls queue (one dialog at a
 * time) so we never render stacked confirmations.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<QueueEntry | null>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [attempt, setAttempt] = useState(0)
  const queue = useRef<QueueEntry[]>([])
  // The entry whose close has begun (its next is being shown): a read that answers after it changes nothing (5.31
  // review), or the queue would move twice and the confirm queued behind it never resolve.
  const closing = useRef<QueueEntry | null>(null)

  const showNext = useCallback(() => {
    const next = queue.current.shift()
    if (next) {
      setActive(next)
      setOpen(true)
    } else {
      setActive(null)
    }
  }, [])

  const confirm = useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        queue.current.push({ options, resolve })
        if (!active) showNext()
      }),
    [active, showNext],
  )

  // Card 5.31 (R5-6): a confirm with a read opens at once and reads inside, its confirm dead until the answer. An
  // answer of null (gone meanwhile) closes it as a cancel.
  useEffect(() => {
    const load = active?.options.load
    if (!active || !load) return
    let current = true
    // Until the answer the dialog reads as loading (`reading` below: no answer for this entry yet, or a Retry's).
    load().then((answer) => {
      if (!current || closing.current === active) return
      if (answer === null) {
        closing.current = active
        active.resolve(false)
        setOpen(false)
        window.setTimeout(showNext, 0)
        return
      }
      setLoaded({ entry: active, status: 'ready', ...(answer.description !== undefined ? { description: answer.description } : {}) })
    }, () => {
      if (current && closing.current !== active) setLoaded({ entry: active, status: 'failed' })
    })
    return () => { current = false }
  }, [active, attempt, showNext])

  const handleConfirm = useCallback(() => {
    active?.resolve(true)
  }, [active])

  const handleCancel = useCallback(() => {
    active?.resolve(false)
  }, [active])

  // The dialog itself calls onOpenChange(false) after either onConfirm or
  // onCancel, OR when ESC / backdrop closes it without a button. We treat
  // raw dismiss as cancel.
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next && active) {
        closing.current = active
        // Resolve as false if the dialog closed without an explicit confirm
        // (the explicit-confirm path resolves first then closes; double-resolve
        // is no-op for a Promise).
        active.resolve(false)
      }
      setOpen(next)
      if (!next) {
        // Defer queue advance to the next tick so the close animation completes.
        window.setTimeout(showNext, 0)
      }
    },
    [active, showNext],
  )

  const reading = active?.options.load ? (loaded?.entry === active ? loaded : { status: 'loading' as const }) : null
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {active && (
        <ConfirmDialog
          open={open}
          onOpenChange={handleOpenChange}
          title={active.options.title}
          description={reading
            ? (reading.status === 'ready' && 'description' in reading ? reading.description : undefined)
            : active.options.description}
          confirmLabel={active.options.confirmLabel}
          cancelLabel={active.options.cancelLabel}
          variant={active.options.variant}
          onConfirm={handleConfirm}
          onCancel={handleCancel}
          {...(reading ? {
            confirmDisabled: reading.status !== 'ready',
            reserveLines: true,
            error: reading.status === 'failed' ? active.options.loadError ?? 'Couldn’t load this. Try again.' : null,
            onRetry: () => {
              setLoaded({ entry: active, status: 'loading' })
              setAttempt((count) => count + 1)
            },
          } : {})}
        />
      )}
    </ConfirmContext.Provider>
  )
}
