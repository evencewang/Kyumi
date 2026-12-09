import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { currentPdfSheet, fitPdfSheet, type DrawingGeometry, type DrawingView } from './pdf-sheet-geometry'

/** A saved, one-shot location on a rendered PDF sheet. */
export interface PdfSheetFocusRequest {
  fileIdentity: string
  scopeKey: string
  requestId: number
  page: number
  xPercent: number
  yPercent: number
}

function validFocusRequest(
  request: PdfSheetFocusRequest | null | undefined,
  fileIdentity: string,
  pageCount: number,
): request is PdfSheetFocusRequest {
  return Boolean(request
    && request.fileIdentity === fileIdentity
    && Number.isSafeInteger(request.requestId)
    && Number.isSafeInteger(request.page)
    && request.page >= 1 && request.page <= pageCount
    && Number.isFinite(request.xPercent) && request.xPercent >= 0 && request.xPercent <= 100
    && Number.isFinite(request.yPercent) && request.yPercent >= 0 && request.yPercent <= 100)
}

type MeasuredPdfGeometry = DrawingGeometry & { pages: DOMRect[] }

function sameView(a: DrawingView, b: DrawingView): boolean {
  return Math.abs(a.zoom - b.zoom) < 0.001
    && Math.abs(a.pan.x - b.pan.x) < 0.001
    && Math.abs(a.pan.y - b.pan.y) < 0.001
}

/** The closest measured view where the saved sheet wins normal page detection. */
function focusPdfSheetPlace(
  geometry: MeasuredPdfGeometry,
  view: DrawingView,
  index: number,
  place: PdfSheetFocusRequest,
): { view: DrawingView; detected: boolean } | null {
  const page = geometry.pages[index]
  if (!page) return null
  const fitted = fitPdfSheet(page, geometry.drawing, geometry.viewport, view)
  if (!fitted) return null
  const origin = {
    x: geometry.drawing.left + geometry.drawing.width / 2,
    y: geometry.drawing.top + geometry.drawing.height / 2,
  }
  const viewportCenter = {
    x: geometry.viewport.left + geometry.viewport.width / 2,
    y: geometry.viewport.top + geometry.viewport.height / 2,
  }
  let fallback: DrawingView | null = null
  // Width-fit can leave a short sheet with less viewport overlap than both
  // tall neighbours. Increase zoom only as far as measured page detection
  // needs, keeping the saved anchor inside the visible viewport.
  for (let step = 0; step <= 64; step += 1) {
    const zoom = fitted.zoom + (300 - fitted.zoom) * (step / 64) ** 2
    const ratio = zoom / view.zoom
    const pageCenter = { x: page.left + page.width / 2, y: page.top + page.height / 2 }
    const pan = {
      x: view.pan.x + viewportCenter.x - (origin.x + (pageCenter.x - origin.x) * ratio),
      y: view.pan.y + viewportCenter.y - (origin.y + (pageCenter.y - origin.y) * ratio),
    }
    const projected = geometry.pages.map((sheet) => ({
      left: origin.x + (sheet.left - origin.x) * ratio + pan.x - view.pan.x,
      top: origin.y + (sheet.top - origin.y) * ratio + pan.y - view.pan.y,
      width: sheet.width * ratio,
      height: sheet.height * ratio,
    }))
    const selected = projected[index]!
    const anchor = {
      x: selected.left + selected.width * place.xPercent / 100,
      y: selected.top + selected.height * place.yPercent / 100,
    }
    const marginX = Math.min(40, geometry.viewport.width / 4)
    const marginY = Math.min(40, geometry.viewport.height / 4)
    const shift = {
      x: Math.max(geometry.viewport.left + marginX, Math.min(geometry.viewport.left + geometry.viewport.width - marginX, anchor.x)) - anchor.x,
      y: Math.max(geometry.viewport.top + marginY, Math.min(geometry.viewport.top + geometry.viewport.height - marginY, anchor.y)) - anchor.y,
    }
    const candidate = { zoom, pan: { x: pan.x + shift.x, y: pan.y + shift.y } }
    fallback = candidate
    const shifted = projected.map((sheet) => ({
      ...sheet, left: sheet.left + shift.x, top: sheet.top + shift.y,
    }))
    if (currentPdfSheet(shifted, geometry.viewport) === index) return { view: candidate, detected: true }
    if (zoom === 300) break
  }
  return fallback ? { view: fallback, detected: false } : null
}

interface PdfSheetNavigationOptions extends DrawingView {
  enabled: boolean
  ready: boolean
  fileIdentity: string
  pageScopeKey?: string
  pageCount: number
  container: HTMLDivElement | null
  drawingRef: RefObject<HTMLDivElement | null>
  fitViewRef?: RefObject<(() => boolean) | null>
  onViewChange?: (view: DrawingView) => void
  onGeometryReady?: (geometry: DrawingGeometry) => void
  deferInitialFit: boolean
  focusRequest?: PdfSheetFocusRequest | null
}

