import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import {
  readDraftFile,
  readKeptFile,
  readLineMoved,
  readStillOpen,
  type DraftFile,
  type DraftKeptFile,
  type DraftLineMoved,
  type DraftStillOpen,
} from '@/features/drafts'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The up-rev routes (contract §4.4): the send, the three answers to an ask
 * and the request read. Each reply is checked field by field at run time and
 * a reply that does not match is refused rather than guessed at; each mapping
 * reads the generated projection, so a field the served schema renames or
 * retypes fails the build. A refusal keeps the envelope's details, which the
 * windows word (`already_pending`, `stale_target`, `ask_ended`).
 */

type Wire = components['schemas']

export type UprevState = 'pending' | 'approved' | 'sent_back' | 'withdrawn'

/** One person asked (`UprevApproverProjection`), listed by name. */
export interface UprevApprover {
  userId: string
  name: string | null
  answer: 'approved' | 'sent_back' | null
  answeredAt: string | null
  /** A send back's words. */
  answerNote: string | null
}

/** An ask as every command answers it (`UprevRequestProjection`). */
export interface UprevRequest {
  id: string
  partId: string
  projectId: string
  draftId: string
  state: UprevState
  note: string
  sentBy: string
  sentByName: string | null
  sentAt: string
  closedBy: string | null
  closedByName: string | null
  closedAt: string | null
  fromRevision: number
  /** The number at send while the ask waits; the number it took once approved. */
  targetRevisionNumber: number
  releasedNodeId: string | null
  /** The send back's Blocker. */
  blockerThreadId: string | null
  approvers: UprevApprover[]
}

/** A Blocker raised on the from-revision after the first approval (R80). */
export interface UprevRaisedSince {
  threadId: string
  title: string
  author: string | null
  authorName: string | null
  raisedAt: string
}

/** `GET /uprev-requests/{id}` (`UprevRequestReadProjection`): the ask with what its windows read back. */
export interface UprevRequestRead extends UprevRequest {
  stillOpen: DraftStillOpen
  files: DraftFile[]
  keptModel: DraftKeptFile | null
  keptDrawing: DraftKeptFile | null
  /** Null once the ask has ended. */
  lineMoved: DraftLineMoved | null
  raisedSince: UprevRaisedSince[]
}

export interface UprevCommandIdentity {
  operationId: string
  idempotencyKey: string
}

