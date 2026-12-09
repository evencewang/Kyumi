import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { draftPair } from '@/features/drafts'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type {
  MasterNodeTreeActivityEntry,
  MasterNodeTreeActivityFeed,
  MasterNodeTreeActivityFilter,
  MasterNodeTreeActivitySemantic,
  MasterNodeTreeActivitySubjectLink,
  MasterNodeTreeRegionStatus,
} from '../types'

/** The spec's empty (21-issues-tasks F0), one line for every filter. */
export const MASTER_NODE_TREE_ACTIVITY_EMPTY_COPY: Readonly<
  Record<MasterNodeTreeActivityFilter, string>
> = Object.freeze({
  all: 'Nothing yet',
  files: 'Nothing yet',
  threads: 'Nothing yet',
})

/** The empty's second line, under "Nothing yet". */
export const MASTER_NODE_TREE_ACTIVITY_EMPTY_LINE =
  'Issues, files and revisions on this rev land here as they happen.'

/** Rows per page: the spec's 14, then the read's cursor as the person scrolls. */
const MASTER_NODE_TREE_ACTIVITY_PAGE_SIZE = 14

/** A read that failed for any reason the contract does not name. */
export const MASTER_NODE_TREE_ACTIVITY_READ_FAILED = 'Couldn’t read the activity. Try again.'

export class RevisionActivityRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'RevisionActivityRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

// The read's two refusals (contract §6), each with its own line.
const REFUSAL_LINES: Readonly<Record<string, string>> = {
  resource_not_found: 'The node does not hold this revision.',
  permission_denied: 'Revision activity is unavailable.',
}

/** The one line a failed Activity read says beside its Retry. */
export function masterNodeTreeActivityFailureLine(error: unknown): string {
  const code = error instanceof RevisionActivityRuntimeError ? error.code : null
  return (code && REFUSAL_LINES[code]) || MASTER_NODE_TREE_ACTIVITY_READ_FAILED
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): RevisionActivityRuntimeError {
  return new RevisionActivityRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new RevisionActivityRuntimeError(
    'The activity service returned an unexpected result.',
    'invalid_response',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

/**
 * The name the line reads by. A line without one still reads: a person with
 * no name is "Someone", and a line with no person at all is the app itself,
 * "Kyumi". A blank name counts as no name, so every consumer keeps a string
 * it can shorten and take initials from.
 */
function actorName(name: string | null, userId: string | null): string {
  const given = name === null ? '' : name.trim()
  if (given.length > 0) return given
  return userId === null ? 'Kyumi' : 'Someone'
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value))
}

const ENTRY_KINDS = new Set(['revision', 'file', 'thread', 'uprev'])
const SUBJECT_TYPES = new Set(['thread', 'file'])

// The display fields each semantic variant owns, besides `type`: every
// variant the backend serves, so the decoder skips only a type it does not
// know yet (a busy revision never reads as empty).
const SEMANTIC_FIELDS: Readonly<Record<string, readonly string[]>> = {
  // Revision 1 made, with its check-in's note.
  revision_created: ['revision_label', 'note'],
  // A later revision released (R48); a release with no files too.
  revision_released: ['revision_label', 'note'],
  file_added: ['file_name'],
  file_replaced: ['previous_file_name', 'file_name'],
  file_deleted: ['file_name'],
  // A file taken off an open Revision 1; it stays in the project (10-drafts B6).
  file_removed: ['file_name'],
  thread_opened: ['thread_title'],
  thread_closed: ['thread_title', 'outcome'],
  thread_reopened: ['thread_title'],
  thread_commented: ['thread_title'],
  thread_archived: ['thread_title'],
  thread_restored: ['thread_title'],
  related_added: ['file_name'],
  related_removed: ['file_name'],
  // An up-rev withdrawn from this revision (R156); the draft's name, else "Draft 2 › 3".
  uprev_withdrawn: ['draft_label'],
}

/**
 * One semantic variant, read tolerantly (11-files fix, item 11): a known one
 * reads its own display fields and ignores any it gained, and a field that is
 * not a string reads as absent. A type the app does not know yet (a newer
 * server's) is kept as `other` with the subject's label, so a page of new
 * kinds never empties the region (G6a fix 1). Semantics never carry identity.
 */
