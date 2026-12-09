import { partialMatchKey, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import type { CollaborationProjectionWire, IssueProjectionWire } from '@/features/_shared'

import { ISSUE_ARCHIVE_UNDO_MS, issueArchiveScrapped } from '../side-card/lib/issue-archive'
import { issueCommandLanded, newestIssueVersion } from '../side-card/lib/issue-command-judge'
import { issueRefusalIsGone, issueRefusalIsStale, issueRefusalLine } from '../side-card/lib/issue-refusals'
import {
  createIssueCommandIdentities,
  issueCommandAnswerLost,
  type IssueCommandIdentities,
} from '../side-card/lib/command-identity'
import { useIssueCommand } from '../side-card/lib/use-issue-command'
import type {
  MasterNodeTreeIssueMessage,
  MasterNodeTreeIssueMessagePage,
  MasterNodeTreeIssueProjection,
} from '../side-card/issue-collaboration'
import { viewerIssueListKeyPrefix } from '../lib/revision-collaboration-query'
import {
  clearViewerIssueDraft,
  readViewerIssueDraft,
  viewerIssueDraftKey,
  writeViewerIssueDraft,
  type ViewerIssueDraft,
  type ViewerIssuePendingUpload,
} from '../snapshot-collaboration/lib/viewer-issue-drafts'
import type { MasterNodeTreeIssueFeaturePort } from '../snapshot-collaboration/types'

/**
 * What a card that shows one Issue supplies: who is looking, where, what they
 * may read and write (with the reasons when not), and where a project-scoped
 * refusal is reported. The viewer's `MasterNodeTreeViewerIssueHost` fills it.
 */
export interface SelectedIssueHost {
  actorId: string
  organizationId: string
  projectId: string
  canRead: boolean
  readDisabledReason: string | null
  canWrite: boolean
  writeDisabledReason: string | null
  canComment?: boolean
  canCommentOn?: (target: { partId: string; releaseNodeId: string | null; draftId?: string | null }) => boolean
  commentDisabledReason?: string | null
  /** Project-scoped server refusals suppress access and trigger an authoritative refresh. */
  reportAccessRefusal?: (
    error: unknown,
    context?: { authoritativeRead?: boolean },
  ) => boolean
}

/** The scope one selection's detail query is keyed by. `issueId` is null while nothing is selected. */
export interface SelectedIssueDetailScope {
  issueId: string | null
  actorId: string
  organizationId: string
  projectId: string
  selectionToken: string
}

/**
 * A detail key starts with `['issue', issueId]`: the live-event refresh
 * (use-rebuild-freshness.ts) and the controller's own invalidation reach the
 * detail query through that prefix.
 */
export type SelectedIssueDetailKey = (
  scope: SelectedIssueDetailScope,
) => readonly ['issue', string | null, ...unknown[]]

/** The viewer's detail key: one query per Issue, actor, organization and selection. */
export const viewerIssueDetailKey: SelectedIssueDetailKey = ({
  issueId, actorId, organizationId, selectionToken,
}) => ['issue', issueId, actorId, organizationId, selectionToken] as const

export interface SelectedIssueDraftStore {
  read: (key: string) => ViewerIssueDraft
  write: (key: string, draft: ViewerIssueDraft) => void
  clear: (key: string) => void
}

/** The viewer's app-session draft store. */
const viewerIssueDraftStore: SelectedIssueDraftStore = {
  read: readViewerIssueDraft,
  write: writeViewerIssueDraft,
  clear: clearViewerIssueDraft,
}

/** Which change the controller has just invalidated the Issue for. */
export type SelectedIssueChangeKind =
  | 'reply'
  | 'images'
  | 'field'
  | 'comment-edit'
  | 'comment-delete'
  | 'close'
  | 'reopen'
  | 'archive'
  | 'restore'
  | 'delete'

/**
 * A change on an Issue and the Issue it was on. A reply is reported once, as
 * it lands; every other kind beside the Issue's invalidation.
 */
export interface SelectedIssueChange {
  kind: SelectedIssueChangeKind
  issueId: string
  /**
   * A lifecycle command's own answer (close, reopen, archive, restore): where
   * the Issue now stands, which a card that is no longer showing it reads.
   */
  answer?: MasterNodeTreeIssueProjection
}

/**
 * What a change reads again: the changed Issue and its Part, and the change
 * itself, or null for a plain re-read (after "This issue changed").
 */
export interface SelectedIssueReread {
  issueId: string
  partId: string
  kind: SelectedIssueChangeKind | null
}

/** A selection's first display, which the host acknowledges in its own way. */
export interface SelectedIssueOpened {
  issueId: string
  projectId: string
}

type SelectedIssueLifecycle = 'close' | 'reopen' | 'archive' | 'restore' | 'delete'

/** The Issue a press was made on, captured at the press (DF3). */
interface ChangeTarget {
  issueId: string
  partId: string
}

/** A reply's delete held for its Undo (R174, a3 7A): the reply is off the view until it settles. */
export interface SelectedIssueHeldDelete {
  commentId: string
  /** Put the reply back, sending nothing; false once the delete has gone out. */
  undo: () => boolean
  /** Settles as the delete goes out, or as it is undone: its toast goes then. */
  settled: Promise<'sent' | 'undone'>
}

/** How the deletes let go so far went: none out, deleted (or already gone), or refused. */
export type SelectedIssueDeleteOutcome = 'none' | 'deleted' | 'refused'

interface HeldReplyDelete {
  commentId: string
  issueId: string
  partId: string
  projectId: string
  actorId: string
  organizationId: string
  send: NonNullable<MasterNodeTreeIssueFeaturePort['deleteComment']>
  timer: ReturnType<typeof setTimeout>
  settle: (outcome: 'sent' | 'undone') => void
}

/** What an archive answered, for its toast (R127): what it scrapped, and its Undo. */
export interface SelectedIssueArchived {
  issueId: string
  /** The tasks the archive scrapped, from its own answer. */
  scrapped: number
  /**
   * Restore the Issue under the version the archive answered: the restored
   * Issue, 'deleted' when it had gone, or undefined when the restore was
   * refused or another press of it was already out.
   */
  undo: () => Promise<MasterNodeTreeIssueProjection | 'deleted' | undefined>
}

/**
 * The replies as the view shows them. `error` is the failed read's line: in
 * place of the replies while none are shown ('error'), under them otherwise.
 */
interface Presentation {
  key: string
  status: 'loading' | 'ready' | 'error'
  messages: readonly MasterNodeTreeIssueMessage[]
  error: string | null
}

/**
 * The Issue's replies, read live (principle 15): one key per Issue, reader
 * and organization, which the live-event refresh reaches through its
 * `['issue-messages', issueId]` prefix and removes on a delete
 * (use-rebuild-freshness.ts). The two-part key itself is DFM's
 * (use-thread-messages.ts) and is never written here.
 *
 * Both cards read the key through this controller: the canvas side card
 * (MasterNodeTreeSideCardRuntime) and the viewer's sidecard, for the same
 * reader and organization, so an Issue opened on one and then the other reads
 * the replies the first left. What keeps that safe:
 * - the canvas and the viewer are never mounted together: the Browse surface
 *   draws the viewer takeover in place of the canvas and its side card
 *   (browse/MasterNodeTreeBrowseSurface.tsx, the `viewerTakeover` branch about 1746
 *   against the canvas branch about 1829-1985), so only the cache is shared;
 * - the value is always one page holding every reply, a `null` cursor and
 *   `[null]` pageParams (`asMessages`), read back as one list (`messagesOf`);
 * - every selection reads the replies afresh (`staleTime: 0`), and the
 *   new-reply chip waits for this selection's own read (`repliesRead`),
 *   never a value an earlier open left in the cache.
 */
function selectedIssueMessagesKey(issueId: string | null, actorId: string, organizationId: string) {
  return ['issue-messages', issueId, actorId, organizationId] as const
}

type SelectedIssueMessages = InfiniteData<MasterNodeTreeIssueMessagePage, string | null>

/** The replies a messages value holds, once each, oldest first. */
function messagesOf(data: SelectedIssueMessages | undefined): MasterNodeTreeIssueMessage[] | undefined {
  if (!data) return undefined
  return mergeMessages(data.pages.flatMap((page) => page.messages), [])
}

function asMessages(messages: readonly MasterNodeTreeIssueMessage[]): SelectedIssueMessages {
  return { pages: [{ messages: [...messages], nextCursor: null }], pageParams: [null] }
}

type EditableIssueField = 'title' | 'body' | 'thread_type' | 'severity'

interface FieldConflict {
  field: EditableIssueField
  mine: string
  saved: string | null
  savedVersion: string
}

interface CommentConflict {
  id: string
  mine: string
  mentions: readonly string[]
  saved: MasterNodeTreeIssueMessage
}

interface ReadRefusal {
  selectionToken: string
  line: string
}

/**
 * A refusal said at one reply rather than on the view's line: its edit's
 * save, in its editor (DF7), or its delete, right under the reply the
 * refusal put back (DF15, G5 F5/F6).
 */
export interface SelectedIssueReplyRefusal {
  commentId: string
  kind: 'edit' | 'delete'
  line: string
  /** A delete's refusal already said in a toast: said there once, never again (EF10). */
  toasted?: boolean
}

function issueRefusalCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? (error as { code?: unknown }).code
    : null
}

