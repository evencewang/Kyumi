/**
 * Data-only adapter between the MNT thread feature port and the shared
 * collaboration SDK. No React, no UI: mapping, fail-closed identity, and the
 * message-owned image lifecycle — so the host hook stays a thin wiring layer
 * and every rule is unit-testable without a provider.
 *
 * Security rules enforced here:
 * - every command fails closed unless the current auth subject and the ACTIVE
 *   organization are confirmed (the organization never comes from a profile
 *   "home org"; the shared transport guards the org at dispatch);
 * - a pending operation bound to one owner can never dispatch under another
 *   user (checked through `isCurrentAuthUser` between every storage step);
 * - archive/restore never delete: only `deleteIssueFeatureIssue`, the ⋯
 *   menu's own ruled command (R127, R128), reaches the delete client, and no
 *   other path here falls back to it;
 * - an image that already succeeded is never cancelled or deleted — an
 *   unknown remove-intent resolves through the retained operation identity and
 *   reconciles a ready attachment instead of destroying its content.
 */
import {
  addCollaborationMessage,
  archiveCollaborationIssue,
  cancelThreadAttachmentRuntime,
  carryCollaborationIssue,
  closeCollaborationIssue,
  completeCollaborationTask,
  createCommandTransport,
  createIssueTask,
  createSubjectBoundSupabaseTransportAuthPort,
  createThreadAttachmentUploadGrant,
  deleteCollaborationComment,
  deleteCollaborationIssue,
  deleteCollaborationIssuePin,
  editCollaborationComment,
  fetchExactRevisionCollaboration,
  fetchIssue,
  fetchThreadAttachmentDownload,
  fetchThreadAttachmentOperationStatus,
  fetchIssueMessages,
  finalizeThreadAttachmentRuntime,
  getSupabaseActiveOrganizationId,
  placeRevisionPin,
  putCollaborationIssuePin,
  raiseRevisionIssue,
  recordIssueRead,
  reopenCollaborationIssue,
  reopenCollaborationTask,
  reserveThreadAttachmentRuntime,
  restoreCollaborationIssue,
  scrapCollaborationTask,
  sanitizeThreadAttachmentFileName,
  setCollaborationIssueFollowing,
  threadAttachmentMimeType,
  updateCollaborationTask,
  uploadThreadAttachmentToSignedUrl,
  type CommandTransport,
  type CollaborationProjectionWire,
  type IssuePinSeverityWire,
  updateCollaborationIssue,
  type RaiseIssueCommandWire,
  type CompleteTaskCommandWire,
  type NewTaskWire,
  type TaskProjectionWire,
  type UpdateTaskCommandWire,
  type ThreadAttachmentOperationStatusWire,
  type ThreadAttachmentProjectionWire,
  type ThreadAttachmentReservationWire,
  type ThreadAttachmentUploadGrantWire,
  type IssueMessageWire,
  type IssueProjectionWire,
  type IssueRead,
  type TransportRequest,
} from '@/features/_shared'
import { pinCameraWire } from '@/features/cad-viewer-pins'
import { isCurrentAuthUser } from '@/lib/auth-identity'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { isDrawingPinGeometry } from '../../side-card/issue-collaboration'
import type {
  MasterNodeTreeCollaborationProjection,
  MasterNodeTreePinGeometry,
  MasterNodeTreeIssueAttachment,
  MasterNodeTreeIssueMessage,
  MasterNodeTreeIssueMessagePage,
  MasterNodeTreeIssueProjection,
} from '../../side-card/issue-collaboration'
import type { MasterNodeTreeIssueListQuery } from '../types'

/** The shared transport's organization selector header (same value, kept local like the catalog client). */
const ORGANIZATION_SCOPE_HEADER = 'X-Kyumi-Organization-Id'

/** Owner/organization binding captured by value at command time. */
export interface MntIssueFeatureScope {
  ownerKey: string
  organizationId: string
}

export function requireIssueFeatureScope(
  scope: MntIssueFeatureScope | null | undefined,
): MntIssueFeatureScope {
  if (!scope || !scope.ownerKey || !scope.organizationId) {
    throw new Error('Comment actions need a confirmed account and active organization.')
  }
  return scope
}

