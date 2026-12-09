import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'

import { useConfirm } from '@/hooks/use-confirm'

import {
  MasterNodeTreeSideCardDraftGuardContext,
  type MasterNodeTreeSideCardBeforeLeaveGuard,
  type RegisterMasterNodeTreeSideCardBeforeLeave,
} from './draft-guard-context'

export function MasterNodeTreeSideCardDraftGuardBoundary({
  children,
  registerBeforeLeave,
}: {
  children: ReactNode
  registerBeforeLeave: RegisterMasterNodeTreeSideCardBeforeLeave
}) {
  const confirmDiscard = useConfirm()
  const draftGuards = useRef(new Set<MasterNodeTreeSideCardBeforeLeaveGuard>())
  const registerDraftGuard = useCallback<RegisterMasterNodeTreeSideCardBeforeLeave>((guard) => {
    draftGuards.current.add(guard)
    return () => {
      draftGuards.current.delete(guard)
    }
  }, [])
  const confirmBeforeLeave = useCallback(async () => {
    for (const guard of draftGuards.current) {
      if (!(await guard())) return false
    }
    return true
  }, [])

  useEffect(
    () => registerBeforeLeave(confirmBeforeLeave),
    [confirmBeforeLeave, registerBeforeLeave],
  )

  const value = useMemo(() => ({
    confirmBeforeLeave,
    confirmDiscard,
    registerDraftGuard,
  }), [confirmBeforeLeave, confirmDiscard, registerDraftGuard])

  return (
    <MasterNodeTreeSideCardDraftGuardContext.Provider value={value}>
      {children}
    </MasterNodeTreeSideCardDraftGuardContext.Provider>
  )
}
