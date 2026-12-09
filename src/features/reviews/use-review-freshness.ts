import { useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import {
  createSupabaseTransportAuthPort,
  runProjectEventStream,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import { useOptionalOrganization } from '@/features/org-context'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

const REVIEW_EVENT_TYPES = new Set([
  'review.changed.v1',
  'review-participant.changed.v1',
  'review-decision.finalized.v1',
  'review-configuration.changed.v1',
])

function eventReviewId(event: DomainEventEnvelopeV1): string | null {
  if (typeof event.payload.review_id === 'string') return event.payload.review_id
  return event.aggregate_type === 'review' ? event.aggregate_id : null
}

export function useReviewFreshness({
  projectId,
  userId,
}: {
  projectId: string | undefined
  userId: string | undefined
}) {
  const queryClient = useQueryClient()
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null

  useEffect(() => {
    if (!projectId || !userId || !organizationId) return
    const controller = new AbortController()

    const invalidateReviewFamilies = async ({
      eventType,
      reviewId,
      reconcileAll = false,
    }: {
      eventType?: string
      reviewId?: string | null
      reconcileAll?: boolean
    } = {}) => {
      const invalidations = [
        queryClient.invalidateQueries({ queryKey: ['review-sessions', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['milestones', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['sub-milestones'] }),
      ]
      if (reconcileAll || eventType?.startsWith('review.')
        || eventType === 'review-participant.changed.v1'
        || eventType === 'review-decision.finalized.v1') {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: ['activity', 'project', projectId] }),
          queryClient.invalidateQueries({ queryKey: ['activity', 'all'] }),
          queryClient.invalidateQueries({ queryKey: ['dfm-items', projectId] }),
        )
      }
      if (reviewId) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: ['review-sessions', 'detail', reviewId],
          }),
          queryClient.invalidateQueries({ queryKey: ['review-workspace', reviewId] }),
        )
      }
      await Promise.all(invalidations)
    }

    // The organisation stream carries every project the caller may read; this
    // hook answers for one of them.
    const isOwnProject = (event: DomainEventEnvelopeV1) => (
      event.project_id == null || event.project_id === projectId
    )
    const handleEvent = (event: DomainEventEnvelopeV1) => (
      isOwnProject(event) && REVIEW_EVENT_TYPES.has(event.event_type)
        ? invalidateReviewFamilies({
            eventType: event.event_type,
            reviewId: eventReviewId(event),
          })
        : Promise.resolve()
    )
    const reconcile = () => invalidateReviewFamilies({ reconcileAll: true })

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
        onAccessRevoked: reconcile,
      },
    }
    // One organisation stream feeds every consumer in the page; none opens
    // before the organisation is known (the route refuses a request without
    // it, 400 ORG_CONTEXT_REQUIRED; only members stream, R17).
    void runProjectEventStream({ ...streamOptions, organizationId })

    return () => controller.abort()
  }, [auth, organizationId, projectId, queryClient, userId])
}
