import { DRAFT_IN_REVIEW_LINE, DRAFT_SHARED_LINES, REMOVE_FAILED_LINE } from '@/features/drafts'

/**
 * The Files region's one refusal table (contract §6): every file write and
 * remove in the region, the 2D/3D slots and Related alike, reads its line
 * here. A settled refusal offers no Retry; the transport's own message never
 * shows (principle 12).
 */
const LINES: Record<string, string> = {
  revision_read_only: 'Only the first revision, while open, takes file changes.',
  draft_in_review: DRAFT_IN_REVIEW_LINE,
  ...DRAFT_SHARED_LINES,
  REVISION_STATE_CONFLICT: 'The revision changed. Refresh and try again.',
  RESOURCE_NOT_FOUND: 'That file is gone.',
  file_on_draft: 'This file is on a draft. Take it off the draft first.',
  related_files_remain: 'The related files need a model or drawing beside them. '
    + 'Replace this file instead, or delete them first.',
  // A refusal about the file's TYPE: the same file meets it again, so neither
  // offers a retry (R334, R336, contract §6).
  FILE_EXTENSION_MISMATCH: 'Choose a file in the same format as the existing file.',
  file_extension_mismatch: 'Choose a file in the same format as the existing file.',
}

/** The codes a second try can pass: the service was away, not the command refused. */
const PASSING = new Set(['DRAFTS_UNAVAILABLE'])

export const UPLOAD_FAILED_LINE = 'Couldn’t upload. Try again.'
export { REMOVE_FAILED_LINE }

export interface FileRefusal {
  line: string
  /** False for a refusal the same command meets again: no Retry is offered. */
  retryable: boolean
}

function codeOf(error: unknown): string | null {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null
  return typeof code === 'string' ? code : null
}

/**
 * The line for a failed file write. `VALIDATION_ERROR` reads the caller's
 * wrong-type line; an unknown failure the caller's retry line, with Retry.
 */
export function fileRefusal(
  error: unknown,
  { unknown, validation }: { unknown: string; validation?: string },
): FileRefusal {
  const code = codeOf(error)
  // The server spells this one either way (`validation_error` from the file
  // routes, `VALIDATION_ERROR` from the older ones): one refusal, one line.
  if (code?.toUpperCase() === 'VALIDATION_ERROR' && validation) {
    return { line: validation, retryable: false }
  }
  const line = code ? LINES[code] : undefined
  if (!line) return { line: unknown, retryable: true }
  return { line, retryable: PASSING.has(code!) }
}
