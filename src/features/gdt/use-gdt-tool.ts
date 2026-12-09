import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useCreateIssueWithAnnotation } from '@/features/_shared'
import {
  projectPermissionErrorMessage,
  type ViewerHistory,
  type ViewerHistoryCommand,
} from '@/features/_shared'
import { ZERO_LABEL_OFFSET } from '@/components/workspace/dfm-geometry'
import { formatGdtTitle, type GdtPayload, type GdtSymbolKey } from '@/components/gdt/symbols'
import type { DfmItem } from '@/types'

const CALLOUT_REMOVED_MESSAGE = 'GD&T callout removed.'
const CALLOUT_PLACED_MESSAGE = 'GD&T callout placed.'

/** Everything needed to write one GD&T callout thread again. */
interface GdtCalloutSpec {
  severity: import('@/features/_shared').IssuePinSeverityWire
  title: string
  x: number
  y: number
  geometry: Record<string, unknown>
  priority?: DfmItem['priority']
  category?: DfmItem['category']
  locationLabel?: string
}

export interface UseGdtToolParams {
  projectId: string | undefined
  /** activeVersion?.id - the file version GD&T callouts attach to. */
  fileVersionId: string | undefined
  /** Whether the review package is locked (no edits). */
  locked: boolean
  /** Whether the GD&T tool is the active tool (`activeTool === 'gdt'`). */
  toolActive: boolean
  /** Whether a 2D comment can be placed on the current surface. */
  canPlace: boolean
  /**
   * The shared "create thread + annotation" mutation. Injected (not owned)
   * because markup and pins use the same instance. `isSaving` deliberately
   * does NOT read its isPending — that flag is shared, so a saving markup
   * stroke or pin would read as "GD&T is saving"; this tool counts only its
   * own in-flight writes.
   */
  createThread: ReturnType<typeof useCreateIssueWithAnnotation>
  /** Return the workspace to the Select tool after a placement or dismissal. */
  returnToSelect: () => void
  /**
   * The viewer visit's undo/redo stack (D25-2), shared with markup: a placement
   * and a toolbar delete each become one step of the same history.
   */
  history: ViewerHistory
  /**
   * Delete a placed callout's thread with no confirm step and no success toast
   * (this tool words its own). Resolves false when the delete failed, so the
   * history step drops itself instead of retrying.
   */
  deleteCallout: (threadId: string) => Promise<boolean>
}

/**
 * The complete GD&T placement tool: armed-symbol + draft-position state, the
 * place / save / cancel / dismiss handlers, and the leave-effect. Workspace calls
 * this once and wires its result to the toolbar segment and the drawing canvas -
 * no GD&T placement logic lives in the page anymore.
 *
 * Mirrors `useMarkupTool` (see docs/architecture/workspace-feature-slices.md): the
 * slice owns its placement state; only genuinely shared infra is injected -
 * `createThread` (also used by markup + pins) and `returnToSelect` (the page owns
 * `activeTool`). Placed GD&T callouts render through the dfm items map, not here.
 */
