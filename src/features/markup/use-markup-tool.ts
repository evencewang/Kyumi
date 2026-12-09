import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { toast } from 'sonner'
import {
  projectPermissionErrorMessage,
  fetchIssue,
  useCreateIssueWithAnnotation,
  type IssuePinSeverityWire,
  type ViewerHistory,
  type ViewerHistoryCommand,
} from '@/features/_shared'
import type { Annotation } from '@/types'
import { markupCenter } from './MarkupOverlay'
import { createMarkupGeometry, parseMarkupGeometry } from './lib/markup-geometry'
import { computeMarkupEraseResult } from './lib/markup-edit'
import {
  useAddMarkupToThread,
  useDeleteMarkupInk,
  useDeleteStandaloneMarkup,
  useUpdateMarkupGeometry,
} from './use-markup-geometry'
import type { MarkupEraseBatch, MarkupMode, MarkupTextTarget, SavedMarkupDraft, Stroke } from './types'
import {
  createMarkupDraft,
  markupDraftKey,
  useMarkupDraftStore,
  type MarkupDraft,
} from './markup-draft-store'

export interface UseMarkupToolParams {
  projectId: string | undefined
  /** activeVersion?.id - the file version markups attach to. */
  fileVersionId: string | undefined
  /** All annotations for the active file version; markups are the `freehand` ones. */
  annotations: Annotation[]
  /** Whether the review package is locked (no edits). */
  locked: boolean
  /** Auth identity that owns the in-memory draft. */
  authenticatedUserId: string | undefined
  /** Immutable node identity when the active file is inspected from a Check-in. */
  snapshotScope?: { partId: string; checkinId: string }
  /** Project managers may delete standalone markup created by another user. */
  canManageMarkup: boolean
  /**
   * The shared "create thread + annotation" mutation. Injected (not owned) because
   * GD&T and pins use the same instance - sharing it keeps `isSaving` identical to
   * the pre-extraction behavior.
   */
  createThread: ReturnType<typeof useCreateIssueWithAnnotation>
  /**
   * The undo/redo stack of the current viewer visit (D25-2). Owned by
   * `WorkspaceEngineeringFileViewer` and shared with GD&T, so one ⌘Z walks back
   * through ink and callouts in the order they happened.
   */
  history: ViewerHistory
}

interface PendingMarkupDeletion {
  operationId: string
  expectedGeometry: Record<string, unknown>
}

interface PendingToolbarDeletion {
  operationId: string
  removed: { strokes: Stroke[]; hasCaption: boolean }
  severity: IssuePinSeverityWire | null
  wasSessionRecord: boolean
}

/**
 * Identity of one stroke as stored. Strokes are normalised through
 * `createMarkupGeometry` / `parseMarkupGeometry` on both the draft and the saved
 * side, so the serialised form is a stable key for matching a local copy against
 * the same stroke inside the saved record.
 */
function strokeKey(stroke: Stroke): string {
  return JSON.stringify(stroke)
}

const SAVE_FAILURE_MESSAGE = 'Could not save the markup.'

/**
 * The complete freehand markup tool: the short-lived local draft, saved-markup
 * derivation, draw / erase / delete handlers, undo-redo history, and the
 * keyboard + reset effects. Workspace calls this once and wires its result to
 * the toolbar and drawing canvas - none of this logic lives in the page
 * component anymore.
 *
 * Ink is saved as it is drawn (Jimmy, 18 Sep 2026, D25-6/D25-7): the first
 * stroke of a viewer visit creates one `Markup` record, every later stroke of
 * that visit is appended to it, and there is no Done step. A stroke stays in the
 * local draft only until the annotations query reports it inside the record.
 *
 * This is the reference vertical slice (see docs/architecture/workspace-feature-slices.md):
 * the feature owns its markup-specific data hooks; only genuinely shared infra
 * (`createThread`) is injected.
 */
