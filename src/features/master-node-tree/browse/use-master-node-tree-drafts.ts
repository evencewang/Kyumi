import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { partTreeKey, projectPartsKey, projectTreeKey } from '@/features/_shared'

import {
  draftAnswerLost,
  draftRefusalLine,
  newDraftCommandIdentity,
  partWindowsKey,
  startDraftRuntime,
  usePartRevisions,
  type DraftCommandIdentity,
  type DraftStageFootMessage,
  type DraftSummary,
} from '@/features/drafts'
import type { NewDraftOutcome, NewDraftValues, UprevRequest } from '@/features/uprev'

import { masterNodeTreePartCollaborationKeyPrefix } from '../lib/revision-collaboration-query'
import { masterNodeTreeProjectSummariesKeyPrefix } from '../lib/revision-summary-query'
import { masterNodeTreePartActivityKeyPrefix } from '../side-card/lib/activity'

const DRAFT_ENDED = 'That draft is no longer open.'
const READ_FAILED = 'Couldn’t read the drafts. Try again.'

interface ShownDraft {
  partId: string
  draft: DraftSummary
  /** When it was shown: a read fetched later that lacks it means it is gone. */
  at: number
}

/**
 * The drafts of the selected node (10-drafts): the revisions read
 * (`GET /parts/{id}/revisions`), the draft the stage shows in place of a
 * revision, the drafts window, the New draft window (03b) and the start of a
 * draft. A draft is shown only while its node stays selected and the read
 * still lists it; a start sends the window's base, number and name and lands
 * on the new draft.
 */