function assertSameSubject(ownerKey: string, when: string): void {
  if (!isCurrentAuthUser(ownerKey)) {
    throw new Error(`Your account changed ${when}.`)
  }
}

/**
 * The REAL identity binding for the feature port: the existing subject-bound
 * Supabase auth port (from the catalog pattern) rejects the live token unless
 * the session user equals the captured owner — checked at dispatch, inside the
 * async token fetch, not before it — and every request carries the captured
 * organization as its selector header, so the shared transport's existing
 * organization-conflict guard fails closed when the ACTIVE org moved. An old
 * callback keeps its old transport, so a retained intent can never dispatch
 * under a new user or organization.
 */
export function createIssueFeatureBoundTransport(
  scope: MntIssueFeatureScope,
): CommandTransport {
  const transport = createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSubjectBoundSupabaseTransportAuthPort(scope.ownerKey),
  })
  return {
    request: <TData, TBody>(request: TransportRequest<TBody>) => {
      const headers = new Headers(request.headers)
      headers.set(ORGANIZATION_SCOPE_HEADER, scope.organizationId)
      return transport.request<TData, TBody>({ ...request, headers })
    },
  }
}

/** Confirms an unconfirmed identity can dispatch nothing at all. */
export function createIssueFeatureFailClosedTransport(): CommandTransport {
  return {
    request: async () => ({
      ok: false,
      kind: 'auth',
      code: 'unauthenticated',
      message: 'Comment actions need a confirmed account and active organization.',
      status: 401,
      requestId: null,
      details: null,
      certainty: 'definite',
    }),
  }
}

function isUncertainAttachmentFailure(error: unknown): boolean {
  return error instanceof Error && 'certainty' in error
    && (error as { certainty?: unknown }).certainty === 'uncertain'
}

/** Unambiguous command-intent key: one JSON document, never a colon concat. */
export function issueFeatureIntentKey(
  kind: string,
  fields: Record<string, unknown>,
): string {
  return JSON.stringify([kind, fields])
}

// -- wire → domain mapping --------------------------------------------------

export function toIssueFeatureAttachment(
  attachment:
    | NonNullable<IssueProjectionWire['attachments']>[number]
    | ThreadAttachmentProjectionWire,
): MasterNodeTreeIssueAttachment {
  if (attachment.state !== 'ready') {
    throw new Error('Only a ready image can be presented on the comment.')
  }
  return {
    ...attachment,
    message_id: attachment.message_id ?? null,
    state: attachment.state,
  }
}

export function toIssueFeatureMessage(message: IssueMessageWire): MasterNodeTreeIssueMessage {
  return { ...message, attachments: message.attachments?.map(toIssueFeatureAttachment) }
}

export function toIssueFeatureIssue(issue: IssueProjectionWire): MasterNodeTreeIssueProjection {
  return {
    ...issue,
    attachments: issue.attachments?.map(toIssueFeatureAttachment),
    messages: issue.messages?.map(toIssueFeatureMessage),
  }
}

/**
 * A list row: it carries no comments, because the list reads at
 * `message_limit=0` (the limits report's ruling). The tile draws from
 * `message_count` and `participants`, and the issue view reads its own
 * comments on `GET /issues/{id}/comments`.
 */
function toIssueFeatureListIssue(issue: IssueProjectionWire): MasterNodeTreeIssueProjection {
  const { messages, ...row } = issue
  void messages
  return { ...row, attachments: issue.attachments?.map(toIssueFeatureAttachment) }
}

export function toIssueFeatureProjection(
  projection: CollaborationProjectionWire,
): MasterNodeTreeCollaborationProjection {
  return {
    ...projection,
    thread_counts: projection.thread_counts ?? undefined,
    threads: projection.threads?.map(toIssueFeatureListIssue),
  }
}

