import { useCallback, useEffect, useRef, useState } from 'react'

import type { MasterNodeTreeRelatedClassification, MasterNodeTreeRelatedFile } from './types'
import type { MasterNodeTreeProjectFileUploadPort } from './use-master-node-tree-side-card-data'
import { RelatedFileRuntimeError } from './lib/related'
import { fileRefusal, UPLOAD_FAILED_LINE } from './lib/file-refusals'
import {
  MASTER_NODE_TREE_RELATED_UPLOAD_CONCURRENCY,
  RELATED_UPLOAD_BLOCKED_MESSAGE,
  activeRelatedUploadCount,
  completedRelatedUploadCount,
  guessRelatedClassification,
  relatedUploadPreflight,
  type MasterNodeTreeRelatedUploadItem,
} from './lib/upload-batch'

/** A failure the backend settled for sure never replays; only an uncertain
 * transport outcome — the one a retry can honestly change — stays retryable. */
function isUncertainFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && (error as { certainty?: unknown }).certainty === 'uncertain'
}

function hasCode(error: unknown): boolean {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
}

/** The internal per-item state the projection derives from. */
interface RelatedUploadBatchItem extends MasterNodeTreeRelatedUploadItem {
  /** The landed step a retry resumes from. */
  resume: 'upload' | 'associate' | null
}

export interface UseMasterNodeTreeRelatedUploadBatchInput {
  partId: string
  checkinId: string | null
  /**
   * The batch's own scope, used in place of the Check-in (03c-2): the commit
   * window passes `draft:<id>`, so two drafts on one node never share rows.
   * With a scope, no saved Check-in is needed.
   */
  scope?: string
  uploadProjectFile?: MasterNodeTreeProjectFileUploadPort
  associate: (input: {
    fileVersionId: string
    classification: MasterNodeTreeRelatedClassification
    /** Cancels the association command mid-flight. */
    signal?: AbortSignal
  }) => Promise<void>
  /** The rows the batch lands on (the Check-in's associations, or the draft's rows), read back. */
  relatedFiles: readonly Pick<MasterNodeTreeRelatedFile, 'fileVersionId'>[] | null
  /** Reconciles Part state and Activity after an association may have landed unseen. */
  onAuthoritativeRefresh: () => unknown | Promise<unknown>
  /** Null ⇒ uploads may run; a reason fails the entry points closed. */
  uploadDisabledReason: string | null
}

export interface MasterNodeTreeRelatedUploadBatch {
  items: readonly MasterNodeTreeRelatedUploadItem[]
  /** Completion totals for the Designer's `N of M uploaded` state. */
  total: number
  completed: number
  running: boolean
  add: (files: readonly File[]) => void
  setClassification: (
    clientId: string,
    classification: MasterNodeTreeRelatedClassification,
  ) => void
  start: () => void
  retry: (clientId: string) => void
  /** Removes one non-complete row, aborting it when active. */
  remove: (clientId: string) => void
  /** Aborts active work and removes waiting work; complete rows stay. */
  cancel: () => void
}

/**
 * The persistent exact-Part/Check-in Related upload batch (#64): fixed
 * two-wide scheduling, real progress and cancellation through the injected
 * upload port, per-step retry with stable identities (the upload port reuses
 * its reservation intent; `associate` replays its command identity), and
 * authoritative arrival — an item only completes once the refreshed Part
 * read contains its file version. The hook owns the state, so the takeover
 * can close and reopen without stopping work. No visible layout lives here.
 */