export function useMasterNodeTreeDrafts({
  projectId,
  partId,
}: {
  projectId: string | null
  /** The selected node. */
  partId: string | null
}) {
  const queryClient = useQueryClient()
  const revisions = usePartRevisions(projectId, partId)
  const read = revisions.data?.partId === partId ? revisions.data : undefined
  const drafts: readonly DraftSummary[] = read?.drafts ?? []
  const [shown, setShown] = useState<ShownDraft | null>(null)
  // The New draft window's node (03b): Up-rev with no draft, or the drafts window's New draft tile.
  const [newDraftPartId, setNewDraftPartId] = useState<string | null>(null)
  // Opened from the drafts window's tile: that tile is gone once it shuts, so
  // a Cancel returns focus to the node's card, as Create draft does.
  const [newDraftFromTile, setNewDraftFromTile] = useState(false)
  // Leaving the node closes it, nothing made.
  if (newDraftPartId !== null && newDraftPartId !== partId) setNewDraftPartId(null)
  // One flag for a start on its way, from the revisions read Up-rev waits for
  // to the draft landing: the verb is busy and dead while it is set, from the
  // mouse or the keyboard, so a start is sent once.
  const inFlight = useRef(false)
  const [busyPartId, setBusyPartId] = useState<string | null>(null)
  const hold = useCallback((forPartId: string) => {
    if (inFlight.current) return false
    inFlight.current = true
    setBusyPartId(forPartId)
    return true
  }, [])
  const letGo = useCallback(() => {
    inFlight.current = false
    setBusyPartId(null)
  }, [])
  // A start whose answer was lost is sent again as the same command.
  const startIdentity = useRef<{ key: string; identity: DraftCommandIdentity } | null>(null)

  // The draft on show: the read's copy, or the start's answer until the read
  // catches up. Leaving the node, or a read that no longer lists it (deleted,
  // released), shows the node's revision again; one someone else ended says
  // so once.
  const listed = shown ? drafts.find((draft) => draft.id === shown.draft.id) : undefined
  const gone = shown !== null && !listed && revisions.dataUpdatedAt > shown.at
  const [ended, setEnded] = useState<string | null>(null)
  if (shown && (shown.partId !== partId || gone)) {
    if (gone && shown.partId === partId) setEnded(shown.draft.id)
    setShown(null)
  }
  const shownDraft = shown && shown.partId === partId && !gone ? listed ?? shown.draft : null
  useEffect(() => {
    if (ended) toast(DRAFT_ENDED, { id: `draft-ended-${ended}` })
  }, [ended])

  // The window closes when its node has no draft left, whoever emptied it.
  const [windowPartId, setWindowPartId] = useState<string | null>(null)
  if (windowPartId !== null && read && read.partId === windowPartId && read.drafts.length === 0) {
    setWindowPartId(null)
  }

  // The stage-foot message belongs to the draft on show (R117, R151): it
  // goes when the draft does, or when the node is left. An answer's line
  // belongs to the node instead, since the approver rarely shows the draft:
  // it goes when the node is left.
  const [foot, setFoot] = useState<{
    draftId: string | null
    partId: string | null
    message: DraftStageFootMessage
  } | null>(null)
  if (foot && (foot.draftId !== null ? foot.draftId !== shownDraft?.id : foot.partId !== partId)) setFoot(null)

  // Opening a draft whose line moved says where it goes now, once (R151).
  const showDraft = useCallback((forPartId: string, draft: DraftSummary) => {
    setShown({ partId: forPartId, draft, at: Date.now() })
    setFoot(draft.lineMoved
      ? { draftId: draft.id, partId: forPartId, message: { kind: 'moved', toRevision: draft.lineMoved.toRevision } }
      : null)
  }, [])
  const clearShownDraft = useCallback(() => setShown(null), [])
  // A draft deleted or released here goes without a word: "That draft is no
  // longer open." is for someone else's act.
  const forgetDraft = useCallback((draftId: string) => {
    setShown((current) => (current?.draft.id === draftId ? null : current))
  }, [])

  // After the viewer's own up-rev command (the workspace closes its window
  // first): what its event refetches, now (R157), and a released draft goes
  // without a word.
  const settleUprev = useCallback(async (
    forPartId: string,
    ask: Pick<UprevRequest, 'draftId' | 'state'>,
    /** An answer's line on the node ("Sent back to Alex C."), when the host has one to say. */
    say?: DraftStageFootMessage,
  ) => {
    const released = ask.state === 'approved'
    if (released) forgetDraft(ask.draftId)
    // "Up-rev withdrawn. Every approver is asked again when you send." on
    // the draft on show (R113); it goes with the draft, as every foot does.
    if (ask.state === 'withdrawn') setFoot({ draftId: ask.draftId, partId: forPartId, message: { kind: 'withdrawn' } })
    else if (say) setFoot({ draftId: null, partId: forPartId, message: say })
    if (!projectId) return
    // A released draft is gone: its own read (`[…windows, 'draft', id]`),
    // still mounted until the stage lets it go, is not asked again.
    await queryClient.invalidateQueries({
      queryKey: partWindowsKey(projectId, forPartId),
      predicate: (query) => !(released && query.queryKey[3] === 'draft' && query.queryKey[4] === ask.draftId),
    })
    await Promise.all([
      ['mnt-saved-structure'],
      projectTreeKey(projectId),
      projectPartsKey(projectId),
      masterNodeTreeProjectSummariesKeyPrefix(projectId),
      partTreeKey(forPartId),
      masterNodeTreePartCollaborationKeyPrefix(projectId, forPartId),
      masterNodeTreePartActivityKeyPrefix(projectId, forPartId),
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })))
  }, [forgetDraft, projectId, queryClient])

  // The start itself (03b): the New draft window's base, number and name, no
  // carry field (8 Oct: nothing comes from the base). One flag holds a start
  // on its way, so a double press sends once; a start whose answer was lost
  // is sent again as the same command. The window words a refusal.
  const createDraft = useCallback(async (
    forPartId: string,
    values: NewDraftValues,
  ): Promise<NewDraftOutcome | null> => {
    if (!projectId || !hold(forPartId)) return null
    const key = JSON.stringify([forPartId, values.fromReleaseNodeId, values.toRevision, values.name])
    if (startIdentity.current?.key !== key) {
      startIdentity.current = { key, identity: newDraftCommandIdentity() }
    }
    try {
      const draft = await startDraftRuntime({
        partId: forPartId,
        fromReleaseNodeId: values.fromReleaseNodeId,
        toRevision: values.toRevision,
        name: values.name,
        identity: startIdentity.current.identity,
      })
      startIdentity.current = null
      setWindowPartId(null)
      // Lands on the draft, with no foot and no toast (03b).
      setShown({ partId: forPartId, draft, at: Date.now() })
      // The first draft freezes the initial open release. Cancel old graph
      // reads so a late initial_open response cannot refill an Infinity cache.
      await queryClient.cancelQueries({ queryKey: ['mnt-saved-structure'] })
      queryClient.removeQueries({ queryKey: ['mnt-saved-structure'] })
      await Promise.all([
        partWindowsKey(projectId, forPartId),
        partTreeKey(forPartId),
        projectTreeKey(projectId),
        projectPartsKey(projectId),
        masterNodeTreeProjectSummariesKeyPrefix(projectId),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })))
      return { landed: true }
    } catch (error) {
      if (!draftAnswerLost(error)) startIdentity.current = null
      return { landed: false, error }
    } finally {
      letGo()
    }
  }, [hold, letGo, projectId, queryClient])

  // New draft (the drafts window's tile): the New draft window, in place of the drafts window.
  const openNewDraft = useCallback((forPartId: string) => {
    if (inFlight.current) return
    setWindowPartId(null)
    setNewDraftFromTile(true)
    setNewDraftPartId(forPartId)
  }, [])

  // Up-rev on the latest revision (R78, 03a): the drafts window when the node
  // has drafts, else the New draft window (03b). The read decides, fetched
  // again if stale; the verb is busy while it reads.
  const { isStale, refetch } = revisions
  const revise = useCallback(async (forPartId: string) => {
    if (!projectId || forPartId !== partId || !hold(forPartId)) return
    try {
      const fresh = read && !isStale ? { data: read, error: null } : await refetch()
      if (!fresh.data || fresh.error) {
        toast.error(draftRefusalLine(fresh.error, READ_FAILED), { id: 'draft-start' })
        return
      }
      if (fresh.data.drafts.length > 0) setWindowPartId(forPartId)
      else {
        setNewDraftFromTile(false)
        setNewDraftPartId(forPartId)
      }
    } finally {
      letGo()
    }
  }, [hold, isStale, letGo, partId, projectId, read, refetch])

  return {
    revisions: read?.revisions ?? null,
    /** Where the revisions read stands for this node; `none` with no project. */
    revisionsStatus: !projectId || !partId ? 'none' as const
      : read ? 'ready' as const
        : revisions.isError ? 'error' as const : 'pending' as const,
    drafts,
    shownDraft,
    showDraft,
    clearShownDraft,
    forgetDraft,
    windowOpen: windowPartId !== null && windowPartId === partId,
    closeWindow: useCallback(() => setWindowPartId(null), []),
    /** When the revisions read last answered: a window's draft it lacks is gone. */
    draftsReadAt: read ? revisions.dataUpdatedAt : 0,
    draftsPartId: read?.partId ?? null,
    settleUprev,
    /** The New draft window stands over the selected node (03b). */
    newDraftOpen: newDraftPartId !== null && newDraftPartId === partId,
    /** The New draft window was opened from the drafts window's tile. */
    newDraftFromTile,
    openNewDraft,
    closeNewDraft: useCallback(() => setNewDraftPartId(null), []),
    createDraft,
    /** A start of this node's draft is on its way. */
    busy: busyPartId !== null && busyPartId === partId,
    revise,
    foot: foot?.message ?? null,
  }
}
