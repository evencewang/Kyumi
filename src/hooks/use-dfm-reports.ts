import { useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  askReport,
  createProjectTimelineReport,
  isTerminalReportStatus,
  type AskReportAnswer,
  type AskReportTurn,
  type ReportRun,
} from '@/lib/report-api'
import { useAuth } from '@/hooks/use-auth'
import {
  dfmReportKeys,
  readLatestProjectTimelineReport,
  readReportRun,
} from '@/features/reports'

export { dfmReportKeys } from '@/features/reports'

const REPORT_POLL_INTERVAL_MS = 1500

export function useReportRun(reportRunId: string | null | undefined) {
  const { session } = useAuth()

  return useQuery({
    queryKey: dfmReportKeys.run(reportRunId),
    enabled: !!reportRunId && !!session?.access_token,
    refetchInterval: (query) => {
      if (query.state.status === 'error') return false
      const run = query.state.data as ReportRun | undefined
      return run && !isTerminalReportStatus(run.status) ? REPORT_POLL_INTERVAL_MS : false
    },
    queryFn: async ({ signal }): Promise<ReportRun> => {
      if (!reportRunId) throw new Error('Report run id is required.')
      if (!session?.access_token) throw new Error('Sign in again to view this report.')
      return readReportRun(reportRunId, session.access_token, signal)
    },
  })
}

export function useLatestProjectTimelineReport(
  projectId: string | null | undefined,
  options: { enabled?: boolean; succeededOnly?: boolean } = {},
) {
  const { session } = useAuth()
  const succeededOnly = options.succeededOnly ?? false

  return useQuery({
    queryKey: dfmReportKeys.latestProjectTimeline(projectId, succeededOnly),
    enabled: (options.enabled ?? true) && !!projectId && !!session?.access_token,
    refetchInterval: (query) => {
      if (query.state.status === 'error') return false
      const run = query.state.data as ReportRun | null | undefined
      return run && !isTerminalReportStatus(run.status) ? REPORT_POLL_INTERVAL_MS : false
    },
    queryFn: async ({ signal }): Promise<ReportRun | null> => {
      if (!projectId) throw new Error('Project id is required.')
      if (!session?.access_token) throw new Error('Sign in again to view report history.')
      return readLatestProjectTimelineReport(projectId, session.access_token, {
        succeededOnly,
        signal,
      })
    },
  })
}

export function useGenerateProjectTimelineReport() {
  const { session } = useAuth()
  const queryClient = useQueryClient()
  const pendingIdentity = useRef<{
    projectId: string
    includeAi: boolean
    operationId: string
    idempotencyKey: string
  } | null>(null)

  return useMutation({
    mutationFn: async (input: { projectId: string; includeAi?: boolean }): Promise<ReportRun> => {
      if (!session?.access_token) {
        throw new Error('Sign in again to generate a decision tracing report.')
      }

      const includeAi = input.includeAi ?? false
      if (
        pendingIdentity.current?.projectId !== input.projectId
        || pendingIdentity.current.includeAi !== includeAi
      ) {
        pendingIdentity.current = {
          projectId: input.projectId,
          includeAi,
          operationId: crypto.randomUUID(),
          idempotencyKey: crypto.randomUUID(),
        }
      }
      return createProjectTimelineReport(input.projectId, session.access_token, {
        includeAi,
        operationId: pendingIdentity.current.operationId,
        idempotencyKey: pendingIdentity.current.idempotencyKey,
      })
    },
    onSuccess: (run, input) => {
      pendingIdentity.current = null
      queryClient.setQueryData(dfmReportKeys.run(run.id), run)
      queryClient.invalidateQueries({ queryKey: dfmReportKeys.latestProjectTimeline(input.projectId, false) })
      queryClient.invalidateQueries({ queryKey: dfmReportKeys.latestProjectTimeline(input.projectId, true) })
    },
  })
}

export function useAskReport() {
  const { session } = useAuth()

  return useMutation({
    mutationFn: async (input: {
      reportRunId: string
      question: string
      history?: AskReportTurn[]
    }): Promise<AskReportAnswer> => {
      if (!session?.access_token) {
        throw new Error('Sign in again to ask Kyumi AI.')
      }

      return askReport(input.reportRunId, input.question, session.access_token, {
        history: input.history,
      })
    },
  })
}
