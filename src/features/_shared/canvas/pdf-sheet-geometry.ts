export interface DrawingView {
  zoom: number
  pan: { x: number; y: number }
}

export interface SheetBounds {
  left: number
  top: number
  width: number
  height: number
}

export interface DrawingGeometry {
  drawing: SheetBounds
  viewport: SheetBounds
}

const center = (bounds: SheetBounds) => ({
  x: bounds.left + bounds.width / 2,
  y: bounds.top + bounds.height / 2,
})

/** Screen-space overlap, with deterministic center-distance/document-order ties. */
export function currentPdfSheet(pages: readonly SheetBounds[], viewport: SheetBounds): number | null {
  const target = center(viewport)
  let selected: number | null = null
  let greatestOverlap = -1
  let nearestDistance = Infinity
  pages.forEach((page, index) => {
    const width = Math.max(0, Math.min(page.left + page.width, viewport.left + viewport.width) - Math.max(page.left, viewport.left))
    const height = Math.max(0, Math.min(page.top + page.height, viewport.top + viewport.height) - Math.max(page.top, viewport.top))
    const overlap = width * height
    const point = center(page)
    const distance = Math.hypot(point.x - target.x, point.y - target.y)
    if (overlap > greatestOverlap || (overlap === greatestOverlap && distance < nearestDistance)) {
      selected = index
      greatestOverlap = overlap
      nearestDistance = distance
    }
  })
  return selected
}

/** Change the existing whole-document transform; never change annotation space. */
export function fitPdfSheet(
  page: SheetBounds,
  drawing: SheetBounds,
  viewport: SheetBounds,
  view: DrawingView,
): DrawingView | null {
  if (page.width <= 0 || page.height <= 0 || viewport.width <= 80 || viewport.height <= 80) return null
  const zoom = Math.max(25, Math.min(300, view.zoom * Math.min(
    (viewport.width - 80) / page.width,
    (viewport.height - 80) / page.height,
  )))
  const ratio = zoom / view.zoom
  const origin = center(drawing)
  const target = center(viewport)
  const point = center(page)
  return {
    zoom,
    pan: {
      x: view.pan.x + target.x - (origin.x + (point.x - origin.x) * ratio),
      y: view.pan.y + target.y - (origin.y + (point.y - origin.y) * ratio),
    },
  }
}
