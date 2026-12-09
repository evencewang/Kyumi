import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { createSupabaseTransportAuthPort } from './supabase-auth'
import { createCommandTransport } from './transport'
import type { components, operations } from './generated/schema'
import type { CommandTransport, TransportFailure } from './types'

// Generated from the frozen reviewed backend candidate; the schema is the wire authority.
export type CollaborationProjectionWire = components['schemas']['CollaborationProjection']
export type IssueProjectionWire = components['schemas']['ThreadProjection']
export type IssueMessagePageWire = components['schemas']['ThreadMessagePage']
export type IssueMessageWire = components['schemas']['MessageProjection']
/** An Issue raised on a node's revision (`POST /parts/{id}/revisions/{n}/issues`). */
export type RaiseIssueCommandWire = components['schemas']['RaiseIssueCommand']
/** An Issue on a file alone or in a review session (`POST /projects/{id}/issues`). */
export type ProjectIssueCommandWire = components['schemas']['ProjectIssueCommand']
/** Quick Review's raise (`POST /quick-reviews/{item}/threads`): always a Finding. */
export type QuickReviewIssueCommandWire = components['schemas']['CreateThreadCommand']
export type UpdateIssueCommandWire = components['schemas']['UpdateThreadCommand']
/** A comment's new text with the whole list of people it now names (R174, R248). */
export type EditCommentCommandWire = components['schemas']['EditCommentCommand']
/** A person an Issue or a comment names: the list, not the Queue state. */
export type MentionProjectionWire = components['schemas']['MentionProjection']
/** The caller opened an Issue (`POST /me/reads`, R123, R171). */
export type MarkReadCommandWire = components['schemas']['MarkReadCommand']
/** What a read answers: the new `last_read_at` and the mentions it cleared. */
export type ReadProjectionWire = components['schemas']['ReadProjection']
/** A task of an Issue (contract §4.5): the answer of all five commands. */
export type TaskProjectionWire = components['schemas']['TaskProjection']
/** A task as it is made: `POST /issues/{id}/tasks`, and the raise's `task` key. */
export type NewTaskWire = components['schemas']['NewTask']
/** An open task's change (`PATCH /tasks/{id}`): a key left out is kept. */
export type UpdateTaskCommandWire = components['schemas']['UpdateTaskCommand']
/** A Verify's result, or an Investigate's finding (`POST /tasks/{id}/complete`). */
export type CompleteTaskCommandWire = components['schemas']['CompleteTaskCommand']
/** A reopen, which names a new owner only when the old one left the org (R172). */
export type ReopenTaskCommandWire = components['schemas']['ReopenTaskCommand']
/** The three numbers every Issue projection carries. */
export type TaskCountsWire = components['schemas']['TaskCounts']
/** The keys a person writes, of the task's own type. */
export type TaskFieldsWire = NonNullable<NewTaskWire['fields']>
export type MarkupCommandWire = components['schemas']['MarkupCommand']
export type IssueLifecycleCommandWire = components['schemas']['ThreadLifecycleCommand']
export type CloseIssueCommandWire = components['schemas']['CloseIssueCommand']
export type PutIssuePinCommandWire = components['schemas']['PutThreadPinCommand']
export type DeleteIssuePinCommandWire = components['schemas']['DeleteThreadPinCommand']
export type AnnotationProjectionWire = components['schemas']['AnnotationProjection']
export type OperationReceiptWire = components['schemas']['OperationReceipt']
export type IssueCountsWire = components['schemas']['ThreadCounts']
/** Someone who commented on an Issue: the tile's avatar stack reads these. */
export type IssueParticipantWire = components['schemas']['ParticipantProjection']
export type RevisionSummariesRequestWire = components['schemas']['RevisionSummariesRequest']
export type RevisionSummariesResponseWire = components['schemas']['RevisionSummariesResponse']
export type RevisionSummaryProjectionWire = components['schemas']['RevisionSummaryProjection']
/** A pin's severity on the wire (the pin body and `pin_severity`). */
export type IssuePinSeverityWire = components['schemas']['PutThreadPinCommand']['severity']
type ProjectCollaborationQueryWire = NonNullable<operations['get_project_collaboration_v1_projects__project_id__collaboration_get']['parameters']['query']>
export type IssuePinScopeWire = NonNullable<ProjectCollaborationQueryWire['pin_scope']>
export type IssueKindFilterWire = NonNullable<ProjectCollaborationQueryWire['kind']>[number]
export type IssueSeverityFilterWire = NonNullable<ProjectCollaborationQueryWire['severity']>[number]
export type IssueListSortWire = NonNullable<ProjectCollaborationQueryWire['sort']>
export type IssuePinDimensionWire = NonNullable<ProjectCollaborationQueryWire['dimension']>
export type IssueSeveritySourceWire = IssueProjectionWire['severity_source']
export type IssueSeverityActivityWire = NonNullable<IssueMessageWire['activity']>

