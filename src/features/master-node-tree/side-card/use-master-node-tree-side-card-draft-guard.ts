import { useCallback, useContext, useEffect, useRef } from 'react'

import type { ConfirmOptions } from '@/hooks/use-confirm'

import { MasterNodeTreeSideCardDraftGuardContext } from './draft-guard-context'

export function useMasterNodeTreeSideCardBeforeLeave() {
  return useContext(MasterNodeTreeSideCardDraftGuardContext).confirmBeforeLeave
}

export function useMasterNodeTreeSideCardDraftGuard({
  hasDraft,
  onDiscard,
  prompt,
}: {
  hasDraft: boolean
  onDiscard: () => void
  prompt: ConfirmOptions
}) {
  const { confirmDiscard, registerDraftGuard } = useContext(
    MasterNodeTreeSideCardDraftGuardContext,
  )
  const discardedRef = useRef(false)

  useEffect(() => {
    if (hasDraft) discardedRef.current = false
  }, [hasDraft])

  const guard = useCallback(async () => {
    if (!hasDraft || discardedRef.current) return true
    const confirmed = await confirmDiscard(prompt)
    if (confirmed) {
      discardedRef.current = true
      onDiscard()
    }
    return confirmed
  }, [confirmDiscard, hasDraft, onDiscard, prompt])

  useEffect(
    () => registerDraftGuard(guard),
    [guard, registerDraftGuard],
  )

  return guard
}
