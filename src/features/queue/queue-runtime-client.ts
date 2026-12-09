import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The Queue read (contract §4.5). The reply is checked field by field at run
 * time and one that does not match is refused rather than guessed at; the
 * mapping reads the generated projection, so a field the served schema
 * renames or retypes fails the build.
 */

type Wire = components['schemas']

export class QueueRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  /** The envelope's details, as the transport read them. */
  readonly details: unknown

  constructor(
    message: string,
    code: string,
    status: number | null = null,
    details: unknown = null,
  ) {
    super(message)
    this.name = 'QueueRuntimeError'
    this.code = code
    this.status = status
    this.details = details
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function failure(result: TransportFailure): QueueRuntimeError {
  return new QueueRuntimeError(result.message, result.code, result.status, result.details)
}

function invalidResponse(): never {
  throw new QueueRuntimeError('The queue service returned an unexpected result.', 'invalid_response')
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function whole(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum
}

function text(value: unknown): value is string {
  return typeof value === 'string'
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

/**
 * The page's read, in the app's own casing. Mentions live in the Activity
 * Inbox: the Queue reads two tabs. For one release the backend still serves a
 * deprecated `mentions` tab, always empty, and a `mentions` count, always 0;
 * the read leaves both unread, so their going later changes nothing here.
 */
export type QueueTabKey = 'waiting_on_me' | 'i_asked_for'

export type QueuePerson = {
  userId: string | null
  name: string | null
  kind: 'member' | 'visitor'
}

/**
 * Every row is an ask. The served row's deprecated `thread_id`,
 * `thread_title` and `mention_id` (always null, removed in the next release)
 * are not read, so a row without them reads the same.
 */
export type QueueRow = {
  id: string
  kind: Wire['QueueRowV1']['kind']
  projectId: string
  projectName: string | null
  partId: string
  nodeName: string
  partNumber: string | null
  revisionNumber: number
  draftId: string | null
  requestId: string | null
  person: QueuePerson
  at: string
}

export type QueueTabPage = {
  rows: QueueRow[]
  nextCursor: string | null
}

export type QueueCounts = {
  waitingOnMe: number
  iAskedFor: number
}

export type Queue = {
  count: number
  counts: QueueCounts
  waitingOnMe: QueueTabPage
  iAskedFor: QueueTabPage
}

/** The page reads 50 rows a page, which is the served default (contract §4.5). */
const PAGE_LIMIT = 50

const ROW_KINDS: readonly string[] = [
  'approval_pending',
  'approver_waiting',
  'sent_back',
] satisfies readonly QueueRow['kind'][]

function person(value: unknown): QueuePerson {
  if (!record(value)) invalidResponse()
  if (!nullableText(value.user_id)) invalidResponse()
  if (!nullableText(value.name)) invalidResponse()
  if (value.kind !== 'member' && value.kind !== 'visitor') invalidResponse()
  const wire = value as Wire['QueuePersonV1']
  return { userId: wire.user_id, name: wire.name, kind: wire.kind }
}

function row(value: unknown): QueueRow {
  if (!record(value)) invalidResponse()
  if (!text(value.id) || !text(value.project_id) || !text(value.part_id)) invalidResponse()
  if (!text(value.node_name) || !text(value.at)) invalidResponse()
  if (typeof value.kind !== 'string' || !ROW_KINDS.includes(value.kind)) invalidResponse()
  if (!nullableText(value.project_name) || !nullableText(value.part_number)) invalidResponse()
  if (!nullableText(value.draft_id) || !nullableText(value.request_id)) invalidResponse()
  if (!whole(value.revision_number, 0)) invalidResponse()
  const who = person(value.person)
  const wire = value as Wire['QueueRowV1']
  return {
    id: wire.id,
    kind: wire.kind,
    projectId: wire.project_id,
    projectName: wire.project_name,
    partId: wire.part_id,
    nodeName: wire.node_name,
    partNumber: wire.part_number,
    revisionNumber: wire.revision_number,
    draftId: wire.draft_id,
    requestId: wire.request_id,
    person: who,
    at: wire.at,
  }
}

/** Rows arrive newest first (R19): the page keeps the served order. */
function tabPage(value: unknown): QueueTabPage {
  if (!record(value) || !Array.isArray(value.rows)) invalidResponse()
  if (!nullableText(value.next_cursor)) invalidResponse()
  const wire = value as Wire['QueueTabPageV1']
  return { rows: wire.rows.map((served) => row(served)), nextCursor: wire.next_cursor }
}

/** The two tabs' counts; a served `mentions` count is not read. */
function counts(value: unknown): QueueCounts {
  if (!record(value)) invalidResponse()
  if (!whole(value.waiting_on_me, 0) || !whole(value.i_asked_for, 0)) invalidResponse()
  const wire = value as Wire['QueueCountsV1']
  return {
    waitingOnMe: wire.waiting_on_me,
    iAskedFor: wire.i_asked_for,
  }
}

/**
 * The page's first read: both tabs' first pages and `counts`, which the
 * tabs' numbers come from (R57, R58). No `tab` is named, so both pages and
 * the counts have to be there; a served `mentions` tab is left unread,
 * whatever it holds, and so is its absence.
 */
export async function fetchQueueRuntime(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<Queue> {
  const result = await transport.request<unknown>({ method: 'GET', path: '/me/queue', signal })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || !whole(value.count, 0)) invalidResponse()
  if (value.counts === null) invalidResponse()
  return {
    count: value.count,
    counts: counts(value.counts),
    waitingOnMe: tabPage(value.waiting_on_me),
    iAskedFor: tabPage(value.i_asked_for),
  }
}

/**
 * One tab's next page, on the cursor the last page served. A cursor the
 * server refuses comes back as 422 `validation_error`, and the tab starts
 * again from the top (R19).
 */
export async function fetchQueueTabPageRuntime(
  tab: QueueTabKey,
  cursor: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<QueueTabPage> {
  const query = new URLSearchParams({ tab, cursor, limit: String(PAGE_LIMIT) })
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/me/queue?${query.toString()}`,
    signal,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || !whole(value.count, 0)) invalidResponse()
  return tabPage(value[tab])
}

/** An ask as the press reads it; `gone` is a 404 (R145). */
type QueueAskState = 'pending' | 'approved' | 'sent_back' | 'withdrawn' | 'gone'

const ASK_STATES = ['pending', 'approved', 'sent_back', 'withdrawn']

/**
 * The state of the ask a row stands for (`GET /uprev-requests/{id}`). The
 * Queue reads only what it presses on: an ask that is no longer pending, or
 * one that is not there, takes its row away (R145).
 */
export async function fetchQueueAskStateRuntime(
  requestId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<QueueAskState> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/uprev-requests/${encodeURIComponent(requestId)}`,
    signal,
  })
  if (!result.ok) {
    if (result.status === 404) return 'gone'
    throw failure(result)
  }
  const value = result.data
  if (!record(value) || typeof value.state !== 'string' || !ASK_STATES.includes(value.state)) {
    invalidResponse()
  }
  const wire = value as Wire['UprevRequestReadProjection']
  return wire.state
}

/**
 * The ask a Sent back row stands for, read off its draft
 * (`GET /drafts/{id}`): a draft that is gone, or one sent back no longer,
 * takes the row away (R145).
 */
export async function fetchQueueDraftSentBackRuntime(
  draftId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<{ sentBackRequestId: string | null } | 'gone'> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/drafts/${encodeURIComponent(draftId)}`,
    signal,
  })
  if (!result.ok) {
    if (result.status === 404) return 'gone'
    throw failure(result)
  }
  const value = result.data
  if (!record(value) || !nullableText(value.sent_back_request_id)) invalidResponse()
  const wire = value as Wire['DraftProjection']
  return { sentBackRequestId: wire.sent_back_request_id }
}

/**
 * The one command the Queue sends: a mention cleared as its Issue opens from
 * a link that carries `mention=` (R171), which links written before the
 * Inbox still do. It reads the mention's Inbox item and leaves the Queue as
 * it was. Nothing waits on it and nothing is said if it fails.
 */
export async function clearQueueMentionRuntime(
  mentionId: string,
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/me/queue/mentions/${encodeURIComponent(mentionId)}/clear`,
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) throw failure(result)
}

/**
 * The badge's read: `limit` 0 answers `count` alone, with `counts` and every
 * tab null (R97, R242). The count is Waiting on me alone: mentions are the
 * Inbox's, and its own badge counts them.
 */
export async function fetchQueueCountRuntime(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<number> {
  const query = new URLSearchParams({ limit: '0' })
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/me/queue?${query.toString()}`,
    signal,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || !whole(value.count, 0)) invalidResponse()
  const wire = value as Wire['QueueProjectionV1']
  return wire.count
}
