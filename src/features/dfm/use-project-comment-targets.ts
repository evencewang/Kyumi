import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'

import {
  fetchProjectCollaboration,
  projectCommentTargetsQueryKey,
} from '@/features/_shared'
import { useAuth } from '@/hooks/use-auth'
import type { DfmItem } from '@/types'

import { collaborationProjectionToDfmItems } from './collaboration-projection'

const TARGET_THREAD_LIMIT = 500

/**
 * Supplies the global command palette without changing the exact collaboration
 * query that owns the visible Comments surface. Review-session feedback stays
 * in Review; contextual optimistic items are retained until the index catches up.
 */
export function useProjectCommentTargets(
  projectId: string | undefined,
  contextualItems: readonly DfmItem[] = [],
  active = true,
) {
  const { user } = useAuth()
  const query = useQuery({
    queryKey: projectCommentTargetsQueryKey(projectId, user?.id),
    enabled: Boolean(active && projectId && user?.id),
    queryFn: async ({ signal }) => collaborationProjectionToDfmItems(
      await fetchProjectCollaboration({
        projectId: projectId!,
        includeSnapshotIssues: true,
        excludeAllReviewSessions: true,
        issueLimit: TARGET_THREAD_LIMIT,
        messageLimit: 1,
        attachmentLimit: 1,
        signal,
      }),
    ),
  })

  const items = useMemo(() => {
    const byId = new Map((query.data ?? []).map((item) => [item.id, item]))
    for (const item of contextualItems) {
      if (!item.reviewSessionId) byId.set(item.id, item)
    }
    return [...byId.values()]
  }, [contextualItems, query.data])

  return { ...query, items }
}
