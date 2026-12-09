import {
  createCommandTransport,
  type TransportAuthPort,
  type TransportFailure,
  type TransportMethod,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import { getSupabaseActiveOrganizationId } from '@/lib/active-organization'
import { FILE_KIND_COPY, type ProcessingSubjectCopy } from '@/lib/ui-copy'

export type ModelProcessingStatus = 'queued' | 'processing' | 'ready' | 'failed'
export type UploadLifecycleStatus = 'idle' | 'loading' | 'uploading' | ModelProcessingStatus
export type ModelArtifactKind = 'display' | 'proxy' | 'thumbnail' | 'original'
export type ModelArtifactOutputFormat = 'glb' | 'png' | 'original'

interface ArtifactMetadataDto {
  artifact_id: string
  file_version_id: string
  kind: ModelArtifactKind
  format: ModelArtifactOutputFormat
  storage_path: string
  artifact_url: string | null
  size_bytes: number
  created_at: string
  produced_by_job_id: string | null
}

interface JobAcceptedDto {
  job_id: string
  file_version_id: string
  status: ModelProcessingStatus
  created_at: string
}

interface JobStatusDto extends JobAcceptedDto {
  updated_at: string
  started_at: string | null
  completed_at: string | null
  artifacts: ArtifactMetadataDto[]
  error_code: string | null
  error_message: string | null
}

type MetadataFieldStatus = 'pending' | 'extracted' | 'missing' | 'failed'

interface DraftPdfMetadataFieldDto {
  value: string | null
  status: MetadataFieldStatus
  reason: string | null
}

interface EngineeringContextSuggestionsDto {
  material: DraftPdfMetadataFieldDto
  manufacturing_process: DraftPdfMetadataFieldDto
  model_name: string | null
  prompt_version: string | null
}

export interface ModelArtifactMetadata {
  artifactId: string
  fileVersionId: string
  kind: ModelArtifactKind
  format: ModelArtifactOutputFormat
  storagePath: string
  artifactUrl: string | null
  /** Exact expiry of artifactUrl when the backend returned a signed grant. */
  artifactUrlExpiresAt?: string | null
  sizeBytes: number
  createdAt: string
  producedByJobId: string | null
}

export interface ModelJobAcceptedResponse {
  jobId: string
  fileVersionId: string
  status: ModelProcessingStatus
  createdAt: string
}

export interface ModelJobStatusResponse extends ModelJobAcceptedResponse {
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  artifacts: ModelArtifactMetadata[]
  errorCode: string | null
  errorMessage: string | null
}

export interface DraftPdfMetadataField {
  value: string | null
  status: MetadataFieldStatus
  reason: string | null
}

export interface EngineeringContextSuggestionFile {
  fileId: string
  fileVersionId: string | null
  fileName: string
  fileType: string
  isIncludedInReviewPackage: boolean
  cadMetadataForm?: Record<string, unknown> | null
  metadata?: Record<string, unknown> | null
}

export interface EngineeringContextSuggestionsResponse {
  material: DraftPdfMetadataField
  manufacturingProcess: DraftPdfMetadataField
  modelName: string | null
  promptVersion: string | null
}

export interface StartProcessingRequest {
  fileVersionId: string
  accessToken: string
  signal?: AbortSignal
}

export interface GetJobStatusRequest {
  jobId: string
  accessToken: string
  signal?: AbortSignal
}

export class ModelProcessingApiError extends Error {
  code: string
  details: unknown

  constructor(message: string, code = 'request_failed', details: unknown = null) {
    super(message)
    this.name = 'ModelProcessingApiError'
    this.code = code
    this.details = details
  }
}

function mapArtifactMetadata(dto: ArtifactMetadataDto): ModelArtifactMetadata {
  return {
    artifactId: dto.artifact_id,
    fileVersionId: dto.file_version_id,
    kind: dto.kind,
    format: dto.format,
    storagePath: dto.storage_path,
    artifactUrl: dto.artifact_url,
    sizeBytes: dto.size_bytes,
    createdAt: dto.created_at,
    producedByJobId: dto.produced_by_job_id,
  }
}

function mapJobAccepted(dto: JobAcceptedDto): ModelJobAcceptedResponse {
  return {
    jobId: dto.job_id,
    fileVersionId: dto.file_version_id,
    status: dto.status,
    createdAt: dto.created_at,
  }
}

function mapJobStatus(dto: JobStatusDto): ModelJobStatusResponse {
  return {
    ...mapJobAccepted(dto),
    updatedAt: dto.updated_at,
    startedAt: dto.started_at,
    completedAt: dto.completed_at,
    artifacts: dto.artifacts.map(mapArtifactMetadata),
    errorCode: dto.error_code,
    errorMessage: dto.error_message,
  }
}

function mapEngineeringContextSuggestions(dto: EngineeringContextSuggestionsDto): EngineeringContextSuggestionsResponse {
  return {
    material: dto.material,
    manufacturingProcess: dto.manufacturing_process,
    modelName: dto.model_name,
    promptVersion: dto.prompt_version,
  }
}

function transportAuth(accessToken: string): TransportAuthPort {
  return {
    getAccessToken: async () => accessToken,
    getActiveOrganizationId: getSupabaseActiveOrganizationId,
  }
}

function throwProcessingFailure(failure: TransportFailure): never {
  if (failure.kind === 'cancelled') throw new DOMException('Aborted', 'AbortError')
  if (failure.kind === 'network' || failure.kind === 'timeout') {
    throw new ModelProcessingApiError(
      `Could not reach kyumi-restapi-main. ${failure.message}`,
      'backend_unreachable',
      failure.details,
    )
  }
  throw new ModelProcessingApiError(failure.message, failure.code, failure.details)
}

async function fetchJson<T>(
  path: string,
  accessToken: string,
  request: {
    method?: TransportMethod
    body?: unknown
    signal?: AbortSignal
    timeoutMs?: number
  } = {},
): Promise<T> {
  const result = await createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: transportAuth(accessToken),
  }).request<T>({
    method: request.method ?? 'GET',
    path,
    body: request.body,
    signal: request.signal,
    timeoutMs: request.timeoutMs,
  })
  if (!result.ok) throwProcessingFailure(result)
  return result.data
}

