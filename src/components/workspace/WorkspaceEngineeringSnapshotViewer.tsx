import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import {
  getProjectPermissionReason,
  useCreateIssueWithAnnotation,
  useProjectPermissionContext,
  useViewerHistory,
  type WorkspaceTool,
} from '@/features/_shared'
import {
  useAnnotations,
  useDfmTool,
} from '@/features/dfm'
import { useGdtTool } from '@/features/gdt'
import { useMasterNodeTreeDrawingPins } from '@/features/master-node-tree'
import { useMarkupTool } from '@/features/markup'
import { useProcessingSurface } from '@/features/processing'
import { useReviewSessions } from '@/features/reviews'
import { useViewportTool } from '@/features/viewport'
import { useSnapshotFileResources } from '@/features/version-tree'
import { useAuth } from '@/hooks/use-auth'
import { useProcessingKickoff } from '@/hooks/use-processing-kickoff'
import { useWorkspacePrefs } from '@/hooks/use-workspace-prefs'
import type { FileRecord, FileVersion } from '@/types'
import type {
  MasterNodeTreeIssuePinPlacement,
  MasterNodeTreeViewerModelUpload,
  MasterNodeTreeViewerPins,
} from '@/features/master-node-tree'

import { WorkspaceEngineeringSnapshotSurface } from './WorkspaceEngineeringSnapshotSurface'

export interface WorkspaceEngineeringFileTarget {
  projectId: string
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: 'pdf' | 'image' | 'cad'
  versionNumber: number
  mimeType: string
  contentHash: string
  createdAt: string
  fileDeletedAt: string | null
  viewMode: '2d' | '3d'
  writeAccess: {
    allowed: boolean
    reason: string | null
  }
}

export interface WorkspaceEngineeringSnapshotTarget extends WorkspaceEngineeringFileTarget {
  partId: string
  checkinId: string
  /** The revision's release node, which its Issues are read by (21-issues-tasks F0). */
  releaseNodeId: string
  /** The revision an Issue raised here lands on, by number; null off a release. */
  revisionNumber: number | null
  /** The draft shown over the revision: every raise here names it (R25, R211). */
  draftId?: string | null
}

const NO_SNAPSHOT_PROCESSING = async () => undefined

function reviewIsActive(review: { decision?: unknown }) {
  return !review.decision
}