/** CamelCase target identity for the read-only revision-summaries batch. */
export type RevisionSummaryTargetInput = {
  partId: string
  releaseNodeId: string
}

/** CamelCase per-target aggregate, structurally compatible with the
 * master-node-tree summary domain types (no feature import crosses the
 * shared-transport boundary). */
export type RevisionSummaryCounts = {
  critical: number
  major: number
  minor: number
}

export type RevisionSummaryEditor = {
  userId: string | null
  displayName: string
}

export type RevisionSummaryLastEdit = {
  at: string
  by: RevisionSummaryEditor | null
}

export type RevisionSummary = {
  partId: string
  releaseNodeId: string
  checkinId: string | null
  openIssueCount: number
  priorityCounts: RevisionSummaryCounts
  lastEdit: RevisionSummaryLastEdit | null
}

/** Optional status bucket of the collaboration reads: `open` (open|in_progress),
 * `closed` (resolved|closed), or `archived` (archive marker, original status
 * retained). Omitted keeps the existing non-archived read. */
export type IssueBucketWire = NonNullable<CollaborationProjectionWire['thread_bucket']>

/**
 * One revision's Issues (the side card's Issues region, the viewer): keyed by
 * the revision's release node, which a carried Issue follows (21-issues-tasks
 * B-series re-key); the part and the node travel together or the read is
 * refused.
 */
export type ExactRevisionCollaborationInput = {
  projectId: string
  partId: string
  releaseNodeId: string
  /** A specific file for the G5 exact viewer pin list; omitted reads all revision files. */
  fileVersionId?: string
  issueLimit?: number
  messageLimit?: number
  attachmentLimit?: number
  issueBucket?: IssueBucketWire
  /** The previous page's `next_cursor`; absent reads the first page. */
  cursor?: string | null
  signal?: AbortSignal
} & IssueListFiltersInput

/** The G5 project list's exact server-side filters and ordering. */
export type IssueListFiltersInput = {
  pinScope?: IssuePinScopeWire
  kinds?: readonly IssueKindFilterWire[]
  severities?: readonly IssueSeverityFilterWire[]
  titleQuery?: string
  sort?: IssueListSortWire
  draftId?: string | null
  dimension?: IssuePinDimensionWire | null
}

export class CollaborationRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'
  /** The refusal's own `details`, which names a cursor's reason (§4.5). */
  readonly details: unknown

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
    details: unknown = null,
  ) {
    super(message)
    this.name = 'CollaborationRuntimeError'
    this.code = code
    this.certainty = certainty
    this.details = details
  }
}

/**
 * A 422 the list's own cursor caused: a cursor is bound to its list, so an
 * unreadable one reads `cursor_unreadable` and one written by another list
 * `cursor_wrong_scope` (contract §4.5). Asked only of a read that carried a
 * cursor, so a validation refusal with no reason on the wire counts too: the
 * cursor is the only thing that read varied. The list restarts from its first
 * page.
 */
export function issueListCursorRefused(error: unknown): boolean {
  if (!(error instanceof CollaborationRuntimeError)) return false
  if (error.code !== 'validation_error') return false
  const details = error.details
  const reason = details && typeof details === 'object' && 'reason' in details
    ? (details as { reason: unknown }).reason
    : null
  return reason == null || reason === 'cursor_unreadable' || reason === 'cursor_wrong_scope'
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): CollaborationRuntimeError {
  return new CollaborationRuntimeError(
    failure.message,
    failure.code,
    failure.certainty,
    failure.details,
  )
}

function invalidResponse(message = 'The collaboration service returned an unexpected result.'): never {
  throw new CollaborationRuntimeError(message, 'invalid_response')
}

/** A malformed success cannot prove whether the operation committed. */
function mutationResponse<T>(decode: () => T): T {
  try {
    return decode()
  } catch (error) {
    if (error instanceof CollaborationRuntimeError && error.code === 'invalid_response') {
      throw new CollaborationRuntimeError(error.message, error.code, 'uncertain', error.details)
    }
    throw error
  }
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidResponse()
  return value as Record<string, unknown>
}

function isSeverity(value: unknown): value is IssuePinSeverityWire {
  return value === 'crit' || value === 'maj' || value === 'min'
}

function requireActivity(value: unknown): void {
  if (value === null) return
  const activity = requireRecord(value)
  if (activity.type !== 'issue_severity_changed'
    || !isSeverity(activity.to)
    || (activity.from !== null && !isSeverity(activity.from))) invalidResponse()
}

