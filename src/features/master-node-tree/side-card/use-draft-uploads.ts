import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import {
  newDraftCommandIdentity,
  partWindowsKey,
  putDraftFileRuntime,
  useDraft,
  type DraftCommandIdentity,
  type DraftDetail,
} from '@/features/drafts'
import type { UprevDraftUpload, UprevDraftUploads } from '@/features/uprev'

import type { MasterNodeTreeRelatedAuthority } from './lib/upload-batch'
import { RELATED_AUTHORITY_UNAVAILABLE_REASON } from './lib/upload-batch'
import {
  masterNodeTreeSlotUploadStore,
  slotTargetKey,
  slotUploadsFor,
  type MasterNodeTreeSlot,
  type MasterNodeTreeSlotFileUploadPort,
} from './slot-upload-store'
import type { MasterNodeTreeProjectFileUploadPort } from './use-master-node-tree-side-card-data'
import { useMasterNodeTreeRelatedUploadBatch } from './use-master-node-tree-related-upload-batch'
import { masterNodeTreeSlotForFile } from './use-master-node-tree-slot-files'

const SLOTS: readonly MasterNodeTreeSlot[] = ['model', 'drawing']

/**
 * The slot a file takes in the commit window: a STEP the model; a PDF, PNG or
 * JPG the drawing, as New part takes a drawing (the zone's types line, Jimmy
 * 01b/02a; the server's drawing slot takes a PDF or an image); anything else
 * none (a related file).
 */
export function draftSlotForFile(file: Pick<File, 'name'>): MasterNodeTreeSlot | null {
  return masterNodeTreeSlotForFile(file) ?? (/\.(png|jpe?g)$/i.test(file.name) ? 'drawing' : null)
}

/** A related row still on its way: queued, uploading or being saved onto the draft. */
const RELATED_AT_WORK = new Set(['queued', 'uploading', 'associating', 'awaiting-arrival'])

interface DraftTarget {
  projectId: string
  partId: string
  draftId: string
}

/**
 * The file the draft holds in a slot of its own, which a same-named upload
 * versions (replacing inside the open draft). Never the base revision's file,
 * even under the same name: a revision's files belong to it, not to a name
 * (Jimmy 8 Oct, 2B).
 */
function ownVersionOf(draft: DraftDetail | undefined, slot: MasterNodeTreeSlot, file: File): string | null {
  const own = draft?.files.find((row) => row.slot === slot) ?? null
  return own && own.fileName === file.name ? own.fileId : null
}

/**
 * The commit window's uploads into one open draft (03c-2): a file is routed
 * by its type, a STEP to the model, a PDF, PNG or JPG to the drawing, anything else to
 * the related rows. The model and the drawing run in the session's slot
 * store (`target: draft`), so the side card's Files region shows the same
 * upload and a second model replaces the first; the related files run in a
 * related upload batch scoped to the draft, landed on it as related rows. No
 * "what changed" line is asked here: every upload carries `line: null`.
 * Null without the upload capabilities.
 */
