/**
 * The archive's own reading: how long its Undo stands, and the line the
 * toast says. The window is shared, so the version the Undo needs is held
 * for exactly as long as the Undo is offered.
 */

import { UNDO_TOAST_MS } from '@/features/cad-viewer-toasts'

/** The archive toast's life, and the window its Undo can be pressed in (R127). */
export const ISSUE_ARCHIVE_UNDO_MS = UNDO_TOAST_MS

/** "Issue archived", or with the tasks the archive scrapped (R127). */
export function issueArchivedLine(scrapped: number): string {
  if (!scrapped) return 'Issue archived'
  return `Issue archived · ${scrapped} ${scrapped === 1 ? 'task' : 'tasks'} scrapped`
}

/**
 * What the archive scrapped, read from its own answer: the tasks the Issue
 * now counts as scrapped, less the ones already scrapped when the press was
 * made (parity 8). The list's open count is read before the command and can
 * be out of date by the time the server answers. A host whose answer carries
 * no counts says nothing about tasks.
 */
export function issueArchiveScrapped(
  before: { open: number; completed: number; scrapped: number } | null | undefined,
  after: { open: number; completed: number; scrapped: number } | null | undefined,
): number {
  if (!after) return 0
  return Math.max(0, after.scrapped - (before?.scrapped ?? 0))
}
