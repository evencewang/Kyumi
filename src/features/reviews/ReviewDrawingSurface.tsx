import { lazy, Suspense, type MouseEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { cn } from '@/lib/utils'
import type { Canvas2dHostProps } from '@/features/_shared'

const Canvas2dHost = lazy(() => import('@/features/_shared/canvas/Canvas2dHost').then((module) => ({ default: module.Canvas2dHost })))

interface ReviewDrawingSurfaceProps {
  isPdf: boolean
  isModel: boolean
  crosshair: boolean
  drawingRef: RefObject<HTMLDivElement | null>
  gestureContainerRef: Ref<HTMLDivElement>
  zoom: number
  pan: { x: number; y: number }
  onClick: (event: MouseEvent<HTMLDivElement>) => void
  fileVersionId?: string
  url: string
  pdfNumPages: number
  setPdfNumPages: (count: number) => void
  onViewChange: NonNullable<Canvas2dHostProps['onViewChange']>
  fitViewRef: NonNullable<Canvas2dHostProps['fitViewRef']>
  deferInitialFit: boolean
  pendingInspection: { x: number; y: number } | null
  onInspectionReady: () => void
  chrome: ReactNode
  children: ReactNode
}

/** Preserve the review's existing overlay space; only PDF rendering uses the shared host. */
export function ReviewDrawingSurface({
  isPdf, isModel, crosshair, drawingRef, gestureContainerRef, zoom, pan, onClick,
  fileVersionId, url, pdfNumPages, setPdfNumPages, onViewChange, fitViewRef,
  deferInitialFit, pendingInspection, onInspectionReady, chrome, children,
}: ReviewDrawingSurfaceProps) {
  const handleGeometryReady: NonNullable<Canvas2dHostProps['onGeometryReady']> = ({ drawing, viewport }) => {
    if (!pendingInspection || drawing.width <= 0 || drawing.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return
    onViewChange({
      zoom,
      pan: {
        x: pan.x + viewport.left + viewport.width / 2 - (drawing.left + drawing.width * pendingInspection.x / 100),
        y: pan.y + viewport.top + viewport.height / 2 - (drawing.top + drawing.height * pendingInspection.y / 100),
      },
    })
    onInspectionReady()
  }

  return <div className={cn(
    'relative flex min-h-0 flex-1 overflow-auto',
    isModel || isPdf ? 'flex-col overflow-hidden' : 'items-center justify-center p-10',
  )} ref={isModel || isPdf ? undefined : gestureContainerRef}
    onLoadCapture={(event) => {
      if (isPdf || isModel || !(event.target instanceof HTMLImageElement) || !drawingRef.current) return
      handleGeometryReady({ drawing: drawingRef.current.getBoundingClientRect(), viewport: event.currentTarget.getBoundingClientRect() })
    }}>
    {chrome}
    {isPdf ? <Suspense fallback={<div className="m-auto text-sm">Loading drawing…</div>}>
      <Canvas2dHost drawingRef={drawingRef} gestureContainerRef={gestureContainerRef}
        zoom={zoom} pan={pan} showAsPdf showAsCad={false} resolvedDrawingUrl={url}
        fileVersionId={fileVersionId} pdfPageWidth={820} pdfNumPages={pdfNumPages}
        setPdfNumPages={setPdfNumPages} onViewChange={onViewChange} fitViewRef={fitViewRef}
        deferInitialFit={deferInitialFit} onGeometryReady={pendingInspection ? handleGeometryReady : undefined}
        crosshair={crosshair} onSurfaceClick={onClick}>
        {children}
      </Canvas2dHost>
    </Suspense> : <div ref={drawingRef} onClick={onClick}
      className={cn(isModel ? 'relative flex min-h-0 flex-1 flex-col' : 'relative select-none rounded border border-border bg-white shadow-sm', crosshair && 'cursor-crosshair')}
      style={!isModel ? { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`, transformOrigin: 'center center' } : undefined}>
      {children}
    </div>}
  </div>
}
