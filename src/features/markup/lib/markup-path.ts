import { getStroke } from 'perfect-freehand'
import type { MarkupStrokeKind } from '../types'

/**
 * Geometry helpers for freehand markup strokes.
 *
 * Strokes are stored as `points` in PERCENT coordinates ([x%, y%], 0..100) so
 * they stay resolution-independent. perfect-freehand, however, needs a UNIFORM
 * coordinate space - its circular pen nib turns into an ellipse if x and y are
 * scaled differently (which they are inside the overlay's
 * `preserveAspectRatio="none"` box on a non-square page). So every function here
 * takes the overlay's measured pixel size `(w, h)` and works in pixel space,
 * converting percent → px internally. Storage stays percent; only rendering and
 * hit-testing happen in px.
 */

export interface StrokeLike {
  /** Absent means `pen` (see types.ts). */
  kind?: MarkupStrokeKind
  width: number
  points: Array<[number, number]> // percent coords [x%, y%]
  /** Text boxes only: the content and its px size on the unzoomed page. */
  text?: string
  fontSize?: number
}

/** Points sampled around an ellipse when it is measured or hit-tested. */
const ELLIPSE_SAMPLES = 48

/**
 * perfect-freehand `size` (full nib diameter, px) for a UI width of 1..6.
 * Tuned so a mid width (~3) reads like a medium ink pen at default zoom.
 */
export const MARKUP_SIZE_SCALE = 2.2

/** Default eraser pickup radius, in px, around the pointer. */
export const ERASER_RADIUS_PX = 7

function toPx(point: [number, number], w: number, h: number): [number, number] {
  return [(point[0] / 100) * w, (point[1] / 100) * h]
}

const average = (a: number, b: number): number => (a + b) / 2

/**
 * Vendored from the perfect-freehand README: turns the outline points returned
 * by `getStroke` into an SVG path string using mid-point quadratic curves.
 * Not exported by the package itself.
 */
function outlineToSvgPath(points: number[][]): string {
  const len = points.length
  if (len < 4) {
    // Degenerate (a tap / very short flick): draw the raw outline so the mark
    // doesn't vanish. perfect-freehand still returns a small ring here.
    if (len === 0) return ''
    return `M ${points.map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' L ')} Z`
  }

  let a = points[0]
  let b = points[1]
  const c = points[2]
  let result = `M${a[0].toFixed(2)},${a[1].toFixed(2)} Q${b[0].toFixed(2)},${b[1].toFixed(
    2,
  )} ${average(b[0], c[0]).toFixed(2)},${average(b[1], c[1]).toFixed(2)} T`

  for (let i = 2, max = len - 1; i < max; i++) {
    a = points[i]
    b = points[i + 1]
    result += `${average(a[0], b[0]).toFixed(2)},${average(a[1], b[1]).toFixed(2)} `
  }

  return `${result}Z`
}

/**
 * Render a stroke to an SVG path string (a filled outline polygon) sized for an
 * overlay of `w` × `h` px. Returns '' when the stroke or the size is empty.
 */
export function strokeOutlinePath(stroke: StrokeLike, w: number, h: number): string {
  if (stroke.points.length === 0 || w <= 0 || h <= 0) return ''
  const pxPoints = stroke.points.map((p) => toPx(p, w, h))
  const outline = getStroke(pxPoints, {
    size: strokeThicknessPx(stroke),
    thinning: 0.55,
    smoothing: 0.6,
    streamline: 0.5,
    simulatePressure: false,
    last: true,
  })
  return outlineToSvgPath(outline as number[][])
}

export interface TwoPointBoxPx {
  x: number
  y: number
  width: number
  height: number
  cx: number
  cy: number
  rx: number
  ry: number
}

/** The px box spanned by a two-point stroke's press and release points. */
export function twoPointBoxPx(stroke: StrokeLike, w: number, h: number): TwoPointBoxPx | null {
  if (stroke.points.length < 2 || w <= 0 || h <= 0) return null
  const [ax, ay] = toPx(stroke.points[0], w, h)
  const [bx, by] = toPx(stroke.points[1], w, h)
  const x = Math.min(ax, bx)
  const y = Math.min(ay, by)
  const width = Math.abs(bx - ax)
  const height = Math.abs(by - ay)
  return { x, y, width, height, cx: x + width / 2, cy: y + height / 2, rx: width / 2, ry: height / 2 }
}

export interface ArrowGeometryPx {
  x1: number
  y1: number
  x2: number
  y2: number
  /** The filled head at the release point, as an SVG polygon `points` string. */
  head: string
}

/**
 * An arrow: the shaft from the press point to the release point, plus a filled
 * triangular head at the release point, sized from the stroke width.
 */
export function arrowGeometryPx(stroke: StrokeLike, w: number, h: number): ArrowGeometryPx | null {
  if (stroke.points.length < 2 || w <= 0 || h <= 0) return null
  const [x1, y1] = toPx(stroke.points[0], w, h)
  const [x2, y2] = toPx(stroke.points[1], w, h)
  const dx = x2 - x1
  const dy = y2 - y1
  const length = Math.hypot(dx, dy)
  const headLength = Math.max(6, strokeThicknessPx(stroke) * 2.6)
  if (length === 0) return { x1, y1, x2, y2, head: `${x2},${y2} ${x2},${y2} ${x2},${y2}` }
  const ux = dx / length
  const uy = dy / length
  const halfWidth = headLength * 0.5
  const baseX = x2 - ux * headLength
  const baseY = y2 - uy * headLength
  const head = [
    `${x2.toFixed(2)},${y2.toFixed(2)}`,
    `${(baseX - uy * halfWidth).toFixed(2)},${(baseY + ux * halfWidth).toFixed(2)}`,
    `${(baseX + uy * halfWidth).toFixed(2)},${(baseY - ux * halfWidth).toFixed(2)}`,
  ].join(' ')
  return { x1, y1, x2, y2, head }
}

