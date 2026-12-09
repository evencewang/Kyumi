/**
 * The landing link of the Queue and the Inbox, written in one place and read
 * in one place so writer and reader cannot drift (R55, R171):
 * `/project/{projectId}?node={partId}&rev={n|draft:{draftId}}&window=review|
 * pending|sent-back|issue:{threadId}`, with `request={requestId}` along for
 * the three up-rev windows. Anything unknown or malformed reads as nothing:
 * the reader strips the parameters, lands on the project and opens nothing.
 */

/**
 * The link's own parameters, which the workspace itself never writes. `node`
 * is not among them: the app writes its own `node` beside `part=` for a
 * pinned revision, so it is handled apart.
 */
const OWN_PARAMETERS = ['rev', 'window', 'request', 'mention'] as const

const UPREV_WINDOWS = ['review', 'pending', 'sent-back'] as const

type WorkspaceUprevWindow = (typeof UPREV_WINDOWS)[number]

type WorkspaceDeepLinkRevision =
  | { kind: 'revision'; revisionNumber: number }
  | { kind: 'draft'; draftId: string }

type WorkspaceDeepLinkWindow =
  | { kind: WorkspaceUprevWindow; requestId: string | null }
  | { kind: 'issue'; threadId: string }

export interface WorkspaceDeepLink {
  partId: string
  /**
   * The draft or the revision to show first. A window that reads its own ask
   * arrives without one, and a row with no usable number writes none (R55).
   */
  revision: WorkspaceDeepLinkRevision | null
  window: WorkspaceDeepLinkWindow
  /**
   * The mention pressed through, cleared once its Issue is open (R171). The
   * Queue's older mention links carry one; the reader still reads it.
   */
  mentionId: string | null
}

/**
 * A Queue row, or an Inbox item, as the link reads it. An `issue` opens its
 * Issue's window; a `mentionId` beside it rides along to be cleared there,
 * and the Inbox writes none, since opening its item reads the mention.
 */
interface WorkspaceDeepLinkRow {
  kind: 'approval_pending' | 'approver_waiting' | 'sent_back' | 'issue'
  projectId: string
  partId: string
  revisionNumber: number
  draftId: string | null
  requestId: string | null
  threadId: string | null
  mentionId: string | null
}

function windowWord(kind: WorkspaceDeepLinkRow['kind'], threadId: string | null): string | null {
  if (kind === 'approval_pending') return 'review'
  if (kind === 'approver_waiting') return 'pending'
  if (kind === 'sent_back') return 'sent-back'
  return threadId ? `issue:${encodeURIComponent(threadId)}` : null
}

/**
 * The link a row presses through to. An ask is always on a draft; a row with
 * no `draft_id` falls back to its revision number, and a row with no usable
 * number writes no `rev` at all rather than one the reader refuses. An Issue
 * with no thread has no window: it lands on the project and opens nothing.
 */
export function writeWorkspaceDeepLink(row: WorkspaceDeepLinkRow): string {
  const draftId = row.kind !== 'issue' ? row.draftId : null
  const rev = draftId
    ? `draft:${encodeURIComponent(draftId)}`
    : row.revisionNumber >= 1 ? String(row.revisionNumber) : null
  const window = windowWord(row.kind, row.threadId)
  const query = [
    `node=${encodeURIComponent(row.partId)}`,
    ...(rev ? [`rev=${rev}`] : []),
    ...(window ? [`window=${window}`] : []),
    ...(row.kind !== 'issue' && row.requestId
      ? [`request=${encodeURIComponent(row.requestId)}`]
      : []),
    ...(row.kind === 'issue' && row.mentionId
      ? [`mention=${encodeURIComponent(row.mentionId)}`]
      : []),
  ]
  return `/project/${encodeURIComponent(row.projectId)}?${query.join('&')}`
}

function revision(raw: string | null): WorkspaceDeepLinkRevision | null {
  if (!raw) return null
  if (raw.startsWith('draft:')) {
    const draftId = raw.slice('draft:'.length)
    return draftId ? { kind: 'draft', draftId } : null
  }
  // A whole number from 1 up, and nothing that merely starts like one.
  if (!/^\d+$/.test(raw)) return null
  const revisionNumber = Number(raw)
  return revisionNumber >= 1 ? { kind: 'revision', revisionNumber } : null
}

function windowOf(
  raw: string | null,
  requestId: string | null,
  revisionRead: WorkspaceDeepLinkRevision | null,
) {
  if (!raw) return null
  if (raw.startsWith('issue:')) {
    const threadId = raw.slice('issue:'.length)
    return threadId ? { kind: 'issue', threadId } as const : null
  }
  const uprev = UPREV_WINDOWS.find((word) => word === raw)
  if (!uprev) return null
  // An up-rev window with no request still opens by draft; on a revision, or
  // with no revision at all, there is nothing to open it with.
  if (!requestId && revisionRead?.kind !== 'draft') return null
  return { kind: uprev, requestId } as const
}

/** The link as the workspace reads it, or null when there is nothing to open. */
export function readWorkspaceDeepLink(params: URLSearchParams): WorkspaceDeepLink | null {
  const partId = params.get('node')
  if (!partId) return null
  const raw = params.get('rev') || null
  const revisionRead = revision(raw)
  // No `rev` is a link the window opens from its own ask; a `rev` that is
  // there and unreadable is malformed.
  if (raw && !revisionRead) return null
  const window = windowOf(params.get('window'), params.get('request') || null, revisionRead)
  if (!window) return null
  return { partId, revision: revisionRead, window, mentionId: params.get('mention') || null }
}

/**
 * Whether the URL carries the Queue's landing link. `node` alone never is: it
 * is also the app's own pinned revision, which arrives beside `part=`.
 */
export function hasWorkspaceDeepLink(params: URLSearchParams): boolean {
  return params.has('window') || params.has('rev')
}

/**
 * The same search with the link taken off. `node` goes only when no `part`
 * stands beside it, so the app's own pinned revision survives the strip.
 */
export function stripWorkspaceDeepLink(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params)
  for (const parameter of OWN_PARAMETERS) next.delete(parameter)
  if (!next.has('part')) next.delete('node')
  return next
}

/**
 * The link's own parameters as one word, so a second link arriving into a
 * live reader reads as new and the same link on Back does not (R55).
 */
export function workspaceDeepLinkKey(params: URLSearchParams): string {
  return [params.get('node') ?? '', ...OWN_PARAMETERS.map((name) => params.get(name) ?? '')]
    .join('\u0000')
}

/**
 * Who owns the URL while a landing is under way. Only while the link is held
 * does the workspace leave its parameters alone. The reader lets a link go at
 * its end: taken, malformed, a node the tree does not hold, the selection
 * moved away, or a tree read that never lands. No reader at all, and the
 * workspace canonicalises as it always did.
 *
 * A reader that goes lets the link go without spending it (`null`): the same
 * row pressed again is a fresh landing, not one the workspace wipes before
 * the surface is back (R55).
 */
let letGo: string | null = null

export function releaseWorkspaceDeepLink(key: string | null): void {
  letGo = key
}

export function workspaceDeepLinkHeld(params: URLSearchParams): boolean {
  if (!hasWorkspaceDeepLink(params)) return false
  if (!readWorkspaceDeepLink(params)) return false
  return letGo !== workspaceDeepLinkKey(params)
}
