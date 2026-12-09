import { useEffect, useMemo, useState } from 'react'

import type { IssueListFilters } from './issue-list-options'

/** How long the title waits after the last keystroke before the read takes it. */
export const ISSUE_LIST_TITLE_WAIT_MS = 250

/**
 * The list's filters as its read takes them, on both cards (CF2): the title
 * once typing has paused for 250 ms, while the field shows every keystroke
 * at once; an emptied title, and every other choice, at once. So a word
 * typed is one read, not one read a letter.
 */
export function useIssueListReadFilters(filters: IssueListFilters): IssueListFilters {
  const [settled, setSettled] = useState(filters.title)
  // An emptied field is no search at once: Escape, Clear filters, a chip's
  // ×, a new session.
  if (!filters.title && settled) setSettled('')
  useEffect(() => {
    if (!filters.title || settled === filters.title) return
    const timer = setTimeout(() => setSettled(filters.title), ISSUE_LIST_TITLE_WAIT_MS)
    return () => clearTimeout(timer)
  }, [filters.title, settled])
  const title = filters.title ? settled : ''
  return useMemo(
    () => (title === filters.title ? filters : { ...filters, title }),
    [filters, title],
  )
}