/** The persisted pin stores the placed geometry, not the local file binding. */
export function issuePinWireGeometry(
  geometry: MasterNodeTreePinGeometry,
): Record<string, unknown> {
  // Drawing coordinates use page percents (R325); both forms preserve the
  // optional label offset when a fresh pin is sent under its version CAS.
  if (isDrawingPinGeometry(geometry)) {
    return {
      page: geometry.page,
      x_percent: geometry.xPercent,
      y_percent: geometry.yPercent,
      ...(geometry.labelOffset === undefined ? {} : { labelOffset: geometry.labelOffset }),
    }
  }
  const { fileVersionId, cameraState, ...wire } = geometry
  void fileVersionId
  // The camera in the API's shape, whatever made it (5.21b; `pinCameraWire`): a lab camera's `projection` or a null
  // `up` or `zoom` would refuse the whole pin. An unusable camera goes as null (no camera), as the API allows.
  return cameraState === undefined ? wire : { ...wire, cameraState: pinCameraWire(cameraState) }
}

// -- reads -------------------------------------------------------------------

/**
 * One page of the shown revision's Issues. `message_limit=0` is the MNT
 * list's read (the limits report's ruling): the answer carries the counts,
 * `participants` and `unread` alone, and the page walks on with the answer's
 * `next_cursor`. `issueLimit` is the caller's own page size (`thread_limit`),
 * which the side card names rather than leaving to the server's default of
 * the day. DFM and the comparison viewer pass no limit and keep their
 * embedded comments. The list's search, Kind, Severity and Sort go on the
 * wire only when they narrow or order it (LIST-02), so the default list's
 * read is unchanged.
 */
export function readIssueFeatureBucket(
  input: {
    projectId: string
    partId: string
    releaseNodeId: string
    issueBucket: 'open' | 'closed' | 'archived'
    pinScope?: 'all' | 'pinned' | 'unpinned'
    cursor?: string | null
    issueLimit?: number
    signal?: AbortSignal
  } & MasterNodeTreeIssueListQuery,
  transport?: CommandTransport,
): Promise<MasterNodeTreeCollaborationProjection> {
  return fetchExactRevisionCollaboration({
    projectId: input.projectId,
    partId: input.partId,
    releaseNodeId: input.releaseNodeId,
    issueBucket: input.issueBucket,
    ...(input.pinScope && input.pinScope !== 'all' ? { pinScope: input.pinScope } : {}),
    ...(input.kinds?.length ? { kinds: input.kinds } : {}),
    ...(input.severities?.length ? { severities: input.severities } : {}),
    ...(input.titleQuery ? { titleQuery: input.titleQuery } : {}),
    ...(input.sort && input.sort !== 'default' ? { sort: input.sort } : {}),
    messageLimit: 0,
    ...(input.issueLimit !== undefined ? { issueLimit: input.issueLimit } : {}),
    cursor: input.cursor ?? undefined,
    signal: input.signal,
  }, transport).then(toIssueFeatureProjection)
}

/**
 * One Issue by its id (`GET /issues/{id}`), which the list's bucket finder
 * takes: an Issue past the first page is named by its own answer's status and
 * archive marker, never by walking the lists. It is also the fresh read a
 * moved pin starts from, for its version and its severity (F9); that caller
 * wants no comments, so it asks for the smallest page the server takes.
 */
export function readIssueFeatureIssue(
  input: { issueId: string; messageLimit?: number; attachmentLimit?: number; signal?: AbortSignal },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  return fetchIssue({
    issueId: input.issueId,
    ...(input.messageLimit !== undefined ? { messageLimit: input.messageLimit } : {}),
    ...(input.attachmentLimit !== undefined ? { attachmentLimit: input.attachmentLimit } : {}),
    signal: input.signal,
  }, transport).then(toIssueFeatureIssue)
}

/**
 * One page of an Issue's comments, oldest first, with the cursor that reads
 * the page after it (contract §4.5). `next_cursor` is kept, so a long issue
 * no longer stops at the server's first hundred (21-issues-tasks G4 fix 5).
 */