export function useGdtTool({
  projectId,
  fileVersionId,
  locked,
  toolActive,
  canPlace,
  createThread,
  returnToSelect,
  history,
  deleteCallout,
}: UseGdtToolParams) {
  const [selectedSymbol, setSelectedSymbol] = useState<GdtSymbolKey | null>(null)
  const [draftPosition, setDraftPosition] = useState<{ x: number; y: number } | null>(null)
  const [restoreSeverityRequest, setRestoreSeverityRequest] = useState(false)
  const restoreSeverityResolverRef = useRef<((severity: GdtCalloutSpec['severity'] | null) => void) | null>(null)
  const requestRestoreSeverity = useCallback(() => new Promise<GdtCalloutSpec['severity'] | null>((resolve) => {
    if (restoreSeverityResolverRef.current) { resolve(null); return }
    restoreSeverityResolverRef.current = resolve
    setRestoreSeverityRequest(true)
  }), [])
  const chooseRestoreSeverity = useCallback((value: GdtCalloutSpec['severity']) => {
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
  const restoreScopeRef = useRef({ projectId, fileVersionId, locked })
  restoreScopeRef.current = { projectId, fileVersionId, locked }
  // This tool's own in-flight writes (same decoupling as useMarkupTool) — the
  // injected mutation's isPending is shared with markup and pins.
  const [inFlightSaveCount, setInFlightSaveCount] = useState(0)
  const operationIdRef = useRef<string | null>(null)
  const operationPayloadRef = useRef<string | null>(null)
  const previousScopeRef = useRef({ projectId, fileVersionId })

  // The page's "placing GD&T" predicate in the unified surface-click handler.
  const isArmed = toolActive && selectedSymbol !== null

  // Pure draft teardown. The chosen symbol is intentionally kept so re-arming
  // GD&T is one click away. (== the old resetGdtPlacement.)
  const cancelDraft = useCallback(() => {
    setDraftPosition(null)
    operationIdRef.current = null
    operationPayloadRef.current = null
  }, [])

  // Drop the draft frame at a clamped drawing-% point. The caller (the unified
  // click handler) keeps the `canPlace` guard, unchanged from before.
  const placeDraft = useCallback((point: { x: number; y: number }) => {
    setDraftPosition(point)
    operationIdRef.current = crypto.randomUUID()
    operationPayloadRef.current = null
  }, [])

  // User dismissed the placement (popover ✕ / Cancel): tear the draft down and
  // return to Select. (== the old onCancelGdtDraft wiring.)
  const dismiss = useCallback(() => {
    cancelDraft()
    returnToSelect()
  }, [cancelDraft, returnToSelect])

  /**
   * Re-create one callout thread (a redo of a placement, or an undo of a
   * delete) with a fresh operation id. Resolves the new thread id, or null when
   * the write failed - the caller then drops its history step.
   */
  const createCallout = useCallback(
    async (spec: GdtCalloutSpec): Promise<string | null> => {
      if (!projectId || !fileVersionId) return null
      try {
        const created = await createThread.mutateAsync({
          operation_id: crypto.randomUUID(),
          project_id: projectId,
          file_version_id: fileVersionId,
          thread_type: 'note',
          title: spec.title,
          severity: spec.severity,
          annotation_shape: 'gdt',
          annotation_page_number: 1,
          annotation_x: spec.x,
          annotation_y: spec.y,
          annotation_geometry: { ...spec.geometry },
          dfm_priority: spec.priority ?? 'low',
          dfm_category: spec.category ?? 'tolerance',
          dfm_location_label: spec.locationLabel ?? 'Page 1',
          dfm_workflow_status: 'open',
        })
        const threadId = (created as { threadId?: unknown } | undefined)?.threadId
        if (typeof threadId !== 'string') {
          throw new Error('The GD&T callout was saved but its record could not be identified.')
        }
        return threadId
      } catch (error) {
        toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not place GD&T callout.'))
        return null
      }
    },
    [createThread, fileVersionId, projectId],
  )

  /**
   * One history step for a callout that currently exists: undo deletes it, redo
   * creates it again from the same spec under a new id, which the step
   * remembers so the next undo deletes the right thread (D25-2).
   */
  const recordPlacement = useCallback(
    (spec: GdtCalloutSpec, threadId: string) => {
      const live = { threadId }
      const command: ViewerHistoryCommand = {
        undo: () => {
          void (async () => {
            if (await deleteCallout(live.threadId)) toast.success(CALLOUT_REMOVED_MESSAGE)
            else history.discard(command)
          })()
        },
        redo: () => {
          void (async () => {
            const recreatedId = await createCallout(spec)
            if (!recreatedId) {
              history.discard(command)
              return
            }
            live.threadId = recreatedId
            toast.success(CALLOUT_PLACED_MESSAGE)
          })()
        },
      }
      history.record(command)
    },
    [createCallout, deleteCallout, history],
  )

  /**
   * Toolbar Delete of a placed callout: the delete itself, plus the history step
   * that puts it back (same title, shape, position and geometry, new id).
   */
  const removePlacedCallout = useCallback(
    (item: DfmItem) => {
      void (async () => {
        // A failed delete has already toasted its own error.
        if (!await deleteCallout(item.id)) return
        toast.success(CALLOUT_REMOVED_MESSAGE)
        const spec: Omit<GdtCalloutSpec, 'severity'> = {
          title: item.title,
          x: item.pinX,
          y: item.pinY,
          geometry: item.geometry ?? {},
          priority: item.priority,
          category: item.category,
          locationLabel: item.location,
        }
        const live = { threadId: item.id, severity: item.severity }
        const command: ViewerHistoryCommand = {
          undo: () => {
            void (async () => {
              const originalThreadId = live.threadId
              const originalScope = restoreScopeRef.current
              const hold = live.severity === null ? history.holdForUndo(command, cancelRestoreSeverity) : null
              try {
                if (hold && !hold.valid()) return
                const severity = live.severity ?? await requestRestoreSeverity()
                if (!severity) { history.discard(command); return }
                const currentScope = restoreScopeRef.current
                if (hold && (!hold.valid()
                  || live.threadId !== originalThreadId
                  || currentScope.projectId !== originalScope.projectId
                  || currentScope.fileVersionId !== originalScope.fileVersionId
                  || currentScope.locked)) {
                  history.discard(command)
                  return
                }
                const recreatedId = await createCallout({ ...spec, severity })
                if (!recreatedId) history.discard(command)
                else { live.threadId = recreatedId; live.severity = severity }
              } finally {
                hold?.release()
              }
            })()
          },
          redo: () => {
            void (async () => {
              if (await deleteCallout(live.threadId)) toast.success(CALLOUT_REMOVED_MESSAGE)
              else history.discard(command)
            })()
          },
        }
        history.record(command)
      })()
    },
    [cancelRestoreSeverity, createCallout, deleteCallout, history, requestRestoreSeverity],
  )

  const persist = useCallback(
    async (payload: GdtPayload) => {
      if (!projectId || !fileVersionId || !draftPosition || locked || !canPlace) return
      if (!payload.severity) { toast.error('Pick a severity.'); return }
      const { severity, ...frame } = payload
      const geometry: GdtPayload = {
        ...frame,
        labelOffset: payload.labelOffset ?? ZERO_LABEL_OFFSET,
      }
      const operationPayload = JSON.stringify({ projectId, fileVersionId, draftPosition, severity, frame: geometry })
      const operationId = operationPayloadRef.current === operationPayload
        ? (operationIdRef.current ?? crypto.randomUUID())
        : crypto.randomUUID()
      operationIdRef.current = operationId
      operationPayloadRef.current = operationPayload
      setInFlightSaveCount((count) => count + 1)
      try {
        const created = await createThread.mutateAsync({
          operation_id: operationId,
          project_id: projectId,
          file_version_id: fileVersionId,
          thread_type: 'note',
          title: formatGdtTitle(payload),
          severity,
          annotation_shape: 'gdt',
          annotation_page_number: 1,
          annotation_x: draftPosition.x,
          annotation_y: draftPosition.y,
          annotation_geometry: { ...geometry },
          dfm_priority: 'low',
          dfm_category: 'tolerance',
          dfm_location_label: 'Page 1',
          dfm_workflow_status: 'open',
        })
        toast.success(CALLOUT_PLACED_MESSAGE)
        // The placement is one undo step of this visit (D25-2).
        const threadId = (created as { threadId?: unknown } | undefined)?.threadId
        if (typeof threadId === 'string') {
          recordPlacement({
            title: formatGdtTitle(payload),
            severity,
            x: draftPosition.x,
            y: draftPosition.y,
            geometry: { ...geometry },
          }, threadId)
        }
        // Return to Select after a successful placement (matches DFM balloons).
        cancelDraft()
        returnToSelect()
      } catch (error) {
        toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not place GD&T callout.'))
      } finally {
        setInFlightSaveCount((count) => count - 1)
      }
    },
    [
      projectId,
      fileVersionId,
      draftPosition,
      locked,
      canPlace,
      createThread,
      cancelDraft,
      recordPlacement,
      returnToSelect,
    ],
  )

  // Discard the in-progress GD&T draft when leaving the GD&T tool. Save / dismiss
  // / Escape all return to Select, and lock switches to Select too - so this single
  // effect tears the draft down on every exit path (parity with useMarkupTool).
  useEffect(() => {
    if (!toolActive) cancelDraft()
  }, [toolActive, cancelDraft])

  useEffect(() => {
    const previousScope = previousScopeRef.current
    const scopeChanged = previousScope.projectId !== projectId || previousScope.fileVersionId !== fileVersionId
    previousScopeRef.current = { projectId, fileVersionId }
    if (!scopeChanged) return
    cancelDraft()
    cancelRestoreSeverity()
  }, [projectId, fileVersionId, cancelDraft, cancelRestoreSeverity])

  return {
    selectedSymbol,
    selectSymbol: (key: GdtSymbolKey) => setSelectedSymbol(key),
    draftPosition,
    isArmed,
    placeDraft,
    cancelDraft,
    dismiss,
    save: (payload: GdtPayload) => {
      void persist(payload)
    },
    removePlacedCallout,
    restoreSeverityRequest,
    chooseRestoreSeverity,
    cancelRestoreSeverity,
    isSaving: inFlightSaveCount > 0,
  }
}
