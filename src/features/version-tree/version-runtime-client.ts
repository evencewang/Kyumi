import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  readFileType,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { Database, Json } from '@/types/database'

type VersionDisplayNodeType = 'revision' | 'branch' | 'iteration'
type VersionDisplayNodeStatus =
  | 'in_work'
  | 'in_review'
  | 'released'
  | 'merged'
  | 'abandoned'
  | 'obsolete'
  | 'deleted'

export type FileVersionProjectionWire = Database['public']['Tables']['file_versions']['Row']
export type FileProjectionWire = Database['public']['Tables']['files']['Row'] & {
  versions: FileVersionProjectionWire[]
}
export interface VersionDisplayEntryWire {
  file_version_id: string
  node_id: string
  label: string
  node_type: VersionDisplayNodeType
  node_status: VersionDisplayNodeStatus
}

export interface ViewerPreferencesWire {
  viewer_prefs: Json | null
}

export interface VersionCommandIdentity {
  operationId: string
  idempotencyKey: string
}

export interface UpRevReservationWire {
  reservation_id: string
  operation_id: string
  owner_kind: 'uprev'
  reservation_version: string
  state: 'pending' | 'sealed' | 'finalized' | 'cancelled'
  expires_at: string
  draft_id: null
  project_id: string
  file_id: string
  file_version_id: string
  signed_upload_url: string
  required_headers: Record<string, string>
}

export interface FileVersionDownloadWire {
  file_version_id: string
  file_name: string
  signed_download_url: string
  expires_at: string
}

const NODE_TYPES = new Set<VersionDisplayNodeType>(['revision', 'branch', 'iteration'])
const NODE_STATUSES = new Set<VersionDisplayNodeStatus>([
  'in_work',
  'in_review',
  'released',
  'merged',
  'abandoned',
  'obsolete',
  'deleted',
])
export class VersionRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'VersionRuntimeError'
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

function runtimeFailure(failure: TransportFailure): VersionRuntimeError {
  return new VersionRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new VersionRuntimeError(
    'The version service returned an unexpected result.',
    'invalid_response',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value)
    && Object.entries(value).every(([name, headerValue]) => (
      name.length > 0 && typeof headerValue === 'string'
    ))
}

function isContentHash(value: unknown): value is string | null {
  return value === null
    || (typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))
}

function requireFileVersion(
  value: unknown,
  expectedFileId?: string,
): FileVersionProjectionWire {
  if (!isRecord(value)
    || !isNonEmptyString(value.id)
    || !isNonEmptyString(value.file_id)
    || (expectedFileId && value.file_id !== expectedFileId)
    || !Number.isInteger(value.version_number)
    || (value.version_number as number) < 1
    || !isNonEmptyString(value.storage_path)
    || !isFiniteNumber(value.file_size_bytes)
    || (value.file_size_bytes as number) < 0
    || typeof value.mime_type !== 'string'
    || !isContentHash(value.content_hash)
    || !isNullableString(value.uploaded_by)
    || !isNullableString(value.change_summary)
    || !isNonEmptyString(value.created_at)) invalidResponse()
  return value as FileVersionProjectionWire
}

function requireFile(value: unknown, projectId: string): FileProjectionWire {
  if (!isRecord(value)
    || !isNonEmptyString(value.id)
    || value.project_id !== projectId
    || !isNonEmptyString(value.name)
    || !isNonEmptyString(value.file_type)
    || !isNullableString(value.current_version_id)
    || !isNullableString(value.created_by)
    || !isNonEmptyString(value.created_at)
    || value.deleted_at !== null
    || !Array.isArray(value.versions)) invalidResponse()

  value.versions.forEach((version) => requireFileVersion(version, value.id as string))
  // A type this client does not know reads as `other`, as the Part and draft
  // reads do (R334): it must never flow on mistyped and be rendered as a
  // drawing by whoever takes it next.
  return { ...(value as FileProjectionWire), file_type: readFileType(value.file_type) }
}

function requireDisplayEntries(value: unknown): VersionDisplayEntryWire[] {
  if (!Array.isArray(value)) invalidResponse()
  const seenVersionIds = new Set<string>()
  return value.map((entry) => {
    if (!isRecord(entry)
      || !isNonEmptyString(entry.file_version_id)
      || seenVersionIds.has(entry.file_version_id)
      || !isNonEmptyString(entry.node_id)
      || !isNonEmptyString(entry.label)
      || !NODE_TYPES.has(entry.node_type as VersionDisplayNodeType)
      || !NODE_STATUSES.has(entry.node_status as VersionDisplayNodeStatus)) invalidResponse()
    seenVersionIds.add(entry.file_version_id)
    return entry as unknown as VersionDisplayEntryWire
  })
}