/** A text box wraps at this share of the page width (Jimmy, 18 Sep 2026). */
export const MARKUP_TEXT_MAX_WIDTH_RATIO = 0.6
/** The line box a placed text renders at, as a multiple of its font size. */
export const MARKUP_TEXT_LINE_HEIGHT = 1.25
/**
 * Mean glyph advance as a share of the font size. The app sans is proportional,
 * so the eraser's box is an ESTIMATE of the rendered rectangle rather than a
 * measurement: measuring would mean laying every box out on each eraser move.
 */
const MARKUP_TEXT_CHAR_WIDTH_RATIO = 0.55

export interface TextBoxPx {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The px rectangle a text box occupies: anchored at its single point (top left),
 * wrapping at 60% of the page width. Returns null for anything but a text box.
 */
export function textBoxPx(stroke: StrokeLike, w: number, h: number): TextBoxPx | null {
  if (stroke.kind !== 'text' || !stroke.text || !stroke.fontSize) return null
  if (stroke.points.length === 0 || w <= 0 || h <= 0) return null
  const [x, y] = toPx(stroke.points[0], w, h)
  const maxWidth = w * MARKUP_TEXT_MAX_WIDTH_RATIO
  const charWidth = stroke.fontSize * MARKUP_TEXT_CHAR_WIDTH_RATIO
  let widest = charWidth
  let rows = 0
  for (const line of stroke.text.split('\n')) {
    const lineWidth = line.length * charWidth
    widest = Math.max(widest, Math.min(lineWidth, maxWidth))
    rows += Math.max(1, Math.ceil(lineWidth / maxWidth))
  }
  return { x, y, width: widest, height: rows * stroke.fontSize * MARKUP_TEXT_LINE_HEIGHT }
}

/** The px thickness a stroke is drawn at - the same scale for every kind. */
export function strokeThicknessPx(stroke: StrokeLike): number {
  return Math.max(1, stroke.width * MARKUP_SIZE_SCALE)
}

/**
 * The polyline the eraser measures against: the drawn points for the freehand
 * and arrow kinds, the four edges of a rectangle, and a sampled outline for an
 * ellipse. Working in one polyline keeps every kind on one distance routine.
 */
function hitPolylinePx(stroke: StrokeLike, w: number, h: number): Array<[number, number]> {
  if (stroke.kind === 'rect' || stroke.kind === 'ellipse') {
    const box = twoPointBoxPx(stroke, w, h)
    if (!box) return stroke.points.map((point) => toPx(point, w, h))
    if (stroke.kind === 'rect') {
      const { x, y, width, height } = box
      return [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]]
    }
    const points: Array<[number, number]> = []
    for (let i = 0; i <= ELLIPSE_SAMPLES; i++) {
      const angle = (i / ELLIPSE_SAMPLES) * Math.PI * 2
      points.push([box.cx + box.rx * Math.cos(angle), box.cy + box.ry * Math.sin(angle)])
    }
    return points
  }
  return stroke.points.map((point) => toPx(point, w, h))
}

function pointToSegmentDistance(
  p: [number, number],
  a: [number, number],
  b: [number, number],
): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1])
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

/**
 * Shortest distance (px) from a percent-space point to a stroke's polyline,
 * measured in the overlay's pixel space so it is aspect-correct.
 */
export function distanceToStrokePx(
  point: [number, number],
  stroke: StrokeLike,
  w: number,
  h: number,
): number {
  if (stroke.points.length === 0 || w <= 0 || h <= 0) return Infinity
  const pts = hitPolylinePx(stroke, w, h)
  const p = toPx(point, w, h)
  if (pts.length === 1) return Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1])
  let min = Infinity
  for (let i = 0; i < pts.length - 1; i++) {
    min = Math.min(min, pointToSegmentDistance(p, pts[i], pts[i + 1]))
  }
  return min
}

/**
 * True when the eraser at `point` (percent coords) should remove `stroke`.
 * The threshold includes the stroke's half-thickness so thicker strokes are
 * easier to catch.
 */
export function isStrokeHit(
  point: [number, number],
  stroke: StrokeLike,
  w: number,
  h: number,
  eraserRadiusPx: number = ERASER_RADIUS_PX,
): boolean {
  // A text box is solid: the eraser takes it when the pointer is inside the
  // rectangle it renders in, not when it is near an outline.
  const box = textBoxPx(stroke, w, h)
  if (box) {
    const [px, py] = [(point[0] / 100) * w, (point[1] / 100) * h]
    return px >= box.x && px <= box.x + box.width && py >= box.y && py <= box.y + box.height
  }
  const halfThickness = strokeThicknessPx(stroke) / 2
  return distanceToStrokePx(point, stroke, w, h) <= eraserRadiusPx + halfThickness
}
