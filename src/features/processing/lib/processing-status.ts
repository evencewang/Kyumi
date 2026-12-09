// Pure status-resolution rules for the processing/surface concern.
//
// ⚠ These functions encode the workspace's status *precedence ladder* - the
// single most behaviour-sensitive logic in the page. They are byte-faithful
// extractions of the former inline IIFEs/memos in `Workspace.tsx`; each rung is
// exhaustively unit-tested in `test/features/processing/processing-status.test.ts`.
// Do NOT reorder a rung - the order is the contract (e.g. artifacts win before a
// persisted "failed" can ever show, queries-loading wins before any failure so we
// never flash a failure while a query is still settling).

import {
  getPrimaryArtifact,
  type ModelArtifactMetadata,
  type UploadLifecycleStatus,
} from '@/lib/model-processing-adapter'
import type { DrawingProcessingState } from '@/stores/dfmStore'
import type { FileRecord } from '@/types'

/**
 * Pick the display URL for a version's artifacts, preferring the kind that suits
 * the file type: CAD wants the tessellated mesh (display → proxy → original);
 * 2D wants the source page (original → display → thumbnail). Falls back to the
 * first artifact that has any URL.
 */
export function getPreferredVersionArtifactUrl(
  fileType: FileRecord['file_type'] | undefined,
  artifacts: readonly { kind: string; artifactUrl: string | null }[],
): string {
  const preferredKinds = fileType === 'cad'
    ? ['display', 'proxy', 'original']
    : ['original', 'display', 'thumbnail']

  for (const kind of preferredKinds) {
    const match = artifacts.find((artifact) => artifact.kind === kind && artifact.artifactUrl)
    if (match?.artifactUrl) return match.artifactUrl
  }

  return artifacts.find((artifact) => artifact.artifactUrl)?.artifactUrl ?? ''
}

/**
 * Which version of the active step (CAD) file should drive the 3D surface.
 * Precedence: an explicit user selection on this file → a version that already
 * has in-flight processing state → the file's current version.
 */
export function resolveStepVersionId(input: {
  stepFile: FileRecord | undefined
  selectedVersionId: string | null | undefined
  stepProcessingMap: Record<string, DrawingProcessingState>
}): string | null {
  const { stepFile, selectedVersionId, stepProcessingMap } = input
  const versions = stepFile?.versions ?? []
  const versionIds = new Set(versions.map((v) => v.id))
  if (selectedVersionId && versionIds.has(selectedVersionId)) return selectedVersionId

  const current = stepFile?.current_version_id ?? null
  const currentVersionNumber = versions.find((v) => v.id === current)?.version_number ?? -Infinity

  // A freshly uploaded version lands in the processing map before the files query
  // refetches `current_version_id`; surface it so the new model shows immediately.
  // But a STALE entry for an older-or-equal version (e.g. the rehydrate hook keeps
  // writing a long-ready V1 back into the map) must NEVER shadow the current
  // version - otherwise the rail gets stuck on the old version with no escape:
  // "return to baseline" / re-selecting the latest only clear the explicit
  // selection (null here), which would just fall back to the stale entry again.
  // So only a strictly-newer stored version overrides current.
  let newestStoredId: string | null = null
  let newestStoredNumber = currentVersionNumber
  for (const id of Object.keys(stepProcessingMap)) {
    const candidate = versions.find((v) => v.id === id)
    if (!candidate || candidate.version_number <= newestStoredNumber) continue
    newestStoredId = candidate.id
    newestStoredNumber = candidate.version_number
  }

  return newestStoredId ?? current
}

/**
 * The version that represents the "baseline" surface (what the rail dots/return
 * point against): the current version of whichever file feeds the active view mode.
 */
export function resolvePinnedSurfaceVersionId(input: {
  viewMode: '2d' | '3d'
  stepFileCurrentVersionId: string | null | undefined
  activeFileCurrentVersionId: string | null | undefined
}): string | null {
  const { viewMode, stepFileCurrentVersionId, activeFileCurrentVersionId } = input

  if (viewMode === '3d') {
    return stepFileCurrentVersionId ?? null
  }

  return activeFileCurrentVersionId ?? null
}

/**
 * Resolve the effective lifecycle status of the active 3D (step) surface.
 * The ladder, in order: artifacts present → persisted-ready → zustand in-flight
 * → persisted in-flight → queries-still-settling (spinner, never flash failure)
 * → zustand failed → persisted failed → idle.
 */
