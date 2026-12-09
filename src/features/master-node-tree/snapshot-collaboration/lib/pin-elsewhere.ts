import type { IssueProjectionWire } from '@/features/_shared'
import type { CadIssueListTileSet } from '@/features/cad-viewer-pins'

/** The "On 2D" tiles' words and the opened Issue's line for a pin on this revision's drawing (49 8A, PK21 A). */
export const PINNED_ON_THE_DRAWING = 'Pinned on the drawing'
/** A fold Issue whose pin sits on a draft's model (49 8A, PK21 A). */
export const PINNED_ON_THE_DRAFT_MODEL = 'Pinned on the draft model'

/**
 * Where the opened Issue's pin sits when it is off the model on show, on a 3D screen (card 5.2b; 47.4, 49 8A, PK21 A),
 * from the lab list's set that holds it as last read: the "On 2D" row is this revision's own drawing (58.9 A); a fold
 * Issue with a pin reads where that pin is, the draft model or a drawing (an older revision's or a draft's; 3.11e
 * leaves those in the fold). Null for an Issue pinned here, on an older revision (its own "Pinned on rev N", 5.6), or
 * pinned nowhere: those keep the line they have.
 */
export function pinElsewhereLine(
  set: CadIssueListTileSet | null,
  issue: Pick<IssueProjectionWire, 'pin_target' | 'pin_draft_label'>,
): string | null {
  if (set === 'onDrawing') return PINNED_ON_THE_DRAWING
  if (set !== 'unpinned') return null
  if (issue.pin_target === 'model' && issue.pin_draft_label) return PINNED_ON_THE_DRAFT_MODEL
  if (issue.pin_target === 'drawing') return PINNED_ON_THE_DRAWING
  return null
}
