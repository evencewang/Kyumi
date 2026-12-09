import { useCallback, useRef, useState } from 'react'

import { useDrawingGestures } from '@/hooks/use-drawing-gestures'

export type ViewMode = '2d' | '3d'

export interface UseViewportToolParams {
  /** The pan tool is active - left-drag pans the 2D sheet. */
  panToolActive: boolean
  /**
   * A DFM anchor reposition is in progress. While repositioning in 2D we keep
   * left-drag panning on so the user can move the sheet around; a real click
   * (no drag) still drops the new anchor.
   */
  repositioning: boolean
}

/**
 * Owns the workspace viewport: view mode (2D/3D) and 2D zoom/pan + the gesture
 * binding. The page injects the only two non-viewport inputs the 2D gesture
 * binding needs (`panToolActive`, `repositioning`) and wires the returned
 * values to the toolbar and canvas. The 3D camera belongs to the lab viewer
 * (the old GLB viewer's scene refs and fly-to left with card 4.7).
 *
 * Called before the reviews, dfm, markup and gdt tools, which read
 * `viewMode`. Cross-cutting behaviour that combines the viewport with other
 * not-yet-extracted features stays in the page composition root: the 2D
 * pan-reset on surface change (viewport ⊗ files), `panTo2dDfmItem`, and the
 * view-mode-change dfm cleanup.
 */
export function useViewportTool({ panToolActive, repositioning }: UseViewportToolParams) {
  const [viewMode, setViewMode] = useState<ViewMode>('2d')
  const [zoom, setZoom] = useState(100)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drawingFitRef = useRef<(() => boolean) | null>(null)
  const setDrawingView = useCallback((next: { zoom: number; pan: { x: number; y: number } }) => {
    setZoom(next.zoom)
    setPan(next.pan)
  }, [])

  const leftDragPan = panToolActive || (repositioning && viewMode === '2d')
  const { containerRef: gestureContainerRef, container: gestureContainer } = useDrawingGestures({
    zoom,
    setZoom,
    panX: pan.x,
    panY: pan.y,
    setPan,
    leftDragPan,
  })

  // PDFs fit the current sheet; other 2D surfaces retain their default view.
  const resetView = useCallback(() => {
    if (drawingFitRef.current?.()) return
    setZoom(100)
    setPan({ x: 0, y: 0 })
  }, [])

  return {
    viewMode,
    setViewMode,
    zoom,
    pan,
    setPan,
    resetView,
    drawingFitRef,
    setDrawingView,
    gestureContainerRef,
    gestureContainer,
  }
}
