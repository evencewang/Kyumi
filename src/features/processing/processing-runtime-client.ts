import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type {
  ModelArtifactMetadata,
  ModelJobAcceptedResponse,
  ModelProcessingStatus,
} from '@/lib/model-processing-adapter'

export interface ProcessingJobSummary {
  id: string
  fileVersionId: string
  status: ModelProcessingStatus
}

export interface ProcessingSummary {
  projectId: string
  inFlightCount: number
  failedCount: number
  jobs: ProcessingJobSummary[]
}

export interface ProcessingFileVersionStatus {
  fileVersionId: string
  jobId: string | null
  status: ModelProcessingStatus | null
}

const FILE_VERSION_STATUS_BATCH_SIZE = 100

type ProcessingJobAcceptedWire = components['schemas']['ProcessingJobAcceptedV1']
type ProcessingJobWire = components['schemas']['ProcessingJobV1']
type ProcessingArtifactWire = components['schemas']['ProcessingArtifactMetadataV1']
type ProcessingArtifactAccessWire = components['schemas']['ProcessingArtifactAccessV1']
type ProcessingStatusesWire = components['schemas']['ProcessingFileVersionStatusesV1']
type ProcessingProjectSummaryWire = components['schemas']['ProcessingProjectSummaryV1']
type ProcessingAllProjectsSummaryWire = components['schemas']['ProcessingAllProjectsSummaryV1']

