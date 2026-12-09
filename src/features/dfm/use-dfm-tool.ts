import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type SetStateAction } from 'react'
import { toast } from 'sonner'

import {
  useCreateDfmPin,
  useDeleteDfmItem,
  useMergedDfmItems,
  useRenameDfmItem,
  useUpdateAnnotation2dPosition,
  useUpdateAnnotationGeometry,
  useUpdateDfmItemStatus,
} from './use-dfm-items'
import { useAddThreadMessage } from './use-thread-messages'
import { useBoundedDoubleClick } from '@/hooks/use-bounded-double-click'
import { useConfirm } from '@/hooks/use-confirm'
import { fileForVersion } from '@/lib/file-version'
import { getDfmItemLabelOffset } from '@/components/workspace/dfm-geometry'
import {
  DFM_GEOMETRY_PERMISSION_REASON,
  projectPermissionErrorMessage,
  type ProjectPermissionKey,
} from '@/features/_shared'
import type {
  DfmItem,
  FileRecord,
  FileVersion,
  LabelOffset,
} from '@/types'

import {
  fileTypeForVersion,
  filterDfmItemsByStatus,
  selectActiveFileDfmItems,
  selectDrawingDfmItems,
  type SnapshotDfmCommentScope,
  type SnapshotDfmScope,
} from './lib/dfm-scope'
import type { DfmStatusFilter } from './types'
import {
  createPinCreationFormValues,
  type PinCreationFormValues,
} from './lib/pin-creation-form'
import {
  createDfmComposerDraft,
  dfmComposerDraftHasContent,
  dfmComposerDraftKey,
  useDfmComposerDraftStore,
  type DfmComposerDraft,
} from './dfm-composer-draft-store'

// A reposition click is distinguished from a pan/orbit drag by pointer travel:
// anything beyond this many px is treated as navigation, not a place-click.
const REPOSITION_CLICK_SLOP_PX = 8
const DFM_DELETE_PERMISSION_REASON = 'You do not have permission to delete comments.'

function selectVisibleDfmItems(
  eligibleItems: DfmItem[],
  options: {
    statusFilter: DfmStatusFilter
    selectedItemId: string | null
    showAllStatuses: boolean
  },
): DfmItem[] {
  if (options.showAllStatuses) return eligibleItems

  const statusVisibleIds = new Set(
    filterDfmItemsByStatus(eligibleItems, options.statusFilter).map((item) => item.id),
  )
  return eligibleItems.filter((item) => (
    statusVisibleIds.has(item.id) || item.id === options.selectedItemId
  ))
}

interface MinimalUser {
  id: string
}

interface ComposerDraftTarget {
  fileVersionId: string
  viewMode: '2d' | '3d'
  snapshotScope?: { partId: string; checkinId: string }
}

interface DfmRevealOptions {
  commentsAlreadyResolved?: boolean
}

export interface UseDfmToolParams {
  projectId: string | undefined
  user: MinimalUser | null | undefined
  projectPermissions: string[]
  files: FileRecord[]

  // Reviews (injected): the active-review ids gate the merged-items query; the lock
  // gates every write path.
  /** null means review ownership is unknown: hide every review-session item. */
  activeReviewIds: string[] | null
  currentSubmissionLocked: boolean
  currentSubmissionReadOnlyMessage?: string
  annotationDisabledReason?: string
  fileVersionId?: string
  snapshotCommentScope?: SnapshotDfmCommentScope
  snapshotReadScope?: SnapshotDfmScope

  // Toolbar (injected): the active tool + setter (pin placement is a tool mode).
  activeTool: string
  setActiveTool: (tool: 'cursor' | 'pin') => void

  // Viewport (injected values/refs - dfm never imports the viewport slice).
  // DFM lives on the 2D drawing only: 3D screens host the lab viewer, which
  // has no DFM pins (21.9B, card 4.7).
  viewMode: '2d' | '3d'
  setViewMode: (mode: '2d' | '3d') => void
  gestureContainer: HTMLDivElement | null
  setPan: Dispatch<SetStateAction<{ x: number; y: number }>>

  // Files context (injected) - the active surface the dfm overlays scope to.
  activeFile: FileRecord | undefined
  activeVersion: FileVersion | undefined
  displayedVersionId: string | null | undefined
  isInspectingVersion: boolean
  setSelectedFileId: (id: string | null) => void
  setSelectedVersionId: (id: string | null) => void

  // Cross-cycle seams owned by the page (so viewport/files, which run before this
  // hook, can read them): the selected item feeds files' clear-on-select + the
  // page's fly-to-pin; the reposition id feeds viewport's pan gating.
  selectedItemId: string | null
  setSelectedItemId: (id: string | null) => void
  repositioningItemId: string | null
  setRepositioningItemId: (id: string | null) => void

  // Composition-root callbacks (injected - no feature import):
  /** Ask the composition root to reveal Comments for the active hierarchy context. */
  onCommentsRequested: () => void
  /** Whether a 2D comment may be placed on the current surface (shared with gdt). */
  canPlace2dCommentOnCurrentSurface: boolean
  /** The gdt tool is armed with a symbol (the 2D click should drop a gdt draft). */
  gdtArmed: boolean
  /** Place a gdt draft at the given drawing-percent point. */
  placeGdtDraft: (point: { x: number; y: number }) => void
  /** Markup adapter injected at the composition seam; keeps dfm free of markup imports. */
  closeSelectedMarkup: () => void
}