export async function readIssueFeatureMessages(
  input: { issueId: string; cursor?: string | null; limit?: number; signal?: AbortSignal },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueMessagePage> {
  const page = await fetchIssueMessages(
    input.issueId,
    {
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    },
    transport,
  )
  return {
    messages: page.messages?.map(toIssueFeatureMessage) ?? [],
    nextCursor: page.next_cursor ?? null,
  }
}

// -- thread commands ---------------------------------------------------------

/**
 * Raises an Issue on the shown revision (`POST /parts/{id}/revisions/{n}/issues`),
 * the draft sent along when one is shown; the server answers
 * `raise_on_revision` there (F13 words it).
 */
export async function createIssueFeatureIssue(
  input: {
    projectId: string
    partId: string
    revisionNumber: number
    draftId?: string | null
    fileVersionId: string | null
    title: string
    body: string
    severity: IssuePinSeverityWire
    issueType?: IssueProjectionWire['thread_type']
    /** The people the body names, each once (contract §4.5). */
    mentions?: readonly string[]
    /**
     * "+ Task" from the region foot: the raise births the Finding with this
     * task on it and `born_as_task` true (R124, contract §4.5).
     */
    task?: NewTaskWire
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the comment was created')
  const command: RaiseIssueCommandWire = {
    file_version_id: input.fileVersionId,
    ...(input.draftId ? { draft_id: input.draftId } : {}),
    title: input.title,
    body: input.body,
    severity: input.severity,
    thread_type: input.issueType ?? 'note',
    message_type: 'comment',
    annotation_page_number: 1,
    workflow_status: 'open',
    ...(input.mentions?.length ? { mentions: [...input.mentions] } : {}),
    ...(input.task ? { task: input.task } : {}),
  }
  const created = await raiseRevisionIssue({
    partId: input.partId,
    revisionNumber: input.revisionNumber,
    operationId: input.operationId,
    command,
  }, transport)
  return toIssueFeatureIssue(created)
}

/** One canonical Issue assessment edit, guarded by the current served version. */
export async function updateIssueFeatureSeverity(
  input: {
    issueId: string
    severity: IssuePinSeverityWire
    expectedVersion: string
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the severity was changed')
  const answer = await updateCollaborationIssue({
    issueId: input.issueId,
    operationId: input.operationId,
    command: { severity: input.severity, expected_version: input.expectedVersion },
  }, transport)
  assertSameSubject(scope.ownerKey, 'after the severity was changed')
  // Receipt replay returns the current projection. Another actor may have
  // changed this same Issue after our original operation committed.
  return toIssueFeatureIssue(answer)
}

/** Preserve the exact edited field and served version across an uncertain retry. */
export async function updateIssueFeatureFields(
  input: {
    issueId: string
    field: 'title' | 'body' | 'thread_type' | 'severity'
    value: string
    expectedVersion: string
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the issue was edited')
  const command = input.field === 'thread_type'
    ? { thread_type: input.value as IssueProjectionWire['thread_type'], expected_version: input.expectedVersion }
    : input.field === 'severity'
      ? { severity: input.value as IssuePinSeverityWire, expected_version: input.expectedVersion }
      : { [input.field]: input.value, expected_version: input.expectedVersion }
  const answer = await updateCollaborationIssue({
    issueId: input.issueId,
    operationId: input.operationId,
    command,
  }, transport)
  assertSameSubject(scope.ownerKey, 'after the issue was edited')
  return toIssueFeatureIssue(answer)
}

// -- task commands -----------------------------------------------------------

/**
 * A new task on an Issue (`POST /issues/{id}/tasks`, R60, R124). Like every
 * other command here it fails closed unless the caller is still the subject
 * the scope was bound to.
 */
export async function createIssueFeatureTask(
  input: {
    issueId: string
    command: NewTaskWire
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<TaskProjectionWire> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the task was made')
  return createIssueTask({
    issueId: input.issueId,
    command: input.command,
    operationId: input.operationId,
  }, transport)
}

/** An open task's fields, title, owner or due date (`PATCH /tasks/{id}`). */
export async function updateIssueFeatureTask(
  input: {
    taskId: string
    command: UpdateTaskCommandWire
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<TaskProjectionWire> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the task was saved')
  return updateCollaborationTask({
    taskId: input.taskId,
    command: input.command,
    operationId: input.operationId,
  }, transport)
}

/** The completion (`POST /tasks/{id}/complete`); a Verify carries its result. */
export async function completeIssueFeatureTask(
  input: {
    taskId: string
    command?: CompleteTaskCommandWire
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<TaskProjectionWire> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the task was completed')
  return completeCollaborationTask({
    taskId: input.taskId,
    ...(input.command ? { command: input.command } : {}),
    operationId: input.operationId,
  }, transport)
}

/** The scrap (`POST /tasks/{id}/scrap`): no body, and no confirm before it. */
export async function scrapIssueFeatureTask(
  input: {
    taskId: string
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<TaskProjectionWire> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the task was scrapped')
  return scrapCollaborationTask({
    taskId: input.taskId,
    operationId: input.operationId,
  }, transport)
}

/**
 * The reopen (`POST /tasks/{id}/reopen`). `ownerId` travels only when the
 * task's owner has left the org, which the 422 asks for (R172).
 */
export async function reopenIssueFeatureTask(
  input: {
    taskId: string
    ownerId?: string | null
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<TaskProjectionWire> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the task was reopened')
  return reopenCollaborationTask({
    taskId: input.taskId,
    ...(input.ownerId ? { ownerId: input.ownerId } : {}),
    operationId: input.operationId,
  }, transport)
}

export async function replyIssueFeatureMessage(
  input: {
    issueId: string
    body: string
    /** The people the text names, each once (contract §4.5). */
    mentions?: readonly string[]
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueMessage> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the comment was posted')
  const message = await addCollaborationMessage({
    issueId: input.issueId,
    body: input.body,
    ...(input.mentions?.length ? { mentions: input.mentions } : {}),
    operationId: input.operationId,
  }, transport)
  return toIssueFeatureMessage(message)
}

/**
 * Its author's edit (R174). `mentions` is the whole list the new text names,
 * so an added name delivers a row and a removed name clears an unopened one
 * (R122, R248); it travels even when empty, since an edit that dropped every
 * name has to say so.
 */
export async function editIssueFeatureComment(
  input: {
    issueId: string
    commentId: string
    body: string
    mentions: readonly string[]
    expectedVersion: string
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueMessage> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the comment was saved')
  const message = await editCollaborationComment({
    issueId: input.issueId,
    commentId: input.commentId,
    body: input.body,
    mentions: input.mentions,
    expectedVersion: input.expectedVersion,
    operationId: input.operationId,
  }, transport)
  return toIssueFeatureMessage(message)
}

/** Its author's delete (R174); the comment's mentions go with it. */
export async function deleteIssueFeatureComment(
  input: {
    issueId: string
    commentId: string
    operationId: string
    /** Sent so it outlives the page going (a held delete let go on leave). */
    keepalive?: boolean
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<void> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the comment was deleted')
  await deleteCollaborationComment({
    issueId: input.issueId,
    commentId: input.commentId,
    operationId: input.operationId,
    ...(input.keepalive ? { keepalive: true } : {}),
  }, transport)
}

/**
 * The caller opened an Issue's Comments face (`POST /me/reads`, R123, R171).
 * The read is the member's own: a visitor or a view-only person never posts
 * one, which the side card's runtime gates on before this is reached.
 */
export async function recordIssueFeatureRead(
  input: {
    issueId: string
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<IssueRead> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the read was recorded')
  return recordIssueRead({
    issueId: input.issueId,
    operationId: input.operationId,
  }, transport)
}

export async function setIssueFeatureStatus(
  input: {
    issueId: string
    status: 'open' | 'resolved'
    statusMessage?: string
    expectedVersion: string | null
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the status was saved')
  // Close takes its outcome (every kind but a Note needs one); reopen has its
  // own route (21-issues-tasks B-series: the PATCH no longer takes a status).
  const issue = input.status === 'resolved'
    ? await closeCollaborationIssue({
        issueId: input.issueId,
        operationId: input.operationId,
        outcome: input.statusMessage?.trim() ? input.statusMessage.trim() : null,
        expectedVersion: input.expectedVersion,
      }, transport)
    : await reopenCollaborationIssue({
        issueId: input.issueId,
        operationId: input.operationId,
        expectedVersion: input.expectedVersion,
      }, transport)
  return toIssueFeatureIssue(issue)
}

/** Archives the thread; nothing is deleted and no fallback may delete it. */
export function archiveIssueFeatureIssue(
  input: {
    issueId: string
    expectedVersion: string | null
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the comment was archived')
  return archiveCollaborationIssue({
    issueId: input.issueId,
    expectedVersion: input.expectedVersion,
    operationId: input.operationId,
  }, transport).then(toIssueFeatureIssue)
}

/**
 * Carry forward, or Unmark (`POST /issues/{id}/carry {on}`, R38, R189): the
 * open Issue on a released revision moves to the next revision at release, or
 * stops moving. The command carries no `expected_version`, so a carry never
 * clashes with a comment posted beside it.
 */
export function carryIssueFeatureIssue(
  input: {
    issueId: string
    on: boolean
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the issue was marked to carry forward')
  return carryCollaborationIssue({
    issueId: input.issueId,
    on: input.on,
    operationId: input.operationId,
  }, transport).then(toIssueFeatureIssue)
}

/**
 * Follow or unfollow (`PUT /issues/{id}/follow {following}`, activity-inbox
 * D4): whether the caller gets Inbox items for the Issue's comments, closes
 * and reopens. A reader's own choice, not a content edit: no
 * `expected_version` travels, and the answer carries the new `following`.
 */
export function followIssueFeatureIssue(
  input: {
    issueId: string
    following: boolean
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the issue was followed')
  return setCollaborationIssueFollowing({
    issueId: input.issueId,
    following: input.following,
    operationId: input.operationId,
  }, transport).then(toIssueFeatureIssue)
}

export function restoreIssueFeatureIssue(
  input: {
    issueId: string
    expectedVersion: string | null
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the comment was restored')
  return restoreCollaborationIssue({
    issueId: input.issueId,
    expectedVersion: input.expectedVersion,
    operationId: input.operationId,
  }, transport).then(toIssueFeatureIssue)
}

/**
 * Deletes the Issue: its comments, tasks, pin and mentions go with it
 * (R127, R128). The route takes no body, so no `expected_version` travels,
 * and its receipt is not a projection: nothing is returned.
 */
export async function deleteIssueFeatureIssue(
  input: {
    issueId: string
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<void> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the issue was deleted')
  await deleteCollaborationIssue({
    issueId: input.issueId,
    operationId: input.operationId,
  }, transport)
}

/**
 * Places or moves the Issue's pin on the file version it sits on, with its
 * position and severity; answers the Issue, its pin among `annotations[]`.
 */
export async function putIssueFeaturePin(
  input: {
    issueId: string
    geometry: MasterNodeTreePinGeometry
    severity: IssuePinSeverityWire
    draftId?: string | null
    expectedVersion: string | null
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the pin was placed')
  return putCollaborationIssuePin({
    issueId: input.issueId,
    fileVersionId: input.geometry.fileVersionId,
    position: issuePinWireGeometry(input.geometry),
    severity: input.severity,
    draftId: input.draftId ?? null,
    expectedVersion: input.expectedVersion,
    operationId: input.operationId,
  }, transport).then(toIssueFeatureIssue)
}

/**
 * Places a pin with its Finding in one command (R126, R168): on the model the
 * geometry names, with its severity and title; a shown draft travels, and the
 * Finding lands on the draft's from-revision (R212).
 */
export async function placeIssueFeaturePin(
  input: {
    partId: string
    revisionNumber: number
    geometry: MasterNodeTreePinGeometry
    severity: IssuePinSeverityWire
    title: string
    body: string
    draftId?: string | null
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the pin was placed')
  return placeRevisionPin({
    partId: input.partId,
    revisionNumber: input.revisionNumber,
    fileVersionId: input.geometry.fileVersionId,
    position: issuePinWireGeometry(input.geometry),
    severity: input.severity,
    title: input.title,
    body: input.body,
    draftId: input.draftId ?? null,
    operationId: input.operationId,
  }, transport).then(toIssueFeatureIssue)
}

export async function deleteIssueFeaturePin(
  input: {
    issueId: string
    expectedVersion: string | null
    operationId: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueProjection> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the pin was removed')
  return deleteCollaborationIssuePin({
    issueId: input.issueId,
    expectedVersion: input.expectedVersion,
    operationId: input.operationId,
  }, transport).then(toIssueFeatureIssue)
}

// -- message-owned images ----------------------------------------------------

async function attachmentStatusOrNull(
  operationId: string,
  transport?: CommandTransport,
): Promise<ThreadAttachmentOperationStatusWire | null> {
  try {
    return await fetchThreadAttachmentOperationStatus(operationId, undefined, transport)
  } catch {
    return null
  }
}

async function reserveIssueFeatureImage(
  input: {
    issueId: string
    messageId: string | null
    operationId: string
    fileName: string
    mimeType: string
    file: File
  },
  transport?: CommandTransport,
): Promise<ThreadAttachmentReservationWire | null> {
  // The attachment client's own field keeps its wire-side name.
  const request = {
    threadId: input.issueId,
    operationId: input.operationId,
    fileName: input.fileName,
    contentType: input.mimeType,
    sizeBytes: input.file.size,
    ...(input.messageId ? { messageId: input.messageId } : {}),
  }
  try {
    return await reserveThreadAttachmentRuntime(request, transport)
  } catch (error) {
    if (!isUncertainAttachmentFailure(error)) throw error
    const status = await attachmentStatusOrNull(input.operationId, transport)
    if (status?.state === 'ready') return null
    if (status && status.state !== 'pending') throw error
    // Reservations are idempotent by the stable operation ID; the replay
    // recovers a lost response without allocating a second attachment.
    return reserveThreadAttachmentRuntime(request, transport)
  }
}

async function grantIssueFeatureImage(
  input: {
    attachmentId: string
    reservationVersion: string
    issueId: string
    messageId: string | null
    operationId: string
    fileName: string
    mimeType: string
    file: File
  },
  transport?: CommandTransport,
): Promise<ThreadAttachmentUploadGrantWire | null> {
  const request = {
    attachmentId: input.attachmentId,
    reservationVersion: input.reservationVersion,
    threadId: input.issueId,
    operationId: input.operationId,
    fileName: input.fileName,
    contentType: input.mimeType,
    sizeBytes: input.file.size,
    ...(input.messageId ? { messageId: input.messageId } : {}),
  }
  try {
    return await createThreadAttachmentUploadGrant(request, transport)
  } catch (error) {
    if (!isUncertainAttachmentFailure(error)) throw error
    // Grants are deliberately non-receipted; a replay mints a fresh
    // short-lived capability without allocating another attachment.
    return createThreadAttachmentUploadGrant(request, transport)
  }
}

async function finalizeIssueFeatureImage(
  attachmentId: string,
  operationId: string,
  transport?: CommandTransport,
): Promise<ThreadAttachmentProjectionWire> {
  const request = { attachmentId, operationId }
  try {
    return await finalizeThreadAttachmentRuntime(request, transport)
  } catch (error) {
    if (!isUncertainAttachmentFailure(error)) throw error
    const status = await attachmentStatusOrNull(operationId, transport)
    if (status?.state === 'ready') {
      // Finalization is idempotent; the replay returns the ready projection.
      return finalizeThreadAttachmentRuntime(request, transport)
    }
    if (status && status.state !== 'pending') throw error
    return finalizeThreadAttachmentRuntime(request, transport)
  }
}

async function cancelIssueFeatureImage(
  attachmentId: string,
  operationId: string,
  transport?: CommandTransport,
): Promise<void> {
  try {
    await cancelThreadAttachmentRuntime({ attachmentId, operationId }, transport)
  } catch (error) {
    if (isUncertainAttachmentFailure(error)) {
      const status = await attachmentStatusOrNull(operationId, transport)
      if (status?.state === 'cancelled' || status?.state === 'deleted') return
    }
    throw error
  }
}

/**
 * Reserve, upload, and finalize one message-owned image. The operation ID is
 * the UI-provided checkpoint: a retry reuses it, so the post is never
 * duplicated and only unfinished images are retried.
 */
export async function uploadIssueFeatureImage(
  input: {
    issueId: string
    messageId: string | null
    operationId: string
    file: File
    /**
     * Closing the composer or the issue view mid-upload stops the bytes
     * (code 17). The reservation stays PENDING by design: the caller's
     * remove intent is still the one cancellation path.
     */
    signal?: AbortSignal
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<MasterNodeTreeIssueAttachment> {
  const scope = requireIssueFeatureScope(input.scope)
  const ownerKey = scope.ownerKey
  assertSameSubject(ownerKey, 'before the image upload started')
  input.signal?.throwIfAborted()

  const mimeType = threadAttachmentMimeType(input.file)
  if (!mimeType) throw new Error(`Unsupported image type: ${input.file.name}`)
  const fileName = sanitizeThreadAttachmentFileName(input.file.name)

  let reservation: ThreadAttachmentReservationWire | null = null
  try {
    reservation = await reserveIssueFeatureImage({
      issueId: input.issueId,
      messageId: input.messageId,
      operationId: input.operationId,
      fileName,
      mimeType,
      file: input.file,
    }, transport)
    if (reservation && reservation.state === 'ready') {
      // A receipted retry of an already-finished upload: reconcile, never
      // re-allocate.
      const attachment = await finalizeIssueFeatureImage(
        reservation.attachment_id,
        input.operationId,
        transport,
      )
      return toIssueFeatureAttachment(attachment)
    }
    if (!reservation || reservation.state !== 'pending') {
      throw new Error('The image reservation is no longer available.')
    }

    assertSameSubject(ownerKey, 'during the image upload')
    const grant = await grantIssueFeatureImage({
      attachmentId: reservation.attachment_id,
      reservationVersion: reservation.reservation_version,
      issueId: input.issueId,
      messageId: input.messageId,
      operationId: input.operationId,
      fileName,
      mimeType,
      file: input.file,
    }, transport)
    if (!grant) throw new Error('The image upload could not be authorized.')
    // The signed upload bypasses the bound API transport, so the captured
    // subject and the ACTIVE organization are re-confirmed here, between the
    // storage awaits, before any raw bytes move — an old pending flow can
    // never continue into a new scope.
    assertSameSubject(ownerKey, 'before the raw image upload')
    const grantOrganizationId = await getSupabaseActiveOrganizationId()
    if (grantOrganizationId !== scope.organizationId) {
      throw new Error('Your active organization changed before the image upload.')
    }
    input.signal?.throwIfAborted()
    await uploadThreadAttachmentToSignedUrl({
      signedUploadUrl: grant.signed_upload_url,
      requiredHeaders: grant.required_headers,
      file: input.file,
      contentType: mimeType,
      ...(input.signal ? { signal: input.signal } : {}),
    })

    assertSameSubject(ownerKey, 'before the image upload completed')
    const attachment = await finalizeIssueFeatureImage(
      reservation.attachment_id,
      input.operationId,
      transport,
    )
    return toIssueFeatureAttachment(attachment)
  } catch (error) {
    // An aborted upload asks the server nothing: the caller is leaving.
    if (reservation && !input.signal?.aborted && isCurrentAuthUser(ownerKey)) {
      const status = await attachmentStatusOrNull(input.operationId, transport)
      if (status?.state === 'ready') {
        // The image actually committed before the failure; its content is
        // never destroyed — reconcile the ready projection instead.
        const attachment = await finalizeIssueFeatureImage(
          status.attachment_id,
          input.operationId,
          transport,
        )
        return toIssueFeatureAttachment(attachment)
      }
    }
    // Otherwise the unfinished reservation stays PENDING on purpose: the
    // explicit Retry path re-enters with the same operation identity, and
    // the user's Remove intent is the only cancellation path. This adapter
    // never auto-cancels work the user may still want.
    throw error
  }
}

/**
 * A remove intent only ever cancels work PROVEN pending by the retained
 * operation identity. A ready image — including one the caller knows by
 * attachment id — is reconciled from the authoritative read and never
 * destroyed here; the backend's 409 on cancelling ready content is a failure,
 * not a success to be reported as “Removed”. The known attachment id is part
 * of the intent, but the operation's own status decides.
 */
export async function resolveIssueFeatureRemoveImageIntent(
  input: {
    issueId: string
    messageId: string | null
    operationId: string
    attachmentId?: string
    scope: MntIssueFeatureScope | null | undefined
  },
  transport?: CommandTransport,
): Promise<void> {
  const scope = requireIssueFeatureScope(input.scope)
  assertSameSubject(scope.ownerKey, 'before the image was removed')

  const status = await attachmentStatusOrNull(input.operationId, transport)
  if (status?.state === 'pending') {
    await cancelIssueFeatureImage(status.attachment_id, input.operationId, transport)
  }
}

export async function getIssueFeatureImageUrl(
  attachmentId: string,
  transport?: CommandTransport,
): Promise<string> {
  const download = await fetchThreadAttachmentDownload(attachmentId, undefined, transport)
  return download.signed_download_url
}
