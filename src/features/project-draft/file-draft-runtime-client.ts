import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * What the app may create a project file as (R334): the three it renders and
 * `other`, which is everything else a related row may hold. The generated
 * client's own type since the create window's backend.
 */
export type RuntimeFileType = components['schemas']['FileType']
export type RuntimeUploadState = 'pending' | 'sealed' | 'finalized' | 'cancelled'
export type RuntimeUploadOwnerKind = 'project_draft_file' | 'initial_project_file' | 'uprev' | 'quick_review_file'

/** The backend-reported (never client-decided) creation mode: a compatible
 * wizard runs the bootstrap association after finalize only for
 * `revisionless`. Typed off the generated OpenAPI schema. */
export type ProjectCreationModeWire = NonNullable<
  components['schemas']['ProjectDraftProjection']['project_creation_mode']
>

export interface RuntimeCommandIdentity {
  operationId: string
  idempotencyKey: string
}

export interface DraftFileWire {
  id: string
  org_id: string
  draft_id: string
  user_id: string
  storage_path: string
  file_name: string
  file_size_bytes: number
  mime_type: string
  file_type: RuntimeFileType
  upload_order: number
  prepared_file_id: string | null
  prepared_file_version_id: string | null
  prepared_storage_path: string | null
  created_at: string
  updated_at: string
}

export interface ProjectDraftWire {
  [key: string]: unknown
  id: string
  org_id: string
  user_id: string
  project_creation_mode: ProjectCreationModeWire
  template_id: string | null
  prepared_project_id: string | null
  prepared_at: string | null
  extracted: Record<string, unknown>
  form_fields: Record<string, unknown>
  created_at: string
  updated_at: string
  files: DraftFileWire[]
}

export interface UploadReservationWire {
  reservation_id: string
  operation_id: string
  owner_kind: RuntimeUploadOwnerKind
  reservation_version: string
  state: RuntimeUploadState
  expires_at: string
  draft_id: string | null
  project_id: string | null
  quick_review_item_id?: string | null
  file_id: string | null
  file_version_id: string | null
  signed_upload_url: string
  required_headers: Record<string, string>
}

export interface UploadReservationAttempt {
  identity: RuntimeCommandIdentity
  reservation: UploadReservationWire | null
  transferAttempted: boolean
}

export interface SignedUploadWire {
  reservation_id: string
  signed_upload_url: string
  expires_at: string
  required_headers: Record<string, string>
}

export interface UploadFinalizeWire {
  owner_kind: RuntimeUploadOwnerKind
  draft_id?: string | null
  project_id?: string | null
  draft_file?: DraftFileWire | null
  draft?: ProjectDraftWire | null
  file?: Record<string, unknown> | null
  file_version?: Record<string, unknown> | null
}

export class FileDraftRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'FileDraftRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

export function newRuntimeCommandIdentity(): RuntimeCommandIdentity {
  const operationId = crypto.randomUUID()
  return { operationId, idempotencyKey: operationId }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): FileDraftRuntimeError {
  return new FileDraftRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new FileDraftRuntimeError(
    'The file service returned an unexpected result.',
    'invalid_response',
  )
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidResponse()
  return value as Record<string, unknown>
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value) invalidResponse()
  return value
}

function stringHeaders(value: unknown): value is Record<string, string> {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.entries(value).every(([name, headerValue]) => (
      name.length > 0 && typeof headerValue === 'string'
    )),
  )
}

function draft(value: unknown, expectedId?: string): ProjectDraftWire {
  const projection = record(value)
  if ((expectedId && projection.id !== expectedId)
    || typeof projection.id !== 'string'
    || typeof projection.user_id !== 'string'
    || !Array.isArray(projection.files)) invalidResponse()
  // Old-server compatibility: a projection without the reported creation
  // mode behaves as legacy (no bootstrap association after finalize).
  if (projection.project_creation_mode !== 'legacy'
    && projection.project_creation_mode !== 'revisionless') {
    projection.project_creation_mode = 'legacy'
  }
  return value as ProjectDraftWire
}

function reservation(
  value: unknown,
  expected: {
    operationId?: string
    reservationId?: string
    ownerKind?: RuntimeUploadOwnerKind
    draftId?: string
    projectId?: string
  } = {},
): UploadReservationWire {
  const projection = record(value)
  if ((expected.operationId && projection.operation_id !== expected.operationId)
    || (expected.reservationId && projection.reservation_id !== expected.reservationId)
    || (expected.ownerKind && projection.owner_kind !== expected.ownerKind)
    || (expected.draftId && projection.draft_id !== expected.draftId)
    || (expected.projectId && projection.project_id !== expected.projectId)
    || typeof projection.reservation_id !== 'string' || !projection.reservation_id
    || typeof projection.operation_id !== 'string' || !projection.operation_id
    || typeof projection.reservation_version !== 'string' || !projection.reservation_version
    || !['pending', 'sealed', 'finalized', 'cancelled'].includes(String(projection.state))
    || typeof projection.expires_at !== 'string' || !projection.expires_at
    || typeof projection.signed_upload_url !== 'string' || !projection.signed_upload_url
    || !stringHeaders(projection.required_headers)) invalidResponse()
  return value as UploadReservationWire
}

