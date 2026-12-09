import { createContext } from 'react'

import type { ConfirmFn } from '@/hooks/use-confirm'

export type MasterNodeTreeSideCardBeforeLeaveGuard = () => Promise<boolean>

export type RegisterMasterNodeTreeSideCardBeforeLeave = (
  guard: MasterNodeTreeSideCardBeforeLeaveGuard,
) => (() => void)

/** The open New issue form's Publish, as its own Enter runs it (card 5.14). */
export type MasterNodeTreeSideCardDraftSubmit = () => void

export interface MasterNodeTreeSideCardDraftGuardContextValue {
  confirmBeforeLeave: MasterNodeTreeSideCardBeforeLeaveGuard
  confirmDiscard: ConfirmFn
  registerDraftGuard: RegisterMasterNodeTreeSideCardBeforeLeave
  /**
   * Card 5.14 (batch-1 R1 10A, call 16): a pin's New issue form hands its Publish to the screen around it, so Enter over
   * the viewer with the lab's draft open (`host.submitDraft`, 2.48) runs it. Left out (the MNT side card), nothing is
   * handed over.
   */
  registerDraftSubmit?: (submit: MasterNodeTreeSideCardDraftSubmit) => (() => void)
}

export const MasterNodeTreeSideCardDraftGuardContext = createContext<
  MasterNodeTreeSideCardDraftGuardContextValue
>({
  confirmBeforeLeave: async () => true,
  confirmDiscard: async () => true,
  registerDraftGuard: () => () => undefined,
})
