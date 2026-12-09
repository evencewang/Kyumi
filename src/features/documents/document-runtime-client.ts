import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportAuthPort,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export interface DocumentProjectionWire {
  id: string
  project_id: string
  file_version_id: string | null
  file_name: string
  category: 'Engineering' | 'Quality' | 'Commercial'
  revision: string | null
  uploaded_by: string | null
  status: 'Draft' | 'Shared' | 'In Review' | 'Signed'
  created_at: string
  uploader_name: string
  project_name: string | null
  version: number
  download_available: boolean
}

interface DocumentPageWire {
  items: DocumentProjectionWire[]
  next_cursor: string | null
}

interface DocumentDownloadGrantWire {
  document_id: string
  download_url: string
  file_name: string
  expires_at: string
}

export class DocumentRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'DocumentRuntimeError'
    this.code = failure.status === 403 ? '42501' : failure.code
    this.status = failure.status
    this.certainty = failure.certainty
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function document(value: unknown): DocumentProjectionWire {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  const candidate = value as Partial<DocumentProjectionWire>
  if (typeof candidate.id !== 'string'
    || typeof candidate.project_id !== 'string'
    || typeof candidate.file_name !== 'string'
    || typeof candidate.download_available !== 'boolean') invalid()
  return candidate as DocumentProjectionWire
}

function invalid(): never {
  throw new Error('The controlled document service returned an unexpected result.')
}

function uploadFailure(
  code: string,
  message: string,
  status: number | null,
  certainty: TransportFailure['certainty'] = 'definite',
): DocumentRuntimeError {
  return new DocumentRuntimeError({
    ok: false,
    kind: status ? 'http' : 'network',
    code,
    message,
    status,
    requestId: null,
    details: null,
    certainty,
  })
}

export async function fetchDocumentsRuntime(
  input: { projectId?: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<DocumentProjectionWire[]> {
  const documents: DocumentProjectionWire[] = []
  let cursor: string | null = null
  do {
    const params = new URLSearchParams({ limit: '100' })
    if (cursor) params.set('cursor', cursor)
    const path = input.projectId
      ? `/projects/${encodeURIComponent(input.projectId)}/documents?${params.toString()}`
      : `/documents?${params.toString()}`
    const result = await transport.request<DocumentPageWire>({
      method: 'GET',
      path,
      signal: input.signal,
    })
    if (!result.ok) throw new DocumentRuntimeError(result)
    if (!result.data || !Array.isArray(result.data.items)) invalid()
    documents.push(...result.data.items.map(document))
    const next = result.data.next_cursor ?? null
    if (next && next === cursor) invalid()
    cursor = next
  } while (cursor)
  return documents
}

export async function downloadDocumentRuntime(
  documentId: string,
  transport: CommandTransport = defaultTransport(),
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<{ fileName: string; blob: Blob }> {
  const result = await transport.request<DocumentDownloadGrantWire>({
    method: 'POST',
    path: `/documents/${encodeURIComponent(documentId)}/download-grant`,
  })
  if (!result.ok) throw new DocumentRuntimeError(result)
  if (result.data.document_id !== documentId
    || typeof result.data.download_url !== 'string'
    || typeof result.data.file_name !== 'string') invalid()
  const response = await fetchImpl(result.data.download_url, {
    method: 'GET',
    credentials: 'omit',
  })
  if (!response.ok) throw new Error('Download failed.')
  return { fileName: result.data.file_name, blob: await response.blob() }
}

export async function uploadDocumentRuntime(
  input: {
    projectId: string
    file: File
    category: DocumentProjectionWire['category']
    revision?: string
    operationId: string
    signal?: AbortSignal
  },
  options: {
    auth?: TransportAuthPort
    fetch?: typeof globalThis.fetch
  } = {},
): Promise<DocumentProjectionWire> {
  const auth = options.auth ?? createSupabaseTransportAuthPort()
  let accessToken: string | null
  let activeOrganizationId: string | null = null
  try {
    accessToken = await auth.getAccessToken()
    activeOrganizationId = await auth.getActiveOrganizationId?.() ?? null
  } catch {
    throw uploadFailure(
      'authentication_unavailable',
      'Authentication could not be refreshed.',
      null,
    )
  }
  if (!accessToken) {
    throw uploadFailure('unauthenticated', 'Authentication is required.', 401)
  }

  const form = new FormData()
  form.set('file', input.file, input.file.name)
  form.set('category', input.category)
  const revision = input.revision?.trim()
  if (revision) form.set('revision', revision)

  let response: Response
  try {
    response = await (options.fetch ?? globalThis.fetch)(
      `${getBackendApiBaseUrl()}/projects/${encodeURIComponent(input.projectId)}/documents`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          ...(activeOrganizationId
            ? { 'X-Kyumi-Organization-Id': activeOrganizationId }
            : {}),
          'X-Operation-ID': input.operationId,
          'Idempotency-Key': input.operationId,
        },
        body: form,
        signal: input.signal,
      },
    )
  } catch {
    throw uploadFailure(
      'network_error',
      'The controlled document service could not be reached.',
      null,
      'uncertain',
    )
  }

  const payload = await response.json().catch(() => null) as unknown
  if (!response.ok) {
    const envelope = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as { error?: { code?: unknown; message?: unknown } }).error
      : undefined
    throw uploadFailure(
      typeof envelope?.code === 'string' ? envelope.code : `http_${response.status}`,
      typeof envelope?.message === 'string'
        ? envelope.message
        : 'The controlled document could not be uploaded.',
      response.status,
      response.status >= 500 ? 'uncertain' : 'definite',
    )
  }
  return document(payload)
}
