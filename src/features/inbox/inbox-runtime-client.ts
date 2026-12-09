import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type {
  InboxActor,
  InboxFilter,
  InboxIssue,
  InboxItem,
  InboxItemKind,
  InboxItemState,
  InboxPage,
  InboxProject,
  InboxReadAll,
  InboxReadAllProgress,
} from './types'

/**
 * The Inbox's reads and commands under the caller's own routes (OpenSpec
 * activity-inbox D6).
 * Every reply is checked field by field at run time and one that does not
 * match is refused rather than guessed at; the mapping reads the generated
 * schema, so a field the served contract renames or retypes fails the build.
 *
 * Each command mints its operation id once, sent as both `X-Operation-ID`
 * and `Idempotency-Key` (the Queue's mention clear does the same); a caller
 * that retries a read or unread passes the id it minted, so the retry is the
 * same operation.
 *
 * Every read and command names the organization it belongs to, so the
 * transport refuses one that would go out under another
 * (`organization_context_conflict`, with no status) rather than reading or
 * changing that organization's Inbox: a mark-all-read's later round, or a
 * read's resend, after the person switched.
 */

type Wire = components['schemas']

export class InboxRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  /** The envelope's details, as the transport read them. */
  readonly details: unknown
  /** A command may have reached the server even though no answer arrived. */
  readonly certainty: TransportFailure['certainty']
  /**
   * A mark-all-read whose later round failed: what the rounds before it
   * committed. Null for every other failure, a first round's included.
   */
  readonly partial: InboxReadAllProgress | null

  constructor(
    message: string,
    code: string,
    status: number | null = null,
    details: unknown = null,
    certainty: TransportFailure['certainty'] = 'definite',
    partial: InboxReadAllProgress | null = null,
  ) {
    super(message)
    this.name = 'InboxRuntimeError'
    this.code = code
    this.status = status
    this.details = details
    this.certainty = certainty
    this.partial = partial
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function failure(result: TransportFailure): InboxRuntimeError {
  return new InboxRuntimeError(
    result.message,
    result.code,
    result.status,
    result.details,
    result.certainty,
  )
}

/** Names the organization a request belongs to; the transport checks it against the active one. */
function organizationHeaders(organizationId: string) {
  return { 'X-Kyumi-Organization-Id': organizationId }
}

function invalidResponse(): never {
  throw new InboxRuntimeError('The inbox service returned an unexpected result.', 'invalid_response')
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

/** The page reads 50 items a page, which is the served default. */
const PAGE_LIMIT = 50

/**
 * Every kind the app knows how to word. A kind the server adds is refused
 * here until the app learns it; the mapping below fails the build first when
 * the generated schema gains one.
 */
const KINDS: Record<InboxItemKind, true> = {
  mentioned: true,
  task_assigned: true,
  commented: true,
  closed: true,
  reopened: true,
  raised: true,
}

function isKind(value: unknown): value is InboxItemKind {
  return typeof value === 'string' && Object.hasOwn(KINDS, value)
}

function actor(value: unknown): InboxActor {
  if (!record(value)) invalidResponse()
  if (value.kind !== 'member' && value.kind !== 'visitor') invalidResponse()
  if (!nullableText(value.user_id) || !nullableText(value.name)) invalidResponse()
  const wire = value as Wire['InboxActorV1']
  return { kind: wire.kind, userId: wire.user_id, name: wire.name }
}

function project(value: unknown): InboxProject {
  if (!record(value)) invalidResponse()
  if (!text(value.id) || !nullableText(value.name)) invalidResponse()
  const wire = value as Wire['InboxProjectV1']
  return { id: wire.id, name: wire.name }
}

function issue(value: unknown): InboxIssue {
  if (!record(value)) invalidResponse()
  if (!text(value.id) || !text(value.title)) invalidResponse()
  if (!nullableText(value.part_id) || !nullableText(value.part_name)) invalidResponse()
  if (value.revision_number !== null && !whole(value.revision_number, 0)) invalidResponse()
  const wire = value as Wire['InboxIssueV1']
  return {
    id: wire.id,
    title: wire.title,
    partId: wire.part_id,
    partName: wire.part_name,
    revisionNumber: wire.revision_number,
  }
}

function item(value: unknown): InboxItem {
  if (!record(value)) invalidResponse()
  if (!text(value.id) || !text(value.created_at)) invalidResponse()
  if (!isKind(value.kind)) invalidResponse()
  if (typeof value.read !== 'boolean') invalidResponse()
  if (!nullableText(value.excerpt) || !nullableText(value.mention_id)) invalidResponse()
  const who = actor(value.actor)
  const where = project(value.project)
  const what = issue(value.issue)
  const wire = value as Wire['InboxItemV1']
  return {
    id: wire.id,
    kind: wire.kind,
    createdAt: wire.created_at,
    read: wire.read,
    actor: who,
    project: where,
    issue: what,
    excerpt: wire.excerpt,
    mentionId: wire.mention_id,
  }
}

/**
 * One page of the caller's items in the active organization, newest first,
 * with the unread count read in the same snapshot. The first page has no
 * cursor; the next one passes the last page's `nextCursor` with the same
 * filter. A cursor the server refuses comes back as 422 `validation_error`,
 * and the list starts again from the top. Only the `limit` 0 badge read may
 * answer `items` null, so a page without them is refused.
 */
export async function fetchInboxPageRuntime(
  organizationId: string,
  filter: InboxFilter,
  cursor: string | null,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<InboxPage> {
  const query = new URLSearchParams({ filter, limit: String(PAGE_LIMIT) })
  if (cursor !== null) query.set('cursor', cursor)
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/me/inbox?${query.toString()}`,
    headers: organizationHeaders(organizationId),
    signal,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || !whole(value.unread_count, 0)) invalidResponse()
  if (!Array.isArray(value.items) || !nullableText(value.next_cursor)) invalidResponse()
  const wire = value as Wire['InboxPageV1']
  return {
    unreadCount: wire.unread_count,
    items: value.items.map((served) => item(served)),
    nextCursor: wire.next_cursor,
  }
}

/**
 * The badge's read: `limit` 0 answers the unread count alone, with `items`
 * and `next_cursor` null.
 */
export async function fetchInboxCountRuntime(
  organizationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<number> {
  const query = new URLSearchParams({ limit: '0' })
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/me/inbox?${query.toString()}`,
    headers: organizationHeaders(organizationId),
    signal,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || !whole(value.unread_count, 0)) invalidResponse()
  const wire = value as Wire['InboxPageV1']
  return wire.unread_count
}

/**
 * Marks one of the caller's items read or unread; a `mentioned` item's
 * mention clears or shows again with it. Doing it twice changes nothing.
 * Anyone else's item, or one on an Issue the caller can no longer read, is
 * 404. `keepalive` lets the read outlive the navigation an item's opening
 * starts. Answers the item's state and the unread count after it.
 */
export async function setInboxItemReadRuntime(
  organizationId: string,
  itemId: string,
  read: boolean,
  options: { keepalive?: boolean; operationId?: string } = {},
  transport: CommandTransport = defaultTransport(),
): Promise<InboxItemState> {
  const operationId = options.operationId ?? crypto.randomUUID()
  const id = encodeURIComponent(itemId)
  const result = await transport.request<unknown>({
    method: 'POST',
    path: read ? `/me/inbox/${id}/read` : `/me/inbox/${id}/unread`,
    headers: organizationHeaders(organizationId),
    operationId,
    idempotencyKey: operationId,
    ...(options.keepalive ? { keepalive: true } : {}),
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || value.id !== itemId || value.read !== read) invalidResponse()
  if (!whole(value.unread_count, 0)) invalidResponse()
  const wire = value as Wire['InboxItemStateV1']
  return { id: wire.id, read: wire.read, unreadCount: wire.unread_count }
}

/**
 * The most rounds one mark-all-read sends. The server reads up to 100 Issues
 * a round, so this stops a run that never finishes, well past any real
 * Inbox; the answer then says `more`, and the list's next read shows what is
 * left.
 */
const READ_ALL_ROUNDS = 50

async function readAllRound(
  organizationId: string,
  throughId: string,
  signal: AbortSignal | undefined,
  transport: CommandTransport,
): Promise<InboxReadAll> {
  const operationId = crypto.randomUUID()
  const command: Wire['InboxReadAllCommand'] = { through_id: throughId }
  const result = await transport.request<unknown>({
    method: 'POST',
    path: '/me/inbox/read-all',
    headers: organizationHeaders(organizationId),
    body: command,
    operationId,
    idempotencyKey: operationId,
    signal,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value) || !whole(value.marked, 0) || !whole(value.unread_count, 0)) invalidResponse()
  if (typeof value.more !== 'boolean') invalidResponse()
  const wire = value as Wire['InboxReadAllV1']
  return { marked: wire.marked, unreadCount: wire.unread_count, more: wire.more }
}

/**
 * Marks read every unread item up to `throughId`, the newest item the person
 * was shown, so one that arrives meanwhile stays unread. The server reads a
 * bounded number of Issues a round and answers `more` while some are left,
 * so this sends the command again, each round a new operation, until `more`
 * is false, and only then answers: the items read across every round and the
 * unread count after the last. It answers `more` true only when it stopped at
 * its round cap.
 *
 * A round that fails rejects with its own code, status and certainty, the
 * caller's cancel included (`request_cancelled`), and nothing is sent after
 * it. A `throughId` the caller can no longer see (its Issue went, access to
 * its project went, or, after an earlier round read it, it is past the read
 * retention window) is 404 `resource_not_found`, in any round: read the list
 * again and retry with its newest item. Each round names `organizationId`, so
 * a round due after the person switched organization is refused before it is
 * sent (`organization_context_conflict`, status null), never answered 404 by
 * the other organization. Every round before a failing one has
 * committed, so a later round's failure carries what they did in `partial`;
 * a first round's carries null. With `certainty` uncertain the failing round
 * may have read more than `partial` says.
 */
export async function markAllInboxReadRuntime(
  organizationId: string,
  throughId: string,
  options: { signal?: AbortSignal } = {},
  transport: CommandTransport = defaultTransport(),
): Promise<InboxReadAll> {
  let answer = await readAllRound(organizationId, throughId, options.signal, transport)
  let marked = answer.marked
  for (let round = 2; answer.more && round <= READ_ALL_ROUNDS; round += 1) {
    try {
      answer = await readAllRound(organizationId, throughId, options.signal, transport)
    } catch (error) {
      if (!(error instanceof InboxRuntimeError)) throw error
      throw new InboxRuntimeError(
        error.message,
        error.code,
        error.status,
        error.details,
        error.certainty,
        { marked, unreadCount: answer.unreadCount },
      )
    }
    marked += answer.marked
  }
  return { marked, unreadCount: answer.unreadCount, more: answer.more }
}
