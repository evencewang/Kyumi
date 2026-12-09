import { DraftRuntimeError } from '../drafts-runtime-client'

/** A write refused because the draft was sent: one line wherever it is worded (the Files region's own). */
export const DRAFT_IN_REVIEW_LINE = 'Locked while in review. Withdraw to change it.'

/**
 * The §6 lines every surface of a draft shares (the drafts window, the Files
 * region, the up-rev windows): one copy, imported, never retyped. The error
 * envelope never names these codes in a response schema, so the lines are
 * taken from §6 by hand.
 */
export const DRAFT_SHARED_LINES = {
  DRAFT_STATE_CONFLICT: 'The draft changed. Refresh and try again.',
  DRAFTS_UNAVAILABLE: 'Drafts are unavailable. Try again.',
  FILE_GROUPED: 'This file already belongs to another node.',
  FILESET_INCOMPLETE: 'That file changed. Pick it again.',
} as const

/** A file taken off a draft or Revision 1 that did not go. */
export const REMOVE_FAILED_LINE = 'Couldn’t remove this file. Try again.'

/** A send whose draft holds related files alone (Jimmy 8 Oct, 1A): the commit window's own Files line. */
export const RELATED_ALONE_LINE = 'Add a model or drawing to go with related files.'

/** A send whose draft holds nothing (batch 03, 8 Oct): the commit window's own Files line. */
export function emptyRevisionLine(toRevision: number | null): string {
  return `Add the files for ${toRevision === null ? 'this revision' : `Rev ${toRevision}`}, or close to keep the draft.`
}

function detailRevision(details: unknown): number | null {
  if (!details || typeof details !== 'object') return null
  const value = (details as { to_revision?: unknown }).to_revision
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

/**
 * A send refused because its revision would hold no model and no drawing
 * (batch 03, 03g): related files alone, or nothing at all, the number read
 * from `details.to_revision`. Null for any other code.
 */
export function emptyReleaseLine(code: string | null, details: unknown): string | null {
  if (code === 'related_files_remain') return RELATED_ALONE_LINE
  if (code === 'release_files_empty') return emptyRevisionLine(detailRevision(details))
  return null
}

// The drafts codes the drafts window and the bar word (contract §6).
const LINES: Record<string, string> = {
  DRAFT_STATE_CONFLICT: DRAFT_SHARED_LINES.DRAFT_STATE_CONFLICT,
  DRAFTS_UNAVAILABLE: DRAFT_SHARED_LINES.DRAFTS_UNAVAILABLE,
  DRAFT_RENAME_FORBIDDEN: 'Only the starter or the org owner can rename this draft.',
  DRAFT_DELETE_FORBIDDEN: 'Only the starter or the org owner can delete this draft.',
  PROJECT_IMPORTING: 'The project is still importing.',
  draft_in_review: DRAFT_IN_REVIEW_LINE,
  // The server's own §6 words since R336: a node may be born past Rev 1.
  rev1_empty: "Add the model to the node's first revision first.",
  // Batch 03: the New draft window's Based on names another node's revision.
  base_revision_invalid: "Pick one of this node's revisions.",
  // Fallback only: the commit window keeps Next off for related files alone.
  related_files_remain: RELATED_ALONE_LINE,
  // `target_taken` is the Becomes field's own line (03b), never a toast: it
  // reads `details.latest`, so it has no fixed line here.
}

/** One line for a refused drafts command (principle 13): its §6 words, else the retry line. */
export function draftRefusalLine(error: unknown, fallback: string): string {
  if (!(error instanceof DraftRuntimeError)) return fallback
  return emptyReleaseLine(error.code, error.details) ?? LINES[error.code] ?? fallback
}

/** A command whose answer never came back may have landed: it is sent again as it was. */
export function draftAnswerLost(error: unknown): boolean {
  return error instanceof DraftRuntimeError && error.certainty === 'uncertain'
}