/**
 * The complete Workspace DFM experience on the 2D drawing: all balloon state,
 * the merged-item query + scoping, permissions, pin placement/creation, anchor
 * reposition and balloon reveal (sidebar / spotlight / 2D). The page calls this
 * once and wires the result to the toolbar and the drawing canvas. DFM is not
 * on 3D screens (21.9B, card 4.7): the lab viewer hosts the model there.
 *
 * DFM is the workspace's integration hub, so it has a wide injected surface:
 * viewport values, the active-file context, and two cross-cycle seams the page
 * owns (`selectedItemId`, `repositioningItemId`) because viewport/files run
 * before this hook and read them.
 */
export function useDfmTool(params: UseDfmToolParams) {
  const {
    projectId,
    user,
    projectPermissions,
    files,
    activeReviewIds,
    currentSubmissionLocked,
    currentSubmissionReadOnlyMessage,
    annotationDisabledReason,
    fileVersionId,
    snapshotCommentScope,
    snapshotReadScope,
    activeTool,
    setActiveTool,
    viewMode,
    setViewMode,
    gestureContainer,
    setPan,
    activeFile,
    activeVersion,
    displayedVersionId,
    isInspectingVersion,
    setSelectedFileId,
    setSelectedVersionId,
    selectedItemId,
    setSelectedItemId,
    repositioningItemId,
    setRepositioningItemId,
    onCommentsRequested,
    canPlace2dCommentOnCurrentSurface,
    gdtArmed,
    placeGdtDraft,
    closeSelectedMarkup,
  } = params
  const confirm = useConfirm()

  const drawingRef = useRef<HTMLDivElement>(null)
  // Down position for a 2D reposition click (ref so it survives effect re-runs).
  const reposition2dDownRef = useRef<{ id: number; x: number; y: number } | null>(null)

  // ── Data ────────────────────────────────────────────────────
  const { createPin, retryPin, dismissPin } = useCreateDfmPin(snapshotCommentScope)
  const updateAnnotationGeometry = useUpdateAnnotationGeometry()
  const updateAnnotation2dPosition = useUpdateAnnotation2dPosition()
  const addDfmComment = useAddThreadMessage()
  const updateDfmItemStatus = useUpdateDfmItemStatus()
  const deleteDfmItem = useDeleteDfmItem()
  const renameDfmItem = useRenameDfmItem()
  const {
    items: dfmItems,
    error: dfmItemsReadError,
    isFetching: dfmItemsReadFetching,
    refetch: refetchDfmItems,
  } = useMergedDfmItems(projectId, {
    excludeActiveReviewIds: activeReviewIds ?? undefined,
    excludeAllReviewSessions: activeReviewIds === null,
    fileVersionId,
    snapshotScope: snapshotReadScope,
  })
  const collaborationReadError = dfmItemsReadError
  const collaborationReadRetrying = dfmItemsReadFetching
  const retryCollaborationReads = useCallback(async () => {
    if (dfmItemsReadError) await refetchDfmItems()
  }, [dfmItemsReadError, refetchDfmItems])

  // ── Local state ─────────────────────────────────────────────
  // The composer, its anchor and staged Files share one
  // account/project/surface lifetime. Keeping the whole unit in a feature-owned
  // module store lets auth remounts and in-app navigation suspend it without
  // destroying it; returning to the same surface restores the host and content.
  // The composer lives on the 2D drawing only (no DFM on 3D screens, 21.9B).
  const composerFileVersionId = viewMode === '2d' ? activeVersion?.id : undefined
  const composerSnapshotScope = useMemo(() => snapshotReadScope ? {
    partId: snapshotReadScope.partId,
    checkinId: snapshotReadScope.checkinId,
  } : undefined, [snapshotReadScope])
  const activeComposerDraftKey = user?.id && projectId && composerFileVersionId
    ? dfmComposerDraftKey({
        ownerUserId: user.id,
        projectId,
        fileVersionId: composerFileVersionId,
        viewMode,
        snapshotScope: composerSnapshotScope,
      })
    : null
  const storedComposerDraft = useDfmComposerDraftStore((state) => (
    activeComposerDraftKey ? state.drafts[activeComposerDraftKey] : undefined
  ))
  const setStoredComposerDraft = useDfmComposerDraftStore((state) => state.setDraft)
  const clearStoredComposerDraft = useDfmComposerDraftStore((state) => state.clearDraft)
  const emptyComposerDraftRef = useRef(createPinCreationFormValues())
  const composerDraft = storedComposerDraft?.values ?? emptyComposerDraftRef.current
  const pinPosition = storedComposerDraft?.pinPosition ?? null

  const updateStoredComposerDraft = useCallback((
    updater: (current: DfmComposerDraft) => DfmComposerDraft,
    createIfMissing = true,
  ) => {
    if (!activeComposerDraftKey || !user?.id || !projectId || !composerFileVersionId) return
    const current = useDfmComposerDraftStore.getState().drafts[activeComposerDraftKey]
    if (!current && !createIfMissing) return
    const base = current ?? createDfmComposerDraft({
      ownerUserId: user.id,
      projectId,
      fileVersionId: composerFileVersionId,
      viewMode,
      snapshotScope: composerSnapshotScope,
    })
    setStoredComposerDraft(activeComposerDraftKey, updater(base))
  }, [
    activeComposerDraftKey,
    composerFileVersionId,
    composerSnapshotScope,
    projectId,
    setStoredComposerDraft,
    user?.id,
    viewMode,
  ])

  const setPinPosition = useCallback((position: { x: number; y: number } | null) => {
    updateStoredComposerDraft(
      (current) => ({ ...current, pinPosition: position, ...(position ? { pin3dPosition: null } : {}) }),
      position !== null,
    )
  }, [updateStoredComposerDraft])

  const setComposerDraft = useCallback((next: SetStateAction<PinCreationFormValues>) => {
    updateStoredComposerDraft((current) => ({
      ...current,
      values: typeof next === 'function' ? next(current.values) : next,
    }))
  }, [updateStoredComposerDraft])

  const pendingResolved2dCommentsRef = useRef<string | null>(null)
  const [pending2dDfmRevealId, setPending2dDfmRevealId] = useState<string | null>(null)
  const [isCreatingDfmPin, setIsCreatingDfmPin] = useState(false)
  const [bannerDismissed, setBannerDismissed] = useState(false)
  const [dfmMilestoneComplete, setDfmMilestoneComplete] = useState(false)
  const [dfmStatusFilter, setDfmStatusFilter] = useState<DfmStatusFilter>('active')
  const [composerHostMounted, setComposerHostMounted] = useState(false)
  const composerHostCountRef = useRef(0)
  const handleComposerHostMountChange = useCallback((mounted: boolean) => {
    composerHostCountRef.current = Math.max(0, composerHostCountRef.current + (mounted ? 1 : -1))
    setComposerHostMounted(composerHostCountRef.current > 0)
  }, [])

  const canAnnotate = projectPermissions.includes('threads.write') && !annotationDisabledReason
  const annotateDisabledReason = canAnnotate
    ? undefined
    : annotationDisabledReason ?? "You have view-only access, so you can't add comments or markup."
  const isPlacingPin = activeTool === 'pin'
  const setIsPlacingPin = useCallback((value: boolean) => {
    if (value && (currentSubmissionLocked || !canAnnotate)) {
      toast.error(currentSubmissionLocked ? 'This review package is under review.' : annotateDisabledReason ?? "You have view-only access, so you can't add comments or markup.")
      return
    }
    setActiveTool(value ? 'pin' : 'cursor')
  }, [annotateDisabledReason, canAnnotate, currentSubmissionLocked, setActiveTool])

  // ── Permissions ─────────────────────────────────────────────
  const canUpdateDfmItemGeometry = useCallback((item: DfmItem) => {
    if (currentSubmissionLocked || !canAnnotate || item._pendingStatus || !user?.id) return false
    return item.createdBy === user.id || projectPermissions.includes('reviews.manage')
  }, [canAnnotate, currentSubmissionLocked, projectPermissions, user?.id])

  const deletePermissionForDfmItem = useCallback((item: DfmItem): ProjectPermissionKey => (
    item.reviewSessionId ? 'reviews.manage' : 'project.members.manage'
  ), [])

  const canDeleteDfmItem = useCallback((item: DfmItem) => {
    if (currentSubmissionLocked || item._pendingStatus) return false
    return projectPermissions.includes(deletePermissionForDfmItem(item))
  }, [currentSubmissionLocked, deletePermissionForDfmItem, projectPermissions])

  const getDeleteDfmItemDisabledReason = useCallback((item: DfmItem) => {
    if (currentSubmissionLocked) return currentSubmissionReadOnlyMessage ?? 'This review package is under review.'
    if (canDeleteDfmItem(item)) return undefined
    return DFM_DELETE_PERMISSION_REASON
  }, [canDeleteDfmItem, currentSubmissionLocked, currentSubmissionReadOnlyMessage])

  // Anchor reposition reuses the balloon-drag permission gate, but is offered
  // only for DFM balloons (not GD&T callouts).
  const canRepositionDfmItem = useCallback((item: DfmItem) => {
    return item.shape !== 'gdt' && canUpdateDfmItemGeometry(item)
  }, [canUpdateDfmItemGeometry])

  const getRepositionDfmItemDisabledReason = useCallback((item: DfmItem) => {
    if (item.shape === 'gdt') return undefined
    if (currentSubmissionLocked) return currentSubmissionReadOnlyMessage ?? 'This review package is under review.'
    if (item._pendingStatus) return 'Wait for this comment to finish saving before moving it.'
    if (!canAnnotate) return annotateDisabledReason
    if (!user?.id) return 'Sign in to move comments.'
    if (item.createdBy === user.id || projectPermissions.includes('reviews.manage')) return undefined
    return 'Only the comment creator or a review manager can move this pin.'
  }, [annotateDisabledReason, canAnnotate, currentSubmissionLocked, currentSubmissionReadOnlyMessage, projectPermissions, user?.id])

  // Owner-level capability from the shared permission context (only project.owner
  // carries project.members.manage) — never derived from raw project_members rows,
  // which would miss org-derived owners.
  const isProjectOwner = useMemo(
    () => projectPermissions.includes('project.members.manage'),
    [projectPermissions],
  )

  // Renaming a pin title is allowed only for its creator or a project owner.
  // The rename_thread RPC is authoritative; this just hides the affordance.
  const canRenameDfmItem = useCallback((item: DfmItem) => {
    if (!canAnnotate || !user?.id || item._pendingStatus) return false
    return item.authorId === user.id || isProjectOwner
  }, [canAnnotate, isProjectOwner, user?.id])

  const handleRenameDfmItemTitle = useCallback(async (item: DfmItem, title: string) => {
    if (!projectId) return
    try {
      await renameDfmItem.mutateAsync({ itemId: item.id, projectId, title })
    } catch (error) {
      toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not rename this comment.'))
      throw error // keep the inline editor open so the edit isn't silently lost
    }
  }, [projectId, renameDfmItem])

  // A 2D balloon's label offset. The 3D pin-command path (b87d3f56, card 1.2)
  // left with DFM on 3D screens (21.9B, card 4.7).
  const handleUpdateDfmItemGeometry = useCallback(async (item: DfmItem, labelOffset: LabelOffset) => {
    if (!projectId || !canUpdateDfmItemGeometry(item)) return
    try {
      await updateAnnotationGeometry.mutateAsync({
        itemId: item.id,
        projectId,
        geometry: { ...(item.geometry ?? {}), labelOffset },
      })
    } catch (error) {
      toast.error(projectPermissionErrorMessage(error, 'reviews.manage', 'Could not reposition balloon.', DFM_GEOMETRY_PERMISSION_REASON))
      throw error
    }
  }, [canUpdateDfmItemGeometry, projectId, updateAnnotationGeometry])

  // A lock can arrive asynchronously from another reviewer. It may stop writes,
  // but it is not consent to destroy a local composer draft; the module-owned
  // draft remains available for copying or recovery after the lock clears.
  useEffect(() => {
    if (!currentSubmissionLocked && canAnnotate) return
    setRepositioningItemId(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only fire on lock transition
  }, [canAnnotate, currentSubmissionLocked])

  // ── Item scoping ────────────────────────────────────────────

  const activeVersionDfmItems = useMemo(() => {
    if (!activeVersion?.id) return dfmItems
    return dfmItems.filter((item) => (
      !item.file_version_id || item.file_version_id === activeVersion.id
    ))
  }, [activeVersion?.id, dfmItems])

  // Canvas-level filter: only items for the currently displayed surface.
  const activeFileDfmItems = useMemo(
    () => selectActiveFileDfmItems(dfmItems, { displayedVersionId, isInspectingVersion, revisionPackageDfmItems: activeVersionDfmItems }),
    [activeVersionDfmItems, dfmItems, displayedVersionId, isInspectingVersion],
  )

  const sidebarDfmItems = useMemo(() => {
    return activeFileDfmItems
  }, [activeFileDfmItems])

  const crossFileActionableCount = 0

  // For the 2D canvas overlay: further filter to 2D file types when no specific version is selected.
  const drawingDfmItems = useMemo(
    () => selectDrawingDfmItems(dfmItems, { files, displayedVersionId, activeFileDfmItems }),
    [dfmItems, files, displayedVersionId, activeFileDfmItems],
  )

  const filteredDrawingDfmItems = useMemo(
    () => selectVisibleDfmItems(drawingDfmItems, {
      statusFilter: dfmStatusFilter,
      selectedItemId,
      showAllStatuses: !!snapshotReadScope,
    }),
    [dfmStatusFilter, drawingDfmItems, selectedItemId, snapshotReadScope],
  )

  const selectedDrawingItem = filteredDrawingDfmItems.find((item) => item.id === selectedItemId) ?? null

  const openCount = dfmItems.filter((item) => item.status !== 'resolved').length
  const allResolved = dfmItems.length > 0 && openCount === 0

  // ── 2D balloon reveal (pan-to + select) ─────────────────────
  const panTo2dDfmItem = useCallback((item: DfmItem) => {
    const drawing = drawingRef.current
    const container = gestureContainer
    if (!drawing || !container) return false

    const renderedPdfCanvas = drawing.querySelector('canvas')
    const renderedImage = drawing.querySelector('img')
    const drawingGeometryReady = renderedPdfCanvas instanceof HTMLCanvasElement
      ? renderedPdfCanvas.width > 0 && renderedPdfCanvas.height > 0
      : renderedImage instanceof HTMLImageElement
        ? renderedImage.complete && renderedImage.naturalWidth > 0 && renderedImage.naturalHeight > 0
        : false
    if (!drawingGeometryReady) return false

    const drawingRect = drawing.getBoundingClientRect()
    const containerRect = container.getBoundingClientRect()
    if (
      drawingRect.width <= 0 ||
      drawingRect.height <= 0 ||
      containerRect.width <= 0 ||
      containerRect.height <= 0
    ) return false

    // Target the visible marker (balloon/frame), which may be dragged off the
    // page via its label offset - not just the anchor pin, so off-page markers
    // are brought fully into view instead of stopping at the page edge.
    const labelOffset = getDfmItemLabelOffset(item)
    const pinClientX = drawingRect.left + drawingRect.width * ((item.pinX + labelOffset.x) / 100)
    const pinClientY = drawingRect.top + drawingRect.height * ((item.pinY + labelOffset.y) / 100)
    const targetClientX = containerRect.left + containerRect.width / 2
    const targetClientY = containerRect.top + containerRect.height / 2
    const deltaX = targetClientX - pinClientX
    const deltaY = targetClientY - pinClientY

    if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) return true
    setPan((current) => ({ x: current.x + deltaX, y: current.y + deltaY }))
    return true
  }, [gestureContainer, setPan])

  useEffect(() => {
    if (!pending2dDfmRevealId || viewMode !== '2d') return

    const item = dfmItems.find((candidate) => candidate.id === pending2dDfmRevealId)
    if (!item) return

    const file = fileForVersion(files, item.file_version_id)
    const fileType = file?.file_type ?? fileTypeForVersion(files, item.file_version_id)
    if (fileType !== 'pdf' && fileType !== 'image' && fileType !== 'unknown') {
      if (pendingResolved2dCommentsRef.current === item.id) {
        pendingResolved2dCommentsRef.current = null
      }
      setPending2dDfmRevealId(null)
      return
    }
    if (file && activeFile?.id !== file.id) return
    if (item.file_version_id && displayedVersionId !== item.file_version_id) return

    let cancelled = false
    let frame = 0
    let attempts = 0
    const maxAttempts = 180

    const tryPan = () => {
      if (cancelled) return
      attempts += 1
      if (panTo2dDfmItem(item)) {
        setSelectedItemId(item.id)
        if (pendingResolved2dCommentsRef.current !== item.id) {
          onCommentsRequested()
        }
        pendingResolved2dCommentsRef.current = null
        setPending2dDfmRevealId(null)
        return
      }
      if (attempts >= maxAttempts) {
        setSelectedItemId(item.id)
        if (pendingResolved2dCommentsRef.current !== item.id) {
          onCommentsRequested()
        }
        pendingResolved2dCommentsRef.current = null
        setPending2dDfmRevealId(null)
        return
      }
      frame = window.requestAnimationFrame(tryPan)
    }

    frame = window.requestAnimationFrame(tryPan)
    return () => {
      cancelled = true
      window.cancelAnimationFrame(frame)
    }
  }, [activeFile?.id, dfmItems, displayedVersionId, files, onCommentsRequested, panTo2dDfmItem, pending2dDfmRevealId, setSelectedItemId, viewMode])

  // ── 2D pin placement ────────────────────────────────────────
  // (Declared ahead of the selection handlers below, which dismiss in-progress
  // placement via resetPlacement.)
  const place2dPinAtClientPoint = useCallback((point: { clientX: number; clientY: number }) => {
    if (!drawingRef.current || !canPlace2dCommentOnCurrentSurface) return
    setSelectedItemId(null)

    const rect = drawingRef.current.getBoundingClientRect()
    const x = ((point.clientX - rect.left) / rect.width) * 100
    const y = ((point.clientY - rect.top) / rect.height) * 100
    setPinPosition({ x: Math.max(0, Math.min(100, x)), y: Math.max(0, Math.min(100, y)) })
  }, [canPlace2dCommentOnCurrentSurface, setPinPosition, setSelectedItemId])

  const { registerClick: register2dPinPlacementClick, reset: reset2dPinPlacementDoubleClick } =
    useBoundedDoubleClick(place2dPinAtClientPoint)

  const clearComposerContent = useCallback((draftKey = activeComposerDraftKey) => {
    if (draftKey) clearStoredComposerDraft(draftKey)
  }, [activeComposerDraftKey, clearStoredComposerDraft])

  const clearPlacementHost = useCallback(() => {
    reset2dPinPlacementDoubleClick()
    setIsPlacingPin(false)
    setPinPosition(null)
  }, [reset2dPinPlacementDoubleClick, setIsPlacingPin, setPinPosition])

  const resetPlacementInFlightRef = useRef<Promise<boolean> | null>(null)
  const resetPlacement = useCallback((
    target?: ComposerDraftTarget,
    discardRelatedDraft?: () => boolean | Promise<boolean>,
  ): Promise<boolean> => {
    if (resetPlacementInFlightRef.current) return resetPlacementInFlightRef.current

    const operation = (async () => {
      const targetDraftKey = target && user?.id && projectId
        ? dfmComposerDraftKey({
            ownerUserId: user.id,
            projectId,
            fileVersionId: target.fileVersionId,
            viewMode: target.viewMode,
            snapshotScope: target.snapshotScope,
          })
        : activeComposerDraftKey
      const targetDraft = targetDraftKey
        ? useDfmComposerDraftStore.getState().drafts[targetDraftKey]
        : undefined
      if (targetDraft && dfmComposerDraftHasContent(targetDraft)) {
        const confirmed = await confirm({
          variant: 'destructive',
          title: 'Discard this comment draft?',
          description:
            'Your title, description, priority, attachments, and markup will be discarded.',
          confirmLabel: 'Discard draft',
        })
        if (!confirmed) return false
      }
      if (discardRelatedDraft && !await discardRelatedDraft()) return false

      clearComposerContent(targetDraftKey)
      clearPlacementHost()
      return true
    })().finally(() => {
      if (resetPlacementInFlightRef.current === operation) {
        resetPlacementInFlightRef.current = null
      }
    })

    resetPlacementInFlightRef.current = operation
    return operation
  }, [activeComposerDraftKey, clearComposerContent, clearPlacementHost, confirm, projectId, user?.id])

  // The host reports its real mount lifetime from PinCreationForm. Deferring
  // one frame avoids flagging the normal anchor-render-host commit, while still
  // catching any future stage door that hides an active-surface draft.
  useEffect(() => {
    if (!import.meta.env.DEV || !storedComposerDraft) return undefined
    if (!dfmComposerDraftHasContent(storedComposerDraft)) return undefined
    if (!storedComposerDraft.pinPosition) return undefined
    const frame = window.requestAnimationFrame(() => {
      if (composerHostCountRef.current === 0) {
        console.error('DFM composer invariant violated: an anchored draft has no mounted host.')
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [composerHostMounted, storedComposerDraft])

  // ── Balloon selection / reveal handlers ─────────────────────
  // This is the one existing-item selection sink. Every 2D/sidebar/reveal door
  // reaches it only after resetPlacement has either preserved or cleared the
  // DFM-owned composer draft.
  const commitDfmItemSelection = useCallback((
    itemId: string | null,
    options?: DfmRevealOptions,
  ) => {
    if (itemId) closeSelectedMarkup()
    if (!itemId) setPending2dDfmRevealId(null)
    setSelectedItemId(itemId)
    if (itemId && !options?.commentsAlreadyResolved) onCommentsRequested()
  }, [closeSelectedMarkup, onCommentsRequested, setSelectedItemId])

  const handleDfmItemSelect = useCallback(async (
    itemId: string | null,
    options?: DfmRevealOptions,
  ): Promise<boolean> => {
    if (itemId && !(await resetPlacement())) return false
    commitDfmItemSelection(itemId, options)
    return true
  }, [commitDfmItemSelection, resetPlacement])

  const start2dDfmReveal = useCallback((itemId: string, options?: DfmRevealOptions) => {
    closeSelectedMarkup()
    setSelectedItemId(null)
    pendingResolved2dCommentsRef.current = options?.commentsAlreadyResolved ? itemId : null
    setPending2dDfmRevealId(itemId)
    if (!options?.commentsAlreadyResolved) onCommentsRequested()
  }, [closeSelectedMarkup, onCommentsRequested, setSelectedItemId])

  const begin2dDfmReveal = useCallback(async (itemId: string): Promise<boolean> => {
    if (!(await resetPlacement())) return false
    start2dDfmReveal(itemId)
    return true
  }, [resetPlacement, start2dDfmReveal])

  const handleDfmSidebarItemSelect = useCallback(async (
    itemId: string | null,
  ): Promise<boolean> => {
    if (!itemId) {
      return handleDfmItemSelect(null)
    }

    if (viewMode !== '2d') {
      return handleDfmItemSelect(itemId)
    }

    const item = dfmItems.find((candidate) => candidate.id === itemId)
    const fileType = fileTypeForVersion(files, item?.file_version_id)
    if (fileType === 'pdf' || fileType === 'image' || fileType === 'unknown') {
      return begin2dDfmReveal(itemId)
    }

    return handleDfmItemSelect(itemId)
  }, [begin2dDfmReveal, dfmItems, files, handleDfmItemSelect, viewMode])

  const handleSpotlightDfmSelect = useCallback(async (
    item: DfmItem,
    options?: Pick<DfmRevealOptions, 'commentsAlreadyResolved'>,
  ): Promise<boolean> => {
    if (!(await resetPlacement())) return false

    if (!item.file_version_id) {
      commitDfmItemSelection(item.id, {
        commentsAlreadyResolved: options?.commentsAlreadyResolved,
      })
      return true
    }

    const file = fileForVersion(files, item.file_version_id)
    if (file) {
      const baselineId = file.current_version_id ?? file.versions?.[0]?.id ?? null
      const targetVersionId = item.file_version_id ?? baselineId
      setSelectedFileId(file.id)
      setViewMode(file.file_type === 'cad' ? '3d' : '2d')
      setSelectedVersionId(targetVersionId === baselineId ? null : targetVersionId)
    }
    if (file?.file_type === 'cad') {
      // No DFM on 3D screens (21.9B): the item is selected, nothing is revealed.
      commitDfmItemSelection(item.id, {
        commentsAlreadyResolved: options?.commentsAlreadyResolved,
      })
      return true
    }
    start2dDfmReveal(item.id, options)
    return true
  }, [commitDfmItemSelection, files, resetPlacement, start2dDfmReveal, setSelectedFileId, setSelectedVersionId, setViewMode])

  useEffect(() => {
    setRepositioningItemId(null)
  }, [viewMode, setRepositioningItemId])

  // ── Surface click (pin + GD&T placement) ────────────────────
  const handlePreviewClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!drawingRef.current) return
    const placingGdt = gdtArmed

    if (currentSubmissionLocked || !canAnnotate) return

    if (!isPlacingPin && !placingGdt) {
      if (!canPlace2dCommentOnCurrentSurface) {
        setSelectedItemId(null)
        return
      }
      register2dPinPlacementClick(
        { clientX: event.clientX, clientY: event.clientY },
        { clientX: event.clientX, clientY: event.clientY },
      )
      setSelectedItemId(null)
      return
    }

    const rect = drawingRef.current.getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * 100
    const y = ((event.clientY - rect.top) / rect.height) * 100
    const clamped = { x: Math.max(0, Math.min(100, x)), y: Math.max(0, Math.min(100, y)) }

    if (placingGdt) {
      if (!canPlace2dCommentOnCurrentSurface) return
      placeGdtDraft(clamped)
      return
    }
    if (isPlacingPin) {
      if (!canPlace2dCommentOnCurrentSurface) return
      reset2dPinPlacementDoubleClick()
      setPinPosition(clamped)
    }
  }, [canAnnotate, canPlace2dCommentOnCurrentSurface, currentSubmissionLocked, gdtArmed, isPlacingPin, placeGdtDraft, register2dPinPlacementClick, reset2dPinPlacementDoubleClick, setPinPosition, setSelectedItemId])

  /** Clear the 2D pin draft (used by the page's Escape hotkey). */
  const clearPinDrafts = useCallback(
    (
      target?: ComposerDraftTarget,
      discardRelatedDraft?: () => boolean | Promise<boolean>,
    ): Promise<boolean> => resetPlacement(target, discardRelatedDraft),
    [resetPlacement],
  )

  // ── Create ──────────────────────────────────────────────────
  const handleCreateItem = useCallback(async (
    values: PinCreationFormValues,
  ): Promise<boolean> => {
    if (isCreatingDfmPin || currentSubmissionLocked || !canAnnotate) {
      if (!canAnnotate) toast.error(annotateDisabledReason ?? "You have view-only access, so you can't add comments or markup.")
      return false
    }
    if (!projectId || !activeVersion || !pinPosition || !values.title) return false
    if (!values.severity) { toast.error('Pick a severity.'); return false }
    if (viewMode !== '2d') {
      toast.error('Switch to 2D view to place comments on the drawing.')
      return false
    }
    const activeFileType = fileTypeForVersion(files, activeVersion.id)
    if (activeFileType !== 'pdf' && activeFileType !== 'image') {
      toast.error(`Cannot place a comment on a file of type "${activeFileType}". Switch to the correct view mode.`)
      return false
    }
    setIsCreatingDfmPin(true)
    clearComposerContent()
    setIsPlacingPin(false)
    setPinPosition(null)
    try {
      await createPin({
        projectId,
        fileVersionId: activeVersion.id,
        title: values.title,
        description: values.description,
        priority: values.priority,
        severity: values.severity,
        category: 'general',
        location: 'Page 1',
        pinX: pinPosition.x,
        pinY: pinPosition.y,
        pageNumber: 1,
        attachments: values.attachments,
      })
    } catch {
      // Error is already surfaced on the pending pin in the sidebar
    } finally {
      setIsCreatingDfmPin(false)
    }
    return true
  }, [activeVersion, annotateDisabledReason, canAnnotate, clearComposerContent, createPin, currentSubmissionLocked, files, isCreatingDfmPin, pinPosition, projectId, setIsPlacingPin, setPinPosition, viewMode])

  // ── Anchor reposition (move the part-touching end) ───────────
  // Begin moving the selected pin's anchor: disarm placement tools and clear the
  // popover so the next surface click relocates it (and isn't read as a new pin).
  const handleStartReposition = useCallback((itemId: string) => {
    if (!canAnnotate) {
      toast.error(annotateDisabledReason ?? "You have view-only access, so you can't add comments or markup.")
      return
    }
    setRepositioningItemId(itemId)
    if (activeTool !== 'cursor') setActiveTool('cursor')
    setPinPosition(null)
  }, [activeTool, annotateDisabledReason, canAnnotate, setActiveTool, setPinPosition, setRepositioningItemId])

  const handleReposition2dCommit = useCallback(async (pinX: number, pinY: number) => {
    const itemId = repositioningItemId
    setRepositioningItemId(null)
    if (!itemId || !projectId) return
    const item = dfmItems.find((candidate) => candidate.id === itemId)
    if (!item || !canRepositionDfmItem(item)) return
    try {
      await updateAnnotation2dPosition.mutateAsync({ itemId, projectId, pinX, pinY })
    } catch (error) {
      toast.error(projectPermissionErrorMessage(error, 'reviews.manage', 'Could not reposition the pin.', DFM_GEOMETRY_PERMISSION_REASON))
    }
  }, [repositioningItemId, projectId, dfmItems, canRepositionDfmItem, updateAnnotation2dPosition, setRepositioningItemId])

  /**
   * Delete one thread behind a pin or callout. `successMessage: null` deletes
   * silently, for a caller that words its own confirmation - the GD&T undo path
   * (D25-2). Resolves true only when the thread is gone.
   */
  const handleDeleteDfmItem = useCallback(async (
    itemId: string,
    options?: { successMessage?: string | null },
  ) => {
    if (!projectId) return false
    const item = dfmItems.find((candidate) => candidate.id === itemId)
    if (!item) return false
    const deletePermission = deletePermissionForDfmItem(item)
    if (!canDeleteDfmItem(item)) {
      toast.error(getDeleteDfmItemDisabledReason(item) ?? DFM_DELETE_PERMISSION_REASON)
      return false
    }
    const successMessage = options?.successMessage === undefined
      ? 'Comment deleted.'
      : options.successMessage
    try {
      await deleteDfmItem.mutateAsync({ itemId, projectId })
      setSelectedItemId(null)
      if (successMessage) toast.success(successMessage)
      return true
    } catch (error) {
      toast.error(projectPermissionErrorMessage(error, deletePermission, 'Could not delete comment.', DFM_DELETE_PERMISSION_REASON))
      return false
    }
  }, [canDeleteDfmItem, deleteDfmItem, deletePermissionForDfmItem, dfmItems, getDeleteDfmItemDisabledReason, projectId, setSelectedItemId])

  // Esc cancels an in-progress reposition (no-op). Capture phase + stopPropagation
  // keeps the tool-hotkey handler from also reacting to the same Esc.
  useEffect(() => {
    if (!repositioningItemId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setRepositioningItemId(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [repositioningItemId, setRepositioningItemId])

  // Reposition is always tied to the selected pin: cancel it if the selection
  // clears or moves to a different pin (e.g. surface/view switch).
  useEffect(() => {
    if (repositioningItemId && repositioningItemId !== selectedItemId) {
      setRepositioningItemId(null)
    }
  }, [repositioningItemId, selectedItemId, setRepositioningItemId])

  // 2D reposition click capture. leftDragPan stays on (so the user can drag the
  // sheet), which makes the gesture layer setPointerCapture on the container and
  // swallow the drawing's onClick. We listen on `window` in the capture phase -
  // ahead of the gesture layer - and relocate the anchor only on a real click
  // (small pointer travel), so a pan drag is ignored.
  useEffect(() => {
    if (!repositioningItemId || viewMode !== '2d') return
    const drawing = drawingRef.current
    if (!drawing) return
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || !drawing.contains(event.target as Node)) return
      reposition2dDownRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
    }
    const onUp = (event: PointerEvent) => {
      const down = reposition2dDownRef.current
      if (event.button !== 0 || !down || event.pointerId !== down.id) return
      reposition2dDownRef.current = null
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > REPOSITION_CLICK_SLOP_PX) return
      const rect = drawing.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const x = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100))
      const y = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100))
      void handleReposition2dCommit(x, y)
    }
    window.addEventListener('pointerdown', onDown, { capture: true })
    window.addEventListener('pointerup', onUp, { capture: true })
    return () => {
      window.removeEventListener('pointerdown', onDown, { capture: true })
      window.removeEventListener('pointerup', onUp, { capture: true })
    }
  }, [repositioningItemId, viewMode, handleReposition2dCommit])

  return {
    // refs
    drawingRef,
    // data
    dfmItems,
    collaborationReadError,
    collaborationReadRetrying,
    retryCollaborationReads,
    retryPin,
    dismissPin,
    updateDfmItemStatus,
    addDfmComment,
    // scoped lists
    sidebarDfmItems,
    crossFileActionableCount,
    filteredDrawingDfmItems,
    selectedDrawingItem,
    openCount,
    allResolved,
    // status filter + sidebar UI state
    dfmStatusFilter,
    setDfmStatusFilter,
    dfmMilestoneComplete,
    setDfmMilestoneComplete,
    bannerDismissed,
    setBannerDismissed,
    // placement / draft state
    isPlacingPin,
    pinPosition,
    composerDraft,
    setComposerDraft,
    composerHostMounted,
    handleComposerHostMountChange,
    isCreatingDfmPin,
    // permissions
    canAnnotate,
    annotationDisabledReason: annotateDisabledReason,
    canUpdateDfmItemGeometry,
    canRepositionDfmItem,
    getRepositionDfmItemDisabledReason,
    canRenameDfmItem,
    canDeleteDfmItem,
    getDeleteDfmItemDisabledReason,
    // handlers
    handleRenameDfmItemTitle,
    handleUpdateDfmItemGeometry,
    handleDfmItemSelect,
    handleDfmSidebarItemSelect,
    handleSpotlightDfmSelect,
    handlePreviewClick,
    handleCreateItem,
    handleStartReposition,
    handleDeleteDfmItem,
    resetPlacement,
    clearPinDrafts,
  }
}
