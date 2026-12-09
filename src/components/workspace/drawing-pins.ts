import { useLayoutEffect, useState, type RefObject } from 'react'

import type { IssuePinSeverityWire } from '@/features/_shared'
import type { LabelOffset } from '@/types'

/** Where a pin sits on a drawing: its sheet, and x, y in percent of it (R325). */
export interface DrawingPlace {
  page: number
  xPercent: number
  yPercent: number
}

/** One sheet's box inside the drawing surface, in percent of it. */
export interface DrawingPageBox {
  left: number
  top: number
  width: number
  height: number
}

/** The side card's severity marks, for a pin drawn on the drawing. */
export const severityPinColor: Record<IssuePinSeverityWire, string> = {
  crit: 'var(--x-app-sev-critical)',
  maj: 'var(--x-app-sev-major)',
  min: 'var(--x-app-sev-minor)',
}

/** The severity's own word, for the marker's accessible name. */
export const severityWord: Record<IssuePinSeverityWire, string> = {
  crit: 'Critical',
  maj: 'Major',
  min: 'Minor',
}

function sheets(drawing: HTMLElement): HTMLElement[] {
  return [...drawing.querySelectorAll<HTMLElement>('.react-pdf__Page')]
}

/**
 * The sheets of the shown drawing, measured inside its surface. A pin's page
 * and percent are of its own sheet (R325), while the markers live in the
 * surface's percent space, so each sheet's box converts between the two. Zoom
 * scales both, so the percentages hold at any zoom.
 *
 * The sheets are watched, not guessed: `react-pdf` renders and sizes them
 * some frames after the document loads, so a resize observer on the surface
 * and on each sheet, and a mutation observer for sheets that arrive later,
 * re-measure. Until every sheet is measured the caller draws nothing: a pin
 * absent for a frame beats a pin in the wrong place (review, code 5).
 */
export function useDrawingPageBoxes(
  drawingRef: RefObject<HTMLDivElement | null>,
  pageCount: number,
  active: boolean,
  singleSheetImage = false,
  measurementKey = '',
): ((page: number) => DrawingPageBox | null) | null {
  const [measurement, setMeasurement] = useState<{ key: string; boxes: readonly DrawingPageBox[] } | null>(null)
  useLayoutEffect(() => {
    if (!active) return
    const drawing = drawingRef.current
    if (!drawing) return
    const measuredSheets = () => singleSheetImage
      ? [...drawing.querySelectorAll<HTMLElement>('[data-drawing-sheet="single"]')]
      : sheets(drawing)
    const measure = () => {
      const surface = drawing.getBoundingClientRect()
      if (!surface.width || !surface.height) return
      const next = measuredSheets().flatMap((sheet) => {
        const box = sheet.getBoundingClientRect()
        if (!box.width || !box.height) return []
        return [{
          left: ((box.left - surface.left) / surface.width) * 100,
          top: ((box.top - surface.top) / surface.height) * 100,
          width: (box.width / surface.width) * 100,
          height: (box.height / surface.height) * 100,
        }]
      })
      setMeasurement((current) => (
        current?.key === measurementKey && current.boxes.length === next.length
        && current.boxes.every((box, index) => (
          Math.abs(box.left - next[index]!.left) < 0.01
          && Math.abs(box.top - next[index]!.top) < 0.01
          && Math.abs(box.width - next[index]!.width) < 0.01
          && Math.abs(box.height - next[index]!.height) < 0.01
        ))
          ? current
          : { key: measurementKey, boxes: next }
      ))
    }
    // The first measure waits a frame: the sheets are laid out by then, and
    // a synchronous set here would cascade a render.
    const frame = requestAnimationFrame(measure)
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    const watch = () => {
      if (!sizes) return
      sizes.disconnect()
      sizes.observe(drawing)
      for (const sheet of measuredSheets()) sizes.observe(sheet)
    }
    watch()
    // A sheet rendered later is a new child of the drawing.
    const children = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      watch()
      measure()
    })
    children?.observe(drawing, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      sizes?.disconnect()
      children?.disconnect()
    }
  }, [active, drawingRef, measurementKey, pageCount, singleSheetImage])
  const boxes = measurement?.key === measurementKey ? measurement.boxes : []
  if (boxes.length === 0 || boxes.length < pageCount) return null
  // An invalid or not-yet-measured sheet must never borrow page 1's box.
  return (page: number) => Number.isSafeInteger(page) && page > 0 ? boxes[page - 1] ?? null : null
}

/**
 * The place a click on the drawing names: the sheet under it, and where on
 * that sheet. A click that lands on no sheet (the gutter between two, the
 * margin beside one) names nothing, and the placement waits for the next one
 * rather than writing a pin to a place nobody pointed at (review, code 8).
 * A drawing with no sheets of its own (an image, a CAD link) is one page.
 */
export function drawingPlaceFromClick(
  drawing: HTMLElement,
  point: { clientX: number; clientY: number },
): DrawingPlace | null {
  const within = (box: DOMRect) => (
    point.clientX >= box.left && point.clientX <= box.right
    && point.clientY >= box.top && point.clientY <= box.bottom
  )
  const pages = sheets(drawing)
  const index = pages.findIndex((sheet) => within(sheet.getBoundingClientRect()))
  if (pages.length > 0 && index < 0) return null
  const box = (pages[index] ?? drawing).getBoundingClientRect()
  if (!box.width || !box.height) return null
  const percent = (value: number) => Math.min(100, Math.max(0, value))
  return {
    page: index >= 0 ? index + 1 : 1,
    xPercent: percent(((point.clientX - box.left) / box.width) * 100),
    yPercent: percent(((point.clientY - box.top) / box.height) * 100),
  }
}

/** A place on its sheet, as a percent of the whole drawing surface. */
export function drawingPlaceOnSurface(
  place: DrawingPlace,
  boxFor: (page: number) => DrawingPageBox,
): { x: number; y: number } {
  const box = boxFor(place.page)
  return {
    x: box.left + (place.xPercent / 100) * box.width,
    y: box.top + (place.yPercent / 100) * box.height,
  }
}

/** Convert a page-relative saved label offset to the drawing surface's percent space. */
export function drawingLabelOffsetOnSurface(
  offset: LabelOffset,
  box: DrawingPageBox,
): LabelOffset {
  return {
    x: (offset.x / 100) * box.width,
    y: (offset.y / 100) * box.height,
  }
}

/** Convert the drag host's drawing-surface offset back to the saved page convention. */
export function drawingLabelOffsetOnPage(
  offset: LabelOffset,
  box: DrawingPageBox,
): LabelOffset | null {
  if (box.width <= 0 || box.height <= 0
    || !Number.isFinite(box.width) || !Number.isFinite(box.height)
    || !Number.isFinite(offset.x) || !Number.isFinite(offset.y)) return null
  const pageOffset = {
    x: (offset.x / box.width) * 100,
    y: (offset.y / box.height) * 100,
  }
  return Number.isFinite(pageOffset.x) && Number.isFinite(pageOffset.y) ? pageOffset : null
}
