import { useQueryClient, type QueryKey, type UseQueryOptions } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import {
  deleteDraftFileRuntime,
  deleteRevisionOneFileRuntime,
  newDraftCommandIdentity,
  partWindowsKey,
  type DraftCommandIdentity,
  type DraftDetail,
} from '@/features/drafts'

import type { WireFileType } from '@/features/_shared'
import { fileRefusal, REMOVE_FAILED_LINE } from './lib/file-refusals'
import {
  masterNodeTreeSlotUploadStore,
  slotTargetKey,
  slotUploadsFor,
  wrongTypeLine,
  type MasterNodeTreeSlot,
  type MasterNodeTreeSlotFileUploadPort,
  type MasterNodeTreeSlotTargetRef,
  type MasterNodeTreeSlotUpload,
} from './slot-upload-store'
import type { MasterNodeTreeCheckinFile } from './types'

export type {
  MasterNodeTreeSlot,
  MasterNodeTreeSlotFileUploadPort,
  MasterNodeTreeSlotTargetRef,
  MasterNodeTreeSlotUpload,
} from './slot-upload-store'

/**
 * Where a 2D/3D file lands (R223, R263, R336): the shown open draft, or the
 * node's own first revision while `files_editable` on the revisions read says
 * it takes files. Anything else takes none, and the region offers none. The
 * number is read, never derived: a node may be born past Rev 1.
 */
export type MasterNodeTreeSlotTarget =
  | { kind: 'draft'; draft: DraftDetail }
  | {
      kind: 'first-revision'
      revisionNumber: number
      files: readonly MasterNodeTreeCheckinFile[]
    }

/** Processing of the shown model and drawing, injected by the host (R166). */
export interface MasterNodeTreeFileProcessingPort {
  readStatuses: (
    projectId: string,
    fileVersionIds: readonly string[],
    signal?: AbortSignal,
  ) => Promise<readonly { fileVersionId: string; status: string | null }[]>
  retry: (input: {
    projectId: string
    fileVersionId: string
    fileType: WireFileType
  }) => Promise<unknown>
  /**
   * A CAD model's bundle status (`GET /v1/files/{fv}/cad-bundle?queue=false`, the read the viewer loads by; 4.7b,
   * card 5.21): since 3.5 a project STEP has no flat processing job, so Place pin reads its readiness here. Query options
   * for the host's shared readiness watch of that file version, selecting its status (cap-cad-bundle-polling D1), so
   * Place pin and the open viewer share one chain of reads. Left out, a model with no flat status stays "still
   * processing" there, as before.
   */
  modelBundleStatusQuery?: (fileVersionId: string) => UseQueryOptions<unknown, Error, string | null, QueryKey>
}

/**
 * The Replace confirm on a draft's filled slot (R37, R38): it holds while the
 * replace runs, closes when it lands, and keeps its line on a refusal so the
 * same button retries (R83). `blocked` is set when the draft stopped taking
 * files while it was open.
 */
export interface MasterNodeTreeReplaceConfirm {
  slot: MasterNodeTreeSlot
  /** The slot's file today: the draft's own, or the one it keeps. */
  currentName: string
  fromRevision: number
  status: 'idle' | 'running' | 'failed'
  error: string | null
  blocked: string | null
}

/** A row a remove takes off: the draft's own, or the first revision's. */
export type MasterNodeTreeFileRemoval =
  | { kind: 'draft-row'; rowId: string }
  | { kind: 'first-revision'; fileId: string }

export interface MasterNodeTreeSlotFiles {
  /** Where a picked file lands now; null while the shown draft or Rev 1 takes none. */
  target: MasterNodeTreeSlotTarget['kind'] | null
  /** The shown target's uploads, by slot; another node's never show here. */
  uploads: Partial<Record<MasterNodeTreeSlot, MasterNodeTreeSlotUpload>>
  confirm: MasterNodeTreeReplaceConfirm | null
  /** One line the region reads about the last pick that was not taken. */
  notice: string | null
  /**
   * Takes a picked file: its type names the slot (a STEP the model, a PDF
   * the drawing). A file that fits no slot, or arrives after the standing
   * changed under the picker, sets the notice instead.
   */
  choose: (file: File, slot?: MasterNodeTreeSlot) => void
  /** Runs the confirmed replace; a changed line after a refusal is a new command. */
  confirmReplace: (line: string) => void
  /** Closes the confirm, stopping a replace on its way. */
  cancelReplace: () => void
  retry: (slot: MasterNodeTreeSlot) => void
  /** Stops an upload on its way (item 4). */
  cancel: (slot: MasterNodeTreeSlot) => void
  dismiss: (slot: MasterNodeTreeSlot) => void
  /**
   * Takes a row off (R164, R223); the file and its versions stay. A refusal
   * rejects with its one line, and a second press is the same command.
   */
  remove: (removal: MasterNodeTreeFileRemoval) => Promise<void>
}

