import {
  addCollaborationMessage, createCommandTransport, createSubjectBoundSupabaseTransportAuthPort,
  type CommandTransport, type IssueProjectionWire, type QuickReviewIssueCommandWire, type TransportRequest,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type {
  QuickReviewCollaboration, QuickReviewIdentity, QuickReviewItem, QuickReviewPage,
  QuickReviewReservation,
  QuickReviewAssignCommand, QuickReviewAssignmentPreview, QuickReviewAssignmentResult,
} from './types'

export function validateQuickReviewFiles(files: readonly File[], maxBytes: number): string | null {
  if (files.length !== 1) return 'Choose one STEP or PDF at a time. Nothing was added.'
  const file = files[0]!
  if (!/\.(?:step|stp|pdf)$/i.test(file.name)) return 'Choose a STEP or PDF. Nothing was added.'
  if (!file.size) return 'This file is empty. Choose another file.'
  if (file.size > maxBytes) return `This file exceeds the ${formatQuickReviewSize(maxBytes)} upload limit.`
  return null
}

export function formatQuickReviewSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function createQuickReviewRuntime(identity: QuickReviewIdentity, injected?: CommandTransport) {
  const base = injected ?? createCommandTransport({
    baseUrl: getBackendApiBaseUrl(), auth: createSubjectBoundSupabaseTransportAuthPort(identity.userId),
  })
  const transport: CommandTransport = { request: (input) => {
    const headers = new Headers(input.headers)
    headers.set('X-Kyumi-Organization-Id', identity.organizationId)
    return base.request({ ...input, headers })
  } }
  async function request<T>(input: TransportRequest): Promise<T> {
    const result = await transport.request<T>(input)
    if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code, certainty: result.certainty })
    return result.data
  }
  const path = (id: string) => `/quick-reviews/${encodeURIComponent(id)}`
  return {
    transport,
    list: (offset: number, signal?: AbortSignal, state?: 'assigned', limit = 50) => request<QuickReviewPage>({ method: 'GET', path: `/quick-reviews?limit=${limit}&offset=${offset}${state ? `&state=${state}` : ''}`, signal }),
    assignmentPreview: (id: string, projectId?: string, signal?: AbortSignal) => request<QuickReviewAssignmentPreview>({
      method: 'GET', path: `${path(id)}/assignment-preview${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, signal,
    }),
    assign: (id: string, command: QuickReviewAssignCommand, operationId: string) => request<QuickReviewAssignmentResult>({
      method: 'POST', path: `${path(id)}/assignment`, body: command, operationId, idempotencyKey: operationId,
    }),
    get: (id: string, signal?: AbortSignal) => request<QuickReviewItem>({ method: 'GET', path: path(id), signal }),
    open: (id: string, operationId: string) => request<QuickReviewItem>({ method: 'POST', path: `${path(id)}/open`, operationId }),
    remove: (id: string, operationId: string) => request<void>({ method: 'DELETE', path: path(id), operationId }),
    reserve: (file: File, checksumSha256: string, operationId: string) => request<{ item: QuickReviewItem; upload: QuickReviewReservation }>({
      method: 'POST', path: '/quick-reviews', operationId, idempotencyKey: operationId,
      body: { files: [{ file_name: file.name, file_type: /\.pdf$/i.test(file.name) ? 'pdf' : 'cad',
        content_type: file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : 'application/step'),
        size_bytes: file.size, checksum_sha256: checksumSha256 }] },
    }),
    collaboration: (id: string, signal?: AbortSignal) => request<QuickReviewCollaboration>({
      method: 'GET', path: `${path(id)}/collaboration`, signal,
    }),
    createThread: (id: string, command: QuickReviewIssueCommandWire, operationId: string) => request<IssueProjectionWire>({
      method: 'POST', path: `${path(id)}/threads`, body: command, operationId,
    }),
    /** The number of the node's revision a raised Issue landed on, or null when the read does not say. */
    revisionNumberOf: async (partId: string, releaseNodeId: string, signal?: AbortSignal): Promise<number | null> => {
      const answer = await request<{ revisions?: Array<{ release_node_id?: unknown; revision_number?: unknown }> }>({
        method: 'GET', path: `/parts/${encodeURIComponent(partId)}/revisions`, signal,
      })
      const record = answer.revisions?.find((revision) => revision.release_node_id === releaseNodeId)
      return typeof record?.revision_number === 'number' ? record.revision_number : null
    },
    reply: (threadId: string, body: string, operationId: string) => addCollaborationMessage({ issueId: threadId, body, operationId }, transport),
  }
}
export type QuickReviewRuntime = ReturnType<typeof createQuickReviewRuntime>
