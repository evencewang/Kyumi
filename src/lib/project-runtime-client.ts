import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
  type TransportMethod,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export type ProjectRuntimeRecord = Record<string, unknown>

class ProjectRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'ProjectRuntimeError'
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

function record(value: unknown): ProjectRuntimeRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The project service returned an unexpected result.')
  }
  return value as ProjectRuntimeRecord
}

function records(value: unknown): ProjectRuntimeRecord[] {
  if (!Array.isArray(value)) {
    throw new Error('The project service returned an unexpected result.')
  }
  return value.map(record)
}

async function request<T>(
  input: {
    method: TransportMethod
    path: string
    body?: unknown
    headers?: Record<string, string>
    operationId?: string
    signal?: AbortSignal
  },
  transport: CommandTransport,
): Promise<T> {
  const result = await transport.request<T>({ ...input, auth: 'required' })
  if (!result.ok) throw new ProjectRuntimeError(result)
  return result.data
}

export async function fetchProjectsRuntime(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectRuntimeRecord[]> {
  return records(await request<unknown>({ method: 'GET', path: '/projects', signal }, transport))
}

export async function fetchProjectRuntime(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectRuntimeRecord> {
  return record(await request<unknown>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(projectId)}`,
    signal,
  }, transport))
}

export async function createProjectRuntime(
  input: { organizationId: string; name: string; description?: string; projectNumber?: string | null },
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectRuntimeRecord> {
  return record(await request<unknown>({
    method: 'POST',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/projects`,
    body: { name: input.name, description: input.description ?? null, project_number: input.projectNumber },
  }, transport))
}

export async function updateProjectRuntime(
  input: { projectId: string; name?: string; projectNumber?: string | null; description?: string | null; expectedUpdatedAt: string; operationId: string },
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectRuntimeRecord> {
  return record(await request<unknown>({
    method: 'PATCH',
    path: `/projects/${encodeURIComponent(input.projectId)}`,
    body: { name: input.name, project_number: input.projectNumber, description: input.description },
    headers: { 'If-Match': `"${input.expectedUpdatedAt}"` },
    operationId: input.operationId,
  }, transport))
}
