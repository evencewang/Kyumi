import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { ModelArtifactMetadata } from '@/lib/model-processing-adapter'

type DownloadWire = components['schemas']['FileVersionDownloadProjection']
type ArtifactWire = components['schemas']['ProcessingArtifactMetadataV1']
type ArtifactAccessWire = components['schemas']['ProcessingArtifactAccessV1']

export interface SnapshotFileScope {
  partId: string
  checkinId: string
  fileVersionId: string
}

export interface SnapshotFileDownload {
  fileVersionId: string
  fileName: string
  signedUrl: string
  expiresAt: string
}

export interface SnapshotProcessingResources {
  artifacts: ModelArtifactMetadata[]
  expiresAt: string | null
}

export class SnapshotRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(message: string, code: string, certainty: 'definite' | 'uncertain' = 'definite') {
    super(message)
    this.name = 'SnapshotRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

const ARTIFACT_KINDS = new Set(['display', 'proxy', 'thumbnail', 'original'])
const ARTIFACT_FORMATS = new Set(['glb', 'png', 'original'])

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): SnapshotRuntimeError {
  return new SnapshotRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new SnapshotRuntimeError(
    'The saved file service returned an unexpected result.',
    'invalid_response',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value))
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isDownload(value: unknown, fileVersionId: string): value is DownloadWire {
  return isRecord(value)
    && value.file_version_id === fileVersionId
    && isNonEmptyString(value.file_name)
    && isNonEmptyString(value.signed_download_url)
    && isTimestamp(value.expires_at)
}

function isArtifact(value: unknown, fileVersionId: string): value is ArtifactWire {
  return isRecord(value)
    && isNonEmptyString(value.artifact_id)
    && value.file_version_id === fileVersionId
    && ARTIFACT_KINDS.has(String(value.kind))
    && ARTIFACT_FORMATS.has(String(value.format))
    && Number.isFinite(value.size_bytes)
    && (value.size_bytes as number) >= 0
    && isTimestamp(value.created_at)
    && (value.produced_by_job_id === null || isNonEmptyString(value.produced_by_job_id))
}

function isArtifactAccess(value: unknown, artifactId: string): value is ArtifactAccessWire {
  return isRecord(value)
    && value.artifact_id === artifactId
    && isNonEmptyString(value.signed_url)
    && isTimestamp(value.expires_at)
}

function encodedScopePath(scope: SnapshotFileScope): string {
  return `/parts/${encodeURIComponent(scope.partId)}/checkins/${encodeURIComponent(scope.checkinId)}`
}

export async function fetchSnapshotFileDownload(
  scope: SnapshotFileScope,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<SnapshotFileDownload> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `${encodedScopePath(scope)}/file-versions/${encodeURIComponent(scope.fileVersionId)}/download-grant`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isDownload(result.data, scope.fileVersionId)) invalidResponse()
  return {
    fileVersionId: result.data.file_version_id,
    fileName: result.data.file_name,
    signedUrl: result.data.signed_download_url,
    expiresAt: result.data.expires_at,
  }
}

export async function listSnapshotProcessingArtifacts(
  scope: SnapshotFileScope,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ModelArtifactMetadata[]> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `${encodedScopePath(scope)}/file-versions/${encodeURIComponent(scope.fileVersionId)}/processing-artifacts`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!Array.isArray(result.data)
    || !result.data.every((artifact) => isArtifact(artifact, scope.fileVersionId))) {
    invalidResponse()
  }
  return result.data.map((artifact) => ({
    artifactId: artifact.artifact_id,
    fileVersionId: artifact.file_version_id,
    kind: artifact.kind,
    format: artifact.format,
    storagePath: '',
    artifactUrl: null,
    sizeBytes: artifact.size_bytes,
    createdAt: artifact.created_at,
    producedByJobId: artifact.produced_by_job_id,
  }))
}

export async function fetchSnapshotProcessingArtifacts(
  scope: SnapshotFileScope,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<SnapshotProcessingResources> {
  const artifacts = await listSnapshotProcessingArtifacts(scope, signal, transport)
  const grants = await Promise.all(artifacts.map(async (artifact) => {
    const result = await transport.request<unknown>({
      method: 'POST',
      path: `${encodedScopePath(scope)}/processing-artifacts/${encodeURIComponent(artifact.artifactId)}/access`,
      signal,
    })
    if (!result.ok) throw runtimeFailure(result)
    if (!isArtifactAccess(result.data, artifact.artifactId)) invalidResponse()
    return {
      artifact: { ...artifact, artifactUrl: result.data.signed_url },
      expiresAt: result.data.expires_at,
    }
  }))
  const earliestExpiry = grants.reduce<string | null>((earliest, grant) => (
    earliest === null || Date.parse(grant.expiresAt) < Date.parse(earliest)
      ? grant.expiresAt
      : earliest
  ), null)
  return {
    artifacts: grants.map((grant) => grant.artifact),
    expiresAt: earliestExpiry,
  }
}
