import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { hasActiveProcessing, processingStateFor, useDfmStore } from '@/stores/dfmStore'
import { useViewerPrefs } from '@/hooks/use-viewer-prefs'
import { fileTypeForVersion } from '@/lib/file-version'
import {
  describeProcessingFailure,
  getDisplayArtifact,
  getProxyArtifact,
  type ModelArtifactMetadata,
  type UploadLifecycleStatus,
} from '@/lib/model-processing-adapter'
import { getErrorMessage } from '@/lib/error-utils'
import { FILE_KIND_COPY } from '@/lib/ui-copy'
import type { FileRecord, FileVersion } from '@/types'

import {
  resolveDrawingStatus,
  getPreferredVersionArtifactUrl,
  resolvePinnedSurfaceVersionId,
  resolveStepStatus,
  resolveStepVersionId,
} from './lib/processing-status'
import { useVersionDisplayState } from './use-version-display-state'
import type { ProcessingKickoffInput } from './use-processing-kickoff'
import { useProcessingArtifacts, useProjectArtifactStatus } from './use-processing-queries'
import { useDrawingRehydrate } from './use-drawing-rehydrate'
import { useStepModelRehydrate } from './use-step-model-rehydrate'

export interface UseProcessingSurfaceParams {
  projectId: string | undefined
  files: FileRecord[]
  activeFile: FileRecord | undefined
  activeVersion: FileVersion | null | undefined
  selectedVersionId: string | null
  firstCadFile: FileRecord | undefined
  viewMode: '2d' | '3d'
  /** Whether the 2D/3D artifact-backed viewer currently owns the center stage. */
  displaySurfaceActive: boolean
  /**
   * The file on show is a CAD file in the lab viewer, which reads its own bundle (card 4.7b): the model's processing
   * reads (its rehydrate, artifacts, project statuses and viewer preferences) stand down. 2D is unaffected.
   */
  labViewerShown?: boolean
  setPan: Dispatch<SetStateAction<{ x: number; y: number }>>
  /** The `useProcessingKickoff` callback, injected so the slice imports no auth. */
  startProcessing: (input: ProcessingKickoffInput) => Promise<unknown>
  snapshotResources?: {
    artifacts: readonly ModelArtifactMetadata[] | null
    isLoading: boolean
    isFetching: boolean
    error: unknown
  }
}

/**
 * Owns the workspace processing / surface concern: which file version is
 * displayed, its backend artifact + job status, the resolved display URLs,
 * failure copy, the reprocess action, and the rehydrate / project-switch-clear /
 * 2D pan-reset effects. The status precedence ladder lives in the unit-tested
 * pure helpers in `lib/processing-status.ts`.
 *
 * Called AFTER `useReviewsTool` (it consumes its active file context) and
 * BEFORE `useDfmTool` (which takes
 * `stepVersionId` / `displayedVersionId` / `effectiveStepStatus` /
 * `stepPrimaryArtifactUrl` as injected params). No feature imports - every
 * cross-feature value is injected; the slice imports only `@/hooks`, `@/lib`,
 * `@/stores`. See docs/architecture/workspace-feature-slices.md.
 */