function activitySemantic(
  value: unknown,
  subjectLabel: string | null,
): MasterNodeTreeActivitySemantic {
  const fields = isRecord(value) && typeof value.type === 'string' ? SEMANTIC_FIELDS[value.type] : undefined
  if (!isRecord(value) || !fields) return { type: 'other', subjectLabel }
  const display: Record<string, string | null> = {}
  for (const field of fields) {
    const text = value[field]
    display[field] = typeof text === 'string' ? text : null
  }
  const type = value.type as Exclude<MasterNodeTreeActivitySemantic['type'], 'other'>
  if (type === 'revision_created' || type === 'revision_released') {
    return { type, revisionLabel: display.revision_label, note: display.note }
  }
  if (type === 'file_added' || type === 'file_deleted' || type === 'file_removed'
    || type === 'related_added' || type === 'related_removed') {
    return { type, fileName: display.file_name }
  }
  if (type === 'file_replaced') {
    return { type, previousFileName: display.previous_file_name, fileName: display.file_name }
  }
  if (type === 'uprev_withdrawn') return { type, draftLabel: display.draft_label }
  if (type === 'thread_closed') {
    return { type, issueTitle: display.thread_title, outcome: display.outcome }
  }
  // thread_opened | thread_reopened | thread_commented | thread_archived | thread_restored
  return { type, issueTitle: display.thread_title }
}

/** One decoded feed entry: audit identity plus the readable subject, if any. */
export interface MasterNodeTreeRevisionActivityItem {
  id: string
  action: string
  kind: 'revision' | 'file' | 'thread' | 'uprev'
  partId: string
  releaseNodeId: string
  revisionNumber: number | null
  userId: string | null
  actorName: string
  createdAt: string
  subject: {
    type: 'thread' | 'file'
    id: string
    label: string
    fileVersionId: string | null
  } | null
  /** Authorized display semantics; independent of the navigation subject. */
  semantic: MasterNodeTreeActivitySemantic
  metadata: Readonly<Record<string, unknown>>
}

/** One set-based page of the exact Part/revision-filtered activity read. */
export interface MasterNodeTreeRevisionActivityPage {
  items: readonly MasterNodeTreeRevisionActivityItem[]
  nextCursor: string | null
}

/**
 * One feed entry, or null when it is not this revision's or not whole: it is
 * skipped, and the rest of the page still reads (item 11). A kind the app
 * does not know is drawn, not skipped (`other`).
 */
function activityItem(
  value: unknown,
  partId: string,
  revisionNumber: number,
): MasterNodeTreeRevisionActivityItem | null {
  if (!isRecord(value)
    || !isString(value.id)
    || !isString(value.action)
    || !ENTRY_KINDS.has(String(value.kind))
    || value.part_id !== partId
    || !isString(value.release_node_id)
    || !(value.revision_number === null || value.revision_number === revisionNumber)
    || !isNullableString(value.user_id)
    || !isNullableString(value.user_name)
    || !isNullableString(value.user_avatar_url)
    || !isTimestamp(value.created_at)
    || !isRecord(value.metadata)
    || !(value.subject === null || isRecord(value.subject))) return null
  const subject = value.subject
  // A subject the app cannot open is dropped; the line still reads.
  const decodedSubject = subject === null
    || !SUBJECT_TYPES.has(String(subject.type))
    || !isString(subject.id)
    || !isString(subject.label)
    || !isNullableString(subject.file_version_id)
    ? null
    : {
        type: subject.type as 'thread' | 'file',
        id: subject.id,
        label: subject.label,
        fileVersionId: subject.file_version_id,
      }
  // The display semantics stay separate from the navigation subject/link.
  const semantic = activitySemantic(value.semantic, decodedSubject?.label ?? null)
  return {
    id: value.id,
    action: value.action,
    kind: value.kind as MasterNodeTreeRevisionActivityItem['kind'],
    partId,
    releaseNodeId: value.release_node_id,
    revisionNumber: value.revision_number === null ? null : revisionNumber,
    userId: value.user_id,
    actorName: actorName(value.user_name, value.user_id),
    createdAt: value.created_at,
    subject: decodedSubject,
    semantic,
    metadata: value.metadata as Readonly<Record<string, unknown>>,
  }
}

/** Every revision activity read of one part. */
export function masterNodeTreePartActivityKeyPrefix(projectId: string, partId: string) {
  return ['activity', projectId, 'master-node-tree', 'revision-activity', partId] as const
}

/**
 * The exact query family for one Part/revision: every filter of the read
 * shares it, so an invalidation for the family refreshes each cached
 * filter, not just the visible one.
 */
export function masterNodeTreeRevisionActivityQueryFamily(
  projectId: string,
  partId: string,
  revisionNumber: number,
) {
  return [...masterNodeTreePartActivityKeyPrefix(projectId, partId), revisionNumber] as const
}

