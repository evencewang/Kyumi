import { useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import {
  createSupabaseTransportAuthPort,
  invalidateProjectCommentTargets,
  runProjectEventStream,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import { useOptionalOrganization } from '@/features/org-context'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

const COLLABORATION_EVENT_PREFIXES = [
  'thread.',
  'message.',
  'markup.',
  'thread-attachment.',
  // Visibility is part of every summary aggregate: an external collaborator's
  // grant or loss changes which files (and therefore threads) the caller can
  // see, so the right-sensitive families must reconcile on access changes.
  'external-collaborator.access-changed.',
] as const

function isCollaborationEvent(event: DomainEventEnvelopeV1): boolean {
  return COLLABORATION_EVENT_PREFIXES.some((prefix) => event.event_type.startsWith(prefix))
}

/** How many command ids the hook remembers to refresh each command once. */
const REMEMBERED_OPERATIONS = 200

function eventThreadId(event: DomainEventEnvelopeV1): string | null {
  if (typeof event.payload.thread_id === 'string') return event.payload.thread_id
  return event.aggregate_type === 'thread' ? event.aggregate_id : null
}

export function useCollaborationFreshness({
  projectId,
  userId,
}: {
  projectId: string | undefined
  userId: string | undefined
}): void {
  const queryClient = useQueryClient()
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null

  useEffect(() => {
    if (!projectId || !userId || !organizationId) return
    const controller = new AbortController()

    const invalidateProjectFamilies = async ({
      threadId,
      reconcileMessages = false,
      resetThreads = false,
    }: {
      threadId?: string | null
      reconcileMessages?: boolean
      resetThreads?: boolean
    } = {}) => {
      const invalidations = [
        queryClient.invalidateQueries({
          queryKey: ['dfm-items', projectId],
          predicate: (query) => {
            const userMarker = query.queryKey.lastIndexOf('__user__')
            return userMarker >= 0 && query.queryKey[userMarker + 1] === userId
          },
        }),
        invalidateProjectCommentTargets(queryClient, projectId, userId),
        // An access change revokes what the caller may see; invalidation alone
        // retains the old aggregate through the denied refetch, so the
        // issues family (collaboration reads and visibility-scoped revision
        // summaries) is RESET — cached data disappears immediately, active
        // queries refetch, and a denied refetch surfaces as an error rather
        // than as the revoked counts or editor. Ordinary thread events keep
        // the invalidate-only freshness path.
        resetThreads
          ? queryClient.resetQueries({ queryKey: ['issues', projectId] })
          : queryClient.invalidateQueries({ queryKey: ['issues', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['annotations'] }),
      ]
      if (threadId) {
        invalidations.push(queryClient.invalidateQueries({
          queryKey: ['issue-messages', threadId],
        }))
      } else if (reconcileMessages) {
        invalidations.push(queryClient.invalidateQueries({ queryKey: ['issue-messages'] }))
      }
      await Promise.all(invalidations)
    }

    // The organisation stream carries every project the caller may read; this
    // hook answers for one of them.
    const isOwnProject = (event: DomainEventEnvelopeV1) => (
      event.project_id == null || event.project_id === projectId
    )
    // One command, one refresh (5.24, batch-3 F3). A reply's row triggers
    // report `thread.changed.v1` and `message.changed.v1` in the command's
    // own transaction, so both are committed before the stream hands over
    // the first, and the first refresh already reads them both. The second
    // was a whole second refetch of every Issue read on the page, run after
    // the first had landed. An access change is never skipped.
    const refreshedOperations = new Set<string>()
    const firstForOperation = (event: DomainEventEnvelopeV1, threadId: string | null) => {
      if (!event.operation_id) return true
      const key = `${event.operation_id}:${threadId ?? ''}`
      if (refreshedOperations.has(key)) return false
      refreshedOperations.add(key)
      if (refreshedOperations.size > REMEMBERED_OPERATIONS) {
        refreshedOperations.delete(refreshedOperations.values().next().value!)
      }
      return true
    }
    const handleEvent = (event: DomainEventEnvelopeV1) => {
      if (!isOwnProject(event) || !isCollaborationEvent(event)) return Promise.resolve()
      const threadId = eventThreadId(event)
      const resetThreads = event.event_type.startsWith('external-collaborator.access-changed')
      if (!resetThreads && !firstForOperation(event, threadId)) return Promise.resolve()
      return invalidateProjectFamilies({ threadId, resetThreads })
    }
    const reconcile = () => invalidateProjectFamilies({ reconcileMessages: true })

    const streamOptions = {
      baseUrl: getBackendApiBaseUrl(),
      userId,
      auth,
      signal: controller.signal,
      handlers: {
        onReady: (_cursor: string, meta?: { resumed: boolean }) => (
          meta?.resumed ? Promise.resolve() : reconcile()
        ),
        onEvent: handleEvent,
        onGap: (event: DomainEventEnvelopeV1) => (
          isOwnProject(event) ? reconcile() : Promise.resolve()
        ),
        onResyncRequired: reconcile,
        // The stream says this person lost access (5.24b): the right-sensitive
        // Issue family is RESET, as for an access-change event, so no count
        // or editor stays on show through the denied refetch.
        onAccessRevoked: () => invalidateProjectFamilies({ reconcileMessages: true, resetThreads: true }),
      },
    }
    // One organisation stream feeds every consumer in the page; none opens
    // before the organisation is known (the route refuses a request without
    // it, 400 ORG_CONTEXT_REQUIRED; only members stream, R17).
    void runProjectEventStream({ ...streamOptions, organizationId })

    return () => controller.abort()
  }, [auth, organizationId, projectId, queryClient, userId])
}
