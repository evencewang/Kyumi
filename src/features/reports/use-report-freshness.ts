import { useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import {
  createSupabaseTransportAuthPort,
  runProjectEventStream,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import { useOptionalOrganization } from '@/features/org-context'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import { dfmReportKeys } from './keys'

const REPORT_EVENT_TYPES = new Set(['report.run.changed.v1'])

function eventReportRunId(event: DomainEventEnvelopeV1): string | null {
  if (typeof event.payload.report_run_id === 'string') return event.payload.report_run_id
  return event.aggregate_type === 'report_run' ? event.aggregate_id : null
}

export function useReportFreshness({
  projectId,
  userId,
}: {
  projectId: string | undefined
  userId: string | undefined
}): { postgresChangesEnabled: boolean } {
  const queryClient = useQueryClient()
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null

  useEffect(() => {
    if (!projectId || !userId || !organizationId) return
    const controller = new AbortController()

    // A report event only moves this project's latest-report reads, so the whole
    // `dfm-reports` family (every project, every run) does not need sweeping.
    // A named run narrows the per-run detail read to that run; without one — an
    // unattributable event, or a stream that lost track via gap/resync/ready —
    // every mounted run detail is swept, as before.
    const invalidateReportFamilies = async (reportRunId?: string | null) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: dfmReportKeys.latestProjectTimeline(projectId, false),
        }),
        queryClient.invalidateQueries({
          queryKey: dfmReportKeys.latestProjectTimeline(projectId, true),
        }),
        queryClient.invalidateQueries({
          queryKey: reportRunId ? dfmReportKeys.run(reportRunId) : dfmReportKeys.runs,
        }),
      ])
    }

    // The organisation stream carries every project the caller may read; this
    // hook answers for one of them.
    const isOwnProject = (event: DomainEventEnvelopeV1) => (
      event.project_id == null || event.project_id === projectId
    )
    const handleEvent = (event: DomainEventEnvelopeV1) => (
      isOwnProject(event) && REPORT_EVENT_TYPES.has(event.event_type)
        ? invalidateReportFamilies(eventReportRunId(event))
        : Promise.resolve()
    )
    const reconcile = () => invalidateReportFamilies()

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

  return { postgresChangesEnabled: false }
}