export async function fetchCurrentProjectDraftRuntime(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectDraftWire | null> {
  const result = await transport.request<ProjectDraftWire | null>({
    method: 'GET',
    path: '/project-drafts/current',
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return result.data === null ? null : draft(result.data)
}

export async function patchProjectDraftRuntime(
  input: {
    draftId?: string
    command: {
      organization_id?: string
      template_id?: string | null
      extracted?: Record<string, unknown>
      form_fields?: Record<string, unknown>
      expected_representative_file_id?: string
    }
    operationId: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectDraftWire> {
  const result = await transport.request<ProjectDraftWire, typeof input.command>({
    method: input.draftId ? 'PATCH' : 'POST',
    path: input.draftId
      ? `/project-drafts/${encodeURIComponent(input.draftId)}`
      : '/project-drafts',
    body: input.command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return draft(result.data, input.draftId)
}

export async function reserveDraftFileRuntime(
  input: {
    draftId: string
    identity: RuntimeCommandIdentity
    fileName: string
    fileType: RuntimeFileType
    contentType: string
    sizeBytes: number
    checksumSha256: string
    replaceDraftFileId?: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<UploadReservationWire> {
  const body = {
    file_name: input.fileName,
    file_type: input.fileType,
    content_type: input.contentType,
    size_bytes: input.sizeBytes,
    checksum_sha256: input.checksumSha256,
    replace_draft_file_id: input.replaceDraftFileId,
  }
  const result = await transport.request<UploadReservationWire, typeof body>({
    method: 'POST',
    path: `/project-drafts/${encodeURIComponent(input.draftId)}/files/reservations`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return reservation(result.data, {
    operationId: input.identity.operationId,
    ownerKind: 'project_draft_file',
    draftId: input.draftId,
  })
}

export async function reserveInitialFileRuntime(
  input: {
    projectId: string
    identity: RuntimeCommandIdentity
    fileName: string
    fileType: RuntimeFileType
    contentType: string
    sizeBytes: number
    checksumSha256: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<UploadReservationWire> {
  const body = {
    file_name: input.fileName,
    file_type: input.fileType,
    content_type: input.contentType,
    size_bytes: input.sizeBytes,
    checksum_sha256: input.checksumSha256,
  }
  const result = await transport.request<UploadReservationWire, typeof body>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/files/reservations`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return reservation(result.data, {
    operationId: input.identity.operationId,
    ownerKind: 'initial_project_file',
    projectId: input.projectId,
  })
}

async function createFileUploadGrantRuntime(
  input: {
    reservation: UploadReservationWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<SignedUploadWire> {
  const result = await transport.request<SignedUploadWire>({
    method: 'POST',
    path: `/upload-reservations/${encodeURIComponent(input.reservation.reservation_id)}/upload-grant`,
    headers: { 'If-Match': input.reservation.reservation_version },
    operationId: input.reservation.operation_id,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const grant = record(result.data)
  if (grant.reservation_id !== input.reservation.reservation_id) invalidResponse()
  string(grant.signed_upload_url)
  string(grant.expires_at)
  if (grant.required_headers !== undefined) record(grant.required_headers)
  return result.data
}

export interface RuntimeUploadProgress {
  loadedBytes: number
  totalBytes: number | null
}

type SignedUploadInput = {
  file: File | Blob
  signedUploadUrl: string
  contentType: string
  requiredHeaders?: Readonly<Record<string, string>>
  signal?: AbortSignal
  onUploadProgress?: (progress: RuntimeUploadProgress) => void
  onProgress?: (progress: SignedUploadProgress) => void
}

function uploadSignedFileWithProgress(input: SignedUploadInput, headers: Headers): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    let finished = false
    const failure = () => new FileDraftRuntimeError(
      'The file upload could not be completed.',
      'signed_upload_network_error',
      'uncertain',
    )
    const finish = (error?: FileDraftRuntimeError) => {
      if (finished) return
      finished = true
      input.signal?.removeEventListener('abort', abort)
      request.upload.onprogress = null
      request.onload = null
      request.onerror = null
      request.onabort = null
      request.ontimeout = null
      if (error) reject(error)
      else resolve()
    }
    const abort = () => {
      request.abort()
      finish(failure())
    }
    if (input.signal?.aborted) {
      finish(failure())
      return
    }
    // Listen before open/send for browsers that otherwise miss upload events.
    request.upload.onprogress = (event) => {
      input.onUploadProgress?.({
        loadedBytes: event.loaded,
        totalBytes: event.lengthComputable ? event.total : null,
      })
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) finish()
      else if (request.status === 0) finish(failure())
      else finish(new FileDraftRuntimeError(
        'The file upload could not be completed.',
        `signed_upload_http_${request.status}`,
        request.status >= 500 ? 'uncertain' : 'definite',
      ))
    }
    request.onerror = () => finish(failure())
    request.onabort = () => finish(failure())
    request.ontimeout = () => finish(failure())
    input.signal?.addEventListener('abort', abort, { once: true })
    try {
      request.open('PUT', input.signedUploadUrl, true)
      request.withCredentials = false
      headers.forEach((value, name) => request.setRequestHeader(name, value))
      request.send(input.file)
    } catch {
      finish(failure())
    }
  })
}

/** Real transfer progress for one signed PUT; total is the exact body size. */
export interface SignedUploadProgress {
  loaded: number
  total: number
  percent: number
}

/**
 * The structural XHR surface the progress path uses — injectable for tests;
 * the app always passes the native XMLHttpRequest.
 */
export interface SignedUploadXhr {
  upload: { onprogress: null | ((event: {
    lengthComputable: boolean
    loaded: number
    total: number
  }) => void) }
  status: number
  withCredentials: boolean
  open(method: string, url: string): void
  setRequestHeader(name: string, value: string): void
  send(body: unknown): void
  abort(): void
  onabort: null | (() => void)
  onerror: null | (() => void)
  onload: null | (() => void)
}

function uploadFailure(status: number): FileDraftRuntimeError {
  return new FileDraftRuntimeError(
    'The file upload could not be completed.',
    `signed_upload_http_${status}`,
    status >= 500 ? 'uncertain' : 'definite',
  )
}

function networkFailure(): FileDraftRuntimeError {
  return new FileDraftRuntimeError(
    'The file upload could not be completed.',
    'signed_upload_network_error',
    'uncertain',
  )
}

function uploadAborted(): FileDraftRuntimeError {
  return new FileDraftRuntimeError(
    'The upload was canceled.',
    'upload_aborted',
    'definite',
  )
}

/**
 * The progress path: the native XMLHttpRequest upload progress event is the
 * only source of transfer bytes — no dependency, no polling. The signed URL
 * is the only authority: every required header rides along, the Content-Type
 * is set only when the signed headers do not carry one, and no credentials
 * or bearer token are ever attached. An intentional abort (the caller's
 * signal) settles as a definite `upload_aborted` failure, never an uncertain
 * network error — including a signal that was already aborted before the
 * first byte.
 */
function uploadFileToSignedUrlWithProgress(
  input: {
    file: File | Blob
    signedUploadUrl: string
    contentType: string
    requiredHeaders?: Readonly<Record<string, string>>
    signal?: AbortSignal
    onProgress: (progress: SignedUploadProgress) => void
  },
  xhrImpl: new () => SignedUploadXhr,
): Promise<void> {
  if (input.signal?.aborted) return Promise.reject(uploadAborted())
  return new Promise<void>((resolve, reject) => {
    const xhr = new xhrImpl()
    const totalBytes = input.file.size
    const onAbort = () => {
      xhr.abort()
    }
    input.signal?.addEventListener('abort', onAbort)
    // The listener must not outlive the request it aborts.
    const detach = () => input.signal?.removeEventListener('abort', onAbort)
    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : totalBytes
      input.onProgress({
        loaded: event.loaded,
        total,
        percent: total > 0 ? Math.min(100, Math.floor((event.loaded / total) * 100)) : 0,
      })
    }
    xhr.onload = () => {
      detach()
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(uploadFailure(xhr.status))
    }
    xhr.onerror = () => {
      detach()
      reject(networkFailure())
    }
    xhr.onabort = () => {
      detach()
      reject(uploadAborted())
    }
    xhr.open('PUT', input.signedUploadUrl)
    // No cookies ride the request: the signed URL is the whole authority.
    xhr.withCredentials = false
    let hasContentType = false
    for (const [name, value] of Object.entries(input.requiredHeaders ?? {})) {
      if (name.toLowerCase() === 'content-type') hasContentType = true
      xhr.setRequestHeader(name, value)
    }
    if (!hasContentType) xhr.setRequestHeader('Content-Type', input.contentType)
    xhr.send(input.file)
  })
}

export async function uploadFileToSignedUrl(
  input: SignedUploadInput,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  xhrImpl: new () => SignedUploadXhr = XMLHttpRequest as unknown as new () => SignedUploadXhr,
): Promise<void> {
  if (input.onProgress) {
    const onProgress = input.onProgress
    await uploadFileToSignedUrlWithProgress({ ...input, onProgress }, xhrImpl)
    return
  }
  const headers = new Headers(input.requiredHeaders)
  if (!headers.has('Content-Type')) headers.set('Content-Type', input.contentType)
  try {
    // XHR exposes real transfer bytes. It cannot omit same-origin cookies, so
    // preserve fetch's credentials:omit for same-origin grants and all callers
    // that do not request progress. Completion still requires reservation finalize.
    const canObserveTransfer = input.onUploadProgress
      && typeof XMLHttpRequest !== 'undefined'
      && typeof window !== 'undefined'
      && new URL(input.signedUploadUrl, window.location.href).origin !== window.location.origin
    if (canObserveTransfer) return await uploadSignedFileWithProgress(input, headers)
    const response = await fetchImpl(input.signedUploadUrl, {
      method: 'PUT',
      body: input.file,
      headers,
      credentials: 'omit',
      signal: input.signal,
    })
    if (!response.ok) throw uploadFailure(response.status)
  } catch (error) {
    if (error instanceof FileDraftRuntimeError) throw error
    // An intentional abort settles the same way in both transfer paths:
    // definite `upload_aborted`, never an uncertain network failure. The
    // name check covers both Error and DOMException aborts.
    const abortName = error instanceof Error
      ? error.name
      : (error as { name?: unknown } | null)?.name
    if (input.signal?.aborted || abortName === 'AbortError') {
      throw uploadAborted()
    }
    throw networkFailure()
  }
}

export async function finalizeFileUploadRuntime(
  input: { reservation: UploadReservationWire; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<UploadFinalizeWire> {
  const result = await transport.request<UploadFinalizeWire>({
    method: 'POST',
    path: `/upload-reservations/${encodeURIComponent(input.reservation.reservation_id)}/finalize`,
    operationId: input.reservation.operation_id,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const projection = record(result.data)
  if (typeof projection.owner_kind !== 'string') invalidResponse()
  return result.data
}

export async function completeFileUploadAttemptRuntime(
  input: {
    attempt: UploadReservationAttempt
    file: Blob
    contentType: string
    signal?: AbortSignal
    onUploadProgress?: (progress: RuntimeUploadProgress) => void
    onProgress?: (progress: SignedUploadProgress) => void
  },
  transport: CommandTransport = defaultTransport(),
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  xhrImpl: new () => SignedUploadXhr = XMLHttpRequest as unknown as new () => SignedUploadXhr,
): Promise<UploadFinalizeWire> {
  const reservation = input.attempt.reservation
  if (!reservation) invalidResponse()

  let refreshGrant = false
  if (input.attempt.transferAttempted) {
    try {
      return await finalizeFileUploadRuntime({
        reservation,
        signal: input.signal,
      }, transport)
    } catch (error) {
      if (!(error instanceof FileDraftRuntimeError) || error.code !== 'OBJECT_NOT_FOUND') {
        throw error
      }
      input.attempt.transferAttempted = false
      refreshGrant = true
    }
  }

  const grant = refreshGrant
    ? await createFileUploadGrantRuntime({
        reservation,
        signal: input.signal,
      }, transport)
    : {
        reservation_id: reservation.reservation_id,
        signed_upload_url: reservation.signed_upload_url,
        expires_at: reservation.expires_at,
        required_headers: reservation.required_headers,
      }
  input.attempt.transferAttempted = true
  await uploadFileToSignedUrl({
    file: input.file,
    signedUploadUrl: grant.signed_upload_url,
    requiredHeaders: grant.required_headers,
    contentType: input.contentType,
    signal: input.signal,
    onUploadProgress: input.onUploadProgress,
    onProgress: input.onProgress,
  }, fetchImpl, xhrImpl)
  return finalizeFileUploadRuntime({
    reservation,
    signal: input.signal,
  }, transport)
}

export async function removeDraftFileRuntime(
  input: { draftId: string; draftFileId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectDraftWire> {
  const result = await transport.request<ProjectDraftWire>({
    method: 'DELETE',
    path: `/project-drafts/${encodeURIComponent(input.draftId)}/files/${encodeURIComponent(input.draftFileId)}`,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return draft(result.data, input.draftId)
}

export async function deleteProjectDraftRuntime(
  input: { draftId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const result = await transport.request<{ operation_id: string; state: string }>({
    method: 'DELETE',
    path: `/project-drafts/${encodeURIComponent(input.draftId)}`,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const receipt = record(result.data)
  if (receipt.operation_id !== input.operationId || receipt.state !== 'completed') invalidResponse()
}

export async function fetchUploadOperationRuntime(
  operationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<UploadReservationWire> {
  const result = await transport.request<UploadReservationWire>({
    method: 'GET',
    path: `/upload-operations/${encodeURIComponent(operationId)}`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return reservation(result.data, { operationId })
}
