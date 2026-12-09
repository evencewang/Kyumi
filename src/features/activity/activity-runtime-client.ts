import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { ActivityPage, ActivityRow } from './types'

export class ActivityRuntimeError extends Error {
  readonly code: string
  readonly status: number | null

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'ActivityRuntimeError'
    this.code = failure.code
    this.status = failure.status
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function activityRow(value: unknown): ActivityRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  const row = value as Partial<ActivityRow>
  if (typeof row.id !== 'string'
    || typeof row.project_id !== 'string'
    || typeof row.action !== 'string'
    || typeof row.entity_type !== 'string'
    || typeof row.created_at !== 'string'
    || typeof row.user_name !== 'string'
    || !(row.project_name === null || typeof row.project_name === 'string')
    || !row.metadata
    || typeof row.metadata !== 'object'
    || Array.isArray(row.metadata)) invalid()
  return row as ActivityRow
}

function invalid(): never {
  throw new Error('The activity service returned an unexpected result.')
}

async function fetchHttpActivity(
  projectId: string | undefined,
  signal: AbortSignal | undefined,
  transport: CommandTransport,
): Promise<ActivityRow[]> {
  const path = projectId
    ? `/projects/${encodeURIComponent(projectId)}/activity`
    : '/activity'
  const result = await transport.request<ActivityPage>({ method: 'GET', path, signal })
  if (!result.ok) throw new ActivityRuntimeError(result)
  if (!result.data || !Array.isArray(result.data.items)) invalid()
  return result.data.items.map(activityRow)
}

export async function fetchActivityRuntime(
  input: { projectId?: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<ActivityRow[]> {
  return fetchHttpActivity(input.projectId, input.signal, transport)
}
