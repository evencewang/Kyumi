import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useAuth } from '@/hooks/use-auth'
import { rebuildInboxKey } from '@/hooks/use-rebuild-freshness'

import { clearQueueMentionRuntime } from './queue-runtime-client'

/**
 * The mention's clear, sent once its Issue has opened from a link that
 * carries `mention=` and never on the press (R55, R171). Clearing a mention
 * also reads its Inbox item, so the Inbox and its badge are read again after
 * it; the Queue neither lists nor counts mentions, so it is left alone. When
 * 21's front end posts `POST /me/reads` on opening, it takes this call's
 * place here. A clear that fails leaves the mention where it is.
 */
export function useQueueMentionClear() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const userId = user?.id
  return useCallback((mentionId: string) => {
    void clearQueueMentionRuntime(mentionId)
      .then(() => queryClient.invalidateQueries({ queryKey: rebuildInboxKey(userId ?? '') }))
      .catch(() => undefined)
  }, [queryClient, userId])
}
