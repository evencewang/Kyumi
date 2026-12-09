/** Legacy stored colour names. New strokes store lowercase `#rrggbb` hex. */
export type MarkupLegacyColor = 'black' | 'red'
/** A stroke colour as stored: a legacy name, or a lowercase `#rrggbb` hex. */
export type MarkupColor = string

/** What a stroke is. Absent on records written before 25b, and means `pen`. */
export type MarkupStrokeKind = 'pen' | 'highlighter' | 'arrow' | 'rect' | 'ellipse' | 'text'

/** The two-point kinds: drawn from a press point to a release point. */
export type MarkupTwoPointKind = Extract<MarkupStrokeKind, 'arrow' | 'rect' | 'ellipse'>

export type MarkupMode = MarkupStrokeKind | 'erase'

export interface Stroke {
  /** Absent means `pen`, so every record written before 25b keeps reading. */
  kind?: MarkupStrokeKind
  color: MarkupColor
  width: number
  points: Array<[number, number]> // percent coordinates [x, y]
  /** Text boxes only (`kind: 'text'`): the content, 1..500 characters. */
  text?: string
  /** Text boxes only: the px size on the unzoomed page, an integer 8..72. */
  fontSize?: number
}

/** A placed text box, addressed inside the draft (`markupId: null`) or a record. */
export interface MarkupTextTarget {
  /** The saved markup's thread id, or null for the local draft. */
  markupId: string | null
  index: number
}

/** The tools that own a stored preference. Text keeps a size, not a width. */
export type MarkupToolId = 'pen' | 'highlighter' | 'arrow' | 'shape' | 'text'

export interface MarkupToolPref {
  color: string
  width: number
}

export interface MarkupShapeToolPref extends MarkupToolPref {
  kind: 'rect' | 'ellipse'
}

/** The Text tool's preference: one font, so a colour and a size (Jimmy, D25-1). */
export interface MarkupTextToolPref {
  color: string
  fontSize: number
}

export interface MarkupToolPrefs {
  pen: MarkupToolPref
  highlighter: MarkupToolPref
  arrow: MarkupToolPref
  shape: MarkupShapeToolPref
  text: MarkupTextToolPref
}

/** Everything one tool's dropdown can change, in one patch shape. */
export type MarkupToolPrefPatch = Partial<MarkupShapeToolPref & MarkupTextToolPref>

export interface SavedMarkupDraft {
  id: string
  strokes: Stroke[]
  hasCaption: boolean
  /** Creator metadata drives the standalone-delete affordance; absent is deny-by-default. */
  createdBy?: string | null
}

/** What one eraser drag removed: draft strokes by index + saved strokes by markup. */
export interface MarkupEraseBatch {
  draftIndices: number[]
  saved: Array<{ markupId: string; strokeIndices: number[] }>
}