function issueRefusalIsReadAccessLoss(error: unknown, maskedResourceRead = false): boolean {
  const code = issueRefusalCode(error)
  return code === 'ORG_CONTEXT_NOT_AVAILABLE'
    || code === 'PROJECT_ACCESS_FORBIDDEN'
    || code === 'PROJECT_READ_FORBIDDEN'
    || (maskedResourceRead && code === 'RESOURCE_NOT_FOUND')
    || code === 'THREADS_READ_FORBIDDEN'
    || code === 'unauthenticated'
    || code === 'permission_denied'
    || code === 'thread_action_forbidden'
    || code === 'organization_context_conflict'
}

function issueRefusalIsWriteAccessLoss(error: unknown): boolean {
  const code = issueRefusalCode(error)
  return issueRefusalIsReadAccessLoss(error)
    || code === 'PROJECT_ARCHIVED'
    || code === 'THREADS_WRITE_FORBIDDEN'
}

function readAccessLossLine(error: unknown): string {
  const line = issueRefusalLine(error, 'edit')
  return line || 'This issue is no longer available.'
}

function commentRefusalIsStale(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && (error as { code?: unknown }).code === 'comment_stale'
}

async function readEveryMessage(
  feature: MasterNodeTreeIssueFeaturePort,
  issueId: string,
  signal: AbortSignal,
): Promise<MasterNodeTreeIssueMessage[]> {
  const messages: MasterNodeTreeIssueMessage[] = []
  const seenIds = new Set<string>()
  const seenCursors = new Set<string>()
  let cursor: string | null = null
  do {
    const page = await feature.readMessages({ issueId, cursor, limit: 100, signal })
    for (const message of page.messages) {
      if (!seenIds.has(message.id)) { seenIds.add(message.id); messages.push(message) }
    }
    cursor = page.nextCursor
    if (cursor && seenCursors.has(cursor)) throw new Error('Could not finish loading replies.')
    if (cursor) seenCursors.add(cursor)
  } while (cursor && !signal.aborted)
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  return messages.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
}

function mergeMessages(
  loaded: readonly MasterNodeTreeIssueMessage[],
  revealedOwn: readonly MasterNodeTreeIssueMessage[],
): MasterNodeTreeIssueMessage[] {
  const merged = new Map(loaded.map((message) => [message.id, message]))
  for (const message of revealedOwn) {
    if (!merged.has(message.id)) merged.set(message.id, message)
  }
  return [...merged.values()].sort((a, b) => (
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  ))
}