export function resolveStepStatus(input: {
  hasStepFile: boolean
  stepVersionId: string | null | undefined
  resolvedStepArtifacts: readonly ModelArtifactMetadata[]
  persistedStepStatus: UploadLifecycleStatus | undefined
  stepProcessing: DrawingProcessingState
  isLoadingStepArtifacts: boolean
  isFetchingStepArtifacts: boolean
  isLoadingVersionStatuses: boolean
  isFetchingVersionStatuses: boolean
}): UploadLifecycleStatus {
  const {
    hasStepFile,
    stepVersionId,
    resolvedStepArtifacts,
    persistedStepStatus,
    stepProcessing,
    isLoadingStepArtifacts,
    isFetchingStepArtifacts,
    isLoadingVersionStatuses,
    isFetchingVersionStatuses,
  } = input

  if (!hasStepFile || !stepVersionId) return 'idle'

  // Artifacts win - if we can display, display
  if (resolvedStepArtifacts.length > 0 || getPrimaryArtifact(resolvedStepArtifacts)?.artifactUrl) return 'ready'
  if (persistedStepStatus === 'ready') return 'ready'

  // Zustand in-flight states (queued/processing/loading/uploading) - active upload
  if (
    stepProcessing.fileVersionId === stepVersionId
    && (stepProcessing.status === 'queued'
      || stepProcessing.status === 'processing'
      || stepProcessing.status === 'loading'
      || stepProcessing.status === 'uploading')
  ) {
    return stepProcessing.status
  }

  // Persisted in-flight from processing_jobs
  if (persistedStepStatus === 'queued' || persistedStepStatus === 'processing') return persistedStepStatus

  // Queries still loading or refetching - show spinner, don't flash failure
  if (isLoadingStepArtifacts || isFetchingStepArtifacts || isLoadingVersionStatuses || isFetchingVersionStatuses) return 'loading'

  // Only honor failure signals after all queries have settled
  if (stepProcessing.fileVersionId === stepVersionId && stepProcessing.status === 'failed') return 'failed'
  if (persistedStepStatus === 'failed') return 'failed'

  // No evidence of processing - idle, not failure
  return 'idle'
}

/**
 * Resolve the effective lifecycle status of the active 2D (drawing) surface.
 * Same precedence ladder as the step status, with an extra leading rung: an
 * artifact-load error short-circuits to 'failed'.
 */
export function resolveDrawingStatus(input: {
  hasActiveFile: boolean
  activeVersionId: string | null | undefined
  drawingArtifactsError: unknown
  // Only `.length` is read here; this matches the loose shape `useVersionDisplayState`
  // returns (in-memory artifacts unioned with persisted ones).
  resolvedDrawingArtifacts: readonly { kind: string; artifactUrl: string | null }[]
  drawingArtifactUrl: string
  persistedDrawingStatus: UploadLifecycleStatus | undefined
  drawingProcessing: DrawingProcessingState
  isLoadingDrawingArtifacts: boolean
  isFetchingDrawingArtifacts: boolean
  isLoadingVersionStatuses: boolean
  isFetchingVersionStatuses: boolean
}): UploadLifecycleStatus {
  const {
    hasActiveFile,
    activeVersionId,
    drawingArtifactsError,
    resolvedDrawingArtifacts,
    drawingArtifactUrl,
    persistedDrawingStatus,
    drawingProcessing,
    isLoadingDrawingArtifacts,
    isFetchingDrawingArtifacts,
    isLoadingVersionStatuses,
    isFetchingVersionStatuses,
  } = input

  if (!hasActiveFile || !activeVersionId) return 'idle'
  if (drawingArtifactsError) return 'failed'

  // Artifacts win over everything - if we can display, display.
  if (resolvedDrawingArtifacts.length > 0 || drawingArtifactUrl) return 'ready'
  if (persistedDrawingStatus === 'ready') return 'ready'

  // Zustand in-flight states (queued/processing/loading/uploading) - active upload or poll
  if (
    drawingProcessing.fileVersionId === activeVersionId
    && (drawingProcessing.status === 'queued'
      || drawingProcessing.status === 'processing'
      || drawingProcessing.status === 'loading'
      || drawingProcessing.status === 'uploading')
  ) {
    return drawingProcessing.status
  }

  // Persisted in-flight from processing_jobs
  if (persistedDrawingStatus === 'queued' || persistedDrawingStatus === 'processing') {
    return persistedDrawingStatus
  }

  // Queries still loading or refetching - show spinner, don't flash failure
  if (isLoadingDrawingArtifacts || isFetchingDrawingArtifacts || isLoadingVersionStatuses || isFetchingVersionStatuses) return 'loading'

  // Only honor failure signals after all queries have settled
  if (drawingProcessing.fileVersionId === activeVersionId && drawingProcessing.status === 'failed') {
    return 'failed'
  }
  if (persistedDrawingStatus === 'failed') return 'failed'

  // No evidence of processing - idle, not failure
  return 'idle'
}
