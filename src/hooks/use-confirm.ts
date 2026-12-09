import { createContext, useCallback, useContext } from 'react'

import type { ConfirmVariant } from '@/components/ui/confirm-dialog'
import { authIdentityChanged, captureAuthIdentity } from '@/lib/auth-identity'

export interface ConfirmOptions {
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: ConfirmVariant
  /**
   * Card 5.31 (R5-6): the confirm opens at once and reads what it names inside, as Settings' member removal does. Its
   * lines are held and its confirm stays dead until this answers the description; a failure shows `loadError` with a
   * Retry; an answer of null (the thing is gone) closes it as a cancel.
   */
  load?: () => Promise<Pick<ConfirmOptions, 'description'> | null>
  /** The line when `load` fails. */
  loadError?: string
}

export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>

export const ConfirmContext = createContext<ConfirmFn | null>(null)

/**
 * Imperative confirmation hook for destructive actions only. Returns a
 * function that opens a Kyumi-styled `ConfirmDialog` and resolves to `true`
 * when the user confirms, `false` when they cancel (button, ESC, or backdrop).
 *
 * Reads as a one-line replacement for `window.confirm`:
 *
 * ```ts
 * const confirm = useConfirm()
 * if (await confirm({ variant: 'destructive', title: 'Delete?', confirmLabel: 'Delete' })) {
 *   handleDelete()
 * }
 * ```
 *
 * Restrict to destructive confirmations. For informational notices use sonner
 * toasts; for complex flows use `<Dialog>` directly.
 *
 * Requires `<ConfirmProvider>` to be mounted higher in the tree
 * (typically at the app root in `App.tsx`).
 */
export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext)
  const guardedConfirm = useCallback(async (options: ConfirmOptions) => {
    if (!ctx) throw new Error('useConfirm must be used inside <ConfirmProvider>')
    const initiatingIdentity = captureAuthIdentity()
    const confirmed = await ctx(options)
    return confirmed && !authIdentityChanged(initiatingIdentity)
  }, [ctx])
  if (!ctx) {
    throw new Error('useConfirm must be used inside <ConfirmProvider>')
  }
  return guardedConfirm
}
