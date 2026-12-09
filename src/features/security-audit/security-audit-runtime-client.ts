import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { AuditFilters, SecurityAuditEvent, SecurityAuditPage } from './types'

export class SecurityAuditRuntimeError extends Error {
  readonly status: number | null
  readonly code: string
  constructor(failure: Pick<TransportFailure, 'message' | 'status' | 'code'>) {
    super(failure.message)
    this.name = 'SecurityAuditRuntimeError'
    this.status = failure.status
    this.code = failure.code
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function invalid(): never {
  throw new SecurityAuditRuntimeError({ message: 'The audit service returned an unexpected result.', status: null, code: 'invalid_response' })
}

function nullableText(value: unknown): boolean {
  return value === null || typeof value === 'string'
}

function auditEvent(value: unknown, organizationId: string): SecurityAuditEvent {
  if (!record(value) || value.org_id !== organizationId) invalid()
  for (const key of ['id', 'occurred_at', 'recorded_at', 'event_type', 'resource_type']) {
    if (typeof value[key] !== 'string') invalid()
  }
  if (!Number.isFinite(Date.parse(value.occurred_at as string)) || !Number.isFinite(Date.parse(value.recorded_at as string))) invalid()
  for (const key of ['project_id', 'actor_user_id', 'actor_display_name', 'target_user_id', 'target_display_name', 'target_email', 'resource_id']) {
    if (!nullableText(value[key])) invalid()
  }
  if (!['authentication', 'invitation', 'permission'].includes(String(value.category))) invalid()
  if (value.actor_kind !== 'user' && value.actor_kind !== 'system' && value.actor_kind !== 'unknown') invalid()
  if (!record(value.before_state) || !record(value.after_state) || !record(value.metadata)) invalid()
  return value as unknown as SecurityAuditEvent
}

export async function fetchSecurityAuditPage(
  organizationId: string,
  filters: AuditFilters,
  cursor: string | null,
  signal?: AbortSignal,
  transport: CommandTransport = createCommandTransport({ baseUrl: getBackendApiBaseUrl(), auth: createSupabaseTransportAuthPort() }),
): Promise<SecurityAuditPage> {
  const query = new URLSearchParams({ limit: '50' })
  if (filters.category !== 'all') query.set('category', filters.category)
  if (filters.from) query.set('from', new Date(`${filters.from}T00:00:00`).toISOString())
  // The end date includes the selected local calendar day; the API's to is exclusive.
  if (filters.to) {
    const end = new Date(`${filters.to}T00:00:00`)
    end.setDate(end.getDate() + 1)
    query.set('to', end.toISOString())
  }
  if (cursor) query.set('cursor', cursor)
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/organizations/${encodeURIComponent(organizationId)}/audit-events?${query}`,
    headers: { 'X-Kyumi-Organization-Id': organizationId },
    signal,
  })
  if (!result.ok) throw new SecurityAuditRuntimeError(result)
  if (!record(result.data) || !Array.isArray(result.data.items) || !nullableText(result.data.next_cursor) || !nullableText(result.data.coverage_started_at)) invalid()
  if (typeof result.data.coverage_started_at === 'string' && !Number.isFinite(Date.parse(result.data.coverage_started_at))) invalid()
  return {
    items: result.data.items.map((value) => auditEvent(value, organizationId)),
    next_cursor: result.data.next_cursor as string | null,
    coverage_started_at: result.data.coverage_started_at as string | null,
  }
}