export interface BackendModelProcessingAdapter {
  startProcessing: (request: StartProcessingRequest) => Promise<ModelJobAcceptedResponse>
  getJobStatus: (request: GetJobStatusRequest) => Promise<ModelJobStatusResponse>
  suggestEngineeringContext: (
    input: {
      projectId: string
      projectName: string | null
      materialOptions: string[]
      manufacturingProcessOptions: string[]
      files: EngineeringContextSuggestionFile[]
    },
    accessToken: string,
    signal?: AbortSignal,
  ) => Promise<EngineeringContextSuggestionsResponse>
}

export const backendAdapter: BackendModelProcessingAdapter = {
  async startProcessing({ fileVersionId, accessToken, signal }) {
    const response = await fetchJson<JobAcceptedDto>('/jobs', accessToken, {
      method: 'POST',
      body: { file_version_id: fileVersionId },
      signal,
    })

    return mapJobAccepted(response)
  },
  async getJobStatus({ jobId, accessToken, signal }) {
    const response = await fetchJson<JobStatusDto>(`/jobs/${jobId}`, accessToken, {
      signal,
    })

    return mapJobStatus(response)
  },
  async suggestEngineeringContext(input, accessToken, signal) {
    const response = await fetchJson<EngineeringContextSuggestionsDto>('/files/engineering-context-suggestions', accessToken, {
      method: 'POST',
      body: {
        project_id: input.projectId,
        project_name: input.projectName,
        material_options: input.materialOptions,
        manufacturing_process_options: input.manufacturingProcessOptions,
        files: input.files.map((file) => ({
          file_id: file.fileId,
          file_version_id: file.fileVersionId,
          file_name: file.fileName,
          file_type: file.fileType,
          is_included_in_review_package: file.isIncludedInReviewPackage,
          cad_metadata_form: file.cadMetadataForm ?? null,
          metadata: file.metadata ?? null,
        })),
      },
      signal,
      timeoutMs: 60_000,
    })

    return mapEngineeringContextSuggestions(response)
  },
}

export function getPrimaryArtifact(
  artifacts: readonly ModelArtifactMetadata[],
): ModelArtifactMetadata | null {
  return artifacts[0] ?? null
}

export function getDisplayArtifact(
  artifacts: readonly ModelArtifactMetadata[],
): ModelArtifactMetadata | null {
  return (
    artifacts.find((artifact) => artifact.kind === 'display')
    ?? artifacts.find((artifact) => artifact.format === 'glb')
    ?? null
  )
}

export function getProxyArtifact(
  artifacts: readonly ModelArtifactMetadata[],
): ModelArtifactMetadata | null {
  return artifacts.find((artifact) => artifact.kind === 'proxy' && artifact.artifactUrl !== null) ?? null
}

/**
 * The `original` artifact (the uploaded source: PDF / image). This is the display
 * surface for 2D drawings, which have no rendered GLB `display` artifact.
 */
export function getOriginalArtifact(
  artifacts: readonly ModelArtifactMetadata[],
): ModelArtifactMetadata | null {
  return artifacts.find((artifact) => artifact.kind === 'original' && artifact.artifactUrl !== null) ?? null
}

export function describeProcessingFailure(
  errorMessage: string | null | undefined,
  subject: ProcessingSubjectCopy = FILE_KIND_COPY.model3d,
): { title: string; description: string } {
  const trimmedMessage = errorMessage?.trim()

  if (trimmedMessage && /pythonocc-core/i.test(trimmedMessage)) {
    return {
      title: `${subject} processing is unavailable`,
      description:
        'The file uploaded successfully, but the processing service cannot tessellate CAD files because the optional dependency `pythonocc-core` is not installed in kyumi-restapi-main.',
    }
  }

  if (trimmedMessage) {
    return {
      title: `${subject} processing failed`,
      description: `The file uploaded successfully, but processing could not finish: ${trimmedMessage}`,
    }
  }

  return {
    title: `${subject} processing failed`,
    description:
      `The file uploaded successfully, but Kyumi could not process it into a usable ${subject}. This is a processing-service problem, not an upload problem.`,
  }
}
