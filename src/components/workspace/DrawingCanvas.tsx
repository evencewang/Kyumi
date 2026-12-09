import React, { type CSSProperties } from 'react'
import { Move, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { priorityColor } from '@/components/workspace/constants'
import { PlacementBanner } from '@/features/dfm'
// Heavy kernel host (react-pdf + cad-simple-viewer): leaf-imported so those deps
// stay out of the shared barrel, mirroring ModelViewer's lazy leaf. Sanctioned
// code-splitting entry, not a feature-internals access.
// eslint-disable-next-line no-restricted-imports
import { Canvas2dHost, type Canvas2dHostProps, type PdfSheetFocusRequest } from '@/features/_shared/canvas/Canvas2dHost'
import { CommentPopover } from '@/components/workspace/CommentPopover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DfmItemCommentPopover } from '@/features/dfm'
import { DisabledReasonTooltip, type IssuePinSeverityWire } from '@/features/_shared'
import {
  MarkupOverlay,
  type MarkupColor,
  type MarkupEraseBatch,
  type MarkupMode,
  type MarkupTextTarget,
  type SavedMarkupDraft,
  type Stroke,
} from '@/features/markup'
import type { DfmItem, LabelOffset } from '@/types'
import { GdtCallout } from '@/components/gdt/GdtCallout'
import { GdtComposerPicker, GdtPlacementOverlay } from '@/features/gdt'
import { type GdtPayload, type GdtSymbolKey } from '@/components/gdt/symbols'
import { PinCreationForm, type PinCreationFormValues } from '@/features/dfm'
import { LeaderedMarker } from '@/components/workspace/LeaderedMarker'
import { ViewerIssuePlacementPresence } from '@/components/workspace/ViewerIssuePlacementChrome'
import { RemoteDrawingCursors, useDrawingPresence } from '@/features/presence'
import {
  isDrawingPinGeometry,
  PinGlyph,
  type MasterNodeTreeDrawingPin,
  type MasterNodeTreePinGeometry,
} from '@/features/master-node-tree'
import {
  hasViewerIssueMovementCapability,
  hasViewerIssuePlacementCapability,
  type ViewerIssueMovementPort,
  type ViewerIssuePlacementPort,
  type ViewerIssueViewportPort,
  type ViewerPinIdentity,
  type ViewerPinScope,
} from '@/components/workspace/viewer-issue-viewport-port'
import {
  drawingLabelOffsetOnPage,
  drawingLabelOffsetOnSurface,
  drawingPlaceFromClick,
  drawingPlaceOnSurface,
  severityPinColor,
  severityWord,
  useDrawingPageBoxes,
  type DrawingPlace,
} from '@/components/workspace/drawing-pins'
import './drawing-pins.css'
import { ZERO_LABEL_OFFSET, getDfmItemLabelOffset } from '@/components/workspace/dfm-geometry'

const OFFSET_VISIBILITY_THRESHOLD = 0.1
const SELECTED_PIN_PERCENT_TOLERANCE = 0.05
const SELECTED_PIN_HALF_EXTENT_TOLERANCE = 0.5

interface SelectedPinScreen {
  x: number
  y: number
  halfWidthPx: number
  halfHeightPx: number
}

interface CapturedViewerPinSelection {
  annotationId: string
  event: ViewerPinScope & ViewerPinIdentity
  emit: ViewerIssuePlacementPort['onSelectPin']
}

interface CapturedViewerPlacementAction {
  scope: ViewerPinScope
  issueId: string | null
  onValidHit: ViewerIssuePlacementPort['onValidHit']
  onInvalidHit: ViewerIssuePlacementPort['onInvalidHit']
  onCancelPlacement: ViewerIssuePlacementPort['onCancelPlacement']
}

interface CapturedViewerMovementAction {
  key: string
  scope: ViewerPinScope
  issueId: string
  annotationId: string
  kind: 'marker' | 'anchor'
  phase: 'ready' | 'saving' | 'unresolved' | 'failed'
  geometry: MasterNodeTreePinGeometry
  labelOffset?: LabelOffset
  pageBox?: { left: number; top: number; width: number; height: number }
  onMarkerCommit: ViewerIssueMovementPort['onMarkerCommit']
  onAnchorCommit: ViewerIssueMovementPort['onAnchorCommit']
  onInvalidHit: ViewerIssueMovementPort['onInvalidHit']
  onCancelMove: ViewerIssueMovementPort['onCancelMove']
}

type DrawingRenderPin = MasterNodeTreeDrawingPin & {
  labelOffset?: LabelOffset
  issueUpdatedAt?: string
}

function visibleLabelOffset(offset: LabelOffset): LabelOffset {
  return Math.hypot(offset.x, offset.y) > OFFSET_VISIBILITY_THRESHOLD ? offset : ZERO_LABEL_OFFSET
}

function finiteLabelOffset(offset: LabelOffset | undefined): offset is LabelOffset {
  return !!offset && Number.isFinite(offset.x) && Number.isFinite(offset.y)
}

function sameSelectedPinScreen(a: SelectedPinScreen | null, b: SelectedPinScreen): boolean {
  return a !== null
    && Math.abs(a.x - b.x) < SELECTED_PIN_PERCENT_TOLERANCE
    && Math.abs(a.y - b.y) < SELECTED_PIN_PERCENT_TOLERANCE
    && Math.abs(a.halfWidthPx - b.halfWidthPx) < SELECTED_PIN_HALF_EXTENT_TOLERANCE
    && Math.abs(a.halfHeightPx - b.halfHeightPx) < SELECTED_PIN_HALF_EXTENT_TOLERANCE
}

function getMarkupDeleteDisabledReason(
  readOnly: boolean,
  readOnlyMessage: string | undefined,
  canDeleteSelectedMarkup: boolean,
  deleteSelectedMarkupDisabledReason: string | undefined,
): string | undefined {
  if (readOnly) return readOnlyMessage
  if (canDeleteSelectedMarkup) return undefined
  return deleteSelectedMarkupDisabledReason
    ?? 'Only the markup creator or a project manager can delete this markup.'
}

interface DrawingCanvasProps {
  // Drawing state
  drawingRef: React.RefObject<HTMLDivElement | null>
  gestureContainerRef: React.Ref<HTMLDivElement>
  zoom: number
  pan: { x: number; y: number }
  showAsPdf: boolean
  showAsCad: boolean
  activeFileName?: string
  resolvedDrawingUrl: string
  pdfNumPages: number
  setPdfNumPages: (n: number) => void
  fileVersionId?: string
  /**
   * The shown file's id, when the workspace's live presence room should know where this drawing is and draw the
   * others' cursors on it (add-live-presence). Absent in other viewers, which stay unchanged.
   */
  presenceFileId?: string | null
  onViewChange?: Canvas2dHostProps['onViewChange']
  fitViewRef?: Canvas2dHostProps['fitViewRef']
  deferInitialFit?: boolean

  /**
   * The Issue pins this drawing carries (R325), and the placement of a new
   * one: while it is armed a click puts the pin down at its page and place,
   * and the viewer's ask takes it from there (21-issues-tasks F9c).
   */
  issuePins?: readonly MasterNodeTreeDrawingPin[]
  /** Unified viewer's complete all-page collection and saved-pin focus request. */
  issueViewport?: ViewerIssueViewportPort
  /** The issue a door opened on: its pin wears the ring (R325). */
  focusedIssueId?: string | null
  /** Ordinary Issue pins select the unified sidecard; legacy callers omit it. */
  onIssuePinSelect?: (issueId: string) => void
  issuePlacement?: {
    held: DrawingPlace | null
    /** The severity the ask holds, so the spot takes its colour. */
    heldSeverity?: IssuePinSeverityWire | null
    onPlace: (place: DrawingPlace) => void
    onCancel: () => void
  }

  // Pin placement
  isPlacingPin: boolean
  activeTool?: string
  newPinPosition: { x: number; y: number } | null
  handleDrawingClick: (e: React.MouseEvent<HTMLDivElement>) => void
  handleCancelPlacement: () => Promise<boolean>
  handleCreateDfmItem: (values: PinCreationFormValues) => void
  pinCreationValues: PinCreationFormValues
  onPinCreationChange: (values: PinCreationFormValues) => void
  onPinCreationHostMountChange?: (mounted: boolean) => void
  isCreatingPin?: boolean
  /**
   * A symbol was chosen in a comment box GD&T picker — selects it and arms the
   * page's GD&T placement tool. Presence enables the pickers in both surfaces.
   */
  onGdtSymbolChosen?: (key: GdtSymbolKey) => void
  /** Cancel an armed GD&T placement (banner X): clears the draft + returns to cursor. */
  onCancelGdtPlacement?: () => void

  // DFM items & selection
  visibleItems: DfmItem[]
  selectedItem: string | null
  selectedDfm: DfmItem | null
  setSelectedItem: (id: string | null) => void
  canUpdateDfmItemGeometry?: (item: DfmItem) => boolean
  onUpdateDfmItemGeometry?: (item: DfmItem, labelOffset: LabelOffset) => Promise<void> | void
  canEditItemTitle?: (item: DfmItem) => boolean

  // Anchor reposition (move the part-touching end). When set, the matching pin
  // renders as a dimmed/dashed ghost, all markers go click-through, and the next
  // click on the drawing relocates that pin's anchor.
  repositioningItemId?: string | null
  onCancelReposition?: () => void
  /** Whether the selected pin's anchor may be moved (drives the popover button). */
  canRepositionSelected?: boolean
  repositionDisabledReason?: string
  /** Begin repositioning the selected pin's anchor. */
  onStartReposition?: () => void

  // Status actions
  projectId: string | undefined
  updateItemStatus: { mutateAsync: (args: { itemId: string; projectId: string; status: 'open' | 'resolved' }) => Promise<unknown>; isPending: boolean }
  addDfmComment: { mutateAsync: (args: { threadId: string; projectId: string; body: string; messageType?: import('@/types').ThreadMessageType }) => Promise<unknown>; isPending: boolean }
  handleDeleteDfmItem: (itemId: string) => void
  canDeleteDfmItem: (item: DfmItem) => boolean
  getDeleteDfmItemDisabledReason?: (item: DfmItem) => string | undefined
  onDismissPendingPin?: (tempId: string) => void

  // Mark up tool
  markupActive: boolean
  markupMode: MarkupMode
  markupColor: MarkupColor
  markupStrokeWidth: number
  /** The Text tool's size for the next box (Jimmy, 18 Sep 2026, D25-1). */
  markupTextFontSize?: number
  /** Replace or remove one placed text box; absent means text is read-only. */
  onMarkupTextEdit?: (target: MarkupTextTarget, next: Stroke | null) => void
  markupStrokes: Stroke[]
  onMarkupStrokesChange: (strokes: Stroke[]) => void
  onMarkupErase: (batch: MarkupEraseBatch) => void
  savedMarkups: SavedMarkupDraft[]
  /** The visit's hide-all-markup flag: saved markup renders not at all. */
  markupHidden?: boolean
  selectedMarkup: (SavedMarkupDraft & { center: { x: number; y: number } }) | null
  onMarkupClick: (id: string) => void
  onCloseMarkup: () => void
  onDeleteMarkup: (id: string) => void
  canDeleteSelectedMarkup?: boolean
  deleteSelectedMarkupDisabledReason?: string

  // GD&T tool
  gdtActive: boolean
  gdtSelectedSymbol: GdtSymbolKey | null
  gdtDraftPosition: { x: number; y: number } | null
  onCancelGdtDraft: () => void
  onSaveGdt: (payload: GdtPayload) => void
  isSavingGdt: boolean
  readOnly?: boolean
  readOnlyMessage?: string
}

const NO_PINS: readonly DrawingRenderPin[] = []

export function DrawingCanvas({
  drawingRef,
  gestureContainerRef,
  zoom,
  pan,
  showAsPdf,
  showAsCad,
  activeFileName,
  resolvedDrawingUrl,
  pdfNumPages,
  setPdfNumPages,
  fileVersionId,
  presenceFileId,
  onViewChange,
  fitViewRef,
  deferInitialFit,
  focusedIssueId,
  onIssuePinSelect,
  issuePins,
  issueViewport,
  issuePlacement,
  isPlacingPin,
  activeTool = 'select',
  newPinPosition,
  handleDrawingClick,
  handleCancelPlacement,
  handleCreateDfmItem,
  pinCreationValues,
  onPinCreationChange,
  onPinCreationHostMountChange,
  isCreatingPin = false,
  onGdtSymbolChosen,
  onCancelGdtPlacement,
  visibleItems,
  selectedItem,
  selectedDfm,
  setSelectedItem,
  canUpdateDfmItemGeometry,
  onUpdateDfmItemGeometry,
  canEditItemTitle,
  repositioningItemId = null,
  onCancelReposition,
  canRepositionSelected = false,
  repositionDisabledReason,
  onStartReposition,
  projectId,
  updateItemStatus,
  addDfmComment,
  handleDeleteDfmItem,
  canDeleteDfmItem,
  getDeleteDfmItemDisabledReason,
  onDismissPendingPin,
  markupActive,
  markupMode,
  markupColor,
  markupStrokeWidth,
  markupTextFontSize,
  onMarkupTextEdit,
  markupStrokes,
  onMarkupStrokesChange,
  onMarkupErase,
  savedMarkups,
  markupHidden = false,
  selectedMarkup,
  onMarkupClick,
  onCloseMarkup,
  onDeleteMarkup,
  canDeleteSelectedMarkup = false,
  deleteSelectedMarkupDisabledReason,
  gdtActive,
  gdtSelectedSymbol,
  gdtDraftPosition,
  onCancelGdtDraft,
  onSaveGdt,
  isSavingGdt,
  readOnly = false,
  readOnlyMessage,
}: DrawingCanvasProps) {
  const markupDeleteDisabledReason = getMarkupDeleteDisabledReason(
    readOnly,
    readOnlyMessage,
    canDeleteSelectedMarkup,
    deleteSelectedMarkupDisabledReason,
  )
  const [liveLabelOffsets, setLiveLabelOffsets] = React.useState<Record<string, LabelOffset>>({})
  const getItemLabelOffset = React.useCallback((item: DfmItem): LabelOffset => {
    return liveLabelOffsets[item.id] ?? getDfmItemLabelOffset(item)
  }, [liveLabelOffsets])
  const handleLabelOffsetChange = React.useCallback((itemId: string, offset: LabelOffset) => {
    setLiveLabelOffsets((current) => ({ ...current, [itemId]: offset }))
  }, [])
  const handleLabelOffsetCommit = React.useCallback((item: DfmItem, offset: LabelOffset) => {
    setLiveLabelOffsets((current) => ({ ...current, [item.id]: offset }))
    const clearLiveOffset = () => {
      setLiveLabelOffsets((current) => {
        // Only clear our own offset - a newer drag may have replaced it, and an
        // older settling mutation must not drop the newer optimistic value.
        if (current[item.id] !== offset) return current
        const next = { ...current }
        delete next[item.id]
        return next
      })
    }
    const result = onUpdateDfmItemGeometry?.(item, offset)
    if (result && typeof result.then === 'function') {
      result.then(clearLiveOffset).catch(clearLiveOffset)
    } else {
      // Sync / no-op path: clear immediately so the override never gets stuck.
      clearLiveOffset()
    }
  }, [onUpdateDfmItemGeometry])
  const viewportScopeMatchesFile = Boolean(issueViewport && fileVersionId === issueViewport.scope.fileVersionId)
  const issuePlacementPort = issueViewport && hasViewerIssuePlacementCapability(issueViewport)
    ? issueViewport
    : null
  const issueMovementPort = issueViewport && hasViewerIssueMovementCapability(issueViewport)
    ? issueViewport
    : null
  const malformedSimultaneousIntent = Boolean(
    issueMovementPort?.placement && issueMovementPort.movement,
  )
  const viewportPlacement = issuePlacementPort && viewportScopeMatchesFile && !malformedSimultaneousIntent
    ? issuePlacementPort.placement
    : null
  const movementTarget = issueMovementPort && viewportScopeMatchesFile
    && issueMovementPort.placement === null
    && issueMovementPort.movement
    && issueMovementPort.selectedIssueId === issueMovementPort.movement.issueId
    ? issueMovementPort.pins.find((pin) => (
      pin.issueId === issueMovementPort.movement?.issueId
      && pin.annotationId === issueMovementPort.movement.annotationId
      && pin.geometry.fileVersionId === issueMovementPort.scope.fileVersionId
      && isDrawingPinGeometry(pin.geometry)
      && Number.isSafeInteger(pin.geometry.page) && pin.geometry.page > 0
      && Number.isFinite(pin.geometry.xPercent) && pin.geometry.xPercent >= 0 && pin.geometry.xPercent <= 100
      && Number.isFinite(pin.geometry.yPercent) && pin.geometry.yPercent >= 0 && pin.geometry.yPercent <= 100
      && (!pin.labelOffset || finiteLabelOffset(pin.labelOffset))
      && (!pin.geometry.labelOffset || finiteLabelOffset(pin.geometry.labelOffset))
    )) ?? null
    : null
  const viewportMovement = movementTarget ? issueMovementPort?.movement ?? null : null
  // The Issue pin (R325): while the placement is armed the surface takes the
  // click, and the sheets are measured so pins drawn on a sheet's percent
  // land in the surface's. A capable unified port is primary; the old prop is
  // retained byte-for-byte for project-file and review callers.
  const placingIssuePin = Boolean(viewportPlacement || issuePlacement)
  const capturedPinSelectionRef = React.useRef<CapturedViewerPinSelection | null | undefined>(undefined)
  const capturedPlacementActionRef = React.useRef<CapturedViewerPlacementAction | null | undefined>(undefined)
  const capturedMovementActionRef = React.useRef<CapturedViewerMovementAction | null | undefined>(undefined)
  // Each invalid placement click replays the toast's miss flash.
  const [placementMissCount, setPlacementMissCount] = React.useState(0)
  // A viewer placement's cursor: a pin over a sheet, not-allowed off it, from
  // the same page bounds a click is judged by. Each placement starts off it.
  const [pointerOnPage, setPointerOnPage] = React.useState(false)
  const [pointerOnPageArmed, setPointerOnPageArmed] = React.useState(Boolean(viewportPlacement))
  if (pointerOnPageArmed !== Boolean(viewportPlacement)) {
    setPointerOnPageArmed(Boolean(viewportPlacement))
    setPointerOnPage(false)
  }
  const [liveIssueLabelOffset, setLiveIssueLabelOffset] = React.useState<{
    key: string
    annotationId: string
    offset: LabelOffset
  } | null>(null)
  const currentPlacementAction = React.useCallback((): CapturedViewerPlacementAction | null => {
    if (!issuePlacementPort || !viewportPlacement) return null
    return {
      scope: { ...issuePlacementPort.scope },
      issueId: viewportPlacement.issueId,
      onValidHit: issuePlacementPort.onValidHit,
      onInvalidHit: issuePlacementPort.onInvalidHit,
      onCancelPlacement: issuePlacementPort.onCancelPlacement,
    }
  }, [issuePlacementPort, viewportPlacement])
  const capturePlacementAction = React.useCallback(() => {
    capturedPlacementActionRef.current = currentPlacementAction()
  }, [currentPlacementAction])
  const consumePlacementAction = React.useCallback(() => {
    const captured = capturedPlacementActionRef.current === undefined
      ? currentPlacementAction()
      : capturedPlacementActionRef.current
    capturedPlacementActionRef.current = undefined
    return captured
  }, [currentPlacementAction])
  const currentMovementAction = React.useCallback((pageBox?: CapturedViewerMovementAction['pageBox']): CapturedViewerMovementAction | null => {
    if (!issueMovementPort || !viewportMovement || !movementTarget) return null
    const labelOffset = movementTarget.labelOffset ?? movementTarget.geometry.labelOffset
    const key = JSON.stringify({
      scope: issueMovementPort.scope,
      movement: viewportMovement,
      issueUpdatedAt: movementTarget.issueUpdatedAt,
      geometry: movementTarget.geometry,
      labelOffset,
    })
    return {
      key,
      scope: { ...issueMovementPort.scope },
      issueId: viewportMovement.issueId,
      annotationId: viewportMovement.annotationId,
      kind: viewportMovement.kind,
      phase: viewportMovement.phase,
      geometry: movementTarget.geometry,
      ...(labelOffset ? { labelOffset } : {}),
      ...(pageBox ? { pageBox: { ...pageBox } } : {}),
      onMarkerCommit: issueMovementPort.onMarkerCommit,
      onAnchorCommit: issueMovementPort.onAnchorCommit,
      onInvalidHit: issueMovementPort.onInvalidHit,
      onCancelMove: issueMovementPort.onCancelMove,
    }
  }, [issueMovementPort, movementTarget, viewportMovement])
  const captureMovementAction = React.useCallback((pageBox?: CapturedViewerMovementAction['pageBox']) => {
    capturedMovementActionRef.current = currentMovementAction(pageBox)
  }, [currentMovementAction])
  const consumeMovementAction = React.useCallback(() => {
    const captured = capturedMovementActionRef.current === undefined
      ? currentMovementAction()
      : capturedMovementActionRef.current
    capturedMovementActionRef.current = undefined
    return captured
  }, [currentMovementAction])
  const capturePinSelection = React.useCallback((issueId: string, annotationId: string) => {
    if (!issuePlacementPort) {
      capturedPinSelectionRef.current = null
      return
    }
    capturedPinSelectionRef.current = {
      annotationId,
      event: { ...issuePlacementPort.scope, issueId, annotationId },
      emit: issuePlacementPort.onSelectPin,
    }
  }, [issuePlacementPort])
  const emitPinSelection = React.useCallback((issueId: string, annotationId: string) => {
    const current = issuePlacementPort ? {
      annotationId,
      event: { ...issuePlacementPort.scope, issueId, annotationId },
      emit: issuePlacementPort.onSelectPin,
    } satisfies CapturedViewerPinSelection : null
    const captured = capturedPinSelectionRef.current === undefined
      ? current
      : capturedPinSelectionRef.current?.annotationId === annotationId
        ? capturedPinSelectionRef.current
        : null
    capturedPinSelectionRef.current = undefined
    capturedPlacementActionRef.current = undefined
    capturedMovementActionRef.current = undefined
    captured?.emit(captured.event)
  }, [issuePlacementPort])
  const pins: readonly DrawingRenderPin[] = issueViewport
    ? (viewportScopeMatchesFile ? issueViewport.pins.flatMap((pin) => {
      if (!isDrawingPinGeometry(pin.geometry)
        || pin.geometry.fileVersionId !== issueViewport.scope.fileVersionId
        || !pin.severity
        || !Number.isSafeInteger(pin.geometry.page) || pin.geometry.page < 1
        || !Number.isFinite(pin.geometry.xPercent) || pin.geometry.xPercent < 0 || pin.geometry.xPercent > 100
        || !Number.isFinite(pin.geometry.yPercent) || pin.geometry.yPercent < 0 || pin.geometry.yPercent > 100) return []
      return [{
        id: pin.annotationId,
        issueId: pin.issueId,
        title: pin.title,
        severity: pin.severity,
        page: pin.geometry.page,
        xPercent: pin.geometry.xPercent,
        yPercent: pin.geometry.yPercent,
        ...(pin.labelOffset ?? pin.geometry.labelOffset
          ? { labelOffset: pin.labelOffset ?? pin.geometry.labelOffset }
          : {}),
        issueUpdatedAt: pin.issueUpdatedAt,
      }]
    }) : NO_PINS)
    : issuePins ?? NO_PINS
  const pageScopeKey = issueViewport ? JSON.stringify(issueViewport.scope) : undefined
  const pageResourceKey = `${fileVersionId ?? ''}:${resolvedDrawingUrl.trim()}:${pageScopeKey ?? ''}`
  const [measuredPage, setMeasuredPage] = React.useState<{ key: string; page: number | null } | null>(null)
  const onCurrentPageChange = React.useCallback((page: number | null) => {
    setMeasuredPage((previous) => previous?.key === pageResourceKey && previous.page === page
      ? previous : { key: pageResourceKey, page })
  }, [pageResourceKey])
  const currentPage = measuredPage?.key === pageResourceKey ? measuredPage.page : null
  // Live presence (add-live-presence): this drawing's sheet and pointer go to the project room, and the others'
  // cursors on the same file version come back. Null outside the workspace's presence provider.
  const drawingPresence = useDrawingPresence({ fileId: presenceFileId, fileVersionId, page: currentPage })
  const request = issueViewport?.focusRequest
  const focusRequest: PdfSheetFocusRequest | null = viewportScopeMatchesFile && request
    && request.contextKey === issueViewport.scope.contextKey
    && request.operationEpoch === issueViewport.scope.operationEpoch
    && request.fileVersionId === issueViewport.scope.fileVersionId
    && request.issueId === issueViewport.selectedIssueId
    && isDrawingPinGeometry(request.geometry)
    && request.geometry.fileVersionId === issueViewport.scope.fileVersionId
    ? {
      fileIdentity: request.fileVersionId,
      scopeKey: JSON.stringify(issueViewport.scope),
      requestId: request.requestId,
      page: request.geometry.page,
      xPercent: request.geometry.xPercent,
      yPercent: request.geometry.yPercent,
    } : null
  const visiblePins = issueViewport ? (currentPage === null ? NO_PINS : pins.filter((pin) => pin.page === currentPage)) : pins
  const pageBoxFor = useDrawingPageBoxes(
    drawingRef, showAsPdf ? pdfNumPages : 1, pins.length > 0 || placingIssuePin || Boolean(drawingPresence?.hasCursors),
    Boolean((issueViewport || drawingPresence) && !showAsPdf && !showAsCad), pageResourceKey,
  )
  const viewportHeldDrawing = viewportPlacement?.held
    && isDrawingPinGeometry(viewportPlacement.held)
    && viewportPlacement.held.fileVersionId === issueViewport?.scope.fileVersionId
    ? viewportPlacement.held
    : null
  const heldDrawing = viewportPlacement ? viewportHeldDrawing : issuePlacement?.held ?? null
  const heldSeverity = viewportPlacement ? viewportPlacement.severity : issuePlacement?.heldSeverity
  const heldPageBox = heldDrawing && (!issueViewport || heldDrawing.page === currentPage)
    ? pageBoxFor?.(heldDrawing.page) : null
  const heldPlace = heldDrawing && heldPageBox
    ? drawingPlaceOnSurface(heldDrawing, () => heldPageBox) : null
  const movementAction = currentMovementAction()
  const readyAnchorMovement = movementAction?.phase === 'ready' && movementAction.kind === 'anchor'
    ? movementAction : null
  const movementDragKey = movementAction?.key ?? 'viewer-issue-movement-idle'
  const isSelectMode = activeTool === 'select' || activeTool === 'cursor'
  const selectedDfmLabelOffset = selectedDfm ? visibleLabelOffset(getItemLabelOffset(selectedDfm)) : ZERO_LABEL_OFFSET

  // Selected-item popover positioning.
  // The markers live inside the zoom-scaled drawing, but the popover is rendered
  // in screen space (outside the transform) so it keeps a constant size and a
  // constant gap to the pin at any zoom - mirroring the 3D viewer. We project the
  // selected pin's drawing-% position into root-% screen coords and recompute on
  // every zoom/pan/scroll/resize.
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const selectedMarkerRef = React.useRef<HTMLDivElement | null>(null)
  const [selectedPinScreen, setSelectedPinScreen] = React.useState<SelectedPinScreen | null>(null)
  const selectedPinX = selectedDfm ? selectedDfm.pinX + selectedDfmLabelOffset.x : null
  const selectedPinY = selectedDfm ? selectedDfm.pinY + selectedDfmLabelOffset.y : null
  React.useLayoutEffect(() => {
    if (selectedPinX === null || selectedPinY === null || isPlacingPin) {
      setSelectedPinScreen((current) => current === null ? current : null)
      return
    }
    const root = rootRef.current
    const drawing = drawingRef.current
    if (!root || !drawing) return
    const compute = () => {
      const rootRect = root.getBoundingClientRect()
      const rect = drawing.getBoundingClientRect()
      if (!rootRect.width || !rootRect.height || !rect.width || !rect.height) return
      // Center: project the marker's drawing-% position into root-% screen space.
      const screenX = rect.left - rootRect.left + (selectedPinX / 100) * rect.width
      const screenY = rect.top - rootRect.top + (selectedPinY / 100) * rect.height
      // Half-extents: measure the actual marker box so the popover can sit clear
      // of it and point at its nearest edge (matters for wide GD&T frames).
      const markerRect = selectedMarkerRef.current?.getBoundingClientRect()
      const next = {
        x: (screenX / rootRect.width) * 100,
        y: (screenY / rootRect.height) * 100,
        halfWidthPx: markerRect ? markerRect.width / 2 : 0,
        halfHeightPx: markerRect ? markerRect.height / 2 : 0,
      }
      setSelectedPinScreen((current) => sameSelectedPinScreen(current, next) ? current : next)
    }
    let scheduledFrame: number | null = null
    const scheduleCompute = () => {
      if (scheduledFrame !== null) window.cancelAnimationFrame(scheduledFrame)
      scheduledFrame = window.requestAnimationFrame(() => {
        scheduledFrame = null
        compute()
      })
    }
    compute()
    window.addEventListener('resize', scheduleCompute)
    // Capture descendant scrolls (the gesture container uses overflow-auto).
    root.addEventListener('scroll', scheduleCompute, true)
    const observer = new ResizeObserver(scheduleCompute)
    observer.observe(drawing)
    observer.observe(root)
    return () => {
      window.removeEventListener('resize', scheduleCompute)
      root.removeEventListener('scroll', scheduleCompute, true)
      if (scheduledFrame !== null) window.cancelAnimationFrame(scheduledFrame)
      observer.disconnect()
    }
  }, [selectedPinX, selectedPinY, zoom, pan.x, pan.y, isPlacingPin, drawingRef])

  // One surface owns one comment-box slot. Each feature contributes a candidate,
  // but this arbiter alone decides which popover may mount. The development
  // assertion reports conflicting state at its source instead of relying on
  // every click door to remember every other feature's local state.
  const commentPopoverCandidates = [
    gdtDraftPosition && 'gdt-draft',
    newPinPosition && 'pin-composer',
    selectedDfm && selectedPinScreen && !isPlacingPin && !repositioningItemId && 'dfm-item',
    selectedMarkup && !markupActive && 'standalone-markup',
  ].filter((candidate): candidate is string => !!candidate)
  const activeCommentPopover = commentPopoverCandidates[0] ?? null
  const commentPopoverConflict = commentPopoverCandidates.length > 1
    ? commentPopoverCandidates.join(', ')
    : null

  React.useEffect(() => {
    if (import.meta.env.DEV && commentPopoverConflict) {
      console.error(
        `[workspace invariant] Multiple comment popovers requested on the 2D surface: ${commentPopoverConflict}.`,
      )
    }
  }, [commentPopoverConflict])

  return (
    <div
      ref={rootRef}
      className={cn(
        'relative flex-1 overflow-hidden bg-[var(--k-bg-surface)]',
        viewportPlacement && cn(
          'viewer-issue-placement-cursor',
          pointerOnPage ? 'viewer-issue-placement-cursor--pin' : 'viewer-issue-placement-cursor--blocked',
        ),
      )}
      onPointerMove={viewportPlacement || drawingPresence ? (event) => {
        // Measure the pointer only when someone needs it: the placement cursor, or a peer on this drawing.
        const sharing = Boolean(drawingPresence?.wantsPointer())
        if (!viewportPlacement && !sharing) return
        const drawing = drawingRef.current
        const place = drawing
          && event.target instanceof Node
          && drawing.contains(event.target)
          ? drawingPlaceFromClick(drawing, event)
          : null
        if (viewportPlacement) setPointerOnPage(Boolean(place))
        if (sharing) drawingPresence?.onPointer(place)
      } : undefined}
      onPointerLeave={viewportPlacement || drawingPresence ? () => {
        if (viewportPlacement) setPointerOnPage(false)
        drawingPresence?.onPointer(null)
      } : undefined}
      onPointerDownCapture={(event) => {
        if (event.button === 0) {
          capturePlacementAction()
          captureMovementAction()
        }
      }}
    >
      {/* Add Markup bar (when placing pin) */}
      {isPlacingPin && !newPinPosition && (
        <div className="absolute left-0 right-0 top-0 z-20">
          <PlacementBanner message="Click the drawing to place a comment" onCancel={handleCancelPlacement} />
        </div>
      )}

      {/* The Issue pin's placement (R325): the drawing's own toast, kept
          outside the branches below so it can lift and fade out when it ends. */}
      <ViewerIssuePlacementPresence
        placement={viewportPlacement}
        invalidHitCount={placementMissCount}
        onActionStart={capturePlacementAction}
        onCancel={() => {
          const action = consumePlacementAction()
          if (!action) return
          action.onCancelPlacement({ ...action.scope, issueId: action.issueId, annotationId: null })
        }}
      />
      {viewportPlacement ? null : viewportMovement ? (
        <div
          className="absolute left-0 right-0 top-0 z-20"
          onKeyDownCapture={(event) => {
            if (event.key === 'Enter' || event.key === ' ') captureMovementAction()
          }}
        >
          <PlacementBanner
            icon={Move}
            cancelLabel="Stop moving"
            message={viewportMovement.instruction}
            onCancel={() => {
              const action = consumeMovementAction()
              if (!action) return
              setLiveIssueLabelOffset(null)
              action.onCancelMove({
                ...action.scope,
                issueId: action.issueId,
                annotationId: action.annotationId,
              })
            }}
          />
          {viewportMovement.invalidHitMessage ? (
            <div
              className="border-b border-[var(--k-border-default)] bg-[var(--k-bg-raised)] px-4 py-1 text-center text-xs text-[var(--k-text-secondary)]"
              role="status"
            >
              {viewportMovement.invalidHitMessage}
            </div>
          ) : null}
        </div>
      ) : issuePlacement ? (
        <div className="absolute left-0 right-0 top-0 z-20">
          {/* One Cancel on screen (review, smoothness 2, 6). */}
          <PlacementBanner
            cancelLabel="Stop placing"
            message={issuePlacement.held
              ? 'Click the drawing again to move the pin'
              : 'Click the drawing to place the issue pin'}
            {...(issuePlacement.held ? {} : { onCancel: issuePlacement.onCancel })}
          />
        </div>
      ) : null}

      {/* GD&T placement bar - a symbol was picked in a comment box, next click places the frame */}
      {gdtActive && gdtSelectedSymbol && !gdtDraftPosition && (
        <div className="absolute left-0 right-0 top-0 z-20">
          <PlacementBanner
            message="Click the drawing to place the GD&T frame"
            onCancel={onCancelGdtPlacement ?? onCancelGdtDraft}
          />
        </div>
      )}

      {/* Reposition bar (moving an existing pin's anchor) */}
      {repositioningItemId && (
        <div className="absolute left-0 right-0 top-0 z-20">
          <PlacementBanner
            icon={Move}
            message="Drag the drawing, then click anywhere to reposition the pin"
            onCancel={onCancelReposition ?? (() => undefined)}
          />
        </div>
      )}

      <Canvas2dHost
        gestureContainerRef={gestureContainerRef}
        drawingRef={drawingRef}
        zoom={zoom}
        pan={pan}
        showAsPdf={showAsPdf}
        showAsCad={showAsCad}
        activeFileName={activeFileName}
        resolvedDrawingUrl={resolvedDrawingUrl}
        pdfNumPages={pdfNumPages}
        setPdfNumPages={setPdfNumPages}
        fileVersionId={fileVersionId}
        onViewChange={onViewChange}
        fitViewRef={fitViewRef}
        deferInitialFit={deferInitialFit}
        onCurrentPageChange={issueViewport || presenceFileId ? onCurrentPageChange : undefined}
        focusRequest={showAsPdf ? focusRequest : null}
        pageScopeKey={pageScopeKey}
        crosshair={
          (isPlacingPin && !newPinPosition) ||
          placingIssuePin ||
          !!readyAnchorMovement ||
          !!repositioningItemId ||
          (gdtActive && !!gdtSelectedSymbol && !gdtDraftPosition)
        }
        // While the markup tool owns the surface, pen strokes must not fall
        // through to the dfm click handler — its idle-branch deselect would
        // close the popover that now hosts the markup controls mid-session.
        onSurfaceClick={(event) => {
          const movementActionAtStart = consumeMovementAction()
          if (movementActionAtStart?.phase === 'ready' && movementActionAtStart.kind === 'anchor') {
            const place = drawingRef.current && drawingPlaceFromClick(drawingRef.current, event)
            if (!place) {
              movementActionAtStart.onInvalidHit({
                ...movementActionAtStart.scope,
                issueId: movementActionAtStart.issueId,
                annotationId: movementActionAtStart.annotationId,
              })
              return
            }
            const existing = movementActionAtStart.geometry
            if (!isDrawingPinGeometry(existing)) return
            movementActionAtStart.onAnchorCommit({
              ...movementActionAtStart.scope,
              issueId: movementActionAtStart.issueId,
              annotationId: movementActionAtStart.annotationId,
              geometry: {
                ...existing,
                fileVersionId: movementActionAtStart.scope.fileVersionId,
                page: place.page,
                xPercent: place.xPercent,
                yPercent: place.yPercent,
                ...(movementActionAtStart.labelOffset
                  ? { labelOffset: movementActionAtStart.labelOffset }
                  : {}),
              },
            })
            return
          }
          const viewportAction = consumePlacementAction()
          if (viewportAction) {
            // The pointer-down snapshot remains authoritative if the host
            // rerenders before click. FE2 receives and rejects stale scope.
            const place = drawingRef.current && drawingPlaceFromClick(drawingRef.current, event)
            if (!place) {
              viewportAction.onInvalidHit({
                ...viewportAction.scope,
                issueId: viewportAction.issueId,
                annotationId: null,
              })
              setPlacementMissCount((count) => count + 1)
              return
            }
            viewportAction.onValidHit({
              ...viewportAction.scope,
              issueId: viewportAction.issueId,
              annotationId: null,
              geometry: { fileVersionId: viewportAction.scope.fileVersionId, ...place },
            })
            return
          }
          if (issuePlacement) {
            // The Issue pin owns the surface while it is being placed: the
            // click puts it down, and another click moves it. A click on no
            // sheet names no place, so the placement waits for the next one.
            const place = drawingRef.current && drawingPlaceFromClick(drawingRef.current, event)
            if (place) issuePlacement.onPlace(place)
            return
          }
          if (!markupActive) handleDrawingClick(event)
        }}
        onViewportMarginClick={() => {
          const movementActionAtStart = consumeMovementAction()
          if (movementActionAtStart?.phase === 'ready' && movementActionAtStart.kind === 'anchor') {
            movementActionAtStart.onInvalidHit({
              ...movementActionAtStart.scope,
              issueId: movementActionAtStart.issueId,
              annotationId: movementActionAtStart.annotationId,
            })
            return
          }
          const viewportAction = consumePlacementAction()
          if (!viewportAction) return
          viewportAction.onInvalidHit({
            ...viewportAction.scope,
            issueId: viewportAction.issueId,
            annotationId: null,
          })
          setPlacementMissCount((count) => count + 1)
        }}
      >
          {/* Pin annotations on drawing. While repositioning, the whole layer goes
              click-through so the next click lands on the drawing surface (which
              relocates the anchor) instead of selecting a marker. */}
          <div className={cn(repositioningItemId && 'pointer-events-none')}>
          {visibleItems.map((item) => {
            const isSelected = selectedItem === item.id
            const isRepositioningThis = repositioningItemId === item.id
            // Require a persistence callback too: never allow a local move that
            // has no commit path (it could never be saved). Suppressed while a
            // reposition is in progress.
            const canDrag = isSelectMode && !isPlacingPin && !readOnly && !repositioningItemId && !!onUpdateDfmItemGeometry && !!canUpdateDfmItemGeometry?.(item)
            const labelOffset = getItemLabelOffset(item)
            // Shared marker behaviour for both GD&T callouts and DFM balloons.
            const handleMarkerClick = (e: React.MouseEvent) => {
              if (!isSelectMode || isPlacingPin) return
              e.stopPropagation()
              if (isSelected) return
              setSelectedItem(item.id)
            }
            const handleOffsetChange = (offset: LabelOffset) => handleLabelOffsetChange(item.id, offset)
            const handleOffsetCommit = (offset: LabelOffset) => handleLabelOffsetCommit(item, offset)

            if (item.shape === 'gdt' && item.geometry) {
              const payload = item.geometry as unknown as GdtPayload
              return (
                <GdtCallout
                  key={item.id}
                  anchorX={item.pinX}
                  anchorY={item.pinY}
                  labelOffset={labelOffset}
                  payload={payload}
                  selected={isSelected}
                  zoom={zoom}
                  containerRef={drawingRef}
                  draggable={canDrag}
                  onLabelOffsetChange={handleOffsetChange}
                  onLabelOffsetCommit={handleOffsetCommit}
                  onClick={handleMarkerClick}
                  markerRef={isSelected ? selectedMarkerRef : undefined}
                />
              )
            }

            return (
              <LeaderedMarker
                key={item.id}
                anchorX={item.pinX}
                anchorY={item.pinY}
                labelOffset={labelOffset}
                draggable={canDrag}
                containerRef={drawingRef}
                zoom={zoom}
                color={item._pendingStatus === 'failed' ? '#9CA3AF' : priorityColor[item.priority]}
                onLabelOffsetChange={handleOffsetChange}
                onLabelOffsetCommit={handleOffsetCommit}
                onClick={handleMarkerClick}
                markerRef={isSelected ? selectedMarkerRef : undefined}
              >
                <div
                  className={cn(
                    'flex h-[22px] w-[22px] items-center justify-center rounded-full text-[10px] font-bold text-white transition-all duration-150 hover:scale-110',
                    item._pendingStatus === 'saving' && 'animate-pulse',
                    item._pendingStatus === 'failed' && 'ring-2 ring-red-400 ring-offset-1',
                    isRepositioningThis && 'border-2 border-dashed border-white',
                  )}
                  style={{
                    backgroundColor: item._pendingStatus === 'failed'
                      ? '#9CA3AF'
                      : priorityColor[item.priority],
                    opacity: isRepositioningThis ? 0.4 : item._pendingStatus === 'saving' ? 0.7 : 1,
                    ...(isSelected && !item._pendingStatus && !isRepositioningThis && { boxShadow: `0 0 0 3px ${priorityColor[item.priority]}40` }),
                  }}
                >
                  {item._pendingStatus === 'saving' ? (
                    <span className="h-3 w-3 animate-spin rounded-full border border-white/40 border-t-white" />
                  ) : item._pendingStatus === 'failed' ? (
                    '!'
                  ) : (
                    item.pinNumber
                  )}
                </div>
              </LeaderedMarker>
            )
          })}
          </div>

          {/* Markup overlay (freehand redlining) - always visible, interactive only in Mark up tool */}
          <MarkupOverlay
            isActive={markupActive}
            mode={markupMode}
            color={markupColor}
            strokeWidth={markupStrokeWidth}
            textFontSize={markupTextFontSize}
            onTextEdit={onMarkupTextEdit}
            currentStrokes={markupStrokes}
            onStrokesChange={onMarkupStrokesChange}
            onErase={onMarkupErase}
            savedMarkups={savedMarkups}
            markupHidden={markupHidden}
            onMarkupClick={onMarkupClick}
            highlightedMarkupId={selectedMarkup?.id ?? null}
          />

          {/* Live presence: the others' cursors on this file version, each on its own sheet. */}
          {drawingPresence?.hasCursors && pageBoxFor && fileVersionId ? (
            <RemoteDrawingCursors
              fileVersionId={fileVersionId}
              zoom={zoom}
              placeOnSurface={(page, xPercent, yPercent) => {
                const box = pageBoxFor(page)
                return box ? drawingPlaceOnSurface({ page, xPercent, yPercent }, () => box) : null
              }}
            />
          ) : null}

          {/* The Issue pins this drawing carries (R325): the projection's
              pin alone, by its severity, and the one being placed as the
              viewer's own draft pin. */}
          {pageBoxFor && visiblePins.map((pin) => {
            const pageBox = pageBoxFor(pin.page)
            if (!pageBox) return null
            const place = drawingPlaceOnSurface(pin, () => pageBox)
            const savedPageOffset = finiteLabelOffset(pin.labelOffset) ? pin.labelOffset : ZERO_LABEL_OFFSET
            const savedSurfaceOffset = drawingLabelOffsetOnSurface(savedPageOffset, pageBox)
            const markerMovementReady = movementAction?.phase === 'ready'
              && movementAction.kind === 'marker'
              && movementAction.issueId === pin.issueId
              && movementAction.annotationId === pin.id
            const labelOffset = markerMovementReady
              && liveIssueLabelOffset?.key === movementDragKey
              && liveIssueLabelOffset.annotationId === pin.id
              ? liveIssueLabelOffset.offset
              : savedSurfaceOffset
            // The issue the door opened wears the marker's own ring.
            const focused = (issueViewport ? issueViewport.selectedIssueId : focusedIssueId) === pin.issueId
            return (
              <LeaderedMarker
                key={pin.id}
                anchorX={place.x}
                anchorY={place.y}
                labelOffset={labelOffset}
                draggable={markerMovementReady}
                dragKey={markerMovementReady ? movementDragKey : undefined}
                color={severityPinColor[pin.severity]}
                containerRef={drawingRef}
                onLabelDragStart={markerMovementReady ? () => {
                  captureMovementAction(pageBox)
                } : undefined}
                onLabelOffsetChange={markerMovementReady ? (offset) => {
                  if (!finiteLabelOffset(offset)) return
                  setLiveIssueLabelOffset({ key: movementDragKey, annotationId: pin.id, offset })
                } : undefined}
                onLabelOffsetCommit={markerMovementReady ? (offset) => {
                  const action = consumeMovementAction()
                  setLiveIssueLabelOffset(null)
                  capturedPinSelectionRef.current = undefined
                  if (!action || action.phase !== 'ready' || action.kind !== 'marker'
                    || action.issueId !== pin.issueId || action.annotationId !== pin.id
                    || !action.pageBox) return
                  const pageOffset = drawingLabelOffsetOnPage(offset, action.pageBox)
                  if (!pageOffset) return
                  action.onMarkerCommit({
                    ...action.scope,
                    issueId: action.issueId,
                    annotationId: action.annotationId,
                    labelOffset: pageOffset,
                  })
                } : undefined}
                onLabelDragCancel={markerMovementReady ? () => {
                  const captured = capturedMovementActionRef.current
                  if (captured?.key === movementDragKey) capturedMovementActionRef.current = undefined
                  capturedPinSelectionRef.current = undefined
                  setLiveIssueLabelOffset((current) => current?.key === movementDragKey ? null : current)
                } : undefined}
                onClick={issuePlacementPort ? (event) => {
                  event.stopPropagation()
                  emitPinSelection(pin.issueId, pin.id)
                } : onIssuePinSelect ? (event) => {
                  if (!isSelectMode || isPlacingPin) return
                  event.stopPropagation()
                  onIssuePinSelect(pin.issueId)
                } : undefined}
                zoom={zoom}
              >
                <Tooltip>
                  <TooltipTrigger
                    aria-label={`${severityWord[pin.severity]} pin on ${pin.title}`}
                    className="k-mnt-drawing-pin"
                    data-focused={focused ? 'true' : undefined}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        capturePinSelection(pin.issueId, pin.id)
                      }
                    }}
                    onPointerDown={(event) => {
                      if (event.button === 0) capturePinSelection(pin.issueId, pin.id)
                    }}
                    style={{ '--k-drawing-pin': severityPinColor[pin.severity] } as CSSProperties}
                  >
                    <PinGlyph />
                  </TooltipTrigger>
                  <TooltipContent side="top">{pin.title}</TooltipContent>
                </Tooltip>
              </LeaderedMarker>
            )
          })}
          {heldPlace && heldDrawing ? (
            <div
              aria-label={viewportPlacement?.title ? `Temporary pin for ${viewportPlacement.title}` : undefined}
              className="animate-pin-drop-180 k-mnt-drawing-pin k-mnt-drawing-pin--held absolute z-10"
              style={{
                ...(heldSeverity
                  ? { '--k-drawing-pin': severityPinColor[heldSeverity] }
                  : {}),
                left: `${heldPlace.x}%`,
                top: `${heldPlace.y}%`,
                transform: `translate(-50%, -50%) scale(${100 / zoom})`,
                transformOrigin: 'center center',
              } as CSSProperties}
            >
              <PinGlyph />
            </div>
          ) : null}

          {/* New pin being placed */}
          {newPinPosition && (
            <div
              className="animate-pin-drop-180 absolute z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 border-dashed border-white bg-[#6B7280] text-[10px] font-bold text-white shadow-lg"
              style={{
                left: `${newPinPosition.x}%`,
                top: `${newPinPosition.y}%`,
                transform: `translate(-50%, -50%) scale(${100 / zoom})`,
                transformOrigin: 'center center',
              }}
            >
              +
            </div>
          )}

          {/* GD&T placement preview (draft frame + FCF form) - feature-owned overlay */}
          <GdtPlacementOverlay
            selectedSymbol={gdtSelectedSymbol}
            draftPosition={activeCommentPopover === 'gdt-draft' ? gdtDraftPosition : null}
            zoom={zoom}
            containerRef={drawingRef}
            onCancel={onCancelGdtDraft}
            onSave={onSaveGdt}
            isSaving={isSavingGdt}
          />

          {/* New DFM item form (after placing pin) - anchored to the draft pin */}
          {newPinPosition && activeCommentPopover === 'pin-composer' && (
            <CommentPopover
              pinX={newPinPosition.x}
              pinY={newPinPosition.y}
              zoom={zoom}
              width={440}
              onClose={handleCancelPlacement}
              closeDisabled={isCreatingPin}
            >
              <PinCreationForm
                onSubmit={handleCreateDfmItem}
                onCancel={() => { void handleCancelPlacement() }}
                values={pinCreationValues}
                onChange={onPinCreationChange}
                onHostMountChange={onPinCreationHostMountChange}
                defaultPriority="medium"
                isSubmitting={isCreatingPin}
                variant="popover"
                renderGdtPicker={onGdtSymbolChosen && ((close) => (
                  <GdtComposerPicker
                    onCancel={close}
                    onSelect={(key) => {
                      // "I want a GD&T frame instead" — drop the draft comment
                      // pin and arm placement with the chosen symbol.
                      void handleCancelPlacement().then((discarded) => {
                        if (discarded) onGdtSymbolChosen(key)
                      })
                    }}
                  />
                ))}
              />
            </CommentPopover>
          )}

          {/* Markup: selected saved markup popover (delete / info).
              !newPinPosition: never co-mount with the pin-creation composer
              (same at-most-one-comment-box invariant as the selected-item
              popover below). */}
          {selectedMarkup && activeCommentPopover === 'standalone-markup' && (
            <CommentPopover
              pinX={selectedMarkup.center.x}
              pinY={selectedMarkup.center.y}
              zoom={zoom}
              headerLeft={
                <>
                  <span className="h-[7px] w-[7px] rounded-full bg-primary" />
                  <span className="text-xs font-semibold text-foreground">Markup</span>
                </>
              }
              onClose={onCloseMarkup}
            >
              <div className="px-3.5 py-2.5">
                <p className="text-[11px] text-muted-foreground">
                  {selectedMarkup.hasCaption
                    ? 'This markup has a comment in the issue panel.'
                    : 'Visual markup with no comment.'}
                </p>
                <div className="mt-2.5 flex items-center justify-end">
                  <DisabledReasonTooltip reason={markupDeleteDisabledReason}>
                    <button
                      onClick={() => {
                        if (!markupDeleteDisabledReason) onDeleteMarkup(selectedMarkup.id)
                      }}
                      disabled={!!markupDeleteDisabledReason}
                      aria-disabled={!!markupDeleteDisabledReason || undefined}
                      title={markupDeleteDisabledReason ?? 'Delete markup'}
                      className="inline-flex items-center gap-1 rounded-md border border-kyumi-critical bg-kyumi-critical-bg px-2.5 py-1 text-xs font-medium text-kyumi-critical-text transition-colors hover:bg-kyumi-critical-bg disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Trash2 className="h-3 w-3" />
                      Delete
                    </button>
                  </DisabledReasonTooltip>
                </div>
              </div>
            </CommentPopover>
          )}
      </Canvas2dHost>

      {/* Selected-item popover (DFM balloon or GD&T callout) - rendered in
          screen space, outside the zoom-scaled drawing, so it stays a constant
          size and a constant gap from the pin at any zoom (like the 3D viewer).
          !newPinPosition mirrors the 3D arm's !pin3dPosition, and
          !gdtDraftPosition excludes the GD&T FCF form: at most one comment box
          may ever be mounted — selection normally dismisses the creation
          draft, and this guard makes that structural rather than a property of
          every selection door remembering to do so. */}
      {selectedDfm && selectedPinScreen && activeCommentPopover === 'dfm-item' && (
        <DfmItemCommentPopover
          key={selectedDfm.id}
          item={selectedDfm}
          pinX={selectedPinScreen.x}
          pinY={selectedPinScreen.y}
          // Point the arrow at the frame's nearest edge (not its center) for wide
          // GD&T callouts. DFM balloons stay point-anchored (0) - unchanged.
          anchorHalfWidth={selectedDfm.shape === 'gdt' ? selectedPinScreen.halfWidthPx : 0}
          anchorHalfHeight={selectedDfm.shape === 'gdt' ? selectedPinScreen.halfHeightPx : 0}
          projectId={projectId}
          updateItemStatus={updateItemStatus}
          addDfmComment={addDfmComment}
          handleDeleteDfmItem={handleDeleteDfmItem}
          onClose={() => setSelectedItem(null)}
          readOnly={readOnly}
          readOnlyMessage={readOnlyMessage}
          canEditTitle={!!canEditItemTitle?.(selectedDfm)}
          canReposition={canRepositionSelected}
          repositionDisabledReason={repositionDisabledReason}
          canDelete={canDeleteDfmItem(selectedDfm)}
          deleteDisabledReason={getDeleteDfmItemDisabledReason?.(selectedDfm)}
          onReposition={onStartReposition}
          onDismissPendingPin={onDismissPendingPin}
          renderGdtPicker={onGdtSymbolChosen && ((close) => (
            <GdtComposerPicker
              onCancel={close}
              onSelect={(key) => {
                // Close this popover so the armed placement click lands on the
                // drawing, then arm with the chosen symbol.
                setSelectedItem(null)
                onGdtSymbolChosen(key)
              }}
            />
          ))}
        />
      )}

    </div>
  )
}