export function useMasterNodeTreeRelatedUploadBatch({
  partId,
  checkinId,
  scope,
  uploadProjectFile,
  associate,
  relatedFiles,
  onAuthoritativeRefresh,
  uploadDisabledReason,
}: UseMasterNodeTreeRelatedUploadBatchInput): MasterNodeTreeRelatedUploadBatch {
  const [items, setItems] = useState<readonly RelatedUploadBatchItem[]>([])
  // The ref is the synchronous source of truth: async runs read it after
  // every await, and every mutation commits through it.
  const itemsRef = useRef<readonly RelatedUploadBatchItem[]>([])
  const [running, setRunning] = useState(false)
  const controllersRef = useRef(new Map<string, AbortController>())

  const scopeKey = `${partId}:${scope ?? checkinId ?? 'unsaved'}`
  const scopeRef = useRef(scopeKey)
  scopeRef.current = scopeKey
  const scopeUnchanged = useCallback(() => scopeRef.current === scopeKey, [scopeKey])

  const commitItems = useCallback((
    updater: (prev: readonly RelatedUploadBatchItem[]) => readonly RelatedUploadBatchItem[],
  ) => {
    const next = updater(itemsRef.current)
    itemsRef.current = next
    setItems(next)
  }, [])

  const patchItem = useCallback((clientId: string, patch: Partial<RelatedUploadBatchItem>) => {
    commitItems((prev) => prev.some((item) => item.clientId === clientId)
      ? prev.map((item) => (item.clientId === clientId ? { ...item, ...patch } : item))
      : prev)
  }, [commitItems])

  const abortAll = useCallback(() => {
    for (const controller of controllersRef.current.values()) controller.abort()
    controllersRef.current.clear()
  }, [])

  // A scope change aborts active work, prevents any stale association, and
  // clears the batch: its rows belong to the revision the user left.
  const prevScopeRef = useRef(scopeKey)
  useEffect(() => {
    if (prevScopeRef.current === scopeKey) return
    prevScopeRef.current = scopeKey
    const hadAssociating = itemsRef.current.some((item) => item.status === 'associating')
    abortAll()
    commitItems(() => [])
    setRunning(false)
    if (hadAssociating) void onAuthoritativeRefresh()
  }, [abortAll, commitItems, onAuthoritativeRefresh, scopeKey])

  // Authoritative arrival: only the refreshed Part read completes an item.
  // The effect reruns when either side changes — the refetch can land while a
  // row is still associating, and the later awaiting-arrival state must
  // reconcile from the already-present projection without another refetch.
  useEffect(() => {
    const arriving = itemsRef.current.filter((item) => item.status === 'awaiting-arrival')
    if (arriving.length === 0 || !relatedFiles) return
    const landed = new Set(
      arriving
        .map((item) => item.fileVersionId)
        .filter((fileVersionId): fileVersionId is string => Boolean(fileVersionId)
          && relatedFiles.some((related) => related.fileVersionId === fileVersionId)),
    )
    if (landed.size === 0) return
    commitItems((prev) => prev.map((item) => (
      item.status === 'awaiting-arrival' && item.fileVersionId && landed.has(item.fileVersionId)
        ? { ...item, status: 'complete' as const, error: null, retryable: false }
        : item
    )))
  }, [commitItems, items, relatedFiles])

  const runItem = useCallback(async (clientId: string) => {
    const item = itemsRef.current.find((entry) => entry.clientId === clientId)
    if (!item) return
    const controller = new AbortController()
    controllersRef.current.set(clientId, controller)
    let phase: 'upload' | 'associate' = 'upload'
    try {
      let fileVersionId = item.fileVersionId
      if (!fileVersionId) {
        if (!uploadProjectFile) throw new Error('Upload is unavailable in this view.')
        patchItem(clientId, {
          status: 'uploading',
          error: null,
          bytesSent: 0,
          percent: 0,
          retryable: false,
        })
        const uploaded = await uploadProjectFile({
          file: item.file,
          signal: controller.signal,
          onProgress: (progress) => patchItem(clientId, {
            bytesSent: progress.loaded,
            percent: progress.percent,
          }),
        })
        // The upload is durable: a later failure leaves the ordinary project
        // file intact and the retry resumes from the association.
        fileVersionId = uploaded.fileVersionId
        patchItem(clientId, {
          fileId: uploaded.fileId,
          fileVersionId,
          bytesSent: item.sizeBytes,
          percent: 100,
          resume: 'associate',
        })
        if (!scopeUnchanged()) return
      }
      if (!scopeUnchanged()) return
      phase = 'associate'
      patchItem(clientId, { status: 'associating', error: null, retryable: false })
      // The association command rides the item's own abort signal, so
      // cancel/remove/scope change really aborts the request.
      await associate({
        fileVersionId,
        classification: itemsRef.current.find((entry) => entry.clientId === clientId)
          ?.classification ?? item.classification,
        signal: controller.signal,
      })
      if (!itemsRef.current.some((entry) => entry.clientId === clientId)) {
        // The row was removed while its association committed: reconcile the
        // authoritative Part state and Activity rather than trusting the
        // dropped response.
        void onAuthoritativeRefresh()
        return
      }
      patchItem(clientId, { status: 'awaiting-arrival' })
    } catch (error) {
      if (!scopeUnchanged()) return
      const stillPresent = itemsRef.current.some((entry) => entry.clientId === clientId)
      if (!stillPresent) {
        // Canceled mid-association: the commit may have landed.
        if (phase === 'associate') void onAuthoritativeRefresh()
        return
      }
      if (controller.signal.aborted) {
        commitItems((prev) => prev.filter((entry) => entry.clientId !== clientId))
        if (phase === 'associate') void onAuthoritativeRefresh()
        return
      }
      // Only an uncertain transport failure stays retryable. Definite,
      // permission, conflict, and validation failures are remove-only; the
      // honestly-seen bytes and percentage stay on the row either way.
      // The region's one table words a refusal; the upload layer's own
      // message never shows, while this hook's worded guards do (item 7).
      // A type the store will not keep is a settled refusal: its own line,
      // and no Retry, because the same file meets it again (R336).
      const refusal = fileRefusal(error, {
        unknown: UPLOAD_FAILED_LINE,
        validation: RELATED_UPLOAD_BLOCKED_MESSAGE,
      })
      patchItem(clientId, {
        status: phase === 'upload' ? 'upload-failed' : 'associate-failed',
        error: phase === 'associate' && !hasCode(error) && error instanceof Error ? error.message : refusal.line,
        retryable: isUncertainFailure(error),
      })
      // A lost association response leaves the commit state unknown: refresh
      // the authoritative read while the retry stays available and idempotent.
      if (phase === 'associate' && error instanceof RelatedFileRuntimeError
        && error.certainty === 'uncertain') {
        void onAuthoritativeRefresh()
      }
    } finally {
      controllersRef.current.delete(clientId)
    }
  }, [
    associate,
    commitItems,
    onAuthoritativeRefresh,
    patchItem,
    scopeUnchanged,
    uploadProjectFile,
  ])

  // Fixed concurrency: exactly two rows may be mid-flight while the rest wait.
  useEffect(() => {
    if (!running) return
    let slots = MASTER_NODE_TREE_RELATED_UPLOAD_CONCURRENCY
      - activeRelatedUploadCount(itemsRef.current)
    if (slots <= 0) return
    for (const item of itemsRef.current) {
      if (slots <= 0) break
      if (item.status !== 'queued') continue
      slots -= 1
      void runItem(item.clientId)
    }
  })

  const guardEntry = useCallback((action: () => void) => {
    if (!checkinId && !scope) {
      throw new Error('A saved Check-in is required to associate a Related file.')
    }
    if (uploadDisabledReason !== null) throw new Error(uploadDisabledReason)
    action()
  }, [checkinId, scope, uploadDisabledReason])

  const add = useCallback((files: readonly File[]) => {
    guardEntry(() => {
      // A preflight rejection is a remove-only row: truthful copy, no retry,
      // and never an upload for it.
      const added = files.map((file) => {
        const preflight = relatedUploadPreflight(file)
        return {
          clientId: crypto.randomUUID(),
          file,
          fileName: file.name,
          sizeBytes: file.size,
          classification: guessRelatedClassification({ name: file.name, type: file.type }),
          status: preflight.ok ? ('queued' as const) : ('upload-failed' as const),
          bytesSent: 0,
          percent: 0,
          error: preflight.error,
          retryable: false,
          fileId: null,
          fileVersionId: null,
          resume: null,
        }
      })
      commitItems((prev) => [...prev, ...added])
    })
  }, [commitItems, guardEntry])

  const setClassification = useCallback((
    clientId: string,
    classification: MasterNodeTreeRelatedClassification,
  ) => {
    // Editable only before the first association attempt runs: an
    // associate-failed row replays its original command intent on retry, so
    // rewriting its classification would fork that intent.
    const item = itemsRef.current.find((entry) => entry.clientId === clientId)
    if (!item) return
    if (item.status !== 'queued' && item.status !== 'upload-failed') return
    patchItem(clientId, { classification })
  }, [patchItem])

  const start = useCallback(() => {
    guardEntry(() => {
      setRunning(true)
    })
  }, [guardEntry])

  const retry = useCallback((clientId: string) => {
    guardEntry(() => {
      const item = itemsRef.current.find((entry) => entry.clientId === clientId)
      if (!item || !item.retryable) return
      const resume: RelatedUploadBatchItem['resume'] = item.fileVersionId
        ? 'associate'
        : 'upload'
      patchItem(clientId, {
        status: 'queued',
        error: null,
        retryable: false,
        resume,
      })
    })
  }, [guardEntry, patchItem])

  const remove = useCallback((clientId: string) => {
    const item = itemsRef.current.find((entry) => entry.clientId === clientId)
    if (!item || item.status === 'complete') return
    controllersRef.current.get(clientId)?.abort()
    controllersRef.current.delete(clientId)
    commitItems((prev) => prev.filter((entry) => entry.clientId !== clientId))
  }, [commitItems])

  const cancel = useCallback(() => {
    abortAll()
    // Active and waiting work goes; completed associations and finalized
    // ordinary project files stay exactly as they landed. A mid-flight
    // association is not deleted — its run refreshes the authoritative Part
    // state and Activity once it settles, because the commit may have landed.
    commitItems((prev) => prev.filter((item) => item.status === 'complete'))
    setRunning(false)
  }, [abortAll, commitItems])

  return {
    items,
    total: items.length,
    completed: completedRelatedUploadCount(items),
    running,
    add,
    setClassification,
    start,
    retry,
    remove,
    cancel,
  }
}
