import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { createSupabaseTransportAuthPort } from './supabase-auth'
import { createCommandTransport } from './transport'
import type { components } from './generated/schema'
import type { CommandTransport, TransportFailure } from './types'

export type ThreadAttachmentReservationWire =
  components['schemas']['ThreadAttachmentReservationV1']
export type ThreadAttachmentUploadGrantWire =
  components['schemas']['ThreadAttachmentUploadGrantV1']
export type ThreadAttachmentProjectionWire =
  components['schemas']['ThreadAttachmentProjectionV1']
export type ThreadAttachmentOperationReceiptWire =
  components['schemas']['ThreadAttachmentOperationReceiptV1']
export type ThreadAttachmentDownloadWire =
  components['schemas']['ThreadAttachmentDownloadV1']
export type ThreadAttachmentOperationStatusWire =
  components['schemas']['ThreadAttachmentOperationStatusV1']

type ReservationCommandWire = components['schemas']['ThreadAttachmentReservationRequest']
type UploadGrantCommandWire = components['schemas']['ThreadAttachmentUploadGrantRequest']
type ThreadAttachmentState = components['schemas']['ThreadAttachmentState']

const ATTACHMENT_STATES = new Set<ThreadAttachmentState>([
  'pending',
  'ready',
  'cancelled',
  'deleted',
])

export class AttachmentRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'AttachmentRuntimeError'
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