function requireMessages(value: unknown, issueId: string): void {
  if (value === undefined) return
  if (!Array.isArray(value)) invalidResponse()
  for (const message of value) requireMessage(message, issueId)
}

function requireIssue(value: unknown, expectedIssueId?: string): IssueProjectionWire {
  const issue = requireRecord(value)
  if (typeof issue.id !== 'string'
    || typeof issue.title !== 'string'
    || typeof issue.body !== 'string'
    || (issue.severity !== null && !isSeverity(issue.severity))
    || (issue.severity_source !== 'issue'
      && issue.severity_source !== 'legacy_pin'
      && issue.severity_source !== 'legacy_dfm'
      && issue.severity_source !== 'unknown_legacy')
    || ((issue.severity_source === 'unknown_legacy') !== (issue.severity === null))
    || (expectedIssueId && issue.id !== expectedIssueId)) invalidResponse()
  requireMessages(issue.messages, issue.id as string)
  return value as IssueProjectionWire
}

function requireMatchingCounts(value: unknown): void {
  const counts = requireRecord(value)
  for (const bucket of ['open', 'closed', 'archived']) {
    const count = counts[bucket]
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) invalidResponse()
  }
}

function issuePath(issueId: string, rest = '') {
  return `/issues/${encodeURIComponent(issueId)}${rest}`
}