export function useViewerIssueDiscussion({
  feature, host, selected,
  detailKey: detailKeyFor = viewerIssueDetailKey,
  draftStore = viewerIssueDraftStore,
  onOpened,
  onAcknowledged,
  onIssueChanged,
  invalidateReads,
}: {
  feature?: MasterNodeTreeIssueFeaturePort
  host?: SelectedIssueHost
  selected: IssueProjectionWire | null
  /** The detail query's key; the session's `detailKey` hands it to the key's other writers. */
  detailKey?: SelectedIssueDetailKey
  draftStore?: SelectedIssueDraftStore
  /**
   * Replaces the controller's own `viewer-read-initial` acknowledgement of a
   * first display: called once per open, on open, before the replies read
   * lands (DF8).
   */
  onOpened?: (opened: SelectedIssueOpened) => void | Promise<unknown>
  /**
   * Replaces the controller's own read when the reader reaches a reply that
   * arrived while they read (`acknowledgeReplies`): the card posts it under
   * a fresh identity and clears its tile (G5c).
   */
  onAcknowledged?: (opened: SelectedIssueOpened) => void | Promise<unknown>
  /** Called with each change and the Issue it was on (`SelectedIssueChange`). */
  onIssueChanged?: (change: SelectedIssueChange) => void
  /**
   * The card's own reads of a changed Issue, in place of the controller's
   * (the Issue's `['issue', id]` prefix and the viewer's lists). The canvas
   * orders them itself: its layer closes before its list is read again, an
   * archived Issue is marked stale rather than read, and a deleted one's reads
   * are removed (`onIssueChanged` then runs its follow-ups).
   */
  invalidateReads?: (reread: SelectedIssueReread) => void
}) {
  const queryClient = useQueryClient()
  const actorId = host?.actorId ?? ''
  const organizationId = host?.organizationId ?? ''
  const projectId = host?.projectId ?? ''
  const commentAccessFor = (target: Pick<IssueProjectionWire, 'part_id' | 'release_node_id'> | null) => (
    Boolean(host?.canComment ?? host?.canWrite) && (!host?.canCommentOn
      || Boolean(target?.part_id && host.canCommentOn({ partId: target.part_id, releaseNodeId: target.release_node_id })))
  )
  const selectedCommentAccess = commentAccessFor(selected)
  const issueId = selected?.id ?? null
  const key = issueId ? JSON.stringify([actorId, organizationId, projectId, issueId]) : ''
  const draftKey = issueId ? viewerIssueDraftKey(actorId, organizationId, issueId) : ''
  const selection = useRef({ key: '', sequence: 0 })
  if (selection.current.key !== key) {
    selection.current = { key, sequence: selection.current.sequence + 1 }
  }
  const selectionToken = key ? `${selection.current.sequence}:${key}` : ''
  const activeSelection = useRef(selectionToken)
  activeSelection.current = selectionToken
  const detailKey = useCallback((shownIssueId: string | null, token: string = selectionToken) => (
    detailKeyFor({ issueId: shownIssueId, actorId, organizationId, projectId, selectionToken: token })
  ), [actorId, detailKeyFor, organizationId, projectId, selectionToken])
  // Latest host callbacks, read when they fire, so an inline callback never
  // restarts the selection's read.
  const onOpenedRef = useRef(onOpened)
  onOpenedRef.current = onOpened
  const onAcknowledgedRef = useRef(onAcknowledged)
  onAcknowledgedRef.current = onAcknowledged
  const onIssueChangedRef = useRef(onIssueChanged)
  onIssueChangedRef.current = onIssueChanged
  const invalidateReadsRef = useRef(invalidateReads)
  invalidateReadsRef.current = invalidateReads
  const [draftRevision, setDraftRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  // A reply edit's own save's refusal, said in that reply's editor; every
  // other refusal is the view's one line (DF7).
  const [replyRefusal, setReplyRefusal] = useState<SelectedIssueReplyRefusal | null>(null)
  /** The reply list has said a delete's refusal in a toast (EF10). */
  const noteReplyRefusalToasted = useCallback(() => setReplyRefusal((current) => (
    current && !current.toasted ? { ...current, toasted: true } : current
  )), [])
  const [conflict, setConflict] = useState<FieldConflict | null>(null)
  const [commentConflict, setCommentConflict] = useState<CommentConflict | null>(null)
  const [deleted, setDeleted] = useState(false)
  const [readRefusal, setReadRefusal] = useState<ReadRefusal | null>(null)
  const [writeRefusal, setWriteRefusal] = useState<string | null>(null)
  const [commentRefusal, setCommentRefusal] = useState<string | null>(null)
  // The selection the viewer's read went out for: once per selection, when
  // its first reply read lands (21 F6), never on a live refetch.
  const initialRead = useRef<string | null>(null)
  // The selection a reply read has landed for (set as the read answers), and
  // the one whose read is in the replies on show: the read acknowledgement's
  // cue and the new-reply chip's baseline. A cached value, or an own reply
  // shown before the read, is neither.
  const landedRead = useRef<string | null>(null)
  const repliesReadFor = useRef<string | null>(null)
  // When this selection began: a read error from before it is a cached one,
  // which the selection's own read answers again.
  const selectionStarted = useRef({ selectionToken: '', at: 0 })
  if (selectionStarted.current.selectionToken !== selectionToken) {
    selectionStarted.current = { selectionToken, at: Date.now() }
  }
  // The replies this selection last showed, kept while a reset read comes
  // back, so the view never falls back to "Loading replies…" once it has shown them.
  const lastShown = useRef<{ selectionToken: string; messages: MasterNodeTreeIssueMessage[] } | null>(null)
  const uploadController = useRef<AbortController | null>(null)
  const sendingSelection = useRef<string | null>(null)
  const canReadRef = useRef(false)
  const canWriteRef = useRef(false)
  const canCommentRef = useRef(false)
  const hostAccess = useRef({ selectionToken, canRead: Boolean(host?.canRead), canWrite: Boolean(host?.canWrite),
    canComment: selectedCommentAccess })
  // Own replies the reply answer has shown, until a read carries them: a read
  // that began before the reply landed would otherwise take it away.
  const ownReplies = useRef(new Set<string>())
  // Replies this card has deleted, by Issue, until a read of that Issue no
  // longer carries them: a read already out as the delete landed would
  // otherwise bring one back. Only the Issue's own read lets one go.
  const deletedReplies = useRef(new Map<string, Set<string>>())
  const commands = useRef<IssueCommandIdentities | null>(null)
  const commandScope = JSON.stringify([actorId, organizationId, projectId])
  const commandScopeRef = useRef(commandScope)
  if (!commands.current || commandScopeRef.current !== commandScope) {
    commands.current = createIssueCommandIdentities()
    commandScopeRef.current = commandScope
  }
  const currentDraft = draftKey ? draftStore.read(draftKey) : { text: '', records: [], files: [] }
  void draftRevision

  useEffect(() => {
    setBusy(false)
    return () => uploadController.current?.abort()
  }, [key])
  useEffect(() => {
    if (!host?.canWrite) uploadController.current?.abort()
  }, [host?.canWrite])
  useEffect(() => {
    const next = { selectionToken, canRead: Boolean(host?.canRead), canWrite: Boolean(host?.canWrite),
      canComment: selectedCommentAccess }
    const previous = hostAccess.current
    hostAccess.current = next
    if (previous.selectionToken !== selectionToken) return
    if (!previous.canRead && next.canRead) {
      setReadRefusal((current) => current?.selectionToken === selectionToken ? null : current)
    }
    if (!previous.canWrite && next.canWrite) setWriteRefusal(null)
    if (!previous.canComment && next.canComment) setCommentRefusal(null)
  }, [host?.canRead, host?.canWrite, selectedCommentAccess, selectionToken])

  const reportAccessRefusal = host?.reportAccessRefusal
  const reportProjectAccessRefusal = useCallback((error: unknown, authoritativeRead = false) => (
    authoritativeRead
      ? reportAccessRefusal?.(error, { authoritativeRead: true }) ?? false
      : reportAccessRefusal?.(error) ?? false
  ), [reportAccessRefusal])

  const rememberReadAccessLoss = useCallback((
    error: unknown,
    capturedSelection: string,
    maskedResourceRead = false,
  ): boolean => {
    if (!issueRefusalIsReadAccessLoss(error, maskedResourceRead)
      || activeSelection.current !== capturedSelection) return false
    canReadRef.current = false
    reportProjectAccessRefusal(error, maskedResourceRead && issueRefusalCode(error) === 'RESOURCE_NOT_FOUND')
    // The reply read turns off with the lost access (`messagesEnabled`).
    setReadRefusal({ selectionToken: capturedSelection, line: readAccessLossLine(error) })
    uploadController.current?.abort()
    return true
  }, [reportProjectAccessRefusal])

  const applyProtectedReadFailure = useCallback((error: unknown, capturedSelection: string): boolean => {
    // An answer for a selection that has already left cannot change the
    // active Issue, and it must not surface as a generic refusal there.
    if (activeSelection.current !== capturedSelection) return true
    if (issueRefusalIsGone(error)) {
      setDeleted(true)
      uploadController.current?.abort()
      return true
    }
    return rememberReadAccessLoss(error, capturedSelection, true)
  }, [rememberReadAccessLoss])

  const scopedReadRefusal = readRefusal?.selectionToken === selectionToken ? readRefusal : null
  const hostAllowsRead = Boolean(host?.canRead && !scopedReadRefusal)

  const detail = useQuery<MasterNodeTreeIssueProjection>({
    queryKey: detailKey(issueId),
    // An Issue this selection knows is deleted is not read again: the read
    // would be a 404 nobody asked for (G4 fix 4).
    enabled: Boolean(feature?.readIssue && hostAllowsRead && issueId && !deleted),
    queryFn: ({ signal }) => feature!.readIssue!({ issueId: issueId!, messageLimit: 1, attachmentLimit: 100, signal }),
    staleTime: 0,
  })
  // A detail read that failed before this selection began is a cached answer
  // from an earlier open (a card's key may carry no selection: the canvas's
  // `['issue', id]` is shared with its own reads). It never speaks for this
  // selection, whose own read answers again; the entry is reset as the
  // selection starts, so this selection reads it afresh.
  const detailError = detail.isError && detail.errorUpdatedAt >= selectionStarted.current.at
    ? detail.error
    : null
  useEffect(() => {
    if (!issueId) return
    const startedKey = detailKey(issueId)
    if (queryClient.getQueryState(startedKey)?.status !== 'error') return
    void queryClient.resetQueries({ queryKey: startedKey, exact: true })
  }, [detailKey, issueId, queryClient])
  const detailAccessLost = detailError !== null && issueRefusalIsReadAccessLoss(detailError, true)
  const canRead = Boolean(hostAllowsRead && !detailAccessLost)
  useLayoutEffect(() => { canReadRef.current = canRead }, [canRead])
  const readDisabledReason = scopedReadRefusal?.line
    ?? (detailAccessLost ? readAccessLossLine(detailError) : host?.readDisabledReason ?? null)
  // This selection's Issue as its own read last had it. A read reset under
  // it (a live delete removes the key) reads on from here until its answer,
  // so the view goes straight to "This issue was deleted" and never through
  // "Loading issue…": pending is only a selection whose detail has never loaded.
  const detailData = detail.data?.id === issueId && detail.data.project_id === projectId ? detail.data : undefined
  const lastDetail = useRef<{ selectionToken: string; issue: MasterNodeTreeIssueProjection } | null>(null)
  if (detailData && selectionToken) lastDetail.current = { selectionToken, issue: detailData }
  const heldDetail = lastDetail.current?.selectionToken === selectionToken ? lastDetail.current.issue : undefined
  const detailPending = detail.isPending && !heldDetail
  const issue = canRead ? detailData ?? heldDetail ?? selected : null
  const gone = deleted || (canRead && detailError !== null && issueRefusalIsGone(detailError))

  useEffect(() => {
    if (detailAccessLost) rememberReadAccessLoss(detailError, selectionToken, true)
  }, [detailAccessLost, detailError, rememberReadAccessLoss, selectionToken])

  const getImageUrl = useCallback(async (attachmentId: string): Promise<string> => {
    if (!feature?.getImageUrl || !canRead || !canReadRef.current
      || activeSelection.current !== selectionToken) {
      throw new DOMException('The protected attachment read is no longer active.', 'AbortError')
    }
    try {
      const url = await feature.getImageUrl(attachmentId)
      if (!canReadRef.current || activeSelection.current !== selectionToken) {
        throw new DOMException('The protected attachment read is no longer active.', 'AbortError')
      }
      return url
    } catch (error) {
      if (canReadRef.current && activeSelection.current === selectionToken) {
        rememberReadAccessLoss(error, selectionToken)
      }
      throw error
    }
  }, [canRead, feature, rememberReadAccessLoss, selectionToken])

  // A new selection, or read access back, starts the view clean.
  useEffect(() => {
    if (!key || !canRead) return
    setRefusal(null)
    setReplyRefusal(null)
    setConflict(null)
    setCommentConflict(null)
    setDeleted(false)
    setWriteRefusal(null)
    setCommentRefusal(null)
  }, [canRead, key, selectionToken])

  // The replies: one read that follows the cursor to the end, refreshed by
  // the live events, off while read access is lost or the Issue is gone.
  const messagesKey = selectedIssueMessagesKey(issueId, actorId, organizationId)
  const messagesEnabled = Boolean(feature && issueId && canRead && !gone)
  const replyRead = useQuery<SelectedIssueMessages>({
    queryKey: messagesKey,
    enabled: messagesEnabled,
    queryFn: async ({ signal }) => {
      const read = await readEveryMessage(feature!, issueId!, signal)
      const carried = new Set(read.map((message) => message.id))
      const deleted = deletedReplies.current.get(issueId!)
      for (const id of deleted ?? []) if (!carried.has(id)) deleted!.delete(id)
      if (deleted?.size === 0) deletedReplies.current.delete(issueId!)
      const loaded = deleted?.size ? read.filter((message) => !deleted.has(message.id)) : read
      for (const message of loaded) ownReplies.current.delete(message.id)
      const shownOwn = (messagesOf(queryClient.getQueryData<SelectedIssueMessages>(messagesKey)) ?? [])
        .filter((message) => ownReplies.current.has(message.id))
      // A read that lands while this Issue is on show is the selection's own,
      // whichever selection began it.
      if (selection.current.key === key) landedRead.current = activeSelection.current
      return asMessages(mergeMessages(loaded, shownOwn))
    },
    // Every selection reads its replies afresh; after that only the live
    // events refresh them, as the app's own read defaults have it.
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  // One array per read value, so what reads the replies sees a change only on a change.
  const loadedMessages = useMemo(() => messagesOf(replyRead.data), [replyRead.data])
  // The landed read's own value is on show once the query is idle with it.
  if (selectionToken && landedRead.current === selectionToken && replyRead.fetchStatus === 'idle'
    && replyRead.data) repliesReadFor.current = selectionToken
  const repliesRead = Boolean(selectionToken) && repliesReadFor.current === selectionToken
  const messagesError = replyRead.isError
    && replyRead.errorUpdatedAt >= selectionStarted.current.at ? replyRead.error : null

  // Each read refusal is judged once: gone, or read access lost.
  const judgedReadError = useRef<unknown>(null)
  useEffect(() => {
    if (!messagesError || judgedReadError.current === messagesError) return
    judgedReadError.current = messagesError
    applyProtectedReadFailure(messagesError, selectionToken)
  }, [applyProtectedReadFailure, messagesError, selectionToken])

  /**
   * The viewer's read has landed: the list's rows for the Issue read as
   * opened, as the canvas's own `clearIssueUnread` has its tile (EF5).
   */
  const clearListUnread = useCallback((targetId: string, partId: string) => {
    queryClient.setQueriesData<InfiniteData<CollaborationProjectionWire>>(
      { queryKey: viewerIssueListKeyPrefix(projectId, partId) },
      (current) => current?.pages ? {
        ...current,
        pages: current.pages.map((page) => (page.threads ?? []).some((row) => row.id === targetId && row.unread)
          ? { ...page, threads: page.threads!.map((row) => row.id === targetId ? { ...row, unread: false } : row) }
          : page),
      } : current,
    )
  }, [projectId, queryClient])
  const partIdShown = selected?.part_id ?? ''

  // The first display, never a live refetch or an own reply, moves the read
  // clock: once per selection, under one identity through a lost answer. A
  // card with a read of its own (`onOpened`, the canvas's) posts it on open,
  // without waiting for the replies read to land (DF8).
  const readsOnOpen = Boolean(onOpened)
  useEffect(() => {
    if (!issueId || !feature || !canRead || gone || (!readsOnOpen && !repliesRead)
      || initialRead.current === selectionToken) return
    initialRead.current = selectionToken
    const opened = onOpenedRef.current
    if (!opened && !feature.recordRead) return
    const commandStore = commands.current!
    void (async () => {
      try {
        if (opened) await opened({ issueId, projectId })
        else {
          await commandStore.run('viewer-read-initial', issueId, null, (operationId) => (
            feature.recordRead!({ projectId, issueId, operationId })
          ))
          clearListUnread(issueId, partIdShown)
        }
      } catch (error) {
        applyProtectedReadFailure(error, selectionToken)
      }
    })()
  }, [applyProtectedReadFailure, canRead, clearListUnread, feature, gone, issueId, partIdShown, projectId,
    readsOnOpen, repliesRead, selectionToken])

  /**
   * The reader has reached a reply that arrived while they read (pressing
   * the new-reply chip, or scrolling that reply into view), so the read is
   * posted again, under a fresh identity that never joins the open's own
   * read, and the tile's highlight clears (G5c, d 4A). A live refetch alone
   * never posts one: only this, and the once-per-open read, do.
   */
  const acknowledgeReplies = useCallback(() => {
    if (!issueId || !feature || !canRead || gone) return
    const acknowledged = onAcknowledgedRef.current
    if (acknowledged) {
      void Promise.resolve(acknowledged({ issueId, projectId })).catch(() => {})
      return
    }
    if (!feature.recordRead) return
    const store = commands.current!
    store.settle('viewer-read-reached', issueId)
    void store.run('viewer-read-reached', issueId, null, (operationId) => (
      feature.recordRead!({ projectId, issueId, operationId })
    )).then(() => { clearListUnread(issueId, partIdShown) },
      (error: unknown) => { applyProtectedReadFailure(error, selectionToken) })
  }, [applyProtectedReadFailure, canRead, clearListUnread, feature, gone, issueId, partIdShown, projectId,
    selectionToken])

  if (loadedMessages && key) lastShown.current = { selectionToken, messages: loadedMessages }
  const shownMessages = loadedMessages
    ?? (lastShown.current?.selectionToken === selectionToken ? lastShown.current.messages : undefined)
  // A reply whose delete is held for its Undo is off the view meanwhile.
  const [hiddenReplies, setHiddenReplies] = useState<ReadonlySet<string>>(() => new Set())
  const visibleMessages = useMemo(() => (shownMessages && hiddenReplies.size > 0
    ? shownMessages.filter((message) => !hiddenReplies.has(message.id))
    : shownMessages), [hiddenReplies, shownMessages])
  // A read that failed for any other reason than the Issue gone or read
  // access lost: its line, with "Try again" (`retryReplies`), in place of the
  // replies or, with some already shown, under them.
  const readFailedLine = messagesError
    && !issueRefusalIsGone(messagesError) && !issueRefusalIsReadAccessLoss(messagesError, true)
    ? messagesError instanceof Error ? messagesError.message : 'Could not load replies.'
    : null
  const presentation: Presentation | null = !key || !issueId ? null
    : visibleMessages ? { key, status: 'ready', messages: visibleMessages, error: readFailedLine }
      : readFailedLine ? { key, status: 'error', messages: [], error: readFailedLine }
        : { key, status: 'loading', messages: [], error: null }

  /** Revise the replies this selection shows, in the read's own value. */
  const writeMessages = useCallback((
    revise: (current: readonly MasterNodeTreeIssueMessage[]) => readonly MasterNodeTreeIssueMessage[],
    { create = false }: { create?: boolean } = {},
  ) => {
    queryClient.setQueryData<SelectedIssueMessages>(
      selectedIssueMessagesKey(issueId, actorId, organizationId),
      (current) => {
        const shown = messagesOf(current)
        if (!shown && !create) return current
        return asMessages(revise(shown ?? []))
      },
    )
  }, [actorId, issueId, organizationId, queryClient])

  /**
   * A command's own answer, written to the Issue's read (G4 fix 2): the view
   * reads it at once. A command answers no tasks, so the read's own rows stay
   * until the read comes back, and the Tasks face never blinks empty.
   */
  const holdAnswer = useCallback((targetId: string, answer: MasterNodeTreeIssueProjection) => {
    queryClient.setQueryData<MasterNodeTreeIssueProjection | null>(detailKey(targetId), (current) => (current
      ? { ...current, ...answer, tasks: answer.tasks ?? current.tasks }
      : answer))
  }, [detailKey, queryClient])

  const invalidateReadsOf = useCallback((targetId: string, partId: string,
    kind: SelectedIssueChangeKind | null) => {
    // A card that orders its own reads takes them all.
    const cardReads = invalidateReadsRef.current
    if (cardReads) { cardReads({ issueId: targetId, partId, kind }); return }
    void queryClient.invalidateQueries({ queryKey: ['issue', targetId] })
    // This selection's detail key, when the Issue's prefix does not already
    // reach it: invalidating it twice would only refetch it twice.
    if (targetId === issueId) {
      const ownKey = detailKey(targetId)
      if (!partialMatchKey(ownKey, ['issue', targetId])) void queryClient.invalidateQueries({ queryKey: ownKey })
    }
    void queryClient.invalidateQueries({ queryKey: viewerIssueListKeyPrefix(projectId, partId) })
  }, [detailKey, issueId, projectId, queryClient])

  /**
   * A change's reads and follow-ups, for the Issue the press was made on
   * (DF3): they run whatever the selection does while the answer is out;
   * only what the view shows waits on the selection.
   */
  const reportChange = useCallback((target: ChangeTarget, kind: SelectedIssueChangeKind,
    answer?: MasterNodeTreeIssueProjection) => {
    invalidateReadsOf(target.issueId, target.partId, kind)
    onIssueChangedRef.current?.({ kind, issueId: target.issueId, ...(answer ? { answer } : {}) })
  }, [invalidateReadsOf])

  const updateDraft = useCallback((next: ViewerIssueDraft) => {
    if (!draftKey || activeSelection.current !== selectionToken) return
    draftStore.write(draftKey, next)
    setDraftRevision((revision) => revision + 1)
  }, [draftKey, draftStore, selectionToken])

  const reviseDraft = useCallback((revise: (current: ViewerIssueDraft) => ViewerIssueDraft) => {
    if (!draftKey || activeSelection.current !== selectionToken) return
    const revised = revise(draftStore.read(draftKey))
    const pendingUploads = (revised.pendingUploads ?? []).filter((pending) => pending.files.length > 0)
    const next = { ...revised, pendingUploads }
    if (!next.text && next.records.length === 0 && next.files.length === 0
      && !next.replyOperationId && pendingUploads.length === 0) {
      draftStore.clear(draftKey)
    } else {
      draftStore.write(draftKey, next)
    }
    setDraftRevision((revision) => revision + 1)
  }, [draftKey, draftStore, selectionToken])

  const canWrite = Boolean(canRead && host?.canWrite && !writeRefusal)
  canWriteRef.current = canWrite
  const writeDisabledReason = writeRefusal ?? host?.writeDisabledReason ?? null
  const canComment = Boolean(canRead && commentAccessFor(issue)
    && !commentRefusal && (host?.canComment !== undefined || !writeRefusal))
  canCommentRef.current = canComment
  const commentDisabledReason = commentRefusal ?? host?.commentDisabledReason
    ?? (host?.canComment === undefined ? writeDisabledReason : null)

  const rememberAccessLoss = useCallback((error: unknown) => {
    if (issueRefusalCode(error) === 'THREADS_COMMENT_FORBIDDEN') {
      reportProjectAccessRefusal(error)
      setCommentRefusal(issueRefusalLine(error, 'comment'))
    } else if (issueRefusalIsWriteAccessLoss(error)) {
      reportProjectAccessRefusal(error)
      setWriteRefusal(issueRefusalLine(error, 'edit'))
      if (issueRefusalIsReadAccessLoss(error) || issueRefusalCode(error) === 'PROJECT_ARCHIVED') {
        setCommentRefusal(issueRefusalLine(error, 'comment'))
      }
    }
  }, [reportProjectAccessRefusal])

  const reportCommandRefusal = useCallback((error: unknown, capturedSelection: string): boolean => {
    if (activeSelection.current !== capturedSelection) return false
    if (rememberReadAccessLoss(error, capturedSelection)) return true
    if (!issueRefusalIsWriteAccessLoss(error) && issueRefusalCode(error) !== 'THREADS_COMMENT_FORBIDDEN') return false
    rememberAccessLoss(error)
    return true
  }, [rememberAccessLoss, rememberReadAccessLoss])

  // A reply's delete is held for an honest 6 s Undo before the DELETE goes
  // out (R174, a3 7A; the canvas's own rule before G5a): the reply
  // leaves the view at once, and the DELETE goes when the Undo has run out,
  // when the next delete or reply is made, before an archive, when a reply's
  // edit starts (`flushHeldDelete`, the card's to call), when the Issue
  // leaves the view, and when the page goes (a reload or a close; A16-1).
  // Every one goes with `keepalive`, so the page going right after it leaves
  // cannot cancel it; on leave it goes at once, not behind the ones still out.
  // One is held at a time, and the ones let go go out one after another, each
  // under its identity. A refusal puts the reply back with one line, in the
  // view while its Issue is on show and in a toast once it is not.
  const heldDelete = useRef<HeldReplyDelete | null>(null)
  // The reply lists on show (`showReplyList`): with none, the Tasks face is
  // up and a refused delete's line under its reply would go unseen (DF21).
  const replyListsShown = useRef(0)
  const showReplyList = useCallback(() => {
    replyListsShown.current += 1
    return () => { replyListsShown.current -= 1 }
  }, [])
  // The replies whose delete is held or out, and not yet answered: a second
  // delete of one of them is no delete at all (DF5).
  const replyDeletesOut = useRef(new Set<string>())
  const deleteQueue = useRef<Promise<SelectedIssueDeleteOutcome>>(Promise.resolve('none'))
  // The deletes let go and not yet answered.
  const deletesOut = useRef(0)
  // The deletes let go that still wait their turn in the queue, not yet sent:
  // a page going sends them at once too, since it cannot wait for their turn.
  const waitingDeletes = useRef(new Set<() => Promise<SelectedIssueDeleteOutcome>>())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const shownIssueId = useRef(issueId)
  shownIssueId.current = issueId
  // Who is looking now: a delete held for someone else is never sent.
  const shownIdentity = useRef({ actorId, organizationId })
  shownIdentity.current = { actorId, organizationId }
  const sameIdentity = (held: HeldReplyDelete) => held.actorId === shownIdentity.current.actorId
    && held.organizationId === shownIdentity.current.organizationId
  const showReply = useCallback((commentId: string) => setHiddenReplies((held) => {
    if (!held.has(commentId)) return held
    const next = new Set(held)
    next.delete(commentId)
    return next
  }), [])
  const sendHeldDelete = async (held: HeldReplyDelete): Promise<SelectedIssueDeleteOutcome> => {
    const deleted = () => {
      const ofIssue = deletedReplies.current.get(held.issueId) ?? new Set<string>()
      ofIssue.add(held.commentId)
      deletedReplies.current.set(held.issueId, ofIssue)
      queryClient.setQueryData<SelectedIssueMessages>(
        selectedIssueMessagesKey(held.issueId, held.actorId, held.organizationId),
        (current) => current
          ? asMessages((messagesOf(current) ?? []).filter((item) => item.id !== held.commentId))
          : current,
      )
      showReply(held.commentId)
      invalidateReadsOf(held.issueId, held.partId, 'comment-delete')
      onIssueChangedRef.current?.({ kind: 'comment-delete', issueId: held.issueId })
    }
    try {
      await commands.current!.run('viewer-comment-delete', held.commentId, null, (operationId) => held.send({
        projectId: held.projectId, issueId: held.issueId, commentId: held.commentId, operationId, keepalive: true,
      }))
      replyDeletesOut.current.delete(held.commentId)
      deleted()
      return 'deleted'
    } catch (error) {
      replyDeletesOut.current.delete(held.commentId)
      // A reply already gone reads as deleted.
      if (issueRefusalIsGone(error)) { deleted(); return 'deleted' }
      showReply(held.commentId)
      // Said only to the person and organization it was theirs in.
      if (!sameIdentity(held)) return 'refused'
      const line = issueRefusalLine(error, 'delete-comment')
      // Right under the reply it put back while its Issue is on show (DF15,
      // G5 F5/F6); in a toast once it is not.
      if (mounted.current && shownIssueId.current === held.issueId) {
        rememberAccessLoss(error)
        // No reply list on show (the Tasks face): the line also toasts, once.
        // A list that shows it out of view toasts it itself (`ReplyList`).
        const toasted = replyListsShown.current === 0
        setReplyRefusal({ commentId: held.commentId, kind: 'delete', line, toasted })
        if (toasted) toast.error(line)
      } else toast.error(line)
      return 'refused'
    }
  }
  // The flush reads the latest values, whenever the timer or a leaving view calls it.
  const sendHeldDeleteRef = useRef(sendHeldDelete)
  sendHeldDeleteRef.current = sendHeldDelete
  const sameIdentityRef = useRef(sameIdentity)
  sameIdentityRef.current = sameIdentity
  /**
   * Let the held delete go. Settles once the deletes let go so far have
   * answered, with how the last one went ('none' when there was none).
   * `atOnce` (the view or the page going): its DELETE leaves now, in this
   * call, not behind the deletes still out, which a page going cannot wait for;
   * the ones let go earlier and still waiting their turn leave with it.
   */
  const letHeldDeleteGo = useCallback((atOnce: boolean): Promise<SelectedIssueDeleteOutcome> => {
    // Leaving, the ones still waiting their turn go first, held or not.
    if (atOnce) for (const waiting of [...waitingDeletes.current]) void waiting()
    const held = heldDelete.current
    if (held) {
      heldDelete.current = null
      clearTimeout(held.timer)
      held.settle('sent')
      deletesOut.current += 1
      const send = async () => {
        try {
          return await sendHeldDeleteRef.current(held)
        } finally {
          deletesOut.current -= 1
        }
      }
      if (atOnce) {
        const sent = send()
        deleteQueue.current = deleteQueue.current.then(() => sent)
      } else {
        // Sent once: at its turn in the queue, or earlier by a page going.
        let sent: Promise<SelectedIssueDeleteOutcome> | undefined
        const start = () => {
          waitingDeletes.current.delete(start)
          return sent ??= send()
        }
        waitingDeletes.current.add(start)
        deleteQueue.current = deleteQueue.current.then(start)
      }
      return deleteQueue.current
    }
    return deletesOut.current > 0 ? deleteQueue.current : Promise.resolve('none')
  }, [])
  const flushHeldDelete = useCallback(() => letHeldDeleteGo(false), [letHeldDeleteGo])
  /** Put the held delete's reply back and send nothing. */
  const releaseHeldDelete = useCallback(() => {
    const held = heldDelete.current
    if (!held) return
    heldDelete.current = null
    clearTimeout(held.timer)
    replyDeletesOut.current.delete(held.commentId)
    showReply(held.commentId)
    held.settle('undone')
  }, [showReply])
  // The Issue leaving the view, the view going, or the page going (a reload,
  // a close, a link away: `pagehide`, A16-1) lets the held delete go at once;
  // another person or organization taking the view puts it back instead.
  const leaveHeldDelete = useCallback(() => {
    const held = heldDelete.current
    if (held && !sameIdentityRef.current(held)) releaseHeldDelete()
    else void letHeldDeleteGo(true)
  }, [letHeldDeleteGo, releaseHeldDelete])
  useEffect(() => () => leaveHeldDelete(), [key, leaveHeldDelete])
  useEffect(() => {
    window.addEventListener('pagehide', leaveHeldDelete)
    return () => window.removeEventListener('pagehide', leaveHeldDelete)
  }, [leaveHeldDelete])

  const uploadPendingImage = useCallback(async (
    pending: ViewerIssuePendingUpload,
    image: ViewerIssuePendingUpload['files'][number],
    controller: AbortController,
  ): Promise<boolean> => {
    if (!feature?.uploadImage || !issueId) return false
    reviseDraft((current) => ({
      ...current,
      pendingUploads: (current.pendingUploads ?? []).map((item) => item.messageId === pending.messageId
        ? { ...item, files: item.files.map((candidate) => candidate.id === image.id
          ? { ...candidate, state: 'uploading', error: null }
          : candidate) }
        : item),
    }))
    try {
      const attachment = await feature.uploadImage({ projectId, issueId, messageId: pending.messageId,
        operationId: image.operationId, file: image.file, signal: controller.signal })
      if (controller.signal.aborted || activeSelection.current !== selectionToken) return true
      reviseDraft((current) => ({
        ...current,
        pendingUploads: (current.pendingUploads ?? []).map((item) => item.messageId === pending.messageId
          ? { ...item, files: item.files.filter((candidate) => candidate.id !== image.id) }
          : item),
      }))
      writeMessages((current) => current.map((item) => item.id === pending.messageId
        ? { ...item, attachments: [...(item.attachments ?? []), attachment] } : item))
      return true
    } catch (error) {
      if (!controller.signal.aborted && activeSelection.current === selectionToken) {
        rememberAccessLoss(error)
        reviseDraft((current) => ({
          ...current,
          pendingUploads: (current.pendingUploads ?? []).map((item) => item.messageId === pending.messageId
            ? { ...item, files: item.files.map((candidate) => candidate.id === image.id
              ? { ...candidate, state: 'failed', error: error instanceof Error
                ? error.message : 'Could not upload this image.' }
              : candidate) }
            : item),
        }))
      }
      throw error
    }
  }, [feature, issueId, projectId, rememberAccessLoss, reviseDraft, selectionToken, writeMessages])

  const send = useCallback(async (mentions: readonly string[]) => {
    // A reply posted lets a held delete go first.
    void flushHeldDelete()
    if (!feature || !issueId || !draftKey || activeSelection.current !== selectionToken || busy
      || sendingSelection.current === selectionToken) return
    if (!canCommentRef.current) { setRefusal(commentDisabledReason ?? 'Comments are unavailable.'); return }
    const draft = draftStore.read(draftKey)
    const text = draft.text.trim()
    if (!text) { setRefusal('Add some text.'); return }
    setBusy(true)
    sendingSelection.current = selectionToken
    setRefusal(null)
    const operationId = draft.replyOperationId ?? crypto.randomUUID()
    if (!draft.replyOperationId) updateDraft({ ...draft, replyOperationId: operationId })
    const target: ChangeTarget = { issueId, partId: selected?.part_id ?? '' }
    let upload: AbortController | null = null
    try {
      const message = await feature.reply({ projectId, issueId, body: text, mentions, operationId })
      // The reply is on its Issue now, whatever its images or the selection
      // do next: it is reported once, here, for that Issue, and its reads
      // run at once (DF3), and again once its images are up.
      reportChange(target, 'reply')
      if (activeSelection.current !== selectionToken) return
      // Shown at once, before the read that has not landed yet, and kept
      // until a read carries it.
      ownReplies.current.add(message.id)
      writeMessages((current) => mergeMessages(current, [message as MasterNodeTreeIssueMessage]),
        { create: true })
      const capturedFileIds = new Set(draft.files.map((image) => image.id))
      reviseDraft((current) => ({
        ...current,
        text: current.replyOperationId === operationId ? '' : current.text,
        records: current.replyOperationId === operationId ? [] : current.records,
        files: current.files.filter((image) => !capturedFileIds.has(image.id)),
        replyOperationId: current.replyOperationId === operationId ? undefined : current.replyOperationId,
        pendingUploads: draft.files.length > 0
          ? [...(current.pendingUploads ?? []), { messageId: message.id, files: draft.files }]
          : current.pendingUploads,
      }))
      if (draft.files.length === 0) return
      // The confirmed reply is kept, but a permission change while it was in
      // flight cannot start the later image writes.
      if (!canWriteRef.current) return
      const controller = new AbortController()
      upload = controller
      uploadController.current?.abort()
      uploadController.current = controller
      // The images' reads run once the images are through, or once any image
      // is up when they stop short, the selection moving on included.
      let landed = false
      let through = false
      try {
        for (const image of draft.files) {
          try {
            if (await uploadPendingImage({ messageId: message.id, files: draft.files }, image, controller)) {
              landed = true
            }
          } catch (error) {
            if (controller.signal.aborted || activeSelection.current !== selectionToken) return
            const accessLost = issueRefusalIsWriteAccessLoss(error)
            setRefusal('Reply posted, but an image could not be uploaded.')
            if (accessLost) return
          }
        }
        through = true
      } finally {
        if (through || landed) invalidateReadsOf(target.issueId, target.partId, 'images')
      }
    } catch (error) {
      if (activeSelection.current === selectionToken) {
        if (!issueCommandAnswerLost(error)) {
          reviseDraft((current) => current.replyOperationId === operationId
            ? { ...current, replyOperationId: undefined }
            : current)
        }
        if (issueRefusalIsGone(error)) setDeleted(true)
        else {
          rememberAccessLoss(error)
          setRefusal(issueRefusalLine(error, 'comment'))
        }
      }
    } finally {
      if (uploadController.current === upload) uploadController.current = null
      if (sendingSelection.current === selectionToken) sendingSelection.current = null
      if (activeSelection.current === selectionToken) setBusy(false)
    }
  }, [busy, draftKey, draftStore, feature, flushHeldDelete, invalidateReadsOf, issueId, projectId,
    rememberAccessLoss, reportChange, reviseDraft, selected?.part_id, selectionToken, updateDraft,
    uploadPendingImage, commentDisabledReason, writeMessages])

  const retryImages = useCallback(async (messageId: string) => {
    if (!feature?.uploadImage || !issueId || !draftKey || !canWrite || busy
      || activeSelection.current !== selectionToken || sendingSelection.current === selectionToken) return
    const pending = (draftStore.read(draftKey).pendingUploads ?? [])
      .find((item) => item.messageId === messageId)
    if (!pending || pending.files.length === 0) return
    const target: ChangeTarget = { issueId, partId: selected?.part_id ?? '' }
    const controller = new AbortController()
    uploadController.current?.abort()
    uploadController.current = controller
    sendingSelection.current = selectionToken
    setBusy(true)
    setRefusal(null)
    let landed = false
    let through = false
    try {
      for (const image of pending.files) {
        try {
          if (await uploadPendingImage(pending, image, controller)) landed = true
        } catch (error) {
          if (controller.signal.aborted || activeSelection.current !== selectionToken) return
          setRefusal('An image could not be uploaded. Try again.')
          if (issueRefusalIsWriteAccessLoss(error)) return
        }
      }
      through = true
    } finally {
      if (through || landed) reportChange(target, 'images')
      if (uploadController.current === controller) uploadController.current = null
      if (sendingSelection.current === selectionToken) sendingSelection.current = null
      if (activeSelection.current === selectionToken) setBusy(false)
    }
  }, [busy, canWrite, draftKey, draftStore, feature, issueId, reportChange, selected?.part_id, selectionToken,
    uploadPendingImage])

  const removePendingImage = useCallback((messageId: string, imageId: string) => {
    // The image the reply has not taken gives its reservation back, so
    // nothing is left pending for nobody (code 16).
    const image = draftKey ? (draftStore.read(draftKey).pendingUploads ?? [])
      .find((pending) => pending.messageId === messageId)?.files.find((file) => file.id === imageId) : undefined
    if (image && issueId && feature?.removeImageIntent) {
      void feature.removeImageIntent({ projectId, issueId, messageId, operationId: image.operationId })
        .catch(() => {})
    }
    reviseDraft((current) => ({
      ...current,
      pendingUploads: (current.pendingUploads ?? []).map((pending) => pending.messageId === messageId
        ? { ...pending, files: pending.files.filter((file) => file.id !== imageId) }
        : pending),
    }))
  }, [draftKey, draftStore, feature, issueId, projectId, reviseDraft])

  const saveField = useCallback(async (field: EditableIssueField, value: string,
    expectedVersion: string): Promise<boolean> => {
    if (!feature?.updateFields || !issueId || !canWrite || activeSelection.current !== selectionToken) return false
    const target: ChangeTarget = { issueId, partId: selected?.part_id ?? '' }
    setBusy(true)
    setRefusal(null)
    try {
      const payload = { field, value, expectedVersion }
      const result = await commands.current!.run('viewer-field', issueId, payload, (operationId) => (
        feature.updateFields!({ projectId, issueId, field, value, expectedVersion, operationId })
      ))
      const shown = activeSelection.current === selectionToken
      if (shown) {
        holdAnswer(issueId, result)
        setConflict(null)
      }
      reportChange(target, 'field')
      return shown
    } catch (error) {
      if (activeSelection.current !== selectionToken) return false
      if (issueRefusalIsStale(error) && feature.readIssue) {
        try {
          const fresh = await feature.readIssue({ issueId, messageLimit: 1, attachmentLimit: 100 })
          if (activeSelection.current !== selectionToken) return false
          queryClient.setQueryData(detailKey(issueId), fresh)
          setConflict({ field, mine: value, saved: fresh[field] ?? null, savedVersion: fresh.updated_at })
        } catch (followupError) {
          if (!applyProtectedReadFailure(followupError, selectionToken)) {
            setRefusal('Could not load the saved issue. Try again.')
          }
        }
      } else if (issueRefusalIsGone(error)) setDeleted(true)
      else {
        rememberAccessLoss(error)
        setRefusal(issueRefusalLine(error, field === 'severity' ? 'severity' : 'edit'))
      }
      return false
    } finally {
      if (activeSelection.current === selectionToken) setBusy(false)
    }
  }, [applyProtectedReadFailure, canWrite, detailKey, feature, holdAnswer, issueId, projectId, queryClient,
    rememberAccessLoss, reportChange, selected?.part_id, selectionToken])

  const saveComment = useCallback(async (commentId: string, value: string,
    mentions: readonly string[], expectedVersion: string): Promise<boolean> => {
    if (!feature?.editComment || !issueId || !canCommentRef.current || activeSelection.current !== selectionToken) return false
    const target: ChangeTarget = { issueId, partId: selected?.part_id ?? '' }
    const payload = { value, mentions, expectedVersion }
    setBusy(true)
    // The save speaks in its own editor; the view's line keeps what it says.
    setReplyRefusal(null)
    try {
      const message = await commands.current!.run('viewer-comment-edit', commentId, payload,
        (operationId) => feature.editComment!({ projectId, issueId, commentId,
          body: value, mentions, expectedVersion, operationId }))
      const shown = activeSelection.current === selectionToken
      if (shown) {
        writeMessages((current) => current.map((item) => item.id === commentId ? message : item))
        setCommentConflict(null)
      }
      reportChange(target, 'comment-edit')
      return shown
    } catch (error) {
      if (activeSelection.current !== selectionToken) return false
      if (commentRefusalIsStale(error)) {
        try {
          const fresh = (await readEveryMessage(feature, issueId, new AbortController().signal))
            .find((item) => item.id === commentId)
          if (activeSelection.current !== selectionToken) return false
          if (fresh) setCommentConflict({ id: commentId, mine: value, mentions, saved: fresh })
          else {
            writeMessages((current) => current.filter((item) => item.id !== commentId))
            setRefusal('This reply was deleted.')
          }
        } catch (followupError) {
          if (!applyProtectedReadFailure(followupError, selectionToken)) {
            setReplyRefusal({ commentId, kind: 'edit', line: 'Could not load the saved reply. Try again.' })
          }
        }
      } else if (issueRefusalIsGone(error)) {
        // The reply, and its editor, leave the view: the view's line says why.
        writeMessages((current) => current.filter((item) => item.id !== commentId))
        setRefusal('This reply was deleted.')
      }
      else {
        rememberAccessLoss(error)
        setReplyRefusal({ commentId, kind: 'edit', line: issueRefusalLine(error, 'edit') })
      }
      return false
    } finally {
      if (activeSelection.current === selectionToken) setBusy(false)
    }
  }, [applyProtectedReadFailure, feature, issueId, projectId, rememberAccessLoss, reportChange,
    selected?.part_id, selectionToken, writeMessages])

  /**
   * Delete an own reply, held for its Undo: see `heldDelete` above. A reply
   * whose delete is already held, hidden behind it or sent, or that is
   * already deleted, takes no second one (null).
   */
  const deleteComment = useCallback((commentId: string): SelectedIssueHeldDelete | null => {
    if (!feature?.deleteComment || !issueId || !canCommentRef.current || activeSelection.current !== selectionToken) return null
    if (replyDeletesOut.current.has(commentId) || deletedReplies.current.get(issueId)?.has(commentId)) return null
    void flushHeldDelete()
    replyDeletesOut.current.add(commentId)
    setRefusal(null)
    setReplyRefusal(null)
    setHiddenReplies((held) => new Set([...held, commentId]))
    let settle!: (outcome: 'sent' | 'undone') => void
    const settled = new Promise<'sent' | 'undone'>((resolve) => { settle = resolve })
    const held: HeldReplyDelete = {
      commentId, issueId, partId: selected?.part_id ?? '', projectId, actorId, organizationId,
      send: feature.deleteComment, settle, timer: setTimeout(flushHeldDelete, ISSUE_ARCHIVE_UNDO_MS),
    }
    heldDelete.current = held
    return {
      commentId,
      settled,
      undo: () => {
        if (heldDelete.current !== held) return false
        releaseHeldDelete()
        return true
      },
    }
  }, [actorId, feature, flushHeldDelete, issueId, organizationId, projectId, releaseHeldDelete,
    selected?.part_id, selectionToken])

  // An archived Issue's version, held for its toast's Undo (R127): the list
  // row that carried it leaves the bucket on show. It is let go once the
  // Issue is restored and once the Undo has run out, so a session's archives
  // do not pile up.
  const archivedVersions = useRef(new Map<string, { version: string; at: number }>())
  const holdArchivedVersion = useCallback((targetId: string, version: string) => {
    const now = Date.now()
    for (const [id, held] of archivedVersions.current) {
      if (now - held.at > ISSUE_ARCHIVE_UNDO_MS) archivedVersions.current.delete(id)
    }
    archivedVersions.current.set(targetId, { version, at: now })
  }, [])

  /**
   * The newest version of the Issue this card knows, for a command's
   * `expected_version` (G4 fix 3): the archive
   * answer held for the Undo, the Issue's own read, then the list row. A
   * command never carries a version the card has already seen past.
   */
  const issueVersionSeen = useCallback((targetId: string): string | null => {
    const shown = targetId === issueId
    const read = shown ? queryClient.getQueryData<MasterNodeTreeIssueProjection>(detailKey(targetId)) : undefined
    return newestIssueVersion(
      archivedVersions.current.get(targetId)?.version,
      read?.id === targetId ? read.updated_at : null,
      shown ? selected?.updated_at : null,
    )
  }, [detailKey, issueId, queryClient, selected?.updated_at])

  /**
   * A lifecycle command whose answer was lost may have landed (G4 fix 1,
   * Runtime `judgeLostIssueCommand`): the Issue is read once and the read is
   * the judge. In the state the command asked for, the command is done and
   * its identity is let go; anything else, a failed read included, keeps the
   * identity, so the same button replays the same command. A delete has
   * landed when the read is a 404; any other command's 404 says the Issue is
   * gone, and that is what the card says, not a retry line.
   */
  const judgeLostCommand = useCallback(async (error: unknown, action: SelectedIssueLifecycle,
    targetId: string, store: IssueCommandIdentities): Promise<MasterNodeTreeIssueProjection | 'deleted' | null> => {
    if (!issueCommandAnswerLost(error) || !feature?.readIssue) return null
    let read: MasterNodeTreeIssueProjection
    try {
      read = await feature.readIssue({ issueId: targetId, messageLimit: 1, attachmentLimit: 100 })
    } catch (cause) {
      if (!issueRefusalIsGone(cause)) return null
      store.settle(`viewer-${action}`, targetId)
      if (action !== 'delete') throw cause
      return 'deleted'
    }
    if (action === 'delete' || !issueCommandLanded({ verb: action }, read)) return null
    store.settle(`viewer-${action}`, targetId)
    return read
  }, [feature])

  /** One lifecycle command on an Issue, under its identity, judged when its answer is lost. */
  const runLifecycle = useCallback(async (targetId: string, action: SelectedIssueLifecycle,
    statusMessage?: string): Promise<MasterNodeTreeIssueProjection | 'deleted'> => {
    const store = commands.current!
    const expectedVersion = action === 'delete' ? null : issueVersionSeen(targetId)
    const payload = { action, expectedVersion, statusMessage: statusMessage ?? null }
    const run = <T,>(execute: (operationId: string) => Promise<T>) => (
      store.run(`viewer-${action}`, targetId, payload, execute)
    )
    try {
      if (action === 'delete') {
        await run((operationId) => feature!.delete({ projectId, issueId: targetId, operationId }))
        return 'deleted'
      }
      return action === 'archive'
        ? await run((operationId) => feature!.archive({ projectId, issueId: targetId, operationId,
          expectedVersion }))
        : action === 'restore'
          ? await run((operationId) => feature!.restore({ projectId, issueId: targetId, operationId,
            expectedVersion }))
          : await run((operationId) => feature!.setStatus({ projectId, issueId: targetId, operationId,
            status: action === 'close' ? 'resolved' : 'open',
            ...(statusMessage !== undefined ? { statusMessage } : {}),
            expectedVersion }))
    } catch (error) {
      // A delete the server answers with "gone" is done: someone else's
      // delete beat this one (G4 F4, contract §6).
      if (action === 'delete' && issueRefusalIsGone(error)) return 'deleted'
      const judged = await judgeLostCommand(error, action, targetId, store)
      if (!judged) throw error
      return judged
    }
  }, [feature, issueVersionSeen, judgeLostCommand, projectId])

  /** The selected Issue's close, reopen, archive, restore or delete, and its answer. */
  const settleLifecycle = useCallback(async (action: SelectedIssueLifecycle,
    statusMessage?: string): Promise<MasterNodeTreeIssueProjection | 'deleted' | null> => {
    if (!feature || !issueId || !issue || !canWrite || activeSelection.current !== selectionToken) return null
    const target: ChangeTarget = { issueId, partId: selected?.part_id ?? '' }
    const title = issue.title
    setBusy(true)
    setRefusal(null)
    try {
      const result = await runLifecycle(issueId, action, statusMessage)
      if (result === 'deleted') {
        if (activeSelection.current === selectionToken) setDeleted(true)
      } else {
        if (action === 'archive') holdArchivedVersion(issueId, result.updated_at)
        if (action === 'restore') archivedVersions.current.delete(issueId)
        if (activeSelection.current === selectionToken) holdAnswer(issueId, result)
      }
      reportChange(target, action, result === 'deleted' ? undefined : result)
      return result
    } catch (error) {
      const gone = issueRefusalIsGone(error)
      const line = issueRefusalLine(error, action === 'close' ? 'close'
        : action === 'reopen' ? 'reopen' : action === 'archive' ? 'archive'
          : action === 'restore' ? 'restore' : 'delete')
      if (activeSelection.current === selectionToken) {
        if (gone) setDeleted(true)
        else {
          rememberAccessLoss(error)
          // A refused Archive is an error toast, as the ruling has it (DF15,
          // G4 F4): the "…" it was pressed in has closed. Every other verb
          // says its refusal where it was pressed.
          if (action !== 'archive') setRefusal(line)
        }
      }
      // Once the person has moved on, the toast names the Issue it was
      // about (DF20).
      if (action === 'archive' && !gone) {
        if (activeSelection.current === selectionToken) toast.error(line)
        else toast.error(line, { description: title })
      }
      // "This issue changed": the Issue is read again, so the same button
      // retries with the newer version (principle 13, G4 F4; the canvas's
      // `onRefetchIssue`), whatever the selection did meanwhile.
      if (!gone && issueRefusalIsStale(error)) invalidateReadsOf(target.issueId, target.partId, null)
      return null
    } finally {
      if (activeSelection.current === selectionToken) setBusy(false)
    }
  }, [canWrite, feature, holdAnswer, holdArchivedVersion, invalidateReadsOf, issue, issueId, rememberAccessLoss,
    reportChange, runLifecycle, selected?.part_id, selectionToken])

  /**
   * Close, reopen, restore or delete the selected Issue. An archive goes
   * through `archive()`, whose answer carries the toast's Undo (R127), so no
   * archive is made without one.
   */
  // The selection whose archive is out, its wait for a held delete included:
  // it holds that selection's other lifecycle verbs, as its busy does.
  const archivePending = useRef<string | null>(null)
  const changeLifecycle = useCallback(async (action: Exclude<SelectedIssueLifecycle, 'archive'>,
    statusMessage?: string): Promise<boolean> => {
    if (archivePending.current === selectionToken) return false
    return Boolean(await settleLifecycle(action, statusMessage)) && activeSelection.current === selectionToken
  }, [selectionToken, settleLifecycle])

  /**
   * The archive toast's Undo (R127): the restore of the Issue it archived,
   * wherever the view is by then, under the version the archive answered.
   * It goes through the side card's command hook, as the canvas's does: a
   * second press while it is out is ignored, and a refusal is one line,
   * said in a toast because the toast it was pressed in has gone; the
   * Issue's own Restore retries it under the same identity (principle 13).
   */
  const undoArchive = useIssueCommand('restore', async (targetId: string, partId: string) => {
    const token = selectionToken
    const shown = targetId === issueId
    if (shown) { setBusy(true); setRefusal(null) }
    try {
      const restored = await runLifecycle(targetId, 'restore')
      archivedVersions.current.delete(targetId)
      if (shown && activeSelection.current === token) {
        if (restored === 'deleted') setDeleted(true)
        else holdAnswer(targetId, restored)
      }
      invalidateReadsOf(targetId, partId, 'restore')
      onIssueChangedRef.current?.({
        kind: 'restore', issueId: targetId, ...(restored !== 'deleted' ? { answer: restored } : {}),
      })
      return restored
    } catch (error) {
      if (shown && activeSelection.current === token) {
        if (issueRefusalIsGone(error)) setDeleted(true)
        else rememberAccessLoss(error)
      }
      // Read again, so the Issue's own Restore retries with the newer version.
      if (issueRefusalIsStale(error)) invalidateReadsOf(targetId, partId, null)
      throw error
    } finally {
      if (shown && activeSelection.current === token) setBusy(false)
    }
  }, {
    announce: (line) => { toast.error(line) },
    blocked: () => !feature,
  })
  const runUndoArchive = undoArchive.run

  /** Archive the selected Issue; the answer carries what its toast says and its Undo. */
  const archive = useCallback(async (): Promise<SelectedIssueArchived | null> => {
    if (archivePending.current === selectionToken || !feature || !issueId || !issue || !canWrite
      || activeSelection.current !== selectionToken) return null
    // Busy from the press, the wait for a held delete included, so a second
    // Archive, Close or Delete cannot start a second command and toast.
    archivePending.current = selectionToken
    setBusy(true)
    try {
      // A held reply delete goes out, and is answered, before the Issue is
      // archived: an archived Issue's replies are frozen. A refused one stops
      // the archive, and its line stays where it was said.
      const deleteOutcome = await flushHeldDelete()
      if (deleteOutcome === 'refused') return null
      // The server's delete moves the Issue's version: the Issue is read
      // again, so the archive carries the version after it.
      if (deleteOutcome === 'deleted') {
        await queryClient.refetchQueries({ queryKey: detailKey(issueId), exact: true })
      }
      const before = issue.task_counts
      const partId = selected?.part_id ?? ''
      const archived = await settleLifecycle('archive')
      if (!archived || archived === 'deleted') return null
      return {
        issueId,
        scrapped: issueArchiveScrapped(before, archived.task_counts),
        undo: () => runUndoArchive(issueId, partId),
      }
    } finally {
      if (archivePending.current === selectionToken) archivePending.current = null
      if (activeSelection.current === selectionToken) setBusy(false)
    }
  }, [canWrite, detailKey, feature, flushHeldDelete, issue, issueId, queryClient, runUndoArchive,
    selected?.part_id, selectionToken, settleLifecycle])

  return {
    // The detail read failed for this selection: a cached failure from an
    // earlier open says nothing about it (`detailError` above).
    issue, gone, detailPending, detailError: detailError !== null,
    retryDetail: detail.refetch,
    // The replies read's only retry: the app turns automatic retries off.
    retryReplies: replyRead.refetch,
    presentation, repliesRead,
    draft: currentDraft, updateDraft, send, retryImages, removePendingImage, saveField, changeLifecycle, archive,
    conflict, clearConflict: () => setConflict(null), busy, refusal,
    replyRefusal, clearReplyRefusal: () => setReplyRefusal(null),
    noteReplyRefusalToasted,
    // A card's reply list says it is on show while it is mounted (DF21).
    showReplyList,
    acknowledgeReplies,
    commentConflict, clearCommentConflict: () => setCommentConflict(null), saveComment, deleteComment,
    flushHeldDelete,
    useSavedComment: () => {
      if (!commentConflict) return
      writeMessages((current) => current.map((item) => (
        item.id === commentConflict.id ? commentConflict.saved : item
      )))
      setCommentConflict(null)
    },
    canRead, readDisabledReason,
    canWrite, writeDisabledReason,
    canComment, commentDisabledReason,
    actorId, feature, getImageUrl: feature?.getImageUrl ? getImageUrl : undefined,
    reportCommandRefusal, selectionToken, detailKey,
    clearDraft: () => {
      if (draftKey && activeSelection.current === selectionToken) {
        draftStore.clear(draftKey)
        setDraftRevision((v) => v + 1)
      }
    },
  }
}

export type ViewerIssueDiscussionSession = ReturnType<typeof useViewerIssueDiscussion>

/**
 * The selected-Issue controller by the name both cards know it by: the
 * viewer's sidecard and the canvas side card drive their open Issue through it.
 */
export const useSelectedIssue = useViewerIssueDiscussion
export type SelectedIssueSession = ViewerIssueDiscussionSession
