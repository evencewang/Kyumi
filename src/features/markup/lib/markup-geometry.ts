import type { MarkupStrokeKind, Stroke } from '../types'
import {
  MARKUP_TEXT_MAX_LENGTH,
  isMarkupStoredFontSize,
  markupWidthRange,
  parseStoredMarkupColor,
} from './markup-tools'

export const MARKUP_MAX_GEOMETRY_BYTES = 1024 * 1024
export const MARKUP_MAX_STROKES = 100
export const MARKUP_MAX_POINTS_PER_STROKE = 2_000
export const MARKUP_MAX_TOTAL_POINTS = 10_000

const MARKUP_STROKE_KINDS = new Set<MarkupStrokeKind>(['pen', 'highlighter', 'arrow', 'rect', 'ellipse', 'text'])
/** Arrows, rectangles and ellipses are defined by exactly their two corners. */
const MARKUP_TWO_POINT_KINDS = new Set<MarkupStrokeKind>(['arrow', 'rect', 'ellipse'])

export interface MarkupGeometry extends Record<string, unknown> {
  strokes: Stroke[]
  hasCaption: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function serializedByteLength(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) return null
    return new TextEncoder().encode(serialized).byteLength
  } catch {
    return null
  }
}

function parseStrokeKind(value: unknown): MarkupStrokeKind | null {
  return typeof value === 'string' && MARKUP_STROKE_KINDS.has(value as MarkupStrokeKind)
    ? (value as MarkupStrokeKind)
    : null
}

function parsePoint(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const [x, y] = value
  if (
    typeof x !== 'number'
    || typeof y !== 'number'
    || !Number.isFinite(x)
    || !Number.isFinite(y)
    || x < 0
    || x > 100
    || y < 0
    || y > 100
  ) {
    return null
  }
  return [x, y]
}

function parseStroke(value: unknown): Stroke | null {
  if (!isRecord(value)) return null
  if (!Object.keys(value).every((key) => (
    key === 'kind' || key === 'color' || key === 'width' || key === 'points'
    || key === 'text' || key === 'fontSize'
  ))) {
    return null
  }

  const { kind, color, width, points, text, fontSize } = value
  // An absent `kind` is a pre-25b pen stroke and stays absent, so a record that
  // was written before this batch re-serialises to exactly the bytes it holds.
  const parsedKind = kind === undefined ? null : parseStrokeKind(kind)
  if (kind !== undefined && !parsedKind) return null
  const effectiveKind: MarkupStrokeKind = parsedKind ?? 'pen'

  const parsedColor = parseStoredMarkupColor(color)
  if (!parsedColor || typeof width !== 'number' || !Number.isFinite(width)) return null
  const { min, max, step } = markupWidthRange(effectiveKind)
  if (width < min || width > max || !Number.isInteger(width / step)) return null
  if (!Array.isArray(points) || points.length === 0 || points.length > MARKUP_MAX_POINTS_PER_STROKE) return null
  if (MARKUP_TWO_POINT_KINDS.has(effectiveKind) && points.length !== 2) return null
  // `text` and `fontSize` belong to a text box and to nothing else, and a text
  // box needs both, one anchor point, and content that is not only whitespace.
  // The stored string is kept EXACTLY as stored (see parseStoredMarkupColor):
  // a record is re-serialised through this parser for the optimistic-concurrency
  // check, so trimming here would no longer match the geometry the server holds.
  if (effectiveKind === 'text') {
    if (typeof text !== 'string' || !isMarkupStoredFontSize(fontSize)) return null
    if (text.length < 1 || text.length > MARKUP_TEXT_MAX_LENGTH || text.trim().length === 0) return null
    if (points.length !== 1) return null
  } else if (text !== undefined || fontSize !== undefined) {
    return null
  }

  const parsedPoints: Array<[number, number]> = []
  for (const point of points) {
    const parsed = parsePoint(point)
    if (!parsed) return null
    parsedPoints.push(parsed)
  }

  if (effectiveKind === 'text') {
    return {
      kind: 'text',
      color: parsedColor,
      width,
      points: parsedPoints,
      text: text as string,
      fontSize: fontSize as number,
    }
  }
  return parsedKind
    ? { kind: parsedKind, color: parsedColor, width, points: parsedPoints }
    : { color: parsedColor, width, points: parsedPoints }
}

/**
 * Strictly parse persisted freehand geometry into a fresh, render-safe value.
 * Invalid or over-budget input returns null and must be ignored by callers.
 */
export function parseMarkupGeometry(value: unknown): MarkupGeometry | null {
  if (!isRecord(value)) return null
  if (!Object.keys(value).every((key) => key === 'strokes' || key === 'hasCaption')) return null

  const { strokes, hasCaption = false } = value
  if (!Array.isArray(strokes) || strokes.length > MARKUP_MAX_STROKES || typeof hasCaption !== 'boolean') return null

  const parsedStrokes: Stroke[] = []
  let totalPoints = 0
  for (const stroke of strokes) {
    const parsed = parseStroke(stroke)
    if (!parsed) return null
    totalPoints += parsed.points.length
    if (totalPoints > MARKUP_MAX_TOTAL_POINTS) return null
    parsedStrokes.push(parsed)
  }

  // Measure only after structural/count guards bound traversal work. Measuring
  // attacker-controlled JSON first would itself permit an oversized-input freeze.
  const byteLength = serializedByteLength(value)
  if (byteLength === null || byteLength > MARKUP_MAX_GEOMETRY_BYTES) return null

  return { strokes: parsedStrokes, hasCaption }
}

export function parseMarkupStrokes(value: unknown): Stroke[] | null {
  return parseMarkupGeometry({ strokes: value, hasCaption: false })?.strokes ?? null
}

export function createMarkupGeometry(strokes: unknown, hasCaption: boolean): MarkupGeometry | null {
  return parseMarkupGeometry({ strokes, hasCaption })
}

export function appendMarkupPoint(stroke: Stroke, point: [number, number]): Stroke {
  if (stroke.points.length >= MARKUP_MAX_POINTS_PER_STROKE) return stroke
  return { ...stroke, points: [...stroke.points, point] }
}
