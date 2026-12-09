import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { createSupabaseTransportAuthPort } from './supabase-auth'
import { createCommandTransport } from './transport'
import type { CommandTransport, TransportFailure } from './types'

export interface DeletionOperationWire {
  operation_id: string
  target_kind: 'file' | 'projects'
  state: 'requested' | 'relational_committed' | 'object_cleanup_pending' | 'completed' | 'failed'
  project_ids: string[]
  file_id: string | null
  participant_counts: Record<string, number>
  updated_at: string
}

export class FileDeletionRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'FileDeletionRuntimeError'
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

function runtimeFailure(failure: TransportFailure): FileDeletionRuntimeError {
  return new FileDeletionRuntimeError(failure.message, failure.code, failure.certainty)
}

function requireOperation(
  value: unknown,
  expected: { operationId: string },
): DeletionOperationWire {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FileDeletionRuntimeError('The deletion service returned an unexpected result.', 'invalid_response')
  }
  const operation = value as Record<string, unknown>
  if (operation.operation_id !== expected.operationId
    || !Array.isArray(operation.project_ids)
    || typeof operation.state !== 'string') {
    throw new FileDeletionRuntimeError('The deletion service returned an unexpected result.', 'invalid_response')
  }
  return value as DeletionOperationWire
}

export async function deleteProjectsRuntime(
  input: { projectIds: string[]; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<DeletionOperationWire> {
  const body = { project_ids: input.projectIds }
  const result = await transport.request<DeletionOperationWire, typeof body>({
    method: 'POST',
    path: '/project-deletions',
    body,
    operationId: input.operationId,
    idempotencyKey: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const operation = requireOperation(result.data, { operationId: input.operationId })
  const expected = [...new Set(input.projectIds)].sort()
  if (operation.target_kind !== 'projects'
    || !['object_cleanup_pending', 'completed'].includes(operation.state)
    || [...operation.project_ids].sort().join('\0') !== expected.join('\0')) {
    throw new FileDeletionRuntimeError(
      'The project deletion did not complete.',
      'deletion_incomplete',
    )
  }
  return operation
}

export async function fetchDeletionOperationRuntime(
  operationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<DeletionOperationWire> {
  const result = await transport.request<DeletionOperationWire>({
    method: 'GET',
    path: `/deletion-operations/${encodeURIComponent(operationId)}`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireOperation(result.data, { operationId })
}