function requireViewerPreferences(value: unknown): ViewerPreferencesWire {
  if (!isRecord(value)
    || !(value.viewer_prefs === null || isRecord(value.viewer_prefs))) invalidResponse()
  return value as unknown as ViewerPreferencesWire
}

export async function fetchVersionProjectFiles(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<FileProjectionWire[]> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(projectId)}/files`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!Array.isArray(result.data)) invalidResponse()
  return result.data.map((file) => requireFile(file, projectId))
}

export async function fetchVersionFileVersions(
  fileId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<FileVersionProjectionWire[]> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/files/${encodeURIComponent(fileId)}/versions`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!Array.isArray(result.data)) invalidResponse()
  return result.data.map((version) => requireFileVersion(version, fileId))
}

export async function fetchFileVersionDownloadRuntime(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<FileVersionDownloadWire> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/file-versions/${encodeURIComponent(fileVersionId)}/download-grant`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data)
    || result.data.file_version_id !== fileVersionId
    || !isNonEmptyString(result.data.file_name)
    || !isNonEmptyString(result.data.signed_download_url)
    || !isNonEmptyString(result.data.expires_at)) invalidResponse()
  return result.data as unknown as FileVersionDownloadWire
}

export async function reserveUpRevFileRuntime(
  input: {
    fileId: string
    identity: VersionCommandIdentity
    fileName: string
    contentType: string
    sizeBytes: number
    checksumSha256: string
    changeSummary?: string
    cadMetadataForm?: Record<string, unknown>
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<UpRevReservationWire> {
  const body = {
    file_name: input.fileName,
    content_type: input.contentType,
    size_bytes: input.sizeBytes,
    checksum_sha256: input.checksumSha256,
    change_summary: input.changeSummary,
    cad_metadata_form: input.cadMetadataForm ?? {},
  }
  const result = await transport.request<unknown, typeof body>({
    method: 'POST',
    path: `/files/${encodeURIComponent(input.fileId)}/versions/reservations`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data)
    || result.data.operation_id !== input.identity.operationId
    || result.data.owner_kind !== 'uprev'
    || result.data.file_id !== input.fileId
    || !isNonEmptyString(result.data.reservation_id)
    || !isNonEmptyString(result.data.reservation_version)
    || !isNonEmptyString(result.data.project_id)
    || !isNonEmptyString(result.data.file_version_id)
    || !isNonEmptyString(result.data.expires_at)
    || !isNonEmptyString(result.data.signed_upload_url)
    || !isStringRecord(result.data.required_headers)
    || !['pending', 'sealed', 'finalized', 'cancelled'].includes(String(result.data.state))
    || result.data.draft_id !== null) invalidResponse()
  return result.data as unknown as UpRevReservationWire
}

export async function fetchProjectVersionDisplay(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<VersionDisplayEntryWire[]> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(projectId)}/version-display`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireDisplayEntries(result.data)
}

export async function fetchViewerPreferences(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ViewerPreferencesWire> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/file-versions/${encodeURIComponent(fileVersionId)}/viewer-preferences`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireViewerPreferences(result.data)
}

export async function fetchPartViewerPreferences(
  partId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ViewerPreferencesWire> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/parts/${encodeURIComponent(partId)}/viewer-preferences`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireViewerPreferences(result.data)
}

export async function savePartViewerPreferences(
  input: {
    partId: string
    viewerPrefs: Json
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ViewerPreferencesWire> {
  if (!isRecord(input.viewerPrefs)) {
    throw new VersionRuntimeError('Viewer preferences must be an object.', 'invalid_command')
  }
  const body = { viewer_prefs: input.viewerPrefs }
  const result = await transport.request<unknown, typeof body>({
    method: 'PUT',
    path: `/parts/${encodeURIComponent(input.partId)}/viewer-preferences`,
    body,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireViewerPreferences(result.data)
}

export async function saveViewerPreferences(
  input: {
    fileVersionId: string
    viewerPrefs: Json
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ViewerPreferencesWire> {
  if (!isRecord(input.viewerPrefs)) {
    throw new VersionRuntimeError('Viewer preferences must be an object.', 'invalid_command')
  }
  const body = { viewer_prefs: input.viewerPrefs }
  const result = await transport.request<unknown, typeof body>({
    method: 'PUT',
    path: `/file-versions/${encodeURIComponent(input.fileVersionId)}/viewer-preferences`,
    body,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireViewerPreferences(result.data)
}
