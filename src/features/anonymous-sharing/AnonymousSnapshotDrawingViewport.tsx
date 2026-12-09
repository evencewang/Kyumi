import { lazy, Suspense, useEffect, useRef, useState } from 'react'

// Defer the heavy shared drawing kernel until a 2D file is selected. Keeping
// the adapter at this leaf also lets non-drawing tests isolate react-pdf.
import { useDrawingGestures } from '@/hooks/use-drawing-gestures'

const Canvas2dHost = lazy(() =>
  import('@/features/_shared/canvas/Canvas2dHost').then((module) => ({
    default: module.Canvas2dHost,
  })),
)

interface AnonymousSnapshotDrawingViewportProps {
  fileVersionId: string
  fileName: string
  mimeType: string
  url: string
  pins?: Array<{ id: string; title: string; x: number; y: number }>
  canPlacePin?: boolean
  onPlacePin?: (x: number, y: number, cancel: () => void) => void
  onOpenPin?: (id: string) => void
}

export function AnonymousSnapshotDrawingViewport({
  fileVersionId,
  fileName,
  mimeType,
  url, pins = [], canPlacePin = false, onPlacePin, onOpenPin,
}: AnonymousSnapshotDrawingViewportProps) {
  const drawingRef = useRef<HTMLDivElement | null>(null)
  const fitViewRef = useRef<(() => boolean) | null>(null)
  const [placing, setPlacing] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [pdfNumPages, setPdfNumPages] = useState(1)
  const { containerRef: gestureContainerRef } = useDrawingGestures({
    zoom,
    setZoom,
    panX: pan.x,
    panY: pan.y,
    setPan,
    leftDragPan: !placing,
  })

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.matches('input, textarea, [contenteditable="true"]')) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.key.toLowerCase() !== 'f') return
      if (fitViewRef.current?.()) return
      setZoom(100)
      setPan({ x: 0, y: 0 })
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const showAsPdf = mimeType === 'application/pdf'

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden bg-muted">
      {canPlacePin ? <button className="absolute left-3 top-3 z-10 rounded border bg-background p-2" onClick={() => setPlacing(!placing)}>{placing ? 'Stop placing pin' : 'Place pin'}</button> : null}
      <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading drawing…</div>}>
        <Canvas2dHost
          gestureContainerRef={gestureContainerRef}
          drawingRef={drawingRef}
          zoom={zoom}
          pan={pan}
          showAsPdf={showAsPdf}
          showAsCad={false}
          activeFileName={fileName}
          resolvedDrawingUrl={url}
          pdfNumPages={pdfNumPages}
          setPdfNumPages={setPdfNumPages}
          fileVersionId={fileVersionId}
          fitViewRef={fitViewRef}
          onViewChange={(next) => { setZoom(next.zoom); setPan(next.pan) }}
          crosshair={placing}
          onSurfaceClick={(event) => {
            if (!placing || !canPlacePin || !drawingRef.current) return
            const bounds = drawingRef.current.getBoundingClientRect()
            if (bounds.width <= 0 || bounds.height <= 0) return
            onPlacePin?.(Math.max(0, Math.min(100, (event.clientX - bounds.left) / bounds.width * 100)), Math.max(0, Math.min(100, (event.clientY - bounds.top) / bounds.height * 100)), () => setPlacing(false))
          }}
        >
          {pins.map((pin) => <button key={pin.id} aria-label={`Open pinned issue: ${pin.title}`} className="absolute z-10 grid h-6 w-6 -translate-x-1/2 -translate-y-1/2 place-content-center rounded-full border-2 border-background bg-primary text-primary-foreground shadow" style={{ left: `${pin.x}%`, top: `${pin.y}%` }} onClick={(event) => { event.stopPropagation(); onOpenPin?.(pin.id) }}>•</button>)}
        </Canvas2dHost>
      </Suspense>
    </div>
  )
}
