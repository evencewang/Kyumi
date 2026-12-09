import { useEffect, useState } from 'react'
import { Document, Page } from 'react-pdf'
import { Loader2 } from 'lucide-react'
import { useDrawingGestures } from '@/hooks/use-drawing-gestures'
import { cn } from '@/lib/utils'

// The pdfjs worker is configured once, globally, in `main.tsx`.

interface TracingDrawingPreviewProps {
  url: string
  /** `pdf` renders via react-pdf; anything else renders as an image. */
  fileType: 'pdf' | 'image'
  fileName?: string | null
  className?: string
}

/** A bit of breathing room so the drawing never bleeds to the window edge. */
const SIDE_MARGIN = 24

function CenteredHint({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

/**
 * View-only 2D drawing surface for the EDT preview pane - renders a drawing's
 * `original` artifact scaled to fit inside the FIXED-size preview window (the
 * window never grows to the document; the document is fit into the window). Pan /
 * zoom use the same `useDrawingGestures` contract as the workspace 2D viewer
 * (wheel/pinch zoom toward cursor, two-finger pan, middle / space + left-drag pan,
 * plus left-drag pan since this surface has no annotation placement). PDFs fit to
 * width and stack their pages (pan down for multi-page); images fit fully
 * (object-contain). No pins, annotations, or editing - see the workspace
 * `Canvas2dHost` for the richer, interactive counterpart.
 */
export function TracingDrawingPreview({ url, fileType, fileName, className }: TracingDrawingPreviewProps) {
  const [zoom, setZoom] = useState(100)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [numPages, setNumPages] = useState(0)
  const [size, setSize] = useState({ width: 0, height: 0 })

  const { containerRef: gestureContainerRef, container } = useDrawingGestures({
    zoom,
    setZoom,
    panX: pan.x,
    panY: pan.y,
    setPan,
    leftDragPan: true,
  })

  // Measure the fixed window so the drawing can be fit into it (not the reverse).
  useEffect(() => {
    if (!container) return
    const measure = () => setSize({ width: container.clientWidth, height: container.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [container])

  // The view resets to its default fit when the drawing changes because the
  // parent remounts this component via a `key` on the file version.
  const fitWidth = Math.max(size.width - SIDE_MARGIN * 2, 0)
  const fitHeight = Math.max(size.height - SIDE_MARGIN * 2, 0)
  const transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`

  return (
    <div
      ref={gestureContainerRef}
      className={cn('relative flex h-full w-full items-center justify-center overflow-hidden bg-muted', className)}
    >
      <div className="select-none" style={{ transform, transformOrigin: 'center center' }}>
        {fileType === 'image' ? (
          <img
            src={url}
            alt={fileName ?? 'Engineering drawing'}
            style={{ maxWidth: fitWidth || undefined, maxHeight: fitHeight || undefined }}
            className="block rounded border border-border bg-white object-contain shadow-sm"
            draggable={false}
          />
        ) : (
          <Document
            file={url}
            onLoadSuccess={({ numPages: loaded }) => setNumPages(loaded)}
            loading={<CenteredHint><Loader2 className="h-6 w-6 animate-spin" /></CenteredHint>}
            error={<CenteredHint>Could not load drawing</CenteredHint>}
            className="flex flex-col items-center gap-2"
          >
            {fitWidth > 0
              && Array.from({ length: numPages }, (_, index) => (
                <Page
                  key={index + 1}
                  pageNumber={index + 1}
                  width={fitWidth}
                  renderAnnotationLayer={false}
                  renderTextLayer={false}
                  className="overflow-hidden rounded border border-border bg-white shadow-sm"
                />
              ))}
          </Document>
        )}
      </div>
    </div>
  )
}
