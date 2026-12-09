import {
  createCommandTransport,
  type TransportAuthPort,
  type TransportFailure,
  type TransportMethod,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import { getSupabaseActiveOrganizationId } from '@/lib/active-organization'
import type { Json } from '@/types/database'

export interface ReportRun {
  id: string
  report_type: 'review_cycle' | 'project_timeline'
  project_id: string
  review_session_id: string | null
  revision_set_id: string | null
  file_id: string | null
  file_version_id: string | null
  requested_by_user_id: string | null
  status: ReportRunStatus
  snapshot_at: string | null
  payload_version: string | null
  payload_json: Json | null
  payload_hash: string | null
  prompt_version: string | null
  model_name: string | null
  result_json: Json | null
  result_markdown: string | null
  error_code: string | null
  error_message: string | null
  retry_count: number
  created_at: string
  started_at: string | null
  completed_at: string | null
}

export interface AskReportTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface AskReportAnswer {
  answer: string
  cited_event_ids: string[]
  model_name: string
  prompt_version: string
}

export type ReportRunStatus =
  | 'queued'
  | 'building_payload'
  | 'generating_ai'
  | 'validating_ai'
  | 'persisting'
  | 'succeeded'
  | 'failed'

export class ReportApiError extends Error {
  code: string
  details: unknown

  constructor(message: string, code = 'request_failed', details: unknown = null) {
    super(message)
    this.name = 'ReportApiError'
    this.code = code
    this.details = details
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function reportRunRecord(payload: unknown): Record<string, unknown> {
  const root = asRecord(payload)
  if (!root) {
    throw new ReportApiError('Report service returned an invalid response.', 'invalid_response', payload)
  }

  for (const key of ['report_run', 'run', 'data']) {
    const nested = asRecord(root[key])
    if (nested) return nested
  }

  return root
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' ? value : null
}

function numberField(record: Record<string, unknown>, key: string, fallback: number): number {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function jsonField(record: Record<string, unknown>, key: string): Json | null {
  return (record[key] ?? null) as Json | null
}

function mapReportRun(payload: unknown): ReportRun {
  const record = reportRunRecord(payload)
  const id = stringField(record, 'id') ?? stringField(record, 'report_run_id')
  const projectId = stringField(record, 'project_id')
  const status = stringField(record, 'status')

  if (!id || !projectId || !status) {
    throw new ReportApiError('Report service returned an incomplete report run.', 'invalid_response', payload)
  }

  return {
    id,
    report_type: (stringField(record, 'report_type') ?? 'review_cycle') as ReportRun['report_type'],
    project_id: projectId,
    review_session_id: stringField(record, 'review_session_id'),
    revision_set_id: stringField(record, 'revision_set_id'),
    file_id: stringField(record, 'file_id'),
    file_version_id: stringField(record, 'file_version_id'),
    requested_by_user_id: stringField(record, 'requested_by_user_id'),
    status: status as ReportRun['status'],
    snapshot_at: stringField(record, 'snapshot_at'),
    payload_version: stringField(record, 'payload_version'),
    payload_json: jsonField(record, 'payload_json'),
    payload_hash: stringField(record, 'payload_hash'),
    prompt_version: stringField(record, 'prompt_version'),
    model_name: stringField(record, 'model_name'),
    result_json: jsonField(record, 'result_json'),
    result_markdown: stringField(record, 'result_markdown'),
    error_code: stringField(record, 'error_code'),
    error_message: stringField(record, 'error_message'),
    retry_count: numberField(record, 'retry_count', 0),
    created_at: stringField(record, 'created_at') ?? new Date().toISOString(),
    started_at: stringField(record, 'started_at'),
    completed_at: stringField(record, 'completed_at'),
  }
}

function transportAuth(accessToken: string): TransportAuthPort {
  return {
    getAccessToken: async () => accessToken,
    getActiveOrganizationId: getSupabaseActiveOrganizationId,
  }
}

function throwReportFailure(failure: TransportFailure): never {
  if (failure.kind === 'cancelled') throw new DOMException('Aborted', 'AbortError')
  if (failure.kind === 'network' || failure.kind === 'timeout') {
    throw new ReportApiError(
      `Could not reach kyumi-restapi-main. ${failure.message}`,
      'backend_unreachable',
      failure.details,
    )
  }
  throw new ReportApiError(failure.message, failure.code, failure.details)
}

async function fetchJson<T>(
  path: string,
  accessToken: string,
  request: {
    method?: TransportMethod
    body?: unknown
    signal?: AbortSignal
    operationId?: string
    idempotencyKey?: string
    timeoutMs?: number
  } = {},
): Promise<T> {
  const result = await createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: transportAuth(accessToken),
  }).request<T>({
    method: request.method ?? 'GET',
    path,
    body: request.body,
    signal: request.signal,
    operationId: request.operationId,
    idempotencyKey: request.idempotencyKey,
    timeoutMs: request.timeoutMs,
  })
  if (!result.ok) throwReportFailure(result)
  return result.data
}

export async function createProjectTimelineReport(
  projectId: string,
  accessToken: string,
  options?: {
    includeAi?: boolean
    signal?: AbortSignal
    operationId?: string
    idempotencyKey?: string
  },
): Promise<ReportRun> {
  const operationId = options?.operationId ?? crypto.randomUUID()
  const idempotencyKey = options?.idempotencyKey ?? crypto.randomUUID()
  const response = await fetchJson<unknown>('/reports/project-timeline', accessToken, {
    method: 'POST',
    operationId,
    idempotencyKey,
    body: {
      project_id: projectId,
      include_ai: options?.includeAi ?? false,
    },
    signal: options?.signal,
  })

  return mapReportRun(response)
}

export async function askReport(
  reportRunId: string,
  question: string,
  accessToken: string,
  options?: { history?: AskReportTurn[]; signal?: AbortSignal },
): Promise<AskReportAnswer> {
  const response = await fetchJson<Partial<AskReportAnswer>>(`/reports/${reportRunId}/ask`, accessToken, {
    method: 'POST',
    body: {
      question,
      history: options?.history ?? [],
    },
    signal: options?.signal,
    timeoutMs: 60_000,
  })

  if (typeof response?.answer !== 'string' || !response.answer.trim()) {
    throw new ReportApiError('Kyumi AI returned an empty answer.', 'invalid_response', response)
  }

  return {
    answer: response.answer,
    cited_event_ids: Array.isArray(response.cited_event_ids)
      ? response.cited_event_ids.filter((id): id is string => typeof id === 'string')
      : [],
    model_name: typeof response.model_name === 'string' ? response.model_name : 'unknown',
    prompt_version: typeof response.prompt_version === 'string' ? response.prompt_version : 'unknown',
  }
}

export async function getReportRun(
  reportRunId: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<ReportRun> {
  const response = await fetchJson<unknown>(`/reports/${reportRunId}`, accessToken, { signal })

  return mapReportRun(response)
}

export async function getLatestProjectTimelineReport(
  projectId: string,
  accessToken: string,
  options?: { succeededOnly?: boolean; signal?: AbortSignal },
): Promise<ReportRun | null> {
  const params = new URLSearchParams({
    project_id: projectId,
    report_type: 'project_timeline',
    latest: 'true',
    succeeded_only: String(options?.succeededOnly ?? false),
  })
  const response = await fetchJson<unknown | null>(`/reports?${params}`, accessToken, {
    signal: options?.signal,
  })
  return response === null ? null : mapReportRun(response)
}

export async function exportReportPdf(
  reportRunId: string,
  accessToken: string,
  options?: { includeAi?: boolean },
): Promise<Blob> {
  const params = new URLSearchParams()
  if (options?.includeAi !== undefined) {
    params.set('include_ai', String(options.includeAi))
  }

  const result = await createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: transportAuth(accessToken),
  }).request<Blob>({
    method: 'GET',
    path: `/reports/${reportRunId}/export/pdf?${params}`,
    responseType: 'blob',
    headers: { Accept: 'application/pdf' },
    timeoutMs: 60_000,
  })
  if (!result.ok) throwReportFailure(result)
  return result.data
}

export function isTerminalReportStatus(status: string | null | undefined): boolean {
  return status === 'succeeded' || status === 'failed'
}

// AI open-risk severity ranking - highest priority first. Mirrors the backend
// (`_SEVERITY_ORDER` in kyumi-restapi-main). Unknown severities sort last.
const AI_RISK_SEVERITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 }

function riskSeverityRank(severity: string): number {
  return AI_RISK_SEVERITY_ORDER[severity] ?? Number.MAX_SAFE_INTEGER
}

/**
 * Order AI open risks highest-priority first (high → medium → low). New reports
 * are already persisted in this order by the backend; this is a defensive sort
 * so the *UI* is correct even for older reports persisted before backend
 * ordering existed (their stored markdown/PDF strings are not re-sorted).
 * Stable: items of equal severity keep their original relative order.
 */
export function sortRisksBySeverity<T extends { severity: string }>(risks: readonly T[]): T[] {
  return [...risks].sort((a, b) => riskSeverityRank(a.severity) - riskSeverityRank(b.severity))
}