export class UprevRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'
  /** The envelope's details, as the transport read them. */
  readonly details: unknown

  constructor(
    message: string,
    code: string,
    status: number | null = null,
    certainty: 'definite' | 'uncertain' = 'definite',
    details: unknown = null,
  ) {
    super(message)
    this.name = 'UprevRuntimeError'
    this.code = code
    this.status = status
    this.certainty = certainty
    this.details = details
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function failure(result: TransportFailure): UprevRuntimeError {
  return new UprevRuntimeError(result.message, result.code, result.status, result.certainty, result.details)
}

function invalidResponse(): never {
  throw new UprevRuntimeError('The up-rev service returned an unexpected result.', 'invalid_response')
}

/** A command keeps one identity across its retries, so a retry is the same command. */
export function newUprevCommandIdentity(): UprevCommandIdentity {
  const operationId = crypto.randomUUID()
  return { operationId, idempotencyKey: operationId }
}

/** A command whose answer never came back may have landed: it is sent again as it was. */
export function uprevAnswerLost(error: unknown): boolean {
  return error instanceof UprevRuntimeError && error.certainty === 'uncertain'
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function string(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function whole(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum
}

function state(value: unknown): value is UprevState {
  return value === 'pending' || value === 'approved' || value === 'sent_back' || value === 'withdrawn'
}

function approver(value: unknown): UprevApprover {
  if (!record(value)
    || !string(value.user_id)
    || !nullableString(value.name)
    || (value.answer !== null && value.answer !== 'approved' && value.answer !== 'sent_back')
    || !nullableString(value.answered_at)
    || !nullableString(value.answer_note)) invalidResponse()
  const wire = value as Wire['UprevApproverProjection']
  return {
    userId: wire.user_id,
    name: wire.name,
    answer: wire.answer,
    answeredAt: wire.answered_at,
    answerNote: wire.answer_note,
  }
}

function uprevRequest(value: unknown): UprevRequest {
  if (!record(value)
    || !string(value.id)
    || !string(value.part_id)
    || !string(value.project_id)
    || !string(value.draft_id)
    || !state(value.state)
    || typeof value.note !== 'string'
    || !string(value.sent_by)
    || !nullableString(value.sent_by_name)
    || !string(value.sent_at)
    || !nullableString(value.closed_by)
    || !nullableString(value.closed_by_name)
    || !nullableString(value.closed_at)
    || !whole(value.from_revision, 1)
    || !whole(value.target_revision_number, 2)
    || !nullableString(value.released_node_id)
    || !nullableString(value.blocker_thread_id)
    || !Array.isArray(value.approvers)) invalidResponse()
  const wire = value as Wire['UprevRequestProjection']
  return {
    id: wire.id,
    partId: wire.part_id,
    projectId: wire.project_id,
    draftId: wire.draft_id,
    state: wire.state,
    note: wire.note,
    sentBy: wire.sent_by,
    sentByName: wire.sent_by_name,
    sentAt: wire.sent_at,
    closedBy: wire.closed_by,
    closedByName: wire.closed_by_name,
    closedAt: wire.closed_at,
    fromRevision: wire.from_revision,
    targetRevisionNumber: wire.target_revision_number,
    releasedNodeId: wire.released_node_id,
    blockerThreadId: wire.blocker_thread_id,
    approvers: wire.approvers.map(approver),
  }
}

function raisedSince(value: unknown): UprevRaisedSince {
  if (!record(value)
    || !string(value.thread_id)
    || typeof value.title !== 'string'
    || !nullableString(value.author)
    || !nullableString(value.author_name)
    || !string(value.raised_at)) invalidResponse()
  const wire = value as Wire['RaisedSinceProjection']
  return {
    threadId: wire.thread_id,
    title: wire.title,
    author: wire.author,
    authorName: wire.author_name,
    raisedAt: wire.raised_at,
  }
}

function uprevRequestRead(value: unknown): UprevRequestRead {
  const ask = uprevRequest(value)
  const fields = value as Record<string, unknown>
  if (!Array.isArray(fields.files)
    || !('inherited_model' in fields)
    || !('inherited_drawing' in fields)
    || !('line_moved' in fields)
    || !Array.isArray(fields.raised_since)) invalidResponse()
  const wire = value as Wire['UprevRequestReadProjection']
  // The drafts client reads the shapes the two reads share; a row it refuses
  // is this read's invalid response, in this client's own error.
  try {
    return {
      ...ask,
      stillOpen: readStillOpen(wire.still_open),
      files: wire.files.map(readDraftFile),
      keptModel: readKeptFile(wire.inherited_model),
      keptDrawing: readKeptFile(wire.inherited_drawing),
      lineMoved: readLineMoved(wire.line_moved),
      raisedSince: wire.raised_since.map(raisedSince),
    }
  } catch (error) {
    if (error instanceof UprevRuntimeError) throw error
    return invalidResponse()
  }
}

/** One ask with its read-back, in every state (judged by `files.read`). */
export async function fetchUprevRequestRuntime(
  requestId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<UprevRequestRead> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/uprev-requests/${encodeURIComponent(requestId)}`,
    signal,
  })
  if (!result.ok) throw failure(result)
  return uprevRequestRead(result.data)
}

/**
 * Sends a draft for approval (R42 to R45, R151): the note, the people asked
 * (an empty list releases at once) and the number the window showed, which a
 * moved line refuses once with `stale_target`.
 */
export async function sendDraftRuntime(
  input: {
    draftId: string
    note: string
    approverIds: readonly string[]
    toRevision: number
    identity: UprevCommandIdentity
  },
  transport: CommandTransport = defaultTransport(),
): Promise<UprevRequest> {
  const body: Wire['SendDraftCommand'] = {
    note: input.note,
    approver_ids: [...input.approverIds],
    to_revision: input.toRevision,
  }
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/drafts/${encodeURIComponent(input.draftId)}/send`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return uprevRequest(result.data)
}

/** A named approver's approval; the last one releases (R24, R43). */
export async function approveUprevRuntime(
  input: { requestId: string; identity: UprevCommandIdentity },
  transport: CommandTransport = defaultTransport(),
): Promise<UprevRequest> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/uprev-requests/${encodeURIComponent(input.requestId)}/approve`,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return uprevRequest(result.data)
}

/** A named approver's send back with the line typed in "What has to change?" (R36, R47). */
export async function sendBackUprevRuntime(
  input: { requestId: string; note: string; severity: Wire['SendBackCommand']['severity']; identity: UprevCommandIdentity },
  transport: CommandTransport = defaultTransport(),
): Promise<UprevRequest> {
  const body: Wire['SendBackCommand'] = { note: input.note, severity: input.severity }
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/uprev-requests/${encodeURIComponent(input.requestId)}/send-back`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return uprevRequest(result.data)
}

/** Anyone in the org withdraws a waiting ask; the draft is open again (R10, R79, R113). */
export async function withdrawUprevRuntime(
  input: { requestId: string; identity: UprevCommandIdentity },
  transport: CommandTransport = defaultTransport(),
): Promise<UprevRequest> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/uprev-requests/${encodeURIComponent(input.requestId)}/withdraw`,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return uprevRequest(result.data)
}

// The refusals' details (contract §6, 19 Sep). Each reader answers null for
// another code or a shape it does not know, so a window falls back to its
// retry line rather than guessing.

function detailsOf(error: unknown, codes: readonly string[]): Record<string, unknown> | null {
  if (!(error instanceof UprevRuntimeError) || !codes.includes(error.code)) return null
  return record(error.details) ? error.details : null
}

/** `already_pending`: who sent the ask already waiting on this draft. */
export interface UprevAlreadyPending {
  sentByName: string | null
}

export function alreadyPendingDetails(error: unknown): UprevAlreadyPending | null {
  if (!(error instanceof UprevRuntimeError) || error.code !== 'already_pending') return null
  // Always four keys, nulls when the waiting ask cannot be read (20-uprev G2);
  // the window names the sender.
  const details = record(error.details) ? error.details : {}
  const name = details.sent_by_name
  return { sentByName: typeof name === 'string' && name.length > 0 ? name : null }
}

/** `stale_target`: the line moved since the window opened; the pair to show now. */
export interface UprevStaleTarget {
  fromRevision: number
  toRevision: number
  lineMoved: DraftLineMoved | null
}

export function staleTargetDetails(error: unknown): UprevStaleTarget | null {
  const details = detailsOf(error, ['stale_target'])
  if (!details || !whole(details.from_revision, 1) || !whole(details.to_revision, 2)) return null
  try {
    return {
      fromRevision: details.from_revision,
      toRevision: details.to_revision,
      lineMoved: readLineMoved(details.line_moved ?? null),
    }
  } catch {
    return { fromRevision: details.from_revision, toRevision: details.to_revision, lineMoved: null }
  }
}

/** `ask_ended` and `already_released`: how the ask ended, for the window's one sentence. */
export interface UprevAskEnded {
  state: UprevState | null
  closedBy: string | null
  closedByName: string | null
  closedAt: string | null
  releasedRevision: number | null
}

export function askEndedDetails(error: unknown): UprevAskEnded | null {
  if (!(error instanceof UprevRuntimeError)
    || (error.code !== 'ask_ended' && error.code !== 'already_released')) return null
  const details = record(error.details) ? error.details : {}
  const text = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : null)
  return {
    state: state(details.state) ? details.state : error.code === 'already_released' ? 'approved' : null,
    closedBy: text(details.closed_by),
    closedByName: text(details.closed_by_name),
    closedAt: text(details.closed_at),
    releasedRevision: whole(details.released_revision, 1) ? details.released_revision : null,
  }
}
