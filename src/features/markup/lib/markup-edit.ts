import type { MarkupEraseBatch, SavedMarkupDraft, Stroke } from '../types'

export interface SavedMarkupEdit {
  threadId: string
  hasCaption: boolean
  prevStrokes: Stroke[]
  nextStrokes: Stroke[]
}

export interface MarkupEraseResult {
  /** Whether the draft array changed (so the caller knows to set state + record). */
  hasDraftChange: boolean
  /** The draft strokes after removal (the same reference when nothing changed). */
  draftAfter: Stroke[]
  /** Per affected saved markup: its prev/next stroke lists for persistence + undo. */
  savedEdits: SavedMarkupEdit[]
}

/**
 * Pure computation behind the eraser. Given one eraser drag's batch (the draft
 * stroke indices and the per-markup saved stroke indices it crossed) plus the
 * current draft and saved markups, work out the resulting draft array and, for
 * each touched saved markup, its prev → next stroke lists. No state, no I/O -
 * the caller persists `nextStrokes` and keeps `prevStrokes` for undo. Unknown
 * markup ids are skipped.
 */
export function computeMarkupEraseResult(
  batch: MarkupEraseBatch,
  draftStrokes: Stroke[],
  savedMarkups: SavedMarkupDraft[],
): MarkupEraseResult {
  const hasDraftChange = batch.draftIndices.length > 0
  const dropDraft = new Set(batch.draftIndices)
  const draftAfter = hasDraftChange ? draftStrokes.filter((_, idx) => !dropDraft.has(idx)) : draftStrokes

  const savedEdits = batch.saved.flatMap(({ markupId, strokeIndices }): SavedMarkupEdit[] => {
    const markup = savedMarkups.find((m) => m.id === markupId)
    if (!markup) return []
    const remove = new Set(strokeIndices)
    const nextStrokes = markup.strokes.filter((_, idx) => !remove.has(idx))
    return [{ threadId: markupId, hasCaption: markup.hasCaption, prevStrokes: markup.strokes, nextStrokes }]
  })

  return { hasDraftChange, draftAfter, savedEdits }
}