interface PendingReplace {
  targetKey: string
  draftId: string
  slot: MasterNodeTreeSlot
  currentName: string
  fromRevision: number
  file: File
  versionOf: string | null
  started: boolean
}

export function masterNodeTreeSlotForFile(file: Pick<File, 'name'>): MasterNodeTreeSlot | null {
  if (/\.(step|stp)$/i.test(file.name)) return 'model'
  if (/\.pdf$/i.test(file.name)) return 'drawing'
  return null
}

/**
 * The slot's file today, which a same-named upload versions. On a draft only
 * the draft's own file counts (replacing it inside the open draft): an upload
 * is never made a version of the base revision's file because the names
 * match (Jimmy 8 Oct, 2B: each revision gets its own files).
 */
function currentFile(
  target: MasterNodeTreeSlotTarget,
  slot: MasterNodeTreeSlot,
): { fileId: string; fileName: string } | null {
  if (target.kind === 'draft') {
    const own = target.draft.files.find((file) => file.slot === slot)
    return own ? { fileId: own.fileId, fileName: own.fileName } : null
  }
  const file = target.files.find((candidate) => candidate.role === slot)
  return file ? { fileId: file.fileId, fileName: file.fileName } : null
}

function targetRef(target: MasterNodeTreeSlotTarget): MasterNodeTreeSlotTargetRef {
  return target.kind === 'draft'
    ? { kind: 'draft', draftId: target.draft.id }
    : { kind: 'first-revision', revisionNumber: target.revisionNumber }
}

/**
 * The 2D/3D slots' writes (11-files F2 and its fix): a file goes up as a new
 * project file or a new version of the slot's file, then onto the draft
 * (`PUT /drafts/{id}/files/{slot}`) or the node's own first revision while
 * it is open (`POST /parts/{id}/revisions/{n}/files`). The jobs
 * store, keyed by node, target and slot, so they outlast the card on screen;
 * this hook shows the ones of the target the card is on (`scope`).
 */