export function useProcessingSurface(params: UseProcessingSurfaceParams) {
  const {
    projectId,
    files,
    activeFile,
    activeVersion,
    selectedVersionId,
    firstCadFile,
    viewMode,
    displaySurfaceActive,
    labViewerShown = false,
    setPan,
    startProcessing,
    snapshotResources,
  } = params
  const snapshotMode = snapshotResources !== undefined

  const drawingProcessingMap = useDfmStore((s) => s.drawingProcessing)
  const stepProcessingMap = useDfmStore((s) => s.stepProcessing)
  const clearDrawingProcessing = useDfmStore((s) => s.clearDrawingProcessing)
  const clearStepProcessing = useDfmStore((s) => s.clearStepProcessing)

  // Clear Zustand processing state when switching projects - but preserve
  // in-flight jobs so the app-level poller keeps running after navigation.
  const prevProjectIdRef = useRef(projectId)
  useEffect(() => {
    if (!projectId) return
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId
      const drawingInFlight = Object.values(drawingProcessingMap).some(hasActiveProcessing)
      const stepInFlight = Object.values(stepProcessingMap).some(hasActiveProcessing)
      if (!drawingInFlight) clearDrawingProcessing()
      if (!stepInFlight) clearStepProcessing()
    }
  }, [projectId, clearDrawingProcessing, clearStepProcessing, drawingProcessingMap, stepProcessingMap])

  const active2dSurfaceKey = viewMode === '2d' && activeFile && activeFile.file_type !== 'cad' && activeVersion?.id
    ? `${activeFile.id}:${activeVersion.id}`
    : null
  const previous2dSurfaceKeyRef = useRef<string | null>(active2dSurfaceKey)

  useEffect(() => {
    if (!active2dSurfaceKey) {
      previous2dSurfaceKeyRef.current = null
      return
    }

    if (previous2dSurfaceKeyRef.current !== active2dSurfaceKey) {
      previous2dSurfaceKeyRef.current = active2dSurfaceKey
      setPan({ x: 0, y: 0 })
    }
  }, [active2dSurfaceKey, setPan])

  // The selected CAD file drives 3D; otherwise use the project's first CAD file.
  const stepFile = useMemo(() => {
    if (activeFile?.file_type === 'cad') return activeFile
    return firstCadFile
  }, [activeFile, firstCadFile])

  const stepVersionId = useMemo(
    () => resolveStepVersionId({ stepFile, selectedVersionId, stepProcessingMap }),
    [stepFile, selectedVersionId, stepProcessingMap],
  )

  const stepProcessing = useMemo(
    () => processingStateFor(snapshotMode ? {} : stepProcessingMap, stepVersionId),
    [snapshotMode, stepProcessingMap, stepVersionId],
  )
  const drawingProcessing = useMemo(
    () => processingStateFor(snapshotMode ? {} : drawingProcessingMap, activeVersion?.id),
    [activeVersion?.id, drawingProcessingMap, snapshotMode],
  )

  const stepRead = useStepModelRehydrate(
    snapshotMode || labViewerShown ? undefined : stepVersionId,
    projectId,
    files,
  )
  const drawingRead = useDrawingRehydrate(
    snapshotMode ? undefined : activeVersion?.id,
    projectId,
    files,
  )
  const activeRead = viewMode === '3d' ? stepRead : drawingRead

  const {
    data: supabaseStepArtifacts,
    isLoading: isLoadingStepArtifacts,
    isFetching: isFetchingStepArtifacts,
  } = useProcessingArtifacts(
    snapshotMode || labViewerShown || !displaySurfaceActive || viewMode !== '3d' ? undefined : stepVersionId,
  )
  const resolvedStepArtifacts = useMemo(() => {
    if (snapshotMode) return snapshotResources?.artifacts ?? []
    if (supabaseStepArtifacts != null) return supabaseStepArtifacts
    if (stepProcessing.fileVersionId === stepVersionId) return stepProcessing.artifacts
    return []
  }, [
    snapshotMode,
    snapshotResources?.artifacts,
    stepProcessing.artifacts,
    stepProcessing.fileVersionId,
    stepVersionId,
    supabaseStepArtifacts,
  ])

  const pinnedSurfaceVersionId = useMemo(
    () => resolvePinnedSurfaceVersionId({
      viewMode,
      stepFileCurrentVersionId: stepFile?.current_version_id,
      activeFileCurrentVersionId: activeFile?.current_version_id,
    }),
    [activeFile?.current_version_id, stepFile?.current_version_id, viewMode],
  )
  const displayedVersionId = viewMode === '3d' ? stepVersionId : activeVersion?.id
  const modelViewerFileVersionId = viewMode === '3d' && !labViewerShown
    ? (stepProcessing.fileVersionId ?? stepVersionId)
    : null
  // view-cube-axes G2c (design.md 2 "Processing screen"): this viewer turns to the revision's shared Up and Front; it
  // keeps no orientation of its own. Null under the lab viewer, which reads the orientation itself, so nothing reads twice.
  const modelViewerPrefs = useViewerPrefs(modelViewerFileVersionId)
  const isInspectingVersion = !!displayedVersionId && !!pinnedSurfaceVersionId && displayedVersionId !== pinnedSurfaceVersionId

  const {
    data: versionStatusMap,
    isLoading: isLoadingVersionStatuses,
    isFetching: isFetchingVersionStatuses,
  } = useProjectArtifactStatus(
    snapshotMode || labViewerShown ? undefined : projectId,
    snapshotMode || labViewerShown ? [] : files,
  )
  const persistedDrawingStatus = activeVersion?.id ? versionStatusMap?.get(activeVersion.id) : undefined
  const persistedStepStatus = stepVersionId ? versionStatusMap?.get(stepVersionId) : undefined

  const effectiveStepStatus: UploadLifecycleStatus = resolveStepStatus({
    hasStepFile: !!stepFile,
    stepVersionId,
    resolvedStepArtifacts,
    persistedStepStatus,
    stepProcessing,
    isLoadingStepArtifacts: snapshotMode ? snapshotResources.isLoading : isLoadingStepArtifacts,
    isFetchingStepArtifacts: snapshotMode ? snapshotResources.isFetching : isFetchingStepArtifacts,
    isLoadingVersionStatuses: snapshotMode ? false : isLoadingVersionStatuses,
    isFetchingVersionStatuses: snapshotMode ? false : isFetchingVersionStatuses,
  })

  const drawingInMemoryArtifacts = useMemo(
    () => (drawingProcessing.fileVersionId === activeVersion?.id ? drawingProcessing.artifacts : []),
    [activeVersion?.id, drawingProcessing.artifacts, drawingProcessing.fileVersionId],
  )
  const stepPrimaryArtifact = getDisplayArtifact(resolvedStepArtifacts)
  const stepProxyArtifact = getProxyArtifact(resolvedStepArtifacts)

  const standardDrawingDisplay = useVersionDisplayState(
    snapshotMode ? undefined : activeVersion,
    activeFile?.file_type,
    drawingInMemoryArtifacts,
    displaySurfaceActive && viewMode === '2d',
  )
  const {
    artifacts: resolvedDrawingArtifacts,
    url: drawingArtifactUrl,
    isLoadingArtifacts: isLoadingDrawingArtifacts,
    isFetchingArtifacts: isFetchingDrawingArtifacts,
    artifactsError: drawingArtifactsError,
  } = snapshotMode ? {
    artifacts: snapshotResources.artifacts ?? [],
    url: getPreferredVersionArtifactUrl(
      activeFile?.file_type,
      snapshotResources.artifacts ?? [],
    ),
    isLoadingArtifacts: snapshotResources.isLoading,
    isFetchingArtifacts: snapshotResources.isFetching,
    artifactsError: snapshotResources.error,
  } : standardDrawingDisplay

  const effectiveDrawingStatus: UploadLifecycleStatus = resolveDrawingStatus({
    hasActiveFile: !!activeFile,
    activeVersionId: activeVersion?.id,
    drawingArtifactsError,
    resolvedDrawingArtifacts,
    drawingArtifactUrl,
    persistedDrawingStatus,
    drawingProcessing,
    isLoadingDrawingArtifacts,
    isFetchingDrawingArtifacts,
    isLoadingVersionStatuses,
    isFetchingVersionStatuses,
  })

  const drawingFailureCopy = useMemo(() => {
    const message =
      drawingProcessing.fileVersionId === activeVersion?.id
        ? drawingProcessing.errorMessage
        : getErrorMessage(drawingArtifactsError, '')

    return describeProcessingFailure(message, FILE_KIND_COPY.drawing)
  }, [activeVersion?.id, drawingArtifactsError, drawingProcessing.errorMessage, drawingProcessing.fileVersionId])

  const getFileProcessingStatus = useCallback((fileId: string): UploadLifecycleStatus => {
    const file = files.find((f) => f.id === fileId)
    if (!file) return 'idle'
    const versionId = file.current_version_id

    // Active step file uses the full Zustand + Supabase resolution.
    if (file.file_type === 'cad' && file.id === stepFile?.id) return effectiveStepStatus

    // Active drawing file uses the full artifact-aware resolution.
    if (file.id === activeFile?.id && versionId === activeVersion?.id) {
      return effectiveDrawingStatus
    }

    // All other files: use the project-wide status map (artifacts + jobs).
    if (versionId && versionStatusMap) {
      return versionStatusMap.get(versionId) ?? 'idle'
    }
    return 'idle'
  }, [activeFile?.id, activeVersion?.id, effectiveDrawingStatus, files, versionStatusMap, stepFile?.id, effectiveStepStatus])

  const stepFailureCopy = useMemo(
    () => describeProcessingFailure(stepProcessing.errorMessage, FILE_KIND_COPY.model3d),
    [stepProcessing.errorMessage],
  )

  const stepRecoveryActionLabel = 'Upload file'

  const handleReprocessDrawing = useCallback(async () => {
    if (snapshotMode) return
    const fileVersionId = activeVersion?.id
    const fileType = fileTypeForVersion(files, fileVersionId)
    if (!projectId || !fileVersionId || (fileType !== 'pdf' && fileType !== 'image')) return

    try {
      await startProcessing({
        projectId,
        fileVersionId,
        fileType,
        failureErrorCode: 'reprocess_failed',
        failureMessage: 'Could not restart drawing processing.',
      })
    } catch (error) {
      const message = getErrorMessage(error, 'Could not restart drawing processing.')
      toast.error('Could not restart drawing processing.', { description: message })
    }
  }, [activeVersion?.id, files, projectId, snapshotMode, startProcessing])

  return {
    // Surface resolution
    stepFile,
    stepVersionId,
    displayedVersionId,
    pinnedSurfaceVersionId,
    isInspectingVersion,
    modelViewerFileVersionId,
    modelViewerPrefs,
    stepProcessing,
    // Status
    effectiveStepStatus,
    effectiveDrawingStatus,
    // Artifacts / display URLs
    stepPrimaryArtifact,
    stepProxyArtifact,
    drawingArtifactUrl,
    // Failure copy + recovery
    stepFailureCopy,
    stepRecoveryActionLabel,
    drawingFailureCopy,
    readError: snapshotMode ? null : activeRead.error,
    isRetryingRead: snapshotMode ? false : activeRead.isFetching,
    retryRead: activeRead.retry,
    // Per-file rail status + reprocess
    getFileProcessingStatus,
    handleReprocessDrawing,
  }
}