export class ProcessingRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(message: string, code: string, certainty: 'definite' | 'uncertain' = 'definite') {
    super(message)
    this.name = 'ProcessingRuntimeError'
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

function processingFailure(failure: TransportFailure): ProcessingRuntimeError {
  return new ProcessingRuntimeError(failure.message, failure.code, failure.certainty)
}

function isStatus(value: unknown): value is ModelProcessingStatus {
  return value === 'queued' || value === 'processing' || value === 'ready' || value === 'failed'
}

function isNullableStatus(value: unknown): value is ModelProcessingStatus | null {
  return value === null || isStatus(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isAccepted(value: unknown): value is ProcessingJobAcceptedWire {
  return isRecord(value)
    && typeof value.job_id === 'string'
    && typeof value.file_version_id === 'string'
    && isStatus(value.status)
    && typeof value.created_at === 'string'
    && typeof value.operation_id === 'string'
}

function isJob(value: unknown): value is ProcessingJobWire {
  return isRecord(value)
    && typeof value.job_id === 'string'
    && typeof value.file_version_id === 'string'
    && isStatus(value.status)
}

function isArtifact(value: unknown): value is ProcessingArtifactWire {
  return isRecord(value)
    && typeof value.artifact_id === 'string'
    && typeof value.file_version_id === 'string'
    && typeof value.kind === 'string'
    && typeof value.format === 'string'
    && typeof value.size_bytes === 'number'
    && typeof value.created_at === 'string'
    && (value.produced_by_job_id === null || typeof value.produced_by_job_id === 'string')
}

function isArtifactAccess(value: unknown): value is ProcessingArtifactAccessWire {
  return isRecord(value)
    && typeof value.artifact_id === 'string'
    && typeof value.signed_url === 'string'
    && typeof value.expires_at === 'string'
}

function invalidResponse(): never {
  throw new ProcessingRuntimeError(
    'The processing service returned an unexpected result.',
    'invalid_response',
  )
}

export async function enqueueDurableProcessing(
  input: {
    fileVersionId: string
    operationId: string
    idempotencyKey: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ModelJobAcceptedResponse> {
  const result = await transport.request<ProcessingJobAcceptedWire, { file_version_id: string }>({
    method: 'POST',
    path: '/processing/jobs',
    body: { file_version_id: input.fileVersionId },
    operationId: input.operationId,
    idempotencyKey: input.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw processingFailure(result)
  if (!isAccepted(result.data)
    || result.data.file_version_id !== input.fileVersionId
    || result.data.operation_id !== input.operationId) invalidResponse()
  return {
    jobId: result.data.job_id,
    fileVersionId: result.data.file_version_id,
    status: result.data.status,
    createdAt: result.data.created_at,
  }
}

export async function getDurableProcessingJob(
  jobId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProcessingJobSummary> {
  const result = await transport.request<ProcessingJobWire>({
    method: 'GET',
    path: `/processing/jobs/${encodeURIComponent(jobId)}`,
    signal,
  })
  if (!result.ok) throw processingFailure(result)
  if (!isJob(result.data) || result.data.job_id !== jobId) invalidResponse()
  return {
    id: result.data.job_id,
    fileVersionId: result.data.file_version_id,
    status: result.data.status,
  }
}

export async function getDurableFileVersionStatuses(
  projectId: string,
  fileVersionIds: readonly string[],
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProcessingFileVersionStatus[]> {
  if (fileVersionIds.length === 0) return []
  const uniqueIds = [...new Set(fileVersionIds)]
  const batches = Array.from(
    { length: Math.ceil(uniqueIds.length / FILE_VERSION_STATUS_BATCH_SIZE) },
    (_, index) => uniqueIds.slice(
      index * FILE_VERSION_STATUS_BATCH_SIZE,
      (index + 1) * FILE_VERSION_STATUS_BATCH_SIZE,
    ),
  )
  const statuses = await Promise.all(batches.map(async (batch) => {
    const query = new URLSearchParams()
    for (const id of batch) query.append('file_version_id', id)
    const result = await transport.request<ProcessingStatusesWire>({
      method: 'GET',
      path: `/processing/projects/${encodeURIComponent(projectId)}/status?${query.toString()}`,
      signal,
    })
    if (!result.ok) throw processingFailure(result)
    if (!isRecord(result.data)
      || result.data.project_id !== projectId
      || !Array.isArray(result.data.statuses)
      || !result.data.statuses.every((status) => isRecord(status)
        && typeof status.file_version_id === 'string'
        && (status.job_id === null || typeof status.job_id === 'string')
        && isNullableStatus(status.status))) invalidResponse()
    return result.data.statuses.map((status) => ({
      fileVersionId: status.file_version_id,
      jobId: status.job_id,
      status: status.status,
    }))
  }))
  return statuses.flat()
}

function mapSummary(value: ProcessingProjectSummaryWire): ProcessingSummary {
  return {
    projectId: value.project_id,
    inFlightCount: value.in_flight_count,
    failedCount: value.recent_failed_count,
    jobs: value.jobs.map((job) => ({
      id: job.job_id,
      fileVersionId: job.file_version_id,
      status: job.status,
    })),
  }
}

function isSummary(value: unknown): value is ProcessingProjectSummaryWire {
  return isRecord(value)
    && typeof value.project_id === 'string'
    && typeof value.in_flight_count === 'number'
    && typeof value.recent_failed_count === 'number'
    && Array.isArray(value.jobs)
    && value.jobs.every((job) => isRecord(job)
      && typeof job.job_id === 'string'
      && typeof job.file_version_id === 'string'
      && isStatus(job.status)
      && typeof job.updated_at === 'string')
}

export async function getDurableProjectSummary(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProcessingSummary> {
  const result = await transport.request<ProcessingProjectSummaryWire>({
    method: 'GET',
    path: `/processing/projects/${encodeURIComponent(projectId)}/summary`,
    signal,
  })
  if (!result.ok) throw processingFailure(result)
  if (!isSummary(result.data) || result.data.project_id !== projectId) invalidResponse()
  return mapSummary(result.data)
}

export async function getDurableAllProjectSummaries(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProcessingSummary[]> {
  const result = await transport.request<ProcessingAllProjectsSummaryWire>({
    method: 'GET',
    path: '/processing/summary',
    signal,
  })
  if (!result.ok) throw processingFailure(result)
  if (!isRecord(result.data)
    || !Array.isArray(result.data.projects)
    || !result.data.projects.every(isSummary)) invalidResponse()
  return result.data.projects.map(mapSummary)
}

export async function getDurableProcessingArtifacts(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ModelArtifactMetadata[]> {
  const listed = await transport.request<ProcessingArtifactWire[]>({
    method: 'GET',
    path: `/processing/file-versions/${encodeURIComponent(fileVersionId)}/artifacts`,
    signal,
  })
  if (!listed.ok) throw processingFailure(listed)
  if (!Array.isArray(listed.data)
    || !listed.data.every((artifact) => isArtifact(artifact)
      && artifact.file_version_id === fileVersionId)) invalidResponse()

  return Promise.all(listed.data.map(async (artifact) => {
    const access = await transport.request<ProcessingArtifactAccessWire>({
      method: 'POST',
      path: `/processing/artifacts/${encodeURIComponent(artifact.artifact_id)}/access`,
      signal,
    })
    if (!access.ok) throw processingFailure(access)
    if (!isArtifactAccess(access.data)
      || access.data.artifact_id !== artifact.artifact_id) invalidResponse()
    return {
      artifactId: artifact.artifact_id,
      fileVersionId: artifact.file_version_id,
      kind: artifact.kind,
      format: artifact.format,
      // Raw object paths intentionally do not cross the v1 browser boundary.
      storagePath: '',
      artifactUrl: access.data.signed_url,
      artifactUrlExpiresAt: access.data.expires_at,
      sizeBytes: artifact.size_bytes,
      createdAt: artifact.created_at,
      producedByJobId: artifact.produced_by_job_id,
    }
  }))
}
