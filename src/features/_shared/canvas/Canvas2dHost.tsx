import { useCallback, useEffect, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { Document, Page } from 'react-pdf'
import { ChevronLeft, ChevronRight, Maximize } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DwgViewer } from '@/components/workspace/DwgViewer'
import { usePdfSheetNavigation, type PdfSheetFocusRequest } from './use-pdf-sheet-navigation'
import type { DrawingGeometry, DrawingView } from './pdf-sheet-geometry'

export type { PdfSheetFocusRequest } from './use-pdf-sheet-navigation'

const PDF_ZOOM_SETTLE_MS = 150
const MAX_PDF_CANVAS_EDGE = 4096
const MAX_PDF_CANVAS_PIXELS = 12_000_000

function browserPixelRatio() {
  return globalThis.devicePixelRatio || 1
}

function subscribeToPixelRatio(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

function pdfPixelRatio(nativeRatio: number, zoom: number, width: number, height: number) {
  // React-PDF's ratio changes the backing bitmap, not the CSS sheet bounds.
  const zoomScale = Math.max(1, Math.ceil(zoom / 25) / 4)
  return Math.min(nativeRatio * zoomScale,
    MAX_PDF_CANVAS_EDGE / width, MAX_PDF_CANVAS_EDGE / height,
    Math.sqrt(MAX_PDF_CANVAS_PIXELS / (width * height)))
}

export interface Canvas2dHostProps {
  /** Scroll/gesture container (zoom/pan host). */
  gestureContainerRef: Ref<HTMLDivElement>
  /** The zoom-scaled drawing layer; overlays position against this. */
  drawingRef: RefObject<HTMLDivElement | null>
  zoom: number
  pan: { x: number; y: number }
  showAsPdf: boolean
  showAsCad: boolean
  activeFileName?: string
  resolvedDrawingUrl: string
  pdfNumPages: number
  setPdfNumPages: (n: number) => void
  fileVersionId?: string
  pdfPageWidth?: number
  onViewChange?: (view: DrawingView) => void
  /** Measured loaded PDF geometry, for an adapter's pending inspection handoff. */
  onGeometryReady?: (geometry: DrawingGeometry) => void
  fitViewRef?: RefObject<(() => boolean) | null>
  /** Explicit saved-pin/markup inspection takes precedence over the initial fit. */
  deferInitialFit?: boolean
  /** One-based measured page, or null while this PDF is not ready. */
  onCurrentPageChange?: (page: number | null) => void
  /** Saved PDF location to reveal once all sheets are rendered and measured. */
  focusRequest?: PdfSheetFocusRequest | null
  /** Captured viewer scope for a focus-only page selection. */
  pageScopeKey?: string
  /** Crosshair cursor while a placement/reposition interaction is armed. */
  crosshair?: boolean
  /** Click on the drawing surface (placement, etc.). */
  onSurfaceClick: (event: ReactMouseEvent<HTMLDivElement>) => void
  /** Click on empty viewport space outside the drawing surface. */
  onViewportMarginClick?: (event: ReactMouseEvent<HTMLDivElement>) => void
  /** In-drawing overlays rendered inside the zoom-scaled layer (drawing-% space). */
  children?: ReactNode
}

/**
 * The generic 2D drawing host shell: the centring hint, the zoom/pan gesture
 * container, the scaled drawing layer, and the document surface (PDF / image /
 * DWG). Feature overlays compose in through `children` (rendered inside the scaled
 * drawing layer, in drawing-% space). Part of the shared kernel - it owns no
 * dfm/gdt/markup logic. The composition component supplies the outer frame
 * (placement banners, screen-space popovers, projection). It renders a fragment so
 * the hint/gesture layers sit inside that frame's positioned root.
 * See docs/architecture/workspace-feature-slices.md.
 */
export function Canvas2dHost({
  gestureContainerRef,
  drawingRef,
  zoom,
  pan,
  showAsPdf,
  showAsCad,
  activeFileName,
  resolvedDrawingUrl,
  pdfNumPages,
  setPdfNumPages,
  fileVersionId,
  pdfPageWidth = 800,
  onViewChange,
  onGeometryReady,
  fitViewRef,
  deferInitialFit = false,
  onCurrentPageChange,
  focusRequest,
  pageScopeKey,
  crosshair = false,
  onSurfaceClick,
  onViewportMarginClick,
  children,
}: Canvas2dHostProps) {
  const safeDrawingUrl = resolvedDrawingUrl.trim() ? resolvedDrawingUrl : null
  const resourceKey = `${fileVersionId ?? ''}:${safeDrawingUrl ?? ''}`
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [loaded, setLoaded] = useState<{ key: string; count: number } | null>(null)
  const [rendered, setRendered] = useState<{ key: string; heights: Map<number, number> } | null>(null)
  const [failedRefinements, setFailedRefinements] = useState<{ key: string; pages: Set<number> } | null>(null)
  const nativeRatio = useSyncExternalStore(subscribeToPixelRatio, browserPixelRatio, () => 1)
  const [settledZoom, setSettledZoom] = useState(zoom)
  const [imageLoadedKey, setImageLoadedKey] = useState<string | null>(null)
  const pageCount = loaded?.key === resourceKey ? loaded.count : 0
  const heights = rendered?.key === resourceKey ? rendered.heights : null
  const ready = pageCount > 0 && heights?.size === pageCount
  const baseRatio = Math.min(nativeRatio, 2)

  useEffect(() => {
    if (!showAsPdf) return
    // React-PDF briefly hides the canvas while it repaints. Wait until the
    // gesture ends and refine only the active sheet to keep redraws bounded.
    const timer = window.setTimeout(() => setSettledZoom(zoom), PDF_ZOOM_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [showAsPdf, zoom])

  const attachContainer = useCallback((node: HTMLDivElement | null) => {
    setContainer(node)
    if (typeof gestureContainerRef === 'function') gestureContainerRef(node)
    // Merging a forwarded DOM ref is the ref contract, not a product-prop mutation.
    // eslint-disable-next-line react-hooks/immutability
    else if (gestureContainerRef) gestureContainerRef.current = node
  }, [gestureContainerRef])
  const navigation = usePdfSheetNavigation({
    enabled: showAsPdf, ready, fileIdentity: fileVersionId ?? safeDrawingUrl ?? '', pageScopeKey,
    pageCount, container, drawingRef, fitViewRef, onViewChange, onGeometryReady, deferInitialFit, focusRequest, zoom, pan,
  })
  const currentSheet = navigation.current

  useEffect(() => {
    onCurrentPageChange?.(showAsPdf ? (currentSheet === null ? null : currentSheet + 1)
      : (safeDrawingUrl && (showAsCad || imageLoadedKey === resourceKey) ? 1 : null))
  }, [currentSheet, imageLoadedKey, onCurrentPageChange, resourceKey, safeDrawingUrl, showAsCad, showAsPdf])

  return (
    <>
      {showAsPdf ? (
        <div className="absolute right-3 top-3 z-10 flex items-center gap-1 rounded-[var(--k-radius-lg)] border border-[var(--k-border-default)] bg-[var(--k-bg-raised)] p-1 text-xs text-[var(--k-text-secondary)] shadow-[var(--k-elevation-canvas)]"
          role="group" aria-label="PDF sheet navigation" onClick={(event) => event.stopPropagation()}>
          <button type="button" aria-label="Previous sheet" disabled={navigation.current === null || navigation.current === 0}
            onClick={navigation.previous} className="rounded p-1.5 hover:bg-[var(--k-bg-surface)] focus-visible:outline-2 disabled:opacity-40">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-24 text-center" aria-live="polite">{navigation.current === null ? 'Loading sheets…' : `Sheet ${navigation.current + 1} of ${pageCount}`}</span>
          <button type="button" aria-label="Next sheet" disabled={navigation.current === null || navigation.current + 1 >= pageCount}
            onClick={navigation.next} className="rounded p-1.5 hover:bg-[var(--k-bg-surface)] focus-visible:outline-2 disabled:opacity-40">
            <ChevronRight className="h-4 w-4" />
          </button>
          <button type="button" aria-label="Center drawing" title="Fit current sheet (F)" disabled={navigation.current === null}
            onClick={navigation.fitCurrent} className="rounded p-1.5 hover:bg-[var(--k-bg-surface)] focus-visible:outline-2 disabled:opacity-40">
            <Maximize className="h-4 w-4" />
          </button>
        </div>
      ) : !crosshair && (
        <div className="pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-[var(--k-radius-lg)] bg-[var(--k-bg-raised)] px-2.5 py-2 text-xs font-medium text-[var(--k-text-secondary)] shadow-[var(--k-elevation-canvas)]">
          Press <kbd className="rounded-[var(--k-radius-xs)] border border-[var(--k-border-default)] px-1 text-[11px] text-[var(--k-text-tertiary)]">F</kbd> to center drawing
        </div>
      )}

      {/* Drawing area - gesture container for zoom/pan */}
      <div
        ref={attachContainer}
        className="flex h-full items-center justify-center overflow-auto p-10"
        onClick={(event) => {
          if (event.target === event.currentTarget) onViewportMarginClick?.(event)
        }}
      >
        <div
          ref={drawingRef}
          className={cn('relative select-none', crosshair && 'cursor-crosshair')}
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`, transformOrigin: 'center center' }}
          onClick={onSurfaceClick}
        >
          {showAsCad ? (
            <div className="h-[calc(100vh-200px)] w-[80vw] max-w-[1200px] overflow-hidden rounded-[var(--k-radius-sm)] border border-[var(--k-border-default)] bg-white shadow-[var(--k-elevation-canvas)]">
              {safeDrawingUrl ? (
                <DwgViewer url={safeDrawingUrl} fileName={activeFileName} />
              ) : (
                <div className="flex h-64 items-center justify-center text-[13px] text-[var(--k-text-secondary)]">
                  Loading 3D link…
                </div>
              )}
            </div>
          ) : showAsPdf ? (
            safeDrawingUrl ? (
              <Document
                file={safeDrawingUrl}
                onLoadSuccess={({ numPages }) => {
                  setPdfNumPages(numPages)
                  setLoaded({ key: resourceKey, count: numPages })
                }}
                className="rounded-[var(--k-radius-sm)] border border-[var(--k-border-default)] bg-white text-[var(--k-text-secondary)] shadow-[var(--k-elevation-canvas)]"
              >
                {Array.from({ length: pageCount || pdfNumPages }, (_, i) => {
                  const pageNumber = i + 1
                  const height = heights?.get(pageNumber)
                  const failed = failedRefinements?.key === resourceKey && failedRefinements.pages.has(pageNumber)
                  const ratio = ready && currentSheet === i && height && !failed
                    ? pdfPixelRatio(nativeRatio, settledZoom, pdfPageWidth, height)
                    : baseRatio
                  return (
                    <Page key={`${resourceKey}:${pageNumber}`} pageNumber={pageNumber} width={pdfPageWidth}
                      devicePixelRatio={ratio}
                      onRenderSuccess={(page) => setRendered((previous) => {
                        const previousHeights = previous?.key === resourceKey ? previous.heights : null
                        if (previousHeights?.has(pageNumber)) return previous
                        const nextHeights = new Map(previousHeights)
                        nextHeights.set(pageNumber, page?.height || 0)
                        return { key: resourceKey, heights: nextHeights }
                      })}
                      onRenderError={ratio > baseRatio ? () => setFailedRefinements((previous) => {
                        const pages = previous?.key === resourceKey ? previous.pages : []
                        return { key: resourceKey, pages: new Set([...pages, pageNumber]) }
                      }) : undefined} />
                  )
                })}
              </Document>
            ) : (
              <div className="flex min-h-64 min-w-80 items-center justify-center rounded-[var(--k-radius-lg)] border border-[var(--k-border-default)] bg-[var(--k-bg-raised)] text-[13px] text-[var(--k-text-secondary)] shadow-[var(--k-elevation-canvas)]">
                Loading PDF…
              </div>
            )
          ) : safeDrawingUrl ? (
            <img
              key={resourceKey}
              data-drawing-sheet="single"
              src={safeDrawingUrl}
              alt="Engineering Drawing"
              onLoad={() => setImageLoadedKey(resourceKey)}
              className="block max-h-[calc(100vh-200px)] w-auto rounded-[var(--k-radius-sm)] border border-[var(--k-border-default)] bg-white shadow-[var(--k-elevation-canvas)]"
              draggable={false}
            />
          ) : (
            <div className="flex min-h-64 min-w-80 items-center justify-center rounded-[var(--k-radius-lg)] border border-[var(--k-border-default)] bg-[var(--k-bg-raised)] text-[13px] text-[var(--k-text-secondary)] shadow-[var(--k-elevation-canvas)]">
              Loading image…
            </div>
          )}

          {children}
        </div>
      </div>
    </>
  )
}
