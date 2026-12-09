import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { useDraft, usePartRevisions, type DraftDetail } from '@/features/drafts'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import type { MasterNodeTreeSnapshotTarget, MasterNodeTreeViewerModelUpload } from '../snapshot-collaboration/types'
import { FILES_LOCKED_LINE, filesFrozenLine } from './lib/files-standing'
import { slotUploadLine } from './lib/slot-upload-line'
import type { MasterNodeTreeRelatedAuthority } from './lib/upload-batch'
import {
  masterNodeTreeSlotUploadStore,
  slotTargetKey,
  slotUploadsFor,
  wrongTypeLine,
  type MasterNodeTreeSlotFileUploadPort,
  type MasterNodeTreeSlotTargetRef,
} from './slot-upload-store'
import { masterNodeTreeSlotForFile } from './use-master-node-tree-slot-files'

export type MasterNodeTreeViewerModelUploadStanding =
  | { kind: 'open'; target: MasterNodeTreeSlotTargetRef }
  /** `closedLine` is what a pick that lands now says (the side card's `scopeClosedLine`), or null to say nothing. */
  | { kind: 'dead'; reason: string | null; closedLine: string | null }

const DRAFT_IN_REVIEW_LINE = 'This draft is in review.'
const DRAFT_CLOSED_LINE = 'That draft is no longer open.'

function dead(reason: string | null, closedLine: string | null): MasterNodeTreeViewerModelUploadStanding {
  return { kind: 'dead', reason, closedLine }
}

/**
 * Where "Add a STEP file" puts the model (card 4.3b; PK24 A, 49 13A, 49 14A), read as the side card's Files region
 * reads its 2D/3D row (R223, R263, R336): the shown open draft, or the node's own first revision while the revisions
 * read says it takes files. Otherwise dead with the region's reason: locked in review, frozen on Rev N, or the file
 * authority's refusal; with no reason while the read it waits on is out. A slot that already holds a model is dead
 * with no words (4.3b review fix 1): a second model goes through the side card's Replace, never around it.
 */
export function masterNodeTreeViewerModelUploadStanding({
  target,
  authority,
  revisions,
  draft,
  revisionHoldsModel = false,
}: {
  target: Pick<MasterNodeTreeSnapshotTarget, 'partId' | 'nodeId' | 'draftId'>
  authority: MasterNodeTreeRelatedAuthority
  /** The node's revisions read, or null while it is out. */
  revisions: {
    partId: string
    revisions: readonly { releaseNodeId: string; revisionNumber: number; filesEditable: boolean }[]
  } | null
  /** The shown draft's read, or null while it is out (only read with a draft on show). */
  draft: Pick<DraftDetail, 'id' | 'partId' | 'state' | 'files' | 'keptModel'> | null
  /** The node's own revision holds a model now (its promoted Check-in's files, as the route reads them). */
  revisionHoldsModel?: boolean
}): MasterNodeTreeViewerModelUploadStanding {
  // No file authority: the region offers the reader nothing, and the button says why.
  if (!authority.canUploadAndAssociate && !authority.canRemove) {
    return dead(authority.uploadDisabledReason, authority.uploadDisabledReason)
  }
  let place: MasterNodeTreeSlotTargetRef
  if (target.draftId) {
    if (!draft || draft.id !== target.draftId || draft.partId !== target.partId) return dead(null, DRAFT_CLOSED_LINE)
    if (draft.state === 'in_review') return dead(FILES_LOCKED_LINE, DRAFT_IN_REVIEW_LINE)
    if (draft.state !== 'open') return dead(null, DRAFT_CLOSED_LINE)
    if (draft.keptModel || draft.files.some((file) => file.slot === 'model')) return dead(null, null)
    place = { kind: 'draft', draftId: draft.id }
  } else {
    const record = revisions?.partId === target.partId
      ? revisions.revisions.find((candidate) => candidate.releaseNodeId === target.nodeId) ?? null
      : null
    if (!record) return dead(null, null)
    if (!record.filesEditable) {
      return dead(filesFrozenLine('2d3d', record.revisionNumber), `Rev ${record.revisionNumber} is read only now.`)
    }
    if (revisionHoldsModel) return dead(null, null)
    place = { kind: 'first-revision', revisionNumber: record.revisionNumber }
  }
  if (!authority.canUploadAndAssociate) return dead(authority.uploadDisabledReason, authority.uploadDisabledReason)
  return { kind: 'open', target: place }
}

