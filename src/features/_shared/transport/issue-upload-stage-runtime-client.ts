import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { createSupabaseTransportAuthPort } from './supabase-auth'
import { createCommandTransport } from './transport'
import type { components } from './generated/schema'
import type { CommandTransport, TransportFailure } from './types'

export type IssueUploadStageWire = components['schemas']['IssueUploadStageProjection']
export type IssueUploadFileWire = components['schemas']['IssueUploadFileProjection']
export type IssueUploadGrantWire = components['schemas']['IssueUploadGrant']
export type IssueUploadTargetWire = components['schemas']['IssueUploadTarget']
export type CreateIssueUploadStageWire = components['schemas']['CreateIssueUploadStage']
export type ReserveIssueUploadFileWire = components['schemas']['ReserveIssueUploadFile']

export const ISSUE_UPLOAD_FILE_MAX_BYTES = 50 * 1024 * 1024
export const ISSUE_UPLOAD_COMPOSER_MAX_BYTES = 250 * 1024 * 1024
export const ISSUE_UPLOAD_COMPOSER_MAX_FILES = 10

const STAGE_STATES = new Set<IssueUploadStageWire['state']>([
  'open', 'cancelled', 'expired', 'adopted',
])
const FILE_STATES = new Set<IssueUploadFileWire['state']>([
  'reserved', 'ready', 'cancelled', 'adopted',
])
const IMAGE_TYPES = new Set<ReserveIssueUploadFileWire['content_type']>([
  'image/png', 'image/jpeg', 'image/webp',
])
const LOWER_SHA256 = /^[0-9a-f]{64}$/

export class IssueUploadStageRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'
  readonly details: unknown

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
    details: unknown = null,
  ) {
    super(message)
    this.name = 'IssueUploadStageRuntimeError'
    this.code = code
    this.certainty = certainty
    this.details = details
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): IssueUploadStageRuntimeError {
  return new IssueUploadStageRuntimeError(
    failure.message,
    failure.code,
    failure.certainty,
    failure.details,
  )
}

function invalidResponse(message = 'The issue upload service returned an unexpected result.'): never {
  throw new IssueUploadStageRuntimeError(message, 'invalid_response')
}

function mutationResponse<T>(decode: () => T): T {
  try {
    return decode()
  } catch (error) {
    if (error instanceof IssueUploadStageRuntimeError && error.code === 'invalid_response') {
      throw new IssueUploadStageRuntimeError(error.message, error.code, 'uncertain', error.details)
    }
    throw error
  }
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidResponse()
  return value as Record<string, unknown>
}

function requireString(value: unknown): string {
  if (typeof value !== 'string' || !value) invalidResponse()
  return value
}

function requireDate(value: unknown): string {
  const text = requireString(value)
  if (!Number.isFinite(Date.parse(text))) invalidResponse()
  return text
}

function requireTarget(value: unknown): IssueUploadTargetWire {
  const target = requireRecord(value)
  if (typeof target.part_id !== 'string' || !target.part_id
    || !Number.isSafeInteger(target.revision_number) || Number(target.revision_number) < 1
    || typeof target.file_version_id !== 'string' || !target.file_version_id
    || (target.draft_id !== null && target.draft_id !== undefined && typeof target.draft_id !== 'string')
    || (target.dimension !== '2d' && target.dimension !== '3d')) invalidResponse()
  return value as IssueUploadTargetWire
}

function sameTarget(left: IssueUploadTargetWire, right: IssueUploadTargetWire): boolean {
  return left.part_id === right.part_id
    && left.revision_number === right.revision_number
    && (left.draft_id ?? null) === (right.draft_id ?? null)
    && left.file_version_id === right.file_version_id
    && left.dimension === right.dimension
}

function requireGrant(value: unknown): IssueUploadGrantWire {
  const grant = requireRecord(value)
  requireString(grant.signed_upload_url)
  requireDate(grant.expires_at)
  if (grant.required_headers !== undefined) {
    const headers = requireRecord(grant.required_headers)
    if (Object.values(headers).some((header) => typeof header !== 'string')) invalidResponse()
  }
  return value as IssueUploadGrantWire
}

function requireFile(value: unknown, expected?: {
  stageId?: string
  fileId?: string
  metadata?: ReserveIssueUploadFileWire
}): IssueUploadFileWire {
  const file = requireRecord(value)
  const stageId = requireString(file.stage_id)
  const fileId = requireString(file.file_id)
  if (!FILE_STATES.has(file.state as IssueUploadFileWire['state'])
    || typeof file.file_name !== 'string' || !file.file_name
    || !IMAGE_TYPES.has(file.content_type as ReserveIssueUploadFileWire['content_type'])
    || !Number.isSafeInteger(file.size_bytes) || Number(file.size_bytes) < 1
    || Number(file.size_bytes) > ISSUE_UPLOAD_FILE_MAX_BYTES
    || typeof file.checksum_sha256 !== 'string' || !LOWER_SHA256.test(file.checksum_sha256)
    || (file.verified_sha256 !== null
      && (typeof file.verified_sha256 !== 'string' || !LOWER_SHA256.test(file.verified_sha256)))
    || (file.ready_at !== null && typeof file.ready_at !== 'string')) invalidResponse()
  requireDate(file.created_at)
  if (file.ready_at !== null) requireDate(file.ready_at)
  if (file.upload_grant !== null && file.upload_grant !== undefined) requireGrant(file.upload_grant)
  if (file.state === 'ready'
    && (file.ready_at === null || file.verified_sha256 !== file.checksum_sha256)) invalidResponse()
  if (expected?.stageId && stageId !== expected.stageId) invalidResponse()
  if (expected?.fileId && fileId !== expected.fileId) invalidResponse()
  if (expected?.metadata && (file.file_name !== expected.metadata.file_name
    || file.content_type !== expected.metadata.content_type
    || file.size_bytes !== expected.metadata.size_bytes
    || file.checksum_sha256 !== expected.metadata.checksum_sha256)) invalidResponse()
  return value as IssueUploadFileWire
}

