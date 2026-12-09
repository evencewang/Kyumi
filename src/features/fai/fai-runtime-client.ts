import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
  type TransportResult,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { Database } from '@/types/database'

export type FaiReportWire = Database['public']['Tables']['fai_reports']['Row'] & {
  aggregate_version: number
}
export type FaiCharacteristicWire = Database['public']['Tables']['fai_characteristics']['Row']
export type FaiMeasurementWire = Database['public']['Tables']['fai_measurements']['Row']
export type FaiCharacteristicWithMeasurementWire = FaiCharacteristicWire & {
  measurement: FaiMeasurementWire | null
}
export type FaiReportDetailWire = FaiReportWire & {
  characteristics: FaiCharacteristicWithMeasurementWire[]
}

interface FaiReportPageWire {
  items: FaiReportWire[]
  next_cursor: string | null
}

interface FaiCharacteristicMutationWire {
  characteristic: FaiCharacteristicWire
  report_id: string
  aggregate_version: number
}

interface FaiMeasurementMutationWire {
  measurement: FaiMeasurementWire
  report_id: string
  aggregate_version: number
}

export interface FaiReportVersionWire {
  report_id: string
  aggregate_version: number
}

export class FaiRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'FaiRuntimeError'
    this.code = failure.status === 403 ? '42501' : failure.code
    this.status = failure.status
    this.certainty = failure.certainty
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function failure(value: TransportFailure): FaiRuntimeError {
  return new FaiRuntimeError(value)
}

function report(value: unknown): FaiReportWire {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  const candidate = value as Partial<FaiReportWire>
  if (typeof candidate.id !== 'string'
    || typeof candidate.project_id !== 'string'
    || !Number.isInteger(candidate.aggregate_version)) invalid()
  return candidate as FaiReportWire
}

function invalid(): never {
  throw new Error('The FAI service returned an unexpected result.')
}

function query(entries: Array<[string, string | number | null | undefined]>): string {
  const params = new URLSearchParams()
  for (const [key, value] of entries) {
    if (value !== null && value !== undefined && value !== '') params.set(key, String(value))
  }
  return params.size ? `?${params.toString()}` : ''
}

export async function fetchFaiReportsRuntime(
  input: { projectId: string; milestoneId?: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<FaiReportWire[]> {
  const reports: FaiReportWire[] = []
  let cursor: string | null = null
  do {
    const result: TransportResult<FaiReportPageWire> = await transport.request<FaiReportPageWire>({
      method: 'GET',
      path: `/projects/${encodeURIComponent(input.projectId)}/fai-reports${query([
        ['milestone_id', input.milestoneId],
        ['cursor', cursor],
        ['limit', 100],
      ])}`,
      signal: input.signal,
    })
    if (!result.ok) throw failure(result)
    if (!result.data || !Array.isArray(result.data.items)) invalid()
    reports.push(...result.data.items.map(report))
    const next: string | null = result.data.next_cursor ?? null
    if (next && next === cursor) invalid()
    cursor = next
  } while (cursor)
  return reports
}

export async function fetchFaiReportRuntime(
  reportId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<FaiReportDetailWire> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/fai-reports/${encodeURIComponent(reportId)}`,
    signal,
  })
  if (!result.ok) throw failure(result)
  if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data)) invalid()
  const detail = result.data as {
    report?: unknown
    characteristics?: Array<{ characteristic?: unknown; measurement?: unknown }>
  }
  const reportRow = report(detail.report)
  if (reportRow.id !== reportId || !Array.isArray(detail.characteristics)) invalid()
  return {
    ...reportRow,
    characteristics: detail.characteristics.map((entry) => {
      if (!entry.characteristic
        || typeof entry.characteristic !== 'object'
        || Array.isArray(entry.characteristic)) invalid()
      return {
        ...(entry.characteristic as FaiCharacteristicWire),
        measurement: (entry.measurement ?? null) as FaiMeasurementWire | null,
      }
    }),
  }
}

export async function createFaiReportRuntime(
  input: {
    projectId: string
    milestoneId: string
    fileVersionId: string
    externalContactId?: string | null
    toolVersion: string
    supersedeId?: string | null
    supersedeExpectedVersion?: number | null
    idempotencyKey: string
  },
  transport: CommandTransport = defaultTransport(),
): Promise<FaiReportWire> {
  const result = await transport.request<{ report: unknown }>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/fai-reports`,
    idempotencyKey: input.idempotencyKey,
    operationId: input.idempotencyKey,
    body: {
      milestone_id: input.milestoneId,
      file_version_id: input.fileVersionId,
      external_contact_id: input.externalContactId ?? null,
      tool_version: input.toolVersion,
      supersede_id: input.supersedeId ?? null,
      supersede_expected_version: input.supersedeExpectedVersion ?? null,
    },
  })
  if (!result.ok) throw failure(result)
  return report(result.data.report)
}

