import { useEffect, useMemo } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  createFaiReportRuntime,
  decideFaiReportRuntime,
  deleteFaiCharacteristicRuntime,
  fetchFaiReportRuntime,
  fetchFaiReportsRuntime,
  putFaiCharacteristicRuntime,
  putFaiMeasurementRuntime,
  submitFaiReportRuntime,
} from '@/features/fai'
import {
  createSupabaseTransportAuthPort,
  runProjectEventStream,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { Database } from '@/types/database'

export type FaiStatus = Database['public']['Enums']['fai_status']
export type FaiDecision = Database['public']['Enums']['fai_decision']

export type FaiReportRow = Database['public']['Tables']['fai_reports']['Row'] & {
  aggregate_version: number
}
export type FaiCharacteristicRow = Database['public']['Tables']['fai_characteristics']['Row']
export type FaiMeasurementRow = Database['public']['Tables']['fai_measurements']['Row']

export type FaiCharacteristicWithMeasurement = FaiCharacteristicRow & {
  measurement: FaiMeasurementRow | null
}

export type FaiReportDetail = FaiReportRow & {
  characteristics: FaiCharacteristicWithMeasurement[]
}

function cachedFaiVersion(queryClient: QueryClient, reportId: string): number {
  const detail = queryClient.getQueryData<FaiReportDetail>(['fai-report', reportId])
  if (!detail || !Number.isInteger(detail.aggregate_version)) {
    throw new Error('Refresh this FAI report before saving changes.')
  }
  return detail.aggregate_version
}

function setCachedFaiVersion(
  queryClient: QueryClient,
  reportId: string,
  aggregateVersion: number,
) {
  queryClient.setQueryData<FaiReportDetail>(['fai-report', reportId], (current) => (
    current ? { ...current, aggregate_version: aggregateVersion } : current
  ))
}

function cachedListVersion(
  queryClient: QueryClient,
  projectId: string,
  reportId: string,
): number | undefined {
  for (const [, reports] of queryClient.getQueriesData<FaiReportRow[]>({
    queryKey: ['fai-reports', projectId],
  })) {
    const report = reports?.find((candidate) => candidate.id === reportId)
    if (report) return report.aggregate_version
  }
  return undefined
}

/** List FAI reports for a project, optionally filtered by milestone. */
export function useFaiReports(projectId: string | undefined, milestoneId?: string | undefined) {
  return useQuery({
    queryKey: ['fai-reports', projectId, milestoneId ?? null],
    enabled: !!projectId,
    queryFn: async ({ signal }): Promise<FaiReportRow[]> => (
      fetchFaiReportsRuntime({ projectId: projectId!, milestoneId, signal })
    ),
  })
}

/** Fetch a single FAI report with all characteristics and their measurements. */
export function useFaiReport(reportId: string | undefined) {
  return useQuery({
    queryKey: ['fai-report', reportId],
    enabled: !!reportId,
    queryFn: async ({ signal }): Promise<FaiReportDetail> => (
      fetchFaiReportRuntime(reportId!, signal)
    ),
  })
}

/** Create a new FAI report (server assigns report_number). */
export function useCreateFaiReport() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: {
      projectId: string
      milestoneId: string
      fileVersionId: string
      externalContactId?: string | null
      toolVersion: string
      supersedeId?: string | null
    }): Promise<FaiReportRow> => {
      const supersedeExpectedVersion = input.supersedeId
        ? cachedListVersion(queryClient, input.projectId, input.supersedeId)
        : null
      if (input.supersedeId && supersedeExpectedVersion === undefined) {
        throw new Error('Refresh FAI reports before superseding one.')
      }
      return createFaiReportRuntime({
        projectId: input.projectId,
        milestoneId: input.milestoneId,
        fileVersionId: input.fileVersionId,
        externalContactId: input.externalContactId,
        toolVersion: input.toolVersion,
        supersedeId: input.supersedeId,
        supersedeExpectedVersion,
        idempotencyKey: crypto.randomUUID(),
      })
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['fai-reports', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['activity', 'project', variables.projectId] })
    },
  })
}

/** Insert or update a single characteristic row (CTQ definition). */
export function useUpsertFaiCharacteristic() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: {
      reportId: string
      id?: string
      sequence: number
      featureLabel: string
      drawingZone?: string | null
      nominal?: number | null
      tolerancePlus?: number | null
      toleranceMinus?: number | null
      unit?: string
      measurementMethod?: string | null
      isCritical?: boolean
      annotationId?: string | null
    }): Promise<FaiCharacteristicRow> => {
      const result = await putFaiCharacteristicRuntime({
        reportId: input.reportId,
        characteristicId: input.id,
        expectedVersion: cachedFaiVersion(queryClient, input.reportId),
        idempotencyKey: crypto.randomUUID(),
        body: {
          sequence: input.sequence,
          feature_label: input.featureLabel,
          drawing_zone: input.drawingZone ?? null,
          nominal: input.nominal ?? null,
          tolerance_plus: input.tolerancePlus ?? null,
          tolerance_minus: input.toleranceMinus ?? null,
          unit: input.unit ?? 'mm',
          measurement_method: input.measurementMethod ?? null,
          is_critical: input.isCritical ?? false,
          annotation_id: input.annotationId ?? null,
        },
      })
      setCachedFaiVersion(queryClient, input.reportId, result.aggregate_version)
      return result.characteristic
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['fai-report', data.report_id] })
    },
  })
}