export function useMarkupTool({
  projectId,
  fileVersionId,
  annotations,
  locked,
  authenticatedUserId,
  snapshotScope,
  canManageMarkup,
  createThread,
  history,
}: UseMarkupToolParams) {
  const deleteStandaloneMarkup = useDeleteStandaloneMarkup()
  const updateMarkupGeometry = useUpdateMarkupGeometry()
  const addMarkupToThread = useAddMarkupToThread()
  const deleteMarkupInk = useDeleteMarkupInk()
  const { record: recordEdit, discard: discardEdit } = history

  const activeDraftKey = authenticatedUserId && projectId && fileVersionId
    ? markupDraftKey({
        ownerUserId: authenticatedUserId,
        projectId,
        fileVersionId,
        snapshotScope,
      })
    : null
  const storedDraft = useMarkupDraftStore((state) => (
    activeDraftKey ? state.drafts[activeDraftKey] : undefined
  ))
  const setStoredDraft = useMarkupDraftStore((state) => state.setDraft)
  const clearStoredDraft = useMarkupDraftStore((state) => state.clearDraft)

  const [mode, setMode] = useState<MarkupMode>('pen')
  const [severity, setSeverity] = useState<IssuePinSeverityWire | null>(null)
  const [restoreSeverityRequest, setRestoreSeverityRequest] = useState(false)
  const restoreSeverityResolverRef = useRef<((severity: IssuePinSeverityWire | null) => void) | null>(null)
  const requestRestoreSeverity = useCallback(() => new Promise<IssuePinSeverityWire | null>((resolve) => {
    // A second intent may never overwrite the first pending resolver.
    if (restoreSeverityResolverRef.current) { resolve(null); return }
    restoreSeverityResolverRef.current = resolve
    setRestoreSeverityRequest(true)
  }), [])
  const chooseRestoreSeverity = useCallback((value: IssuePinSeverityWire) => {
    const resolve = restoreSeverityResolverRef.current
    restoreSeverityResolverRef.current = null
    setRestoreSeverityRequest(false)
    resolve?.(value)
  }, [])
  const cancelRestoreSeverity = useCallback(() => {
    const resolve = restoreSeverityResolverRef.current
    restoreSeverityResolverRef.current = null
    setRestoreSeverityRequest(false)
    resolve?.(null)
  }, [])
  useEffect(() => () => {
    const resolve = restoreSeverityResolverRef.current
    restoreSeverityResolverRef.current = null
    resolve?.(null)
  }, [])
  const restoreScopeRef = useRef({ projectId, fileVersionId, activeDraftKey, locked })
  restoreScopeRef.current = { projectId, fileVersionId, activeDraftKey, locked }
  const severityRef = useRef<IssuePinSeverityWire | null>(null)
  const recordSeverities = useRef(new Map<string, IssuePinSeverityWire>())
  const chooseSeverity = useCallback((value: IssuePinSeverityWire) => {
    severityRef.current = value
    setSeverity(value)
  }, [])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // The record this viewer visit writes to (D25-7: one per visit). Mirrored into
  // a ref so the async write path always reads the freshest id.
  const [sessionThreadId, setSessionThreadId] = useState<string | null>(null)
  const sessionThreadIdRef = useRef<string | null>(null)
  const [pendingWriteCount, setPendingWriteCount] = useState(0)
  const createInFlightRef = useRef(false)
  const queuedStrokesRef = useRef<Stroke[]>([])
  /** Strokes the server has acknowledged, so a local copy may be dropped. */
  const savedStrokeKeysRef = useRef(new Set<string>())
  /** Strokes currently being written; never queued twice. */
  const inFlightStrokeKeysRef = useRef(new Set<string>())
  /** Strokes undone/erased/cancelled locally; removed again if a write lands them. */
  const cancelledStrokeKeysRef = useRef(new Set<string>())
  /** Strokes an undo took out of the saved record, so redo puts them back there. */
  const withdrawnFromRecordKeysRef = useRef(new Set<string>())
  const pendingDeletionsRef = useRef(new Map<string, PendingMarkupDeletion>())
  const pendingStandaloneDeletionOperationIdsRef = useRef(new Map<string, string>())
  const pendingToolbarDeletionsRef = useRef(new Map<string, PendingToolbarDeletion>())
  /**
   * Records of this visit that were deleted because a write emptied them
   * (Jimmy, 18 Sep 2026). A later write that puts strokes back recreates the
   * record instead of updating the id that no longer exists.
   */
  const emptiedRecordIdsRef = useRef(new Set<string>())
  /** Deleted record id -> the id it was recreated under (D25-2: a new id). */
  const recordIdAliasRef = useRef(new Map<string, string>())
  const previousDraftKeyRef = useRef(activeDraftKey)

  const strokes = useMemo(() => storedDraft?.strokes ?? [], [storedDraft?.strokes])

  const updateStoredDraft = useCallback((
    updater: (current: MarkupDraft) => MarkupDraft,
    createIfMissing = true,
  ) => {
    if (!activeDraftKey || !authenticatedUserId || !projectId || !fileVersionId) return
    const current = useMarkupDraftStore.getState().drafts[activeDraftKey]
    if (!current && !createIfMissing) return
    const base = current ?? createMarkupDraft({
      ownerUserId: authenticatedUserId,
      projectId,
      fileVersionId,
      snapshotScope,
    })
    setStoredDraft(activeDraftKey, updater(base))
  }, [activeDraftKey, authenticatedUserId, fileVersionId, projectId, setStoredDraft, snapshotScope])

  const setStrokes = useCallback((next: SetStateAction<Stroke[]>) => {
    updateStoredDraft((current) => ({
      ...current,
      strokes: typeof next === 'function' ? next(current.strokes) : next,
    }))
  }, [updateStoredDraft])

  const savedMarkups = useMemo<SavedMarkupDraft[]>(() => {
    return annotations
      .filter((record) => record.shape === 'freehand' && record.file_version_id === fileVersionId)
      .flatMap((record) => {
        const geometry = parseMarkupGeometry(record.geometry)
        return geometry && geometry.strokes.length > 0 ? [{
          id: record.thread_id,
          strokes: geometry.strokes,
          hasCaption: geometry.hasCaption,
          createdBy: record.created_by ?? null,
        }] : []
      })
  }, [annotations, fileVersionId])

  const savedMarkupsRef = useRef(savedMarkups)
  savedMarkupsRef.current = savedMarkups

  const selectedMarkup = useMemo(() => {
    if (!selectedId) return null
    const markup = savedMarkups.find((item) => item.id === selectedId)
    if (!markup) return null
    return { ...markup, center: markupCenter(markup.strokes) }
  }, [selectedId, savedMarkups])

  const canDeleteSelectedMarkup = !!selectedMarkup
    && (selectedMarkup.createdBy === authenticatedUserId || canManageMarkup)

  // Persist a saved markup's full stroke list. An empty list just clears the ink -
  // the thread (and its comment, if any) stays; the eraser only removes ink, never
  // comments. Reused by erasing, undo/redo and the cancelled-stroke cleanup.
  // `onFailure` lets an undo/redo step drop itself from the history when its
  // write is rejected (a 409 from the expected-geometry check, or any other
  // error): the existing toast still fires, and nothing is retried (D25-2).
  /**
   * Delete one standalone Markup record. Resolves false when the write failed.
   * `silent` is for the implicit delete of a record a write emptied: it is not
   * a deletion the viewer asked for, so it gets no toast.
   */
  const deleteRecord = useCallback(
    async (threadId: string, { silent = false }: { silent?: boolean } = {}) => {
      if (!projectId) return false
      const operationId = pendingStandaloneDeletionOperationIdsRef.current.get(threadId)
        ?? crypto.randomUUID()
      pendingStandaloneDeletionOperationIdsRef.current.set(threadId, operationId)
      try {
        await deleteStandaloneMarkup.mutateAsync({ threadId, projectId, operationId })
        pendingStandaloneDeletionOperationIdsRef.current.delete(threadId)
        if (sessionThreadIdRef.current === threadId) {
          sessionThreadIdRef.current = null
          setSessionThreadId(null)
        }
        setSelectedId(null)
        if (!silent) toast.success('Markup deleted.')
        return true
      } catch (error) {
        toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not delete markup.'))
        return false
      }
    },
    [deleteStandaloneMarkup, projectId],
  )

  /** Follow the delete/recreate chain to the id the record lives under now. */
  const resolveRecordId = useCallback((threadId: string) => {
    let id = threadId
    const seen = new Set<string>([id])
    for (;;) {
      const next = recordIdAliasRef.current.get(id)
      if (!next || seen.has(next)) return id
      seen.add(next)
      id = next
    }
  }, [])

  /**
   * Put back a record this visit emptied and dropped, with the strokes it had.
   * The recreated record carries a new id (D25-2), which the alias remembers so
   * a later redo of the same step reaches it, and it takes the visit's role
   * again - it is the visit's own record that was deleted.
   */
  const recreateRecord = useCallback(
    async (threadId: string, list: Stroke[], hasCaption: boolean, onFailure?: () => void) => {
      const geometry = createMarkupGeometry(list, hasCaption)
      if (!projectId || !fileVersionId || !geometry || geometry.strokes.length === 0) {
        toast.error('Markup geometry is invalid or exceeds the supported size.')
        onFailure?.()
        return
      }
      const center = markupCenter(geometry.strokes)
      const inheritedSeverity = recordSeverities.current.get(threadId)
      if (!inheritedSeverity) { toast.error('Set an Issue severity before restoring this markup.'); onFailure?.(); return }
      try {
        const created = await createThread.mutateAsync({
          operation_id: crypto.randomUUID(),
          project_id: projectId,
          file_version_id: fileVersionId,
          thread_type: 'note',
          title: 'Markup',
          severity: inheritedSeverity,
          annotation_shape: 'freehand',
          annotation_page_number: 1,
          annotation_x: center.x,
          annotation_y: center.y,
          annotation_geometry: geometry,
        })
        const recreatedId = (created as { threadId?: unknown } | undefined)?.threadId
        if (typeof recreatedId !== 'string') {
          throw new Error('The markup was restored but its record could not be identified.')
        }
        emptiedRecordIdsRef.current.delete(threadId)
        recordIdAliasRef.current.set(threadId, recreatedId)
        sessionThreadIdRef.current = recreatedId
        setSessionThreadId(recreatedId)
        recordSeverities.current.set(recreatedId, inheritedSeverity)
      } catch (error) {
        toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not restore markup.'))
        onFailure?.()
      }
    },
    [createThread, fileVersionId, projectId],
  )

  const writeGeometry = useCallback(
    (
      threadId: string,
      expected: Stroke[],
      next: Stroke[],
      hasCaption: boolean,
      onFailure?: () => void,
    ) => {
      if (!projectId) return
      const liveId = resolveRecordId(threadId)
      if (pendingDeletionsRef.current.has(liveId)) {
        toast.error('Retry or dismiss the pending deletion before editing this markup.')
        onFailure?.()
        return
      }
      // The record was dropped when a write emptied it: strokes coming back
      // recreate it, and a second empty write has nothing left to do.
      if (emptiedRecordIdsRef.current.has(liveId)) {
        if (next.length === 0) return
        void recreateRecord(liveId, next, hasCaption, onFailure)
        return
      }
      // A write that empties this visit's own record deletes it instead of
      // leaving an empty "Markup" thread in the list (Jimmy, 18 Sep 2026). The
      // visit forgets the id, so the next stroke starts a fresh record (D25-7).
      // Another visit's or user's record, and any record carrying a caption, is
      // left alone.
      if (next.length === 0 && !hasCaption && liveId === sessionThreadIdRef.current) {
        emptiedRecordIdsRef.current.add(liveId)
        void deleteRecord(liveId, { silent: true }).then((deleted) => {
          if (deleted) return
          emptiedRecordIdsRef.current.delete(liveId)
          onFailure?.()
        })
        return
      }
      const expectedGeometry = createMarkupGeometry(expected, hasCaption)
      const geometry = createMarkupGeometry(next, hasCaption)
      if (!expectedGeometry || !geometry) {
        toast.error('Markup geometry is invalid or exceeds the supported size.')
        onFailure?.()
        return
      }
      void updateMarkupGeometry
        .mutateAsync({ threadId: liveId, projectId, expectedGeometry, geometry })
        .catch((error) => {
          toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not update markup.'))
          onFailure?.()
        })
    },
    [deleteRecord, projectId, recreateRecord, resolveRecordId, updateMarkupGeometry],
  )

  const releaseInFlight = useCallback((list: Stroke[]) => {
    for (const stroke of list) inFlightStrokeKeysRef.current.delete(strokeKey(stroke))
  }, [])

  // Append this visit's later strokes to the record the first stroke created.
  const appendStrokes = useCallback(async (threadId: string, list: Stroke[]) => {
    if (!projectId || !fileVersionId || list.length === 0) return
    const geometry = createMarkupGeometry(list, false)
    if (!geometry || geometry.strokes.length === 0) {
      releaseInFlight(list)
      toast.error('Markup geometry is invalid or exceeds the supported size.')
      return
    }
    setPendingWriteCount((count) => count + 1)
    try {
      await addMarkupToThread.mutateAsync({
        threadId,
        fileVersionId,
        projectId,
        batchId: crypto.randomUUID(),
        strokes: geometry.strokes,
      })
      for (const stroke of geometry.strokes) savedStrokeKeysRef.current.add(strokeKey(stroke))
    } catch (error) {
      // The stroke stays in the local draft; the next stroke retries it.
      toast.error(projectPermissionErrorMessage(error, 'threads.write', SAVE_FAILURE_MESSAGE))
    } finally {
      releaseInFlight(geometry.strokes)
      setPendingWriteCount((count) => count - 1)
    }
  }, [addMarkupToThread, fileVersionId, projectId, releaseInFlight])

  // First stroke of the visit: create the one `Markup` record it will own.
  const createSessionRecord = useCallback(async (list: Stroke[], selectedSeverity?: IssuePinSeverityWire) => {
    if (!projectId || !fileVersionId || list.length === 0) return
    const chosenSeverity = selectedSeverity ?? severityRef.current
    if (!chosenSeverity) { releaseInFlight(list); return }
    const geometry = createMarkupGeometry(list, false)
    if (!geometry || geometry.strokes.length === 0) {
      releaseInFlight(list)
      toast.error('Markup geometry is invalid or exceeds the supported size.')
      return
    }
    const center = markupCenter(geometry.strokes)
    createInFlightRef.current = true
    setPendingWriteCount((count) => count + 1)
    try {
      const created = await createThread.mutateAsync({
        operation_id: crypto.randomUUID(),
        project_id: projectId,
        file_version_id: fileVersionId,
        thread_type: 'note',
        title: 'Markup',
        severity: chosenSeverity,
        annotation_shape: 'freehand',
        annotation_page_number: 1,
        annotation_x: center.x,
        annotation_y: center.y,
        annotation_geometry: geometry,
      })
      const threadId = (created as { threadId?: unknown } | undefined)?.threadId
      if (typeof threadId !== 'string') {
        throw new Error('The markup was saved but its record could not be identified.')
      }
      sessionThreadIdRef.current = threadId
      setSessionThreadId(threadId)
      recordSeverities.current.set(threadId, chosenSeverity)
      for (const stroke of geometry.strokes) savedStrokeKeysRef.current.add(strokeKey(stroke))
    } catch (error) {
      toast.error(projectPermissionErrorMessage(error, 'threads.write', SAVE_FAILURE_MESSAGE))
    } finally {
      releaseInFlight(geometry.strokes)
      createInFlightRef.current = false
      setPendingWriteCount((count) => count - 1)
      const queued = queuedStrokesRef.current
      queuedStrokesRef.current = []
      const threadId = sessionThreadIdRef.current
      // Strokes drawn while the create was in flight land on the same record.
      if (threadId && queued.length > 0) void appendStrokes(threadId, queued)
      else releaseInFlight(queued)
    }
  }, [appendStrokes, createThread, fileVersionId, projectId, releaseInFlight])

  /** Save every candidate stroke that is not already saved, in flight or cancelled. */
  const saveUnsavedStrokes = useCallback((candidates: Stroke[], selectedSeverity?: IssuePinSeverityWire) => {
    if (locked) return
    const pending = candidates.filter((stroke) => {
      const key = strokeKey(stroke)
      return !savedStrokeKeysRef.current.has(key)
        && !inFlightStrokeKeysRef.current.has(key)
        && !cancelledStrokeKeysRef.current.has(key)
    })
    if (pending.length === 0) return
    for (const stroke of pending) inFlightStrokeKeysRef.current.add(strokeKey(stroke))
    if (createInFlightRef.current) {
      queuedStrokesRef.current.push(...pending)
      return
    }
    const threadId = sessionThreadIdRef.current
    if (threadId) void appendStrokes(threadId, pending)
    else void createSessionRecord(pending, selectedSeverity)
  }, [appendStrokes, createSessionRecord, locked])

  /** Undo of one committed stroke: delete it from the record, or from the draft. */
  const withdrawStroke = useCallback((stroke: Stroke, onFailure?: () => void) => {
    const key = strokeKey(stroke)
    savedStrokeKeysRef.current.delete(key)
    const threadId = sessionThreadIdRef.current
    const record = threadId ? savedMarkupsRef.current.find((item) => item.id === threadId) : undefined
    if (threadId && record && record.strokes.some((item) => strokeKey(item) === key)) {
      writeGeometry(
        threadId,
        record.strokes,
        record.strokes.filter((item) => strokeKey(item) !== key),
        record.hasCaption,
        onFailure,
      )
      withdrawnFromRecordKeysRef.current.add(key)
      return
    }
    // Still local (or its write is still in flight): drop the local copy and
    // remember the withdrawal, so a landing write is reconciled away below.
    withdrawnFromRecordKeysRef.current.delete(key)
    cancelledStrokeKeysRef.current.add(key)
    setStrokes((current) => current.filter((item) => strokeKey(item) !== key))
  }, [setStrokes, writeGeometry])

  /** Redo of one withdrawn stroke: put it back the same way it was saved. */
  const restoreStroke = useCallback((stroke: Stroke, onFailure?: () => void, originalSeverity?: IssuePinSeverityWire) => {
    const key = strokeKey(stroke)
    cancelledStrokeKeysRef.current.delete(key)
    const threadId = sessionThreadIdRef.current
    if (threadId && withdrawnFromRecordKeysRef.current.has(key)) {
      withdrawnFromRecordKeysRef.current.delete(key)
      // The record may have been emptied by the undo, and an empty record is not
      // derived into `savedMarkups`, so its expected geometry is then no strokes.
      const record = savedMarkupsRef.current.find((item) => item.id === threadId)
      const expected = record?.strokes ?? []
      savedStrokeKeysRef.current.add(key)
      if (expected.some((item) => strokeKey(item) === key)) return
      writeGeometry(threadId, expected, [...expected, stroke], record?.hasCaption ?? false, onFailure)
      return
    }
    setStrokes((current) => (
      current.some((item) => strokeKey(item) === key) ? current : [...current, stroke]
    ))
    saveUnsavedStrokes([stroke], originalSeverity)
  }, [saveUnsavedStrokes, setStrokes, writeGeometry])

  // Reconcile the visit's record with the local draft: drop local copies the
  // record now holds, and remove strokes that were withdrawn while their write
  // was still in flight.
  useEffect(() => {
    if (!sessionThreadId) return
    const record = savedMarkups.find((item) => item.id === sessionThreadId)
    if (!record) return
    const landedAfterWithdrawal = record.strokes.filter((stroke) =>
      cancelledStrokeKeysRef.current.has(strokeKey(stroke)))
    if (landedAfterWithdrawal.length > 0) {
      const next = record.strokes.filter((stroke) =>
        !cancelledStrokeKeysRef.current.has(strokeKey(stroke)))
      for (const stroke of landedAfterWithdrawal) {
        cancelledStrokeKeysRef.current.delete(strokeKey(stroke))
      }
      writeGeometry(sessionThreadId, record.strokes, next, record.hasCaption)
      return
    }
    const recordKeys = new Set(record.strokes.map(strokeKey))
    const remaining = strokes.filter((stroke) => !recordKeys.has(strokeKey(stroke)))
    if (remaining.length !== strokes.length) setStrokes(remaining)
  }, [savedMarkups, sessionThreadId, setStrokes, strokes, writeGeometry])

  /**
   * Toolbar Delete of a saved markup. Undo recreates the record with the same
   * title, shape, position and geometry under a NEW id (D25-2), which the
   * command remembers so a later redo deletes the right one; if the deleted
   * record was this visit's, the recreated one takes that role again.
   */
  const remove = useCallback(
    async (threadId: string) => {
      if (!projectId || locked) return
      const pending = pendingToolbarDeletionsRef.current.get(threadId)
      const markup = savedMarkups.find((item) => item.id === threadId)
      const canDelete = !!pending || (!!markup
        && (markup.createdBy === authenticatedUserId || canManageMarkup)
      )
      if (!canDelete) {
        toast.error('Only the markup creator or a project manager can delete this markup.')
        return
      }
      // Capture undo data and operation identity once. A successful DELETE
      // whose response was lost can return 404 on a later GET, but its receipt
      // remains replayable with this exact operation.
      let context = pending
      if (!context) {
        const existing = await fetchIssue({ issueId: threadId }).catch(() => null)
        const operationId = crypto.randomUUID()
        context = {
          operationId,
          removed: { strokes: markup!.strokes.map((stroke) => structuredClone(stroke)), hasCaption: markup!.hasCaption },
          severity: existing?.severity ?? null,
          wasSessionRecord: sessionThreadIdRef.current === threadId,
        }
        pendingToolbarDeletionsRef.current.set(threadId, context)
      }
      pendingStandaloneDeletionOperationIdsRef.current.set(threadId, context.operationId)
      if (!await deleteRecord(threadId)) return
      pendingToolbarDeletionsRef.current.delete(threadId)

      const { removed, severity: removedSeverity, wasSessionRecord } = context

      const live = { threadId, severity: removedSeverity }
      const command: ViewerHistoryCommand = {
        undo: () => {
          void (async () => {
            const originalThreadId = live.threadId
            const originalScope = restoreScopeRef.current
            const hold = live.severity === null ? history.holdForUndo(command, cancelRestoreSeverity) : null
            try {
              if (hold && !hold.valid()) return
              const geometry = createMarkupGeometry(removed.strokes, removed.hasCaption)
              if (!geometry || !fileVersionId) {
                toast.error('Markup geometry is invalid or exceeds the supported size.')
                discardEdit(command)
                return
              }
              const center = markupCenter(geometry.strokes)
              const restoreSeverity = live.severity ?? await requestRestoreSeverity()
              if (!restoreSeverity) { discardEdit(command); return }
              const currentScope = restoreScopeRef.current
              if (hold && (!hold.valid()
                || live.threadId !== originalThreadId
                || currentScope.projectId !== originalScope.projectId
                || currentScope.fileVersionId !== originalScope.fileVersionId
                || currentScope.activeDraftKey !== originalScope.activeDraftKey
                || currentScope.locked)) {
                discardEdit(command)
                return
              }
              try {
                const created = await createThread.mutateAsync({
                  operation_id: crypto.randomUUID(),
                  project_id: projectId,
                  file_version_id: fileVersionId,
                  thread_type: 'note',
                  title: 'Markup',
                  severity: restoreSeverity,
                  annotation_shape: 'freehand',
                  annotation_page_number: 1,
                  annotation_x: center.x,
                  annotation_y: center.y,
                  annotation_geometry: geometry,
                })
                const recreatedId = (created as { threadId?: unknown } | undefined)?.threadId
                if (typeof recreatedId !== 'string') {
                  throw new Error('The markup was restored but its record could not be identified.')
                }
                live.threadId = recreatedId
                live.severity = restoreSeverity
                recordSeverities.current.set(recreatedId, restoreSeverity)
                if (wasSessionRecord) {
                  sessionThreadIdRef.current = recreatedId
                  setSessionThreadId(recreatedId)
                }
              } catch (error) {
                toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not restore markup.'))
                discardEdit(command)
              }
            } finally {
              hold?.release()
            }
          })()
        },
        redo: () => {
          void (async () => {
            if (!await deleteRecord(live.threadId)) discardEdit(command)
          })()
        },
      }
      recordEdit(command)
    },
    [
      authenticatedUserId,
      canManageMarkup,
      cancelRestoreSeverity,
      createThread,
      deleteRecord,
      discardEdit,
      fileVersionId,
      history,
      locked,
      projectId,
      recordEdit,
      requestRestoreSeverity,
      savedMarkups,
    ],
  )

  // Pen commit: a freehand stroke was drawn. It is saved immediately (D25-6) and
  // recorded as one undo step.
  const draw = useCallback(
    (next: Stroke[]) => {
      if (locked) return
      if (!severityRef.current) { toast.error('Pick a severity before drawing markup.'); return }
      const geometry = createMarkupGeometry(next, false)
      if (!geometry) {
        toast.error('Markup geometry is invalid or exceeds the supported size.')
        return
      }
      const beforeKeys = new Set(strokes.map(strokeKey))
      const added = geometry.strokes.filter((stroke) => !beforeKeys.has(strokeKey(stroke)))
      const originalSeverity = recordSeverities.current.get(sessionThreadIdRef.current ?? '')
        ?? severityRef.current ?? undefined
      setStrokes(geometry.strokes)
      if (added.length > 0) {
        const command: ViewerHistoryCommand = {
          undo: () => {
            for (const stroke of added) withdrawStroke(stroke, () => discardEdit(command))
          },
          redo: () => {
            for (const stroke of added) restoreStroke(stroke, () => discardEdit(command), originalSeverity)
          },
        }
        recordEdit(command)
      }
      saveUnsavedStrokes(geometry.strokes)
    },
    [
      discardEdit,
      locked,
      recordEdit,
      restoreStroke,
      saveUnsavedStrokes,
      setStrokes,
      strokes,
      withdrawStroke,
    ],
  )

  // Eraser commit: one eraser drag removes draft strokes and/or strokes from saved
  // markups. Recorded as a single undo step covering the whole drag.
  const erase = useCallback(
    (batch: MarkupEraseBatch) => {
      if (!projectId || locked) return

      const draftBefore = strokes
      const { hasDraftChange, draftAfter, savedEdits } = computeMarkupEraseResult(batch, strokes, savedMarkups)
      if (hasDraftChange) {
        const afterKeys = new Set(draftAfter.map(strokeKey))
        // An erased draft stroke whose write is still in flight must not come
        // back when that write lands.
        for (const stroke of draftBefore) {
          const key = strokeKey(stroke)
          if (!afterKeys.has(key)) {
            cancelledStrokeKeysRef.current.add(key)
            savedStrokeKeysRef.current.delete(key)
          }
        }
        setStrokes(draftAfter)
      }

      for (const edit of savedEdits) {
        writeGeometry(edit.threadId, edit.prevStrokes, edit.nextStrokes, edit.hasCaption)
      }

      if (hasDraftChange || savedEdits.length > 0) {
        const command: ViewerHistoryCommand = {
          undo: () => {
            if (hasDraftChange) {
              for (const stroke of draftBefore) cancelledStrokeKeysRef.current.delete(strokeKey(stroke))
              setStrokes(draftBefore)
              saveUnsavedStrokes(draftBefore)
            }
            for (const edit of savedEdits) {
              writeGeometry(
                edit.threadId,
                edit.nextStrokes,
                edit.prevStrokes,
                edit.hasCaption,
                () => discardEdit(command),
              )
            }
          },
          redo: () => {
            if (hasDraftChange) {
              const afterKeys = new Set(draftAfter.map(strokeKey))
              for (const stroke of draftBefore) {
                const key = strokeKey(stroke)
                if (!afterKeys.has(key)) cancelledStrokeKeysRef.current.add(key)
              }
              setStrokes(draftAfter)
            }
            for (const edit of savedEdits) {
              writeGeometry(
                edit.threadId,
                edit.prevStrokes,
                edit.nextStrokes,
                edit.hasCaption,
                () => discardEdit(command),
              )
            }
          },
        }
        recordEdit(command)
      }
    },
    [
      discardEdit,
      locked,
      projectId,
      recordEdit,
      saveUnsavedStrokes,
      savedMarkups,
      setStrokes,
      strokes,
      writeGeometry,
    ],
  )

  /**
   * Replace (or, with `null`, remove) one placed text box (Jimmy, 18 Sep 2026,
   * D25-1). A saved box is one `writeGeometry` - the old stroke out, the new one
   * in, the same optimistic-concurrency check every other edit uses - and a box
   * still in the local draft is swapped there and saved like a fresh stroke.
   * Editing, moving and deleting each record one undo step, like erasing.
   */
  const editText = useCallback(
    (target: MarkupTextTarget, next: Stroke | null) => {
      if (locked) return
      const normalized = next ? createMarkupGeometry([next], false)?.strokes[0] ?? null : null
      if (next && !normalized) {
        toast.error('Markup geometry is invalid or exceeds the supported size.')
        return
      }

      if (target.markupId === null) {
        const previous = strokes[target.index]
        if (!previous || previous.kind !== 'text') return
        const after = normalized
          ? strokes.map((stroke, index) => (index === target.index ? normalized : stroke))
          : strokes.filter((_, index) => index !== target.index)
        const applyForward = () => {
          // The replaced stroke must not come back when its write lands.
          cancelledStrokeKeysRef.current.add(strokeKey(previous))
          savedStrokeKeysRef.current.delete(strokeKey(previous))
          setStrokes(after)
          if (normalized) {
            cancelledStrokeKeysRef.current.delete(strokeKey(normalized))
            saveUnsavedStrokes([normalized])
          }
        }
        applyForward()
        recordEdit({
          undo: () => {
            if (normalized) {
              cancelledStrokeKeysRef.current.add(strokeKey(normalized))
              savedStrokeKeysRef.current.delete(strokeKey(normalized))
            }
            cancelledStrokeKeysRef.current.delete(strokeKey(previous))
            setStrokes(strokes)
            saveUnsavedStrokes([previous])
          },
          redo: applyForward,
        })
        return
      }

      const record = savedMarkups.find((item) => item.id === target.markupId)
      const previous = record?.strokes[target.index]
      if (!record || !previous || previous.kind !== 'text') return
      const after = normalized
        ? record.strokes.map((stroke, index) => (index === target.index ? normalized : stroke))
        : record.strokes.filter((_, index) => index !== target.index)
      writeGeometry(record.id, record.strokes, after, record.hasCaption)
      const command: ViewerHistoryCommand = {
        undo: () => writeGeometry(
          record.id,
          after,
          record.strokes,
          record.hasCaption,
          () => discardEdit(command),
        ),
        redo: () => writeGeometry(
          record.id,
          record.strokes,
          after,
          record.hasCaption,
          () => discardEdit(command),
        ),
      }
      recordEdit(command)
    },
    [
      discardEdit,
      locked,
      recordEdit,
      saveUnsavedStrokes,
      savedMarkups,
      setStrokes,
      strokes,
      writeGeometry,
    ],
  )

  /**
   * "Clear my ink from this visit" (More menu, Jimmy 18 Sep 2026): every stroke
   * of the record this visit owns goes in one write, which - being empty -
   * deletes that record, and one undo step recreates it with the same strokes.
   * Other visits' and other users' markup is never touched.
   */
  const visitRecord = useMemo(
    () => (sessionThreadId ? savedMarkups.find((item) => item.id === sessionThreadId) ?? null : null),
    [savedMarkups, sessionThreadId],
  )

  const clearVisitInk = useCallback(() => {
    if (locked) return
    const threadId = sessionThreadIdRef.current
    const record = threadId
      ? savedMarkupsRef.current.find((item) => item.id === threadId)
      : undefined
    if (!threadId || !record || record.strokes.length === 0) return
    const cleared = record.strokes
    const { hasCaption } = record
    writeGeometry(threadId, cleared, [], hasCaption)
    const command: ViewerHistoryCommand = {
      undo: () => writeGeometry(threadId, [], cleared, hasCaption, () => discardEdit(command)),
      redo: () => writeGeometry(threadId, cleared, [], hasCaption, () => discardEdit(command)),
    }
    recordEdit(command)
  }, [discardEdit, locked, recordEdit, writeGeometry])

  // Escape / Cancel: saved ink is untouched (D25-5 - cancel means erase or
  // delete). Only the strokes that have not reached the record are dropped.
  const cancelDraft = useCallback(() => {
    for (const stroke of strokes) {
      const key = strokeKey(stroke)
      cancelledStrokeKeysRef.current.add(key)
      savedStrokeKeysRef.current.delete(key)
    }
    if (activeDraftKey) clearStoredDraft(activeDraftKey)
    setMode('pen')
    // The history belongs to the viewer visit now (D25-2), so cancelling the
    // draft no longer clears it - Escape must not throw away the GD&T and
    // saved-ink steps of the same visit.
  }, [activeDraftKey, clearStoredDraft, strokes])

  // A visit ends when the viewer unmounts or its file version / snapshot scope
  // changes: the next visit creates its own record (D25-7). The history is NOT
  // reset here - the viewer owns that reset for the whole visit (D25-2).
  useEffect(() => {
    const scopeChanged = previousDraftKeyRef.current !== activeDraftKey
    previousDraftKeyRef.current = activeDraftKey
    if (!scopeChanged) return
    pendingDeletionsRef.current.clear()
    pendingStandaloneDeletionOperationIdsRef.current.clear()
    pendingToolbarDeletionsRef.current.clear()
    cancelRestoreSeverity()
    queuedStrokesRef.current = []
    savedStrokeKeysRef.current.clear()
    inFlightStrokeKeysRef.current.clear()
    cancelledStrokeKeysRef.current.clear()
    withdrawnFromRecordKeysRef.current.clear()
    emptiedRecordIdsRef.current.clear()
    recordIdAliasRef.current.clear()
    sessionThreadIdRef.current = null
    setSessionThreadId(null)
    setSelectedId(null)
    severityRef.current = null
    setSeverity(null)
    recordSeverities.current.clear()
  }, [activeDraftKey, cancelRestoreSeverity])

  return {
    mode,
    severity,
    chooseSeverity,
    restoreSeverityRequest,
    chooseRestoreSeverity,
    cancelRestoreSeverity,
    setMode,
    strokes,
    savedMarkups,
    selectedMarkup,
    /** A stroke write is in flight. Saved ink is never blocked on it. */
    isSaving: pendingWriteCount > 0,
    cancelDraft,
    /** Clear every stroke of this visit's own record in one undoable step. */
    clearVisitInk,
    canClearVisitInk: !!visitRecord && !locked,
    clearVisitInkDisabledReason: visitRecord && !locked ? undefined : 'Nothing drawn this visit.',
    draw,
    erase,
    editText,
    select: (id: string) => setSelectedId(id),
    closeSelected: () => setSelectedId(null),
    remove: (id: string) => {
      void remove(id)
    },
    canDeleteSelectedMarkup,
    deleteSelectedMarkupDisabledReason: canDeleteSelectedMarkup
      ? undefined
      : 'Only the markup creator or a project manager can delete this markup.',
    /** Delete only a comment's ink rows — the comment thread itself survives. */
    removeInk: (threadId: string) => {
      if (!projectId || locked) return
      const markup = savedMarkups.find((item) => item.id === threadId)
      const expectedGeometry = markup
        ? createMarkupGeometry(markup.strokes, markup.hasCaption)
        : null
      if (!expectedGeometry) {
        toast.error('The markup changed. Reopen the comment and try again.')
        return
      }
      const pendingDeletion = pendingDeletionsRef.current.get(threadId) ?? {
        operationId: crypto.randomUUID(),
        expectedGeometry,
      }
      pendingDeletionsRef.current.set(threadId, pendingDeletion)
      setSelectedId(null)
      deleteMarkupInk.mutate({
        threadId,
        projectId,
        expectedGeometry: pendingDeletion.expectedGeometry,
        operationId: pendingDeletion.operationId,
      }, {
        onSuccess: () => {
          pendingDeletionsRef.current.delete(threadId)
          toast.success('Markup deleted.')
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not delete the markup.'),
      })
    },
  }
}
