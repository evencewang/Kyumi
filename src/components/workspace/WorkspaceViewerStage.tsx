import type { Dispatch, SetStateAction } from 'react'
import { AlertCircle, Download } from 'lucide-react'

import { DrawingCanvas } from '@/components/workspace/DrawingCanvas'
import { useDfmTool } from '@/features/dfm'
import { useProcessingSurface } from '@/features/processing'
import { useViewportTool } from '@/features/viewport'
import { useMarkupTool, type MarkupColor, type MarkupTextTarget, type Stroke } from '@/features/markup'
import { useGdtTool } from '@/features/gdt'
import { usePresenceLocation } from '@/features/presence'
import { PermissionButton, ReadErrorState, type WorkspaceTool } from '@/features/_shared'
import type { FileRecord } from '@/types'
import {
  isDrawingPinGeometry,
  type MasterNodeTreeDrawingPin,
  type MasterNodeTreeIssuePinPlacement,
} from '@/features/master-node-tree'
import { IssueSeverityChoice } from '@/features/_shared'
import type { MasterNodeTreeViewerModelUpload } from '@/features/master-node-tree'
import type { ViewerIssueViewportPort } from './viewer-issue-viewport-port'
import { LabViewerSlot } from './lab-viewer/lab-viewer-keeper'
import { WorkspaceNoModelState } from './WorkspaceNoModelState'

// The lab viewer (card 4.1a) is its own chunk: the module, its stylesheet and its three.js load only when a model
// is shown.

const SNAPSHOT_DOWNLOAD_REFRESH_SKEW_MS = 15_000

interface WorkspaceViewerStageProps {
  viewMode: '2d' | '3d'
  activeTool: WorkspaceTool
  currentSubmissionLocked: boolean
  currentSubmissionReadOnlyMessage: string | undefined
  projectId: string
  activeFile: FileRecord | undefined
  isPdf: boolean
  isCadDoc: boolean
  pdfNumPages: number
  setPdfNumPages: Dispatch<SetStateAction<number>>
  markupColor: MarkupColor
  markupStrokeWidth: number
  /** The Text tool's size for the next box (Jimmy, 18 Sep 2026, D25-1). */
  markupTextFontSize?: number
  /** The visit's hide-all-markup flag (More menu): saved markup renders not at all. */
  markupHidden?: boolean
  /** Replace or remove one placed text box; absent means text is read-only. */
  onMarkupTextEdit?: (target: MarkupTextTarget, next: Stroke | null) => void
  selectedItemId: string | null
  repositioningItemId: string | null
  setRepositioningItemId: Dispatch<SetStateAction<string | null>>
  /** Recovery-button handlers (the empty / failed states). */
  onUpload2d: () => void
  onUpload3d: () => void
  uploadDisabledReason?: string
  annotationDisabledReason?: string
  unavailableInspection?: {
    title: string
    description: string
  }
  /** Immutable Check-in file access. Presence makes recovery read-only: this
   * surface may retry or download the saved source, never upload/reprocess it. */
  snapshotInspection?: {
    status: 'loading' | 'ready' | 'error'
    fileName: string
    sourceDownloadUrl: string | null
    sourceDownloadExpiresAt: string | null
    sourceAccessExpired: boolean
    artifactAccessExpired: boolean
    previewError: boolean
    onRetry: () => void
    onRefreshSourceDownload: () => void
  }
  /** The model this 3D stage opens in the lab viewer (a STEP file version), or none. */
  modelFileVersionId?: string | null
  modelFileName?: string
  /** A drawing's 3D view: the no-model state with the node's model upload (PK24 A, 49 13A, 49 14A; card 4.3b). */
  noModel?: { upload: MasterNodeTreeViewerModelUpload | null }
  /** The viewer's leave guard, handed to the lab viewer (7.3b, PK12 A). */
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  pinPlacement?: MasterNodeTreeIssuePinPlacement
  /** The Issue pins the shown drawing carries (21-issues-tasks F9c, R325). */
  drawingPins?: readonly MasterNodeTreeDrawingPin[]
  /** The issue a door opened on: its pin wears the ring. */
  focusedIssueId?: string | null
  /** Ordinary Issue pins select the unified sidecard; legacy callers omit it. */
  onIssuePinSelect?: (issueId: string) => void
  issueViewport?: ViewerIssueViewportPort
  /** A comment box GD&T picker chose a symbol — the page arms the GD&T tool. */
  onGdtToolArm?: () => void
  /** Cancel an armed GD&T placement — the page returns the tool to cursor. */
  onGdtToolDisarm?: () => void
  // Feature bags — composed by the page; the stage only reads from them.
  dfm: ReturnType<typeof useDfmTool>
  processing: ReturnType<typeof useProcessingSurface>
  viewport: ReturnType<typeof useViewportTool>
  markup: ReturnType<typeof useMarkupTool>
  gdt: ReturnType<typeof useGdtTool>
}

