import { useRef, useState, type Dispatch, type SetStateAction } from 'react'

import {
  WorkspaceToolbar,
  WorkspaceMarkupToolbar,
  type MarkupToolbarToolId,
  type MarkupToolbarToolSlot,
  type ViewerHistory,
  type WorkspaceTool,
} from '@/features/_shared'
import {
  useDfmTool,
} from '@/features/dfm'
import { GdtSymbolPicker, useGdtTool } from '@/features/gdt'
import {
  MarkupToolOptions,
  markupToolIdForMode,
  useMarkupTool,
  type MarkupMode,
  type MarkupToolId,
  type MarkupToolPrefPatch,
  type MarkupToolPrefs,
} from '@/features/markup'
import { useProcessingSurface } from '@/features/processing'
import { useViewportTool } from '@/features/viewport'
import { useSnapshotFileResources } from '@/features/version-tree'
import type { FileRecord } from '@/types'
import type {
  MasterNodeTreeDrawingPin,
  MasterNodeTreeIssuePinPlacement,
  MasterNodeTreeViewerModelUpload,
  MasterNodeTreeViewerPlacePin,
} from '@/features/master-node-tree'
import type { ViewerIssuePagePort } from './viewer-issue-viewport-port'

import { WorkspaceViewerStage } from './WorkspaceViewerStage'
import type { WorkspaceEngineeringFileTarget } from './WorkspaceEngineeringSnapshotViewer'

interface WorkspaceEngineeringSnapshotSurfaceProps {
  target: WorkspaceEngineeringFileTarget
  activeFile: FileRecord
  activeTool: WorkspaceTool
  canAnnotate: boolean
  /** The pin tool's word in both toolbars; the toolbars default to "Comment". */
  commentLabel?: string
  /** The node viewer's Place Pin (PIN-02); absent keeps the legacy comment tool. */
  placePin?: MasterNodeTreeViewerPlacePin
  /** The node and revision viewer's bottom toolbar is icons only on a narrow stage. */
  iconsOnlyWhenNarrow?: boolean
  commitActiveTool: (tool: WorkspaceTool) => void
  currentSubmissionLocked: boolean
  dfm: ReturnType<typeof useDfmTool>
  gdt: ReturnType<typeof useGdtTool>
  /** The viewer visit's undo/redo stack, shared by markup and GD&T (D25-2). */
  history: ViewerHistory
  markup: ReturnType<typeof useMarkupTool>
  markupTools: MarkupToolPrefs
  updateMarkupTool: (tool: MarkupToolId, patch: MarkupToolPrefPatch) => void
  onRecoverModel: () => void
  pdfNumPages: number
  pinPlacement?: MasterNodeTreeIssuePinPlacement
  /** The Issue pins the shown drawing carries (21-issues-tasks F9c, R325). */
  drawingPins?: readonly MasterNodeTreeDrawingPin[]
  /** The issue a door opened on: its pin wears the ring. */
  focusedIssueId?: string | null
  /** Ordinary Issue pins select the unified sidecard; legacy callers omit it. */
  onIssuePinSelect?: (issueId: string) => void
  issueViewport?: ViewerIssuePagePort
  processing: ReturnType<typeof useProcessingSurface>
  processingDisabledReason?: string
  refreshSnapshotSourceDownload: () => Promise<void>
  repositioningItemId: string | null
  selectedItemId: string | null
  setActiveTool: (tool: WorkspaceTool) => void
  setPdfNumPages: Dispatch<SetStateAction<number>>
  setRepositioningItemId: Dispatch<SetStateAction<string | null>>
  snapshotResources?: ReturnType<typeof useSnapshotFileResources>
  /** A drawing's 3D view (card 4.3b): the no-model state with the node's model upload. */
  noModel?: { upload: MasterNodeTreeViewerModelUpload | null }
  viewport: ReturnType<typeof useViewportTool>
  writeDisabledReason: string | undefined
  /** The viewer's leave guard (the header's Close and Back): the lab viewer's unsaved GD&T asks there (7.3b, PK12 A). */
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
}