export async function putFaiCharacteristicRuntime(
  input: {
    reportId: string
    characteristicId?: string
    expectedVersion: number
    idempotencyKey: string
    body: Record<string, unknown>
  },
  transport: CommandTransport = defaultTransport(),
): Promise<FaiCharacteristicMutationWire> {
  const path = `/fai-reports/${encodeURIComponent(input.reportId)}/characteristics${
    input.characteristicId ? `/${encodeURIComponent(input.characteristicId)}` : ''
  }`
  const result = await transport.request<FaiCharacteristicMutationWire>({
    method: input.characteristicId ? 'PUT' : 'POST',
    path,
    headers: { 'If-Match': `"${input.expectedVersion}"` },
    idempotencyKey: input.idempotencyKey,
    operationId: input.idempotencyKey,
    body: input.body,
  })
  if (!result.ok) throw failure(result)
  if (result.data.report_id !== input.reportId
    || !Number.isInteger(result.data.aggregate_version)) invalid()
  return result.data
}

export async function deleteFaiCharacteristicRuntime(
  input: {
    reportId: string
    characteristicId: string
    expectedVersion: number
    idempotencyKey: string
  },
  transport: CommandTransport = defaultTransport(),
): Promise<FaiReportVersionWire> {
  const result = await transport.request<FaiReportVersionWire>({
    method: 'DELETE',
    path: `/fai-reports/${encodeURIComponent(input.reportId)}/characteristics/${encodeURIComponent(input.characteristicId)}`,
    headers: { 'If-Match': `"${input.expectedVersion}"` },
    idempotencyKey: input.idempotencyKey,
    operationId: input.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return result.data
}

export async function putFaiMeasurementRuntime(
  input: {
    reportId: string
    characteristicId: string
    expectedVersion: number
    idempotencyKey: string
    body: Record<string, unknown>
  },
  transport: CommandTransport = defaultTransport(),
): Promise<FaiMeasurementMutationWire> {
  const result = await transport.request<FaiMeasurementMutationWire>({
    method: 'PUT',
    path: `/fai-reports/${encodeURIComponent(input.reportId)}/characteristics/${encodeURIComponent(input.characteristicId)}/measurement`,
    headers: { 'If-Match': `"${input.expectedVersion}"` },
    idempotencyKey: input.idempotencyKey,
    operationId: input.idempotencyKey,
    body: input.body,
  })
  if (!result.ok) throw failure(result)
  return result.data
}

export async function submitFaiReportRuntime(
  input: { reportId: string; expectedVersion: number; idempotencyKey: string },
  transport: CommandTransport = defaultTransport(),
): Promise<FaiReportWire> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/fai-reports/${encodeURIComponent(input.reportId)}/submit`,
    headers: { 'If-Match': `"${input.expectedVersion}"` },
    idempotencyKey: input.idempotencyKey,
    operationId: input.idempotencyKey,
    body: {},
  })
  if (!result.ok) throw failure(result)
  return report(result.data)
}

export async function decideFaiReportRuntime(
  input: {
    reportId: string
    expectedVersion: number
    idempotencyKey: string
    decision: Database['public']['Enums']['fai_decision']
  },
  transport: CommandTransport = defaultTransport(),
): Promise<FaiReportWire> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/fai-reports/${encodeURIComponent(input.reportId)}/decision`,
    headers: { 'If-Match': `"${input.expectedVersion}"` },
    idempotencyKey: input.idempotencyKey,
    operationId: input.idempotencyKey,
    body: { decision: input.decision },
  })
  if (!result.ok) throw failure(result)
  return report(result.data)
}