export function useDraftUploads({
  projectId,
  partId,
  partName,
  draftId,
  uploadSlotFile,
  uploadProjectFile,
  relatedAuthority,
}: {
  projectId: string | null
  partId: string | null
  partName: string
  draftId: string | null
  uploadSlotFile?: MasterNodeTreeSlotFileUploadPort
  uploadProjectFile?: MasterNodeTreeProjectFileUploadPort
  relatedAuthority?: MasterNodeTreeRelatedAuthority
}): UprevDraftUploads | null {
  const queryClient = useQueryClient()
  const store = masterNodeTreeSlotUploadStore(queryClient)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const targetKey = partId && draftId ? slotTargetKey(partId, { kind: 'draft', draftId }) : null
  // The related batch lives in this hook, so it keeps the last window's draft
  // while it still has work: closing the window mid-upload (Cancel, Esc) must
  // not change its scope, which would abort and clear it. Leaving keeps the
  // draft and its uploads go on into it (1C). Another draft's window takes
  // the batch over.
  const windowTarget = useMemo(
    (): DraftTarget | null => (projectId && partId && draftId ? { projectId, partId, draftId } : null),
    [draftId, partId, projectId],
  )
  const [heldTarget, setHeldTarget] = useState<DraftTarget | null>(null)
  const batchTarget = windowTarget ?? heldTarget
  const batchDraftId = batchTarget?.draftId ?? null
  const batchPartId = batchTarget?.partId ?? null
  const batchProjectId = batchTarget?.projectId ?? null
  const draftRead = useDraft(batchProjectId, batchPartId, batchDraftId)
  const draft = windowTarget && draftRead.data?.id === draftId ? draftRead.data : undefined
  const batchDraft = draftRead.data?.id === batchDraftId ? draftRead.data : undefined
  const refetchDraft = draftRead.refetch

  // While the window shows this draft, a landed upload refreshes its read and
  // a failure reads on its row instead of as a toast.
  useEffect(() => {
    if (!targetKey) return undefined
    return store.show(targetKey, () => refetchDraft())
  }, [refetchDraft, store, targetKey])

  // One identity per intent, so a retry replays the same command.
  const identities = useRef(new Map<string, DraftCommandIdentity>())
  const associate = useCallback(async (input: { fileVersionId: string; signal?: AbortSignal }) => {
    const projectId = batchProjectId
    const partId = batchPartId
    const draftId = batchDraftId
    if (!projectId || !partId || !draftId) throw new Error('Upload is unavailable in this view.')
    // On a draft a related file is one more row (R186); the draft keeps no
    // classification. The side card's draft branch, as it writes it.
    const intentKey = `draft-related:${draftId}:${input.fileVersionId}`
    const identity = identities.current.get(intentKey) ?? newDraftCommandIdentity()
    identities.current.set(intentKey, identity)
    await putDraftFileRuntime({
      draftId,
      slot: 'related',
      fileVersionId: input.fileVersionId,
      replacedLine: null,
      identity,
      signal: input.signal,
    })
    identities.current.delete(intentKey)
    await queryClient.invalidateQueries({ queryKey: partWindowsKey(projectId, partId) })
  }, [batchDraftId, batchPartId, batchProjectId, queryClient])
  const relatedRows = useMemo(
    () => batchDraft?.files.filter((row) => row.slot === 'related') ?? null,
    [batchDraft],
  )
  const batch = useMasterNodeTreeRelatedUploadBatch({
    partId: batchPartId ?? '',
    checkinId: null,
    // Its own scope per draft, so two drafts on one node never mix rows or
    // keep a stale run.
    scope: batchDraftId ? `draft:${batchDraftId}` : undefined,
    uploadProjectFile,
    associate,
    relatedFiles: relatedRows,
    onAuthoritativeRefresh: async () => {
      if (batchProjectId && batchPartId) {
        await queryClient.invalidateQueries({ queryKey: partWindowsKey(batchProjectId, batchPartId) })
      }
    },
    uploadDisabledReason: relatedAuthority?.canUploadAndAssociate
      ? null
      : relatedAuthority?.uploadDisabledReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON,
  })
  const startBatch = batch.start
  const addToBatch = batch.add
  const batchAtWork = batch.items.some((item) => RELATED_AT_WORK.has(item.status))
  // Hold the window's draft while it is open; once it closes, only until
  // the related rows still on their way have landed or failed.
  // (Adjusted while rendering, React's pattern for state that follows props.)
  if (windowTarget && heldTarget !== windowTarget) setHeldTarget(windowTarget)
  else if (!windowTarget && heldTarget && !batchAtWork) setHeldTarget(null)

  const startSlot = useCallback((file: File, slot: MasterNodeTreeSlot) => {
    if (!projectId || !partId || !draftId || !uploadSlotFile) return
    void store.start({
      projectId,
      partId,
      partName,
      slot,
      target: { kind: 'draft', draftId },
      file,
      versionOf: ownVersionOf(draft, slot, file),
      line: null,
      upload: uploadSlotFile,
    })
  }, [draft, draftId, partId, partName, projectId, store, uploadSlotFile])

  // The batch refuses without the right to upload: its reason is the line
  // the window reads, so a refused drop is never swallowed.
  const chooseRelated = useCallback((files: readonly File[]): string | null => {
    if (files.length === 0) return null
    try {
      addToBatch(files)
      startBatch()
      return null
    } catch (error) {
      return error instanceof Error && error.message ? error.message : RELATED_AUTHORITY_UNAVAILABLE_REASON
    }
  }, [addToBatch, startBatch])

  const choose = useCallback((files: readonly File[]): string | null => {
    const related: File[] = []
    for (const file of files) {
      const slot = draftSlotForFile(file)
      if (slot) startSlot(file, slot)
      else related.push(file)
    }
    return chooseRelated(related)
  }, [chooseRelated, startSlot])

  const slotUploads = useMemo(() => (targetKey ? slotUploadsFor(snapshot, targetKey) : {}), [snapshot, targetKey])
  const uploads = useMemo((): UprevDraftUpload[] => {
    const rows: UprevDraftUpload[] = []
    for (const slot of SLOTS) {
      const upload = slotUploads[slot]
      if (!upload || !targetKey) continue
      rows.push({
        key: `slot:${slot}`,
        name: upload.fileName,
        kind: slot,
        percent: upload.status === 'uploading' ? upload.percent : null,
        status: upload.status,
        error: upload.error,
        retry: upload.status === 'failed' && upload.retryable ? () => { void store.retry(targetKey, slot) } : null,
        cancel: () => {
          if (upload.status === 'failed') store.dismiss(targetKey, slot)
          else store.cancel(targetKey, slot)
        },
      })
    }
    for (const item of batch.items) {
      if (item.status === 'complete') continue
      const failed = item.status === 'upload-failed' || item.status === 'associate-failed'
      const saving = item.status === 'associating' || item.status === 'awaiting-arrival'
      rows.push({
        key: `related:${item.clientId}`,
        name: item.fileName,
        kind: 'related',
        percent: failed || saving ? null : item.percent,
        status: failed ? 'failed' : saving ? 'saving' : 'uploading',
        error: item.error,
        retry: failed && item.retryable ? () => batch.retry(item.clientId) : null,
        cancel: () => batch.remove(item.clientId),
      })
    }
    return rows
  }, [batch, slotUploads, store, targetKey])

  return useMemo(
    () => (uploadSlotFile && targetKey ? {
      uploads,
      choose,
      chooseRelated,
      relatedDisabledReason: uploadProjectFile && relatedAuthority?.canUploadAndAssociate
        ? null
        : relatedAuthority?.uploadDisabledReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON,
    } : null),
    [choose, chooseRelated, relatedAuthority, targetKey, uploadProjectFile, uploadSlotFile, uploads],
  )
}