/** The exact one-read identity: Part + revision + filter. */
export function masterNodeTreeRevisionActivityQueryKey(
  projectId: string,
  partId: string,
  revisionNumber: number,
  filter: MasterNodeTreeActivityFilter,
) {
  return [...masterNodeTreeRevisionActivityQueryFamily(projectId, partId, revisionNumber), filter] as const
}

export interface FetchRevisionActivityInput {
  projectId: string
  partId: string
  revisionNumber: number
  filter: MasterNodeTreeActivityFilter
  /** Backend-internal paging; absent for the first page. */
  cursor?: string | null
  /** Rows per page; the region's 14 when absent. */
  limit?: number
  signal?: AbortSignal
}

export async function fetchRevisionActivityRuntime(
  input: FetchRevisionActivityInput,
  transport: CommandTransport = defaultTransport(),
): Promise<MasterNodeTreeRevisionActivityPage> {
  const query = new URLSearchParams({
    filter: input.filter,
    limit: String(input.limit ?? MASTER_NODE_TREE_ACTIVITY_PAGE_SIZE),
  })
  if (input.cursor) query.set('cursor', input.cursor)
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/parts/${encodeURIComponent(input.partId)}`
      + `/revisions/${input.revisionNumber}`
      + `/activity?${query.toString()}`,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data) || !Array.isArray(result.data.items)) invalidResponse()
  if (result.data.next_cursor !== undefined
    && result.data.next_cursor !== null
    && !isString(result.data.next_cursor)) invalidResponse()
  return {
    items: result.data.items.flatMap(
      (item) => activityItem(item, input.partId, input.revisionNumber) ?? [],
    ),
    nextCursor: result.data.next_cursor ?? null,
  }
}

/**
 * The Activity link policy (#62, 21 F12): every Issue line and the lines of
 * a file the revision still holds (added, replaced, Related added) resolve a
 * subject link. Revision lines, a file taken off or deleted, a Related
 * removal and the withdraw line stay inert, even when the backend can still
 * project a readable subject row.
 */
const LINKABLE_ACTIONS: ReadonlySet<string> = new Set([
  'thread_status_changed',
  'thread_message_created',
  'thread_archived',
  'thread_restored',
  'checkin_file_recorded',
  'checkin_file_replaced',
  'related_file_associated',
])

function subjectLink(
  item: MasterNodeTreeRevisionActivityItem,
  issueLinks: boolean,
): { link: MasterNodeTreeActivitySubjectLink | null; label: string | null } {
  // No subject ⇒ inert: revision-created, deleted-file, and redacted entries
  // present no link and leak no subject identity.
  if (!item.subject) return { link: null, label: null }
  if (!LINKABLE_ACTIONS.has(item.action)) return { link: null, label: null }
  const subject = item.subject
  if (subject.type === 'thread') {
    // An Issue opens only through the workspace's `openIssue`; without it
    // the line is plain text, never a dead link (21 F12).
    if (!issueLinks) return { link: null, label: null }
    return { link: { kind: 'thread', issueId: subject.id }, label: subject.label }
  }
  if (!subject.fileVersionId) return { link: null, label: null }
  return {
    link: { kind: 'file', fileId: subject.id, fileVersionId: subject.fileVersionId },
    label: subject.label,
  }
}

/**
 * Aggregates the ordered pages of the cursor-paged read into one page: the
 * entries flatten in arrival order and the newest cursor stays backend-
 * internal paging metadata.
 */
export function masterNodeTreeActivityPageFromPages(
  pages: readonly MasterNodeTreeRevisionActivityPage[],
): MasterNodeTreeRevisionActivityPage {
  if (pages.length === 0) return { items: [], nextCursor: null }
  return {
    items: pages.flatMap((page) => [...page.items]),
    nextCursor: pages[pages.length - 1]!.nextCursor,
  }
}

/** The headless feed model: entries with link intents and truthful status. */
export function masterNodeTreeActivityFeedFromPage(
  page: MasterNodeTreeRevisionActivityPage,
  filter: MasterNodeTreeActivityFilter,
  { issueLinks = false }: { issueLinks?: boolean } = {},
): MasterNodeTreeActivityFeed {
  const entries: MasterNodeTreeActivityEntry[] = page.items.map((item) => {
    const { link, label } = subjectLink(item, issueLinks)
    return {
      id: item.id,
      action: item.action,
      kind: item.kind,
      actorName: item.actorName,
      createdAt: item.createdAt,
      subjectLabel: label,
      link,
      // Display semantics ride along independently of the link policy.
      semantic: item.semantic,
    }
  })
  // Empty only once the last page is read: a page with nothing drawable and a
  // cursor reads on (G6a fix 1).
  const status: MasterNodeTreeRegionStatus = entries.length > 0 ? 'ready'
    : page.nextCursor ? 'pending'
      : 'empty'
  return {
    status,
    filter,
    entries,
    emptyCopy: MASTER_NODE_TREE_ACTIVITY_EMPTY_COPY[filter],
    reason: null,
    // Backend-internal paging metadata; never a visible counter.
    nextCursor: page.nextCursor,
  }
}

export function masterNodeTreeActivityUnavailableFeed(
  filter: MasterNodeTreeActivityFilter,
  reason: string,
): MasterNodeTreeActivityFeed {
  return {
    status: 'unavailable',
    filter,
    entries: [],
    emptyCopy: MASTER_NODE_TREE_ACTIVITY_EMPTY_COPY[filter],
    reason,
    nextCursor: null,
  }
}

export function masterNodeTreeActivityPendingFeed(
  filter: MasterNodeTreeActivityFilter,
): MasterNodeTreeActivityFeed {
  return {
    status: 'pending',
    filter,
    entries: [],
    emptyCopy: MASTER_NODE_TREE_ACTIVITY_EMPTY_COPY[filter],
    reason: null,
    nextCursor: null,
  }
}

/** One file row of a shown draft, as `GET /drafts/{id}` reads it. */
export interface MasterNodeTreeDraftActivityFile {
  id: string
  slot: 'model' | 'drawing' | 'related'
  fileId: string
  fileVersionId: string
  fileName: string
  addedAt: string
  addedBy: string
  addedByName?: string | null
}

/**
 * A draft's own file changes as Activity lines (R176): there is no draft
 * Activity route, so each of the draft's own files reads from the draft
 * read, by who added it and when, with the draft's tag as its meta so the
 * lines are told from the revision's. A model or drawing replaced the
 * from-revision's file of that slot when it held one (and names it when the
 * names differ); anything else was added. A file taken off a draft leaves no
 * row in that read, so it has no line.
 */
export function masterNodeTreeDraftFileActivity(
  draft: {
    files: readonly MasterNodeTreeDraftActivityFile[]
    fromRevision: number
    toRevision: number | null
  },
  fromRevisionFiles: { model: string | null; drawing: string | null },
): MasterNodeTreeActivityEntry[] {
  const tag = `Draft ${draftPair(draft)}`
  return draft.files.flatMap((file) => {
    if (!isTimestamp(file.addedAt)) return []
    const replaced = file.slot === 'related' ? null : fromRevisionFiles[file.slot]
    return [{
      id: `draft-file:${file.id}`,
      action: replaced !== null ? 'checkin_file_replaced' : 'checkin_file_recorded',
      kind: 'file' as const,
      actorName: actorName(file.addedByName ?? null, file.addedBy),
      createdAt: file.addedAt,
      subjectLabel: file.fileName,
      link: { kind: 'file' as const, fileId: file.fileId, fileVersionId: file.fileVersionId },
      semantic: replaced !== null
        ? { type: 'file_replaced' as const, previousFileName: replaced, fileName: file.fileName }
        : { type: 'file_added' as const, fileName: file.fileName },
      meta: tag,
    }]
  })
}

function newestFirst(a: MasterNodeTreeActivityEntry, b: MasterNodeTreeActivityEntry): number {
  const at = Date.parse(b.createdAt) - Date.parse(a.createdAt)
  if (at !== 0) return at
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/**
 * On a shown draft the from-revision's lines with the draft's own file
 * changes merged in, newest first (R176). Issues filter keeps only the read's
 * lines. While older pages are still to come, a draft line older than the
 * last loaded row waits for them, so the order never jumps as pages land.
 */
export function masterNodeTreeActivityWithDraftLines(
  feed: MasterNodeTreeActivityFeed,
  draftLines: readonly MasterNodeTreeActivityEntry[],
  complete: boolean,
): MasterNodeTreeActivityFeed {
  if (feed.filter === 'threads' || draftLines.length === 0) return feed
  if (feed.status !== 'ready' && feed.status !== 'empty') return feed
  const oldest = feed.entries.at(-1)
  const floor = complete || !oldest ? -Infinity : Date.parse(oldest.createdAt)
  const shown = draftLines.filter((line) => Date.parse(line.createdAt) >= floor)
  if (shown.length === 0) return feed
  const entries = [...feed.entries, ...shown].sort(newestFirst)
  return { ...feed, status: 'ready', entries }
}