export function usePdfSheetNavigation({
  enabled, ready, fileIdentity, pageScopeKey, pageCount, container, drawingRef,
  fitViewRef, onViewChange, onGeometryReady, deferInitialFit, focusRequest, zoom, pan,
}: PdfSheetNavigationOptions) {
  const initialized = useRef<string | null>(null)
  const completedFocus = useRef(new Map<string, number>())
  const forcedFocus = useRef<{
    fileIdentity: string; scopeKey?: string; index: number
    initialView: DrawingView; expectedView: DrawingView
  } | null>(null)
  const [selection, setSelection] = useState<{ identity: string; index: number } | null>(null)
  const [hasMeasured, setHasMeasured] = useState(false)

  const measure = useCallback(() => {
    const drawing = drawingRef.current
    if (!enabled || !ready || !container || !drawing) return null
    const pages = [...drawing.querySelectorAll('.react-pdf__Page')].map((page) => page.getBoundingClientRect())
    const viewport = container.getBoundingClientRect()
    if (pages.length !== pageCount || pages.some((page) => page.width <= 0 || page.height <= 0)
      || viewport.width <= 0 || viewport.height <= 0) return null
    return { pages, viewport, drawing: drawing.getBoundingClientRect() }
  }, [container, drawingRef, enabled, pageCount, ready])

  const fit = useCallback((index?: number, explicit = false) => {
    const geometry = measure()
    if (!geometry || !onViewChange) return enabled
    const current = index ?? (selection?.identity === fileIdentity ? selection.index : null)
      ?? currentPdfSheet(geometry.pages, geometry.viewport)
    if (current === null || !geometry.pages[current]) return enabled
    const next = fitPdfSheet(geometry.pages[current], geometry.drawing, geometry.viewport, { zoom, pan })
    if (next) {
      // On a narrow viewport several fitted sheets can remain visible and the
      // overlap chooser may prefer a neighbour. A direct sheet command names
      // its page until the user scrolls or changes the view by gesture.
      if (explicit) forcedFocus.current = {
        fileIdentity, scopeKey: pageScopeKey, index: current,
        initialView: { zoom, pan }, expectedView: next,
      }
      onViewChange(next)
    }
    return enabled
  }, [enabled, fileIdentity, measure, onViewChange, pageScopeKey, pan, selection, zoom])

  useEffect(() => {
    if (!fitViewRef) return
    const fitCurrent = () => fit(undefined, true)
    fitViewRef.current = fitCurrent
    return () => { if (fitViewRef.current === fitCurrent) fitViewRef.current = null }
  }, [fit, fitViewRef])

  useEffect(() => {
    const update = () => {
      if (forcedFocus.current && (forcedFocus.current.fileIdentity !== fileIdentity
        || forcedFocus.current.scopeKey !== pageScopeKey)) forcedFocus.current = null
      const geometry = measure()
      if (!geometry) {
        setHasMeasured((previous) => previous ? false : previous)
        return
      }
      setHasMeasured((previous) => previous ? previous : true)
      const freshFile = initialized.current !== fileIdentity
      if (freshFile) initialized.current = fileIdentity
      onGeometryReady?.(geometry)
      if (freshFile && !deferInitialFit && !validFocusRequest(focusRequest, fileIdentity, pageCount)) {
        fit(0, true)
        return
      }
      const forced = forcedFocus.current
      if (forced && forced.fileIdentity === fileIdentity && forced.scopeKey === pageScopeKey) {
        const view = { zoom, pan }
        if (!sameView(view, forced.initialView) && !sameView(view, forced.expectedView)) {
          forcedFocus.current = null
        }
      }
      const currentForced = forcedFocus.current
      const index = currentForced?.fileIdentity === fileIdentity && currentForced.scopeKey === pageScopeKey
        ? currentForced.index : currentPdfSheet(geometry.pages, geometry.viewport)
      if (index !== null) setSelection((previous) => previous?.identity === fileIdentity && previous.index === index
        ? previous : { identity: fileIdentity, index })
    }
    const frame = requestAnimationFrame(update)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    if (container) observer?.observe(container)
    if (drawingRef.current) observer?.observe(drawingRef.current)
    const onScroll = () => {
      forcedFocus.current = null
      update()
    }
    container?.addEventListener('scroll', onScroll)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      container?.removeEventListener('scroll', onScroll)
    }
  }, [container, deferInitialFit, drawingRef, fileIdentity, fit, focusRequest, measure, onGeometryReady, pageCount, pageScopeKey, pan, zoom])

  useEffect(() => {
    if (!enabled || !ready || !hasMeasured || !onViewChange
      || !validFocusRequest(focusRequest, fileIdentity, pageCount)) return
    const previousId = completedFocus.current.get(focusRequest.scopeKey)
    if (previousId !== undefined && focusRequest.requestId <= previousId) return
    const geometry = measure()
    if (!geometry) return
    const focused = focusPdfSheetPlace(geometry, { zoom, pan }, focusRequest.page - 1, focusRequest)
    if (!focused) return
    completedFocus.current.set(focusRequest.scopeKey, focusRequest.requestId)
    forcedFocus.current = focused.detected ? null : {
      fileIdentity, scopeKey: focusRequest.scopeKey, index: focusRequest.page - 1,
      initialView: { zoom, pan }, expectedView: focused.view,
    }
    onViewChange(focused.view)
  }, [enabled, fileIdentity, focusRequest, hasMeasured, measure, onViewChange, pageCount, pan, ready, zoom])

  const current = enabled && ready && selection?.identity === fileIdentity ? selection.index : null
  return {
    current,
    fitCurrent: () => fit(undefined, true),
    previous: () => { if (current !== null && current > 0) fit(current - 1, true) },
    next: () => { if (current !== null && current + 1 < pageCount) fit(current + 1, true) },
  }
}