export async function fetchProjectCollaboration(
  input: {
    projectId: string
    fileVersionId?: string
    partId?: string
    releaseNodeId?: string
    reviewSessionId?: string
    excludeReviewSessionIds?: readonly string[]
    excludeAllReviewSessions?: boolean
    includeSnapshotIssues?: boolean
    issueLimit?: number
    messageLimit?: number
    attachmentLimit?: number
    issueBucket?: IssueBucketWire
    /** The previous page's `next_cursor`; absent reads the first page. */
    cursor?: string | null
    signal?: AbortSignal
  } & IssueListFiltersInput,
  transport: CommandTransport = defaultTransport(),
): Promise<CollaborationProjectionWire> {
  const query = new URLSearchParams()
  if (input.fileVersionId) query.set('file_version_id', input.fileVersionId)
  if (input.partId) query.set('part_id', input.partId)
  if (input.releaseNodeId) query.set('release_node_id', input.releaseNodeId)
  if (input.reviewSessionId) query.set('review_session_id', input.reviewSessionId)
  for (const id of input.excludeReviewSessionIds ?? []) {
    query.append('exclude_review_session_id', id)
  }
  if (input.excludeAllReviewSessions) query.set('exclude_all_review_sessions', 'true')
  if (input.includeSnapshotIssues) query.set('include_snapshot_threads', 'true')
  if (input.issueBucket) query.set('thread_bucket', input.issueBucket)
  if (input.pinScope) query.set('pin_scope', input.pinScope)
  for (const kind of input.kinds ?? []) query.append('kind', kind)
  for (const severity of input.severities ?? []) query.append('severity', severity)
  if (input.titleQuery !== undefined) query.set('title_query', input.titleQuery)
  if (input.sort) query.set('sort', input.sort)
  if (input.draftId) query.set('draft_id', input.draftId)
  if (input.dimension) query.set('dimension', input.dimension)
  if (input.issueLimit !== undefined) query.set('thread_limit', String(input.issueLimit))
  if (input.messageLimit !== undefined) query.set('message_limit', String(input.messageLimit))
  if (input.attachmentLimit !== undefined) {
    query.set('attachment_limit', String(input.attachmentLimit))
  }
  if (input.cursor) query.set('cursor', input.cursor)

  const suffix = query.size ? `?${query.toString()}` : ''
  const result = await transport.request<CollaborationProjectionWire>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(input.projectId)}/collaboration${suffix}`,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const projection = requireRecord(result.data)
  if (projection.project_id !== input.projectId || !Array.isArray(projection.threads)) {
    invalidResponse()
  }
  requireMatchingCounts(projection.matching_counts)
  for (const issue of projection.threads) requireIssue(issue)
  return result.data
}

export async function fetchExactRevisionCollaboration(
  input: ExactRevisionCollaborationInput,
  transport: CommandTransport = defaultTransport(),
): Promise<CollaborationProjectionWire> {
  return fetchProjectCollaboration({
    projectId: input.projectId,
    partId: input.partId,
    releaseNodeId: input.releaseNodeId,
    fileVersionId: input.fileVersionId,
    issueLimit: input.issueLimit,
    messageLimit: input.messageLimit,
    attachmentLimit: input.attachmentLimit,
    issueBucket: input.issueBucket,
    pinScope: input.pinScope,
    kinds: input.kinds,
    severities: input.severities,
    titleQuery: input.titleQuery,
    sort: input.sort,
    draftId: input.draftId,
    dimension: input.dimension,
    cursor: input.cursor,
    signal: input.signal,
  }, transport)
}

/**
 * One Issue with its `tasks[]` filled: the only read that carries them, since
 * the list read answers `tasks: null` (21-issues-tasks G2 fix).
 */
export async function fetchIssue(
  input: { issueId: string; messageLimit?: number; attachmentLimit?: number; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const query = new URLSearchParams()
  if (input.messageLimit !== undefined) query.set('message_limit', String(input.messageLimit))
  if (input.attachmentLimit !== undefined) query.set('attachment_limit', String(input.attachmentLimit))
  const suffix = query.size ? `?${query.toString()}` : ''
  const result = await transport.request<IssueProjectionWire>({
    method: 'GET',
    path: issuePath(input.issueId, suffix),
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireIssue(result.data, input.issueId)
}

/**
 * One page of an Issue's comments (`GET /issues/{id}/comments`, contract
 * §4.5): oldest first, `limit` 1 to 200 and default 100, `cursor` the last
 * comment's id from the previous page's `next_cursor`, which is null on the
 * last page. A caller that sends neither reads the first page, as before.
 */
export async function fetchIssueMessages(
  issueId: string,
  options: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
  transport: CommandTransport = defaultTransport(),
): Promise<IssueMessagePageWire> {
  const query = new URLSearchParams()
  if (options.cursor) query.set('cursor', options.cursor)
  if (options.limit !== undefined) query.set('limit', String(options.limit))
  const search = query.toString()
  const result = await transport.request<IssueMessagePageWire>({
    method: 'GET',
    path: `${issuePath(issueId, '/comments')}${search ? `?${search}` : ''}`,
    signal: options.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const page = requireRecord(result.data)
  if (page.thread_id !== issueId || !Array.isArray(page.messages)) invalidResponse()
  requireMessages(page.messages, issueId)
  return result.data
}

/**
 * Raises an Issue on a node's revision, keyed by its number; with a draft
 * shown the draft travels too and the server answers `raise_on_revision`
 * (the issue lives on the revision the draft came from).
 */
export async function raiseRevisionIssue(
  input: {
    partId: string
    revisionNumber: number
    operationId: string
    command: RaiseIssueCommandWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const result = await transport.request<IssueProjectionWire, RaiseIssueCommandWire>({
    method: 'POST',
    path: `/parts/${encodeURIComponent(input.partId)}/revisions/${input.revisionNumber}/issues`,
    body: input.command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data))
}

/**
 * Places a pin and raises its Finding in one command
 * (`POST /parts/{id}/revisions/{n}/pins`, R126, R168): the model it sits on,
 * its position, severity, title and required description. With a draft shown the draft travels and
 * the Finding lands on its from-revision, pinned on the draft (R212).
 */
export async function placeRevisionPin(
  input: {
    partId: string
    revisionNumber: number
    operationId: string
    signal?: AbortSignal
  } & ({
    /** The frozen complete G3 command, already captured by the publication session. */
    command: components['schemas']['PlacePinCommand']
  } | {
    fileVersionId: string
    position: Record<string, unknown>
    severity: IssuePinSeverityWire
    title: string
    body: string
    draftId?: string | null
  }),
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  let command: components['schemas']['PlacePinCommand']
  if ('command' in input) {
    const body = input.command.body.trim()
    if (!body) throw new Error('Add some detail.')
    command = { ...input.command, body }
  } else {
    const body = input.body.trim()
    if (!body) throw new Error('Add some detail.')
    command = {
        file_version_id: input.fileVersionId,
        position: input.position,
        severity: input.severity,
        title: input.title,
        body,
        thread_type: 'finding',
        draft_id: input.draftId ?? null,
      }
  }
  const result = await transport.request<IssueProjectionWire, components['schemas']['PlacePinCommand']>({
    method: 'POST',
    path: `/parts/${encodeURIComponent(input.partId)}/revisions/${input.revisionNumber}/pins`,
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data))
}

/**
 * Raises an Issue on a file alone or in a review session: no mentions, no
 * tasks, no pin on such an Issue.
 */
export async function createProjectIssue(
  input: {
    projectId: string
    operationId: string
    command: ProjectIssueCommandWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const result = await transport.request<IssueProjectionWire, ProjectIssueCommandWire>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/issues`,
    body: input.command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => {
    const issue = requireIssue(result.data)
    if (issue.project_id !== input.projectId) invalidResponse()
    return issue
  })
}