function runtimeFailure(failure: TransportFailure): AttachmentRuntimeError {
  return new AttachmentRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(message = 'The attachment service returned an unexpected result.'): never {
  throw new AttachmentRuntimeError(message, 'invalid_response')
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidResponse()
  return value as Record<string, unknown>
}

function requireState(value: unknown): ThreadAttachmentState {
  if (typeof value !== 'string' || !ATTACHMENT_STATES.has(value as ThreadAttachmentState)) {
    invalidResponse()
  }
  return value as ThreadAttachmentState
}

function requireString(value: unknown): string {
  if (typeof value !== 'string' || !value) invalidResponse()
  return value
}

export async function reserveThreadAttachmentRuntime(
  input: {
    threadId: string
    operationId: string
    fileName: string
    contentType: string
    sizeBytes: number
    checksumSha256?: string | null
    /** Optional owning reply: the backend validates the exact org/thread/
     * message parent before any storage operation. Absent/null means a
     * thread-root attachment. Included only when supplied so existing
     * root-attachment traffic keeps its exact wire body. */
    messageId?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ThreadAttachmentReservationWire> {
  const command: ReservationCommandWire = {
    file_name: input.fileName,
    content_type: input.contentType,
    size_bytes: input.sizeBytes,
    checksum_sha256: input.checksumSha256 ?? null,
    ...(input.messageId ? { message_id: input.messageId } : {}),
  }
  const result = await transport.request<ThreadAttachmentReservationWire, ReservationCommandWire>({
    method: 'POST',
    path: `/issues/${encodeURIComponent(input.threadId)}/attachments/reservations`,
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)

  const reservation = requireRecord(result.data)
  if (requireString(reservation.operation_id) !== input.operationId) invalidResponse()
  requireString(reservation.attachment_id)
  requireString(reservation.reservation_version)
  requireState(reservation.state)
  if (input.messageId && reservation.message_id !== input.messageId) invalidResponse()
  return result.data
}

export async function createThreadAttachmentUploadGrant(
  input: {
    attachmentId: string
    reservationVersion: string
    threadId: string
    operationId: string
    fileName: string
    contentType: string
    sizeBytes: number
    checksumSha256?: string | null
    /** Forwarded with the grant so the backend revalidates the message-owned
     * parent; included only when supplied to keep existing root-attachment
     * traffic byte-identical. */
    messageId?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ThreadAttachmentUploadGrantWire> {
  const command: UploadGrantCommandWire = {
    thread_id: input.threadId,
    file_name: input.fileName,
    content_type: input.contentType,
    size_bytes: input.sizeBytes,
    checksum_sha256: input.checksumSha256 ?? null,
    ...(input.messageId ? { message_id: input.messageId } : {}),
  }
  const result = await transport.request<ThreadAttachmentUploadGrantWire, UploadGrantCommandWire>({
    method: 'POST',
    path: `/thread-attachments/${encodeURIComponent(input.attachmentId)}/upload-grant`,
    body: command,
    headers: { 'If-Match': input.reservationVersion },
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)

  const grant = requireRecord(result.data)
  if (requireString(grant.attachment_id) !== input.attachmentId) invalidResponse()
  requireString(grant.signed_upload_url)
  requireString(grant.expires_at)
  if (grant.required_headers !== undefined) {
    const headers = requireRecord(grant.required_headers)
    if (Object.values(headers).some((value) => typeof value !== 'string')) invalidResponse()
  }
  return result.data
}

/** Uploads the exact local File to a short-lived, exact-object capability. */
export async function uploadThreadAttachmentToSignedUrl(
  input: {
    signedUploadUrl: string
    requiredHeaders?: Readonly<Record<string, string>>
    file: File
    contentType: string
    signal?: AbortSignal
  },
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  const headers = new Headers(input.requiredHeaders)
  if (!headers.has('Content-Type')) headers.set('Content-Type', input.contentType)

  let response: Response
  try {
    response = await fetchImpl(input.signedUploadUrl, {
      method: 'PUT',
      headers,
      body: input.file,
      credentials: 'omit',
      signal: input.signal,
    })
  } catch {
    throw new AttachmentRuntimeError(
      'The attachment upload could not be completed.',
      'signed_upload_network_error',
      'uncertain',
    )
  }

  if (!response.ok) {
    throw new AttachmentRuntimeError(
      'The attachment upload could not be completed.',
      `signed_upload_http_${response.status}`,
      response.status >= 500 ? 'uncertain' : 'definite',
    )
  }
}

export async function finalizeThreadAttachmentRuntime(
  input: { attachmentId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<ThreadAttachmentProjectionWire> {
  const result = await transport.request<ThreadAttachmentProjectionWire>({
    method: 'POST',
    path: `/thread-attachments/${encodeURIComponent(input.attachmentId)}/finalize`,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)

  const attachment = requireRecord(result.data)
  if (requireString(attachment.attachment_id) !== input.attachmentId) invalidResponse()
  if (requireState(attachment.state) !== 'ready') invalidResponse()
  return result.data
}

export async function cancelThreadAttachmentRuntime(
  input: { attachmentId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<ThreadAttachmentOperationReceiptWire> {
  const result = await transport.request<ThreadAttachmentOperationReceiptWire>({
    method: 'POST',
    path: `/thread-attachments/${encodeURIComponent(input.attachmentId)}/cancel`,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)

  const receipt = requireRecord(result.data)
  if (requireString(receipt.attachment_id) !== input.attachmentId
    || requireString(receipt.operation_id) !== input.operationId
    || requireState(receipt.state) !== 'cancelled') invalidResponse()
  requireString(receipt.deletion_id)
  return result.data
}

export async function fetchThreadAttachmentDownload(
  attachmentId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ThreadAttachmentDownloadWire> {
  const result = await transport.request<ThreadAttachmentDownloadWire>({
    method: 'GET',
    path: `/thread-attachments/${encodeURIComponent(attachmentId)}/download`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)

  const download = requireRecord(result.data)
  if (requireString(download.attachment_id) !== attachmentId) invalidResponse()
  requireString(download.signed_download_url)
  requireString(download.expires_at)
  return result.data
}

export async function fetchThreadAttachmentOperationStatus(
  operationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ThreadAttachmentOperationStatusWire> {
  const result = await transport.request<ThreadAttachmentOperationStatusWire>({
    method: 'GET',
    path: `/attachment-operations/${encodeURIComponent(operationId)}`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)

  const status = requireRecord(result.data)
  if (requireString(status.operation_id) !== operationId) invalidResponse()
  requireString(status.attachment_id)
  requireString(status.thread_id)
  requireState(status.state)
  return result.data
}