export function WorkspaceEngineeringSnapshotSurface({
  target,
  activeFile,
  activeTool,
  canAnnotate,
  commentLabel,
  placePin,
  iconsOnlyWhenNarrow = false,
  commitActiveTool,
  currentSubmissionLocked,
  dfm,
  gdt,
  history,
  markup,
  markupTools,
  updateMarkupTool,
  onRecoverModel,
  pdfNumPages,
  pinPlacement,
  drawingPins,
  focusedIssueId,
  onIssuePinSelect,
  issueViewport,
  processing,
  processingDisabledReason,
  refreshSnapshotSourceDownload,
  repositioningItemId,
  selectedItemId,
  setActiveTool,
  setPdfNumPages,
  setRepositioningItemId,
  snapshotResources,
  noModel,
  viewport,
  writeDisabledReason,
  registerBeforeLeave,
}: WorkspaceEngineeringSnapshotSurfaceProps) {
  const [gdtPickerOpen, setGdtPickerOpen] = useState(false)
  // "Hide all markup" belongs to this viewer visit (Jimmy, 18 Sep 2026): it is
  // never persisted, and it is held as the file version it was set for, so
  // moving to another file version starts visible again without an effect.
  const [hiddenForFileVersionId, setHiddenForFileVersionId] = useState<string | null>(null)
  const markupHidden = hiddenForFileVersionId === target.fileVersionId
  const closeSelectedMarkup = markup.closeSelected
  const gdtAnchorRef = useRef<HTMLSpanElement>(null)
  // At most one markup options dropdown is open at a time.
  const [openMarkupOptions, setOpenMarkupOptions] = useState<MarkupToolbarToolId | null>(null)
  const markupAnchorRefs = {
    pen: useRef<HTMLSpanElement>(null),
    arrow: useRef<HTMLSpanElement>(null),
    text: useRef<HTMLSpanElement>(null),
    shape: useRef<HTMLSpanElement>(null),
    highlighter: useRef<HTMLSpanElement>(null),
  }

  const markupActive = activeTool === 'markup' && markup.mode !== 'erase'
  const activeMarkupTool = markupActive ? markupToolIdForMode(markup.mode) : null
  const activeToolId = markupToolIdForMode(markup.mode)
  // Text carries no width; the drawing tools keep the pen's 1..6 vocabulary.
  const activeToolPref = activeToolId === 'text' ? markupTools.pen : markupTools[activeToolId]

  const markupModeForTool = (tool: MarkupToolbarToolId): MarkupMode => (
    tool === 'shape' ? markupTools.shape.kind : tool
  )

  /**
   * Clicking an unselected tool selects it; clicking the selected one again
   * opens its colour + width dropdown (Jimmy, 18 Sep 2026, D25-3).
   */
  const selectMarkupTool = (tool: MarkupToolbarToolId) => {
    if (!canAnnotate) return
    if (activeMarkupTool === tool) {
      setOpenMarkupOptions((open) => (open === tool ? null : tool))
      return
    }
    setOpenMarkupOptions(null)
    setGdtPickerOpen(false)
    markup.setMode(markupModeForTool(tool))
    commitActiveTool('markup')
  }

  const markupToolSlot = (tool: MarkupToolbarToolId): MarkupToolbarToolSlot => ({
    active: activeMarkupTool === tool,
    onSelect: canAnnotate ? () => selectMarkupTool(tool) : undefined,
    optionsOpen: openMarkupOptions === tool,
    optionsAnchorRef: markupAnchorRefs[tool],
    options: canAnnotate ? (
      <MarkupToolOptions
        tool={tool}
        value={markupTools[tool]}
        onChange={(patch) => {
          updateMarkupTool(tool, patch)
          // Changing Shape's kind changes what the next drag draws.
          if (tool === 'shape' && patch.kind) markup.setMode(patch.kind)
        }}
        open={openMarkupOptions === tool}
        onOpenChange={(open) => setOpenMarkupOptions(open ? tool : null)}
        anchorRef={markupAnchorRefs[tool]}
      />
    ) : undefined,
  })

  const selectedDfmItem = dfm.selectedDrawingItem
  const selectedMarkupId = markup.selectedMarkup?.id ?? null
  const markupDeleteReason = selectedMarkupId ? markup.deleteSelectedMarkupDisabledReason : undefined
  const dfmDeleteReason = selectedDfmItem ? dfm.getDeleteDfmItemDisabledReason(selectedDfmItem) : undefined
  const canDelete = selectedMarkupId
    ? markup.canDeleteSelectedMarkup
    : selectedDfmItem
      ? dfm.canDeleteDfmItem(selectedDfmItem)
      : false
  // On 3D screens the lab viewer's tool row, bottom pill and view pill are the
  // only controls: the app's markup strip and bottom toolbar stay with the 2D
  // drawing (17.1A, 21.9B, card 4.7).
  const drawingShown = viewport.viewMode === '2d'
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--k-bg-surface)] text-[var(--k-text-primary)]">
      {drawingShown ? <WorkspaceMarkupToolbar
        activeTool={activeTool}
        markupMode={markup.mode}
        tools={{
          pen: markupToolSlot('pen'),
          arrow: markupToolSlot('arrow'),
          text: markupToolSlot('text'),
          shape: markupToolSlot('shape'),
          highlighter: markupToolSlot('highlighter'),
        }}
        onEraser={() => {
          if (!canAnnotate) return
          setOpenMarkupOptions(null)
          markup.setMode('erase')
          commitActiveTool('markup')
        }}
        gdtActive={activeTool === 'gdt'}
        gdtAnchorRef={gdtAnchorRef}
        gdtPickerOpen={gdtPickerOpen}
        onGdtToggle={canAnnotate ? () => {
          setOpenMarkupOptions(null)
          setGdtPickerOpen((open) => !open)
        } : undefined}
        gdtPicker={canAnnotate ? (
          <GdtSymbolPicker
            value={gdt.selectedSymbol}
            onChange={(key) => {
              gdt.selectSymbol(key)
              commitActiveTool('gdt')
            }}
            open={gdtPickerOpen}
            onOpenChange={setGdtPickerOpen}
            anchorRef={gdtAnchorRef}
          />
        ) : undefined}
        canDelete={canDelete}
        deleteDisabledReason={markupDeleteReason ?? dfmDeleteReason}
        onDelete={() => {
          // Markup records and GD&T callouts are undoable (D25-2); a comment
          // pin is not, so it keeps the plain delete.
          if (selectedMarkupId) markup.remove(selectedMarkupId)
          else if (selectedDfmItem?.shape === 'gdt') gdt.removePlacedCallout(selectedDfmItem)
          else if (selectedDfmItem) void dfm.handleDeleteDfmItem(selectedDfmItem.id)
        }}
        onClearVisitInk={canAnnotate ? markup.clearVisitInk : undefined}
        clearVisitInkDisabledReason={canAnnotate ? markup.clearVisitInkDisabledReason : writeDisabledReason}
        markupHidden={markupHidden}
        onMarkupHiddenChange={(hidden) => {
          setHiddenForFileVersionId(hidden ? target.fileVersionId : null)
          // Hidden markup cannot be clicked, so it must not stay selected.
          if (hidden) closeSelectedMarkup()
        }}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        onUndo={history.undo}
        onRedo={history.redo}
        annotationDisabledReason={writeDisabledReason}
        commentLabel={commentLabel}
      /> : null}
      <div className="k-engineering-viewport relative flex min-h-0 flex-1 flex-col">
        <WorkspaceViewerStage
          viewMode={viewport.viewMode}
          activeTool={activeTool}
          currentSubmissionLocked={currentSubmissionLocked}
          currentSubmissionReadOnlyMessage={writeDisabledReason}
          projectId={target.projectId}
          activeFile={activeFile}
          isPdf={target.fileType === 'pdf' || target.mimeType === 'application/pdf'}
          isCadDoc={/\.(?:dwg|dxf)$/i.test(target.fileName)}
          pdfNumPages={pdfNumPages}
          setPdfNumPages={setPdfNumPages}
          markupColor={activeToolId === 'text' ? markupTools.text.color : activeToolPref.color}
          markupStrokeWidth={activeToolPref.width}
          markupTextFontSize={markupTools.text.fontSize}
          onMarkupTextEdit={canAnnotate ? markup.editText : undefined}
          markupHidden={markupHidden}
          selectedItemId={selectedItemId}
          repositioningItemId={repositioningItemId}
          setRepositioningItemId={setRepositioningItemId}
          onUpload2d={() => undefined}
          onUpload3d={onRecoverModel}
          uploadDisabledReason={processingDisabledReason}
          annotationDisabledReason={writeDisabledReason}
          snapshotInspection={snapshotResources ? {
            status: snapshotResources.isLoading
              ? 'loading'
              : snapshotResources.error && !snapshotResources.data
                ? 'error'
                : snapshotResources.data
                  ? 'ready'
                  : 'loading',
            fileName: target.fileName,
            sourceDownloadUrl: snapshotResources.data?.sourceDownload?.signedUrl ?? null,
            sourceDownloadExpiresAt: snapshotResources.data?.sourceDownload?.expiresAt ?? null,
            sourceAccessExpired: snapshotResources.data?.sourceAccessExpired ?? false,
            artifactAccessExpired: snapshotResources.data?.artifactAccessExpired ?? false,
            previewError: !!snapshotResources.data?.artifactError,
            onRetry: () => { void snapshotResources.refetch() },
            onRefreshSourceDownload: () => { void refreshSnapshotSourceDownload() },
          } : undefined}
          modelFileVersionId={target.fileType === 'cad' ? target.fileVersionId : null}
          noModel={noModel}
          modelFileName={target.fileName}
          registerBeforeLeave={registerBeforeLeave}
          pinPlacement={pinPlacement}
          drawingPins={drawingPins}
          focusedIssueId={focusedIssueId}
          onIssuePinSelect={onIssuePinSelect}
          issueViewport={issueViewport}
          onGdtToolArm={() => {
            if (canAnnotate) commitActiveTool('gdt')
          }}
          onGdtToolDisarm={() => commitActiveTool('cursor')}
          dfm={dfm}
          processing={processing}
          viewport={viewport}
          markup={markup}
          gdt={gdt}
        />
        {drawingShown ? (
          <div className="k-viewer-navigation-position" data-view-mode={viewport.viewMode}>
            <WorkspaceToolbar
              viewMode={viewport.viewMode}
              activeTool={activeTool}
              onToolChange={setActiveTool}
              commentDisabled={!canAnnotate}
              commentLabel={commentLabel}
              placePin={placePin}
              iconsOnlyWhenNarrow={iconsOnlyWhenNarrow}
              submissionLocked={currentSubmissionLocked}
              submissionLockMessage={writeDisabledReason}
              annotationDisabledReason={writeDisabledReason}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