/** Delete a characteristic row. */
export function useDeleteFaiCharacteristic() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: { id: string; reportId: string }): Promise<void> => {
      const result = await deleteFaiCharacteristicRuntime({
        reportId: input.reportId,
        characteristicId: input.id,
        expectedVersion: cachedFaiVersion(queryClient, input.reportId),
        idempotencyKey: crypto.randomUUID(),
      })
      setCachedFaiVersion(queryClient, input.reportId, result.aggregate_version)
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['fai-report', variables.reportId] })
    },
  })
}

/** Insert or update the single measurement attached to a characteristic. */
export function useSubmitFaiMeasurement() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: {
      characteristicId: string
      reportId: string
      id?: string
      measuredValue?: number | null
      isPass?: boolean | null
      deviationNote?: string | null
    }): Promise<FaiMeasurementRow> => {
      const result = await putFaiMeasurementRuntime({
        reportId: input.reportId,
        characteristicId: input.characteristicId,
        expectedVersion: cachedFaiVersion(queryClient, input.reportId),
        idempotencyKey: crypto.randomUUID(),
        body: {
          measured_value: input.measuredValue ?? null,
          is_pass: input.isPass ?? null,
          deviation_note: input.deviationNote ?? null,
        },
      })
      setCachedFaiVersion(queryClient, input.reportId, result.aggregate_version)
      return result.measurement
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['fai-report', variables.reportId] })
    },
  })
}

/** Submit a draft report for review. */
export function useSubmitFaiReport() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: { reportId: string; projectId: string }): Promise<FaiReportRow> => {
      const report = await submitFaiReportRuntime({
        reportId: input.reportId,
        expectedVersion: cachedFaiVersion(queryClient, input.reportId),
        idempotencyKey: crypto.randomUUID(),
      })
      queryClient.setQueryData<FaiReportDetail>(['fai-report', input.reportId], (current) => (
        current ? { ...current, ...report } : current
      ))
      return report
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['fai-report', variables.reportId] })
      queryClient.invalidateQueries({ queryKey: ['fai-reports', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['activity', 'project', variables.projectId] })
    },
  })
}

/** Approve or reject a submitted report; auto-advances the milestone on non-fail. */
export function useDecideFaiReport() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: {
      reportId: string
      projectId: string
      decision: FaiDecision
    }): Promise<FaiReportRow> => {
      const report = await decideFaiReportRuntime({
        reportId: input.reportId,
        expectedVersion: cachedFaiVersion(queryClient, input.reportId),
        idempotencyKey: crypto.randomUUID(),
        decision: input.decision,
      })
      queryClient.setQueryData<FaiReportDetail>(['fai-report', input.reportId], (current) => (
        current ? { ...current, ...report } : current
      ))
      return report
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['fai-report', variables.reportId] })
      queryClient.invalidateQueries({ queryKey: ['fai-reports', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['milestones', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['activity', 'project', variables.projectId] })
    },
  })
}

/** Subscribe to realtime changes on FAI tables for a project. */
export function useFaiRealtime(projectId: string | undefined, reportId?: string | undefined) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null
  const userId = user?.id

  useEffect(() => {
    if (!projectId || !userId || !organizationId) return
    const controller = new AbortController()
    const reconcile = async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['fai-reports', projectId] }),
        ...(reportId
          ? [queryClient.invalidateQueries({ queryKey: ['fai-report', reportId] })]
          : []),
      ])
    }
    // The organisation stream carries every project the caller may read; this
    // hook answers for one of them.
    const isOwnProject = (event: DomainEventEnvelopeV1) => (
      event.project_id == null || event.project_id === projectId
    )

    const streamOptions = {
      baseUrl: getBackendApiBaseUrl(),
      userId,
      auth,
      signal: controller.signal,
      handlers: {
        onReady: (_cursor: string, meta?: { resumed: boolean }) => (
          meta?.resumed ? Promise.resolve() : reconcile()
        ),
        onEvent: (event: DomainEventEnvelopeV1) => (
          isOwnProject(event) && event.event_type === 'fai.report.changed.v1'
            ? reconcile()
            : Promise.resolve()
        ),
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
  }, [auth, organizationId, projectId, queryClient, reportId, userId])
}
