import type { ReactNode } from 'react'
import { Document, Page } from 'react-pdf'
import { DfmPinsOverlay } from '@/components/drawing/DfmPinsOverlay'
import { DwgViewer } from '@/components/workspace/DwgViewer'
import { useDrawingGestures } from '@/hooks/use-drawing-gestures'
import { cn } from '@/lib/utils'
import type { DfmItem, FileVersion } from '@/types'
import type { VersionDisplay } from '@/features/_shared'
import type { FileKind } from './types'

export interface ComparisonPaging {
  pageNumber: number
  totalPages: number
  oldPagePresent: boolean
  newPagePresent: boolean
  onPageChange: (page: number) => void
  onOldDocumentLoad: (value: { numPages: number }) => void
  onNewDocumentLoad: (value: { numPages: number }) => void
}

export function ComparisonPageControls({ paging }: { paging: ComparisonPaging }) {
  if (paging.totalPages <= 1) return null

  return (
    <div
      data-testid="comparison-page-controls"
      className="pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2"
    >
      <div className="pointer-events-auto flex flex-col items-center gap-1 rounded-lg border border-border bg-background/95 px-2 py-1 text-xs shadow-sm backdrop-blur-sm">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => paging.onPageChange(Math.max(1, paging.pageNumber - 1))}
            disabled={paging.pageNumber <= 1}
            className="rounded px-2.5 py-1 text-muted-foreground hover:bg-accent disabled:opacity-30"
          >
            Prev
          </button>
          <span className="tabular-nums text-muted-foreground">
            {paging.pageNumber} / {paging.totalPages}
          </span>
          <button
            type="button"
            onClick={() => paging.onPageChange(Math.min(paging.totalPages, paging.pageNumber + 1))}
            disabled={paging.pageNumber >= paging.totalPages}
            className="rounded px-2.5 py-1 text-muted-foreground hover:bg-accent disabled:opacity-30"
          >
            Next
          </button>
        </div>
        {paging.totalPages <= 10 && (
          <div className="flex items-center gap-1" aria-hidden="true">
            {Array.from({ length: paging.totalPages }, (_, index) => {
              const active = index + 1 === paging.pageNumber
              return (
                <span
                  key={index}
                  data-testid="comparison-page-dot"
                  data-active={active ? 'true' : 'false'}
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    active ? 'bg-foreground' : 'bg-muted-foreground/30',
                  )}
                />
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export function VersionBadge({
  version,
  display,
  variant,
}: {
  version: FileVersion
  display: VersionDisplay
  variant: 'old' | 'new'
}) {
  const dateStr = new Date(version.created_at).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-background/95 px-3 py-1.5 shadow-sm backdrop-blur-sm">
      <span
        className={cn(
          'inline-flex h-5 min-w-[28px] items-center justify-center rounded px-1.5 text-[11px] font-semibold',
          variant === 'old'
            ? 'bg-muted text-muted-foreground'
            : 'bg-primary text-primary-foreground',
        )}
      >
        {display.kind === 'node' ? display.label : variant === 'old' ? 'Old' : 'New'}
      </span>
      <div className="flex flex-col">
        <span className="text-xs font-medium leading-tight text-foreground">
          {display.kind === 'node' ? (version.change_summary ?? `Uploaded ${dateStr}`) : display.label}
        </span>
        <span className="text-[10px] leading-tight text-muted-foreground">{dateStr}</span>
      </div>
    </div>
  )
}

export function FilePanelContent({
  fileUrl,
  kind,
  fileName,
  pinItems,
  showPins,
  pageNumber = 1,
  pagePresent = true,
  onPdfLoadSuccess,
}: {
  fileUrl: string
  kind: FileKind
  fileName: string
  pinItems?: DfmItem[]
  showPins?: boolean
  pageNumber?: number
  pagePresent?: boolean
  onPdfLoadSuccess?: (value: { numPages: number }) => void
}) {
  if (kind === 'cad') {
    return (
      <div className="relative h-[80vh] w-[80vw] max-w-[1200px] overflow-hidden rounded border border-border bg-white shadow-sm">
        <DwgViewer url={fileUrl} fileName={fileName} />
        <DfmPinsOverlay items={pinItems ?? []} visible={!!showPins} />
      </div>
    )
  }
  if (kind === 'image') {
    return (
      <div className="relative overflow-hidden rounded border border-border bg-white shadow-sm">
        <img
          src={fileUrl}
          alt={fileName}
          className="block max-h-[80vh] max-w-[80vw] object-contain"
        />
        <DfmPinsOverlay items={pinItems ?? []} visible={!!showPins} />
      </div>
    )
  }
  return (
    <PdfPanelContent
      fileUrl={fileUrl}
      pinItems={pinItems}
      showPins={showPins}
      pageNumber={pageNumber}
      pagePresent={pagePresent}
      onLoadSuccess={onPdfLoadSuccess}
    />
  )
}

function PdfPanelContent({
  fileUrl,
  pinItems,
  showPins,
  pageNumber,
  pagePresent,
  onLoadSuccess,
}: {
  fileUrl: string
  pinItems?: DfmItem[]
  showPins?: boolean
  pageNumber: number
  pagePresent: boolean
  onLoadSuccess?: (value: { numPages: number }) => void
}) {
  return (
    <div className="relative">
      <Document
        key={fileUrl}
        file={fileUrl}
        onLoadSuccess={onLoadSuccess}
        loading={<PdfLoading />}
        error={<PdfError />}
      >
        {pagePresent ? (
          <Page
            pageNumber={pageNumber}
            renderTextLayer={false}
            renderAnnotationLayer={false}
            scale={1.5}
          />
        ) : (
          <div className="flex h-[600px] w-[800px] items-center justify-center rounded-lg border border-dashed border-border bg-background text-sm text-muted-foreground">
            This page is not present in this version.
          </div>
        )}
      </Document>
      <DfmPinsOverlay items={pinItems ?? []} visible={!!showPins && pagePresent} />
    </div>
  )
}

export function GestureSurface({
  zoom,
  setZoom,
  pan,
  setPan,
  children,
}: {
  zoom: number
  setZoom: (update: (current: number) => number) => void
  pan: { x: number; y: number }
  setPan: (update: (current: { x: number; y: number }) => { x: number; y: number }) => void
  children: ReactNode
}) {
  const { containerRef } = useDrawingGestures({
    zoom,
    setZoom,
    panX: pan.x,
    panY: pan.y,
    setPan,
  })
  return (
    <div ref={containerRef} className="relative flex flex-1 items-center justify-center overflow-hidden">
      <div
        className="will-change-transform"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`,
          transformOrigin: 'center center',
        }}
      >
        {children}
      </div>
    </div>
  )
}

export function PdfLoading() {
  return (
    <div className="flex h-[600px] w-[800px] items-center justify-center rounded-lg bg-background">
      <div className="text-center">
        <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-primary" />
        <p className="text-sm text-muted-foreground">Loading drawing...</p>
      </div>
    </div>
  )
}

export function PdfError() {
  return (
    <div className="flex h-[600px] w-[800px] items-center justify-center rounded-lg border-2 border-dashed border-destructive/30 bg-background">
      <div className="text-center">
        <p className="text-sm font-medium text-destructive">Failed to load PDF</p>
        <p className="mt-1 text-xs text-muted-foreground">Check the file path or try a different file</p>
      </div>
    </div>
  )
}