export function WorkspaceEngineeringFileViewer({
  file,
  focusId,
  modelUpload,
  onFocusVisible,
  pinPlacement,
  viewerPins,
  registerBeforeLeave,
  target,
  version,
}: {
  file?: FileRecord
  focusId?: string
  /** The no-model state's "Add a STEP file" (card 4.3b). */
  modelUpload?: MasterNodeTreeViewerModelUpload
  onFocusVisible?: (focusId: string) => void
  pinPlacement?: MasterNodeTreeIssuePinPlacement
  viewerPins?: MasterNodeTreeViewerPins
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  target: WorkspaceEngineeringFileTarget
  version?: FileVersion
}) {
  const { user } = useAuth()
  const projectPermissionContext = useProjectPermissionContext()
  const projectPermissions = projectPermissionContext.permissions
  const { prefs, update: updatePrefs, updateMarkupTool } = useWorkspacePrefs()
  // The node and revision viewer's Place Pin starts the Issue placement
  // (PIN-02): the legacy comment tool is never live there, whatever tool the
  // project-file viewer left in the shared preference.
  const placePin = viewerPins?.placePin ?? null
  const activeTool: WorkspaceTool = placePin && prefs.activeTool === 'pin' ? 'cursor' : prefs.activeTool
  const markupTools = prefs.markupTools
  const [selectedItemId, setSelectedItemId] = useState<string | null>(focusId ?? null)
  const [repositioningItemId, setRepositioningItemId] = useState<string | null>(null)
  const [, setSelectedFileId] = useState<string | null>(target.fileId)
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(target.fileVersionId)
  const [pdfNumPages, setPdfNumPages] = useState(1)
  const startProcessing = useProcessingKickoff()
  const toolTransitionGuardRef = useRef<(tool: WorkspaceTool) => Promise<boolean>>(
    async () => true,
  )
  const visibleFocusRef = useRef<string | null>(null)

  const commitActiveTool = useCallback(
    (tool: WorkspaceTool) => updatePrefs('activeTool', tool),
    [updatePrefs],
  )
  const setActiveTool = useCallback((tool: WorkspaceTool) => {
    void toolTransitionGuardRef.current(tool).then((allowed) => {
      if (allowed) commitActiveTool(tool)
    })
  }, [commitActiveTool])

  const viewportState = useViewportTool({
    panToolActive: activeTool === 'pan',
    repositioning: repositioningItemId !== null,
  })
  const viewport = {
    ...viewportState,
    viewMode: target.viewMode,
  }
  const {
    viewMode,
    setViewMode,
    setPan,
    resetView,
    gestureContainer,
  } = viewport

  const activeVersion = useMemo<FileVersion>(() => version ?? ({
    id: target.fileVersionId,
    file_id: target.fileId,
    version_number: target.versionNumber,
    storage_path: '',
    file_size_bytes: 0,
    mime_type: target.mimeType,
    content_hash: target.contentHash,
    uploaded_by: '',
    created_at: target.createdAt,
  }), [target, version])
  const activeFile = useMemo<FileRecord>(() => file ?? ({
    id: target.fileId,
    project_id: target.projectId,
    name: target.fileName,
    file_type: target.fileType,
    current_version_id: target.fileVersionId,
    created_by: '',
    created_at: target.createdAt,
    versions: [activeVersion],
  }), [activeVersion, file, target])
  const files = useMemo(() => [activeFile], [activeFile])
  const snapshotTarget = 'partId' in target && 'checkinId' in target
    ? target as WorkspaceEngineeringSnapshotTarget
    : null
  const snapshotScope = useMemo(() => snapshotTarget ? ({
    partId: snapshotTarget.partId,
    checkinId: snapshotTarget.checkinId,
    releaseNodeId: snapshotTarget.releaseNodeId,
    revisionNumber: snapshotTarget.revisionNumber,
    fileVersionId: snapshotTarget.fileVersionId,
  }) : undefined, [snapshotTarget])

  // The Issue pins the shown drawing carries (R325): the same collaboration
  // read the 3D pins come from, asked for this drawing.
  const legacyDrawingPins = useMasterNodeTreeDrawingPins({
    projectId: target.projectId,
    fileVersionId: viewMode === '2d' ? target.fileVersionId : null,
    partId: snapshotTarget?.partId ?? null,
    releaseNodeId: snapshotTarget?.releaseNodeId ?? null,
    issueBucket: pinPlacement?.issueBucket ?? null,
    enabled: !viewerPins,
  })
  const drawingPins = viewerPins?.drawingPins ?? legacyDrawingPins
  // A CAD file in 3D is the lab viewer's (4.1a): it reads its own bundle and draws its own states, so the old
  // processing reads and the saved-file query stand down for it (card 4.7b; 4.1a review note 5). Drawings, images and
  // 2D keep them.
  const labViewerShown = viewMode === '3d' && target.fileType === 'cad'
  // A drawing's 3D view is the no-model state (PK24 A, 49 13A; card 4.3b): the app's empty state, no module, no reads.
  const noModel = viewMode === '3d' && target.fileType !== 'cad'
  const snapshotResources = useSnapshotFileResources(snapshotTarget && !labViewerShown && !noModel ? {
    partId: snapshotTarget.partId,
    checkinId: snapshotTarget.checkinId,
    fileVersionId: snapshotTarget.fileVersionId,
    fileType: snapshotTarget.fileType,
    createdAt: snapshotTarget.createdAt,
  } : null)
  const reviewSessionsQuery = useReviewSessions(snapshotTarget ? target.projectId : undefined)
  const reviewSessions = useMemo(
    () => reviewSessionsQuery.data ?? [],
    [reviewSessionsQuery.data],
  )
  const canReadReviewOwnership = projectPermissionContext.can('reviews.read')
  const reviewOwnershipReady = canReadReviewOwnership
    && reviewSessionsQuery.data !== undefined
    && !reviewSessionsQuery.isError
  const activeReviewIds = useMemo(
    () => snapshotTarget
      ? reviewOwnershipReady
        ? reviewSessions.filter(reviewIsActive).map((review) => review.id)
        : null
      : [],
    [reviewOwnershipReady, reviewSessions, snapshotTarget],
  )
  const activeSurfaceHasReviewOwner = Boolean(
    snapshotTarget
    && reviewOwnershipReady
    && reviewSessions.some(
      (review) => review.checkin_id === snapshotTarget.checkinId && reviewIsActive(review),
    ),
  )
  const reviewOwnershipUnknown = Boolean(snapshotTarget && !reviewOwnershipReady)
  const reviewOwnershipReason = reviewSessionsQuery.isError
    ? 'Review status is unavailable. Refresh the workspace before making changes.'
    : !canReadReviewOwnership
      ? 'Review status is unavailable with your current access. Changes stay disabled to protect active review work.'
      : 'Checking review status before enabling changes.'
  const canWriteThreads = projectPermissionContext.can('threads.write')
  const writeDisabledReason = !target.writeAccess.allowed
    ? target.writeAccess.reason ?? 'Comments are unavailable for this saved revision.'
    : !canWriteThreads
      ? getProjectPermissionReason('threads.write')
      : reviewOwnershipUnknown
        ? reviewOwnershipReason
        : activeSurfaceHasReviewOwner
          ? 'This revision snapshot is under review. Actions are disabled until its decision is finalized.'
          : undefined
  const currentSubmissionLocked = writeDisabledReason !== undefined
  const canAnnotateCurrentSurface = !currentSubmissionLocked

  useEffect(() => {
    if (!currentSubmissionLocked) return
    if (activeTool === 'pin' || activeTool === 'markup' || activeTool === 'gdt') {
      commitActiveTool('cursor')
    }
  }, [activeTool, commitActiveTool, currentSubmissionLocked])

  const processing = useProcessingSurface({
    projectId: target.projectId,
    files,
    activeFile,
    activeVersion,
    selectedVersionId,
    firstCadFile: target.fileType === 'cad' ? activeFile : undefined,
    viewMode,
    displaySurfaceActive: true,
    labViewerShown,
    setPan,
    startProcessing: snapshotTarget ? NO_SNAPSHOT_PROCESSING : startProcessing,
    snapshotResources: snapshotTarget ? {
      artifacts: snapshotResources.data?.artifacts ?? null,
      isLoading: snapshotResources.isLoading,
      isFetching: snapshotResources.isFetching,
      error: snapshotResources.error,
    } : undefined,
  })
  const {
    displayedVersionId,
    isInspectingVersion,
    effectiveStepStatus,
  } = processing

  const annotationsQuery = useAnnotations({
    projectId: target.projectId,
    fileVersionId: viewMode === '2d' ? target.fileVersionId : undefined,
    snapshotScope,
  })
  const annotations = annotationsQuery.data ?? []
  const createThreadWithAnnotation = useCreateIssueWithAnnotation(snapshotTarget ? {
    partId: snapshotTarget.partId,
    revisionNumber: snapshotTarget.revisionNumber,
    draftId: snapshotTarget.draftId ?? null,
  } : undefined)
  const canPlace2dCommentOnCurrentSurface = viewMode === '2d'
    && target.fileType !== 'cad'
    && canAnnotateCurrentSurface
  // One undo/redo stack per opening of this viewer (Jimmy, 18 Sep 2026, D25-2).
  // It is created here, shared by the markup and GD&T tools, reset when the
  // viewer moves to another file version or snapshot scope, and dies with the
  // component when the viewer closes.
  const history = useViewerHistory()
  const resetHistory = history.reset
  const previousHistoryScopeRef = useRef<string | null>(null)
  const historyScopeKey = [
    target.fileVersionId,
    snapshotScope?.partId ?? '',
    snapshotScope?.checkinId ?? '',
  ].join('|')
  useEffect(() => {
    if (previousHistoryScopeRef.current === historyScopeKey) return
    const isFirstScope = previousHistoryScopeRef.current === null
    previousHistoryScopeRef.current = historyScopeKey
    if (!isFirstScope) resetHistory()
  }, [historyScopeKey, resetHistory])

  // Undo/redo shortcuts belong to the visit, not to one tool, so they work with
  // any tool active. Inputs, textareas and contenteditable keep their own undo
  // (the markup text editor handles its own keys).
  const historyUndo = history.undo
  const historyRedo = history.redo
  // The lab viewer owns every key on a 3D screen (17.3A, 17.4A): the old stage's undo, V, H, C, F and Escape act on
  // the 2D drawing only (4.5a carry-forward N1, until 4.6 splits the stage).
  const drawingStage = viewMode === '2d'
  useEffect(() => {
    if (currentSubmissionLocked || !drawingStage) return
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      if (!event.metaKey && !event.ctrlKey) return
      const eventTarget = event.target as HTMLElement | null
      if (eventTarget && (
        eventTarget.tagName === 'INPUT'
        || eventTarget.tagName === 'TEXTAREA'
        || eventTarget.isContentEditable
      )) return
      event.preventDefault()
      if (key === 'y' || event.shiftKey) historyRedo()
      else historyUndo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [currentSubmissionLocked, drawingStage, historyRedo, historyUndo])

  // GD&T undo deletes the callout it placed. `dfm` is created below (it needs
  // gdt.isArmed), so the delete is reached through a ref, like closeSelected.
  const dfmAdapterRef = useRef<{ deleteCalloutSilently: (threadId: string) => Promise<boolean> }>({
    deleteCalloutSilently: async () => false,
  })
  const deleteCallout = useCallback(
    (threadId: string) => dfmAdapterRef.current.deleteCalloutSilently(threadId),
    [],
  )
  const gdt = useGdtTool({
    projectId: target.projectId,
    fileVersionId: target.fileVersionId,
    locked: currentSubmissionLocked,
    toolActive: activeTool === 'gdt' && canAnnotateCurrentSurface,
    canPlace: canPlace2dCommentOnCurrentSurface,
    createThread: createThreadWithAnnotation,
    returnToSelect: () => commitActiveTool('cursor'),
    history,
    deleteCallout,
  })

  const markupAdapterRef = useRef({
    closeSelected: () => {},
  })
  const closeSelectedMarkup = useCallback(
    () => markupAdapterRef.current.closeSelected(),
    [],
  )
  const dfm = useDfmTool({
    projectId: target.projectId,
    user,
    projectPermissions,
    files,
    activeReviewIds,
    currentSubmissionLocked,
    currentSubmissionReadOnlyMessage: writeDisabledReason,
    annotationDisabledReason: writeDisabledReason,
    fileVersionId: target.fileVersionId,
    snapshotReadScope: snapshotScope,
    snapshotCommentScope: snapshotTarget ? {
      partId: snapshotTarget.partId,
      checkinId: snapshotTarget.checkinId,
      releaseNodeId: snapshotTarget.releaseNodeId,
      revisionNumber: snapshotTarget.revisionNumber,
      draftId: snapshotTarget.draftId ?? null,
    } : undefined,
    activeTool,
    setActiveTool: commitActiveTool,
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
    onCommentsRequested: () => undefined,
    canPlace2dCommentOnCurrentSurface,
    gdtArmed: gdt.isArmed,
    placeGdtDraft: gdt.placeDraft,
    closeSelectedMarkup,
  })
  const handleDeleteDfmItem = dfm.handleDeleteDfmItem
  useEffect(() => {
    dfmAdapterRef.current.deleteCalloutSilently = (threadId: string) =>
      handleDeleteDfmItem(threadId, { successMessage: null })
  }, [handleDeleteDfmItem])
  useEffect(() => {
    if (!focusId) return
    const focusedItem = dfm.dfmItems.find((item) => item.id === focusId)
    if (!focusedItem) return
    const focusKey = `${target.fileVersionId}:${focusId}`
    if (visibleFocusRef.current === focusKey) return
    visibleFocusRef.current = focusKey
    void dfm.handleDfmItemSelect(focusId, { commentsAlreadyResolved: true }).then(
      (visible) => {
        if (visible) onFocusVisible?.(focusId)
        else if (visibleFocusRef.current === focusKey) visibleFocusRef.current = null
      },
    )
  }, [dfm, focusId, onFocusVisible, target.fileVersionId])
  const clearPinDrafts = dfm.clearPinDrafts
  useEffect(() => {
    if (!registerBeforeLeave) return
    return registerBeforeLeave(() => clearPinDrafts())
  }, [clearPinDrafts, registerBeforeLeave])
  const markup = useMarkupTool({
    projectId: target.projectId,
    fileVersionId: target.fileVersionId,
    annotations,
    locked: currentSubmissionLocked,
    authenticatedUserId: user?.id,
    snapshotScope,
    canManageMarkup: projectPermissionContext.can('project.members.manage'),
    createThread: createThreadWithAnnotation,
    history,
  })
  useEffect(() => {
    markupAdapterRef.current.closeSelected = markup.closeSelected
  }, [markup.closeSelected])

  useEffect(() => {
    toolTransitionGuardRef.current = async (nextTool) => {
      if (nextTool === activeTool || nextTool === 'pin' || nextTool === 'markup') return true
      return dfm.clearPinDrafts()
    }
  }, [activeTool, dfm])

  useEffect(() => {
    if (!drawingStage) return
    const handleKey = (event: KeyboardEvent) => {
      const eventTarget = event.target
      if (eventTarget instanceof HTMLElement
        && eventTarget.matches('input, textarea, [contenteditable="true"]')) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'v') setActiveTool('cursor')
      else if (key === 'h') setActiveTool('pan')
      else if (key === 'c' && canAnnotateCurrentSurface) {
        if (!placePin) setActiveTool('pin')
        else if (!placePin.disabledReason) placePin.onStart?.()
      }
      else if (key === 'f') resetView()
      else if (key === 'escape' && !dfm.composerHostMounted) {
        markup.cancelDraft()
        commitActiveTool('cursor')
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [
    canAnnotateCurrentSurface,
    commitActiveTool,
    dfm.composerHostMounted,
    drawingStage,
    markup,
    placePin,
    resetView,
    setActiveTool,
  ])

  // The Issue viewer's Place Pin catches up with the file on show: a model is
  // ready once its display is; a drawing needs no processing (PIN-02).
  const reportShownFileReady = viewerPins?.onShownFileReady
  const shownModel = viewMode === '3d' && target.fileType === 'cad'
  const shownFileReady = shownModel ? effectiveStepStatus === 'ready' : true
  const shownFileFailed = shownModel && effectiveStepStatus === 'failed'
  useEffect(() => {
    // The lab viewer's own model state tells the viewer when its model is ready (the takeover hears it, 4.7b).
    if (labViewerShown) return
    reportShownFileReady?.({
      fileVersionId: target.fileVersionId, ready: shownFileReady, failed: shownFileFailed,
    })
  }, [labViewerShown, reportShownFileReady, shownFileFailed, shownFileReady, target.fileVersionId])

  const refreshSnapshotSourceDownload = useCallback(async () => {
    const refreshed = await snapshotResources.refetch()
    const sourceDownload = refreshed.data?.sourceDownload
    if (refreshed.isError || !sourceDownload) {
      toast.error('Could not refresh the saved-file download. Try again.')
      return
    }
    const link = document.createElement('a')
    link.href = sourceDownload.signedUrl
    link.download = sourceDownload.fileName
    link.hidden = true
    document.body.appendChild(link)
    link.click()
    link.remove()
  }, [snapshotResources])

  const recoverLiveModelProcessing = useCallback(() => {
    if (snapshotTarget || target.fileType !== 'cad') return
    void startProcessing({
      projectId: target.projectId,
      fileVersionId: target.fileVersionId,
      fileType: 'cad',
      failureErrorCode: 'reprocess_failed',
      failureMessage: 'Could not restart model processing.',
    }).catch(() => {
      toast.error('Could not restart model processing. Try again.')
    })
  }, [snapshotTarget, startProcessing, target])
  const processingDisabledReason = snapshotTarget
    ? 'Saved revisions cannot be modified.'
    : projectPermissionContext.can('files.write')
      ? undefined
      : getProjectPermissionReason('files.write')
  const surfaceProcessing = snapshotTarget
    ? processing
    : { ...processing, stepRecoveryActionLabel: 'Retry model processing' }

  return (
    <WorkspaceEngineeringSnapshotSurface
      target={target}
      activeFile={activeFile}
      activeTool={activeTool}
      canAnnotate={canAnnotateCurrentSurface}
      // The internal node and revision viewer, which is handed its Issue
      // pins, calls the pin tool Place Pin (PIN-02); the project-file viewer
      // keeps the toolbars' Comment.
      commentLabel={viewerPins ? 'Place Pin' : undefined}
      placePin={placePin ?? undefined}
      iconsOnlyWhenNarrow={Boolean(viewerPins)}
      commitActiveTool={commitActiveTool}
      currentSubmissionLocked={currentSubmissionLocked}
      dfm={dfm}
      gdt={gdt}
      history={history}
      markup={markup}
      markupTools={markupTools}
      updateMarkupTool={updateMarkupTool}
      pdfNumPages={pdfNumPages}
      pinPlacement={pinPlacement}
      drawingPins={drawingPins}
      focusedIssueId={viewerPins?.selectedIssueId ?? pinPlacement?.focusIssueId ?? null}
      onIssuePinSelect={viewerPins?.onIssuePinSelect}
      issueViewport={viewerPins?.issueViewport}
      onRecoverModel={recoverLiveModelProcessing}
      processing={surfaceProcessing}
      processingDisabledReason={processingDisabledReason}
      refreshSnapshotSourceDownload={refreshSnapshotSourceDownload}
      repositioningItemId={repositioningItemId}
      selectedItemId={selectedItemId}
      setActiveTool={setActiveTool}
      setPdfNumPages={setPdfNumPages}
      setRepositioningItemId={setRepositioningItemId}
      snapshotResources={snapshotTarget ? snapshotResources : undefined}
      noModel={noModel ? { upload: modelUpload ?? null } : undefined}
      viewport={viewport}
      writeDisabledReason={writeDisabledReason}
      registerBeforeLeave={registerBeforeLeave}
    />
  )
}

export function WorkspaceEngineeringSnapshotViewer({
  focusId,
  modelUpload,
  onFocusVisible,
  pinPlacement,
  viewerPins,
  registerBeforeLeave,
  target,
}: {
  focusId?: string
  modelUpload?: MasterNodeTreeViewerModelUpload
  onFocusVisible?: (focusId: string) => void
  pinPlacement?: MasterNodeTreeIssuePinPlacement
  viewerPins?: MasterNodeTreeViewerPins
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  target: WorkspaceEngineeringSnapshotTarget
}) {
  return (
    <WorkspaceEngineeringFileViewer
      focusId={focusId}
      modelUpload={modelUpload}
      onFocusVisible={onFocusVisible}
      pinPlacement={pinPlacement}
      viewerPins={viewerPins}
      registerBeforeLeave={registerBeforeLeave}
      target={target}
    />
  )
}