export async function updateCollaborationIssue(
  input: {
    issueId: string
    operationId: string
    command: UpdateIssueCommandWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const result = await transport.request<IssueProjectionWire, UpdateIssueCommandWire>({
    method: 'PATCH',
    path: issuePath(input.issueId),
    body: input.command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

export async function deleteCollaborationIssue(
  input: { issueId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<OperationReceiptWire> {
  const result = await transport.request<OperationReceiptWire>({
    method: 'DELETE',
    path: issuePath(input.issueId),
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const receipt = requireRecord(result.data)
  if (receipt.thread_id !== input.issueId || receipt.operation_id !== input.operationId) {
    invalidResponse()
  }
  return result.data
}

/** Archives an ordinary project comment. The archived issue is frozen server
 * side until an authorized restore and stays readable through the explicit
 * `archived` read bucket; nothing is deleted. */
export async function archiveCollaborationIssue(
  input: {
    issueId: string
    operationId: string
    expectedVersion?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: IssueLifecycleCommandWire = {
    expected_version: input.expectedVersion ?? null,
  }
  const result = await transport.request<IssueProjectionWire, IssueLifecycleCommandWire>({
    method: 'POST',
    path: issuePath(input.issueId, '/archive'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

/** Restores an archived ordinary project comment; the issue keeps its prior
 * surviving status and returns to ordinary lists and counts. */
export async function restoreCollaborationIssue(
  input: {
    issueId: string
    operationId: string
    expectedVersion?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: IssueLifecycleCommandWire = {
    expected_version: input.expectedVersion ?? null,
  }
  const result = await transport.request<IssueProjectionWire, IssueLifecycleCommandWire>({
    method: 'POST',
    path: issuePath(input.issueId, '/restore'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

/** The words for 422 `outcome_required`, a close with no outcome (contract §6). */
const OUTCOME_REQUIRED_LINE = 'Say how this issue ended to close it.'

/** A close's refusal worded for the person, or null when it is not one this app words. */
export function issueCloseRefusal(error: unknown): string | null {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : null
  return code === 'outcome_required' ? OUTCOME_REQUIRED_LINE : null
}

/**
 * Closes an Issue with its outcome (`POST /issues/{id}/close`): every kind
 * but a Note needs one, else 422 `outcome_required`.
 */
export async function closeCollaborationIssue(
  input: {
    issueId: string
    operationId: string
    outcome: string | null
    expectedVersion?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: CloseIssueCommandWire = {
    outcome: input.outcome,
    expected_version: input.expectedVersion ?? null,
  }
  const result = await transport.request<IssueProjectionWire, CloseIssueCommandWire>({
    method: 'POST',
    path: issuePath(input.issueId, '/close'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

/** Reopens a closed Issue (`POST /issues/{id}/reopen`); its old outcome stays readable. */
export async function reopenCollaborationIssue(
  input: {
    issueId: string
    operationId: string
    expectedVersion?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: IssueLifecycleCommandWire = {
    expected_version: input.expectedVersion ?? null,
  }
  const result = await transport.request<IssueProjectionWire, IssueLifecycleCommandWire>({
    method: 'POST',
    path: issuePath(input.issueId, '/reopen'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

/** The carry mark's one key: on to move at release, off to stop (R38, R189). */
type CarryIssueCommandWire = components['schemas']['CarryIssueCommand']

/**
 * Marks an open Issue on a released revision to move to the next revision at
 * release, or unmarks it (`POST /issues/{id}/carry {on}`, R38, R189). The
 * command rides no `expected_version`: a carry is not a content edit and does
 * not stamp the Issue's own clock. Anything else is 409 `carry_not_allowed`,
 * which the view words from the served line (contract §6).
 */
export async function carryCollaborationIssue(
  input: {
    issueId: string
    on: boolean
    operationId: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: CarryIssueCommandWire = { on: input.on }
  const result = await transport.request<IssueProjectionWire, CarryIssueCommandWire>({
    method: 'POST',
    path: issuePath(input.issueId, '/carry'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

/** The caller's own follow choice (activity-inbox D4). */
type FollowIssueCommandWire = components['schemas']['FollowIssueCommand']

/**
 * Follows or unfollows an Issue for the caller (`PUT /issues/{id}/follow
 * {following}`, activity-inbox D4). A follower gets an Inbox item when the
 * Issue is commented on, closed or reopened. The command rides no
 * `expected_version`: following is not a content edit and moves no clock.
 * The answer is the Issue with the caller's `following`, which must be there;
 * an Issue the caller cannot read is 404, and a project-less one 422.
 */
export async function setCollaborationIssueFollowing(
  input: {
    issueId: string
    following: boolean
    operationId: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: FollowIssueCommandWire = { following: input.following }
  const result = await transport.request<IssueProjectionWire, FollowIssueCommandWire>({
    method: 'PUT',
    path: issuePath(input.issueId, '/follow'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => {
    const issue = requireIssue(result.data, input.issueId)
    if (typeof issue.following !== 'boolean') invalidResponse()
    return issue
  })
}

/**
 * Places or moves an Issue's one pin on a model or drawing (`PUT /issues/{id}/pin`):
 * the file version it sits on, its position and its severity, with the
 * shown draft when the pin sits on a draft file. Answers the Issue, whose
 * `annotations[]` carry the pin.
 */
export async function putCollaborationIssuePin(
  input: {
    issueId: string
    operationId: string
    fileVersionId: string
    position: Record<string, unknown>
    severity: IssuePinSeverityWire
    draftId?: string | null
    expectedVersion?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: PutIssuePinCommandWire = {
    file_version_id: input.fileVersionId,
    position: input.position,
    severity: input.severity,
    draft_id: input.draftId ?? null,
    expected_version: input.expectedVersion ?? null,
  }
  const result = await transport.request<IssueProjectionWire, PutIssuePinCommandWire>({
    method: 'PUT',
    path: issuePath(input.issueId, '/pin'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

/** Removes an Issue's pin (`DELETE /issues/{id}/pin`); answers the Issue. */
export async function deleteCollaborationIssuePin(
  input: {
    issueId: string
    operationId: string
    expectedVersion?: string | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueProjectionWire> {
  const command: DeleteIssuePinCommandWire = {
    expected_version: input.expectedVersion ?? null,
  }
  const result = await transport.request<IssueProjectionWire, DeleteIssuePinCommandWire>({
    method: 'DELETE',
    path: issuePath(input.issueId, '/pin'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return mutationResponse(() => requireIssue(result.data, input.issueId))
}

/** The caller's read of one Issue, in the app's own words. */
export type IssueRead = {
  threadId: string
  lastReadAt: string
  /** How many of the caller's unopened mentions on the Issue the read cleared. */
  mentionsCleared: number
}

/**
 * The caller opened an Issue (`POST /me/reads`): their read moves to now, so
 * the Issue stops reading unread, and their unopened mentions on it clear
 * (contract §4.5, R123, R171). It is not activity: no `issue.changed.v1` is
 * sent, so nothing refetches on its own and the caller patches what it holds.
 * A repeat is harmless: the read is an upsert and keeps no receipt, though it
 * carries `X-Operation-ID` like every other command.
 */
export async function recordIssueRead(
  input: { issueId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueRead> {
  const command: MarkReadCommandWire = { thread_id: input.issueId }
  const result = await transport.request<ReadProjectionWire, MarkReadCommandWire>({
    method: 'POST',
    path: '/me/reads',
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const read = requireRecord(result.data)
  if (read.thread_id !== input.issueId
    || typeof read.last_read_at !== 'string'
    || typeof read.mentions_cleared !== 'number') invalidResponse()
  return {
    threadId: read.thread_id,
    lastReadAt: read.last_read_at,
    mentionsCleared: read.mentions_cleared,
  }
}

function requireMessage(value: unknown, issueId: string): IssueMessageWire {
  const message = requireRecord(value)
  if (message.thread_id !== issueId || typeof message.id !== 'string'
    || (message.activity !== null && message.message_type !== 'system')) invalidResponse()
  if (!('activity' in message)) invalidResponse()
  requireActivity(message.activity)
  return value as IssueMessageWire
}

export async function addCollaborationMessage(
  input: {
    issueId: string
    body: string
    /** The people the text names, each once (contract §4.5). */
    mentions?: readonly string[]
    operationId: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueMessageWire> {
  const result = await transport.request<IssueMessageWire, components['schemas']['CreateMessageCommand']>({
    method: 'POST',
    path: issuePath(input.issueId, '/comments'),
    body: {
      body: input.body,
      ...(input.mentions?.length ? { mentions: [...input.mentions] } : {}),
    },
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireMessage(result.data, input.issueId)
}

/**
 * Its author's new text (`PATCH /issues/{id}/comments/{comment_id}`): anyone
 * else is refused 403 `comment_edit_forbidden`. `mentions` is the WHOLE list
 * the text now names, so a name added by the edit gets a row and a removed
 * name's unopened row goes (R122, R174, R248). The answer is the comment,
 * with `edited_at` stamped when the text changed.
 */
export async function editCollaborationComment(
  input: {
    issueId: string
    commentId: string
    body: string
    mentions?: readonly string[]
    expectedVersion: string
    operationId: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<IssueMessageWire> {
  const command: EditCommentCommandWire = {
    body: input.body,
    expected_version: input.expectedVersion,
    ...(input.mentions ? { mentions: [...input.mentions] } : {}),
  }
  const result = await transport.request<IssueMessageWire, EditCommentCommandWire>({
    method: 'PATCH',
    path: issuePath(input.issueId, `/comments/${encodeURIComponent(input.commentId)}`),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const message = requireMessage(result.data, input.issueId)
  if (message.id !== input.commentId) invalidResponse()
  return message
}

/**
 * Its author's delete (`DELETE /issues/{id}/comments/{comment_id}`): anyone
 * else is refused 403 `comment_delete_forbidden`. The route takes no body and
 * answers a receipt; the comment's mentions and attachments go with it.
 * `keepalive` lets it outlive a reload or a close that comes right after it.
 */
export async function deleteCollaborationComment(
  input: { issueId: string; commentId: string; operationId: string; signal?: AbortSignal; keepalive?: boolean },
  transport: CommandTransport = defaultTransport(),
): Promise<OperationReceiptWire> {
  const result = await transport.request<OperationReceiptWire>({
    method: 'DELETE',
    path: issuePath(input.issueId, `/comments/${encodeURIComponent(input.commentId)}`),
    operationId: input.operationId,
    signal: input.signal,
    ...(input.keepalive ? { keepalive: true } : {}),
  })
  if (!result.ok) throw runtimeFailure(result)
  const receipt = requireRecord(result.data)
  if (receipt.thread_id !== input.issueId || receipt.operation_id !== input.operationId) {
    invalidResponse()
  }
  return result.data
}

export async function saveCollaborationMarkup(
  input: {
    issueId: string
    operationId: string
    command: MarkupCommandWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<AnnotationProjectionWire> {
  const result = await transport.request<AnnotationProjectionWire, MarkupCommandWire>({
    method: 'PUT',
    path: issuePath(input.issueId, '/markup'),
    body: input.command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const annotation = requireRecord(result.data)
  if (annotation.thread_id !== input.issueId || annotation.shape !== 'freehand') invalidResponse()
  return result.data
}

export async function deleteCollaborationMarkup(
  input: {
    issueId: string
    expectedGeometry: Record<string, unknown>
    operationId: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const result = await transport.request<OperationReceiptWire, { expected_geometry: Record<string, unknown> }>({
    method: 'DELETE',
    path: issuePath(input.issueId, '/markup'),
    body: { expected_geometry: input.expectedGeometry },
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const receipt = requireRecord(result.data)
  if (receipt.thread_id !== input.issueId || receipt.operation_id !== input.operationId) {
    invalidResponse()
  }
}

function taskPath(taskId: string, rest = '') {
  return `/tasks/${encodeURIComponent(taskId)}${rest}`
}

/**
 * The answer of every task command and of the Issue read's `tasks[]`: the
 * five keys the app reads before anything else, so a wrong shape is refused
 * here rather than drawn.
 */
function requireTask(value: unknown, expectedTaskId?: string): TaskProjectionWire {
  const task = requireRecord(value)
  if (typeof task.id !== 'string'
    || typeof task.thread_id !== 'string'
    || typeof task.title !== 'string'
    || (task.type !== 'investigate' && task.type !== 'change' && task.type !== 'verify')
    || (task.state !== 'open' && task.state !== 'completed' && task.state !== 'scrapped')
    || (expectedTaskId && task.id !== expectedTaskId)) invalidResponse()
  return value as TaskProjectionWire
}

/**
 * A new task on an Issue (`POST /issues/{id}/tasks`). The fields are the keys
 * a person writes, of the task's own type; a Verify's result and an
 * Investigate's `previous_finding` are the server's alone (contract §4.5).
 * **Refused:** 409 `issue_closed`, 409 `thread_archived`, 422 on an owner
 * outside the org or an Issue on no revision.
 */
export async function createIssueTask(
  input: {
    issueId: string
    operationId: string
    command: NewTaskWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<TaskProjectionWire> {
  const result = await transport.request<TaskProjectionWire, NewTaskWire>({
    method: 'POST',
    path: issuePath(input.issueId, '/tasks'),
    body: input.command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const task = requireTask(result.data)
  if (task.thread_id !== input.issueId) invalidResponse()
  return task
}

/**
 * An open task's change (`PATCH /tasks/{id}`): a key sent null is cleared, a
 * key left out is kept, and the type never changes. Only an open task
 * changes; anything else is 409 `task_not_open`.
 */
export async function updateCollaborationTask(
  input: {
    taskId: string
    operationId: string
    command: UpdateTaskCommandWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<TaskProjectionWire> {
  const result = await transport.request<TaskProjectionWire, UpdateTaskCommandWire>({
    method: 'PATCH',
    path: taskPath(input.taskId),
    body: input.command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireTask(result.data, input.taskId)
}

/**
 * The end of the work (`POST /tasks/{id}/complete`). A Verify carries its
 * result, its value and, on a pass with conditions, the conditions; an
 * Investigate may carry its finding; a Change carries nothing.
 */
export async function completeCollaborationTask(
  input: {
    taskId: string
    operationId: string
    command?: CompleteTaskCommandWire
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<TaskProjectionWire> {
  const result = await transport.request<TaskProjectionWire, CompleteTaskCommandWire>({
    method: 'POST',
    path: taskPath(input.taskId, '/complete'),
    body: input.command ?? {},
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireTask(result.data, input.taskId)
}

/** The honest end of work nobody will do (`POST /tasks/{id}/scrap`): no body. */
export async function scrapCollaborationTask(
  input: { taskId: string; operationId: string; signal?: AbortSignal },
  transport: CommandTransport = defaultTransport(),
): Promise<TaskProjectionWire> {
  const result = await transport.request<TaskProjectionWire>({
    method: 'POST',
    path: taskPath(input.taskId, '/scrap'),
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireTask(result.data, input.taskId)
}

/**
 * A task opens again (`POST /tasks/{id}/reopen`): a Verify's result, value
 * and conditions clear and an Investigate's finding moves to
 * `previous_finding`. `owner_id` travels only when the old owner has left the
 * org, which the 422 asks for (R172).
 */
export async function reopenCollaborationTask(
  input: {
    taskId: string
    ownerId?: string | null
    operationId: string
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<TaskProjectionWire> {
  const command: ReopenTaskCommandWire = input.ownerId ? { owner_id: input.ownerId } : {}
  const result = await transport.request<TaskProjectionWire, ReopenTaskCommandWire>({
    method: 'POST',
    path: taskPath(input.taskId, '/reopen'),
    body: command,
    operationId: input.operationId,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireTask(result.data, input.taskId)
}

function requireRevisionSummary(value: unknown): RevisionSummary {
  const summary = requireRecord(value)
  if (typeof summary.part_id !== 'string' || typeof summary.release_node_id !== 'string') {
    invalidResponse()
  }
  if (typeof summary.open_issue_count !== 'number'
    || !Number.isInteger(summary.open_issue_count)
    || summary.open_issue_count < 0) {
    invalidResponse()
  }
  const counts = requireRecord(summary.priority_counts)
  if (typeof counts.critical !== 'number'
    || typeof counts.major !== 'number'
    || typeof counts.minor !== 'number') {
    invalidResponse()
  }
  let lastEdit: RevisionSummaryLastEdit | null = null
  if (summary.last_edit != null) {
    const edit = requireRecord(summary.last_edit)
    if (typeof edit.at !== 'string') invalidResponse()
    let editor: RevisionSummaryEditor | null = null
    if (edit.by != null) {
      const by = requireRecord(edit.by)
      if (typeof by.display_name !== 'string' || by.display_name.length === 0) {
        invalidResponse()
      }
      editor = {
        userId: typeof by.user_id === 'string' ? by.user_id : null,
        displayName: by.display_name,
      }
    }
    lastEdit = { at: edit.at, by: editor }
  }
  return {
    partId: summary.part_id,
    releaseNodeId: summary.release_node_id,
    checkinId: typeof summary.checkin_id === 'string' ? summary.checkin_id : null,
    openIssueCount: summary.open_issue_count,
    priorityCounts: {
      critical: counts.critical,
      major: counts.major,
      minor: counts.minor,
    },
    lastEdit,
  }
}

/**
 * Read-only batched revision summaries for exact saved-revision targets
 * (POST /v1/projects/{project_id}/collaboration/revision-summaries). No
 * operation id and no receipts: the endpoint is a structured read. The
 * canonicalization, dedup, and 100-target chunking live in the consuming
 * feature; this function submits exactly what it is given.
 */
export async function fetchRevisionSummaries(
  input: {
    projectId: string
    targets: readonly RevisionSummaryTargetInput[]
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<RevisionSummary[]> {
  const body: RevisionSummariesRequestWire = {
    targets: input.targets.map((target) => ({
      part_id: target.partId,
      release_node_id: target.releaseNodeId,
    })),
  }
  const result = await transport.request<RevisionSummariesResponseWire, RevisionSummariesRequestWire>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/collaboration/revision-summaries`,
    body,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const response = requireRecord(result.data)
  if (!Array.isArray(response.summaries)) invalidResponse()
  return response.summaries.map(requireRevisionSummary)
}
