import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { MasterNodeTreeRelatedClassification } from '../types'

/** The command identity a Related mutation carries on every replay. */
export interface MasterNodeTreeSideCardCommandIdentity {
  operationId: string
  idempotencyKey: string
}

export function newSideCardCommandIdentity(): MasterNodeTreeSideCardCommandIdentity {
  const operationId = crypto.randomUUID()
  return { operationId, idempotencyKey: operationId }
}

const RELATED_CLASSIFICATIONS = new Set<MasterNodeTreeRelatedClassification>([
  'analysis', 'test', 'datasheet', 'photo', 'document', 'others',
])

// The label map lives in the shared kernel (03c-1); re-exported so no caller moves.
export { relatedClassificationLabel } from '@/features/_shared'

function isRelatedClassification(value: unknown): value is MasterNodeTreeRelatedClassification {
  return RELATED_CLASSIFICATIONS.has(value as MasterNodeTreeRelatedClassification)
}

export class RelatedFileRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'RelatedFileRuntimeError'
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

function runtimeFailure(failure: TransportFailure): RelatedFileRuntimeError {
  return new RelatedFileRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new RelatedFileRuntimeError(
    'The related file service returned an unexpected result.',
    'invalid_response',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value))
}

/** The result of one Related association command, or its idempotent replay. */
export interface MasterNodeTreeRelatedMutationResult {
  partId: string
  checkinId: string
  associationId: string
  fileVersionId: string
  classification: MasterNodeTreeRelatedClassification
  kind: 'associate' | 'remove'
  associatedBy: string
  associatedAt: string
  removedAt: string | null
  removedBy: string | null
}

function mutationResult(
  value: unknown,
  expected: { partId: string; checkinId: string; fileVersionId: string },
): MasterNodeTreeRelatedMutationResult {
  if (!isRecord(value)
    || value.part_id !== expected.partId
    || value.checkin_id !== expected.checkinId
    || value.file_version_id !== expected.fileVersionId
    || !isString(value.association_id)
    || !isRelatedClassification(value.classification)
    || (value.kind !== 'associate' && value.kind !== 'remove')
    || !isString(value.associated_by)
    || !isTimestamp(value.associated_at)
    || !isNullableString(value.removed_at)
    || !isNullableString(value.removed_by)
    // A removal answers with complete removal provenance; an association
    // answers with none.
    || (value.kind === 'remove'
      ? value.removed_at === null || value.removed_by === null
      : value.removed_at !== null || value.removed_by !== null)) invalidResponse()
  return {
    partId: value.part_id,
    checkinId: value.checkin_id,
    associationId: value.association_id,
    fileVersionId: value.file_version_id,
    classification: value.classification,
    kind: value.kind,
    associatedBy: value.associated_by,
    associatedAt: value.associated_at,
    removedAt: value.removed_at,
    removedBy: value.removed_by,
  }
}

export async function associateRelatedFileRuntime(
  input: {
    partId: string
    checkinId: string
    fileVersionId: string
    classification: MasterNodeTreeRelatedClassification
    identity: MasterNodeTreeSideCardCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<MasterNodeTreeRelatedMutationResult> {
  const body = {
    kind: 'associate',
    file_version_id: input.fileVersionId,
    classification: input.classification,
  }
  const result = await transport.request<unknown, typeof body>({
    method: 'POST',
    path: `/parts/${encodeURIComponent(input.partId)}/checkins/${encodeURIComponent(input.checkinId)}/related-files`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResult(result.data, {
    partId: input.partId,
    checkinId: input.checkinId,
    fileVersionId: input.fileVersionId,
  })
}

export async function removeRelatedFileRuntime(
  input: {
    partId: string
    checkinId: string
    fileVersionId: string
    associationId: string
    identity: MasterNodeTreeSideCardCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<MasterNodeTreeRelatedMutationResult> {
  // Compare-and-set: the command names the exact association row *and* the
  // file version it expects, so a stale remove can never touch the row a
  // later re-association created. The underlying project file is untouched.
  const body = {
    kind: 'remove',
    file_version_id: input.fileVersionId,
    association_id: input.associationId,
  }
  const result = await transport.request<unknown, typeof body>({
    method: 'POST',
    path: `/parts/${encodeURIComponent(input.partId)}/checkins/${encodeURIComponent(input.checkinId)}/related-files`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResult(result.data, {
    partId: input.partId,
    checkinId: input.checkinId,
    fileVersionId: input.fileVersionId,
  })
}
