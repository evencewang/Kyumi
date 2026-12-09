import type {
  MarkupColor,
  MarkupLegacyColor,
  MarkupMode,
  MarkupStrokeKind,
  MarkupToolId,
  MarkupToolPref,
  MarkupToolPrefs,
} from '../types'

/**
 * Colour and width vocabulary shared by the parser, the overlay and the
 * toolbar dropdowns (Jimmy, 18 Sep 2026, D25-3). Pen, arrow and shapes take the
 * full ink palette; the highlighter takes pale tints and a much wider nib.
 */

/** The two colour names older records stored, resolved to the ink they drew. */
const LEGACY_COLOR_HEX: Record<MarkupLegacyColor, string> = {
  black: '#111827',
  red: '#dc2626',
}

/** Pen, arrow and shape swatches (plus a custom colour beside them). */
export const MARKUP_INK_PALETTE = [
  '#111827',
  '#dc2626',
  '#ea580c',
  '#facc15',
  '#16a34a',
  '#2563eb',
  '#7c3aed',
] as const

/** Highlighter tints (plus a custom colour beside them). */
export const MARKUP_HIGHLIGHTER_PALETTE = [
  '#facc15',
  '#4ade80',
  '#f9a8d4',
  '#7dd3fc',
  '#fdba74',
] as const

/** Highlighter ink is translucent and sits under every other stroke. */
export const MARKUP_HIGHLIGHTER_OPACITY = 0.45

export interface MarkupWidthRange {
  min: number
  max: number
  step: number
}

export const MARKUP_INK_WIDTH: MarkupWidthRange = { min: 1, max: 6, step: 0.5 }
export const MARKUP_HIGHLIGHTER_WIDTH: MarkupWidthRange = { min: 4, max: 24, step: 1 }

/**
 * Text (Jimmy, 18 Sep 2026, D25-1): one font, a colour and a size. The dropdown
 * offers these six sizes; the parser reads any integer 8..72 so a record written
 * by a later size list still renders. A text stroke's `width` is always 1 - the
 * stored shape keeps it, and the database still requires it.
 */
export const MARKUP_TEXT_SIZES = [10, 12, 14, 18, 24, 32] as const
export const MARKUP_TEXT_MIN_FONT_SIZE = 8
export const MARKUP_TEXT_MAX_FONT_SIZE = 72
export const MARKUP_TEXT_MAX_LENGTH = 500
export const MARKUP_TEXT_STROKE_WIDTH = 1

export function markupWidthRange(kind: MarkupStrokeKind | MarkupToolId): MarkupWidthRange {
  return kind === 'highlighter' ? MARKUP_HIGHLIGHTER_WIDTH : MARKUP_INK_WIDTH
}

export function markupPalette(tool: MarkupToolId): readonly string[] {
  return tool === 'highlighter' ? MARKUP_HIGHLIGHTER_PALETTE : MARKUP_INK_PALETTE
}

export const DEFAULT_MARKUP_TOOL_PREFS: MarkupToolPrefs = {
  pen: { color: '#111827', width: 3 },
  highlighter: { color: '#facc15', width: 12 },
  arrow: { color: '#dc2626', width: 3 },
  shape: { color: '#dc2626', width: 2, kind: 'rect' },
  text: { color: '#111827', fontSize: 14 },
}

/** A stored (or user-supplied) font size, kept inside the dropdown's list. */
export function normalizeMarkupFontSize(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  return MARKUP_TEXT_SIZES.includes(value as (typeof MARKUP_TEXT_SIZES)[number]) ? value : null
}

/** A font size as the parser reads it: any integer inside the stored range. */
export function isMarkupStoredFontSize(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= MARKUP_TEXT_MIN_FONT_SIZE
    && value <= MARKUP_TEXT_MAX_FONT_SIZE
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

export function isMarkupHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value)
}

/**
 * A stored colour: a legacy name, kept EXACTLY as stored, or a `#rrggbb` hex,
 * lowercased. Legacy names are never rewritten to hex here - a saved record is
 * re-serialised through this parser for the optimistic-concurrency check, and
 * rewriting its colour would no longer match the geometry the server holds.
 */
export function parseStoredMarkupColor(value: unknown): MarkupColor | null {
  if (typeof value !== 'string') return null
  if (value in LEGACY_COLOR_HEX) return value
  return isMarkupHexColor(value) ? value.toLowerCase() : null
}

/**
 * The renderer's colour resolver (this replaced the two-entry `COLOR_MAP`):
 * a legacy name becomes its hex, a hex stays itself, anything else falls back
 * to black so a stroke is never invisible.
 */
export function resolveMarkupColor(color: MarkupColor): string {
  if (typeof color === 'string' && color in LEGACY_COLOR_HEX) {
    return LEGACY_COLOR_HEX[color as MarkupLegacyColor]
  }
  return isMarkupHexColor(color) ? color.toLowerCase() : LEGACY_COLOR_HEX.black
}

/** Which tool's colour + width a drawing mode uses. Erase keeps the pen's. */
export function markupToolIdForMode(mode: MarkupMode): MarkupToolId {
  if (mode === 'highlighter' || mode === 'arrow' || mode === 'text') return mode
  if (mode === 'rect' || mode === 'ellipse') return 'shape'
  return 'pen'
}

function clampWidth(value: unknown, tool: Exclude<MarkupToolId, 'text'>): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const { min, max, step } = markupWidthRange(tool)
  if (value < min || value > max) return null
  return Math.round(value / step) * step
}

/**
 * Keep a stored (or user-supplied) tool preference inside its own vocabulary.
 * Every branch builds fresh objects: the defaults are a module-level constant
 * and a caller that patched a returned tool would otherwise change them for
 * every later reader.
 */
export function normalizeMarkupToolPrefs(value: unknown): MarkupToolPrefs {
  const stored = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const readTool = (tool: Exclude<MarkupToolId, 'text'>): MarkupToolPref => {
    const raw = stored[tool]
    const { color, width } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const clamped = clampWidth(width, tool)
    return {
      color: isMarkupHexColor(color) ? color.toLowerCase() : DEFAULT_MARKUP_TOOL_PREFS[tool].color,
      width: clamped ?? DEFAULT_MARKUP_TOOL_PREFS[tool].width,
    }
  }
  const storedShape = (typeof stored.shape === 'object' && stored.shape !== null
    ? stored.shape
    : {}) as Record<string, unknown>
  const storedText = (typeof stored.text === 'object' && stored.text !== null
    ? stored.text
    : {}) as Record<string, unknown>
  return {
    pen: readTool('pen'),
    highlighter: readTool('highlighter'),
    arrow: readTool('arrow'),
    shape: {
      ...readTool('shape'),
      kind: storedShape.kind === 'ellipse' || storedShape.kind === 'rect'
        ? storedShape.kind
        : DEFAULT_MARKUP_TOOL_PREFS.shape.kind,
    },
    text: {
      color: isMarkupHexColor(storedText.color)
        ? storedText.color.toLowerCase()
        : DEFAULT_MARKUP_TOOL_PREFS.text.color,
      fontSize: normalizeMarkupFontSize(storedText.fontSize) ?? DEFAULT_MARKUP_TOOL_PREFS.text.fontSize,
    },
  }
}