/**
 * The workspace center-column viewer cascade: the 3D model surface (ready /
 * loading / failed / empty) and the 2D drawing surface (no-file / loading /
 * failed / canvas). The ready 3D arm is the empty host the lab viewer mounts
 * into (card 4.1a); the old GLB viewer, its pins and DFM in 3D are gone
 * (17.1A, 21.9B, card 4.7). A neutral composition component - it composes multiple
 * feature surfaces, so it lives here (not inside one slice) and receives the
 * already-built feature bags + a few page-level flags as props. The JSX is a
 * faithful move from the engineering workspace; behavior is covered by
 * `test/components/workspace/master-node-tree-engineering-viewer.test.tsx`.
 */
export function WorkspaceViewerStage({
  viewMode,
  activeTool,
  currentSubmissionLocked,
  currentSubmissionReadOnlyMessage,
  projectId,
  activeFile,
  isPdf,
  isCadDoc,
  pdfNumPages,
  setPdfNumPages,
  markupColor,
  markupStrokeWidth,
  markupTextFontSize,
  markupHidden,
  onMarkupTextEdit,
  selectedItemId,
  repositioningItemId,
  setRepositioningItemId,
  onUpload2d,
  onUpload3d,
  uploadDisabledReason,
  annotationDisabledReason,
  unavailableInspection,
  snapshotInspection,
  modelFileVersionId,
  modelFileName,
  noModel,
  registerBeforeLeave,
  pinPlacement,
  drawingPins,
  focusedIssueId,
  onIssuePinSelect,
  issueViewport,
  onGdtToolArm,
  onGdtToolDisarm,
  dfm,
  processing,
  viewport,
  markup,
  gdt,
}: WorkspaceViewerStageProps) {
  const {
    effectiveStepStatus,
    stepPrimaryArtifact,
    stepProcessing,
    stepFailureCopy,
    stepRecoveryActionLabel,
    effectiveDrawingStatus,
    drawingFailureCopy,
    drawingArtifactUrl,
    handleReprocessDrawing,
    readError,
    isRetryingRead,
    retryRead,
  } = processing
  // Live presence (add-live-presence): a shown 3D model is this tab's place in the project room. A drawing reports
  // its own sheet from DrawingCanvas, so this reports nothing in 2D.
  usePresenceLocation(viewMode === '3d' && modelFileVersionId && activeFile?.id
    ? { file: activeFile.id.toLowerCase(), fv: modelFileVersionId.toLowerCase(), surf: '3d', page: null }
    : undefined)
  const {
    drawingRef,
    isPlacingPin,
    pinPosition,
    isCreatingDfmPin,
    canUpdateDfmItemGeometry,
    canRepositionDfmItem,
    getRepositionDfmItemDisabledReason,
    canRenameDfmItem,
    canDeleteDfmItem,
    getDeleteDfmItemDisabledReason,
    handleUpdateDfmItemGeometry,
    handleDfmItemSelect,
    handlePreviewClick,
    handleCreateItem,
    handleStartReposition,
    handleDeleteDfmItem,
    resetPlacement,
    composerDraft,
    setComposerDraft,
    handleComposerHostMountChange,
    dfmItems,
    filteredDrawingDfmItems,
    selectedDrawingItem,
    updateDfmItemStatus,
    addDfmComment,
    dismissPin,
  } = dfm
  const {
    zoom,
    pan,
    gestureContainerRef,
  } = viewport
  const annotationReadOnly = currentSubmissionLocked || !!annotationDisabledReason
  const annotationReadOnlyMessage = currentSubmissionLocked
    ? currentSubmissionReadOnlyMessage
    : annotationDisabledReason

  if (unavailableInspection) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)] px-6 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--k-border-strong)] bg-[var(--k-bg-surface)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-text-tertiary)]" aria-hidden="true" />
        </div>
        <div className="max-w-sm">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">{unavailableInspection.title}</p>
          <p className="mt-1 text-xs leading-5 text-[var(--k-text-tertiary)]">
            {unavailableInspection.description}
          </p>
        </div>
      </div>
    )
  }

  // A model opens in the lab viewer, which reads the file's bundle and draws its own states (preparing, loading,
  // failed; design D3). The old processing and saved-file preview arms below stay for 2D and for no model (4.3).
  if (viewMode === '3d' && modelFileVersionId) {
    // Under the node viewer's takeover the one lab viewer is kept, hidden under 2D (4.6, C10, 39 F4A).
    return (
      <LabViewerSlot
        fileName={modelFileName ?? activeFile?.name ?? ''}
        fileVersionId={modelFileVersionId}
        registerBeforeLeave={registerBeforeLeave}
      />
    )
  }

  // No model yet (39 F3A; D3): no module is mounted; the app's empty state takes the viewer's place.
  if (viewMode === '3d' && noModel) return <WorkspaceNoModelState upload={noModel.upload} />

  if (snapshotInspection?.status === 'loading') {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-[var(--k-bg-canvas)] px-6 text-center">
        <div
          className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--k-accent)] border-t-transparent"
          aria-hidden="true"
        />
        <p className="text-sm font-medium text-[var(--k-text-primary)]">Loading saved file…</p>
      </div>
    )
  }

  if (snapshotInspection?.status === 'error') {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)] px-6 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--k-status-error)] bg-[var(--k-status-error-bg)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-status-error)]" />
        </div>
        <div className="max-w-sm">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">Saved file unavailable</p>
          <p className="mt-1 text-xs leading-5 text-[var(--k-text-tertiary)]">
            Kyumi could not open this file from the saved revision.
          </p>
        </div>
        <button
          type="button"
          onClick={snapshotInspection.onRetry}
          className="k-button k-button--secondary k-button--lg"
        >
          Try again
        </button>
      </div>
    )
  }

  const snapshotAccessExpired = snapshotInspection?.status === 'ready' && (
    viewMode === '2d'
      ? snapshotInspection.sourceAccessExpired
        || (!drawingArtifactUrl && snapshotInspection.artifactAccessExpired)
      : snapshotInspection.artifactAccessExpired
        || (!stepPrimaryArtifact?.artifactUrl && snapshotInspection.sourceAccessExpired)
  )
  if (snapshotAccessExpired) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)] px-6 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--k-border-strong)] bg-[var(--k-bg-surface)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-text-tertiary)]" aria-hidden="true" />
        </div>
        <div className="max-w-sm">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">Saved file access expired</p>
          <p className="mt-1 text-xs leading-5 text-[var(--k-text-tertiary)]">
            Refresh access to continue viewing this saved file.
          </p>
        </div>
        <button
          type="button"
          onClick={snapshotInspection.onRetry}
          className="k-button k-button--primary k-button--lg"
        >
          Refresh saved file
        </button>
      </div>
    )
  }

  if (
    viewMode === '3d'
    && snapshotInspection?.status === 'ready'
    && !stepPrimaryArtifact?.artifactUrl
  ) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)] px-6 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--k-border-strong)] bg-[var(--k-bg-surface)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-text-tertiary)]" />
        </div>
        <div className="max-w-sm">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">
            {snapshotInspection.previewError
              ? '3D preview could not be loaded'
              : '3D preview unavailable for this saved model'}
          </p>
          <p className="mt-1 text-xs leading-5 text-[var(--k-text-tertiary)]">
            {snapshotInspection.previewError
              ? snapshotInspection.sourceDownloadUrl
                ? 'The preview read failed. The saved source is still available.'
                : 'Kyumi could not read the saved preview. Try again.'
              : snapshotInspection.sourceDownloadUrl
                ? 'The source file is preserved in this revision and can still be downloaded.'
                : 'This revision does not have a derived 3D preview.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {snapshotInspection.previewError && (
            <button
              type="button"
              onClick={snapshotInspection.onRetry}
              className="k-button k-button--secondary k-button--lg"
            >
              Try again
            </button>
          )}
          {snapshotInspection.sourceDownloadUrl && (
            <a
              href={snapshotInspection.sourceDownloadUrl}
              download={snapshotInspection.fileName}
              onClick={(event) => {
                const expiry = Date.parse(snapshotInspection.sourceDownloadExpiresAt ?? '')
                if (
                  Number.isFinite(expiry)
                  && expiry > Date.now() + SNAPSHOT_DOWNLOAD_REFRESH_SKEW_MS
                ) return
                event.preventDefault()
                snapshotInspection.onRefreshSourceDownload()
              }}
              className="k-button k-button--primary k-button--lg"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download source
            </a>
          )}
        </div>
      </div>
    )
  }

  // The drawing's own placement (R325): the shown sheet takes the click while
  // the placement is armed, wherever the pin was opened from.
  const drawingVersionId = processing.displayedVersionId ?? undefined
  const heldDrawing = pinPlacement?.held && isDrawingPinGeometry(pinPlacement.held)
    ? pinPlacement.held
    : null
  const drawingPlacement = pinPlacement && drawingVersionId ? {
    held: heldDrawing && heldDrawing.fileVersionId === drawingVersionId ? heldDrawing : null,
    // The spot takes the severity as it is picked (smoothness 7).
    heldSeverity: pinPlacement.heldSeverity ?? null,
    onPlace: (place: { page: number; xPercent: number; yPercent: number }) => {
      pinPlacement.onPlace({ fileVersionId: drawingVersionId, ...place })
    },
    onCancel: pinPlacement.onCancel,
  } : undefined

  return (
    readError && !(viewMode === '2d' && drawingArtifactUrl) ? (
      <div className="flex flex-1 items-center justify-center bg-[var(--k-bg-canvas)] px-6">
        <ReadErrorState
          title={viewMode === '3d' ? 'Couldn’t load model data' : 'Couldn’t load drawing data'}
          error={readError}
          retrying={isRetryingRead}
          onRetry={() => { void retryRead() }}
        />
      </div>
    ) : viewMode === '3d' && (
      effectiveStepStatus === 'loading' ||
      effectiveStepStatus === 'uploading' ||
      effectiveStepStatus === 'queued' ||
      effectiveStepStatus === 'processing'
    ) ? (
      <div className="flex flex-1 items-center justify-center bg-[var(--k-bg-canvas)]">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--k-accent)] border-t-transparent" />
          <p className="text-sm text-[var(--k-text-secondary)]">
            {effectiveStepStatus === 'loading' ? 'Loading 3D model...' : 'Processing 3D model...'}
          </p>
        </div>
      </div>
    ) : viewMode === '3d' && effectiveStepStatus === 'failed' ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)] px-6">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--k-status-error)] bg-[var(--k-status-error-bg)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-status-error)]" />
        </div>
        <div className="max-w-lg text-center">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">{stepFailureCopy.title}</p>
          <p className="mt-1 text-xs text-[var(--k-text-tertiary)]">{stepFailureCopy.description}</p>
          {stepProcessing.errorMessage && /pythonocc-core/i.test(stepProcessing.errorMessage) && (
            <p className="mt-2 text-xs text-[var(--k-text-tertiary)]">
              Ask an admin to install <span className="font-medium text-[var(--k-text-primary)]">pythonocc-core</span> in kyumi-restapi-main, then retry from Add files.
            </p>
          )}
        </div>
        <PermissionButton
          type="button"
          permission="files.write"
          onClick={onUpload3d}
          disabled={!!uploadDisabledReason}
          disabledReason={uploadDisabledReason}
          deniedReason={uploadDisabledReason}
          className="k-button k-button--primary k-button--lg"
        >
          {stepRecoveryActionLabel}
        </PermissionButton>
      </div>
    ) : viewMode === '3d' ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)]">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-dashed border-[var(--k-border-strong)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-text-tertiary)]" />
        </div>
        <div className="text-center">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">No 3D model available</p>
          <p className="mt-1 text-xs text-[var(--k-text-tertiary)]">
            Upload a STEP model to enable the 3D viewer.
          </p>
        </div>
        <PermissionButton
          type="button"
          permission="files.write"
          onClick={onUpload3d}
          disabled={!!uploadDisabledReason}
          disabledReason={uploadDisabledReason}
          deniedReason={uploadDisabledReason}
          className="k-button k-button--primary k-button--lg"
        >
          {stepRecoveryActionLabel}
        </PermissionButton>
      </div>
    ) : !activeFile ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)]">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-dashed border-[var(--k-border-strong)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-text-tertiary)]" />
        </div>
        <div className="text-center">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">No 2D drawing uploaded</p>
          <p className="mt-1 text-xs text-[var(--k-text-tertiary)]">Upload a PDF or image to view and mark up the 2D drawing.</p>
        </div>
        <PermissionButton
          type="button"
          permission="files.write"
          onClick={onUpload2d}
          disabled={!!uploadDisabledReason}
          disabledReason={uploadDisabledReason}
          deniedReason={uploadDisabledReason}
          className="k-button k-button--primary k-button--lg"
        >
          Upload file
        </PermissionButton>
      </div>
    ) : (
      (effectiveDrawingStatus as string) === 'loading'
      || (effectiveDrawingStatus as string) === 'uploading'
      || effectiveDrawingStatus === 'queued'
      || effectiveDrawingStatus === 'processing'
    ) ? (
      <div className="flex flex-1 items-center justify-center bg-[var(--k-bg-canvas)]">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--k-accent)] border-t-transparent" />
          <p className="text-sm text-[var(--k-text-secondary)]">
            {effectiveDrawingStatus === 'loading' ? 'Loading drawing...' : 'Processing drawing...'}
          </p>
        </div>
      </div>
    ) : effectiveDrawingStatus === 'failed' ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)] px-6">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--k-status-error)] bg-[var(--k-status-error-bg)]">
          <AlertCircle className="h-7 w-7 text-[var(--k-status-error)]" />
        </div>
        <div className="max-w-lg text-center">
          <p className="text-sm font-medium text-[var(--k-text-primary)]">{drawingFailureCopy.title}</p>
          <p className="mt-1 text-xs text-[var(--k-text-tertiary)]">{drawingFailureCopy.description}</p>
        </div>
        <PermissionButton
          type="button"
          permission="files.write"
          onClick={() => { void handleReprocessDrawing() }}
          disabled={!!uploadDisabledReason}
          disabledReason={uploadDisabledReason}
          deniedReason={uploadDisabledReason}
          className="k-button k-button--primary k-button--lg"
        >
          Retry drawing processing
        </PermissionButton>
      </div>
    ) : (
    <>
    {markup.restoreSeverityRequest || gdt.restoreSeverityRequest ? (
      <div aria-label="Restore Issue severity" className="absolute left-3 top-3 z-40 rounded border border-[var(--k-border-default)] bg-[var(--k-bg-raised)] p-3 shadow-sm" role="dialog">
        <p className="mb-2 text-sm text-[var(--k-text-primary)]">Choose severity to restore this Issue</p>
        <IssueSeverityChoice
          onChange={markup.restoreSeverityRequest ? markup.chooseRestoreSeverity : gdt.chooseRestoreSeverity}
          value={null}
        />
        <button className="k-button k-button--secondary mt-2" onClick={markup.restoreSeverityRequest ? markup.cancelRestoreSeverity : gdt.cancelRestoreSeverity} type="button">Cancel</button>
      </div>
    ) : null}
    {activeTool === 'markup' && !annotationReadOnly && !markup.severity ? (
      <div className="absolute left-3 top-3 z-30 rounded border border-[var(--k-border-default)] bg-[var(--k-bg-raised)] p-3 shadow-sm" role="status">
        <IssueSeverityChoice onChange={markup.chooseSeverity} value={null} />
      </div>
    ) : null}
    <DrawingCanvas
      drawingRef={drawingRef}
      gestureContainerRef={gestureContainerRef}
      zoom={zoom}
      pan={pan}
      showAsPdf={!!isPdf}
      showAsCad={isCadDoc}
      activeFileName={activeFile?.name}
      resolvedDrawingUrl={drawingArtifactUrl}
      pdfNumPages={pdfNumPages}
      setPdfNumPages={setPdfNumPages}
      fileVersionId={processing.displayedVersionId ?? undefined}
      presenceFileId={activeFile?.id ?? null}
      onViewChange={viewport.setDrawingView}
      fitViewRef={viewport.drawingFitRef}
      deferInitialFit={!!selectedItemId || !!markup.selectedMarkup}
      focusedIssueId={issueViewport ? null : focusedIssueId}
      onIssuePinSelect={onIssuePinSelect}
      issuePins={issueViewport ? undefined : drawingPins}
      issueViewport={issueViewport}
      issuePlacement={drawingPlacement}
      isPlacingPin={isPlacingPin && !annotationReadOnly}
      activeTool={activeTool}
      newPinPosition={pinPosition}
      handleDrawingClick={handlePreviewClick}
      handleCancelPlacement={resetPlacement}
      handleCreateDfmItem={(values) => { void handleCreateItem(values) }}
      pinCreationValues={composerDraft}
      onPinCreationChange={setComposerDraft}
      onPinCreationHostMountChange={handleComposerHostMountChange}
      isCreatingPin={isCreatingDfmPin}
      onGdtSymbolChosen={onGdtToolArm && ((key) => {
        gdt.selectSymbol(key)
        onGdtToolArm()
      })}
      onCancelGdtPlacement={() => {
        gdt.dismiss()
        onGdtToolDisarm?.()
      }}
      visibleItems={filteredDrawingDfmItems}
      selectedItem={selectedItemId}
      selectedDfm={selectedDrawingItem}
      setSelectedItem={handleDfmItemSelect}
      projectId={projectId}
      canEditItemTitle={canRenameDfmItem}
      updateItemStatus={updateDfmItemStatus}
      addDfmComment={addDfmComment}
      handleDeleteDfmItem={(id) => { void handleDeleteDfmItem(id) }}
      canDeleteDfmItem={canDeleteDfmItem}
      getDeleteDfmItemDisabledReason={getDeleteDfmItemDisabledReason}
      onDismissPendingPin={dismissPin}
      markupActive={activeTool === 'markup' && !annotationReadOnly && Boolean(markup.severity)}
      markupMode={markup.mode}
      markupColor={markupColor}
      markupStrokeWidth={markupStrokeWidth}
      markupTextFontSize={markupTextFontSize}
      onMarkupTextEdit={annotationReadOnly ? undefined : onMarkupTextEdit}
      markupStrokes={markup.strokes}
      onMarkupStrokesChange={markup.draw}
      onMarkupErase={markup.erase}
      savedMarkups={markup.savedMarkups}
      markupHidden={markupHidden}
      selectedMarkup={markup.selectedMarkup}
      // Ink owned by a DFM comment opens that comment; standalone markup keeps
      // its own selection popover. Same split for delete: a comment's ink is
      // removed without touching the comment thread.
      onMarkupClick={(id) => {
        if (dfmItems.some((dfmItem) => dfmItem.id === id)) {
          void handleDfmItemSelect(id)
        }
        else {
          void resetPlacement().then(async (discarded) => {
            if (!discarded) return
            await handleDfmItemSelect(null)
            markup.select(id)
          })
        }
      }}
      onCloseMarkup={markup.closeSelected}
      canDeleteSelectedMarkup={markup.canDeleteSelectedMarkup}
      deleteSelectedMarkupDisabledReason={markup.deleteSelectedMarkupDisabledReason}
      onDeleteMarkup={(id) => {
        if (dfmItems.some((dfmItem) => dfmItem.id === id)) markup.removeInk(id)
        else markup.remove(id)
      }}
      gdtActive={activeTool === 'gdt' && !annotationReadOnly}
      gdtSelectedSymbol={gdt.selectedSymbol}
      gdtDraftPosition={gdt.draftPosition}
      onCancelGdtDraft={gdt.dismiss}
      onSaveGdt={gdt.save}
      isSavingGdt={gdt.isSaving}
      readOnly={annotationReadOnly}
      readOnlyMessage={annotationReadOnlyMessage}
      canUpdateDfmItemGeometry={canUpdateDfmItemGeometry}
      onUpdateDfmItemGeometry={handleUpdateDfmItemGeometry}
      repositioningItemId={repositioningItemId}
      onCancelReposition={() => setRepositioningItemId(null)}
      canRepositionSelected={!!selectedDrawingItem && canRepositionDfmItem(selectedDrawingItem)}
      repositionDisabledReason={selectedDrawingItem ? getRepositionDfmItemDisabledReason(selectedDrawingItem) : undefined}
      onStartReposition={() => { if (selectedDrawingItem) handleStartReposition(selectedDrawingItem.id) }}
    />
    </>
    )
  )
}
