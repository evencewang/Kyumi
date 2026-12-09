import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export interface FileVersionPartContext {
  partId: string
  partName: string
  nodeId: string
  nodeKind: 'change' | 'release'
  nodeLabel: string | null
  nodeState: string
  checkinId: string
  checkinSeq: number
  checkinNote: string
  checkedInAt: string
}

export interface FileVersionPartContexts {
  projectId: string
  fileId: string
  fileVersionId: string
  contexts: FileVersionPartContext[]
}

export interface FileVersionPartContextScope {
  projectId: string
  fileVersionId: string
}

export class FileVersionContextRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(message: string, code: string, certainty: 'definite' | 'uncertain' = 'definite') {
    super(message)
    this.name = 'FileVersionContextRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): FileVersionContextRuntimeError {
  return new FileVersionContextRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new FileVersionContextRuntimeError(
    'The saved-version lookup returned an unexpected result.',
    'invalid_response',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string'
    && Number.isFinite(Date.parse(value))
}

function context(value: unknown): FileVersionPartContext {
  if (!isRecord(value)
    || !isNonEmptyString(value.part_id)
    || !isNonEmptyString(value.part_name)
    || !isNonEmptyString(value.node_id)
    || (value.node_kind !== 'change' && value.node_kind !== 'release')
    || !(value.node_label === null || value.node_label === undefined || typeof value.node_label === 'string')
    || !isNonEmptyString(value.node_state)
    || !isNonEmptyString(value.checkin_id)
    || !Number.isInteger(value.checkin_seq)
    || (value.checkin_seq as number) < 1
    || typeof value.checkin_note !== 'string'
    || !isTimestamp(value.checked_in_at)) invalidResponse()

  return {
    partId: value.part_id,
    partName: value.part_name,
    nodeId: value.node_id,
    nodeKind: value.node_kind,
    nodeLabel: value.node_label ?? null,
    nodeState: value.node_state,
    checkinId: value.checkin_id,
    checkinSeq: value.checkin_seq as number,
    checkinNote: value.checkin_note,
    checkedInAt: value.checked_in_at,
  }
}

export async function fetchFileVersionPartContexts(
  scope: FileVersionPartContextScope,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<FileVersionPartContexts> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(scope.projectId)}/file-versions/${encodeURIComponent(scope.fileVersionId)}/part-contexts`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data)
    || result.data.project_id !== scope.projectId
    || result.data.file_version_id !== scope.fileVersionId
    || !isNonEmptyString(result.data.file_id)
    || !(result.data.contexts === undefined || Array.isArray(result.data.contexts))) {
    invalidResponse()
  }

  return {
    projectId: result.data.project_id,
    fileId: result.data.file_id,
    fileVersionId: result.data.file_version_id,
    contexts: (result.data.contexts ?? []).map(context),
  }
}