/**
 * The no-model state's "Add a STEP file" (card 4.3b): the side card's 2D/3D model upload, through the session's slot
 * store, so the Files region shows the same upload and its row on the way back, and a failure while the node's card
 * is not shown is said once as a toast (the store's own rule). Null with no no-model view on show.
 */
export function useMasterNodeTreeViewerModelUpload({
  projectId,
  partName,
  target,
  authority,
  revisionHoldsModel = false,
  uploadSlotFile,
  onLanded,
}: {
  projectId: string
  partName: string
  /** The no-model view on show, or null. */
  target: MasterNodeTreeSnapshotTarget | null
  authority: MasterNodeTreeRelatedAuthority
  /** The node's own revision holds a model now (the route's read of its promoted Check-in). */
  revisionHoldsModel?: boolean
  uploadSlotFile?: MasterNodeTreeSlotFileUploadPort
  /** The reads a landed model changes, so the viewer can move to it. */
  onLanded?: () => unknown
}): MasterNodeTreeViewerModelUpload | null {
  const queryClient = useQueryClient()
  const store = masterNodeTreeSlotUploadStore(queryClient)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const partId = target?.partId ?? null
  const revisionsRead = usePartRevisions(projectId, target && !target.draftId ? partId : null)
  const draftRead = useDraft(projectId, partId, target?.draftId ?? null)
  const standing = target
    ? masterNodeTreeViewerModelUploadStanding({
        target,
        authority,
        revisions: revisionsRead.data ?? null,
        draft: draftRead.data ?? null,
        revisionHoldsModel,
      })
    : null
  const place = standing?.kind === 'open' ? standing.target : null
  const placeKey = partId && place ? slotTargetKey(partId, place) : null
  const deadReason = standing?.kind === 'dead' ? standing.reason : null
  const upload = placeKey ? slotUploadsFor(snapshot, placeKey).model ?? null : null
  // From the pick until the landed model is read (4.3b review fix 1): the store lets a landed job go before the reads
  // it changed are back, and the slot must not look empty in between.
  const [settling, setSettling] = useState<string | null>(null)
  const running = upload?.status === 'uploading' || upload?.status === 'saving' ? upload : null
  const busy = running !== null || (settling !== null && settling === placeKey)
  // The model slot's own words while it runs (62.32 B; SideCardSlotFiles): "Uploading · N%", then "Adding…".
  const line = running ? slotUploadLine(running) : busy ? 'Adding…' : null
  // The latest standing and hooks, read when a file is picked: a re-read of the same standing keeps `choose`.
  const latest = useRef({ standing, onLanded, uploadSlotFile, busy })
  useLayoutEffect(() => { latest.current = { standing, onLanded, uploadSlotFile, busy } })
  const choose = useCallback((file: File) => {
    const now = latest.current
    if (!partId || !now.standing) return
    if (masterNodeTreeSlotForFile(file) !== 'model') {
      toast(wrongTypeLine(file.name, 'model'))
      return
    }
    // The revision froze, the draft went to review or ended while the picker was open: nothing is sent, and the
    // side card's line says why (4.3b review fix 3).
    if (now.standing.kind !== 'open') {
      if (now.standing.closedLine) toast(now.standing.closedLine)
      return
    }
    // One model at a time: a running upload is never replaced from here.
    if (!now.uploadSlotFile || now.busy) return
    const key = slotTargetKey(partId, now.standing.target)
    setSettling(key)
    void store.start({
      projectId,
      partId,
      partName,
      slot: 'model',
      target: now.standing.target,
      file,
      versionOf: null,
      line: null,
      upload: now.uploadSlotFile,
    }).then(async (outcome) => {
      if (outcome.status === 'landed') {
        try {
          await latest.current.onLanded?.()
        } catch {
          // A failed read leaves the slot as last read; the button follows the next one.
        }
        // A query's observers hear its new data a task after its refetch settles: wait for that render.
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      setSettling((current) => (current === key ? null : current))
    })
  }, [partId, partName, projectId, setSettling, store])
  const shown = standing !== null
  return useMemo((): MasterNodeTreeViewerModelUpload | null => {
    if (!shown) return null
    if (!placeKey || !uploadSlotFile) return { enabled: false, reason: placeKey ? null : deadReason, choose }
    return { enabled: true, choose, busy, line }
  }, [busy, choose, deadReason, line, placeKey, shown, uploadSlotFile])
}