function requireStage(value: unknown, expected?: {
  stageId?: string
  composerId?: string
  target?: IssueUploadTargetWire
}): IssueUploadStageWire {
  const stage = requireRecord(value)
  const stageId = requireString(stage.stage_id)
  const composerId = requireString(stage.composer_id)
  const target = requireTarget(stage.target)
  if (!STAGE_STATES.has(stage.state as IssueUploadStageWire['state'])) invalidResponse()
  requireDate(stage.created_at)
  requireDate(stage.expires_at)
  if (stage.files !== undefined) {
    if (!Array.isArray(stage.files)) invalidResponse()
    for (const file of stage.files) requireFile(file, { stageId })
  }
  if (expected?.stageId && stageId !== expected.stageId) invalidResponse()
  if (expected?.composerId && composerId !== expected.composerId) invalidResponse()
  if (expected?.target && !sameTarget(target, expected.target)) invalidResponse()
  return value as IssueUploadStageWire
}

function validateTarget(target: IssueUploadTargetWire): void {
  if (!target.part_id || !target.file_version_id
    || !Number.isSafeInteger(target.revision_number) || target.revision_number < 1
    || (target.dimension !== '2d' && target.dimension !== '3d')) {
    throw new IssueUploadStageRuntimeError('The upload target is invalid.', 'invalid_upload_target')
  }
}

export function validateIssueUploadFileMetadata(metadata: ReserveIssueUploadFileWire): void {
  if (!metadata.file_name.trim()) {
    throw new IssueUploadStageRuntimeError('Add a file name.', 'invalid_upload_file')
  }
  if (!IMAGE_TYPES.has(metadata.content_type)) {
    throw new IssueUploadStageRuntimeError(
      'Choose a PNG, JPEG, or WebP image.',
      'invalid_upload_content_type',
    )
  }
  if (!Number.isSafeInteger(metadata.size_bytes) || metadata.size_bytes < 1
    || metadata.size_bytes > ISSUE_UPLOAD_FILE_MAX_BYTES) {
    throw new IssueUploadStageRuntimeError(
      'Each image must be 50 MiB or smaller.',
      'invalid_upload_size',
    )
  }
  if (!LOWER_SHA256.test(metadata.checksum_sha256)) {
    throw new IssueUploadStageRuntimeError(
      'The image checksum is invalid.',
      'invalid_upload_checksum',
    )
  }
}

export async function createIssueUploadStage(
  input: {
    projectId: string
    operationId: string
    composerId: string
    target: IssueUploadTargetWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueUploadStageWire> {
  validateTarget(input.target)
  const command: CreateIssueUploadStageWire = {
    composer_id: input.composerId,
    target: input.target,
  }
  const result = await transport.request<IssueUploadStageWire, CreateIssueUploadStageWire>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/issue-upload-stages`,
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireStage(result.data, {
    composerId: input.composerId,
    target: input.target,
  }))
}

export async function fetchIssueUploadStage(
  input: { stageId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueUploadStageWire> {
  const result = await transport.request<IssueUploadStageWire>({
    method: 'GET',
    path: `/issue-upload-stages/${encodeURIComponent(input.stageId)}`,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireStage(result.data, { stageId: input.stageId })
}

export async function reserveIssueUploadFile(
  input: {
    stageId: string
    operationId: string
    metadata: ReserveIssueUploadFileWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueUploadFileWire> {
  validateIssueUploadFileMetadata(input.metadata)
  const result = await transport.request<IssueUploadFileWire, ReserveIssueUploadFileWire>({
    method: 'POST',
    path: `/issue-upload-stages/${encodeURIComponent(input.stageId)}/files`,
    body: input.metadata,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireFile(result.data, {
    stageId: input.stageId,
    metadata: input.metadata,
  }))
}

export async function renewIssueUploadFileGrant(
  input: { stageId: string; fileId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueUploadFileWire> {
  const result = await transport.request<IssueUploadFileWire>({
    method: 'POST',
    path: `/issue-upload-stages/${encodeURIComponent(input.stageId)}/files/${encodeURIComponent(input.fileId)}/upload-grant`,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => {
    const file = requireFile(result.data, { stageId: input.stageId, fileId: input.fileId })
    if (file.state === 'reserved' && !file.upload_grant) invalidResponse()
    return file
  })
}

export async function finalizeIssueUploadFile(
  input: { stageId: string; fileId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueUploadFileWire> {
  const result = await transport.request<IssueUploadFileWire>({
    method: 'POST',
    path: `/issue-upload-stages/${encodeURIComponent(input.stageId)}/files/${encodeURIComponent(input.fileId)}/finalize`,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => {
    const file = requireFile(result.data, { stageId: input.stageId, fileId: input.fileId })
    if (file.state !== 'ready') invalidResponse()
    return file
  })
}

export async function cancelIssueUploadStage(
  input: { stageId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueUploadStageWire> {
  const result = await transport.request<IssueUploadStageWire>({
    method: 'DELETE',
    path: `/issue-upload-stages/${encodeURIComponent(input.stageId)}`,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => {
    const stage = requireStage(result.data, { stageId: input.stageId })
    if (stage.state !== 'cancelled' && stage.state !== 'expired') invalidResponse()
    return stage
  })
}
