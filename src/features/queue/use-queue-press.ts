import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef, useState } from 'react'

import { useAuth } from '@/hooks/use-auth'
import { rebuildQueueKey } from '@/hooks/use-rebuild-freshness'
import { writeWorkspaceDeepLink } from '@/lib/workspace-deep-link'

import {
  fetchQueueAskStateRuntime,
  fetchQueueDraftSentBackRuntime,
  type QueueRow,
} from './queue-runtime-client'

/**
 * The press (R55, R145): a row opens its window through the deep link, and a
 * row whose ask has ended goes instead, with nothing said. The check is the
 * ask itself, or the draft behind a Sent back row.
 *
 * `pressingRowId` is the row that is out, so the page can draw it pressed
 * and busy while it waits. It is held from the press until the page leaves;
 * only a row that stays (its ask has ended) lets go. The other rows are
 * untouched and stay live.
 */
export function useQueuePress(navigate: (to: string) => void) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const userId = user?.id
  const checking = useRef(new Set<string>())
  const [pressingRowId, setPressingRowId] = useState<string | null>(null)

  const refetchQueue = useCallback(() => (
    queryClient.invalidateQueries({ queryKey: rebuildQueueKey(userId ?? '') })
  ), [queryClient, userId])

  // A check the server never answered (network, 5xx) is not an ended ask:
  // the landing goes ahead and the window is the judge (principles 2 and 13).
  const ended = useCallback(async (row: QueueRow) => {
    try {
      if (row.kind === 'sent_back') {
        if (!row.draftId) return false
        const draft = await fetchQueueDraftSentBackRuntime(row.draftId)
        if (draft === 'gone') return true
        return draft.sentBackRequestId === null || draft.sentBackRequestId !== row.requestId
      }
      if (!row.requestId) return false
      return await fetchQueueAskStateRuntime(row.requestId) !== 'pending'
    } catch {
      return false
    }
  }, [])

  const press = useCallback(async (row: QueueRow) => {
    if (checking.current.has(row.id)) return
    checking.current.add(row.id)
    setPressingRowId(row.id)
    if (await ended(row)) {
      // The row stays and goes with the next read: the press lets go of it.
      checking.current.delete(row.id)
      setPressingRowId((current) => (current === row.id ? null : current))
      await refetchQueue()
      return
    }
    // An ask's link opens its up-rev window: it names no Issue and no mention.
    navigate(writeWorkspaceDeepLink({ ...row, threadId: null, mentionId: null }))
  }, [ended, navigate, refetchQueue])

  return { press, pressingRowId }
}