export function useMasterNodeTreeSlotFiles({
  projectId,
  partId,
  partName,
  scope,
  scopeClosedLine,
  target,
  uploadSlotFile,
  onChanged,
}: {
  projectId: string
  partId: string
  partName: string
  /** The target the card shows (the shown draft, or Revision 1), writable or not. */
  scope: MasterNodeTreeSlotTargetRef | null
  /** Why the shown target takes no file now, read when a pick lands after it closed. */
  scopeClosedLine: string
  /** The shown target while it takes files. */
  target: MasterNodeTreeSlotTarget | null
  uploadSlotFile?: MasterNodeTreeSlotFileUploadPort
  /** Refreshes the reads a landed write changed, while its target is shown. */
  onChanged: () => unknown
}): MasterNodeTreeSlotFiles | null {
  const queryClient = useQueryClient()
  const store = masterNodeTreeSlotUploadStore(queryClient)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const scopeKey = scope ? slotTargetKey(partId, scope) : null
  const [pending, setPending] = useState<PendingReplace | null>(null)
  const [confirmState, setConfirmState] = useState<{ status: MasterNodeTreeReplaceConfirm['status']; error: string | null }>({
    status: 'idle',
    error: null,
  })
  const [notice, setNotice] = useState<{ scopeKey: string; line: string } | null>(null)
  const removals = useRef(new Map<string, DraftCommandIdentity>())
  const onChangedRef = useRef(onChanged)
  useEffect(() => {
    onChangedRef.current = onChanged
  }, [onChanged])

  useEffect(() => {
    if (!scopeKey) return undefined
    return store.show(scopeKey, () => onChangedRef.current())
  }, [scopeKey, store])

  const uploads = useMemo(() => (scopeKey ? slotUploadsFor(snapshot, scopeKey) : {}), [scopeKey, snapshot])

  const choose = useCallback((file: File, picked?: MasterNodeTreeSlot) => {
    if (!scopeKey) return
    const slot = masterNodeTreeSlotForFile(file)
    if (!slot || (picked && picked !== slot)) {
      setNotice({ scopeKey, line: wrongTypeLine(file.name, picked) })
      return
    }
    if (!target || !uploadSlotFile) {
      setNotice({ scopeKey, line: scopeClosedLine })
      return
    }
    setNotice(null)
    const current = currentFile(target, slot)
    // A same-named file is a new version of the slot's file; another name
    // is a new file in the slot (R186).
    const versionOf = current && current.fileName === file.name ? current.fileId : null
    if (target.kind === 'draft' && current) {
      setPending({
        targetKey: scopeKey,
        draftId: target.draft.id,
        slot,
        currentName: current.fileName,
        fromRevision: target.draft.fromRevision,
        file,
        versionOf,
        started: false,
      })
      setConfirmState({ status: 'idle', error: null })
      return
    }
    void store.start({
      projectId,
      partId,
      partName,
      slot,
      target: targetRef(target),
      file,
      versionOf,
      line: null,
      upload: uploadSlotFile,
    })
  }, [partId, partName, projectId, scopeClosedLine, scopeKey, store, target, uploadSlotFile])

  const confirmReplace = useCallback((line: string) => {
    if (!pending || confirmState.status === 'running' || !uploadSlotFile) return
    const replacedLine = line.trim() || null
    setConfirmState({ status: 'running', error: null })
    const outcome = pending.started
      ? store.retry(pending.targetKey, pending.slot, replacedLine)
      : store.start({
          projectId,
          partId,
          partName,
          slot: pending.slot,
          target: { kind: 'draft', draftId: pending.draftId },
          file: pending.file,
          versionOf: pending.versionOf,
          line: replacedLine,
          upload: uploadSlotFile,
        })
    setPending({ ...pending, started: true })
    void outcome.then((result) => {
      if (result.status === 'failed') {
        setConfirmState({ status: 'failed', error: result.line })
        return
      }
      setPending((current) => (current?.file === pending.file ? null : current))
      setConfirmState({ status: 'idle', error: null })
    })
  }, [confirmState.status, partId, partName, pending, projectId, store, uploadSlotFile])

  const cancelReplace = useCallback(() => {
    if (pending?.started) store.cancel(pending.targetKey, pending.slot)
    setPending(null)
    setConfirmState({ status: 'idle', error: null })
  }, [pending, store])

  const retry = useCallback((slot: MasterNodeTreeSlot) => {
    if (scopeKey) void store.retry(scopeKey, slot)
  }, [scopeKey, store])

  const cancel = useCallback((slot: MasterNodeTreeSlot) => {
    if (scopeKey) store.cancel(scopeKey, slot)
  }, [scopeKey, store])

  const dismiss = useCallback((slot: MasterNodeTreeSlot) => {
    if (scopeKey) store.dismiss(scopeKey, slot)
  }, [scopeKey, store])

  const remove = useCallback(async (removal: MasterNodeTreeFileRemoval) => {
    if (!target) return
    const key = removal.kind === 'draft-row'
      ? `draft-row:${target.kind === 'draft' ? target.draft.id : ''}:${removal.rowId}`
      : `first-revision:${partId}:${removal.fileId}`
    const identity = removals.current.get(key) ?? newDraftCommandIdentity()
    removals.current.set(key, identity)
    try {
      if (removal.kind === 'draft-row') {
        if (target.kind !== 'draft') return
        await deleteDraftFileRuntime({ draftId: target.draft.id, rowId: removal.rowId, identity })
      } else {
        if (target.kind !== 'first-revision') return
        await deleteRevisionOneFileRuntime({
          partId,
          revisionNumber: target.revisionNumber,
          fileId: removal.fileId,
          identity,
        })
      }
    } catch (error) {
      const refusal = fileRefusal(error, { unknown: REMOVE_FAILED_LINE })
      // A settled refusal ends the intent; a lost answer keeps it for the retry.
      if (!refusal.retryable) removals.current.delete(key)
      throw new Error(refusal.line, { cause: error })
    }
    removals.current.delete(key)
    await queryClient.invalidateQueries({ queryKey: partWindowsKey(projectId, partId) })
    await onChanged()
  }, [onChanged, partId, projectId, queryClient, target])

  if (!scopeKey || !uploadSlotFile) return null
  const confirm: MasterNodeTreeReplaceConfirm | null = pending && pending.targetKey === scopeKey
    ? {
        slot: pending.slot,
        currentName: pending.currentName,
        fromRevision: pending.fromRevision,
        status: confirmState.status,
        error: confirmState.error,
        blocked: confirmState.status !== 'running'
          && !(target?.kind === 'draft' && target.draft.id === pending.draftId)
          ? scopeClosedLine
          : null,
      }
    : null
  return {
    target: target?.kind ?? null,
    uploads,
    confirm,
    notice: notice?.scopeKey === scopeKey ? notice.line : null,
    choose,
    confirmReplace,
    cancelReplace,
    retry,
    cancel,
    dismiss,
    remove,
  }
}
