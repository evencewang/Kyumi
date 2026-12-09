/**
 * The live `CadPinsRuntime` over the app's collaboration routes and its event
 * stream (card 5.1): the viewer list's pinned read (3.11b), one Issue, the
 * pin command (3.11a) and `issue.changed.v1` (3.11c). The host passes the
 * identity-bound `CommandTransport` the Issue UI already uses, so a pin write
 * never dispatches under another person or organisation.
 */
import {
  createSupabaseTransportAuthPort,
  deleteCollaborationIssue,
  deleteCollaborationIssuePin,
  fetchIssue,
  fetchProjectCollaboration,
  putCollaborationIssuePin,
  runProjectEventStream,
  type CommandTransport,
  type TransportAuthPort,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { CadPinsRuntime } from './pins-service'

/** The largest page the list route takes (`ISSUE_PAGE_MAX`). */
const PAGE = 500

export interface CadPinsRuntimeInput {
  projectId: string
  fileVersionId: string
  /** The node and revision the model belongs to; absent for a project file (EK5A). */
  partId?: string | null
  releaseNodeId?: string | null
  /** The shown draft, when the model is a draft's own file. */
  draftId?: string | null
  /** The signed-in person and the active organisation: the event stream is the organisation's one. */
  userId: string
  organizationId: string
  transport?: CommandTransport
  auth?: TransportAuthPort
  baseUrl?: string
}

export function createCadPinsRuntime(input: CadPinsRuntimeInput): CadPinsRuntime {
  const { projectId, fileVersionId, transport } = input
  const revision = input.partId && input.releaseNodeId
    ? { partId: input.partId, releaseNodeId: input.releaseNodeId }
    : {}
  return {
    readPinned: ({ bucket, cursor, signal }) => fetchProjectCollaboration({
      projectId,
      ...revision,
      fileVersionId,
      // The exact viewer read (3.11b) needs the part and revision; a project
      // file's pins are read by the file alone, without `dimension` (a 422 with it).
      ...(input.partId && input.releaseNodeId ? { dimension: '3d' as const } : {}),
      pinScope: 'pinned',
      issueBucket: bucket,
      ...(input.draftId ? { draftId: input.draftId } : {}),
      issueLimit: PAGE,
      messageLimit: 0,
      attachmentLimit: 1,
      cursor,
      signal,
    }, transport).then((page) => ({ threads: page.threads ?? [], next_cursor: page.next_cursor ?? null })),
    readIssue: ({ issueId, signal, attachmentLimit }) => fetchIssue({
      issueId, messageLimit: 1, attachmentLimit: attachmentLimit ?? 1, signal,
    }, transport),
    putPin: ({ issueId, position, severity, expectedVersion, operationId, signal }) => putCollaborationIssuePin({
      issueId,
      fileVersionId,
      position,
      severity,
      draftId: input.draftId ?? null,
      expectedVersion,
      operationId,
      signal,
    }, transport),
    deleteIssue: async ({ issueId, operationId, signal }) => {
      await deleteCollaborationIssue({ issueId, operationId, signal }, transport)
    },
    deletePin: ({ issueId, expectedVersion, operationId, signal }) => deleteCollaborationIssuePin({
      issueId, expectedVersion, operationId, signal,
    }, transport),
    subscribe: ({ onEvent, onReconcile }) => {
      const controller = new AbortController()
      void runProjectEventStream({
        baseUrl: input.baseUrl ?? getBackendApiBaseUrl(),
        userId: input.userId,
        organizationId: input.organizationId,
        auth: input.auth ?? createSupabaseTransportAuthPort(),
        signal: controller.signal,
        handlers: {
          // A fresh connection may have missed events: read the pins again.
          onReady: (_cursor, meta) => { if (!meta?.resumed) onReconcile() },
          onEvent,
          onGap: () => { onReconcile() },
          onResyncRequired: () => { onReconcile() },
          onAccessRevoked: () => { onReconcile() },
        },
      })
      return () => controller.abort()
    },
  }
}
