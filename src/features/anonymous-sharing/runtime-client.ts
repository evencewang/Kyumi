import {
  createCommandTransport,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type {
  PublicSnapshot,
  PublicSnapshotFile,
  PublicSnapshotResource,
  SnapshotResourceKind,
} from './types'

export class SnapshotSharingRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(message: string, code: string, certainty: 'definite' | 'uncertain' = 'definite') {
    super(message)
    this.name = 'SnapshotSharingRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

const RESOURCE_KINDS = new Set<SnapshotResourceKind>([
  'source', 'display', 'proxy', 'thumbnail',
])

function publicTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: { getAccessToken: async () => null },
  })
}

function failure(error: TransportFailure): SnapshotSharingRuntimeError {
  return new SnapshotSharingRuntimeError(error.message, error.code, error.certainty)
}

function invalidResponse(): never {
  throw new SnapshotSharingRuntimeError(
    'The shared revision service returned an unexpected result.',
    'invalid_response',
  )
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function string(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function timestamp(value: unknown): value is string {
  return string(value) && Number.isFinite(Date.parse(value))
}

function publicFile(value: unknown): PublicSnapshotFile {
  if (!record(value)
    || !string(value.file_id)
    || !string(value.file_version_id)
    || !string(value.file_name)
    || !string(value.file_type)
    || !string(value.role)
    || !string(value.mime_type)
    || !string(value.processing_status)
    || !Array.isArray(value.available_resources)
    || !value.available_resources.every((kind) => RESOURCE_KINDS.has(kind as SnapshotResourceKind))) {
    invalidResponse()
  }
  return {
    fileId: value.file_id,
    fileVersionId: value.file_version_id,
    fileName: value.file_name,
    fileType: value.file_type,
    role: value.role,
    mimeType: value.mime_type,
    processingStatus: value.processing_status,
    availableResources: value.available_resources as SnapshotResourceKind[],
  }
}

function publicSnapshot(value: unknown): PublicSnapshot {
  if (!record(value)
    || !record(value.project) || !string(value.project.id) || !string(value.project.name)
    || !record(value.part) || !string(value.part.id) || !string(value.part.name)
    || !record(value.node) || !string(value.node.id) || !string(value.node.kind)
    || typeof value.node.label !== 'string' || !nullableString(value.node.state)
    || !record(value.checkin) || !string(value.checkin.id)
    || !Number.isInteger(value.checkin.seq) || typeof value.checkin.note !== 'string'
    || !Array.isArray(value.checkin.tags) || !value.checkin.tags.every((tag) => typeof tag === 'string')
    || !timestamp(value.checkin.checked_in_at)
    || !Array.isArray(value.files)
    || !timestamp(value.expires_at)) invalidResponse()
  return {
    project: { id: value.project.id, name: value.project.name },
    part: { id: value.part.id, name: value.part.name },
    node: {
      id: value.node.id,
      kind: value.node.kind,
      label: value.node.label,
      state: value.node.state,
    },
    checkin: {
      id: value.checkin.id,
      seq: value.checkin.seq as number,
      note: value.checkin.note,
      tags: value.checkin.tags as string[],
      checkedInAt: value.checkin.checked_in_at,
    },
    files: value.files.map(publicFile),
    expiresAt: value.expires_at,
  }
}

export async function resolvePublicSnapshot(
  capability: string,
  signal?: AbortSignal,
  transport: CommandTransport = publicTransport(),
): Promise<PublicSnapshot> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: '/public/snapshot-shares/resolve',
    auth: 'optional',
    body: { capability },
    signal,
  })
  if (!result.ok) throw failure(result)
  return publicSnapshot(result.data)
}

export async function resolvePublicSnapshotResource(
  input: {
    capability: string
    fileVersionId: string
    resourceKind: SnapshotResourceKind
  },
  signal?: AbortSignal,
  transport: CommandTransport = publicTransport(),
): Promise<PublicSnapshotResource> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: '/public/snapshot-shares/resource',
    auth: 'optional',
    body: {
      capability: input.capability,
      file_version_id: input.fileVersionId,
      resource_kind: input.resourceKind,
    },
    signal,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || value.file_version_id !== input.fileVersionId
    || value.resource_kind !== input.resourceKind || !string(value.url)
    || !timestamp(value.expires_at) || !string(value.mime_type)) invalidResponse()
  return {
    fileVersionId: value.file_version_id,
    resourceKind: value.resource_kind as SnapshotResourceKind,
    url: value.url,
    expiresAt: value.expires_at,
    mimeType: value.mime_type,
  }
}
